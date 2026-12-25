import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {localRoot, projectRoot, tunnelExe} from '../../src/paths.mjs';
import {supervisorOptions} from '../../src/calls/live-tunnel.mjs';
import {checkId, fingerprint, installedHome, launcherBytes, layout, locked, readEntry, receipt, setupFolders} from '../../scripts/releases/store.mjs';
import {reusable, safeEnv, seedShared} from '../../scripts/releases/build.mjs';
import {activate, destination} from '../../scripts/releases/switch.mjs';
import {assertIdle, healthy, windowsHost} from '../../scripts/releases/windows.mjs';

const quiet = () => {};
test('Phone tunnel supervisor resolves the same private binary without inheriting credentials', () => {
  const {env, cwd} = supervisorOptions();
  assert.equal(env.ASTRA_QQ_LOCAL, localRoot);
  assert.equal(cwd, dirname(tunnelExe));
  assert.equal(env.HOME, cwd);
  assert.deepEqual(Object.keys(env).sort(), ['ASTRA_QQ_LOCAL','HOME','Path','SystemRoot','TEMP','TMP','USERPROFILE']);
});
function put(file, data = 'fixture') {
  mkdirSync(dirname(file), {recursive: true});
  writeFileSync(file, data);
}
function setup(t) {
  const folder = mkdtempSync(join(tmpdir(), 'Astra 版本测试 '));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  const paths = layout(join(folder, '独立安装'));
  setupFolders(paths);
  const local = join(folder, 'local');
  put(join(local, 'prompts/人格设定.md'), '个人配置');
  put(join(local, 'qq.dpapi'));
  put(join(local, 'deploy.json'));
  seedShared(paths, local);
  const release = number => {
    const scratch = join(paths.releases, 'scratch-' + number);
    put(join(scratch, 'desktop/panel.ps1'), String(number));
    put(join(scratch, 'node_modules/test/file.js'));
    const digest = fingerprint(scratch);
    const id = 'r2026010100000' + number + '-' + digest.slice(0, 12);
    const dir = join(paths.releases, id);
    put(join(dir, 'desktop/panel.ps1'), String(number));
    put(join(dir, 'node_modules/test/file.js'));
    put(join(dir, '.astra-release.json'), JSON.stringify({schema: 1, id, digest, memory: false}));
    return id;
  };
  const a = release(1), b = release(2);
  put(paths.ready, JSON.stringify({id: b}));
  return {paths, local, a, b};
}

function fakeHost() {
  let count=0;
  return {
    state: null, events: [],
    async read() { return this.state; },
    async start(id) {
      this.events.push('start ' + id);
      this.state = {pid: ++count, release: id, phase: 'connecting'};
      return this.state;
    },
    async check(instance, id) {
      this.events.push('check ' + id);
      this.onCheck?.(id);
      this.state.phase = 'online';
      return this.state;
    },
    async stop(state) {
      assert.equal(state.pid, this.state.pid);
      this.events.push('stop ' + state.release);
      this.state = null;
    }
  };
}

test('A prepared release is inert until activated. Updating and rolling back preserve every shared file', async t => {
  const {paths, local, a, b} = setup(t);
  const host = fakeHost();
  assert.equal(readEntry(paths).current, null);
  assert.equal(destination(paths, 'activate'), b);
  assert.throws(() => destination(paths, 'rollback'));
  await activate(paths, a, host, quiet);
  const memory = join(paths.shared, 'memory-test.enc');
  const prompt = join(paths.shared, 'prompts/人格设定.md');
  put(memory, 'private');
  put(prompt, '个人改动');
  seedShared(paths, local);
  assert.ok(!existsSync(join(paths.shared, 'qq.dpapi')));
  assert.ok(!existsSync(join(paths.shared, 'deploy.json')));
  host.onCheck = () => assert.equal(readEntry(paths).current, a);
  await activate(paths, b, host, quiet);
  host.onCheck = null;
  assert.equal(readEntry(paths).current, b);
  assert.equal(destination(paths, 'rollback'), a);
  await activate(paths, destination(paths, 'rollback'), host, quiet);
  assert.equal(readEntry(paths).current, a);
  assert.equal(readEntry(paths).previous, b);
  assert.equal(host.state.release, a);
  assert.equal(readFileSync(memory,'utf8'), 'private');
  assert.equal(readFileSync(prompt,'utf8'), '个人改动');
});

