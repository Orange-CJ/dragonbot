@echo off
setlocal
set "ASTRA_QQ_DIR=%~dp0desktop"
start "" /min "%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -STA -WindowStyle Hidden -Command "try { & ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $env:ASTRA_QQ_DIR 'panel.ps1')))) } catch {Add-Type -AssemblyName PresentationFramework; [void][Windows.MessageBox]::Show('Could not open Astra QQ. Please keep the launcher beside the desktop folder.','Astra QQ')}"
