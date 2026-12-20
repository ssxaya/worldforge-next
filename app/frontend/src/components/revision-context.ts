import { createContext } from 'react';

export const RevisionContext = createContext<{
  dirty(entryId: string): boolean;
  rework(message: string, kind?: 'entry' | 'body'): void;
} | null>(null);
