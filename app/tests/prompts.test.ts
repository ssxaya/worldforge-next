import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,rmSync,readdirSync,unlinkSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PromptStore,validateChanges,withPrompts,promptText} from '../backend/server/prompts.ts';
import {defaults} from '../backend/server/prompt-defaults.ts';
import {parseUnique} from '../contracts/prompts.ts';

function fixture(){
  const dir=mkdtempSync(join(tmpdir(),'prompts-'));
  return {dir,path:join(dir,'prompts.json'),close:()=>rmSync(dir,{recursive:true,force:true})};
}
const changes=(goal:string)=>({'creation.foundation':{...defaults['creation.foundation'],goal}});
test('初次、重开、外部更改、比较、失败与部分恢复',()=>{
  const f=fixture();
  try {
    const store=new PromptStore(f.dir);
    const {token,active}=store.read();
    assert.deepEqual(active?.features,defaults);
    const old=store.pin();
    const saved=store.change({token,changes:changes('新要求')},true);
    assert.equal(saved.active?.revision,2);
    assert.throws(()=>store.change({token,changes:changes('冲突')},true),/比较/);
    const another=new PromptStore(f.dir);
    assert.equal(another.read().version,saved.version);
    assert.deepEqual(another.pinned(old),defaults);
    const edited=structuredClone(saved.active!);
    Object.assign(edited.features,changes('外部'));
    writeFileSync(f.path,JSON.stringify(edited));
    assert.throws(()=>another.change({token:saved.token,changes:changes('冲突')},true),/比较/);
    const newer=another.pin();
    assert.notEqual(newer,saved.version);
    writeFileSync(f.path,'{');
    assert.match(another.read().problem!,/JSON/);
    assert.equal(another.pin(),newer);
    const recovery=new PromptStore(f.dir);
    assert.equal(recovery.pin(),newer);
    const fixed=recovery.change({token:recovery.read().token,changes:changes(defaults['creation.foundation'].goal)},true);
    assert.deepEqual(fixed.active?.features,defaults);
    assert.equal(fixed.problem,undefined);
    assert.ok(readdirSync(f.dir).some(n=>n.includes('.broken-')));
    unlinkSync(join(f.dir,'prompt-versions',newer+'.json'));
    assert.throws(()=>another.pinned(newer),/副本/);
    const before=readFileSync(f.path);
    rmSync(f.path+'.previous');
    mkdirSync(f.path+'.previous');
    assert.throws(()=>recovery.change({token:fixed.token,changes:changes('中断')},true),/保存失败/);
    assert.deepEqual(readFileSync(f.path),before);
  }finally{f.close();}
});
test('只读重启可用上次的有效配置，拒绝保存且不改变版本',()=>{
  const f=fixture();
  try{
    const store=new PromptStore(f.dir);
    const saved=store.change({token:store.read().token,changes:changes('只读之前')},true);
    const before=readFileSync(f.path);
    const url=new URL('../backend/server/prompts.ts',import.meta.url).href;
    const child=spawnSync(process.execPath,['--permission','--allow-fs-read=*','--experimental-transform-types','--input-type=module','-e',`
      import assert from 'node:assert/strict';
      import {PromptStore} from '${url}';
      const [,dir,id]=process.argv;
      assert.equal(process.permission.has('fs.write',dir),false);
      const store=new PromptStore(dir);
      assert.equal(store.pin(),id);
      const {token,defaults}=store.read();
      assert.throws(()=>store.change({token,changes:{'creation.foundation':defaults['creation.foundation']}},true),{code:'PROMPT_WRITE'});
      assert.equal(store.pin(),id);
    `,f.dir,saved.version!],{encoding:'utf8'});
    assert.equal(child.status,0,child.stderr);
    assert.deepEqual(readFileSync(f.path),before);
    assert.equal(new PromptStore(f.dir).pin(),saved.version);
  }finally{f.close();}
});
test('格式、脚本、参数、重复键、大小与没有有效版本',()=>{
  const f=fixture();
  try{
    for(const text of ['{','{"formatVersion":2,"revision":1,"features":{}}','x'.repeat(1000001)]){
      writeFileSync(f.path,text);
      const store=new PromptStore(f.dir);
      assert.ok(store.read().problem);
      assert.throws(()=>store.pin());
      assert.equal(readFileSync(f.path,'utf8'),text);
    }
    assert.throws(()=>parseUnique('{"a":1,"\\u0061":2}'),/重复/);
    for(const bad of [changes(' '),changes('<script>x'),changes('{{bad}}'),{unknown:{}},
      {'creation.shared':{...defaults['creation.shared'],role:'漏参数'}}])assert.throws(()=>validateChanges(bad));
    assert.equal(withPrompts(defaults,()=>promptText('creation.shared','phase',{phase:'{{test}}'})).includes('{{test}}'),true);
  }finally{f.close();}
});
test('旧版先备份并保留定制，冲突不覆盖',()=>{
  const f=fixture();
  try{
    const legacy={formatVersion:0,revision:7,features:{'creation.foundation':{goal:'旧要求'}}};
    writeFileSync(f.path,JSON.stringify(legacy));
    const store=new PromptStore(f.dir);
    assert.deepEqual(store.read().active,{formatVersion:1,revision:8,features:{...defaults,...changes('旧要求')}});
    const copy=readdirSync(f.dir).find(n=>n.includes('.v0-'))!;
    assert.deepEqual(JSON.parse(readFileSync(join(f.dir,copy),'utf8')),legacy);
    const conflict=JSON.stringify({...legacy,features:{unknown:{}}});
    writeFileSync(f.path,conflict);
    assert.match(store.read().problem!,/未知/);
    assert.equal(readFileSync(f.path,'utf8'),conflict);
  }finally{f.close();}
});

