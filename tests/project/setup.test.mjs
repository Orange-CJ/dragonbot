import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,linkSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {join,dirname,resolve,relative} from 'node:path';
import {tmpdir} from 'node:os';
import {applyOptions,menu,menuChoice,parseArgs} from '../../scripts/setup.mjs';
import {contained,download,save,sha256} from '../../scripts/setup/files.mjs';
import {installDeps} from '../../scripts/setup/npm.mjs';
import {linkRvc} from '../../scripts/setup/rvc.mjs';
import {installTts,modelFiles} from '../../scripts/setup/tts.mjs';
import {readVoicePaths} from '../../src/calls/voice-paths.mjs';
import {rvcCatalog,rvcSelection} from '../../src/calls/rvc-settings.mjs';

function scratch(t){
  const root=mkdtempSync(join(tmpdir(),'dragonbot 安装 [test] '));
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}));
  return root;
}
const put=(file,bytes='data')=>{mkdirSync(dirname(file),{recursive:true});writeFileSync(file,bytes);};
const answers=(...lines)=>menu(async()=>lines.shift()??null);

test('双击默认只装基础项，检查与退出均不选组件',async()=>{
  assert.equal((await answers('')).selected.size,0);
  assert.equal(menuChoice('0').selected.size,0);
  assert.deepEqual(await answers('C'),{check:true});
  assert.deepEqual(await answers('q'),{cancel:true});
  assert.deepEqual(await answers(),{cancel:true});
  assert.deepEqual([...menuChoice('1，2 3、4 4').selected.keys()],['memory','preview','phone','ffmpeg']);
  assert.deepEqual([...menuChoice('10').selected.keys()],['breeze']);
  assert.throws(()=>menuChoice('11'));
  assert.throws(()=>parseArgs(['--breeze']));
  assert.deepEqual(parseArgs(['--breeze','安装目录']).selected.get('breeze'),[resolve('安装目录')]);
});
test('安装本地语音必须明确确认，拒绝只跳过语音，取消拖入路径只跳过该项',async()=>{
  assert.deepEqual([...(await answers('1 5 6 7','','')).selected.keys()],['memory']);
  assert.deepEqual([...(await answers('5 6','y')).selected.keys()],['zh','ja']);
  assert.deepEqual([...(await answers('5','yes')).selected.keys()],['zh']);
  assert.deepEqual(await answers('6'),{cancel:true});
  const plan=await answers('8 9 7','角色','','"SDK 包.zip"','"已有 RVC"');
  assert.deepEqual([...plan.selected],[['cubism',[resolve('SDK 包.zip')]],['rvc',[resolve('已有 RVC')]]]);
});
test('命令行拒绝不完整或未知选项，不把路径当命令',()=>{
  const plan=parseArgs(['--memory-from','bge','--preview-from','a.nupkg','--rvc','RVC & 目录','--ja','--repair']);
  assert.equal(plan.repair,true);
  assert.deepEqual([...plan.selected],[['memory',[resolve('bge')]],['preview',[resolve('a.nupkg')]],['rvc',[resolve('RVC & 目录')]],['ja',[]]]);
  assert.deepEqual(parseArgs(['--check']),{check:true});
  for(const args of [['--check','--zh'],['--basic','--ja'],['--rvc'],['--silver','a'],['--rvc','--ja'],['--all'],['--ja','--ja']])
    assert.throws(()=>parseArgs(args));
});
test('一项安装失败不会吞掉错误或阻止后一项',async()=>{
  const results=await applyOptions(menuChoice('1 2').selected,{},async key=>{
    if(key==='memory')throw Error('网络中断');
    return '预览可用';
  });
  assert.deepEqual(results.map(r=>[r.key,r.ok,r.detail]),[['memory',false,'网络中断'],['preview',true,'预览可用']]);
});
test('下载中断只留临时文件，重试续传，成功后校验复用',async t=>{
  const file=join(scratch(t),'cache','weights.bin');
  const item={url:'https://example.invalid/x',file,hash:sha256('abcdef'),size:6};
  await assert.rejects(download(item,(_,part)=>{put(part,'abc');throw Error('中断');}),/中断/);
  assert.equal(existsSync(file),false);
  await download(item,(_,part)=>{
    assert.equal(readFileSync(part,'utf8'),'abc');
    writeFileSync(part,'def',{flag:'a'});
  });
  assert.equal(existsSync(file+'.part'),false);
  await download(item,()=>assert.fail('不应重复下载'));
  assert.equal(readFileSync(file,'utf8'),'abcdef');
});
test('错误散列、非 HTTPS、目录越界和已存在的不同文件均不能被安装',async t=>{
  const root=scratch(t),file=join(root,'tool.exe');
  const item={file,url:'https://example.invalid/x',hash:sha256('right')};
  await assert.rejects(download({...item,url:'http://example.invalid/x'},()=>assert.fail()),/清单/);
  await assert.rejects(download(item,(_,part)=>put(part,'wrong')),/校验/);
  assert.deepEqual(readdirSync(root),[]);
  put(file,'custom');
  await assert.rejects(download(item,()=>assert.fail()),/未覆盖/);
  assert.equal(readFileSync(file,'utf8'),'custom');
  for(const name of ['../a','foo/../a','dir\\foo','c:/x','a:b','/absolute'])assert.throws(()=>contained(root,name));
});
test('不会写入多重硬链接，也不会把合法空的 Python 包文件判为损坏',async t=>{
  const root=scratch(t),init=join(root,'__init__.py'),other=join(root,'private.dat');
  assert.equal(save(init,''),true);
  assert.equal(save(init,''),false);
  put(other,'private');
  linkSync(other,join(root,'model.part'));
  await assert.rejects(download({file:join(root,'model'),url:'https://example.invalid/y',hash:sha256('new')},()=>assert.fail()),/临时下载路径/);
  assert.equal(readFileSync(other,'utf8'),'private');
});
test('npm 失败时保留原依赖，清理临时目录',t=>{
  const root=scratch(t),local=join(root,'local'),original=join(root,'node_modules','existing.js');
  put(original,'still working');
  put(join(root,'package.json'),'{}');
  put(join(root,'package-lock.json'),'{"packages":{}}');
  assert.throws(()=>installDeps(root,{exec(args,cwd){
    assert.notEqual(cwd,root);
    assert.equal(args[0],'ci');
    throw Error('npm unavailable');
  }},local,true),/unavailable/);
  assert.equal(readFileSync(original,'utf8'),'still working');
  assert.deepEqual(readdirSync(join(local,'setup')),[]);
});

