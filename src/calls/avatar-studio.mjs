// A separate loopback-only session, never exposed by the phone tunnel.
// The editor has no call token, API key, device access or chat endpoint.
import {createServer} from 'node:http';
import {once} from 'node:events';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {localRoot} from '../paths.mjs';
import {avatarLibrary,avatarRuntimes,readCharacter,saveCharacter} from './avatar.mjs';
import {maxBundle,openBundle} from './avatar-package.mjs';

const routes=new Map([
  ['/','studio/index.html'],['/studio.css','studio/studio.css'],['/studio.js','studio/studio.js'],
  ['/avatar.js','call/live-avatar.js'],['/avatar-options.js','call/avatar-options.js'],
  ['/cubism.js','call/live-cubism.js'],['/favicon.ico','../assets/astra.ico']
]);
const mime={'html':'text/html; charset=utf-8','js':'text/javascript; charset=utf-8','css':'text/css; charset=utf-8','ico':'image/x-icon'};
const safety={'Content-Security-Policy':"default-src 'none'; img-src 'self' blob:; connect-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  'Cache-Control':'no-store','Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff',
  'X-Frame-Options':'DENY','Referrer-Policy':'no-referrer','Permissions-Policy':'camera=(), microphone=(), display-capture=(), geolocation=()'};
function reply(res,status,body={},type='application/json; charset=utf-8'){
  if(res.destroyed||res.writableEnded)return;
  const bytes=Buffer.isBuffer(body)?body:Buffer.from(JSON.stringify(body));
  res.writeHead(status,{...safety,'Content-Type':type,'Content-Length':bytes.length});
  res.end(bytes);
}
async function payload(req,binary){
  const size=Number(req.headers['content-length']);
  if(req.headers['content-encoding']||req.headers['content-type']!==(binary?'application/octet-stream':'application/json')||
    !Number.isSafeInteger(size)||size<1||size>(binary?maxBundle:256*1024))throw Error('模型包不能超过 128 MB');
  const bytes=Buffer.allocUnsafe(size);
  let at=0;
  for await(const chunk of req){
    if(at+chunk.length>size)throw Error('文件传输不完整');
    at+=chunk.copy(bytes,at);
  }
  if(at!==size)throw Error('文件传输中断');
  return binary?bytes:JSON.parse(bytes);
}

export async function openAvatarStudio(root=localRoot,{idle=30*60000}={}){
  const files=avatarRuntimes(root),token=randomBytes(24).toString('hex'),expected=Buffer.from('Bearer '+token);
  const engines={cubism:files.has('/cubism-core.js'),langcore:files.has('/dragon-runtime.js')};
  for(const [route,name] of routes)files.set(route,{type:mime[name.split('.').at(-1)],bytes:readFileSync(new URL('../../web/'+name,import.meta.url))});
  let timer,host,pending,stopped=false,receiving=false;
  const close=()=>{
    if(stopped)return;
    stopped=true;clearTimeout(timer);pending=null;
    server.close();server.closeAllConnections();
  };
  const touch=()=>{clearTimeout(timer);timer=setTimeout(close,idle).unref();};
  async function serve(req,res){
    if(stopped||req.headers.host!==host)return reply(res,403);
    if(req.method==='GET'){
      const file=files.get(req.url);
      return file?reply(res,200,file.bytes,file.type):reply(res,404);
    }
    const auth=Buffer.from(req.headers.authorization||'');
    if(req.method!=='POST'||req.headers.origin!=='http://'+host||auth.length!==expected.length||!timingSafeEqual(auth,expected))return reply(res,403);
    touch();
    if(req.url==='/local/import'){
      if(receiving)return reply(res,409,{message:'请等上一个模型导入完成'});
      receiving=true;
      try{
        const pack=openBundle(await payload(req,true));
        if(stopped)return;
        if(!engines[pack.kind])throw Error('尚未安装对应的渲染组件');
        pending=pack;
        const {id,label,kind}=pack;
        return reply(res,200,{id,label,kind});
      }finally{receiving=false;}
    }
    const data=await payload(req,false);
    if(!data||typeof data!=='object'||stopped)return reply(res,400);
    if(req.url==='/local/list')return reply(res,200,{engines,...avatarLibrary(root)});
    if(req.url==='/local/save'){
      const result=saveCharacter(root,data,pending);
      if(pending?.id===data.id)pending=null;
      return reply(res,200,result);
    }
    if(req.url==='/local/model'){
      const bytes=pending&&pending.id===data.id?pending.bytes:readCharacter(root,data.id);
      return bytes?reply(res,200,bytes,'application/octet-stream'):reply(res,404);
    }
    if(req.url==='/local/close'){reply(res,200);setTimeout(close,80).unref();return;}
    return reply(res,404);
  }
  const server=createServer({maxHeaderSize:8192,headersTimeout:5500,requestTimeout:65000},(req,res)=>{
    serve(req,res).catch(e=>{
      const message=!e.code&&/^[\u4e00-\u9fff]/.test(e.message)?e.message:'无法读取形象，请检查文件和目录权限';
      reply(res,400,{message});
    });
  });
  server.maxConnections=16;server.setTimeout(70000,s=>s.destroy());
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  host='127.0.0.1:'+server.address().port;
  server.on('error',close);
  server.unref();touch();
  return {url:'http://'+host+'/#'+token,close,get closed(){return stopped;}};
}
