import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {projectRoot} from '../../src/paths.mjs';
import {wakeMatcher,voiceGate} from '../../src/desktop-wake.mjs';
import {createPet} from '../../web/studio/pet.js';

test('wake phrases match one complete utterance, including SenseVoice number formatting',()=>{
  const match=wakeMatcher(['你好银龙','你好大肥鱼','你好银龙二号']);
  assert.equal(match('你好，银龙！'),0);
  assert.equal(match('你好 大肥鱼。'),1);
  assert.equal(match('你好，银龙２号。'),2);
  for(const words of ['你好','刚才有人说你好大肥鱼吗','你好银龙看看这个','大肥鱼','你好银龙你好银龙',''])assert.equal(match(words),-1);
  for(const bad of [[],['你好'],['你好，银龙','你好银龙'],['你好银龙二号','你好银龙2号']])assert.throws(()=>wakeMatcher(bad));
});

test('the streaming gate skips silence, handles split PCM and recovers quiet opening syllables',()=>{
  let frames=0,segment,decodes=0,expected;
  class Vad{
    acceptWaveform(frame){
      assert.equal(frame.length,512);
      frames++;
      if([280,375,470].includes(frames))segment={start:(frames-30)*512,samples:new Float32Array(20*512)};
    }
    isEmpty(){return !segment;}
    front(){return segment;}
    pop(){segment=null;}
  }
  const recognizer={
    createStream(){return {acceptWaveform({samples}){
      // Check the pre-roll across a wrap of the circular buffer. An odd
      // byte boundary must not reverse sign or change the sample count.
      assert.equal(samples.length,12000+20*512+1600);
      assert.equal(samples[0],expected);
    }};},
    decode(){decodes++;},
    getResult(){return {text:decodes===1?'她说你好银龙':'<|zh|>你好大肥鱼。'};}
  };
  const input=voiceGate({sherpa:{Vad},recognizer,sampleRate:16000},wakeMatcher(['你好银龙','你好大肥鱼']));
  assert.equal(input(Buffer.alloc(210*1024)),-1);
  assert.equal(decodes,0);
  for(const [count,pcm,index] of [[70,-12345,-1],[95,1234,1],[95,-2123,1]]){
    const data=Buffer.alloc(count*1024);
    data.writeInt16LE(pcm,((count-30)*512-12000)*2);
    expected=pcm/32768;
    if(decodes===0){
      assert.equal(input(data.subarray(0,1)),-1);
      assert.equal(input(data.subarray(1)),index);
    }else if(decodes===1){
      // Simulate a successful match followed by the first byte of the
      // next 16-bit sample, which is silence at the start of this fixture.
      assert.equal(input(Buffer.concat([data,Buffer.alloc(1)])),index);
    }else assert.equal(input(data.subarray(1)),index);
  }
  assert.equal(decodes,3);
});

test('silent desktop poses follow the pointer, relax and keep shot choice per window',()=>{
  const a=createPet(),b=createPet();
  a.input({action:'look',x:-4,y:2,view:'portrait'},100);
  assert.equal(a.view,'portrait');assert.equal(b.view,'full');
  for(let i=0;i<16;i++)a.pose(100+i*50,.05);
  const pose=a.pose(1000,.05);
  assert.ok(pose.lookX<-.8&&pose.lookX>=-1&&pose.lookY>.8&&pose.lookY<=1);
  assert.equal(b.pose(1000,.05).lookX,0);
  for(let i=0;i<24;i++)a.pose(3800+i*50,.05);
  assert.ok(Math.abs(a.pose(5100,.05).lookY)<.01);
  a.input({action:'pat'},5300);
  assert.equal(a.pose(5600,.05).gesture,'nod');
  assert.equal(a.pose(7400,.05).expression,'neutral');
  a.input({action:'wake'},8000);
  const reaction=a.pose(8350,.05);
  assert.equal(reaction.listen,true);assert.equal(reaction.talking,false);
});

