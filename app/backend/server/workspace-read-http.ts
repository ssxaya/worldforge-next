import { z } from 'zod';
import { API } from '../../contracts/api.ts';
import type { WorkspaceReads } from './workspace-reads.ts';

const id = z.string().uuid();
const version = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export function readWorkspaceRoute(url: URL, reads: WorkspaceReads) {
  if (url.pathname === API.worlds) return reads.worlds();
  const match = /^\/api\/core\/worlds\/([^/]+)\/(directory|files|entries|search)(?:\/([^/]+))?(?:\/(history|versions))?(?:\/([^/]+))?$/.exec(url.pathname);
  if (!match) return;
  const [, owner, section, target, sub, itemVersion] = match;
  const worldId = id.parse(owner);
  if (section === 'directory' && !target) return reads.directory(worldId);
  if (section === 'search' && !target) {
    const field = url.searchParams.get('field');
    const input = url.searchParams.get('q');
    const query = z.string().min(1).max(250).parse(field === null ? input?.trim() : input);
    return reads.search(worldId, query, field === null ? undefined : id.parse(field));
  }
  if (section === 'entries' && target) {
    const entryId = id.parse(target);
    if (!sub) return reads.entry(worldId, entryId);
    if (sub === 'history' && !itemVersion) return reads.history(worldId, entryId);
  }
  if (section === 'files') {
    if (!target) return reads.files(worldId);
    if (sub === 'versions') {
      const resourceId = id.parse(target);
      return itemVersion ? reads.resourceVersion(worldId, resourceId, version.parse(itemVersion)) : reads.versions(worldId, resourceId);
    }
  }
}
