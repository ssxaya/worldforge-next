import { promptText } from './prompts.ts';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { creationStructureSchema, proposalStructureSchema } from '../core/authorization.ts';
import { AppError } from '../core/errors.ts';
import { canonical } from '../core/model.ts';
import { modelReplySchema, proposalSchema } from './collaboration-schema.ts';
import type { CreationReply, CreationStructure } from '../../contracts/creation-chat.ts';

export class CitationMismatch extends Error {}

export const batchInstructions = () => promptText('creation.batches','instructions');

const rowSchema = creationStructureSchema.shape.entries.element;
const gap = z.string().trim().min(1).max(240).optional();
const bodyPatch = z.strictObject({key:rowSchema.shape.key,body:rowSchema.shape.body,bodyGap:gap});
const batch = modelReplySchema.extend({ more:z.boolean().optional(),
  bodyPatches:z.array(bodyPatch).max(120).optional(),
  structure:creationStructureSchema.extend({entries:z.array(rowSchema.extend({bodyGap:gap})).max(12)}).optional(),
});
function usable(title:string, body?:string) {
  const text=body?.replace(/^[#*\s]+|[*\s]+$/g,'');
  return !!text && text!==title && !/^(待补|待完善|暂无正文|待补充)[。.]?$/.test(text);
}
// SDK strict conversion removes some array limits and requires optional properties.
// Send the actual JSON Schema, then validate each candidate before accepting it.
export function proposalParameters(phased: boolean) {
  const schema = z.toJSONSchema(phased ? batch : modelReplySchema, { target:'draft-7' });
  return { type:'object' as const, properties:schema.properties!, required:schema.required ?? [], additionalProperties:false as const };
}

function explain(error: z.ZodError, value: unknown, prefix = '') {
  return error.issues.slice(0,8).map(issue => {
    const path = issue.path.reduce<string>((s,k) => s + (typeof k === 'number' ? '['+k+']' : (s ? '.' : '')+String(k)),prefix);
    const at = issue.path.reduce<unknown>((o,k) => (o as Record<PropertyKey,unknown>)?.[k],value);
    if (issue.code === 'too_big' && (Array.isArray(at) || typeof at === 'string'))
      return path+' 实际 '+at.length+'，上限 '+issue.maximum+promptText('creation.batches','batches35_2')+(at.length-Number(issue.maximum));
    return (path || 'suggest_blueprint')+' '+issue.message;
  }).join('；');
}

// Handle known wire variations before validating. Unknown fields still fail closed.
function normalize(input:unknown) {
  if (!input || typeof input!=='object' || Array.isArray(input)) return input;
  const row = {...input as Record<string, unknown>};
  const structure = row.structure ?? ('openQuestions' in row ? {} : undefined);
  if (structure && typeof structure==='object' && !Array.isArray(structure)) {
    const s = {...structure as Record<string,unknown>};
    const clean = (value:unknown) => Array.isArray(value) ? value : value == null ? [] : [value];
    const questions = [...clean(s.openQuestions),...clean(row.openQuestions)]
      .flatMap(q => typeof q==='string' && q.trim() && q.trim().length<=300 ? [q.trim()] : []);
    delete row.openQuestions;
    row.structure = {...s, entries:s.entries ?? [], relations:s.relations ?? [], openQuestions:[...new Set(questions)].slice(0,12)};
  }
  return row;
}

const envelope = batch.extend({ structure: creationStructureSchema.extend({
  entries:z.array(z.unknown()).max(120), relations:z.array(z.unknown()).max(160),
}).optional() });
const checkpoint = z.object({
  repair:z.array(z.string()).optional(), repairSpent:z.boolean().optional(),
  gaps:z.array(z.tuple([z.string(),z.string()])).optional(),
  reply:proposalSchema, missing:z.array(z.string()), issue:z.string(), parts:z.int(),
});
type RecordState = z.infer<typeof checkpoint>;
type Check = (reply: CreationReply, partial?: boolean) => void;

function reason(error: unknown) {
  if (error instanceof AppError || !(error instanceof Error)) throw error;
  return error.message;
}

// Rows passed per-item validation before being checkpointed. A relation may still
// reference a rejected row that is waiting for correction in a later batch.
function visibleStructure(state: RecordState) {
  const structure = state.reply.structure;
  if (!structure) return;
  const keys = new Set(structure.entries.map(entry => entry.key));
  const relations = structure.relations.filter(row => keys.has(row.source) && keys.has(row.target));
  return { structure: { ...structure, relations }, missing: state.missing.length, omitted: structure.relations.length - relations.length };
}

export class CreationBatches {
  private saved?: RecordState;
  constructor(private db: Database.Database, private id:string, private progress:(message:string)=>void, private bodies?:boolean,
    private published?: (entries:number, relations:number) => void) {
    const row = db.prepare('SELECT data FROM agent_proposal_parts WHERE task=?').pluck().get(id) as string | undefined;
    if (row) this.saved = checkpoint.parse(JSON.parse(row));
  }
  private persist(state:RecordState) {
    const snapshot = visibleStructure(state);
    this.db.transaction(() => {
      this.db.prepare('INSERT OR REPLACE INTO agent_proposal_parts VALUES (?,?)').run(this.id,JSON.stringify(state));
      if (snapshot && this.published && (!this.saved || JSON.stringify(snapshot) !== JSON.stringify(visibleStructure(this.saved)))) {
        this.published(snapshot.structure.entries.length, snapshot.structure.relations.length);
      }
    })();
    this.saved = state;
  }
  preview() { return this.saved && visibleStructure(this.saved); }
  get repairSpent() { return this.saved?.repairSpent; }
  beginRepair() {
    if (this.saved?.repair) this.persist({...this.saved,repairSpent:true});
  }
  private noteGaps(reply:CreationReply, gaps:Map<string,string>) {
    if (!this.bodies) return reply;
    const notes = new Set(reply.reviewNotes);
    for (const entry of reply.structure!.entries) {
      if (entry.existingId || usable(entry.title,entry.body)) continue;
      delete entry.body;
      notes.add('「'+entry.title+'」('+entry.key+') 缺少正文：'+(gaps.get(entry.key) ?? '请补充资料或手填正文。'));
    }
    if (notes.size) reply.reviewNotes = [...notes];
    return reply;
  }
  private repair(input:unknown, check:Check) {
    const state=this.saved!;
    const reply=structuredClone(state.reply);
    const gaps=new Map(state.gaps);
    const patches=(input as {bodyPatches?:unknown})?.bodyPatches;
    const allowed=new Set(state.repair);
    for (const raw of Array.isArray(patches) ? patches.slice(0,120) : []) {
      const patch=bodyPatch.safeParse(raw).data;
      if (!patch || !allowed.delete(patch.key)) continue;
      const entry=reply.structure!.entries.find(item=>item.key===patch.key)!;
      if (patch.bodyGap) gaps.set(entry.key,patch.bodyGap);
      else if (patch.body && usable(entry.title,patch.body)) {
        entry.body=patch.body;
        // Exact excerpts can be checked mechanically. Other reformulations need author review.
        if (entry.basis?.kind!=='candidate' && !entry.basis?.excerpt?.includes(entry.body.trim()))
          (reply.reviewNotes ??= []).push('「'+entry.title+'」补写内容需与原文核对。');
      }
    }
    check(reply);
    if (Buffer.byteLength(JSON.stringify(reply))>1_600_000) return {reply:this.review(check)};
    return {reply:this.noteGaps(reply,gaps)};
  }
  // Large saved proposals stay local. The SDK can fetch individual rows after read_world.
  savedPart(section:'entries'|'relations'|'blueprint', index:number) {
    const reply = this.saved?.reply;
    if (section==='blueprint') return reply?.blueprint?.slice(index,index+6000) ?? '';
    return reply?.structure?.[section][index] ?? null;
  }

  get summary() {
    const s = this.saved;
    if (!s) return;
    return { parts:s.parts, entries:s.reply.structure?.entries.map(({key,title})=>({key,title})),
      relations:s.reply.structure?.relations.map(({source,target,title})=>({source,target,title})),
      blueprint:s.reply.blueprint?.slice(0,6000), blueprintLength:s.reply.blueprint?.length ?? 0,
      assessment:s.reply.assessment, questions:s.reply.questions, reviewNotes:s.reply.reviewNotes,
      openQuestions:s.reply.structure?.openQuestions ?? [], missing:s.missing, issue:s.issue,
      remaining:{ entries:120-s.reply.structure!.entries.length, relations:160-s.reply.structure!.relations.length,
        openQuestions:12-(s.reply.structure?.openQuestions?.length ?? 0) } };
  }
  get count() { return this.saved?.reply.structure?.entries.length ?? 0; }
  stage(message:string) {
    this.progress(message + (this.saved ? ' · 已保留 '+this.count+' 个条目、'+this.saved.reply.structure!.relations.length+' 条关系' : ''));
  }
  review(check: Check): CreationReply {
    if (!this.saved || !this.count) throw new AppError('TASK_STATE','暂无可审阅的条目。',409);
    const { structure, omitted } = visibleStructure(this.saved)!;
    const reply: CreationReply = structuredClone({...this.saved.reply, structure});
    const detail = ['已保留 '+structure.entries.length+' 个条目、'+structure.relations.length+' 条关系。'];
    if (this.saved.missing.length) detail.push('尚缺 '+this.saved.missing.length+' 个条目。');
    if (omitted) detail.push('已暂缓 '+omitted+' 条缺少端点的关系。');
    reply.reviewNotes = [...detail,...reply.reviewNotes ?? []];
    reply.message = '已整理部分候选，请在草案中核对后采纳。';
    check(reply,true);
    return this.noteGaps(reply,new Map(this.saved.gaps));
  }

  submit(input: unknown, check: Check): {reply?:CreationReply; feedback?:string} {
    if (this.saved?.repair) return this.repair(input,check);
    const gaps=new Map(this.saved?.gaps);
    input = normalize(input);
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
    const { more, structure, bodyPatches: _patches, ...header } = parsed.data;
    const prior = this.saved?.reply;
    const combined: CreationStructure = structuredClone(prior?.structure ?? { entries:[], relations:[] });
    const reply: CreationReply = { ...prior, ...header, structure:combined };
    const warnings = new Set(prior?.reviewNotes);
    const validateRow = (item:CreationStructure['entries'][number] | CreationStructure['relations'][number]) => {
      const row = 'key' in item ? {entries:[item],relations:[]} : {entries:[],relations:[item]};
      const candidate = {message:header.message,structure:row};
      try { check(candidate,true); }
      catch (error) {
        if (!(error instanceof CitationMismatch) || !item.basis?.excerpt) throw error;
        warnings.add('「'+item.title+'」的引文未核实，仅作候选。');
        item.basis = {kind:'candidate',excerpt:item.basis.excerpt};
        check(candidate,true);
      }
    };
    const missing = new Set(this.saved?.missing);
    const notes:string[] = [];
    const keys = new Set<string>();
    if (structure) {
      const { entries, relations } = structure;
      for (const [name,n,limit] of [['entries',entries.length,12],['relations',relations.length,16]] as const)
        if (n>limit) notes.push('structure.'+name+' 实际 '+n+'，上限 '+limit+'，超出 '+(n-limit)+promptText('creation.batches','batches197_4'));
      const questions = [...new Set([...(combined.openQuestions ?? []),...structure.openQuestions ?? []])];
      if (questions.length) combined.openQuestions = questions.slice(0,12);
      if (questions.length>12) notes.push(promptText('creation.batches','batches200_0'));
      for (const [i,raw] of entries.entries()) {
        const path = 'structure.entries['+i+']';
        const schema = creationStructureSchema.shape.entries.element;
        let row = raw;
        if (row && typeof row==='object' && !Array.isArray(row) && !('key' in row)) {
          const title = 'title' in row ? row.title : undefined;
          const prior = combined.entries.find(e=>e.title===title);
          row = {...row,key:prior?.key ?? 'id-'+crypto.randomUUID()};
        }
        // Only filter model output. User edits at adoption are validated separately.
        let explanation:string|undefined;
        if(row && typeof row==='object' && !Array.isArray(row) && this.bodies!==undefined) {
          const {bodyGap,...rest}=row as Record<string,unknown>;
          if(this.bodies===false) delete rest.body;
          else if(bodyGap!==undefined) {
            const parsedGap=gap.safeParse(bodyGap);
            if(parsedGap.success) explanation=parsedGap.data;
            else rest.bodyGap=bodyGap;
          }
          row=rest;
        }
        const item = schema.safeParse(row);
        const key = schema.shape.key.safeParse((row as {key?:unknown})?.key).data;
        if (key && !combined.entries.some(e=>e.key===key)) missing.add(key);
        if (!item.success) { errors.push(explain(item.error,raw,path)+(key ? ' (key='+key+')' : '')); continue; }
        const entry = item.data;
        const old = combined.entries.find(e=>e.key===entry.key);
        if (this.bodies && old && old.existingId!==entry.existingId) {
          errors.push(path+'.existingId '+promptText('creation.validation','work122_0'));
          continue;
        }
        if (!old && combined.entries.length>=120) {
          missing.delete(entry.key);
          warnings.add(promptText('creation.batches','batches224_0'));
          continue;
        }
        if (keys.has(entry.key) || old && old.title!==entry.title) { errors.push(path+promptText('creation.batches','batches227_0')); continue; }
        keys.add(entry.key);
        if (combined.entries.some(e=>e.key!==entry.key && (entry.existingId ? e.existingId===entry.existingId : !e.existingId && e.title===entry.title))) {
          errors.push(path+promptText('creation.batches','batches230_0')); continue;
        }
        try { validateRow(entry); }
        catch (error) { errors.push(path+' ('+entry.key+') '+reason(error)); continue; }
        if(this.bodies && !entry.existingId) {
          // Body updates can omit skeleton fields. A row has a single basis.
          if (old?.fields?.some(field=>!entry.fields?.some(next=>next.name===field.name))) {
            if (canonical(old.basis)!==canonical(entry.basis)) {
              errors.push(path+'.basis '+promptText('creation.validation','work132_0'));
              continue;
            }
            const byName=new Map(old.fields.map(field=>[field.name,field]));
            for (const field of entry.fields ?? []) byName.set(field.name,field);
            const fields=[...byName.values()];
            const validFields=rowSchema.shape.fields.safeParse(fields);
            if (!validFields.success) {
              errors.push(explain(validFields.error,fields,path+'.fields'));
              continue;
            }
            entry.fields=fields;
          }
          if(old && usable(old.title,old.body) && !usable(entry.title,entry.body)) {
            entry.body=old.body;
            entry.basis=old.basis;
          }
          if(explanation && !usable(entry.title,entry.body)) gaps.set(entry.key,explanation);
          else gaps.delete(entry.key);
        }
        if (old) combined.entries[combined.entries.indexOf(old)] = entry;
        else combined.entries.push(entry);
        missing.delete(entry.key);
      }
      for (const [i,raw] of relations.entries()) {
        const path = 'structure.relations['+i+']';
        const item = creationStructureSchema.shape.relations.element.safeParse(raw);
        if (!item.success) { errors.push(explain(item.error,raw,path)); continue; }
        const rel = item.data;
        try { validateRow(rel); }
        catch (error) { errors.push(path+' '+reason(error)); continue; }
        const known = (key:string) => missing.has(key) || combined.entries.some(e=>e.key===key);
        if (!known(rel.source) || !known(rel.target)) { errors.push(path+promptText('creation.batches','batches246_0')); continue; }
        // Edges touching a rejected entry wait for that key. Final validation checks both endpoints.
        const index = combined.relations.findIndex(r=>r.title===rel.title && r.source===rel.source && r.target===rel.target);
        if (index<0 && combined.relations.length>=160) {
          warnings.add(promptText('creation.batches','batches250_0'));
          continue;
        }
        if (index<0) combined.relations.push(rel);
        else combined.relations[index]=rel;
      }
    }
    if (warnings.size) reply.reviewNotes = [...warnings].slice(0,290);
    const valid = proposalStructureSchema.safeParse(combined);
    if (!valid.success) throw new Error(explain(valid.error,combined,'structure'));
    if (Buffer.byteLength(JSON.stringify(reply)) > 1_600_000) throw new Error(promptText('creation.batches','batches260_0'));
    if (missing.size) errors.push(promptText('creation.batches','batches261_0')+[...missing].join(','));
    if (!errors.length && !more) {
      try {
        check(reply);
        if (this.bodies) {
          const repair=combined.entries.filter(e=>!e.existingId && !usable(e.title,e.body) && !gaps.has(e.key)).map(e=>e.key);
          if (repair.length) {
            const issue=promptText('creation.foundation','repair')+repair.join(',');
            this.persist({reply,repair,gaps:[...gaps],missing:[],issue,parts:(this.saved?.parts??0)+1});
            return {feedback:issue};
          }
        }
        return {reply:this.noteGaps(reply,gaps)};
      }
      catch (error) { errors.push(reason(error)); }
    }
    const issue = [...notes,...errors.slice(0,8)].join('；').slice(0,2400);
    const state = {reply, gaps:[...gaps], missing:[...missing], issue, parts:(this.saved?.parts ?? 0)+1};
    this.persist(state);
    if (errors.length) throw new Error(issue+promptText('creation.batches','batches280_0')+JSON.stringify(this.summary?.remaining));
    return { feedback:'已接收第 '+state.parts+' 批。'+notes.join('；')+' 剩余额度 '+JSON.stringify(this.summary?.remaining)+
      '。已保存编号 '+combined.entries.map(e=>e.key).join(',')+promptText('creation.batches','batches282_2') };
  }
}
