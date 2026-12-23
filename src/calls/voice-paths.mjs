import {readFileSync} from 'node:fs';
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
  return {
    ttsHome: resolve(root, config.ttsHome ?? 'tts'),
    rvcHome: resolve(root, config.rvcHome ?? 'rvc'),
    referenceSha256: sha.toLowerCase(),
    rvcWeights: weights
  };
}
export const voicePaths = Object.freeze(readVoicePaths());
