import {useLanguage} from '../language.tsx';
import { useState } from 'react';
import type { AgentTask, Decision } from '../../../contracts/collaboration';
import { useLiveCollaboration } from '../hooks/use-collaboration';
import type {Message} from '../i18n.ts';
import { Button } from './ui/button';
import { Textarea } from './ui/textarea';
import '../styles/conflict.css';

const single = (a: unknown[]) => a.length === 1 && typeof a[0] === 'string';
const display = (a: unknown[]) => single(a) ? String(a[0]) : JSON.stringify(a);

export function ConflictPanel({ task }: { task: AgentTask }) {
  const {t}=useLanguage();
  const { act, retry } = useLiveCollaboration();
  const [review, setReview] = useState<{revision:number; picks:Record<string,Decision['choice']>}>();
  const [manual, setManual] = useState<Record<string,string>>({});
  const [busy,setBusy] = useState(false);
  const [error,setError]=useState<Message>();
  const comparison = task.comparison;
  if (!comparison || task.status !== 'conflict') return null;
  // A background refresh can replace the comparison while this panel is open.
  // Keep the user's draft, but require a fresh choice for this revision.
  const picks = review?.revision === comparison.revision ? review.picks : {};
  async function apply() {
    if (!comparison || busy) return;
    setBusy(true);
    try {
      const decisions = comparison.fields.map(f => {
        const choice = picks[f.key]!;
        const value = manual[f.key] ?? display(f.proposed);
        return {key:f.key,choice,value:choice==='manual' ? single(f.proposed) ? [value] : JSON.parse(value) : undefined};
      });
      await act({type:'task.resolve',id:task.id,expectedVersion:task.version,revision:comparison.revision,decisions});
    } catch(e) {setError(e instanceof SyntaxError ? 'arrayError' : 'failed'); setReview(undefined); retry();}
    finally { setBusy(false); }
  }
  return <details className="conflict-panel"><summary>{t('resolve',{revision:comparison.revision})}</summary>
    <p>{task.title}</p>
    {review && review.revision !== comparison.revision && <p role="status">{t('updated')}</p>}
    {comparison.fields.map(f => <fieldset key={f.key} disabled={busy}><legend>{f.label}</legend>
      <p>{t('start')}</p><pre>{display(f.before)}</pre>
      <p>{t('saved')}</p><pre>{display(f.current)}</pre>
      <p>{t('proposed')}</p><pre>{display(f.proposed)}</pre>
      {(['current','proposed','manual'] as const).map(c=><Button key={c} size="sm" type="button"
        aria-pressed={picks[f.key]===c} variant={picks[f.key]===c?'default':'outline'}
        onClick={()=>setReview({revision:comparison.revision,picks:{...picks,[f.key]:c}})}>{t(({current:'keep',proposed:'accept',manual:'merge'} as const)[c])}</Button>)}
      {picks[f.key]==='manual' && <label>{t(single(f.proposed)?'mergeText':'mergeArray')}
        <Textarea value={manual[f.key] ?? display(f.proposed)} onChange={e=>setManual({...manual,[f.key]:e.target.value})}/></label>}
    </fieldset>)}
    {error && <p role="alert">{t(error)}</p>}
    <Button type="button" disabled={busy || comparison.fields.some(f=>!picks[f.key])} onClick={()=>void apply()}>{t('checkAccess')}</Button>
    <Button type="button" variant="ghost" disabled={busy} onClick={e=>e.currentTarget.closest('details')?.removeAttribute('open')}>{t('cancel')}</Button>
  </details>;
}
