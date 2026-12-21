import type { Receipt } from './workspace.ts';

export type RecoveryScope =
  | { kind: 'operation' | 'task' | 'session'; id: string }
  | { kind: 'version'; revision: number };

export interface RecoveryRequest {
  worldId: string;
  /** A new id. Use the same id for the preview, confirmation and retries. */
  operationId: string;
  scope: RecoveryScope;
  selection?: { id: string; fieldId?: string }[];
  /** Omit for read-only preview. A changed selection needs a new preview. */
  confirm?: string;
}

export interface RecoveryDisplayPart {key?:string; text?:string; version?:number}
export interface RecoveryResult {
  notices?:{message:string;key:string;args?:Record<string,string|number>}[];
  revision: number;
  items: {
    id: string;
    fieldId?: string;
    category?:string;
    beforeDisplay?:RecoveryDisplayPart[];
    afterDisplay?:RecoveryDisplayPart[];
    label: string;
    before: string;
    after: string;
    state: 'ready' | 'blocked' | 'unchanged';
  }[];
  blockers: string[];
  warnings: string[];
  token?: string;
  receipt?: Receipt;
}
