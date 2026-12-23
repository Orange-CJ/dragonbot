import {createHash, randomUUID} from 'node:crypto';
import {
  closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync,
  readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync
} from 'node:fs';
import {basename, dirname, isAbsolute, join, parse, relative, resolve, sep} from 'node:path';
import {projectRoot} from '../../src/paths.mjs';

const originalLauncher = '45dcbc4435c9c93337076b34d4ec3ec8e224428236c1bd1bc12a17f3e395c6fe';
export const releaseId = /^r[0-9]{14}-[a-f0-9]{12}$/;
export const sha = data => createHash('sha256').update(data).digest('hex');
export const json = path => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
export function inside(root, path) {
  const name = relative(root, path);
  return !isAbsolute(name) && name !== '..' && !name.startsWith('..' + sep);
}
export function regular(path, directory = false) {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile())) {
    throw Error('部署路径包含链接或类型异常，请检查 ' + path);
  }
  return path;
}

// A verified copy can be used for recovery even if the working tree is broken.
export function installedHome(root = projectRoot) {
  const releases = dirname(resolve(root));
  const store = dirname(releases);
  if (releaseId.test(basename(root)) && basename(releases) === 'releases' &&
      basename(store) === 'AstraQQ.versions' && existsSync(join(root, '.astra-release.json'))) {
    return dirname(store);
  }
  return null;
}

export function layout(home) {
  if (!home || !isAbsolute(home)) throw Error('部署位置必须是绝对路径');
  home = resolve(home);
  const store = join(home, 'AstraQQ.versions');
  const data = process.env.LOCALAPPDATA && resolve(process.env.LOCALAPPDATA, 'AstraQQ');
  if (home === parse(home).root || inside(projectRoot, home) ||
      (inside(store, projectRoot) && installedHome() !== home) ||
      (data && (inside(data, home) || inside(store, data)))) {
    throw Error('请选择独立的程序目录，不能部署到源码或账号数据目录');
  }
  return {
    home, store, launcher: join(home, '启动 Astra QQ.cmd'), legacy: join(home, 'AstraQQ'),
    shared: join(store, 'shared'), releases: join(store, 'releases'),
    ready: join(store, 'ready.json'), original: join(store, 'original-launcher.cmd')
  };
}

export function setupFolders(paths) {
  for (const folder of [paths.home, paths.store, paths.releases]) {
    mkdirSync(folder, {recursive: true});
    regular(folder, true);
    if (relative(realpathSync(folder), folder)) throw Error('部署目录不能经过目录联接');
  }
}

// Same-volume replacement. On failure the current launcher remains intact.
export function replaceFile(path, bytes) {
  if (lstatSync(path, {throwIfNoEntry: false})) regular(path);
  const temp = join(dirname(path), '.write-' + randomUUID() + '.tmp');
  const fd = openSync(temp, 'wx');
  try {
    try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(temp, path);
  } finally {
    try { unlinkSync(temp); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
}

export function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; }
}

export async function locked(paths, fn) {
  setupFolders(paths);
  const file = join(paths.store, 'operation.lock');
  const lease = JSON.stringify({pid: process.pid, key: randomUUID()});
  try {
    writeFileSync(file, lease, {flag: 'wx'});
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const owner = json(regular(file));
    if (!Number.isSafeInteger(owner.pid) || alive(owner.pid)) throw Error('已有部署或回滚正在进行');
    // Keep evidence of an interrupted command. Do not change the selected release.
    renameSync(file, join(paths.store, 'interrupted-' + randomUUID() + '.lock'));
    writeFileSync(file, lease, {flag: 'wx'});
  }
  try { return await fn(); }
  finally {
    if (readFileSync(regular(file), 'utf8') === lease) unlinkSync(file);
  }
}

export function checkId(id) {
  if (typeof id !== 'string' || !(id === 'legacy' || releaseId.test(id))) throw Error('未找到可用的版本号');
  return id;
}
export const releaseDir = (paths, id) => checkId(id) === 'legacy' ? paths.legacy : join(paths.releases, id);
export const panelDir = (paths, id) => id === 'legacy' ? paths.legacy : join(releaseDir(paths, id), 'desktop');

