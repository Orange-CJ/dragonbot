import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFileSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, isAbsolute, join, resolve} from 'node:path';
import {ffmpegSha256, projectRoot, tunnelSha256} from '../../src/paths.mjs';
import {readVoicePaths} from '../../src/calls/voice-paths.mjs';
import {collect, gitExecutable} from '../source.mjs';
import {fingerprint, inside, json, readEntry, receipt, regular, releaseId, replaceFile, sha} from './store.mjs';

const repoLocal = join(projectRoot, 'local');
const model = 'models/bge-small-zh-v1.5';
const modelFiles = ['LICENSE', 'model_quantized.onnx', 'tokenizer.json', 'tokenizer_config.json'];
const overlay = [
  'prompts/人格设定.md', 'prompts/语音人格.md', 'assets/astra-ns.jpg',
  ...['marin','silver','sugar','frost','harema','bailin'].map(name => 'assets/voice-' + name + '.wav'),
  'bin/cloudflared.exe', 'bin/cloudflared-LICENSE.txt', 'bin/ffmpeg.exe', 'bin/ffmpeg-LICENSE.txt'
];

function copyLocal(root, destination, name) {
  const from = join(root, name);
  if (relativeMismatch(from) || !inside(realpathSync(root), realpathSync(from))) {
    throw Error('本地资源不能经过链接 ' + name);
  }
  const to = join(destination, name);
  mkdirSync(dirname(to), {recursive: true});
  copyFileSync(regular(from), to, constants.COPYFILE_EXCL);
}
function relativeMismatch(file) {
  return resolve(realpathSync(file)).toLowerCase() !== resolve(file).toLowerCase();
}

function scratch(parent, prefix) {
  regular(parent, true);
  const temp = mkdtempSync(join(parent, prefix));
  const expected = realpathSync(temp);
  return {temp, dispose() {
    if (!existsSync(temp)) return;
    if (!inside(realpathSync(parent), expected) || realpathSync(regular(temp, true)) !== expected) {
      throw Error('临时目录已改变，保留现场');
    }
    rmSync(temp, {recursive: true, maxRetries: 3, retryDelay: 250});
  }};
}

// Seed exactly once. Later upgrades and rollbacks cannot replace personal edits.
export function seedShared(paths, local = repoLocal) {
  if (existsSync(paths.shared)) return regular(paths.shared, true);
  const {temp, dispose} = scratch(paths.store, '.seed-');
  try {
    const voice = readVoicePaths(local);
    if (voice.error) throw Error(voice.error);
    for (const name of overlay) {
      if (existsSync(join(local, name))) copyLocal(local, temp, name);
    }
    if (existsSync(join(local, model))) {
      for (const name of modelFiles) copyLocal(local, temp, model + '/' + name);
    }
    // Relative voice roots belong to the original local installation.
    if (existsSync(join(local,'config.json')) || existsSync(voice.ttsHome) || existsSync(voice.rvcHome)) {
      writeFileSync(join(temp, 'config.json'), JSON.stringify(voice, null, 2) + '\n');
    }
    // Keep a stable private runtime when the development shell has its own Node.
    const pin = join(local, 'node-path.txt');
    const pinned = existsSync(pin) ? readFileSync(regular(pin), 'utf8').replace(/^\uFEFF/,'').trim() : '';
    const node = pinned && isAbsolute(pinned) && existsSync(pinned) ? regular(pinned) : process.execPath;
    writeFileSync(join(temp, 'node-path.txt'), node + '\n');
    renameSync(temp, paths.shared);
    return paths.shared;
  } finally { dispose(); }
}

