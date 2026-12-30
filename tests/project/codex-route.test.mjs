import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {codexHost,sshCodex,CodexSession} from '../../src/subscription/codex.mjs';

test('new sessions read the selected host and reject broken remote settings',async t=>{
  const root=mkdtempSync(join(tmpdir(),'dragonbot-route-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const set=(name,value)=>writeFileSync(join(root,'codex-'+name+'.txt'),value);
  assert.equal(codexHost(root),'');
  set('route','remote');
  const client=new CodexSession({root,find:()=>assert.fail('unexpected local fallback')});
  await assert.rejects(client.start(),{subscription:'connection'});
  set('ssh','example; id');
  assert.throws(()=>codexHost(root),{subscription:'connection'});
  set('ssh','192.0.2.1\r\n');
  assert.equal(codexHost(root),'192.0.2.1');
  set('route','local');
  assert.equal(codexHost(root),'');
  set('route','');
  assert.throws(()=>codexHost(root),{subscription:'connection'});
});
test('SSH is noninteractive, checks known hosts and keeps Codex companion restrictions',()=>{
  const env={USERPROFILE:'home',SystemRoot:'windows'};
  const {args,cwd}=sshCodex('user@codex-host',env);
  assert.equal(args.at(-2),'user@codex-host');
  assert.ok(!args.at(-1).includes('user@codex-host'));
  assert.match(cwd,/^\/tmp\/dragonbot-[a-f0-9-]+\/empty$/);
  assert.ok(args.at(-1).includes('cd '+cwd));
  assert.notEqual(sshCodex('codex-host',env).cwd,cwd);
  for(const flag of ['BatchMode=yes','StrictHostKeyChecking=yes','ClearAllForwardings=yes','-T','-a'])
    assert.ok(args.includes(flag));
  for(const flag of ['--stdio','shell_tool=false','sandbox_mode="read-only"','approval_policy="never"'])
    assert.ok(args.at(-1).includes(flag));
  assert.throws(()=>sshCodex('-oProxyCommand=invalid',env));
  for(const host of ['host -v','host;id','user@-v','host/path','user@host@other','$(id)','host\nnext'])
    assert.throws(()=>sshCodex(host,env),{subscription:'connection'});
});
