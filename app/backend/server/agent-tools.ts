import type { FunctionTool } from '@openai/agents-core';

type Mode = 'creation' | 'world' | 'text';
type Module = 'space' | 'creation' | 'world' | 'check' | 'evidence';
type Purpose = 'read' | 'propose';

// A module binds its own SDK schemas and implementations to one task only.
export const catalogue = {
  list_files: ['space', 'read'], search_files: ['space', 'read'], find_references: ['space', 'read'],
  read_file: ['space', 'read'], read_context: ['space', 'read'], get_summary: ['space', 'read'],
  read_saved_proposal: ['creation', 'read'], read_world: ['creation', 'read'], suggest_blueprint: ['creation', 'propose'],
  search_world: ['world', 'read'], read_version: ['evidence', 'read'], propose_check: ['check', 'propose'],
} as const satisfies Record<string, readonly [Module, Purpose]>;

export type ToolId = keyof typeof catalogue;
export interface TaskContext {
  readonly mode: Mode;
  readonly worldId?: string;
  readonly taskId?: string;
  readonly sessionId?: string;
  readonly allowed: ReadonlySet<ToolId>;
}

type Binding = FunctionTool<TaskContext, any, any>;
export type ToolFactory = () => Binding[];

export function taskTools(scope: Omit<TaskContext, 'allowed'>, factories: ToolFactory[]) {
  const allowed = new Set<ToolId>();
  const context: TaskContext = { ...scope, allowed };
  const parallelReads = new Set<string>();
  const tools = factories.flatMap(create => create()).map(binding => {
    const id = binding.name as ToolId;
    if (!Object.hasOwn(catalogue, id) || allowed.has(id)) throw new Error('未知或重复的工具：' + id);
    const [module, purpose] = catalogue[id];
    const creation = module === 'space' || module === 'creation';
    if (scope.mode === 'text' || module !== 'evidence' && scope.mode !== (creation ? 'creation' : 'world')) throw new Error('当前任务不支持工具：' + id);
    allowed.add(id);
    if (scope.mode === 'creation' && (module === 'space' || module === 'evidence') && purpose === 'read') parallelReads.add(id);
    return {
      ...binding,
      async isEnabled(runContext, agent) {
        return runContext.context.allowed.has(id) && binding.isEnabled(runContext, agent);
      },
    } satisfies FunctionTool<TaskContext, any, any>;
  });
  return { context, tools, parallelReads };
}
