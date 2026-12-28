import { useEffect, useRef, useState } from 'react';
import type { AgentTask } from '../../../contracts/collaboration.ts';
import type { CreationPreview, CreationPreviewRequest, CreationStructure } from '../../../contracts/creation-chat.ts';
import { api } from '../api.ts';
import { useLanguage } from '../language.tsx';
import { useLiveCollaboration } from '../hooks/use-collaboration.ts';
import { Button } from './ui/button.tsx';
import { Input } from './ui/input.tsx';
import { ProposalBrowser, CandidateBody } from './proposal-browser.tsx';

const empty: CreationStructure = {entries:[],relations:[]};
export function previewable(task:AgentTask,worldId:string,tasks:AgentTask[]) {
  const request = task.conversation;
  if (!request?.phase || request.worldId !== worldId || task.adoption || task.rework || task.receipt) return false;
  if (task.status !== 'completed') {
    return !task.command && !request.reply && (['running','queued','waiting','blocked'].includes(task.status) ||
      (task.creationPreview && task.retryable !== false && ['paused','interrupted','failed'].includes(task.status)));
  }
  return !!(request.reply?.structure?.entries.length || request.reply?.batchCount) &&
    (request.mode === 'suggest' || !!request.reply.reviewNotes?.length) &&
    !tasks.some(write => write.adoption?.proposalId === task.id && write.adoption.batch === undefined &&
      !['failed','cancelled','conflict'].includes(write.status));
}

