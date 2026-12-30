import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source=readFileSync(new URL('../../web/call/live-timing.js',import.meta.url),'utf8');
function setup(local){
  let t=0,timer,tick,csv;
  const controls=new Map(),node=()=>({children:[],append(child){this.children.push(child);},
    prepend(child){this.children.unshift(child);},setAttribute(){},click(){}});
  function get(id){
    if(!controls.has(id))controls.set(id,node());
    return controls.get(id);
  }
  const mic={},speaker={srcObject:{}};
  const env={window:{AstraLevel:(_,s)=>({audible:()=>s?.on,close(){}})},
    document:{getElementById:get,createElement:node},Blob,
    URL:{createObjectURL(blob){csv=blob;return 'blob:local';}},performance:{now:()=>t},
    setTimeout(fn,ms){timer={fn,at:t+ms};return 1;},clearTimeout(){timer=null;},
    setInterval(fn){tick=fn;return 2;},clearInterval(){tick=null;}};
  runInNewContext(source,env);
  const timing=env.window.AstraTiming;
  assert(!timing.enabled);
  const audio={currentTime:1,state:'running'};
  timing.begin(audio,local,mic,speaker);
  return {timing,rows:get('timingList').children,mic,speaker,audio,get,
    csv(){get('timingSave').onclick();return csv.text();},
    at(time){t=time;tick?.();if(timer?.at<=time){const fn=timer.fn;timer=null;fn();}}};
}
const buffer=(quiet=0)=>({sampleRate:24000,getChannelData(){
  return new Float32Array(2400).fill(.16,quiet*24);
}});
const clip={type:'pcm',end:800,zh:'不该导出',timing:{seq:2,asrMs:115,modelMs:240,viewMs:390,ttsMs:230,hostMs:1020}};

test('only the matched first audible buffer counts, with no repeated chunks or cross-clock timestamps',async()=>{
  const {timing,at,rows,csv,get}=setup(true);
  timing.boundary(1,600,900);timing.boundary(2,600,1400);
  at(2510);timing.arrived(2);
  at(2660);timing.arrived(2);
  for(const m of [{end:-1},{...clip,topic:'aside'},{type:'pcm',id:'stale'}])timing.scheduled(m,1,buffer());
  timing.scheduled(clip,1,buffer(100));assert.equal(rows.length,0);
  timing.scheduled(clip,1.1,buffer(20));timing.scheduled(clip,1.2,buffer());
  at(2779);assert.equal(rows.length,0);
  at(2781);assert.equal(rows.length,1);
  timing.finish();assert(!timing.enabled);assert.equal(get('timingReport').hidden,false);
  const text=await csv();
  assert.match(text,/1,2780,1980,600,115,390,240,45,230,,90,270/);
  assert.doesNotMatch(text,/不该导出|topic|seq|stale/);
});
test('a skipped clip with a silent lead-in is omitted, including on hangup',()=>{
  const {timing,at,rows}=setup(true);
  for(let seq=1;seq<=2;seq++){
    timing.boundary(seq,600,1300*seq);
    at(1300*seq+1200);timing.arrived(seq);
    timing.scheduled({...clip,timing:{...clip.timing,seq}},1,buffer(65));
    if(seq===1)timing.cancel();else timing.finish();
  }
  at(5000);assert.equal(rows.length,0);
});
test('Live estimates a reply once, suppresses greeting and topic, and releases meters at hangup',async()=>{
  const {timing,at,rows,mic,speaker,csv}=setup(false);
  const output=speaker.srcObject;
  output.on=true;at(50);output.on=false;at(100);
  const input=start=>{
    mic.on=true;at(start);at(start+32);timing.transcript();mic.on=false;at(start+64);
  };
  input(200);timing.aside();output.on=true;at(300);
  assert.equal(rows.length,0);output.on=false;at(350);
  input(400);at(600);at(800);output.on=true;at(932);at(964);output.on=false;at(1000);
  assert.equal(rows.length,1);timing.finish();assert.match(await csv(),/1,932,500/);
  input(1200);output.on=true;at(1400);assert.equal(rows.length,1);
});
