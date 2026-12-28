import { AppError } from '../core/errors.ts';
import type { ModelAdapter, ModelEvent, ModelRequest } from './native-model.ts';
import type { ModelConfig } from './creation-model.ts';
import { incompleteModelStream, modelFrames } from './model-stream.ts';

type ClaudeBlock = Record<string, unknown> & { type: string; id?: string; name?: string; input?: object; text?: string; thinking?: string; signature?: string };
type ClaudeFrame = {
  message?: {usage?:{input_tokens?:number;cache_read_input_tokens?:number;cache_creation_input_tokens?:number}};
  usage?: {output_tokens?:number};
  type: string;
  index?: number;
  content_block?: ClaudeBlock;
  delta?: { type?: string; text?: string; partial_json?: string; thinking?: string; signature?: string; stop_reason?: string };
};

function hasClaudeProgress(frame: ClaudeFrame) {
  if (frame.type === 'content_block_start') {
    const block = frame.content_block;
    return Boolean(block?.text || block?.thinking || block?.name);
  }
  if (frame.type === 'content_block_delta') {
    const delta = frame.delta;
    return Boolean(delta?.text || delta?.thinking || delta?.partial_json || delta?.signature);
  }
  return false;
}

function messagesFor(request: ModelRequest) {
  return request.messages.filter(message => message.role !== 'system').map(message => {
    if (message.role === 'tool') {
      return { role: 'user', content: [{ type: 'tool_result', tool_use_id: message.toolCallId, content: message.content }] };
    }
    if (message.role === 'assistant' && message.continuation?.protocol === 'anthropic') {
      return { role: 'assistant', content: message.continuation.parts };
    }
    return { role: message.role, content: message.content };
  });
}

export class ClaudeAdapter implements ModelAdapter {
  constructor(private config: ModelConfig, private fetcher: typeof fetch = fetch, private effort?: 'low' | 'medium' | 'high') {}

  async *stream(request: ModelRequest, signal?: AbortSignal): AsyncIterable<ModelEvent> {
    const system = request.messages.filter(message => message.role === 'system').map(message => message.content).join('\n\n');
    const body = {
      ...(this.effort ? { output_config: { effort: this.effort } } : {}),
      model: this.config.model, max_tokens: 16_384, stream: true,
      ...(system ? { system } : {}), messages: messagesFor(request),
      ...(request.tools?.length ? { tools: request.tools.map(({ parameters, ...tool }) => ({ ...tool, input_schema: parameters })) } : {}),
    };
    const url = new URL(this.config.baseUrl + '/messages');
    const headers = { 'x-api-key': this.config.apiKey, 'anthropic-version': '2023-06-01' };
    const blocks = new Map<number, { content: ClaudeBlock; arguments: string }>();
    let reason: string | undefined;
    let initial: NonNullable<ClaudeFrame['message']>['usage'], output:number|undefined;
    for await (const frame of modelFrames(url, headers, body, signal, this.fetcher, hasClaudeProgress)) {
      if(frame.type==='message_start') initial=frame.message?.usage;
      if(frame.type==='message_delta') output=frame.usage?.output_tokens ?? output;
      if (frame.type === 'error') throw new AppError('MODEL_PROVIDER', '模型服务报告执行失败。', 502);
      if (frame.type === 'message_delta') reason = frame.delta?.stop_reason ?? reason;
      if (frame.type === 'message_stop') {
        if (!reason) incompleteModelStream();
        if (reason !== 'end_turn' && reason !== 'tool_use' && reason !== 'stop_sequence') {
          throw new AppError('MODEL_OUTPUT', 'Claude 未完整生成可用回复，未应用任何修改。', 422);
        }
        const parts = [...blocks.entries()].sort(([a], [b]) => a - b).map(([, block]) => block.content);
        const usage = initial?.input_tokens !== undefined && output !== undefined ?
          {input:initial.input_tokens+(initial.cache_read_input_tokens??0)+(initial.cache_creation_input_tokens??0),
            output,cached:initial.cache_read_input_tokens} : undefined;
        yield { type: 'done', usage, reason: reason === 'tool_use' ? 'tool_calls' : 'stop', continuation: { protocol: 'anthropic', parts } };
        return;
      }
      if (typeof frame.index !== 'number') continue;
      const index = frame.index;
      if (frame.type === 'content_block_start' && frame.content_block) {
        const content = { ...frame.content_block };
        blocks.set(index, { content, arguments: '' });
        if (content.type === 'text' && content.text) yield { type: 'text', text: content.text };
      }
      const block = blocks.get(index);
      if (!block) continue;
      if (frame.type === 'content_block_delta' && frame.delta) {
        const delta = frame.delta;
        if (delta.type === 'text_delta' && delta.text) {
          block.content.text = (block.content.text ?? '') + delta.text;
          yield { type: 'text', text: delta.text };
        }
        if (delta.type === 'input_json_delta') block.arguments += delta.partial_json ?? '';
        if (delta.type === 'thinking_delta') block.content.thinking = (block.content.thinking ?? '') + (delta.thinking ?? '');
        if (delta.type === 'signature_delta') block.content.signature = (block.content.signature ?? '') + (delta.signature ?? '');
      }
      if (frame.type === 'content_block_stop' && block.content.type === 'tool_use') {
        if (!block.content.id || !block.content.name) throw new AppError('MODEL_PROTOCOL', 'Claude 返回了无效的工具调用。', 502);
        try { if (block.arguments) block.content.input = JSON.parse(block.arguments) as object; }
        catch { throw new AppError('MODEL_PROTOCOL', 'Claude 返回的工具参数不完整。', 502); }
        yield { type: 'tool', id: block.content.id, name: block.content.name, arguments: JSON.stringify(block.content.input ?? {}) };
      }
    }
    incompleteModelStream();
  }
}
