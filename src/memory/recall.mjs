import {createHash} from 'node:crypto';

// A per-account flat vector index. The rows live inside the authenticated
// memory vault, so a forgotten note and its embedding disappear together.
const version='bge-small-zh-v1.5-75c43b06-q8-cls-v1';
const dim=512;
const id=text=>createHash('sha256').update(text).digest('base64url');
const clean=s=>s.normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim();
const compact=s=>clean(s).replace(/[^\p{L}\p{N}]+/gu,'');
const words=new Intl.Segmenter('zh',{granularity:'word'});
const ignore=new Set('你们 我们 我的 喜欢 用户 什么 记得 之前 这个 那个 现在 有没有 不是 时候 觉得 可以 帮我 还是 一下 平时 怎么 哪个 哪些 以前 今天 最近 叫做 关于 怎么样 请问 告诉 那些 一些 经常 我想 真的 还记得 知道'.split(' '));
const shortFollow=/^(那|它|这|还有|接着|继续|然后|之前|上次|后来|再说|刚刚|刚才|展开|他呢|她呢)/;
const standing=/叫我|喊我|称呼我|称我为|叫作|称呼是|名字是|回复.{0,9}(短|长|中文|英文|日语|简洁|详细)|回答.{0,6}(简洁|详细|简短)|用.{0,6}称呼/;
const general=/^(?:接着聊|继续|继续聊|聊聊我|你还记得我吗|你对我了解多少|你记得我什么|你还记得我什么|还记得我吗|你还记得什么|我是谁)$/;
const greeting=/^(你好啊?|早安|晚安|嗨|哈+|嗯+|好[的啊吧]?|在吗|hello|hi|ok)$/;
function tokens(s){
  const out=new Set();
  for(const {segment,isWordLike} of words.segment(s)){
    if(isWordLike&&segment.length>1&&!ignore.has(segment))out.add(segment);
  }
  for(const m of s.matchAll(/[a-z0-9][a-z0-9_+#.-]+/gi))out.add(m[0]);
  return [...out];
}
function pack(v){
  const peak=v.reduce((a,x)=>Math.max(a,Math.abs(x)),0);
  if(v.length!==dim||!(peak>0))throw new Error('embedding shape');
  const q=Int8Array.from(v,x=>Math.round(127*x/peak));
  return Buffer.from(q.buffer).toString('base64');
}
function unpack(row){
  if(typeof row!=='string')return;
  const buf=Buffer.from(row,'base64');
  if(buf.length!==dim)return;
  const signed=new Int8Array(buf.buffer,buf.byteOffset,dim);
  const norm=Math.hypot(...signed);
  if(norm)return Float32Array.from(signed,x=>x/norm);
}
function dot(a,b){
  let s=0;
  for(let i=0;i<dim;i++)s+=a[i]*b[i];
  return s;
}
function content(note,pos){
  return {text:note.text,pinned:!!note.pinned,ref:pos+1};
}
function queryText(text,turns,mode,topic){
  const q=clean(text);
  const prev=turns.at(-1);
  const last=prev?.user?.slice(-160)??'';
  if(mode!=='chat')return topic||last;
  if(!q)return last;
  if(compact(q).length<15&&shortFollow.test(q)&&last)return (last+' '+q).slice(-220);
  return q.length>230?q.slice(0,120)+' '+q.slice(-100):q;
}
export function createRecall({loadEncoder=async()=>(await import('./engine/encoder.mjs')).encode}={}){
  let encoder,loading,failed=false;
  const cached=new WeakMap();
  function cachedRow(note){
    let row=cached.get(note);
    if(!row||row.original!==note.text){
      row={original:note.text,key:id(note.text),text:compact(note.text)};
      cached.set(note,row);
    }
    return row;
  }
  async function warm(){
    if(failed||encoder)return;
    try{
      loading??=loadEncoder();
      encoder=await loading;
    }catch{failed=true;}
  }
  function prune(data){
    if(data.vectorIndex?.version!==version)data.vectorIndex={version,rows:{}};
    const keep=new Set(data.notes.map(n=>cachedRow(n).key));
    const {rows}=data.vectorIndex;
    for(const k of Object.keys(rows))if(!keep.has(k))delete rows[k];
  }
  async function sync(data){
    prune(data);
    if(!data.notes.length)return;
    await warm();
    const index=data.vectorIndex,missing=[];
    for(const n of data.notes){
      const cache=cachedRow(n);
      cache.v??=unpack(index.rows[cache.key]);
      if(!cache.v)missing.push(cache);
    }
    if(failed)return;
    try{
      for(let start=0;start<missing.length;start+=16){
        const batch=missing.slice(start,start+16);
        const vectors=await encoder(batch.map(x=>x.original));
        for(let i=0;i<batch.length;i++){
          const row=batch[i],bytes=pack(vectors[i]);
          row.v=unpack(bytes);
          if(data.vectorIndex===index&&data.notes.some(n=>cachedRow(n)===row))index.rows[row.key]=bytes;
        }
      }
    }catch{failed=true;}
  }

  async function search(data,text,{turns=[],mode='chat',topic='',explicit=false}={}){
    if(!data.notes.length)return [];
    await sync(data);
    const q=queryText(text,turns,mode,topic);
    const literal=compact(q);
    const all=data.notes.map(content);
    const fixed=explicit?[]:all.filter(n=>n.pinned&&standing.test(n.text)).slice(-2);
    const candidates=all.filter(n=>!fixed.includes(n));
    if(!explicit&&(!literal||general.test(literal)||greeting.test(literal))){
      if(greeting.test(literal))return fixed;
      return [...fixed,...candidates.sort((a,b)=>Number(b.pinned)-Number(a.pinned)||b.ref-a.ref).slice(0,4)];
    }
    if(!literal)return fixed;
    const terms=tokens(q);
    let v,focus,instruction;
    if(!failed){
      const salient=terms.join(' ');
      try{
        [v,instruction,focus]=await encoder([q,'为这个句子生成表示以用于检索相关文章：'+q,
          ...(salient&&salient!==q?[salient]:[])]);
      }catch{failed=true;}
    }
    const matches=[];
    for(const n of candidates){
      const row=cachedRow(data.notes[n.ref-1]);
      const exact=literal.length>=2&&(row.text.includes(literal)||literal.includes(row.text));
      const hits=terms.filter(t=>row.text.includes(compact(t)));
      const score1=row.v&&v?dot(row.v,v):0;
      const score2=row.v&&focus?dot(row.v,focus)-0.03:0;
      const instructed=row.v&&instruction?dot(row.v,instruction):0;
      const semantic=Math.max(score1,score2,instructed);
      if(!exact&&!hits.length&&semantic<(explicit?0.425:0.485))continue;
      const bonus=exact?0.34:hits.length?0.14+0.08*hits.length/terms.length:0;
      matches.push({n,score:semantic+bonus+(n.pinned?0.015:0),lexical:exact||hits.length>0});
    }
    matches.sort((a,b)=>b.score-a.score||b.n.ref-a.n.ref);
    const best=matches[0]?.score??0;
    return [...fixed,...matches.filter(m=>m.lexical||m.score>=Math.min(0.59,best-0.075))
      .slice(0,6).map(m=>m.n)];
  }
  return {search,sync,prune,warm,get mode(){return failed?'关键词':encoder?'本地向量 + 关键词':'待加载';}};
}
export function showNotes(notes){
  return notes.map(n=>n.ref+'. '+(n.pinned?'★ ':'')+n.text).join('\n');
}
export function listNotes(data,page){
  if(!data.notes.length)return '还没有长期记忆。可以发 /记住 一条偏好。';
  const size=12,pages=Math.ceil(data.notes.length/size);
  if(!Number.isInteger(page)||page<1||page>pages)return '共 '+pages+' 页，发 /记忆 页码 查看。';
  const start=(page-1)*size;
  const notes=data.notes.slice(start,start+size).map((n,i)=>content(n,start+i));
  return '长期记忆 '+data.notes.length+' 条 · 第 '+page+'/'+pages+' 页（★ 手动）\n'+
    showNotes(notes)+'\n'+(page<pages?'下一页 /记忆 '+(page+1)+'\n':'')+
    '/回忆 主题 可搜索，/忘记 编号 可删除。';
}
