import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,rmSync,readdirSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openReferenceLibrary,parseWav} from '../../src/calls/voice-import.mjs';
import {installReferenceLibrary,referenceCatalog,referenceFor} from '../../src/calls/voice-paths.mjs';
import {acceptsCallOption,callOptions} from '../../src/calls/call-options.mjs';

function wave({rate=16000,seconds=2,channels=1,codec=1,bits=16,change=0}={}){
  const frame=channels*bits/8;
  const samples=Buffer.alloc(Math.floor(seconds*rate)*frame);
  samples.writeUInt16LE(change,0);
  const b=Buffer.alloc(44+samples.length);
  b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);
  b.writeUInt32LE(16,16);b.writeUInt16LE(codec,20);b.writeUInt16LE(channels,22);
  b.writeUInt32LE(rate,24);b.writeUInt32LE(rate*frame,28);
  b.writeUInt16LE(frame,32);b.writeUInt16LE(bits,34);b.write('data',36);
  b.writeUInt32LE(samples.length,40);samples.copy(b,44);
  return b;
}
function make(t,options){
  const dir=mkdtempSync(join(tmpdir(),'qq-voice-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'声线.wav'),lib=openReferenceLibrary(dir);
  writeFileSync(file,wave(options));
  const preview={action:'preview',file};
  const apply=(patch={})=>({file,action:'apply',revision:lib.ingest(preview).revision,name:'冬雪',language:'both',...patch});
  return {dir,file,lib,preview,apply};
}

test('WAV import measures whole frames, allows PCM and float and discards unrelated metadata',()=>{
  for(const options of [{bits:8},{bits:24,channels:2},{codec:3,bits:32,rate:96000,seconds:1},{seconds:60,rate:8000}]){
    const source=wave(options);
    const {wav,info}=parseWav(source);
    assert.deepEqual(wav,source);
    assert.equal(info.seconds,options.seconds??2);
  }
  const source=wave(),chunk=Buffer.alloc(16);
  chunk.write('JUNK');chunk.writeUInt32LE(8,4);chunk.write('metadata',8);
  const extra=Buffer.concat([source.subarray(0,12),chunk,source.subarray(12)]);
  extra.writeUInt32LE(extra.length-8,4);
  assert.deepEqual(parseWav(extra).wav,source);
});

test('invalid audio streams, oversized chunks, unaligned samples and non-finite audio are rejected',()=>{
  const bad=wave();bad.writeUInt32LE(9999,28);
  const forged=wave();forged.writeUInt32LE(0xffffffff,40);
  const nan=wave({codec:3,bits:32});nan.writeFloatLE(NaN,44);
  const unaligned=wave();unaligned.writeUInt32LE(unaligned.length-45,40);
  for(const b of [bad,forged,nan,unaligned,wave({codec:7}),wave({seconds:.9}),wave({seconds:61}),wave({channels:3}),
    wave({bits:16,codec:3}),wave({rate:7000}),Buffer.alloc(68),wave().subarray(0,45)])assert.throws(()=>parseWav(b));
});

test('a preview writes nothing, has one target, cannot be replayed after a change and never replaces Iro',t=>{
  const a=make(t),b=make(t);
  const action=a.apply({language:'ja'});
  assert.equal(a.lib.ingest(a.preview).info.seconds,2);
  assert.deepEqual(readdirSync(a.dir),['声线.wav']);
  assert.equal(b.lib.ingest(action).result,'conflict');
  assert.equal(a.lib.ingest({...action,name:'../iro'}).result,'name');
  assert.equal(a.lib.ingest({...action,name:'iro'},[{id:'iro',name:'Iro'}]).result,'sameName');
  writeFileSync(a.file,wave({change:3}));
  assert.equal(a.lib.ingest(action).result,'conflict');
  assert.deepEqual(a.lib.catalog(),[]);
  assert.deepEqual(b.lib.catalog(),[]);
  const done=a.lib.ingest(a.apply({language:'ja'}));
  assert.equal(done.result,'ok');
  const catalog=openReferenceLibrary(a.dir).catalog();
  assert.equal(catalog.length,1);
  assert.equal(catalog[0].name,'冬雪');
  assert(acceptsCallOption('ttsJa',done.id,catalog));
  assert(!acceptsCallOption('ttsZh',done.id,catalog));
  assert.equal(callOptions({},catalog).ttsJa,'iro');
  assert.equal(a.lib.ingest(a.preview).result,'duplicate');
  assert.equal(b.lib.reference(done.id),null);
  writeFileSync(a.file,wave({change:4}));
  assert.equal(a.lib.ingest(a.apply()).result,'sameName');
  assert.equal(a.lib.ingest(a.apply({name:'山谷',language:'zh'})).result,'ok');
  assert.equal(a.lib.catalog().length,2);
  writeFileSync(catalog[0].file,wave({change:5}));
  assert.equal(a.lib.reference(done.id),null);
  assert.equal(a.lib.catalog().length,1);
});

test('the runtime resolves only its own registered WAVs and refuses modified indexes',t=>{
  const a=make(t);
  const {id}=a.lib.ingest(a.apply());
  installReferenceLibrary(a.lib);
  assert.throws(()=>installReferenceLibrary(a.lib));
  const entry=referenceFor(id);
  assert.equal(entry.imported,true);
  assert.equal(entry.sha256,createHash('sha256').update(readFileSync(entry.file)).digest('hex'));
  assert(referenceCatalog().some(v=>v.id===id));
  assert(!referenceFor('../../bad'));
  const corrupt=join(a.dir,'references','voices.json');
  writeFileSync(corrupt,JSON.stringify([{id:'../voice',name:'外部',sha256:entry.sha256}]));
  assert.equal(referenceFor(id),null);
  assert.deepEqual(a.lib.catalog(),[]);
  assert.equal(a.lib.ingest(a.preview).result,'library');
  assert(readFileSync(corrupt,'utf8').includes('../voice'));
});
