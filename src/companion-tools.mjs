// Short-lived desktop helper. No QQ login, transcript, tools or memory vault.
import {createInterface} from 'node:readline';
import {avatarLibrary} from './calls/avatar.mjs';
import {listModels} from './chat/provider.mjs';
import {parseCompanion} from './companion.mjs';

delete process.env.OPENAI_API_KEY;
async function handle(req){
  if(req?.action==='avatars'){
    try{
      return {models:avatarLibrary().models.map(({id,label})=>({id,label}))};
    }catch{return {models:[]};}
  }
  if(req?.action==='models'){
    const ids=await listModels({protocol:req.protocol,endpoint:req.endpoint},req.credential);
    return {ids};
  }
  if(req?.action==='validate'){
    const profile=parseCompanion(req.profile);
    return {ok:true,endpoint:profile.endpoint};
  }
  return {error:'invalid'};
}
const input=createInterface({input:process.stdin,terminal:false});
for await(const line of input){
  let result;
  try{result=await handle(JSON.parse(line.replace(/^\uFEFF/,'')));}
  catch(e){
    result={error:[401,403].includes(e.http)?'auth':e.http?'http':e.message==='profile'?'profile':
      e.message==='endpoint'?'endpoint':'failed'};
  }
  process.stdout.write(JSON.stringify(result)+'\n');
  break;
}
