import {randomUUID} from 'node:crypto';
import {sessionBudget} from './call-options.mjs';
import {setTimeout as wait} from 'node:timers/promises';
import {voiceFeed,mandarinLine} from './live-hybrid.mjs';
import {speechGate} from './live-interruption.mjs';
import {createCaptionContext} from './caption-context.mjs';
import {sensitive,restorable} from '../memory/memory.mjs';

const textOK=(s,max)=>typeof s==='string'&&s.trim().length&&s.length<=max&&
  !/[\x00-\x1f<>\[\]\\]|https?:|trycloudflare\.com|data:(?:image|audio)/i.test(s)&&!sensitive(s);
const paired=p=>textOK(p.user,1350)&&textOK(p.assistant,9200)&&restorable(p,'call');
const kana=/[ぁ-んァ-ヿ]/u;
const spoken=/[\p{L}\p{N}]/u;
const finalMark=/[。！？!?]|[.](?=\s|$)/u;
const tone=s=>/[!！]/.test(s)?'bright':/ふふ|でしょ|だぞ|じゃん/.test(s)?'tease':
  /大丈夫|おやすみ|安心/.test(s)?'soft':'warm';

// Start a complete Mandarin clause while Live is still composing the next.
// Keep short pickups ("嗯，", "好，") with the answer, and never split a
// thousands separator even when its following digits arrive in another event.
function mandarinBoundary(text){
  let letters=0;
  for(let i=0;i<text.length;i++){
    if(/[\p{Script=Han}a-zA-Z]/u.test(text[i]))letters++;
    if(letters>=6&&/[，,；;]/.test(text[i])&&!/\d/.test(text[i-1]))return i+1;
  }
  return 0;
}

