import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { WorkspaceState } from '../../contracts/workspace.ts';
import { bodyRefs, resourceText, titleOf } from '../../client/wiki.ts';
import { useWorkspaceRead } from './workspace-data.ts';

export type OpenEntry = (id: string, newTab?: boolean) => void;
export const WikiPreviewContext = createContext<((id: string) => void) | undefined>(undefined);
export const WikiPreviewLoader = createContext<((id: string) => Promise<string>) | undefined>(undefined);
function excerpt(state: WorkspaceState, id: string) {
  const object = state.objects.find(o => o.id === id), body = object && bodyRefs(state, object)[0];
  try { return body ? resourceText(state, body.resource, body.version) : '还没有正文，可打开查看字段。'; }
  catch { return '正文资源暂不可读，可打开查看字段或下载原件。'; }
}
function PreviewText({ state, id, onOpen }: { state: WorkspaceState; id: string; onOpen: OpenEntry }) {
  const loader = useContext(WikiPreviewLoader);
  const preview = useWorkspaceRead(loader ? id : '', () => loader!(id));
  if (preview.loading) return <p>正在读取预览…</p>;
  if (preview.error) return <button type="button" onClick={preview.retry}>重新读取预览</button>;
  return <WikiMarkdown text={preview.data ?? excerpt(state, id)} state={state} onOpen={onOpen} />;
}
function WikiLink({ id, state, onOpen, children }: { id: string; state: WorkspaceState; onOpen: OpenEntry; children: ReactNode }) {
  const [hover, setHover] = useState(false), anchor = useRef<HTMLButtonElement>(null), card = useRef<HTMLElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), pin = useContext(WikiPreviewContext);
  const touch = useRef(false);
  const close = () => { anchor.current?.focus({ preventScroll: true }); setHover(false); };
  const keep = () => { clearTimeout(timer.current); setHover(true); };
  const leave = () => { clearTimeout(timer.current); timer.current = setTimeout(() => setHover(false), 250); };
  useEffect(() => () => clearTimeout(timer.current), []);
  useLayoutEffect(() => {
    if (!hover || !anchor.current || !card.current) return;
    const rect = anchor.current.getBoundingClientRect(), popup = card.current;
    popup.style.left = `${Math.max(12, Math.min(rect.left, innerWidth - popup.offsetWidth - 12))}px`;
    popup.style.top = `${Math.max(12, rect.bottom + popup.offsetHeight + 20 < innerHeight ? rect.bottom + 8 : rect.top - popup.offsetHeight - 8)}px`;
  }, [hover]);
  const object = state.objects.find(o => o.id === id)!;
  return <><button ref={anchor} type="button" className="wiki-inline-link" data-entry-link={id} aria-expanded={hover} onKeyDown={e => {
    if (e.key === 'Escape') close();
    if (e.key === 'ArrowDown') {
      e.preventDefault(); keep();
      requestAnimationFrame(() => card.current?.querySelector('button')?.focus());
    }
  }} title={titleOf(state, object)} onMouseEnter={keep} onMouseLeave={leave} onFocus={keep} onBlur={leave} onClick={e => {
    if (touch.current && e.detail) { touch.current = false; keep(); return; }
    setHover(false); onOpen(id, e.ctrlKey || e.metaKey); }} onPointerDown={e => { touch.current = e.pointerType === 'touch'; if (e.button === 1) { e.preventDefault(); setHover(false); onOpen(id, true); } }} onAuxClick={e => { if (e.button === 1) e.preventDefault(); }}>{children}</button>
    {hover && createPortal(<aside ref={card} className="wiki-hover-preview" aria-label="条目悬停预览" onMouseEnter={keep} onMouseLeave={leave} onFocus={keep} onBlur={leave} onKeyDown={e => { if (e.key === 'Escape') close(); }}><div className="wiki-preview-heading"><button onClick={() => { setHover(false); onOpen(id); }}>{titleOf(state, object)}</button>{pin && <button onClick={() => { pin(id); setHover(false); }}>固定预览</button>}<button aria-label="关闭预览" onClick={close}>×</button></div><PreviewText id={id} state={state} onOpen={onOpen} /></aside>, document.body)}
  </>;
}
export function WikiPreviewCard({ id, index, state, onOpen, onClose }: { id: string; index: number; state: WorkspaceState; onOpen: OpenEntry; onClose(): void }) {
  const card = useRef<HTMLElement>(null), drag = useRef<{ x: number; y: number; left: number; top: number } | undefined>(undefined);
  useLayoutEffect(() => {
    if (!card.current) return;
    card.current.style.left = `${Math.max(12, innerWidth - card.current.offsetWidth - 24 - index * 26)}px`;
    card.current.style.top = `${Math.min(100 + index * 30, Math.max(12, innerHeight - card.current.offsetHeight - 12))}px`;
  }, []);
  const object = state.objects.find(o => o.id === id); if (!object) return null;
  return <aside ref={card} aria-label={`固定预览${titleOf(state, object)}`}><div className="wiki-preview-heading" aria-label="拖动预览" onPointerDown={e => {
    if ((e.target as Element).closest('button') || e.button !== 0 || !card.current) return;
    const rect = card.current.getBoundingClientRect(); drag.current = { x: e.clientX, y: e.clientY, left: rect.left, top: rect.top }; e.currentTarget.setPointerCapture(e.pointerId);
  }} onPointerMove={e => {
    if (!drag.current || !card.current) return;
    card.current.style.left = `${Math.max(0, Math.min(innerWidth - card.current.offsetWidth, drag.current.left + e.clientX - drag.current.x))}px`;
    card.current.style.top = `${Math.max(0, Math.min(innerHeight - 50, drag.current.top + e.clientY - drag.current.y))}px`;
  }} onPointerUp={() => { drag.current = undefined; }} onPointerCancel={() => { drag.current = undefined; }}><span>拖动</span><button onClick={() => onOpen(id)}>{titleOf(state, object)}</button><button aria-label={`取消预览${titleOf(state, object)}`} onClick={onClose}>×</button></div><PreviewText id={id} state={state} onOpen={onOpen} /></aside>;
}

