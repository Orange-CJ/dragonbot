# The worker owns the Live key and the short-lived audio cache. The editor
# only sees labels, local selection tokens and this companion's settings.
$script:nativeChoices=@()
$script:nativeSaved=$null
$script:nativeSync=$false
$script:nativeRequest=$null
$script:nativePlaying=''
$script:nativeLastMode=''
$script:nativeLastChoice=''
$script:nativeTrialHint=''
$script:nativeChanged=$false
$script:nativeExample=@{
    zh='你好呀，今天过得怎么样？想听你讲讲。'
    ja='おかえり。今日はどんな一日だった？ゆっくり聞かせてね。'
    en='Hey, welcome back. How was your day? Tell me all about it.'
}
function Get-NativeName([string]$key){
    foreach($choice in $script:nativeChoices){if($choice.Tag -ceq $key){return $choice.Name}}
    return '未选择'
}
function Get-NativeDraft {
    $timing=if($uiNativeHigh.IsChecked){'high'}elseif($uiNativeLow.IsChecked){'low'}else{'medium'}
    return [ordered]@{gain=[int]$uiNativeGain.Value;eagerness=$timing;pace=[int]$uiNativePace.Value
        pitch=[int]$uiNativePitch.Value;tone=[string]$uiNativeTone.SelectedValue;style=$uiNativeStyle.Text.Trim()}
}
function Set-NativeDraft($preset){
    $old=$script:nativeSync
    $script:nativeSync=$true
    try{
        $uiNativeGain.Value=[int]$preset.gain
        $uiNativePitch.Value=[int]$preset.pitch
        $uiNativePace.Value=[int]$preset.pace
        $uiNativeTone.SelectedValue=$preset.tone
        $uiNativeHigh.IsChecked=$preset.eagerness -ceq 'high'
        $uiNativeMedium.IsChecked=$preset.eagerness -ceq 'medium'
        $uiNativeLow.IsChecked=$preset.eagerness -ceq 'low'
        $uiNativeStyle.Text=[string]$preset.style
    }finally{$script:nativeSync=$old}
    Update-NativeValues
}
function Update-NativeValues {
    if($script:nativeSync){return}
    $prefs=Get-NativeDraft
    $uiNativeGainValue.Text=$prefs.gain.ToString('+0;-0;0')+' dB'
    $uiNativePaceValue.Text=@('舒缓','稍慢','自然','稍快','轻快')[$prefs.pace+2]
    $uiNativePitchValue.Text=@('低沉','稍低','自然','稍高','明亮')[$prefs.pitch+2]
    $uiNativeStyleHint.Visibility=if($prefs.style){'Collapsed'}else{'Visible'}
    $script:nativeChanged=$false
    if($script:nativeSaved){
        foreach($key in $prefs.Keys){
            $saved=$script:nativeSaved.$key
            if($key -eq 'style'){$saved=([string]$saved).Trim()}
            if(([string]$prefs[$key]).Replace("`r",'') -cne ([string]$saved).Replace("`r",'')){$script:nativeChanged=$true;break}
        }
    }
    $uiNativeApplied.Text=if($script:nativeChanged){'参数待应用。可先试听，再决定是否保存。'}else{'选声线即保存。语气、语速和声调由提示词引导。'}
    $uiNativeApplied.Foreground=if($script:nativeChanged){'#7354B8'}else{'#686B83'}
    Update-NativeControls
}
function Sync-NativePicker {
    if($script:nativeSync){return}
    $script:nativeSync=$true
    try{
        $q=$uiNativeSearch.Text.Trim()
        $items=$script:nativeChoices
        if($q){$items=@($items | Where-Object {($_.Content+' '+$_.Tag).IndexOf($q,[StringComparison]::OrdinalIgnoreCase) -ge 0})}
        $choice=Get-EditorValue 'voiceChoice'
        if($choice -cne $script:nativeLastChoice){
            $script:nativeLastChoice=$choice
            $script:nativeLastMode=''
            $script:nativeTrialHint=''
            if($uiNativeRemove.Tag -and $uiNativeRemove.Tag -cne $choice){Close-NativeDesign}
        }
        Set-CenterChoices $uiNativePicker $items $choice
        $uiNativePickerHint.Visibility=if($uiNativePicker.SelectedIndex -lt 0){'Visible'}else{'Collapsed'}
        $uiNativePickerHint.Text=if(!$q){'连接后选择声线'}elseif(!$items.Count){'没有匹配项，当前音色不变'}else{'展开选择，或按回车选用 '+$items[0].Name}
        $uiNativeCount.Text=if($q){"找到 $($items.Count) 条"}elseif($items.Count){"共 $($items.Count) 条"}else{'连接后载入'}
        $uiNativeSearchHint.Visibility=if($uiNativeSearch.Text){'Collapsed'}else{'Visible'}
        $uiNativeSearchClear.Visibility=if($uiNativeSearch.Text){'Visible'}else{'Collapsed'}
        $uiNativeDetails.Visibility=if($choice -cmatch '^v[a-f0-9]{16}$'){'Visible'}else{'Collapsed'}
    }finally{$script:nativeSync=$false}
}
function Set-NativeMenu($menu){
    $script:nativeChoices=@(foreach($v in $menu.choices){
        if($v.key -cmatch '^[a-z][a-z0-9_]{0,30}$' -and $v.name -and $v.group){
            [pscustomobject]@{Tag=[string]$v.key;Name=[string]$v.name;Content=([string]$v.name+'   ·   '+$v.group)}
        }
    })
    $load=!$script:nativeChanged -or $script:nativeRequest.action -eq 'save' -or !$script:nativeSaved
    $script:nativeSaved=$menu.tuning
    if($load){Set-NativeDraft $menu.tuning}
    Sync-NativePicker
}
function Clear-NativeEditor {
    $script:nativeRequest=$null
    $script:nativeSaved=$null
    $script:nativeChoices=@()
    $script:nativeChanged=$false
    $script:nativeSync=$true
    try{
        $uiNativePicker.Items.Clear()
        $uiNativeSearch.Text=''
        $uiNativeLine.Text=$script:nativeExample.zh
        $uiNativeStyle.Text=''
        $uiNativeDesignPanel.Visibility='Collapsed'
        $uiNativeRemove.Tag=$null
        $uiNativeDetails.Visibility='Collapsed'
        $uiNativeName.Text='';$uiNativePrompt.Text='';$uiNativeScriptHint.Text='';$uiNativeId.Text=''
        $uiNativeCount.Text='连接后载入'
        $script:nativeTrialHint=''
        $script:nativePlaying=''
        $script:nativeLastChoice='';$script:nativeLastMode=''
    }finally{$script:nativeSync=$false}
}
function Update-NativeTrial {
    $ours=$script:sampleKind -eq 'voiceChoice'
    $playing=$ours -and $script:trialStream
    $loading=$ours -and $script:audition
    $active=$playing -or $loading
    $vc=$script:sampleLanguage -eq 'vc'
    $normal='M2 1 L12 7 L2 13 Z'
    $stop='M2 1 H14 V13 H2 Z'
    $label=if($loading){'取消试听'}else{'停止播放'}
    $uiPreviewGlyph.Data=if($active -and !$vc){$stop}else{$normal}
    $uiPreviewText.Text=if($active -and !$vc){$label}else{'试听原生'}
    $uiNativeConvertGlyph.Data=if($active -and $vc){$stop}else{$normal}
    $uiNativeConvertText.Text=if($active -and $vc){$label}else{'试听变声'}
    $info=if($loading){$script:audition.message}
        elseif($playing){$script:nativePlaying}
        elseif($script:callPhase -in @('opening','ready','connecting','active')){'结束通话或取消邀请后可试听。'}
        elseif($script:stats.callAvailable -eq $false){'请先在「伙伴管理」中设置 OpenAI 密钥。'}
        elseif(!$uiNativeLine.Text.Trim()){'先输入一句试听台词。'}
        elseif($script:nativeTrialHint){$script:nativeTrialHint}
        else{'点击才生成，Live 按时长计费。可复用原声。'}
    $uiNativeTrialInfo.Text=$info
    $uiNativeFresh.Visibility=if(!$active -and $script:nativeLastMode){'Visible'}else{'Collapsed'}
    $uiNativeFresh.IsEnabled=if($script:nativeLastMode -eq 'vc'){$uiNativeConvert.IsEnabled}else{$uiVoiceSample.IsEnabled}
    if($uiCenterVoice.Tag -eq 'voiceChoice'){
        $uiCenterListenText.Text=Get-SampleLabel
        $uiCenterGlyph.Data=if($active){$stop}else{$normal}
        $uiCenterTrialInfo.Text=$info
    }
}
function Update-NativeControls {
    $online=$script:connected -and $script:hasReport -and $script:nativeSaved -and !$script:subscriptionCall -and !$script:localAsrCall
    $saving=$script:pendingUpdate -or $script:nativeRequest
    $free=$online -and !$saving -and $script:state -notin $script:working
    $busy=$script:callPhase -in @('opening','ready','connecting','active')
    $allow=$free -and !$busy -and $script:stats.callAvailable -and $uiNativeLine.Text.Trim()
    $held=($script:sampleKind -eq 'voiceChoice' -and ($script:audition -or $script:trialStream))
    $uiNativePicker.IsEnabled=$free
    $uiNativeControls.IsEnabled=$online -and !$script:nativeRequest
    $uiNativeSearch.IsEnabled=$online
    $uiNativeDesignOpen.IsEnabled=$free
    $uiNativeDetails.IsEnabled=$free
    $uiNativeDesignPanel.IsEnabled=$free
    $uiNativeDesignSubmit.IsEnabled=!$busy -and ($uiNativeExisting.IsChecked -or $script:stats.callAvailable)
    $uiNativeSave.IsEnabled=$free -and $script:nativeChanged
    $uiVoiceSample.IsEnabled=$allow -or ($held -and $script:sampleLanguage -eq 'native')
    $uiNativeConvert.IsEnabled=($allow -and $script:stats.rvcReady) -or ($held -and $script:sampleLanguage -eq 'vc')
    $uiVoiceSample.ToolTip='点击生成一段 GPT-Live 原声。新片段按时长计费，不开麦克风。'
    $uiNativeConvert.ToolTip=if($script:stats.rvcReady){
        "原声经当前 RVC 模型转换 · 音高 $($script:stats.rvcPitch) 半音 · 索引 $($script:stats.rvcIndexRate)%"
    }else{'请先在「调节变声」中选择可用模型。'}
    if($uiCenterVoice.Tag -eq 'voiceChoice'){
        $uiCenterListen.IsEnabled=if($uiSoundVc.IsChecked){$uiNativeConvert.IsEnabled}else{$uiVoiceSample.IsEnabled}
    }
    Update-NativeTrial
}
function Stop-NativeIfPlaying {
    if($script:nativeSync){return}
    $script:nativeTrialHint=''
    $script:nativeLastMode=''
    if($script:sampleKind -eq 'voiceChoice' -and ($script:audition -or $script:trialStream)){Stop-VoiceSample}
}
function Set-NativeChoice([string]$key){
    if(!$key -or $script:nativeSync -or !$uiNativePicker.IsEnabled){return}
    Stop-VoiceSample
    $script:nativeTrialHint=''
    Close-NativeDesign
    if($uiNativeSearch.Text){$uiNativeSearch.Text=''}
    Send-Preference 'voiceChoice' $key
    Sync-NativePicker
}
function Write-NativeLine($record){
    $script:worker.StandardInput.WriteLine((ConvertTo-BridgeLine $record))
    $script:worker.StandardInput.Flush()
}
function Send-NativeEdit($req){
    if(!$script:connected -or !$script:worker -or $script:nativeRequest -or $script:pendingUpdate){return}
    Stop-VoiceSample
    $script:auditionSerial++
    $req.type='nativeVoice';$req.request=$script:auditionSerial
    $script:nativeRequest=@{action=$req.action;request=$req.request;id=$script:activeId;worker=$script:worker;until=[datetime]::UtcNow.AddSeconds(85)}
    Update-NativeControls
    Write-State $script:state
    try{
        Write-NativeLine $req
        if($req.action -eq 'create'){Show-Feedback '正在创建项目声线，请稍候…'}
    }catch{
        $script:nativeRequest=$null
        Update-NativeControls
        Show-Feedback '无法连接到当前伙伴。' $true
    }
}
function Watch-NativeRequest {
    if($script:nativeRequest -and [datetime]::UtcNow -gt $script:nativeRequest.until){
        $script:nativeRequest=$null
        Write-State $script:state
        Update-NativeControls
        Show-Feedback '操作超时。创建声线时请先检查项目中的记录，再决定是否重试。' $true
    }
}

