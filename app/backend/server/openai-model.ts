import { OpenAIChatCompletionsModel, OpenAIResponsesModel } from '@openai/agents-openai';
import type { Model } from '@openai/agents-core';
import { randomUUID } from 'node:crypto';
import OpenAI from 'openai';
import { Stream } from 'openai/core/streaming';
import type { ChatCompletionChunk } from 'openai/resources/chat';
import type { ResponseStreamEvent } from 'openai/resources/responses/responses';
import { AppError } from '../core/errors.ts';
import { streamingModel } from './agent-runtime.ts';
import type { ModelConfig } from './creation-model.ts';
import { incompleteModelStream, maxStreamSize, modelConnection, readFrames } from './model-stream.ts';

function hasResponseProgress(frame: ResponseStreamEvent) {
  switch (frame.type) {
    case 'response.output_item.done': {
      const item = frame.item;
      if (item.type === 'function_call') return Boolean(item.arguments);
      if (item.type === 'message') return item.content.some(part => part.type === 'output_text' && part.text);
      return item.type === 'reasoning' && Boolean(item.encrypted_content || item.summary?.some(part => part.text) ||
        item.content?.some(part => part.text));
    }
    case 'response.function_call_arguments.done': return Boolean(frame.arguments);
    case 'response.output_text.done':
    case 'response.reasoning_text.done':
    case 'response.reasoning_summary_text.done': return Boolean(frame.text);
    case 'response.output_text.delta':
    case 'response.reasoning_text.delta':
    case 'response.reasoning_summary_text.delta':
    case 'response.function_call_arguments.delta': return Boolean(frame.delta);
    default: return false;
  }
}

// Some compatible endpoints omit indexes or use reasoning_content. Normalize
// these fields before the Agents SDK selects choice 0 and assembles tool calls.
async function* chatChunks(response: Response, controller: AbortController) {
  let finish: string | undefined, tools = false, done = false;
  let deltaBytes = 0;
  for await (const chunk of readFrames<ChatCompletionChunk>(response, controller, () => { done = true; })) {
    if ('error' in chunk && chunk.error) throw new AppError('MODEL_PROVIDER', '模型服务报告执行失败。', 502);
    for (const [i, choice] of (chunk.choices ?? []).entries()) {
      if (choice.delta) deltaBytes += Buffer.byteLength(JSON.stringify(choice.delta));
      if (deltaBytes > maxStreamSize) throw new AppError('MODEL_PROTOCOL', '模型回复超过大小限制。', 502);
      choice.index ??= i;
      if (choice.index !== 0) continue;
      const delta = choice.delta;
      if (delta && 'reasoning_content' in delta && typeof delta.reasoning_content === 'string') {
        Object.assign(delta, { reasoning: delta.reasoning_content });
      }
      for (const [index, call] of (delta?.tool_calls ?? []).entries()) {
        tools = true;
        call.index ??= index;
        if (!Number.isSafeInteger(call.index) || call.index < 0) throw new AppError('MODEL_PROTOCOL', '工具调用序号无效。', 502);
      }
      finish = choice.finish_reason ?? finish;
    }
    yield chunk;
  }
  if (!finish && (tools || !done)) incompleteModelStream();
  if (finish === 'tool_calls' && !tools) throw new AppError('MODEL_PROTOCOL', '工具调用缺失。', 502);
  if (finish && finish !== 'stop' && finish !== 'tool_calls') throw new AppError('MODEL_OUTPUT', '模型未完整生成可用回复，未应用任何修改。', 422);
}

class CompatibleChatStream<Item> extends Stream<Item> {
  static override fromSSEResponse<T>(response: Response, controller: AbortController, client?: OpenAI) {
    return new Stream<T>(() => chatChunks(response, controller) as AsyncIterator<T>, controller, client);
  }
}

