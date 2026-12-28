import { recoverySchema, recoveryHistorySchema, recoveryResultSchema } from './recovery.ts';
import { activityQuery, originSchema } from './activity.ts';
import { creationStructureSchema } from '../core/authorization.ts';
import { previewRequest, previewResponse } from './creation-preview.ts';
import { batchRequest, partRequest, partResponse, materialRead, materialPage } from '../../contracts/space-materials.ts';
import { agentLogRequest, agentLogSchema } from '../../contracts/agent-log.ts';
import { z } from 'zod';
import { API_VERSION, API } from '../../contracts/api.ts';
import { collaborationSchema, agentActionSchema } from './collaboration-schema.ts';
import { catalogSchema } from './model-catalog.ts';
import { modelSettingsInput, modelSettingsSchema, modelDiscoveryInput } from './creation-model.ts';
import { commandSchema, definitionSchema } from '../core/model.ts';

const features=z.record(z.string(),z.record(z.string(),z.union([z.string(),z.boolean()])));
export const promptChange=z.strictObject({token:z.string(),changes:features});
export const promptLookup=z.strictObject({taskId:z.uuid()});
const promptState=z.object({active:z.object({formatVersion:z.literal(1),revision:z.int(),features}).optional(),
  defaults:features,previous:features.optional(),token:z.string(),version:z.string().optional(),problem:z.string().optional(),
  shared:z.record(z.string(),z.array(z.string()))});
