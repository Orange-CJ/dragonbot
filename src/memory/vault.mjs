import {createCipheriv,createDecipheriv,createHash,randomBytes} from 'node:crypto';
import {readFileSync,writeFileSync,renameSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';

// The WPF process unwraps this installation's random key with Windows DPAPI.
// Bind every file to one bot and one private user, including its authentication tag.
export function openVault(folder, key, app, owner) {
  if (!app || !owner || key.length !== 32) throw new Error('vault identity');
  const id=createHash('sha256').update(JSON.stringify(['v2',String(app),String(owner)])).digest();
  const file=join(folder,'memory-'+id.toString('hex')+'.enc');
  return openPrivateJson(file,key,id,data=>data?.version===2&&Array.isArray(data.notes));
}

// Private application settings can use the same DPAPI-wrapped installation
// key with their own file, authenticated identity and schema, outside chat.
export function openPrivateJson(file,key,id,valid) {
  if(key.length!==32||!id?.length)throw new Error('vault identity');
  return {
    load(){
      let bytes;
      try {bytes=readFileSync(file);} catch(e){if(e.code==='ENOENT')return null;throw e;}
      const cipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
      cipher.setAAD(id);
      cipher.setAuthTag(bytes.subarray(12,28));
      const raw=Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]);
      try {
        const data=JSON.parse(raw.toString('utf8'));
        if(!valid(data))throw new Error('vault version');
        return data;
      } finally {raw.fill(0);}
    },
    save(data){
      const iv=randomBytes(12);
      const cipher=createCipheriv('aes-256-gcm',key,iv);
      cipher.setAAD(id);
      const ciphertext=Buffer.concat([cipher.update(JSON.stringify(data),'utf8'),cipher.final()]);
      const tmp=file+'.'+randomBytes(8).toString('hex')+'.tmp';
      // Same-volume replacement. No chat content is ever written in plaintext.
      try {
        writeFileSync(tmp,Buffer.concat([iv,cipher.getAuthTag(),ciphertext]),{flag:'wx',flush:true,mode:0o600});
        renameSync(tmp,file);
      } catch(e){try{unlinkSync(tmp);}catch{}throw e;}
    }
  };
}
