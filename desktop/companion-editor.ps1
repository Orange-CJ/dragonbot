# Local companion editor. PasswordBox values go only to DPAPI or the selected
# provider over a private pipe. They are never displayed, logged or passed as arguments.
$script:profileSync=$false
$script:profileDraft=$null
$script:profileLookup=$null
$script:catalogDue=$null
$script:chatCount=0
$script:profileModels=@()
$script:profileAvatars=@()
function Set-CompanionMessage([string]$text,[bool]$problem=$false){
    $uiCompanionMessage.Text=$text
    $uiCompanionMessage.Foreground=if($problem){'#AA4051'}else{'#626580'}
}
function Confirm-CompanionDiscard {
    if(!$script:profileDirty){return $true}
    return [Windows.MessageBox]::Show($window,'这位伙伴还有未保存的设置。要放弃修改吗？','伙伴管理','YesNo','Question','No') -eq 'Yes'
}
function Confirm-OtherWork {
    if($script:nativeRequest.action -eq 'create' -and [Windows.MessageBox]::Show($window,'正在创建项目声线。现在退出，已创建的声线可能来不及保存到本机。确定退出吗？','设计声线','YesNo','Question','No') -ne 'Yes'){return $false}
    if(!(Test-PeerBusy)){return $true}
    return [Windows.MessageBox]::Show($window,'其他伙伴还有通话或任务正在进行。退出会一起中断，确定退出吗？','伙伴管理','YesNo','Question','No') -eq 'Yes'
}
function Stop-CompanionLookup {
    $script:catalogDue=$null
    $proc=$script:profileLookup.process
    $script:profileLookup=$null
    if($proc){
        try{if(!$proc.HasExited){$proc.Kill()}}catch{}
        $proc.Dispose()
    }
    $uiCompanionFetch.IsEnabled=$true
    $uiCompanionFetch.Content=if($uiCompanionProtocol.SelectedItem.Tag -eq 'openai'){'刷新列表'}else{'读取模型'}
}
function Start-CompanionHelper($request){
    $exe=Find-Runtime
    if(!$exe){throw 'runtime'}
    $opts=[Diagnostics.ProcessStartInfo]::new()
    $opts.FileName=$exe
    $opts.Arguments='companion-tools.mjs'
    $opts.WorkingDirectory=Join-Path $repo 'src'
    $opts.UseShellExecute=$false
    $opts.CreateNoWindow=$true
    $opts.RedirectStandardInput=$true
    $opts.RedirectStandardOutput=$true
    $opts.RedirectStandardError=$true
    $opts.StandardOutputEncoding=$utf8
    foreach($key in 'NODE_OPTIONS','NODE_DEBUG','OPENAI_API_KEY'){$opts.EnvironmentVariables.Remove($key)}
    $opts.EnvironmentVariables['ASTRA_QQ_LOCAL']=$localRoot
    $proc=[Diagnostics.Process]::Start($opts)
    try{
        $proc.BeginErrorReadLine()
        $task=$proc.StandardOutput.ReadLineAsync()
        $proc.StandardInput.WriteLine((ConvertTo-BridgeLine $request))
        if($request.action -ne 'preview'){$proc.StandardInput.Close()}
        return @{process=$proc;task=$task;until=[datetime]::UtcNow.AddSeconds(16)}
    }catch{
        try{$proc.Kill()}catch{}
        $proc.Dispose()
        throw 'helper'
    }
}
function Invoke-LocalCompanionCheck($request){
    $job=Start-CompanionHelper $request
    try{
        if(!$job.task.Wait(4500) -or !$job.task.Result){throw 'helper'}
        return ($job.task.Result|ConvertFrom-Json)
    }finally{
        try{if(!$job.process.WaitForExit(400)){$job.process.Kill()}}catch{}
        $job.process.Dispose()
    }
}
function Complete-CompanionLookup {
    if($script:catalogDue -and [datetime]::UtcNow -ge $script:catalogDue){
        $script:catalogDue=$null
        Request-CompanionModels $true
    }
    $job=$script:profileLookup
    if(!$job){return}
    if(!$job.task.IsCompleted -and [datetime]::UtcNow -lt $job.until){return}
    try{
        if(!$job.task.IsCompleted -or !$job.task.Result){throw 'timeout'}
        $result=$job.task.Result|ConvertFrom-Json
        if($result.error -eq 'auth'){
            $uiCompanionCatalogHint.Text='请检查密钥和列表权限，也可以直接填写模型 ID。'
        }elseif(!$result.ids){
            $uiCompanionCatalogHint.Text='未读到模型，请检查接口或直接填写模型 ID。'
        }else{
            $script:profileModels=@($result.ids)
            $script:chatCount=[int]$result.chatCount
            $uiCompanionCatalogHint.Text=if($script:chatCount -and $script:chatCount -lt $script:profileModels.Count){
                "共 $($script:profileModels.Count) 个模型，优先显示 $($script:chatCount) 个聊天候选。可直接填写模型 ID。"
            }else{"共 $($script:profileModels.Count) 个模型。请选择支持聊天的模型，或直接填写 ID。"}
            if($job.expand){Show-CompanionModels}
            elseif($uiCompanionModelChoices.Visibility -eq 'Visible'){Update-CompanionModels}
        }
    }catch{$uiCompanionCatalogHint.Text='读取列表超时或失败，仍可直接填写模型 ID。'}
    finally{Stop-CompanionLookup}
}
function Get-CompanionEndpoint {
    $value=$uiCompanionEndpoint.Text.Trim().TrimEnd('/')
    if($value -notmatch '^https?://[^/]' -or $value -match '[\s\\#?@]' -or $value -match '(?:sk-[\w-]{20,}|[a-z]+_?key=)'){throw 'endpoint'}
    $uri=[uri]$value
    if(!$uri.IsAbsoluteUri -or $uri.UserInfo -or !$uri.Host -or ($uri.Scheme -ne 'https' -and
        ($uri.Scheme -ne 'http' -or $uri.Host -notin @('localhost','127.0.0.1','[::1]')))){throw 'endpoint'}
    return $value
}
function Get-CompanionSecret([bool]$custom){
    if($custom){
        if($uiCompanionCustomClear.IsChecked){return ''}
        if($uiCompanionCustomKey.Password){return $uiCompanionCustomKey.Password.Trim()}
        # A saved key may only return to the exact address it was saved for.
        if($script:profileDraft.endpoint -ceq $uiCompanionEndpoint.Text.Trim().TrimEnd('/')){
            return [string]$script:profileDraft.customKey
        }
        return ''
    }
    if($uiCompanionOpenClear.IsChecked){return ''}
    if($uiCompanionOpenKey.Password){return $uiCompanionOpenKey.Password.Trim()}
    return [string]$script:profileDraft.openaiKey
}
function Update-CompanionModels {
    $term=$uiCompanionSearch.Text.Trim()
    $uiCompanionSearchHint.Visibility=if($term){'Collapsed'}else{'Visible'}
    $count=$script:profileModels.Count
    $group=$script:chatCount -gt 0 -and $script:chatCount -lt $count
    $uiCompanionAllModels.Visibility=if($group){'Visible'}else{'Collapsed'}
    $uiCompanionAllModels.IsEnabled=!$term
    if($group -and !$uiCompanionAllModels.IsChecked -and !$term){$count=$script:chatCount}
    $uiCompanionModels.Items.Clear()
    for($i=0;$i -lt $count;$i++){
        $model=$script:profileModels[$i]
        if(!$term -or $model.IndexOf($term,[StringComparison]::OrdinalIgnoreCase) -ge 0){
            [void]$uiCompanionModels.Items.Add($model)
        }
    }
    $uiCompanionNoModels.Visibility=if($uiCompanionModels.Items.Count){'Collapsed'}else{'Visible'}
}
function Show-CompanionModels {
    if(!$script:profileModels.Count){
        Request-CompanionModels
        return
    }
    $uiCompanionModelChoices.Visibility='Collapsed'
    Set-MemoryField $uiCompanionSearch ''
    $uiCompanionAllModels.IsChecked=$false
    Update-CompanionModels
    $uiCompanionModelChoices.Visibility='Visible'
    $uiCompanionModelChoices.UpdateLayout()
    $uiCompanionModelChoices.BringIntoView()
    [void]$uiCompanionSearch.Focus()
}
function Request-CompanionModels([bool]$automatic=$false){
    $script:catalogDue=$null
    if(!$script:profileDraft -or $script:bookFault -or !$uiCompanionApi.IsChecked){return}
    if($script:profileLookup){
        if(!$automatic){$script:profileLookup.expand=$true}
        return
    }
    $protocol=[string]$uiCompanionProtocol.SelectedItem.Tag
    $custom=$protocol -ne 'openai'
    if($automatic -and ($custom -or $script:profileModels.Count)){return}
    $url=''
    if($custom){
        try{$url=Get-CompanionEndpoint}catch{Set-CompanionMessage '请输入服务地址。远程地址用 HTTPS，本机可用 http://127.0.0.1:端口/v1。' $true;return}
    }
    $credential=Get-CompanionSecret $custom
    if(!$custom -and !$credential -and $uiCompanionUseEnv.IsChecked){$credential=[Environment]::GetEnvironmentVariable('OPENAI_API_KEY','User')}
    if(!$custom -and !$credential){
        $uiCompanionCatalogHint.Text='填入 OpenAI 密钥后自动加载，也可以直接填写模型 ID。'
        return
    }
    # Do not submit individual keystrokes, partial pasted text or another
    # service's credential. A deliberate refresh is available for any key format.
    if($automatic -and $uiCompanionOpenKey.SecurePassword.Length -and $credential -cnotmatch '^sk-[A-Za-z0-9_-]{20,}$'){return}
    try{
        $script:profileLookup=Start-CompanionHelper @{action='models';protocol=$protocol;endpoint=$url;credential=$credential}
        $script:profileLookup.expand=!$automatic
        $uiCompanionFetch.IsEnabled=$false
        $uiCompanionFetch.Content='读取中…'
        $uiCompanionCatalogHint.Text='正在读取模型列表，可以继续填写。'
    }catch{$uiCompanionCatalogHint.Text='暂时无法读取模型，可以直接填写模型 ID。'}
}
function Update-CompanionAvatars([string]$chosen){
    $before=$script:profileSync
    $script:profileSync=$true
    try{
        $uiCompanionAvatar.Items.Clear()
        $entries=@([pscustomobject]@{Id='';Label='跟随形象库'},[pscustomobject]@{Id='off';Label='关闭动态形象'})
        try{
            $result=Invoke-LocalCompanionCheck @{action='avatars'}
            foreach($model in $result.models){
                if($model.id -and $model.label){$entries+=[pscustomobject]@{Id=$model.id;Label=$model.label}}
            }
        }catch{}
        if($chosen -and $chosen -notin $entries.Id){$entries+=[pscustomobject]@{Id=$chosen;Label='原形象暂不可用'}}
        foreach($entry in $entries){[void]$uiCompanionAvatar.Items.Add($entry)}
        $uiCompanionAvatar.SelectedValue=$chosen
        if($uiCompanionAvatar.SelectedIndex -lt 0){$uiCompanionAvatar.SelectedIndex=0}
    }finally{$script:profileSync=$before}
}
function Set-CompanionSection([bool]$api){
    $uiCompanionApi.IsChecked=$api
    $uiCompanionIdentity.IsChecked=!$api
    $uiCompanionIdentityForm.Visibility=if($api){'Collapsed'}else{'Visible'}
    $uiCompanionApiForm.Visibility=if($api){'Visible'}else{'Collapsed'}
    $uiCompanionScroll.ScrollToTop()
    if($api){Request-CompanionModels $true}
    else{
        if($script:profileLookup){$uiCompanionCatalogHint.Text='可直接填写模型 ID。'}
        Stop-CompanionLookup
        $uiCompanionModelChoices.Visibility='Collapsed'
    }
}

