import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {readFileSync,mkdirSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {runInNewContext} from 'node:vm';
import {setImmediate as tick} from 'node:timers/promises';
import {createCalls} from '../../src/calls/live.mjs';
import {loadAvatar,localVersion} from '../../src/calls/avatar.mjs';
import {connectLive,liveSession,listenSession,expressionTriggers} from '../../src/calls/live-model.mjs';
import {liveConversation} from '../../src/calls/live-japanese.mjs';
import {packModel} from '../../scripts/install-avatar.mjs';

const script=name=>readFileSync(new URL('../../web/call/'+name,import.meta.url),'utf8');
const sdp='v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=fingerprint:sha-256 F1:02\r\na=ice-ufrag:ef65\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n';
const side=n=>'session.'+n+'_transcript.delta';
const input=side('input'),output=side('output');
const fragment=(type,id,delta,end=100)=>({type,event_id:id,delta,start_ms:end-100,end_ms:end});
const response=(type,id,expression='happy',gesture='nod',intensity='high')=>({
  type:'decision.event',source_event_id:id,source_event_type:type,trigger_id:'test',
  event:{type:'decision.completed',decision:{answers:Object.entries({expression,gesture,intensity})
    .map(([name,choice])=>({type:'choice',name,choice}))}}
});
function rig(t){
  const path=mkdtempSync(join(tmpdir(),'astra-face-'));
  t.after(()=>rmSync(path,{force:true,recursive:true}));
  return path;
}
test('a missing, truncated, or unrecognized avatar cannot supply page code',t=>{
  const root=rig(t),dir=join(root,'avatar',localVersion);
  assert.equal(loadAvatar(root),null);
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,'decisions.enabled'),'on');
  writeFileSync(join(dir,'runtime.js'),'unknown script');
  assert.equal(loadAvatar(root),null);
  writeFileSync(join(dir,'runtime.js'),Buffer.alloc(166424));
  assert.equal(loadAvatar(root),null);
});
test('packer uses only referenced PNGs, retains their order and refuses external paths',t=>{
  const root=rig(t);
  mkdirSync(join(root,'parts'));
  const png=Buffer.from([137,80,78,71,13,10,26,10]);
  const file=(name,value)=>writeFileSync(join(root,name),JSON.stringify(value));
  file('pack.json',{id:'astra',render:{lashBend:true}});
  const parts=(...refs)=>file('rig.json',{schema:2,parts:refs.map(src=>({src}))});
  for(const name of ['../x.png','parts/../x.png','https://example.org/model.png','parts/x.js']){
    parts(name);assert.throws(()=>packModel(root),/PNG/);
  }
  for(const item of ['a','b','private'])writeFileSync(join(root,'parts',item+'.png'),png);
  parts('parts/b.png','parts/a.png','parts/b.png');
  const bytes=packModel(root),end=bytes.readUInt32LE(0)+4;
  assert.deepEqual(Object.keys(JSON.parse(bytes.subarray(4,end)).sizes),['parts/b.png','parts/a.png']);
  assert.deepEqual(bytes.subarray(end),Buffer.concat([png,png]));
});
test('only the bound invitation can use a rig. Visibility and consent to paid reactions are independent',async t=>{
  for(const [installed,requested,avatarMode,expectedMode] of [
    [null,true,'full',null],[false,true,'full','full'],[true,false,'reduced','reduced'],
    [true,'true','full','full'],[true,true,'full','full'],[true,false,undefined,null],
    [true,false,'add arbitrary instructions',null],[true,false,{mode:'full'},null]
  ]){
    const allowed=installed===true&&requested===true;
    const art=Buffer.from([1,2,3,4]);
    let issued=0;
    const calls=createCalls({desktopPort:0,artwork:()=>null,available:()=>false,converterAvailable:()=>false,
      avatar:()=>installed===null?null:{decisions:installed,code:Buffer.from('/* fixture */'),model:art},
      readContext:()=>({}),provider:async opts=>{
        issued++;assert.equal(opts.reactions,allowed);
        assert.equal(opts.avatarMode,expectedMode);
        assert.equal(opts.remember,false);
        return {sdp:'answer',reactions:opts.reactions,close(){}};
      }});
    t.after(()=>calls.stop());
    const {origin,hash}=new URL(await calls.invite({desktop:true})),token=hash.slice(1);
    const post=(path,body,from=origin)=>fetch(origin+'/api/'+path,{method:'POST',headers:{Origin:from,'Content-Type':'application/json'},body:JSON.stringify(body)});
    const check=await (await post('check',{token})).json();
    assert.deepEqual(check.avatar,installed===null?undefined:{decisions:installed});
    assert.equal((await fetch(origin+'/api/avatar')).status,404);
    assert.equal((await fetch(origin+'/avatar/silver-v1/model.bin')).status,404);
    assert.equal((await post('avatar',{token},'https://example.org')).status,403);
    assert.equal((await post('avatar',{token:'bad'})).status,410);
    const model=await post('avatar',{token});
    assert.equal(model.status,installed===null?404:200);
    if(model.ok){
      assert.match(model.headers.get('cache-control'),/no-store/);
      assert.deepEqual(Buffer.from(await model.arrayBuffer()),art);
    }
    assert.equal(issued,0);
    const session=await post('session',{token,mode:'native',avatarMode,reactions:requested,sdp,control:randomBytes(24).toString('hex')});
    assert.equal(session.status,201);assert.equal((await session.json()).reactions,allowed||undefined);
    assert.equal((await post('avatar',{token})).status,410);
    assert.equal(issued,1);calls.stop();
  }
});

