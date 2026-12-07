import { defineConfig } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const url = 'http://127.0.0.1:4321';
const api = 'http://127.0.0.1:4322';
const data = mkdtempSync(path.join(tmpdir(), 'worldforge-reconnect-'));
export default defineConfig({
  testDir: './tests/browser/formal',
  outputDir: './test-results/business', workers: 1, timeout: 45_000,
  use: { channel: 'msedge', headless: true, baseURL: url, viewport: { width: 1440, height: 1000 }, actionTimeout: 8_000, trace: 'retain-on-failure' },
  projects: [
    { name: 'fresh-database', testMatch: 'reconnected-read.spec.ts' },
    { name: 'business', testIgnore: 'reconnected-read.spec.ts', dependencies: ['fresh-database'] },
  ],
  webServer: [
    { command: 'node tests/browser/fixtures/start-formal-api.mjs', url: api + '/api/health', reuseExistingServer: false,
      env: { WORLDFORGE_API_PORT: '4322', WORLDFORGE_FRONTEND_ORIGINS: url, WORLDFORGE_DATA_DIR: data } },
    { command: 'npm run start:web', url, reuseExistingServer: false,
      env: { WORLDFORGE_WEB_PORT: '4321', WORLDFORGE_API_URL: api } },
  ],
});
