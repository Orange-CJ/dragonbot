# Exercise the actual XAML, selectors, hint updates and save handlers. Everything
# below uses synthetic profiles and a fake login result. No tray, vault, QQ or CLI.
$ErrorActionPreference='Stop'
$repo=(Get-Location).Path
$dir=Join-Path $repo 'tests\fixture-only'
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $repo 'tests\support\native-panel.ps1'))))
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $root 'memory-editor.ps1'))))
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $root 'companions.ps1'))))
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $root 'companion-editor.ps1'))))
function Invoke-LocalCompanionCheck($request){
    if($request.action -eq 'avatars'){return @{models=@()}}
    if($request.action -ne 'validate' -or $request.profile.ContainsKey('openaiKey') -or
        $request.profile.ContainsKey('deepseekKey') -or
        $request.profile.ContainsKey('customKey')){throw 'validation'}
    return @{ok=$true;endpoint=$(if($request.profile.customEndpoint){$request.profile.customEndpoint}else{$request.profile.endpoint})}
}
function Get-LocalDeepSeekKey {return 'local-fixture'}
function Confirm-ProviderSwitch {return $true}
function Start-CompanionHelper($request){
    if($request.action -eq 'subscription'){
        if($request.Count -ne 1){throw 'extra login data'}
        $script:checks++
        return @{task=@{IsCompleted=!$script:holdLookups;Result=$script:subscriptionReply};until=[datetime]::UtcNow.AddSeconds(30)}
    }
    if($request.protocol -eq 'deepseek'){
        if($request.credential -notin @('local-fixture','separate-fixture') -or $request.endpoint){$script:credentialError=$true}
        $script:deepRequests++
        return @{task=@{IsCompleted=$true;Result='{"models":[{"id":"deepseek-flash","label":"DeepSeek Flash","images":true},{"id":"deepseek-v4-pro","label":"DeepSeek V4 Pro","images":false}]}'}}
    }
    $script:catalogRequests++
    if($script:holdLookups){
        if($request.action -ne 'models' -or $request.credential -cne 'stored-primary'){throw 'wrong API credential'}
        return @{task=@{IsCompleted=$false;Result='{"ids":["only-api"],"chatCount":1}'};until=[datetime]::UtcNow.AddSeconds(30)}
    }
    if($request.protocol -ne 'openai' -or $request.credential -cne 'stored-primary'){$script:credentialError=$true}
    return @{task=@{IsCompleted=$true;Result='{"ids":["example-model","gpt-6-luna"],"chatCount":2}'}}
}
function Save-Login($data,$target){$script:lastSaved=$data}
function Show-CompanionPanel([string]$id,[bool]$restart=$false){
    if(!$restart){throw 'stale'}
    Set-ActiveCompanion $id
    Update-LiveButtons
}
function Show-Feedback {}
# The offline window is never shown, so IsVisible is false even for an
# orphaned card. Check the visual tree as well as the selected route.
foreach($part in @($uiRvcModel,$uiRvcIndex,$uiRvcIndexRate,$uiRvcPitch,$uiRvcFoot)){
    if(!$part -or !$uiRvcSection.IsAncestorOf($part)){throw "RVC control outside its section: $($part.Name)"}
}
function Assert-RvcControls([string]$expected){
    foreach($part in @($uiRvcSection,$uiJumpToRvc,$uiSoundVc)){
        if($part.Visibility -ne $expected){throw "Expected $($part.Name) to be $expected"}
    }
    if($expected -eq 'Collapsed' -and $uiCenterRvcGroup.Visibility -ne 'Collapsed'){throw 'RVC picker leaked into a non-native call'}
}
$script:checks=0;$script:catalogRequests=0
$script:subscriptionReply='{"ok":true,"realtime":true,"defaultModel":"chat-a","models":[{"id":"chat-a","label":"Chat A","images":true,"window":272000,"maxWindow":872000,"efforts":["low","medium","high","ultra"]},{"id":"call-b","label":"Call B","images":true,"window":500000,"maxWindow":872000,"efforts":["low","medium"]},{"id":"text-c","label":"Text C","images":false}]}'
$primary=New-CompanionRecord 'astra' 'Astra'
$primary.useEnv=$false
$primary.openaiKey='stored-primary'
$primary.model='example-model'
$primary.window=65000
$secondary=New-CompanionRecord ('a'*32) '小满'
$secondary.useEnv=$false
$script:book=@($primary,$secondary)
$script:stats.callSound='vc'
Set-ActiveCompanion 'astra'
Open-CompanionEditor 'astra' $true
Complete-CompanionLookup
foreach($field in $script:fields.Values){
    if($field.source.SelectedValue -ne 'openai' -or $field.source.Items.Count -ne 4){throw 'default selection'}
}
if($uiCompanionChatEffort.SelectedIndex -ne 0 -or $uiCompanionAuxEffort.SelectedIndex -ne 0 -or
   $uiCompanionVoiceEffort.Visibility -ne 'Collapsed' -or $uiCompanionVoiceModel.Text -ne 'gpt-live-1.2'){throw 'API defaults'}
