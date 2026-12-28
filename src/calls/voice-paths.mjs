import {existsSync,lstatSync,readFileSync,realpathSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join, resolve} from 'node:path';
import {ttsSettings} from './tts-models.mjs';
import {localRoot,projectRoot,silverDragon} from '../paths.mjs';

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
  for (const key of ['ttsHome', 'rvcHome', 'breezeHome']) {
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
    try{
      referenceVoices.push({id,name,sha256:sha256.toLowerCase(),...(language?{language}:{}),...ttsSettings(entry,language)});
    }catch{return {error:'请检查 referenceVoices 中的 TTS 模型、可用语言与 Breeze 参考音逐字稿'};}
  }
  return {
    ttsHome: resolve(root, config.ttsHome ?? 'tts'),
    ...(config.breezeHome?{breezeHome:resolve(root,config.breezeHome)}:{}),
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

export function hasIrodoriFiles(home){
  return !!home&&['Irodori-TTS/.venv/Scripts/python.exe','Irodori-TTS/irodori_tts',
    'cache/hf/hub/models--Aratako--Irodori-TTS-v5-Small'].every(name=>existsSync(join(home,name)));
}

// The bundled default and configured local WAVs are pinned separately.
// A selected ID is never interpreted as a filename from a caller.
function configuredReference(id,paths) {
  if (!paths.ttsHome) return null;
  const bundled=id==='iro'&&!paths.referenceSha256;
  if(bundled&&!hasIrodoriFiles(paths.ttsHome))return null;
  const entry = id==='iro' ? {id:'iro',name:'Iro',sha256:bundled?silverDragon.sha256:paths.referenceSha256}
    : paths.referenceVoices?.find(item=>item.id===id);
  if (!entry?.sha256) return null;
  const file=bundled?join(projectRoot,silverDragon.asset):join(paths.ttsHome,'references',entry.id+'.wav');
  try {
    const stat=lstatSync(file);
    const expected=bundled?join(realpathSync(projectRoot),silverDragon.asset):
      join(realpathSync(paths.ttsHome),'references',entry.id+'.wav');
    if (!stat.isFile() || stat.size>32*1024*1024 || stat.size<44 ||
        realpathSync(file)!==expected) return null;
    const bytes=readFileSync(file);
    if(bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WAVE'||
        createHash('sha256').update(bytes).digest('hex')!==entry.sha256)return null;
    // Older installations registered this exact recording as a local "iro".
    // An unrelated clip with the same filename keeps its previous settings.
    if(id==='iro'&&entry.sha256===silverDragon.sha256)
      return {...entry,file,name:'银龙',language:'ja',...(bundled?{bundled:true}:{})};
    return {...entry,file};
  }catch{return null;}
}

export function referenceFor(id='iro',paths=voicePaths){
  const entry=configuredReference(id,paths);
  if(!library||paths!==voicePaths)return entry;
  if(!entry&&(id==='iro'||paths.referenceVoices?.some(v=>v.id===id)))return null;
  return library.resolve(id,entry);
}
export function configuredReferences(paths=voicePaths){
  return ['iro',...(paths.referenceVoices??[]).map(v=>v.id)]
    .map(id=>configuredReference(id,paths)).filter(Boolean);
}
export function referenceCatalog(paths=voicePaths) {
  const shared=configuredReferences(paths);
  return library&&paths===voicePaths?library.menu(shared).voices:shared;
}
