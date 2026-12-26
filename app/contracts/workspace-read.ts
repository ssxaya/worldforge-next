import type { ContentObject, Definition, HistoryRecord, ObjectKind, Resource, ResourceVersion } from './workspace.ts';

export interface WorldSummary { id: string; name: string; status: 'draft' | 'created' }
export interface WorldList { revision: number; worlds: WorldSummary[]; deletedWorlds?: WorldSummary[] }
export interface DirectoryEntry {
  id: string;
  worldId: string;
  title: string;
  kind: ObjectKind;
  folder: boolean;
  relationDefinition: boolean;
  locations: string[];
}
export interface WorldDirectory { revision: number; entries: DirectoryEntry[] }
export interface WorldFiles { revision: number; files: (Resource & { bytes?: number; hash?: string })[] }
export type VersionInfo = Omit<ResourceVersion, 'content'>;
export interface EntryDetail {
  revision: number;
  object: ContentObject;
  definitions: Definition[];
  resources: Resource[];
  linked: DirectoryEntry[];
  versions: VersionInfo[];
}
export interface HistoricalEntry {
  title: string;
  bodies: { label: string; worldId: string; resourceId: string; version: number }[];
}
export interface EntryHistoryRecord extends HistoryRecord {
  snapshots: { before: HistoricalEntry | null; after: HistoricalEntry | null };
}
export interface EntryHistory { history: EntryHistoryRecord[] }
export interface FileVersions { versions: VersionInfo[] }
export interface SearchMatch { kind: 'entry' | 'file'; id: string; title: string; source: string; excerpt: string; version?:number; start?:number; end?:number }
export interface WorldSearch { matches: SearchMatch[]; revision?:number; next?:number|null; skipped?:number }
