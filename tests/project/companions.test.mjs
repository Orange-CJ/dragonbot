import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import * as modules from 'node:module';
import {safeEnv} from '../../scripts/releases/build.mjs';
import {projectRoot} from '../../src/paths.mjs';

test('Windows launches two simultaneous isolated bots, routes replies and survives rebinding or restarting only one',
  {skip:process.platform!=='win32'||!modules.registerHooks},t=>{
    const root=mkdtempSync(join(tmpdir(),'qq-workers-'));
    t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:4}));
    const run=spawnSync('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-STA','-Command',
      "& ([ScriptBlock]::Create([IO.File]::ReadAllText((Resolve-Path -LiteralPath 'tests/support/offline-panel.ps1').Path)))"],{
        env:{...safeEnv(),LOCALAPPDATA:root,TEST_NODE:process.execPath},
        cwd:projectRoot,timeout:65000,windowsHide:true,encoding:'utf8'
      });
    assert.equal(run.status,0,run.stderr);
    assert.equal(readFileSync(join(root,'first.reply'),'utf8'),'主账号回信');
    assert.equal(readFileSync(join(root,'second.reply'),'utf8'),'小满回信');
    const sealed=readFileSync(join(root,'AstraQQ','companions.dpapi'));
    assert.doesNotMatch(sealed.toString(),/primary|alternate|fixture:latest|小满/);
});
