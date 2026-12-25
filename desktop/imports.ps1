# Local-only file chooser. The private pipe carries the selection, not the
# contents. The worker reads and verifies the source again on confirmation.
$script:importPanel=$null
$script:importSerial=0

function Close-FileImport([bool]$force=$false){
    if(!$force -and $script:importPanel.request -and $script:importPanel.action -eq 'apply'){return $false}
    $was=$script:importPanel
    $script:importPanel=$null
    $uiImportShade.Visibility='Collapsed'
    foreach($field in $uiImportTitle,$uiImportFile,$uiImportSample,$uiImportHint,$uiImportSummary,$uiImportDetail,$uiImportWarning){$field.Text=''}
    Set-MemoryField $uiImportName ''
    $uiImportLanguages.SelectedIndex=0
    if($was){
        if($was.kind -eq 'memory'){[void]$uiMemoryImport.Focus()}else{[void]$uiVoiceImport.Focus()}
        Write-State $script:state
    }
    return $true
}
function Get-ImportFile([string]$kind){
    $picker=New-Object Microsoft.Win32.OpenFileDialog
    $picker.Multiselect=$false
    $picker.CheckFileExists=$true
    if($kind -eq 'memory'){
        $picker.Title='导入记忆 · Astra v2 或每行一条的文本'
        $picker.Filter='记忆文件 (*.json, *.txt, *.md)|*.json;*.txt;*.md|Astra v2 (*.json)|*.json|纯文本 (*.txt, *.md)|*.txt;*.md'
    }else{
        $picker.Title='导入声线 · 选择有权使用的 WAV 参考音'
        $picker.Filter='WAV 参考音 (*.wav)|*.wav'
    }
    if($picker.ShowDialog($window) -eq $true){return $picker.FileName}
}
function Open-FileImport([string]$kind){
    if($script:importPanel.request -or $script:memoryFlight -or !$script:connected -or $script:pendingUpdate){return}
    if($kind -eq 'memory' -and !(Confirm-MemoryDiscard)){return}
    $target=$script:activeId
    $worker=$script:worker
    try{$file=Get-ImportFile $kind}catch{Show-Feedback '无法打开文件选择窗口。' $true;return}
    if(!$file -or !$script:connected -or $target -ne $script:activeId -or $worker -ne $script:worker){return}
    Stop-VoiceSample
    $entry=Get-Companion
    $script:importPanel=@{kind=$kind;file=$file;id=$target;worker=$worker;revision='';ready=$false}
    $uiImportTitle.Text=$(if($kind -eq 'memory'){'导入记忆'}else{'导入声线'})+' · '+$entry.name
    $uiImportFile.Text=[IO.Path]::GetFileName($file)
    $uiImportSummary.Text='正在检查文件…'
    $uiImportSample.Text=''
    $uiImportSample.Visibility='Collapsed'
    $uiImportDetail.Text=''
    $uiImportWarning.Text=''
    $uiImportFields.Visibility='Collapsed'
    $uiImportHint.Text=if($kind -eq 'memory'){'预览不会写入记忆。'}else{'仅在本机读取 WAV 文件。'}
    $uiImportLanguages.SelectedIndex=0
    $uiImportShade.Visibility='Visible'
    $uiImportConfirm.Content=if($kind -eq 'memory'){'确认合并'}else{'加入声线库'}
    [void]$uiImportCancel.Focus()
    Write-State $script:state
    Send-FileImport 'preview'
}
function Send-FileImport([string]$action){
    $pending=$script:importPanel
    if(!$pending -or $pending.request -or ($action -eq 'apply' -and !$pending.ready)){return}
    if(!$script:connected -or $pending.id -ne $script:activeId -or $pending.worker -ne $script:worker){
        [void](Close-FileImport $true)
        Show-Feedback '连接已变化，请重新选择文件。' $true
        return
    }
    $script:importSerial++
    $pending.request=$script:importSerial
    $pending.action=$action
    $pending.until=[datetime]::UtcNow.AddSeconds(25)
    $uiImportConfirm.IsEnabled=$false
    $uiImportChoose.IsEnabled=$false
    $uiImportCancel.IsEnabled=$action -ne 'apply'
    $uiImportFields.IsEnabled=$false
    $uiImportWarning.Text=''
    $req=@{type='import';kind=$pending.kind;request=$pending.request;action=$action;file=$pending.file;revision=$pending.revision}
    if($pending.kind -eq 'voice' -and $action -eq 'apply'){
        $req.name=$uiImportName.Text.Trim()
        $req.language=$uiImportLanguages.SelectedItem.Tag
    }
    try{
        $line=ConvertTo-BridgeLine $req
        if($line.Length -gt 8192){throw 'long path'}
        $pending.worker.StandardInput.WriteLine($line)
        $pending.worker.StandardInput.Flush()
    }catch{Receive-FileImport @{request=$pending.request;result='file'}}
}
function Receive-FileImport($item){
    $pending=$script:importPanel
    if(!$pending -or !$pending.request -or $item.request -ne $pending.request -or
        $pending.id -ne $script:activeId -or $pending.worker -ne $script:worker){return}
    $pending.request=0
    $voice=$pending.kind -eq 'voice'
    $uiImportChoose.IsEnabled=$true
    $uiImportCancel.IsEnabled=$true
    $uiImportFields.IsEnabled=$true
    $counts=$item.counts
    if($item.result -eq 'ok'){
        [void](Close-FileImport)
        if($voice){
            Show-Feedback "已添加「$($item.name)」，选中声线后即可试听。"
        }else{
            $script:memoryDirty=$false
            $section=if($counts.notes){'notes'}elseif($counts.turns){'turns'}else{'summaries'}
            Open-MemorySection $section
            Show-Feedback "已合并 $($counts.notes) 条记忆、$($counts.turns) 轮对话和 $($counts.summaries) 份摘要。"
        }
        return
    }
    if($item.result -in @('preview','unchanged')){
        if($voice){
            $duration=[Math]::Round($item.info.seconds,1)
            $channels=if($item.info.channels -eq 1){'单声道'}else{'双声道'}
            $uiImportSummary.Text="WAV  ·  $duration 秒  ·  $channels"
            $uiImportDetail.Text="$($item.info.rate) Hz  ·  $($item.info.bits) 位"
            $name=[IO.Path]::GetFileNameWithoutExtension($pending.file)
            $name=($name -replace '[^\p{L}\p{N} _·.\-()（）]','').Trim()
            $name=$name -replace '^[^\p{L}\p{N}]+',''
            Set-MemoryField $uiImportName ($name.Substring(0,[Math]::Min(40,$name.Length)).TrimEnd('.',' '))
            $uiImportFields.Visibility='Visible'
            $uiImportHint.Text='请只导入你有权使用的声音。参考音会复制到这位伙伴的本机声线库，当前声线保持不变。'
            [void]$uiImportName.Focus()
            $uiImportName.SelectAll()
        }else{
            $uiImportSummary.Text="新增 $($counts.notes) 条记忆、$($counts.turns) 轮对话和 $($counts.summaries) 份摘要"
            $uiImportDetail.Text="其中 $($counts.pinned) 条固定  ·  去重 $($counts.duplicates) 条  ·  跳过 $($counts.skipped) 条  ·  保留原摘要 $($counts.kept) 份"
            $uiImportSample.Text=[string]$item.sample
            if($item.sample){$uiImportSample.Visibility='Visible'}
            $uiImportHint.Text='只合并新内容。导入的对话排在本机对话之前，过长或敏感的内容会跳过。确认后会参与这位伙伴的聊天。'
        }
        $pending.revision=$item.revision
        $pending.ready=$item.result -eq 'preview'
        if(!$pending.ready){$uiImportWarning.Text='没有可新增的内容。'}
    }else{
        $uiImportWarning.Text=switch($item.result){
            'busy' {'正在回复消息，请稍后再试。'}
            'review' {'通话回忆还在整理中，请稍后再试。'}
            'calling' {'请在通话结束后合并记忆。'}
            'offline' {'请在伙伴上线并完成绑定后重试。'}
            'conflict' {'文件或本地内容有变化，请重新选择并预览。'}
            'secret' {'内容疑似含有密钥或登录信息，请移除后重试。'}
            'format' {'请用 UTF-8 编码，JSON 须为 Astra v2 格式，TXT 或 Markdown 每行写一条记忆。'}
            'tooLarge' {if($voice){'WAV 不能超过 32 MB。'}else{'记忆文件不能超过 4 MB。'}}
            'storage' {'记忆没有写入，请检查本机存储。'}
            'library' {'声线库索引异常，已停止写入。'}
            'wav' {'请选择 1–60 秒、8–96 kHz 的单声道或双声道 WAV，支持 PCM 或 32 位浮点。'}
            'duplicate' {"声线库里已经有这段声音了，名字是「$($item.name)」。"}
            'name' {'请用字母、汉字或数字开头，名称不超过 40 个字。'}
            'sameName' {'声线名称已存在，请换一个名字。'}
            'full' {'当前伙伴的声线库已达到 64 条。'}
            'timeout' {'暂时没收到确认，请刷新后核对结果。'}
            default {'无法读取或保存文件。请选择本机文件，并检查文件权限。'}
        }
        if(!$pending.ready){
            $uiImportSummary.Text='没有导入'
            $uiImportDetail.Text='可以重新选择一个文件。'
        }
        if($item.result -notin @('busy','name','sameName','review','calling')){$pending.ready=$false}
    }
    $uiImportConfirm.IsEnabled=$pending.ready
}
$uiImportCancel.Add_Click({[void](Close-FileImport)})
$uiImportChoose.Add_Click({Open-FileImport $script:importPanel.kind})
$uiImportConfirm.Add_Click({Send-FileImport 'apply'})
$uiVoiceImport.Add_Click({Open-FileImport 'voice'})
$uiMemoryImport.Add_Click({Open-FileImport 'memory'})
