# Local-only file chooser. The private pipe carries the selection, not the
# contents. The worker reads and verifies the source again on confirmation.
$script:importPanel=$null
$script:importSerial=0

function Close-FileImport([bool]$force=$false){
    if(!$force -and $script:importPanel.request -and $script:importPanel.action -eq 'apply'){return $false}
    $was=$script:importPanel
    $script:importPanel=$null
    $uiImportShade.Visibility='Collapsed'
    $uiExportFields.Visibility='Collapsed'
    $uiImportChoose.Visibility='Visible'
    $uiImportChoose.Content='重新选择'
    $uiImportChoose.IsEnabled=$true
    $uiImportCancel.IsEnabled=$true
    foreach($field in $uiImportTitle,$uiImportFile,$uiImportSample,$uiImportHint,$uiImportSummary,$uiImportDetail,$uiImportWarning){$field.Text=''}
    Set-MemoryField $uiImportName ''
    $uiImportLanguages.SelectedIndex=0
    if($was){
        if($was.kind -eq 'export'){[void]$uiMemoryExport.Focus()}
        elseif($was.kind -eq 'memory'){[void]$uiMemoryImport.Focus()}
        elseif($script:tab -eq 'Live'){[void]$uiCenterImport.Focus()}
        elseif($script:tab -eq 'Settings'){[void]$uiQQVoiceImport.Focus()}
        else{[void]$uiVoiceImport.Focus()}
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
    $uiImportLanguages.SelectedIndex=if($kind -eq 'voice' -and $script:tab -eq 'Live'){
        if($uiSoundJa.IsChecked){2}else{1}
    }elseif($kind -eq 'voice' -and $script:tab -eq 'Settings'){
        if($uiQQVoiceZh.IsChecked){1}else{2}
    }else{0}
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
    if($pending.kind -eq 'export'){
        $req=@{type='export';kind='memory';request=$pending.request;action=$action;revision=$pending.revision;sections=$pending.sections}
        $uiExportFields.IsEnabled=$false
    }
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
    if($pending.kind -eq 'export'){Receive-MemoryExport $pending $item;return}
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
$uiImportChoose.Add_Click({
    if($script:importPanel.kind -eq 'export'){Open-MemoryExport}else{Open-FileImport $script:importPanel.kind}
})
$uiImportConfirm.Add_Click({
    if($script:importPanel.kind -eq 'export'){Save-MemoryExport}else{Send-FileImport 'apply'}
})
$uiVoiceImport.Add_Click({Open-FileImport 'voice'})
$uiMemoryImport.Add_Click({Open-FileImport 'memory'})

# A counts-only snapshot precedes the Save dialog. The worker never learns
# the destination. Discard the request on any account, process or data change.
function Open-MemoryExport {
    if($script:memoryDirty){Show-Feedback '先保存或还原当前修改，再导出记忆。' $true;return}
    if(!$script:connected -or $script:memoryFlight -or $script:importPanel.request){return}
    $script:importPanel=@{kind='export';id=$script:activeId;worker=$script:worker;revision='';ready=$false}
    $uiImportTitle.Text='导出记忆 · '+(Get-Companion).name
    $uiImportFile.Text='Astra v2  ·  适用于 DragonBot 和 AstraLink'
    $uiImportSummary.Text='正在统计可导出的内容…'
    $uiImportDetail.Text='按所选分类导出全部已保存内容，不受当前搜索和分页影响。'
    $uiImportSample.Visibility='Collapsed'
    $uiImportFields.Visibility='Collapsed'
    $uiExportFields.Visibility='Collapsed'
    $uiImportHint.Text='JSON 文件未加密，可能含有私人对话，请妥善保管。账号、密钥、向量索引和待跟进事项不在导出范围内。'
    $uiImportChoose.Content='重新统计'
    $uiImportConfirm.Content='另存为 JSON'
    $uiImportShade.Visibility='Visible'
    [void]$uiImportCancel.Focus()
    Write-State $script:state
    Send-FileImport 'preview'
}
function Update-ExportSelection {
    $picked=@($uiExportFields.Children|Where-Object {$_.IsEnabled -and $_.IsChecked})
    $uiImportConfirm.IsEnabled=$script:importPanel.ready -and !$script:importPanel.request -and $picked.Count -gt 0
}
function Get-ExportFile {
    $picker=New-Object Microsoft.Win32.SaveFileDialog
    $picker.Title='导出记忆 · 明文 JSON'
    $picker.Filter='Astra v2 (*.json)|*.json'
    $picker.DefaultExt='.json'
    $picker.OverwritePrompt=$true
    $picker.FileName='DragonBot-记忆-'+(Get-Date -Format 'yyyyMMdd-HHmmss')+'.json'
    if($picker.ShowDialog($window) -eq $true){return $picker.FileName}
}
function Save-MemoryExport {
    $pending=$script:importPanel
    if(!$pending.ready -or $pending.request -or $pending.kind -ne 'export'){return}
    $pending.sections=@($uiExportFields.Children|Where-Object {$_.IsEnabled -and $_.IsChecked}|ForEach-Object {$_.Tag})
    if(!$pending.sections.Count){return}
    try{
        $file=Get-ExportFile
        if(!$file -or $script:importPanel -ne $pending){return}
        if($file -notmatch '^[A-Za-z]:\\[^:]+\.json$'){throw 'Invalid file'}
        $pending.file=$file
        $pending.existed=[IO.File]::Exists($file)
    }catch{$uiImportWarning.Text='请选择本机上的 .json 文件。';return}
    Send-FileImport 'apply'
}
function Write-ExportFile($pending,[string]$payload){
    $bytes=[Convert]::FromBase64String($payload)
    $temp=$null
    try{
        if(!$bytes.Length -or $bytes.Length -gt 4194304){throw 'Size'}
        $file=$pending.file
        $candidate=Join-Path ([IO.Path]::GetDirectoryName($file)) ([IO.Path]::GetRandomFileName())
        $stream=[IO.File]::Open($candidate,'CreateNew','Write','None')
        $temp=$candidate
        try{$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)}finally{$stream.Dispose()}
        if($pending.existed){
            # Windows PowerShell otherwise coerces $null into an empty backup path.
            [IO.File]::Replace($temp,$file,[NullString]::Value)
        }else{[IO.File]::Move($temp,$file)}
        $temp=$null
    }finally{
        [Array]::Clear($bytes,0,$bytes.Length)
        if($temp){[IO.File]::Delete($temp)}
    }
}
function Receive-MemoryExport($pending,$item){
    $uiExportFields.IsEnabled=$true
    if($item.result -eq 'preview' -and $item.revision){
        $c=$item.counts
        $uiExportNotes.Content="长期记忆  ·  $($c.notes) 条"
        $uiExportTurns.Content="近期对话  ·  $($c.turns) 轮"
        foreach($box in $uiExportFields.Children){
            $box.IsEnabled=$c.($box.Tag) -gt 0
            $box.IsChecked=$box.IsEnabled -and $box.Tag -eq 'notes'
        }
        $uiExportFields.Visibility='Visible'
        $pending.revision=$item.revision
        $pending.ready=$uiExportFields.Children.IsEnabled -contains $true
        $uiImportSummary.Text=if($pending.ready){'选择要带走的内容'}else{'暂无可导出的内容'}
        if($c.skipped){$uiImportWarning.Text="已跳过 $($c.skipped) 项可能含链接、敏感信息或格式异常的内容。"}
    }elseif($item.result -eq 'ok' -and $pending.action -eq 'apply' -and $pending.file){
        try{
            Write-ExportFile $pending $item.payload
            [void](Close-FileImport)
            Show-Feedback '已保存明文 JSON，请妥善保管。'
            return
        }catch{$uiImportWarning.Text='保存失败，请换一个文件名或目录再试。'}
    }else{
        $pending.ready=$item.result -eq 'tooLarge'
        $uiImportWarning.Text=switch($item.result){
            'conflict' {'记忆有更新，请重新统计后再导出。'}
            'tooLarge' {'每份文件最多 4 MB，每类最多 4096 条。请分开选择分类。'}
            default {'未能导出，请检查连接后重新统计。'}
        }
    }
    Update-ExportSelection
}
foreach($option in $uiExportFields.Children){$option.Add_Click({Update-ExportSelection})}
$uiMemoryExport.Add_Click({Open-MemoryExport})
