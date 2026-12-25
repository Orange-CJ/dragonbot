# Start two private pipes, never the real panel, tray or a QQ network client.
$ErrorActionPreference='Stop'
Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName System.Security
$repo=(Get-Location).Path
$localRoot=Join-Path $env:LOCALAPPDATA 'local'
$dir=Join-Path $env:LOCALAPPDATA 'AstraQQ'
if((Split-Path $env:LOCALAPPDATA -Leaf) -notlike 'qq-workers-*'){throw 'test directory required'}
[void][IO.Directory]::CreateDirectory($dir)
$utf8=[Text.UTF8Encoding]::new($false)
$tokens=$null
$errors=$null
$ast=[System.Management.Automation.Language.Parser]::ParseFile((Join-Path $repo 'desktop\panel.ps1'),[ref]$tokens,[ref]$errors)
if($errors){throw 'parse'}
foreach($name in 'Read-Login','Save-Login','Get-MemoryKey','New-BridgeProcess'){
    $part=$ast.Find({param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name},$false)
    $source=$part.Extent.Text
    if($name -eq 'New-BridgeProcess'){
        $source=$source.Replace('$config.Arguments=''bridge.mjs''','$config.Arguments=''../tests/support/offline-bridge.mjs''')
        if(!$source.Contains('$config.Arguments=''../tests/support/offline-bridge.mjs''')){throw 'no test transport'}
    }
    . ([ScriptBlock]::Create($source))
}
$uiBindBot=[Windows.Controls.ComboBox]::new()
$uiBindConfirm=[Windows.Controls.Button]::new()
function Find-Runtime {return $env:TEST_NODE}
function Receive-State($item){$script:state=$item.type}
function Write-State($phase){}
$script:working=@('thinking')
$script:needsConnection=@('chooseBot','failed','loading','disconnected')
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $repo 'desktop\companions.ps1'))))
function Wait-TestState($done){
    $until=[datetime]::UtcNow.AddSeconds(15)
    do{
        Read-CompanionWorkers
        if((& $done)){return}
        if([datetime]::UtcNow -gt $until){throw "timeout $($script:slots.astra.phase) $($script:slots[$id].phase)"}
        Start-Sleep -Milliseconds 20
    }while($true)
}
try{
    Read-CompanionBook
    $primary=$script:book[0]
    $primary.useEnv=$false
    $primary.openaiKey='primary'
    $id=[Guid]::NewGuid().ToString('N')
    $second=New-CompanionRecord $id '小满'
    $second.protocol='chat'
    $second.endpoint='http://localhost:11434/v1'
    $second.useEnv=$false
    $second.model='fixture:latest'
    $second.customKey='alternate'
    Save-CompanionBook @($primary,$second)
    Read-CompanionBook
    if($script:book.Count -ne 2 -or (Get-Companion $id).customKey -ne 'alternate'){throw 'vault'}
    Save-Login @{appId='first';appSecret='mock';userOpenid='owner'} (Get-CompanionLoginPath 'astra')
    Start-CompanionWorker $primary
    Start-CompanionWorker $second $false $true
    Wait-TestState {$script:slots[$id].phase -eq 'chooseBot'}
    if(!(Test-ReservedBinding $id 'first') -or (Test-ReservedBinding $id 'second')){throw 'reservations'}
    $script:activeId=$id
    $script:worker=$script:slots[$id].worker
    $script:state='chooseBot'
    $uiBindBot.Items.Add([Windows.Controls.ComboBoxItem]@{Tag='second'})|Out-Null
    $uiBindBot.SelectedIndex=0
    $uiBindConfirm.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
    Wait-TestState {$script:slots[$id].phase -eq 'answered' -and $script:slots.astra.phase -eq 'answered'}
    if((Read-Login (Get-CompanionLoginPath $id)).appId -ne 'second'){throw 'wrong account'}
    $firstWorker=$script:slots.astra.worker
    if($firstWorker.Id -eq $script:worker.Id){throw 'shared process'}
    if((Get-MemoryKey (Get-CompanionHome $id)) -eq (Get-MemoryKey $dir)){throw 'shared vault key'}
    Stop-CompanionWorker $id
    if($firstWorker.HasExited){throw 'stopped other worker'}
    Start-CompanionWorker $second
    Wait-TestState {$script:slots[$id].phase -eq 'answered'}
    if($script:slots[$id].report.turns -ne 2 -or $script:slots.astra.report.turns -ne 1){throw 'mixed context'}
    if($script:slots[$id].report.webMode -ne 'off'){throw 'implicit search'}
    if($script:slots[$id].report.callAvailable -or !$script:slots.astra.report.callAvailable){throw 'shared key'}
    Stop-CompanionWorker $id
    Start-CompanionWorker $second $true $true
    Wait-TestState {$script:slots[$id].phase -eq 'chooseBot'}
    $script:worker.StandardInput.WriteLine((ConvertTo-BridgeLine @{type='selectBot';appId='first'}))
    $script:worker.StandardInput.Flush()
    Wait-TestState {$script:slots[$id].phase -eq 'duplicateBot'}
    if((Read-Login (Get-CompanionLoginPath $id)).appId -ne 'second'){throw 'login replaced'}
}finally{
    foreach($key in @($script:slots.Keys)){Stop-CompanionWorker $key}
}
