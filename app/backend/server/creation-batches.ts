import type Database from 'better-sqlite3';
import { z } from 'zod';
import { creationStructureSchema, proposalStructureSchema } from '../core/authorization.ts';
import { AppError } from '../core/errors.ts';
import { modelReplySchema, proposalSchema } from './collaboration-schema.ts';
import type { CreationReply, CreationStructure } from '../../contracts/creation-chat.ts';

export const batchInstructions = '每次 suggest_blueprint 至多 12 个条目、16 条关系，每条目至多 6 个字段。不要将概念类型重复列入字段。' +
  '每份提议合计最多 120 个条目、160 条关系、12 个疑点、6 个问题（各最多 4 个选项），assessment 两组各最多 12 条。' +
  '材料丰富时分批提交，未完成设 more=true，每批只提交新增内容。条目 key 全程唯一，关系可以引用之前已保存的 key。' +
  '最后一批设 more=false 并提供蓝图及 assessment。纠正时只补交错误项，沿用原 key。read_world 中如有 savedProposal，接着它继续。';

const batch = modelReplySchema.extend({ more:z.boolean().optional() });
// SDK strict conversion removes some array limits and requires optional properties.
// Send the actual JSON Schema, then validate each candidate before accepting it.
export function proposalParameters(phased: boolean) {
  const schema = z.toJSONSchema(phased ? batch : modelReplySchema, { target:'draft-7' });
  return { type:'object' as const, properties:schema.properties!, required:schema.required ?? [], additionalProperties:true as const };
}

function explain(error: z.ZodError, value: unknown, prefix = '') {
  return error.issues.slice(0,8).map(issue => {
    const path = issue.path.reduce<string>((s,k) => s + (typeof k === 'number' ? '['+k+']' : (s ? '.' : '')+String(k)),prefix);
    const at = issue.path.reduce<unknown>((o,k) => (o as Record<PropertyKey,unknown>)?.[k],value);
    if (issue.code === 'too_big' && (Array.isArray(at) || typeof at === 'string'))
      return path+' 实际 '+at.length+'，上限 '+issue.maximum+'，请减少 '+(at.length-Number(issue.maximum));
    return (path || 'suggest_blueprint')+' '+issue.message;
  }).join('；');
}

const envelope = batch.extend({ structure: creationStructureSchema.extend({
  entries:z.array(z.unknown()).max(120), relations:z.array(z.unknown()).max(160),
}).optional() });
const checkpoint = z.object({
  reply:proposalSchema, missing:z.array(z.string()), issue:z.string(), parts:z.int(),
});
type RecordState = z.infer<typeof checkpoint>;
type Check = (reply: CreationReply, partial?: boolean) => void;

function reason(error: unknown) {
  if (error instanceof AppError || !(error instanceof Error)) throw error;
  return error.message;
}