type Read = { scope:string; data?:CreationPreview; failed?:boolean; time?:string };
// Never key cached content solely by the world revision. A grant can be revoked
// without changing the world. Revalidate even an unchanged sequence on reconnect.
function useSnapshot(task:AgentTask,revision:number,batch:number|undefined,active:boolean) {
  const {view,connection} = useLiveCollaboration();
  const [attempt,retry] = useState(0);
  const [read,setRead] = useState<Read>();
  const scope = JSON.stringify([task.id,task.sessionId,task.conversation!.worldId,batch,revision,task.grants,
    task.operationGrants,task.fullWorldGrant,view?.protections,view?.sessions.find(s => s.id === task.sessionId)]);
  const current = read?.scope === scope ? read : undefined;
  const marker = task.creationPreview;
  const final = task.status === 'completed' && batch === undefined;
  const input:CreationPreviewRequest = {taskId:task.id,sessionId:task.sessionId,worldId:task.conversation!.worldId,
    source:batch === undefined ? 'proposal' : 'material',batch};
  const sequence = marker?.sequence;
  const online = connection === 'connected';
  const available = !final && !!marker && (batch !== undefined || marker.stage === 'proposal');
  useEffect(() => {
    if (!active || !available || !online) return;
    const controller = new AbortController();
    const signal = controller.signal;
    const timer = setTimeout(() => {
      api.creationPreview({...input,knownSequence:current?.data?.sequence},signal).then(data => {
        if (signal.aborted || (sequence !== undefined && data.sequence < sequence)) return;
        setRead({scope,data:data.status === 'unchanged' ? current?.data : data,time:new Date().toLocaleTimeString()});
      }).catch(() => { if (!signal.aborted) setRead({scope,failed:true}); });
    },50);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [active,available,online,scope,sequence,attempt]);
  return {final,online,scope,input,current:available ? current : undefined,
    again:() => retry(n=>n+1),deny:() => setRead({scope,failed:true})};
}

function PreviewDetail({task,revision,query,entryKey,active}:{
  task:AgentTask; revision:number; query:ReturnType<typeof useSnapshot>; entryKey:string; active:boolean;
}) {
  const { t } = useLanguage();
  const sequence = query.current?.data?.sequence;
  const [result,setResult] = useState<{id:string;data:CreationPreview}>();
  const id = JSON.stringify([query.scope,entryKey,sequence]);
  useEffect(() => {
    if (sequence === undefined || !query.online || !active) return;
    const controller = new AbortController();
    api.creationPreview({...query.input,key:entryKey,expectedSequence:sequence},controller.signal).then(data => {
      if (controller.signal.aborted) return;
      if (data.status === 'refresh') { query.again(); return; }
      if (data.sequence === sequence) setResult({id,data});
    }).catch(() => { if (!controller.signal.aborted) query.deny(); });
    return () => controller.abort();
  },[id,query.online,active]);
  const entry = result?.id === id && result.data.entry;
  return entry ? <CandidateBody task={task} entry={entry} revision={revision}/> : <p>{t('dwWait')}</p>;
}

export function LiveProposal({task,revision,active,overview}: {overview:boolean;task:AgentTask;revision:number;active:boolean}) {
  const {t} = useLanguage();
  const [part,setPart] = useState<number>();
  const marker = task.creationPreview;
  const count = marker?.batchCount ?? 0;
  const batch = count && typeof part === 'number' && part < count ? part :
    marker?.stage === 'materials' ? 0 : undefined;
  const query = useSnapshot(task,revision,batch,active);
  const data = query.current?.data;
  const body = new Set(data?.bodyKeys);
  const paused = ['failed','interrupted','paused','waiting','blocked'].includes(task.status);
  const material = batch !== undefined;
  const structure = data?.structure ?? empty;
  const current = useRef<{total:number;batch?:number}>({total:0});
  const [added,setAdded] = useState(0);
  const total = query.final ? task.conversation!.reply?.structure?.entries.length ?? 0 : structure.entries.length;
  useEffect(() => {
    const previous = current.current;
    setAdded(previous.batch === batch && previous.total ? Math.max(0,total-previous.total) : 0);
    current.current = {total,batch};
  },[total,batch]);
  return <div className="dw-live">
    {count > 0 && <div className="dw-sources">
      {marker?.stage !== 'materials' && <Button size="xs" variant={!material ? 'secondary':'ghost'} onClick={()=>setPart(undefined)}>{t('dwMain')}</Button>}
      <Button size="xs" variant={material ? 'secondary':'ghost'} onClick={()=>setPart(0)}>{t('dwMaterials')} · {count}</Button>
      {material && <>
        <Button size="xs" variant="outline" disabled={!batch} onClick={()=>setPart(batch-1)}>{t('dwPrevious')}</Button>
        <Input key={batch} className="w-20" type="number" min={1} max={count} defaultValue={batch+1} aria-label={t('dwBatchNumber')}
          onBlur={event => {
            const n = event.target.valueAsNumber;
            if (Number.isInteger(n) && n>=1 && n<=count) setPart(n-1);
            else event.target.value = String(batch+1);
          }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}/>
        <Button size="xs" variant="outline" disabled={batch+1>=count} onClick={()=>setPart(batch+1)}>{t('dwNext')}</Button>
      </>}
    </div>}
    {query.current?.failed ? <p role="alert">{t('dwBlocked')} <Button size="xs" onClick={query.again}>{t('retry')}</Button></p> :
      <ProposalBrowser active={active} overview={overview} key={batch ?? 'main'} task={task} revision={revision}
        snapshot={query.final ? undefined : structure}
        empty={query.final ? undefined : paused ? task.step : t('dwGenerating')}
        progress={query.final ? undefined : <span role="status">
          {!query.online ? t('dwOffline') : paused ? t('dwStopped') : material ? t('dwMaterial',{n:batch+1}) :
            total ? t('dwLive',{count:total}) : task.step}
          {' · '}{task.conversation!.mode === 'apply' ? t('dwAuto') : material && task.status === 'completed' ? t('dwBatchDone') : t('dwReviewHint')}
          {query.current?.time && ' · '+t('dwAsOf',{time:query.current.time})}
          {!!(data?.missing || data?.omitted) && ' · '+t('dwGaps',{missing:data?.missing ?? 0, omitted:data?.omitted ?? 0})}
        </span>}
        status={query.final ? undefined : entry => body.has(entry.key) ?
          {status:t('dwReady'),tone:'pending'} : task.conversation!.bodyEnabled === false ?
          {status:t('dwFrame'),tone:'pending'} : {status:t(material || entry.existingId ? 'dwCheck' : 'dwMissing'),tone:'writing'}}
        detail={query.final ? undefined : id => <PreviewDetail active={active} task={task} query={query} revision={revision} entryKey={id}/>}
        added={added} clearAdded={()=>setAdded(0)}
      />}
  </div>;
}
