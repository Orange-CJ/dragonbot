import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {createDialogue} from '../../src/chat/dialogue.mjs';
import {answer,countInput} from '../../src/chat/model.mjs';
import {createVoiceReplies,voiceLine} from '../../src/chat/voice-reply.mjs';

const pair={out:'你怎么还醒着？',ja:'まだ起きてるの？',tone:'tease'};
const incoming=(msgId,content='还没睡呀',targetId='owner')=>({
  kind:'c2c',messageId:msgId,author:{id:targetId},content,
  replyTarget:{scope:'c2c',targetId,msgId}
});
function fixture(t,overrides={}){
  const stats=[],sent=[],spoken=[],uploads=[],workers=[],queries=[];
  let db,fail=false,live=false;
  const voiceReplies=createVoiceReplies({
    available:(language,id)=>language==='ja'&&['iro','nagi'].includes(id),
    speech:options=>{
      const worker={options,ready:Promise.resolve('warm-up'),closed:false,
        async speak(text,tone){spoken.push({text,tone});return 'clip';},
        close(){this.closed=true;}};
      workers.push(worker);
      return worker;
    },
    upload:async(target,clip)=>{
      uploads.push(clip);
      return async()=>{sent.push([target.msgId,'voice',1]);return true;};
    },...overrides.worker
  });
  t.after(()=>voiceReplies.close());
  const create=()=>{
    const bot=createDialogue({owner:'owner',voiceReplies,ttsVoices:[{id:'iro'},{id:'nagi'}],
      voiceFactory:()=>({get busy(){return live;},stop(){}}),
      openStorage:()=>({load:()=>structuredClone(db),save:d=>{if(fail)throw Error('disk');db=structuredClone(d);}}),
      ask:async(history,text,ctx)=>{queries.push({history,text,ctx});return {...pair};},
      send:async(target,text,seq)=>sent.push([target.msgId,text,seq]),
      report:(state,fields)=>stats.push({state,...fields}),pause:async()=>{},
      recall:{mode:'fake',prune(){},search:async()=>[]},...overrides.bot});
    bot.ready();
    return bot;
  };
  return {bot:create(),create,stats,sent,spoken,uploads,workers,queries,voiceReplies,
    current:()=>stats.at(-1),db:()=>db,fail(){fail=true;},call(){live=true;}};
}
test('An opt-in voice reply is one chat turn, one Japanese clip followed by its Chinese rendering',async t=>{
  const f=fixture(t);
  assert.equal(f.current().qqVoice,false);
  assert.equal(f.current().qqVoiceCaption,true);
  assert.equal(f.bot.configure('qqVoice',true),'ok');
  assert.deepEqual(f.sent,[]);
  await f.bot.handle(incoming('a'));
  assert.deepEqual(f.sent,[['a','voice',1],['a',pair.out,2]]);
  assert.equal(f.queries.length,1);
  assert.equal(f.queries[0].ctx.qqVoice,true);
  assert.equal(f.queries[0].ctx.multiReply,false);
  assert.deepEqual(f.uploads,['clip']);
  assert.deepEqual(f.spoken,[{text:pair.ja,tone:'tease'}]);
  assert.equal(f.current().handled,1);assert.equal(f.current().bubbles,2);
  assert.equal(f.stats.some(s=>s.state==='speaking'),true);
  assert.deepEqual(f.db().turns,[{user:'还没睡呀',assistant:pair.out}]);
  assert.ok(!JSON.stringify([f.db(),f.stats]).includes(pair.ja));
  assert.equal(f.bot.configure('qqVoiceCaption',false),'ok');
  await f.bot.handle(incoming('b'));
  assert.equal(f.workers.length,1);
  assert.deepEqual(f.sent.slice(2),[['b','voice',1]]);
  assert.equal(f.db().turns.length,2);
  assert.equal(f.db().turns[1].assistant,pair.out);
  assert.equal(f.current().bubbles,3);
  assert.equal(f.bot.configure('ttsJa','nagi'),'ok');
  assert(f.workers[0].closed);
  await f.bot.handle(incoming('c'));
  assert.deepEqual(f.workers[1].options,{language:'ja',voiceId:'nagi',accelerated:true});
  f.bot.disconnect();assert(f.workers[1].closed);
  const next=f.create();
  assert.equal(f.current().qqVoice,true);
  assert.equal(f.current().qqVoiceCaption,false);
  assert.equal(next.configure('qqVoice',false),'ok');
  await next.handle(incoming('d'));
  assert.deepEqual(f.sent.at(-1),['d',pair.out,1]);
  assert.equal(f.queries.at(-1).ctx.multiReply,true);
  assert.equal(f.queries.at(-1).ctx.qqVoice,undefined);
});
test('Switching a Japanese-only voice refreshes the QQ worker and leaves the Chinese preference alone',async t=>{
  const f=fixture(t,{bot:{ttsVoices:[{id:'iro'},{id:'nagi',language:'ja'},{id:'yun',language:'zh'}]}});
  assert.equal(f.bot.configure('qqVoice',true),'ok');
  assert.equal(f.bot.configure('ttsZh','yun'),'ok');
  assert.equal(f.bot.configure('ttsJa','yun'),'invalid');
  assert.equal(f.bot.configure('ttsZh','nagi'),'invalid');
  for(const id of ['iro','nagi','iro']){
    assert.equal(f.bot.configure('ttsJa',id),'ok');
    assert.equal(f.current().ttsZh,'yun');
    assert.equal(f.workers.at(-1).options.voiceId,id);
    assert(f.workers.slice(0,-1).every(w=>w.closed));
  }
  assert.deepEqual(f.sent,[]);
  f.bot.disconnect();
});
test('Settings are private, boolean-only and do not collide with calls or change a disabled caption preference',async t=>{
  const f=fixture(t);
  for(const key of ['qqVoice','qqVoiceCaption']){
    for(const v of ['on',1,{},null])assert.equal(f.bot.configure(key,v),'invalid');
  }
  await f.bot.handle(incoming('stranger','/语音回复 开','someone'));
  await f.bot.handle({...incoming('group','/语音回复 开'),kind:'group'});
  assert.deepEqual(f.sent,[]);
  for(const [id,cmd] of ['语音回复 开','附带中文 关','语音回复 关','语音回复 开','语音回复','附带中文 状态'].entries()){
    await f.bot.handle(incoming('c'+id,'/'+cmd));
  }
  assert.equal(f.current().qqVoice,true);
  assert.equal(f.current().qqVoiceCaption,false);
  assert.equal(f.queries.length,0);
  assert.equal(f.db().turns.length,0);
  assert.match(f.sent.at(-1)[1],/语音回复已开，附带中文已关/);
  f.call();
  await f.bot.handle(incoming('talk'));
  assert.deepEqual(f.sent.at(-1),['talk',pair.out,1]);
  assert.equal(f.spoken.length,0);
  f.fail();
  assert.equal(f.bot.configure('qqVoiceCaption',true),'storage');
  assert.equal(f.current().qqVoiceCaption,false);
  const missing=fixture(t,{worker:{available:()=>false}});
  assert.equal(missing.bot.configure('qqVoice',true),'invalid');
  assert.equal(missing.current().qqVoiceReady,false);
});
test('Never vocalize links, instructions, secrets, markup, long, multipart or missing Japanese text',()=>{
  assert.deepEqual(voiceLine(pair),{text:pair.ja,tone:pair.tone});
  assert.equal(voiceLine({...pair,tone:'other'}).tone,'warm');
  for(const change of [{out:'长'.repeat(91)},{ja:'あ'.repeat(111)},{out:'见 https://example.org'},
    {out:'www.example.io'},{ja:'ここを見てexample.com'},{ja:'你好'},{ja:null},{ja:'<soft>いいね'},
    {out:'- 第一项'},{out:'密码:abcd'},{out:'12345678'},{ja:'声を聞かせて\nもっと'},{more:['还有']}])
    assert.equal(voiceLine({...pair,...change}),null);
});
test('Unchanged text behavior for management commands, long messages, sensitive content and active calls',async t=>{
  const f=fixture(t,{bot:{ask:async(_,text)=>({...pair,out:text})}});
  f.bot.configure('qqVoice',true);
  for(const [i,text] of ['/帮助','/声线','/通话 状态','长'.repeat(105),'例子 https://example.org','邮箱地址 test@example.org'].entries()){
    await f.bot.handle(incoming('msg'+i,text));
  }
  assert.equal(f.sent.length,6);
  assert.deepEqual(f.uploads,[]);
  assert.equal(f.sent.some(([,text])=>text==='voice'),false);
});
test('Picture replies get a single translated voice and never retain image or sound bytes',async t=>{
  const f=fixture(t,{bot:{readImages:async()=>[{type:'input_image',image_url:'data:image/png;base64,AAAA'}],
    ask:async(h,q,c)=>{assert(c.images&&c.qqVoice);return {...pair,scene:'一盏灯'};}}});
  f.bot.configure('qqVoice',true);
  await f.bot.handle({...incoming('pic',''),attachments:[{content_type:'image/png'}]});
  assert.deepEqual(f.sent,[['pic','voice',1],['pic',pair.out,2]]);
  assert.equal(f.db().turns.length,1);
  assert.match(f.db().turns[0].user,/一盏灯/);
  assert.doesNotMatch(JSON.stringify(f.db()),/base64|clip/);
});
for(const reason of ['speech','upload','rejected','unknown']){
  test('Voice failure '+reason+' respects confirmed delivery and avoids repeated replies',async t=>{
    const f=fixture(t,{worker:reason==='speech'?{speech:()=>{throw Error('offline');}}:{
      upload:async()=>{
        if(reason==='upload')throw Error('upload');
        return async()=>{if(reason==='unknown')throw Error('timeout');return false;};
      }
    }});
    f.bot.configure('qqVoice',true);
    f.bot.configure('qqVoiceCaption',false);
    await f.bot.handle(incoming('a'));
    if(reason==='unknown'){
      assert.equal(f.current().state,'sendError');
      assert.deepEqual(f.sent,[]);
      assert.equal(f.db().turns.length,0);
    }else{
      assert.deepEqual(f.sent,[['a',pair.out,reason==='rejected'?2:1]]);
      assert.equal(f.current().qqVoiceIssue,reason);
      assert.equal(f.current().handled,1);
      assert.equal(f.current().bubbles,1);
      assert.deepEqual(f.db().turns,[{user:'还没睡呀',assistant:pair.out}]);
    }
  });
}
test('Caption failure preserves the already-confirmed voice without resending it',async t=>{
  const f=fixture(t,{bot:{send:async()=>{throw Error('no caption');}}});
  f.bot.configure('qqVoice',true);
  await f.bot.handle(incoming('one'));
  await f.bot.handle(incoming('one'));
  assert.deepEqual(f.sent,[['one','voice',1]]);
  assert.equal(f.current().state,'sendError');
  assert.equal(f.current().bubbles,1);
  assert.deepEqual(f.db().turns,[{user:'还没睡呀',assistant:pair.out}]);
});
test('Disconnect discards the ticket even when upload completes late',async t=>{
  const started=Promise.withResolvers(),done=Promise.withResolvers();
  let posts=0;
  const f=fixture(t,{worker:{upload:()=>{started.resolve();return done.promise;}}});
  f.bot.configure('qqVoice',true);
  const job=f.bot.handle(incoming('a'));
  await started.promise;
  f.bot.disconnect();
  done.resolve(async()=>{posts++;return true;});
  await job;
  assert.equal(posts,0);
  assert.deepEqual(f.sent,[]);
  assert.equal(f.db().turns.length,0);
});
test('A new message during upload keeps each reply with its own anchor and ignores the stale ticket',async t=>{
  const started=Promise.withResolvers(),done=Promise.withResolvers();
  const posted=[];
  const f=fixture(t,{worker:{upload:async target=>{
    if(target.msgId==='old'){started.resolve();await done.promise;}
    return async()=>{posted.push(target.msgId);return true;};
  }}});
  f.bot.configure('qqVoice',true);
  const first=f.bot.handle(incoming('old'));
  await started.promise;
  assert.equal(f.bot.configure('qqVoice',false),'busy');
  const second=f.bot.handle(incoming('new'));
  await Promise.all([first,second]);done.resolve();
  await wait(0);
  assert.deepEqual(posted,['new']);
  assert.deepEqual(f.sent,[['old',pair.out,1],['new',pair.out,2]]);
  assert.equal(f.db().turns.length,2);
});
test('A hung upload times out before sending and keeps the preloaded voice',async t=>{
  const f=fixture(t,{worker:{prepareMs:15,upload:()=>new Promise(()=>{})}});
  f.bot.configure('qqVoice',true);
  const job=f.bot.handle(incoming('a'));
  const awake=setInterval(()=>{},25);
  try{await job;}finally{clearInterval(awake);}
  assert.equal(f.current().qqVoiceIssue,'upload');
  assert.deepEqual(f.sent,[['a',pair.out,1]]);
  assert(!f.workers[0].closed);
});
test('Voice preloads without sending, yields for calls and reloads only if still enabled after hang-up',async t=>{
  const f=fixture(t);
  const pool=f.voiceReplies;
  assert.equal(f.workers.length,0);
  f.bot.configure('qqVoice',true);
  assert.equal(pool.phase,'loading');
  await wait(0);
  assert.equal(pool.phase,'ready');
  assert.equal(f.workers.length,1);
  assert.equal(f.sent.length,0);
  assert.equal(f.uploads.length,0);
  pool.call(true);
  assert(f.workers[0].closed);
  assert.equal(pool.phase,'paused');
  f.bot.configure('ttsJa','nagi');
  assert.equal(f.workers.length,1);
  pool.call(false);
  await wait(0);
  assert.equal(f.workers.length,2);
  assert.equal(f.workers[1].options.voiceId,'nagi');
  pool.call(true);
  f.bot.configure('qqVoice',false);
  pool.call(false);
  await wait(0);
  assert.equal(f.workers.length,2);
  assert.equal(pool.phase,'off');
  assert(f.workers.every(w=>w.closed));
});
test('One model response contains both languages, preserving vision, memory, search and call decisions',async t=>{
  const bodies=[];
  t.mock.method(globalThis,'fetch',async(url,{body})=>{
    bodies.push(JSON.parse(body));
    if(url.endsWith('input_tokens'))return Response.json({input_tokens:32});
    return Response.json({output:[{type:'message',content:[{text:JSON.stringify({...pair,more:['x'],late:true})}]}]});
  });
  const ctx={qqVoice:true,web:{plan:true},callSkill:true};
  const r=await answer('test',[],'咱们打个电话吧',ctx);
  assert.equal(bodies.length,1);
  assert.equal(r.ja,pair.ja);assert.equal(r.more,undefined);
  const schema=bodies[0].text.format.schema;
  for(const key of ['out','ja','tone','callIntent','notes','searchQuery'])assert(schema.required.includes(key));
  assert(!('more' in schema.properties));
  await countInput('test',[],'咱们打个电话吧',ctx);
  assert.deepEqual(bodies.at(-1).text.format.schema,schema);
  await answer('test',[],'看',{...ctx,images:[{type:'input_image',image_url:'data:image/png;base64,AAAA'}]});
  assert(bodies.at(-1).text.format.schema.required.includes('scene'));
  assert(bodies.at(-1).text.format.schema.required.includes('ja'));
  for(const plain of [{},{mode:'active',qqVoice:true},{mode:'test',qqVoice:true}]){
    const result=await answer('test',[],'在吗',plain);
    assert.equal(result.ja,undefined);assert.equal(result.tone,undefined);
    assert(!('ja' in bodies.at(-1).text.format.schema.properties));
  }
});

