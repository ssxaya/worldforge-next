import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { decodeString } from 'micromark-util-decode-string';

const parser = unified().use(remarkParse).use(remarkGfm);
type Node = { type:string; value?:string; position?: { start:{offset?:number};end:{offset?:number} }; children?:Node[] };
type Hit = {start:number;end:number};

// Each UTF-16 unit of a decoded entity points back to the entire source token.
function positions(raw:string, value:string, base:number) {
  if (raw===value) return (start:number,end:number)=>({start:base+start,end:base+end});
  const starts=new Uint32Array(value.length), ends=new Uint32Array(value.length);
  const token=/\\[!-/:-@[-\x60{-~]|&(?:#(?:\d{1,7}|x[\da-f]{1,6})|[\da-z]{1,31});/iy;
  let n=0;
  for(let i=0;i<raw.length;) {
    token.lastIndex=i;
    const part=token.exec(raw)?.[0] ?? raw[i]!;
    const decoded=part.length===1 ? (part==='\0'?'\uFFFD':part) : decodeString(part);
    if (!value.startsWith(decoded,n)) return;
    for(let k=0;k<decoded.length;k++,n++) {
      starts[n]=base+i+(part===decoded?k:0);
      ends[n]=base+i+(part===decoded?k+1:part.length);
    }
    i+=part.length;
  }
  if(n===value.length) return (start:number,end:number)=>({start:starts[start]!,end:ends[end-1]!});
}

// Use literal Markdown offsets so code samples and link captions do not become mentions.
export function* textHits(text:string, query:string, mode:'all'|'link'|'mention', skipped?:()=>void): Generator<Hit> {
  if (!query) return;
  const pattern = new RegExp(query.replace(/[.*+?^$(){}|[\]\\]/g,'\\$&'),'giu');
  function* plain(value:string, base:number) {
    for (const m of value.matchAll(pattern)) yield {start:base+m.index!,end:base+m.index!+m[0].length};
  }
  if (mode === 'all') { yield* plain(text,0); return; }
  function* visit(node:Node):Generator<Hit> {
    if (['code','inlineCode','link','image','html','definition','linkReference'].includes(node.type)) return;
    const at = node.position?.start.offset, value = node.value;
    if (node.type === 'text' && value && at !== undefined) {
      const locate=positions(text.slice(at,node.position?.end.offset),value,at);
      if (!locate) { skipped?.(); return; }
      let last = 0;
      for (const link of value.matchAll(/\[\[([^\n\[\]|]+)(?:\|([^\n\[\]]+))?\]\]/g)) {
        if (mode === 'mention') for (const h of plain(value.slice(last,link.index),last)) yield locate(h.start,h.end);
        last = link.index!+link[0].length;
        if (mode === 'link' && (link[1] === query || link[2] === query)) yield locate(link.index!,last);
      }
      if (mode === 'mention') for (const h of plain(value.slice(last),last)) yield locate(h.start,h.end);
    }
    for (const child of node.children ?? []) yield* visit(child);
  }
  yield* visit(parser.parse(text));
}
