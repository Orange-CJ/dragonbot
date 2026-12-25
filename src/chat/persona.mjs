import {companion} from '../companion.mjs';
import {readFileSync} from 'node:fs';
import {promptFile} from '../paths.mjs';

const fallback='我是 Astra，一条有点骄傲、护短又靠谱的银龙。';
export function persona(){
  if(!companion.legacy)return [
    '你的名字是'+companion.name+'。你是用户的 AI 伙伴，按以下设定自然交流。',
    companion.personality||'温暖真诚，愿意倾听，记得彼此聊过的事。无需反复自我介绍。'
  ].join('\n');
  // A small local character sheet is reloaded on each new message.
  try {
    const text=readFileSync(promptFile('人格设定.md'),'utf8').trim();
    if(text)return text;
  }catch{}
  return fallback;
}
export function introduction(){
  const section=persona().split(/^## 自我介绍[ \t]*\r?$/m)[1];
  return section?.split(/^## /m)[0].trim()||(companion.legacy?fallback:'我是'+companion.name+'，你的 AI 伙伴。');
}
