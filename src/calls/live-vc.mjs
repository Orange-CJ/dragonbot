// All audio values here are the assistant's reflected output from GPT-Live.
// PCM input is 24 kHz mono, 16-bit. Output frames are 40 ms of 48 kHz mono.
import {WebSocketServer} from 'ws';
import {sessionBudget} from './call-options.mjs';
import {sensitive} from '../memory/memory.mjs';

const bytesPerMs=48,packet=bytesPerMs*10;
export function reflectedAudio(feed,{tailMs=94}={}){
  let high=-1,tail,closed=false,reset=true,remainder=Buffer.alloc(0),samples=0;
  function write(raw,final=false){
    const chunk=remainder.length?Buffer.concat([remainder,raw]):raw;
    let i=0;
    while(i+packet<=chunk.length){
      const len=Math.min(4*packet,chunk.length-i-(chunk.length-i)%packet);
      if(!feed(chunk.subarray(i,i+len),reset,final&&i+len===chunk.length)){close();return}
      reset=false;i+=len;samples+=len;
    }
    remainder=chunk.subarray(i);
  }
  function drain(){
    clearTimeout(tail);
    if(closed||(!samples&&!remainder.length))return;
    // Mark the final packet. The converter discards the 80 ms guard after alignment.
    const current=samples+remainder.length;
    write(Buffer.alloc(80*bytesPerMs+((4*packet-current%(4*packet))%(4*packet))),true);
    samples=0;remainder=Buffer.alloc(0);reset=true;
  }
  function close(){closed=true;clearTimeout(tail);remainder=Buffer.alloc(0)}
  function audio(e){
    if(closed||e?.type!=='session.output_audio.delta'||typeof e.delta!=='string'||!e.delta.length||e.delta.length>128000)return;
    let raw=Buffer.from(e.delta,'base64');
    if(!raw.length||raw.length%2)return;
    const start=e.start_ms,end=e.end_ms;
    // The sideband may replay the last three seconds when it reconnects.
    // Audio doesn't have an event ID. Deduplicate by its own timeline.
    if(Number.isFinite(start)&&Number.isFinite(end)&&start>=0&&end>start){
      if(end<=high)return;
      if(high>=0){
        const gap=Math.round((start-high)*24);
        if(gap<0)raw=raw.subarray(Math.min(-2*gap,raw.length));
        if(gap>0&&!reset){
          if(gap<=2880)write(Buffer.alloc(gap*2));
          // Live may skip a timestamp while delivering adjacent full blocks.
          // A single skipped range should not reset the speaker mid-vowel.
          else if(gap>raw.length/2)drain();
        }
      }
      high=end;
    }
    if(!raw.length||closed)return;
    const ms=raw.length/bytesPerMs;
    // Live normally sends a continuous stream of 200 ms packets, even in
    // silence. Keep the filter state through network jitter. Skip only entire
    // digital-zero blocks, never quiet breaths or low-energy consonants.
    if(ms>=120&&!raw.some(Boolean)){drain();return true}
    write(raw);
    if(closed)return;
    clearTimeout(tail);
    tail=setTimeout(drain,Math.max(tailMs,ms>=100?Math.min(1200,ms*4.5):ms+48));tail.unref();
    return true;
  }
  return {audio,drain,close};
}