function Get-NativeProblem([string]$code){
    switch($code){
        'noKey'      {'请先为当前伙伴配置 OpenAI 密钥。'}
        'invalid'    {'请检查文本、参数和长度，避免粘贴密钥或敏感信息。'}
        'offline'    {'伙伴尚未连接。'}
        'changed'    {'声音设置已变化，请重新选择后试听。'}
        'rvcMissing' {'请先在「调节变声」中选好可用的 RVC 模型。'}
        'conversion' {'本机变声失败，原声已暂存。请检查模型和显存。'}
        'busy'       {'伙伴正在忙，请稍后重试。'}
        'storage'    {'本机保存失败，请检查存储空间。'}
        'silent'     {'Live 未返回清晰的声音，请试试更短的台词。'}
        'cancelled'  {'试听已取消。'}
        'auth'       {'OpenAI 密钥无效，请检查伙伴设置。'}
        'denied'     {'OpenAI 拒绝了请求，请检查模型和声线权限。'}
        'voice'      {'当前项目无法使用这条声线，请检查声线 ID 或更换音色。'}
        'limit'      {'请检查 OpenAI 余额、项目额度和请求频率。'}
        'network'    {'连接 OpenAI 失败，请检查「偏好设置 → 网络代理」。'}
        'timeout'    {'OpenAI 请求超时，请检查网络代理或稍后再试。'}
        'design'     {'创建失败，请检查描述、示例台词和项目声线数量。'}
        'duplicate'  {'名称或声线 ID 已存在，或当前伙伴已保存 100 条声线。'}
        default      {'操作失败，请检查连接和配置。'}
    }
}
function Start-NativeTrial([string]$mode,[bool]$fresh=$false){
    if($mode -notin @('native','vc') -or $script:tab -notin @('Live','LiveOptions')){return}
    $same=$script:sampleKind -eq 'voiceChoice' -and $mode -eq $script:sampleLanguage
    if($script:sample -or $script:audition){
        Stop-VoiceSample
        if($same){return}
    }
    $button=if($mode -eq 'vc'){$uiNativeConvert}else{$uiVoiceSample}
    if(!$button.IsEnabled -or !$script:connected -or !$script:worker -or !$script:stats.voiceChoice -or
        $script:pendingUpdate -or $script:nativeRequest -or $script:callPhase -in @('opening','ready','connecting','active')){return}
    $script:sampleKind='voiceChoice'
    $script:sampleLanguage=$mode
    $script:sampleChoice=$script:stats.voiceChoice
    $script:nativeTrialHint=''
    $script:auditionSerial++
    $req=@{type='nativeVoice';request=$script:auditionSerial;action='preview';mode=$mode
        choice=$script:sampleChoice;tuning=(Get-NativeDraft);text=$uiNativeLine.Text.Trim();confirmed=$false}
    if($fresh){$req.fresh=$true}
    if($mode -eq 'vc'){
        $req.rvc=@{rvcModel=$script:stats.rvcModel;rvcIndex=$script:stats.rvcIndex
            rvcIndexRate=[int]$script:stats.rvcIndexRate;rvcPitch=[int]$script:stats.rvcPitch}
    }
    $script:audition=@{native=$true;request=$req.request;id=$script:activeId;worker=$script:worker;tab=$script:tab
        until=[datetime]::UtcNow.AddSeconds(105);payload=$req;message='正在检查本次试听…'}
    Update-NativeTrial
    Write-State $script:state
    try{Write-NativeLine $req}catch{Stop-VoiceSample;Show-Feedback '试听未能启动，请检查连接。' $true}
}
function Receive-NativeProgress($item){
    $job=$script:audition
    if(!$job.native -or $job.request -ne $item.request -or $job.worker -ne $script:worker -or $job.id -cne $script:activeId){return}
    $job.message=switch($item.stage){
        'connecting' {'正在连接 GPT-Live…'}
        'speaking'   {'正在生成原声…'}
        'converting' {'正在本机变声，首次加载可能稍慢…'}
        default      {'正在准备试听…'}
    }
    Update-NativeTrial
}
function Confirm-NativeGeneration($req){
    $name=Get-NativeName $req.choice
    $label=if($req.mode -eq 'vc'){'将使用本机模型变声。'}else{''}
    $message="用 $name 生成一段新试听？$label`n`n「$($req.text)」`n`n将试听台词和声音设置发送给 OpenAI。GPT-Live 按时长计费，最多生成约 12 秒。不开麦克风，不发送聊天记录。`n`n相同设置和台词可在本次连接中复用，命中缓存时不再计费。"
    return [Windows.MessageBox]::Show($window,$message,'生成试听','YesNo','Question','No') -eq 'Yes'
}
function Receive-NativeTrial($item,$job){
    if($script:tab -ne $job.tab -or !$script:connected -or $script:callPhase -in @('opening','ready','connecting','active')){
        Stop-VoiceSample
        return
    }
    if($item.result -eq 'confirm' -and !$job.payload.confirmed){
        $approved=Confirm-NativeGeneration $job.payload
        # The WPF dispatcher can receive cancellation, a call or a profile
        # switch while the confirmation dialog is on screen.
        if($job -ne $script:audition){return}
        if(!$approved -or $script:tab -ne $job.tab -or !$script:connected -or $job.worker -ne $script:worker -or
            $job.id -cne $script:activeId -or $script:callPhase -in @('opening','ready','connecting','active')){
            Stop-VoiceSample
            return
        }
        $job.payload.confirmed=$true
        $job.until=[datetime]::UtcNow.AddSeconds(105)
        try{Write-NativeLine $job.payload}catch{Stop-VoiceSample;Show-Feedback '无法连接到当前伙伴。' $true}
        return
    }
    if($item.result -ne 'ok'){
        $why=Get-NativeProblem $item.result
        $script:nativeTrialHint=$why
        Stop-VoiceSample
        Show-Feedback $why ($item.result -ne 'cancelled')
        return
    }
    $name=if($job.payload.mode -eq 'vc'){'变声'}else{'原声'}
    $script:nativePlaying=if($item.cached){"正在播放$name · 复用原声，未调用 Live"}else{"正在播放$name · 已生成新原声"}
    $script:nativeLastMode=$job.payload.mode
    $script:nativeTrialHint='原声已暂存。重播不再计费。'
    Receive-Audition $item
}

