import { forwardRef, useEffect, useId, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { appendDraftStructure, command, confirmWorld, editWorld, newWorld, titleOf, type DraftStructureChanges } from '../../../client/wiki.ts';
import { useLanguage } from '../language.tsx';
import { ApiClientError } from '../../../client/index.ts';
import type { EntryDetail, WorldList, WorldSummary } from '../../../contracts/workspace-read.ts';
import type { WorkspaceCommand } from '../../../contracts/workspace.ts';
import type { ResourceQuote } from './live-space.tsx';
import { api } from '../api.ts';
import { useDirtyGuard, type DirtyHandle } from '../hooks/useDirtyGuard.ts';
import { emptyState, entryNotes, errorText, readEntryNotes, saveWorkspace, UncertainWorkspaceSave, useWorkspaceRead, workspaceState } from '../workspace-data.ts';
import { pathFor, type View } from '../world.ts';
import { Button } from './ui/button.tsx';
import { Input } from './ui/input.tsx';
import { Textarea } from './ui/textarea.tsx';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog.tsx';
import { fileLabel, ReadStatus } from './live-workspace.tsx';
import { Page, ResourceRow } from './workspace-pages.tsx';
import { IdeationStart, type IdeationMode } from './ideation-start.tsx';
import { DraftSuggestions } from './live-collaboration.tsx';
import { useLiveCollaboration } from '../hooks/use-collaboration.ts';
import { previewable } from './live-proposal.tsx';
import { ProposalSession } from './proposal-session.tsx';
import { DraftStructure } from './draft-structure.tsx';
import { CallLimit } from './call-limit.tsx';
import { SettingsSelect } from './settings-select.tsx';
import { FileTree } from './file-tree.tsx';
import { FileBadge, MaterialPicker, SpaceSelection } from './material-picker.tsx';
import { fileName, uploadFiles, validateUploads } from '../space-upload.ts';
import { materialPattern, maxFiles, type MaterialMode } from '../../../contracts/space-materials.ts';
import type { CreationRequest } from '../../../contracts/creation-chat.ts';

type WorldFormProps = {
  world?: WorldSummary;
  list?: WorldList;
  active: boolean;
  revision: number;
  refresh(list: WorldList): void;
  navigate(path: string): void;
  begin?(id: string, name: string, quotes: ResourceQuote[], modelRevision: number, mode: IdeationMode, bodyEnabled: boolean, materials?: MaterialMode): void;
  ready?: boolean;
  previewTask?: string;
  selectedQuotes?: ResourceQuote[];
  openAssistant?(): void;
  preferredMode: CreationRequest['mode'];
  section: string;
  archived?: boolean;
};
type Blueprint = { detail?: EntryDetail; name: string; notes: string; notesUnavailable?: boolean };
type SaveIntent = 'save' | 'structure' | 'confirm' | 'chat';
const emptyStructure: DraftStructureChanges = { items: [], updates: {}, removedRelations: {}, fields: [] };
class DraftStructureConflict extends Error {}

async function readBlueprint(worldId: string) {
  const detail = await api.entry(worldId, worldId);
  return { detail, name: titleOf(workspaceState(detail), detail.object), ...await readEntryNotes(detail) };
}

export const WorldForm = forwardRef<DirtyHandle, WorldFormProps>(function WorldForm(props, ref) {
  const { world, active, revision } = props;
  const root = useWorkspaceRead(world?.id ?? '', () => readBlueprint(world!.id), active, revision);
  if (world && !root.data) return <section className="reading-page"><ReadStatus {...root} /></section>;
  return <WorldFormFields ref={ref} {...props} initial={root.data} />;
});

const WorldFormFields = forwardRef<DirtyHandle, WorldFormProps & { initial?: Blueprint }>(function WorldFormFields({ world, list, refresh, navigate, begin, ready, previewTask, selectedQuotes = [], openAssistant, preferredMode, section, archived, initial, active, revision }, ref) {
  const {view:collaboration} = useLiveCollaboration();
  const tasks = collaboration?.tasks ?? [];
  const inWorld = world && world.status === 'draft' && !archived ? tasks.filter(item => item.conversation?.worldId === world.id) : [];
  const pendingCreation = inWorld.some(item => (item.adoption || item.conversation?.phase) &&
    !item.receipt && ['queued','running','waiting','blocked','paused','interrupted'].includes(item.status));
  const unsavedRounds = inWorld.filter(item => item.status === 'completed' && previewable(item,world!.id,tasks)).length;
  const blank: Blueprint = { name: '', notes: '' };
  const baseline = initial ?? blank;
  const fieldId = useId();
  const [name, setName] = useState(baseline.name);
  const [notes, setNotes] = useState(baseline.notes);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [conflict, setConflict] = useState(false);
  const [structureConflict, setStructureConflict] = useState(false);
  const [saved, setSaved] = useState(baseline);
  const [files, setFiles] = useState<File[]>([]);
  const [structure, setStructure] = useState(emptyStructure);
  const [launchStep, setLaunchStep] = useState<'materials' | 'confirm'>();
  const startButton = useRef<HTMLButtonElement>(null);
  const saveRecovery = useRef<HTMLButtonElement>(null);
  const saveError = useRef<HTMLParagraphElement>(null);
  const launchStepRef = useRef(launchStep);
  const changeLaunchStep = (step?: typeof launchStep) => {
    launchStepRef.current = step;
    setLaunchStep(step);
  };
  const restoreLaunchFocus = () => { if (!launchStepRef.current) startButton.current?.focus(); };
  const saving = useRef(false);
  type Launch = { quotes: ResourceQuote[]; modelRevision: number; mode: IdeationMode; bodyEnabled: boolean; materials?: MaterialMode };
  const { t } = useLanguage();
  type Save = { command: WorkspaceCommand; worldId: string; intent: SaveIntent; launch?: Launch; stage: 'draft' | 'upload' | 'commit'; canReopen?: boolean };
  const [pending, setPending] = useState<Save>();
  const hasStructureChanges = structure.items.length > 0 || structure.fields.length > 0 || Object.keys(structure.updates).length > 0;
  const hasInput = name !== saved.name || notes !== saved.notes || files.length > 0 || hasStructureChanges;
  const directory = useWorkspaceRead(section === 'draft' ? world?.id ?? '' : '', () => api.directory(world!.id), active, revision);
  const sources = useWorkspaceRead(world?.id ?? '', () => api.files(world!.id), active && !archived, revision);
  const prompts = useWorkspaceRead(launchStep ? 'prompt-settings' : '', api.prompts, active, revision);
  const model = useWorkspaceRead(launchStep ? 'model-settings' : '', api.modelSettings, active, revision);
  const [options, setOptions] = useState<MaterialMode>({ mode: 'quick', budget: 30 });
  const [selection, setSelection] = useState<Map<string, boolean>>(new Map());
  const stagedId = useRef(crypto.randomUUID());
  const available = (sources.data?.files ?? []).filter(f => materialPattern.test(f.path));
  const explicit = new Set(selectedQuotes.map(q => q.resourceId));
  const savedMaterials = available.filter(f => !explicit.has(f.id) && (selection.get(f.id) ??
    (/^资料\/构思\/导入\//.test(f.path) || /^资料\/(?:构思\/[a-f0-9]{8}\/|[a-f0-9]{8}\/)?[^/]+\.(txt|md|markdown)$/i.test(f.path))));
  const referenced = [...selectedQuotes.filter(q => selection.get(q.resourceId) !== false), ...savedMaterials.map(file => ({
    worldId: file.worldId, resourceId: file.id, version: file.version, path: file.path, text: '',
  }))];
  const uploads = new Set(files.map(file => '资料/构思/导入/' + fileName(file)));
  const count = referenced.filter(q => !uploads.has(q.path)).length + files.length;
  const byId = new Map(available.map(f => [f.id,f]));
  const sizes = referenced.filter(q => !uploads.has(q.path)).map(q => byId.get(q.resourceId)?.bytes);
  const total = files.reduce((n,file) => n + file.size,0) + sizes.reduce<number>((n,size) => n + (size ?? 0),0);
  const complete = count > 0 && options.mode === 'complete';
  useDirtyGuard(ref, () => busy || Boolean(pending) || hasInput);
  const remoteRevision = initial?.detail?.revision ?? -1;
  const savedRevision = saved.detail?.revision ?? -1;
  useEffect(() => {
    if (!initial || busy || pending || hasInput || remoteRevision <= savedRevision) return;
    setSaved(initial);
    setName(initial.name);
    setNotes(initial.notes);
  }, [initial, busy, pending, hasInput, remoteRevision, savedRevision]);

  async function verifyDraftStructure(worldId: string, structure: DraftStructureChanges) {
    for (const [id, update] of Object.entries({ ...structure.updates, ...structure.removedRelations })) {
      const latest = await api.entry(worldId, id).catch(error => {
        if (error instanceof ApiClientError && error.status === 404) return undefined;
        throw error;
      });
      if (Number(latest?.object.fields['sys.version']?.[0]) !== update.observedVersion ||
        (id in structure.removedRelations && latest?.object.fields['sys.kind']?.[0] !== 'relation')) {
        setStructureConflict(true);
        throw new DraftStructureConflict(`「${update.title}」已变化，请重新打开该条目或关系核对后应用到草案。`);
      }
    }
    const fieldVersions = [
      ...structure.fields.flatMap(field => field.observedVersion === undefined ? [] : [[field.id, field.observedVersion] as const]),
      ...structure.items.flatMap(item => item.kind === 'entry' ? Object.entries(item.fieldVersions ?? {}) : []),
      ...Object.values(structure.updates).flatMap(update => Object.entries(update.fieldVersions ?? {})),
    ];
    if (!fieldVersions.length) return;
    const current = await api.entry(worldId, worldId);
    const versions = new Map(current.definitions.map(field => [field.id, field]));
    const changed = fieldVersions.find(([id, version]) => versions.get(id)?.version !== version);
    if (changed) {
      setStructureConflict(true);
      const name = versions.get(changed[0])?.name ?? saved.detail?.definitions.find(field => field.id === changed[0])?.name;
      throw new DraftStructureConflict(`${name ? `字段「${name}」` : '一个字段的定义'}已变化，请重新打开条目或「管理字段」核对。`);
    }
  }

  async function submit(intent: SaveIntent, launch?: Launch, nextStructure = structure) {
    if (archived || saving.current) return;
    if (intent === 'chat' && !pending && !launch) return;
    if (world && launch && !hasInput && !pending) {
      begin?.(world.id, world.name, launch.quotes, launch.modelRevision, launch.mode, launch.bodyEnabled, launch.materials);
      return;
    }
    saving.current = true;
    const heldNotes = Boolean(saved.notesUnavailable && notes !== saved.notes);
    setBusy(true); setError(''); setNotice(''); setConflict(false);
    let prepared = pending;
    try {
      if (!prepared) {
        const needsDraft = !world && files.length > 0;
        const confirm = intent === 'confirm' && !needsDraft;
        const plan: Pick<Save, 'intent' | 'launch' | 'stage'> = { intent, launch, stage: needsDraft ? 'draft' : 'upload' };
        if (needsDraft) validateUploads(files, undefined, true);
        if (world) await verifyDraftStructure(world.id, nextStructure);
        const state = saved.detail && world ? workspaceState(saved.detail, directory.data?.entries) : { ...emptyState, revision: list?.revision ?? (await api.worlds()).revision };
        if (saved.detail && world) {
          prepared = { command: editWorld(state, saved.detail.object, name.trim(), notes, name !== saved.name, !saved.notesUnavailable && notes !== saved.notes, confirm), worldId: world.id, ...plan };
        } else {
          prepared = { ...newWorld(state, name, notes, undefined, confirm ? 'created' : 'draft', stagedId.current), ...plan };
        }
        appendDraftStructure(state, prepared.command, prepared.worldId, nextStructure);
        if (referenced.some(q => uploads.has(q.path) && 'start' in q && q.start !== undefined)) {
          throw new Error('本次上传会替换已引用的选段，请先移除该选段或给文件改名。');
        }
      }
      // Give chunks a persisted owner. Retry each uncertain write with its original operation ID.
      if (prepared.stage === 'draft') {
        const id = prepared.worldId;
        setPending(prepared);
        const state = await saveWorkspace(prepared.command, async receipt => {
          const [detail, worlds] = await Promise.all([api.entry(id, id), api.worlds()]);
          refresh(worlds);
          return { ...workspaceState(detail), revision: receipt.revision };
        });
        prepared = { ...prepared, stage: 'upload', command: intent === 'confirm' ? confirmWorld(state, id) : command(state, id, []) };
        setPending(prepared);
      }
      if (prepared.stage === 'upload') {
        const { worldId: id, launch } = prepared;
        const imported = await uploadFiles(files, id, sources.data?.files ?? [], setNotice, undefined, true);
        prepared = { ...prepared, stage: 'commit', command: { ...prepared.command, changes: [...prepared.command.changes, ...imported.changes] } };
        if (launch) {
          const replaced = new Set(imported.quotes.map(item => item.resourceId));
          prepared.launch = { ...launch, quotes: [...launch.quotes.filter(item => !replaced.has(item.resourceId)), ...imported.quotes] };
        }
      }
      const action = { ...prepared, canReopen: false };
      setPending(action);
      const result = await saveWorkspace(action.command, async receipt => {
        const [worlds, latest] = await Promise.all([api.worlds(), readBlueprint(action.worldId)]);
        return { worlds, latest, newer: latest.detail.revision > receipt.revision };
      });
      setPending(undefined);
      stagedId.current = crypto.randomUUID();
      setFiles([]);
      setStructure(emptyStructure);
      setStructureConflict(false);
      directory.retry();
      refresh(result.worlds);
      if (world) {
        setSaved(result.latest);
        setName(result.latest.name);
        if (!heldNotes) setNotes(result.latest.notes);
      } else {
        setSaved(blank);
        setName(''); setNotes('');
      }
      const newerContent = world && result.newer && (result.latest.name !== name.trim() || result.latest.notes !== notes);
      setNotice(heldNotes ? '保存完成。尚未提交的灵感描述仍保留。' : newerContent ? '保存完成。服务器已有更新，表单已显示最新内容。' : action.intent === 'confirm' || world?.status === 'created' ? '世界已保存' : '世界草案已保存');
      if (action.intent === 'confirm' && !heldNotes) navigate(pathFor(action.worldId, 'wiki', 'index'));
      else if (action.intent === 'save' && !world) navigate(pathFor('', 'home', 'drafts'));
      else if (!world) navigate(pathFor(action.worldId, 'create'));
      if (action.launch) begin?.(action.worldId, result.latest.name || '未命名世界', action.launch.quotes, action.launch.modelRevision, action.launch.mode, action.launch.bodyEnabled, action.launch.materials);
    } catch (cause) {
      if (!(cause instanceof UncertainWorkspaceSave)) {
        if (!world && files.length && prepared && prepared.stage !== 'draft') setPending({ ...prepared, canReopen: true });
        else setPending(undefined);
      }
      setNotice('');
      setConflict(cause instanceof DraftStructureConflict || cause instanceof ApiClientError && cause.code === 'VERSION_CONFLICT');
      setError(errorText(cause));
    } finally { saving.current = false; setBusy(false); }
  }
  async function readLatest() {
    setBusy(true);
    try {
      const nextList = await api.worlds();
      refresh(nextList);
      if (world) {
        const latest = await readBlueprint(world.id);
        directory.retry();
        if (name === saved.name) setName(latest.name);
        if (notes === saved.notes) setNotes(latest.notes);
        setSaved(latest);
        setNotice('已读取新版本。编辑过的输入仍保留，请与下面的内容核对后再保存。');
      } else setNotice('已读取最新世界列表。你的草案仍保留，可以重新保存。');
      setConflict(false); setError('');
    } catch (cause) { setError(errorText(cause)); }
    finally { setBusy(false); }
  }
  if (section !== 'draft') return <Page title={section === 'notes' ? '资料' : '世界设定'}>
    <p className="whitespace-pre-wrap">{notes || '可以先在草案里写下世界设定。'}</p>
    {section === 'notes' && <><ReadStatus {...sources} />
      {sources.data?.files.map(source => <ResourceRow key={source.id} href={pathFor(source.worldId, 'space', source.id)} title={fileLabel(source.path).title} file />)}
    </>}
    <Button asChild size="sm" variant="outline"><a href={pathFor(world?.id ?? '', 'create')}>返回草案</a></Button>
  </Page>;
  const locked = busy || Boolean(pending) || archived;
  const tooManyMaterials = count > maxFiles;
  const canLaunch = Boolean(model.data?.configured && (!world || sources.data && !sources.error) && !tooManyMaterials && (!count || Number.isInteger(options.budget) && options.budget >= 3 && options.budget <= 10000));
  return <section className="reading-page draft-workspace">
    <header className="reading-header">
      <h1>{world?.status === 'created' ? '世界蓝图' : '世界草案'}</h1>
      <div className="draft-actions">
        {pending && !busy ? <Button ref={saveRecovery} type="button" onClick={() => void submit(pending.intent)}>核对并重试原保存</Button> : <>
          <Button type="submit" form={fieldId} variant="outline" disabled={busy || conflict || archived}>{world?.status === 'created' ? '保存蓝图' : '保存草案'}</Button>
          {begin && <Button ref={startButton} type="button" variant="outline" disabled={busy || conflict || !ready} onClick={() => changeLaunchStep('materials')}><Sparkles />构思</Button>}
          {world?.status !== 'created' && <Button type="button" disabled={busy || conflict || archived || pendingCreation} onClick={() => void submit('confirm')}>确认创建</Button>}
        </>}
      </div>
    </header>
    {pendingCreation ? <p className="dw-notice">{t('dwConfirmWait')}</p> : unsavedRounds > 0 &&
      <p className="dw-notice">{t('dwConfirmNote',{count:unsavedRounds})}</p>}
    <form id={fieldId} className="draft-world-name" onSubmit={event => { event.preventDefault(); void submit('save'); }}>
      <label htmlFor={fieldId + '-name'}>世界名称</label>
      <Input id={fieldId + '-name'} value={name} disabled={locked} onChange={event => setName(event.target.value)} placeholder="未命名世界" />
    </form>
    {world && <ReadStatus {...directory} />}
    <ProposalSession key={world?.id ?? 'new'}>
    <DraftStructure previewTask={previewTask} key={world?.id ?? 'new'} workspace={!archived && world?.status !== 'created'} notes={notes} worldId={world?.id ?? ''} revision={revision} active={active} entries={directory.data?.entries ?? []}
      root={saved.detail} structure={structure} change={setStructure} hasChanges={hasStructureChanges} saving={busy}
      save={next => submit('structure', undefined, next)} restoreSaveFocus={() => {
        const target = saveRecovery.current ?? saveError.current;
        target?.focus();
        return Boolean(target);
      }}
      locked={locked || conflict || directory.loading} archived={Boolean(archived)}>
      <div className="draft-foundation">
        <label htmlFor={fieldId + '-notes'}>世界设定</label>
        <Textarea id={fieldId + '-notes'} value={notes} disabled={locked} readOnly={saved.notesUnavailable}
          onChange={event => setNotes(event.target.value)} placeholder={t('dwIntro')} />
        {saved.notesUnavailable && <p className="wiki-note">世界设定保存在原件中。</p>}
      </div>
    </DraftStructure>
    {world && !archived && <DraftSuggestions worldId={world.id} onAdopt={openAssistant} />}
    </ProposalSession>
    <Dialog open={active && launchStep === 'materials'} onOpenChange={open => { if (!open) changeLaunchStep(); }}>
      <DialogContent className="ideation-prep" aria-describedby={undefined} onCloseAutoFocus={event => { event.preventDefault(); restoreLaunchFocus(); }}>
        <DialogHeader><DialogTitle>构思材料</DialogTitle></DialogHeader>
        <div className="draft-materials">
          <label htmlFor={fieldId + '-idea'}>灵感描述</label>
          <Textarea id={fieldId + '-idea'} value={notes} disabled={locked} readOnly={saved.notesUnavailable}
            onChange={event => setNotes(event.target.value)} />
          <MaterialPicker draft files={files} change={setFiles} locked={locked} />
          <SpaceSelection files={available} selected={new Set(referenced.map(q => q.resourceId))} toggle={(ids, on) =>
            setSelection(prev => { const next = new Map(prev); ids.forEach(id => next.set(id, on)); return next; })} />
          {referenced.length > 0 && <FileTree className="material-attachments" label="已保存的材料" items={referenced}
            path={file => file.path} render={file => <FileBadge path={file.path} note={'start' in file && file.start !== undefined ? '选段' : '空间'} />} />}
          {count > 0 && <fieldset className="material-options" disabled={locked}>
            <legend className="sr-only">整理设置</legend>
            <div className="material-total"><span>本轮使用 {count} 份材料</span>
              {total > 0 && <small>{sizes.includes(undefined) ? '至少 ' : ''}{total < 1000 ? total + ' B' : total < 1e6 ? Math.ceil(total/1000) + ' KB' : (total/1e6).toFixed(2) + ' MB'}</small>}
            </div>
            <SettingsSelect label="整理方式" value={options.mode} options={[{ value: 'quick', label: '快速构思' }, { value: 'complete', label: '完整整理' }]}
              onChange={mode => setOptions({ ...options, mode: mode as MaterialMode['mode'] })} />
            <CallLimit value={options.budget} change={budget => setOptions({ ...options, budget })} />
            {(!Number.isInteger(options.budget) || options.budget < 3 || options.budget > 10000) && <p role="alert">请输入 3 到 10,000 之间的整数。</p>}
            {model.data?.vectorService && <label><input type="checkbox" checked={options.embeddings === model.data.vectorService} onChange={e => setOptions({ ...options, embeddings: e.target.checked ? model.data?.vectorService : undefined })} /> 另将选中全文和检索词发送给 {model.data.vectorService}，启用语义检索。选段仅用文字检索。</label>}

          </fieldset>}
        </div>
        <ReadStatus {...model} /><ReadStatus {...sources} />
        {tooManyMaterials && <p role="alert">一次最多选择 10,000 份资料。</p>}
        {model.data && !model.data.configured && <p className="reading-description">请先配置<Button variant="link" size="sm" asChild><a href={pathFor(world?.id ?? '', 'settings', 'model')}>模型连接</a></Button>。</p>}
        <DialogFooter>
          <Button variant="ghost" onClick={() => changeLaunchStep()}>返回</Button>
          <Button variant="outline" disabled={locked || !hasInput} onClick={() => { changeLaunchStep(); void submit('save'); }}>仅保存草案</Button>
          <Button disabled={locked || !canLaunch} onClick={() => changeLaunchStep('confirm')}>继续构思</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <IdeationStart open={active && launchStep === 'confirm'} dismiss={() => changeLaunchStep()} restoreFocus={restoreLaunchFocus} reviewOnly={complete} preferredMode={complete ? 'suggest' : preferredMode}
      bodyDefault={prompts.data?.active?.features['creation.foundation']?.bodyEnabled !== false}
      notice={prompts.data?.problem || (prompts.error ? '未能读取提示词配置，请重试。' : undefined)}
      ready={canLaunch && !!prompts.data?.active}
      start={(mode, bodyEnabled) => {
        if (!model.data?.configured) return;
        changeLaunchStep();
        void submit('chat', { quotes: referenced, modelRevision: model.data.revision, mode, bodyEnabled, materials: count ? options : undefined });
      }} />
    {error && <p role="alert" tabIndex={-1} ref={saveError}>{!world && files.length > 0 && pending && pending.stage !== 'draft' ? t('draftStored') : '未保存。'}{error}</p>}
    {error && pending?.canReopen && <Button type="button" variant="outline" disabled={busy} onClick={() => {
      stagedId.current = crypto.randomUUID();
      setPending(undefined); setFiles([]); setName(''); setNotes(''); setStructure(emptyStructure);
      navigate(pathFor(pending.worldId, 'create'));
    }}>{t('reopenDraft')}</Button>}
    {!conflict && hasInput && remoteRevision > savedRevision && <p role="status">服务器已有更新。你的输入仍在，保存时会核对版本。</p>}
    {conflict && !pending && <Button ref={saveRecovery} variant="outline" disabled={busy} onClick={() => void readLatest()}>读取最新版本，保留我的输入</Button>}
    {structureConflict && <Button variant="outline" size="sm" disabled={busy || Boolean(pending)} onClick={() => {
      setStructure(previous => ({ ...previous, updates: {}, fields: previous.fields.filter(field => field.observedVersion === undefined) }));
      setStructureConflict(false); setError(''); directory.retry();
    }}>撤回对已有条目、关系和字段的修改</Button>}
    {notice && <p role="status">{notice}</p>}
    {notice.startsWith('已读取新版本') && <details className="live-box"><summary>查看服务器版本</summary><p>{saved.name}</p><p className="live-notes">{saved.notes}</p></details>}
  </section>;
});
