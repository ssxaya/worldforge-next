import { Usage, type Model, type ModelRequest as SdkRequest, type ModelResponse, type protocol } from '@openai/agents-core';
import { randomUUID } from 'node:crypto';
import type { ModelAdapter, ModelContinuation, ModelRequest } from '../../contracts/demo.ts';
import { AppError } from '../core/errors.ts';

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
      assistant.toolCalls ??= [];
      const id = typeof item.providerData?.worldforgeCallId === 'string' ? item.providerData.worldforgeCallId : item.callId;
      providerIds.set(item.callId, id);
      assistant.toolCalls.push({ type: 'function', id, function: { name: item.name, arguments: item.arguments } });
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

/** Bridges SDK turns to the same credentials, transport and protocol as world creation. */
export class AgentsModel implements Model {
  constructor(private adapter: ModelAdapter, private beforeRequest: () => void = () => {}, private maxOutput = 32_000,
    private maxCalls = 4, private observeOutput?: (text: string, tool?: { name: string; args: string }) => void) {}

  async getResponse(request: SdkRequest): Promise<ModelResponse> {
    for await (const event of this.getStreamedResponse(request)) {
      if (event.type === 'response_done') {
        const { id, usage, output } = event.response;
        return { responseId: id, usage: new Usage(usage), output };
      }
    }
    throw invalid();
  }

  async *getStreamedResponse(request: SdkRequest): AsyncIterable<protocol.StreamEvent> {
    request.signal?.throwIfAborted();
    this.beforeRequest();
    const tools = request.tools.map(tool => {
      if (tool.type !== 'function') throw invalid();
      return { name: tool.name, description: tool.description, parameters: tool.parameters };
    });
    const allowedNames = new Set(tools.map(tool => tool.name));
    const calls = new Map<number, { id: string; name: string; args: string }>();
    let text = '', size = 0;
    let done: { reason: string; continuation?: ModelContinuation } | undefined;
    const itemId = randomUUID();
    for await (const event of this.adapter.stream({ messages: messagesFor(request), tools }, request.signal)) {
      request.signal?.throwIfAborted();
      if (event.type === 'done') {
        done = event;
        continue;
      }
      if (event.type === 'text') {
        text += event.text;
        size += event.text.length;
      } else {
        const call = calls.get(event.index) ?? { id: '', name: '', args: '' };
        call.id = event.id ?? call.id;
        call.name += event.name ?? '';
        call.args += event.arguments;
        size += event.arguments.length + (event.name?.length ?? 0) + (event.id?.length ?? 0);
        calls.set(event.index, call);
      }
      if (size > this.maxOutput || calls.size > this.maxCalls) throw new AppError('MODEL_OUTPUT', '模型回复过长或工具调用过多。', 422);
      this.observeOutput?.(text, event.type === 'tool' ? calls.get(event.index) : undefined);
      if (event.type === 'text') yield { type: 'output_text_delta', itemId, delta: event.text };
    }
    if (!done || !['stop', 'tool_calls'].includes(done.reason) || done.reason === 'tool_calls' && !calls.size) throw invalid();
    const output: protocol.StreamEventResponseCompleted['response']['output'] = text ? [{ type: 'message', role: 'assistant', id: itemId, status: 'completed', content: [{ type: 'output_text', text }] }] : [];
    const ids = new Set<string>();
    for (const call of calls.values()) {
      if (!call.id || ids.has(call.id) || !allowedNames.has(call.name)) throw invalid();
      ids.add(call.id);
      output.push({ type: 'function_call', callId: randomUUID(), name: call.name, arguments: call.args, status: 'completed',
        providerData: { worldforgeCallId: call.id, ...(done.continuation ? { worldforgeContinuation: done.continuation } : {}) } });
    }
    if (!output.length) throw invalid();
    yield { type: 'response_done', response: { id: randomUUID(), output, usage: { requests: 1, inputTokens: 0, outputTokens: 0, totalTokens: 0 } } };
  }
}