// The same PowerShell bootstrap is used for the trial and the permanent shortcut.
// The legacy panel looks up node.exe in PATH before checking its old pinned path.
export const boot = [
  "$ErrorActionPreference='Stop'",
  "$pin=Join-Path $env:ASTRA_QQ_HOME 'AstraQQ.versions\\shared\\node-path.txt'",
  "if([IO.File]::Exists($pin)){$exe=[IO.File]::ReadAllText($pin).Trim();if([IO.File]::Exists($exe)){$env:Path=[IO.Path]::GetDirectoryName($exe)+';'+$env:Path}}",
  "& ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $env:ASTRA_QQ_DIR 'panel.ps1'))))"
].join(';');

export function launcherBytes(current, previous) {
  checkId(current);
  if (previous != null) checkId(previous);
  const folder = current === 'legacy' ? 'AstraQQ' : 'AstraQQ.versions\\releases\\' + current + '\\desktop';
  const lines = [
    '@echo off', 'rem AstraQQ-v1 ' + current + ' ' + (previous ?? '-'), 'setlocal',
    'set "ASTRA_QQ_HOME=%~dp0"', 'set "ASTRA_QQ_DIR=%~dp0' + folder + '"',
    'start "" /min "%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoLogo -NoProfile -STA -WindowStyle Hidden -Command "try { ' +
    boot + " } catch {Add-Type -AssemblyName PresentationFramework;[void][Windows.MessageBox]::Show('Open the Astra version manager to check or roll back the active release.','Astra QQ')}\""
  ];
  return Buffer.from(lines.join('\r\n') + '\r\n', 'ascii');
}

export function readEntry(paths) {
  if (!lstatSync(paths.launcher, {throwIfNoEntry: false})) return {current: null, previous: null, bytes: null};
  const bytes = readFileSync(regular(paths.launcher));
  const text = bytes.toString('utf8').replace(/^\uFEFF/, '').replaceAll('\r', '');
  if (sha(text) === originalLauncher) return {current: 'legacy', previous: null, original: true, bytes};
  const match = /^rem AstraQQ-v1 (\S+) (\S+)$/m.exec(text);
  if (match) {
    const current = checkId(match[1]), previous = match[2] === '-' ? null : checkId(match[2]);
    if (bytes.equals(launcherBytes(current, previous))) return {current, previous, bytes};
  }
  throw Error('发现同名但无法识别的启动器，已保留原文件');
}

export function publishEntry(paths, entry, id) {
  const saved = readEntry(paths);
  if (entry.bytes ? !entry.bytes.equals(saved.bytes) : saved.bytes) throw Error('启动器已被其他程序修改');
  if (entry.original) {
    if (!existsSync(paths.original)) writeFileSync(paths.original, entry.bytes, {flag: 'wx'});
    if (!readFileSync(regular(paths.original)).equals(entry.bytes)) throw Error('原始启动器备份校验失败');
  }
  replaceFile(paths.launcher, launcherBytes(id, entry.current === id ? entry.previous : entry.current));
}

export function fingerprint(root) {
  const hash = createHash('sha256');
  function visit(folder, prefix) {
    for (const name of readdirSync(regular(folder, true)).sort()) {
      const path = join(folder, name);
      const file = prefix + name;
      if (file === '.astra-release.json') continue;
      const stat = lstatSync(path);
      if (stat.isDirectory() && !stat.isSymbolicLink()) visit(path, file + '/');
      else hash.update(JSON.stringify([file, sha(readFileSync(regular(path)))]) + '\n');
    }
  }
  visit(root, '');
  return hash.digest('hex');
}

export function receipt(paths, id, verify = false) {
  const root = regular(releaseDir(paths, id), true);
  if (id === 'legacy') {
    for (const file of ['panel.ps1', 'panel.xaml', 'bridge.mjs', 'package.json']) regular(join(root, file));
    return {id, version: '原安装版'};
  }
  const info = json(regular(join(root, '.astra-release.json')));
  if (info.id !== id || info.schema !== 1 || !info.digest?.startsWith(id.slice(-12)) ||
      (verify && info.digest !== fingerprint(root))) throw Error('版本文件校验失败 ' + id);
  return info;
}