export const documentInput = z.object({ markdown: z.string().max(100_000), version: z.number().int().positive() }).strict();
export const messageInput = z.object({ text: z.string().trim().min(1).max(4000) }).strict();
const document = z.object({ markdown: z.string(), version: z.number().int(), updatedAt: z.string() });
const snapshot = z.object({ eventId: z.number().int(), document, messages: z.array(z.object({ id: z.string(), role: z.enum(['user', 'assistant']), text: z.string(), createdAt: z.string() })), tasks: z.array(z.object({ id: z.string(), prompt: z.string(), status: z.enum(['running', 'waiting', 'interrupted', 'failed', 'completed']), step: z.string(), error: z.string().nullable(), createdAt: z.string(), updatedAt: z.string() })) });
const receipt = z.object({ operationId: z.string().uuid(), revision: z.number().int() });
const difference = z.object({ collection: z.enum(['worlds', 'definitions', 'objects', 'resources']), id: z.string(), before: z.unknown(), after: z.unknown() });
const workspace = z.object({
  state: z.object({ revision: z.number().int(), worlds: z.array(z.object({ id: z.string(), rootId: z.string(), deleted: z.literal(true).optional() })), definitions: z.array(definitionSchema.extend({ version: z.number().int() })), objects: z.array(z.object({ id: z.string(), worldId: z.string(), fields: z.record(z.string(), z.array(z.unknown())) })), resources: z.array(z.object({ id: z.string(), worldId: z.string(), path: z.string(), version: z.number().int(), space: z.boolean().optional() })), resourceVersions: z.array(z.object({ id: z.string(), version: z.number().int(), mime: z.string(), content: z.string(), hash: z.string(), chunked: z.number().int().positive().optional() })) }),
  history: z.array(receipt.extend({ ...originSchema.shape, recovery: recoveryHistorySchema.optional(), baseRevision: z.number().int(), actor: z.enum(['user', 'agent']), taskId: z.string().uuid().optional(), createdAt: z.string(), changes: z.array(difference) })), references: z.array(z.object({ ownerId: z.string(), fieldId: z.string(), targetId: z.string(), kind: z.enum(['object', 'resource', 'definition']) })),
});
const schema = (value: z.ZodType) => z.toJSONSchema(value, { target: 'draft-2020-12' });
const content = (value: z.ZodType) => ({ 'application/json': { schema: schema(value) } });
const errors = Object.fromEntries([400, 403, 404, 409, 413, 415, 422, 500, 503].map(status => [status, { description: '统一错误，message供页面显示，code供程序判断', content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiError' } } } }]));
const endpoint = (summary: string, output: z.ZodType, input?: z.ZodType, status = 200) => ({ summary, ...(input ? { requestBody: { required: true, content: content(input) } } : {}), responses: { [status]: { description: '成功', content: content(output) }, ...errors } });
const revision = z.number().int().nonnegative();
const id = z.string().uuid();
const worldSummary = z.object({ id, name: z.string(), status: z.enum(['draft', 'created']) });
const directoryEntry = z.object({ id, worldId: id, title: z.string(), kind: z.enum(['world', 'entry', 'relation']), folder: z.boolean(), relationDefinition: z.boolean(), locations: z.array(id) });
const resource = workspace.shape.state.shape.resources.element;
const definition = workspace.shape.state.shape.definitions.element;
const versionInfo = workspace.shape.state.shape.resourceVersions.element.omit({ content: true });
const historicalEntry = z.object({ title: z.string(), bodies: z.array(z.object({
  label: z.string(), worldId: id, resourceId: id, version: z.number().int().positive(),
})) });
const scopedRead = (route: string, description: string, output: z.ZodType, query: { name: string; in: string; required: boolean; schema: object }[] = []) => ({
  ...endpoint(description, output),
  parameters: [...Array.from(route.matchAll(/\{(\w+)\}/g), ([, name]) => ({
    name, in: 'path', required: true,
    schema: name === 'version' ? { type: 'integer', minimum: 1 } : { type: 'string', format: 'uuid' },
  })), ...query],
});

export const openApiDocument = {
  openapi: '3.1.0', info: { title: 'WorldForge 本机数据接口', version: API_VERSION, description: '支持手工世界、Wiki 正文逐处修订与按选择采纳、空间资料和经过授权的创建世界共创。旧演示端点仍使用示例回复。' }, servers: [{ url: 'http://127.0.0.1:4318' }],
  paths: {
    [API.openapi]: { get: endpoint('获取当前OpenAPI接口说明，正文为OpenAPI文档对象', z.record(z.string(), z.unknown())) },
    [API.health]: { get: endpoint('检查后端状态', z.object({ status: z.literal('ok'), stage: z.string(), model: z.literal('demo'), apiVersion: z.string() })) },
    [API.snapshot]: { get: endpoint('读取创作纸、消息和任务', snapshot) },
    [API.document]: { put: endpoint('带版本保存创作纸，版本冲突返回409', document, documentInput) },
    [API.messages]: { post: endpoint('开始演示任务', z.object({ taskId: z.string() }), messageInput, 202) },
    '/api/demo/tasks/{id}/resume': { post: { ...endpoint('显式继续原演示任务', z.object({ taskId: z.string() }), undefined, 202), parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }] } },
    [API.collaboration]: { get: endpoint('读取默认/会话设置、保护和真实准备任务', collaborationSchema) },
    [API.creationPreview]: { post: endpoint('只读构思中间结果或完整整理的指定批次，单条详情须指定当前序号', previewResponse, previewRequest) },
    [API.agentActions]: { post: endpoint('用户调整设置、内容保护与任务授权。task.enqueue 读取受保护资料也需本任务批准', collaborationSchema, agentActionSchema) },
    [API.spaceUpload]: { post: endpoint('在存在且可编辑的世界上传或查询空间原件分块', partResponse, partRequest) },
    [API.spaceBatch]: { post: endpoint('按批读取完整整理的候选和依据', z.object({
      sourceIndex:z.int(),start:z.int(),end:z.int(),path:z.string(),notes:z.string(),structure:creationStructureSchema,
    }),batchRequest) },
    [API.spaceRead]: { post: endpoint('按世界归属分页读取指定版本的原件或解析文本，含历史版本', materialPage, materialRead) },
    [API.agentLog]: { post: endpoint('导出本机协作任务与运行日志，完整模式包含创作内容', agentLogSchema, agentLogRequest) },
    [API.prompts]:{get:endpoint('读取当前提示词和出厂模板',promptState),
      post:endpoint('校验选中功能，预览合并结果',promptState,promptChange),put:endpoint('按当前版本保存选中功能',promptState,promptChange)},
    [API.taskPrompts]:{post:endpoint('仅查看任务使用的提示词原文',z.object({version:z.string(),features}),promptLookup)},
    [API.modelSettings]: { get: endpoint('读取配置的模型服务商、地址、名称和状态', modelSettingsSchema), put: endpoint('选择官方模型或自定义 OpenAI 兼容接口，并更新写入专用的密钥', modelSettingsSchema, modelSettingsInput) },
    [API.modelCatalog]: { post: endpoint('只读查询当前或临时连接的对话型号', catalogSchema, modelDiscoveryInput) },
    [API.modelProbe]: { post: endpoint('发送不含项目资料的测试消息', z.object({ connected: z.literal(true) }), z.strictObject({})) },
    [API.agentEvents]: { get: { summary: 'SSE协作完整快照；事件collaboration，重连核对当前状态，不承诺历史重放', responses: { 200: { description: '当前协作状态', content: { 'text/event-stream': { schema: { type: 'string' } } } }, ...errors } } },
    [API.recovery]: { post: endpoint('预览影响或按用户确认的范围恢复', recoveryResultSchema, recoverySchema) },
    [API.activity]: { post: endpoint('查询本世界操作来源、差异和当前依赖', z.object({ records: workspace.shape.history, dependencies: workspace.shape.references }), activityQuery) },
    [API.workspace]: { get: endpoint('一致读取定义、对象、资源、历史与引用', workspace) },
    [API.worlds]: { get: endpoint('读取可用世界及可恢复的已删除世界', z.object({ revision, worlds: z.array(worldSummary), deletedWorlds: z.array(worldSummary).optional() })) },
    [API.worldDirectory]: { get: scopedRead(API.worldDirectory, '按世界读取条目标题、身份和所有目录位置', z.object({ revision, entries: z.array(directoryEntry) })) },
    [API.worldFiles]: { get: scopedRead(API.worldFiles, '按世界读取空间文件元数据，指定 pickerOffset 时返回至多 50 个可选资源，含正文', z.object({ revision, files: z.array(resource.extend({ bytes:z.int().optional(),hash:z.string().optional() })) }),[{name:'pickerOffset',in:'query',required:false,schema:{type:'integer',minimum:0}}]) },
    [API.worldEntry]: { get: scopedRead(API.worldEntry, '读取单条目完整字段、适用定义和资源元数据', z.object({
      revision, object: workspace.shape.state.shape.objects.element, definitions: z.array(definition), resources: z.array(resource),
      linked: z.array(directoryEntry), versions: z.array(versionInfo),
    }),[{name:'resources',in:'query',required:false,schema:{type:'string',enum:['linked']}}]) },
    [API.entryHistory]: { get: scopedRead(API.entryHistory, '按条目读取该条目的历史差异', z.object({
      history: z.array(workspace.shape.history.element.extend({ snapshots: z.object({ before: historicalEntry.nullable(), after: historicalEntry.nullable() }) })),
    })) },
    [API.fileVersions]: { get: scopedRead(API.fileVersions, '读取一个资源的版本目录', z.object({ versions: z.array(versionInfo) })) },
    [API.fileVersion]: { get: scopedRead(API.fileVersion, '按资源身份及版本读取原始内容', workspace.shape.state.shape.resourceVersions.element.extend({path:z.string().optional()}),[{name:'path',in:'query',required:false,schema:{type:'string',enum:['version']}}]) },
    [API.worldSearch]: { get: scopedRead(API.worldSearch, '搜索单个世界的条目、正文和空间资料，最多返回60个结果', z.object({
      revision:z.int(),next:z.int().nullable(),skipped:z.int(),
      matches: z.array(z.object({ kind: z.enum(['entry', 'file']), id, title: z.string(), source: z.string(), excerpt: z.string(),version:z.int().optional(),start:z.int().optional(),end:z.int().optional() })),
    }), [
      { name: 'q', in: 'query', required: true, schema: { type: 'string', minLength: 1, maxLength: 250 } },
      { name:'offset',in:'query',required:false,schema:{type:'integer',minimum:0} },
      { name:'revision',in:'query',required:false,schema:{type:'integer',minimum:0} },
      { name: 'field', in: 'query', required: false, schema: { type: 'string', format: 'uuid' } },
    ]) },
    [API.commands]: { post: endpoint('一次整体应用命令，相同操作编号和负载返回原收据', receipt, commandSchema) },
    [API.example]: { post: endpoint('显式新增虚构样例，不覆盖已有数据', z.object({ ids: z.record(z.string(), z.string()), command: commandSchema, receipt }), undefined, 201) },
    [API.events]: { get: { summary: 'SSE实时快照，event=snapshot，id为事件编号，data与GET snapshot相同；重连发送当前完整状态', responses: { 200: { description: '15秒心跳，关闭页面不停止后端任务', content: { 'text/event-stream': { schema: { type: 'string' } } } }, ...errors } } },
  },
  components: { schemas: { ApiError: schema(z.object({ error: z.object({ code: z.string(), message: z.string(), requestId: z.string(), details: z.unknown().optional().describe('恢复错误可带 reason，例如 recovery_stale；保留已有其他详情。') }) })) } },
};
