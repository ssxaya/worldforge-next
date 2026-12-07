import { AppError } from '../core/errors.ts';

const maxFrameSize = 1_000_000;
const maxStreamSize = 4_000_000;
const defaultTimeouts = { idleMs: 90_000, totalMs: 360_000 };

async function unsupportedTools(response: Response, request: unknown) {
  if (![400, 422].includes(response.status) || !request || typeof request !== 'object' || !('tools' in request) || !response.body) return false;
  const reader = response.body.getReader();
  try {
    const { value } = await reader.read();
    const text = new TextDecoder().decode(value?.subarray(0, 4096));
    return /(?:unsupported|not supported|not available|does not support).{0,80}(?:\btools?\b|tool[_ ]call|function[_ ]call)|(?:\btools?\b|tool[_ ]call|function[_ ]call).{0,80}(?:unsupported|not supported|not available)/is.test(text);
  } catch { return false; }
  finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

export async function* modelFrames<T>(url: URL, headers: Record<string, string>, request: unknown, signal?: AbortSignal,
  fetcher: typeof fetch = fetch, timeouts = defaultTimeouts): AsyncIterable<T | '[DONE]'> {
  const idle = new AbortController();
  let idleTimer = setTimeout(() => idle.abort(), timeouts.idleMs);
  const total = new AbortController();
  const totalTimer = setTimeout(() => total.abort(), timeouts.totalMs);
  const combined = AbortSignal.any(signal ? [signal, idle.signal, total.signal] : [idle.signal, total.signal]);
  let connected = false;
  try {
    const response = await fetcher(url, {
      method: 'POST', redirect: 'error', signal: combined,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(request),
    });
    connected = true;
    const received = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => idle.abort(), timeouts.idleMs);
    };
    received();
    if (!response.ok) {
      const unsupported = await unsupportedTools(response, request);
      combined.throwIfAborted();
      if (unsupported) throw new AppError('MODEL_TOOL_UNSUPPORTED', '当前模型连接不支持工具调用。', 422);
      if (!response.body?.locked) await response.body?.cancel();
      if (response.status === 401) throw new AppError('MODEL_HTTP', '模型服务返回 HTTP 401。请更新该服务的模型连接设置。', 502);
      throw new AppError('MODEL_HTTP', `模型服务返回 HTTP ${response.status}。`, 502);
    }
    if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
      await response.body?.cancel();
      throw new AppError('MODEL_PROTOCOL', '模型服务未返回预期的流式消息。', 502);
    }
    yield* readFrames<T>(response.body, received, combined);
  } catch (error) {
    if (signal?.aborted) throw new AppError('MODEL_ABORTED', '模型请求已停止。', 502);
    if (total.signal.aborted || idle.signal.aborted) throw new AppError('MODEL_TIMEOUT', total.signal.aborted
      ? '本次模型回复已达到总时长上限。'
      : '模型连接长时间未收到新数据。', 502);
    if (error instanceof AppError) throw error;
    throw new AppError('MODEL_NETWORK', connected ? '模型消息流已中断。' : '无法连接模型服务。', 502);
  } finally {
    clearTimeout(idleTimer);
    clearTimeout(totalTimer);
  }
}

async function* readFrames<T>(body: ReadableStream<Uint8Array>, received: () => void, signal: AbortSignal): AsyncIterable<T | '[DONE]'> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '', pendingReturn = '', bytes = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      signal.throwIfAborted();
      if (chunk.value?.byteLength) received();
      bytes += chunk.value?.byteLength ?? 0;
      if (bytes > maxStreamSize) throw new AppError('MODEL_PROTOCOL', '模型回复超过大小限制。', 502);
      let decoded = pendingReturn + decoder.decode(chunk.value, { stream: !chunk.done });
      pendingReturn = !chunk.done && decoded.endsWith('\r') ? '\r' : '';
      if (pendingReturn) decoded = decoded.slice(0, -1);
      buffer += decoded.replace(/\r\n?/g, '\n');
      let boundary: number;
      while ((boundary = buffer.indexOf('\n\n')) >= 0) {
        if (boundary > maxFrameSize) throw new AppError('MODEL_PROTOCOL', '模型服务的单条消息过大。', 502);
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const data = frame.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
        if (!data) continue;
        if (data === '[DONE]') { yield data; return; }
        let payload: T;
        try { payload = JSON.parse(data) as T; }
        catch { throw new AppError('MODEL_PROTOCOL', '模型服务返回了无效的消息。', 502); }
        if (!payload || typeof payload !== 'object') throw new AppError('MODEL_PROTOCOL', '模型服务返回了无效的消息。', 502);
        yield payload;
      }
      if (buffer.length > maxFrameSize) throw new AppError('MODEL_PROTOCOL', '模型服务的单条消息过大。', 502);
      if (chunk.done) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function incompleteModelStream(): never {
  throw new AppError('MODEL_TRUNCATED', '模型连接提前中断，可保留现有进度后重试。', 502);
}
