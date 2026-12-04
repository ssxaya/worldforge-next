import { useRef, useState } from 'react';
import { Castle, Check, ChevronDown, House, Plus, Settings2, Star, StarOff, Trash2 } from 'lucide-react';
import type { WorldSummary } from '../../../contracts/workspace-read.ts';
import { errorText } from '../workspace-data.ts';
import { pathFor, type World } from '../world.ts';
import { Button } from './ui/button.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog.tsx';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from './ui/dropdown-menu.tsx';

type Props = {
  world: World;
  worlds: WorldSummary[];
  deletedWorlds: WorldSummary[];
  onNavigate(path: string): void;
  setDeleted(world: WorldSummary, deleted: boolean): Promise<void>;
  favorite: boolean;
  toggleFavorite(): void;
};

function WorldLabel({ world }: { world: WorldSummary }) {
  return <span className="truncate" title={world.name}>{world.name}{world.status === 'draft' ? ' · 草案' : ''}</span>;
}

export function WorldSwitch({ world, worlds, deletedWorlds, onNavigate, setDeleted, favorite, toggleFavorite }: Props) {
  const trigger = useRef<HTMLButtonElement>(null);
  const afterMenu = useRef<'manage' | WorldSummary>(undefined);
  const [menu, setMenu] = useState(false);
  const [manage, setManage] = useState(false);
  const [target, setTarget] = useState<WorldSummary>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  function openDialog(next: 'manage' | WorldSummary) {
    afterMenu.current = next;
    setMenu(false);
  }

  async function update(entry: WorldSummary, deleted: boolean) {
    setBusy(true);
    setError('');
    try { await setDeleted(entry, deleted); setTarget(undefined); }
    catch (cause) { setError(errorText(cause)); }
    finally { setBusy(false); }
  }

  return <>
    <DropdownMenu open={menu} onOpenChange={setMenu}>
      <DropdownMenuTrigger asChild>
        <Button ref={trigger} variant="ghost" className="world-switch" aria-label={`选择世界 · ${world.name}`}>
          <Castle /><span title={world.name}>{world.name}</span><ChevronDown className="world-chevron" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" sideOffset={6} className="world-popover" onCloseAutoFocus={event => {
        const next = afterMenu.current;
        if (!next) return;
        event.preventDefault();
        afterMenu.current = undefined;
        setError('');
        if (next === 'manage') setManage(true);
        else setTarget(next);
      }}>
        <DropdownMenuLabel>切换世界</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => onNavigate(pathFor('', 'home'))}><House />所有世界</DropdownMenuItem>
        {worlds.map(entry => <DropdownMenuItem key={entry.id} onSelect={() => {
          if (entry.id !== world.id) onNavigate(pathFor(entry.id, entry.status === 'draft' ? 'create' : 'home'));
        }} onContextMenu={event => {
          event.preventDefault();
          openDialog(entry);
        }}>
          <Castle /><WorldLabel world={entry} />
          {entry.id === world.id && <Check className="ml-auto" aria-label="当前世界" />}
        </DropdownMenuItem>)}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => onNavigate(pathFor('', 'create'))}><Plus />创建世界</DropdownMenuItem>
        {worlds.some(entry => entry.id === world.id) && <DropdownMenuItem onSelect={toggleFavorite}>
          {favorite ? <StarOff /> : <Star />}{favorite ? '取消收藏当前世界' : '收藏当前世界'}
        </DropdownMenuItem>}
        <DropdownMenuItem onSelect={event => { event.preventDefault(); openDialog('manage'); }}><Settings2 />管理世界</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    <Dialog open={manage || Boolean(target)} onOpenChange={open => {
      if (open || busy) return;
      setError('');
      if (target) setTarget(undefined);
      else setManage(false);
    }}>
      <DialogContent showCloseButton={false} onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus(); }} className="world-manager">
        {target ? <>
          <DialogHeader><DialogTitle>删除「{target.name}」？</DialogTitle>
            <DialogDescription>将从世界列表移除这个世界。可以在「管理世界」中恢复。</DialogDescription>
          </DialogHeader>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button autoFocus size="sm" variant="outline" disabled={busy} onClick={() => { setError(''); setTarget(undefined); }}>取消</Button>
            <Button size="sm" variant="destructive" disabled={busy} onClick={() => void update(target, true)}>{busy ? '正在删除…' : '删除世界'}</Button>
          </DialogFooter>
        </> : <>
          <DialogHeader><DialogTitle>管理世界</DialogTitle><DialogDescription>删除世界后，可以从这里恢复。</DialogDescription></DialogHeader>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <div className="world-manager-list">
            <h3>现有世界</h3>
            {worlds.length === 0 && <p>还没有世界。</p>}
            {worlds.map(entry => <div key={entry.id}><WorldLabel world={entry} />
              <Button variant="ghost" size="icon-sm" aria-label={`删除 ${entry.name}`} disabled={busy} onClick={() => { setError(''); setTarget(entry); }}><Trash2 /></Button>
            </div>)}
            <h3>已删除的世界</h3>
            {deletedWorlds.length === 0 && <p>暂无已删除的世界。</p>}
            {deletedWorlds.map(entry => <div key={entry.id}><WorldLabel world={entry} />
              <Button variant="outline" size="sm" aria-label={`恢复 ${entry.name}`} disabled={busy} onClick={() => void update(entry, false)}>恢复</Button>
            </div>)}
          </div>
          <DialogFooter><Button size="sm" variant="outline" disabled={busy} onClick={() => setManage(false)}>完成</Button></DialogFooter>
        </>}
      </DialogContent>
    </Dialog>
  </>;
}