export class CreationBatches {
  private saved?: RecordState;
  constructor(private db: Database.Database, private id:string, private progress:(message:string)=>void) {
    const row = db.prepare('SELECT data FROM agent_proposal_parts WHERE task=?').pluck().get(id) as string | undefined;
    if (row) this.saved = checkpoint.parse(JSON.parse(row));
  }
  get summary() {
    const s = this.saved;
    if (!s) return;
    return { parts:s.parts, entries:s.reply.structure?.entries.map(({key,title})=>({key,title})),
      relations:s.reply.structure?.relations.map(({source,target,title})=>({source,target,title})),
      hasBlueprint:!!s.reply.blueprint, missing:s.missing, issue:s.issue };
  }
  get count() { return this.saved?.reply.structure?.entries.length ?? 0; }
  stage(message:string) {
    this.progress(message + (this.saved ? ' · 已保留 '+this.count+' 个条目、'+this.saved.reply.structure!.relations.length+' 条关系' : ''));
  }
  submit(input: unknown, check: Check) {
    const errors:string[] = [];
    let parsed = envelope.safeParse(input);
    if (!parsed.success) {
      errors.push(explain(parsed.error,input));
      // A bad question or assessment must not discard otherwise valid rows.
      const fields = {...input as Record<string,unknown>};
      for (const issue of parsed.error.issues) {
        if (issue.path[0] === 'structure' || !issue.path.length) throw new Error(errors[0]);
        delete fields[String(issue.path[0])];
      }
      parsed = envelope.safeParse({message:'待补全',...fields});
      if (!parsed.success) throw new Error(errors[0]);
    }
    const { more, structure, ...header } = parsed.data;
    const prior = this.saved?.reply;
    const combined: CreationStructure = structuredClone(prior?.structure ?? { entries:[], relations:[] });
    const reply = { ...prior, ...header, structure:combined };
    const missing = new Set(this.saved?.missing);
    const notes:string[] = [];
    const keys = new Set<string>();
    if (structure) {
      const { entries, relations } = structure;
      for (const [name,n,limit] of [['entries',entries.length,12],['relations',relations.length,16]] as const)
        if (n>limit) notes.push('structure.'+name+' 实际 '+n+'，上限 '+limit+'，超出 '+(n-limit)+'，已逐项处理，后续请分批');
      const questions = [...new Set([...(combined.openQuestions ?? []),...structure.openQuestions ?? []])];
      if (questions.length) combined.openQuestions = questions;
      for (const [i,raw] of entries.entries()) {
        const path = 'structure.entries['+i+']';
        const item = creationStructureSchema.shape.entries.element.safeParse(raw);
        const key = creationStructureSchema.shape.entries.element.shape.key.safeParse((raw as {key?:unknown})?.key).data;
        if (key && !combined.entries.some(e=>e.key===key)) missing.add(key);
        if (!item.success) { errors.push(explain(item.error,raw,path)+(key ? ' (key='+key+')' : '')); continue; }
        const entry = item.data;
        const old = combined.entries.find(e=>e.key===entry.key);
        if (keys.has(entry.key) || old && old.title!==entry.title) { errors.push(path+'.key 重复，请换用唯一编号'); continue; }
        keys.add(entry.key);
        if (combined.entries.some(e=>e.key!==entry.key && (entry.existingId ? e.existingId===entry.existingId : !e.existingId && e.title===entry.title))) {
          errors.push(path+' 与已提交的条目同名或引用相同对象，请核对编号'); continue;
        }
        try { check({message:header.message,structure:{entries:[entry],relations:[]}},true); }
        catch (error) { errors.push(path+' ('+entry.key+') '+reason(error)); continue; }
        if (old) combined.entries[combined.entries.indexOf(old)] = entry;
        else combined.entries.push(entry);
        missing.delete(entry.key);
      }
      for (const [i,raw] of relations.entries()) {
        const path = 'structure.relations['+i+']';
        const item = creationStructureSchema.shape.relations.element.safeParse(raw);
        if (!item.success) { errors.push(explain(item.error,raw,path)); continue; }
        const rel = item.data;
        try { check({message:header.message,structure:{entries:[],relations:[rel]}},true); }
        catch (error) { errors.push(path+' '+reason(error)); continue; }
        const known = (key:string) => missing.has(key) || combined.entries.some(e=>e.key===key);
        if (!known(rel.source) || !known(rel.target)) { errors.push(path+' 请先提交关系两端的条目'); continue; }
        // Edges touching a rejected entry wait for that key. Final validation checks both endpoints.
        const index = combined.relations.findIndex(r=>r.title===rel.title && r.source===rel.source && r.target===rel.target);
        if (index<0) combined.relations.push(rel);
        else combined.relations[index]=rel;
      }
    }
    const valid = proposalStructureSchema.safeParse(combined);
    if (!valid.success) throw new Error(explain(valid.error,combined,'structure'));
    if (Buffer.byteLength(JSON.stringify(reply)) > 1_600_000) throw new Error('本次提议超过 1.6 MB，请缩短正文或拆成多轮构思。');
    if (missing.size) errors.push('待补交条目 '+[...missing].join(','));
    if (!errors.length && !more) {
      try { check(reply); return { reply }; }
      catch (error) { errors.push(reason(error)); }
    }
    const issue = [...notes,...errors.slice(0,8)].join('；').slice(0,2400);
    const state = {reply, missing:[...missing], issue, parts:(this.saved?.parts ?? 0)+1};
    this.db.prepare('INSERT OR REPLACE INTO agent_proposal_parts VALUES (?,?)').run(this.id,JSON.stringify(state));
    this.saved = state;
    if (errors.length) throw new Error(issue+'。只补交错误项，已保存的条目无需重复。');
    return { feedback:'已接收第 '+state.parts+' 批。'+notes.join('；')+' 请继续提交下一批，最后一批设 more=false。' };
  }
}
