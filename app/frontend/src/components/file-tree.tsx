import { useState, type ReactNode } from 'react';
import { ChevronRight, Folder } from 'lucide-react';

type Branch = { folders: Map<string, Branch>; count: number; files: number[] };
const branch = (): Branch => ({ folders: new Map(), count: 0, files: [] });

// Group by all path segments, so identically named folders in different parents stay distinct.
export function FileTree<T>({ items, path, render, label, className = '', expansion }: {
  expansion?: { open(key: string): boolean; toggle(key: string, value: boolean): void };
  items: T[]; path(item: T): string; render(item: T): ReactNode; label: string; className?: string;
}) {
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const root = branch();
  items.forEach((item, index) => {
    let parent = root;
    for (const segment of path(item).split('/').slice(0, -1)) {
      let child = parent.folders.get(segment);
      if (!child) { child = branch(); parent.folders.set(segment, child); }
      child.count++;
      parent = child;
    }
    parent.files.push(index);
  });
  function rows(node: Branch, prefix: string): ReactNode {
    return <>
      {Array.from(node.folders, ([name, child]) => {
        const key = prefix + name + '/';
        const expanded = expansion ? expansion.open(key) : !closed.has(key);
        return <li key={key} className="folder-node">
          <button type="button" title={key} aria-label={name} aria-expanded={expanded} onClick={() => expansion ? expansion.toggle(key, !expanded) : setClosed(previous => {
            const next = new Set(previous);
            if (next.has(key)) next.delete(key); else next.add(key);
            return next;
          })}><ChevronRight /><Folder /><span>{name}</span><small>{child.count}</small></button>
          <ul hidden={!expanded}>{rows(child, key)}</ul>
        </li>;
      })}
      {node.files.map(i => <li className="file-node" key={i}>{render(items[i])}</li>)}
    </>;
  }
  return <ul className={'file-tree ' + className} aria-label={label}>{rows(root, '')}</ul>;
}