test('a desktop audition reuses the resident greeting, never uploads it, and restores QQ speech after auditioning Chinese',async t=>{
  const created=[],phases=[];
  const audio=createVoiceReplies({
    available:(lang,id)=>id==='iro',
    onPhase:phase=>phases.push(phase),
    upload:()=>assert.fail('no upload'),
    speech:({language})=>{
      const worker={language,ready:Promise.resolve({fmt:'wav',sound:language,duration:1420}),
        closed:false,close(){this.closed=true;},speak(){assert.fail('no free-form text');}};
      created.push(worker);return worker;
    }
  });
  t.after(()=>audio.close());
  audio.select('iro');
  assert.deepEqual(await audio.audition('ja','iro'),{result:'ok',sound:'ja',duration:1420});
  assert.equal(created.length,1);assert.equal(created[0].closed,false);
  assert.equal((await audio.audition('ja','bad-id')).result,'missing');
  assert.equal((await audio.audition('vc','iro')).result,'missing');
  assert.equal((await audio.audition('zh','iro')).sound,'zh');
  await wait(0);
  assert.deepEqual(created.map(w=>[w.language,w.closed]),[['ja',true],['zh',true],['ja',false]]);
  assert.deepEqual(phases,['loading','ready','paused','loading','ready']);
});
test('calls, QQ replies, account changes and cancellation always take priority over a local warm-up preview',async t=>{
  for(const event of ['call','message','switch','cancel','close']){
    const created=[],sent=[];
    const voice=createVoiceReplies({
      available:()=>true,upload:async(_,clip)=>sent.push(clip),
      speech:({language})=>{
        const p=Promise.withResolvers();
        const worker={ready:p.promise,closed:false,close(){this.closed=true;p.reject(Error('stopped'));},speak:async()=> 'actual reply'};
        if(language==='ja')p.resolve({fmt:'wav',sound:'unpublished',duration:1220});
        created.push(worker);return worker;
      }});
    t.after(()=>voice.close());
    voice.select('iro');
    const pending=voice.audition('zh','iro');
    assert.equal((await voice.audition('ja','iro')).result,'busy');
    if(event==='call')voice.call(true);
    if(event==='message')await voice.prepare({},'iro',{text:'hello',tone:'soft'},new AbortController().signal);
    if(event==='switch')voice.select('nagi');
    if(event==='cancel')voice.cancelAudition();
    if(event==='close')voice.close();
    assert.deepEqual(await pending,{result:'cancelled'});
    assert.equal(created[1].closed,true);
    assert.deepEqual(sent,event==='message'?['actual reply']:[]);
    if(event==='call'){
      assert.deepEqual(await voice.audition('zh','iro'),{result:'busy'});
      voice.call(false);
      await wait(0);
    }
    assert.equal(created.filter(w=>!w.closed).length,event==='close'?0:1);
  }
});
