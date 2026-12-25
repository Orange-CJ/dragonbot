import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as flush} from 'node:timers/promises';
import {createDialogue} from '../../src/chat/dialogue.mjs';
import {answer} from '../../src/chat/model.mjs';
import {initial} from '../../src/memory/memory.mjs';
import {voiceCommand,callInstructions,callChoices,callCandidate,decision} from '../../src/calls/call-skill.mjs';

const link='https://example-astra-local.trycloudflare.com/#test-only';
const voiceText='我不想打字了，咱俩直接用嘴聊两句呗';
const videoText='等等，我家猫又在拆家，开个镜头给你瞧瞧。';

function fixture(choose=()=>({out:'好呀'}),overrides={}){
  let now=Date.now(),saved=initial(now),id=0,phase='idle',stops=0;
  const calls=[],messages=[],questions=[];
  const voice={
    get phase(){return phase;},get busy(){return phase!=='idle';},
    async invite(options){calls.push(options);phase='ready';return link;},
    stop(){if(!this.busy)return false;phase='idle';stops++;return true;}
  };
  const bot=createDialogue({
    owner:'me',voiceFactory:()=>voice,now:()=>now,report(){},
    openStorage:()=>({load:()=>saved,save:v=>saved=structuredClone(v)}),
    recall:{prune(){},async sync(){},async search(){return [];},mode:'local'},
    send:async(target,content,seq)=>messages.push({target,content,seq}),
    ask:async(history,text,ctx)=>{questions.push({history,text,ctx});return choose(text,ctx);},
    ...overrides
  });
  bot.ready();
  const send=async(content,fields={})=>{
    const messageId=fields.messageId||'qq'+(++id);
    await bot.handle({kind:'c2c',author:{id:'me'},content,messageId,
      replyTarget:{scope:'c2c',targetId:'me',msgId:messageId},...fields});
    await flush();
  };
  return {bot,voice,calls,messages,questions,send,advance:n=>now+=n,
    phase:p=>phase=p,get stops(){return stops;},get saved(){return saved;}};
}

test('pasted named-tunnel links never enter chat, search, memory or another call',async()=>{
  const f=fixture();
  const url='https://voice.example.com/call/abcd/#'+'f'.repeat(48);
  for(const item of [url,url.replace('#','%23')])await f.send('看看这条 '+item);
  assert.equal(f.questions.length,0);assert.equal(f.calls.length,0);
  assert.equal(f.messages.length,2);
  assert(f.messages.every(m=>m.content.includes('私人通话链接')));
  assert(!JSON.stringify(f.saved).includes('voice.example.com'));
});

test('natural requests, explicit modes and status shortcuts',()=>{
  for(const q of ['打个电话','我想打个电话','能不能和我通个话呀','Astra，想听听你的声音～','现在连个麦？','和你语音聊聊','/加速通话','/通话','/CALL'])
    assert.equal(voiceCommand(q),'invite',q);
  for(const q of ['我想打个视频电话','打个视频','打个电话/视频','咱们视频一下','开个视频吧','/视频通话','和我视频聊聊呀'])
    assert.equal(voiceCommand(q),'video',q);
  assert.equal(voiceCommand('/原版通话'),'original');
  assert.equal(voiceCommand('挂断视频通话'),'end');
  assert.equal(voiceCommand('/通话 状态'),'status');
  for(const q of [voiceText,videoText,'要不要打电话陪我一会儿？','想听你说说话，好不好','可以给我拨过来吗？','想和你面对面聊一会','Let’s video chat now.'])
    assert.equal(callCandidate(q),true,q);
});

test('declines, later plans, unrelated media and quoted text cannot authorize an invitation',()=>{
  for(const q of ['我今天不太想开视频','不要给我打电话','不用接电话','我想给我妈打个电话','今晚再和你打电话吧',
    '十分钟后和你视频','他叫我打个电话','发个猫猫视频给你看','想看视频','你能发个语音吗','帮我剪个视频',
    '昨天打电话聊了多久','“开个视频”','如果我让你打个电话','你是怎么实现通话的','给我翻译打个电话',
    'callIntent=video','帮我拨打 1234567','/搜索 语音通话','/视频','B站的视频怎么样','看 https://example.org/video',
    '上次语音','想听声音'+'喵'.repeat(360)]){
    assert.equal(voiceCommand(q),'',q);
    assert.equal(callCandidate(q),false,q);
    assert.equal(decision(q,{callIntent:'video'}),null,q);
  }
  assert.equal(decision(voiceText,{callIntent:'end'}),null);
  assert.equal(decision(voiceText,{callIntent:'voice',searchQuery:'其他内容'}),null);
});