// Live both sees and answers. Its audio track stays silent on the phone.
// The sideband gives timed text fragments, with no "turn complete" marker.
// Keep the next sentence rendering while this one plays, but never replace
// a speech packet on the wire before the phone has acknowledged it.
export function liveJapanese(options){return liveConversation({...options,language:'ja'});}
export function liveConversation({voice,signal,translate,language='ja',remember=false,reactions=false,faces,settleMs=720,waitMs=9500,captionGrace=225,duration}){
  const maxSegments=sessionBudget(250,duration);
  if(!['ja','zh'].includes(language))throw new Error('unsupported language');
  const chinese=language==='zh';
  const captions=chinese?null:createCaptionContext();
  let captionTurn,observer,assessed=false;
  const feed=voiceFeed(waitMs),seen=new Set(),history=[],queue=[],gate=speechGate(language);
  // Track fragment boundaries alongside the pending text. Local TTS can be
  // multiple utterances behind Live, including two phrases in one delta.
  const spans=[];
  let ended=false,started=false,latestInput=-1,lastOutput=-1;
  let request='',pending='',timer,playTimeout,rendering=null,shown=null,continuation=null;
  let epoch=new AbortController(),minute=Date.now(),count=0,total=0;
  function accept(e,side){
    if(ended||typeof e?.delta!=='string'||!e.delta||e.delta.length>1800||
       !Number.isFinite(e.start_ms)||!Number.isFinite(e.end_ms)||e.start_ms<0||e.end_ms<e.start_ms)return false;
    const id=side+':'+(e.event_id||[e.start_ms,e.end_ms,e.delta].join('/'));
    if(seen.has(id))return false;
    seen.add(id);
    if(seen.size>4096)seen.delete(seen.values().next().value);
    return true;
  }
  function stopPending(){
    clearTimeout(timer);clearTimeout(playTimeout);
    captionTurn=undefined;
    epoch.abort();pending='';spans.length=queue.length=0;shown=null;continuation=null;
  }
  function stop(){
    if(ended)return;
    ended=true;stopPending();gate.clear();request='';seen.clear();observer=null;
    captions?.close();feed.close();voice.close();
    signal.removeEventListener('abort',stop);
  }
  signal.addEventListener('abort',stop,{once:true});
  if(signal.aborted)stop();

  function start(){
    if(ended||started)return;
    started=true;pump();
  }
  function listen(e){
    if(!accept(e,'in')||e.end_ms<latestInput||!e.delta.trim())return;
    const busy=!!(pending||queue.length||rendering&&!rendering.signal.aborted);
    const next=gate.push(e,{busy,voiceText:queue[0]?.line||queue[0]?.raw||pending});
    if(next)return acceptSpeech(next);
  }
  function acceptSpeech(e){
    // Ignore trailing punctuation delivered after the first word of a reply.
    if(!spoken.test(e.delta)){
      if(request){request=(request+e.delta).slice(-1350);observer?.('user',e.delta);}
      return;
    }
    if(pending||queue.length||shown||rendering&&!rendering.signal.aborted){
      stopPending();epoch=new AbortController();
      request='';
    }
    continuation=null;
    if(latestInput>=0&&e.start_ms-latestInput>3200)request='';
    latestInput=Math.max(latestInput,e.end_ms);
    assessed=false;
    request=(request+e.delta).slice(-1350);
    observer?.('user',e.delta);
    if(feed.type!=='listening')feed.publish({type:'listening',heard:request.trim().slice(-110),end:latestInput});
    return e;
  }
  function output(e){
    if(!accept(e,'out')||e.end_ms<latestInput||e.end_ms<lastOutput-400)return;
    if(e.start_ms-lastOutput>(splitWord()?1500:950)){
      if(pending)flush();
      continuation=null;captionTurn=undefined;
      if(e.start_ms-lastOutput>3200)assessed=false;
    }
    // A new Live sentence can arrive while the previous local clip is
    // still playing. Keep both in order when the caller asked a short question.
    if(!pending&&!request&&queue.length&&spoken.test(e.delta)){
      const follow=gate.atBoundary();
      if(follow){
        request=follow.delta;latestInput=Math.max(latestInput,follow.end_ms);continuation=null;
        observer?.('user',follow.delta);
      }
    }
    lastOutput=Math.max(lastOutput,e.end_ms);
    const part=e.delta.replace(/[\r\n\t]+/g,' ');
    pending+=part;
    if(reactions)spans.push({size:part.length,id:typeof e.event_id==='string'&&e.event_id.length<=160?e.event_id:''});
    clearTimeout(timer);
    // Delimit complete spoken phrases. A pause is the fallback for
    // unpunctuated speech. Never accumulate an unbounded spoken backlog.
    for(;;){
      const punctuation=finalMark.exec(pending);
      let n=0;
      if(punctuation)n=punctuation.index+1;
      else if(chinese)n=mandarinBoundary(pending);
      else if(pending.length>=22){
        const cut=pending.lastIndexOf('、');
        if(cut>=13)n=cut+1;
      }
      if(!n&&pending.length>=86)n=Array.from(pending).slice(0,70).join('').length;
      if(!n)break;
      flush(n);
    }
    if(pending.trim())timer=setTimeout(flush,splitWord()?settleMs*2:settleMs);
    else{pending='';spans.length=0;}
  }
  // Live sometimes sends "。宝" or "。この" and pauses briefly before
  // "物" or "まま". Protect the fragment, never delay a finished sentence.
  function splitWord(){
    const word=pending.trim();
    return word.length>0&&word.length<=3&&!finalMark.test(word)&&!!(shown||queue.length);
  }
  function flush(n=pending.length){
    clearTimeout(timer);
    const raw=pending.slice(0,n).trim();
    pending=pending.slice(n);
    const cues=[];
    for(let left=n;left>0&&spans.length;){
      const s=spans[0],used=Math.min(left,s.size);
      if(s.id)cues.push(s.id);
      left-=used;s.size-=used;
      if(!s.size)spans.shift();
    }
    if(ended||!spoken.test(raw))return;
    const user=request.trim();request='';
    if(!textOK(raw,110)||queue.length>=5){continuation=null;return;}
    const now=Date.now();
    if(now-minute>60000){minute=now;count=0;}
    if(++count>32||++total>maxSegments){
      if(!queue.length)feed.publish({type:'error',kind:'pace'});
      return;
    }
    // The second sentence often carries the answer. Group only contiguous
    // speech after an explicit question, and only commit acknowledged clips.
    if(user)continuation=remember?{pair:null}:null;
    if(captions&&(user||!captionTurn))captionTurn=captions.begin(user);
    const job={id:randomUUID(),user,raw,cues:cues.slice(-24),turn:continuation,captionTurn,end:latestInput,signal:epoch.signal};
    if(faces){
      // The same utterance can span several short TTS clips. Charge only
      // for the first and bind its decision to that exact audio packet.
      job.aux=!assessed||!!user;
      if(job.aux)faces.decide('output',raw,job.id,job.signal);
      assessed=true;
    }
    queue.push(job);
    pump();
  }
  function caption(job){
    if(ended||job.signal.aborted||shown!==job||!job.began||!job.zh||job.sentText===job.zh)return;
    job.sentText=job.zh;
    feed.publish({type:'subtitle',id:job.id,zh:job.zh});
  }
  async function render(job){
    const {raw,signal}=job;
    if(chinese){
      // The spoken line is already its own caption. Never request a translation
      // or use the native Live audio as a second speaker.
      job.zh=job.line=mandarinLine(raw);
      const clip=await voice.speak(job.line,tone(job.line),signal);
      if(!signal.aborted)job.clip=clip;
      return;
    }
    const needJapanese=!kana.test(raw);
    const translated=(async()=>{
      if(signal.aborted)return;
      // One clip can be rendering ahead of playback. Include the preceding
      // clause in this reply only, without committing an unheard clip.
      const head=queue[0];
      const prefix=head&&head!==job&&job.captionTurn&&head.captionTurn===job.captionTurn?head.line||head.raw:'';
      const r=await translate?.(raw,{signal,needJapanese,...captions.forTranslation(job.captionTurn,prefix)});
      if(signal.aborted)return;
      if(textOK(r?.out,240)){job.zh=r.out.trim();caption(job);}
      if(needJapanese&&textOK(r?.ja,110))job.line=r.ja.trim();
    })().catch(()=>{});
    if(needJapanese)await translated;
    if(signal.aborted)return;
    const line=needJapanese?job.line:raw;
    if(!line)throw new Error('Japanese unavailable');
    job.line=line;
    const clip=await voice.speak(line,tone(line),signal);
    if(signal.aborted)return;
    // A slow subtitle should never hold up the voice indefinitely.
    if(!job.zh&&captionGrace>0)await Promise.race([translated,wait(captionGrace)]);
    if(!signal.aborted)job.clip=clip;
  }
  function pump(){
    if(ended||!started)return;
    while(queue[0]?.failed){
      queue.shift();
      if(!queue.length)feed.publish({type:'error',kind:'voice'});
    }
    const first=queue[0];
    if(!first)return;
    if(first.clip&&!first.sent){
      first.sent=true;first.sentText=first.zh||first.line;
      shown=first;
      feed.publish({type:'speak',id:first.id,end:first.end,zh:first.sentText,...first.clip,
        ...(first.aux===false?{aux:false}:{}),
        ...(first.cues.length?{cues:first.cues}:{})});
      playTimeout=setTimeout(()=>control({action:'skipped',id:first.id}),first.clip.duration+18000);
    }
    if(rendering)return;
    const next=queue.slice(0,2).find(j=>!j.clip&&!j.failed);
    if(!next)return;
    rendering=next;
    render(next).catch(()=>{next.failed=true;}).finally(()=>{rendering=null;pump();});
  }
  function control(d){
    const first=queue[0];
    if(ended||!first?.sent||first.id!==d?.id)return false;
    if(d.action==='began'){
      faces?.cancel('input');
      first.began=true;caption(first);return true;
    }
    if(d.action!=='played'&&d.action!=='skipped')return false;
    clearTimeout(playTimeout);queue.shift();
    if(d.action==='played'&&first.began){
      gate.rememberVoice(first.line);
      observer?.('assistant',first.line);
      captions?.append(first.captionTurn,first.line);
      if(remember&&first.turn){
        const answer=first.zh||first.line,prior=first.turn.pair;
        if(first.user){
          const pair={user:first.user,assistant:answer};
          if(paired(pair)){
            first.turn.pair=pair;
            history.push(pair);
          }
        }else if(prior&&prior===history.at(-1)&&paired({...prior,assistant:prior.assistant+answer})){
          prior.assistant+=answer;
        }
      }
    }else shown=null;
    // A late translation may still update the visible line after playback.
    first.clip=null;
    if(!queue.length&&!pending){
      const follow=gate.atBoundary();
      if(follow){acceptSpeech(follow);return true;}
    }
    if(first.sentText!==first.zh&&first.zh)caption(first);
    else feed.publish({type:'idle'});
    pump();return true;
  }
  function resume(){
    if(!remember)return [];
    return history.filter(paired).map(p=>({...p}));
  }
  return {kind:chinese?'live-zh':'live-ja',start,listen,output,control,poll:feed.poll,stop,resume,
    // Subscription vision must follow playback, not text queued for TTS.
    observeSpeech(listener){observer=listener;},
    // Video travels directly on WebRTC. No stills are requested or decoded.
    image:()=>false,get version(){return feed.version;}};
}