class CompatibleClient extends OpenAI {
  protected override async prepareOptions(options: Parameters<OpenAI['prepareOptions']>[0]) {
    await super.prepareOptions(options);
    // Limit the SDK stream override to Chat Completions. Responses uses its native stream.
    options.__streamClass = CompatibleChatStream;
    type Message = { content?: string | { type: string; text?: string }[]; reasoning?: string; reasoning_content?: string };
    const body = options.body as { messages: Message[] };
    for (const message of body.messages) {
      // Text-only gateways expect a string, including when SDK user() builds a content array.
      const content = message.content;
      if (Array.isArray(content) && content.length === 1 && content[0]?.type === 'text') message.content = content[0].text;
      if (message.reasoning !== undefined) {
        message.reasoning_content = message.reasoning;
        delete message.reasoning;
      }
    }
  }
}

export function openAIModel(config: ModelConfig, fetcher: typeof fetch = fetch, effort?: 'low' | 'medium' | 'high'): Model {
  const responses = config.provider === 'openai';
  const baseURL = config.baseUrl.replace(/\/chat\/completions\/?$/, '');
  // A gateway may restart its call counter each turn. Runner requires IDs unique
  // across the run, but each assistant/tool pair must go back with its wire ID.
  const wireIds = new Map<string, string>();
  return streamingModel(request => modelConnection(request.signal, fetcher, request.tools.length > 0, async function* (connection) {
    const Client = responses ? OpenAI : CompatibleClient;
    const client = new Client({
      baseURL, apiKey: config.apiKey || 'keyless', organization: null, project: null, adminAPIKey: null,
      maxRetries: 0, logLevel: 'off',
      fetch: (url, init) => {
        const headers = new Headers(init?.headers);
        if (!config.apiKey) headers.delete('authorization');
        return connection.fetch(url, { ...init, headers });
      },
    });
    const model = responses ? new OpenAIResponsesModel(client, config.model) : new OpenAIChatCompletionsModel(client, config.model);
    const settings = effort ? { ...request.modelSettings, reasoning: { effort } } : request.modelSettings;
    const modelSettings = responses
      ? { ...settings, store: false, parallelToolCalls: false, providerData: { include: ['reasoning.encrypted_content'] } }
      : settings;
    // Blueprint proposals contain optional fields. Keep local Zod validation authoritative.
    const tools = request.tools.map(tool => tool.type === 'function' ? { ...tool, strict: false } : tool);
    let completed = false;
    const prior = new Set<string>();
    const input = responses || typeof request.input === 'string' ? request.input : request.input.map(item => {
      if (item.type !== 'function_call' && item.type !== 'function_call_result') return item;
      prior.add(item.callId);
      return { ...item, callId: wireIds.get(item.callId) ?? item.callId };
    });
    for await (const event of model.getStreamedResponse({ ...request, input, tools, modelSettings, signal: connection.signal })) {
      if (event.type === 'output_text_delta' && event.delta) connection.progress();
      if (event.type === 'model' && responses) {
        const frame = event.event as ResponseStreamEvent;
        if (hasResponseProgress(frame)) connection.progress();
        if (frame.type === 'response.failed' || frame.type === 'error') throw new AppError('MODEL_PROVIDER', 'OpenAI 未能完成本次请求。', 502);
        if (frame.type === 'response.incomplete' || frame.type === 'response.refusal.delta') throw new AppError('MODEL_OUTPUT', 'OpenAI 未完整生成可用回复。', 422);
      } else if (event.type === 'model') {
        const delta = (event.event as ChatCompletionChunk).choices?.[0]?.delta;
        if (delta && (('reasoning' in delta && delta.reasoning) || delta.tool_calls?.some(call => call.function?.name || call.function?.arguments))) connection.progress();
      }
      if (event.type === 'response_done') {
        if (responses && event.response.providerData?.status !== 'completed') incompleteModelStream();
        const renamed = new Map<string, string>();
        for (const item of event.response.output) {
          if (item.type !== 'function_call' || !prior.has(item.callId)) continue;
          // Keep duplicates within a single turn identical so validation rejects them.
          const id = renamed.get(item.callId) ?? randomUUID();
          renamed.set(item.callId, id);
          wireIds.set(id, item.callId);
          item.callId = id;
        }
        completed = true;
      }
      yield event;
    }
    if (!completed) incompleteModelStream();
  }, responses ? undefined : 'chat-completions'));
}
