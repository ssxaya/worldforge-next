export const API_VERSION = '1.51.0';
export const API = {
  recovery: '/api/core/recovery',
  activity: '/api/core/activity',
  health: '/api/health', snapshot: '/api/snapshot', events: '/api/events', document: '/api/demo/document',
  messages: '/api/demo/messages', workspace: '/api/core/snapshot', commands: '/api/core/commands', example: '/api/core/example',
  openapi: '/api/openapi.json', collaboration: '/api/agent/state', agentActions: '/api/agent/actions', agentEvents: '/api/agent/events',
  spaceUpload: '/api/space/upload', spaceRead: '/api/space/read', spaceBatch: '/api/space/batch',
  creationPreview: '/api/agent/creation-preview',
  prompts: '/api/prompts', taskPrompts: '/api/prompts/task',
  agentLog: '/api/agent/log', modelSettings: '/api/agent/model', modelCatalog: '/api/agent/model/catalog', modelProbe: '/api/agent/model/test',
  worlds: '/api/core/worlds',
  worldDirectory: '/api/core/worlds/{worldId}/directory',
  worldFiles: '/api/core/worlds/{worldId}/files',
  worldEntry: '/api/core/worlds/{worldId}/entries/{entryId}',
  entryHistory: '/api/core/worlds/{worldId}/entries/{entryId}/history',
  fileVersions: '/api/core/worlds/{worldId}/files/{resourceId}/versions',
  fileVersion: '/api/core/worlds/{worldId}/files/{resourceId}/versions/{version}',
  worldSearch: '/api/core/worlds/{worldId}/search',
  resume: (id: string) => `/api/demo/tasks/${encodeURIComponent(id)}/resume`,
} as const;
export interface Health { status: 'ok'; stage: string; model: 'demo'; apiVersion: string }
export interface TaskAccepted { taskId: string }
