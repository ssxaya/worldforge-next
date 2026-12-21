import { promptText } from './prompts.ts';
import { makeWikiQueryInput } from './wiki-query.ts';
import type { QueryCoverage } from '../../contracts/world-agent.ts';
import { wikiTools, type wikiAccess } from './wiki-agent.ts';
import { skills, taskSkills } from './agent-skills.ts';
import { readVersion, unavailable } from './read-version.ts';
import { taskTools, type ToolFactory } from './agent-tools.ts';
import { MaxTurnsExceededError, ModelBehaviorError, type Model, tool } from '@openai/agents-core';
import { createHash } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import { z } from 'zod';
import type { WorldAgentWork, WorldCheckSource, WorldEvidence, WorldLookup, WorldSource } from '../../contracts/world-agent.ts';
import { AppError } from '../core/errors.ts';
import { runAgent, type TaskAgent } from './agent-runtime.ts';
import type { WorldEvidenceReader } from './world-evidence.ts';

const limit = 6;
type Progress = NonNullable<Extract<WorldAgentWork, { executor: 'agents-sdk-v1' }>['toolProgress']>;
const keyOf = (source: WorldSource) => `${source.resourceId}:${source.version}`;
const lookupKey = (name: string, args: unknown) => createHash('sha256').update(`${name}:${JSON.stringify(args)}`).digest('hex');
const evidenceKey = (item: WorldCheckSource) => `${keyOf(item)}:${item.range?.start}:${item.range?.end}`;
export const evidencePosition = ({ resourceId, version, start, end }: WorldEvidence): WorldCheckSource => ({ resourceId, version, range: { start, end } });

export interface WorldAgentAccess {
  wiki?: () => ReturnType<typeof wikiAccess>;
  wikiResult?: ReturnType<typeof wikiAccess>['result'];
  searchOnly?: boolean;
  authorizeQuery?: () => void;
  probe?: (candidate: WorldSource) => boolean;
  // Search can discover matches on the server. Only these approved values can cross into the model request.
  search: (candidate: WorldSource) => boolean;
  read: (candidate: WorldSource) => boolean;
  verify?: () => void;
  beforeRequest: (evidence: WorldEvidence[]) => void;
}