import ts from 'typescript';
import {catalogue} from '../backend/server/agent-tools.ts';
import {taskSkills} from '../backend/server/agent-skills.ts';
import {makeWikiQueryInput} from '../backend/server/wiki-query.ts';
import {parameters} from '../contracts/prompts.ts';

test('每个功能都有调用点，新增工具和生成入口须登记，参数可展开',()=>{
  const production=new URL('../backend/server/',import.meta.url);
  const tools=new Set<string>(),calls=new Set<string>(),keys=new Set<string>();
  for(const file of readdirSync(production).filter(name=>name.endsWith('.ts'))){
    const source=ts.createSourceFile(file,readFileSync(new URL(file,production),'utf8'),ts.ScriptTarget.Latest,true);
    function visit(n:ts.Node){
      if(ts.isCallExpression(n)){
        const fn=n.expression.getText(source);
        if(fn==='promptText'){
          const [group,key]=n.arguments;
          assert.ok(group && key && ts.isStringLiteral(group) && ts.isStringLiteral(key));
          keys.add(group.text+'/'+key.text);
        }
        if(fn==='tool'){
          const arg=n.arguments[0]!;
          assert.ok(ts.isObjectLiteralExpression(arg));
          const property=(name:string)=>arg.properties.find(p=>p.name?.getText(source)===name);
          const name=property('name');
          assert.ok(name && ts.isPropertyAssignment(name) && ts.isStringLiteral(name.initializer));
          tools.add(name.initializer.text);
          assert.ok(property('description')?.getText(source).includes('promptText('),file);
        }
        if(['runAgent','runTextAgent'].includes(fn) && file!=='agent-runtime.ts'){
          assert.ok(source.text.includes('promptText('),file);
          calls.add(file+':'+fn);
        }
      }
      ts.forEachChild(n,visit);
    }
    visit(source);
  }
  assert.deepEqual([...tools].sort(),Object.keys(catalogue).sort());
  assert.deepEqual([...calls].sort(),['creation-agent:runAgent','creation-model:runTextAgent','creation-reading:runTextAgent',
    'rework:runTextAgent','space-batches:runTextAgent','world-agent:runAgent','world-check:runTextAgent','world-review:runTextAgent'].map(s=>s.replace(':','.ts:')));
  for(const [group,fields] of Object.entries(defaults))for(const [key,text] of Object.entries(fields)){
    if(typeof text!=='string')continue;
    assert.ok(keys.has(group+'/'+key),group+'/'+key);
    const args=Object.fromEntries(parameters(text).map(k=>[k,'值']));
    assert.equal(promptText(group as keyof typeof defaults,key as never,args),text.replace(/\{\{\w+\}\}/g,'值'));
  }
});
test('按需技能、固定模式和参数说明读取隔离版本',()=>{
  const features={...defaults,'skill.check':{...defaults['skill.check'],body:'当轮专属'},'wiki.query':{...defaults['wiki.query'],query10_0:'参数标记'}};
  withPrompts(features,()=>{
    const skills=taskSkills('world',true);
    skills.loaded.add('source-check');
    assert.match(skills.instructions,/当轮专属/);
    assert.equal(makeWikiQueryInput().shape.query.description,'参数标记');
  });
  assert.notEqual(makeWikiQueryInput().shape.query.description,'参数标记');
});