interface Node { type: string; value?: string; url?: string; children?: Node[]; position?: { start: { offset: number }; end: { offset: number } } }

// Only map literal source slices. Escapes and entities can change the rendered length.
function sourceText(value: string, start?: number) {
  return { type: 'text', value, ...(start === undefined ? {} : {
    data: { hName: 'span', hProperties: { 'data-wiki-offset': start } },
  }) };
}
function wikiLinks() {
  return (tree: unknown, file: { value: unknown }) => {
    const source = String(file.value);
    const walk = (node: Node) => {
      if (!node.children || ['code', 'inlineCode', 'image'].includes(node.type)) return;
      node.children = node.children.flatMap(child => {
        if (child.type !== 'text' || !child.value) { walk(child); return [child]; }
        const pos = child.position;
        const literal = pos && source.slice(pos.start.offset, pos.end.offset) === child.value;
        const part = (value: string, at: number) => sourceText(value, literal ? pos.start.offset + at : undefined);
        if (node.type === 'link') return [part(child.value, 0)];
        const output: Node[] = []; let last = 0;
        for (const match of child.value.matchAll(/\[\[([^\n\[\]|]+)(?:\|([^\n\[\]]+))?\]\]/g)) {
          if (match.index! > last) output.push(part(child.value.slice(last, match.index), last));
          output.push({ type: 'link', url: `#entry/${encodeURIComponent(match[1]!)}`, children: [part(match[2] || match[1]!, match.index! + (match[2] ? match[1]!.length + 3 : 2))] });
          last = match.index! + match[0].length;
        }
        if (last < child.value.length) output.push(part(child.value.slice(last), last));
        return output.length ? output : [child];
      });
    };
    walk(tree as Node);
  };
}
export function WikiMarkdown({ text, state, onOpen, unstyled, decorate, readOnly }: {
  text: string; state: WorkspaceState; onOpen: OpenEntry; unstyled?: boolean; readOnly?: boolean;
  decorate?(offset: number, text: string): ReactNode;
}) {
  const body = <ReactMarkdown remarkPlugins={[remarkGfm, wikiLinks]} skipHtml components={{
    span: ({ node, children }) => {
      const offset = Number(node?.properties?.['data-wiki-offset'] ?? node?.properties?.dataWikiOffset);
      return <span data-wiki-offset={Number.isInteger(offset) ? offset : undefined}>
        {decorate && Number.isInteger(offset) && typeof children === 'string' ? decorate(offset, children) : children}
      </span>;
    },
    h1: ({ children }) => unstyled ? <h2>{children}</h2> : <h1>{children}</h1>,
    img: ({ alt }) => <span className="image-placeholder">[图片：{alt || '未命名'}]</span>,
    a: ({ href, children }) => {
      if (readOnly) return <span className="underline">{children}</span>;
      if (href?.startsWith('#entry/')) {
        let id: string; try { id = decodeURIComponent(href.slice(7)); } catch { return <span className="wiki-missing-link">{children}（引用格式无效）</span>; }
        const target = state.objects.find(o => o.id === id);
        return target ? <WikiLink id={id} state={state} onOpen={onOpen}>{children}</WikiLink>
          : <span className="wiki-missing-link" title="引用目标不存在；不会自动创建条目">{children}（缺失）</span>;
      }
      if (href?.startsWith('#')) return <a href={href}>{children}</a>;
      return <a href={href} target="_blank" rel="noreferrer noopener">{children}</a>;
    },
  }}>{text}</ReactMarkdown>;
  return unstyled ? body : <article className="markdown-body wiki-markdown">{body}</article>;
}
