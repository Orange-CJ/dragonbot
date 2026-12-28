import test from 'node:test';
import assert from 'node:assert/strict';
import {installCompanion} from '../../src/companion.mjs';
import {createDialogue} from '../../src/chat/dialogue.mjs';
import {answer,phoneAnswer} from '../../src/chat/model.mjs';
import {forCall} from '../../src/chat/provider.mjs';
import {initial} from '../../src/memory/memory.mjs';
import {CodexSession} from '../../src/subscription/codex.mjs';
import {createPhoneSession} from '../../src/subscription/text.mjs';

installCompanion({id:'c'.repeat(32),name:'小满',personality:'虚构的旅伴',localAsr:true,
  chatSource:'api',callSource:'subscription',voiceModel:'test-voice',voiceEffort:'low'});

function mockThreads(t){
  const tasks=[],clients=[],closed=new Set();
  t.mock.method(globalThis,'fetch',()=>assert.fail('no API request'));
  t.mock.method(CodexSession.prototype,'start',async function(){
    this.threadId='offline-'+clients.length;
    clients.push(this);
  });
  t.mock.method(CodexSession.prototype,'close',async function(){closed.add(this.threadId);});
  t.mock.method(CodexSession.prototype,'rpc',async function(method,p){
    if(method==='thread/start'){
      assert.equal(p.ephemeral,true);
      assert.equal(p.model,'test-voice');
      this.rules=p.developerInstructions;
      return {model:p.model,thread:{id:this.threadId,ephemeral:true},sandbox:{type:'readOnly'}};
    }
    if(method==='turn/interrupt')return {};
    assert.equal(method,'turn/start');
    assert.equal(p.threadId,this.threadId);
    assert(!closed.has(p.threadId));
    const input=JSON.parse(p.input[0].text);
    tasks.push({id:p.threadId,rules:this.rules,input,text:p.input[0].text});
    if(input.at(-1).text==='等待中')return {};
    const text=JSON.stringify({out:'好呀。',ja:'いいよ。',tone:'warm',searchQuery:''});
    this.emit('notice','thread/tokenUsage/updated',{tokenUsage:{last:{totalTokens:30,inputTokens:20,cachedInputTokens:10}}});
    this.emit('notice','turn/completed',{turn:{status:'completed',items:[{type:'agentMessage',text}]}});
    return {};
  });
  return {tasks,clients,closed};
}

