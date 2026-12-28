export type NetworkEdge = { source: string[]; target: string[]; title: string; description: string; id?: string };
type Topology = { ids: string[]; ends: string[][] };
export const nodeLimit = 48;

// Keep the simulation bounded and deterministic as proposal batches arrive.
export function networkLayout({ids, ends}: Topology) {
  const degrees = new Map<string,number>();
  for (const group of ends) for (const id of new Set(group)) degrees.set(id,(degrees.get(id) ?? 0)+1);
  const degree = (id:string) => degrees.get(id) ?? 0;
  const nodes = ids.slice().sort((a,b) => degree(b)-degree(a)).slice(0,nodeLimit).map((id,i) => {
    const angle = i*2.39996, radius = Math.sqrt(i)*36;
    return {id, degree:degree(id), x:Math.cos(angle)*radius, y:Math.sin(angle)*radius, dx:0, dy:0};
  });
  const byId = new Map(nodes.map(node => [node.id,node]));
  const groups = ends.map(ids => ids.flatMap(id => byId.get(id) ?? [])).filter(group => group.length > 1);
  for (let step=0;step<100;step++) {
    for (const a of nodes) { a.dx = -a.x*.034; a.dy = -a.y*.045; }
    for (const [i,a] of nodes.entries()) for (let j=0;j<i;j++) {
      const b = nodes[j]!, x=a.x-b.x, y=a.y-b.y;
      const repel = 560 / Math.max(1,x*x+y*y);
      a.dx += x*repel; a.dy += y*repel;
      b.dx -= x*repel; b.dy -= y*repel;
    }
    for (const group of groups) {
      const x=group.reduce((s,n)=>s+n.x,0)/group.length, y=group.reduce((s,n)=>s+n.y,0)/group.length;
      for (const n of group) { n.dx += (x-n.x)*.21; n.dy += (y-n.y)*.21; }
    }
    for (const n of nodes) {
      const scale = Math.min(1,(1-step/100)*12/Math.max(.01,Math.hypot(n.dx,n.dy)));
      n.x += n.dx*scale; n.y += n.dy*scale;
    }
  }
  const xs=nodes.map(n=>n.x), ys=nodes.map(n=>n.y);
  const width=Math.max(...xs)-Math.min(...xs), height=Math.max(...ys)-Math.min(...ys);
  const span = Math.max(width,height,1);
  return nodes.map(n=>({id:n.id,degree:n.degree,
    x:.5+(n.x-Math.min(...xs)-width/2)/Math.max(width,span*.65),
    y:.5+(n.y-Math.min(...ys)-height/2)/Math.max(height,span*.65),
  }));
}
