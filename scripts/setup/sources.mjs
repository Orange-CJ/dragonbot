// Only public, pinned installation artifacts go through this router.
// It never changes package manager preferences or runtime API endpoints.
import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {projectRoot} from '../../src/paths.mjs';

export const depot=join(projectRoot,'offline');
export const sourceNames=Object.freeze({auto:'自动选源',cn:'国内镜像优先',official:'仅官方源',offline:'仅离线文件'});
export function sourceMode(value=process.env.DRAGONBOT_SOURCE||(existsSync(join(depot,'bundle.json'))?'offline':'auto')){
  const mode=value?.trim().toLowerCase()||'auto';
  if(!Object.hasOwn(sourceNames,mode))throw Error('下载源请选择 auto、cn、official 或 offline');
  return mode;
}
// A bundle marker selects offline mode even if unreadable. Never use
// its contents to choose file paths, digests or remote destinations.
export function bundleType(root=depot){
  try{
    const {type}=JSON.parse(readFileSync(join(root,'bundle.json'),'utf8'));
    if(type==='base'||type==='full')return type;
  }catch{}
  return '';
}
export const offlineHint='离线文件缺失或损坏，请重新解压，或在安装菜单输入 M 切换下载源。';

const github=url=>['https://gh-proxy.com/'+url,'https://gh-proxy.org/'+url];
// These two repositories have different commit IDs but identical bytes for
// the three BGE artifacts. Never rewrite unrelated Hugging Face repositories.
export const bgeOrigin='https://huggingface.co/Xenova/bge-small-zh-v1.5/resolve/75c43b069aac4d136ba6bc1122f995fedcfd2781/';
const bgeMirror='https://modelscope.cn/models/Xenova/bge-small-zh-v1.5/resolve/08d7186b7de51be7c12444137221ad96825593d6/';
const familyOf=url=>url.startsWith(bgeOrigin)?bgeOrigin:new URL(url).host;
const routes=[
  [bgeOrigin,(p,url)=>[bgeMirror+p,url.replace('https://huggingface.co/','https://hf-mirror.com/')]],
  ['https://huggingface.co/',p=>['https://hf-mirror.com/'+p]],
  ['https://raw.githubusercontent.com/',p=>{
    const js=p.replace(/^([^/]+\/[^/]+)\/([0-9a-f]{40})\//,'$1@$2/');
    return ['https://cdn.jsdmirror.com/gh/'+js,'https://cdn.jsdelivr.net/gh/'+js,'https://gcore.jsdelivr.net/gh/'+js];
  }],
  ['https://github.com/',(p,url)=>p.includes('/releases/download/')?github(url):[]],
  ['https://codeload.github.com/',p=>github('https://github.com/'+p.replace('/zip/','/archive/')+'.zip')],
  ['https://releases.astral.sh/github/python-build-standalone/releases/download/',p=>
    [...github('https://github.com/astral-sh/python-build-standalone/releases/download/'+p),
      'https://github.com/astral-sh/python-build-standalone/releases/download/'+p]],
  ['https://api.nuget.org/v3-flatcontainer/',p=>['https://mirrors.huaweicloud.com/artifactory/api/nuget/v3/nuget-remote/'+p,
    'https://globalcdn.nuget.org/packages/'+p.split('/').at(-1)]],
  ['https://files.pythonhosted.org/packages/',p=>['https://mirrors.aliyun.com/pypi/packages/'+p,
    'https://mirrors.tuna.tsinghua.edu.cn/pypi/web/packages/'+p]],
  ['https://download-r2.pytorch.org/whl/',p=>['https://mirrors.aliyun.com/pytorch-wheels/'+p,
    'https://mirrors.nju.edu.cn/pytorch/whl/'+p,'https://download.pytorch.org/whl/'+p]]
];

export function candidates(url,mode=sourceMode()){
  if(mode==='offline')return [];
  if(mode==='official'||/[?#]/.test(url))return [url];
  const rule=routes.find(([prefix])=>url.startsWith(prefix));
  const extra=rule?rule[1](url.slice(rule[0].length),url):[];
  return mode==='cn'?[...extra,url]:[url,...extra];
}

// Probe an actual locked path once per family, with no auth or cookies.
// HEAD is a hint only. A 405, an HTML interstitial or a bad body must
// never prevent trying the other sources or bypass the digest check.
const preferred=new Map();
export async function downloadOrder(url,mode=sourceMode(),probe=fetch){
  const options=candidates(url,mode);
  if(options.length<2||mode!=='auto')return options;
  const family=familyOf(url);
  if(!preferred.has(family)){
    const abort=new AbortController(),signal=AbortSignal.any([abort.signal,AbortSignal.timeout(4000)]);
    preferred.set(family,Promise.any(options.map(async candidate=>{
      const r=await probe(candidate,{method:'HEAD',signal,redirect:'follow',credentials:'omit'});
      if(!r.ok||r.url?.startsWith('http:')||/text\/html/i.test(r.headers?.get('content-type')??''))throw Error('不可用');
      return new URL(candidate).host;
    })).catch(()=>'').finally(()=>abort.abort()));
  }
  const first=await preferred.get(family);
  const i=options.findIndex(u=>new URL(u).host===first);
  if(i>0)options.unshift(options.splice(i,1)[0]);
  return options;
}
export function preferWorking(url,chosen){
  if(sourceMode()==='auto')preferred.set(familyOf(url),Promise.resolve(new URL(chosen).host));
}

export function registries(kind,mode=sourceMode()){
  if(mode==='offline')return [];
  const alt=kind==='npm'?['https://registry.npmmirror.com/','https://mirrors.huaweicloud.com/repository/npm/']:
    ['https://mirrors.aliyun.com/pypi/simple/','https://mirrors.tuna.tsinghua.edu.cn/pypi/web/simple/'];
  const official=kind==='npm'?'https://registry.npmjs.org/':'https://pypi.org/simple/';
  if(mode==='official')return [official];
  // Respect an existing npm registry on the first automatic attempt.
  return mode==='cn'?[...alt,official]:[kind==='npm'?'':official,...alt];
}
