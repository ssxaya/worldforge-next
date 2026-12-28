import { AppError } from '../core/errors.ts';
import type { ModelAdapter, ModelEvent, ModelRequest } from './native-model.ts';
import type { ModelConfig } from './creation-model.ts';
import { incompleteModelStream, modelFrames } from './model-stream.ts';

type GeminiPart = Record<string, unknown> & { text?: string; thought?: boolean; functionCall?: { id?: string; name?: string; args?: object } };
type GeminiFrame = {
  usageMetadata?: {promptTokenCount:number;candidatesTokenCount:number;cachedContentTokenCount?:number;thoughtsTokenCount?:number};
  error?: unknown;
  promptFeedback?: { blockReason?: string };
  candidates?: { finishReason?: string; content?: { parts?: GeminiPart[] } }[];
};

function hasGeminiProgress(frame: GeminiFrame) {
  const parts = frame.candidates?.[0]?.content?.parts;
  return Array.isArray(parts) && parts.some(part => part?.text || part?.functionCall?.name);
}

function contentsFor(request: ModelRequest) {
  const calls = new Map<string, { name: string; providerId?: string }>();
  const contents: { role: 'user' | 'model'; parts: Record<string, unknown>[] }[] = [];
  for (const message of request.messages) {
    if (message.role === 'system') continue;
    if (message.role === 'assistant' && message.continuation?.protocol === 'google') {
      for (const [index, part] of message.continuation.parts.entries()) {
        const call = (part as GeminiPart).functionCall;
        if (call?.name) calls.set(call.id ?? 'worldforge-generated-' + index, { name: call.name, providerId: call.id });
      }
      contents.push({ role: 'model', parts: message.continuation.parts });
    } else if (message.role === 'tool') {
      const call = message.toolCallId && calls.get(message.toolCallId);
      if (!call) throw new AppError('MODEL_PROTOCOL', 'Gemini 工具结果没有对应的调用。', 502);
      contents.push({ role: 'user', parts: [{ functionResponse: {
        name: call.name, ...(call.providerId ? { id: call.providerId } : {}), response: { result: message.content },
      } }] });
    } else {
      const role = message.role === 'assistant' ? 'model' : 'user';
      const previous = contents.at(-1);
      if (previous?.role === role && previous.parts.every(part => 'text' in part)) previous.parts.push({ text: message.content });
      else contents.push({ role, parts: [{ text: message.content }] });
    }
  }
  return contents;
}

export class GeminiAdapter implements ModelAdapter {
  constructor(private config: ModelConfig, private fetcher: typeof fetch = fetch,
    private thinking?: { thinkingLevel: string } | { thinkingBudget: number }) {}

  async *stream(request: ModelRequest, signal?: AbortSignal): AsyncIterable<ModelEvent> {
    const modelId = this.config.model.replace(/^models\//, '');
    if (!/^[\w.-]+$/.test(modelId)) throw new AppError('MODEL_CONFIG', 'Gemini 模型名称应填写模型 ID。', 422);
    const url = new URL(`${this.config.baseUrl}/models/${modelId}:streamGenerateContent?alt=sse`);
    const system = request.messages.filter(message => message.role === 'system').map(message => ({ text: message.content }));
    const body = {
      ...(this.thinking ? { generationConfig: { thinkingConfig: this.thinking } } : {}),
      ...(system.length ? { systemInstruction: { parts: system } } : {}), contents: contentsFor(request),
      ...(request.tools?.length ? { tools: [{ functionDeclarations: request.tools.map(({ parameters, ...tool }) => ({ ...tool, parametersJsonSchema: parameters })) }] } : {}),
    };
    const parts: GeminiPart[] = [];
    let reason: string | undefined;
    let totals:GeminiFrame['usageMetadata'];
    for await (const frame of modelFrames(url, { 'x-goog-api-key': this.config.apiKey }, body, signal, this.fetcher, hasGeminiProgress)) {
      totals = frame.usageMetadata ?? totals;
      if (frame.error || frame.promptFeedback?.blockReason) throw new AppError('MODEL_PROVIDER', 'Gemini 未能完成本次请求。', 502);
      const candidate = frame.candidates?.[0];
      for (const part of candidate?.content?.parts ?? []) {
        const index = parts.push(part) - 1;
        if (part.text && !part.thought) yield { type: 'text', text: part.text };
        if (part.functionCall?.name) yield {
          type: 'tool', id: part.functionCall.id ?? 'worldforge-generated-' + index, name: part.functionCall.name,
          arguments: JSON.stringify(part.functionCall.args ?? {}),
        };
      }
      if (candidate?.finishReason) reason = candidate.finishReason;
    }
    if (!reason) incompleteModelStream();
    if (reason !== 'STOP') throw new AppError('MODEL_OUTPUT', 'Gemini 未完整生成可用回复，未应用任何修改。', 422);
    const usage = totals && {input:totals.promptTokenCount,output:totals.candidatesTokenCount+(totals.thoughtsTokenCount??0),
      cached:totals.cachedContentTokenCount};
    yield { type: 'done', usage, reason: parts.some(part => part.functionCall) ? 'tool_calls' : 'stop', continuation: { protocol: 'google', parts } };
  }
}
