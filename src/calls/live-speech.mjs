import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline';
import {voicePaths,referenceFor} from './voice-paths.mjs';
import {supportsVoiceLanguage} from './call-options.mjs';

const ROOT=voicePaths.ttsHome||'';
const runners={
  ja:{entry:fileURLToPath(new URL('../../voice/live-irodori.py',import.meta.url)),exe:join(ROOT,'Irodori-TTS','.venv','Scripts','python.exe')},
  zh:{entry:fileURLToPath(new URL('../../voice/live-voxcpm.py',import.meta.url)),exe:join(ROOT,'VoxCPM','.venv','Scripts','python.exe')}
};
export function hasModel(language){
  if(!ROOT||(language!=='ja'&&language!=='zh'))return false;
  const {entry,exe}=runners[language];
  return [entry,exe,
    ...(language==='zh'?[join(ROOT,'VoxCPM','src','voxcpm'),join(ROOT,'models','VoxCPM2','config.json')]:
      [join(ROOT,'Irodori-TTS','irodori_tts'),join(ROOT,'cache','hf','hub','models--Aratako--Irodori-TTS-v5-Small')])
  ].every(p=>existsSync(p));
}
export function canSpeak(language='ja',voiceId='iro'){
  return hasModel(language)&&supportsVoiceLanguage(referenceFor(voiceId),language);
}
function workerEnv(reference){
  // Never inherit a provider key, QQ credential, cloud token, or Python import path.
  const env={};
  for(const [k,v] of Object.entries(process.env)){
    if(/^(localappdata|appdata|userprofile|windir|systemroot|systemdrive|homedrive|homepath|temp|tmp|comspec|processor_architecture|number_of_processors|pathext|path|programdata|programfiles(\(x86\))?|commonprogramfiles|public|os|lang|cuda_path|cuda_visible_devices|astra_ffmpeg)$/i.test(k))env[k]=v;
  }
  return {...env,HF_HUB_OFFLINE:'1',HF_HUB_DISABLE_TELEMETRY:'1',PYTHONUTF8:'1',
    ...(reference.imported?{ASTRA_REFERENCE_DIR:dirname(reference.file)}:{}),
    ASTRA_REFERENCE_ID:reference.id,ASTRA_REFERENCE_SHA256:reference.sha256};
}
const audio=m=>m&&['wav','mp3'].includes(m.fmt)&&Number.isFinite(m.duration)&&m.duration>=200&&m.duration<25000&&
  typeof m.sound==='string'&&m.sound.length>=100&&m.sound.length<3300000;
const shape=m=>({sound:m.sound,fmt:m.fmt,duration:m.duration,accelerated:m.accelerated===true});

// A single process owns this call's weights. No HTTP server, dynamic paths or
// persistent audio files. One running inference and at most one pending job.
export function openSpeech({signal,accelerated=true,language='ja',voiceId='iro',waveGreeting=false}={}){
  const reference=referenceFor(voiceId);
  if(!supportsVoiceLanguage(reference,language)||!hasModel(language)||signal?.aborted)throw new Error('voice missing');
  const {entry,exe}=runners[language];
  const child=spawn(exe,['-I','-B','-X','utf8','-u',entry,ROOT,...(accelerated===true?['--accelerated']:[])],{cwd:ROOT,windowsHide:true,
    env:{...workerEnv(reference),...(waveGreeting?{ASTRA_WAVE_GREETING:'1'}:{})},stdio:['pipe','pipe','ignore']});
  let closed=false,warmed=false,pending,queued,id=0,resolve,reject,limit;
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
    limit=setTimeout(close,20000);limit.unref();
    child.stdin.write(JSON.stringify({id:item.id,text:item.text,tone:item.tone})+'\n');
  }
  child.once('error',close);child.once('exit',close);
  child.stdin.on('error',close);child.stdout.on('error',close);
  lines.on('line',line=>{
    if(closed)return;
    let m;try{m=JSON.parse(line);}catch{return close();}
    if(m.type==='ready'&&!warmed&&audio(m)){
      warmed=true;clearTimeout(limit);resolve(shape(m));pump();return;
    }
    if(!pending||m.type==='fatal')return close();
    const last=pending;pending=null;clearTimeout(limit);
    if(m.type==='reply'&&m.id===last.id&&audio(m)&&!last.signal?.aborted)last.resolve(shape(m));
    else last.reject(new Error('speech failed'));
    pump();
  });
  limit=setTimeout(close,75000);limit.unref();
  signal?.addEventListener('abort',close,{once:true});
  return {ready,close,get closed(){return closed;},speak(text,tone,signal){
    if(closed||signal?.aborted)return Promise.reject(new Error('cancelled'));
    return new Promise((resolve,reject)=>{
      queued?.reject(new Error('superseded'));
      queued={text,tone,signal,id:++id,resolve,reject};
      pump();
    });
  }};
}
