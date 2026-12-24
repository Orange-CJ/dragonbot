import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter,once} from 'node:events';
import {randomBytes,webcrypto} from 'node:crypto';
import {setImmediate as tick,setTimeout as wait} from 'node:timers/promises';
import WebSocket from 'ws';
import {reflectedAudio,liveSubtitles} from '../../src/calls/live-vc.mjs';
import {connectLive,liveSession} from '../../src/calls/live-model.mjs';
import {callVoice} from '../../src/calls/voice-settings.mjs';
import {rvcLanguages} from '../../src/calls/call-options.mjs';
import {createCalls} from '../../src/calls/live.mjs';

const output=(start_ms,end_ms,value=11)=>({type:'session.output_audio.delta',start_ms,end_ms,
  delta:Buffer.alloc(Math.round((end_ms-start_ms)*48),value).toString('base64')});
const voice=callVoice({voiceChoice:'harema'});
const sentence=(delta,start_ms=70,end_ms=230)=>({delta,start_ms,end_ms});
test('Native Harema leaves language open and remains independent of Japanese voice conversion',()=>{
  const h=liveSession(voice);
  assert.equal(h.audio.output.voice,'harema');assert.equal(h.model,'gpt-live-1.2');
  assert.equal(h.store,false);assert.deepEqual({...h,audio:liveSession().audio},liveSession());
  assert.match(liveSession({sugar:{id:'unrelated',prompt:'not this prompt'}},'vc').instructions,/中国語の質問にも日本語で答える/);
  for(const mode of ['live-ja','live-zh',true])assert.deepEqual(liveSession(voice,mode),liveSession({},mode));
  assert.equal(liveSession({}).audio.output.voice,'marin');
  assert.deepEqual(h.input,[]);
});
test('RVC uses the selected language for greetings, responses and visual cues, independent of the native voice',()=>{
  const context={...voice,sugar:{id:'unrelated',prompt:'private voice prompt'}};
  for(const {id,name} of rvcLanguages){
    const session=liveSession(context,'vc',id);
    assert.equal(session.audio.output.voice,id==='ja'?'harema':'marin');
    assert.doesNotMatch(session.instructions,/private voice prompt/);
    if(id==='ja'){assert.match(session.instructions,/中国語の質問にも日本語で答える/);continue;}
    const speech=id==='zh'?'普通话':name;
    assert(session.input.at(-1).content[0].text.includes('用'+speech+'自然地招呼'));
    assert(session.instructions.includes('全程只说自然简短的'+speech));
    assert(session.instructions.includes('主动用'+speech+'简短提醒'));
    assert.doesNotMatch(session.instructions,/発話は日本語のみ/);
  }
  assert.deepEqual(liveSession(context,'vc','injected sentence'),liveSession(voice,'vc','ja'));
  assert.deepEqual(liveSession(voice,false,'en'),liveSession(voice));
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
test('Chinese VC displays the original transcript without a translation call, English VC translates to Chinese',async()=>{
  const translations=[],shown=[];
  for(const language of ['zh','en']){
    const cc=liveSubtitles({language,signal:new AbortController().signal,send:m=>shown.push(m.text),
      translate:async (text,opts)=>{translations.push([text,opts.vcLanguage]);return {out:'下雪了。'}}});
    cc.output(sentence(language==='zh'?'雪停了。':'It snowed.'));
    await tick();cc.close();
  }
  assert.deepEqual(translations,[['It snowed.','en']]);
  assert.deepEqual(shown,['雪停了。','It snowed.','下雪了。']);
});
test('VC captions keep streamed decimal numbers together in foreign speech',async()=>{
  const lines=[];
  const cc=liveSubtitles({language:'en',signal:new AbortController().signal,send(){},settle:10,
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
  const client=await connectLive({key:'fixture',sdp:'offer',context:{},Socket:Fake,
    signal:new AbortController().signal,onClosed:v=>{closed=v},
    conversion:{language:'en',audio:e=>seen.push(e.type),input:e=>seen.push(e.type),output:e=>seen.push(e.type)},
    fetcher:async(_,opts)=>{body=JSON.parse(opts.body);return Response.json({session:{id:'local'},transport:{sdp:'answer'}})}});
  assert.equal(body.session.audio.output.voice,'marin');assert.equal(client.sdp,'answer');
  assert.match(body.session.instructions,/只说自然简短的英语/);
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
    translate:async (text,opt)=>{assert.equal(opt.vcLanguage,'ja');order.push(text);return {out:'译文'}}});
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
async function fixture(t,enabled=true,conversionSettings,callTuning){
  const history=[],ctrl=randomBytes(24).toString('hex'),state={history};
  const calls=createCalls({key:'test',desktopPort:0,readContext:async()=>({}),prewarm:true,conversionSettings,callTuning,
    available:()=>true,converterAvailable:()=>enabled,callDefaults:()=>({callMode:'deep'}),
    speech:({language})=>{history.push('open '+language);return {ready:Promise.resolve(),close(){history.push('close '+language)}}},
    converter:({selection})=>{
      state.selection=selection;
      history.push('open vc');
      return {ready:Promise.resolve({accelerated:true}),listen(fn,lost){state.publish=fn;state.fail=lost},
        feed(){return true},close(){history.push('close vc')}};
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
  return {connect,warm,state,pair,ws,ctrl,calls,post};
}
test('VC pins the private desktop profile at creation and ignores any overrides from a call page',async t=>{
  const settings={weights:'personal.pth',index:'personal.index',rate:41,pitch:2};
  const original={...settings};
  const tuning={rvcLanguage:'zh'};
  const {post,connect,state}=await fixture(t,true,()=>settings,()=>tuning);
  tuning.rvcLanguage='ja';
  Object.assign(settings,{weights:'later.pth',rate:5});
  const malicious={rvcModel:'other',rvcIndexRate:100,rvcPitch:12,selection:{weights:'browser.pth'},
    rvcLanguage:'en',conversionLanguage:{id:'en',name:'injected instructions'}};
  const check=await post('check',malicious);
  assert(check.body.conversion);
  assert.deepEqual(check.body.conversionLanguage,{id:'zh',name:'中文'});
  const first=await post('warm',{language:'vc',revision:2,...malicious});
  assert.equal(first.status,200);await tick();
  const result=await connect(malicious);
  assert.equal(result.status,201);
  assert.deepEqual(state.selection,original);
  assert.deepEqual(result.body.conversionLanguage,check.body.conversionLanguage);
  assert.equal(state.conf.conversion.language,'zh');
  assert.doesNotMatch(JSON.stringify([check.body,first.body,result.body,state.conf.context]),/personal\.|\.pth|\.index|rvcModel|rvcIndexRate|rvcPitch/);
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
test('encrypted voice requires the redeemed call ticket and correct origin, reconnects, stops on worker failure', {timeout:5000},async t=>{
  const {connect,warm,state,pair,ws,ctrl,calls,post}=await fixture(t);
  await warm();await tick();
  const {status,body}=await connect();
  assert.equal(status,201);assert.equal(body.conversion,true);assert.equal(body.realtime,true);
  assert.deepEqual(body.conversionLanguage,{id:'ja',name:'日语'});
  assert(!state.conf.hybrid&&state.conf.conversion);assert.equal((await connect()).status,410);
  assert.equal((await post('next',{control:ctrl,after:0})).status,403);
  const subtle=webcrypto.subtle;
  const server=await subtle.importKey('raw',Buffer.from(body.pub,'base64'),{name:'ECDH',namedCurve:'P-256'},false,[]);
  const aes=await subtle.deriveKey({name:'ECDH',public:server},pair.privateKey,{name:'AES-GCM',length:256},false,['decrypt']);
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
  const replaced=once(first,'close');
  const next=ws();await once(next,'open');read=message(next);next.send(ctrl);
  await replaced;assert.equal((await read).type,'ready');
  read=message(next);state.conf.conversion.output(sentence('子猫。'));
  assert.equal((await read).text,'子猫。');
  const done=once(next,'close');state.fail();await done;
  assert.equal(calls.busy,false);assert(state.history.includes('close vc'));
});
