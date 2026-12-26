import {AppError} from '../core/errors.ts';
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
    const offset=z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER-61).parse(url.searchParams.get('offset')??0);
    const revision=reads.revision();
    const stale=()=>{throw new AppError('VERSION_CONFLICT','资料已更新，请重新搜索。',409)};
    if(offset && url.searchParams.get('revision')!==String(revision)) stale();
    const limit=offset+61;
    const {matches}=reads.search(worldId,query,field===null?undefined:id.parse(field),limit);
    let skipped=0;
    if(field===null && matches.length<limit){
      const found=new Set(matches.filter(m=>m.kind==='file').map(m=>m.id));
      for(const file of reads.files(worldId).files){
        if(found.has(file.id)) continue;
        if(!file.bytes && !/\.(docx|pdf)$/i.test(file.path)){
          if(!/\.(txt|md|markdown)$/i.test(file.path)) skipped++;
          continue;
        }
        const hit=await index.find({worldId,resourceId:file.id,version:file.version},query);
        if(reads.revision()!==revision) stale();
        if(hit===null) skipped++;
        if(hit) matches.push({kind:'file',id:file.id,title:file.path,version:file.version,source:'空间原文',...hit});
        if(matches.length>=limit) break;
      }
    }
    return {matches:matches.slice(offset,offset+60),revision,skipped,next:matches.length>=limit?offset+60:null};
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
      if (!itemVersion) return reads.versions(worldId,resourceId);
      const saved=reads.resourceVersion(worldId,resourceId,version.parse(itemVersion));
      return url.searchParams.get('path')==='version' ? {...saved,path:reads.versionPath(worldId,resourceId,saved.version)} : saved;
    }
  }
}