function Update-ProfileHints {
    $entry=$script:profileDraft
    if(!$entry){return}
    $who=$uiCompanionName.Text.Trim()
    $uiCompanionEditTarget.Text=if(!$who){'新伙伴'}elseif($script:profileNew){'新建 · '+$who}else{$who}
    $uiCompanionEditTarget.ToolTip=$uiCompanionEditTarget.Text
    $default=$entry.id -eq 'astra' -and $uiCompanionName.Text -ceq 'Astra'
    $custom=$uiCompanionProtocol.SelectedItem.Tag -ne 'openai'
    $uiCompanionFile.Visibility=if($entry.id -eq 'astra'){'Visible'}else{'Collapsed'}
    $uiCompanionVoiceFile.Visibility=$uiCompanionFile.Visibility
    $uiCompanionPersonaTip.Text=if($default){'留空时使用原来的「人格设定.md」。在这里输入可以单独覆盖，不会改动原文件。'}else{'写下她的身份、性格和说话习惯。留空时使用通用的伙伴设定。'}
    $uiCompanionVoiceTip.Text=if($default -and !$uiCompanionPersona.Text.Trim()){'留空时沿用「语音人格.md」。'}else{'留空时沿用聊天人格。可补充语速和说话习惯。'}
    $uiCompanionPersonaTip.Visibility=if($uiCompanionPersona.Text){'Collapsed'}else{'Visible'}
    $uiCompanionVoiceTip.Visibility=if($uiCompanionVoiceStyle.Text){'Collapsed'}else{'Visible'}
    $uiCompanionWindowTip.Visibility=if($uiCompanionWindow.Text){'Collapsed'}else{'Visible'}
    $uiCompanionEndpointBlock.Visibility=if($custom){'Visible'}else{'Collapsed'}
    $uiCompanionCustomBlock.Visibility=$uiCompanionEndpointBlock.Visibility
    $uiCompanionEndpointTip.Visibility=if($uiCompanionEndpoint.Text){'Collapsed'}else{'Visible'}
    $uiCompanionOpenLabel.Text=if($custom){'OpenAI API Key · 仅用于通话'}else{'OpenAI API Key'}
    $uiCompanionOpenClear.Visibility=if($entry.openaiKey){'Visible'}else{'Collapsed'}
    $uiCompanionCustomClear.Visibility=if($entry.customKey){'Visible'}else{'Collapsed'}
    $uiCompanionOpenKey.IsEnabled=!$uiCompanionOpenClear.IsChecked
    $uiCompanionCustomKey.IsEnabled=!$uiCompanionCustomClear.IsChecked
    $uiCompanionOpenTip.Visibility=if($uiCompanionOpenKey.SecurePassword.Length){'Collapsed'}else{'Visible'}
    $uiCompanionCustomTip.Visibility=if($uiCompanionCustomKey.SecurePassword.Length){'Collapsed'}else{'Visible'}
    $uiCompanionOpenTip.Text=if($uiCompanionOpenClear.IsChecked){'保存后清除本角色的密钥'}
        elseif($entry.openaiKey){'已加密保存 · 输入新密钥即可更换'}
        elseif($uiCompanionUseEnv.IsChecked -and [Environment]::GetEnvironmentVariable('OPENAI_API_KEY','User')){'当前使用 Windows 环境变量'}
        elseif($custom){'选填，不需要通话可留空'}else{'请输入 OpenAI API Key'}
    $uiCompanionCustomTip.Text=if($uiCompanionCustomClear.IsChecked){'保存后清除兼容接口密钥'}
        elseif($entry.customKey -and $entry.endpoint -ceq $uiCompanionEndpoint.Text.Trim().TrimEnd('/')){'已加密保存 · 输入新密钥即可更换'}
        elseif($entry.customKey){'地址已更改，请重新填写或留空'}
        else{'本地服务无需密钥时请留空'}
    $uiCompanionSave.IsEnabled=!$script:bookFault -and ($script:profileDirty -or $script:profileNew)
    $uiCompanionSave.Content=if(!$uiCompanionEnabled.IsChecked){'保存并暂停'}else{'保存并应用'}
    $uiCompanionCancel.Content=if($script:profileNew){'取消'}else{'还原'}
    $uiCompanionCancel.IsEnabled=$script:profileNew -or $script:profileDirty
    $uiCompanionUse.Visibility=if($script:profileNew){'Collapsed'}else{'Visible'}
    $uiCompanionUse.Content=if($entry.id -eq $script:activeId){'返回面板'}else{'切换到她'}
}
function Set-CompanionDirty {
    if($script:profileSync -or !$script:profileDraft){return}
    if(!$script:profileDirty){
        $script:profileDirty=$true
        Write-State $script:state
    }
    Update-ProfileHints
    if($script:profileNew){Set-CompanionMessage '保存后即可使用。想在 QQ 私聊，稍后在「概览」绑定。'}
    else{Set-CompanionMessage '保存后只重启这位伙伴，其他伙伴继续运行。'}
}
function Clear-CompanionEditor {
    $script:profileSync=$true
    try{
        Stop-CompanionLookup
        $script:profilePanel=''
        $script:profileDraft=$null
        $script:profileDirty=$false
        $script:profileNew=$false
        Reset-ProviderModels
        $uiCompanionOpenKey.Clear()
        $uiCompanionCustomKey.Clear()
        foreach($field in @($uiCompanionName,$uiCompanionPersona,$uiCompanionVoiceStyle,$uiCompanionModel,$uiCompanionEndpoint,$uiCompanionWindow)){
            Set-MemoryField $field ''
        }
        $uiCompanionList.Items.Clear()
        $uiCompanionEditTarget.Text=''
        $uiCompanionEditTarget.ToolTip=$null
        Write-State $script:state
    }finally{$script:profileSync=$false}
}
function Open-CompanionEditor([string]$id,[bool]$api=$false){
    Stop-CompanionLookup
    $script:profileSync=$true
    try{
        $script:profileNew=!$id
        $entry=if($id){Get-Companion $id}else{New-CompanionRecord ([Guid]::NewGuid().ToString('N')) ''}
        if(!$entry){throw 'profile missing'}
        $script:profilePanel=$entry.id
        $script:profileDraft=$entry
        $script:profileDirty=$false
        Update-CompanionList
        $uiCompanionOpenKey.Clear()
        $uiCompanionCustomKey.Clear()
        $uiCompanionOpenClear.IsChecked=$false
        $uiCompanionCustomClear.IsChecked=$false
        $uiCompanionUseEnv.IsChecked=[bool]$entry.useEnv
        $uiCompanionEnabled.IsChecked=[bool]$entry.enabled
        $uiCompanionProtocol.SelectedValue=$entry.protocol
        Reset-ProviderModels
        Set-MemoryField $uiCompanionName $entry.name
        Set-MemoryField $uiCompanionPersona $entry.personality
        Set-MemoryField $uiCompanionVoiceStyle $entry.voiceStyle
        Set-MemoryField $uiCompanionEndpoint $entry.endpoint
        Set-MemoryField $uiCompanionModel $entry.model
        $length=if($entry.window){[string]$entry.window}else{''}
        Set-MemoryField $uiCompanionWindow $length
        Update-CompanionAvatars $entry.avatar
        Set-CompanionSection $api
        Update-ProfileHints
        if($script:bookFault){Set-CompanionMessage '无法解密伙伴配置。已停止保存，请用原 Windows 账户打开。' $true}
        elseif($script:profileNew){Set-CompanionMessage '每位伙伴都有独立记忆。QQ 可选，通话需要 OpenAI 密钥。'}
        else{Set-CompanionMessage '切换面板不会中断其他伙伴。每位伙伴都可以单独绑定 QQ。'}
        Write-State $script:state
    }finally{$script:profileSync=$false}
}
function Confirm-ProviderSwitch($entry){
    $was=$script:profileDraft
    if($entry.protocol -eq 'openai' -or ($was.endpoint -ceq $entry.endpoint -and $was.protocol -ne 'openai')){return $true}
    $address=$entry.endpoint
    return [Windows.MessageBox]::Show($window,"确认使用 $address 处理这位伙伴的聊天吗？对话、相关记忆、图片和需要处理的通话内容可能发往该服务。OpenAI 密钥不会发往兼容接口。兼容模式的联网搜索默认关闭，可另行开启 Exa。",'确认兼容接口','YesNo','Question','No') -eq 'Yes'
}
function Save-CompanionEditor {
    $was=$script:profileDraft
    if(!$was -or $script:bookFault){return}
    if((Test-CompanionBusy $script:slots[$was.id]) -or $script:nativeRequest -or $script:pendingUpdate -or $script:pendingDesktop -or $script:phoneAction -or $script:memoryFlight){
        Set-CompanionMessage '请等当前任务完成，或先结束这位伙伴的通话和邀请，再保存。' $true
        return
    }
    $name=$uiCompanionName.Text.Trim()
    if(!$name -or $name -eq '你' -or @($script:book|Where-Object {$_.id -ne $was.id -and $_.name -eq $name}).Count){
        Set-CompanionSection $false
        Set-CompanionMessage '请填写不重复的名字，不能用「你」。' $true
        return
    }
    $next=New-CompanionRecord $was.id $name
    $next.enabled=[bool]$uiCompanionEnabled.IsChecked
    $next.avatar=[string]$uiCompanionAvatar.SelectedValue
    $next.personality=(Get-MemoryDraft $uiCompanionPersona.Text).Trim()
    $next.voiceStyle=(Get-MemoryDraft $uiCompanionVoiceStyle.Text).Trim()
    $next.protocol=[string]$uiCompanionProtocol.SelectedItem.Tag
    $next.model=$uiCompanionModel.Text.Trim()
    $next.useEnv=[bool]$uiCompanionUseEnv.IsChecked
    $next.openaiKey=Get-CompanionSecret $false
    if($next.protocol -ne 'openai'){
        try{$next.endpoint=Get-CompanionEndpoint}catch{
            Set-CompanionSection $true
            Set-CompanionMessage '请填写兼容接口的 HTTPS 地址。本机模型可用 http://127.0.0.1:端口/v1。' $true;return
        }
        $next.customKey=Get-CompanionSecret $true
    }elseif($next.enabled -and !(Get-OpenAIKeyFor $next)){
        Set-CompanionSection $true
        Set-CompanionMessage '请填写 OpenAI API Key，或使用配置好的环境变量。' $true;return
    }
    if(($next.openaiKey -and $next.openaiKey -cnotmatch '^[\x21-\x7E]{1,4096}$') -or
       ($next.customKey -and $next.customKey -cnotmatch '^[\x21-\x7E]{1,4096}$')){
        Set-CompanionSection $true
        Set-CompanionMessage '请检查密钥，不能包含空格或换行。' $true;return
    }
    if(!$next.model -or $next.model -notmatch '^[\p{L}\p{N}_.:@/+~-]+$'){
        Set-CompanionSection $true
        Set-CompanionMessage '请填入有效的聊天模型 ID。' $true;return
    }
    $length=$uiCompanionWindow.Text.Trim()
    if($length){
        if($length -notmatch '^\d{4,7}$' -or [int]$length -lt 8192 -or [int]$length -gt 2000000){
            Set-CompanionSection $true
            Set-CompanionMessage '上下文窗口可留空，或填入 8192 至 2000000 的整数。' $true;return
        }
        $next.window=[int]$length
    }
    try{
        $test=Invoke-LocalCompanionCheck @{action='validate';profile=(Get-CompanionPublicSettings $next)}
        if(!$test.ok){throw 'invalid'}
        if($next.protocol -ne 'openai'){$next.endpoint=$test.endpoint}
    }catch{Set-CompanionMessage '检查名字、人格、模型和接口地址。请不要把密钥写进这些字段。' $true;return}
    if(!(Confirm-ProviderSwitch $next)){return}
    # A task can start while the provider confirmation dialog is open.
    if(Test-CompanionBusy $script:slots[$was.id]){
        Set-CompanionMessage '这位伙伴刚刚开始处理新任务，请稍后再保存。' $true
        return
    }
    $profiles=@(foreach($entry in $script:book){if($entry.id -eq $next.id){$next}else{$entry}})
    if($script:profileNew){$profiles+=$next}
    try{Save-CompanionBook $profiles}
    catch{Set-CompanionMessage '保存失败，请检查 Windows 账户或磁盘。原设置保留。' $true;return}
    $script:profileDirty=$false
    Show-CompanionPanel $next.id $true
    Show-Feedback '伙伴配置已在本机加密保存。'
}