export function validateShared(paths) {
  const root = regular(paths.shared, true);
  const node = readFileSync(regular(join(root, 'node-path.txt')), 'utf8').replace(/^\uFEFF/,'').trim();
  if (!isAbsolute(node)) throw Error('shared/node-path.txt 需要填写绝对路径');
  const runtime = spawnSync(regular(node), ['--version'], {windowsHide: true, timeout: 5000, encoding: 'utf8', env: safeEnv()});
  if (runtime.status !== 0 || !/^v\d+\./.test(runtime.stdout) || Number(runtime.stdout.split('.')[0].slice(1)) < 22) {
    throw Error('部署版的 Node.js 不可用，请核对 shared/node-path.txt');
  }
  const config = readVoicePaths(root);
  if (config.error) throw Error(config.error);
  if (config.referenceSha256) {
    const audio = join(config.ttsHome, 'references', 'iro.wav');
    if (sha(readFileSync(regular(audio))) !== config.referenceSha256) throw Error('本机参考音频校验失败');
  }
  const exe = join(root, 'bin/cloudflared.exe');
  if (existsSync(exe) && sha(readFileSync(regular(exe))) !== tunnelSha256) throw Error('cloudflared 校验失败');
  const ffmpeg = join(root,'bin/ffmpeg.exe');
  if (existsSync(ffmpeg) && sha(readFileSync(regular(ffmpeg))) !== ffmpegSha256) throw Error('便携 FFmpeg 校验失败');
  return {node, withMemory: existsSync(join(root, model))};
}

export function safeEnv() {
  const keep = /^(?:PATH|SystemRoot|ComSpec|windir|SystemDrive|PATHEXT|TEMP|TMP|LOCALAPPDATA|APPDATA|USERPROFILE|HOMEDRIVE|HOMEPATH|ProgramFiles(?:\(x86\))?|ProgramData|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|LANG|CUDA_PATH|CUDA_VISIBLE_DEVICES)$/i;
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => keep.test(key)));
}

