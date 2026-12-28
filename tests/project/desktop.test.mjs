import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {projectRoot} from '../../src/paths.mjs';
import {callRanges,captionMenu} from '../../src/calls/call-options.mjs';

test('The Windows launcher stays portable across spaces and non-ASCII installation paths', () => {
  const launcher = readFileSync(join(projectRoot, '启动 DragonBot.cmd'), 'utf8');
  assert.match(launcher, /set "ASTRA_QQ_DIR=%~dp0desktop"/i);
  assert.match(launcher, /powershell\.exe" -NoLogo -NoProfile -STA -WindowStyle Hidden/);
  assert.match(launcher, /--background/);
  assert.match(launcher, /panel\.ps1/);
  assert.doesNotMatch(launcher, /[^\x00-\x7F]|DragonBot\.exe|build-desktop|ExecutionPolicy|Astra QQ/i);
  const ps = readFileSync(join(projectRoot, 'desktop', 'panel.ps1'), 'utf8');
  const markup = readFileSync(join(projectRoot, 'desktop', 'panel.xaml'), 'utf8');
  assert.doesNotMatch(ps + markup, /深度|ModeDeep|ModeLive|最小化到托盘|打开 Astra QQ/);
  assert.match(ps, /\$uiMinimize\.Add_Click\(\{\$window\.WindowState='Minimized'\}\)/);
  assert.match(ps, /\$uiClose\.Add_Click\(\{Hide-AstraPanel\}\)/);
  assert.match(ps, /打开 DragonBot/);
  assert.match(markup,/ShowInTaskbar="True"/);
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
      "foreach($part in 'memory-editor','companions','companion-editor','imports','call-center','native-voice','shortcuts'){",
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
      "if($window.FindName('NativePicker').Items.Count -or $window.FindName('NativeDesignPanel').Visibility -ne 'Collapsed'){throw 'Native editor must start empty'}",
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

test('desktop editor keeps drafts through stale replies, escapes a full Unicode turn clears it on exit and checks private export confirmation',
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
# No real user folder, dialog or worker is involved. Only the selected
# account may receive the counts, and only the WPF side sees the path.
function Get-Companion {return @{name='mock'}}
function ConvertTo-BridgeLine($msg){return ($msg|ConvertTo-Json -Compress -Depth 5)}
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Resolve-Path 'desktop/imports.ps1').Path)))
$script:activeId='one'
[void]$writer.GetStringBuilder().Clear()
Open-MemoryExport
$preview=$writer.ToString()|ConvertFrom-Json
if($preview.action -ne 'preview' -or $preview.type -ne 'export' -or $preview.file){throw 'snapshot request'}
$snapshot=@{request=$preview.request;result='preview';revision='one';counts=@{notes=2;turns=1;digest=0;callSummary=1;skipped=0}}
$script:activeId='two'
Receive-FileImport $snapshot
if($uiImportConfirm.IsEnabled){throw 'wrong account'}
$script:activeId='one'
Receive-FileImport $snapshot
if(!$uiImportConfirm.IsEnabled -or !$uiExportNotes.IsChecked -or $uiExportTurns.IsChecked -or
   $uiExportDigest.IsEnabled -or !$uiExportCall.IsEnabled -or $uiExportCall.IsChecked){throw 'unsafe selection'}