$uiCompanionChatSource.SelectedValue='subscription'
$uiCompanionCallSource.SelectedValue='subscription'
$uiCompanionAuxSource.SelectedValue='subscription'
if(!$script:profileDirty -or $uiCompanionChatEdit.Visibility -ne 'Collapsed' -or
   $uiCompanionChatChoice.Visibility -ne 'Visible' -or $uiCompanionOpenCredentials.Visibility -ne 'Collapsed'){throw 'visibility'}
Complete-CompanionLookup
if($script:checks -ne 1 -or $uiCompanionCatalogHint.Text -notlike '*支持实时语音*'){throw 'check'}
if($uiCompanionChatChoice.Items.Count -ne 4 -or $uiCompanionAuxChoice.Items.Count -ne 4 -or
   $uiCompanionVoiceChoice.Items.Count -ne 5 -or $uiCompanionVoiceChoice.SelectedValue -ne '@live' -or
   $uiCompanionChatChoice.SelectedIndex -ne 0 -or $uiCompanionAuxChoice.SelectedIndex -ne 0){throw 'subscription catalog'}
if($uiCompanionChatEffort.SelectedValue -ne 'low' -or $uiCompanionAuxEffort.SelectedValue -ne 'low' -or
   $uiCompanionWindowTip.Text -notlike '*272*' -or $uiCompanionWindow.Text -or
   $uiCompanionWindowLine.Visibility -ne 'Visible'){throw 'subscription defaults'}
$uiCompanionChatChoice.SelectedValue='call-b'
if($uiCompanionChatChoice.SelectedItem.Info.window -ne 500000 -or $uiCompanionChatEffort.Items.Count -ne 2){throw 'model change'}
$uiCompanionChatChoice.SelectedValue='chat-a'
$uiCompanionAuxChoice.SelectedValue='call-b'
if($uiCompanionChatEffort.Items.Count -ne 4 -or $uiCompanionAuxEffort.Items.Count -ne 2){throw 'per-model choices'}
$uiCompanionChatEffort.SelectedValue='ultra'
$uiCompanionAuxEffort.SelectedValue='medium'
$uiCompanionChatChoice.SelectedValue='call-b'
if(!$uiCompanionChatEffort.SelectedItem.Unavailable){throw 'incompatible level was silently replaced'}
Invoke-Button $uiCompanionSave
if($script:lastSaved){throw 'saved an unsupported effort'}
$uiCompanionChatChoice.SelectedValue='chat-a'
foreach($bad in @('0','8191','-10000','872001','900000000000000','three')){
    $uiCompanionWindow.Text=$bad
    Invoke-Button $uiCompanionSave
    if($script:lastSaved){throw 'saved a bad budget'}
}
Invoke-Button $uiCompanionWindowAuto
if($uiCompanionWindow.Text -or $uiCompanionWindowAuto.IsEnabled){throw 'automatic reset'}
$uiCompanionWindow.Text='426000'
Invoke-Button $uiCompanionFetch
Complete-CompanionLookup
if($script:checks -ne 2 -or $uiCompanionChatChoice.SelectedValue -ne 'chat-a' -or
   $uiCompanionAuxChoice.SelectedValue -ne 'call-b'){throw 'refresh changed draft'}
