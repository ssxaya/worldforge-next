import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';

type Point = { x: number; y: number };
export type GraphBox = Point & { width: number; height: number };
export const graphInset = 8;
const empty = new Map<string, Point>();
const storageKey = (worldId: string) => `worldforge.draft-graph.${worldId}`;

function readPositions(worldId: string) {
  if (!worldId) return empty;
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey(worldId)) ?? '{}') as Record<string, Point>;
    return new Map(Object.entries(stored).filter(([, point]) => Number.isFinite(point?.x) && Number.isFinite(point?.y)));
  } catch { return empty; }
}

export function useDraftGraphPositions(worldId: string) {
  const [layout, setLayout] = useState(() => ({ worldId, positions: readPositions(worldId) }));
  useEffect(() => {
    if (layout.worldId !== worldId) setLayout({ worldId, positions: readPositions(worldId) });
    else if (worldId && layout.positions.size) {
      try { localStorage.setItem(storageKey(worldId), JSON.stringify(Object.fromEntries(layout.positions))); }
      catch { /* The current window can still use the layout. */ }
    }
  }, [worldId, layout]);
  return {
    positions: layout.worldId === worldId ? layout.positions : empty,
    move: (id: string, { x, y }: Point) => setLayout(current => ({ worldId,
      positions: new Map(current.worldId === worldId ? current.positions : readPositions(worldId)).set(id, { x, y }),
    })),
  };
}

export function constrainGraphBox(box: GraphBox, position: Point, width: number, height: number): GraphBox {
  return { ...box, x: Math.max(graphInset, Math.min(position.x, width - box.width - graphInset)),
    y: Math.max(graphInset, Math.min(position.y, height - box.height - graphInset)) };
}

const arrowOffsets: Record<string, Point> = {
  ArrowLeft: { x: -12, y: 0 }, ArrowRight: { x: 12, y: 0 },
  ArrowUp: { x: 0, y: -12 }, ArrowDown: { x: 0, y: 12 },
};

function pointerPosition(event: PointerEvent<SVGGElement>) {
  const matrix = event.currentTarget.ownerSVGElement?.getScreenCTM();
  return matrix && new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
}

export function useDraftGraphDrag(width: number, height: number, enabled: boolean, move: (id: string, box: GraphBox) => void) {
  const [preview, setPreview] = useState<{ id: string; box: GraphBox }>();
  const gesture = useRef<{ id: string; pointerId: number; box: GraphBox; origin: Point; client: Point; moved: boolean }>(null);
  const suppressClick = useRef(false);

  function end(event: PointerEvent<SVGGElement>, commit: boolean) {
    const current = gesture.current;
    if (!current || current.pointerId !== event.pointerId) return;
    gesture.current = null;
    if (current.moved) {
      suppressClick.current = true;
      if (commit && enabled) {
        const point = pointerPosition(event);
        if (point) move(current.id, constrainGraphBox(current.box, {
          x: current.box.x + point.x - current.origin.x, y: current.box.y + point.y - current.origin.y,
        }, width, height));
      }
    }
    setPreview(undefined);
  }

  return { preview, capture: (id: string, box: GraphBox) => ({
    onPointerDown(event: PointerEvent<SVGGElement>) {
      if (!event.isPrimary || event.button !== 0) return;
      suppressClick.current = false;
      if (!enabled || !(event.target as Element).closest('[data-graph-handle]') || gesture.current) return;
      const point = pointerPosition(event);
      if (!point) return;
      event.currentTarget.focus({ preventScroll: true });
      event.currentTarget.setPointerCapture(event.pointerId);
      gesture.current = { id, pointerId: event.pointerId, box, origin: point, client: { x: event.clientX, y: event.clientY }, moved: false };
    },
    onPointerMove(event: PointerEvent<SVGGElement>) {
      const current = gesture.current;
      if (!enabled || !current || current.pointerId !== event.pointerId) return;
      if (!current.moved && Math.hypot(event.clientX - current.client.x, event.clientY - current.client.y) < 5) return;
      const point = pointerPosition(event);
      if (!point) return;
      current.moved = true;
      setPreview({ id, box: constrainGraphBox(current.box, {
        x: current.box.x + point.x - current.origin.x, y: current.box.y + point.y - current.origin.y,
      }, width, height) });
    },
    onPointerUp: (event: PointerEvent<SVGGElement>) => end(event, true),
    onPointerCancel: (event: PointerEvent<SVGGElement>) => end(event, false),
    onLostPointerCapture: (event: PointerEvent<SVGGElement>) => end(event, false),
    onClickCapture(event: React.MouseEvent<SVGGElement>) {
      if (!suppressClick.current) return;
      suppressClick.current = false;
      event.stopPropagation();
    },
  }), keyDown(event: KeyboardEvent<SVGGElement>, id: string, box: GraphBox) {
    if (event.key === 'Escape' && gesture.current) {
      suppressClick.current = true;
      const pointer = gesture.current.pointerId;
      gesture.current = null;
      if (event.currentTarget.hasPointerCapture(pointer)) event.currentTarget.releasePointerCapture(pointer);
      setPreview(undefined);
      event.preventDefault();
      return true;
    }
    const offset = arrowOffsets[event.key];
    if (!enabled || !event.altKey || !offset) return false;
    event.preventDefault();
    move(id, constrainGraphBox(box, { x: box.x + offset.x, y: box.y + offset.y }, width, height));
    return true;
  } };
}
