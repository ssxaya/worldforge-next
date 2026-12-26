import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { encodeBytes } from '../../client/wiki.ts';
import { materialPattern, maxFileBytes, maxFiles, maxWorldBytes, partSize } from '../../contracts/space-materials.ts';
import type { Resource, Change } from '../../contracts/workspace.ts';
import { api } from './api.ts';

export const fileName = (file: File) => file.webkitRelativePath || file.name;
export const importPath = (file: File, draft = false) => (draft ? '资料/构思/导入/' : '资料/导入/') + fileName(file);
export function rejected(file: File) {
  if (!materialPattern.test(file.name)) return '暂不支持此格式';
  if (!file.size) return '空文件';
  if (file.size > maxFileBytes) return '超过 100 MB';
  if (fileName(file).length > 491) return '路径过长';
  return '';
}

export function validateUploads(files: File[], pathOverride?: string, draft = false) {
  if (files.length > maxFiles || files.reduce((n, f) => n + f.size, 0) > maxWorldBytes) throw new Error('最多一万份资料，合计 5 GB。');
  const seen = new Set<string>();
  for (const file of files) {
    const path = pathOverride ?? importPath(file, draft);
    if (rejected(file)) throw new Error(file.name + ' · ' + rejected(file));
    if (seen.has(path)) throw new Error('有多个同路径文件，请分别导入。' + path);
    seen.add(path);
  }
}

export async function uploadFiles(files: File[], worldId: string, existing: (Resource & { hash?: string })[], progress: (msg: string) => void, pathOverride?: string, draft = false) {
  validateUploads(files, pathOverride, draft);
  const paths = new Map(existing.map(item => [item.path, item]));
  const changes: Change[] = [];
  const quotes = [];
  for (const [index, file] of files.entries()) {
    const path = pathOverride ?? importPath(file, draft);
    const report = (msg: string) => progress((index + 1) + ' / ' + files.length + ' · ' + file.name + ' · ' + msg);
    const read = async (offset: number) => new Uint8Array(await file.slice(offset, offset + partSize).arrayBuffer());
    report('核对内容');
    const digest = sha256.create();
    for (let offset = 0; offset < file.size; offset += partSize) digest.update(await read(offset));
    const hash = bytesToHex(digest.digest());
    const prior = paths.get(path);
    const id = prior?.id ?? crypto.randomUUID();
    const same = prior && (prior.hash ?? (await api.versions(worldId, id)).versions.find(row => row.version === prior.version)?.hash) === hash;
    if (!same) {
      const query = { worldId, size: file.size, hash };
      let { offset } = await api.spaceUpload({ ...query, offset: 0 });
      while (offset < file.size) {
        report('上传 ' + Math.floor(100 * offset / file.size) + '%');
        const result = await api.spaceUpload({ ...query, offset, content: encodeBytes(await read(offset)) });
        if (result.offset <= offset) throw new Error('上传中断，请重新保存以续传。');
        offset = result.offset;
      }
      const mime = file.type || (/\.pdf$/i.test(file.name) ? 'application/pdf' : /\.docx$/i.test(file.name)
        ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : /\.txt$/i.test(file.name) ? 'text/plain' : 'text/markdown');
      changes.push({ type: 'resource.put', id, worldId, path, space: true, mime, content: '', blobHash: hash });
    }
    quotes.push({ worldId, resourceId: id, path, version: (prior?.version ?? 0) + (same ? 0 : 1), text: '' });
  }
  return { changes, quotes };
}

export async function originalBlob(worldId: string, resourceId: string, version: number, mime: string, total: number) {
  const chunks: BlobPart[] = [];
  for (let offset = 0; offset < total;) {
    const part = await api.spaceRead({ worldId, resourceId, version, format: 'original', offset });
    const bytes = Uint8Array.from(atob(part.content), c => c.charCodeAt(0));
    if (!bytes.length || part.total !== total || part.offset !== offset) throw new Error('原件下载不完整。');
    chunks.push(bytes);
    offset += bytes.length;
  }
  return new Blob(chunks, { type: mime });
}
