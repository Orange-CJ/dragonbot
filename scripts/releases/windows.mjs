import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {alive, boot, json, panelDir} from './store.mjs';
import {safeEnv} from './build.mjs';

const work = new Set(['thinking','searching','reading','compressing','viewing','typing','speaking','considering','biliReading']);
const errors = new Set(['noNode','noDeps','noKey','badLogin','badScan','badVault','blocked','failed','memoryError','invalidProfile','duplicateBot']);
const connected = new Set(['online','answered','sent','testSent',...work]);
const powershell = () => join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
const flags = ['-NoLogo','-NoProfile','-NonInteractive','-STA','-WindowStyle','Hidden','-Command'];

export function assertIdle(state) {
  if (!state) return;
  if (['opening','ready','connecting','active'].includes(state.callPhase)) throw Error('有通话或未使用的邀请，请结束后再切换');
  if (work.has(state.phase) || state.busy) throw Error('Astra 正在处理消息，请稍后再切换');
  if (['qr','checking','opening','scanned'].includes(state.biliPhase)) {
    throw Error('正在进行 B 站扫码，请完成后再切换');
  }
}

export function healthy(state, id, pid, bound = true, running = alive) {
  if (!state || state.pid !== pid || !running(pid)) return false;
  // An explicitly paused installation has no child to probe. Checking the
  // release and panel is still necessary. A crashed worker is never 'paused'.
  if (id !== 'legacy' && state.phase === 'paused' && state.bridgePid === 0)
    return state.release === id && state.allPaused === true;
  if (id !== 'legacy' && (state.release !== id || !running(state.bridgePid))) return false;
  if (id === 'legacy' && state.release && state.release !== 'legacy') return false;
  // An intentionally local profile is healthy without a QQ gateway.
  // When auto-connect is expected, keep checking the real QQ login.
  if(id!=='legacy'&&state.phase==='local')
    return ['unbound','paused'].includes(state.counts?.qqState);
  return connected.has(state.phase) || (!bound && ['qr', 'pair', 'chooseBot'].includes(state.phase));
}

// Older standalone panels predate the cooperative stop signal. Use their
// own Settings / Quit controls, only for the known Astra process and window.
// There is deliberately no process-name based kill or automatic confirmation.
const requestExit = String.raw`
$ErrorActionPreference='Stop'
$target=[int]$env:ASTRA_PANEL_TARGET
try {
  $stop=[Threading.EventWaitHandle]::OpenExisting("Local\AstraQQ_Stop_$target")
  try { [void]$stop.Set() } finally { $stop.Dispose() }
  exit 0
} catch [Threading.WaitHandleCannotBeOpenedException] {}
if($env:ASTRA_OLD_PANEL -ne 'yes'){exit 3}
$proc=Get-Process -Id $target -ErrorAction Stop
if($proc.Name -ne 'powershell'){exit 4}
$show=[Threading.EventWaitHandle]::OpenExisting('Local\AstraQQ_Open_v1')
try {[void]$show.Set()}finally{$show.Dispose()}
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$element=[Windows.Automation.AutomationElement]
$children=[Windows.Automation.TreeScope]::Children
$descendants=[Windows.Automation.TreeScope]::Descendants
$filter=[Windows.Automation.PropertyCondition]::new($element::ProcessIdProperty,$target)
$limit=[datetime]::UtcNow.AddSeconds(4)
do {
  $win=$element::RootElement.FindAll($children,$filter) | Where-Object {$_.Current.Name -like 'Astra QQ *'} | Select-Object -First 1
  if(!$win){[Threading.Thread]::Sleep(100)}
} until($win -or [datetime]::UtcNow -gt $limit)
if(!$win){exit 5}
function Find-AstraControl([string]$id) {
  $byId=[Windows.Automation.PropertyCondition]::new($element::AutomationIdProperty,$id)
  $win.FindFirst($descendants,$byId)
}
$tab=Find-AstraControl 'SettingsTab'
$tab.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Select()
[Threading.Thread]::Sleep(180)
$quit=Find-AstraControl 'Quit'
if(!$quit -or !$quit.Current.IsEnabled){exit 6}
$quit.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
`;

