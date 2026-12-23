import {readFileSync} from 'node:fs';
import {promptFile} from '../paths.mjs';

const fallback='我是 Astra，一条有点骄傲、护短又靠谱的银龙。';
export function persona(){
  // A small local character sheet is reloaded on each new message.
  try {
    const text=readFileSync(promptFile('人格设定.md'),'utf8').trim();
    if(text)return text;
  }catch{}
  return fallback;
}
export function introduction(){
  const section=persona().split(/^## 自我介绍[ \t]*\r?$/m)[1];
  return section?.split(/^## /m)[0].trim()||fallback;
}
