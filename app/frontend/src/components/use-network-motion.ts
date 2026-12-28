import { useLayoutEffect, type RefObject } from 'react';

type Point = { cx:number; cy:number; radius:number };

export function networkCurve(start:Point, end:Point, reverse:boolean) {
  if (start===end) return `M${start.cx-6} ${start.cy-5} c-24 -25 36 -25 13 -2`;
  const dx=end.cx-start.cx, dy=end.cy-start.cy, length=Math.max(1,Math.hypot(dx,dy));
  const bend=reverse ? Math.min(32,length*.22) : 0;
  const mx=(start.cx+end.cx)/2-dy*bend/length, my=(start.cy+end.cy)/2+dx*bend/length;
  const inset=(end.radius+3)/Math.max(1,Math.hypot(end.cx-mx,end.cy-my));
  return `M${start.cx} ${start.cy} Q${mx} ${my} ${end.cx-(end.cx-mx)*inset} ${end.cy-(end.cy-my)*inset}`;
}

// Only animate the SVG. Keep hit targets, labels and link endpoints together
// without running the layout solver or re-rendering the table on each frame.
export function useNetworkMotion(ref:RefObject<SVGSVGElement|null>, enabled:boolean,
  nodes:(Point & {id:string})[], topology:string, amplitude:number) {
  const geometry=JSON.stringify(nodes.map(n=>[n.id,n.cx,n.cy,n.radius]));
  useLayoutEffect(()=>{
    const svg=ref.current;
    if (!svg || !enabled) return;
    const elements=svg.querySelectorAll<SVGGElement>('.dw-net-node');
    const points=nodes.map(({cx,cy,radius},i)=>({
      element:elements[i]!, cx, cy, baseX:cx, baseY:cy, radius, phase:i*2.39996,
    }));
    const paths=Array.from(svg.querySelectorAll<SVGPathElement>('.dw-net-lines path'),element=>({
      element, start:points[Number(element.dataset.from)]!, end:points[Number(element.dataset.to)]!,
      reverse:element.dataset.reverse==='true',
    }));
    const reduce=matchMedia('(prefers-reduced-motion: reduce)');
    let frame=0, start=0, last=0, visible=false;
    function paint(t:number,amount:number) {
      for (const p of points) {
        const a=p.phase;
        const spring=Math.exp(-t*2.3)*Math.sin(12*t);
        const dx=amount*(.7*Math.sin(2.3*t+a)+.3*Math.sin(5.4*t-a)+spring*Math.cos(a));
        const dy=amount*(.65*Math.cos(2.9*t-a)+.35*Math.sin(4.1*t+2*a)+spring*Math.sin(a));
        p.cx=p.baseX+dx; p.cy=p.baseY+dy;
        if (amount) p.element.setAttribute('transform',`translate(${dx} ${dy})`);
        else p.element.removeAttribute('transform');
      }
      for (const path of paths) path.element.setAttribute('d',networkCurve(path.start,path.end,path.reverse));
    }
    function tick(now:number) {
      if (now-last>=32) {
        const t=(now-start)/1000;
        paint(t,amplitude*Math.min(1,t*5));
        last=now;
      }
      frame=requestAnimationFrame(tick);
    }
    function sync() {
      cancelAnimationFrame(frame);
      if (visible && !document.hidden && !reduce.matches) {
        start=performance.now();
        frame=requestAnimationFrame(tick);
      } else paint(0,0);
    }
    const observer=new IntersectionObserver(([entry])=>{visible=!!entry?.isIntersecting;sync();});
    observer.observe(svg);
    document.addEventListener('visibilitychange',sync);
    reduce.addEventListener('change',sync);
    return ()=>{
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener('visibilitychange',sync);
      reduce.removeEventListener('change',sync);
      // React may already have reconciled a new set of edges on cleanup.
      points.forEach(p=>p.element.removeAttribute('transform'));
      paths.forEach(({element})=>element.setAttribute('d',element.dataset.rest!));
    };
  },[ref,enabled,geometry,topology,amplitude]);
}
