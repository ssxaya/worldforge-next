import { promptText } from './prompts.ts';
import { tool } from '@openai/agents-core';
import { z } from 'zod';
import type { WorldEvidence, WorldSource } from '../../contracts/world-agent.ts';
import { AppError } from '../core/errors.ts';

export const denied = () => JSON.stringify({ status: 'unavailable', message: promptText('shared.read','version6_1') });
export function unavailable(_context: unknown, error: unknown) {
  if (error instanceof AppError) throw error;
  return denied();
}

type Request = WorldSource & { start: number; length: number };
type Evidence = WorldEvidence & { sourceIndex?: number };

export function readVersion(read: (request: Request) => Promise<Evidence | undefined> | Evidence | undefined) {
  return tool({
    name: 'read_version', description: promptText('shared.read','read_version'),
    parameters: z.object({
      resourceId: z.uuid(), version: z.int().positive(), start: z.int().nonnegative(), length: z.int().min(1).max(1500),
    }).strict(), errorFunction: unavailable,
    async execute(request) {
      const evidence = await read(request);
      return evidence ? JSON.stringify({ status: 'ok', evidence }) : denied();
    },
  });
}
