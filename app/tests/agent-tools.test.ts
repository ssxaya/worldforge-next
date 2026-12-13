import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tool } from '@openai/agents-core';
import { z } from 'zod';
import { taskTools } from '../backend/server/agent-tools.ts';

test('tool assembly rejects duplicates, unregistered names and incompatible modes', () => {
  const bind = (name: string) => () => [tool({ name, description: name, parameters: z.object({}), execute: () => '' })];
  const world = bind('search_world');
  assert.throws(() => taskTools({ mode: 'world' }, [world, world]), /重复/);
  assert.throws(() => taskTools({ mode: 'world' }, [bind('constructor')]), /未知/);
  for (const mode of ['creation', 'text'] as const) assert.throws(() => taskTools({ mode }, [world]), /不支持/);
});
