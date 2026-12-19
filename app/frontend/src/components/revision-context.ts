import { createContext } from 'react';

export const RevisionContext = createContext<{
  dirty(entryId: string): boolean;
  rework(message: string): void;
} | null>(null);
