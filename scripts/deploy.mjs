import {existsSync, readdirSync} from 'node:fs';
import {basename, join} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {projectRoot} from '../src/paths.mjs';
import {collect} from './source.mjs';
import {prepare, sourceHash} from './releases/build.mjs';
import {installedHome, json, layout, locked, readEntry, receipt, releaseId} from './releases/store.mjs';
import {activate, destination} from './releases/switch.mjs';
import {windowsHost} from './releases/windows.mjs';

const recovery = installedHome();
function location() {
  if (recovery) return layout(recovery);
  const config = join(projectRoot, 'local', 'deploy.json');
  if (existsSync(config)) return layout(json(config).home);
  return layout(join(process.env.LOCALAPPDATA, 'Programs', 'AstraQQ'));
}

async function status(paths, host) {
  const {current, previous} = readEntry(paths);
  const running = await host.read();
  let ready, source;
  try { if (existsSync(paths.ready)) ready = json(paths.ready).id; }
  catch { ready = '版本记录异常'; }
  // A half-edited source tree must never prevent a rollback.
  if (!recovery) {
    try { source = sourceHash(collect()); }
    catch { console.log('当前源码未通过清单检查，仍可恢复已验证的版本。'); }
  }
  console.log('\nAstra QQ  ·  本机版本\n');
  console.log('安装位置    ' + paths.home);
  console.log('日常入口    ' + (current || '尚未部署'));
  console.log('上一版本    ' + (previous || '无'));
  console.log('最近准备    ' + (ready || '无'));
  console.log('正在运行    ' + (running ? (running.release || '原面板') + '  ·  ' + running.phase : '未运行'));
  const entries = existsSync(paths.releases) ? readdirSync(paths.releases).filter(id => releaseId.test(id)).sort().reverse() : [];
  const matched = [];
  for (const id of entries) {
    try {
      const data = receipt(paths, id);
      const same = !!source && data.source === source;
      if (same) matched.push(id);
      if (entries.indexOf(id) < 8 || id === current || id === previous) {
        console.log('  ' + id + '  ·  ' + (data.commit?.slice(0, 8) || '本地快照') +
          (data.dirty ? ' + 未提交改动' : '') + (same ? '  ·  与源码一致' : ''));
      }
    } catch { console.log('  ' + id + '  ·  版本记录异常'); }
  }
  if (recovery) console.log('\n正在使用已安装版本的恢复工具。');
  else if (source) console.log(matched.includes(current) ? '\n日常入口已同步当前源码。' : '\n当前源码尚未同步到日常入口。');
}

async function main() {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('部署工具需要 Windows x64');
  const paths = location();
  if (recovery) receipt(paths, basename(projectRoot), true);
  const host = windowsHost(paths);
  let [action = 'status', id, ...rest] = process.argv.slice(2);
  if (action === 'menu') {
    await status(paths, host);
    const prompt = createInterface({input: process.stdin, output: process.stdout});
    try {
      const option = await prompt.question(recovery
        ? '\n  2  回到上一版\n  4  启用最近准备的版本\n  0  退出\n\n请选择  '
        : '\n  1  验证并部署当前源码\n  2  回到上一版\n  3  仅准备版本\n  4  启用最近准备的版本\n  0  退出\n\n请选择  ');
      action = ({'1':'deploy', '2':'rollback', '3':'prepare', '4':'activate'})[option.trim()];
      if (!action) return;
      if (recovery && ['deploy','prepare'].includes(action)) return;
      if (action !== 'prepare' && (await prompt.question('将重启 Astra，保留账号和记忆。继续请输入 Y  ')).trim().toLowerCase() !== 'y') return;
    } finally { prompt.close(); }
  }
  if (rest.length || (id && !['activate','rollback'].includes(action))) throw Error('参数无效');
  if (action === 'status') return status(paths, host);
  if (recovery && ['deploy','prepare'].includes(action)) throw Error('请从开发仓库准备新版本');
  if (!['prepare','activate','deploy','rollback'].includes(action)) throw Error('支持 status、prepare、activate、deploy 和 rollback');
  await locked(paths, async () => {
    if (action === 'prepare' || action === 'deploy') {
      const candidate = prepare(paths);
      if (action === 'prepare') return;
      id = candidate.id;
    }
    const selected = destination(paths, action, id);
    const result = await activate(paths, selected, host);
    console.log('日常入口已指向 ' + selected + '，状态 ' + result.phase);
  });
}
main().catch(error => {
  console.error('未能完成版本操作。' + error.message);
  process.exitCode = 1;
});
