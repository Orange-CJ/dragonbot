import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {asrManifest,qwenAsr,validSenseLanguage} from './local-asr.mjs';

// Both workers run in the installed ASR directory, without account access.
// Validate the same pinned artifacts before either process loads a model.
export async function openAsrEngine(model,language){
  const files=asrManifest(model);
  if(!files)throw Error('Unknown ASR model');
  if(!validSenseLanguage(language))throw Error('Unknown ASR language');
  for(const [file,{hash}] of Object.entries(files)){
    const digest=createHash('sha256');
    for await(const chunk of createReadStream(file))digest.update(chunk);
    if(digest.digest('hex')!==hash)throw Error('ASR model mismatch');
  }
  const sherpa=createRequire(import.meta.url)(join(process.cwd(),'node_modules','sherpa-onnx-node'));
  const sampleRate=16000;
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
  return {sherpa,recognizer,sampleRate};
}
