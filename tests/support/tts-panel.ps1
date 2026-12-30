# Exercise real WPF controls against a private in-memory bridge.
$ErrorActionPreference='Stop'
$dir=Join-Path ([IO.Path]::GetTempPath()) ([Guid]::NewGuid().ToString('N'))
Add-Type -AssemblyName PresentationFramework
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
function Add-CallChoice($box,$id,$label){
    $option=[Windows.Controls.ComboBoxItem]::new()
    $option.Tag=$id
    $option.Content=$label
    [void]$box.Items.Add($option)
}
function Stop-VoiceSample {}
function Write-State {}
$script:worker=[pscustomobject]@{StandardInput=[IO.StringWriter]::new()}
$script:connected=$true
$script:book=@(@{id='astra';name='Astra'})
$script:slots.astra=@{menu=@{voices=@()};report=@{ttsJa='';ttsZh='';qqTtsJa='@call';qqTtsZh='@call'}}
$script:speechEngines=@{zh=$true;ja=$true;models=@{voxcpm=$true;irodori=$true;breeze=$true;'breeze-int4'=$true}}
$script:importPanel=@{kind='voice';worker=$script:worker;id='astra';file='示例声线.wav';ready=$false;request=10}
$uiImportTitle.Text='导入声线'
$uiImportFile.Text='示例声线.wav'
$uiImportShade.Visibility='Visible'
Set-VoiceModels 'voice' $null
Receive-FileImport @{request=10;result='preview';info=@{seconds=6.3;rate=24000;bits=16;channels=1};revision='r1'}
if(!$uiImportConfirm.IsEnabled -or $uiImportTranscriptField.Visibility -ne 'Collapsed'){throw 'initial import'}
if(($uiImportModelZh.Items.Tag -join ',') -ne 'voxcpm,breeze,breeze-int4' -or ($uiImportModelJa.Items.Tag -join ',') -ne 'irodori,voxcpm'){throw 'wrong model list'}
$script:importPanel.request=11
Receive-FileImport @{request=11;result='preview';info=@{seconds=6.3;rate=24000;bits=16;channels=1};revision='r2';suggestedText='核对原文。'}
$uiImportModelZh.SelectedValue='breeze'
$uiImportModelJa.SelectedValue='voxcpm'
if(!$uiImportConfirm.IsEnabled -or $uiImportRefText.Text -ne '核对原文。'){throw 'missing local suggestion'}
if(!$uiImportBreezeStreaming.IsChecked -or !$uiImportBreezeStreaming.IsEnabled){throw 'new Breeze voice defaults to streaming'}
$uiImportBreezeStreaming.IsChecked=$false
$uiImportModelZh.SelectedValue='breeze-int4'
$int4=Get-VoiceDraft 'voice'
if($int4.ttsModels.zh -ne 'breeze-int4' -or $int4.refText -ne '核对原文。' -or $int4.breezeStreaming -ne $false -or
    $uiImportModelWarning.Visibility -ne 'Collapsed'){throw 'INT4 import draft'}
$uiImportRefText.Text=''
if($uiImportConfirm.IsEnabled -or $uiImportTranscriptField.Visibility -ne 'Visible'){throw 'require transcript'}
$uiImportRefText.Text='  '
if($uiImportConfirm.IsEnabled){throw 'whitespace'}
$uiImportRefText.Text='回来了呀！我还想着，等你回来一起吃蛋糕呢。'
if(!$uiImportConfirm.IsEnabled){throw 'cannot import'}
$uiImportLanguages.SelectedIndex=2
if($uiImportZhField.Visibility -ne 'Collapsed' -or $uiImportTranscriptField.Visibility -ne 'Collapsed' -or
    $uiImportJaField.Visibility -ne 'Visible' -or (Get-VoiceDraft 'voice').refText -or
    (Get-VoiceDraft 'voice').ContainsKey('breezeStreaming')){throw 'cannot restrict to Japanese'}
$uiImportLanguages.SelectedIndex=1
if($uiImportJaField.Visibility -ne 'Collapsed' -or (Get-VoiceDraft 'voice').ttsModels.ja){throw 'cannot restrict to Mandarin'}
$uiImportLanguages.SelectedIndex=0
$uiImportConfirm.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
$sent=$script:worker.StandardInput.ToString()|ConvertFrom-Json
if($sent.ttsModels.zh -ne 'breeze-int4' -or $sent.ttsModels.ja -ne 'voxcpm' -or $sent.refText -ne $uiImportRefText.Text){throw 'missing fields on import'}
if($sent.breezeStreaming -isnot [bool] -or $sent.breezeStreaming){throw 'import lost opt-out'}
Receive-FileImport @{request=$sent.request;result='transcript'}
if(!$uiImportConfirm.IsEnabled -or !$uiImportRefText.Text -or !$uiImportWarning.Text){throw 'lost rejected draft'}
$script:worker.StandardInput=[IO.StringWriter]::new()
$sent.ttsModels.zh='breeze'
$clip=[pscustomobject]@{id='u123';name='示例声线';ttsModels=$sent.ttsModels;refText=$sent.refText;imported=$true}
$script:voiceClips=@{u123=$clip}
$quiet=[pscustomobject]@{id='u456';name='另一条声线';ttsModels=$sent.ttsModels;refText=$sent.refText;breezeStreaming=$false}
$script:slots.astra.menu.voices=@($clip,$quiet)
$script:slots.astra.menu.voiceRevision='r2'
Open-VoiceEditor 'u123'
if($uiVoiceEditSave.IsEnabled -or $uiVoiceEditModelZh.SelectedValue -ne 'breeze' -or
    $uiVoiceEditModelJa.SelectedValue -ne 'voxcpm' -or $uiVoiceEditRefText.Text -ne $sent.refText){throw 'reopen'}
