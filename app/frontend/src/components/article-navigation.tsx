import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ListTree } from 'lucide-react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from './ui/collapsible.tsx';
import { Button } from './ui/button.tsx';

// In-memory only. Never retain article text or persist this across sessions.
const positions = new Map<string, number>();

export function ArticleNavigation({ identity, active, children }: {
  identity: string; active: boolean; children: ReactNode;
}) {
  const prefix = useId();
  const root = useRef<HTMLDivElement>(null);
  const [headings, setHeadings] = useState<HTMLElement[]>([]);
  const [links, setLinks] = useState<HTMLButtonElement[]>([]);
  useLayoutEffect(() => {
    const container = root.current!;
    // Use the actual Markdown render, so code, GFM and formatted headings follow the same parser.
    const nodes = [...container.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')];
    nodes.forEach((node, i) => { node.id = prefix + '-chapter-' + i; node.tabIndex = -1; });
    setHeadings(nodes);
    const mentions = new Map<string, HTMLButtonElement>();
    for (const link of container.querySelectorAll<HTMLButtonElement>('[data-entry-link]')) mentions.set(link.dataset.entryLink!, link);
    setLinks([...mentions.values()]);
  }, [identity, prefix, children]);
  useLayoutEffect(() => {
    const pane = root.current?.closest<HTMLElement>('.workspace-scroll');
    if (!active || !pane) return;
    const restore = requestAnimationFrame(() => {
      const y = positions.get(identity) ?? 0;
      pane.scrollTop = y <= pane.scrollHeight - pane.clientHeight + 1 ? y : 0;
    });
    const remember = () => {
      if (pane.hidden) return;
      positions.delete(identity);
      positions.set(identity, pane.scrollTop);
      if (positions.size > 100) positions.delete(positions.keys().next().value!);
    };
    pane.addEventListener('scroll', remember);
    return () => { cancelAnimationFrame(restore); pane.removeEventListener('scroll', remember); };
  }, [identity, active]);
  return <>
    {!!headings.length && <Collapsible className="wiki-outline">
      <CollapsibleTrigger><ListTree size={16}/>章节目录 <span>{headings.length}</span><ChevronDown size={15}/></CollapsibleTrigger>
      <CollapsibleContent><nav aria-label="章节目录">{headings.map((heading, index) =>
        <button type="button" key={heading.id} onClick={() => {
          heading.focus({ preventScroll: true });
          heading.scrollIntoView({ block: 'start' });
        }}><span>{String(index + 1).padStart(2, '0')}</span>{heading.textContent}</button>)}</nav></CollapsibleContent>
    </Collapsible>}
    <div ref={root} className="wiki-prose">{children}</div>
    {!!links.length && <nav className="wiki-mentions" aria-label="正文提及">正文提及
      {links.map(link => <Button key={link.dataset.entryLink} size="sm" variant="outline" onClick={() => link.click()}>{link.title}</Button>)}
    </nav>}
  </>;
}