Invoke-Button $uiCompanionSave
$stored=Get-Companion 'astra'
if($stored.subscriptionChatModel -cne 'chat-a' -or $stored.subscriptionCallModel -cne 'call-b'){throw 'subscription models not saved'}
if($stored.subscriptionChatEffort -ne 'ultra' -or $stored.subscriptionCallEffort -ne 'medium' -or
    $stored.subscriptionWindow -ne 426000 -or $stored.apiChatEffort -or $stored.apiCallEffort){throw 'effort or budget lost'}
if($stored.openaiKey -cne 'stored-primary' -or $stored.model -cne 'example-model' -or
   $stored.window -ne 65000 -or $stored.chatSource -cne 'subscription' -or $stored.callSource -cne 'subscription'){
    throw 'hidden fields modified'
}
if(!$script:subscriptionCall -or $uiSoundVc.Visibility -ne 'Collapsed' -or
   $uiNativeSettings.Visibility -ne 'Collapsed' -or $uiCenterListen.Visibility -ne 'Collapsed' -or
   $uiCenterVoice.IsEnabled -or $uiCenterVoice.SelectedValue -ne 'subscription' -or
   $uiNativeDesignOpen.IsEnabled -or $script:stats.callSound -ne 'vc'){throw 'native subscription controls'}
if($uiSubscriptionSightOptions.Visibility -ne 'Visible'){throw 'missing subscription picture options'}
Assert-RvcControls 'Collapsed'
if($uiAsrSettings.Visibility -ne 'Collapsed'){throw 'local speech recognition in realtime subscription'}
$script:rvcRanges=@{}
$script:timeRanges=@{sightActive=@{min=1;max=300;decimals=1};sightIdle=@{min=1;max=300;decimals=1};topicQuiet=@{min=1;max=300}}
$script:stats.sightActive=2.5
$script:stats.sightIdle=6
$script:stats.topicQuiet=6
foreach($value in '2','2.3','１．５'){
    $uiSightActive.Text=$value
    Save-CallNumber $uiSightActive
    if($script:stats.sightActive -ne [double]$value.Normalize([Text.NormalizationForm]::FormKC)){throw 'decimal interval not saved'}
}
$uiSightIdle.Text='300'
Save-CallNumber $uiSightIdle
foreach($value in '1.05','0','301','1e1','1,5','1.',''){
    $uiSightActive.Text=$value
    Save-CallNumber $uiSightActive
    if($uiSightActive.Text -ne '1.5' -or $script:stats.sightActive -ne 1.5 -or $script:stats.sightIdle -ne 300){throw 'invalid interval accepted'}
}
$uiTopicQuiet.Text='6.3'
Save-CallNumber $uiTopicQuiet
if($uiTopicQuiet.Text -ne '6' -or $script:stats.topicQuiet -ne 6){throw 'integer input accepted fractions'}
$before=$script:catalogRequests
Open-CompanionEditor 'astra' $true
Request-CompanionModels $true
Complete-CompanionLookup
if($script:profileDirty -or $uiCompanionChatChoice.SelectedValue -ne 'chat-a' -or
   $uiCompanionAuxChoice.SelectedValue -ne 'call-b'){throw 'login check lost settings or dirtied profile'}
if($uiCompanionChatEffort.SelectedValue -ne 'ultra' -or $uiCompanionAuxEffort.SelectedValue -ne 'medium' -or
    $uiCompanionWindow.Text -ne '426000'){throw 'did not restore subscription preferences'}
