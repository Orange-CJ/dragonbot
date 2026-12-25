import { QQBot } from '@tencent-connect/qqbot-nodejs';
import { startQrConnect } from '@tencent-connect/qqbot-connector';
import {createBili} from './bilibili/bili.mjs';
import QRCode from 'qrcode-terminal/vendor/QRCode/index.js';
import levels from 'qrcode-terminal/vendor/QRCode/QRErrorCorrectLevel.js';
import { createInterface } from 'node:readline';
import { createCalls } from './calls/live.mjs';
import {openPhoneSettings,phoneControl} from './calls/phone-tunnel.mjs';
import {probeFixed} from './calls/live-tunnel.mjs';
import {openAvatarStudio} from './calls/avatar-studio.mjs';
import { readSilver,readFrost,readSugar } from './calls/voice-settings.mjs';
import {referenceCatalog} from './calls/voice-paths.mjs';
import {rvcCatalog,rvcMenu} from './calls/rvc-settings.mjs';
import {canConvert} from './calls/live-vc-worker.mjs';
import {callRanges} from './calls/call-options.mjs';
import { createDialogue } from './chat/dialogue.mjs';
import { createExa } from './search/exa.mjs';
import { answer,searchWeb,readExa,composeSearch,countInput,summarize,reviewCall,biliModel } from './chat/model.mjs';
import { sendQQ } from './chat/replies.mjs';
import {uploadQQVoice} from './chat/qq-voice.mjs';
import {createVoiceReplies} from './chat/voice-reply.mjs';
import { readPictures } from './chat/vision.mjs';
import { createRecall } from './memory/recall.mjs';
import { openVault } from './memory/vault.mjs';
import { join } from 'node:path';

