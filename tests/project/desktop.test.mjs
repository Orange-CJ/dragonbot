import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {projectRoot} from '../../src/paths.mjs';
import {callRanges} from '../../src/calls/call-options.mjs';

test('The Windows launcher stays portable across spaces and non-ASCII installation paths', () => {
  const launcher = readFileSync(join(projectRoot, '启动 Astra QQ.cmd'), 'utf8');
  assert.match(launcher, /set "ASTRA_QQ_DIR=%~dp0desktop"/i);
  assert.match(launcher, /Join-Path \$env:ASTRA_QQ_DIR 'panel\.ps1'/);
  assert.match(launcher, /-STA\b/i);
  assert.doesNotMatch(launcher, /[^\x00-\x7F]/);
  const ps = readFileSync(join(projectRoot, 'desktop', 'panel.ps1'), 'utf8');
  assert.match(ps, /WorkingDirectory=Join-Path \$repo 'src'/);
  assert.match(ps, /Arguments='bridge\.mjs'/);
  assert.match(ps, /Join-Path \$repo 'docs\\使用说明\.md'/);
  assert.match(ps, /Join-Path \$localRoot 'prompts'/);
});

test('Windows PowerShell parses the panel and WPF binds every referenced control without starting QQ',
  {skip: process.platform !== 'win32'}, t => {
    // Parse the source as data. Do not execute the panel, load its state or show a window.
    const check = [
      "$ErrorActionPreference='Stop'",
      '$tokens=$null; $errors=$null',
      "$source=(Resolve-Path -LiteralPath 'desktop/panel.ps1').Path",
      '[void][System.Management.Automation.Language.Parser]::ParseFile($source,[ref]$tokens,[ref]$errors)',
      'if($errors.Count){throw $errors[0].Message}',
      "foreach($part in 'memory-editor','companions','companion-editor','imports'){",
      "$editor=(Resolve-Path -LiteralPath ('desktop/'+$part+'.ps1')).Path",
      '$editorTokens=$null',
      '[void][System.Management.Automation.Language.Parser]::ParseFile($editor,[ref]$editorTokens,[ref]$errors)',
      'if($errors.Count){throw $errors[0].Message}',
      '$tokens=@($tokens)+@($editorTokens)',
      '}',
      'Add-Type -AssemblyName PresentationFramework',
      "$markup=[IO.File]::ReadAllText((Resolve-Path -LiteralPath 'desktop/panel.xaml').Path)",
      '$window=[Windows.Markup.XamlReader]::Parse($markup)',
      // Template children have their own WPF name scope. Bind those on a sample tab.
      "$nodes=([xml]$markup).SelectNodes('//*[@Name and not(ancestor::*[local-name()=\"ControlTemplate\"])]')",
      '$tab=New-Object Windows.Controls.RadioButton',
      "$tab.Style=$window.FindResource('PageTab')",
      '[void]$tab.ApplyTemplate()',
      "foreach($part in 'Highlight','Active'){if(!$tab.Template.FindName($part,$tab)){throw $part}}",
      "foreach($node in $nodes){if($null -eq $window.FindName($node.GetAttribute('Name'))){throw 'Missing control'}}",
      "$used=@($tokens | Where-Object {$_.Kind -eq 'Variable' -and $_.Text -match '^\\$ui[A-Z]'} | ForEach-Object {$_.Text.Substring(3)} | Sort-Object -Unique)",
      'foreach($name in $used){if($null -eq $window.FindName($name)){throw $name}}',
      "$icon=[Windows.Media.Imaging.BitmapFrame]::Create([Uri]::new((Resolve-Path -LiteralPath 'assets/astra.ico').Path))",
      "if(!$icon.PixelWidth -or !$used.Count){throw 'Empty desktop resources'}",
      "$fallback=$window.FindName('FallbackSky')",
      '$size=New-Object Windows.Size $window.Width,$window.Height',
      '$window.Content.Measure($size)',
      '$window.Content.Arrange((New-Object Windows.Rect 0,0,$size.Width,$size.Height))',
      '$window.Content.UpdateLayout()',
      // The panel is still disconnected here. Exercise the actual input
      // template without opening a window, reading credentials or starting QQ.
      `$ranges='${JSON.stringify(callRanges)}'|ConvertFrom-Json`,
      'foreach($pair in $ranges.PSObject.Properties){',
      '  $key=$pair.Name; $range=$pair.Value',
      '  $field=$window.FindName($key.Substring(0,1).ToUpperInvariant()+$key.Substring(1))',
      '  if($field -isnot [Windows.Controls.TextBox] -or $field.Tag -cne $key){throw $key}',
      '  $hint="$($range.min)–$($range.max)"',
      '  [Windows.Automation.AutomationProperties]::SetHelpText($field,$hint)',
      '  [void]$field.ApplyTemplate()',
      "  if(!$field.Template.FindName('PART_ContentHost',$field)){throw $key}",
      "  $unit=if($key -in @('callMinutes','inviteMinutes')){'分钟'}else{'秒'}",
      "  if($field.Template.FindName('Unit',$field).Text -ne $unit){throw $key}",
      "  if($field.Template.FindName('Range',$field).Text -ne $hint){throw $key}",
      '}',
      "foreach($name in 'VoiceSilver','VoiceFrost','VoiceSugar'){if($window.FindName($name).Visibility -ne 'Collapsed'){throw $name}}",
      "if($fallback.Visibility -ne 'Visible'){throw 'No fallback without artwork'}",
      "$window.FindName('Art').Source=$icon",
      '[void]$window.Dispatcher.Invoke([Windows.Threading.DispatcherPriority]::Background,[Action]{})',
      "if($fallback.Visibility -ne 'Collapsed'){throw 'Fallback must disappear with a local banner'}",
      "Write-Output ($nodes.Count.ToString()+' controls, '+$used.Count+' static references')",
      '$window.Close()'
    ].join('\n');
    const result = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-Command', check],
      {cwd: projectRoot, windowsHide: true, timeout: 25000, encoding: 'utf8'});
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /controls, \d+ static references/);
    t.diagnostic(result.stdout.trim());
  });

