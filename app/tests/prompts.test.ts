import {test} from 'node:test';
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