// Translation runs separately from conversion. A late subtitle cannot delay
// sound, replace a newer turn, or retransmit a replayed speech fragment.
export function liveSubtitles({send,translate,signal,settle=1450,duration,language='ja'}){
  const maxCaptions=sessionBudget(300,duration);
  let group=0,pending='',last=-1,lastUser=-1,timer,minute=Date.now(),count=0,total=0;
  let rows=[],running=0,ended=false;
  const ids=new Set();
  function paint(){
    if(ended||signal.aborted)return;
    const text=rows.map(v=>v.zh||v.source).join('').slice(-122);
    if(text)send({type:'subtitle',group,text});
  }
  function flush(){
    clearTimeout(timer);
    const raw=pending.trim();pending='';
    if(ended||signal.aborted||!raw||!/\p{L}|\p{N}/u.test(raw))return;
    const row=rows.at(-1);
    if(!row||row.done)return;
    row.done=true;
    if(Date.now()-minute>60000){minute=Date.now();count=0}
    if(language==='zh'||!translate||running>=3||++count>36||++total>maxCaptions||raw.length>110||sensitive(raw))return;
    running++;
    Promise.resolve().then(()=>translate(raw,{signal,needJapanese:false,vcLanguage:language})).then(r=>{
      if(ended||signal.aborted||!rows.includes(row)||typeof r?.out!=='string'||!r.out.trim()||r.out.length>240||sensitive(r.out))return;
      row.zh=r.out.trim();paint();
    }).catch(()=>{}).finally(()=>running--);
  }
  function input(e){
    if(Number.isFinite(e?.end_ms)&&typeof e.delta==='string'&&/[\p{L}\p{N}]/u.test(e.delta))
      lastUser=Math.max(lastUser,e.end_ms);
  }
  function output(e){
    if(ended||signal.aborted||!Number.isFinite(e?.end_ms)||!Number.isFinite(e.start_ms)||e.end_ms<last-300||
       typeof e.delta!=='string'||!e.delta||e.delta.length>500)return;
    const key=e.event_id||[e.start_ms,e.end_ms,e.delta].join(':');
    if(ids.has(key))return;
    ids.add(key);if(ids.size>1024)ids.delete(ids.values().next().value);
    if(last<0||e.start_ms-last>1700||(lastUser>last&&(e.start_ms>=lastUser||e.start_ms-last>=700))){
      clearTimeout(timer);pending='';rows=[];group++;
    }
    last=Math.max(last,e.end_ms);
    if(!pending){
      rows.push({source:'',done:false});if(rows.length>3)rows.shift();
    }
    pending+=e.delta.replace(/[\r\n\t]/g,' ');
    rows.at(-1).source=pending;
    paint();clearTimeout(timer);
    // Live can stream "3." and "14" separately. Keep decimal points and
    // partial words together when preparing a translation in spaced scripts.
    const boundary=/[。！？!?]\s*$|[^\d]\.\s*$/u.test(pending);
    const long=pending.length>=80&&(language==='ja'||language==='zh'||/[\s,;:，、]$/u.test(pending)||pending.length>=104);
    if(boundary||long)flush();
    else timer=setTimeout(flush,/\d\.\s*$/.test(pending)?Math.min(settle,450):settle);
  }
  return {input,output,close(){ended=true;clearTimeout(timer);rows=[];ids.clear();pending=''}};
}

// One authenticated receiver per call. The relay uses the existing ephemeral
// ECDH/AES-GCM box. Neither the capability nor PCM is placed in a URL.
export function conversionSession({server,origin,authorize,voice,box,translate,signal,onFailure,duration,language='ja'}){
  const relay=new WebSocketServer({noServer:true,clientTracking:true,perMessageDeflate:false,maxPayload:160});
  const host=new URL(origin).host;
  let client,seq=0,ended=false,pending=0,serial=Promise.resolve(),firstMedia=false,watch;
  function fail(){
    if(ended||signal.aborted)return;
    close();onFailure();
  }
  function send(value){
    const peer=client;
    if(ended||signal.aborted||!peer||peer.readyState!==1)return;
    if(peer.bufferedAmount>320000||pending>=36)return fail();
    const n=++seq;
    pending++;
    serial=serial.then(async()=>{
      if(ended||peer!==client||peer.readyState!==1)return;
      const packet=await box.seal(value,'vc:'+n);
      if(!ended&&peer===client&&peer.readyState===1)peer.send(JSON.stringify({n,packet}));
    }).catch(fail).finally(()=>pending--);
  }
  const audio=reflectedAudio((pcm,reset,final)=>voice.feed(pcm,reset,final));
  const cc=liveSubtitles({send,translate,signal,duration,language});
  function upgrade(req,socket,head){
    if(ended||signal.aborted||req.url!=='/vc'||req.headers.origin!==origin||req.headers.host!==host||
       (origin.startsWith('https:')&&req.headers['x-forwarded-proto']!=='https')||
       relay.clients.size>=3||req.headers['sec-websocket-protocol'])return socket.destroy();
    try{
      relay.handleUpgrade(req,socket,head,ws=>{
        const timer=setTimeout(()=>ws.terminate(),4000);timer.unref();
        ws.on('error',()=>{});
        ws.on('close',()=>{clearTimeout(timer);if(ws===client)client=null});
        ws.once('message',(bytes,binary)=>{
          clearTimeout(timer);
          if(ended||binary||!authorize(bytes.toString('utf8')))return ws.terminate();
          client?.terminate();client=ws;
          ws.on('message',()=>ws.terminate());
          send({type:'ready',hz:48000});
        });
      });
    }catch{socket.destroy()}
  }
  function close(){
    if(ended)return;
    ended=true;clearTimeout(watch);cc.close();audio.close();
    signal.removeEventListener('abort',close);
    server.off('upgrade',upgrade);
    for(const peer of relay.clients)peer.terminate();
    relay.close();client=null;voice.close();
  }
  signal.addEventListener('abort',close,{once:true});
  server.on('upgrade',upgrade);
  voice.listen(pcm=>{firstMedia=true;clearTimeout(watch);send({type:'pcm',pcm})},fail);
  return {language,audio:audio.audio,input:cc.input,
    output(e){
      cc.output(e);
      if(!firstMedia&&!watch){watch=setTimeout(fail,6000);watch.unref()}
    },close};
}
