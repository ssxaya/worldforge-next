import { skills, taskSkills } from '../backend/server/agent-skills.ts';
import { catalogue } from '../backend/server/agent-tools.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Agent, Runner, tool, Usage, type Model } from '@openai/agents-core';
import { z } from 'zod';
import { taskTools } from '../backend/server/agent-tools.ts';

test('SDK 过滤输入后仍有异步间隔，最终授权需要保留在模型发送前',async()=>{
  const steps:string[]=[];
  let filtered='';
  const model:Model={
    async getResponse(request){
      steps.push('send');
      assert.equal(JSON.stringify(request.input),filtered);
      return {usage:new Usage(),output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'ok'}]}]};
    },
    async *getStreamedResponse(){throw Error('unexpected stream');},
  };
  const runner=new Runner({tracingDisabled:true});
  const agent=new Agent({name:'filter-test',model});
  await runner.run(agent,'hello',{callModelInputFilter:({modelData})=>{
    filtered=JSON.stringify(modelData.input);
    steps.push('filter');
    queueMicrotask(()=>steps.push('revoke'));
    return modelData;
  }});
  assert.deepEqual(steps,['filter','revoke','send']);
});

test('tool assembly rejects duplicates, unregistered names and incompatible modes', () => {
  const bind = (name: string) => () => [tool({ name, description: name, parameters: z.object({}), execute: () => '' })];
  const world = bind('search_world');
  assert.deepEqual(catalogue.propose_wiki_revision,['world','propose']);
  assert.throws(() => taskTools({mode:'creation'},[bind('propose_wiki_revision')]),/不支持/);
  assert.throws(() => taskTools({ mode: 'world' }, [world, world]), /重复/);
  assert.throws(() => taskTools({ mode: 'world' }, [bind('constructor')]), /未知/);
  for (const mode of ['creation', 'text'] as const) assert.throws(() => taskTools({ mode }, [world]), /不支持/);
});

test('only built-in skills with registered tools and compatible versions can be restored', () => {
  for (const [id, skill] of Object.entries(skills)) {
    assert.equal(skill.name, id);
    for (const name of skill.include_tools) assert.ok(Object.hasOwn(catalogue, name));
  }
  assert.deepEqual([...taskSkills('creation', true).loaded], ['world-ideation']);
  for (const name of ['source-check', '../SKILL.md']) {
    assert.throws(() => taskSkills('world', true, [{ name, version: 2 }]), /兼容版本/);
  }
  assert.throws(() => taskSkills('world', false, [{ name: 'source-check', version: 1 }]), /不可用/);
});
