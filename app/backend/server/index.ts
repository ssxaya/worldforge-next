import path from 'node:path';
import { dataLocation } from './data-location.ts';
import { fileURLToPath } from 'node:url';
import { createApplication } from './http.ts';
import { CreationModel } from './creation-model.ts';
import { windowsModelCredentials } from './model-credentials.ts';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), import.meta.url.endsWith('.ts') ? '../..' : '../../../..');
const dataDir = dataLocation(path.resolve(appDir, '..'), process.env.WORLDFORGE_DATA_DIR);
const port = Number(process.env.WORLDFORGE_API_PORT ?? process.env.PORT ?? 4318);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT 必须是有效端口号。');
const model = process.platform === 'win32' ? new CreationModel(windowsModelCredentials(dataDir)) : undefined;
const app = await createApplication({ dataDir, model, frontendOrigins: (process.env.WORLDFORGE_FRONTEND_ORIGINS ?? 'http://127.0.0.1:4317,http://localhost:4317').split(',').filter(Boolean), tickMs: Number(process.env.WORLDFORGE_DEMO_TICK_MS ?? 30) });
app.server.on('error', async (error) => {
  console.error(error instanceof Error ? error.message : '服务启动失败');
  try { await app.close(); }
  finally { process.exitCode = 1; if (process.connected) process.disconnect(); }
});
app.server.listen(port, '127.0.0.1', () => {
  const address = app.server.address();
  console.log(`WorldForge API S1.2: http://127.0.0.1:${typeof address === 'object' ? address?.port : port}`);
  console.log('后端接口已启动。按 Ctrl+C 关闭；未完成任务下次打开后需手动继续。');
});
let closing = false;
const stop = async () => {
  if (closing) return;
  closing = true;
  await app.close();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
if (process.send) process.on('message', message => {
  if (message && typeof message === 'object' && 'type' in message && message.type === 'shutdown') {
    stop().finally(() => { if (process.connected) process.disconnect(); });
  }
});
