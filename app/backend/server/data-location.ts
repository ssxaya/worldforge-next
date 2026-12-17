import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** The cutover marker is local to one installation. Never create a blank replacement for a missing release. */
export function dataLocation(root: string, override?: string): string {
  if (override) return path.resolve(override);
  let name: string;
  try { name = readFileSync(path.join(root, '.worldforge-active'), 'utf8').trim(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return path.join(root, 'data');
    throw error;
  }
  if (!/^data-[a-zA-Z0-9_-]{1,64}$/.test(name)) throw new Error('正式数据目录标记无效，启动已停止。');
  const directory = path.join(root, name);
  const db = path.join(directory, 'worldforge.sqlite');
  if (!lstatSync(directory).isDirectory()) throw new Error('未找到正式数据目录。');
  const stat = lstatSync(db);
  if (!stat.isFile() || stat.size < 100) throw new Error('未找到可用的正式数据库。');
  return directory;
}