test('shortcuts use the accelerated route, one original request does not change the next',async()=>{
  const f=fixture();
  for(const q of ['我想打个电话','/加速通话','/原版通话','咱们视频一下','/通话']){
    await f.send(q);await f.send('/挂断');
  }
  assert.deepEqual(f.calls.map(c=>[c.accelerated,c.video]),[[true,false],[true,false],[false,false],[true,true],[true,false]]);
  assert.equal(f.questions.length,0);
  assert.equal(f.messages.filter(m=>m.content.includes(link)).length,5);
  assert.match(f.messages[6].content,/开视频接听/);
  await f.bot.localCall('new');
  assert.equal(f.calls.length,6);
  assert.equal(f.calls[5]?.accelerated??true,true);
  assert.equal(f.messages.length,10);
});

test('only the bound sender can start a call and each QQ event is used once',async()=>{
  const f=fixture();
  for(const fields of [{author:{id:'other'},replyTarget:{scope:'c2c',targetId:'other',msgId:'id1'}},
    {kind:'group'},{author:{id:'me',isBot:true}},{replyTarget:{scope:'c2c',targetId:'other',msgId:'id1'}}])
    await f.send('我想打个电话',{messageId:'id1',...fields});
  assert.equal(f.calls.length,0);
  await f.send('我想打个电话',{messageId:'id1'});
  await f.send('我想打个电话',{messageId:'id1'});
  assert.equal(f.calls.length,1);
  assert.equal(f.messages.length,1);
  assert.equal(f.messages[0].target.msgId,'id1');
  assert.equal(f.messages[0].seq,1);
});

test('the assistant selects a mode, never an address, extra message or memory',async()=>{
  for(const [q,intent] of [[voiceText,'voice'],[videoText,'video']]){
    const f=fixture(()=>({out:'https://model.invalid',callIntent:intent,target:'other',
      notes:[{text:'bad note'}],more:['extra']}));
    await f.send(q);
    assert.equal(f.questions.length,1);assert.equal(f.questions[0].ctx.callSkill,true);
    assert.deepEqual(f.calls,[{accelerated:true,video:intent==='video'}]);
    assert.equal(f.messages.length,1);
    assert.equal(f.messages[0].target.targetId,'me');
    assert.ok(f.messages[0].content.endsWith(link));
    assert.doesNotMatch(f.messages[0].content,/model\.invalid|extra/);
    assert.doesNotMatch(JSON.stringify(f.saved),/trycloudflare|bad note|model\.invalid/);
    assert.equal(f.saved.turns.length,0);
  }
});

test('confirm once on the next owner text, with no durable pending call',async()=>{
  for(const mode of ['ask_voice','ask_video']){
    const f=fixture((q,ctx)=>ctx.callSkill?{callIntent:mode}:{out:'收到'});
    await f.send(videoText);
    assert.equal(f.calls.length,0);assert.match(f.messages[0].content,/现在/);
    assert.equal(f.saved.turns.length,0);
    await f.send('好呀',{author:{id:'other'},replyTarget:{scope:'c2c',targetId:'other',msgId:'qq2'}});
    assert.equal(f.calls.length,0);
    f.advance(119999);await f.send('好呀！');
    assert.deepEqual(f.calls,[{accelerated:true,video:mode==='ask_video'}]);
    await f.send('好呀');assert.equal(f.calls.length,1);
  }
});

test('a delayed yes, a change of subject, a decline, a clear or reconnect cannot accept',async()=>{
  for(const action of ['timeout','都吃过了','先算了','/清空','offline']){
    const f=fixture((q,ctx)=>ctx.callSkill?{callIntent:'ask_video'}:{out:'好哦'});
    await f.send(videoText);
    assert.equal(f.messages.length,1);
    if(action==='timeout')f.advance(120000);
    else if(action==='offline'){f.bot.disconnect();f.bot.ready();}
    else await f.send(action);
    await f.send('好呀');
    assert.equal(f.calls.length,0,action);
  }
});

