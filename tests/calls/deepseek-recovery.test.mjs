import test from 'node:test';
import assert from 'node:assert/strict';
import {installCompanion} from '../../src/companion.mjs';
import {phoneAnswer} from '../../src/chat/model.mjs';
import {configureProvider,forCall} from '../../src/chat/provider.mjs';
import {history} from '../../src/memory/memory.mjs';

installCompanion({id:'d'.repeat(32),name:'小蓝',personality:'虚构的伙伴',voiceStyle:'轻快',
  chatSource:'api',callSource:'deepseek',auxSource:'api',auxModel:'other-fixture'});
configureProvider('',undefined,'fixture');
const previous=history([{user:'猫猫叫什么？',assistant:'它叫蓝莓。'}]);
const ask=forCall(phoneAnswer);
const reply=ctx=>ask('',previous,'那它几岁了？',{language:'ja',...ctx});
const line={out:'两岁啦。',ja:'二歳だよ。',tone:'warm',searchQuery:''};
const result=text=>Response.json({status:'completed',output_text:typeof text==='string'?text:JSON.stringify(text),
  usage:{total_tokens:17,input_tokens:12,input_tokens_details:{cached_tokens:5,cache_write_tokens:2}}});

function simulate(t,respond){
  const requests=[];
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    const body=JSON.parse(init.body);
    requests.push(body);
    assert.equal(url,'https://api.deepseek.com/responses');
    assert.equal(body.model,'deepseek-flash');
    assert.equal(body.text.format.name,'astra_phone_reply');
    return respond(requests.length);
  });
  return requests;
}

for(const [name,bad] of [['prose','两岁了呀。'],['missing kana',{...line,ja:'二岁。'}]]){
  test('DeepSeek repairs '+name+' once on the call model with quoted history and no animation request',async t=>{
    const requests=simulate(t,n=>result(n===1?bad:line));
    const response=await reply({});
    assert.equal(response.ja,line.ja);
    assert.equal(response.out,line.out);
    assert.equal(response.tokens,34);
    assert.deepEqual(response.usage,{input:24,cached:10,written:4});
    assert.equal(requests.length,2);
    assert.ok(!requests[0].text.format.schema.required.includes('reaction'));
    assert.ok(!Object.hasOwn(requests[1].text.format.schema.properties,'reaction'));
    assert.ok(!JSON.stringify(requests[1].input).includes(bad.ja??bad));
    for(const {input} of requests){
      assert.ok(!input.some(m=>m.role==='assistant'));
      const background=JSON.stringify(input.filter(m=>m.role==='user'));
      for(const turn of previous)assert.ok(background.includes(turn.content));
      assert.ok(background.includes('那它几岁了？'));
    }
  });
}

test('two unusable DeepSeek replies end the turn with a format error, not a retry loop',async t=>{
  const requests=simulate(t,()=>result('not JSON'));
  await assert.rejects(reply({language:'zh'}),{code:'call_format'});
  assert.equal(requests.length,2);
});

test('search plans and deliberate silence allow empty speech without a retry',async t=>{
  const requests=simulate(t,n=>result({out:'',ja:'',tone:'quiet',searchQuery:n===1?'猫的年龄':''}));
  assert.equal((await reply({web:{plan:true}})).searchQuery,'猫的年龄');
  assert.equal((await reply({proactive:true,audioOnly:true})).out,'');
  assert.equal(requests.length,2);
});

for(const [name,response,proactive=false] of [
  ['HTTP failure',()=>Response.json({error:{}},{status:503})],
  ['truncated output',()=>Response.json({status:'incomplete',output_text:'{'})],
  ['refusal',()=>Response.json({status:'completed',output:[{type:'message',content:[{type:'refusal',refusal:'declined'}]}]})],
  ['cancelled turn',ac=>{ac.abort();return result('discarded');}],
  ['broken proactive reply',()=>result('not JSON'),true]
]){
  test('DeepSeek skips retries on '+name,async t=>{
    const ac=new AbortController();
    const requests=simulate(t,()=>response(ac));
    await assert.rejects(reply({signal:ac.signal,proactive,audioOnly:proactive}));
    assert.equal(requests.length,1);
  });
}
