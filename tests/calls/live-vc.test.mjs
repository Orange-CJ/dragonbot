import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter,once} from 'node:events';
import {randomBytes,webcrypto} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {setImmediate as tick,setTimeout as wait} from 'node:timers/promises';
import WebSocket from 'ws';
import {reflectedAudio,liveSubtitles} from '../../src/calls/live-vc.mjs';
import {connectLive,liveSession} from '../../src/calls/live-model.mjs';
import {callVoice} from '../../src/calls/voice-settings.mjs';
import {createCalls} from '../../src/calls/live.mjs';

const output=(start_ms,end_ms,value=11)=>({type:'session.output_audio.delta',start_ms,end_ms,
  delta:Buffer.alloc(Math.round((end_ms-start_ms)*48),value).toString('base64')});
const voice=callVoice({voiceChoice:'harema'});
const sentence=(delta,start_ms=70,end_ms=230)=>({delta,start_ms,end_ms});
test('native Harema leaves language open and local TTS retains its own language settings',()=>{
  const h=liveSession(voice);
  assert.equal(h.audio.output.voice,'harema');assert.equal(h.model,'gpt-live-1.2');
  assert.equal(h.store,false);assert.deepEqual({...h,audio:liveSession().audio},liveSession());
  assert.deepEqual(h,liveSession(voice,'vc'));
  for(const mode of ['live-ja','live-zh',true])assert.deepEqual(liveSession(voice,mode),liveSession({},mode));
  assert.equal(liveSession({}).audio.output.voice,'marin');
  assert.deepEqual(h.input,[]);
});
test('RVC shares the full native session, including stock or custom voice and memories, regardless of stale preferences',()=>{
  const context={notes:[{text:'喜欢星星'}],turns:[{user:'Bonsoir',assistant:'晚上好！'}],time:'18:30',digest:'以前画过星图'};
  const profiles=['silver','frost','sugar'].map(name=>({id:'voice_test_'+name,prompt:'unused design prompt'}));
  for(const voiceChoice of ['harema','marin','bailin','silver','frost','sugar']){
    const ctx={...context,...callVoice({voiceChoice},...profiles)};
    const native=liveSession(ctx);
    for(const legacy of [undefined,'ja','zh','en','bogus']){
      assert.deepEqual(liveSession({...ctx,rvcLanguage:legacy},'vc',legacy),native);
    }
    assert.doesNotMatch(native.instructions,/unused design prompt/);
    assert.match(JSON.stringify(native.input),/喜欢星星/);
  }
});
test('reflected output handles duplicate and partial replay, 10 ms alignment, gaps and final lookahead',()=>{
  const parts=[];
  const vc=reflectedAudio((b,reset,final)=>{parts.push({b,reset,final});return true});
  for(const ev of [null,{...output(0,40),type:'session.input_audio.delta'},{...output(0,20),delta:'AQ=='}])vc.audio(ev);
  assert(!parts.length);
  vc.audio(output(0,35,1));vc.audio(output(0,35,2));vc.audio(output(30,65,3));vc.audio(output(75,100,4));
  vc.drain();vc.drain();
  assert.deepEqual(Buffer.concat(parts.map(a=>a.b)),Buffer.concat([
    Buffer.alloc(35*48,1),Buffer.alloc(30*48,3),Buffer.alloc(10*48),Buffer.alloc(25*48,4),Buffer.alloc(100*48)
  ]));
  assert.equal(parts.filter(v=>v.reset).length,1);
  assert.equal(parts.filter(v=>v.final).length,1);
  assert.equal(parts.at(-1).final,true);
  assert(parts.every(v=>v.b.length<=1920&&v.b.length%480===0));
  vc.audio(output(20,100));vc.audio(output(5500,5590));vc.drain();vc.close();
  assert.equal(parts.filter(v=>v.reset).length,2);
  assert.equal(parts.filter(v=>v.final).length,2);
  assert.equal(parts.at(-1).final,true);
  const size=parts.length;vc.audio(output(6000,6100));vc.drain();assert.equal(parts.length,size);
});
test('renderer refusal or shutdown immediately stops subsequent writes',()=>{
  let n=0;
  const sink=reflectedAudio(()=>{n++;return false});
  sink.audio(output(0,200));sink.audio(output(200,400));sink.drain();sink.close();
  assert.equal(n,1);
});
test('switching at a partial frame preserves the Live timeline, with lookahead only for converted audio',()=>{
  const seen=[];
  const stream=reflectedAudio((bytes,reset,final,original)=>{
    seen.push({bytes,reset,final,original});return true;
  });
  stream.audio(output(0,55,1));
  stream.setOriginal(true);stream.setOriginal(true);
  stream.audio(output(15,55,0)); // stale replay must not cross the switch
  stream.audio(output(55,120,2));
  stream.setOriginal(false);
  stream.audio(output(120,160,3));stream.drain();stream.close();
  assert.deepEqual(seen.map(s=>s.original),[false,false,false,true,true,false,false,false]);
  assert.deepEqual(seen.map(s=>s.reset),[true,false,false,true,false,true,false,false]);
  assert.equal(seen.filter(s=>s.final).length,2);
  assert.deepEqual(Buffer.concat(seen.map(s=>s.bytes)),Buffer.concat([
    Buffer.alloc(40*48,1),Buffer.alloc(80*48),Buffer.alloc(15*48,1),Buffer.alloc(65*48,2),
    Buffer.alloc(40*48,3),Buffer.alloc(80*48)
  ]));
});
test('original frames are unmodified 24 kHz Live output, not microphone audio or a second padded stream',()=>{
  const seen=[];
  const stream=reflectedAudio((bytes,reset,final,original)=>{
    assert(original);seen.push(bytes);return true;
  },{original:true});
  stream.audio({...output(0,200,9),type:'session.input_audio.delta'});
  stream.audio(output(0,200,7));stream.audio(output(200,210,5));
  stream.audio(output(210,410,0));stream.drain();stream.close();
  assert.equal(seen.length,6);
  assert.deepEqual(Buffer.concat(seen),Buffer.concat([Buffer.alloc(200*48,7),Buffer.alloc(10*48,5),Buffer.alloc(30*48)]));
});
test('late subtitle translations never replace a more recent reply and a duplicate is translated once',async()=>{
  const sent=[],jobs=[],ctrl=new AbortController();
  const cc=liveSubtitles({send:m=>sent.push(m),signal:ctrl.signal,
    translate:(v,options)=>{assert.equal(options.signal,ctrl.signal);return new Promise(ok=>jobs.push({v,ok}))}});
  cc.output(sentence('雪だよ。'));cc.output(sentence('雪だよ。'));
  cc.input(sentence('我看到了。',235,310));cc.output(sentence('きれいだね。',400,800));
  await tick();
  assert.deepEqual(jobs.map(x=>x.v),['雪だよ。','きれいだね。']);
  jobs[1].ok({out:'真好看。'});await tick();
  assert.equal(sent.at(-1).text,'真好看。');
  jobs[0].ok({out:'下雪了。'});await tick();
  assert.equal(sent.at(-1).text,'真好看。');
  const len=sent.length;ctrl.abort();cc.output(sentence('おはよう。',1600,2400));cc.close();
  assert.equal(sent.length,len);
});
test('a single VC call shows Chinese directly and translates other languages without pinning a source',async()=>{
  const translations=[],shown=[];
  const cc=liveSubtitles({signal:new AbortController().signal,send:m=>shown.push(m.text),
    translate:async (text,opts)=>{translations.push([text,opts.vcSubtitle]);return {out:'译文。'}}});
  const lines=[
    ['雪停了。',false],['It snowed.',true],['在试 GPT-Live 1.2 和 RVC。',false],
    ['雪だよ。',true],['今日は晴れです。',true],['回家吧！',false],['안녕！',true],
    ['晚安，see you tomorrow!',true],['晚安。',false],['Good morning，早啊！',true],
    ['用 python 处理 wav。',false],['看到了吗？',false]
  ];
  for(const [i,[line,foreign]] of lines.entries()){
    cc.output(sentence(line,i*3000,i*3000+200));
    assert.equal(shown.at(-1),line);
    await tick();
    assert.equal(shown.at(-1),foreign?'译文。':line);
  }
  cc.close();
  assert.deepEqual(translations,lines.filter(([,foreign])=>foreign));
});
test('VC captions keep streamed decimal numbers together in foreign speech',async()=>{
  const lines=[];
  const cc=liveSubtitles({signal:new AbortController().signal,send(){},settle:10,
    translate:async text=>{lines.push(text);return {out:'圆周率约为 3.14。'}}});
  cc.output(sentence('Pi is about 3.'));
  cc.output(sentence('14.',240,400));
  await wait(25);cc.close();
  assert.deepEqual(lines,['Pi is about 3.14.']);
});
test('sideband only gives the converter assistant audio. The caller, the model and the ledger stay separate',async()=>{
  let socket,body,closed;
  const seen=[];
  class Fake extends EventEmitter{
    readyState=1;
    constructor(){super();socket=this;queueMicrotask(()=>this.emit('open'))}
    send(text){if(JSON.parse(text).type==='session.close')queueMicrotask(()=>this.msg({type:'session.closed'}))}
    msg(event){this.emit('message',Buffer.from(JSON.stringify(event)))}
    close(){this.readyState=3}
  }
  const context={nativeVoice:'bailin',time:'21:42',notes:[{text:'喜欢看海'}]};
  const client=await connectLive({key:'fixture',sdp:'offer',context,Socket:Fake,
    signal:new AbortController().signal,onClosed:v=>{closed=v},
    conversion:{language:'en',audio:e=>seen.push(e.type),input:e=>seen.push(e.type),output:e=>seen.push(e.type)},
    fetcher:async(_,opts)=>{body=JSON.parse(opts.body);return Response.json({session:{id:'local'},transport:{sdp:'answer'}})}});
  assert.equal(body.session.audio.output.voice,'bailin');assert.equal(client.sdp,'answer');
  assert.deepEqual(body.session,liveSession(context));
  for(const type of ['session.input_audio.delta','session.input_transcript.delta','session.output_transcript.delta','session.output_audio.delta']){
    socket.msg({...sentence('そうだね。'),type});
  }
  assert.deepEqual(seen,['session.input_transcript.delta','session.output_transcript.delta','session.output_audio.delta']);
  client.close();await tick();
  assert.deepEqual(closed,{graceful:true,turns:[]});assert.equal(socket.readyState,3);
});

