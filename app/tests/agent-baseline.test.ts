import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askCreationAgent } from '../backend/server/creation-agent.ts';
import { openAIModel } from '../backend/server/openai-model.ts';

test('T4: repeated world reads retain the original evidence and use one lookup', async t => {
  const samples: number[] = [];
  const blueprint = '每年封港三月，原因待定。'.repeat(1600);
  for (let repeat = 0; repeat < 5; repeat++) {
    let reads = 0, calls = 0, bytes = 0;
    const bodies: string[] = [];
    const model = openAIModel({baseUrl:'https://fixture.invalid',apiKey:'fixture',model:'fixture'},async (_, init) => {
      const body = String(init?.body);
      bytes += Buffer.byteLength(body);
      bodies.push(body);
      const fn = ++calls <= 3 ? {name:'read_world',arguments:'{}'} :
        {name:'suggest_blueprint',arguments:JSON.stringify({message:'只保留原文事实',blueprint:'每年封港三月。'})};
      const frame = {choices:[{index:0,delta:{tool_calls:[{index:0,id:'call'+calls,type:'function',function:fn}]},finish_reason:'tool_calls'}]};
      return new Response('data: '+JSON.stringify(frame)+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
    });
    const result = await askCreationAgent(model,{worldId:'w',sessionId:'s',taskId:'t'},'fixture',
      [{role:'user',content:'整理'}],new AbortController().signal,()=>{reads++;return {blueprint};},()=>{},false,()=>{});
    assert.equal(result.blueprint,'每年封港三月。');
    assert.equal(reads,1);
    assert.equal(calls,4);
    for (const body of bodies.slice(1)) assert.ok(body.includes(blueprint));
    samples.push(bytes);
  }
  t.diagnostic('T4 request bytes '+samples.join(','));
});
