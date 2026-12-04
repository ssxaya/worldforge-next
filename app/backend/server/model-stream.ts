import { AppError } from '../core/errors.ts';

const maxFrameSize = 1_000_000;
const maxStreamSize = 4_000_000;

export async function* modelFrames<T>(url: URL, headers: Record<string, string>, request: unknown, signal?: AbortSignal, fetcher: typeof fetch = fetch): AsyncIterable<T | '[DONE]'> {
  const timeout = AbortSignal.timeout(60_000);
  let response: Response;
  try {
    response = await fetcher(url, {
      method: 'POST', redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(request),
    });
  } catch {
    throw new AppError(signal?.aborted ? 'MODEL_ABORTED' : 'MODEL_NETWORK', signal?.aborted ? '模型请求已停止。' : '无法连接模型服务或请求已超时。', 502);
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new AppError('MODEL_HTTP', `模型服务返回 HTTP ${response.status}。`, 502);
  }
  if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
    await response.body?.cancel();
    throw new AppError('MODEL_PROTOCOL', '模型服务未返回预期的流式消息。', 502);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '', pendingReturn = '', bytes = 0;
  try {
    while (true) {
      const chunk = await reader.read();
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
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (!signal?.aborted && timeout.aborted) throw new AppError('MODEL_TIMEOUT', '模型回复超时。材料已保留，可以继续原任务。', 502);
    throw new AppError(signal?.aborted ? 'MODEL_ABORTED' : 'MODEL_NETWORK', signal?.aborted ? '模型请求已停止。' : '模型消息流已中断。', 502);
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function incompleteModelStream(): never {
  throw new AppError('MODEL_TRUNCATED', '模型连接提前中断，可保留现有进度后重试。', 502);
}
