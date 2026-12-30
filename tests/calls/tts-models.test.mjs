import test from 'node:test';
import assert from 'node:assert/strict';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {projectRoot,silverDragon} from '../../src/paths.mjs';
import {linkBreeze} from '../../scripts/setup/breeze.mjs';
import {openReferenceLibrary,breezeTranscripts} from '../../src/calls/voice-import.mjs';
import {breezeInt4Home,readVoicePaths,referenceFor} from '../../src/calls/voice-paths.mjs';
import {acceptsCallOption} from '../../src/calls/call-options.mjs';
import {modelFor,changedRoutes} from '../../src/calls/tts-models.mjs';
import {modelAvailability,speechRoute,breezeHome} from '../../src/calls/live-speech.mjs';
import {createVoiceReplies} from '../../src/chat/voice-reply.mjs';

const models={zh:'breeze',ja:'voxcpm'};
const refText='这句只用来核对参考录音。';
function setup(t){
  const root=mkdtempSync(join(tmpdir(),'dragonbot-voice-route-'));
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}));
  const file=join(root,'语音.wav'),library=openReferenceLibrary(root);
  copyFileSync(join(projectRoot,silverDragon.asset),file);
  const source=readFileSync(file);
  const preview=library.ingest({action:'preview',file});
  assert.equal(preview.result,'preview');
  const put=patch=>library.ingest({action:'apply',file,name:'试音',language:'both',revision:preview.revision,...patch});
  return {root,file,source,library,put};
}
function change(lib,clip,patch,shared=[]){
  return lib.edit({action:'apply',operation:'update',voiceId:clip.id,revision:lib.menu(shared).voiceRevision,
    name:clip.name,language:clip.language??'both',...patch},shared);
}

