import type { Features, PromptState, PromptChange } from '../contracts/prompts.ts';
import type { MaterialRead, PartRequest } from '../contracts/space-materials.ts';
import type { CreationPreview, CreationPreviewRequest } from '../contracts/creation-chat.ts';
import type { AgentLogExport } from '../contracts/agent-log.ts';
import type { AgentAction, CollaborationView } from '../contracts/collaboration.ts';
import { API } from '../contracts/api.ts';
import type { Health, TaskAccepted } from '../contracts/api.ts';
import type { ApiErrorBody, DemoDocument, Snapshot } from '../contracts/demo.ts';
import type { RecoveryRequest, RecoveryResult } from '../contracts/recovery.ts';
import type { Activity, ActivityQuery, ExampleResponse, Receipt, ResourceVersion, WorkspaceCommand, WorkspaceView } from '../contracts/workspace.ts';
import type { EntryDetail, EntryHistory, FileVersions, WorldDirectory, WorldFiles, WorldList, WorldSearch } from '../contracts/workspace-read.ts';
import type { ModelCatalog, ModelDiscoveryInput, ModelSettings, ModelSettingsInput } from '../contracts/creation-chat.ts';

export class ApiClientError extends Error {
  constructor(message: string, public status: number, public code: string, public requestId?: string, public reason?:string) { super(message); }
}

/** HTTP/SSE client with no UI framework or database dependency. Reuse with another frontend. */
export function createWorldForgeClient(baseUrl = '', fetcher: typeof fetch = globalThis.fetch) {
  const base = baseUrl.replace(/\/$/, '');
  const url = (path: string) => base + path;
  const worldPath = (template: string, worldId: string) => template.replace('{worldId}', encodeURIComponent(worldId));
  async function request<T>(path: string, method = 'GET', value?: unknown, signal?: AbortSignal): Promise<T> {
    const response = await fetcher(url(path), { method, signal, headers: value === undefined ? undefined : { 'Content-Type': 'application/json' }, body: value === undefined ? undefined : JSON.stringify(value) });
    const result = await response.json().catch(() => undefined);
    if (!response.ok) {
      const error = (result as ApiErrorBody | undefined)?.error;
      throw new ApiClientError(error?.message ?? `请求失败 (${response.status})`, response.status, error?.code ?? 'HTTP_ERROR', error?.requestId,
        error?.details && typeof error.details==='object' && 'reason' in error.details && typeof error.details.reason==='string'
          ? error.details.reason : undefined);
    }
    if (result === undefined) throw new ApiClientError('服务未返回可读取的数据。', response.status, 'INVALID_RESPONSE');
    return result as T;
  }
  return {
    collaboration: () => request<CollaborationView>(API.collaboration),
    agentAction: (action: AgentAction) => request<CollaborationView>(API.agentActions, 'POST', action),
    creationPreview: (input: CreationPreviewRequest, signal?: AbortSignal) =>
      request<CreationPreview>(API.creationPreview, 'POST', input, signal),
    spaceUpload: (part: PartRequest) => request<{ offset: number; complete: boolean }>(API.spaceUpload, 'POST', part),
    spaceBatch: (taskId: string, part: number) => request<import('../contracts/space-materials.ts').MaterialBatch>(API.spaceBatch,'POST',{taskId,part}),
    spaceRead: (input: MaterialRead) => request<{ offset: number; total: number; content: string }>(API.spaceRead, 'POST', input),
    exportAgentLog: (mode: AgentLogExport['mode'], conversation?: AgentLogExport['conversation']) =>
      request<AgentLogExport>(API.agentLog, 'POST', { mode, conversation }),
    modelCatalog: (input: ModelDiscoveryInput, signal?: AbortSignal) => request<ModelCatalog>(API.modelCatalog, 'POST', input, signal),
    prompts:()=>request<PromptState>(API.prompts),
    changePrompts:(change:PromptChange,save=false)=>request<PromptState>(API.prompts,save?'PUT':'POST',change),
    taskPrompts:(taskId:string)=>request<{version:string;features:Features}>(API.taskPrompts,'POST',{taskId}),
    modelSettings: () => request<ModelSettings>(API.modelSettings),
    saveModelSettings: (settings: ModelSettingsInput) => request<ModelSettings>(API.modelSettings, 'PUT', settings),
    probeModel: () => request<{ connected: true }>(API.modelProbe, 'POST', {}),
    subscribeCollaboration(onState: (view: CollaborationView) => void, onConnection: (connected: boolean) => void = () => {}) {
      const events = new EventSource(url(API.agentEvents));
      events.addEventListener('collaboration', event => { onState(JSON.parse(event.data)); onConnection(true); }); events.onerror = () => onConnection(false); return () => events.close();
    },
    health: () => request<Health>(API.health),
    snapshot: () => request<Snapshot>(API.snapshot),
    save: (markdown: string, version: number) => request<DemoDocument>(API.document, 'PUT', { markdown, version }),
    send: (text: string) => request<TaskAccepted>(API.messages, 'POST', { text }),
    resume: (id: string) => request<TaskAccepted>(API.resume(id), 'POST'),
    recover: (input: RecoveryRequest) => request<RecoveryResult>(API.recovery, 'POST', input),
    activity: (input: ActivityQuery) => request<Activity>(API.activity, 'POST', input),
    workspace: () => request<WorkspaceView>(API.workspace),
    worlds: () => request<WorldList>(API.worlds),
    directory: (worldId: string) => request<WorldDirectory>(worldPath(API.worldDirectory, worldId)),
    files: (worldId: string) => request<WorldFiles>(worldPath(API.worldFiles, worldId)),
    entry: (worldId: string, entryId: string, linkedOnly=false) => request<EntryDetail>(worldPath(API.worldEntry, worldId).replace('{entryId}', encodeURIComponent(entryId))+(linkedOnly?'?resources=linked':'')),
    resourcePage: (worldId:string,offset:number)=>request<WorldFiles>(worldPath(API.worldFiles,worldId)+'?pickerOffset='+offset),
    history: (worldId: string, entryId: string) => request<EntryHistory>(worldPath(API.entryHistory, worldId).replace('{entryId}', encodeURIComponent(entryId))),
    versions: (worldId: string, resourceId: string) => request<FileVersions>(worldPath(API.fileVersions, worldId).replace('{resourceId}', encodeURIComponent(resourceId))),
    resourceVersion: (worldId: string, resourceId: string, version: number, withPath=false) => request<ResourceVersion & {path?:string}>(worldPath(API.fileVersion, worldId).replace('{resourceId}', encodeURIComponent(resourceId)).replace('{version}', String(version))+(withPath?'?path=version':'')),
    search: (worldId: string, q: string, field?: string, offset=0, revision?:number) => request<WorldSearch>(worldPath(API.worldSearch, worldId) + '?' + new URLSearchParams({ q, ...(field ? { field } : {}),...(offset?{offset:String(offset),revision:String(revision)}:{}) })),
    execute: (command: WorkspaceCommand) => request<Receipt>(API.commands, 'POST', command),
    example: () => request<ExampleResponse>(API.example, 'POST', {}),
    subscribe(onSnapshot: (snapshot: Snapshot) => void, onConnection: (connected: boolean) => void) {
      const events = new EventSource(url(API.events));
      events.addEventListener('snapshot', event => { onSnapshot(JSON.parse(event.data)); onConnection(true); });
      events.onerror = () => onConnection(false);
      return () => events.close();
    },
  };
}