test('panel keeps pets independent, never opens the mic by default and routes a wake to its own worker',{
  skip:process.platform!=='win32'
},()=>{
  const script=String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName PresentationFramework,System.Windows.Forms
$root=(Resolve-Path 'desktop').Path
$dir=$root
$markup=[IO.File]::ReadAllText((Join-Path $root 'panel.xaml'))
$window=[Windows.Markup.XamlReader]::Parse($markup)
foreach($node in ([xml]$markup).SelectNodes('//*[@Name]')){
    $name=$node.GetAttribute('Name')
    Set-Variable -Name ('ui'+$name) -Value $window.FindName($name)
}
$menu=New-Object Windows.Forms.ContextMenu
$petMenu=$menu.MenuItems.Add('test')
. ([scriptblock]::Create([IO.File]::ReadAllText((Join-Path $root 'companions.ps1'))))
. ([scriptblock]::Create([IO.File]::ReadAllText((Join-Path $root 'desktop-pet.ps1'))))
. ([scriptblock]::Create([IO.File]::ReadAllText((Join-Path $root 'pet-wake.ps1'))))
function Write-State($phase){}
function Stop-PreviewHelper($p){if($p.helper){throw 'unexpected process'}}
function Read-Login($path){if($saved){return ($saved|ConvertFrom-Json)}}
function Save-Login($data,$path){$script:saved=$data|ConvertTo-Json -Depth 5 -Compress}
function Show-Feedback($message){throw $message}
function Send-PetMotion($pet,$action){if($action -ne 'wake'){throw 'wrong response'}}
$second='d'*32
$script:book=@((New-CompanionRecord 'astra' 'Astra'),(New-CompanionRecord $second '大肥鱼'))
Initialize-DesktopPets
if(!$petMenu.IsParent -or $uiPetEnabled.IsChecked -or $uiPetListen.IsChecked){throw 'initial switches'}
Update-PetListener ([datetime]::UtcNow)
if($script:petListener -or ('DragonBot.PetMicrophone' -as [type])){throw 'microphone on by default'}
foreach($id in @('astra',$second)){
    Set-PetVisible $id $true
    $script:pets[$id]=@{id=$id;opt=$script:petPrefs[$id];phase='ready'}
    $script:slots[$id]=@{id=$id;worker=@{StandardInput=[IO.StringWriter]::new();HasExited=$false};report=@{callAvailable=$true}}
}
if($script:petPrefs['astra'].listen -or $script:petPrefs[$second].listen){throw 'display must not imply consent'}
$script:petPrefs[$second].size=405
$script:petPrefs[$second].listen=$true
if(Test-PetWord 'astra' '你好，大肥鱼！'){throw 'duplicate phrases'}
if((Get-PetWordKey '你好银龙二号') -cne '你好银龙2号'){throw 'numbers'}
$script:slots['astra'].live=@{phase='active'}
Start-PetCall $second
if($script:petDial){throw 'busy'}
$script:slots['astra'].live=$null
Start-PetCall $second
if($script:petDial.id -cne $second -or $script:slots['astra'].worker.StandardInput.ToString()){throw 'crossed companions'}
if(($script:slots[$second].worker.StandardInput.ToString()|ConvertFrom-Json).action -ne 'desktop-wake'){throw 'wrong action'}
$script:petDial=$null
Set-PetVisible $second $false
if($script:petPrefs[$second].listen -or $script:pets.Count -ne 1 -or !$script:petPrefs['astra'].show){throw 'hide'}
$script:petPrefs=@{}
Read-PetOptions
if(!$script:petPrefs['astra'].show -or $script:petPrefs[$second].show -or $script:petPrefs[$second].size -ne 405){throw 'restore'}
if($saved -match 'worker|key|secret|token|memory|localUrl|personality'){throw 'unrelated settings'}
Stop-DesktopPets
$menu.Dispose()
$window.Close()
Write-Output 'passed'
`;
  const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-STA','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
    {cwd:projectRoot,encoding:'utf8',windowsHide:true,timeout:25000});
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/passed/);
});
