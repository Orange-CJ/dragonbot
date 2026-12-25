import {createHash,randomBytes} from 'node:crypto';
import {existsSync,lstatSync,mkdirSync,readFileSync,realpathSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {readSelected,checkImport,fingerprint,importFailure} from '../desktop-import.mjs';
import {looksSecret} from '../memory/guards.mjs';

const limit=32*1024*1024;
const sha=buf=>createHash('sha256').update(buf).digest('hex');
const idOf=digest=>'u'+digest.slice(0,24);
const label=name=>typeof name==='string'&&/^[\p{L}\p{N}][\p{L}\p{N} _·.\-()（）]{0,39}$/u.test(name)&&
  !/[. ]$/.test(name)&&!looksSecret(name);
const key=name=>name.normalize('NFKC').toLowerCase();
const check=ok=>checkImport(ok,'wav');

// Validate actual audio frames rather than trusting the extension or byte rate.
// Rebuild the wrapper to drop incidental metadata, e.g. a recorder's GPS tags.
export function parseWav(bytes){
  check(bytes.length>=44&&bytes.length<=limit&&bytes.toString('latin1',0,4)==='RIFF'&&
    bytes.toString('latin1',8,12)==='WAVE'&&bytes.readUInt32LE(4)===bytes.length-8);
  let fmt,audio,offset=12;
  while(offset<bytes.length){
    check(offset+8<=bytes.length);
    const tag=bytes.toString('latin1',offset,offset+4),size=bytes.readUInt32LE(offset+4);
    offset+=8;
    check(size<=bytes.length-offset);
    if(tag==='fmt '){
      check(!fmt&&size>=16);
      const codec=bytes.readUInt16LE(offset),channels=bytes.readUInt16LE(offset+2),rate=bytes.readUInt32LE(offset+4);
      const frame=bytes.readUInt16LE(offset+12),bits=bytes.readUInt16LE(offset+14);
      check((codec===1&&[8,16,24,32].includes(bits)||codec===3&&bits===32)&&
        [1,2].includes(channels)&&rate>=8000&&rate<=96000&&frame===channels*bits/8&&bytes.readUInt32LE(offset+8)===frame*rate);
      fmt={rate,channels,frame,bits,codec,header:bytes.subarray(offset,offset+16)};
    }else if(tag==='data'){
      check(fmt&&!audio&&size>0&&size%fmt.frame===0);
      audio=bytes.subarray(offset,offset+size);
    }
    offset+=size+(size%2);
  }
  check(fmt&&audio&&offset===bytes.length);
  const {rate,frame,channels,codec,bits}=fmt;
  const seconds=audio.length/(rate*frame);
  check(seconds>=1&&seconds<=60);
  if(codec===3){
    for(let i=0;i<audio.length;i+=4)check(Number.isFinite(audio.readFloatLE(i)));
  }
  const wav=Buffer.alloc(44+audio.length+audio.length%2);
  wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);
  wav.writeUInt32LE(16,16);fmt.header.copy(wav,20);
  wav.write('data',36);wav.writeUInt32LE(audio.length,40);audio.copy(wav,44);
  return {wav,info:{seconds,rate,channels,bits}};
}
function atomic(file,bytes){
  const tmp=file+'.'+randomBytes(10).toString('hex')+'.tmp';
  try{
    writeFileSync(tmp,bytes,{flag:'wx',mode:0o600,flush:true});
    renameSync(tmp,file);
  }finally{try{unlinkSync(tmp);}catch{}}
}

// Each QQ process owns one directory. The on-disk index is a list of IDs
// and labels, never paths or executable settings. The WAV is checked again
// on every preview or worker start, including after an application update.
export function openReferenceLibrary(folder){
  const dir=join(folder,'references'),index=join(dir,'voices.json');
  const session=randomBytes(16);
  function safeDir(){
    checkImport(lstatSync(dir).isDirectory()&&realpathSync(dir)===join(realpathSync(folder),'references'),'library');
  }
  function list(){
    if(!existsSync(index))return [];
    safeDir();
    const st=lstatSync(index);
    checkImport(st.isFile()&&st.size<=65536,'library');
    let rows;
    try{rows=JSON.parse(readFileSync(index,'utf8'));}catch{checkImport(false,'library');}
    const seen=new Set();
    checkImport(Array.isArray(rows)&&rows.length<=64,'library');
    return rows.map(row=>{
      const {id,name,sha256,language}=row??{};
      checkImport(typeof sha256==='string'&&/^[0-9a-f]{64}$/.test(sha256)&&id===idOf(sha256)&&
        !seen.has(id)&&label(name)&&[undefined,'zh','ja'].includes(language),'library');
      seen.add(id);
      return {id,name,sha256,...(language?{language}:{})};
    });
  }
  function reference(id,entries){
    try{
      const row=(entries??list()).find(r=>r.id===id);
      if(!row)return null;
      safeDir();
      const file=join(dir,id+'.wav'),st=lstatSync(file);
      if(!st.isFile()||st.size<44||st.size>limit||realpathSync(file)!==join(realpathSync(dir),id+'.wav'))return null;
      const bytes=readFileSync(file);
      if(sha(bytes)!==row.sha256)return null;
      return {...row,file,imported:true};
    }catch{return null;}
  }
  function catalog(){
    try{
      const rows=list();
      return rows.map(r=>reference(r.id,rows)).filter(Boolean);
    }catch{return [];}
  }
  function ingest(req,shared=[]){
    try{
      const bytes=readSelected(req.file,['.wav'],limit);
      const rows=list(),revision=fingerprint(session,bytes,rows);
      if(req.action==='apply'&&revision!==req.revision)return {result:'conflict'};
      const {wav,info}=parseWav(bytes);
      const sha256=sha(wav),id=idOf(sha256),original=sha(bytes);
      const prior=shared.find(v=>v.id===id||v.sha256===sha256||v.sha256===original)??reference(id,rows);
      if(prior)return {result:'duplicate',name:prior.name};
      const others=rows.filter(r=>r.id!==id);
      checkImport(others.length<64,'full');
      if(req.action==='preview')return {result:'preview',info,revision};
      checkImport(req.action==='apply'&&label(req.name)&&['ja','zh','both'].includes(req.language),'name');
      checkImport(![...shared,...others].some(v=>key(v.name)===key(req.name)),'sameName');
      const row={id,name:req.name,sha256,...(req.language==='both'?{}:{language:req.language})};
      mkdirSync(dir,{recursive:true});
      safeDir();
      const dest=join(dir,id+'.wav');
      atomic(dest,wav);
      try{atomic(index,JSON.stringify([...others,row]));}
      catch(err){try{unlinkSync(dest);}catch{}throw err;}
      return {result:'ok',name:row.name,id};
    }catch(err){return importFailure(err);}
  }
  return {catalog,reference,ingest};
}
