// The desktop owns these values. A browser receives the timing for one
// invitation only. Personal voice names, paths and hashes stay on the PC.
export const callChoices=Object.freeze({
  callMinutes:[1,5,10,15,20,25,30,45,60],
  topicQuiet:[3,6,10,15,20,30,60],
  topicInterval:[15,20,30,45,60,90,120,180,300],
  topicCooldown:[0,15,30,45,60,90,120,180,300,600]
});
export const defaults=Object.freeze({
  callMinutes:15,topicsEnabled:true,topicQuiet:6,topicInterval:30,topicCooldown:30,
  ttsZh:'iro',ttsJa:'iro'
});
export const defaultDuration=defaults.callMinutes*60000;
export const longestDuration=Math.max(...callChoices.callMinutes)*60000;

// Keep per-minute limits. Longer sessions get proportionally more room for
// completed turns, translated subtitles and local speech segments.
export const sessionBudget=(standard,duration=defaultDuration)=>
  Math.ceil(standard*Math.max(1,Math.min(duration,longestDuration)/defaultDuration));

export function acceptsCallOption(name,value,voices=[]){
  if(typeof name!=='string')return false;
  if(Object.hasOwn(callChoices,name))return callChoices[name].includes(value);
  if(name==='topicsEnabled')return typeof value==='boolean';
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

export function topicPolicy(prefs={},duration=defaultDuration){
  const {topicsEnabled,topicQuiet,topicInterval,topicCooldown}=callOptions(prefs);
  const intervalMs=topicInterval*1000;
  return {enabled:topicsEnabled,quietMs:topicQuiet*1000,intervalMs,cooldownMs:topicCooldown*1000,
    limit:Math.ceil(Math.min(duration,longestDuration)/intervalMs)};
}
