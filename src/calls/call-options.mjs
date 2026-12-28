import {modelFor} from './tts-models.mjs';
import {asrManifest,senseAsr,defaultSenseLanguage,validSenseLanguage} from './local-asr.mjs';
import {defaultModel} from '../companion.mjs';

// Only explicit choices use a dedicated OpenAI transport. Existing profiles
// keep their previous route, including compatible chat endpoints.
const translators=Object.freeze({
  'gpt-6-luna':{name:'GPT-6 Luna',hint:'出字幕快，费用较低。'},
  'gpt-6.1-terra':{name:'GPT-6.1 Terra',hint:'人称容易翻反时可以试试，速度稍慢。'},
  'gpt-6.3-astra':{name:'GPT-6.3 Astra',hint:'适合复杂语境，耗时和费用较高。'}
});
export const officialTranslator=id=>typeof id==='string'&&Object.hasOwn(translators,id);
export function automaticTranslator(profile){
  if(profile.auxSource&&profile.auxSource!=='api')return null;
  if(profile.auxModel)return profile.auxModel;
  if(profile.auxSource==='api'&&profile.chatSource!=='api')return 'gpt-6-luna';
  if(profile.chatSource==='subscription')return null;
  return profile.protocol==='openai'&&[defaultModel,'gpt-6-luna'].includes(profile.model)?'gpt-6-luna':null;
}
export function captionMenu(profile){
  const source=profile.auxSource??profile.callSource;
  if(!profile.legacyCaption&&(source==='subscription'||profile.auxModel)){
    const name=source==='subscription'?profile.subscriptionCallModel||'ChatGPT 订阅':profile.auxModel;
    return [{id:'auto',name,hint:'跟随通话辅助模型，可在「伙伴管理 → 模型与密钥」更改。'}];
  }
  const id=automaticTranslator(profile);
  const hint=profile.chatSource==='subscription'?'跟随聊天模型，使用 ChatGPT 订阅。':
    id?'当前使用 GPT-6 Luna，出字幕快，费用较低。':'跟随聊天模型，仅参考最近两轮和本轮对话。';
  return [{id:'auto',name:'自动',hint},...Object.entries(translators).map(([id,info])=>({id,...info}))];
}

// Personal voice files, paths and hashes stay on the PC.
export const callRanges=Object.freeze({
  callMinutes:Object.freeze({min:1,max:60}),
  inviteMinutes:Object.freeze({min:1,max:1440}),
  asrPauseMs:Object.freeze({min:100,max:5000,unit:'毫秒'}),
  sightActive:Object.freeze({min:1,max:300,decimals:1}),
  sightIdle:Object.freeze({min:1,max:300,decimals:1}),
  topicQuiet:Object.freeze({min:3,max:60}),
  topicInterval:Object.freeze({min:15,max:300}),
  topicCooldown:Object.freeze({min:0,max:600})
});
export const defaults=Object.freeze({
  callMinutes:15,inviteMinutes:5,topicsEnabled:true,topicIdeas:false,topicQuiet:6,topicInterval:30,topicCooldown:30,
  sightActive:2.5,sightIdle:6,
  callSound:'ja',captionModel:'auto',ttsZh:'whale',ttsJa:'iro',
  asrModel:senseAsr,senseLanguage:defaultSenseLanguage,asrPauseMs:600
});
export const defaultInviteMs=defaults.inviteMinutes*60000;
export const maxInviteMs=callRanges.inviteMinutes.max*60000;
export const defaultDuration=defaults.callMinutes*60000;
export const longestDuration=callRanges.callMinutes.max*60000;

// Keep per-minute limits. Longer sessions get proportionally more room for
// completed turns, translated subtitles and local speech segments.
export const sessionBudget=(standard,duration=defaultDuration)=>
  Math.ceil(standard*Math.max(1,Math.min(duration,longestDuration)/defaultDuration));

