import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Maximize2, Minimize2, Waypoints, Minus, Plus, Scan } from 'lucide-react';
import { useLanguage } from '../language.tsx';
import { networkLayout, nodeLimit, type NetworkEdge } from './draft-network-layout.ts';
import { useDraftGraphDrag, type GraphBox } from './use-draft-graph-drag.ts';
import { useNetworkCamera } from './use-network-camera.ts';
import { Button } from './ui/button.tsx';
import '../styles/draft-network.css';

type Props = {
  rows: {id:string; title:string; type:string}[];
  edges: NetworkEdge[];
  edit?(id:string, trigger:HTMLElement | SVGElement):void;
};

export function DraftNetwork({rows, edges, edit}:Props) {
  const {t} = useLanguage();
  const arrow = useId();
  const button = useRef<HTMLButtonElement>(null);
  const [large, expand] = useState(false);
  const [highlight, focus] = useState<string>();
  const [activeEdge, selectEdge] = useState<number>();
  const [positions, move] = useState(new Map<string, Pick<GraphBox,'x'|'y'>>());
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(()=>{
    const container=button.current?.closest('section');
    if (!large || !container) return;
    const observer = new ResizeObserver(([entry])=>setNarrow(entry!.contentRect.width < 485));
    observer.observe(container);
    return ()=>observer.disconnect();
  },[large,!!(rows.length || edges.length)]);
  const width = large && !narrow ? 600 : 300, height = large ? 385 : 244;
  const camera = useNetworkCamera(width,height,!!(rows.length || edges.length));
  const drag = useDraftGraphDrag(width,height,true,(id,box)=>move(old=>new Map(old).set(id,{
    x:(box.x-8)/(width-42), y:(box.y-8)/(height-42),
  })));
  const topology = JSON.stringify({ids:rows.map(r=>r.id),ends:edges.map(e=>[...e.source,...e.target])});
  const points = useMemo(()=>networkLayout(JSON.parse(topology)),[topology]);
  if (!rows.length && !edges.length) return null;
  const types = [...new Set(rows.map(r=>r.type))];
  const byId = new Map(rows.map(row=>[row.id,row]));
  const placed:{x:number; y:number; half:number}[]=[];
  const nodes = points.map(({id,x,y,degree})=>{
    const row = byId.get(id)!;
    const shifted=positions.get(id);
    const box = drag.preview?.id === id ? drag.preview.box : {
      x:shifted ? 8+shifted.x*(width-42) : 22+x*(width-70),
      y:shifted ? 8+shifted.y*(height-42) : 10+y*(height-68),width:26,height:26,
    };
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
  const picture = <svg className="dw-net-picture" {...camera.canvas} style={{aspectRatio:width+'/'+height}} aria-label={t('dwMap')}>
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
        data-hot={highlight===id} data-graph-handle="" {...drag.capture(id,box)}
        tabIndex={0} role={large && edit ? 'button' : 'img'}
        aria-label={large && edit ? t('dwMapEdit',{title:row.title}) : row.title}
        onFocus={()=>focus(id)} onBlur={()=>focus(undefined)}
        onMouseEnter={()=>focus(id)} onMouseLeave={()=>focus(undefined)}
        onClick={event=>{ if (large) edit?.(id,event.currentTarget); }}
        onKeyDown={event=>{
          if (drag.keyDown(event,id,box)) return;
          if (large && edit && (event.key==='Enter'||event.key===' ')) {
            event.preventDefault();
            edit(id,event.currentTarget);
          }
        }}>
        <title>{row.title}</title>
        <circle cx={cx} cy={cy} r={radius+4} opacity=".17"/>
        <circle cx={cx} cy={cy} r={radius}/>
        <circle cx={cx} cy={cy} r={14} fill="transparent" />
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
    <div className="dw-net-head">
      <button type="button" ref={button} aria-label={t(large?'dwFoldMap':'dwExpandMap')} aria-expanded={large} onClick={toggle}>
        <span><Waypoints size={16}/>{t('dwMap')}</span>
        {large ? <Minimize2 size={15}/> : <Maximize2 size={15}/>}
      </button>
      <div className="dw-net-zoom">
        <Button size="icon-xs" variant="ghost" disabled={camera.scale<=.65} aria-label={t('dwZoomOut')} title={t('dwZoomOut')} onClick={()=>camera.zoom(.8)}><Minus/></Button>
        <Button size="icon-xs" variant="ghost" aria-label={t('dwFit')} title={t('dwFit')} onClick={()=>camera.fit(nodes)}><Scan/></Button>
        <Button size="icon-xs" variant="ghost" disabled={camera.scale>=4} aria-label={t('dwZoomIn')} title={t('dwZoomIn')} onClick={()=>camera.zoom(1.25)}><Plus/></Button>
      </div>
    </div>
    {rows.length>nodeLimit && <small>{t('dwMapLimit',{count:nodeLimit})}</small>}
    <div className="dw-net-open">
      <div>{picture}</div>
      {large && <div className="dw-net-key">{!edges.length && t('dwMapNoLinks')}
        {edges.map((edge,i)=>{
          const content=<><strong>{edge.title}</strong><span>{edge.description}</span></>;
          const events = {onMouseEnter:()=>selectEdge(i),onMouseLeave:()=>selectEdge(undefined),
            'data-hot':!!highlight && (edge.source.includes(highlight) || edge.target.includes(highlight))};
          return edit && edge.id ? <button type="button" key={edge.id} {...events}
            onFocus={()=>selectEdge(i)} onBlur={()=>selectEdge(undefined)} onClick={event=>edit(edge.id!,event.currentTarget)}
            aria-label={t('dwMapEdge',{title:edge.title,ends:edge.description})}>{content}</button> : <div key={i} {...events}>{content}</div>;
        })}
      </div>}
    </div>
  </section>;
}