$uiExportNotes.IsChecked=$false
Update-ExportSelection
if($uiImportConfirm.IsEnabled){throw 'empty export'}
$uiExportTurns.IsChecked=$true
Update-ExportSelection
$script:path=[IO.Path]::Combine([IO.Path]::GetTempPath(),[IO.Path]::GetRandomFileName()+'.json')
function Get-ExportFile {return $script:path}
try{
  [void]$writer.GetStringBuilder().Clear()
  Save-MemoryExport
  $req=$writer.ToString()|ConvertFrom-Json
  if($req.action -ne 'apply' -or $req.sections.Count -ne 1 -or $req.sections[0] -ne 'turns' -or
     $req.revision -ne 'one' -or $req.file -or [IO.File]::Exists($script:path)){throw 'export request'}
  $payload=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('{"version":2,"notes":[]}'))
  Receive-FileImport @{request=$preview.request;result='ok';payload=$payload}
  if([IO.File]::Exists($script:path)){throw 'stale export wrote a file'}
  Receive-FileImport @{request=$req.request;result='ok';payload=$payload}
  if($script:importPanel -or ![IO.File]::Exists($script:path)){throw 'missing export'}
  Write-ExportFile @{file=$script:path;existed=$true} ([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('updated')))
  if([IO.File]::ReadAllText($script:path) -cne 'updated'){throw 'overwrite'}
}finally{if([IO.File]::Exists($script:path)){[IO.File]::Delete($script:path)}}
$window.Close()
Write-Output 'editor-ok'
`;
    const out=spawnSync('powershell.exe',['-NoProfile','-NoLogo','-NonInteractive','-STA','-Command',check],
      {cwd:projectRoot,windowsHide:true,timeout:25000,encoding:'utf8'});
    assert.equal(out.status,0,out.stderr);assert.match(out.stdout,/editor-ok/);
  });

test('WPF enables a language-only edit in SelectionChanged, shows affected settings and keeps rejected drafts',
  {skip:process.platform!=='win32'},()=>{
    const check=String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName PresentationFramework
$dir=[IO.Path]::GetTempPath()
$markup=[IO.File]::ReadAllText((Resolve-Path 'desktop/panel.xaml').Path)
$window=[Windows.Markup.XamlReader]::Parse($markup)
foreach($node in ([xml]$markup).SelectNodes('//*[@Name]')){
    $n=$node.GetAttribute('Name')
    $control=$window.FindName($n)
    if($control){Set-Variable -Name "ui$n" -Value $control}
}
foreach($file in 'companions','memory-editor','imports','call-center'){
    . ([ScriptBlock]::Create([IO.File]::ReadAllText((Resolve-Path "desktop/$file.ps1").Path)))
}
$script:worker=[pscustomobject]@{StandardInput=[IO.StringWriter]::new()}
$script:connected=$true
$script:book=@(@{id='astra';name='Astra'})
$clip=[pscustomobject]@{id='iro';name='Iro'}
$script:slots.astra=@{menu=@{voices=@($clip,@{id='yun';name='云';language='zh'})};
    report=@{ttsJa='iro';ttsZh='iro';qqTtsJa='iro';qqTtsZh='@call'}}
$script:importPanel=@{kind='voiceEdit';worker=$script:worker;id='astra';revision='rev';ready=$true;clips=@{iro=$clip}}
[void]$uiVoiceEditList.Items.Add([pscustomobject]@{Tag='iro';Content='Iro'})
$uiVoiceEditList.SelectedIndex=0
if($uiVoiceEditLanguages.SelectedValue -ne 'both' -or $uiVoiceEditSave.IsEnabled){throw 'initial picker'}
$uiVoiceEditLanguages.SelectedValue='ja'
if(!$uiVoiceEditSave.IsEnabled -or $uiVoiceEditHint.Text -notmatch '中文改用「云」' -or
   $uiVoiceEditHint.Text -match '日语' -or $script:worker.StandardInput.ToString()){throw 'preview'}
$uiVoiceEditLanguages.SelectedValue='both'
if($uiVoiceEditSave.IsEnabled){throw 'unchanged'}
$uiVoiceEditLanguages.SelectedIndex=1
$uiVoiceEditName.Text='小云'
$uiVoiceEditSave.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
$sent=$script:worker.StandardInput.ToString()|ConvertFrom-Json
if($sent.operation -ne 'update' -or $sent.name -ne '小云' -or $sent.language -ne 'zh' -or $sent.voiceId -ne 'iro'){throw 'update'}
Receive-FileImport @{result='sameName';request=$sent.request}
if(!$uiVoiceEditSave.IsEnabled -or $uiVoiceEditLanguages.SelectedValue -ne 'zh' -or $uiVoiceEditName.Text -ne '小云'){throw 'lost draft'}
$window.Close()
Write-Output 'language-ok'
`;
    const result=spawnSync('powershell.exe',['-NoProfile','-NoLogo','-NonInteractive','-STA','-Command',check],
      {cwd:projectRoot,windowsHide:true,timeout:25000,encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);
    assert.match(result.stdout,/language-ok/);
  });

