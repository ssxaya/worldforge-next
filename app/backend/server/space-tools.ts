import { tool } from '@openai/agents-core';
import { z } from 'zod';

const number = z.int().nonnegative();
const keyword = z.string().trim().min(1).max(100);

export function spaceTools(service: {
  list(filter: string, offset: number): object;
  search(query: string): Promise<object>;
  references(query: string): object;
  read(index: number, start: number, length: number): object;
  context(index: number, offset: number): object;
  summary(index: number): object;
}) {
  return [
    tool({ name: 'list_files', description: 'List authorized files by path substring, 30 per page. Empty filter lists all. Offset starts at zero.',
      parameters: z.object({ filter: z.string().max(500), offset: number }), execute: ({ filter, offset }) => service.list(filter, offset) }),
    tool({ name: 'search_files', description: 'Search authorized paragraphs by subject or keywords.',
      parameters: z.object({ query: keyword }), execute: ({ query }) => service.search(query) }),
    tool({ name: 'find_references', description: 'Find literal names or quotations with source coordinates.',
      parameters: z.object({ query: keyword }), execute: ({ query }) => service.references(query) }),
    tool({ name: 'read_file', description: 'Read a passage by absolute UTF-16 offset in one authorized file.',
      parameters: z.object({ sourceIndex: number, start: number, length: z.int().min(1).max(6000) }),
      execute: ({ sourceIndex, start, length }) => service.read(sourceIndex, start, length) }),
    tool({ name: 'read_context', description: 'Read surrounding text at a source coordinate.',
      parameters: z.object({ sourceIndex: number, offset: number }), execute: ({ sourceIndex, offset }) => service.context(sourceIndex, offset) }),
    tool({ name: 'get_summary', description: 'Return headings and opening excerpts from one authorized source.',
      parameters: z.object({ sourceIndex: number }), execute: ({ sourceIndex }) => service.summary(sourceIndex) }),
  ];
}
