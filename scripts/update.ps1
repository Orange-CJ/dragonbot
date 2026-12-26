# Loaded in memory so the updater can also replace this file.
$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath($env:DRAGONBOT_ROOT)
Set-Location -LiteralPath $root
$mode=$env:DRAGONBOT_MODE
if($mode -notin @($null,'','--check','--yes')){throw '请双击更新脚本，或指定 --check 仅检查、--yes 确认安装。'}
$portable=[IO.File]::Exists((Join-Path $root 'app\release.json'))
$app=if($portable){Join-Path $root 'app'}else{$root}
if($portable){
    $node=Join-Path $app 'runtime\node.exe'
    if(![IO.File]::Exists($node)){throw '运行环境不完整，请重新完整解压 Windows 发行包。'}
}else{
    $pin=Join-Path $root 'local\node-path.txt'
    $pinned=if([IO.File]::Exists($pin)){[IO.File]::ReadAllText($pin).Trim()}
    $installed=Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    $node=$null
    foreach($file in @($pinned,$installed.Source)){
        if($file -and [IO.File]::Exists($file) -and [Diagnostics.FileVersionInfo]::GetVersionInfo($file).FileMajorPart -ge 22){
            $node=$file
            break
        }
    }
    if(!$node){throw '请先双击「安装环境.cmd」安装 Node.js 22 或更新版本。'}
}
if(![IO.File]::Exists((Join-Path $app 'node_modules\fflate\package.json'))){
    if($portable){throw '更新组件不完整，请重新完整解压 Windows 发行包。'}
    throw '请先双击「安装环境.cmd」完成基础环境安装。'
}
$env:PATH=[IO.Path]::GetDirectoryName($node)+';'+$env:PATH
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$mutex=$null
$locked=$false
$temp=$null
try{
    if($mode -ne '--check'){
        # Use the panel's existing single-instance mutex. Never interrupt a
        # call or kill a background worker to make room for an update.
        $mutex=[Threading.Mutex]::new($false,'Local\AstraQQ_Private_v1')
        while(!$locked){
            try{$locked=$mutex.WaitOne(0)}catch [Threading.AbandonedMutexException]{$locked=$true}
            if($locked){break}
            $message='DragonBot 仍在运行。请在托盘菜单选择「停止并退出」，或等待另一个更新完成。'
            if($mode){throw $message}
            Write-Host $message -ForegroundColor Yellow
            if((Read-Host '按回车重新检查，输入 N 取消') -match '^n'){return}
        }
        $env:DRAGONBOT_UPDATE_LOCK='held'
        if($portable){
            # A running node.exe is locked on Windows. Only the temporary
            # executable runs while the package files are being changed.
            $temp=Join-Path ([IO.Path]::GetTempPath()) ('DragonBot-'+[guid]::NewGuid().ToString('N'))
            [void][IO.Directory]::CreateDirectory($temp)
            $copy=Join-Path $temp 'node.exe'
            [IO.File]::Copy($node,$copy)
            $node=$copy
        }
    }
    $options=@()
    if($mode){$options+= $mode}
    & $node (Join-Path $app 'scripts\update.mjs') @options
}finally{
    if($temp){
        if([IO.File]::Exists((Join-Path $temp 'node.exe'))){[IO.File]::Delete((Join-Path $temp 'node.exe'))}
        [IO.Directory]::Delete($temp)
    }
    if($locked){$mutex.ReleaseMutex()}
    if($mutex){$mutex.Dispose()}
}
