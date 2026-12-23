import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {createCalls} from '../../src/calls/live.mjs';
const file=name=>readFileSync(new URL('../../web/call/'+name,import.meta.url),'utf8');
const worklet=file('live-pcm.js');

function processor(){
  let PCM;const chunks=[];
  class Base{
    constructor(){this.port={postMessage:part=>chunks.push(part)};}
  }
  runInNewContext(worklet,{AudioWorkletProcessor:Base,registerProcessor(name,type){assert.equal(name,'astra-pcm');PCM=type;}});
  return {work:new PCM(),chunks};
}
test('phone invitations block display capture and recording uses only static local assets',async t=>{
  const calls=createCalls({key:'unused',available:()=>false,
    expose:async({port})=>({origin:'http://127.0.0.1:'+port,stop(){}})});
  t.after(()=>calls.stop());
  const {origin,hash}=new URL(await calls.invite());
  const res=await fetch(origin);
  assert.match(res.headers.get('permissions-policy'),/display-capture=\(\)/);
  const html=await res.text();
  assert.match(html,/id="record"[^>]*hidden/);
  assert.match(html,/id="recordModal" hidden/);
  assert.match(html,/id="filmStart"/);assert.match(html,/id="soundStart"/);
  assert.ok(html.indexOf('/record.js')<html.indexOf('/phone.js'));
  for(const [asset,filename] of [['/film.js','live-film.js'],['/record.js','live-record.js'],['/pcm.js','live-pcm.js']]){
    const resp=await fetch(origin+asset);
    assert.equal(resp.status,200);assert.match(resp.headers.get('content-type'),/javascript/);
    const code=await resp.text();assert.equal(code,file(filename));assert(!code.includes(hash.slice(1)));
    assert.doesNotMatch(code,/getUserMedia|getDisplayMedia|navigator\.sendBeacon|fetch\(|XMLHttpRequest|localStorage|indexedDB|\/api\//);
  }
  for(const path of ['/api/record','/recording.wav','/video.mp4','/live-record.test.mjs','/merge.cjs']){
    assert.equal((await fetch(origin+path)).status,404);
    assert.equal((await fetch(origin+path,{method:'POST',headers:{Origin:origin},body:'{}'})).status,403);
  }
  assert.equal(calls.phase,'ready');
});

test('recording tap is silent, clamps overdrive, flushes the final partial block only once',()=>{
  const {work,chunks}=processor();
  const input=Float32Array.from([0,.5,1.5,-1.8,-.35]);
  const sink=new Float32Array(input.length);
  assert.equal(work.process([[input]],[[sink]]),true);
  assert.ok(!sink.some(Boolean));assert.equal(chunks.length,0);
  work.port.onmessage();work.port.onmessage();
  assert.equal(chunks.length,2);assert.equal(chunks[1],null);
  assert.deepEqual([...chunks[0]],[0,16384,32767,-32767,-11468]);
  assert.equal(work.process([[input]],[[sink]]),false);
});

test('a missing or muted source preserves time and never duplicates voice buffers',()=>{
  const {work,chunks}=processor();
  for(let i=0;i<67;i++){
    const input=i===35?[]:[[new Float32Array(128).fill((i+1)/100)]];
    work.process(input,[[new Float32Array(128)]]);
  }
  work.port.onmessage();
  const a=chunks.filter(Boolean).flatMap(x=>[...x]);
  assert.equal(a.length,67*128);
  for(let i=0;i<67;i++)assert.equal(a[i*128],i===35?0:Math.round(Math.fround((i+1)/100)*32767));
});

test('film chooses the visible call state, respects CC, mirror and camera off, stops only its own track',()=>{
  let frame,closeCount=0,draws=[],text=[],mirrors=0;
  const noop=()=>{};
  const ctx=new Proxy({createLinearGradient:()=>({addColorStop:noop}),createRadialGradient:()=>({addColorStop:noop}),
    drawImage:im=>draws.push(im),fillText:s=>text.push(s),scale:(a,b)=>{if(a===-1&&b===1)mirrors++;},
    measureText:t=>({width:t.length*31})},{get:(x,p)=>x[p]??noop});
  const track={readyState:'live',stop(){closeCount++;}};
  const canvas=()=>({getContext:()=>ctx,captureStream:()=>({getVideoTracks:()=>[track]})});
  const global={window:{},document:{createElement:canvas},setInterval:fn=>(frame=fn,1),clearInterval:()=>{}};
  runInNewContext(file('live-film.js'),global);
  const avatar={naturalWidth:1180,naturalHeight:490,complete:true},preview={videoWidth:720,videoHeight:1280,readyState:2,dataset:{facing:'user'}};
  const live={sharing:false,level:.1,elapsed:10,clock:'00:10',caption:'',muted:false};
  const film=global.window.AstraCallFilm({avatar,preview,state:()=>live});
  film.start(()=>assert.fail('render failure'));
  assert.ok(draws.includes(avatar));assert.ok(!draws.includes(preview));
  live.sharing=true;live.caption='你　什么颜色？\nAstra　是蓝色的。';frame();
  assert.ok(draws.includes(preview));assert.ok(text.includes('是蓝色的。'));assert.equal(mirrors,1);
  preview.dataset.facing='environment';live.caption='';text=[];frame();
  assert.ok(!text.includes('是蓝色的。'));assert.equal(mirrors,1);
  // Desktop screen sharing alone never grants consent to record the screen.
  preview.dataset.facing='screen';draws=[];frame();
  assert.ok(draws.includes(avatar));assert.ok(!draws.includes(preview));
  live.sharing=false;live.muted=true;draws=[];frame();
  assert.ok(!draws.includes(preview));assert.ok(text.includes('麦克风已静音'));film.close();assert.equal(closeCount,1);
});
