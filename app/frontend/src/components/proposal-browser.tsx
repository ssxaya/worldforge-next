import type { ReactNode } from 'react';
import type { AgentTask } from '../../../contracts/collaboration.ts';
import type { CreationStructure } from '../../../contracts/creation-chat.ts';
import { useLanguage } from '../language.tsx';
import { DraftNetwork } from './draft-network.tsx';
import { Basis } from './creation-proposal.tsx';
import { DraftProperties, PeekBrowser, StoredContent } from './draft-peek.tsx';
import { useProposalSession } from './proposal-session.tsx';
import { Button } from './ui/button.tsx';
import type { BrowserRow } from './draft-browser.tsx';

export type Candidate = CreationStructure['entries'][number];

export function CandidateBody({task,entry,revision}: {task:AgentTask;entry:Candidate;revision:number}) {
  const {t} = useLanguage();
  const request = task.conversation!;
  return <>
    {entry.existingId && <><h4>{t('dwExisting')}</h4>
      <StoredContent worldId={request.worldId} id={entry.existingId} revision={revision} />
      <h4>{t('dwProposedValues')}</h4></>}
    <DraftProperties fields={entry.fields ?? []}/>
    {(!entry.existingId || entry.body) && <p className="dw-body">{entry.body || t(request.bodyEnabled === false ? 'dwFrame' : 'dwNoBody')}</p>}
    <Basis value={entry.basis} quotes={request.quotes} />
  </>;
}

export function ProposalBrowser({active, overview, task, revision, snapshot, detail, progress, status, empty, batch, added, clearAdded}: {
  active:boolean; overview:boolean; task:AgentTask;revision:number;snapshot?:CreationStructure;detail?(key:string):ReactNode;
  progress?:ReactNode;status?(entry:Candidate):Pick<BrowserRow,'status'|'tone'>;empty?:ReactNode;batch?:number;added?:number;clearAdded?():void;
}) {
  const {t} = useLanguage();
  const session = useProposalSession();
  const editor = !snapshot && session?.editors.get(task.id + ':' + (batch ?? 'all'));
  const form = editor && session?.forms.get(editor.version);
  const original = editor ? editor.original.structure : task.conversation!.reply?.structure;
  const structure = snapshot ?? (form ? form.structure : original);
  const rows = structure?.entries ?? [];
  const names = new Map(rows.map(row => [row.key,row.title]));
  const entries = new Map(original?.entries.map(row => [row.key,row]));
  const edges = structure?.relations ?? [];
  const related = (key:string) => edges.flatMap(edge => {
    if (edge.source !== key && edge.target !== key) return [];
    const incoming = edge.target === key;
    const id = incoming ? edge.source : edge.target;
    const title = names.get(id);
    return title ? [{id,title,label:edge.title,incoming}] : [];
  });
  const reply = !snapshot && task.conversation?.reply;
  const questions = [...(reply ? reply.assessment?.deferred ?? [] : []), ...structure?.openQuestions ?? []];
  return <div className="dw-proposals">
    <div className="dw-progress">
      {progress ?? <span>{t('dwNotSaved')}{form && ' · ' + t('dwChanged')}</span>}
      {!overview && !!added && <Button size="xs" variant="outline" onClick={event=>{
        const line = event.currentTarget.closest('.dw-proposals')?.querySelectorAll('tbody tr');
        line?.[Math.max(0,line.length-added)]?.scrollIntoView({block:'nearest'});
        clearAdded?.();
      }}>{t('dwAdded',{count:added})}</Button>}
      {editor && <Button size="sm" className="dw-review" onClick={() => editor.open()}><span>{t('dwReview')}</span></Button>}
    </div>
    <PeekBrowser label={t('dwProposals')} overview={overview && <>
      <strong>{t('dwTotals',{entries:rows.length,links:edges.length})}</strong>
      {reply && <>
        <p>{reply.blueprint}</p>
        {reply.assessment?.established.map((item,i)=><p key={i}>{item}</p>)}
        {reply.coverage !== undefined && <p>{t('dwMaterialInput',{size:reply.coverage,count:reply.batchCount ?? 0})}</p>}
      </>}
      {questions.length>0 && <section><h4>{t('dwQuestions')}</h4>
        {questions.map((item,i)=><p key={i}>{item}</p>)}</section>}
    </>} network={<DraftNetwork active={active}
      rows={rows.map(row=>({id:row.key,title:row.title,type:row.concept || t('dwKind')}))}
      edges={edges.map(({source,target,title})=>({source:[source],target:[target],title,
        description:(names.get(source) ?? source)+' → '+(names.get(target) ?? target)}))}/>} rows={rows.map(entry => {
      const edited = form && JSON.stringify(entries.get(entry.key)) !== JSON.stringify(entry);
      const warn = entry.basis?.kind === 'candidate' && !!entry.basis.excerpt;
      return {id:entry.key,title:entry.title,type:entry.concept || t('dwKind'),links:related(entry.key).length,
        summary:entry.body?.replace(/^#+\s*/,'').slice(0,90),
        ...(status?.(entry) ?? {status:t(edited ? 'dwEdited' : warn ? 'dwCheck' : 'dwProposed'),
          tone:warn ? 'attention' as const : 'pending' as const})};
    })} links={related} empty={empty ?? t('dwRemoved')} detail={id => detail ? detail(id) : <>
      <CandidateBody task={task} entry={rows.find(e => e.key === id)!} revision={revision}/>
      {editor && <Button variant="outline" size="sm" onClick={() => editor.open(id)}>{t('dwReviewRow')}</Button>}
    </>}/>
  </div>;
}
