'use strict';

// A persistent gain bus lets recording, the animation and the speaker all
// receive exactly one identical signal. The dry WebRTC track stays disabled.
window.AstraVoiceStream=function({ctx,key,control,desktop,subtitle,activity,blocked,fail}){
  const bus=ctx.createGain(),nodes=new Set();
  bus.connect(ctx.destination);
  const url=new URL('/vc',location.origin);url.protocol=location.protocol==='https:'?'wss:':'ws:';
  // The first 200 ms packet yields 120 ms after RVC lookahead. Cover
  // the 80 ms difference and leave some room for network jitter.
  const initial=desktop ? .150 : .190;
  let closed=false,authorized=false,connected=false,attempt=0,socket,timer,retry,quiet,playing=false;
  let resolve,reject,last=0,next=0,order=Promise.resolve(),queued=0;
  const ready=new Promise((ok,no)=>{resolve=ok;reject=no});
  function decode(s){
    const b=atob(s);
    return Uint8Array.from(b,c=>c.charCodeAt(0));
  }
  function reset(){
    for(const n of nodes){
      n.onended=null;
      try{n.stop();n.disconnect()}catch{}
    }
    next=0;nodes.clear();clearTimeout(quiet);
    if(playing)activity(false);
    playing=false;
  }
  function close(){
    if(closed)return;
    closed=true;clearTimeout(timer);clearTimeout(retry);
    reject(Error('conversion unavailable'));
    reset();bus.disconnect();
    if(socket){
      socket.onclose=socket.onmessage=socket.onopen=null;
      try{socket.close()}catch{}
    }
    socket=null;
  }
  function lost(){
    if(closed)return;
    const notify=authorized;
    close();if(notify)fail();
  }
  function schedule(pcm){
    if(closed||typeof pcm!=='string'||pcm.length!==5120)return lost();
    if(ctx.state!=='running'){reset();blocked();return}
    const raw=decode(pcm);
    if(raw.length!==3840)return lost();
    const buf=ctx.createBuffer(1,1920,48000);
    const data=buf.getChannelData(0),src=new DataView(raw.buffer);
    let energy=0;
    for(let i=0;i<1920;i++){
      const v=src.getInt16(2*i,true)/32768;
      data[i]=v;energy+=v*v;
    }
    // Schedule adjacent buffers on the AudioContext clock, never from UI timers.
    const t=ctx.currentTime;
    if(next>t+3||nodes.size>85)reset();
    if(next<t+.004)next=t+(next&&t-next<.025 ? .008 : initial);
    const start=next;next+=buf.duration;
    const node=ctx.createBufferSource();node.buffer=buf;node.connect(bus);nodes.add(node);
    node.onended=()=>{nodes.delete(node);node.disconnect()};
    node.start(start);
    if(energy/1920>.000006){
      if(!playing){playing=true;activity(true)}
      clearTimeout(quiet);
      quiet=setTimeout(()=>{playing=false;if(!closed)activity(false)},Math.max(0,(next-t)*1000)+240);
    }
  }
  async function receive(ws,raw){
    if(closed||ws!==socket)return;
    if(typeof raw!=='string'||raw.length>14000)throw Error('invalid size');
    const {n,packet}=JSON.parse(raw);
    if(!Number.isSafeInteger(n)||n<=last||!packet)throw Error('unexpected sequence');
    const bytes=await crypto.subtle.decrypt({name:'AES-GCM',iv:decode(packet.iv),
      additionalData:new TextEncoder().encode('vc:'+n)},key,decode(packet.box));
    if(closed||ws!==socket)return;
    last=n;
    const msg=JSON.parse(new TextDecoder().decode(bytes));
    if(!connected){
      if(msg.type!=='ready'||msg.hz!==48000)throw Error('not ready');
      connected=authorized=true;attempt=0;clearTimeout(timer);resolve();return;
    }
    if(msg.type==='pcm')schedule(msg.pcm);
    else if(msg.type==='subtitle'&&typeof msg.text==='string')subtitle(msg.text);
  }
  function connect(){
    if(closed)return;
    let ws;
    try{ws=socket=new WebSocket(url.href)}catch{return lost()}
    connected=false;
    timer=setTimeout(()=>{if(!closed&&ws===socket)lost()},7000);
    ws.onopen=()=>{if(!closed&&ws===socket)ws.send(control)};
    ws.onerror=()=>{};
    ws.onmessage=e=>{
      if(++queued>36)return lost();
      order=order.then(()=>receive(ws,e.data)).catch(lost).finally(()=>queued--);
    };
    ws.onclose=()=>{
      if(closed||ws!==socket)return;
      clearTimeout(timer);reset();
      if(!authorized||++attempt>3)return lost();
      retry=setTimeout(connect,attempt*300);
    };
  }
  connect();
  return {ready,bus,close};
};