$script:subscriptionReply='{"ok":false,"reason":"login"}'
Invoke-Button $uiCompanionFetch
Complete-CompanionLookup
if($uiCompanionAuxChoice.SelectedValue -ne 'call-b' -or $script:profileDirty){throw 'login failure lost settings'}
$script:subscriptionReply='{"ok":true,"realtime":true,"models":[{"id":"chat-a","label":"Chat A","images":true}]}'
Invoke-Button $uiCompanionFetch
Complete-CompanionLookup
if($uiCompanionAuxChoice.SelectedValue -ne 'call-b' -or $uiCompanionAuxChoice.SelectedItem.Label -notlike '*列表外*' -or $script:profileDirty){throw 'unavailable choice lost'}
if($before -ne $script:catalogRequests){throw 'silent model fetch'}
$uiCompanionChatSource.SelectedValue='openai'
if($uiCompanionChatChoice.Visibility -ne 'Collapsed' -or $uiCompanionAuxChoice.Visibility -ne 'Visible'){throw 'subscription call alone'}
if($uiCompanionOpenCredentials.Visibility -ne 'Visible' -or $uiCompanionVoiceChoice.SelectedValue -ne '@live'){throw 'mixed chat'}
if($uiCompanionChatEffort.Visibility -ne 'Visible' -or $uiCompanionAuxEffort.SelectedValue -ne 'medium' -or
   $uiCompanionWindow.Text -ne '65000'){throw 'mixed API reasoning'}
$uiCompanionChatEffort.SelectedValue='high'
Invoke-Button $uiCompanionSave
if((Get-Companion).chatSource -cne 'api' -or (Get-Companion).callSource -cne 'subscription'){throw 'independent sources'}
Open-CompanionEditor 'astra' $true
$uiCompanionCallSource.SelectedValue='openai'
$uiCompanionAuxSource.SelectedValue='openai'
if($uiCompanionChatEffort.SelectedValue -ne 'high'){throw 'chat effort lost'}
$uiCompanionAuxEffort.SelectedValue='medium'
Invoke-Button $uiCompanionSave
if((Get-Companion).apiChatEffort -ne 'high' -or (Get-Companion).apiCallEffort -ne 'medium' -or
    (Get-Companion).subscriptionChatEffort -ne 'ultra' -or (Get-Companion).subscriptionCallEffort -ne 'medium' -or
    (Get-Companion).subscriptionWindow -ne 426000){throw 'lost independent preferences'}
if($script:subscriptionCall -or $uiNativeSettings.Visibility -ne 'Visible' -or
   !$uiSoundVc.IsChecked -or $uiSoundVc.Visibility -ne 'Visible' -or
   (Get-Companion).model -cne 'example-model' -or (Get-Companion).openaiKey -cne 'stored-primary'){throw 'lost API settings'}
if($uiSubscriptionSightOptions.Visibility -ne 'Collapsed'){throw 'subscription sight controls in API mode'}
Assert-RvcControls 'Visible'
if($uiCenterRvcGroup.Visibility -ne 'Visible'){throw 'saved API voice conversion picker was not restored'}
if((Get-Companion).subscriptionChatModel -ne 'chat-a' -or (Get-Companion).subscriptionCallModel -ne 'call-b' -or
    $uiCompanionAuxChoice.Visibility -ne 'Collapsed'){throw 'switch to API discarded subscription choices'}
Open-CompanionEditor $secondary.id $true
if($uiCompanionChatEffort.SelectedIndex -ne 0 -or $uiCompanionAuxEffort.SelectedIndex -ne 0){throw 'effort leaked across companions'}
$uiCompanionChatSource.SelectedValue='subscription'
Complete-CompanionLookup
if($uiCompanionAuxChoice.Visibility -ne 'Collapsed' -or $uiCompanionChatChoice.Visibility -ne 'Visible' -or
    $uiCompanionChatChoice.SelectedIndex -ne 0 -or $uiCompanionChatEffort.SelectedValue -ne 'low'){throw 'leaked selection'}