test('Failure to reach QQ stops only the candidate, relaunches the old build and never edits the launcher', async t => {
  const {paths, a, b} = setup(t);
  const host = fakeHost();
  await activate(paths, a, host, quiet);
  host.events.length=0;
  const before = readFileSync(paths.launcher);
  host.onCheck = id => { if (id === b) throw Error('模拟启动失败'); };
  await assert.rejects(activate(paths, b, host, quiet), /模拟启动失败/);
  assert.deepEqual(host.events, ['stop ' + a, 'start ' + b, 'check ' + b, 'stop ' + b, 'start ' + a, 'check ' + a]);
  assert.equal(host.state.phase, 'online');
  assert.deepEqual(readFileSync(paths.launcher), before);
});

test('A corrupted dependency or malformed release id is rejected before disturbing a working panel', async t => {
  const {paths, a, b} = setup(t);
  const host = fakeHost();
  await activate(paths, a, host, quiet);
  host.events.length=0;
  put(join(paths.releases, b, 'node_modules/test/file.js'), 'changed');
  await assert.rejects(activate(paths, b, host, quiet), /校验失败/);
  assert.deepEqual(host.events, []);
  assert.equal(readEntry(paths).current, a);
  for (const id of ['..', 'legacy\\folder', null, '../other', a + '\n', '']) assert.throws(() => checkId(id));
  assert.throws(() => layout(projectRoot));
  assert.throws(() => layout('relative/path'));
});

test('Refuse an active conversation, invitation, video call, login or unconfirmed preference update', async t => {
  const {paths, a} = setup(t);
  const host = fakeHost();
  for (const state of [{phase: 'thinking'}, {phase: 'typing'}, {phase:'speaking'}, {busy: true}, {callPhase: 'opening'}, {callPhase:'ready'},
                       {callPhase:'connecting'}, {callPhase:'active'}, {biliPhase:'scanned'}, {biliPhase:'checking'}]) {
    host.state = state;
    await assert.rejects(activate(paths, a, host, quiet));
  }
  assert.deepEqual(host.events, []);
  assert.doesNotThrow(() => assertIdle({phase:'answered',callPhase:'ended'}));
});

test('Unknown launchers and altered managed launchers are never overwritten', async t => {
  const {paths, a, b} = setup(t);
  const host = fakeHost();
  put(paths.launcher, 'unrelated launcher');
  await assert.rejects(activate(paths, a, host, quiet), /无法识别/);
  put(paths.launcher, Buffer.concat([launcherBytes(a, b), Buffer.from('unexpected')]));
  assert.throws(() => readEntry(paths));
  assert.equal(host.events.length, 0);
});

test('An original flat installation stays directly recoverable after migration', async t => {
  const {paths, a} = setup(t);
  const host = fakeHost();
  const original=readFileSync(join(projectRoot,'启动 Astra QQ.cmd'),'utf8')
    .replace('%~dp0desktop','%~dp0AstraQQ').replace('beside the desktop folder','beside the AstraQQ folder');
  put(paths.launcher, original);
  for (const name of ['panel.ps1', 'panel.xaml', 'bridge.mjs', 'package.json']) put(join(paths.legacy,name));
  assert.equal(readEntry(paths).current,'legacy');
  await activate(paths, a, host, quiet);
  assert.equal(readFileSync(paths.original, 'utf8'),original);
  assert.equal(destination(paths,'rollback'),'legacy');
  await activate(paths, 'legacy', host, quiet);
  assert.equal(readEntry(paths).current,'legacy');
  assert.equal(readEntry(paths).previous,a);
  assert.equal(readFileSync(join(paths.legacy,'panel.ps1'),'utf8'),'fixture');
  assert.ok(receipt(paths, a, true));
});

test('A concurrent command cannot enter the same deployment lock. A failed command releases it', async t => {
  const {paths} = setup(t);
  await assert.rejects(locked(paths, async () => {
    await assert.rejects(locked(paths, async () => {}), /已有部署/);
    throw Error('interrupted');
  }), /interrupted/);
  assert.equal(await locked(paths, async () => 'available'), 'available');
});

test('Only the exact installed layout exposes a standalone recovery menu', t => {
  const {paths, a} = setup(t);
  const dir = join(paths.releases, a);
  assert.equal(installedHome(dir), paths.home);
  assert.equal(installedHome(dir + '/'), paths.home);
  assert.equal(installedHome(paths.legacy), null);
  assert.equal(installedHome(join(paths.releases, 'r20260101000009-000000000001')), null);
  const stray = join(paths.home, 'other', 'releases', a);
  put(join(stray, '.astra-release.json'), '{}');
  assert.equal(installedHome(stray), null);
});

