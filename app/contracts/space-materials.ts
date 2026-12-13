import { z } from 'zod';

export const batchRequest = z.strictObject({ taskId: z.uuid(), part: z.int().nonnegative() });
export type MaterialBatch = { sourceIndex: number; start: number; end: number; path: string; notes: string; structure: import('./creation-chat.ts').CreationStructure };
export const partSize = 524288;
export const maxFileBytes = 100_000_000;
export const maxFiles = 10_000;
export const maxWorldBytes = 5_000_000_000;
export const materialPattern = /\.(txt|md|markdown|docx|pdf)$/i;
export const partRequest = z.strictObject({
  worldId: z.uuid(), hash: z.string().regex(/^[a-f0-9]{64}$/), size: z.int().min(1).max(maxFileBytes),
  offset: z.int().min(0).max(maxFileBytes), content: z.string().max(700_000).optional(),
});
export const partResponse = z.object({ offset: z.int(), complete: z.boolean() });
export const materialRef = z.strictObject({ worldId: z.uuid(), resourceId: z.uuid(), version: z.int().positive() });
export const materialRead = materialRef.extend({ offset: z.int().nonnegative(), format: z.enum(['original', 'text']) });
export const materialPage = z.object({ offset: z.int(), total: z.int(), content: z.string() });
export type MaterialRef = z.infer<typeof materialRef>;
export type PartRequest = z.infer<typeof partRequest>;
export type MaterialRead = z.infer<typeof materialRead>;
export type MaterialMode = { mode: 'quick' | 'complete'; budget: number; embeddings?: string };
