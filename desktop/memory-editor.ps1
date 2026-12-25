# Only the visible desktop tab owns the current page. The worker keeps the
# decrypted account and performs every validated, single-entry change.
$script:memorySerial=0
$script:memoryFlight=$null
$script:memorySection='notes'
$script:memoryData=$null
$script:memoryRow=$null
$script:memoryFilter=''
$script:memorySync=$false
$script:memoryDirty=$false

function Set-MemoryField($box,[string]$text){
    # Do not let Undo recover a different exchange or an earlier account.
    $box.IsUndoEnabled=$false
    $box.Text=$text
    $box.IsUndoEnabled=$true
    $box.CaretIndex=0
    $box.ScrollToHome()
}
function Clear-MemoryView {
    $script:memorySync=$true
    try{
        $script:memoryFlight=$null
        $script:memoryData=$null
        $script:memoryRow=$null
        $script:memoryFilter=''
        $script:memoryDirty=$false
        $uiMemoryList.Items.Clear()
        foreach($field in @($uiMemoryQuery,$uiMemoryText,$uiMemoryReply)){Set-MemoryField $field ''}
        $uiMemoryPinned.IsChecked=$false
        $uiMemoryCount.Text=''
        $uiMemoryPage.Text=''
        $uiMemoryTitle.Text=''
        $uiMemoryHint.Text=''
        $uiMemoryDetail.Visibility='Collapsed'
        $uiMemoryEmpty.Visibility='Visible'
        $uiMemoryEmptyTitle.Text='正在读取本机记忆…'
        $uiMemoryEmptyText.Text=''
        $uiMemoryView.IsEnabled=$true
    }finally{$script:memorySync=$false}
}
function Confirm-MemoryDiscard {
    if(!$script:connected){return $true}
    if($script:memoryFlight -and $script:memoryFlight.action -ne 'list'){
        Show-Feedback '正在保存，请稍等一下。'
        return $false
    }
    if(!$script:memoryDirty){return $true}
    return [Windows.MessageBox]::Show($window,'这条内容有未保存的修改。要放弃修改吗？','Astra · 记忆','YesNo','Question','No') -eq 'Yes'
}
function Set-MemoryTabs {
    $uiMemoryNotes.IsChecked=$script:memorySection -eq 'notes'
    $uiMemoryTurns.IsChecked=$script:memorySection -eq 'turns'
    $uiMemorySummaries.IsChecked=$script:memorySection -eq 'summaries'
    $uiMemoryAdd.Visibility=if($uiMemoryNotes.IsChecked){'Visible'}else{'Collapsed'}
}
function Get-MemoryTitle($row){
    switch($script:memorySection){
        'notes' {
            if(!$row.id){return '新增长期记忆'}
            return ('记忆 #{0}' -f $row.id)
        }
        'turns' {return ('第 {0} 轮' -f $row.id)}
        'summaries' {
            switch($row.id){
                'digest' {return '早期对话摘要'}
                'callSummary' {return '上次通话摘要'}
                'previous' {return '上次主动消息'}
            }
        }
    }
}
function Get-MemoryDraft([string]$text){
    return $text.Replace([string][char]13+[char]10,[string][char]10).Replace([char]13,[char]10)
}
function Update-MemoryDraft {
    $row=$script:memoryRow
    if($script:memorySync -or !$row){return}
    $turn=$script:memorySection -eq 'turns'
    $note=$script:memorySection -eq 'notes'
    $text=Get-MemoryDraft $uiMemoryText.Text
    $reply=Get-MemoryDraft $uiMemoryReply.Text
    $original=if($turn){$row.user}else{$row.text}
    $dirty=$text -cne (Get-MemoryDraft $original) -or ($turn -and $reply -cne (Get-MemoryDraft $row.assistant)) -or ($note -and $uiMemoryPinned.IsChecked -ne [bool]$row.pinned)
    if($dirty -ne $script:memoryDirty){
        $script:memoryDirty=$dirty
        Write-State $script:state
    }
    $limit=if($note){80}elseif($turn){6400}elseif($row.id -eq 'callSummary'){720}elseif($row.id -eq 'previous'){2000}else{3500}
    $length=if($turn -or $row.id -eq 'previous'){$text.Length}else{[regex]::Replace($text,'[\uD800-\uDBFF][\uDC00-\uDFFF]','a').Length}
    $uiMemoryLength.Text="$length / $limit"
    $uiMemoryReplyLength.Text="$($reply.Length) / 9200"
    $problem=$length -gt $limit -or ($turn -and $reply.Length -gt 9200)
    $uiMemoryLength.Foreground=if($length -gt $limit){'#BD4359'}else{'#74758B'}
    $uiMemoryReplyLength.Foreground=if($reply.Length -gt 9200){'#BD4359'}else{'#74758B'}
    $uiMemorySave.IsEnabled=$dirty -and !$problem -and $text.Trim().Length -gt 0 -and (!$turn -or $reply.Trim().Length -gt 0)
    $uiMemoryUndo.IsEnabled=$dirty -or !$row.id
    $uiMemoryHint.Foreground=if($problem){'#A73E34'}else{'#686B83'}
    $uiMemoryHint.Text=if($problem){'内容超过长度上限，请缩短后再保存。'}
        elseif($note){'固定后不会自动改写这条记忆。请避开隐私和密钥。'}
        elseif($turn){'只修改本机上下文，QQ 里的原消息和其他记忆会保留。'}
        elseif($row.id -eq 'previous'){'用于接续她上次主动发来的话。修改后不会重发消息。'}
        else{'修改只影响这份摘要，其他记忆和对话会保留。'}
}
function Show-MemoryRow($row){
    $script:memorySync=$true
    try{
        $script:memoryRow=$row
        $turn=$script:memorySection -eq 'turns'
        $note=$script:memorySection -eq 'notes'
        $uiMemoryDetail.Visibility=if($row){'Visible'}else{'Collapsed'}
        $uiMemoryEmpty.Visibility=if($row){'Collapsed'}else{'Visible'}
        $uiMemoryPinned.Visibility=if($note){'Visible'}else{'Collapsed'}
        $uiMemoryPinned.IsChecked=$note -and $row.pinned
        $uiMemoryReplyBox.Visibility=if($turn){'Visible'}else{'Collapsed'}
        $uiMemoryReplyLabel.Visibility=$uiMemoryReplyBox.Visibility
        $uiMemoryDelete.Visibility=if($row.id){'Visible'}else{'Collapsed'}
        $uiMemoryUndo.Content=if($row.id){'还原'}else{'取消'}
        $uiMemoryTitle.Text=Get-MemoryTitle $row
        $uiMemoryCaption.Text=if($note){'记忆内容'}elseif($turn){'我'}
            elseif($row.id -eq 'digest'){"已整理 $($row.turns) 轮对话"}
            elseif($row.at){[DateTimeOffset]::FromUnixTimeMilliseconds([long]$row.at).LocalDateTime.ToString('yyyy-MM-dd  HH:mm')}
            else{'内容'}
        $value=if($turn){$row.user}else{$row.text}
        Set-MemoryField $uiMemoryText $value
        Set-MemoryField $uiMemoryReply $row.assistant
    }finally{$script:memorySync=$false}
    if($row){Update-MemoryDraft}
    else{
        $script:memoryDirty=$false
        $uiMemoryEmptyTitle.Text=if($script:memoryFilter){'没找到相关内容'}else{'这里还没有记录'}
        $uiMemoryEmptyText.Text=if($script:memoryFilter){'试试别的关键词，或点「刷新」查看全部。'}
            elseif($note){'可以先加一条希望她记住的事。'}
            elseif($turn){'这里会显示保留下来的 QQ 对话和通话文字。'}
            else{'较早的对话整理成摘要后，或者有通话回忆时，会出现在这里。'}
    }
}
function Select-MemoryRow([int]$index){
    $script:memorySync=$true
    try{$uiMemoryList.SelectedIndex=$index}finally{$script:memorySync=$false}
    $row=if($index -ge 0){$script:memoryData.items[$index]}
    if($index -ge 0){$uiMemoryList.ScrollIntoView($uiMemoryList.SelectedItem)}
    Show-MemoryRow $row
}
function Show-MemoryPage($data){
    $script:memoryData=$data
    $script:memorySync=$true
    $index=-1
    try{
        $uiMemoryList.Items.Clear()
        foreach($row in $data.items){
            if(!$row){continue}
            $title=Get-MemoryTitle $row
            if($row.pinned){$title+='  ·  固定'}
            if($row.id -eq 'callSummary'){$title+="  ·  $($row.turns) 轮"}
            $preview=if($row.user){$row.user}else{$row.text}
            if($row.user -and $script:memoryFilter -and $preview.IndexOf($script:memoryFilter,[StringComparison]::OrdinalIgnoreCase) -lt 0){
                $preview=$row.assistant
                $title+='  ·  '+$uiMemoryReplyLabelText.Text
            }
            $preview=($preview -replace '\s+',' ').Trim()
            $i=$uiMemoryList.Items.Add([pscustomobject]@{Title=$title;Preview=$preview})
            if($i -eq 0 -or $row.id -eq $data.selected){$index=$i}
        }
    }finally{$script:memorySync=$false}
    $unit=if($script:memorySection -eq 'turns'){'轮'}else{'条'}
    $uiMemoryCount.Text=if($script:memoryFilter){"找到 $($data.filtered) $unit  ·  共 $($data.total) $unit"}
        elseif($script:memorySection -eq 'summaries'){"上下文补充  ·  $($data.total) 条"}
        else{"共 $($data.total) $unit  ·  最新在前"}
    $uiMemoryPage.Text="$($data.page) / $($data.pages)"
    $uiMemoryBack.IsEnabled=$data.page -gt 1
    $uiMemoryNext.IsEnabled=$data.page -lt $data.pages
    $uiMemoryAdd.IsEnabled=$true
    Select-MemoryRow $index
}