test('旧声线按原语言路由，模型和语言不匹配时拒绝请求',()=>{
  assert.equal(modelFor({},'zh'),'voxcpm');
  assert.equal(modelFor({},'ja'),'irodori');
  for(const language of ['zh','ja']){
    assert.equal(modelFor({language,ttsModels:{[language]:'voxcpm'}},language),'voxcpm');
    const forbidden=language==='ja'?'breeze':'irodori';
    const clip={id:'x',ttsModels:{[language]:forbidden}};
    assert.equal(modelFor(clip,language),null);
    assert.equal(acceptsCallOption(language==='zh'?'ttsZh':'ttsJa','x',[clip]),false);
  }
  assert.equal(modelFor({language:'zh'},'ja'),null);
  assert.equal(modelFor({},'en'),null);
  assert.equal(modelFor({ttsModels:{zh:'../../x'}},'zh'),null);
});
test('导入拒绝错误组合、未知模型和不完整逐字稿，仍可在同一预览中修正',t=>{
  const {put}=setup(t);
  for(const ttsModels of [null,'breeze',false,[],{ja:'breeze'},{zh:'irodori'},{en:'breeze'},{zh:'VOX'},{zh:['breeze']}]){
    assert.equal(put({ttsModels}).result,'model');
  }
  assert.equal(put({language:'ja',ttsModels:{zh:'voxcpm'}}).result,'model');
  for(const text of [null,undefined,'  ','a\0b',[],12,'字'.repeat(1001),'sk-'+'X'.repeat(25)]){
    assert.equal(put({ttsModels:models,refText:text}).result,'transcript');
  }
  assert.equal(put({ttsModels:{zh:'voxcpm'},refText}).result,'transcript');
  for(const breezeStreaming of ['false',0,null,{}]){
    assert.equal(put({ttsModels:models,refText,breezeStreaming}).result,'model');
  }
  assert.equal(put({ttsModels:{zh:'voxcpm'},breezeStreaming:true}).result,'model');
  assert.equal(put({ttsModels:models,refText}).result,'ok');
});
test('流式开关按声线共享，编辑后跨伙伴生效，保留常驻配音进程',t=>{
  const {root,library,put}=setup(t);
  const {id}=put({ttsModels:models,refText,breezeStreaming:false});
  const peer=openReferenceLibrary(root);
  const initial=peer.resolve(id);
  assert.equal(initial.breezeStreaming,false);
  assert.equal(change(library,initial,{ttsModels:models,refText,name:'晚风'}).result,'ok');
  assert.equal(peer.resolve(id).breezeStreaming,false);
  const stock={name:'大肥鱼',id:'whale',sha256:'a'.repeat(64),language:'zh',ttsModels:{zh:'breeze'},refText};
  const shared=[stock];
  const enabled=()=>peer.menu(shared).voices.map(v=>v.breezeStreaming!==false);
  assert.deepEqual(enabled(),[true,false]);
  assert.equal(change(library,stock,{ttsModels:stock.ttsModels,refText,breezeStreaming:false},shared).result,'ok');
  for(const operation of ['remove','restore'])assert.equal(change(library,stock,{operation},shared).result,'ok');
  assert.deepEqual(enabled(),[false,false]);
  assert.equal(change(peer,peer.resolve(id),{breezeStreaming:true},shared).result,'ok');
  assert.deepEqual(enabled(),[false,true]);
  assert.deepEqual(changedRoutes([initial],[library.resolve(id)]),[]);
  assert.equal(change(peer,stock,{ttsModels:{zh:'voxcpm'}},shared).result,'ok');
  assert.equal(openReferenceLibrary(root).resolve('whale',stock).breezeStreaming,undefined);
});
test('一份 WAV 两套路由，重启、改名、仅改模型和缩窄语言不改动参考音',t=>{
  const {put,root,source,file}=setup(t);
  const {id}=put({ttsModels:models,refText});
  const lib=openReferenceLibrary(root),initial=lib.resolve(id);
  const sanitized=readFileSync(initial.file); // import strips incidental WAV metadata
  assert.deepEqual(initial.ttsModels,models);
  assert.equal(initial.refText,refText);
  assert.equal(modelFor(initial,'zh'),'breeze');
  assert.equal(modelFor(initial,'ja'),'voxcpm');
  const rev=lib.menu().voiceRevision;
  assert.equal(change(lib,initial,{operation:'rename',name:'薄荷'}).result,'ok');
  const renamed=lib.resolve(id);
  assert.deepEqual(changedRoutes([initial],[renamed]),[]);
  assert.equal(renamed.refText,refText);
  assert.equal(change(lib,renamed,{ttsModels:models,refText:'更正原文。'}).result,'ok');
  assert.deepEqual(changedRoutes([renamed],[lib.resolve(id)]),[{id,language:'zh'}]);
  assert.equal(change(lib,renamed,{ttsModels:models,refText,revision:rev}).result,'conflict');
  assert.equal(change(lib,renamed,{language:'ja'}).result,'ok');
  const ja=openReferenceLibrary(root).resolve(id);
  assert.deepEqual(ja.ttsModels,{ja:'voxcpm'});
  assert.equal(ja.refText,undefined);
  assert.equal(modelFor(ja,'zh'),null);
  assert.equal(change(lib,ja,{ttsModels:{ja:'irodori'}}).result,'ok');
  assert.deepEqual(changedRoutes([ja],[lib.resolve(id)]),[{id,language:'ja'}]);
  assert.deepEqual(readFileSync(file),source);
  assert.deepEqual(readFileSync(ja.file),sanitized);
});
test('本机配置及旧声线的覆盖项绑定原音摘要，隐藏和恢复保留模型',t=>{
  const {root,library}=setup(t);
  const clip={name:'旧录音',id:'custom',sha256:'a'.repeat(64)};
  const shared=[clip];
  const config=join(root,'config.json'),breeze=join(root,'独立环境');
  writeFileSync(config,JSON.stringify({breezeHome:'独立环境',referenceVoices:[{...clip,ttsModels:models,refText}]}));
  const paths=readVoicePaths(root);
  assert.equal(breezeHome(paths),breeze);
  assert.equal(paths.referenceVoices[0].refText,refText);
  writeFileSync(config,JSON.stringify({referenceVoices:[{...clip,ttsModels:{ja:'breeze'}}]}));
  assert.ok(readVoicePaths(root).error);
  assert.equal(change(library,clip,{ttsModels:models,refText},shared).result,'ok');
  for(const operation of ['remove','restore'])assert.equal(change(library,clip,{operation},shared).result,'ok');
  const peer=openReferenceLibrary(root);
  assert.deepEqual(peer.resolve(clip.id,clip).ttsModels,models);
  assert.equal(peer.resolve(clip.id,clip).refText,refText);
  assert.equal(peer.resolve(clip.id,{...clip,sha256:'b'.repeat(64)}).refText,undefined);
});
test('按音频内容建议本地 Breeze 逐字稿，改名和清理元数据不影响匹配，建议文本不进入声线存档',t=>{
  const {root,file}=setup(t),dir=join(root,'references');
  mkdirSync(dir,{recursive:true});
  const presets=join(dir,'presets.json');
  writeFileSync(presets,JSON.stringify([{id:'../语音',text:'bad'},{id:'first',text:refText}]));
  assert.equal(breezeTranscripts(root).size,0);
  copyFileSync(file,join(dir,'first.wav'));
  const hints=breezeTranscripts(root);
  const lib=openReferenceLibrary(root,hints);
  const preview=lib.ingest({action:'preview',file});
  assert.equal(preview.suggestedText,refText);
  const {id}=lib.ingest({action:'apply',file,revision:preview.revision,name:'桃子',language:'both',
    ttsModels:{zh:'voxcpm',ja:'irodori'}});
  assert.equal(lib.menu().voices[0].suggestedText,refText);
  assert.equal(lib.resolve(id).refText,undefined);
  assert.equal(lib.resolve(id).suggestedText,undefined);
  assert.ok(!readFileSync(join(dir,'voices.json'),'utf8').includes(refText));
  const clip=lib.resolve(id);
  const updated='以人工更正为准。';
  assert.equal(change(lib,clip,{ttsModels:models,refText:updated}).result,'ok');
  assert.equal(lib.menu().voices[0].refText,updated);
  assert.equal(lib.menu().voices[0].suggestedText,undefined);
  writeFileSync(presets,'broken');
  assert.equal(breezeTranscripts(root).size,0);
});
test('实际可用性取决于选中的推理环境，缺文件不擅自切换模型',t=>{
  const {root}=setup(t);
  const paths={ttsHome:join(root,'tts'),breezeHome:join(root,'单独安装')};
  const mock=(home,parts)=>{for(const rel of parts){
    const p=join(home,rel);mkdirSync(dirname(p),{recursive:true});writeFileSync(p,'stub');
  }};
  mock(paths.ttsHome,['VoxCPM/.venv/Scripts/python.exe','VoxCPM/src/voxcpm/__init__.py','models/VoxCPM2/config.json']);
  const both={ttsModels:models,refText};
  assert.deepEqual(modelAvailability(paths),{voxcpm:true,irodori:false,breeze:false,'breeze-int4':false});
  const fallback=referenceFor('whale',paths);
  assert.equal(speechRoute(fallback,'zh',paths).model,'voxcpm');
  assert.equal(speechRoute(fallback,'ja',paths),null);
  assert.equal(speechRoute(both,'zh',paths),null);
  assert.equal(speechRoute(both,'ja',paths).model,'voxcpm');
  assert.equal(speechRoute({},'ja',paths),null);
  const config=join(root,'config.json'),old={ttsHome:paths.ttsHome,extra:'保留'};
  writeFileSync(config,JSON.stringify(old));
  assert.throws(()=>linkBreeze(root,paths.breezeHome),/文件不完整/);
  assert.deepEqual(JSON.parse(readFileSync(config)),old);
  mock(paths.breezeHome,['.venv/Scripts/python.exe','engine/breeze_infer/runtime.py',
    'engine/breeze_infer/templates.py','engine/models/fast_streaming.py']);
  mock(join(paths.breezeHome,'models/Breeze-TTS-2'),['config.json','tokenizer.json','model.safetensors.index.json',
    'model-00001-of-00002.safetensors','model-00002-of-00002.safetensors','audio_tokenizer/config.json','audio_tokenizer/model.safetensors']);
  assert.equal(speechRoute({ttsModels:models},'zh',paths),null);
  linkBreeze(root,paths.breezeHome);
  linkBreeze(root,paths.breezeHome);
  assert.deepEqual(JSON.parse(readFileSync(config)),{...old,breezeHome:paths.breezeHome});
  const preferred=referenceFor('whale',readVoicePaths(root));
  assert.equal(preferred.file,fallback.file);
  assert.equal(preferred.refText,fallback.suggestedText);
  assert.match(preferred.refText,/谁是吃白饭的大肥鱼/);
  assert.equal(speechRoute(preferred,'zh',paths).model,'breeze');
  const route=speechRoute(both,'zh',readVoicePaths(root));
  assert.equal(route.model,'breeze');
  assert.equal(route.home,paths.breezeHome);
  assert.equal(route.entry,join(projectRoot,'voice/live-breeze.py'));
  assert.equal(speechRoute({ttsModels:{ja:'breeze'},refText},'ja',paths),null);
});
test('INT4 只用于中文，编辑两版 Breeze 保留逐字稿、播放方式和日语路由',t=>{
  const {root,library,put}=setup(t);
  const int4={...models,zh:'breeze-int4'};
  assert.equal(put({ttsModels:{ja:'breeze-int4'},refText}).result,'model');
  assert.equal(put({ttsModels:int4}).result,'transcript');
  const {id}=put({ttsModels:int4,refText,breezeStreaming:false});
  const first=library.resolve(id);
  assert.equal(modelFor(first,'zh'),'breeze-int4');
  assert.equal(modelFor(first,'ja'),'voxcpm');
  const route=[{id,language:'zh'}];
  assert.equal(change(library,first,{ttsModels:int4,refText:refText+'补充。'}).result,'ok');
  const edited=library.resolve(id);
  assert.deepEqual(changedRoutes([first],[edited]),route);
  assert.equal(change(library,edited,{ttsModels:models,refText}).result,'ok');
  const full=library.resolve(id);
  assert.deepEqual(changedRoutes([edited],[full]),route);
  assert.equal(full.breezeStreaming,false);
  assert.equal(change(library,full,{ttsModels:int4,refText}).result,'ok');
  const saved=openReferenceLibrary(root).resolve(id);
  assert.deepEqual(saved.ttsModels,int4);
  assert.equal(saved.refText,refText);
  assert.equal(saved.breezeStreaming,false);
  assert.deepEqual(changedRoutes([full],[saved]),route);
  assert.deepEqual(changedRoutes([saved],[{...saved,breezeStreaming:true}]),[]);
  const stock={name:'大肥鱼',id:'whale',sha256:'a'.repeat(64),language:'zh',ttsModels:{zh:'breeze'},refText};
  assert.equal(change(library,stock,{ttsModels:{zh:int4.zh},refText},[stock]).result,'ok');
  assert.equal(openReferenceLibrary(root).resolve(stock.id,stock).ttsModels.zh,'breeze-int4');
  for(const name of ['voices','display']){
    const [legacy]=JSON.parse(readFileSync(join(root,'references',name+'.json')));
    assert.equal(legacy.ttsModels.zh,'breeze');
    assert.equal(legacy.breezePrecision,'int4');
  }
  assert.equal(change(library,saved,{ttsModels:models,refText}).result,'ok');
  assert.equal(library.resolve(id).ttsModels.zh,'breeze');
  assert.equal(JSON.parse(readFileSync(join(root,'references','voices.json')))[0].breezePrecision,undefined);
});
test('独立 INT4 引擎可单独运行或共用原版 Python，缺权重时不改用户选择',t=>{
  const {root}=setup(t);
  const config=join(root,'config.json'),python='.venv/Scripts/python.exe';
  const paths={ttsHome:join(root,'tts'),breezeHome:join(root,'原版')};
  const home=join(root,'量化 引擎'),files=join(home,'models','breeze-tts-2-int4');
  const mock=(dir,...names)=>{for(const name of names){
    const p=join(dir,name);mkdirSync(dirname(p),{recursive:true});writeFileSync(p,'stub');
  }};
  assert.equal(breezeInt4Home(paths,root),join(root,'Programs','BreezeTTS-2-INT4'));
  const local=join(paths.ttsHome,'BreezeTTS-2-INT4');
  mkdirSync(local,{recursive:true});
  assert.equal(breezeInt4Home(paths,root),local);
  writeFileSync(config,JSON.stringify({breezeInt4Home:123}));
  assert.match(readVoicePaths(root).error,/breezeInt4Home/);
  writeFileSync(config,JSON.stringify(paths));
  mock(join(home,'engine'),'breeze_infer/runtime.py','breeze_infer/templates.py','models/fast_streaming.py',
    'models/int4_linear.py','models/int8_linear.py','models/quantized_checkpoint.py','models/offload.py',
    'models/breeze.py','models/breeze_config.py','models/stream_runtime/__init__.py','models/stream_runtime/inference/__init__.py');
  mock(files,'config.json','tokenizer.json','tokenizer_config.json','generation_config.json','quant_manifest.json',
    'quantized.safetensors','audio_tokenizer/model.safetensors','audio_tokenizer/config.json','audio_tokenizer/preprocessor_config.json');
  assert.throws(()=>linkBreeze(root,home,'breeze-int4'),/文件不完整/);
  assert.deepEqual(JSON.parse(readFileSync(config)),paths);
  mock(paths.breezeHome,python);
  assert.match(linkBreeze(root,home,'breeze-int4'),/共用 Python/);
  const linked=readVoicePaths(root);
  assert.deepEqual(JSON.parse(readFileSync(config)),{...paths,breezeInt4Home:home});
  const whale=referenceFor('whale',linked);
  const pick=()=>speechRoute(whale,'zh',linked);
  assert.equal(pick().model,'breeze-int4');
  assert.equal(pick().home,home);
  assert.equal(pick().entry,join(projectRoot,'voice/live-breeze.py'));
  assert.equal(pick().exe,join(paths.breezeHome,python));
  assert.equal(speechRoute({...whale,refText:' '},'zh',linked),null);
  assert.equal(speechRoute(whale,'ja',linked),null);
  mock(home,python);
  assert.equal(pick().exe,join(paths.breezeHome,python));
  unlinkSync(join(paths.breezeHome,python));
  assert.equal(pick().exe,join(home,python));
  assert.equal(modelAvailability(linked).breeze,false);
  unlinkSync(join(files,'quantized.safetensors'));
  assert.equal(pick(),null);
  assert.equal(modelAvailability(linked)['breeze-int4'],false);
});
test('修改当前语言模型后重建 QQ 常驻进程，其他语言不受影响，通话中的借用持续到挂断',async()=>{
  const workers=[],sample={fmt:'wav',sound:'greeting'};
  const pool=createVoiceReplies({available:()=>true,speech:options=>{
    const n=workers.length;
    const w={options,ready:Promise.resolve(sample),speak:async()=>n,closed:false,close(){this.closed=true;}};
    workers.push(w);return w;
  }});
  try{
    pool.select('mint','zh');
    assert.equal((await pool.audition('zh','mint')).result,'ok');
    pool.refresh([{id:'mint',language:'ja'},{id:'another',language:'zh'}]);
    pool.select('mint','zh');assert.equal(workers.length,1);
    pool.refresh([{id:'mint',language:'zh'}]);
    pool.select('mint','zh');assert.ok(workers[0].closed);assert.equal(workers.length,2);
    pool.call(true);
    const lease=pool.borrow({language:'zh',voiceId:'mint',signal:new AbortController().signal,accelerated:true});
    pool.refresh([{id:'mint',language:'zh'}]);
    pool.select('mint','zh');assert.equal(await lease.speak('还在吗？','warm'),1);
    assert.equal(workers[1].closed,false);
    pool.call(false);await Promise.resolve();
    assert.ok(workers[1].closed);assert.equal(workers.length,3);
  }finally{pool.close();}
  assert.ok(workers.every(w=>w.closed));
});
