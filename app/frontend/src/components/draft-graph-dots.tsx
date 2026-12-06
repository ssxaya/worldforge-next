import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { GraphBox } from './use-draft-graph-drag.ts';

const spacing = 13;
const edgeFade = 16;
const reach = 30;
const releaseTime = 160;

function dotArea(box: GraphBox) {
  const left = Math.floor((box.x - reach) / spacing) * spacing;
  const top = Math.floor((box.y - reach) / spacing) * spacing;
  const right = Math.ceil((box.x + box.width + reach) / spacing) * spacing;
  const bottom = Math.ceil((box.y + box.height + reach) / spacing) * spacing;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function affectedDots(box: GraphBox, area: GraphBox, strength: number) {
  const dots = [];
  for (let x = area.x + spacing / 2; x < area.x + area.width; x += spacing) {
    for (let y = area.y + spacing / 2; y < area.y + area.height; y += spacing) {
      const dx = Math.max(box.x, Math.min(x, box.x + box.width)) - x;
      const dy = Math.max(box.y, Math.min(y, box.y + box.height)) - y;
      const distance = Math.hypot(dx, dy);
      const pull = distance > 0 ? strength * (1 - Math.min(1, distance / reach)) ** 2 * 0.78 : 0;
      dots.push(<circle key={`${x}:${y}`} cx={x + dx * pull} cy={y + dy * pull} r={1 + pull * 0.55} opacity={0.58 + pull * 0.42} />);
    }
  }
  return dots;
}

export function DraftGraphDots({ width, height, dragged }: { width: number; height: number; dragged?: GraphBox }) {
  const id = useId();
  const last = useRef<GraphBox>(undefined);
  const [release, setRelease] = useState<{ box: GraphBox; strength: number }>();
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  useLayoutEffect(() => {
    if (reduce) { last.current = undefined; return; }
    if (dragged) { last.current = dragged; return; }
    const box = last.current;
    last.current = undefined;
    if (!box) return;
    const started = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const progress = Math.min(1, (now - started) / releaseTime);
      setRelease(progress === 1 ? undefined : { box, strength: (1 - progress) ** 2 });
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    tick(started);
    return () => cancelAnimationFrame(frame);
  }, [dragged, reduce]);
  const box = reduce ? undefined : dragged ?? release?.box;
  const area = box && dotArea(box);
  const strength = dragged ? 1 : release?.strength ?? 0;
  const horizontalFade = edgeFade / width;
  const verticalFade = edgeFade / height;
  const ref = (suffix: string) => `url(#${id}-${suffix})`;
  return <g className="draft-graph-dots" aria-hidden="true">
    <defs>
      <pattern id={`${id}-dots`} width={spacing} height={spacing} patternUnits="userSpaceOnUse">
        <circle cx={spacing / 2} cy={spacing / 2} r="1" opacity="0.58" />
      </pattern>
      <linearGradient id={`${id}-horizontal`}>
        <stop offset="0" stopColor="white" stopOpacity="0" /><stop offset={horizontalFade} stopColor="white" />
        <stop offset={1 - horizontalFade} stopColor="white" /><stop offset="1" stopColor="white" stopOpacity="0" />
      </linearGradient>
      <linearGradient id={`${id}-vertical`} x2="0" y2="1">
        <stop offset="0" stopColor="white" stopOpacity="0" /><stop offset={verticalFade} stopColor="white" />
        <stop offset={1 - verticalFade} stopColor="white" /><stop offset="1" stopColor="white" stopOpacity="0" />
      </linearGradient>
      <mask id={`${id}-fade`}>
        <rect width={width} height={height} fill={ref('vertical')} />
      </mask>
      <mask id={`${id}-grid`}>
        <rect width={width} height={height} fill={ref('horizontal')} />
      </mask>
      {area && <mask id={`${id}-gap`}>
        <rect width={width} height={height} fill="white" /><rect {...area} fill="black" />
      </mask>}
    </defs>
    <g mask={ref('fade')}><g mask={ref('grid')}>
      <rect width={width} height={height} fill={ref('dots')} mask={area ? ref('gap') : undefined} />
      {box && area && <g data-slot="draft-graph-moving-dots">{affectedDots(box, area, strength)}</g>}
    </g></g>
  </g>;
}
