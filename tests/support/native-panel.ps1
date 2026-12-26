# Offline WPF harness. Never execute panel startup, open a window, start QQ,
# play audio or use an API key. All click messages go to a StringWriter.
$ErrorActionPreference='Stop'
Add-Type -AssemblyName PresentationFramework
$root=(Resolve-Path -LiteralPath 'desktop').Path
$markup=[IO.File]::ReadAllText((Join-Path $root 'panel.xaml'))
$window=[Windows.Markup.XamlReader]::Parse($markup)
foreach($node in ([xml]$markup).SelectNodes('//*[@Name]')){
    $n=$node.GetAttribute('Name')
    $part=$window.FindName($n)
    if($null -ne $part){Set-Variable -Name "ui$n" -Value $part}
}
$helpers=@('Fit-Panel','Get-EditorValue','Add-CallChoice','Stop-VoiceSample','ConvertTo-BridgeLine',
    'Show-CallSection','Show-Feedback','Update-LiveButtons')
foreach($file in 'panel.ps1','companions.ps1'){
    $tokens=$null;$problems=$null
    $ast=[System.Management.Automation.Language.Parser]::ParseFile((Join-Path $root $file),[ref]$tokens,[ref]$problems)
    if($problems){throw $problems[0].Message}
    foreach($fn in $ast.FindAll({param($a) $a -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $helpers -contains $a.Name},$true)){
        . ([ScriptBlock]::Create($fn.Extent.Text))
    }
}
function Write-State {}
function Update-PhoneEditor {}
function Send-Preference([string]$name,$value){
    $script:stats[$name]=$value
    if($name -eq 'voiceChoice'){Sync-NativePicker}
    Update-LiveButtons
}
function Invoke-Button($button){
    if(!$button.IsEnabled){throw ('Disabled '+$button.Name)}
    $button.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
}
function Read-Commands {
    $data=$script:worker.StandardInput.ToString().Trim()
    [void]$script:worker.StandardInput.GetStringBuilder().Clear()
    if($data){foreach($line in ($data -split '\r?\n')){$line|ConvertFrom-Json}}
}
$script:activeId='test'
$script:worker=@{StandardInput=[IO.StringWriter]::new()}
$script:connected=$true
$script:hasReport=$true
$script:state='online'
$script:callPhase='idle'
$script:tab='LiveOptions'
$chrome=@{}
Fit-Panel 1366 768
$script:queuedPreferences=@{}
$script:stats=@{voiceChoice='bailin';callSound='native';callAvailable=$true;rvcReady=$true
    rvcModel='sample';rvcIndex='none';rvcIndexRate=0;rvcPitch=-2;callMinutes=15}
$uiVoiceImport.IsEnabled=$true
Add-CallChoice $uiRvcModel 'sample' '本机模型'
$uiRvcModel.SelectedIndex=0
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $root 'call-center.ps1'))))
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $root 'native-voice.ps1'))))
function Confirm-NativeGeneration($req){return $script:approval}
function Receive-Audition($item){
    $script:played=$item.sound
    $script:audition=$null
    $script:trialStream=[IO.MemoryStream]::new()
    $script:sample=[System.Media.SoundPlayer]::new()
    Update-TrialLabel
}
Set-NativeMenu $menu
Update-LiveButtons
