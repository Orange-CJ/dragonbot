import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait,setImmediate as tick} from 'node:timers/promises';
import {EventEmitter} from 'node:events';
import {liveJapanese} from '../../src/calls/live-japanese.mjs';
import {connectLive,liveSession} from '../../src/calls/live-model.mjs';
import {createDialogue} from '../../src/chat/dialogue.mjs';
import {initial} from '../../src/memory/memory.mjs';
import {answer} from '../../src/chat/model.mjs';

const fragment=(i,delta)=>({event_id:'e'+i,start_ms:i*200,end_ms:i*200+200,delta});
const clip={sound:'eHl6',fmt:'mp3',duration:2300};
const spoken=(c,n,s)=>c.output(fragment(n,s));
const hear=(c,n,s)=>c.listen(fragment(n,s));

function make(t,overrides={}){
  const ac=new AbortController(),lines=[],translations=[];
  let closed=0;
  const voice={close(){closed++;},async speak(ja,tone,signal){lines.push({ja,tone,signal});return clip;}};
  const c=liveJapanese({voice,signal:ac.signal,remember:true,settleMs:20,waitMs:75,captionGrace:0,
    translate:async(s,opts)=>{translations.push({s,...opts});return {out:'译文 '+s,ja:'翻訳だよ。'};},...overrides});
  t.after(()=>ac.abort());
  async function read(expect='speak'){
    await tick();
    const r=await c.poll(0);
    assert.equal(r?.value?.type,expect);
    return r?.value;
  }
  return {ac,c,lines,translations,read,get closed(){return closed;}};
}
function ack(c,msg,what='played'){
  assert.equal(c.control({action:'began',id:msg.id}),true);
  assert.equal(c.control({action:what,id:msg.id}),true);
}

test('Live Japanese keeps context and persona without changing the original Mandarin profile',()=>{
  const ctx={turns:[{user:'以前聊什么？',assistant:'窗外的星星。'}],notes:[{text:'喜欢月亮'}],sugar:{id:'voice_1',prompt:'定制普通话声线'}};
  const ja=liveSession(ctx,true),zh=liveSession(ctx);
  assert.equal(ja.model,'gpt-live-1.2');assert.equal(ja.store,false);
  assert.equal(ja.delegation.type,'client');assert.match(ja.instructions,/日本語のみ/);
  assert.match(ja.instructions,/銀竜/);assert.match(ja.instructions,/何も言わなくても/);
  assert.match(JSON.stringify(ja.input),/喜欢月亮/);assert.match(JSON.stringify(ja.input),/窗外的星星/);
  assert.doesNotMatch(ja.instructions,/定制普通话声线/);
  assert.equal(zh.audio.output.voice.id,'voice_1');assert.doesNotMatch(zh.instructions,/日本語のみ/);
  assert.equal(ja.audio.output.voice,'marin');
});

test('a purely visual response has no fabricated user turn, no JPEG and no prerecorded greeting',async t=>{
  const {c,read,lines}=make(t);
  spoken(c,1,'青に');spoken(c,1,'青に');spoken(c,2,'変わった');spoken(c,3,'よ。');
  await tick();assert.equal(c.version,0);assert.equal(lines.length,0);
  c.start();c.start();
  const r=await read();assert.equal(lines.length,1);assert.equal(lines[0].ja,'青に変わったよ。');
  assert.equal(r.zh,'译文 青に変わったよ。');
  assert.equal(c.image({ticket:'foreign'},null),false);
  assert.equal(c.control({action:'camera',on:true,version:1}),false);
  ack(c,r);assert.deepEqual(c.resume(),[]);
});

test('fragments with repeated words are kept, pause fallback completes speech and late punctuation is harmless',async t=>{
  const {c,lines,read}=make(t);
  c.start();hear(c,0,'好不好');spoken(c,1,'うん');spoken(c,2,'うん');spoken(c,3,'、いいよ');
  assert.equal(lines.length,0);await wait(45);
  const r=await read();assert.equal(lines[0].ja,'うんうん、いいよ');
  hear(c,1,'。');spoken(c,4,'。');ack(c,r);
  assert.deepEqual(c.resume(),[{user:'好不好',assistant:'译文 うんうん、いいよ'}]);
  c.stop();assert.equal(c.control({action:'played',id:r.id}),false);
});

test('multiple sentences are buffered, rendered in order, acknowledged once, never overlapped',async t=>{
  const {c,lines,read}=make(t);
  c.start();hear(c,1,'你看');spoken(c,2,'見えた！今度は黄色だね。');
  const a=await read();assert.equal(a.zh,'译文 見えた！');
  assert.equal(lines.length,2);assert.equal(c.control({action:'played',id:'wrong'}),false);
  ack(c,a);assert.equal(c.control({action:'played',id:a.id}),false);
  const b=await read();assert.notEqual(a.id,b.id);assert.equal(b.zh,'译文 今度は黄色だね。');ack(c,b);
  assert.equal(c.resume().length,1);
  assert.deepEqual(c.resume()[0],{user:'你看',assistant:'译文 見えた！译文 今度は黄色だね。'});
  spoken(c,30,'青くなったよ。');ack(c,await read());
  assert.deepEqual(c.resume(),[{user:'你看',assistant:'译文 見えた！译文 今度は黄色だね。'}]);
});