if($uiCompanionOpenCredentials.Visibility -ne 'Visible' -or $uiCompanionVoiceEdit.Visibility -ne 'Visible'){throw 'mixed voice'}
$uiCompanionCallSource.SelectedValue='subscription'
$uiCompanionAuxSource.SelectedValue='subscription'
Invoke-Button $uiCompanionSave
if((Get-Companion).id -cne $secondary.id -or (Get-Companion).openaiKey -or
   (Get-Companion).callSource -cne 'subscription' -or (Get-Companion 'astra').chatSource -cne 'api'){throw 'no key or isolation'}
if($script:worker.StandardInput.ToString()){throw 'unexpected voice command'}
Open-CompanionEditor $secondary.id $true
if($uiCompanionVoiceChoice.SelectedValue -ne '@live' -or (Get-Companion).localAsr){throw 'legacy subscription migration'}
Complete-CompanionLookup
$uiCompanionVoiceChoice.SelectedValue='chat-a'
$uiCompanionVoiceEffort.SelectedValue='high'
if($uiCompanionVoiceEffort.Visibility -ne 'Visible' -or $uiCompanionOpenCredentials.Visibility -ne 'Collapsed'){throw 'local call fields'}
Invoke-Button $uiCompanionSave
if(!(Get-Companion).localAsr -or !$script:localAsrCall -or !$script:subscriptionCall -or
    $uiSoundNative.Visibility -ne 'Collapsed' -or $uiSoundVc.Visibility -ne 'Collapsed' -or
    (!$uiSoundZh.IsChecked -and !$uiSoundJa.IsChecked) -or (Get-Companion 'astra').localAsr){throw 'local call controls'}
if($uiAsrSettings.Visibility -ne 'Visible'){throw 'missing speech recognition in local subscription'}
Assert-RvcControls 'Collapsed'
Open-CompanionEditor $secondary.id $true
if($uiCompanionVoiceChoice.SelectedValue -ne 'chat-a' -or $uiCompanionVoiceEffort.SelectedValue -ne 'high'){throw 'local call preference not restored'}
$uiCompanionChatSource.SelectedValue='openai'
if($uiCompanionVoiceChoice.Visibility -ne 'Visible' -or $uiCompanionChatChoice.Visibility -ne 'Collapsed'){throw 'mixed call only'}
$uiCompanionChatSource.SelectedValue='subscription'
if($uiCompanionVoiceChoice.SelectedValue -ne 'chat-a'){throw 'lost local route'}
$uiCompanionVoiceChoice.SelectedValue='@live'
Invoke-Button $uiCompanionSave
if((Get-Companion).localAsr -or $script:localAsrCall -or $uiSoundNative.Visibility -ne 'Visible' -or
    $uiAsrSettings.Visibility -ne 'Collapsed'){throw 'did not restore realtime'}
Open-CompanionEditor $secondary.id $true
Complete-CompanionLookup
$uiCompanionChatChoice.SelectedValue='chat-a'
if(!$script:profileDirty -or !$uiCompanionSave.IsEnabled){throw 'picker change should enable save'}
Invoke-Button $uiCompanionCancel
Complete-CompanionLookup
if($uiCompanionChatChoice.SelectedIndex -ne 0 -or $script:profileDirty){throw 'restore lost default'}

# Returning to a specific companion is a single launch choice only.
$other=Get-Companion $secondary.id
$other.avatar='silver'
Select-InitialCompanion
if($script:activeId -ne 'astra'){throw 'initial API selection'}
Select-InitialCompanion $other.id
if(!$script:subscriptionCall -or (Get-Companion).avatar -ne 'silver'){throw 'preview companion'}
$other.enabled=$false
Select-InitialCompanion $other.id
if($script:activeId -ne 'astra'){throw 'disabled companion selected'}
$other.enabled=$true
Select-InitialCompanion ('b'*32)
if($script:activeId -ne 'astra' -or (Get-Companion).avatar){throw 'invalid companion fallback'}