test('continuous sideband silence costs no frames and does not trim quiet speech',()=>{
  const feed=[];
  const vc=reflectedAudio((b,reset)=>{feed.push([b,reset]);return true});
  vc.audio(output(0,200,0));vc.audio(output(200,400,0));assert(!feed.length);
  const data=Buffer.alloc(9600);data[0]=1;data[9598]=1;
  vc.audio({...output(400,600),delta:data.toString('base64')});
  vc.audio(output(600,800,0));vc.audio(output(800,1000,0));
  assert.equal(feed.length,7);
  assert.deepEqual(Buffer.concat(feed.map(([b])=>b)),Buffer.concat([data,Buffer.alloc(3840)]));
  vc.audio(output(1000,1200,1));vc.audio(output(1400,1600,1));vc.drain();
  assert.equal(feed.filter(([,v])=>v).length,2);
  vc.close();
});
test('partial Japanese phrases are translated together and a fresh turn retires unfinished text',async()=>{
  const order=[],ctrl=new AbortController();
  const captions=liveSubtitles({send(){},signal:ctrl.signal,
    translate:async (text,opt)=>{assert.equal(opt.vcSubtitle,true);order.push(text);return {out:'译文'}}});
  captions.output(sentence('じゃあ、「',15200,15400));
  captions.output(sentence('シロップ」はどう？',16400,17000));
  captions.output(sentence('おやすみ、',23000,23600));
  captions.input(sentence('跟我说声晚安吧',23800,24800));
  captions.output(sentence('おやすみ。',24600,25400));
  await tick();
  assert.deepEqual(order,['じゃあ、「シロップ」はどう？','おやすみ。']);
  captions.close();
});
const sdp='v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=fingerprint:sha-256 F1:02\r\na=ice-ufrag:uFrG\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n';
async function fixture(t,enabled=true,conversionSettings,callTuning,voiceAt=()=>voice){
  const history=[],ctrl=randomBytes(24).toString('hex'),state={history,frames:[]};
  const calls=createCalls({key:'test',desktopPort:0,readContext:voiceAt,previewVoice:()=>voiceAt().nativeVoice,
    prewarm:true,conversionSettings,callTuning,
    available:()=>true,converterAvailable:()=>enabled,callDefaults:()=>({callMode:'deep'}),
    speech:({language})=>{history.push('open '+language);return {ready:Promise.resolve(),close(){history.push('close '+language)}}},
    converter:({selection})=>{
      state.selection=selection;
      history.push('open vc');
      return {ready:Promise.resolve({accelerated:true}),listen(fn,lost){state.publish=fn;state.fail=lost},
        feed(bytes,reset,final,original){state.frames.push({bytes,reset,final,original});return true},close(){history.push('close vc')}};
    },provider:async conf=>{state.conf=conf;return {sdp:'answer',close(){}}},
    makeConversation:()=>assert.fail('no TTS turn in VC'),translate:async()=>({out:'小白猫'})});
  t.after(()=>calls.stop());
  const {origin,hash}=new URL(await calls.invite({desktop:true}));
  const post=async(name,body={})=>{
    const res=await fetch(origin+'/api/'+name,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
      body:JSON.stringify({token:hash.slice(1),...body})});
    return {status:res.status,body:await res.json()};
  };
  const pair=await webcrypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},false,['deriveKey']);
  const pub=Buffer.from(await webcrypto.subtle.exportKey('raw',pair.publicKey)).toString('base64');
  const connect=body=>post('session',{control:ctrl,sdp,mode:'vc',pub,...body});
  const warm=async(language='vc',revision=1)=>post('warm',{language,revision});
  const ws=(site=origin)=>new WebSocket(origin.replace(/^http/,'ws')+'/vc',{origin:site,handshakeTimeout:1200});
  return {connect,warm,state,pair,ws,ctrl,calls,post,origin};
}
test('VC pins the private desktop profile at creation and ignores any overrides from a call page',async t=>{
  const settings={weights:'personal.pth',index:'personal.index',rate:41,pitch:2};
  const original={...settings};
  const tuning={rvcLanguage:'zh'};
  let chosen='bailin';
  const {post,connect,state}=await fixture(t,true,()=>settings,()=>tuning,()=>callVoice({voiceChoice:chosen}));
  tuning.rvcLanguage='ja';
  Object.assign(settings,{weights:'later.pth',rate:5});
  const malicious={rvcModel:'other',rvcIndexRate:100,rvcPitch:12,selection:{weights:'browser.pth'},
    nativeVoice:'marin',rvcLanguage:'en',conversionLanguage:{id:'en',name:'injected instructions'}};
  const check=await post('check',malicious);
  assert(check.body.conversion);
  assert.equal(check.body.conversionLanguage,undefined);
  assert.equal(check.body.conversionVoice,'Bailin');
  chosen='harema'; // native voice may change between preview and pickup
  const first=await post('warm',{language:'vc',revision:2,...malicious});
  assert.equal(first.status,200);await tick();
  const result=await connect(malicious);
  assert.equal(result.status,201);
  assert.deepEqual(state.selection,original);
  assert.equal(result.body.conversionLanguage,undefined);
  assert.equal(result.body.conversionVoice,'Harema');
  assert.equal(state.conf.context.nativeVoice,'harema');
  assert.equal(state.conf.conversion.language,undefined);
  assert.doesNotMatch(JSON.stringify([check.body,first.body,result.body,state.conf.context]),/personal\.|\.pth|\.index|rvcModel|rvcIndexRate|rvcPitch/);
});
test('pre-call original selection retains the VC session and resets to conversion on the next invitation',async t=>{
  for(const [choice,expected] of [[true,true],[undefined,false],['true',false],[false,false]]){
    const {warm,connect,state,calls}=await fixture(t);
    await warm();await tick();
    const {body,status}=await connect({vcOriginal:choice,mode:'vc'});
    assert.equal(status,201);assert.equal(body.conversion,true);
    assert.equal(body.conversionVoice,'Harema');assert.equal(state.conf.conversion.language,undefined);
    state.conf.conversion.audio(output(0,200));
    assert.equal(state.frames.length,5);
    assert(state.frames.every(f=>f.original===expected));
    assert.deepEqual(state.history,['open ja','close ja','open vc']);
    calls.stop();
  }
});
test('converter support is optional. The normal desktop route is still available without it',async t=>{
  const {connect,warm,state,post}=await fixture(t,false);
  assert.equal((await post('check')).body.conversion,undefined);
  assert.equal((await post('check')).body.conversionLanguage,undefined);
  assert.equal((await warm()).status,503);
  assert.equal((await connect()).status,409);
  assert.deepEqual(state.history,['open ja']);
  assert.equal((await connect({mode:'native'})).status,201);
  assert(!state.conf.hybrid&&!state.conf.conversion);
});
test('stale preparations do not switch the model; native never uses the converter',async t=>{
  const {connect,warm,state,post}=await fixture(t);
  assert.equal((await post('check')).body.conversion,true);
  assert.equal((await warm('vc-zh')).status,400);
  assert.equal((await connect()).status,409);
  await warm();assert.equal((await warm()).body.ready,true);
  assert.equal((await warm('ja',0)).status,409);
  assert.equal((await connect({pub:undefined})).status,409);
  await warm('ja',2);assert.equal((await warm('vc',1)).status,409);
  assert.equal((await connect()).status,409);
  assert.equal((await connect({mode:'native'})).status,201);
  assert.deepEqual(state.history,['open ja','close ja','open vc','close vc','open ja','close ja']);
  assert(!state.conf.hybrid&&!state.conf.conversion);
});
async function playbackKey(pair,body){
  const subtle=webcrypto.subtle;
  const server=await subtle.importKey('raw',Buffer.from(body.pub,'base64'),{name:'ECDH',namedCurve:'P-256'},false,[]);
  return subtle.deriveKey({name:'ECDH',public:server},pair.privateKey,{name:'AES-GCM',length:256},false,['decrypt']);
}
test('web player switches sample rates on one recording bus and a continuous clock', {timeout:5000},async t=>{
  const {connect,warm,state,pair,ctrl,origin}=await fixture(t);
  await warm();await tick();
  const {body}=await connect({vcOriginal:true});
  const key=await playbackKey(pair,body);
  const window={},events=new EventEmitter(),frames=[],selections=[];
  class BrowserSocket extends WebSocket{constructor(url){super(url,{origin})}}
  const bus={connect(){},disconnect(){},gain:{cancelScheduledValues(){},setValueAtTime(){},linearRampToValueAtTime(){}}};
  const ctx={currentTime:0,state:'running',createGain:()=>bus,
    createBuffer(channels,n,hz){return {hz,duration:n/hz,getChannelData:()=>new Float32Array(n)}},
    createBufferSource(){return {connect(dest){this.dest=dest},disconnect(){},stop(){},
      start(at){frames.push([this.dest,this.buffer.hz,at]);events.emit('frame')}}}};
  runInNewContext(readFileSync(new URL('../../web/call/live-vc-client.js',import.meta.url),'utf8'),{
    window,location:new URL(origin),URL,crypto:webcrypto,WebSocket:BrowserSocket,
    setTimeout,clearTimeout,atob,TextEncoder,TextDecoder});
  const stream=window.AstraVoiceStream({ctx,key,control:ctrl,desktop:true,activity(){},
    onSource:(dry,busy)=>{if(!busy){selections.push(dry);events.emit('source')}},
    fail:()=>assert.fail('unexpected disconnect')});
  t.after(()=>stream.close());
  await stream.ready;
  for(const dry of [true,false,true]){
    if(frames.length){
      const ack=once(events,'source');stream.select(dry);await ack;
    }
    const played=once(events,'frame');
    state.publish(Buffer.alloc(dry?1920:3840,1).toString('base64'),dry);await played;
  }
  stream.close();
  assert.deepEqual(selections,[true,false,true]);
  assert.deepEqual(frames.map(([dest,hz,at])=>[dest===stream.bus,hz,Math.round(at*1000)]),
    [[true,24000,150],[true,48000,190],[true,24000,230]]);
});
test('encrypted voice requires the redeemed call ticket and correct origin, reconnects, stops on worker failure', {timeout:5000},async t=>{
  const {connect,warm,state,pair,ws,ctrl,calls,post}=await fixture(t);
  await warm();await tick();
  const {status,body}=await connect();
  assert.equal(status,201);assert.equal(body.conversion,true);assert.equal(body.realtime,true);
  assert.equal(body.conversionLanguage,undefined);
  assert(!state.conf.hybrid&&state.conf.conversion);assert.equal((await connect()).status,410);
  assert.equal((await post('next',{control:ctrl,after:0})).status,403);
  const subtle=webcrypto.subtle,aes=await playbackKey(pair,body);
  function message(peer){
    return once(peer,'message').then(async ([text])=>{
      const envelope=JSON.parse(text);
      assert.deepEqual(Object.keys(envelope),['n','packet']);
      const {n,packet}=envelope;
      const raw=await subtle.decrypt({name:'AES-GCM',iv:Buffer.from(packet.iv,'base64'),
        additionalData:Buffer.from('vc:'+n)},aes,Buffer.from(packet.box,'base64'));
      return JSON.parse(Buffer.from(raw).toString('utf8'));
    });
  }
  const wrong=ws('http://example.invalid');
  wrong.on('error',()=>{});await new Promise(ok=>wrong.once('close',ok));
  const stranger=ws();await once(stranger,'open');
  const closed=once(stranger,'close');stranger.send('1'.repeat(48));await closed;
  const first=ws();await once(first,'open');let read=message(first);first.send(ctrl);
  assert.deepEqual(await read,{type:'ready',hz:48000});
  const pcm=Buffer.alloc(3840,3).toString('base64');
  read=message(first);state.publish(pcm);assert.deepEqual(await read,{type:'pcm',pcm});
  read=message(first);first.send('original');
  assert.deepEqual(await read,{type:'source',original:true});
  state.conf.conversion.audio(output(0,40,6));
  assert.equal(state.frames[0].original,true);
  const dry=state.frames[0].bytes.toString('base64');
  read=message(first);state.publish(dry,true);
  assert.deepEqual(await read,{type:'pcm',pcm:dry,original:true});
  const replaced=once(first,'close');
  const next=ws();await once(next,'open');read=message(next);next.send(ctrl);
  await replaced;assert.deepEqual(await read,{type:'ready',hz:48000,original:true});
  read=message(next);next.send('converted');
  assert.deepEqual(await read,{type:'source',original:false});
  state.conf.conversion.audio(output(40,80,7));
  assert.equal(state.frames[1].original,false);assert.equal(state.frames[1].reset,true);
  assert.equal(state.history.filter(s=>s==='open vc').length,1);
  read=message(next);state.conf.conversion.output(sentence('子猫。'));
  assert.equal((await read).text,'子猫。');
  const done=once(next,'close');state.fail();await done;
  assert.equal(calls.busy,false);assert(state.history.includes('close vc'));
});
test('invalid or binary control messages cannot enable original playback',async t=>{
  const {connect,warm,state,ws,ctrl}=await fixture(t);
  await warm();await tick();await connect();
  for(const command of ['original extra','{"original":true}',Buffer.from('original')]){
    const peer=ws();await once(peer,'open');
    const ready=once(peer,'message');peer.send(ctrl);await ready;
    const closed=once(peer,'close');peer.send(command);await closed;
  }
  state.conf.conversion.audio(output(0,40));
  assert.equal(state.frames[0].original,false);
});
