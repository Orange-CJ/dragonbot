// Only the chosen language and timing are public to the invitation.
// Personal voice names, paths and hashes stay on the PC.
export const rvcLanguages=Object.freeze([
  ['ja','日语'],['zh','中文'],['en','英语'],['ko','韩语'],['fr','法语'],
  ['es','西班牙语'],['de','德语'],['it','意大利语'],['pt','葡萄牙语'],['ru','俄语']
].map(([id,name])=>Object.freeze({id,name})));
// Keep the existing Japanese behaviour for previously saved profiles.
export const rvcLanguage=id=>rvcLanguages.find(item=>item.id===id)??rvcLanguages[0];

export const callRanges=Object.freeze({
  callMinutes:Object.freeze({min:1,max:60}),
  topicQuiet:Object.freeze({min:3,max:60}),
  topicInterval:Object.freeze({min:15,max:300}),
  topicCooldown:Object.freeze({min:0,max:600})
});
export const defaults=Object.freeze({
  callMinutes:15,topicsEnabled:true,topicQuiet:6,topicInterval:30,topicCooldown:30,
  ttsZh:'iro',ttsJa:'iro',stopOnHide:true,rvcLanguage:'ja'
});
export const defaultDuration=defaults.callMinutes*60000;
export const longestDuration=callRanges.callMinutes.max*60000;

// Keep per-minute limits. Longer sessions get proportionally more room for
// completed turns, translated subtitles and local speech segments.
export const sessionBudget=(standard,duration=defaultDuration)=>
  Math.ceil(standard*Math.max(1,Math.min(duration,longestDuration)/defaultDuration));

export function acceptsCallOption(name,value,voices=[]){
  if(typeof name!=='string')return false;
  if(Object.hasOwn(callRanges,name)){
    const {min,max}=callRanges[name];
    return Number.isSafeInteger(value)&&value>=min&&value<=max;
  }
  if(name==='topicsEnabled'||name==='stopOnHide')return typeof value==='boolean';
  if(name==='rvcLanguage')return rvcLanguage(value).id===value;
  if(name==='ttsZh'||name==='ttsJa')return voices.some(v=>v.id===value);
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
  const {topicsEnabled,topicQuiet,topicInterval,topicCooldown}=callOptions(prefs);
  const intervalMs=topicInterval*1000;
  return {enabled:topicsEnabled,quietMs:topicQuiet*1000,intervalMs,cooldownMs:topicCooldown*1000,retryMs,sceneGapMs:60000,
    limit:Math.ceil(Math.min(duration,longestDuration)/intervalMs)};
}
