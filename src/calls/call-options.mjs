// Personal voice files, paths and hashes stay on the PC.
export const callRanges=Object.freeze({
  callMinutes:Object.freeze({min:1,max:60}),
  inviteMinutes:Object.freeze({min:1,max:1440}),
  topicQuiet:Object.freeze({min:3,max:60}),
  topicInterval:Object.freeze({min:15,max:300}),
  topicCooldown:Object.freeze({min:0,max:600})
});
export const defaults=Object.freeze({
  callMinutes:15,inviteMinutes:5,topicsEnabled:true,topicIdeas:false,topicQuiet:6,topicInterval:30,topicCooldown:30,
  callSound:'ja',ttsZh:'iro',ttsJa:'iro'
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
  return !!voice&&(voice.language===undefined||voice.language===language);
}
export function acceptsCallOption(name,value,voices=[]){
  if(typeof name!=='string')return false;
  if(Object.hasOwn(callRanges,name)){
    const {min,max}=callRanges[name];
    return Number.isSafeInteger(value)&&value>=min&&value<=max;
  }
  if(name==='callSound')return ['ja','zh','native','vc'].includes(value);
  if(name==='topicsEnabled'||name==='topicIdeas')return typeof value==='boolean';
  if(name==='ttsZh'||name==='ttsJa')
    return voices.some(v=>v.id===value&&supportsVoiceLanguage(v,name==='ttsJa'?'ja':'zh'));
  return false;
}
export function callOptions(data,voices){
  const prefs={...defaults};
  for(const name of Object.keys(prefs)){
    if(acceptsCallOption(name,data?.[name],voices))prefs[name]=data[name];
  }
  return prefs;
}

const retryMs=Object.freeze([30000,90000,180000]);
export function topicPolicy(prefs={},duration=defaultDuration){
  const {topicsEnabled,topicIdeas,topicQuiet,topicInterval,topicCooldown}=callOptions(prefs);
  const intervalMs=topicInterval*1000;
  return {enabled:topicsEnabled,ideas:topicIdeas,quietMs:topicQuiet*1000,intervalMs,cooldownMs:topicCooldown*1000,retryMs,sceneGapMs:60000,
    limit:Math.ceil(Math.min(duration,longestDuration)/intervalMs)};
}
