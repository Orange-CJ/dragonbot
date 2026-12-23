@echo off
setlocal
chcp 65001 >nul
set "ASTRA_PROJECT_DIR=%~dp0"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -Command "$ErrorActionPreference='Stop';$dir=$env:ASTRA_PROJECT_DIR;$pin=if([IO.File]::Exists((Join-Path $dir '.astra-release.json'))){Join-Path $dir '..\..\shared\node-path.txt'}else{Join-Path $dir 'local\node-path.txt'};$exe=if([IO.File]::Exists($pin)){[IO.File]::ReadAllText($pin).Trim()};if(!$exe -or ![IO.File]::Exists($exe)){$exe=(Get-Command node.exe -CommandType Application).Source};& $exe (Join-Path $dir 'scripts\deploy.mjs') menu;exit $LASTEXITCODE"
set "ASTRA_EXIT=%ERRORLEVEL%"
pause
exit /b %ASTRA_EXIT%
