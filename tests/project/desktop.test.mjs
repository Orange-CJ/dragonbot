import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {projectRoot} from '../../src/paths.mjs';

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
