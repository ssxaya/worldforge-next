import { countUsage, currentRun, logEvent } from './agent-log.ts';
import { _iterSSEMessages } from 'openai/core/streaming';
import { AppError } from '../core/errors.ts';

const maxFrameSize = 1_000_000;
export const maxStreamSize = 4_000_000;
// Chat gateways repeat IDs, timestamps and model metadata for each token.
// Bound the transport separately from the decoded chat deltas.
const maxChatTransportSize = 32_000_000;
const idleMs = 90_000;

function wireEffort(body: unknown): { field: string; value: string | number } | undefined {
  if (typeof body !== 'string') return;
  try {
    const payload = JSON.parse(body);
    if (payload.reasoning?.effort) return { field: 'reasoning.effort', value: payload.reasoning.effort };
    if (payload.reasoning_effort) return { field: 'reasoning_effort', value: payload.reasoning_effort };
    if (payload.output_config?.effort) return { field: 'output_config.effort', value: payload.output_config.effort };
    const thinking = payload.generationConfig?.thinkingConfig;
    if (thinking?.thinkingLevel) return { field: 'thinkingLevel', value: thinking.thinkingLevel };
    if (thinking?.thinkingBudget !== undefined) return { field: 'thinkingBudget', value: thinking.thinkingBudget };
  } catch { /* A non-JSON request cannot be classified. */ }
}

async function unsupportedParameter(response: Response, hasTools: boolean, field?: string) {
  if (![400, 422].includes(response.status) || (!hasTools && !field) || !response.body) return;
  const reader = response.body.getReader();
  try {
    const { value } = await reader.read();
    const text = new TextDecoder().decode(value?.subarray(0, 4096));
    const unsupported = /unsupported|not supported|not available|does not support|unknown parameter|unrecognized|extra inputs are not permitted/i;
    if (field && !/\btools?\b|tool[_ ]call|function[_ ]call/i.test(text)) {
      const index = text.toLowerCase().indexOf(field.toLowerCase());
      if (index !== -1 && unsupported.test(text.slice(Math.max(0, index - 120), index + 120))) return 'effort';
    }
    if (hasTools && /(?:unsupported|not supported|not available|does not support).{0,80}(?:\btools?\b|tool[_ ]call|function[_ ]call)|(?:\btools?\b|tool[_ ]call|function[_ ]call).{0,80}(?:unsupported|not supported|not available)/is.test(text)) return 'tools';
  } catch { return; }
  finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

type Connection = { fetch: typeof fetch; signal: AbortSignal; progress: () => void };

export async function* modelConnection<T>(signal: AbortSignal | undefined, fetcher: typeof fetch, hasTools: boolean,
  run: (connection: Connection) => AsyncIterable<T>, protocol?: 'chat-completions'): AsyncIterable<T> {
  const idle = new AbortController();
  const combined = signal ? AbortSignal.any([signal, idle.signal]) : idle.signal;
  let timer = setTimeout(() => idle.abort(), idleMs);
  function progress() {
    clearTimeout(timer);
    timer = setTimeout(() => idle.abort(), idleMs);
  }
  let connected = false;
  const started = Date.now();
  const runLog = currentRun();
  const bytesBefore = runLog?.bytesReceived ?? 0;
  // The client wraps fetch errors. Keep the sanitized provider error for the task.
  let failure: AppError | undefined;
  const guardedFetch: typeof fetch = async (url, init) => {
    const requestSignal = init?.signal ? AbortSignal.any([combined, init.signal]) : combined;
    requestSignal.throwIfAborted();
    const effort = wireEffort(init?.body);
    if (runLog) logEvent('effort', { request: runLog.requests, sent: effort ?? null });
    countUsage({httpAttempts:1,bytesSent:typeof init?.body==='string' ? Buffer.byteLength(init.body) : 0});
    const response = await fetcher(url, { ...init, signal: requestSignal, redirect: 'error' });
    connected = true;
    if (runLog) runLog.httpStatus = response.status;
    logEvent('http', { status: response.status });
    if (!response.ok) {
      const unsupported = await unsupportedParameter(response, hasTools, effort?.field);
      if (!response.body?.locked) await response.body?.cancel();
      failure = unsupported === 'effort' ? new AppError('MODEL_EFFORT_UNSUPPORTED', '服务拒绝了推理参数。', 502)
        : unsupported === 'tools' ? new AppError('MODEL_TOOL_UNSUPPORTED', '当前模型连接不支持工具调用。', 422)
        : new AppError('MODEL_HTTP', `模型服务返回 HTTP ${response.status}。${response.status === 401 ? '请更新该服务的模型连接设置。' : ''}`, 502);
      throw failure;
    }
    if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
      await response.body?.cancel();
      failure = new AppError('MODEL_PROTOCOL', '模型服务未返回预期的流式消息。', 502);
      throw failure;
    }
    let bytes = 0;
    const bounded = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        bytes += chunk.byteLength;
        if (runLog) runLog.bytesReceived += chunk.byteLength;
        if (bytes > (protocol === 'chat-completions' ? maxChatTransportSize : maxStreamSize)) {
          throw new AppError('MODEL_PROTOCOL', '模型消息流超过传输大小限制。', 502);
        }
        controller.enqueue(chunk);
      },
    }), { signal: requestSignal });
    return new Response(bounded, { headers: response.headers });
  };
  try {
    for await (const event of run({ fetch: guardedFetch, signal: combined, progress })) {
      combined.throwIfAborted();
      yield event;
    }
    combined.throwIfAborted();
  } catch (error) {
    if (signal?.aborted) throw new AppError('MODEL_ABORTED', '模型请求已停止。', 502);
    if (idle.signal.aborted) throw new AppError('MODEL_TIMEOUT', '模型长时间未返回新的生成内容。', 502);
    if (failure) throw failure;
    if (error instanceof AppError) throw error;
    throw new AppError('MODEL_NETWORK', connected ? '模型消息流已中断。' : '无法连接模型服务。', 502);
  } finally {
    clearTimeout(timer);
    idle.abort();
    if (runLog) logEvent('stream_end', {
      bytesReceived: runLog.bytesReceived - bytesBefore, elapsedMs: Math.max(0, Date.now() - started),
    });
  }
}

