@echo off
setlocal DisableDelayedExpansion
set "DRAGONBOT_ROOT=%~dp0"
set "DRAGONBOT_MODE=%~1"
set "NODE_OPTIONS="
set "NODE_PATH="
set "OPENAI_API_KEY="
set "ASTRA_QQ_LOCAL="
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -Command "$ErrorActionPreference='Stop';$code=1;try {$dir=$env:DRAGONBOT_ROOT;if([IO.File]::Exists((Join-Path $dir 'app\release.json'))){$dir=Join-Path $dir 'app'};& ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $dir 'scripts\update.ps1'))));$code=$LASTEXITCODE} catch {Write-Host $_.Exception.Message -ForegroundColor Red};if(!$env:DRAGONBOT_MODE){[void](Read-Host 'Press Enter to close')};exit $code" && exit /b 0 || exit /b 1