export function supportsVoiceLanguage(voice,language){
  return !!modelFor(voice,language);
}
export function acceptsCallOption(name,value,voices=[]){
  if(typeof name!=='string')return false;
  if(Object.hasOwn(callRanges,name)){
    const {min,max,decimals=0}=callRanges[name];
    return Number.isFinite(value)&&value>=min&&value<=max&&Number.isSafeInteger(value*10**decimals);
  }
  if(name==='captionModel')return value==='auto'||officialTranslator(value);
  if(name==='asrModel')return !!asrManifest(value);
  if(name==='senseLanguage')return validSenseLanguage(value);
  if(name==='callSound')return ['ja','zh','native','vc'].includes(value);
  if(name==='topicsEnabled'||name==='topicIdeas')return typeof value==='boolean';
  if(name==='ttsZh'||name==='ttsJa')
    return voices.some(v=>v.id===value&&supportsVoiceLanguage(v,name==='ttsJa'?'ja':'zh'));
  return false;
}
// Snapshot the two intervals with the invitation. The audio-only relay
// adapter uses stills. The realtime API keeps its existing video track.
export function sightPolicy(prefs){
  const ms=key=>Math.round((acceptsCallOption(key,prefs?.[key])?prefs[key]:defaults[key])*1000);
  return {activeMs:ms('sightActive'),idleMs:ms('sightIdle')};
}
export function callOptions(data,voices){
  const prefs={...defaults};
  for(const name of Object.keys(prefs)){
    if(acceptsCallOption(name,data?.[name],voices))prefs[name]=data[name];
    else if(name==='ttsJa'||name==='ttsZh'){
      if(data?.[name]==='')prefs[name]='';
      else if(voices&&(name==='ttsZh'||voices.some(v=>v.id===defaults[name]))&&
              !acceptsCallOption(name,defaults[name],voices)){
        // The preset may be hidden, restricted or missing its engine.
        const lang=name==='ttsJa'?'ja':'zh';
        prefs[name]=voices.find(v=>supportsVoiceLanguage(v,lang))?.id??'';
      }
    }
  }
  return prefs;
}

// A deliberate removal from one or both menus is different from a WAV going
// temporarily offline. Keep pinned QQ speakers independent and @call linked.
// An empty selection is retried when the language gets its first voice.
export function replaceRemovedVoices(data,voices,removed,queued){
  const patch={};
  for(const key of ['ttsJa','ttsZh']){
    const language=key==='ttsJa'?'ja':'zh';
    const first=voices.find(v=>supportsVoiceLanguage(v,language))?.id??'';
    const qq=key==='ttsJa'?'qqTtsJa':'qqTtsZh';
    for(const field of [key,qq]){
      const prior=data[field]??(field===key?defaults[key]:'@call');
      if(prior==='@call')continue;
      const change=queued?.[field];
      const deferred=change?.from===prior;
      if(!deferred&&prior!==''){
        // A new companion may start after the default speaker was restricted.
        // An absent WAV, unlike a listed but incompatible voice, may return.
        const listed=voices.find(v=>v.id===prior);
        const initialChinese=field==='ttsZh'&&data[field]==null&&!listed&&first;
        if(!initialChinese&&(listed?supportsVoiceLanguage(listed,language):prior!==removed))continue;
      }
      const next=deferred&&acceptsCallOption(key,change.to,voices)?change.to:first;
      if(prior!==next)patch[field]=next;
    }
  }
  return patch;
}

const retryMs=Object.freeze([30000,90000,180000]);
export function topicPolicy(prefs={},duration=defaultDuration){
  const {topicsEnabled,topicIdeas,topicQuiet,topicInterval,topicCooldown}=callOptions(prefs);
  const intervalMs=topicInterval*1000;
  return {enabled:topicsEnabled,ideas:topicIdeas,quietMs:topicQuiet*1000,intervalMs,cooldownMs:topicCooldown*1000,retryMs,sceneGapMs:60000,
    limit:Math.ceil(Math.min(duration,longestDuration)/intervalMs)};
}