export function windowsHost(paths) {
  const data = join(process.env.LOCALAPPDATA, 'AstraQQ');
  const status = join(data, 'status.json');
  async function read() {
    // A legacy panel may still be updating its status JSON in place.
    for (let i = 0; i < 6; i++) {
      if (!existsSync(status)) return null;
      try {
        const s = json(status);
        if (!alive(s.pid) || s.phase === 'stopped') return null;
        const {pid,bridgePid,phase,callPhase,biliPhase,release,busy,updated} = s;
        return {pid,bridgePid,phase,callPhase,biliPhase,release,busy,updated,allPaused:s.allPaused===true,
          counts:{qqState:s.counts?.qqState}};
      } catch { await wait(80); }
    }
    throw Error('暂时读不到面板状态，未执行切换');
  }
  async function stop(state) {
    if (!state || !alive(state.pid)) return;
    const now = await read();
    if (now && now.pid !== state.pid) throw Error('前台实例已经改变，未关闭其他进程');
    assertIdle(now);
    const result = spawnSync(powershell(), [...flags, requestExit], {
      env: {...safeEnv(), ASTRA_PANEL_TARGET: String(state.pid), ASTRA_OLD_PANEL: state.release ? 'no' : 'yes'},
      windowsHide: true, timeout: 9000, encoding: 'utf8'
    });
    if (result.status !== 0 && alive(state.pid)) throw Error('无法正常退出面板，请在托盘选择「停止并退出」');
    const until = Date.now() + 11000;
    while (alive(state.pid) && Date.now() < until) await wait(150);
    if (alive(state.pid)) throw Error('原面板仍在运行，已取消切换');
  }
  async function start(id) {
    const env = {...safeEnv(), ASTRA_QQ_HOME: paths.home, ASTRA_QQ_DIR: panelDir(paths,id)};
    // Windows PowerShell 5.1 can exit immediately with DETACHED_PROCESS.
    // Start-Process gives the tray app an independent hidden console and PID.
    const launch = [
      "$ErrorActionPreference='Stop'",
      "$command='" + boot.replaceAll("'", "''") + "'",
      "$argsList=@('-NoLogo','-NoProfile','-NonInteractive','-STA','-WindowStyle','Hidden','-Command',([char]34+$command+[char]34))",
      "$panel=Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList $argsList -WindowStyle Hidden -PassThru",
      '[Console]::Write($panel.Id)'
    ].join(';');
    const result = spawnSync(powershell(), [...flags, launch], {cwd: paths.home, env,
      windowsHide: true, encoding: 'utf8', timeout: 12000});
    const pid = Number(result.stdout?.trim());
    if (result.status !== 0 || !Number.isSafeInteger(pid) || pid < 1) throw Error('无法启动独立面板');
    return {pid, release: id === 'legacy' ? undefined : id};
  }
  async function check(instance, id) {
    const until = Date.now() + 50000;
    const bound = existsSync(join(data, 'qq.dpapi'));
    let goodSince = 0;
    while (Date.now() < until) {
      if (!alive(instance.pid)) throw Error('面板启动后退出，可能已有其他实例');
      const s = await read();
      if (s?.pid === instance.pid && errors.has(s.phase)) throw Error('启动检查未通过 ' + s.phase);
      if (healthy(s, id, instance.pid, bound)) {
        if (!goodSince) goodSince = Date.now();
        if (Date.now() - goodSince >= 1500) return s;
      } else goodSince = 0;
      await wait(250);
    }
    throw Error('等待伙伴启动或已启用的 QQ 连接就绪超时');
  }
  return {read, stop, start, check};
}