export async function* modelFrames<T>(url: URL, headers: Record<string, string>, request: object, signal: AbortSignal | undefined,
  fetcher: typeof fetch, isProgress: (frame: T) => boolean): AsyncIterable<T> {
  yield* modelConnection(signal, fetcher, 'tools' in request, async function* (connection) {
    const response = await connection.fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(request),
    });
    for await (const frame of readFrames<T>(response, new AbortController())) {
      if (isProgress(frame)) connection.progress();
      yield frame;
    }
  });
}

// Use the SDK's SSE decoder for signed provider blocks and non-standard chat gateways.
export async function* readFrames<T>(response: Response, controller: AbortController, onDone?: () => void) {
  for await (const { data } of _iterSSEMessages(response, controller)) {
    if (!data) continue;
    if (data === '[DONE]') { onDone?.(); return; }
    if (data.length > maxFrameSize) throw new AppError('MODEL_PROTOCOL', '模型服务的单条消息过大。', 502);
    let payload: T;
    try { payload = JSON.parse(data) as T; }
    catch { throw new AppError('MODEL_PROTOCOL', '模型服务返回了无效的消息。', 502); }
    if (!payload || typeof payload !== 'object') throw new AppError('MODEL_PROTOCOL', '模型服务返回了无效的消息。', 502);
    yield payload;
  }
}

export function incompleteModelStream(): never {
  throw new AppError('MODEL_TRUNCATED', '模型连接提前中断，可保留现有进度后重试。', 502);
}
