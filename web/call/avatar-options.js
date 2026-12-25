// Shared between the local editor, the on-disk library and the call renderer.
// A profile can describe bounded controls, never a URL, script or prompt.
export const emotions={neutral:'自然',happy:'开心',tender:'温柔',smug:'得意',shy:'害羞',annoyed:'嫌弃',amused:'憋笑',concerned:'担心',surprised:'惊讶'};
export const specials={tail_wag:'摇尾巴',spread_wings:'展开翅膀',bristle:'炸毛'};
export const gestures={nod:'点头',shake:'摇头',tilt:'歪头',look_away:'移开视线',lean:'凑近',...specials};
export const enabledSpecials=raw=>raw?.intensity===0?[]:Object.keys(specials).filter(k=>['param','motion'].includes(raw?.gestures?.[k]?.kind));
export const controls={
  ParamMouthOpenY:'张嘴',ParamMouthForm:'嘴角',ParamEyeLOpen:'左眼开合',ParamEyeROpen:'右眼开合',
  ParamEyeBallX:'左右看',ParamEyeBallY:'上下看',ParamAngleX:'转头',ParamAngleY:'抬头',ParamAngleZ:'歪头',
  ParamBrowLY:'左眉',ParamBrowRY:'右眉',ParamCheek:'脸红',ParamCheekPuff:'鼓脸'
};
const obj=v=>v&&typeof v==='object'&&!Array.isArray(v)?v:{};
const num=(value,min,max,fallback)=>Number.isFinite(value)?Math.min(max,Math.max(min,value)):fallback;
const param=value=>typeof value==='string'&&/^[\p{L}\p{N}_. -]{1,128}$/u.test(value)&&!Object.hasOwn(Object.prototype,value)?value:'';
const frame=(raw,full=false)=>{
  const v=obj(raw);
  return {zoom:num(v.zoom,40,full?100:230,100),x:num(v.x,-65,65,0),y:num(v.y,-65,65,0)};
};
function mapActions(raw,keys,kind){
  const map={};
  for(const key of Object.keys(keys)){
    const a=obj(obj(raw)[key]);
    if(a.kind==='param'&&param(a.id))map[key]={kind:'param',id:a.id,value:num(a.value,-10000,10000,1)};
    if(a.kind===kind&&Number.isSafeInteger(a.index)&&a.index>=0&&a.index<128)map[key]={kind,index:a.index};
    if(a.kind==='off')map[key]={kind:'off'};
  }
  return map;
}
export function profile(raw){
  const v=obj(raw),links={};
  for(const key of Object.keys(controls)){
    const id=param(obj(v.links)[key]);
    if(id)links[key]=id;
  }
  return {view:v.view==='full'?'full':'portrait',portrait:frame(v.portrait),full:frame(v.full,true),
    intensity:num(v.intensity,0,150,100),links,
    expressions:mapActions(v.expressions,emotions,'expression'),gestures:mapActions(v.gestures,gestures,'motion')};
}
export const blend=(x,y,power)=>x+(y-x)*Math.min(1,Math.max(0,power));
export const pulse=s=>Math.sin(Math.PI*s.progress)**2*s.strength;
export function mapping(state,preset){
  const face=preset.expressions[state.expression],act=preset.gestures[state.gesture];
  return {face,act,state:{...state,expression:face?'neutral':state.expression,gesture:act?'none':state.gesture,
    strength:state.strength*preset.intensity/100,power:state.power*preset.intensity/100}};
}
export function overrides(state,settings,expressions,apply){
  const face=settings.expressions[state.expression],act=settings.gestures[state.gesture];
  const power=state.expression==='neutral'?1:state.power*settings.intensity/100;
  if(face?.kind==='expression')for(const p of expressions[face.index]?.params??[])apply(p.id,p.value,power,p.blend);
  if(face?.kind==='param')apply(face.id,face.value,power);
  if(act?.kind==='param'){
    const wag=state.gesture==='tail_wag'&&/sway|angle|swing|wag/i.test(act.id);
    apply(act.id,wag?act.value*Math.sin(state.progress*Math.PI*5):act.value,pulse(state)*settings.intensity/100);
  }
}
// A close portrait can be artistically cropped. Full-body offsets stay inside
// the free margins, even when the canvas changes aspect ratio mid-call.
export function placement(frame,view,w,h,fitW,fitH){
  const x=frame.x/100*w,y=frame.y/100*h;
  if(view!=='full')return [x,y];
  const gapX=Math.max(0,(w-fitW)/2-1),gapY=Math.max(0,(h-fitH)/2-1);
  return [Math.max(-gapX,Math.min(gapX,x)),Math.max(-gapY,Math.min(gapY,y))];
}
