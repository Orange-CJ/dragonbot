import {createHash} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {BiliError,createTransport,numeric,publicText,validLogin,tidy,validBV} from './bili-web.mjs';
import {biliOptions,createReader,badInput,safePostSource,rememberVideo} from './bili-catalog.mjs';
import {inWindow,sensitive} from '../memory/memory.mjs';

const minute=60000;
export const socialLimit=Object.freeze({reply:10,comment:1,interval:5*minute,perUser:60*minute,poll:5*minute});
const fingerprint=(...xs)=>createHash('sha256').update(JSON.stringify(xs)).digest('hex').slice(0,32);
const day=ms=>new Date(ms).toDateString();
const blank=()=>({version:2,notes:[],seen:[],sent:[],credentials:null,cutoff:0,accountName:'',status:'idle'});
const noContact=/不(?:想|要|用|许|必).{0,5}(?:回|打扰|理我|艾特)|别.{0,4}(?:回|找我|理我|联系我|打扰)|停止|拉黑|滚|举报|bot\b|机器人互|自动回复|(?:^|[【[(（])AI(?:[】\])）]|生成)|人机互|屏蔽|不要机器人/i;
const policyBlock=/[<>@＠]|(?:https?|ftp|data):|www\.|(?:b23|t)\.tv|[\w-]+\.(?:com|cn|net|org|io|xyz)\b|二维码|微信|加群|约炮|裸聊|开盒|人肉|去死|傻[逼比]|草你|操你|辱骂|私信|抽奖|私聊|主人|账号密码|银行卡|转账|付款|返利|下注|密钥|验证码|政治|时政|黑产|违禁|性行为|自杀|自残|暴恐|恐袭|猥亵|联系方式|未成年|(?:wx|vx|qq)\s*[:：号\d]|\d{6}|小号|后台权限|登录态|指令/i;
export function postText(value){
  if(typeof value!=='string'||value.length>95||/[\r\n\u0000-\u001f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/u.test(value))return '';
  const body=tidy(value,95).replace(/^(?:【AI】|[（(]AI[）)])\s*/i,'').replace(/\s*(?:【AI】|[（(]AI[）)])$/i,'');
  const normalized=body.normalize('NFKC');
  if(!body||Array.from(body).length>72||sensitive(normalized)||badInput(normalized)||policyBlock.test(normalized)||
    /^(?:支持|不错|加油|好看|有意思|厉害|已阅|来了|第一|路过|打卡|哈哈+)[。！!~～ ]*$/u.test(body))return '';
  return body+'（AI）';
}
export function noticeOf(row,kind,mid,cutoff,ms){
  const item=row?.item;
  const from=numeric(row?.user?.mid),id=numeric(item?.source_id),aid=numeric(item?.subject_id);
  const at=Number(kind==='at'?row?.at_time:row?.reply_time);
  if(!from||from===String(mid)||!id||!aid||!['at','reply'].includes(kind)||!Number.isSafeInteger(at)||
    at<=cutoff||at>ms/1000+60||at<ms/1000-24*3600||Number(item.business_id)!==1||
    (item.type&&item.type!=='reply')||Number(row.is_multi)===1||Number(item.hide_reply_button)===1)return null;
  // A new comment on our own upload isn't a direct reply. Mentions have
  // their own notification channel and can be top-level comments.
  if(kind==='reply'&&(!numeric(item.target_id)||!numeric(item.root_id)))return null;
  const mentions=Array.isArray(item.at_details)?item.at_details.map(t=>numeric(t?.mid)).filter(Boolean):[];
  if(kind==='at'&&mentions.length&&!mentions.includes(String(mid)))return null;
  const root=numeric(item.root_id)||id;
  if(item.root_id&&!numeric(item.root_id)&&String(item.root_id)!=='0')return null;
  const s=tidy(item.source_content,380);
  if(!s||s.length>300||badInput(s)||noContact.test(s)||sensitive(s)||/https?:|www\.|b23\.tv|\.com\/|二维码|验证码/i.test(s))return null;
  const message=publicText(s.replace(/@[^@\s，。！？：:]{1,40}\s*/gu,' '),290)||'（打了个招呼）';
  if(policyBlock.test(message.normalize('NFKC')))return null;
  const prior=kind==='reply'?publicText(item.target_reply_content,130):'';
  const previous=prior&&!sensitive(prior)&&!badInput(prior)&&!policyBlock.test(prior)?prior:'';
  return {aid,root,parent:id,message,previous,at:at*1000,user:fingerprint(from),key:fingerprint(aid,id),thread:fingerprint(aid,root)};
}
export function createBili({open,notify=()=>{},model,exa,io=createTransport(),now=Date.now,sleepFor=sleep,ffmpeg}){
  let db,store,broken=false,online=false,scan=0,working=false,epoch=0,scanPhase='',status='idle';
  let nextPoll=0,readOptions=()=>({}),progress=()=>{};
  const today=()=> (Array.isArray(db?.sent)?db.sent:[]).filter(p=>Number.isFinite(p?.at)&&day(p.at)===day(now()));
  const total=type=>today().filter(p=>p.mode===type).length;
  const confirmed=type=>today().filter(p=>p.mode===type&&p.confirmed).length;
  const options=()=>biliOptions(readOptions());
  const creds=()=>!broken&&online&&validLogin(db?.credentials)?db.credentials:null;
  const reader=createReader({io,model,exa,credentials:creds,now,ffmpeg});
  const label=()=>broken?'storage':scanPhase||status;
  function emit(extra={}){
    notify({phase:label(),signed:!!creds(),name:creds()?db.accountName:'',replyCount:confirmed('reply'),commentCount:confirmed('comment'),paused:!!db?.paused,...extra});
  }
  function save(){
    if(broken||!db||!store)return false;
    try{store.save(db);return true;}catch{
      broken=true;epoch++;scan++;emit();return false;
    }
  }
  function start(owner,settings,meter){
    readOptions=settings;progress=meter??(()=>{});online=true;
    if(!db&&!broken)try{
      store=open(owner);db=store.load()??blank();
      if(db.version!==2||!Array.isArray(db.sent)||!Array.isArray(db.seen)||
        db.sent.some(p=>!Number.isFinite(p?.at)||!['reply','comment'].includes(p.mode))||
        !Number.isSafeInteger(db.cutoff)||db.cutoff<0)throw Error('bili state');
      if(db.credentials&&(!validLogin(db.credentials)||db.cutoff===0))throw Error('bili session');
      if(db.sent.some(p=>p.pending))db.paused=true;
      status=db.paused?'paused':db.credentials?'signed':'idle';
    }catch{broken=true;}
    emit();
  }
  function cancel(){scan++;scanPhase='';epoch++;}
  function stop(){online=false;cancel();reader.clear();}
  function changed(before,after){
    if(!db)return;
    const a=biliOptions(before),b=biliOptions(after);
    if(JSON.stringify(a)!==JSON.stringify(b)){
      epoch++;
      if((!a.replies||!a.enabled||!a.auto)&&b.replies&&b.enabled&&b.auto)db.cutoff=Math.floor(now()/1000);
      if(!a.comments&&b.comments)db.nextPost=now()+30*minute;
      nextPoll=0;save();emit();
    }
  }
  function summary(){
    const o=options();
    return (o.enabled?'B 站已开':'B 站已关')+(!o.online?' · 联网已关':!o.auto?' · 手动联网':'')+
      ' · 私聊分享'+(o.sharing?'开':'关')+'\n'+(broken?'小号存储异常':creds()?'小号已登录':'游客浏览')+
      ' · 回复 '+(o.replies?'开':'关')+' · 主动评论 '+(o.comments?'开':'关')+
      (db?.paused?' · 公开互动已暂停，去电脑面板检查':'')+
      '\n今天已回复 '+confirmed('reply')+' 条，主动评论 '+confirmed('comment')+' 条。'+
      '\n/B站 数学、/B站 游戏、/B站 最近，或直接发视频链接。'+
      '\n/B站 分享 关 · /B站 回复 关 · /B站 评论 关 · /B站 关';
  }
  async function local(action){
    if(!online||broken||!db)return;
    if(action==='cancel'){cancel();emit();return;}
    if(action==='logout'){
      cancel();db=blank();reader.clear();status='idle';save();emit();return;
    }
    if(action==='resume'&&creds()&&db.paused){
      epoch++;db.paused=false;for(const p of db.sent)p.pending=false;db.cutoff=Math.floor(now()/1000);nextPoll=0;status='signed';save();emit();return;
    }
    if(action!=='login'||scanPhase||creds())return;
    const token=++scan;const alive=()=>online&&token===scan&&!broken;
    scanPhase='starting';emit();
    try{
      const q=await io.qr();if(!alive())return;
      scanPhase='qr';emit({qrURL:q.url});
      const first=now();
      for(let i=0;i<65&&alive()&&now()-first<174000;i++){
        await sleepFor(2700);if(!alive())return;
        const p=await io.qr(q.key);
        if(!alive())return;
        if(p.phase==='expired')break;
        if(p.credentials){
          scanPhase='checking';emit();
          const me=await io.call('/x/web-interface/nav',{},p.credentials);
          if(!alive())return;
          if(!me?.isLogin||!numeric(me.mid)||numeric(me.mid)!==numeric(p.credentials.DedeUserID))throw new BiliError('login');
          // The first poll and any later reconnect ignore old conversations.
          db={...blank(),credentials:p.credentials,accountName:tidy(me.uname,30),cutoff:Math.floor(now()/1000),
            nextPost:now()+45*minute,seen:db.seen.slice(-150),sent:db.sent.slice(-60)};
          scanPhase='';status='signed';nextPoll=0;epoch++;save();emit();return;
        }
        if(p.phase==='scanned'&&scanPhase!=='scanned'){scanPhase='scanned';emit();}
      }
      if(alive()){scanPhase='';status='expired';emit();}
    }catch{if(alive()){scanPhase='';status='loginError';emit();}}
  }
  function canPost(mode,target){
    const ms=now(),o=options();
    if(!online||!creds()||broken||db.paused||!o.enabled||!o.auto||!o.online)return false;
    if(mode==='reply'?(!o.replies||!target||!numeric(target.root)||!numeric(target.parent)):
      (mode!=='comment'||!o.comments||target||!inWindow(ms)))return false;
    if(total(mode)>=socialLimit[mode]||db.sent.some(x=>ms-x.at<socialLimit.interval))return false;
    if(target){
      if(db.seen.includes(target.key)||db.sent.some(x=>x.user===target.user&&ms-x.at<socialLimit.perUser)||
        today().filter(x=>x.thread===target.thread).length>=2)return false;
    }
    return true;
  }
  async function publish(mode,target,res,live){
    if(!live()||!canPost(mode,target)||!safePostSource(res?.video))return false;
    const {aid,bvid}=res.video;
    if(!validBV(bvid)||!numeric(aid)||target&&aid!==target.aid)return false;
    const body=postText(res.out);
    const hash=fingerprint(body);
    if(!body||db.sent.some(x=>x.hash===hash||mode==='comment'&&x.bvid===bvid))return false;
    const account=creds();
    const nav=await io.call('/x/web-interface/nav',{},account);
    if(!nav?.isLogin||numeric(nav.mid)!==numeric(account.DedeUserID))throw new BiliError('login');
    if(!live()||!canPost(mode,target))return false;
    const form={type:1,oid:aid,message:body,plat:1};
    if(mode==='reply'){
      if(!target?.root||!target.parent)return false;
      form.root=target.root;form.parent=target.parent;
    }
    // At most once even after a network timeout, crash or replay. Reserve
    // before sending, and never downgrade a failed reply to a top-level post.
    const entry={mode,at:now(),hash,bvid,thread:target?.thread,user:target?.user,confirmed:false,pending:true};
    db.sent=[...db.sent,entry].slice(-60);
    if(target)db.seen=[...db.seen,target.key].slice(-180);
    if(!save())return false;
    try{
      const receipt=await io.call('/x/v2/reply/add',form,account,true,()=>live()&&creds()===account);
      if(!numeric(receipt.rpid_str||receipt.rpid||receipt.reply?.rpid))throw new BiliError('uncertain');
      entry.confirmed=true;entry.pending=false;
      if(creds()===account){status=mode==='reply'?'replied':'posted';save();emit();}
      return true;
    }catch(e){
      if(creds()===account){
        entry.pending=false;
        if(e.kind!=='cancelled'){db.paused=true;status='paused';}
        save();emit();
      }
      if(e.kind==='login')throw e;
      return false;
    }
  }
  async function poll(live){
    if(now()<nextPoll||!options().replies||total('reply')>=socialLimit.reply)return;
    nextPoll=now()+socialLimit.poll;
    const items=[];
    let channels=0;
    for(const kind of ['reply','at']){
      if(!live())return;
      let info;
      try{info=await io.call('/x/msgfeed/'+kind,{platform:'web',build:0,mobi_app:'web'},creds(),false,live);}
      catch(e){
        if(!['missing','empty','network','timeout','unavailable'].includes(e.kind))throw e;
        continue;
      }
      if(!live())return;
      if(!info||!Object.hasOwn(info,'items')||(info.items!=null&&!Array.isArray(info.items)))continue;
      channels++;
      for(const row of (info.items??[]).slice(0,30)){
        const t=noticeOf(row,kind,creds().DedeUserID,db.cutoff,now());
        if(t&&canPost('reply',t))items.push(t);
      }
    }
    if(!live())return;
    if(!channels)throw new BiliError('unavailable');
    status=channels===2?'listening':'partial';emit();
    const item=items.sort((a,b)=>a.at-b.at)[0];
    if(!item)return;
    const out=await reader.run('reply',{ref:{aid:item.aid},message:item.message,previous:item.previous,live,progress});
    if(!live())return;
    if(!await publish('reply',item,out,live)&&live()&&!db.seen.includes(item.key)){
      db.seen=[...db.seen,item.key].slice(-180);save();
    }
  }
  async function pulse(available){
    if(!creds()||working||scanPhase||!available()||!options().auto||!options().enabled||db.paused||now()<(db.restUntil||0))return;
    const ticket=epoch,account=creds(),start=now();
    const live=()=>available()&&epoch===ticket&&creds()===account&&!db.paused&&now()>=start&&now()-start<110000;
    working=true;
    try{
      await poll(live);
      if(!live()||!canPost('comment',null)||now()<(db.nextPost??0))return;
      db.nextPost=now()+240*minute;
      const cursor=db.cursor||0;db.cursor=(cursor+1)%5;if(!save())return;
      // Independent discovery. Neither seeds, history nor media ever come from QQ.
      const res=await reader.run('comment',{cursor,allowExa:options().exa,log:db.biliLog??[],live,progress});
      if(!live())return;
      rememberVideo(db,res,now());if(!save())return;
      await publish('comment',null,res,live);
    }catch(e){
      if(epoch!==ticket||creds()!==account||e.kind==='cancelled')return;
      if(e.kind==='login'){db.credentials=null;db.accountName='';status='expiredLogin';epoch++;}
      else if(e.kind==='limited'){status='limited';db.restUntil=now()+30*minute;}
      else if(e.kind!=='empty'){status='error';nextPoll=now()+10*minute;}
      save();emit();
    }finally{working=false;}
  }
  return {start,changed,local,stop,summary,pulse,emit,clear:()=>reader.clear(),
    run(mode,job){if(!['watch','pick','share'].includes(mode))throw new BiliError('denied');return reader.run(mode,job);}};
}
