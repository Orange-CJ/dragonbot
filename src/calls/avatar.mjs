import {createHash} from 'node:crypto';
import {lstatSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {localRoot} from '../paths.mjs';

// Executable code shares the call's origin. Never serve a user-selected script
// or a generic local directory. Only this audited, reproducible build can run.
export const localVersion='silver-v1';
export const runtimeDigest='ad4ab030592355c5cd2471933d01c952584d7e83770a2c049893fc9da93271a8';
export const modelDigest='40cad63de08e57ebabe9af2d0b1eb75437ebb03cb2433bfd8e444d92fcb4a4cb';

function checked(path,size,digest){
  const info=lstatSync(path);
  if(!info.isFile()||info.size!==size)throw Error('avatar size');
  const bytes=readFileSync(path);
  if(createHash('sha256').update(bytes).digest('hex')!==digest)throw Error('avatar version');
  return bytes;
}

export function loadAvatar(root=localRoot){
  try{
    const base=join(root,'avatar'),dir=join(base,localVersion);
    if(!lstatSync(base).isDirectory()||!lstatSync(dir).isDirectory())return null;
    const code=checked(join(dir,'runtime.js'),166424,runtimeDigest);
    const model=checked(join(dir,'model.bin'),17854899,modelDigest);
    let decisions=false;
    try{
      const flag=join(dir,'decisions.enabled'),info=lstatSync(flag);
      decisions=info.isFile()&&info.size<=8&&readFileSync(flag,'utf8').trim()==='on';
    }catch{} // Local animation never implies consent to the metered service.
    return {code,model,decisions};
  }catch{return null;}
}
