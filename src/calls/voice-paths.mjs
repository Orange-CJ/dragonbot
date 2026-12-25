import {lstatSync,readFileSync,realpathSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join, resolve} from 'node:path';
import {localRoot} from '../paths.mjs';

// Exports often include bracketed names, spaces and epoch suffixes. Accept
// basenames only and use the same rules for discovery, config and launch.
export function validRvcFile(file,ext){
  if(typeof file!=='string'||!file.toLowerCase().endsWith(ext))return false;
  const stem=file.slice(0,-ext.length);
  return /^(?![. ])[^\\/:*?"<>|\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u.test(stem)&&!/[. ]$/.test(stem)&&
    !/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(stem);
}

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
  if (!validRvcFile(weights,'.pth')) {
    return {error: 'rvcWeights 只能填写 assets/weights 下的 .pth 文件名'};
  }
  if ('rvcIndex' in config && !validRvcFile(config.rvcIndex,'.index')) {
    return {error: 'rvcIndex 只能填写 assets/indices 下的 .index 文件名'};
  }
  if ('rvcIndexRate' in config && (!Number.isInteger(config.rvcIndexRate) ||
      config.rvcIndexRate < 0 || config.rvcIndexRate > 100)) {
    return {error:'rvcIndexRate 需要填写 0 到 100 的整数百分比'};
  }
  if (typeof sha !== 'string' || (sha && !/^[a-f0-9]{64}$/i.test(sha))) {
    return {error: 'referenceSha256 需要填写参考音频的 SHA-256'};
  }
  const extra = config.referenceVoices ?? [];
  if (!Array.isArray(extra) || extra.length > 32) return {error:'referenceVoices 最多可添加 32 条声线'};
  const ids = new Set(['iro']), names = new Set(['Iro']);
  const referenceVoices = [];
  for (const entry of extra) {
    const {id, name, sha256, language} = entry ?? {};
    if(language!==undefined&&language!=='ja'&&language!=='zh'){
      return {error:'referenceVoices 的 language 只能是 ja 或 zh，也可省略'};
    }
    if (typeof id !== 'string' || !/^[a-z][a-z0-9_-]{0,30}$/.test(id) || ids.has(id) ||
        /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(id) ||
        typeof name !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N} ·_-]{0,15}$/u.test(name) || names.has(name) ||
        typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(sha256)) {
      return {error:'请检查 referenceVoices 中的声线标识、名称和 SHA-256'};
    }
    ids.add(id);names.add(name);
    referenceVoices.push({id,name,sha256:sha256.toLowerCase(),...(language?{language}:{})});
  }
  return {
    ttsHome: resolve(root, config.ttsHome ?? 'tts'),
    rvcHome: resolve(root, config.rvcHome ?? 'rvc'),
    referenceSha256: sha.toLowerCase(),
    ...(referenceVoices.length ? {referenceVoices} : {}),
    rvcWeights: weights,
    ...('rvcIndex' in config ? {rvcIndex:config.rvcIndex} : {}),
    ...('rvcIndexRate' in config ? {rvcIndexRate:config.rvcIndexRate} : {})
  };
}
export const voicePaths = Object.freeze(readVoicePaths());
let library;
export function installReferenceLibrary(next){
  if(library)throw Error('library already active');
  library=next;
}

// Only a configured, individually pinned local WAV can be used by a worker.
// A selected ID is never interpreted as a filename from a caller.
export function referenceFor(id='iro', paths=voicePaths) {
  if (!paths.ttsHome) return null;
  const entry = id==='iro' ? {id:'iro',name:'Iro',sha256:paths.referenceSha256}
    : paths.referenceVoices?.find(item=>item.id===id);
  if(!entry&&paths===voicePaths&&library)return library.reference(id);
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
  const shared=['iro',...(paths.referenceVoices??[]).map(v=>v.id)]
    .map(id=>referenceFor(id,paths)).filter(Boolean);
  if(!library||paths!==voicePaths)return shared;
  return [...shared,...library.catalog().filter(r=>!shared.some(v=>v.id===r.id))];
}