if(!$uiVoiceEditBreezeStreaming.IsChecked){throw 'existing voice without streaming field'}
$uiVoiceEditBreezeStreaming.IsChecked=$false
if(!$uiVoiceEditSave.IsEnabled){throw 'streaming only edit'}
$uiVoiceEditSave.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
$change=$script:worker.StandardInput.ToString()|ConvertFrom-Json
if($change.voiceId -ne 'u123' -or $change.breezeStreaming -ne $false){throw 'missing stream setting on save'}
Receive-FileImport @{request=$change.request;result='transcript'}
$script:worker.StandardInput=[IO.StringWriter]::new()
$uiVoiceEditList.SelectedValue='u456'
if($uiVoiceEditBreezeStreaming.IsChecked -or $uiVoiceEditSave.IsEnabled){throw 'stored stream opt-out'}
$uiVoiceEditBreezeStreaming.IsChecked=$true
if(!$uiVoiceEditSave.IsEnabled -or !(Get-VoiceDraft 'voiceEdit').breezeStreaming){throw 're-enable streaming'}
$uiVoiceEditBreezeStreaming.IsChecked=$false
if($uiVoiceEditSave.IsEnabled){throw 'stream setting restored'}
$uiVoiceEditModelZh.SelectedValue='breeze-int4'
$int4=Get-VoiceDraft 'voiceEdit'
if(!$uiVoiceEditSave.IsEnabled -or $int4.ttsModels.zh -ne 'breeze-int4' -or $int4.refText -ne $sent.refText -or
    $int4.breezeStreaming -ne $false -or $uiVoiceEditTranscriptField.Visibility -ne 'Visible'){throw 'INT4 edit'}
$uiVoiceEditModelZh.SelectedValue='breeze'
if($uiVoiceEditSave.IsEnabled){throw 'Breeze variant restored'}
$script:speechEngines.breezeStreaming=$false
$uiVoiceEditList.SelectedValue='u123'
if($uiVoiceEditBreezeStreaming.IsEnabled -or $uiVoiceEditStreamingHint.Text -notmatch '本机已关闭' -or
    !(Get-VoiceDraft 'voiceEdit').breezeStreaming -or $uiVoiceEditSave.IsEnabled){throw 'global fallback changed voice setting'}
$script:speechEngines.breezeStreaming=$true
Open-VoiceEditor 'u123'
if(!$uiVoiceEditBreezeStreaming.IsEnabled){throw 'stale global override'}
$uiVoiceEditRefText.Text=''
if($uiVoiceEditSave.IsEnabled){throw 'accepted empty transcript'}
$uiVoiceEditRefText.Text='修改原声逐字稿。'
if(!$uiVoiceEditSave.IsEnabled){throw 'transcript only edit'}
$uiVoiceEditRefText.Text=$sent.refText
$uiVoiceEditModelJa.SelectedValue='irodori'
if(!$uiVoiceEditSave.IsEnabled){throw 'model only edit'}
$script:speechEngines.models.breeze=$false
if((Test-SelectedModel 'u123' 'zh') -or !(Test-SelectedModel 'u123' 'ja')){throw 'availability'}
$uiVoiceEditModelZh.SelectedValue='voxcpm'
if($uiVoiceEditTranscriptField.Visibility -ne 'Collapsed' -or !$uiVoiceEditSave.IsEnabled){throw 'switched off Breeze'}
$uiVoiceEditSave.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
$edit=$script:worker.StandardInput.ToString()|ConvertFrom-Json
if($edit.operation -ne 'update' -or $edit.ttsModels.zh -ne 'voxcpm' -or $edit.ttsModels.ja -ne 'irodori' -or
    $edit.PSObject.Properties['refText'] -or $edit.PSObject.Properties['breezeStreaming']){throw 'stale Breeze fields'}