test('desktop editor keeps drafts through stale replies, escapes a full Unicode turn and clears it on exit',
  {skip:process.platform!=='win32'},()=>{
    const check=String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName PresentationFramework
$markup=[IO.File]::ReadAllText((Resolve-Path 'desktop/panel.xaml').Path)
$window=[Windows.Markup.XamlReader]::Parse($markup)
foreach($node in ([xml]$markup).SelectNodes('//*[@Name]')){
    $n=$node.GetAttribute('Name')
    $control=$window.FindName($n)
    if($control){Set-Variable -Name "ui$n" -Value $control}
}
function Write-State {}
function Show-Feedback {}
$script:worker=[pscustomobject]@{StandardInput=[IO.StringWriter]::new();HasExited=$false}
$script:tab='Memory'
$script:connected=$true
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Resolve-Path 'desktop/memory-editor.ps1').Path)))
Open-MemorySection 'turns'
$writer=$script:worker.StandardInput
$req=$writer.ToString()|ConvertFrom-Json
if($req.type -ne 'memory' -or $req.action -ne 'list'){throw 'list'}
[void]$writer.GetStringBuilder().Clear()
$row=[pscustomobject]@{id='1';user='demo';assistant='reply'}
Receive-MemoryResult @{request=$req.request;section='turns';result='ok';page=1;pages=1;total=1;filtered=1;items=@($row);revision='snapshot'}
if($uiMemoryText.Text -ne 'demo' -or $uiMemoryReply.Text -ne 'reply' -or $script:memoryDirty){throw 'read'}
$dragon=[char]::ConvertFromUtf32(0x1f409)
$uiMemoryText.Text=$dragon*3200
$uiMemoryReply.Text=([string][char]0x661f)*9200
if(!$script:memoryDirty -or !$uiMemorySave.IsEnabled){throw 'draft'}
Save-MemoryRow
$json=$writer.ToString()
if($json.Length -gt 100000 -or $json -match '[^\x00-\x7f]'){throw 'pipe encoding'}
$post=$json|ConvertFrom-Json
if($post.user -cne $uiMemoryText.Text -or $post.assistant -cne $uiMemoryReply.Text -or $post.revision -ne 'snapshot'){throw 'write'}
Receive-MemoryResult @{request=$req.request;result='ok'}
if(!$script:memoryFlight){throw 'late reply'}
Receive-MemoryResult @{request=$post.request;result='conflict'}
if(!$script:memoryDirty -or $script:memoryFlight -or $uiMemoryText.Text -cne $post.user){throw 'conflict'}
Clear-MemoryView
if($uiMemoryText.CanUndo -or $uiMemoryText.Text -or $uiMemoryReply.Text -or $script:memoryRow -or $script:memoryData -or $uiMemoryList.Items.Count){throw 'clear'}
$window.Close()
Write-Output 'editor-ok'
`;
    const out=spawnSync('powershell.exe',['-NoProfile','-NoLogo','-NonInteractive','-STA','-Command',check],
      {cwd:projectRoot,windowsHide:true,timeout:25000,encoding:'utf8'});
    assert.equal(out.status,0,out.stderr);assert.match(out.stdout,/editor-ok/);
  });
