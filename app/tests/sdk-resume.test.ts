import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {Agent, Runner, RunState, tool, Usage, type Model} from '@openai/agents-core';
import {z} from 'zod';

// A real SDK interruption with synthetic data. No product state is serialized.
const runner=new Runner({tracingDisabled:true});
let calls=0,reads=0;
const model:Model={
  async getResponse(){
    calls++;
    return {usage:new Usage(),output:[{type:'function_call',status:'completed',name:'query_text',
      callId:'request1',arguments:JSON.stringify({query:'sample-argument'})}]};
  },
  async *getStreamedResponse(){throw Error('unexpected stream');},
};
function approvalAgent(model: Model, execute: () => string) {
  return new Agent({name:'approval-test',model,toolUseBehavior:'stop_on_first_tool',tools:[
    tool({name:'query_text',description:'fixture',parameters:z.object({query:z.string()}),needsApproval:true,execute}),
  ]});
}
const agent=approvalAgent(model,() => {reads++;return 'sample-source';});

if(process.argv[2]==='--pause'){
  const result=await runner.run(agent,'sample-question');
  assert.equal(result.interruptions.length,1);
  assert.equal(reads,0);
  process.stdout.write(result.state.toString());
}else test('SDK 跨进程中断包含输入和参数，拒绝不读，审批后只执行一次',async()=>{
  const checkpoint=execFileSync(process.execPath,['--import','tsx',fileURLToPath(import.meta.url),'--pause'],
    {encoding:'utf8',windowsHide:true,timeout:20000});
  assert.match(checkpoint,/sample-question/);
  assert.match(checkpoint,/sample-argument/);
  assert.doesNotMatch(checkpoint,/sample-source/);
  // A restored SDK decision alone cannot validate a changed product environment.
  let checks=0;
  const replacement=approvalAgent({
    async getResponse(){throw Error('unexpected second model request');},
    async *getStreamedResponse(){throw Error('unexpected stream');},
  }, () => {
    // The same tool now has a different policy. No source is read after revocation.
    checks++;
    return 'access-revoked';
  });
  const pending=await RunState.fromString(replacement,checkpoint);
  assert.equal(pending.getInterruptions().length,1);
  assert.equal(checks,0);
  pending.approve(pending.getInterruptions()[0]!);
  const changed=await runner.run(replacement,pending);
  assert.equal(checks,1);
  assert.equal(changed.finalOutput,'access-revoked');
  assert.equal(reads,0);
  assert.equal(calls,0);
  for(const approved of [false,true]){
    const state=await RunState.fromString(agent,checkpoint);
    const items=state.getInterruptions();
    assert.equal(items.length,1);
    if(approved)state.approve(items[0]!);
    else state.reject(items[0]!);
    const resumed=await runner.run(agent,state);
    assert.equal(reads,approved?1:0);
    if(approved)assert.equal(resumed.finalOutput,'sample-source');
    assert.equal(calls,0);
  }
});
