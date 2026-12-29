import {existsSync,lstatSync,readFileSync} from 'node:fs';
import {basename} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {contained,download,ensureDir} from './files.mjs';
import {formatBytes,withProgress} from './progress.mjs';
import {candidates,downloadOrder,sourceMode} from './sources.mjs';

// When updating a pin, take the size and relative packages/ path from the
// PyPI release JSON entry whose digests.sha256 matches the engine lock.
// Check the hash both at download time and again inside uv.
const files=JSON.parse(readFileSync(new URL('pypi-files.json',import.meta.url),'utf8'));
const labels={'mirrors.aliyun.com':'阿里云','mirrors.tuna.tsinghua.edu.cn':'清华','files.pythonhosted.org':'PyPI'};
const hostOf=url=>new URL(url).host;
function partial(pin){
  try{
    const s=lstatSync(pin.file+'.part');
    return s.isFile()&&s.nlink===1&&s.size<=pin.size?s.size:0;
  }catch{return 0;}
}
export function packageFiles({main,build,buildOptions},dir){
  const pins=new Map();
  for(const line of (buildOptions.length?build+'\n'+main:main).split(/\r?\n/)){
    if(/^(torch|torchaudio) @ file:\/\//.test(line))continue;
    const match=/^([\w.-]+==[\w.+-]+) --hash=sha256:([a-f0-9]{64})$/.exec(line);
    if(!match)throw Error('请检查 Python 依赖锁定格式');
    const [,name,hash]=match;
    const [size,path]=files[name]??[];
    if(!Number.isSafeInteger(size)||size<1||
       !/^[a-f0-9]{2}\/[a-f0-9]{2}\/[a-f0-9]{60}\/[\w.+-]+\.(?:whl|tar\.gz)$/.test(path))
      throw Error('Python 下载清单缺少有效文件 · '+name);
    const file=contained(dir,basename(path));
    if(pins.has(file)&&pins.get(file).hash!==hash)throw Error('Python 依赖校验值冲突 · '+name);
    pins.set(file,{file,name,size,hash,url:'https://files.pythonhosted.org/packages/'+path});
  }
  return [...pins.values()];
}

// Share the verified wheel directory across engines. A bad route for one
// file moves to the back of the queue for the rest of this batch only.
export async function preparePackages(plan,dir,transfer){
  const mode=sourceMode();
  if(mode==='offline')return;
  ensureDir(dir);
  const pins=packageFiles(plan,dir),queue=[];
  for(const pin of pins){
    if(existsSync(pin.file))await download({...pin,name:basename(pin.file)},transfer);
    else queue.push({...pin,initial:partial(pin)});
  }
  const cached=pins.length-queue.length;
  console.log('  Python 依赖 · 已校验缓存 '+cached+'/'+pins.length+' 个包');
  if(!queue.length)return;
  queue.sort((a,b)=>b.size-a.size);
  const total=queue.reduce((sum,pin)=>sum+pin.size,0);
  const initial=queue.reduce((sum,pin)=>sum+pin.initial,0);
  const active=new Set(),hosts=new Map(),failures=new Map();
  let completed=0,waiting=initial,switches=0,failure,preferred;
  const rank=host=>(failures.get(host)??0)*2+(host===preferred?0:1);
  const routes=async(url,first)=>{
    const urls=first||preferred?candidates(url,mode):await downloadOrder(url,mode);
    const weight=u=>hostOf(u)===first?-1:rank(hostOf(u));
    return urls.sort((a,b)=>weight(a)-weight(b));
  };
  const received=()=>{
    let bytes=completed+waiting;
    for(const pin of active)bytes+=partial(pin);
    return bytes;
  };
  async function take(pin,first){
    let source;
    const batch={
      start(host,index){source=host;if(index)switches++;},
      failed(host){failures.set(host,(failures.get(host)??0)+1);}
    };
    waiting-=pin.initial;
    active.add(pin);
    try{
      await download({...pin,batch},transfer,url=>routes(url,first));
      completed+=pin.size;
      if(source)hosts.set(source,(hosts.get(source)??0)+1);
      preferred??=source;
    }catch(error){failure??=error;}
    finally{active.delete(pin);}
  }
  // Race similarly sized *needed* files rather than HEAD requests. Give
  // domestic mirrors a head start. No probe downloads are thrown away.
  const sites=candidates(queue[0].url,mode).map(hostOf);
  const sample=queue.filter(p=>p.size>=180000&&p.size<=360000&&!p.initial)
    .sort((a,b)=>Math.abs(a.size-260000)-Math.abs(b.size-260000));
  const race=sites.length>1&&sample.length>=sites.length&&total>=5000000;
  const ready=Promise.withResolvers();
  async function worker(_,index){
    if(race){
      if(index>=sites.length)await ready.promise;
      else if(mode==='cn'&&index===sites.length-1)
        await Promise.race([ready.promise,delay(900,undefined,{ref:false})]);
      if(index<sites.length&&!preferred&&!failure){
        const pin=sample[index];
        queue.splice(queue.indexOf(pin),1);
        await take(pin,sites[index]);
        ready.resolve();
      }
    }
    while(!failure&&queue.length)await take(queue.shift());
  }
  console.log('  下载 '+queue.length+' 个依赖 · '+formatBytes(total)+' · 过慢时自动换源');
  const status=()=>{
    const first=[...sites].sort((a,b)=>rank(a)-rank(b))[0];
    const label=race&&!preferred?'选源中':labels[first];
    return switches?label+' · 换源 '+switches+' 次':label;
  };
  // Drain in-flight transfers before releasing the cache to the next engine.
  await withProgress({total,initial,status},received,()=>Promise.all(Array.from({length:Math.min(6,queue.length)},worker)));
  if(hosts.size)console.log('  Python 依赖来源 · '+[...hosts].map(([host,n])=>host+' '+n+' 个').join('、'));
  if(failure)throw failure;
}
