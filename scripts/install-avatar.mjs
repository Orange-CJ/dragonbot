import {readFileSync,writeFileSync,lstatSync,existsSync,renameSync,mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {resolve,join,dirname} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';
import {runtimeDigest,modelDigest,localVersion} from '../src/calls/avatar.mjs';

const models='https://github.com/Sonata1015/aigirls-live2d-usmodels/tree/13845c2d0b8988f794b0979861f77ff05f44cff9/characters/astra';
const studio='https://github.com/Misakago/langcore-live2d-studio/tree/eb433788158fd100ab014bb8f872af3085455424';
const entry=`export { Live2DWebGLRenderer as Renderer } from './src/engine/webglRenderer.ts';
export { Live2DPhysicsEngine as Physics } from './src/engine/physics.ts';
export { parseRigManifest as parse } from './src/characters/parseRig.ts';
export { createDefaultParams as defaults } from './src/types/live2d.ts';`;
const engineFiles=[
  'src/types/live2d.ts',
  'src/types/petBridge.ts',
  'src/engine/bezierWarp.ts',
  'src/engine/hairRoots.ts',
  'src/engine/gripBinding.ts',
  'src/engine/hairKeyforms.ts',
  'src/engine/bangsPassPlan.ts',
  'src/engine/tongueOut.ts',
  'src/accessories/accessoryProtocol.ts',
  'src/accessories/githubAccessoryRepo.ts',
  'src/accessories/userAccessories.ts',
  'src/engine/eyeLayerOpacity.ts',
  'src/engine/partRole.ts',
  'src/engine/expressionFrame.ts',
  'src/engine/eyeGazeConfig.ts',
  'src/engine/head9Axis.ts',
  'src/engine/body6Dof.ts',
  'src/engine/vbridgerMouth.ts',
  'src/engine/webglRenderer.ts',
  'src/engine/physics.ts',
  'src/characters/parseRig.ts'
];
const flags=["--bundle","--platform=browser","--target=es2021","--format=esm","--charset=utf8","--legal-comments=inline","--minify","--log-level=warning"];
const digest=buf=>createHash('sha256').update(buf).digest('hex');
function file(base,name,max=5*1024*1024){
  let path=base;
  for(const segment of name.split('/')){
    path=join(path,segment);
    if(lstatSync(path).isSymbolicLink())throw Error('不能使用链接 '+name);
  }
  const info=lstatSync(path);
  if(!info.isFile()||info.size>max)throw Error('文件有误 '+name);
  return readFileSync(path);
}
function readObject(path,name){
  return JSON.parse(file(path,name).toString('utf8').replace(/^\uFEFF/,''));
}

// One binary POST, with unchanged textures in rig order. Never send arbitrary local files.
export function packModel(path){
  const rig=readObject(path,'rig.json'),pack=readObject(path,'pack.json');
  if(pack.id!=='astra'||rig.schema!==2||!Array.isArray(rig.parts)||rig.parts.length>200)throw Error('请使用指定的 LangCore 银白龙姬角色包');
  const images=[],sizes={};
  for(const {src} of rig.parts){
    if(typeof src!=='string'||!/^parts\/[a-zA-Z0-9_-]+\.png$/.test(src))throw Error('只能引用本地 PNG 贴图');
    if(Object.hasOwn(sizes,src))continue;
    const bytes=file(path,src);
    if(bytes.readUInt32BE(0)!==0x89504e47)throw Error('贴图格式无效');
    sizes[src]=bytes.length;
    images.push(bytes);
  }
  const header=Buffer.from(JSON.stringify({rig,render:pack.render,sizes}));
  const prefix=Buffer.alloc(4);
  prefix.writeUInt32LE(header.length);
  return Buffer.concat([prefix,header,...images]);
}

function runtime(path,exe){
  if(execFileSync(exe,['--version'],{encoding:'utf8',windowsHide:true}).trim()!=='0.28.2')
    throw Error('需要 esbuild 0.28.2');
  const build=mkdtempSync(join(tmpdir(),'astra-engine-'));
  try{
    const sources=new Map();
    for(const name of engineFiles){
      const b=file(path,name);
      const dest=join(build,name);
      mkdirSync(dirname(dest),{recursive:true});
      writeFileSync(dest,b);
      sources.set(name,b);
    }
    writeFileSync(join(build,'entry.js'),entry);
    execFileSync(exe,['entry.js',...flags,'--outfile=runtime.js'],{cwd:build,windowsHide:true});
    return {sources,code:readFileSync(join(build,'runtime.js'))};
  }finally{rmSync(build,{recursive:true,force:true});}
}

export function install({model,studioDir,compiler,local,decisions=false}){
  const bytes=packModel(model);
  const {code,sources}=runtime(studioDir,compiler);
  if(digest(bytes)!==modelDigest||digest(code)!==runtimeDigest)throw Error('未通过角色或渲染器版本校验，请参阅可选组件说明');
  const dest=join(local,'avatar',localVersion);
  mkdirSync(dirname(dest),{recursive:true});
  if(existsSync(dest)){
    if(digest(file(dest,'runtime.js'))!==runtimeDigest||digest(file(dest,'model.bin',24*1024*1024))!==modelDigest)
      throw Error('目标目录已有不同文件，未覆盖');
    console.log('现有银龙模型和渲染器校验通过，已保留原有选项。');
    return;
  }
  const tmp=mkdtempSync(join(dirname(dest),'.install-'));
  try{
    writeFileSync(join(tmp,'model.bin'),bytes);
    writeFileSync(join(tmp,'runtime.js'),code);
    writeFileSync(join(tmp,'LICENSE.md'),file(model,'LICENSE.md'));
    const src=join(tmp,'langcore');
    mkdirSync(src);
    writeFileSync(join(src,'LICENSE'),file(studioDir,'LICENSE'));
    for(const [name,b] of sources){
      mkdirSync(dirname(join(src,name)),{recursive:true});
      writeFileSync(join(src,name),b);
    }
    writeFileSync(join(src,'entry.js'),entry);
    const credit=[
      'GPT 娘 · 银白龙姬　非官方同人，仅限个人非商业使用。',
      '原案 ZipZipPipe　https://space.bilibili.com/4168597',
      '模型 Sonata1015　'+models,
      'Astra 将原始贴图和绑定合并为本地资源，在通话中加入表情和口型控制。原画与绑定未修改。',
      '渲染器 LangCore Live2D Studio　AGPL-3.0-only　'+studio,
      '保留的源文件和构建入口位于 langcore 目录。使用 esbuild 0.28.2 在该目录重建。',
      'esbuild entry.js '+flags.join(' ')+' --outfile=runtime.js'
    ];
    writeFileSync(join(tmp,'NOTICE.md'),credit.join('\n\n')+'\n');
    if(decisions)writeFileSync(join(tmp,'decisions.enabled'),'on\n');
    renameSync(tmp,dest);
  }catch(err){rmSync(tmp,{recursive:true,force:true});throw err;}
  console.log('银龙已安装。下次接听前可以选择动态形象。');
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const [model,studioDir,compiler,local,choice,...rest]=process.argv.slice(2);
  if(!local||rest.length||(choice!==undefined&&choice!=='--decisions'))throw Error('请依次指定角色目录、Studio 目录、esbuild 程序、Astra 的 local 或 shared 目录。可选 --decisions');
  install({model:resolve(model),studioDir:resolve(studioDir),compiler:resolve(compiler),local:resolve(local),decisions:choice==='--decisions'});
}