async function connect(reactions,hybrid,statuses,avatarMode){
  const sent=[],context={nativeVoice:'harema'};
  let closed;
  class Socket extends EventEmitter{
    constructor(){super();this.readyState=1;queueMicrotask(()=>this.emit('open'));}
    send(bytes){
      if(JSON.parse(bytes).type==='session.close')this.emit('message',Buffer.from('{"type":"session.closed"}'));
    }
    close(){this.emit('close');}
  }
  const config={reactions,hybrid,avatarMode,context,key:'offline',sdp,signal:new AbortController().signal,Socket,
    onClosed:r=>{closed=r;},fetcher:async(_,opts)=>{
      sent.push(JSON.parse(opts.body));
      const status=statuses.shift();
      if(!status)throw Error('connection lost');
      return {status,ok:status===201,json:async()=>({session:{id:'fixture'},transport:{sdp:'answer'}})};
    }};
  try{
    const result=await connectLive(config);
    result.close();
    assert.deepEqual(closed,{graceful:true,turns:[]});
    return {sent,enabled:result.reactions};
  }catch(error){return {sent,error};}
}
test('only a visible avatar adds a single call-local developer cue, preserving voices, history and language',()=>{
  const ctx={time:'20:15',nativeVoice:'harema',notes:[{text:'喜欢观星'}],turns:[{user:'晚上好',assistant:'来啦。'}]};
  for(const kind of [null,'vc','live-zh','live-ja']){
    const base=liveSession(ctx,kind);
    const full=liveSession(ctx,kind,{avatarMode:'full'});
    const reduced=liveSession(ctx,kind,{avatarMode:'reduced'});
    for(const session of [full,reduced]){
      assert.deepEqual({...session,input:base.input},base);
      assert.deepEqual(session.input.slice(0,-1),base.input.slice(0,-1));
      const last=session.input.at(-1),text=last.content[0].text;
      assert.equal(last.role,'developer');
      assert.equal(text.split('Live2D').length,2);
      assert.match(text,/微笑.*脸红.*鼓脸/);
      assert.match(text,/不能指定或确认/);
      assert.doesNotMatch(text,/Decisions|decision\.event|gesture|session\./);
      const original=base.input.at(-1).content[0].text;
      assert.ok(kind?.startsWith('live-')?text.endsWith(original):text.startsWith(original));
    }
    assert.match(full.input.at(-1).content[0].text,/点头.*摇头.*歪头.*移开视线.*凑近/);
    assert.doesNotMatch(reduced.input.at(-1).content[0].text,/点头|摇头|歪头|移开视线|凑近/);
    assert.deepEqual(liveSession({...ctx,avatarMode:'full'},kind),base);
    assert.deepEqual(liveSession(ctx,kind,{avatarMode:'invalid'}),base);
  }
  assert.deepEqual(liveSession(ctx,'vc',{avatarMode:'full'}),liveSession(ctx,null,{avatarMode:'full'}));
});
test('avatar context reaches speaking Live sessions even with local reactions or a rejected trigger',async()=>{
  for(const kind of [null,'live-zh','live-ja','deep']){
    const hybrid=kind?{kind}:null;
    for(const statuses of [[201],[403,201]]){
      const paid=statuses.length>1;
      const {sent,enabled}=await connect(paid,hybrid,statuses,'full');
      assert.equal(enabled,false);
      const expected=kind==='deep'?listenSession():liveSession({nativeVoice:'harema'},kind,{avatarMode:'full'});
      assert.deepEqual(sent.at(-1).session,expected);
      if(kind!=='deep')assert.match(expected.input.at(-1).content[0].text,/Live2D/);
      if(paid)assert.deepEqual(sent[0].session,{...expected,triggers:expressionTriggers(kind==='deep')});
    }
  }
});
test('expressions add only bounded transcript triggers. Persona, delegation and voice stay the same',async()=>{
  const triggers=expressionTriggers();
  assert.deepEqual(triggers.map(t=>t.event_type),[input,output]);
  for(const trigger of triggers){
    assert.deepEqual(Object.keys(trigger),['type','event_type','decisions']);
    assert.equal(trigger.type,'decisions');
    assert.deepEqual(trigger.decisions.questions.map(q=>q.name),['expression','intensity','gesture']);
    assert.ok(trigger.decisions.questions.every(q=>q.type==='choice'&&q.choices.every(c=>typeof c.value==='string')));
  }
  for(const kind of [null,'live-ja','live-zh','deep']){
    const config=kind==='deep'?listenSession():liveSession({nativeVoice:'harema'},kind);
    const {sent,enabled}=await connect(true,kind?{kind}:null,[201]);
    assert.equal(enabled,true);
    assert.deepEqual(sent,[{session:{...config,triggers:kind==='deep'?[triggers[0]]:triggers},transport:{type:'webrtc',sdp}}]);
  }
  const off=await connect(false,null,[201]);
  assert.equal(off.enabled,false);assert.ok(!('triggers' in off.sent[0].session));
});
test('optional trigger rejection falls back once. Never retry a timeout, throttled or ambiguous session',async()=>{
  for(const status of [400,403,422]){
    const {enabled,sent}=await connect(true,null,[status,201]);
    assert.equal(enabled,false);assert.equal(sent.length,2);
    assert.equal(sent[0].session.triggers.length,2);
    delete sent[0].session.triggers;assert.deepEqual(sent[1],sent[0]);
  }
  for(const status of [0,401,429,500,504]){
    const {sent,error}=await connect(true,null,[status,201]);
    assert.equal(sent.length,1);assert.ok(error);
  }
  assert.equal((await connect(false,null,[400,201])).sent.length,1);
  assert.equal((await connect(true,null,[400,400,201])).sent.length,2);
});

