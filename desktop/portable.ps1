# Entry point of the Windows ZIP only. The regular checkout uses panel.ps1 directly.
$ErrorActionPreference='Stop'
Add-Type -AssemblyName PresentationFramework
try{
    if(![Environment]::Is64BitProcess){throw '请在 Windows x64 上运行绿色版。'}
    $appDir=[IO.Path]::GetDirectoryName($env:ASTRA_QQ_DIR)
    $baseDir=[IO.Path]::GetDirectoryName($appDir)
    $receipt=Join-Path $appDir 'runtime\portable.json'
    if(![IO.File]::Exists($receipt)){throw '缺少绿色版清单。请完整解压 ZIP 后再启动。'}
    $build=[IO.File]::ReadAllText($receipt)|ConvertFrom-Json
    if($build.format -ne 1 -or $build.edition -notin 'full','lite' -or !$build.required){
        throw '绿色版清单不完整，请检查下载的文件。'
    }
    # Never resolve an old developer path after a move. Check sizes, not all
    # 20+ GB of weights, on the ordinary launch path.
    foreach($part in $build.required.PSObject.Properties){
        if($part.Name -notmatch '^app/[^:]+$' -or $part.Name.Contains('..')){throw '组件路径无效。'}
        $file=[IO.FileInfo]::new([IO.Path]::Combine($baseDir,$part.Name))
        if(!$file.Exists -or $file.Length -ne [long]$part.Value){
            throw ('未完整解压或文件已改变。请把原包解压到较短的新目录，保留原来的「用户数据」。'+[Environment]::NewLine+$part.Name)
        }
    }
    $dataDir=Join-Path $baseDir '用户数据'
    try{
        $folder=[IO.Directory]::CreateDirectory($dataDir)
        if($folder.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'link'}
        $probe=[IO.Path]::Combine($dataDir,[IO.Path]::GetRandomFileName())
        $stream=[IO.FileStream]::new($probe,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None,1,[IO.FileOptions]::DeleteOnClose)
        $stream.Dispose()
    }catch{throw '无法写入「用户数据」。请把 DragonBot 整个文件夹放到自己可写的磁盘目录。'}
    $env:Path=(Join-Path $appDir 'runtime')+';'+(Join-Path $appDir 'local\bin')+';'+$env:Path
    Set-Location -LiteralPath $appDir
    & ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $env:ASTRA_QQ_DIR 'panel.ps1'))))
}catch{
    [void][Windows.MessageBox]::Show($_.Exception.Message,'DragonBot · 启动失败','OK','Error')
    exit 1
}
