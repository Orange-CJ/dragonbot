import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {resolve4} from 'node:dns/promises';
import {localRoot,tunnelExe as exe,tunnelSha256 as checksum} from '../paths.mjs';
import {defaultDuration,longestDuration} from './call-options.mjs';

const self=fileURLToPath(import.meta.url);
const dir=dirname(exe);
const allowed=/^https:\/\/[a-z0-9][a-z0-9-]{2,61}[a-z0-9]\.trycloudflare\.com$/;
function environment(){
  // No API keys, credentials, inherited proxy settings, Node options or
  // personal cloudflared configuration are passed to the tunnel.
  return {SystemRoot:process.env.SystemRoot,Path:process.env.Path,TEMP:process.env.TEMP,
    TMP:process.env.TMP,USERPROFILE:dir,HOME:dir};
}

// The Node supervisor resolves the pinned binary again in a fresh process.
// Only it needs the location of the installed overlay.
export function supervisorOptions(){
  return {cwd:dir,env:{...environment(),ASTRA_QQ_LOCAL:localRoot},
    windowsHide:true,stdio:['pipe','pipe','ignore']};
}

// A tiny supervisor holds a pipe to the owning worker. Closing the app or
// abruptly losing that pipe kills this single tunnel, even on Windows.
// Leave time for tunnel setup, the waiting invitation and negotiation.
// The owner's pipe still closes the process immediately on hang-up.
export function tunnelLifetime(duration){
  const ms=Number(duration);
  return (Number.isSafeInteger(ms)&&ms>0&&ms<=longestDuration?ms:defaultDuration)+11*60000;
}
async function supervise(port,duration){
  if(!/^\d{1,5}$/.test(port)||+port<1024||+port>65535)return process.exit(2);
  let child,stopped=false;
  const stop=()=>{
    if(stopped)return;
    stopped=true;
    child?.kill();
    process.stdin.destroy();
    if(!child)process.exit(0);
    setTimeout(()=>process.exit(0),1800).unref();
  };
  process.on('exit',()=>child?.kill());
  process.stdin.on('end',stop).on('error',stop).resume();
  process.stdout.on('error',stop);
  setTimeout(stop,tunnelLifetime(duration)).unref();
  const hash=createHash('sha256');
  for await(const block of createReadStream(exe))hash.update(block);
  if(hash.digest('hex')!==checksum||stopped)return process.exit(3);
  child=spawn(exe,['tunnel','--no-autoupdate','--protocol','http2','--metrics','127.0.0.1:0',
    '--management-diagnostics=false','--url','http://127.0.0.1:'+port],
    {cwd:dir,env:environment(),windowsHide:true,stdio:['ignore','pipe','pipe']});
  child.once('error',()=>process.exit(4));
  child.once('exit',()=>process.exit(stopped?0:5));
  let buffer='',announced=false;
  function inspect(b){
    if(announced)return;
    buffer=(buffer+b.toString()).slice(-8000);
    const url=buffer.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/)?.[0];
    if(allowed.test(url)&&buffer.includes('Registered tunnel connection')){
      announced=true;
      process.stdout.write(url+'\n');
    }
  }
  child.stdout.on('data',inspect);
  child.stderr.on('data',inspect);
}
if(process.argv[1]===self&&process.argv[2]==='--cloud-stdio'){
  supervise(process.argv[3],process.argv[4]).catch(()=>process.exit(3));
}

export async function tunnel({port,signal,onExit,duration=defaultDuration}){
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[self,'--cloud-stdio',String(port),String(duration)],supervisorOptions());
    const timer=setTimeout(stop,32000);
    let ready=false,stopped=false,line='';
    function stop(){
      if(stopped)return;
      stopped=true;clearTimeout(timer);
      signal.removeEventListener('abort',stop);
      child.stdin.destroy();
      if(!ready)reject(new Error('tunnel unavailable'));
    }
    function lost(){
      if(stopped)return;
      stop();
      if(ready)onExit();
    }
    signal.addEventListener('abort',stop,{once:true});
    child.once('error',lost);
    child.once('exit',lost);
    child.stdin.on('error',lost);
    child.stdout.on('data',data=>{
      if(stopped||ready)return;
      line+=data.toString();
      if(line.length>150)return stop();
      if(!line.includes('\n'))return;
      const origin=line.trim();
      if(!allowed.test(origin))return stop();
      clearTimeout(timer);
      ready=true;
      resolve({origin,stop});
    });
  });
}

// Newly published Quick Tunnel names sometimes return NXDOMAIN for a while.
// Never send an invitation merely because the connector registered.
export async function verifyOrigin(origin,path,proof,signal){
  const deadline=Date.now()+110000;
  const host=new URL(origin).hostname;
  let step=0;
  while(Date.now()<deadline&&!signal.aborted){
    try{
      if(allowed.test(origin)&&step%6!==5){
        // Avoid caching the earliest negative result in the OS resolver.
        await Promise.race([resolve4(host),wait(2200,null,{signal}).then(()=>{throw new Error('dns');})]);
      }
      const r=await fetch(origin+path,{signal:AbortSignal.any([signal,AbortSignal.timeout(4500)]),
        redirect:'error',headers:{'Cache-Control':'no-store'}});
      if(r.status===200&&r.headers.get('content-type')?.startsWith('text/plain')&&(await r.text())===proof)return;
      await r.body?.cancel().catch(()=>{});
    }catch{}
    await wait(step++<5?1400:2900,null,{signal});
  }
  throw new Error('public URL unavailable');
}