test('on interruption, pending audio, translation, trailing fragments and invalid acknowledgments cannot return',async t=>{
  const obsolete=Promise.withResolvers(),pending=Promise.withResolvers();
  const {c,read}=make(t,{voice:{close(){},speak:(ja,tone,signal)=>{
    if(ja.startsWith('古い')){pending.resolve(signal);return obsolete.promise;}
    return Promise.resolve(clip);
  }}});
  c.start();hear(c,1,'第一问');spoken(c,2,'古いよ。続き。');
  const old=await pending.promise;hear(c,5,'等等');assert.equal(old.aborted,true);
  spoken(c,3,'旧い。');obsolete.resolve(clip);await tick();await read('listening');
  spoken(c,7,'わかった。');const msg=await read();
  assert.equal(msg.zh,'译文 わかった。');
  assert.equal(c.control({action:'began',id:msg.id}),true);
  hear(c,8,'下一问');assert.equal(c.control({action:'played',id:msg.id}),false);
  assert.deepEqual(c.resume(),[]);
});

test('a slow translation never replaces an unacknowledged sound packet or a newer subtitle',async t=>{
  const d=Promise.withResolvers(),late=Promise.withResolvers();
  const {c,read}=make(t,{translate:s=>s==='一つ。'?d.promise:late.promise});
  c.start();hear(c,1,'这是第几个？');spoken(c,2,'一つ。');
  const a=await read();assert.equal(a.zh,'一つ。');
  const at=c.version;d.resolve({out:'第一个。'});await tick();assert.equal(c.version,at);
  assert.ok(c.control({action:'began',id:a.id}));
  assert.deepEqual(await read('subtitle'),{type:'subtitle',id:a.id,zh:'第一个。'});
  c.control({action:'played',id:a.id});assert.equal(c.resume()[0].assistant,'第一个。');
  spoken(c,3,'二つ。');const b=await read();c.control({action:'began',id:b.id});
  hear(c,5,'不要等');const v=c.version;
  late.resolve({out:'第二个。'});await tick();assert.equal(c.version,v);await read('listening');
});

test('language drift is translated into Japanese, caption failure preserves valid spoken Japanese',async t=>{
  const {c,read,lines,translations}=make(t);
  c.start();spoken(c,0,'蓝色。');
  assert.equal((await read()).zh,'译文 蓝色。');assert.equal(translations[0].needJapanese,true);
  assert.equal(lines[0].ja,'翻訳だよ。');
  const other=make(t,{translate:async()=>{throw Error('offline');}});
  other.c.start();spoken(other.c,1,'青いよ。');
  const first=await other.read();assert.equal(first.zh,'青いよ。');ack(other.c,first);
  spoken(other.c,2,'黄色。');await other.read('error');assert.equal(other.lines.length,1);
  spoken(other.c,3,'うん。');await other.read();
});

test('opt-in memory only includes heard pairs and a spoken veto spanning deltas clears it',async t=>{
  for(const remember of [true,false]){
    const {c,read}=make(t,{remember});c.start();
    for(let i=0;i<10;i++){
      hear(c,i*2,'数字'+i);spoken(c,i*2+1,'分かったよ。');ack(c,await read());
    }
    const list=c.resume();
    assert.equal(list.length,remember?10:0);
    if(remember)assert.equal(list[0].user,'数字0');
    hear(c,21,'这个不存');spoken(c,22,'見えるよ。');ack(c,await read(),'skipped');
    assert.equal(c.resume().length,remember?10:0);
    hear(c,23,'不');hear(c,24,'要保');hear(c,25,'存');spoken(c,26,'わかったよ。');ack(c,await read());
    assert.deepEqual(c.resume(),[]);
  }
});

test('no speech after abort, no URLs, no stale sound feed or lingering local speaker',async t=>{
  const f=make(t);f.c.start();
  for(const input of [{},null,{delta:'',start_ms:1,end_ms:2},fragment(1,'https://example.org/voice。'),fragment(2,'[不正]だよ。')]){
    f.c.output(input);
  }
  await tick();assert.equal(f.lines.length,0);assert.equal(f.translations.length,0);
  const waiter=f.c.poll(f.c.version);
  f.ac.abort();assert.equal(await waiter,null);f.c.stop();assert.equal(f.closed,1);
  spoken(f.c,4,'終わった。');await tick();assert.equal(f.lines.length,0);
});