// The only stdout reader is the GUI. No message text or exception bodies are logged.
const emit=(type,extra={})=>process.stdout.write(JSON.stringify({type,...extra})+'\n');
const key=process.env.OPENAI_API_KEY;
delete process.env.OPENAI_API_KEY;
const recall=createRecall();
let bot, endScan, configure, editMemory, localCall, localBili, disconnect, refreshRvc, active=false, memoryKey, testOnce=false, liveOnce=false;
const folder=join(process.env.LOCALAPPDATA,'AstraQQ');
let studio,phone;
const input=createInterface({input:process.stdin,terminal:false});
const fatal=()=>{emit('failed');setTimeout(()=>process.exit(1),200);};
process.stdout.on('error',()=>process.exit(0));
process.on('uncaughtException',fatal);
process.on('unhandledRejection',fatal);
function matrixOf(link){
  const qr=new QRCode(-1,levels.M);qr.addData(link);qr.make();
  return qr.modules.map(row=>row.map(v=>v?'1':'0').join(''));
}
function showQR(link){
  if(new URL(link).origin!=='https://q.qq.com')throw new Error('Unexpected QR host');
  emit('qr',{matrix:matrixOf(link)});
}
function bind(){
  endScan=startQrConnect({
    onQrDisplayed:showQR, onQrExpired:()=>emit('refresh'),
    onSuccess:items=>{
      const item=items[0];
      if(!item?.appId||!item?.appSecret)return emit('badScan');
      const login={appId:item.appId,appSecret:item.appSecret,userOpenid:item.userOpenid||''};
      emit('vault',{login});
      connect(login);
    },
    onFailure:()=>emit('badScan')
  },{displayQrCodeToConsole:false});
}
function connect(login){
  emit('connecting');
  bot=new QQBot({appId:String(login.appId),appSecret:login.appSecret,markdownSupport:false});
  const exa=createExa();
  const bili=createBili({
    exa,model:job=>biliModel(key,job),
    open:id=>openVault(folder,memoryKey,'bili-account:'+login.appId,id),
    notify:({qrURL,...visible})=>emit('biliState',{...visible,...(qrURL?{matrix:matrixOf(qrURL)}:{})})
  });
  const ttsVoices=referenceCatalog();
  const rvc=rvcCatalog();
  // Private one-time panel message. Never add the file catalog to call
  // context, status.json, model instructions or the phone API.
  emit('callMenu',{ranges:callRanges,voices:ttsVoices,rvc:rvcMenu(rvc)});
  const voiceReplies=createVoiceReplies({upload:(target,clip)=>uploadQQVoice(bot,target,clip),
    onPhase:phase=>emit('qqSpeech',{phase})});
  let calls;
  phone=phoneControl({settings:openPhoneSettings(folder,memoryKey,login.appId),probe:probeFixed,
    busy:()=>!!calls?.busy,notify:data=>emit('phoneTunnel',data)});
  void phone.handle({action:'read'});
  const dialogue=createDialogue({bili,voiceReplies,rvc,canConvert,ttsVoices:ttsVoices.map(({id,language})=>({id,language})),
    owner:login.userOpenid,recall,silverVoice:readSilver(folder),frostVoice:readFrost(folder),sugarVoice:readSugar(folder),
    voiceFactory:hooks=>calls=createCalls({key,...hooks,phoneRoute:phone.route,prewarm:true,onStatus:(phase,url,local,expiresAt)=>{
      if(phase==='opening')voiceReplies.call(true);
      if(['ended','expired','failed'].includes(phase))voiceReplies.call(false);
      // Only the panel's private pipe receives the loopback capability.
      if(local?.desktop)emit('liveStatus',{phase,desktop:true,video:local.video,
        ...(local.portUnavailable?{portUnavailable:true}:{}),...(url?{localUrl:url,expiresAt}:{})});
      else emit('liveStatus',{phase,...(local?.fixed?{fixed:true,phoneIssue:local.phoneIssue}:{}),
        ...(url?{matrix:matrixOf(url),expiresAt}:{})});
    }}),
    setOwner:id=>{login.userOpenid=id;emit('vault',{login});},
    send:(target,txt,seq)=>sendQQ(bot,target,txt,seq),
    openStorage:id=>openVault(folder,memoryKey,login.appId,id),
    readImages:items=>readPictures(items,{token:()=>bot.api.getToken()}),
    ask:(hist,txt,context)=>answer(key,hist,txt,context),
    count:(hist,txt,context)=>countInput(key,hist,txt,context),
    summarize:(prior,turns)=>summarize(key,prior,turns),
    reviewCall:input=>reviewCall(key,input),
    search:(query,time,style)=>searchWeb(key,query,time,style),
    exa,readExa:(query,time,style,pages)=>readExa(key,query,time,style,pages),
    composeSearch:input=>composeSearch(key,input),
    publishSources:items=>emit('sources',{items}),report:emit
  });
  configure=dialogue.configure;
  editMemory=dialogue.editMemory;
  refreshRvc=dialogue.refreshRvc;
  localCall=dialogue.localCall;
  localBili=dialogue.localBili;
  disconnect=dialogue.disconnect;
  function connected(){
    dialogue.ready();
    if(liveOnce){
      liveOnce=false;
      void dialogue.inviteOwnerOnce().catch(()=>emit('liveDelivery',{delivery:'unconfirmed'}));
    }
    if(testOnce){
      testOnce=false;
      void dialogue.tick({test:true});
    }
  }
  bot.on('ready',connected);
  bot.on('resumed',connected);
  bot.on('disconnected',ev=>{
    dialogue.disconnect();
    emit(ev?.willReconnect?'retry':'disconnected');
  });
  setInterval(()=>{void dialogue.tick();void dialogue.publicTick()?.catch(()=>{});},60000).unref();
  bot.on('error',()=>emit('retry'));
  bot.on('message',(_ctx,msg)=>dialogue.handle(msg));
  bot.start().catch(e=>emit(e?.code==='GATEWAY_FATAL_CLOSE'?'blocked':'badLogin'));
}
input.on('line',async line=>{
  if(active){
    // The panel escapes Unicode on stdin. Allow one full exchange only on the
    // private memory channel; other controls keep their original bounds.
    if(line.length>100000)return;
    let item;
    try{item=JSON.parse(line);}catch{return;}
    if(item?.type==='memory'){
      if(!Number.isSafeInteger(item.request)||item.request<1)return;
      let response;
      try{response=editMemory?.(item)??{result:'offline'};}catch{response={result:'error'};}
      emit('memoryResult',{request:item.request,...response});
      return;
    }
    if(line.length>8192)return;
    if(item?.type==='phoneTunnel'){
      if(phone)await phone.handle(item);
      else emit('phoneTunnel',{result:'offline'});
      return;
    }
    if(line.length>160)return;
    if(item?.type==='avatarStudio'){
      try{
        if(!studio||studio.closed)studio=await openAvatarStudio();
        emit('avatarStudio',{localUrl:studio.url});
      }catch{emit('avatarStudio');}
      return;
    }
    if(item?.type==='refreshRvc'&&refreshRvc){
      const catalog=rvcCatalog();
      emit('rvcMenu',{rvc:rvcMenu(catalog),...refreshRvc(catalog)});
      return;
    }
    if(item?.type==='bili'&&['login','cancel','logout','resume'].includes(item.action)){
      await localBili?.(item.action);return;
    }
    if(item?.type==='call'&&['new','end','desktop-voice','desktop-video'].includes(item.action)){
      const accepted=await localCall?.(item.action);
      if(!accepted&&item.action.startsWith('desktop-'))emit('desktopDeclined');
      return;
    }
    if(item?.type!=='preference')return;
    const reason=configure?.(item.name,item.value)??'unavailable';
    if(reason!=='ok')emit('preferenceError',{reason});
    return;
  }
  active=true;
  const config=JSON.parse(line);
  const {login}=config;
  memoryKey=Buffer.from(config.memoryKey,'base64');
  if(memoryKey.length!==32)return emit('memoryError');
  liveOnce=config.liveOnce===true&&!!login?.userOpenid;
  testOnce=!liveOnce&&config.testOnce===true && !!login?.userOpenid;
  if(!key)return emit('noKey');
  await recall.warm();
  if(login?.appId&&login?.appSecret) connect(login); else bind();
});
input.on('close',()=>{
  phone?.cancel();
  studio?.close();
  disconnect?.();endScan?.();bot?.stop();
  // Give the live sideband a brief chance to flush session.close.
  setTimeout(()=>process.exit(0),350).unref();
});
