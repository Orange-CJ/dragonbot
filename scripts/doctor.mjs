import {createHash} from 'node:crypto';
import {createReadStream, existsSync} from 'node:fs';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {modelRoot, localRoot, projectRoot, tunnelExe, tunnelSha256} from '../src/paths.mjs';
import {voicePaths, referenceCatalog} from '../src/calls/voice-paths.mjs';
import {canSpeak} from '../src/calls/live-speech.mjs';
import {canConvert} from '../src/calls/live-vc-worker.mjs';
import {loadAvatar,avatarRuntimes} from '../src/calls/avatar.mjs';

function report(label, ok, help, required = false) {
  const state = ok ? '通过' : required ? '缺少' : '可选';
  console.log('[' + state + '] ' + label + (ok ? '' : ' · ' + help));
  if (required && !ok) process.exitCode = 1;
}
async function matches(file, expected) {
  if (!expected) return false;
  const hash = createHash('sha256');
  try {
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    return hash.digest('hex') === expected;
  } catch {
    return false;
  }
}
console.log('只检查本机文件和运行环境。不会登录账号、打开摄像头或调用外部 API。');
report('Windows x64 桌面环境', process.platform === 'win32' && process.arch === 'x64', '桌面程序依赖 Windows PowerShell 和 WPF', true);
report('Node.js ' + process.version, Number(process.versions.node.split('.')[0]) >= 22, '请使用 Node.js 22 或更新版本', true);
for (const name of ['@tencent-connect/qqbot-nodejs', '@tencent-connect/qqbot-connector', 'qrcode-terminal/vendor/QRCode/index.js', 'ws']) {
  let ok = false;
  try { ok = existsSync(new URL(import.meta.resolve(name))); } catch {}
  report(name, ok, '请运行 npm ci --ignore-scripts', true);
}
for (const name of ['desktop/panel.ps1', 'desktop/panel.xaml', 'desktop/memory-editor.ps1',
                    'desktop/companions.ps1', 'desktop/companion-editor.ps1', 'desktop/imports.ps1', 'desktop/call-center.ps1', 'src/companion-tools.mjs', 'src/companion.mjs', 'src/chat/provider.mjs',
                    'src/bridge.mjs', 'src/desktop-import.mjs', 'src/memory/import.mjs', 'src/calls/voice-import.mjs',
                    'src/memory/editor.mjs', 'src/memory/export.mjs', 'web/call/live.html',
                    'web/studio/preview.html', 'web/studio/preview.css', 'web/studio/preview.js',
                    'prompts/人格设定.md', 'prompts/语音人格.md', 'skills/astra-call/SKILL.md', 'assets/astra.ico']) {
  report(name, existsSync(join(projectRoot, name)), '请检查源码是否完整', true);
}

if (existsSync(modelRoot)) {
  const result = spawnSync(process.execPath, [join(projectRoot, 'scripts', 'setup-memory.mjs'), '--check'],
    {windowsHide: true, timeout: 60000});
  report('BGE 向量检索', result.status === 0, '请运行 node scripts/setup-memory.mjs --check 诊断');
} else {
  report('BGE 向量检索', false, '当前使用关键词，可运行 npm run setup:memory');
}
report('手机隧道 · 按需启动', await matches(tunnelExe, tunnelSha256), '按需启动需要指定版本的 local/bin/cloudflared.exe，已有连接器和电脑直连不受影响');
report('个人插画', existsSync(join(localRoot, 'assets', 'astra-ns.jpg')), '未配置时使用默认界面');
const previewDir=join(process.env.LOCALAPPDATA??'','AstraQQ','components','webview2','1.0.4443.33');
const previewFiles=['Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.Wpf.dll','WebView2Loader.dll'];
report('通话中心动态预览组件',!!process.env.LOCALAPPDATA&&previewFiles.every(name=>existsSync(join(previewDir,name))),
  '可运行 npm run setup:preview，未安装时显示静态头像');
const dragon=loadAvatar();
const renderers=avatarRuntimes();
report('LangCore 渲染组件',renderers.has('/dragon-runtime.js'),'安装方式见 docs/可选组件.md');
report('Cubism Web 渲染组件',renderers.has('/cubism-core.js'),'可用官方 5 R6 压缩包安装');
report((dragon?.custom?'自选动态形象':'银龙动态形象')+(dragon?.decisions?' · 已允许 Decisions 表情':''),!!dragon,'使用静态头像，安装方式见 docs/可选组件.md');
if (voicePaths.error) {
  report('本机语音配置', false, voicePaths.error);
  process.exitCode = 1;
} else {
  const clips = referenceCatalog();
  const expected = Number(!!voicePaths.referenceSha256) + (voicePaths.referenceVoices?.length ?? 0);
  report('本机参考声线 ' + clips.length + ' / ' + expected, clips.length > 0 && clips.length === expected, '请核对 references 下的 WAV 文件和 SHA-256');
  report('日语 Irodori 文件', clips.some(clip=>canSpeak('ja',clip.id)), '请检查参考音频、模型缓存和虚拟环境');
  report('中文 VoxCPM 文件', clips.some(clip=>canSpeak('zh',clip.id)), '请检查参考音频、权重和虚拟环境');
  report('RVC 变声文件', canConvert(), '请检查独立的 RVC 运行环境和音色权重');
}
console.log('语音检查不加载 GPU 模型。账号权限与密钥由启动后的面板检查。');