test('Identical deployment keeps the rollback target and does not restart or reuse damaged files', async t => {
  const {paths, a, b} = setup(t);
  const old = receipt(paths, a);
  const next = receipt(paths, b);
  assert.deepEqual(reusable(paths, a, old), old);
  assert.deepEqual(reusable(paths, a, next), next);
  for (const change of [{memory:true},{source:'changed'},{commit:'other'},{dirty:true}]) {
    assert.equal(reusable(paths, a, {...old,...change}), null);
  }
  put(join(paths.releases, a,'desktop/panel.ps1'), 'changed');
  assert.equal(reusable(paths, a, old), null);
  const host = fakeHost();
  put(paths.launcher, launcherBytes(b, a));
  host.state = {release:b, phase:'online', pid:process.pid, bridgePid:process.pid};
  await activate(paths,b,host,quiet);
  assert.equal(host.events.length,0);
  assert.equal(readEntry(paths).previous,a);
});

test('A competing edit during startup is preserved and the trial is stopped', async t => {
  const {paths, a, b} = setup(t);
  const host = fakeHost();
  await activate(paths, a, host, quiet);
  host.onCheck = id => { if (id === b) put(paths.launcher, 'edited outside the manager'); };
  await assert.rejects(activate(paths, b, host, quiet), /未切换/);
  assert.equal(readFileSync(paths.launcher,'utf8'), 'edited outside the manager');
  assert.equal(host.state.release,a);
});

test('the release monitor reads local readiness from status.json without importing other counters',async t=>{
  const root=mkdtempSync(join(tmpdir(),'local-profile-status-'));
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:4}));
  const before=process.env.LOCALAPPDATA;
  let host;
  try{
    process.env.LOCALAPPDATA=root;
    host=windowsHost({});
  }finally{
    if(before===undefined)delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA=before;
  }
  mkdirSync(join(root,'AstraQQ'));
  for(const qqState of ['paused','unbound','connecting']){
    const status={release:'candidate',pid:process.pid,bridgePid:process.pid,phase:'local',counts:{qqState,notes:12}};
    writeFileSync(join(root,'AstraQQ','status.json'),JSON.stringify(status));
    const read=await host.read();
    assert.deepEqual(read.counts,{qqState});
    assert.equal(healthy(read,'candidate',process.pid),qqState!=='connecting');
  }
});
test('Health requires a matching panel, release, bridge and authenticated state. One-shot flags never propagate', () => {
  const state = {pid:20,bridgePid:21,release:'candidate',phase:'online'};
  const live = pid => pid === 20 || pid === 21;
  assert(healthy(state,'candidate',20,true,live));
  const local={...state,phase:'local'};
  for(const qqState of ['paused','unbound']){
    const ready={...local,counts:{qqState}};
    assert(healthy(ready,'candidate',20,true,live));
    assert(!healthy({...ready,bridgePid:0},'candidate',20,true,live));
    assert(!healthy(ready,'other',20,true,live));
  }
  for(const qqState of [undefined,'connecting','retry','badLogin','blocked']){
    assert(!healthy({...local,counts:{qqState}},'candidate',20,true,live));
  }
  const offline={...state,bridgePid:0,phase:'paused',allPaused:true};
  assert(healthy(offline,'candidate',20,true,live));
  assert(!healthy(offline,'other',20,true,live));
  assert(!healthy({...offline,allPaused:false},'candidate',20,true,live));
  assert(!healthy(state,'candidate',30,true,live));
  assert(!healthy(state,'other',20,true,live));
  assert(!healthy({...state,bridgePid:99},'candidate',20,true,live));
  assert(!healthy({...state,phase:'qr'},'candidate',20,true,live));
  assert(healthy({...state,phase:'qr'},'candidate',20,false,live));
  assert(!healthy({...state,phase:'noNode'},'candidate',20,false,live));
  for (const name of ['OPENAI_API_KEY','ASTRA_QQ_TEST_ONCE','ASTRA_LIVE_INVITE_ONCE','NODE_OPTIONS','ASTRA_QQ_LOCAL']) {
    assert.equal(safeEnv()[name], undefined);
  }
});
