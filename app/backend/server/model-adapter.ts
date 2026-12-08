import { AppError } from '../core/errors.ts';
import type { ModelProvider } from '../../contracts/creation-chat.ts';
import type { ModelAdapter, ModelEvent, ModelRequest } from '../../contracts/demo.ts';
import { incompleteModelStream, modelFrames } from './model-stream.ts';

export interface ModelConfig { provider?: ModelProvider; baseUrl: string; apiKey: string; model: string }

type ChatDelta = {
  content?: string | null;
  reasoning_content?: string | null;
  tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[];
};
type ChatFrame = { error?: unknown; choices?: { delta?: ChatDelta; finish_reason?: string | null }[] };

function hasChatProgress(frame: ChatFrame) {
  const delta = frame.choices?.[0]?.delta;
  return Boolean(delta?.content || delta?.reasoning_content ||
    (Array.isArray(delta?.tool_calls) && delta.tool_calls.some(call => call?.function?.name || call?.function?.arguments)));
}

export class OpenAiCompatibleAdapter implements ModelAdapter {
  constructor(private config: ModelConfig, private fetcher: typeof fetch = fetch) {}

  async *stream(request: ModelRequest, signal?: AbortSignal): AsyncIterable<ModelEvent> {
    let url: URL;
    try { url = new URL(this.config.baseUrl); }
    catch { throw new AppError('MODEL_CONFIG', '模型地址格式无效。'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      throw new AppError('MODEL_CONFIG', '模型地址必须是有效的 HTTP 或 HTTPS 服务地址。');
    }
    const pathname = url.pathname.replace(/\/+$/, '');
    url.pathname = pathname.endsWith('/chat/completions') ? pathname : pathname + '/chat/completions';
    const body = {
      model: this.config.model, stream: true,
      messages: request.messages.map(({ toolCallId, toolCalls, continuation, ...message }) => ({
        ...message, ...(toolCallId ? { tool_call_id: toolCallId } : {}), ...(toolCalls?.length ? { tool_calls: toolCalls } : {}),
        ...(continuation?.protocol === 'openai' ? { reasoning_content: continuation.reasoning } : {}),
      })),
      ...(request.tools?.length ? { tools: request.tools.map(tool => ({ type: 'function', function: tool })) } : {}),
    };
    const headers: Record<string, string> = {};
    if (this.config.apiKey) headers.Authorization = `Bearer ${this.config.apiKey}`;
    let reason: string | undefined, reasoning = '', sawTool = false;
    for await (const frame of modelFrames(url, headers, body, signal, this.fetcher, hasChatProgress)) {
      if (frame === '[DONE]') {
        if (!sawTool) reason ??= 'stop';
        break;
      }
      if (frame.error) throw new AppError('MODEL_PROVIDER', '模型服务报告执行失败。', 502);
      const choice = frame.choices?.[0];
      const delta = choice?.delta;
      if (typeof delta?.content === 'string' && delta.content) yield { type: 'text', text: delta.content };
      if (typeof delta?.reasoning_content === 'string') reasoning += delta.reasoning_content;
      if (Array.isArray(delta?.tool_calls)) {
        for (const [position, tool] of delta.tool_calls.entries()) {
          if (!tool || typeof tool !== 'object') throw new AppError('MODEL_PROTOCOL', '模型返回的工具调用无效。', 502);
          sawTool = true;
          yield { type: 'tool', index: Number.isInteger(tool.index) ? tool.index! : position, id: tool.id, name: tool.function?.name, arguments: tool.function?.arguments ?? '' };
        }
      }
      if (choice?.finish_reason) reason = choice.finish_reason;
    }
    if (!reason) incompleteModelStream();
    if (reason !== 'stop' && reason !== 'tool_calls') throw new AppError('MODEL_OUTPUT', '模型未完整生成可用回复，未应用任何修改。', 422);
    yield { type: 'done', reason, ...(reasoning ? { continuation: { protocol: 'openai', reasoning } } : {}) };
  }
}