function npmCLI() {
  const pin = join(repoLocal, 'npm-path.txt');
  const options = [process.env.npm_execpath, existsSync(pin) && readFileSync(pin,'utf8').trim(),
    join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'),
    join(dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js')];
  const cli = options.find(file => file && /[\\/]npm-cli\.js$/i.test(file) && existsSync(file));
  if (!cli) throw Error('未找到 npm，请通过 npm run deploy:prepare 执行');
  return cli;
}

function run(node, args, folder, env, what, timeout = 180000) {
  const result = spawnSync(node, args, {cwd: folder, env, windowsHide: true, timeout,
    maxBuffer: 8 * 1024 * 1024, encoding: 'utf8'});
  if (result.error || result.status !== 0) {
    // Suppress private environment values and full assertion bodies.
    const summary = (result.stdout || '').split(/\r?\n/).filter(line => /^(?:✖ |not ok )/.test(line)).slice(0,4);
    throw Error(what + '失败。' + (result.error?.code || summary.join(' ') || '请检查依赖、网络与本机组件'));
  }
  return result.stdout;
}

function installAndTest(paths, stage, runtime, log) {
  const {temp, dispose} = scratch(paths.store, '.validation-');
  try {
    const npm = npmCLI();
    const env = {...safeEnv(), LOCALAPPDATA: temp, ASTRA_QQ_LOCAL: join(temp, 'local'),
      npm_config_cache: process.env.npm_config_cache || process.env.NPM_CONFIG_CACHE || join(paths.store, 'npm-cache'),
      npm_config_userconfig: join(temp, 'empty.npmrc'), npm_config_update_notifier: 'false',
      npm_config_fetch_retries: '2', npm_config_fetch_retry_mintimeout: '2000'};
    function install(dir) {
      run(runtime.node, [npm, 'ci', '--ignore-scripts', '--prefer-offline', '--no-audit', '--no-fund'],
        dir, env, '隔离安装 npm 依赖');
    }
    log('按锁文件安装独立依赖…');
    install(stage);
    if (runtime.withMemory) {
      install(join(stage,'src/memory/engine'));
      for (const name of modelFiles) copyLocal(paths.shared, env.ASTRA_QQ_LOCAL, model + '/' + name);
      run(runtime.node, ['scripts/setup-memory.mjs','--check'], stage, env, 'BGE 校验与试算');
    }
    log('在独立数据目录运行测试…');
    const output = run(runtime.node, ['--test', '--test-reporter=tap', 'tests/**/*.test.mjs'], stage, env, '发布前测试');
    const count = key => Number(output.match(new RegExp('^# ' + key + ' (\\d+)', 'm'))?.[1]);
    const tests = {total: count('tests'), passed: count('pass'), skipped: count('skipped')};
    if (!(tests.passed > 0 && tests.total === tests.passed + tests.skipped) ||
        (runtime.withMemory && tests.skipped)) throw Error('测试没有完整结束');
    log('测试通过 ' + tests.passed + ' 项，跳过 ' + tests.skipped + ' 项');
    return tests;
  } finally { dispose(); }
}

function revision() {
  const git = (...args) => spawnSync(gitExecutable(), args, {cwd: projectRoot, encoding: 'utf8', windowsHide: true});
  if (!existsSync(join(projectRoot, '.git'))) return {commit: null, dirty: null};
  const head = git('rev-parse','--verify','HEAD');
  const status = git('status','--porcelain');
  return {commit: head.status === 0 ? head.stdout.trim() : null, dirty: status.status !== 0 || !!status.stdout};
}

export function sourceHash(files) {
  const h = createHash('sha256');
  for (const [name, bytes] of files) h.update(JSON.stringify([name, sha(bytes)]) + '\n');
  return h.digest('hex');
}

// A second deploy of the same verified bytes should not rotate the previous
// version, consume another dependency tree or disconnect an online instance.
export function reusable(paths, current, candidate) {
  let ready;
  try { if (existsSync(paths.ready)) ready = json(regular(paths.ready)).id; } catch {}
  for (const id of new Set([current, ready])) {
    if (typeof id !== 'string' || !releaseId.test(id)) continue;
    try {
      const data = receipt(paths, id);
      if (['digest','source','commit','dirty','memory'].every(key => data[key] === candidate[key])) {
        return receipt(paths, id, true);
      }
    } catch { /* Keep damaged copies untouched and install the fresh build. */ }
  }
  return null;
}

export function prepare(paths, log = console.log) {
  const entry = readEntry(paths);
  if (entry.current === 'legacy') receipt(paths, 'legacy');
  const files = collect();
  const source = sourceHash(files);
  const git = revision();
  seedShared(paths);
  const runtime = validateShared(paths);
  const {temp: stage, dispose} = scratch(paths.releases, '.build-');
  try {
    for (const [name, bytes] of files) {
      const file = join(stage, name);
      mkdirSync(dirname(file), {recursive: true});
      writeFileSync(file, bytes, {flag: 'wx'});
    }
    const tests = installAndTest(paths, stage, runtime, log);
    if (sourceHash(collect(stage)) !== source || sourceHash(collect()) !== source) {
      throw Error('验证期间源码发生变化，保留原版，请重新部署');
    }
    const digest = fingerprint(stage);
    const now = new Date().toISOString();
    const id = 'r' + now.replace(/\D/g,'').slice(0,14) + '-' + digest.slice(0,12);
    const data = {schema: 1, id, created: now, version: json(join(stage, 'package.json')).version,
      ...git, source, digest, tests, memory: runtime.withMemory};
    const same = reusable(paths, entry.current, data);
    if (same) {
      replaceFile(paths.ready, JSON.stringify({id: same.id}) + '\n');
      log('文件一致，复用已验证版本 ' + same.id);
      return same;
    }
    writeFileSync(join(stage, '.astra-release.json'), JSON.stringify(data, null, 2) + '\n', {flag: 'wx'});
    renameSync(stage, join(paths.releases, id));
    receipt(paths, id, true);
    replaceFile(paths.ready, JSON.stringify({id}) + '\n');
    log('已验证 ' + id);
    return data;
  } finally { dispose(); }
}
