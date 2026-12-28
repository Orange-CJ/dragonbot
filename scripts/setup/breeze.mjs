import {existsSync,readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {hasEngine,readVoicePaths} from '../../src/calls/voice-paths.mjs';
import {regular,save} from './files.mjs';
import {chineseVoiceStatus} from './tts.mjs';

// The user's local installation owns its venv, source and weights. Only the
// trusted install path goes in local/config.json. No downloaded code runs here.
export function linkBreeze(local,folder){
  if(!folder?.trim()||/^[\\/]{2}/.test(folder))throw Error('请指定本机已有的 Breeze TTS 2 目录');
  const home=resolve(folder),paths=readVoicePaths(local);
  if(paths.error)throw Error(paths.error);
  if(!hasEngine('breeze',{...paths,breezeHome:home}))
    throw Error('Breeze TTS 2 文件不完整，请选择含 .venv、engine 和 models/Breeze-TTS-2 的根目录');
  const status='已连接，'+chineseVoiceStatus({...paths,breezeHome:home});
  const file=join(local,'config.json');
  if(existsSync(file)&&!regular(file))throw Error('配置路径异常，未修改');
  const old=existsSync(file)?readFileSync(file):null;
  const config=old?JSON.parse(old.toString('utf8').replace(/^\uFEFF/,'')):{};
  if(config.breezeHome&&paths.breezeHome.toLowerCase()===home.toLowerCase())return status;
  if(old){
    save(join(local,'backups','config-before-breeze-'+Date.now()+'.json'),old);
    if(!readFileSync(file).equals(old))throw Error('配置刚被其他程序修改，请重试');
  }
  save(file,JSON.stringify({...config,breezeHome:home},null,2)+'\n',{replace:!!old});
  return status;
}
