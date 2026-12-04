import { createApplication } from '../../../dist/api/backend/server/http.js';
import { CreationModel } from '../../../dist/api/backend/server/creation-model.js';

const dataDir = process.env.WORLDFORGE_DATA_DIR;
if (!dataDir) throw new Error('Browser tests need an isolated data directory.');
const app = await createApplication({
  dataDir,
  model: new CreationModel(),
  frontendOrigins: (process.env.WORLDFORGE_FRONTEND_ORIGINS ?? '').split(','),
});
app.server.listen(Number(process.env.WORLDFORGE_API_PORT), '127.0.0.1');
process.once('SIGINT', () => void app.close());
process.once('SIGTERM', () => void app.close());
process.on('message', async message => {
  if (message?.type === 'shutdown') { await app.close(); process.disconnect?.(); }
});
