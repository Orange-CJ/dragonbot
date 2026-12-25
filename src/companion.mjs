import {join} from 'node:path';
import {limits} from './memory/context.mjs';
import {looksSecret} from './memory/guards.mjs';

export const primary='astra';
export const defaultModel='gpt-6.3-astra';
export const officialEndpoint='https://api.openai.com/v1';
const idPattern=/^[a-f0-9]{32}$/;
const plain=(value,max)=>typeof value==='string'&&value.length<=max&&value.isWellFormed()&&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)&&!looksSecret(value);
export const modelId=value=>plain(value,180)&&/^[\p{L}\p{N}_.:@/+~-]+$/u.test(value);
export function profileDir(base,id){
  if(id===primary)return base;
  if(typeof id!=='string'||!idPattern.test(id))throw Error('profile id');
  return join(base,'companions',id);
}
export function endpointOf(protocol,value){
  if(protocol==='openai')return officialEndpoint;
  if(!['responses','chat'].includes(protocol)||typeof value!=='string'||value.length>512||
    !/^https?:\/\/[^/]/i.test(value)||/[\s\\?#@]/.test(value)||looksSecret(value))throw Error('endpoint');
  const url=new URL(value);
  if(url.username||url.password||url.protocol!=='https:'&&
    !(url.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(url.hostname)))throw Error('endpoint');
  const path=url.pathname.replace(/\/+$/,'').replace(/\/(?:chat\/completions|responses|models)$/i,'');
  return url.origin+(path||'/v1');
}
// This public description never carries credentials. Every QQ bridge is a
// separate process and reads one profile exactly once, before going online.
export function parseCompanion(settings={}){
  const {id=primary,name='Astra',personality='',voiceStyle='',protocol='openai',
    model=defaultModel,window=0,avatar=''}=settings;
  profileDir('.',id);
  if(!plain(name,24)||!name.trim()||name.trim()==='你'||/[\r\n\t]/.test(name)||!plain(personality,6000)||!plain(voiceStyle,2400)||
     !modelId(model)||!Number.isSafeInteger(window)||window!==0&&(window<8192||window>2000000)||
     typeof avatar!=='string'||!['','silver','off'].includes(avatar)&&!/^[a-f0-9]{64}$/.test(avatar))throw Error('profile');
  const legacy=id===primary&&name==='Astra'&&!personality.trim();
  return Object.freeze({id,name:name.trim(),legacy,personality:personality.trim(),voiceStyle:voiceStyle.trim(),
    protocol,model,window,avatar,endpoint:endpointOf(protocol,settings.endpoint)});
}
export let companion=parseCompanion();
let loaded=false;
export function installCompanion(settings){
  if(loaded)throw Error('profile already active');
  companion=parseCompanion(settings);
  loaded=true;
  return companion;
}
export function contextPolicy(profile){
  if(!profile.window&&profile.protocol==='openai'&&profile.model===defaultModel)return limits;
  const window=profile.window||32768;
  return {...limits,window,maxInput:window,reserve:Math.min(8192,Math.floor(window/4)),
    batchTokens:Math.min(limits.batchTokens,Math.floor(window*0.45)),estimated:true};
}