test('subscription replies follow actual playback, rebuilding only from the accepted timeline on interruption or change of view',async t=>{
  const {tasks,closed}=mockThreads(t);
  const ac=new AbortController(),subscriptionPhone=createPhoneSession(ac.signal);
  let hooks;
  const bot=createDialogue({owner:'fixture',report(){},send:()=>assert.fail('no QQ'),
    openStorage:()=>({load:()=>({...initial(Date.now()),webMode:'off'}),save(){}}),
    voiceFactory:h=>{hooks=h;return {stop(){}};},ask:(history,text,ctx)=>answer('',history,text,ctx)});
  bot.localReady('paused');t.after(()=>{ac.abort();bot.disconnect();});
  const callContext=await hooks.readContext();
  const delegate=forCall(hooks.delegate),history=[];
  async function say(question,extra={},played=true){
    const r=await delegate({question,history,callTimeline:history.slice(),callContext,hybrid:true,language:'zh',
      alive:()=>true,subscriptionPhone,...extra});
    assert.equal(r.usage.cached,10);
    if(played)history.push({user:question,assistant:r.out});
    return tasks.at(-1);
  }
  const first=await say('小船叫月桂。');
  for(let i=0;i<8;i++){
    const next=await say('涂第'+i+'层颜色。');
    assert.equal(next.id,first.id);
    assert.doesNotMatch(next.text,/月桂|本次通话/);
  }
  const interrupted=await say('这个没播完。',{},false);
  const resumed=await say('刚才说到哪儿了？');
  assert.notEqual(interrupted.id,resumed.id);
  assert(closed.has(interrupted.id));
  assert.match(resumed.text,/月桂.*第7层/);
  assert.doesNotMatch(resumed.text,/没播完/);
  subscriptionPhone.reset();
  const view=await say('看这里。',{subscriptionView:'墙上有橙色的画。',screen:true});
  assert.notEqual(view.id,resumed.id);
  const change=await say('换了一幅。',{subscriptionView:'墙上是蓝色的画。',screen:true});
  assert.equal(change.id,view.id);
  assert.match(change.text,/蓝色的画/);
  assert.match(change.rules,/旧画面只用于回忆/);
  assert.doesNotMatch(change.text,/橙色的画/);
  const waiting=await say('又换了。');
  assert.equal(waiting.id,view.id);
  assert.match(waiting.input[0].text,/"当前画面":null/);
  await say('又翻了一页。',{subscriptionView:'这轮没播完的绿画。',screen:true},false);
  const rebuilt=await say('先前是什么颜色？',{subscriptionView:'现在挂了一幅白画。',screen:true});
  assert.notEqual(rebuilt.id,change.id);
  assert.match(rebuilt.input[0].text,/旧画面.*橙色的画.*蓝色的画/);
  assert.match(rebuilt.input[1].text,/当前画面.*白画/);
  assert.doesNotMatch(rebuilt.text,/绿画|又翻了一页/);
  subscriptionPhone.reset();
  assert(closed.has(rebuilt.id));
  const audio=await say('关掉画面继续。');
  assert.notEqual(audio.id,rebuilt.id);
  assert.doesNotMatch(audio.text,/橙色的画|蓝色的画|白画|绿画/);
  history.push({assistant:'天气真好。'});
  const afterAside=await say('是呀。');
  assert.notEqual(afterAside.id,audio.id);
  assert.match(afterAside.text,/天气真好/);
  ac.abort();
  assert(closed.has(afterAside.id));
});

test('concurrent subscriptions never share threads or stale instructions and an aborted turn is discarded',async t=>{
  const {tasks,closed}=mockThreads(t);
  const a=new AbortController(),b=new AbortController();
  const send=forCall(phoneAnswer);
  const one=createPhoneSession(a.signal),two=createPhoneSession(b.signal);
  const ask=(subscriptionPhone,question,ctx={},history=[])=>send('',history,question,{language:'zh',subscriptionPhone,...ctx});
  const first=[{role:'user',content:'你好。'},{role:'assistant',content:'好呀。'}];
  await ask(one,'你好。',{time:'12:01',notes:[{text:'喜欢二胡'}]});
  await ask(two,'你好。',{time:'12:01',notes:[{text:'喜欢二胡'}]});
  assert.notEqual(tasks[0].id,tasks[1].id);
  await ask(one,'你好。',{time:'12:02',notes:[{text:'喜欢小提琴'}]},first);
  assert.notEqual(tasks[2].id,tasks[0].id);
  assert.doesNotMatch(tasks[2].text,/二胡/);
  await ask(one,'你好。',{language:'ja',time:'12:03',notes:[{text:'喜欢小提琴'}]},[...first,...first]);
  assert.notEqual(tasks[3].id,tasks[2].id);
  assert.notEqual(tasks[3].rules,tasks[2].rules);
  a.abort();
  assert(!closed.has(tasks[1].id));
  const job=new AbortController();
  const pending=ask(two,'等待中',{time:'12:05',notes:[{text:'喜欢二胡'}],signal:job.signal},first);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(tasks.at(-1).id,tasks[1].id);
  job.abort();
  await assert.rejects(pending,{name:'AbortError'});
  assert(closed.has(tasks[1].id));
  await ask(two,'继续。',{},first);
  assert.notEqual(tasks.at(-1).id,tasks[1].id);
  assert.doesNotMatch(tasks.at(-1).text,/等待中/);
  b.abort();
  await assert.rejects(ask(two,'已挂断'),{name:'AbortError'});
});
