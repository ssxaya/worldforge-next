import { skills, type SkillId } from './agent-skills.ts';
import { defineToolInputGuardrail, ToolGuardrailFunctionOutputFactory, type FunctionTool } from '@openai/agents-core';

type Mode = 'creation' | 'world' | 'text';
type Module = 'space' | 'creation' | 'world' | 'check' | 'evidence' | 'skills';
type Purpose = 'read' | 'propose' | 'load';

// A module binds its own SDK schemas and implementations to one task only.
export const catalogue = {
  load_skill: ['skills', 'load'],
  list_files: ['space', 'read'], search_files: ['space', 'read'], find_references: ['space', 'read'],
  read_file: ['space', 'read'], read_context: ['space', 'read'], get_summary: ['space', 'read'],
  read_saved_proposal: ['creation', 'read'], read_world: ['creation', 'read'], suggest_blueprint: ['creation', 'propose'],
  inspect_world:['world','read'],propose_space:['world','propose'],
  propose_batch: ['world','propose'],
  propose_identity: ['world','propose'],
  propose_wiki_edit: ['world','propose'],
  query_wiki: ['world', 'read'], query_text: ['world', 'read'],
  search_wiki: ['world', 'read'], propose_wiki: ['world', 'propose'], propose_wiki_revision: ['world', 'propose'],
  search_world: ['world', 'read'], read_version: ['evidence', 'read'], propose_check: ['check', 'propose'],
} as const satisfies Record<string, readonly [Module, Purpose]>;

export type ToolId = keyof typeof catalogue;
export interface TaskContext {
  readonly mode: Mode;
  readonly worldId?: string;
  readonly taskId?: string;
  readonly sessionId?: string;
  readonly loaded: ReadonlySet<SkillId>;
  readonly allowed: ReadonlySet<ToolId>;
}

type Binding = FunctionTool<TaskContext, any, any>;
export type ToolFactory = () => Binding[];

// These broad searches require a world-level grant before looking for candidates.
// Other readers ask for the specific source or object at the point of use.
const broadQueries = new Set<ToolId>(['query_text','query_wiki','inspect_world']);
export function checkedWorldTools(factories: ToolFactory[], count:()=>void, authorize?:()=>void): ToolFactory {
  return () => factories.flatMap(create=>create()).map(binding => ({
    ...binding,
    inputGuardrails: [defineToolInputGuardrail<TaskContext>({
      name:'world_call',
      async run() {
        count();
        if (broadQueries.has(binding.name as ToolId)) authorize?.();
        return ToolGuardrailFunctionOutputFactory.allow();
      },
    }), ...binding.inputGuardrails ?? []],
  }));
}

export function taskTools(scope: Omit<TaskContext, 'allowed' | 'loaded'>, factories: ToolFactory[], loaded: ReadonlySet<SkillId> = new Set()) {
  const allowed = new Set<ToolId>();
  const context: TaskContext = { ...scope, allowed, loaded };
  const parallelReads = new Set<string>();
  const tools = factories.flatMap(create => create()).map(binding => {
    const id = binding.name as ToolId;
    if (!Object.hasOwn(catalogue, id) || allowed.has(id)) throw new Error('未知或重复的工具：' + id);
    const [module, purpose] = catalogue[id];
    const creation = module === 'space' || module === 'creation';
    if (scope.mode === 'text' || module !== 'skills' && module !== 'evidence' && scope.mode !== (creation ? 'creation' : 'world')) throw new Error('当前任务不支持工具：' + id);
    allowed.add(id);
    if (scope.mode === 'creation' && (module === 'space' || module === 'evidence') && purpose === 'read') parallelReads.add(id);
    return {
      ...binding,
      async isEnabled(runContext, agent) {
        const task = runContext.context;
        if (!task.allowed.has(id)) return false;
        const base = module === 'skills' || task.mode === 'world' && module !== 'check';
        if (!base && ![...task.loaded].some(name => skills[name].include_tools.some(toolId => toolId === id))) return false;
        return binding.isEnabled(runContext, agent);
      },
    } satisfies FunctionTool<TaskContext, any, any>;
  });
  return { context, tools, parallelReads };
}