function Sync-NativeDesign {
    $link=$uiNativeExisting.IsChecked
    $manage=$null -ne $uiNativeRemove.Tag
    $uiNativePromptBox.Visibility=if($link){'Collapsed'}else{'Visible'}
    $uiNativeIdBox.Visibility=if($link){'Visible'}else{'Collapsed'}
    $uiNativeRemove.Visibility=if($manage){'Visible'}else{'Collapsed'}
    $uiNativeName.IsReadOnly=$manage -and $link
    $uiNativeId.IsReadOnly=$manage
    $uiNativeDesignSubmit.Visibility=if($manage -and $link){'Collapsed'}else{'Visible'}
    $uiNativeDesignSubmit.Content=if($link){'添加并选用'}else{'创建并选用'}
    $uiNativeDesignNote.Text=if($manage -and $link){'可复制 ID。移除只影响当前伙伴，OpenAI 项目中仍保留声线。'}
        elseif($link){'仅保存到当前伙伴。请使用同一 OpenAI 项目的 ID，首次试听时验证。'}
        elseif($manage){'修改名称和描述后可创建一条新声线，原声线保留。'}
        else{'创建时将名称、描述与示例发送给 OpenAI，保存为项目声线。不会自动试听。'}
    Update-NativeControls
}
function Show-NativeDesign($record){
    $uiNativeRemove.Tag=$record.key
    $uiNativeName.Text=[string]$record.name
    $uiNativePrompt.Text=[string]$record.prompt
    $uiNativeScriptHint.Text=[string]$record.script
    $uiNativeId.Text=[string]$record.id
    $uiNativeExisting.IsChecked=[bool]$record.id
    $uiNativeNew.IsChecked=!$record.id
    $uiNativeDesignPanel.Visibility='Visible'
    Sync-NativeDesign
    if($script:tab -eq 'LiveOptions' -and $uiViewport.ActualHeight -gt 0){Show-CallSection $uiNativeDesignPanel}
}
function Close-NativeDesign {
    $opened=$uiNativeDesignPanel.Visibility -eq 'Visible'
    $uiNativeDesignPanel.Visibility='Collapsed'
    $uiNativeRemove.Tag=$null
    $uiNativeName.Text='';$uiNativePrompt.Text='';$uiNativeScriptHint.Text='';$uiNativeId.Text=''
    if($opened -and $script:tab -eq 'LiveOptions' -and $uiViewport.ActualHeight -gt 0){Show-CallSection $uiNativeSettings}
}
function Receive-NativeResult($item){
    $job=$script:audition
    if($job.native -and $job.request -eq $item.request -and $job.worker -eq $script:worker -and $job.id -ceq $script:activeId){
        Receive-NativeTrial $item $job
        return
    }
    $op=$script:nativeRequest
    if(!$op -or $op.request -ne $item.request -or $op.worker -ne $script:worker -or $op.id -cne $script:activeId){return}
    $script:nativeRequest=$null
    Write-State $script:state
    Update-LiveButtons
    if($item.result -ne 'ok'){
        $why=Get-NativeProblem $item.result
        if($item.recovery){
            Show-NativeDesign @{name=$uiNativeName.Text;id=$item.recovery}
            $uiNativeDesignNote.Text='项目声线已创建，本机保存失败。请复制 ID，稍后重新添加。'
        }elseif($op.action -eq 'create' -and $item.result -in 'network','timeout'){
            $why+=' 请先检查项目中的记录，避免重复创建。'
        }
        Show-Feedback $why $true
        return
    }
    if($op.action -eq 'detail'){Show-NativeDesign $item.record;return}
    if($op.action -eq 'save'){Show-Feedback '原声参数已应用，下次通话生效。';return}
    Close-NativeDesign
    $uiNativeSearch.Text=''
    $script:nativeTrialHint=''
    Sync-NativePicker
    $message=switch($op.action){
        'create' {'项目声线已创建并选用。'}
        'link'   {'已选用此声线，可点击试听验证。'}
        'remove' {'已从当前伙伴移除，项目中的声线仍保留。'}
    }
    Show-Feedback $message
}
$uiNativePicker.Add_SelectionChanged({
    param($sender,$e)
    if(!$script:nativeSync -and $sender.SelectedItem){Set-NativeChoice $sender.SelectedItem.Tag}
})
$uiNativeSearch.Add_TextChanged({Sync-NativePicker})
$uiNativeSearchClear.Add_Click({$uiNativeSearch.Text=''})
$uiNativeSearch.Add_KeyDown({
    param($sender,$e)
    if($e.Key -eq 'Return' -and $uiNativePicker.Items.Count){
        $e.Handled=$true
        Set-NativeChoice $uiNativePicker.Items[0].Tag
    }
})
function Update-NativeDraft {
    if($script:nativeSync){return}
    Stop-NativeIfPlaying
    Update-NativeValues
}
foreach($dial in @($uiNativeGain,$uiNativePitch,$uiNativePace)){$dial.Add_ValueChanged({Update-NativeDraft})}
foreach($opt in $uiNativeTiming.Children){$opt.Add_Click({Update-NativeDraft})}
$uiNativeTone.Add_SelectionChanged({Update-NativeDraft})
$uiNativeStyle.Add_TextChanged({Update-NativeDraft})
$uiNativeReset.Add_Click({
    Stop-NativeIfPlaying
    Set-NativeDraft @{gain=0;eagerness='medium';pace=0;pitch=0;tone='auto';style=''}
})
$uiNativeSave.Add_Click({Send-NativeEdit @{action='save';tuning=(Get-NativeDraft)}})
foreach($language in @($uiNativeZh,$uiNativeJa,$uiNativeEn)){
    $language.Add_Click({param($sender,$e)
        $uiNativeLine.Text=$script:nativeExample[$sender.Name.Substring(6).ToLowerInvariant()]
    })
}
$uiNativeLine.Add_TextChanged({
    if(!$script:nativeSync){Stop-NativeIfPlaying;Update-NativeControls}
})
$uiVoiceSample.Add_Click({Start-NativeTrial 'native'})
$uiNativeConvert.Add_Click({Start-NativeTrial 'vc'})
$uiNativeFresh.Add_Click({Start-NativeTrial $script:nativeLastMode $true})
$uiNativeRvcLink.Add_Click({Show-CallSection $uiRvcSection})
$uiNativeDesignOpen.Add_Click({Show-NativeDesign $null})
$uiNativeDetails.Add_Click({Send-NativeEdit @{action='detail';choice=$script:stats.voiceChoice}})
$uiNativeNew.Add_Click({Sync-NativeDesign})
$uiNativeExisting.Add_Click({Sync-NativeDesign})
$uiNativeDesignClose.Add_Click({Close-NativeDesign})
$uiNativeDesignSubmit.Add_Click({
    $req=@{name=$uiNativeName.Text.Trim();confirmed=$true}
    if(!$req.name){Show-Feedback '请为声线取个名字。' $true;return}
    if($uiNativeExisting.IsChecked){
        $req.action='link';$req.voiceId=$uiNativeId.Text.Trim()
        if($req.voiceId -cnotmatch '^voice[_-][a-zA-Z0-9_-]{8,160}$'){Show-Feedback '请填写完整的 OpenAI 声线 ID。' $true;return}
    }else{
        $req.action='create';$req.prompt=$uiNativePrompt.Text.Trim();$req.script=$uiNativeScriptHint.Text.Trim()
        if(!$req.prompt){Show-Feedback '请描述想要的声音。' $true;return}
        $owner=$script:worker
        if([Windows.MessageBox]::Show($window,"将声线名称、描述和示例台词发给 OpenAI 并创建「$($req.name)」？声线保存在项目中，占用一条名额。不会自动生成试听。",'创建项目声线','YesNo','Question','No') -ne 'Yes' -or $owner -ne $script:worker){return}
    }
    Send-NativeEdit $req
})
$uiNativeRemove.Add_Click({
    $chosen=$uiNativeRemove.Tag
    $owner=$script:worker
    if(!$chosen -or [Windows.MessageBox]::Show($window,'从当前伙伴移除这条声线？已选中的声线会切回 Marin。项目中的声线仍保留，可通过 ID 重新添加。','移除声线','YesNo','Question','No') -ne 'Yes' -or $owner -ne $script:worker){return}
    Send-NativeEdit @{action='remove';choice=$chosen}
})
