import { bodyRefs } from '../../client/wiki.ts';
import type { AgentTask } from '../../contracts/collaboration.ts';
import type { EntryDetail } from '../../contracts/workspace-read.ts';
import { AppError } from '../core/errors.ts';

export function creationBaseline(entry: Pick<EntryDetail, 'object' | 'definitions'>): NonNullable<AgentTask['creationBaseline']> | null {
  const body = bodyRefs(entry, entry.object)[0];
  return body ? { resourceId: body.resource, version: body.version } : null;
}

export function assertCreationBaseline(task: AgentTask, entry: Pick<EntryDetail, 'object' | 'definitions'>) {
  if (task.creationBaseline === undefined) return;
  const current = creationBaseline(entry);
  if (task.creationBaseline?.resourceId !== current?.resourceId || task.creationBaseline?.version !== current?.version) {
    throw new AppError('VERSION_CONFLICT', '本轮引用的蓝图版本已改变，请根据当前蓝图重新发送。', 409);
  }
}