# A language can have multiple installed engines. The selected voice, not
# general language availability, determines trial readiness and the label.
function Get-EditorValue([string]$key){return $script:stats[$key]}
$script:hasReport=$true
$script:state='online'
$script:stats=@{callAvailable=$true;callSound='zh';ttsZh='u123';ttsJa='u123';asrModel='sensevoice'}
$script:speechEngines.asr=$true
$script:localAsrLabel='DeepSeek'
$script:localAsrCall=$true
$clip | Add-Member -NotePropertyName sha256 -NotePropertyValue ('a'*64)
Set-CallVoiceCatalog @($clip)
Sync-CallCenter $false $true
if($uiCenterTrial.IsEnabled -or $uiCenterHint.Text -notmatch '未安装 Breeze TTS 2'){throw 'missing selected engine'}
$clip.ttsModels.zh='breeze-int4'
Sync-CallCenter $false $true
if(!$uiCenterTrial.IsEnabled -or $uiCenterDescription.Text -notmatch 'Breeze TTS 2 INT4'){throw 'INT4 trial'}
$script:speechEngines.models['breeze-int4']=$false
Sync-CallCenter $false $true
if($uiCenterTrial.IsEnabled -or $uiCenterHint.Text -notmatch '未安装 Breeze TTS 2 INT4'){throw 'missing INT4 model'}
$script:speechEngines.models['breeze-int4']=$true
$clip.ttsModels.zh='breeze'
Sync-CallCenter $false $true
if($uiAsrSettings.Visibility -ne 'Visible' -or $uiSenseLanguageRow.Visibility -ne 'Visible'){throw 'missing SenseVoice settings'}
$script:stats.callSound='native'
Sync-CallCenter $false $true
if($uiCenterVoice.Tag -ne 'ttsJa' -or !$uiCenterTrial.IsEnabled -or $uiCenterDescription.Text -notmatch 'DeepSeek.*VoxCPM 2'){throw 'Japanese fallback'}
$script:speechEngines.models.breeze=$true
Sync-CallCenter $false $true
if($uiCenterVoice.Tag -ne 'ttsZh' -or !$uiCenterTrial.IsEnabled -or $uiCenterDescription.Text -notmatch 'DeepSeek.*Breeze TTS 2'){throw 'local speech model'}
$script:stats.asrModel='qwen3-asr-0.6b-int8'
Sync-CallCenter $false $true
if($uiCenterHint.Text -notmatch '选 4 安装 Qwen3-ASR'){throw 'missing Qwen ASR installation hint'}
$script:speechEngines.asr=$false
$script:speechEngines.qwenAsr=$true
Sync-CallCenter $false $true
if($uiCenterHint.Text -match '安装' -or $uiCenterDescription.Text -notmatch 'Qwen3-ASR.*DeepSeek.*Breeze TTS 2'){throw 'wrong ASR availability'}
if($uiAsrSettings.Visibility -ne 'Visible' -or $uiSenseLanguageRow.Visibility -ne 'Collapsed'){throw 'Qwen language or pause controls'}
$script:localAsrCall=$false
$script:subscriptionCall=$true
$script:stats.callSound='zh'
Sync-CallCenter $false $true
if($uiCenterDescription.Text -notmatch '订阅.*Breeze TTS 2' -or !$uiCenterTrial.IsEnabled){throw 'subscription dubbing'}
if($uiAsrSettings.Visibility -ne 'Collapsed'){throw 'local ASR controls in realtime subscription'}
$script:stats.callSound='native'
Sync-CallCenter $false $true
if($uiCenterTrialBar.Visibility -ne 'Collapsed' -or $uiCenterDescription.Text -ne 'GPT-Live 订阅'){throw 'native subscription'}
$script:subscriptionCall=$false
$script:stats.callSound='ja'
Sync-CallCenter $false $true
if($uiCenterDescription.Text -notmatch '日语配音.*VoxCPM 2' -or !$uiCenterTrial.IsEnabled){throw 'API dubbing'}
if($uiAsrSettings.Visibility -ne 'Collapsed'){throw 'local ASR controls in realtime API'}

# Opening import on QQ must follow the private-chat language, independently
# of the call center. Use the fake worker and never open a file picker.
function Get-ImportFile {return 'qq-voice.wav'}
[void](Close-FileImport $true)
$script:tab='QQ'
foreach($language in 'zh','ja'){
    $uiQQVoiceZh.IsChecked=$language -eq 'zh'
    $uiQQVoiceJa.IsChecked=$language -eq 'ja'
    [void]$script:worker.StandardInput.GetStringBuilder().Clear()
    Open-FileImport 'voice'
    if(!$uiImportBreezeStreaming.IsChecked){throw 'new import inherited the previous voice setting'}
    $request=$script:worker.StandardInput.ToString()|ConvertFrom-Json
    if($request.action -ne 'preview' -or $request.kind -ne 'voice' -or
        $uiImportLanguages.SelectedItem.Tag -ne $language){throw 'QQ import language'}
    [void](Close-FileImport $true)
}
$window.Close()
Write-Output 'tts-ui-ok'
