import { execFileSync, fork } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { createConnection } from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = path.resolve(import.meta.dirname, '../..');
const host = '127.0.0.1';
const read = file => readFileSync(file, 'utf8').trim();
const sites = {
  formal: ['正式版', 4317, 4318],
  preview: ['原测试预览版', 4493, 4494],
  latest: ['最新测试版', 4495, 4496],
  sample: ['最新版示例世界', 4495, 4496, '?demo=1'],
  demo: ['独立工作台演示', 4348],
  fog: ['雾海视觉稿', 4348, null, 'fog-sea.html'],
  archive: ['星钟室归档', 4349],
};

export function profile(key, base = root) {
  if (!Object.hasOwn(sites, key)) throw Error('未知的法师塔入口。');
  const [name, port, apiPort, page = ''] = sites[key];
  const site = { name, port, apiPort, page };
  if (!apiPort) {
    const directory = key === 'archive' ? 'demo/2026-11-30_23-27-15' : 'demos/mage-tower-workbench';
    return { ...site, web: path.join(base, directory, 'dist') };
  }
  let dist = path.join(base, 'app/dist');
  let data = path.join(base, 'data-test-local');
  if (key === 'formal' || key === 'preview') {
    const config = path.join(base, '打开法师塔/本机版本.json');
    if (!existsSync(config)) throw Error('缺少本机版本配置，已停止。');
    const pinned = JSON.parse(read(config))[key];
    if (!/^[a-f0-9]{7,40}$/.test(pinned.release)) throw Error('构建编号无效。');
    const valid = key === 'formal'
      ? /^data-[a-zA-Z0-9_-]+$/.test(pinned.data) && pinned.data === read(path.join(base, '.worldforge-active'))
      : /^\.npm-cache\/worldforge-task-storage-preview-[a-zA-Z0-9_-]+$/.test(pinned.data);
    if (!valid) throw Error('资料目录与已记录版本不符，已停止。');
    data = path.join(base, pinned.data);
    dist = path.join(dist, 'preview-' + pinned.release);
    const db = lstatSync(path.join(data, 'worldforge.sqlite'));
    if (!db.isFile() || db.size < 100) throw Error('原数据库不可用，已停止。');
  }
  if (existsSync(data) && (!lstatSync(data).isDirectory() || realpathSync(data) !== path.join(realpathSync(base), path.relative(base, data)))) {
    throw Error('资料目录不能重定向到其他位置。');
  }
  return { ...site, data, web: path.join(dist, 'web'), api: path.join(dist, 'api/backend/server/index.js') };
}

function listening(port) {
  return new Promise(resolve => {
    const socket = createConnection({ host, port });
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => resolve(false));
    socket.setTimeout(1200, () => { socket.destroy(); resolve(true); });
  });
}

async function get(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(2000), redirect: 'error' });
  if (!res.ok) throw Error('无法打开 ' + url);
  return res.text();
}

export async function openSite(site, open) {
  const { port, apiPort, web, page, data, api } = site;
  const origin = 'http://' + host + ':' + port;
  const url = origin + '/' + page;
  const html = read(path.join(web, page.endsWith('.html') ? page : 'index.html'));
  const script = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
  if (!script || !existsSync(path.join(web, script))) throw Error('网页构建不完整。');
  const apiUrl = 'http://' + host + ':' + apiPort;
  const version = api && read(path.resolve(api, '../../../contracts/api.js')).match(/API_VERSION = ['"]([^'"]+)/)?.[1];
  if (api && (!version || !existsSync(api))) throw Error('缺少对应版本的后端程序。');
  async function verify() {
    if (!(await get(url)).includes(script)) throw Error('端口 ' + port + ' 正在运行其他网页或其他版本。');
    if (!api) return;
    const health = JSON.parse(await get(origin + '/api/health'));
    const build = JSON.parse(await get(origin + '/web-version.json'));
    if (health.status !== 'ok' || health.apiVersion !== version || build.buildId !== JSON.parse(read(path.join(web,'web-version.json'))).buildId) {
      throw Error('网页版本或后端版本不匹配，已停止打开。');
    }
    const pid = Number(read(path.join(data, 'app.lock')));
    if (!Number.isSafeInteger(pid) || pid <= 0) throw Error('无法核实数据目录。');
    process.kill(pid, 0);
  }
  console.log(site.name, url);
  if (await listening(port)) {
    await verify();
    open(url);
    return;
  }
  if (api && await listening(apiPort)) throw Error('后端端口 ' + apiPort + ' 已被占用，请核对已有服务。');
  let child, webServer, closing;
  function close() {
    return closing ??= (async () => {
      if (child?.connected) child.send({ type: 'shutdown' }, () => {});
      await webServer?.close();
    })();
  }
  try {
    if (api) {
      console.log('资料目录', data);
      child = fork(api, [], { cwd: path.join(root,'app'), windowsHide:true, env: { ...process.env,
        WORLDFORGE_API_PORT:String(apiPort), WORLDFORGE_WEB_PORT:String(port), WORLDFORGE_DATA_DIR:data,
        WORLDFORGE_FRONTEND_ORIGINS:origin + ',http://localhost:' + port } });
      child.once('exit', () => {
        if (!closing) {
          console.error('后端已退出，请检查启动信息。');
          process.exitCode = 1;
          void close();
        }
      });
      for (let attempt = 0; !await listening(apiPort); attempt++) {
        if (closing || attempt >= 150) throw Error('后端未能启动。');
        await sleep(200);
      }
      if (closing || Number(read(path.join(data,'app.lock'))) !== child.pid) throw Error('后端与资料目录不匹配。');
    }
    const { preview } = await import('vite');
    webServer = await preview({
      configFile: api ? path.join(root,'app/frontend/vite.config.ts') : false,
      root: path.dirname(web), build: { outDir: web },
      preview: { host, port, strictPort: true, open: false, ...(api ? { proxy: { '/api': { target: apiUrl, changeOrigin:true } } } : {}) },
    });
    await verify();
    open(url);
    console.log('服务已启动。请保留此窗口，按 Ctrl+C 关闭本次启动的服务。');
    return close;
  } catch (error) {
    await close();
    throw error;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const site = profile(process.argv[2]);
    if (process.env.WORLDFORGE_LAUNCHER_CHECK === '1') {
      console.log(site.name, site.port, site.page, read(path.join(site.web,'index.html')).includes('WorldForge'));
    } else {
      const close = await openSite(site, url => execFileSync('rundll32.exe', ['url.dll,FileProtocolHandler', url]));
      if (close) process.once('SIGINT', close);
    }
  } catch (e) {
    console.error('打开失败。', e.message);
    process.exitCode = 1;
  }
}
