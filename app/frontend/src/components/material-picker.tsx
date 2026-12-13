import { useRef, useState } from 'react';
import { FileText, FolderPlus, Paperclip, X } from 'lucide-react';
import { fileName, rejected } from '../space-upload.ts';
import { Button } from './ui/button.tsx';
import type { Resource } from '../../../contracts/workspace.ts';

export function FileBadge({ path, note }: { path: string; note?: string }) {
  const name = path.split('/').at(-1) || path;
  return <span className="material-badge" title={path}>
    <FileText aria-hidden="true" />
    <span><strong>{name}</strong><small>{[path.slice(0, -name.length), note].filter(Boolean).join(' · ')}</small></span>
  </span>;
}

export function MaterialPicker({ files, change, locked, draft }: { draft?: boolean; files: File[]; change(files: File[]): void; locked?: boolean }) {
  const picker = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const [errors, report] = useState<string[]>([]);
  function add(input: HTMLInputElement) {
    const chosen = Array.from(input.files ?? []);
    const byName = new Map(files.map(f => [fileName(f), f]));
    const skipped: string[] = [];
    for (const file of chosen) {
      const reason = rejected(file);
      if (reason) skipped.push(fileName(file) + ' · ' + reason);
      else {
        if (byName.has(fileName(file))) skipped.push(fileName(file) + ' · 同路径只保留最后选择的文件');
        byName.set(fileName(file), file);
      }
    }
    report(skipped);
    change([...byName.values()]);
    input.value = '';
  }
  return <div className="material-picker">
    <div className="live-actions">
      <Button type="button" variant="outline" size="sm" disabled={locked} onClick={() => picker.current?.click()}><Paperclip/>添加文件</Button>
      <Button type="button" variant="outline" size="sm" disabled={locked} onClick={() => folder.current?.click()}><FolderPlus/>添加文件夹</Button>
      <input hidden aria-label="添加 TXT 或 Markdown 旧稿、DOCX 或 PDF" type="file" ref={picker} multiple accept=".txt,.md,.markdown,.pdf,.docx" disabled={locked} onChange={e => add(e.target)} />
      <input hidden aria-label="导入整个文件夹" type="file" ref={node => { folder.current = node; if (node) node.webkitdirectory = true; }} multiple disabled={locked} onChange={e => add(e.target)} />
    </div>
    {!draft && <p>TXT、Markdown、DOCX、文字 PDF · 每份最多 100 MB</p>}
    {errors.length > 0 && <details><summary>跳过 {errors.length} 份，查看原因</summary>{errors.map((message,i) => <p key={i}>{message}</p>)}</details>}
    {files.length > 0 && <>
      {!draft && <>
        <p>将保存到空间 · {files.length} 份 · {(files.reduce((n,f) => n + f.size, 0)/1e6).toFixed(2)} MB</p>
        <p>同路径内容有变化时保留旧版，相同内容跳过。</p>
      </>}
      <ul className={draft ? 'material-attachments' : undefined} aria-label="待保存的材料">{files.slice(0,50).map(file => <li key={fileName(file)}>
        {draft ? <FileBadge path={fileName(file)} note={file.size < 1024 ** 2 ? Math.ceil(file.size/1024) + ' KB' : (file.size/1024 ** 2).toFixed(1) + ' MB'} /> : fileName(file)}
        <Button type="button" size="icon-xs" variant="ghost" aria-label={'移除 ' + fileName(file)} disabled={locked}
          onClick={() => change(files.filter(f => f !== file))}><X /></Button></li>)}</ul>
      {files.length > 50 && <p>仅列出前 50 份</p>}
      {(!draft || files.length > 1) && <Button className="justify-self-end" type="button" size="xs" variant="ghost" disabled={locked} onClick={() => change([])}>清空待上传文件</Button>}
    </>}
  </div>;
}

export function useSpacePage(files: Resource[], size: number) {
  const [filter, setFilter] = useState('');
  const [offset, setOffset] = useState(0);
  const term = filter.trim().toLowerCase();
  const shown = term ? files.filter(file => file.path.toLowerCase().includes(term)) : files;
  const page = Math.min(offset, Math.max(0, Math.ceil(shown.length / size) - 1) * size);
  const search = <input type="search" aria-label="筛选空间文件" placeholder="输入文件夹路径或文件名" value={filter}
    onChange={e => { setFilter(e.target.value); setOffset(0); }} />;
  const pagination = shown.length > size && <div className="live-actions">
    <Button type="button" variant="ghost" size="sm" disabled={!page} onClick={() => setOffset(page-size)}>上一页</Button>
    <span>{page/size + 1} / {Math.ceil(shown.length/size)}</span>
    <Button type="button" variant="ghost" size="sm" disabled={page+size >= shown.length} onClick={() => setOffset(page+size)}>下一页</Button>
  </div>;
  return { page, shown, visible: shown.slice(page, page + size), search, pagination };
}

export function SpaceSelection({ files, selected, toggle }: { files: Resource[]; selected: Set<string>; toggle(ids: string[], include: boolean): void }) {
  const { page, shown, visible, search, pagination } = useSpacePage(files, 40);
  if (!files.length) return null;
  return <details className="material-picker">
    <summary>从当前空间选择 · 已选 {files.filter(f => selected.has(f.id)).length} / {files.length} 份</summary>
    {search}
    <div className="live-actions">{[true,false].map(on => <Button key={String(on)} type="button" size="sm" variant="outline"
      onClick={() => toggle(shown.map(f => f.id),on)}>{on ? '选中' : '取消'}匹配的 {shown.length} 份</Button>)}</div>
    <ul key={page}>{visible.map(file => <li key={file.id}><label><input type="checkbox" checked={selected.has(file.id)}
      onChange={e => toggle([file.id],e.target.checked)} /> {file.path} · v{file.version}</label></li>)}</ul>
    {pagination}
  </details>;
}