test('Japanese Live keeps only the text and feeds a silent camera response into Irodori',async t=>{
  const {c,read,ac}=make(t);c.start();let ws,session,received,lookups=0;
  class Mock extends EventEmitter{
    constructor(){super();ws=this;this.readyState=1;queueMicrotask(()=>this.emit('open'));}
    send(){}close(){this.emit('close');}
    push(type,o){this.emit('message',Buffer.from(JSON.stringify({type,...o})));}
  }
  const call=await connectLive({key:'offline',context:{},signal:ac.signal,sdp:'mock',hybrid:c,Socket:Mock,
    remember:true,delegate:async()=>{lookups++;return 'mock';},onClosed:r=>received=r,
    fetcher:async(u,options)=>{session=JSON.parse(options.body).session;
      return Response.json({session:{id:'test'},transport:{sdp:'ok'}});}});
  assert.match(session.instructions,/日本語のみ/);
  ws.push('session.output_audio.delta',{delta:'never play'});assert.equal(c.version,0);
  ws.push('session.delegation.created',{delegation:{id:'visual-only',target:'client'},offset_ms:1550});
  ws.push('session.output_transcript.delta',fragment(1,'青だよ。'));ack(c,await read());
  await wait(420);assert.equal(lookups,0);
  ws.push('session.input_transcript.delta',fragment(2,'现在呢'));
  ws.push('session.output_transcript.delta',fragment(3,'赤だよ。'));ack(c,await read());
  ws.push('session.input_transcript.delta',fragment(5,'帮我查天气'));
  ws.push('session.delegation.created',{delegation:{id:'from-mic',target:'client'},offset_ms:1200});
  await wait(440);assert.equal(lookups,1);
  call.close();ws.push('session.closed',{});
  assert.deepEqual(received.turns,[{user:'现在呢',assistant:'译文 赤だよ。'}]);
});

test('captioning is translation only, with no tools, memory, old chat or frame payloads',async t=>{
  let hook;const sent=[];
  const bot=createDialogue({owner:'owner',report(){},send(){throw Error('unexpected send');},
    voiceFactory:o=>{hook=o;return {phase:'active',busy:true,stop(){}};},
    openStorage:()=>({load:()=>initial(Date.now()),save(){}}),
    recall:{mode:'local',prune(){},async sync(){},search(){throw Error('unexpected search');}},
    ask:async(h,s,c)=>{assert.deepEqual(h,[]);assert.equal(c.liveCaption,true);return answer('test',h,s,c);}});
  t.mock.method(globalThis,'fetch',async(_,init)=>{
    const body=JSON.parse(init.body);sent.push(body);
    return Response.json({status:'completed',output:[{type:'message',content:[{text:JSON.stringify({out:'金币不见了！'})}]}]});
  });
  bot.ready();const ac=new AbortController(),opt={signal:ac.signal};
  const reply=await hook.translate('金貨がない！',opt);
  assert.equal(reply.out,'金币不见了！');
  assert.equal(sent.length,1);
  const req=sent[0];
  assert.equal(req.store,false);
  assert.equal(req.tools,undefined);
  assert.equal(req.input.length,2);assert.equal(req.input[1].content,'金貨がない！');
  assert.doesNotMatch(JSON.stringify(req),/input_image|searchQuery|callIntent|长期记忆/);
  assert.equal(await hook.translate('https://example.trycloudflare.com/#private',opt),null);
  await hook.translate('La neige tombe.',{...opt,vcSubtitle:true});
  assert.match(sent[1].input[0].content,/保留已有的中文/);
  assert.doesNotMatch(sent[1].input[0].content,/日语|君是指/);
  await hook.translate('君だよ。',{...opt,vcSubtitle:true});
  assert.match(sent[2].input[0].content,/日语的「君」/);
  ac.abort();assert.equal(await hook.translate('青いね。',opt),null);
  bot.disconnect();assert.equal(sent.length,3);
});

test('an opt-out clears previous turns even if split into several words',async t=>{
  for(const parts of [['别','保','存'],['不','要记'],['不','要留','存'],['忘了','这件事']]){
    const {c,read}=make(t);
    c.start();hear(c,0,'你好');spoken(c,1,'やあ。');ack(c,await read());
    assert.equal(c.resume().length,1);
    parts.forEach((word,i)=>hear(c,i+3,word));
    assert.deepEqual(c.resume(),[]);
  }
});

test('caption access fallback sends only the requested text and preserves opt-out',async t=>{
  const sent=[];
  t.mock.method(globalThis,'fetch',async(_,init)=>{
    sent.push(JSON.parse(init.body));
    if(sent.length===1)return Response.json({error:{code:'access'}},{status:403});
    return Response.json({status:'completed',output:[{type:'message',content:[{text:'{"out":"是蓝色。"}'}]}]});
  });
  const result=await answer('offline',[],'青だよ。',{liveCaption:true,signal:new AbortController().signal});
  assert.equal(result.out,'是蓝色。');
  assert.deepEqual(sent.map(q=>q.model),['gpt-6-luna','gpt-6.3-astra']);
  for(const q of sent){
    assert.equal(q.store,false);assert.equal(q.tools,undefined);
    assert.equal(q.input.length,2);assert.equal(q.input[1].content,'青だよ。');
  }
});
