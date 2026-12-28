import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {projectRoot} from '../../src/paths.mjs';
import {installCompanion,parseCompanion,profileDir} from '../../src/companion.mjs';
import {createDialogue} from '../../src/chat/dialogue.mjs';
import {introduction,persona} from '../../src/chat/persona.mjs';
import {voicePersona} from '../../src/calls/voice-settings.mjs';
import {phoneAnswer} from '../../src/chat/model.mjs';
import {configureProvider,forCall} from '../../src/chat/provider.mjs';

const sheet=name=>readFileSync(join(projectRoot,'prompts',name+'.md'),'utf8').trim();
const personality=sheet('大肥鱼'),voiceStyle=sheet('大肥鱼语音');

// Import only function definitions. Never run the panel, register its events,
// look up the current user's credentials or launch a bridge.
const harness=String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$repo=$env:TEST_REPO
$localRoot=Join-Path $env:LOCALAPPDATA 'local'
$utf8=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=$utf8
foreach($file in 'panel.ps1','companions.ps1'){
    $source=[IO.File]::ReadAllText((Join-Path $repo ('desktop\'+$file)))
    $ast=[ScriptBlock]::Create($source).Ast
    foreach($fn in $ast.FindAll({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst]},$false)){
        if($file -eq 'companions.ps1' -or $fn.Name -in 'Read-Login','Save-Login'){
            . ([ScriptBlock]::Create($fn.Extent.Text))
        }
    }
}
function Get-OpenAIKeyFor {return ''}
function Get-DeepSeekKeyFor {return ''}
function Get-LocalDeepSeekKey {return ''}
function Set-ActiveCompanion($id){$script:activeId=$id}
function Check-PresetChoice($expected){
    # In-memory placeholders only. No UI assembly, event handler or window.
    $uiCompanionList=@{Items=[Collections.ArrayList]::new()}
    $uiCompanionWhale=@{}
    $uiCompanionCount=@{}
    $script:slots=@{}
    Update-CompanionList
    if($uiCompanionWhale.Visibility -ne $expected){throw ('preset choice should be '+$expected)}
}
function Use-Fixture($folder){
    $script:dir=Join-Path $env:LOCALAPPDATA $folder
    [void][IO.Directory]::CreateDirectory($dir)
    $script:bookFile=Join-Path $dir 'companions.dpapi'
    $script:bookFault=$false
    $script:book=@()
}
`;

function runDesktop(t,checks){
  const root=mkdtempSync(join(tmpdir(),'whale-preset-'));
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}));
  const {SystemRoot}=process.env;
  const run=spawnSync('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-Command',harness+checks],{
    cwd:root,env:{SystemRoot,windir:SystemRoot,TEMP:root,TMP:root,LOCALAPPDATA:root,APPDATA:root,TEST_REPO:projectRoot},
    encoding:'utf8',windowsHide:true,timeout:20000
  });
  assert.equal(run.status,0,run.error?.message||run.stderr);
  return {root,stdout:run.stdout};
}

const desktop=String.raw`
Use-Fixture 'fresh'
Read-CompanionBook
if($script:bookFault -or $script:book.Count -ne 2 -or $script:book[0].id -cne 'astra'){throw 'first launch'}
if(![IO.File]::Exists($script:bookFile)){throw 'defaults were not persisted'}
$whale=$script:book[1]
if($whale.openaiKey -or $whale.deepseekKey -or $whale.customKey){throw 'preset credentials'}
if((New-WhaleCompanionRecord).id -ceq $whale.id){throw 'reused profile id'}
if((Get-CompanionLoginPath $whale.id) -cne (Join-Path $dir ('companions\'+$whale.id+'\qq.dpapi'))){throw 'shared QQ login'}
if([IO.File]::Exists((Get-CompanionLoginPath $whale.id))){throw 'unexpected binding'}
Select-InitialCompanion
if($script:activeId -cne 'astra'){throw 'no-key default'}
Check-PresetChoice 'Collapsed'
ConvertTo-BridgeLine (Get-CompanionPublicSettings $whale)

Read-CompanionBook
if($script:book.Count -ne 2 -or $script:book[1].id -cne $whale.id){throw 'unstable first launch'}
$edited=$script:book[1]
$edited.name='小蓝'
$edited.personality='自定义'
$edited.voiceStyle='轻声'
$edited.avatar='off'
$edited.enabled=$false
Save-CompanionBook $script:book
Read-CompanionBook
$loaded=Get-Companion $whale.id
if($script:book.Count -ne 2 -or $loaded.name -cne '小蓝' -or $loaded.personality -cne '自定义' -or
   $loaded.voiceStyle -cne '轻声' -or $loaded.avatar -cne 'off' -or $loaded.enabled){throw 'edited profile overwritten'}

foreach($marker in 'qq.dpapi','memory-key.dpapi','companions','book'){
    Use-Fixture ('legacy-'+$marker)
    $path=Join-Path $dir $marker
    if($marker -eq 'companions'){[void][IO.Directory]::CreateDirectory($path)}
    elseif($marker -eq 'book'){Save-CompanionBook @(New-CompanionRecord 'astra' 'Astra')}
    else{[IO.File]::WriteAllText($path,'fixture')}
    Read-CompanionBook
    if($script:bookFault -or $script:book.Count -ne 1 -or $script:book[0].id -cne 'astra'){throw ('legacy '+$marker)}
    Check-PresetChoice 'Visible'
}
Save-CompanionBook ($script:book + (New-WhaleCompanionRecord))
Read-CompanionBook
if($script:book.Count -ne 2 -or $script:book[1].name -cne '大肥鱼'){throw 'manual addition'}
Check-PresetChoice 'Collapsed'
Use-Fixture 'damaged'
[IO.File]::WriteAllText($script:bookFile,'damaged')
Read-CompanionBook
if(!$script:bookFault -or [IO.File]::ReadAllText($script:bookFile) -cne 'damaged'){throw 'unreadable book overwritten'}
Check-PresetChoice 'Collapsed'
`;

test('Windows seeds the whale once and preserves edited, legacy and unreadable profiles',
  {skip:process.platform!=='win32'},t=>{
    const {root,stdout}=runDesktop(t,desktop);
    const raw=JSON.parse(stdout);
    for(const key of ['openaiKey','customKey','deepseekKey','login','greeting','preset'])assert(!Object.hasOwn(raw,key));
    const p=parseCompanion(raw);
    assert.match(p.id,/^[a-f0-9]{32}$/);
    assert.equal(profileDir(root,p.id),join(root,'companions',p.id));
    assert.equal(p.name,'大肥鱼');
    assert.equal(p.personality,personality);
    assert.equal(p.voiceStyle,voiceStyle);
    assert.equal(p.avatar,'whale');
    assert.equal(p.localAsr,true);
    assert.deepEqual([p.chatSource,p.callSource,p.auxSource],Array(3).fill('deepseek'));
    assert.deepEqual([p.model,p.voiceModel,p.auxModel],Array(3).fill('deepseek-flash'));
  });

test('desktop greetings stay private, persist independently and fall back after clearing or upgrading',
  {skip:process.platform!=='win32'},t=>{
    runDesktop(t,String.raw`
Use-Fixture 'greetings'
Read-CompanionBook
$astra,$whale=$script:book
$windowSeat='靠窗的位置，给你留着呢。'
$rice='我饿了~要吃白饭~'
if($astra.greeting -cne '' -or $whale.greeting -cne '' -or $whale.preset -cne 'whale'){throw 'preset greeting fields'}
if((Get-CompanionGreeting $astra) -cne $windowSeat){throw 'default Astra greeting'}
if((Get-CompanionGreeting $whale) -cne $rice){throw 'default whale greeting'}
$other=New-CompanionRecord ('b'*32) '小满'
$generic=Get-CompanionGreeting $other
if([string]::IsNullOrWhiteSpace($generic) -or $generic -eq $windowSeat -or $generic -eq $rice){throw 'generic greeting'}
$other.avatar='whale'
if((Get-CompanionGreeting $other) -cne $generic){throw 'avatar alone changed the greeting'}
$other.avatar=''

$astra.greeting='今天想去哪儿？'
$whale.greeting='晚饭给你留了一份。'
$whale.name='小蓝'
$whale.avatar='off'
Save-CompanionBook @($astra,$whale,$other)
Read-CompanionBook
$astra,$whale,$other=$script:book
if((Get-CompanionGreeting $astra) -cne '今天想去哪儿？' -or (Get-CompanionGreeting $whale) -cne '晚饭给你留了一份。' -or
   (Get-CompanionGreeting $other) -cne $generic){throw 'shared or lost greeting'}
foreach($entry in $astra,$whale){
    $settings=Get-CompanionPublicSettings $entry
    if($settings.ContainsKey('greeting') -or ($settings|ConvertTo-Json -Depth 8).Contains($entry.greeting)){throw 'greeting sent to bridge'}
}
$whale.greeting=''
Save-CompanionBook $script:book
Read-CompanionBook
if((Get-CompanionGreeting $script:book[1]) -cne $rice -or
   (Get-CompanionGreeting $script:book[0]) -cne '今天想去哪儿？'){throw 'cleared greeting after rename'}

Use-Fixture 'before-greetings'
$oldAstra=New-CompanionRecord 'astra' 'Astra'
$oldWhale=New-WhaleCompanionRecord
foreach($entry in $oldAstra,$oldWhale){
    $entry.PSObject.Properties.Remove('greeting')
    $entry.PSObject.Properties.Remove('preset')
}
Save-CompanionBook @($oldAstra,$oldWhale)
Read-CompanionBook
if($script:bookFault -or $script:book.Count -ne 2){throw 'legacy greetings migration'}
foreach($entry in $script:book){
    if(!$entry.PSObject.Properties['greeting'] -or $entry.greeting -cne ''){throw 'missing empty greeting'}
}
if((Get-CompanionGreeting $script:book[0]) -cne $windowSeat -or
   (Get-CompanionGreeting $script:book[1]) -cne $rice){throw 'legacy greeting fallback'}
`);
  });

test('Windows updates only unedited whale prompts on load without rewriting stored profiles',
  {skip:process.platform!=='win32'},t=>{
    runDesktop(t,String.raw`
Use-Fixture 'previous-whale'
$astra=New-CompanionRecord 'astra' 'Astra'
$whale=New-WhaleCompanionRecord
$beforeChat=$whale.personality.Replace('台词要自然到能直接发出去或念出来。别把括号动作、内心旁白或表情指令写进台词里。','只说能直接发出去或念出来的话，省去括号动作、内心旁白和表情指令。')
$beforeVoice=$whale.voiceStyle.Replace('笑意、犹豫和心虚都藏在语气和停顿里，台词里不用描述自己的表情和动作。','只念对白，动作和表情交给形象去做。')
if($beforeChat -ceq $whale.personality -or $beforeVoice -ceq $whale.voiceStyle){throw 'missing legacy text'}
$legacy=New-WhaleCompanionRecord
$legacy.PSObject.Properties.Remove('preset')
$legacy.personality=$beforeChat -replace '\r?\n',[Environment]::NewLine
$legacy.voiceStyle=$beforeVoice
$edited=New-WhaleCompanionRecord
$edited.personality=$beforeChat+' 叫我船长。'
$edited.voiceStyle=$beforeVoice
$other=New-CompanionRecord ('f'*32) '另一位伙伴'
$other.personality=$beforeChat
$other.voiceStyle=$beforeVoice
Save-CompanionBook @($astra,$legacy,$edited,$other)
$disk=[Convert]::ToBase64String([IO.File]::ReadAllBytes($script:bookFile))
Read-CompanionBook
if($script:bookFault -or $script:book.Count -ne 4){throw 'cannot read previous profiles'}
$current=Get-CompanionPublicSettings (Get-Companion $legacy.id)
if($current.personality -cne $whale.personality -or $current.voiceStyle -cne $whale.voiceStyle){throw 'old prompt sent to worker'}
$saved=Get-Companion $edited.id
if($saved.personality -cne $edited.personality -or $saved.voiceStyle -cne $whale.voiceStyle){throw 'custom chat was lost'}
$untouched=Get-Companion $other.id
if($untouched.personality -cne $beforeChat -or $untouched.voiceStyle -cne $beforeVoice){throw 'another preset changed'}
if($disk -cne [Convert]::ToBase64String([IO.File]::ReadAllBytes($script:bookFile))){throw 'read rewrote vault'}
`);
  });

test('the whale has its own chat, voice and local QQ introduction',async t=>{
  const preset={id:'b'.repeat(32),name:'大肥鱼',personality,voiceStyle,avatar:'whale',chatSource:'deepseek',callSource:'deepseek',auxSource:'deepseek'};
  assert.throws(()=>parseCompanion({...preset,avatar:'../whale'}));
  assert.equal(installCompanion(preset).legacy,false);
  assert.ok(persona().includes(personality));
  assert.equal(voicePersona(),voiceStyle);
  const intro=introduction();
  assert.match(intro,/鲸鲸/);
  assert.doesNotMatch(intro,/##|Astra|银龙/);
  const sent=[];
  let calls=0;
  const d=createDialogue({owner:'owner',report:()=>{},send:async(_,text)=>sent.push(text),ask:async()=>{calls++}});
  for(const id of ['other','owner'])await d.handle({kind:'c2c',messageId:id,author:{id},content:'/人格',
    replyTarget:{scope:'c2c',targetId:id,msgId:id}});
  assert.deepEqual(sent,[intro]);
  assert.equal(calls,0);
  configureProvider('',undefined,'fixture');
  const prompts=[];
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    assert.equal(url,'https://api.deepseek.com/responses');
    const request=JSON.parse(init.body);
    assert.equal(request.model,'deepseek-flash');
    prompts.push(request.input[0].content);
    const text=JSON.stringify({out:'主人，对不起。',ja:'ご主人様、ごめんなさい。',tone:'soft'});
    return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text}]}]});
  });
  for(const language of ['zh','ja'])await forCall(phoneAnswer)('',[],'刚才说错了。',{language});
  assert.equal(prompts.length,2);
  for(const prompt of prompts){
    assert.ok(prompt.includes(personality)&&prompt.includes(voiceStyle));
    assert.match(prompt,/主人/);
    assert.doesNotMatch(prompt,/只说能直接发出去|只念对白/);
    assert.match(prompt,/单个合法 JSON 对象/);
    assert.doesNotMatch(prompt,/银龙|用「私」「君」/);
  }
  assert.match(prompts[1],/ご主人様/);
});
