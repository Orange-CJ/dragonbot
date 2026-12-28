import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline';
import {voicePaths,referenceFor,hasIrodoriFiles} from './voice-paths.mjs';
import {modelsByLanguage,modelFor} from './tts-models.mjs';

const ROOT=voicePaths.ttsHome||'';
const entries=Object.fromEntries(['voxcpm','irodori','breeze'].map(model=>
  [model,fileURLToPath(new URL('../../voice/live-'+model+'.py',import.meta.url))]));

export function breezeHome(paths=voicePaths,local=process.env.LOCALAPPDATA){
  if(paths.breezeHome)return paths.breezeHome;
  const portable=join(paths.ttsHome||'','BreezeTTS-2');
  return paths.ttsHome&&existsSync(portable)?portable:local?join(local,'Programs','BreezeTTS-2'):portable;
}
function runner(model,paths){
  const home=model==='breeze'?breezeHome(paths):paths.ttsHome;
  const project=model==='breeze'?home:join(home,model==='irodori'?'Irodori-TTS':'VoxCPM');
  return {entry:entries[model],exe:join(project,'.venv','Scripts','python.exe'),home};
}
export function hasEngine(model,paths=voicePaths){
  if(!paths.ttsHome||!Object.hasOwn(entries,model))return false;
  const {entry,exe,home}=runner(model,paths);
  if(!existsSync(entry)||!existsSync(exe))return false;
  if(model==='irodori')return hasIrodoriFiles(home);
  if(model==='voxcpm')return ['VoxCPM/src/voxcpm','models/VoxCPM2/config.json'].every(p=>existsSync(join(home,p)));
  const weights=join(home,'models','Breeze-TTS-2');
  return ['breeze_infer/runtime.py','breeze_infer/templates.py','models/fast_streaming.py']
    .every(p=>existsSync(join(home,'engine',p)))&&
    ['config.json','tokenizer.json','model.safetensors.index.json','model-00001-of-00002.safetensors',
      'model-00002-of-00002.safetensors','audio_tokenizer/model.safetensors','audio_tokenizer/config.json']
    .every(p=>existsSync(join(weights,p)));
}
export function modelAvailability(paths=voicePaths){
  return Object.fromEntries(Object.keys(entries).map(name=>[name,hasEngine(name,paths)]));
}
export function hasModel(language){
  return Object.hasOwn(modelsByLanguage,language)&&modelsByLanguage[language].some(name=>hasEngine(name));
}
export function speechRoute(reference,language,paths=voicePaths){
  const model=modelFor(reference,language);
  if(!model||!hasEngine(model,paths)||(model==='breeze'&&!reference.refText?.trim()))return null;
  return {model,...runner(model,paths)};
}
export function canSpeak(language='ja',voiceId='iro'){
  return !!speechRoute(referenceFor(voiceId),language);
}
function workerEnv(reference){
  // Never inherit a provider key, QQ credential, cloud token, or Python import path.
  const env={};
  for(const [k,v] of Object.entries(process.env)){
    if(/^(localappdata|appdata|userprofile|windir|systemroot|systemdrive|homedrive|homepath|temp|tmp|comspec|processor_architecture|number_of_processors|pathext|path|programdata|programfiles(\(x86\))?|commonprogramfiles|public|os|lang|cuda_path|cuda_visible_devices|astra_ffmpeg)$/i.test(k))env[k]=v;
  }
  return {...env,HF_HUB_OFFLINE:'1',HF_HUB_DISABLE_TELEMETRY:'1',PYTHONUTF8:'1',
    ...(reference.imported||reference.legacy?{ASTRA_REFERENCE_DIR:dirname(reference.file)}:{}),
    ...(reference.bundled?{ASTRA_BUNDLED_IRO:'1'}:{}),
    ASTRA_REFERENCE_ID:reference.id,ASTRA_REFERENCE_SHA256:reference.sha256};
}
const audio=m=>m&&['wav','mp3'].includes(m.fmt)&&Number.isFinite(m.duration)&&m.duration>=200&&m.duration<25000&&
  typeof m.sound==='string'&&m.sound.length>=100&&m.sound.length<3300000;
const shape=m=>({sound:m.sound,fmt:m.fmt,duration:m.duration,accelerated:m.accelerated===true});

// Each process owns one engine and one reference. No HTTP server, dynamic paths or
// persistent audio files. One running inference and at most one pending job.
export function openSpeech({signal,accelerated=true,language='ja',voiceId='iro',waveGreeting=false}={}){
  const reference=referenceFor(voiceId);
  const route=speechRoute(reference,language);
  if(!route||signal?.aborted)throw new Error('voice missing');
  const {model,home,entry,exe}=route;
  const child=spawn(exe,['-I','-B','-X','utf8','-u',entry,ROOT,...(accelerated===true?['--accelerated']:[])],{cwd:home,windowsHide:true,
    env:{...workerEnv(reference),ASTRA_TTS_LANGUAGE:language,...(model==='breeze'?{ASTRA_BREEZE_HOME:home}:{}),
      ...(waveGreeting?{ASTRA_WAVE_GREETING:'1'}:{})},stdio:['pipe','pipe','ignore']});
  let closed=false,warmed=false,fast=false,pending,queued,id=0,resolve,reject,limit;
  const ready=new Promise((r,j)=>{resolve=r;reject=j;});
  ready.catch(()=>{});
  const lines=createInterface({input:child.stdout,terminal:false});
  function close(){
    if(closed)return;
    closed=true;clearTimeout(limit);
    signal?.removeEventListener('abort',close);
    const err=new Error('speech closed');
    reject(err);pending?.reject(err);queued?.reject(err);pending=queued=null;
    lines.close();child.stdin.end();
    if(child.exitCode==null)try{child.kill();}catch{}
  }
  function pump(){
    if(closed||pending||!warmed||!queued)return;
    const item=pending=queued;queued=null;
    if(item.signal?.aborted){pending=null;item.reject(new Error('cancelled'));return;}
    limit=setTimeout(close,model==='breeze'&&!fast?55000:20000);limit.unref();
    child.stdin.write(JSON.stringify({id:item.id,text:item.text,tone:item.tone})+'\n');
  }
  child.once('error',close);child.once('exit',close);
  child.stdin.on('error',close);child.stdout.on('error',close);
  lines.on('line',line=>{
    if(closed)return;
    let m;try{m=JSON.parse(line);}catch{return close();}
    if(m.type==='ready'&&!warmed&&audio(m)){
      warmed=true;fast=m.accelerated===true;clearTimeout(limit);resolve(shape(m));pump();return;
    }
    if(!pending||m.type==='fatal')return close();
    const last=pending;pending=null;clearTimeout(limit);
    if(m.type==='reply'&&m.id===last.id&&audio(m)&&!last.signal?.aborted)last.resolve(shape(m));
    else last.reject(new Error('speech failed'));
    pump();
  });
  // Only the private child pipe carries the reference transcript. It is
  // neither a process argument nor a turn to be spoken.
  if(model==='breeze')child.stdin.write(JSON.stringify({refText:reference.refText})+'\n');
  limit=setTimeout(close,75000);limit.unref();
  signal?.addEventListener('abort',close,{once:true});
  return {model,ready,close,get closed(){return closed;},speak(text,tone,signal){
    if(closed||signal?.aborted)return Promise.reject(new Error('cancelled'));
    return new Promise((resolve,reject)=>{
      queued?.reject(new Error('superseded'));
      queued={text,tone,signal,id:++id,resolve,reject};
      pump();
    });
  }};
}
