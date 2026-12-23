'use strict';

// Phone-side pacing, shared by both local voices and native WebRTC. Times
// use a monotonic clock. Only a real answer from the caller reopens a topic.
window.AstraTopics=function({offer,withdraw,ready,now=()=>performance.now(),makeId}){
  let enabled=true,quietAt=now(),nextAt=0,pending=null,waiting=false,checks=0,loudSince=null;
  let quietMs=6000,intervalMs=30000,cooldownMs=30000,limit=30,configured=false;
  function configure(policy){
    if(configured||checks||!policy)return;
    configured=true;
    enabled=policy.enabled!==false;
    const within=(n,min,max,fallback)=>Number.isSafeInteger(n)&&n>=min&&n<=max?n:fallback;
    quietMs=within(policy.quietMs,3000,60000,quietMs);
    intervalMs=within(policy.intervalMs,15000,300000,intervalMs);
    cooldownMs=within(policy.cooldownMs,0,600000,cooldownMs);
    limit=within(policy.limit,1,240,limit);
    quietAt=now();
  }
  function cancel(){
    quietAt=now();loudSince=null;
    const old=pending;pending=null;
    if(old)withdraw(old.id);
  }
  function caller(){
    waiting=false;cancel();
  }
  function speaking(){
    quietAt=now();
    if(pending){waiting=true;pending=null;}
    // Native playback has no explicit finish acknowledgement. Its level
    // meter and transcript keep the cooldown anchored to the last sound.
    if(waiting)nextAt=Math.max(nextAt,quietAt+cooldownMs);
  }
  function finished(){
    quietAt=now();
    if(waiting)nextAt=Math.max(nextAt,quietAt+cooldownMs);
  }
  function valid(id){
    return enabled&&!!pending&&pending.id===id&&ready()&&now()<pending.until;
  }
  function tick(busy=false,mic=false){
    const t=now();
    if(!enabled||!ready()){cancel();return;}
    // Silence can be a deliberate pass. Don't ping Live again just to expire it.
    if(pending&&t>=pending.until)pending=null;
    // Protect the gap before recognition catches up with a new speaker.
    // Brief noise only delays an opportunity, never stops an audible reply.
    loudSince=mic?(loudSince??t):null;
    if(mic&&pending&&t-loudSince>=300){cancel();return;}
    if(busy||mic){quietAt=t;return;}
    if(waiting||pending||t<nextAt||t-quietAt<quietMs||checks>=limit)return;
    const id=makeId();
    pending={id,until:t+14000};
    nextAt=t+intervalMs;checks++;
    try{
      Promise.resolve(offer(id)).then(ok=>{
        if(!ok&&pending?.id===id)cancel();
      },()=>{if(pending?.id===id)cancel();});
    }catch{cancel();}
  }
  return {configure,cancel,caller,speaking,finished,tick,valid,
    toggle(){enabled=!enabled;cancel();return enabled;},
    get enabled(){return enabled;}};
};

// Read a short live level locally, without recording, sending, or monitoring
// the microphone through the speakers. Transcripts still work without Web Audio.
window.AstraLevel=function(context,stream){
  if(!context||!stream)return null;
  try{
    const source=context.createMediaStreamSource(stream);
    const meter=context.createAnalyser();meter.fftSize=2048;
    source.connect(meter);
    const samples=new Uint8Array(meter.fftSize);
    return {
      audible(){
        if(context.state!=='running')return false;
        meter.getByteTimeDomainData(samples);
        let power=0;
        for(const byte of samples)power+=(byte-128)**2;
        return power/samples.length>10;
      },
      close(){source.disconnect();meter.disconnect();}
    };
  }catch{return null;}
};
