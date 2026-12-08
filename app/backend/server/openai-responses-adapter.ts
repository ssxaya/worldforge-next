import { AppError } from '../core/errors.ts';
import type { ModelAdapter, ModelEvent, ModelRequest } from '../../contracts/demo.ts';
import type { ModelConfig } from './model-adapter.ts';
import { incompleteModelStream, modelFrames } from './model-stream.ts';

type ResponseItem = Record<string, unknown> & {
  type: string; call_id?: string; name?: string; arguments?: string; status?: string;
  content?: { type: string; text?: string }[]; summary?: { text?: string }[]; encrypted_content?: string;
};
type ResponseFrame = {
  type: string; delta?: string; text?: string; arguments?: string; item?: ResponseItem;
  response?: { status?: string; output?: ResponseItem[] };
};
const generationDeltas = new Set([
  'response.output_text.delta', 'response.reasoning_text.delta', 'response.reasoning_summary_text.delta',
  'response.function_call_arguments.delta',
]);

function hasResponseProgress(frame: ResponseFrame) {
  if (frame.type === 'response.output_item.done') {
    const item = frame.item;
    return Boolean(item?.arguments || item?.encrypted_content ||
      (Array.isArray(item?.content) && item.content.some(part => part?.text)) ||
      (Array.isArray(item?.summary) && item.summary.some(part => part?.text)));
  }
  if (frame.type === 'response.function_call_arguments.done') return Boolean(frame.arguments);
  if (['response.output_text.done', 'response.reasoning_text.done', 'response.reasoning_summary_text.done'].includes(frame.type)) return Boolean(frame.text);
  return typeof frame.delta === 'string' && frame.delta.length > 0 && generationDeltas.has(frame.type);
}

function inputFor(request: ModelRequest) {
  return request.messages.flatMap((message): Record<string, unknown>[] => {
    if (message.role === 'system') return [];
    if (message.role === 'tool') return [{ type: 'function_call_output', call_id: message.toolCallId, output: message.content }];
    if (message.continuation?.protocol === 'responses') return message.continuation.parts;
    return [{ role: message.role, content: message.content }];
  });
}

export class OpenAiResponsesAdapter implements ModelAdapter {
  constructor(private config: ModelConfig, private fetcher: typeof fetch = fetch) {}

  async *stream(request: ModelRequest, signal?: AbortSignal): AsyncIterable<ModelEvent> {
    const instructions = request.messages.filter(message => message.role === 'system').map(message => message.content).join('\n\n');
    const body = {
      model: this.config.model, stream: true, store: false, input: inputFor(request),
      ...(instructions ? { instructions } : {}),
      ...(request.tools?.length ? {
        parallel_tool_calls: false, tools: request.tools.map(tool => ({ type: 'function', ...tool, strict: false })),
      } : {}),
    };
    const url = new URL(this.config.baseUrl + '/responses');
    const headers = { Authorization: `Bearer ${this.config.apiKey}` };
    for await (const frame of modelFrames(url, headers, body, signal, this.fetcher, hasResponseProgress)) {
      if (frame === '[DONE]') break;
      if (frame.type === 'error' || frame.type === 'response.failed') throw new AppError('MODEL_PROVIDER', 'OpenAI 未能完成本次请求。', 502);
      if (frame.type === 'response.incomplete' || frame.type === 'response.refusal.delta') throw new AppError('MODEL_OUTPUT', 'OpenAI 未完整生成可用回复，未应用任何修改。', 422);
      if (frame.type === 'response.output_text.delta' && frame.delta) yield { type: 'text', text: frame.delta };
      if (frame.type !== 'response.completed') continue;
      const items = frame.response?.output;
      if (frame.response?.status !== 'completed' || !Array.isArray(items)) incompleteModelStream();
      if (items.some(item => item.type === 'message' && item.content?.some(part => part.type === 'refusal'))) {
        throw new AppError('MODEL_OUTPUT', 'OpenAI 未返回可用回复，未应用任何修改。', 422);
      }
      const calls = items.filter(item => item.type === 'function_call');
      for (const [index, item] of calls.entries()) {
        if (!item.call_id || !item.name || typeof item.arguments !== 'string' || (item.status && item.status !== 'completed')) {
          throw new AppError('MODEL_PROTOCOL', 'OpenAI 返回了未完成的工具调用。', 502);
        }
        yield { type: 'tool', index, id: item.call_id, name: item.name, arguments: item.arguments };
      }
      yield { type: 'done', reason: calls.length ? 'tool_calls' : 'stop', continuation: { protocol: 'responses', parts: items } };
      return;
    }
    incompleteModelStream();
  }
}