function Open-ActivePersona([bool]$voice){
    $entry=Get-Companion
    if($entry.id -eq 'astra' -and $entry.name -ceq 'Astra' -and !$entry.personality -and (!$voice -or !$entry.voiceStyle)){
        if($voice){Open-AstraDocument '语音人格.md'}else{Open-AstraDocument '人格设定.md'}
    }else{
        Show-View 'Companions'
        if($script:tab -eq 'Companions'){
            if($voice){[void]$uiCompanionVoiceStyle.Focus()}else{[void]$uiCompanionPersona.Focus()}
        }
    }
}
function Reset-ProviderModels {
    Stop-CompanionLookup
    $script:profileModels=@()
    $script:chatCount=0
    $uiCompanionModelChoices.Visibility='Collapsed'
    Set-MemoryField $uiCompanionSearch ''
    $uiCompanionModels.Items.Clear()
    $uiCompanionCatalogHint.Text=if($uiCompanionProtocol.SelectedItem.Tag -eq 'openai'){'填入密钥后自动加载，也可直接填写模型 ID。'}
        else{'可直接填写模型 ID，或点「读取模型」查询此服务。'}
}
$uiSetupCompanion.Add_Click({
    Show-View 'Companions'
    if($script:tab -eq 'Companions'){
        Set-CompanionSection ($script:state -ne 'paused')
        if($script:state -eq 'noKey'){
            Set-CompanionMessage '可以在这里填入 OpenAI 密钥，也可以在上方换成兼容接口。'
            [void]$uiCompanionOpenKey.Focus()
            $uiCompanionOpenKey.BringIntoView()
        }
    }
})
$uiCompanionHub.Add_Click({
    if($script:tab -eq 'Companions'){Show-View 'Home'}else{Show-View 'Companions'}
})
$uiCompanionIdentity.Add_Click({Set-CompanionSection $false})
$uiCompanionApi.Add_Click({Set-CompanionSection $true})
$uiCompanionList.Add_SelectionChanged({
    if($script:profileSync -or !$uiCompanionList.SelectedItem){return}
    $chosen=$uiCompanionList.SelectedItem.Id
    if($chosen -eq $script:profilePanel){return}
    if(Confirm-CompanionDiscard){Open-CompanionEditor $chosen}
    else{Update-CompanionList}
})
$uiCompanionNew.Add_Click({if(Confirm-CompanionDiscard){Open-CompanionEditor ''}})
$uiCompanionCancel.Add_Click({
    if($script:profileNew){Open-CompanionEditor $script:activeId}
    else{Open-CompanionEditor $script:profilePanel $uiCompanionApi.IsChecked}
})
$uiCompanionUse.Add_Click({if(!$script:profileNew){Show-CompanionPanel $script:profilePanel}})
$uiCompanionSave.Add_Click({Save-CompanionEditor})
$uiCompanionFile.Add_Click({Open-AstraDocument '人格设定.md'})
$uiCompanionVoiceFile.Add_Click({Open-AstraDocument '语音人格.md'})
$uiCompanionReloadAvatar.Add_Click({Update-CompanionAvatars ([string]$uiCompanionAvatar.SelectedValue)})
$uiCompanionAvatar.Add_SelectionChanged({Set-CompanionDirty})
$uiCompanionProtocol.Add_SelectionChanged({
    if($script:profileSync -or !$script:profileDraft){return}
    Reset-ProviderModels
    if($uiCompanionProtocol.SelectedItem.Tag -eq 'openai'){
        if(!$uiCompanionModel.Text){$uiCompanionModel.Text='gpt-6.3-astra'}
        Request-CompanionModels $true
    }elseif($uiCompanionModel.Text -eq 'gpt-6.3-astra'){
        $uiCompanionModel.Clear()
    }
    Set-CompanionDirty
})
$uiCompanionEndpoint.Add_TextChanged({
    if($script:profileSync){return}
    Reset-ProviderModels
    if($uiCompanionCustomKey.SecurePassword.Length){
        $uiCompanionCustomKey.Clear()
        Set-CompanionMessage '地址已改变，请重新填写兼容接口密钥。'
    }
    Set-CompanionDirty
})
foreach($field in @($uiCompanionName,$uiCompanionPersona,$uiCompanionVoiceStyle,$uiCompanionModel,$uiCompanionWindow)){
    $field.Add_TextChanged({Set-CompanionDirty})
}
function Update-CatalogCredential($field){
    if($script:profileSync){return}
    Set-CompanionDirty
    $official=$uiCompanionProtocol.SelectedItem.Tag -eq 'openai'
    if($official -ne ($field -in @($uiCompanionOpenKey,$uiCompanionUseEnv,$uiCompanionOpenClear))){return}
    Reset-ProviderModels
    if($official -and $uiCompanionApi.IsChecked){$script:catalogDue=[datetime]::UtcNow.AddMilliseconds(850)}
}
foreach($field in @($uiCompanionCustomKey,$uiCompanionOpenKey)){
    $field.Add_PasswordChanged({param($sender,$e) Update-CatalogCredential $sender})
}
$uiCompanionEnabled.Add_Checked({Set-CompanionDirty})
$uiCompanionEnabled.Add_Unchecked({Set-CompanionDirty})
foreach($field in @($uiCompanionUseEnv,$uiCompanionOpenClear,$uiCompanionCustomClear)){
    $field.Add_Checked({param($sender,$e) Update-CatalogCredential $sender})
    $field.Add_Unchecked({param($sender,$e) Update-CatalogCredential $sender})
}
$uiCompanionSearch.Add_TextChanged({if($uiCompanionModelChoices.Visibility -eq 'Visible'){Update-CompanionModels}})
$uiCompanionAllModels.Add_Click({Update-CompanionModels})
$uiCompanionFetch.Add_Click({Request-CompanionModels})
$uiCompanionPick.Add_Click({
    if($uiCompanionModelChoices.Visibility -eq 'Visible'){$uiCompanionModelChoices.Visibility='Collapsed'}
    else{Show-CompanionModels}
})
$uiCompanionModels.Add_SelectionChanged({
    if($uiCompanionModels.SelectedItem){
        $uiCompanionModel.Text=[string]$uiCompanionModels.SelectedItem
        $uiCompanionModelChoices.Visibility='Collapsed'
    }
})
