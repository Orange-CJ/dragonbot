import {installCompanion,companion,contextPolicy,profileDir} from './companion.mjs';
import {configureProvider} from './chat/provider.mjs';
import {loadAvatar} from './calls/avatar.mjs';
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
import {installReferenceLibrary,referenceCatalog} from './calls/voice-paths.mjs';
import {openReferenceLibrary} from './calls/voice-import.mjs';
import {rvcCatalog,rvcMenu} from './calls/rvc-settings.mjs';
import {canConvert} from './calls/live-vc-worker.mjs';
import {hasModel} from './calls/live-speech.mjs';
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
let key=process.env.OPENAI_API_KEY;
delete process.env.OPENAI_API_KEY;
const recall=createRecall();
let bot, endScan, configure, editMemory, localCall, localBili, disconnect, refreshRvc, active=false, memoryKey, testOnce=false, liveOnce=false;
let folder=join(process.env.LOCALAPPDATA,'AstraQQ'),pendingLogin,pendingChoices,confirmBinding=false;
let studio,phone,voiceLibrary,importVoice,voiceReplies;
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
function offerBinding(login){
  pendingLogin=login;
  pendingChoices=null;
  emit('binding',{login});
}
function bind(){
  endScan=startQrConnect({
    onQrDisplayed:showQR, onQrExpired:()=>emit('refresh'),
    onSuccess:items=>{
      const choices=new Map();
      for(const item of items??[]){
        const appId=String(item?.appId??'');
        if(!/^[a-zA-Z0-9_-]{1,64}$/.test(appId)||!item?.appSecret)continue;
        choices.set(appId,{appId,appSecret:item.appSecret,userOpenid:item.userOpenid||''});
      }
      if(!choices.size)return emit('badScan');
      if(confirmBinding&&choices.size>1){
        pendingChoices=choices;
        return emit('chooseBot',{apps:[...choices.keys()]});
      }
      const login=choices.values().next().value;
      if(confirmBinding){
        offerBinding(login);
      }else{
        emit('vault',{login});
        connect(login);
      }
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
  const ttsOptions=ttsVoices.map(({id,language})=>({id,language}));
  importVoice=req=>{
    const outcome=voiceLibrary.ingest(req,ttsVoices.filter(v=>!v.imported));
    if(outcome.result==='ok'){
      const voices=referenceCatalog();
      ttsOptions.splice(0,ttsOptions.length,...voices.map(({id,language})=>({id,language})));
      emit('voiceMenu',{voices});
      dialogue.refreshVoices();
    }
    return outcome;
  };
  const rvc=rvcCatalog();
  // Private one-time panel message. Never add the file catalog to call
  // context, status.json, model instructions or the phone API.
  emit('callMenu',{ranges:callRanges,voices:ttsVoices,rvc:rvcMenu(rvc),engines:{ja:hasModel('ja'),zh:hasModel('zh')}});
  voiceReplies=createVoiceReplies({upload:(target,clip)=>uploadQQVoice(bot,target,clip),
    onPhase:phase=>emit('qqSpeech',{phase})});
  let calls;
  phone=phoneControl({settings:openPhoneSettings(folder,memoryKey,login.appId),probe:probeFixed,
    busy:()=>!!calls?.busy,notify:data=>emit('phoneTunnel',data)});
  void phone.handle({action:'read'});
  const dialogue=createDialogue({bili,voiceReplies,rvc,canConvert,contextPolicy:contextPolicy(companion),ttsVoices:ttsOptions,
    owner:login.userOpenid,recall,silverVoice:readSilver(folder),frostVoice:readFrost(folder),sugarVoice:readSugar(folder),
    voiceFactory:!key?undefined:hooks=>calls=createCalls({key,...hooks,phoneRoute:phone.route,prewarm:true,
      companionName:companion.name,avatar:()=>loadAvatar(undefined,companion.avatar),
      ...(!companion.legacy?{artwork:()=>null}:{}),
      onStatus:(phase,url,local,expiresAt)=>{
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
    if(item?.type==='selectBot'&&pendingChoices){
      const login=pendingChoices.get(item.appId);
      if(login)offerBinding(login);
      return;
    }
    if(item?.type==='confirmBinding'&&pendingLogin){
      const login=pendingLogin;
      pendingLogin=null;
      if(item.accepted===true)connect(login);
      return;
    }
    if(item?.type==='memory'){
      if(!Number.isSafeInteger(item.request)||item.request<1)return;
      let response;
      try{response=editMemory?.(item)??{result:'offline'};}catch{response={result:'error'};}
      emit('memoryResult',{request:item.request,...response});
      return;
    }
    if(line.length>8192)return;
    if(item?.type==='import'||item?.type==='export'){
      if(!Number.isSafeInteger(item.request)||item.request<1||!['preview','apply'].includes(item.action))return;
      let response;
      try{
        if(item.kind==='memory')response=editMemory?.(item);
        if(item.type==='import'&&item.kind==='voice')response=importVoice?.(item);
      }catch{response={result:'file'};}
      emit('importResult',{request:item.request,...(response??{result:'offline'})});
      return;
    }
    if(item?.type==='phoneTunnel'){
      if(phone)await phone.handle(item);
      else emit('phoneTunnel',{result:'offline'});
      return;
    }
    if(line.length>160)return;
    if(item?.type==='audition'){
      if(item.cancel===true){voiceReplies?.cancelAudition();return;}
      if(!Number.isSafeInteger(item.request)||item.request<1||typeof item.voiceId!=='string'||
         !/^[a-z][a-z0-9_-]{0,30}$/.test(item.voiceId)||!['ja','zh'].includes(item.language))return;
      let result;
      try{result=await voiceReplies?.audition(item.language,item.voiceId);}catch{}
      emit('auditionResult',{request:item.request,...(result??{result:'failed'})});
      return;
    }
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
  try{
    installCompanion(config.profile);
    folder=profileDir(folder,companion.id);
    voiceLibrary=openReferenceLibrary(folder);
    installReferenceLibrary(voiceLibrary);
    confirmBinding=config.confirmBinding===true;
    if(config.openaiKey!==undefined)key=config.openaiKey;
    if(typeof key!=='string'&&key!=null||key&&!/^[\x21-\x7e]{1,4096}$/.test(key))throw Error('credential');
    configureProvider(config.customKey);
  }catch{return emit('invalidProfile');}
  memoryKey=Buffer.from(config.memoryKey,'base64');
  if(memoryKey.length!==32)return emit('memoryError');
  liveOnce=config.liveOnce===true&&!!login?.userOpenid;
  testOnce=!liveOnce&&config.testOnce===true && !!login?.userOpenid;
  if(!key&&companion.protocol==='openai')return emit('noKey');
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
