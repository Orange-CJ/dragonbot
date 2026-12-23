import {lstatSync,readFileSync,realpathSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join, resolve} from 'node:path';
import {localRoot} from '../paths.mjs';

// Only local configuration can point to a Python runtime. No path is taken
// from QQ, a model response or an HTTP request. Relative paths start at local/.
export function readVoicePaths(root = localRoot) {
  let config = {};
  try {
    config = JSON.parse(readFileSync(join(root, 'config.json'), 'utf8').replace(/^\uFEFF/, ''));
    if (!config || Array.isArray(config) || typeof config !== 'object') throw new Error();
  } catch (error) {
    if (error.code !== 'ENOENT') return {error: 'local/config.json 格式无效'};
  }
  for (const key of ['ttsHome', 'rvcHome']) {
    if (key in config && (typeof config[key] !== 'string' || !config[key].trim() || config[key].includes('\0'))) {
      return {error: key + ' 需要填写目录'};
    }
  }
  const weights = config.rvcWeights ?? 'voice.pth';
  const sha = config.referenceSha256 ?? '';
  if (typeof weights !== 'string' || !/^[\p{L}\p{N}_ -][\p{L}\p{N}_. -]*\.pth$/iu.test(weights)) {
    return {error: 'rvcWeights 只能填写 assets/weights 下的 .pth 文件名'};
  }
  if (typeof sha !== 'string' || (sha && !/^[a-f0-9]{64}$/i.test(sha))) {
    return {error: 'referenceSha256 需要填写参考音频的 SHA-256'};
  }
  const extra = config.referenceVoices ?? [];
  if (!Array.isArray(extra) || extra.length > 32) return {error:'referenceVoices 最多可添加 32 条声线'};
  const ids = new Set(['iro']), names = new Set(['Iro']);
  const referenceVoices = [];
  for (const entry of extra) {
    const {id, name, sha256} = entry ?? {};
    if (typeof id !== 'string' || !/^[a-z][a-z0-9_-]{0,30}$/.test(id) || ids.has(id) ||
        /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(id) ||
        typeof name !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N} ·_-]{0,15}$/u.test(name) || names.has(name) ||
        typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(sha256)) {
      return {error:'请检查 referenceVoices 中的声线标识、名称和 SHA-256'};
    }
    ids.add(id);names.add(name);
    referenceVoices.push({id,name,sha256:sha256.toLowerCase()});
  }
  return {
    ttsHome: resolve(root, config.ttsHome ?? 'tts'),
    rvcHome: resolve(root, config.rvcHome ?? 'rvc'),
    referenceSha256: sha.toLowerCase(),
    ...(referenceVoices.length ? {referenceVoices} : {}),
    rvcWeights: weights
  };
}
export const voicePaths = Object.freeze(readVoicePaths());

// Only a configured, individually pinned local WAV can be used by a worker.
// A selected ID is never interpreted as a filename from a caller.
export function referenceFor(id='iro', paths=voicePaths) {
  if (!paths.ttsHome) return null;
  const entry = id==='iro' ? {id:'iro',name:'Iro',sha256:paths.referenceSha256}
    : paths.referenceVoices?.find(item=>item.id===id);
  if (!entry?.sha256) return null;
  const dir=join(paths.ttsHome,'references');
  const file=join(dir,entry.id+'.wav');
  try {
    const stat=lstatSync(file);
    if (!stat.isFile() || stat.size>32*1024*1024 || stat.size<44 ||
        realpathSync(file)!==join(realpathSync(paths.ttsHome),'references',entry.id+'.wav')) return null;
    const bytes=readFileSync(file);
    if(bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WAVE'||
        createHash('sha256').update(bytes).digest('hex')!==entry.sha256)return null;
    return {...entry,file};
  }catch{return null;}
}

export function referenceCatalog(paths=voicePaths) {
  return ['iro',...(paths.referenceVoices??[]).map(v=>v.id)]
    .map(id=>referenceFor(id,paths)).filter(Boolean);
}
