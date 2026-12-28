import {createInterface} from 'node:readline';
import {existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {projectRoot} from '../src/paths.mjs';
import {components,installComponent} from './setup/components.mjs';
import {installDeps,npmRunner,pinRuntime} from './setup/npm.mjs';
import {run} from './setup/files.mjs';

const help=[
  '双击 安装环境.cmd 进入菜单，或运行 npm run setup -- 加以下参数。',
  '  --basic                  仅安装基础环境',
  '  --check                  仅检查，不安装',
  '  --repair                 重新安装所选 npm 依赖',
  '  --memory --preview --phone --ffmpeg     可按需组合',
  '  --zh --ja                下载 VoxCPM 2（中日）或 Irodori（日语），可同时选',
  '  --breeze 已有目录         连接本机 Breeze TTS 2（中文）',
  '  --rvc 已有目录            连接本机 RVC',
  '  --silver 角色目录 Studio目录    安装银龙形象',
  '  --cubism SDK压缩包        使用已取得授权的官方 Web 5 R6 原包',
  '  --memory-from 目录 或 --preview-from 安装包    复用本地文件'
].join('\n');
const prompts={
  breeze:['可信的 Breeze TTS 2 根目录（包含 .venv、engine 和 models）'],
  rvc:['可信的 RVC 根目录（包含 runtime、infer 和 assets）'],
  silver:['角色目录 characters/astra','LangCore Studio 源码目录'],
  cubism:['已阅读并同意 Live2D 许可后，指定官方 CubismSdkForWeb-5-r.6.zip']
};
const clean=value=>value.trim().replace(/^"(.*)"$/,'$1').replace(/^'(.*)'$/,'$1').trim();

export function parseArgs(args){
  if(!args.length)return {menu:true};
  if(args.length===1&&['--menu','--check','--help'].includes(args[0]))return {[args[0].slice(2)]:true};
  const selected=new Map();
  let repair=false;
  for(let i=0;i<args.length;i++){
    const flag=args[i];
    if(flag==='--repair'){repair=true;continue;}
    if(flag==='--basic'){if(args.length!==1)throw Error('--basic 需单独使用');continue;}
    const from=['--memory-from','--preview-from'].includes(flag);
    const key=flag.slice(2,from?-5:undefined);
    if(!flag.startsWith('--')||!Object.hasOwn(components,key)||selected.has(key))throw Error('安装参数未知或重复，请用 --help 查看。');
    const paths=[];
    const count=from?1:prompts[key]?.length??0;
    for(let n=0;n<count;n++){
      const input=clean(args[++i]??'');
      if(!input||input.startsWith('--'))throw Error(flag+' 缺少本地路径');
      paths.push(resolve(input));
    }
    selected.set(key,paths);
  }
  return {selected,repair};
}

export function menuChoice(line){
  const text=line.trim().toLowerCase();
  if(text==='q')return {cancel:true};
  if(text==='c')return {check:true};
  if(!text||text==='0')return parseArgs(['--basic']);
  const entries=text.split(/[\s,，、]+/).filter(Boolean);
  const names=Object.keys(components);
  if(!entries.length||entries.some(k=>!/^[1-9]\d*$/.test(k)||Number(k)>names.length))throw Error('请填写 1 到 '+names.length+' 的选项编号，多项用空格分隔。');
  return {selected:new Map(entries.map(k=>[names[Number(k)-1],[]]))};
}

export async function menu(ask){
  console.log('\n回车  安装基础环境，适合先试电脑原生通话、文字聊天');
  console.log('  C   只检查本机环境      Q   退出\n');
  console.log('可选组件（会同时安装基础环境）');
  Object.values(components).forEach((name,i)=>console.log('  '+(i+1)+'   '+name));
  console.log('\n安装 VoxCPM 2 和 Irodori 需要 NVIDIA 显卡和支持 CUDA 13 的驱动。');
  console.log('安装器不收集密钥，不绑定 QQ，不启动通话。');
  let plan;
  while(!plan){
    const line=await ask('要加哪些组件？例如 1 2 3，直接回车只装基础环境 > ');
    if(line===null)return {cancel:true};
    try{plan=menuChoice(line);}catch(error){console.log(error.message);}
  }
  if(!plan.selected)return plan;
  const voices=['zh','ja'].filter(k=>plan.selected.has(k));
  if(voices.length){
    console.log('\n已选 '+voices.map(k=>components[k]).join('、')+'。');
    console.log('另需下载 Python、PyTorch 等。首套建议预留 15 GB，两套共预留 25 GB。');
    if(voices.includes('ja'))console.log('日语自带「银龙」声线，无需另备参考音。');
    if(voices.includes('zh'))console.log('VoxCPM 2 可合成中文和日语，请导入有权使用的参考 WAV。');
    const confirm=await ask('确定安装以上本地语音？输入 Y 继续，回车跳过语音 > ');
    if(confirm===null)return {cancel:true};
    if(!/^y(es)?$/i.test(confirm.trim()))for(const key of voices)plan.selected.delete(key);
  }
  for(const [key,paths] of plan.selected){
    if(!prompts[key])continue;
    console.log('\n'+components[key]+'。可拖入文件或文件夹，直接回车跳过该项。');
    for(const question of prompts[key]){
      const answer=await ask(question+' > ');
      if(answer===null)return {cancel:true};
      if(!clean(answer)){plan.selected.delete(key);break;}
      paths.push(resolve(clean(answer)));
    }
  }
  return plan;
}
async function promptPlan(){
  const terminal=createInterface({input:process.stdin,output:process.stdout,crlfDelay:Infinity});
  const rows=terminal[Symbol.asyncIterator]();
  try{return await menu(async message=>{
    process.stdout.write(message);
    const next=await rows.next();
    return next.done?null:next.value;
  });}finally{terminal.close();}
}

export async function applyOptions(selected,context,install=installComponent){
  const results=[];
  for(const [key,values] of selected){
    const name=components[key].split(' · ')[0];
    console.log('\n安装 '+name);
    try{
      const detail=await install(key,values,context);
      results.push({key,name,ok:true,detail});
    }catch(error){
      results.push({key,name,ok:false,detail:error.message});
      console.error('  '+name+' 未完成，继续其余项目。');
    }
  }
  return results;
}
async function main(){
  let plan=parseArgs(process.argv.slice(2));
  if(plan.help){console.log(help);return;}
  if(process.platform!=='win32'||process.arch!=='x64'||Number(process.versions.node.split('.')[0])<22)
    throw Error('需要 Windows x64 和 64 位 Node.js 22+（含 npm）。');
  if(plan.menu)plan=await promptPlan();
  if(plan.cancel){console.log('已退出。');return;}
  const local=join(projectRoot,'local');
  const doctor=()=>run(process.execPath,[join(projectRoot,'scripts','doctor.mjs'),...(plan.check?[]:['--compact'])],
    {env:{...process.env,ASTRA_QQ_LOCAL:local},label:'环境检查，请根据上面的缺少项处理'});
  if(plan.check){doctor();return;}
  console.log('\n配置基础环境 · Node.js '+process.version);
  if(!existsSync(join(projectRoot,'package-lock.json')))throw Error('缺少 package-lock.json，请完整解压源码。');
  const npm=npmRunner(local);
  installDeps(projectRoot,npm,local,plan.repair);
  pinRuntime(local,npm);
  const results=await applyOptions(plan.selected,{local,npm,repair:plan.repair});
  console.log('\n检查安装结果');
  let healthy=true;
  try{doctor();}catch{healthy=false;}
  console.log('\n'+(healthy?'基础环境已就绪。双击「启动 DragonBot.cmd」打开面板。':'基础检查未通过，请先处理上面的缺少项。'));
  for(const {name,ok,detail} of results)console.log('  '+(ok?'✓ ':'× ')+name+'  '+detail);
  if(results.some(r=>r.ok&&r.key==='ja'))
    console.log('到「通话中心」选「日语」，点「合成试听」听一句问候。已有声线选择会保留。');
  if(results.some(r=>r.ok&&r.key==='zh'))
    console.log('首次使用中文，请到「通话中心」选「中文」，点「编辑声线」导入有权使用的参考 WAV。');
  if(results.some(r=>!r.ok)){
    console.log('部分组件未完成。可重新运行安装器，只选需要重试的项目。');
    process.exitCode=1;
  }
  if(!healthy)process.exitCode=1;
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)
  main().catch(error=>{console.error('配置未完成。'+error.message);process.exitCode=1;});