# Both lists may be in flight in a mixed profile. Completing one must not
# cancel the other. A delayed response cannot land in the next editor.
$script:holdLookups=$true
Open-CompanionEditor 'astra' $true
$uiCompanionCallSource.SelectedValue='subscription'
if(!$script:catalogs.openai.job -or !$script:catalogs.subscription.job){throw 'lookups should coexist'}
$script:catalogs.openai.job.task.IsCompleted=$true
Complete-CompanionLookup
if(!$script:catalogs.subscription.job -or $script:catalogs.openai.ids[0] -ne 'only-api'){throw 'lost subscription lookup'}
$script:catalogs.subscription.job.task.IsCompleted=$true
Complete-CompanionLookup
if($script:catalogs.openai.ids[0] -ne 'only-api' -or $uiCompanionVoiceChoice.Items[2].Id -ne 'chat-a'){throw 'catalog cross-over'}
Invoke-Button $uiCompanionFetch
$stale=$script:catalogs.subscription.job
Set-CompanionSection $false
Set-CompanionSection $true
if(!$script:catalogs.subscription.job -or $script:catalogs.subscription.job -eq $stale){throw 'cancelled refresh stuck'}
$script:subscriptionReply='{"ok":true,"realtime":true,"models":[{"id":"new","label":"New","images":true}]}'
Open-CompanionEditor $secondary.id $true
$stale.task.IsCompleted=$true
$script:catalogs.subscription.job.task.IsCompleted=$true
Complete-CompanionLookup
if($uiCompanionChatChoice.Items.Count -ne 2 -or $uiCompanionChatChoice.Items[1].Id -ne 'new' -or
   $uiCompanionAuxChoice.SelectedIndex -ne 0 -or $script:profileDirty){throw 'stale lookup touched second companion'}
# Pick three different providers and ensure that only the configured role changes.
$script:holdLookups=$false
$script:deepRequests=0
Open-CompanionEditor 'astra' $true
$uiCompanionChatSource.SelectedValue='deepseek'
$uiCompanionCallSource.SelectedValue='subscription'
$uiCompanionAuxSource.SelectedValue='openai'
Complete-CompanionLookup
$uiCompanionChatChoice.SelectedValue='deepseek-v4-pro'
$uiCompanionChatEffort.SelectedValue='max'
$uiCompanionWindow.Text='1048577'
$uiCompanionVoiceChoice.SelectedValue='new'
$uiCompanionVoiceEffort.SelectedValue='high'
$uiCompanionAuxModel.Text='gpt-6-luna'
$uiCompanionAuxEffort.SelectedValue='none'
$before=$script:lastSaved
Invoke-Button $uiCompanionSave
if($script:lastSaved -ne $before -or (Get-Companion 'astra').chatSource -ne 'api'){throw 'invalid DeepSeek budget changed settings'}
$uiCompanionWindow.Text='900000'
$uiCompanionChatSource.SelectedValue='openai'
if($uiCompanionModel.Text -ne 'example-model' -or $uiCompanionWindow.Text -ne '65000'){throw 'API draft not restored'}
$uiCompanionChatSource.SelectedValue='deepseek'
if($uiCompanionChatChoice.SelectedValue -ne 'deepseek-v4-pro' -or $uiCompanionChatEffort.SelectedValue -ne 'max' -or
    $uiCompanionWindow.Text -ne '900000' -or $uiCompanionAuxModel.Text -ne 'gpt-6-luna'){throw 'lost separate drafts'}
