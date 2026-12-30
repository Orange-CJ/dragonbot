import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {projectRoot} from '../../src/paths.mjs';

test('WPF 导入优先选已安装的 INT4，切换 Breeze 版本保留风格、逐字稿和流式选项',
  {skip:process.platform!=='win32'},()=>{
    const result=spawnSync('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-STA','-Command',
      "[Console]::OutputEncoding=[Text.Encoding]::UTF8; & ([scriptblock]::Create([IO.File]::ReadAllText((Resolve-Path 'tests/support/tts-panel.ps1').Path)))"],{cwd:projectRoot,windowsHide:true,timeout:30000,encoding:'utf8'});
    assert.equal(result.status,0,result.stdout+result.stderr);
    assert.match(result.stdout,/tts-ui-ok/);
  });
