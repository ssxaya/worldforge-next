import type {WorkspaceState,Change} from '../contracts/workspace.ts';
import type {BatchInput} from '../contracts/world-agent.ts';

export function spells(state:WorkspaceState,worldId:string,count:number) {
  const src=crypto.randomUUID(),dest=crypto.randomUUID();
  const title=state.definitions.find(d=>d.marks.includes('title')&&d.scope===worldId)!.id;
  const changes:Change[]=[
    {type:'definition.put',definition:{id:src,scope:worldId,name:'耗魔说明',marks:[],type:'text',constraints:{}}},
    {type:'definition.put',definition:{id:dest,scope:worldId,name:'耗魔',marks:[],type:'number',constraints:{min:0,max:300}}},
  ];
  const ids=Array.from({length:count},()=>crypto.randomUUID());
  ids.forEach((id,i)=>{
    const value=count===12&&i>=8?['随距离变化','随距离翻倍','消耗寿命'][i-8]:String(i);
    changes.push({type:'object.create',worldId,id,kind:'entry',fields:{[title]:['法术'+i],...(value?{[src]:[value]}:{})}});
  });
  const input:BatchInput={action:'batch',targetId:null,template:null,edits:[],identities:[],definition:null,
    fill:{prefix:'法术',source:'耗魔说明',field:'耗魔'}};
  return {command:{worldId,operationId:crypto.randomUUID(),baseRevision:state.revision,changes},ids,src,dest,input};
}
