import {test} from 'node:test';
import assert from 'node:assert/strict';
import {QQBot} from '@tencent-connect/qqbot-nodejs';
import {uploadQQVoice} from '../../src/chat/qq-voice.mjs';

const owner={scope:'c2c',targetId:'owner',msgId:'ROBOT1.0_reply=='};
const clip={fmt:'wav',sound:Buffer.from('test bytes only '.repeat(10)).toString('base64'),duration:945};

// Exercise the installed SDK's actual request serializer and ApiError parser
// without any connection, user data, model, audio file or real credential.
function offline(t){
  const requests=[];
  const bot=new QQBot({appId:'fixture',appSecret:'offline-fixture',markdownSupport:false});
  bot.tokenManager.getAccessToken=async()=>'offline';
  const fixture={bot,requests,upload:()=>Response.json({file_info:'ticket=='}),send:()=>Response.json({id:'voice'})};
  t.mock.method(globalThis,'fetch',async(url,{method,body})=>{
    const path=new URL(url).pathname;
    requests.push({method,path,body:JSON.parse(body)});
    if(path.endsWith('/files'))return fixture.upload();
    if(path.endsWith('/messages'))return fixture.send();
    assert.fail('Unexpected request');
  });
  return fixture;
}

for(const fmt of ['wav','mp3']){
  test('QQ '+fmt+' uploads privately and sends only the audio with the original anchor and explicit sequence',async t=>{
    const {bot,requests}=offline(t);
    const target={...owner,eventId:'unused',extra:{msg_seq:44}};
    const ready=uploadQQVoice(bot,target,{...clip,fmt,fileName:'ignored',text:'ignored'});
    target.targetId='other';target.msgId='later';
    const send=await ready;
    assert.deepEqual(requests,[{method:'POST',path:'/v2/users/owner/files',
      body:{file_type:3,file_data:clip.sound,file_name:'reply.'+fmt,srv_send_msg:false}}]);
    const first=send();
    await assert.rejects(send,/already attempted/);
    assert.equal(await first,true);
    assert.deepEqual(requests.slice(1),[{method:'POST',path:'/v2/users/owner/messages',
      body:{msg_type:7,msg_seq:1,msg_id:owner.msgId,media:{file_info:'ticket=='}}}]);
  });
}

test('Unanchored pushes, other scopes and invalid local clips are rejected before any upload',async t=>{
  const {bot,requests}=offline(t);
  for(const target of [null,{}, {...owner,scope:'group'},{...owner,msgId:null,eventId:'alone'},
    ...['',0,'  ','a\nb'].map(msgId=>({...owner,msgId})),
    ...['',false,'../other','a/b','owner?foo','a%2fb'].map(targetId=>({...owner,targetId}))]){
    await assert.rejects(()=>uploadQQVoice(bot,target,clip),/anchor/);
  }
  for(const bad of [null,{}, {...clip,fmt:'txt'},{...clip,fmt:'../a.wav'},
    ...[0,199,25000,NaN,'945'].map(duration=>({...clip,duration})),
    ...[null,'AA==','A'.repeat(3300000),'!'+clip.sound,'https://invalid.example/'+clip.sound].map(sound=>({...clip,sound}))]){
    await assert.rejects(()=>uploadQQVoice(bot,owner,bad),/clip/);
  }
  assert.deepEqual(requests,[]);
});

test('Upload error or absent ticket cannot send a message, and an unused ticket does nothing',async t=>{
  const f=offline(t);
  for(const upload of [()=>Response.json({code:42},{status:400}),()=>{throw Error('offline');},
    ...[null,'',true,'  '].map(file_info=>()=>Response.json({file_info}))]){
    f.upload=upload;
    await assert.rejects(()=>uploadQQVoice(f.bot,owner,clip));
  }
  f.upload=()=>Response.json({file_info:'unused-ticket'});
  await uploadQQVoice(f.bot,owner,clip);
  assert.equal(f.requests.length,7);
  assert.ok(f.requests.every(r=>r.path.endsWith('/files')&&r.body.srv_send_msg===false));
});

test('Definite QQ rejections permit caller-controlled text fallback without retrying the audio',async t=>{
  const f=offline(t);
  for(const status of [400,403,413,415,422]){
    f.send=()=>Response.json({code:304080,message:'invalid media'},{status});
    const send=await uploadQQVoice(f.bot,owner,clip);
    assert.equal(await send(),false);
    await assert.rejects(send,/already attempted/);
  }
  assert.equal(f.requests.length,10);
});

test('A failed connection, duplicate, ambiguous server response or missing receipt never signals safe fallback',async t=>{
  const f=offline(t);
  for(const result of [()=>{throw Error('connection reset');},()=>new Response('<html></html>'),
    ...[408,429,500,503].map(status=>()=>Response.json({code:42},{status})),
    ...[40054005,'50055002'].map(code=>()=>Response.json({code},{status:400})),
    ...[null,'',true,'  '].map(id=>()=>Response.json({id}))]){
    f.send=result;
    const send=await uploadQQVoice(f.bot,owner,clip);
    const count=f.requests.length;
    await assert.rejects(send);
    await assert.rejects(send,/already attempted/);
    assert.equal(f.requests.length,count+1);
  }
});
