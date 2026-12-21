import { promptText } from './prompts.ts';
import { tool } from '@openai/agents-core';
import { z } from 'zod';
import { AppError } from '../core/errors.ts';
import type { ToolId } from './agent-tools.ts';

export const skills = {
  'world-ideation': {
    name: 'world-ideation', version: 1, get description() { return promptText('skill.ideation','description'); },
    include_tools: ['read_world', 'list_files', 'search_files', 'find_references', 'read_file', 'read_context', 'get_summary',
      'read_version', 'read_saved_proposal', 'suggest_blueprint'],
    get body() { return promptText('skill.ideation','body'); },
  },
  'source-check': {
    name: 'source-check', version: 1, get description() { return promptText('skill.check','description'); },
    include_tools: ['search_world', 'read_version', 'propose_check'],
    get body() { return promptText('skill.check','body'); },
  },
} as const satisfies Record<string, { name: string; version: number; description: string; include_tools: readonly ToolId[]; body: string }>;

export type SkillId = keyof typeof skills;

export function taskSkills(mode: 'creation' | 'world', canCheck: boolean,
  saved: { name: string; version: number }[] = [], onLoad?: (name: SkillId) => void, ready: () => boolean = () => true) {
  const loaded = new Set<SkillId>();
  if (mode === 'creation') loaded.add('world-ideation');
  const check = skills['source-check'];
  for (const item of saved) {
    if (item.name !== check.name || item.version !== check.version || !canCheck)
      throw new AppError('MODEL_SKILL_VERSION', '原任务的资料核对技能不可用，请恢复兼容版本后继续。已保留原进度。', 503);
    loaded.add(check.name);
  }
  const fixed = process.env.WORLDFORGE_DYNAMIC_SKILLS === '0';
  if (fixed && canCheck && mode === 'world') loaded.add(check.name);
  const dynamic = canCheck && !fixed;
  return {
    loaded,
    // The SDK evaluates instructions on every turn. Only built-ins belong here.
    get instructions() {
      const parts: string[] = [...loaded].map(id => skills[id].body);
      if (loaded.has(check.name)) parts.push(mode === 'world'
        ? promptText('skill.check','skills41_0')
        : promptText('skill.check','skills42_0'));
      else if (dynamic) parts.push(check.description + (mode === 'world'
        ? promptText('skill.check','skills44_0')
        : promptText('skill.check','skills45_0')));
      return parts.join('\n');
    },
    tools: () => dynamic ? [tool({
      name: 'load_skill', description: mode === 'world'
        ? promptText('skill.check','skills50_0')
        : promptText('skill.check','skills51_0'),
      isEnabled: ready,
      parameters: z.object({ name: z.string().min(1).max(64) }).strict(),
      errorFunction: (_context, error) => {
        if (error instanceof AppError) throw error;
        return promptText('skill.check','skills56_0');
      },
      execute({ name }) {
        if (name !== check.name) return promptText('skill.check','skills59_0');
        if (loaded.has(name)) return promptText('skill.check','skills60_0');
        loaded.add(name);
        onLoad?.(name);
        return promptText('skill.check','skills63_0');
      },
    })] : [],
  };
}
