import { useEffect, useRef, useState } from 'react';
import { bodyRefs, resourceText, textResourceKind } from '../../../client/wiki.ts';
import { ApiClientError } from '../../../client/index.ts';
import type { DirectoryEntry, EntryDetail } from '../../../contracts/workspace-read.ts';
import type { ContentObject, Receipt, ResourceVersion, WorkspaceCommand, WorkspaceState } from '../../../contracts/workspace.ts';
import { api } from '../api.ts';

export const emptyState: WorkspaceState = { revision: 0, worlds: [], objects: [], resources: [], definitions: [], resourceVersions: [] };
export const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

export function useWorkspaceRead<T>(key: string, load: () => Promise<T>, active = true, revision = 0) {
  const loader = useRef(load);
  loader.current = load;
  const [redraw, setRedraw] = useState(0);
  const [result, setResult] = useState<{ key: string; data?: T; error?: string }>();
  const current = result?.key === key ? result : undefined;
  useEffect(() => {
    if (!key || !active) return;
    let cancelled = false;
    loader.current().then(data => {
      if (!cancelled) setResult({ key, data });
    }, error => {
      if (!cancelled) setResult(previous => ({ key, data: previous?.key === key ? previous.data : undefined, error: errorText(error) }));
    });
    return () => { cancelled = true; };
  }, [key, redraw, active, revision]);
  return { data: current?.data, error: current?.error, loading: Boolean(key) && current?.data === undefined && !current?.error, retry: () => setRedraw(n => n + 1) };
}

export class UncertainWorkspaceSave extends Error {
  constructor(readonly command: WorkspaceCommand) {
    super('保存结果待核对。输入仍保留，请重试同一次保存。');
  }
}

export async function saveWorkspace<T>(command: WorkspaceCommand, readBack: (receipt: Receipt) => Promise<T>): Promise<T> {
  let receipt: Receipt;
  try { receipt = await api.execute(command); }
  catch (error) {
    if (error instanceof ApiClientError && [400, 403, 404, 409, 413, 415, 422].includes(error.status)) throw error;
    throw new UncertainWorkspaceSave(command);
  }
  try { return await readBack(receipt); }
  catch { throw new UncertainWorkspaceSave(command); }
}

export function workspaceState(detail: EntryDetail, directory: DirectoryEntry[] = []): WorkspaceState {
  const titleId = 'local.directory-title';
  const marker = 'local.directory-folder';
  const location = 'local.directory-location';
  const relation = 'local.relation-definition';
  const entries = new Map([...directory, ...detail.linked].map(row => [row.id, row]));
  const objects: ContentObject[] = [...entries.values()].filter(row => row.id !== detail.object.id).map(row => ({
    id: row.id, worldId: row.worldId, fields: {
      'sys.kind': [row.kind], [titleId]: [row.title], [marker]: [row.folder], [location]: row.locations.map(ref => ({ ref })), [relation]: [row.relationDefinition],
    },
  }));
  return {
    ...emptyState, revision: detail.revision,
    objects: [...objects, detail.object],
    resources: detail.resources,
    resourceVersions: detail.versions.map(version => ({ ...version, content: '' })),
    definitions: [...detail.definitions,
      { id: titleId, type: 'text', marks: ['title'], scope: 'global', name: '目录标题', version: 1, constraints: {}, system: 'id' },
      { id: marker, type: 'boolean', marks: ['navigation-folder'], scope: 'global', name: '目录位置', version: 1, constraints: {}, system: 'id' },
      { id: location, type: 'reference', marks: ['navigation'], scope: 'global', name: '目录归属', version: 1, constraints: {}, system: 'id' },
      { id: relation, type: 'boolean', marks: ['relation-definition'], scope: 'global', name: '关系定义用途', version: 1, constraints: {}, system: 'id' },
    ],
  };
}

export async function entryVersion(state: WorkspaceState, id: string, version: number): Promise<ResourceVersion> {
  const owner = state.resources.find(resource => resource.id === id);
  if (!owner) throw new Error('没有找到引用的资源。');
  return api.resourceVersion(owner.worldId, id, version);
}

export async function readEntryNotes(detail: EntryDetail): Promise<{ notes: string; notesUnavailable?: boolean }> {
  const state = workspaceState(detail);
  const body = bodyRefs(state, detail.object)[0];
  if (!body) return { notes: '' };
  const resource = state.resources.find(item => item.id === body.resource);
  const metadata = state.resourceVersions.find(item => item.id === body.resource && item.version === body.version);
  if (resource && metadata && !textResourceKind(resource.path, metadata.mime)) return { notes: '', notesUnavailable: true };
  const version = await entryVersion(state, body.resource, body.version);
  try { return { notes: resourceText({ ...state, resourceVersions: [version] }, body.resource, body.version) }; }
  catch { return { notes: '', notesUnavailable: true }; }
}

export async function entryNotes(detail: EntryDetail) {
  const result = await readEntryNotes(detail);
  return result.notesUnavailable ? '这份正文保留为原件，可在 Wiki 中查看引用。' : result.notes;
}