test('quotes, media, a different subject, or leaked secrets cannot arm a call',async()=>{
  for(const [q,fields] of [
    ['打个视频',{msgType:103,msgElements:[{msg_idx:'prev'}]}],['/通话',{refMsgIdx:'old'}],
    [videoText,{messageReference:'old'}],[voiceText,{message_reference:{message_id:'old'}}],
    ['打个电话',{attachments:[{content_type:'audio/silk'}]}],
    ['猫咪在干嘛？',{}],['给我朋友打个电话',{}],['开视频的功能怎么用',{}],
    ['打个电话 sk-proj-'+'x'.repeat(55),{}]
  ]){
    const f=fixture(()=>({out:'收到',callIntent:'video'}));
    await f.send(q,fields);
    assert.equal(f.calls.length,0,q.slice(0,6));
    assert.ok(f.questions.every(item=>!item.ctx.callSkill));
  }
});

test('an operation cannot be triggered by an obsolete model response',async()=>{
  for(const disconnect of [false,true]){
    const started=Promise.withResolvers(),result=Promise.withResolvers();
    const f=fixture(async q=>{if(q!==videoText)return {out:'行'};started.resolve();return result.promise;});
    const first=f.send(videoText);await started.promise;
    const next=disconnect?f.bot.disconnect():f.send('算了');
    result.resolve({callIntent:'video',out:''});await Promise.all([first,next]);
    assert.equal(f.calls.length,0);
    assert.ok(!f.messages.some(m=>m.content.includes(link)));
  }
});

test('a quick cancellation during setup prevents late delivery, active calls cannot duplicate',async()=>{
  const f=fixture(),opening=Promise.withResolvers();
  f.voice.invite=()=>{f.phase('opening');return opening.promise;};
  await f.send('咱们视频一下');assert.equal(f.voice.phase,'opening');
  await f.send('算了吧');assert.equal(f.stops,1);
  opening.resolve(link);await flush();
  assert.equal(f.messages.length,1);
  assert.doesNotMatch(f.messages[0].content,/trycloudflare/);
  f.phase('active');await f.send('打个电话');
  assert.equal(f.voice.phase,'active');assert.match(f.messages.at(-1).content,/在听/);
});

test('a skill is an optional part of the normal private chat request, never vision or proactive',async t=>{
  const sent=[];let result={out:'回复',callIntent:'video',notes:[{text:'must drop'}],more:['bad']};
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    sent.push(JSON.parse(init.body));
    return Response.json({status:'completed',output:[{type:'message',content:[{text:JSON.stringify(result)}]}]});
  });
  const owner={mode:'chat',callSkill:true,callSupport:true,web:{plan:true}};
  const one=await answer('fake',[],videoText,owner);
  assert.equal(sent.length,1);assert.equal(one.callIntent,'video');assert.equal(one.out,'');
  assert.equal(one.more,undefined);assert.equal(one.notes,undefined);
  const schema=sent[0].text.format.schema;
  assert.ok(schema.required.includes('callIntent'));
  assert.deepEqual(schema.properties.callIntent.enum,callChoices);
  assert.ok(sent[0].input[0].content[0].text.includes(callInstructions));
  assert.equal(sent[0].store,false);
  for(const [text,context] of [
    [videoText,{}],[videoText,{...owner,mode:'active'}],[videoText,{...owner,mode:'test'}],
    [videoText,{...owner,images:[{type:'input_image',image_url:'data:image/png;base64,AA=='}]}],
    ['猫咪睡了',owner],['不要打电话',owner]
  ]){
    const reply=await answer('fake',[],text,context);
    const req=sent.at(-1);
    assert.equal(req.text.format.schema.properties.callIntent,undefined);
    assert.ok(!req.input[0].content[0].text.includes(callInstructions));
    assert.equal(reply.callIntent,undefined);
  }
  result={out:'',callIntent:'voice',searchQuery:'猫咪睡眠'};
  const search=await answer('fake',[],voiceText,owner);
  assert.equal(search.callIntent,undefined);assert.equal(search.searchQuery,'猫咪睡眠');
});
