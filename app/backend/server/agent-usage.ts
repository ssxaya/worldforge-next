import type Database from 'better-sqlite3';
import type { ModelRequest } from '@openai/agents-core';
import { usageSchema, type AgentUsage } from '../../contracts/agent-log.ts';

export function emptyUsage(): AgentUsage {
  return {requests:0,httpAttempts:0,bytesSent:0,completed:0,vectorAttempts:0,toolCalls:0,
    measured:0,inputTokens:null,outputTokens:null,cachedTokens:null,cacheMeasured:0,
    corrections:0,fallbacks:0,instructionBytes:0,toolBytes:0,inputBytes:0,toolResultBytes:0,
    repeatedResultBytes:0,failures:0,cancellations:0,timeouts:0};
}

export function addUsage(target: AgentUsage, delta: Partial<AgentUsage>) {
  for (const key of Object.keys(delta) as (keyof AgentUsage)[]) {
    const value = delta[key];
    if (value != null && Number.isSafeInteger(value) && value >= 0) {
      const next = (target[key] ?? 0) + value;
      if (Number.isSafeInteger(next)) target[key] = next;
    }
  }
}

// Kept apart from business versions and budget reservations. Only numeric totals are durable.
export class TaskUsage {
  private readonly readRow;
  private readonly saveRow;
  constructor(db: Database.Database) {
    db.exec('CREATE TABLE IF NOT EXISTS agent_usage(task TEXT PRIMARY KEY, totals TEXT NOT NULL)');
    this.readRow = db.prepare('SELECT totals FROM agent_usage WHERE task=?').pluck();
    this.saveRow = db.prepare('INSERT OR REPLACE INTO agent_usage VALUES (?,?)');
  }
  read(id:string) {
    const row = this.readRow.get(id);
    return typeof row === 'string' ? usageSchema.parse(JSON.parse(row)) : undefined;
  }
  add(id:string,delta:Partial<AgentUsage>) {
    const totals = this.read(id) ?? emptyUsage();
    addUsage(totals,delta);
    this.saveRow.run(id,JSON.stringify(totals));
  }
}

export function inputUsage(request:ModelRequest) {
  const seen = new Set<string>();
  let toolResultBytes = 0, repeatedResultBytes = 0;
  if (typeof request.input !== 'string') for (const item of request.input) {
    if (item.type !== 'function_call_result') continue;
    const value = JSON.stringify(item.output);
    const size = Buffer.byteLength(value);
    toolResultBytes += size;
    if (seen.has(value)) repeatedResultBytes += size;
    seen.add(value);
  }
  return {requests:1,instructionBytes:Buffer.byteLength(request.systemInstructions ?? ''),
    inputBytes:Buffer.byteLength(JSON.stringify(request.input)),toolBytes:Buffer.byteLength(JSON.stringify(request.tools)),
    toolResultBytes,repeatedResultBytes};
}

export function measuredTokens(input:unknown,output:unknown,cached?:unknown):Partial<AgentUsage> {
  const valid = (n:unknown):n is number => typeof n==='number' && Number.isSafeInteger(n) && n>=0;
  if (!valid(input) || !valid(output) || input+output===0) return {};
  return {measured:1,inputTokens:input,outputTokens:output,
    ...(valid(cached) ? {cachedTokens:cached,cacheMeasured:1} : {})};
}
