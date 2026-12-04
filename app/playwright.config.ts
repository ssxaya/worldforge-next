import { defineConfig } from '@playwright/test';

const preview = process.env.WORLDFORGE_DEMO_COPY_URL;

export default defineConfig({
  outputDir: './test-results/browser',
  testDir: './tests/browser/demo-copy',
  workers: 1,
  timeout: 45_000,
  use: { channel: 'msedge', headless: true, baseURL: preview ?? 'http://127.0.0.1:4329', trace: 'retain-on-failure' },
  webServer: preview ? undefined : {
    command: 'npm run start:web',
    url: 'http://127.0.0.1:4329',
    reuseExistingServer: false,
    env: { WORLDFORGE_WEB_PORT: '4329' },
  },
});
