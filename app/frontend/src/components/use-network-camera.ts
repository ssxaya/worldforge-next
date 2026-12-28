import { useEffect, useRef, useState, type PointerEvent } from 'react';

// Store the camera in fractions of the canvas so a resize doesn't change the focal point.
type Camera = { x:number; y:number; scale:number };
const home:Camera = {x:.5,y:.5,scale:1};
function bounded(x:number,y:number,scale:number):Camera {
  const limit = (v:number)=>Math.max(.5/scale-.15,Math.min(1-.5/scale+.15,v));
  return {x:scale<=1 ? .5 : limit(x), y:scale<=1 ? .5 : limit(y),scale};
}
function magnify(old:Camera, factor:number, x=.5, y=.5) {
  const scale = Math.max(.65,Math.min(4,old.scale*factor));
  const d=1/old.scale-1/scale;
  return bounded(old.x+(x-.5)*d, old.y+(y-.5)*d,scale);
}

export function useNetworkCamera(width:number,height:number,visible:boolean) {
  const svg=useRef<SVGSVGElement>(null);
  const [camera,setCamera]=useState(home);
  const pan=useRef<{id:number;x:number;y:number;start:Camera}>(null);
  useEffect(()=>{
    const element=svg.current;
    if (!element) return;
    function wheel(event:WheelEvent) {
      if (!event.deltaY || pan.current) return;
      const rect=element!.getBoundingClientRect();
      const x=(event.clientX-rect.left)/rect.width, y=(event.clientY-rect.top)/rect.height;
      const factor=Math.exp(-Math.sign(event.deltaY)*Math.min(.3,Math.abs(event.deltaY)*.0025));
      event.preventDefault();
      setCamera(old=>magnify(old,factor,x,y));
    }
    element.addEventListener('wheel',wheel,{passive:false});
    return ()=>element.removeEventListener('wheel',wheel);
  },[visible]);
  const {x,y,scale}=camera;
  return {
    zoom:(factor:number)=>setCamera(old=>magnify(old,factor)),
    fit(points:{cx:number;cy:number}[]) {
      const xs=points.map(p=>p.cx), ys=points.map(p=>p.cy);
      if (!points.length) {setCamera(home);return;}
      const left=Math.min(...xs), right=Math.max(...xs), top=Math.min(...ys), bottom=Math.max(...ys);
      const fit=Math.min(width/(right-left+70),height/(bottom-top+68),1.8);
      setCamera(bounded((right+left)/2/width,(bottom+top+18)/2/height,fit));
    },
    scale,
    canvas:{
      ref:svg, viewBox:[width*(x-.5/scale),height*(y-.5/scale),width/scale,height/scale].join(' '),
      'data-pan':scale>1,
      onPointerDown(event:PointerEvent<SVGSVGElement>) {
        if (scale<=1 || !event.isPrimary || event.button!==0 || (event.target as Element).closest('[data-graph-handle]')) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        pan.current={id:event.pointerId,x:event.clientX,y:event.clientY,start:camera};
      },
      onPointerMove(event:PointerEvent<SVGSVGElement>) {
        const p=pan.current;
        if (p?.id!==event.pointerId) return;
        const rect=event.currentTarget.getBoundingClientRect();
        setCamera(bounded(p.start.x-(event.clientX-p.x)/rect.width/scale,p.start.y-(event.clientY-p.y)/rect.height/scale,scale));
      },
      onLostPointerCapture(){pan.current=null;},
    },
  };
}
