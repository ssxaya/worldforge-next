import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Maximize2, X, Play, Pause, Waypoints, Minus, Plus, Scan } from 'lucide-react';
import { useLanguage } from '../language.tsx';
import { networkLayout, nodeLimit, type NetworkEdge } from './draft-network-layout.ts';
import { useDraftGraphDrag, type GraphBox } from './use-draft-graph-drag.ts';
import { useNetworkCamera } from './use-network-camera.ts';
import { Button } from './ui/button.tsx';
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from './ui/dialog.tsx';
import { networkCurve, useNetworkMotion } from './use-network-motion.ts';
import '../styles/draft-network.css';

type Props = {
  active:boolean;
  rows: {id:string; title:string; type:string}[];
  edges: NetworkEdge[];
  edit?(id:string, trigger:HTMLElement | SVGElement):void;
};

type Positions = Map<string, Pick<GraphBox,'x'|'y'>>;

export function DraftNetwork(props:Props) {
  const {t}=useLanguage();
  const [open,expand]=useState(false);
  const [paused,pause]=useState(false);
  const [positions,move]=useState<Positions>(new Map());
  const available=!!(props.rows.length || props.edges.length);
  useLayoutEffect(()=>{
    if (!props.active || !available) expand(false);
  },[props.active,available]);
  if (!available) return null;
  const shared={...props,positions,move,paused,pause,expand};
  return <Dialog open={open && props.active} onOpenChange={expand}>
    <NetworkPanel {...shared} large={false} active={props.active && !open}/>
    <DialogContent className="dw-net-dialog" overlayClassName="dw-net-backdrop" showCloseButton={false}
      aria-describedby={undefined} onCloseAutoFocus={event=>{if (!props.active) event.preventDefault();}}
      onEscapeKeyDown={event=>{
        // A focused node handles Escape itself, cancelling any active drag first.
        if ((event.target as Element)?.closest?.('.dw-net-node')) event.preventDefault();
      }}>
      <DialogTitle className="sr-only">{t('dwMap')}</DialogTitle>
      <NetworkPanel {...shared} large/>
    </DialogContent>
  </Dialog>;
}

function NetworkPanel({rows,edges,edit,active,large,positions,move,paused,pause,expand}:Props & {
  large:boolean; positions:Positions; move:React.Dispatch<React.SetStateAction<Positions>>;
  paused:boolean; pause(value:boolean):void; expand(value:boolean):void;
}) {
  const {t} = useLanguage();
  const arrow = useId();
  const panel = useRef<HTMLElement>(null);
  const [highlight, focus] = useState<string>();
  const [activeEdge, selectEdge] = useState<number>();
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(()=>{
    const container=panel.current;
    if (!large || !container) return;
    const observer = new ResizeObserver(([entry])=>setNarrow(entry!.contentRect.width < 600));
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
  const types = [...new Set(rows.map(r=>r.type))];
  const byId = new Map(rows.map(row=>[row.id,row]));
  const placed:{x:number; y:number; half:number}[]=[];
  const nodes = points.map(({id,x,y,degree},index)=>{
    const row = byId.get(id)!;
    const shifted=positions.get(id);
    const box = drag.preview?.id === id ? drag.preview.box : {
      x:shifted ? 8+shifted.x*(width-42) : 22+x*(width-70),
      y:shifted ? 8+shifted.y*(height-42) : 10+y*(height-68),width:26,height:26,
    };
    const cx=box.x+13, cy=box.y+13, radius=(large ? 6 : 4)+Math.min(6,Math.sqrt(degree)*2);
    return {id,box,cx,cy,radius,row,index};
  });
  useNetworkMotion(camera.canvas.ref,active && !paused && !drag.preview && !highlight && activeEdge===undefined,
    nodes,topology,(large ? 4.2 : 2.5)/Math.max(1,camera.scale));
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
      const reverse=pairs.has(JSON.stringify([b,a]));
      const path=networkCurve(start,end,reverse);
      return <path key={JSON.stringify([i,a,b])} d={path} data-rest={path} data-reverse={reverse}
        data-from={start.index} data-to={end.index} markerEnd={large ? 'url(#'+arrow+')' : undefined}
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
          if (large && event.key==='Escape') { expand(false); return; }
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
  const title=<span><Waypoints size={16}/>{t('dwMap')}</span>;
  const motionLabel=t(paused ? 'dwPlayNodes' : 'dwPauseNodes');
  return <section ref={panel} className="dw-net" data-large={large} aria-label={t('dwMap')}>
    <div className="dw-net-head">
      {large ? <div className="dw-net-caption">{title}</div> : <DialogTrigger asChild>
        <button type="button" aria-label={t('dwExpandMap')}>{title}<Maximize2 size={15}/></button>
      </DialogTrigger>}
      <div className="dw-net-zoom">
        <Button size="icon-xs" variant="ghost" className="dw-net-motion" aria-label={motionLabel}
          title={motionLabel} onClick={()=>pause(!paused)}>{paused ? <Play/> : <Pause/>}</Button>
        <Button size="icon-xs" variant="ghost" disabled={camera.scale<=.65} aria-label={t('dwZoomOut')} title={t('dwZoomOut')} onClick={()=>camera.zoom(.8)}><Minus/></Button>
        <Button size="icon-xs" variant="ghost" aria-label={t('dwFit')} title={t('dwFit')} onClick={()=>camera.fit(nodes)}><Scan/></Button>
        <Button size="icon-xs" variant="ghost" disabled={camera.scale>=4} aria-label={t('dwZoomIn')} title={t('dwZoomIn')} onClick={()=>camera.zoom(1.25)}><Plus/></Button>
        {large && <Button size="icon-sm" variant="ghost" aria-label={t('dwFoldMap')} title={t('dwFoldMap')}
          onClick={()=>expand(false)}><X/></Button>}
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
