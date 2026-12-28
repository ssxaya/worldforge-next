import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Maximize2, Minimize2, Waypoints } from 'lucide-react';
import { useLanguage } from '../language.tsx';
import { networkLayout, nodeLimit, type NetworkEdge } from './draft-network-layout.ts';
import { useDraftGraphDrag, type GraphBox } from './use-draft-graph-drag.ts';
import '../styles/draft-network.css';

type Props = {
  rows: {id:string; title:string; type:string}[];
  edges: NetworkEdge[];
  source: string;
  edit?(id:string, trigger:HTMLElement | SVGElement):void;
};

export function DraftNetwork({rows, edges, source, edit}:Props) {
  const {t} = useLanguage();
  const arrow = useId();
  const button = useRef<HTMLButtonElement>(null);
  const [large, expand] = useState(false);
  const [highlight, focus] = useState<string>();
  const [activeEdge, selectEdge] = useState<number>();
  const [positions, move] = useState(new Map<string, GraphBox>());
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(()=>{
    if (!large || !button.current) return;
    const observer = new ResizeObserver(([entry])=>setNarrow(entry!.contentRect.width < 485));
    observer.observe(button.current);
    return ()=>observer.disconnect();
  },[large,!!(rows.length || edges.length)]);
  const width = large && !narrow ? 600 : 300, height = large ? 385 : 244;
  const drag = useDraftGraphDrag(width,height,large,(id,box)=>move(old=>new Map(old).set(width+':'+id,box)));
  const topology = JSON.stringify({ids:rows.map(r=>r.id),ends:edges.map(e=>[...e.source,...e.target])});
  const points = useMemo(()=>networkLayout(JSON.parse(topology)),[topology]);
  if (!rows.length && !edges.length) return null;
  const types = [...new Set(rows.map(r=>r.type))];
  const byId = new Map(rows.map(row=>[row.id,row]));
  const placed:{x:number; y:number; half:number}[]=[];
  const nodes = points.map(({id,x,y,degree})=>{
    const row = byId.get(id)!;
    const box = (large && (drag.preview?.id === id ? drag.preview.box : positions.get(width+':'+id))) ||
      {x:22+x*(width-70),y:10+y*(height-68),width:26,height:26};
    const cx=box.x+13, cy=box.y+13, radius=(large ? 6 : 4)+Math.min(6,Math.sqrt(degree)*2);
    return {id,box,cx,cy,radius,row};
  });
  const targets = new Map(nodes.map(n=>[n.id,n]));
  const pairs = new Set<string>();
  for (const edge of edges) for (const a of edge.source) {
    if (targets.has(a)) for (const b of edge.target) if (targets.has(b)) pairs.add(JSON.stringify([a,b]));
  }
  const lines = edges.flatMap((edge,i)=>edge.source.flatMap(a=> {
    const start=targets.get(a);
    if (!start) return [];
    return edge.target.flatMap(b=>{
      const end=targets.get(b);
      if (!end) return [];
      const dx=end.cx-start.cx, dy=end.cy-start.cy, length=Math.max(1,Math.hypot(dx,dy));
      const bend=pairs.has(JSON.stringify([b,a])) ? Math.min(32,length*.22) : 0;
      const mx=(start.cx+end.cx)/2-dy*bend/length, my=(start.cy+end.cy)/2+dx*bend/length;
      const inset=(end.radius+3)/Math.max(1,Math.hypot(end.cx-mx,end.cy-my));
      const path = a===b ? `M${start.cx-6} ${start.cy-5} c-24 -25 36 -25 13 -2`
        : `M${start.cx} ${start.cy} Q${mx} ${my} ${end.cx-(end.cx-mx)*inset} ${end.cy-(end.cy-my)*inset}`;
      return <path key={JSON.stringify([i,a,b])} d={path} markerEnd={large ? 'url(#'+arrow+')' : undefined}
        data-hot={activeEdge===i || highlight===a || highlight===b}><title>{edge.title} · {edge.description}</title></path>;
    });
  }));
  const picture = <svg className="dw-net-picture" viewBox={`0 0 ${width} ${height}`} aria-hidden={!large}>
    <defs><marker id={arrow} markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
      <path fill="var(--muted-foreground)" d="M0 0L6 3L0 6Z"/></marker></defs>
    <g className="dw-net-lines">{lines}</g>
    {nodes.map(({id,box,cx,cy,radius,row})=>{
      const chars = Array.from(row.title), max=large ? 10 : 6;
      const label=chars.length>max ? chars.slice(0,max-1).join('')+'…' : row.title;
      const half=Math.min(max,chars.length)*(large ? 7 : 6)+3;
      const x=Math.max(half+2,Math.min(width-half-2,cx));
      const y=[cy+radius+15,cy-radius-10].find(y=>y>=10 && y<height-6 &&
        !placed.some(p=>Math.abs(y-p.y)<17 && Math.abs(x-p.x)<half+p.half) &&
        !nodes.some(n=>n.id!==id && Math.abs(y-n.cy)<n.radius+9 && Math.abs(x-n.cx)<half+n.radius));
      if (y) placed.push({x,y,half});
      return <g key={id} className="dw-net-node" data-color={types.indexOf(row.type)%5}
        data-hot={highlight===id} {...(large ? {
          ...drag.capture(id,box), tabIndex:0,role:edit ? 'button' : 'img',
          'aria-label':edit ? t('dwMapEdit',{title:row.title}) : row.title,
          onFocus:()=>focus(id),onBlur:()=>focus(undefined),
          onMouseEnter:()=>focus(id),onMouseLeave:()=>focus(undefined),
          onClick:(e:React.MouseEvent<SVGGElement>)=>edit?.(id,e.currentTarget),
          onKeyDown:(e:React.KeyboardEvent<SVGGElement>)=>{
            if (drag.keyDown(e,id,box)) return;
            if (edit && (e.key==='Enter'||e.key===' ')) { e.preventDefault(); edit(id,e.currentTarget); }
          },
        } : {})}>
        <title>{row.title}</title>
        <circle cx={cx} cy={cy} r={radius+4} opacity=".17"/>
        <circle cx={cx} cy={cy} r={radius}/>
        <circle cx={cx} cy={cy} r={14} fill="transparent" data-graph-handle="" />
        {y && <text x={x} y={y} fontSize={large ? 13 : 12}>{label}</text>}
      </g>;
    })}
  </svg>;
  function toggle() {
    expand(!large); focus(undefined); selectEdge(undefined);
    requestAnimationFrame(()=>button.current?.scrollIntoView({block:'nearest'}));
  }
  return <section className="dw-net" data-large={large} aria-label={t('dwMap')} onKeyDown={event=>{
    if (large && !event.defaultPrevented && event.key==='Escape') {
      event.preventDefault(); event.stopPropagation(); toggle(); button.current?.focus();
    }
  }}>
    <button type="button" ref={button} aria-label={t(large?'dwFoldMap':'dwExpandMap')} aria-expanded={large} onClick={toggle}>
      <span><Waypoints size={16}/>{t('dwMap')}{large ? <Minimize2 size={15}/> : <Maximize2 size={15}/>}</span>
      {!large && picture}
      <small>{source} · {t('dwTotals',{entries:rows.length,links:edges.length})}</small>
    </button>
    {rows.length>nodeLimit && <small>{t('dwMapLimit',{count:nodeLimit})}</small>}
    {large && <div className="dw-net-open">
      <div>{picture}{highlight && <div className="dw-net-name">{byId.get(highlight)?.title}</div>}</div>
      <div className="dw-net-key">{!edges.length && t('dwMapNoLinks')}
        {edges.map((edge,i)=>{
          const content=<><strong>{edge.title}</strong><span>{edge.description}</span></>;
          const events = {onMouseEnter:()=>selectEdge(i),onMouseLeave:()=>selectEdge(undefined),
            'data-hot':!!highlight && (edge.source.includes(highlight) || edge.target.includes(highlight))};
          return edit && edge.id ? <button type="button" key={edge.id} {...events}
            onFocus={()=>selectEdge(i)} onBlur={()=>selectEdge(undefined)} onClick={event=>edit(edge.id!,event.currentTarget)}
            aria-label={t('dwMapEdge',{title:edge.title,ends:edge.description})}>{content}</button> : <div key={i} {...events}>{content}</div>;
        })}
      </div>
    </div>}
  </section>;
}
