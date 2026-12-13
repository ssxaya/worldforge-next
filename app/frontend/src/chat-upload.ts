import type { WorkspaceCommand } from '../../contracts/workspace.ts';
import { command } from '../../client/wiki.ts';
import { api } from './api.ts';
import type { Quote } from './hooks/use-creation-chat.ts';
import { importPath, rejected, uploadFiles } from './space-upload.ts';
import { emptyState, saveWorkspace } from './workspace-data.ts';

export class ChatFileConflict extends Error {}

export type ChatUpload = {
  files: File[];
  progress: string;
  failure?: string;
  retryable?: boolean;
  prepared?: { command: WorkspaceCommand; quotes: Quote[] };
};

export async function prepareChatUpload(worldId: string, files: File[], current: Quote[], limit: number,
  progress: (text: string) => void) {
  const paths = new Set<string>();
  for (const file of files) {
    const reason = rejected(file);
    if (reason) throw new ChatFileConflict(file.name + ' · ' + reason);
    const path = importPath(file);
    if (paths.has(path)) throw new ChatFileConflict('有多个同名文件，请分别导入。' + path);
    paths.add(path);
  }
  const listing = await api.files(worldId);
  const existing = new Map(listing.files.map(file => [file.path, file]));
  const quoted = new Map(current.map(quote => [quote.resourceId, quote]));
  let count = current.length;
  for (const path of paths) {
    const prior = existing.get(path);
    const quote = prior && quoted.get(prior.id);
    if (!quote) count++;
    else if (quote.start !== undefined || quote.version !== prior.version) {
      throw new ChatFileConflict(path + ' 已引用选段或其他版本，请先核对并移除该引用。');
    }
  }
  if (count > limit) throw new ChatFileConflict('本轮最多引用 ' + limit + ' 份资料，请减少所选文件。');
  const uploaded = await uploadFiles(files, worldId, listing.files, progress);
  for (const item of uploaded.quotes) {
    const old = quoted.get(item.resourceId);
    if (old && old.version !== item.version) throw new ChatFileConflict(item.path + ' 已引用旧版，请先移除旧引用再上传新版。');
  }
  return { command: command({ ...emptyState, revision: listing.revision }, worldId, uploaded.changes), quotes: uploaded.quotes };
}

export async function saveChatUpload(worldId: string, prepared: NonNullable<ChatUpload['prepared']>) {
  const read = () => api.files(worldId);
  const latest = prepared.command.changes.length ? await saveWorkspace(prepared.command, read) : await read();
  const byId = new Map(latest.files.map(file => [file.id, file]));
  for (const quote of prepared.quotes) {
    const saved = byId.get(quote.resourceId);
    if (!saved || saved.worldId !== worldId || saved.version !== quote.version || saved.path !== quote.path) {
      throw new ChatFileConflict('文件位置或版本已变化，本轮未添加引用。请到空间核对。');
    }
  }
}
