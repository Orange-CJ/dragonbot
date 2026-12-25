import {canSpeak,openSpeech} from '../calls/live-speech.mjs';
import {sensitive} from '../memory/memory.mjs';

// Only a short pair from the same ordinary reply can become a voice message.
// Never read a command, URL, list, synthetic speech markup or private identifier.
function plain(text,max){
  return typeof text==='string'&&text.trim()&&Array.from(text).length<=max&&!sensitive(text)&&
    !/[\x00-\x1f<>\\\[\]{}`|]|(?:www\.|:\/\/|data:|(?:\w+\.)+(?:com|net|org|cn|io|tv)\b)|^(?:\/|[-#*]\s|\d+[.、)]\s)/iu.test(text);
}
export function voiceLine(reply){
  const {out,ja,tone,more}=reply;
  if(more?.length||!plain(out,90)||!plain(ja,110)||!/[ぁ-んァ-ヿ]/u.test(ja)||
     !/[\p{L}\p{N}]/u.test(out))return null;
  return {text:ja.trim(),tone:['quiet','tease','bright','soft'].includes(tone)?tone:'warm'};
}

// Prewarm exactly one Japanese worker while the owner opts in. A call has
// first claim on the GPU, even while an invitation is still being prepared.
const desktopSpeech=options=>openSpeech({...options,waveGreeting:true});
export function createVoiceReplies({upload,speech=desktopSpeech,available=canSpeak,
  onPhase=()=>{},prepareMs=45000}){
  let worker,selected,job,trial,paused=false,phase='off';
  const ready=new Map();
  function supports(id){
    // The file catalog is fixed for this connection. openSpeech rechecks
    // the selected WAV and its digest every time the worker starts.
    if(!ready.has(id))ready.set(id,available('ja',id));
    return ready.get(id);
  }
  function publish(next){
    if(phase!==next){phase=next;onPhase(phase);}
  }
  function release(){
    job?.abort();
    worker?.close();
    worker=null;
  }
  function warm(){
    if(!selected||paused||trial||worker&&!worker.closed)return;
    publish('loading');
    try{
      const active=worker=speech({language:'ja',voiceId:selected,accelerated:true});
      active.ready.then(()=>{
        if(active===worker)publish('ready');
      },()=>{
        if(active===worker){active.close();worker=null;publish('failed');}
      });
    }catch{worker=null;publish('failed');}
  }
  function select(id){
    if(selected!==id){cancelAudition(false);release();selected=id;}
    if(!selected)publish('off');
    else if(paused)publish('paused');
    else warm();
  }
  function call(active){
    paused=active;
    if(active){
      cancelAudition(false);
      release();
      if(selected)publish('paused');
    }else{
      // The call emits its terminal state just before releasing its worker.
      queueMicrotask(warm);
    }
  }
  // This path reads only the fixed local warm-up greeting. There is no
  // free-form input, QQ destination, upload, recording or model API call.
  function cancelAudition(resume=true){
    if(!trial)return;
    const current=trial;
    trial=null;
    if(!current.shared)current.worker?.close();
    if(resume)queueMicrotask(warm);
  }
  async function audition(language,voiceId){
    if(paused||job||trial)return {result:'busy'};
    if(!['ja','zh'].includes(language)||typeof voiceId!=='string'||!available(language,voiceId))return {result:'missing'};
    const shared=language==='ja'&&selected===voiceId;
    if(shared)warm();
    else{
      release();
      if(selected)publish('paused');
    }
    const current=trial={shared};
    try{
      current.worker=shared?worker:speech({language,voiceId,accelerated:true});
      const clip=await current.worker.ready;
      if(trial!==current)return {result:'cancelled'};
      if(clip?.fmt!=='wav'||!clip.sound)return {result:'failed'};
      return {result:'ok',sound:clip.sound,duration:clip.duration};
    }catch{return {result:trial===current?'failed':'cancelled'};}
    finally{if(trial===current)cancelAudition();}
  }
  async function prepare(target,voiceId,line,signal){
    if(signal.aborted||job||paused||!selected||selected!==voiceId)return {};
    cancelAudition(false);
    warm();
    if(!worker)return {issue:'speech'};
    const active=worker;
    const current=job=new AbortController();
    const cancel=AbortSignal.any([current.signal,signal,AbortSignal.timeout(prepareMs)]);
    let stage='speech',cancelled;
    const stopped=new Promise(resolve=>{
      cancelled=()=>resolve({issue:current.signal.aborted||signal.aborted?'':stage});
      cancel.addEventListener('abort',cancelled,{once:true});
    });
    async function produce(){
      await active.ready; // A call greeting is warm-up only. Never upload it.
      cancel.throwIfAborted();
      const clip=await active.speak(line.text,line.tone,cancel);
      cancel.throwIfAborted();
      stage='upload';
      const send=await upload(target,clip);
      return {send};
    }
    try{
      return await Promise.race([produce(),stopped]);
    }catch{
      return {issue:cancel.aborted?'':stage};
    }finally{
      cancel.removeEventListener('abort',cancelled);
      job=null;
    }
  }
  return {supports,select,prepare,call,audition,cancelAudition,get phase(){return phase;},close(){cancelAudition(false);select(null);}};
}