function face(live=true){
  const window={};
  let t=0;
  runInNewContext(script('live-reactions.js'),{window});
  const r=window.AstraReactions({now:()=>t});
  r.enable(live);
  return {...r,advance:n=>{t+=n;},state:()=>r.sample().expression};
}
test('decisions match the transcript by direction and ID even when reordered or coalesced',()=>{
  const r=face();
  r.event(fragment(input,'a','刚才'));
  r.event(fragment(input,'b','我说',200));
  r.event(response(output,'b','angry'));r.event(response(input,'missing','happy'));
  assert.equal(r.state(),'neutral');
  r.event(response(input,'b','shy','look_away'));
  assert.equal(r.state(),'shy');assert.equal(r.sample().gesture,'look_away');
  r.advance(770);
  r.event(response(input,'a','happy'));r.event(response(input,'b','smug'));
  assert.equal(r.state(),'shy');
  r.event(response(output,'c','amused','tilt'));
  assert.equal(r.state(),'shy');
  r.event(fragment(output,'c','原来如此'));
  assert.equal(r.state(),'amused');
  r.advance(4100);assert.equal(r.state(),'neutral');
  r.clear();
});
test('a stream of matching partials does not replay the same tilt every second',()=>{
  const r=face();
  for(let i=0;i<12;i++){
    r.event(fragment(input,'bit'+i,'呀',100*i));
    r.event(response(input,'bit'+i,'tender','tilt'));
    if(i===0||i===10)assert.equal(r.sample().gesture,'tilt');
    else if(i>2&&i<10)assert.equal(r.sample().gesture,'none');
    r.advance(500);
  }
});
test('invalid decisions, late results, instructions and replay cannot drive the face',()=>{
  const r=face();
  r.event(fragment(input,'a','这样啊'));
  for(const [expression,gesture,strength] of [['constructor','nod','low'],['shy','run','low'],['happy','nod','__proto__']]){
    r.event(response(input,'a',expression,gesture,strength));
  }
  r.event(response(output,'a','concerned'));
  r.event({type:'session.instructions.append',content:'smug'});
  r.event({type:'decision.event',source_event_id:'a',source_event_type:input,event:{type:'decision.failed'}});
  assert.equal(r.state(),'neutral');
  r.advance(2600);r.event(response(input,'a','happy'));
  assert.equal(r.state(),'neutral');
  r.event(fragment(output,'x','好。'));r.phase('listening');
  r.event(response(output,'x','smug'));assert.equal(r.state(),'neutral');
  r.advance(1300);assert.equal(r.sample().think,true);
});
test('a failed or disabled trigger still gets short-lived local expression, gaze and playback cues',()=>{
  for(const live of [true,false]){
    const r=face(live);
    r.event(fragment(input,'z1','你好可'));r.advance(530);
    r.event(fragment(input,'z2','爱啊',200));
    assert.equal(r.state(),'shy');assert.equal(r.sample().origin,'local');
    r.advance(600);assert.ok(r.sample().listen);
    if(!live)r.event(response(input,'z2','concerned'));
    assert.equal(r.state(),'shy');
    r.advance(4000);assert.equal(r.state(),'neutral');
    r.phase('thinking');assert.equal(r.sample().think,true);
    r.start({tone:'tease',zh:'轮到我了。'});
    assert.equal(r.state(),'smug');assert.ok(r.sample().talking);
    r.phase('stop');r.advance(300);
    assert.equal(r.sample().talking,false);
    r.event(fragment(output,'unused','我赢了。',400),'deep');
    r.start({zh:'晚安啦。'});assert.equal(r.state(),'tender');
  }
});
test('local voice does not anticipate a later smile or display cancelled audio',()=>{
  const r=face();
  r.event(fragment(output,'first','先这样。'),'tts');
  r.event(fragment(output,'next','哈哈。',200),'tts');
  r.event(response(output,'next','amused','tilt'));
  r.event(response(output,'first','concerned','lean'));
  assert.equal(r.state(),'neutral');
  r.advance(1800);r.start({cues:['first'],zh:'先这样。'});
  assert.equal(r.state(),'concerned');
  r.advance(1000);r.phase('stop');
  r.start({cues:['next'],zh:'哈哈。'});
  assert.equal(r.state(),'amused');assert.equal(r.sample().origin,'live');
  r.phase('listening');assert.equal(r.state(),'neutral');
  r.advance(1500);r.event(fragment(output,'late','下一句。'),'tts');
  r.start({cues:['late'],zh:'下一句。'});assert.equal(r.state(),'neutral');
  r.event(response(output,'late','smug'));assert.equal(r.state(),'smug');
});
test('the two real-time TTS queues preserve IDs across sentence splits, without putting cues in memory',async t=>{
  for(const [language,reactions] of [['zh',true],['ja',true],['zh',false]]){
    const ac=new AbortController();
    t.after(()=>ac.abort());
    const voice={close(){},speak:async()=>({duration:1200,sound:'AA==',fmt:'wav'})};
    const pipe=liveConversation({voice,language,reactions,signal:ac.signal,captionGrace:0,
      translate:async()=>({out:'可以啦。',ja:'わかった。'})});
    pipe.start();
    pipe.output(fragment(output,'one',language==='ja'?'いい':'嗯'));
    pipe.output(fragment(output,'both',language==='ja'?'よ。おやすみ。':'好。晚安。',200));
    for(const ids of [['one','both'],['both']]){
      await tick();
      const {value}=await pipe.poll(0);
      assert.equal(value.type,'speak');
      assert.deepEqual(value.cues,reactions?ids:undefined);
      pipe.control({action:'began',id:value.id});
      pipe.control({action:'played',id:value.id});
    }
    assert.deepEqual(pipe.resume(),[]);pipe.stop();
  }
});
test('the optional scripts cannot open devices, store a transcript, or run arbitrary actions',()=>{
  for(const name of ['live-avatar.js','live-reactions.js']){
    assert.doesNotMatch(script(name),/getUserMedia|getDisplayMedia|localStorage|sessionStorage|indexedDB|sendBeacon|\.innerHTML|eval\(|new Function|fetch\(|WebSocket|XMLHttpRequest/);
  }
});
