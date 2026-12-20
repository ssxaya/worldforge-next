import {useSyncExternalStore} from 'react';

const filters=new Map<string,Set<string>>();
const subscribers=new Set<()=>void>();
function subscribe(listener:()=>void){
  subscribers.add(listener);
  return ()=>{subscribers.delete(listener);};
}
export function focusGraph(world:string,ids:string[]){
  if(ids.length)filters.set(world,new Set(ids));
  else filters.delete(world);
  for(const listener of subscribers)listener();
}
export function useGraphFocus(world:string){
  return useSyncExternalStore(subscribe,()=>filters.get(world));
}
