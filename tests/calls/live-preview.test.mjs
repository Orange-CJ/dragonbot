import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

function fixture(surface,marked=true){
  const ui={},node=()=>Object.assign(new EventTarget(),{
    hidden:true,setAttribute(key,value){this[key]=value;},removeAttribute(key){delete this[key];},
    toggleAttribute(key,v){if(v)this[key]='';else delete this[key];}
  });
  const el=id=>ui[id]??=node();
  const window={},location={origin:'http://127.0.0.1:5200'};
  let config,drawn=0,handle=null;
  const navigator={mediaDevices:marked?{setCaptureHandleConfig(c){config=c;}}:{}};
  const document=Object.assign(node(),{getElementById:el,visibilityState:'visible'});
  const video=Object.assign(el('preview'),{readyState:2,videoWidth:1920,videoHeight:1080});
  const still=el('previewStill'),button=el('screenPreview'),box=el('viewfinder');
  still.getContext=()=>({drawImage(source){assert.equal(source,video);drawn++;}});
  const track=Object.assign(node(),{muted:false,readyState:'live',
    getSettings:()=>({displaySurface:surface}),getCaptureHandle:()=>handle});
  const script=readFileSync(new URL('../../web/call/live-preview.js',import.meta.url),'utf8');
  assert.doesNotMatch(script,/getDisplayMedia|getUserMedia|sendBeacon|localStorage|indexedDB|\.srcObject\s*=|\.pause\(|\.stop\(|fetch\(|toDataURL/);
  runInNewContext(script,{window,location,navigator,document});
  const preview=window.AstraSharePreview();
  preview.use(track);
  return {track,document,video,still,button,preview,config,get frames(){return drawn;},
    get folded(){return 'data-folded' in box;},self(){
      handle={handle:config.handle};track.dispatchEvent(new Event('capturehandlechange'));
    }};
}
test('a monitor, window or unverified tab cannot reflect the live preview back into the track',()=>{
  for(const type of ['monitor','window',undefined,'browser']){
    const f=fixture(type,type!=='browser');
    assert(f.folded&&f.still.hidden);
    assert.equal(f.frames,0);
    f.button.onclick();
    assert(!f.folded&&!f.still.hidden);
    assert.equal(f.video['aria-hidden'],'true');
    assert.equal(f.frames,1);
    assert.deepEqual([f.still.width,f.still.height],[1280,720]);
    f.preview.update();assert.equal(f.frames,1);
    f.button.onclick();assert(f.folded&&f.still.hidden);
    assert.equal(f.still.width,1);
    f.button.onclick();
    f.document.visibilityState='hidden';f.document.dispatchEvent(new Event('visibilitychange'));
    assert(f.folded&&f.still.hidden);assert.equal(f.still.height,1);
    f.document.visibilityState='visible';f.button.onclick();
    f.track.muted=true;f.preview.update();
    assert(f.folded&&f.still.hidden&&f.button.disabled);
    f.preview.clear();assert(f.button.hidden&&f.still.hidden);
    assert.equal(f.video['aria-hidden'],undefined);
  }
});
test('a separate tab can play live, switching to the call collapses it and switching to camera clears the still',()=>{
  const f=fixture('browser');
  assert.equal(f.config.exposeOrigin,false);
  assert.deepEqual([...f.config.permittedOrigins],['http://127.0.0.1:5200']);
  assert(!f.folded&&f.still.hidden);
  assert.equal(f.video['aria-hidden'],'false');
  f.button.onclick();assert(f.folded);
  f.button.onclick();assert(!f.folded);
  assert.equal(f.frames,0);
  f.self();assert(f.folded);
  f.button.onclick();assert.equal(f.frames,1);
  assert.equal(f.video['aria-hidden'],'true');
  f.preview.use(null);assert(f.button.hidden&&f.still.hidden);
  assert.equal(f.still.width,1);
  f.self();assert(f.button.hidden);
});
