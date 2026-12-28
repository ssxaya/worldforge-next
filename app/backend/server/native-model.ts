import type { Model, ModelRequest as SdkRequest, protocol } from '@openai/agents-core';
import { randomUUID } from 'node:crypto';
import { AppError } from '../core/errors.ts';
import { streamingModel } from './agent-runtime.ts';

// Continuation is kept within one model/tool exchange and never persisted as chat history.
type ModelContinuation = { protocol: 'anthropic' | 'google'; parts: Record<string, unknown>[] };

export interface ModelRequest {
  messages: {
    role: 'system' | 'user' | 'assistant' | 'tool';
    content: string;
    toolCallId?: string;
    continuation?: ModelContinuation;
  }[];
  tools?: { name: string; description: string; parameters: Record<string, unknown> }[];
}
export type ModelEvent =
  | { type: 'text'; text: string }
  | { type: 'tool'; id: string; name: string; arguments: string }
  | { type: 'done'; reason: string; continuation?: ModelContinuation; usage?: { input:number; output:number; cached?:number } };
export interface ModelAdapter {
  stream(request: ModelRequest, signal?: AbortSignal): AsyncIterable<ModelEvent>;
}

type Message = ModelRequest['messages'][number];

function messagesFor(request: SdkRequest): Message[] {
  const messages: Message[] = [];
  const providerIds = new Map<string, string>();
  if (request.systemInstructions) messages.push({ role: 'system', content: request.systemInstructions });
  if (typeof request.input === 'string') return [...messages, { role: 'user', content: request.input }];
  let assistant: Message | undefined;
  for (const item of request.input) {
    if (item.type === 'function_call') {
      if (!assistant) {
        assistant = { role: 'assistant', content: '' };
        messages.push(assistant);
      }
      const id = typeof item.providerData?.worldforgeCallId === 'string' ? item.providerData.worldforgeCallId : item.callId;
      providerIds.set(item.callId, id);
      assistant.continuation ??= item.providerData?.worldforgeContinuation as ModelContinuation | undefined;
      continue;
    }
    assistant = undefined;
    if (item.type === 'function_call_result') {
      const value = item.output;
      if (typeof value !== 'string' && (Array.isArray(value) || value.type !== 'text')) throw invalid();
      messages.push({ role: 'tool', toolCallId: providerIds.get(item.callId) ?? item.callId, content: typeof value === 'string' ? value : value.text });
      continue;
    }
    if ('role' in item) {
      const { role } = item;
      const content = typeof item.content === 'string' ? item.content : item.content.map(part => {
        if (part.type !== 'input_text' && part.type !== 'output_text') throw invalid();
        return part.text;
      }).join('\n');
      const message = { role, content } satisfies Message;
      messages.push(message);
      if (role === 'assistant') assistant = message;
      continue;
    }
    throw invalid();
  }
  return messages;
}

function invalid() {
  return new AppError('MODEL_PROTOCOL', '模型返回了无法处理的工具调用或消息。', 502);
}

/** Only native Claude and Gemini wire formats need translation to SDK items. */
export function nativeModel(adapter: ModelAdapter): Model {
  return streamingModel(async function* (request) {
    request.signal?.throwIfAborted();
    const tools = request.tools.map(tool => {
      if (tool.type !== 'function') throw invalid();
      return { name: tool.name, description: tool.description, parameters: tool.parameters };
    });
    const calls = new Map<string, Extract<ModelEvent, { type: 'tool' }>>();
    let text = '';
    let done: Extract<ModelEvent,{type:'done'}> | undefined;
    const itemId = randomUUID();
    for await (const event of adapter.stream({ messages: messagesFor(request), tools: tools.length ? tools : undefined }, request.signal)) {
      request.signal?.throwIfAborted();
      if (event.type === 'done') {
        done = event;
        continue;
      }
      if (event.type === 'text') {
        text += event.text;
        yield { type: 'output_text_delta', itemId, delta: event.text };
      } else {
        if (!event.id || calls.has(event.id)) throw invalid();
        calls.set(event.id, event);
      }
    }
    if (!done || !['stop', 'tool_calls'].includes(done.reason) || done.reason === 'tool_calls' && !calls.size) throw invalid();
    const output: protocol.StreamEventResponseCompleted['response']['output'] = text ? [{ type: 'message', role: 'assistant', id: itemId, status: 'completed', content: [{ type: 'output_text', text }] }] : [];
    for (const call of calls.values()) {
      output.push({ type: 'function_call', callId: randomUUID(), name: call.name, arguments: call.arguments, status: 'completed',
        providerData: { worldforgeCallId: call.id, ...(done.continuation ? { worldforgeContinuation: done.continuation } : {}) } });
    }
    if (!output.length) throw invalid();
    const valid = (n:unknown):n is number => typeof n==='number' && Number.isSafeInteger(n) && n>=0;
    const totals = done.usage;
    const known = totals && valid(totals.input) && valid(totals.output);
    const inputTokens = known ? totals.input : 0, outputTokens = known ? totals.output : 0;
    yield { type: 'response_done', response: { id: randomUUID(), output, usage: { requests: 1, inputTokens, outputTokens,
      totalTokens:inputTokens+outputTokens, ...(known && valid(totals.cached) ? {inputTokensDetails:{cached_tokens:totals.cached}} : {}) } } };
  });
}
