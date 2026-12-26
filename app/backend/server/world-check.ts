import { promptText } from './prompts.ts';
import { z } from 'zod';
import type { Model } from '@openai/agents-core';
import type { WorldCheckFinding, WorldCheckRequest, WorldEvidence, WorldSource } from '../../contracts/world-agent.ts';
import type { WorkspaceCommand } from '../../contracts/workspace.ts';
import { encodeText, resourceText, textResourceKind } from '../../client/wiki.ts';
import { AppError } from '../core/errors.ts';
import { runTextAgent } from './agent-runtime.ts';
import type { WorldEvidenceReader } from './world-evidence.ts';
import type { WorkspaceRepository } from './workspace.ts';

// A narrow correction must not consume surrounding sentences, even with unique coordinates.
function exceedsSentence(text:string) {
  return /(?:[。！？!?；;]|\.(?=\s)|[\r\n])\s*[^。！？!?；;”’"』」\s]/u.test(text.trim());
}

const interpretation = z.object({
  conclusion: z.enum(['consistent', 'conflict', 'uncertain']),
  explanation: z.string().trim().min(1).max(1200),
  citations: z.array(z.object({ index: z.number().int().nonnegative(), quote: z.string().min(1).max(500), start:z.int().nonnegative().optional(), end:z.int().positive().optional() }).strict()).max(6),
  suggestion: z.object({ evidenceIndex: z.number().int().nonnegative(), replacement: z.string().min(1).max(4000) }).strict().optional(),
}).strict();

export async function runWorldCheck(request: WorldCheckRequest, reader: WorldEvidenceReader, adapter: () => Model,
  authorize: (source: WorldSource) => boolean, signal: AbortSignal, beforeModel: () => void, interpreting: () => void): Promise<WorldCheckFinding[]> {
  const findings: WorldCheckFinding[] = [];
  const excerpts: WorldEvidence[] = [];
  const coverage: NonNullable<WorldCheckFinding['coverage']> = [];
  for (const source of request.sources) {
    signal.throwIfAborted();
    try {
      reader.current(source);
      if (!authorize(source)) continue;
      const window = await reader.readWindow(source, source.range?.start ?? 0, source.range ? source.range.end - source.range.start : 6000);
      if (window) {
        const {item,size}=window;
        excerpts.push(item);
        const {resourceId,version,start,end}=item;
        coverage.push({resourceId,version,start,end,size});
      }
      else findings.push({ rule: 'insufficient-evidence', message: '这份资料没有可比较的文本。', source });
    } catch (error) {
      if (!(error instanceof AppError) || !['NOT_FOUND', 'VERSION_CONFLICT'].includes(error.code)) throw error;
      findings.push({ rule: error.code === 'NOT_FOUND' ? 'source-missing' : 'source-version', message: error.message, source });
    }
  }
  if (new Set(excerpts.map(item=>item.resourceId)).size < 2) return [...findings, { rule: 'insufficient-evidence', message: '至少需要两份可读取的材料才能比较。', coverage, evidence: excerpts }];
  interpreting();
  const text = await runTextAgent(adapter(), 'World check',
    promptText('check.compare','goal'),
    JSON.stringify({ question: request.question, excerpts: excerpts.map(({ excerpt }, index) => ({ index, excerpt })) }), signal, beforeModel);
  beforeModel();
  let parsed: z.infer<typeof interpretation>;
  try { parsed = interpretation.parse(JSON.parse(text ?? '')); }
  catch { return [...findings, { rule: 'insufficient-evidence', message: '模型没有返回可核对的解释，请确认两处原文。', coverage, evidence: excerpts }]; }
  const evidence: WorldEvidence[] = [];
  let choices: WorldCheckFinding['choices'];
  const suggestion = parsed.conclusion === 'conflict' ? parsed.suggestion : undefined;
  for (const [i,{index,quote,start:from,end:to}] of parsed.citations.entries()) {
    const source=excerpts[index];
    if (!source) break;
    const text=source.excerpt;
    const offset=from ?? text.indexOf(quote);
    if ((from===undefined)!==(to===undefined) || offset<0 || (to!==undefined && to!==offset+quote.length)
      || text.slice(offset,offset+quote.length)!==quote) break;
    if (from===undefined && text.indexOf(quote,offset+1)>=0) {
      // Never pick a repeated quote implicitly. Only the author can resolve an ambiguous target.
      if (i!==suggestion?.evidenceIndex) break;
      choices=[];
      for(let at=offset;at>=0 && choices.length<=20;at=text.indexOf(quote,at+1)) {
        choices.push({start:source.start+at,context:text.slice(Math.max(0,at-32),at+quote.length+32)});
      }
      if(choices.length>20) break;
    }
    const start=source.start+offset;
    evidence.push({...source,start,end:start+quote.length,excerpt:quote});
  }
  if (evidence.length!==parsed.citations.length || new Set(evidence.map(item=>item.resourceId)).size<2 || parsed.conclusion==='uncertain') {
    return [...findings,{rule:'insufficient-evidence',message:'引文不足或位置不明确，请缩小选段后重新核对。',coverage,evidence}];
  }
  const summary = parsed.conclusion === 'conflict' ? '可能存在设定分歧' : '暂未发现这两处说法冲突';
  const change=suggestion && evidence[suggestion.evidenceIndex] ? suggestion : undefined;
  if(change && change.replacement===evidence[change.evidenceIndex]!.excerpt) {
    return [...findings,{rule:'meaning',message:summary+'。'+parsed.explanation+' 建议与所选原文相同，已取消该修改。',coverage,evidence}];
  }
  if(change && exceedsSentence(evidence[change.evidenceIndex]!.excerpt)) {
    return [...findings,{rule:'meaning',message:summary+'。'+parsed.explanation+' 修改范围跨越多句，请缩小选段后重新检查。',coverage,evidence}];
  }
  return [...findings,{rule:'meaning',message:summary+'。'+parsed.explanation,coverage,evidence,choices,suggestion:change}];
}

export function prepareCheckEdit(workspace: WorkspaceRepository, item: WorldEvidence, replacement: string, operationId: string): WorkspaceCommand {
  const state = workspace.read(false);
  workspace.queries.assertEditableWorld(item.worldId);
  const resource = state.resources.find(row => row.id === item.resourceId && row.worldId === item.worldId);
  if (!resource || resource.version !== item.version) throw new AppError('VERSION_CONFLICT', '资料已修改，请重新检查后再提交。', 409);
  const saved = workspace.queries.resourceVersion(item.worldId, item.resourceId, item.version);
  if (!resource.space || !textResourceKind(resource.path, saved.mime)) throw new AppError('MODEL_INVALID', '可在检查页采纳对空间文本资料的修改。请在 Wiki 编辑条目正文。', 422);
  if (saved.chunked && saved.chunked > 1_000_000) throw new AppError('MODEL_INVALID','大型原件请在空间上传修订版，保留当前版本。',422);
  const original = saved.chunked ? { ...saved, chunked:undefined, content:workspace.blobs.bytes(item.worldId,saved.hash).toString('base64') } : saved;
  const text = resourceText({ ...state, resourceVersions: [original] }, item.resourceId, item.version);
  if (exceedsSentence(item.excerpt) || text.slice(item.start, item.end) !== item.excerpt) throw new AppError('VERSION_CONFLICT', '引文已变更，请重新检查。', 409);
  if (replacement === item.excerpt) throw new AppError('MODEL_INVALID', '替换文字与原文相同。', 422);
  return { operationId, baseRevision: state.revision, worldId: item.worldId,
    changes: [{ type: 'resource.put', id: resource.id, worldId: item.worldId, path: resource.path, space: true, mime: saved.mime,
      content: encodeText(text.slice(0, item.start) + replacement + text.slice(item.end)) }] };
}


export function checkBasis(workspace:WorkspaceRepository,parent:import('../../contracts/collaboration.ts').AgentTask,
  edit:import('../../contracts/world-agent.ts').WorldCheckEdit) {
  const work=parent.worldAgent;
  if (parent.status!=='completed'||work?.executor!=='typescript-check-v1')
    throw new AppError('TASK_STATE','只能采纳已完成的检查。',409);
  if (work.decision==='dismiss') throw new AppError('TASK_STATE','检查已驳回，请先重新审阅。',409);
  const finding=work.findings?.[edit.findingIndex];
  const evidence=finding?.evidence;
  const item=evidence?.[edit.evidenceIndex];
  if (!finding?.coverage || finding.rule!=='meaning' || finding.suggestion?.evidenceIndex!==edit.evidenceIndex || !item || !evidence ||
      new Set(evidence.map(e=>e.resourceId)).size<2)
    throw new AppError('TASK_STATE','缺少可核对的修改依据，请重新检查。',409);
  if(exceedsSentence(item.excerpt) || finding.suggestion.replacement===item.excerpt)
    throw new AppError('TASK_STATE','原建议不适合直接修改，请重新检查。',409);
  const start=edit.start ?? item.start;
  if (finding.choices ? !finding.choices.some(c=>c.start===edit.start) : start!==item.start)
    throw new AppError('TASK_STATE','请先选择正确的引文位置。',409);
  const target={...item,start,end:start+item.excerpt.length};
  const reads=new Map<string,{kind:'resource'|'object';id:string}>();
  for (const [index,source] of evidence.entries()) {
    const e=index===edit.evidenceIndex?target:source;
    if (e.worldId!==work.request.worldId || !finding.coverage.some(c=>c.resourceId===e.resourceId && c.version===e.version &&
      e.start>=c.start && e.end<=c.end) || workspace.queries.ownedResource(e.worldId,e.resourceId)?.version!==e.version)
      throw new AppError('VERSION_CONFLICT','资料已修改或依据已过期，请重新检查。',409);
    reads.set('r'+e.resourceId,{kind:'resource',id:e.resourceId});
    for(const id of workspace.queries.resourceReferenceOwners(e.worldId,e.resourceId)) reads.set('o'+id,{kind:'object',id});
  }
  return {target,reads:[...reads.values()]};
}
