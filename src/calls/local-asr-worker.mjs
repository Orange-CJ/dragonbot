import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {asrManifest,maxPcm,qwenAsr,defaultSenseLanguage,validSenseLanguage} from './local-asr.mjs';
import {speechSamples} from './local-asr-gate.mjs';

if(!process.send)throw Error('ASR requires a private pipe');
process.once('disconnect',()=>process.exit(0));
const model=process.argv[2],files=asrManifest(model);
if(!files)throw Error('Unknown ASR model');
const language=process.argv[3]??defaultSenseLanguage;
if(!validSenseLanguage(language))throw Error('Unknown ASR language');
for(const [file,{hash}] of Object.entries(files)){
  const digest=createHash('sha256');
  for await(const chunk of createReadStream(file))digest.update(chunk);
  if(digest.digest('hex')!==hash)throw Error('ASR model mismatch');
}
const sherpa=createRequire(import.meta.url)(join(process.cwd(),'node_modules','sherpa-onnx-node'));
const sampleRate=16000;
const detector=threshold=>new sherpa.Vad({sileroVad:{model:'silero_vad.onnx',threshold,
  minSpeechDuration:0.12,minSilenceDuration:0.2,maxSpeechDuration:16,windowSize:512},
  sampleRate,numThreads:1,provider:'cpu',debug:0},20);
const vad=detector(0.42),strict=detector(0.94);
const backend=model===qwenAsr?{
  qwen3Asr:{convFrontend:qwenAsr+'/conv_frontend.onnx',encoder:qwenAsr+'/encoder.int8.onnx',
    decoder:qwenAsr+'/decoder.int8.onnx',tokenizer:qwenAsr+'/tokenizer',hotwords:''},tokens:''
}:{
  senseVoice:{model:'model.int8.onnx',language,useInverseTextNormalization:1},tokens:'tokens.txt'
};
const recognizer=new sherpa.OfflineRecognizer({
  featConfig:{sampleRate,featureDim:80},
  modelConfig:{...backend,numThreads:3,provider:'cpu',debug:0}
});
function recognize(pcm){
  if(!Buffer.isBuffer(pcm)||pcm.length<3200||pcm.length>maxPcm||pcm.length%2)return '';
  const samples=new Float32Array(pcm.length/2);
  for(let i=0;i<samples.length;i++)samples[i]=pcm.readInt16LE(i*2)/32768;
  pcm.fill(0);
  try{
    const speech=speechSamples(samples,vad,strict);
    if(!speech)return '';
    const stream=recognizer.createStream();
    stream.acceptWaveform({sampleRate,samples:speech});
    recognizer.decode(stream);
    return recognizer.getResult(stream).text.replace(/<\|[^|]*\|>/gu,'').trim().slice(0,1300).toWellFormed();
  }finally{samples.fill(0);}
}
process.on('message',pcm=>process.send({text:recognize(pcm)}));
process.send({ready:true});
