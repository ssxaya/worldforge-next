import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const root = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.WORLDFORGE_WEB_PORT ?? process.env.PORT ?? 4317);
const listener = { host: '127.0.0.1', port, strictPort: true };
const apiTarget = process.env.WORLDFORGE_API_URL ?? `http://127.0.0.1:${process.env.WORLDFORGE_API_PORT ?? 4318}`;
const proxy = { '/api': { target: apiTarget, changeOrigin: true } };
const buildId = randomUUID();

export default defineConfig({
  root,
  define: { __WEB_BUILD__: JSON.stringify(buildId) },
  plugins: [react(), tailwindcss(), {
    name: 'web-version', apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'web-version.json', source: JSON.stringify({ buildId }) });
    },
  }],
  resolve: { alias: { '@': path.join(root, 'src') } },
  build: { outDir: '../dist/web', emptyOutDir: true },
  server: { ...listener, proxy, fs: { allow: [root, path.resolve(root, '..')] } },
  preview: {
    ...listener,
    proxy,
    headers: {
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    },
  },
});