function Show-MemoryError([string]$reason){
    $message=switch($reason){
        'offline' {'当前未连接，暂时不能读取或保存记忆。'}
        'busy' {'Astra 正在处理消息，稍后再点保存即可。'}
        'review' {'正在整理通话回忆，等整理完再保存吧。'}
        'calling' {'正在通话，挂断后再保存吧。'}
        'conflict' {'列表已变化。请先复制你的修改，再刷新并重新编辑。'}
        'duplicate' {'已有相同的记忆，可以直接编辑那条。'}
        'invalid' {if($script:memorySection -eq 'notes'){'请填写 2–80 字，避开网址、密钥和敏感信息。'}else{'请检查内容和长度，避开密钥、临时链接和要求不保存的对话。'}}
        'storage' {'本机保存失败，原内容仍然保留。请检查磁盘后重试。'}
        'timeout' {'未收到确认。请先复制你的修改，再刷新确认结果。'}
        default {'记忆暂时无法加载，请刷新后再试。'}
    }
    if($script:memoryRow){
        $uiMemoryHint.Foreground='#A73E34'
        $uiMemoryHint.Text=$message
    }else{
        $uiMemoryEmptyTitle.Text='暂时无法读取'
        $uiMemoryEmptyText.Text=$message
    }
}
function Receive-MemoryResult($item){
    $pending=$script:memoryFlight
    if(!$pending -or $script:tab -ne 'Memory' -or $pending.request -ne $item.request){return}
    $script:memoryFlight=$null
    $uiMemoryView.IsEnabled=$true
    try{
        if($item.result -ne 'ok' -or $item.section -ne $script:memorySection){
            Show-MemoryError $item.result
            return
        }
        $script:memoryFilter=$pending.query
        Set-MemoryField $uiMemoryQuery $pending.query
        Show-MemoryPage $item
        if($pending.action -ne 'list'){
            if($pending.action -eq 'delete'){Show-Feedback '已从本机删除这一条。'}
            elseif($pending.query -and !$item.selected){Show-Feedback '修改已保存。这条内容不再匹配当前搜索。'}
            else{Show-Feedback '修改已在本机加密保存。'}
        }
    }catch{
        Show-MemoryError 'error'
    }finally{Write-State $script:state}
}
function Send-MemoryRequest([string]$action,[int]$page,[string]$query){
    if($script:tab -ne 'Memory' -or $script:memoryFlight){return}
    if(!$script:connected -or !$script:worker -or $script:worker.HasExited){Show-MemoryError 'offline';return}
    $script:memorySerial++
    $req=@{type='memory';request=$script:memorySerial;section=$script:memorySection;action=$action;page=$page;query=$query.Trim()}
    if($action -ne 'list'){
        if(!$script:memoryData -or !$script:memoryRow){return}
        $req.revision=$script:memoryData.revision
        $req.id=[string]$script:memoryRow.id
        if($action -ne 'delete'){
            $text=Get-MemoryDraft $uiMemoryText.Text
            if($req.section -eq 'turns'){
                $req.user=$text
                $req.assistant=Get-MemoryDraft $uiMemoryReply.Text
            }else{
                $req.text=$text
                if($req.section -eq 'notes'){$req.pinned=[bool]$uiMemoryPinned.IsChecked}
            }
        }
    }
    $script:memoryFlight=@{request=$req.request;action=$action;query=$req.query;until=[datetime]::UtcNow.AddSeconds(15)}
    $uiMemoryView.IsEnabled=$false
    Write-State $script:state
    try{
        # Console encodings vary across Windows installations. Send ASCII JSON
        # escapes for every non-ASCII UTF-16 unit, including surrogate pairs.
        $line=[regex]::Replace(($req|ConvertTo-Json -Compress),'[^\x00-\x7F]',{param($m) '\u{0:x4}' -f [int][char]$m.Value})
        $script:worker.StandardInput.WriteLine($line)
        $script:worker.StandardInput.Flush()
    }catch{Receive-MemoryResult @{request=$req.request;result='offline'}}
}
function Open-MemorySection([string]$section){
    if(!(Confirm-MemoryDiscard)){Set-MemoryTabs;return}
    Clear-MemoryView
    $script:memorySection=$section
    Set-MemoryTabs
    $uiMemoryAdd.IsEnabled=$false
    $uiMemoryBack.IsEnabled=$false
    $uiMemoryNext.IsEnabled=$false
    Send-MemoryRequest 'list' 1 ''
}
function Search-Memory {
    if(Confirm-MemoryDiscard){Send-MemoryRequest 'list' 1 $uiMemoryQuery.Text}
}
function Save-MemoryRow {
    if(!$uiMemorySave.IsEnabled -or !$script:memoryRow){return}
    if(!$script:memoryRow.id){Send-MemoryRequest 'add' 1 ''}
    else{Send-MemoryRequest 'save' $script:memoryData.page $script:memoryFilter}
}
function Confirm-MemoryDelete {
    $title=Get-MemoryTitle $script:memoryRow
    $affected=if($script:memorySection -eq 'turns'){'这轮双方原话都会从本机上下文移除。'}else{'其他记忆和对话不会改变。'}
    return [Windows.MessageBox]::Show($window,"确定要删除「$title」吗？$affected",'Astra · 记忆','YesNo','Question','No') -eq 'Yes'
}
$uiMemoryNotes.Add_Click({if($script:memorySection -ne 'notes'){Open-MemorySection 'notes'}})
$uiMemoryTurns.Add_Click({if($script:memorySection -ne 'turns'){Open-MemorySection 'turns'}})
$uiMemorySummaries.Add_Click({if($script:memorySection -ne 'summaries'){Open-MemorySection 'summaries'}})
$uiMemoryQuery.Add_TextChanged({$uiMemoryPrompt.Visibility=if($uiMemoryQuery.Text){'Collapsed'}else{'Visible'}})
$uiMemoryQuery.Add_KeyDown({param($sender,$evt)
    if($evt.Key -eq 'Return'){$evt.Handled=$true;Search-Memory}
})
$uiMemoryFind.Add_Click({Search-Memory})
$uiMemoryRefresh.Add_Click({Open-MemorySection $script:memorySection})
$uiMemoryList.Add_SelectionChanged({
    if($script:memorySync -or $script:memoryFlight){return}
    $index=$uiMemoryList.SelectedIndex
    if($index -lt 0){return}
    if(!(Confirm-MemoryDiscard)){
        $script:memorySync=$true
        try{$uiMemoryList.SelectedIndex=[array]::IndexOf([array]$script:memoryData.items,$script:memoryRow)}
        finally{$script:memorySync=$false}
        return
    }
    Show-MemoryRow $script:memoryData.items[$index]
})
$uiMemoryBack.Add_Click({if(Confirm-MemoryDiscard){Send-MemoryRequest 'list' ($script:memoryData.page-1) $script:memoryFilter}})
$uiMemoryNext.Add_Click({if(Confirm-MemoryDiscard){Send-MemoryRequest 'list' ($script:memoryData.page+1) $script:memoryFilter}})
$uiMemoryAdd.Add_Click({
    if(!(Confirm-MemoryDiscard)){return}
    $uiMemoryList.SelectedIndex=-1
    Show-MemoryRow ([pscustomobject]@{id='';text='';pinned=$true})
    [void]$uiMemoryText.Focus()
})
$uiMemoryText.Add_TextChanged({Update-MemoryDraft})
$uiMemoryReply.Add_TextChanged({Update-MemoryDraft})
$uiMemoryPinned.Add_Checked({Update-MemoryDraft})
$uiMemoryPinned.Add_Unchecked({Update-MemoryDraft})
$uiMemoryUndo.Add_Click({
    if($script:memoryRow.id){Show-MemoryRow $script:memoryRow}
    else{Show-MemoryPage $script:memoryData;Write-State $script:state}
})
$uiMemorySave.Add_Click({Save-MemoryRow})
$uiMemoryDelete.Add_Click({
    if($script:memoryRow.id -and (Confirm-MemoryDelete)){
        Send-MemoryRequest 'delete' $script:memoryData.page $script:memoryFilter
    }
})