export async function askWorldAgent(adapter: Model, reader: WorldEvidenceReader, access: WorldAgentAccess,
  prompt: string, signal: AbortSignal, onText?: (text: string) => void, options: {
    progress?: Progress; onProgress?: (value: Progress) => void;
    taskId?: string; sessionId?: string;
    proposeCheck?: boolean; priorEvidence?: WorldEvidence[]; instructions?: string; textOnly?: boolean; quotedSources?: WorldCheckSource[];
    completedLookups?: WorldLookup[]; onLookup?: (lookup: WorldLookup) => void;
  } = {}) {
  const evidence = new Map<string, WorldEvidence>();
  let check: { question: string; sources: WorldCheckSource[] } | undefined;
  let toolCount = options.progress?.calls ?? 0;
  const canCompare = () => new Set([...evidence.values()].map(keyOf)).size >= 2;
  const loaded = taskSkills('world', !!options.proposeCheck && !options.textOnly, options.progress?.skills, () => saveProgress(), canCompare);
  function saveProgress() {
    options.onProgress?.({ calls: toolCount, skills: [...loaded.loaded].map(name => ({ name, version: skills[name].version })) });
  }
  const checkCall = () => {
    signal.throwIfAborted();
    access.verify?.();
    if (++toolCount > limit) throw new AppError('MODEL_OUTPUT', '已达到本轮工具调用上限。', 422);
    saveProgress();
  };
  const record = (item: WorldEvidence) => {
    evidence.set(evidenceKey(evidencePosition(item)), item);
    return item;
  };
  const lookups = new Map(options.completedLookups?.map(lookup => [lookup.key, lookup.evidence]));
  function replay(key: string) {
    const cached = lookups.get(key);
    const results = cached?.flatMap(item => evidence.get(evidenceKey(item)) ?? []);
    return results?.length && results.length === cached?.length ? results : undefined;
  }
  function saveLookup(key: string, matches: WorldEvidence[]) {
    if (!matches.length) return;
    const evidence = matches.map(evidencePosition);
    lookups.set(key, evidence);
    options.onLookup?.({ key, evidence });
  }
  const ranges = new Map(options.quotedSources?.map(item => [keyOf(item), item.range]));
  for (const item of options.priorEvidence ?? []) record(item);
  const coverage:QueryCoverage[] = [];
  const queries: ToolFactory = () => !access.wiki ? [] : [tool({
    name:'query_wiki', description:promptText('world.tools','query_wiki'),
    parameters:makeWikiQueryInput(), errorFunction:unavailable,
    execute(input) {
      const result = access.wiki!().query(input);
      const {offset,detailOffset,...filter} = input;
      coverage.push({key:lookupKey('wiki',[filter,detailOffset !== null]),query:input.query || '组合查询',kind:'wiki',
        offset:detailOffset ?? offset, next:result.next, partial:result.partial, ids:result.matches.map(m=>m.id)});
      return JSON.stringify({status:'ok',...result});
    },
  }), tool({
    name:'query_text', description:promptText('world.tools','query_text'),
    parameters:z.strictObject({query:z.string().trim().min(1).max(160),offset:z.int().min(0).max(1000000),
      mode:z.enum(['all','link','mention']),resourceId:z.uuid().nullable(),version:z.int().positive().nullable()}),
    errorFunction:unavailable,
    async execute({query,offset,mode,resourceId,version}) {
      const matches:WorldEvidence[] = [];
      let skipped=0, partial=false, next:number|null=null;
      const revision = reader.revision();
      let scanned = 0;
      outer: for (const source of reader.sources()) {
        if (++scanned % 16 === 0) await setImmediate();
        signal.throwIfAborted();
        if ((resourceId && source.resourceId !== resourceId) || (version && version !== source.version) || !access.probe?.(source)) continue;
        for await (const hit of reader.occurrences(source,query,mode,ranges.get(keyOf(source)),signal)) {
          if (!hit) { partial=true; continue; }
          if (skipped++ < offset) continue;
          if (!access.search(source)) break;
          if (matches.length === 4) { next=offset+4; break outer; }
          matches.push(record(hit));
        }
      }
      access.verify?.();
      if (reader.revision() !== revision) throw new AppError('VERSION_CONFLICT','检索期间资料已改变，请按新版本重新查询。',409);
      coverage.push({key:lookupKey('text',[query,mode,resourceId,version]),kind:'text',mode,query,offset,next,partial,
        ids:matches.map(m=>m.resourceId)});
      return JSON.stringify({status:'ok',matches,next,partial});
    },
  })];
  const worldTools: ToolFactory = () => [tool({
      name: 'search_world', description: promptText('world.tools','search_world'),
      parameters: z.object({ query: z.string().trim().min(1).max(100) }).strict(), errorFunction: unavailable,
      async execute({ query }) {
        const key = lookupKey('search_world', query);
        const cached = replay(key);
        if (cached) return JSON.stringify({ status: 'ok', matches: cached });
        const found: WorldEvidence[] = [];
        let scanned = 0, needsApproval = false;
        for (const candidate of reader.sources()) {
          if (++scanned % 16 === 0) await setImmediate();
          signal.throwIfAborted();
          const hit = await reader.search(candidate, query, ranges.get(keyOf(candidate)));
          if (hit) {
            if (access.search(candidate)) found.push(record(hit));
            else needsApproval = true;
          }
          if (found.length === 4) break;
        }
        access.verify?.();
        if (!needsApproval) saveLookup(key, found);
        return JSON.stringify({ status: 'ok', matches: found });
      },
    }), readVersion(async ({ resourceId, version, start, length }) => {
      const source = { resourceId, version };
      const range = ranges.get(keyOf(source));
      if (range && (start < range.start || start >= range.end)) return;
      if (!access.read(source)) return;
      const key = lookupKey('read_version', [resourceId, version, start, length]);
      const cached = replay(key)?.[0];
      if (cached) return cached;
      try {
        const result = await reader.read(source, start, range ? Math.min(length, range.end - start) : length);
        if (!result) return;
        access.verify?.();
        record(result);
        saveLookup(key, [result]);
        return result;
      } catch (error) {
        if (error instanceof AppError && error.code === 'NOT_FOUND') return;
        throw error;
      }
    }), ...(options.proposeCheck ? [tool({
      name: 'propose_check', description: promptText('world.tools','propose_check'),
      parameters: z.object({ question: z.string().trim().min(1).max(4000) }).strict(), errorFunction: unavailable,
      isEnabled: canCompare,
      execute({ question }) {
        const sources = [...new Map([...evidence.values()].map(item => [keyOf(item), evidencePosition(item)])).values()];
        if (sources.length < 2) return JSON.stringify({ status: 'unavailable', message: promptText('world.tools','agent163_1') });
        check = { question, sources: sources.slice(0, 12) };
        return JSON.stringify({ status: 'proposed' });
      },
    })] : [])];
  const guarded: ToolFactory = () => [...worldTools(), ...queries(), ...(access.wiki ? wikiTools(access.wiki, () => [...evidence.values()], access.searchOnly) : []), ...loaded.tools()].map(binding => ({
    ...binding,
    invoke: (...args: Parameters<typeof binding.invoke>) => {
      checkCall();
      if (binding.name==='inspect_world' || binding.name === 'query_wiki' || binding.name === 'query_text') access.authorizeQuery?.();
      return binding.invoke(...args);
    },
  }));
  const agent: TaskAgent = {
    name: 'WorldForge',
    model: adapter, beforeRequest: () => access.beforeRequest([...evidence.values()]),
    instructions: () => [promptText('world.chat','agent179_0'),
      access.searchOnly ? promptText('world.chat','search') : access.wiki && promptText('world.chat','wiki'),
      access.wiki && promptText('world.chat','agent181_0'),
      access.wiki && !access.searchOnly && promptText('world.chat','agent182_0'),
      access.wiki && promptText('world.chat','agent183_0'),
      access.wiki && !access.searchOnly && promptText('world.chat','agent184_0'),
      access.wiki && !access.searchOnly && promptText('world.chat','agent185_0'),
      access.wiki && !access.searchOnly && promptText('world.chat','agent186_0'),
      loaded.instructions,
      options.proposeCheck && canCompare() && (loaded.loaded.has('source-check')
        ? promptText('world.chat','agent189_0')
        : promptText('world.chat','agent190_0')),
      options.textOnly && promptText('world.chat','agent191_0'), options.instructions].filter(Boolean).join('\n'),
    ...taskTools({ mode: options.textOnly ? 'text' : 'world', worldId: reader.worldId, taskId: options.taskId,
      sessionId: options.sessionId }, options.textOnly ? [] : [guarded], loaded.loaded),
  };

  try {
    const result = await runAgent(agent, prompt, limit + 1, signal, onText);
    if (!result.finalOutput?.trim()) throw new AppError('MODEL_OUTPUT', '模型没有返回可用的回复。', 422);
    return { ...access.wikiResult?.(), ...(coverage.length ? {coverage} : {}), message: result.finalOutput, evidence: [...evidence.values()], ...(check ? { check } : {}) };
  } catch (error) {
    if (signal.aborted) throw new AppError('MODEL_ABORTED', '模型请求已停止。', 502);
    if (coverage.length && (error instanceof MaxTurnsExceededError || toolCount > limit)) {
      access.verify?.();
      const {matches} = access.wikiResult?.() ?? {};
      return { matches, coverage:coverage.map(c => ({...c,partial:true})), evidence:[...evidence.values()],
        message:'已达到本轮工具调用上限，仅展示已核实的部分结果，未执行修改。' };
    }
    if (error instanceof MaxTurnsExceededError) throw new AppError('MODEL_OUTPUT', '已达到本轮模型调用上限。', 422);
    if (error instanceof ModelBehaviorError) throw new AppError('MODEL_PROTOCOL', '模型未能完成工具调用。', 502);
    throw error;
  }
}