function fakeRvc(root){
  const home=join(root,'RVC with 中文');
  for(const key of ['runtime/python.exe','infer/rtrvc.py','infer/hubert.py','infer/rmvpe.py','tools/cuda_graph.py',
    'assets/hubert_base/config.json','assets/hubert_base/pytorch_model.bin','assets/rmvpe/rmvpe.pt',
    'assets/weights/Voice A.pth','assets/indices/Voice A.index'])put(join(home,key));
  return home;
}
test('RVC 只连接已有目录，保留声线与自定义字段，默认不套用上一套索引强度',t=>{
  const root=scratch(t),home=fakeRvc(root),local=join(root,'local');
  const config=join(local,'config.json');
  const old=JSON.stringify({ttsHome:'custom',rvcIndex:'old.index',rvcIndexRate:48,
    referenceVoices:[{id:'test',language:'zh',name:'原有',sha256:'a'.repeat(64)}],extra:{keep:true}});
  put(config,old);
  const files=readdirSync(home,{recursive:true});
  linkRvc(local,home);
  const after=readVoicePaths(local),selection=rvcSelection(null,rvcCatalog(after));
  assert.equal(after.rvcHome,home);
  assert.equal(after.ttsHome,join(local,'custom'));
  assert.equal(after.referenceVoices[0].name,'原有');
  assert.equal(selection.weights,'Voice A.pth');
  assert.equal(selection.rate,0);
  const change=JSON.parse(readFileSync(config));
  assert.equal(change.extra.keep,true);
  const original=join(local,'backups',readdirSync(join(local,'backups'))[0]);
  assert.equal(readFileSync(original,'utf8'),old);
  const tuned=JSON.stringify({...change,rvcIndex:'Voice A.index',rvcIndexRate:48});
  put(config,tuned);
  linkRvc(local,home);
  assert.equal(readFileSync(config,'utf8'),tuned);
  assert.equal(readdirSync(join(local,'backups')).length,1);
  assert.deepEqual(readdirSync(home,{recursive:true}),files);
});
test('RVC 目录不全、无模型、已有配置损坏时不改动配置',t=>{
  const root=scratch(t),home=fakeRvc(root),local=join(root,'local'),config=join(local,'config.json');
  put(config,'{');
  assert.throws(()=>linkRvc(local,home),/格式无效/);
  assert.equal(readFileSync(config,'utf8'),'{');
  put(config,'{}');
  assert.throws(()=>linkRvc(local,root),/runtime/);
  writeFileSync(join(home,'assets','weights','Voice A.pth'),'');
  assert.throws(()=>linkRvc(local,home),/pth/);
  assert.equal(readFileSync(config,'utf8'),'{}');
  assert.deepEqual(readdirSync(local),['config.json']);
});
test('中日语模型互不串用，锁文件没有本机路径，所有文件都有固定来源和摘要',t=>{
  const root=scratch(t);
  for(const lang of ['zh','ja']){
    const list=modelFiles(root,lang);
    assert.equal(list.length,lang==='zh'?7:13);
    assert.equal(new Set(list.map(f=>f.file)).size,list.length);
    assert.equal(new Set(list.filter(f=>f.ref).map(f=>f.ref)).size,lang==='zh'?0:3);
    for(const record of list){
      assert.match(record.url,/^https:\/\/huggingface\.co\/[\w.-]+\/[\w.-]+\/resolve\/[a-f0-9]{40}\//);
      assert.match(record.hash,/^[a-f0-9]{64}$/);
      assert(record.size>0);
      assert(relative(root,record.file).startsWith(lang==='zh'?'models':'cache'));
    }
    const lock=readFileSync(new URL('../../scripts/setup/requirements-'+lang+'.txt',import.meta.url),'utf8').trim().split(/\r?\n/);
    for(const pin of lock)assert.match(pin,/^[\w.-]+(?:==[\w.+-]+| @ https:\/\/download-r2\.pytorch\.org\/whl\/cu130\/[^ ]+) --hash=sha256:[a-f0-9]{64}$/);
    assert(lock.some(l=>l.startsWith('torch @ '))&&lock.some(l=>l.startsWith('transformers==')));
  }
});
test('已安装的自定义 TTS 不被接管，不执行自定义 Python',async t=>{
  const root=scratch(t),home=join(root,'outside'),local=join(root,'local');
  put(join(local,'config.json'),JSON.stringify({ttsHome:home}));
  put(join(home,'VoxCPM','.venv','Scripts','python.exe'),'existing');
  put(join(home,'VoxCPM','src','voxcpm','__init__.py'),'');
  const before=readdirSync(home,{recursive:true});
  await assert.rejects(installTts(local,'zh'),/未覆盖/);
  await assert.rejects(installTts(local,'ja'),/已保留/);
  assert.deepEqual(readdirSync(home,{recursive:true}),before);
  assert.deepEqual(readdirSync(local),['config.json']);
});
