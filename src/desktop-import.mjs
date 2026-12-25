// File import is an explicit local desktop command. QQ, HTTP and models
// never receive a path or a file-reading tool. Read again at confirmation.
import {closeSync,fstatSync,lstatSync,openSync,readSync} from 'node:fs';
import {extname,isAbsolute} from 'node:path';
import {createHash} from 'node:crypto';

export function checkImport(ok,code='file'){
  if(!ok)throw new ImportIssue(code);
}
class ImportIssue extends Error {}
export function importFailure(err){
  return {result:err instanceof ImportIssue?err.message:'file'};
}
export const fingerprint=(...parts)=>{
  const hash=createHash('sha256');
  for(const part of parts){
    const bytes=Buffer.isBuffer(part)?part:Buffer.from(JSON.stringify(part));
    hash.update(String(bytes.length)+':').update(bytes);
  }
  return hash.digest('hex');
};

export function readSelected(file,formats,limit){
  checkImport(typeof file==='string'&&isAbsolute(file)&&!/^[/\\]{2}/.test(file)&&
    (process.platform!=='win32'||/^[a-z]:[\\/][^:]+$/i.test(file))&&formats.includes(extname(file).toLowerCase()));
  checkImport(lstatSync(file).isFile());
  const fd=openSync(file,'r');
  try{
    const st=fstatSync(fd);
    checkImport(st.isFile()&&st.size>0);
    checkImport(st.size<=limit,'tooLarge');
    const bytes=Buffer.alloc(st.size);
    for(let offset=0;offset<st.size;){
      const size=readSync(fd,bytes,offset,st.size-offset,null);
      checkImport(size>0,'conflict');
      offset+=size;
    }
    checkImport(fstatSync(fd).size===st.size,'conflict');
    return bytes;
  }finally{closeSync(fd);}
}
