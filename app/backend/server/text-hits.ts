import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';

const parser = unified().use(remarkParse).use(remarkGfm);
type Node = { type:string; value?:string; position?: { start:{offset?:number} }; children?:Node[] };
type Hit = {start:number;end:number};

// Use literal Markdown offsets so code samples and link captions do not become mentions.
export function* textHits(text:string, query:string, mode:'all'|'link'|'mention'): Generator<Hit> {
  const pattern = new RegExp(query.replace(/[.*+?^$(){}|[\]\\]/g,'\\$&'),'giu');
  function* plain(value:string, base:number) {
    for (const m of value.matchAll(pattern)) yield {start:base+m.index!,end:base+m.index!+m[0].length};
  }
  if (mode === 'all') { yield* plain(text,0); return; }
  function* visit(node:Node):Generator<Hit> {
    if (['code','inlineCode','link','image','html','definition','linkReference'].includes(node.type)) return;
    const at = node.position?.start.offset, value = node.value;
    if (node.type === 'text' && value && at !== undefined && text.startsWith(value,at)) {
      let last = 0;
      for (const link of value.matchAll(/\[\[([^\n\[\]|]+)(?:\|([^\n\[\]]+))?\]\]/g)) {
        if (mode === 'mention') yield* plain(value.slice(last,link.index),at+last);
        last = link.index!+link[0].length;
        if (mode === 'link' && (link[1] === query || link[2] === query)) yield {start:at+link.index!,end:at+last};
      }
      if (mode === 'mention') yield* plain(value.slice(last),at+last);
    }
    for (const child of node.children ?? []) yield* visit(child);
  }
  yield* visit(parser.parse(text));
}