Invoke-Button $uiCompanionSave
$cfg=Get-Companion 'astra'
$p=Get-CompanionPublicSettings $cfg
if($p.chatSource -ne 'deepseek' -or $p.callSource -ne 'subscription' -or $p.auxSource -ne 'api' -or !$p.localAsr -or
    $p.model -ne 'deepseek-v4-pro' -or $p.voiceModel -ne 'new' -or $p.auxModel -ne 'gpt-6-luna' -or
    $p.apiChatEffort -ne 'max' -or $p.voiceEffort -ne 'high' -or $p.apiCallEffort -ne 'none'){throw 'mixed model routing'}
if($cfg.deepseekKey -or (Get-DeepSeekKeyFor $cfg) -ne 'local-fixture' -or $cfg.openaiKey -ne 'stored-primary'){throw 'shared secret copied into profile'}
if(($p|ConvertTo-Json -Compress) -match 'fixture|stored-primary|Key"'){throw 'public settings contained a credential'}
if($script:credentialError -or $script:deepRequests -ne 1){throw 'wrong catalog or credential'}
Open-CompanionEditor 'astra' $true
$uiCompanionCallSource.SelectedValue='deepseek'
$uiCompanionAuxSource.SelectedValue='deepseek'
Complete-CompanionLookup
if($script:deepRequests -ne 2 -or $uiCompanionDeepCredentials.Visibility -ne 'Visible' -or
    $uiCompanionOpenCredentials.Visibility -ne 'Collapsed'){throw 'should share a single model inventory and key'}
$uiCompanionDeepKey.Password='separate-fixture'
$uiCompanionVoiceChoice.SelectedValue='deepseek-v4-pro'
$uiCompanionVoiceEffort.SelectedValue='low'
$uiCompanionAuxChoice.SelectedValue='deepseek-flash'
$uiCompanionAuxEffort.SelectedValue='none'
Invoke-Button $uiCompanionSave
$cfg=Get-Companion 'astra'
if(!$script:localAsrCall -or $script:subscriptionCall -or $uiSoundNative.Visibility -ne 'Collapsed' -or
    $uiAsrSettings.Visibility -ne 'Visible' -or
    $uiSubscriptionSightOptions.Visibility -ne 'Visible' -or $uiNativeSettings.Visibility -ne 'Collapsed'){throw 'DeepSeek voice controls'}
Assert-RvcControls 'Collapsed'
if((Get-DeepSeekKeyFor $cfg) -ne 'separate-fixture' -or $cfg.deepseekVoiceEffort -ne 'low' -or $cfg.deepseekAuxEffort -ne 'none' -or
    $cfg.deepseekVoiceModel -ne 'deepseek-v4-pro' -or $cfg.deepseekAuxModel -ne 'deepseek-flash'){throw 'DeepSeek role choices'}
Open-CompanionEditor 'astra' $true
Complete-CompanionLookup
if($uiCompanionDeepKey.Password -or $uiCompanionOpenKey.Password){throw 'restored raw secret in UI'}
$uiCompanionDeepClear.IsChecked=$true
$uiCompanionCallSource.SelectedValue='openai'
$uiCompanionVoiceModel.Text='gpt-6-luna'
$uiCompanionVoiceEffort.SelectedValue='low'
$uiCompanionAuxSource.SelectedValue='custom'
$uiCompanionEndpoint.Text='http://localhost:11434/v1'
$uiCompanionAuxModel.Text='custom-vision'
$uiCompanionCustomKey.Password='custom-fixture'
Invoke-Button $uiCompanionSave
$cfg=Get-Companion 'astra'
$p=Get-CompanionPublicSettings $cfg
if($p.chatSource -ne 'deepseek' -or $p.callSource -ne 'api' -or !$p.localAsr -or $p.voiceModel -ne 'gpt-6-luna' -or
   $p.auxSource -ne 'custom' -or $p.customEndpoint -ne 'http://localhost:11434/v1' -or $p.auxModel -ne 'custom-vision' -or
   $p.customProtocol -ne 'responses' -or $cfg.deepseekKey -or $cfg.customKey -ne 'custom-fixture' -or
   $cfg.openaiKey -ne 'stored-primary' -or $script:credentialError){throw 'dedicated custom auxiliary'}
