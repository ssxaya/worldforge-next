import type { SpaceIndex } from './space-index.ts';
import { z } from 'zod';
import { API } from '../../contracts/api.ts';
import type { WorkspaceReads } from './workspace-reads.ts';

const id = z.string().uuid();
const version = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export async function readWorkspaceRoute(url: URL, reads: WorkspaceReads, index: SpaceIndex) {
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
    if (field !== null) return reads.search(worldId, query, id.parse(field));
    const result = reads.search(worldId,query);
    if (result.matches.length < 60) {
      const found = new Set(result.matches.map(item => item.id));
      for (const file of reads.files(worldId).files) {
        if (found.has(file.id) || !file.bytes && !/\.(docx|pdf)$/i.test(file.path)) continue;
        const hit = await index.find({worldId,resourceId:file.id,version:file.version},query);
        if (hit && reads.ownedResource(worldId,file.id)?.version === file.version)
          result.matches.push({kind:'file',id:file.id,title:file.path,source:'空间原文',excerpt:hit});
        if (result.matches.length >= 60) break;
      }
    }
    return result;
  }
  if (section === 'entries' && target) {
    const entryId = id.parse(target);
    if (!sub) return reads.entry(worldId, entryId,url.searchParams.get('resources')==='linked');
    if (sub === 'history' && !itemVersion) return reads.history(worldId, entryId);
  }
  if (section === 'files') {
    if (!target && url.searchParams.has('pickerOffset'))
      return reads.picker(worldId,z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).parse(url.searchParams.get('pickerOffset')));
    if (!target) return reads.files(worldId);
    if (sub === 'versions') {
      const resourceId = id.parse(target);
      return itemVersion ? reads.resourceVersion(worldId, resourceId, version.parse(itemVersion)) : reads.versions(worldId, resourceId);
    }
  }
}