test('WPF loads the official catalog without changing the draft and discards stale results on a provider switch',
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
function Set-MemoryField($field,$value){$field.Text=$value}
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Resolve-Path 'desktop/companion-editor.ps1').Path)))
$script:queries=0
function Start-CompanionHelper($request){
    $script:queries++
    $script:lastQuery=$request
    $script:deferred=[Threading.Tasks.TaskCompletionSource[string]]::new()
    return @{task=$script:deferred.Task;until=[datetime]::UtcNow.AddSeconds(10)}
}
$uiCompanionUseEnv.IsChecked=$false
$uiCompanionProtocol.SelectedValue='openai'
$uiCompanionModel.Text='keep-me'
$script:profileDraft=@{id='astra';openaiKey='fixture'}
Set-CompanionSection $true
if($script:queries -ne 1 -or $script:lastQuery.credential -ne 'fixture'){throw 'missing lookup'}
$script:deferred.SetResult('{"ids":["general","voice"],"chatCount":1}')
Complete-CompanionLookup
if($script:profileDirty -or $uiCompanionModel.Text -ne 'keep-me' -or $uiCompanionModelChoices.Visibility -ne 'Collapsed'){throw 'changed draft'}
Show-CompanionModels
if($uiCompanionModels.Items.Count -ne 1){throw 'chat-first view'}
$uiCompanionSearch.Text='VoI'
if($uiCompanionModels.Items[0] -ne 'voice'){throw 'full search'}
Request-CompanionModels
$old=$script:deferred
$uiCompanionProtocol.SelectedValue='chat'
$old.SetResult('{"ids":["stale"]}')
Complete-CompanionLookup
if($script:queries -ne 2 -or $script:profileLookup -or $script:profileModels.Count){throw 'stale on switch'}
$uiCompanionEndpoint.Text='http://127.0.0.1:11434/v1'
$uiCompanionCustomKey.Password='alternate'
Complete-CompanionLookup
if($script:queries -ne 2){throw 'implicit custom request'}
Request-CompanionModels
if($script:lastQuery.credential -ne 'alternate' -or $script:lastQuery.protocol -ne 'chat'){throw 'wrong credential'}
$script:deferred.SetResult('{"ids":["local:one"]}')
Complete-CompanionLookup
if($uiCompanionModels.Items[0] -ne 'local:one'){throw 'manual query'}
$uiCompanionEndpoint.Text='http://127.0.0.1:11435/v1'
if($script:profileModels.Count -or $uiCompanionCustomKey.Password){throw 'stale custom key'}
$window.Close()
Write-Output 'models-ok'
`;
    const out=spawnSync('powershell.exe',['-NoProfile','-NoLogo','-NonInteractive','-STA','-Command',check],
      {cwd:projectRoot,windowsHide:true,timeout:25000,encoding:'utf8'});
    assert.equal(out.status,0,out.stderr);assert.match(out.stdout,/models-ok/);
  });

test('WPF saves the caption model separately from TTS and refreshes its hint per companion',
  {skip:process.platform!=='win32'},()=>{
    const check=String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName PresentationFramework
$markup=[IO.File]::ReadAllText((Resolve-Path 'desktop/panel.xaml').Path)
$window=[Windows.Markup.XamlReader]::Parse($markup)
foreach($node in ([xml]$markup).SelectNodes('//*[@Name]')){
    $n=$node.GetAttribute('Name')
    Set-Variable -Name "ui$n" -Value $window.FindName($n)
}
$tokens=$problems=$null
$ast=[System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path 'desktop/panel.ps1').Path,[ref]$tokens,[ref]$problems)
if($problems){throw $problems[0].Message}
$helpers='Add-CallChoice','Set-CallChoices','Set-RvcChoices','Sync-CallOptions','Get-EditorValue','Send-Preference','Reset-PendingPreferences'
foreach($part in $ast.EndBlock.Statements){
    if(($part -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $part.Name -in $helpers) -or
       ($part -is [System.Management.Automation.Language.AssignmentStatementAst] -and $part.Left.Extent.Text -in '$script:ttsPickers','$script:callPickers','$script:rvcPickers','$script:allCallPickers') -or
       ($part -is [System.Management.Automation.Language.ForEachStatementAst] -and $part.Condition.Extent.Text -eq '$script:allCallPickers' -and $part.Extent.Text.Contains('Add_SelectionChanged'))){
        . ([scriptblock]::Create($part.Extent.Text))
    }
}
function Set-Available {}
function Show-Feedback {}
function Update-RvcHint {}
function Sync-QQVoicePicker {}
function Update-QQVoiceHint {}
function Get-NativeName {}
function Sync-NativePicker {}
function Stop-VoiceSample {throw 'translator must not interrupt a voice preview'}
function Flush-Ui {
    [void]$window.Dispatcher.Invoke([Windows.Threading.DispatcherPriority]::Background,[Action]{})
}
$script:worker=@{StandardInput=[IO.StringWriter]::new()}
$script:connected=$script:hasReport=$true
$script:stats=@{captionModel='auto';topicsEnabled=$false;ttsJa='iro'}
$script:queuedPreferences=@{}
$menu=@{captionModels=('${JSON.stringify(captionMenu({protocol:'openai',model:'gpt-6-luna'}))}'|ConvertFrom-Json);voices=@(@{id='iro';name='Iro';language='ja';sha256=('a'*64)})}
Set-CallChoices $menu
Flush-Ui
if($uiCaptionModel.Items.Count -ne 4 -or $uiCaptionModel.SelectedItem.Tag -cne 'auto' -or $uiCaptionModelHint.Text -notmatch 'Luna'){throw 'missing default or hint'}
if($uiTtsJa.Items.Count -ne 1 -or $uiTtsZh.Items.Count -or $script:worker.StandardInput.ToString()){throw 'mixed voice choices or spontaneous change'}
$uiCaptionModel.SelectedIndex=2
Flush-Ui
$command=ConvertFrom-Json $script:worker.StandardInput.ToString()
if($command.type -cne 'preference' -or $command.name -cne 'captionModel' -or $command.value -cne 'gpt-6.1-terra'){throw 'wrong preference'}
if(!$uiCaptionModelHint.Text -or $uiCaptionModelHint.Text -ne $uiCaptionModel.SelectedItem.ToolTip){throw 'stale selection hint'}
[void]$script:worker.StandardInput.GetStringBuilder().Clear()
Set-CallChoices $menu
if($uiCaptionModel.SelectedItem.Tag -ne $command.value){throw 'pending selection reset'}
Reset-PendingPreferences
$script:stats.captionModel=$command.value
Sync-CallOptions
if($uiCaptionModel.SelectedIndex -ne 2 -or $uiTtsJa.SelectedItem.Tag -ne 'iro'){throw 'wrong restored translator or voice'}
$script:stats.captionModel='auto'
$menu.captionModels='${JSON.stringify(captionMenu({protocol:'compatible',model:'local'}))}'|ConvertFrom-Json
Set-CallChoices $menu
Flush-Ui
if($uiCaptionModel.SelectedIndex -ne 0 -or $uiCaptionModelHint.Text -ne $menu.captionModels[0].hint -or $uiCaptionModelHint.Text -match 'Luna'){throw 'stale companion'}
if($script:worker.StandardInput.ToString()){throw 'menu refresh must not send a preference'}
$window.Close()
Write-Output 'captions-ok'
`;
    const out=spawnSync('powershell.exe',['-NoProfile','-NoLogo','-NonInteractive','-STA','-EncodedCommand',Buffer.from(check,'utf16le').toString('base64')],
      {cwd:projectRoot,windowsHide:true,timeout:25000,encoding:'utf8'});
    assert.equal(out.status,0,out.stderr);assert.match(out.stdout,/captions-ok/);
  });