Open-CompanionEditor $secondary.id $true
if($uiCompanionDeepKey.Password -or $uiCompanionCustomKey.Password -or $uiCompanionChatSource.SelectedValue -ne 'subscription' -or
   $uiCompanionCallSource.SelectedValue -ne 'subscription' -or $uiCompanionAuxSource.SelectedValue -ne 'subscription'){throw 'cross-companion edits'}
# A user can configure only chat. No inactive OpenAI credential is required
# to save a working DeepSeek chat while leaving Live unconfigured.
Open-CompanionEditor '' $true
$uiCompanionUseEnv.IsChecked=$false
$uiCompanionName.Text='小霁'
$uiCompanionChatSource.SelectedValue='deepseek'
Complete-CompanionLookup
Invoke-Button $uiCompanionSave
$chatOnly=Get-Companion
if($chatOnly.name -ne '小霁' -or $chatOnly.chatSource -ne 'deepseek' -or
   $chatOnly.callSource -ne 'api' -or $chatOnly.openaiKey -or $chatOnly.deepseekKey){throw 'chat-only save'}
Open-CompanionEditor $chatOnly.id
$uiCompanionName.Text='小霁二号'
Invoke-Button $uiCompanionSave
if((Get-Companion).name -ne '小霁二号' -or (Get-Companion).callSource -ne 'api'){throw 'identity edit touched routes'}
Open-CompanionEditor $chatOnly.id
$uiCompanionApi.IsChecked=$true
Complete-CompanionLookup
if($uiCompanionApiForm.Visibility -ne 'Visible' -or $script:profileDirty){throw 'keyboard section selection'}
$uiCompanionIdentity.IsChecked=$true
if($uiCompanionApiForm.Visibility -ne 'Collapsed'){throw 'identity selection'}
Stop-CompanionLookup

# A local greeting should not reconnect QQ, switch the active companion or
# overwrite a transient status such as "thinking".
function Show-CompanionPanel {throw 'greeting edit restarted a worker'}
function Invoke-LocalCompanionCheck($request){
    if($request.action -eq 'avatars'){return @{models=@()}}
    throw 'greeting edit triggered provider validation'
}
$whale=New-WhaleCompanionRecord
$script:book+=$whale
Set-ActiveCompanion $whale.id
$script:state='local'
Update-LiveButtons
Assert-RvcControls 'Collapsed'
Open-CompanionEditor $whale.id
if($uiCompanionGreetingTip.Text -cne '我饿了~要吃白饭~' -or $uiCompanionGreeting.Text){throw 'whale greeting placeholder'}
$uiCompanionGreeting.Text='  今天有锅巴吗？  '
if(!$script:profileDirty -or $uiCompanionGreetingTip.Visibility -ne 'Collapsed'){throw 'greeting draft'}
Invoke-Button $uiCompanionSave
if($uiGreeting.Text -cne '今天有锅巴吗？' -or (Get-Companion).greeting -cne $uiGreeting.Text -or $script:profileDirty){throw 'local greeting save'}
Open-CompanionEditor $chatOnly.id
if($uiCompanionGreeting.Text -or $uiCompanionGreeting.CanUndo){throw 'greeting leaked across companions'}
$uiCompanionGreeting.Text='你好呀！'
Invoke-Button $uiCompanionSave
if($script:activeId -ne $whale.id -or $uiGreeting.Text -cne '今天有锅巴吗？'){throw 'inactive greeting changed header'}
Open-CompanionEditor $whale.id
$script:state='thinking'
$uiGreeting.Text='等一下，让我想想。'
$uiCompanionGreeting.Clear()
Invoke-Button $uiCompanionSave
if($uiGreeting.Text -cne '等一下，让我想想。' -or (Get-Companion).greeting -or
    $uiCompanionGreetingTip.Visibility -ne 'Visible' -or $script:profileDirty){throw 'cleared greeting replaced status'}
