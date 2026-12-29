import test from 'node:test';
import assert from 'node:assert/strict';
import {formatBytes,meter,withProgress} from '../../scripts/setup/progress.mjs';
import {npmFailure} from '../../scripts/setup/npm.mjs';

test('npm 只给退出码时提取真实的网络错误，不展示请求路径和查询参数',()=>{
  const err='npm http fetch GET https://example.invalid/test?private=no attempt 2 failed with ECONNREFUSED\nnpm error Exit handler never called!';
  assert.equal(npmFailure(err,1),'连接被拒绝 ECONNREFUSED');
  assert.equal(npmFailure('npm ERR! code ENOSPC\n'+err,1),'磁盘空间不足 ENOSPC');
  assert.equal(npmFailure('something else',1),'退出码 1');
});

function output(tty=true,columns=98){
  const rows=[];
  const stream={isTTY:tty,columns,write:s=>rows.push(s)};
  if(tty){
    stream.cursorTo=n=>assert.equal(n,0);
    stream.clearLine=n=>assert.equal(n,0);
  }
  return {rows,stream};
}

test('底层尚未收到数据时立即展示零进度，停滞时提示等待，续传只计算新增字节',()=>{
  let t=0;
  const {rows,stream}=output();
  const draw=meter({total:24e6,initial:8e6,stream,now:()=>t});
  draw(8e6);
  assert.match(rows.at(-1),/33%.*8\.0 MB \/ 24\.0 MB.*等待数据 00:00/);
  t=5000;draw(8e6);
  assert.match(rows.at(-1),/等待数据 00:05/);
  t=6000;draw(9e6);
  t=7000;draw(12e6);
  assert.match(rows.at(-1),/50%.*4\.0 MB\/s.*剩余 00:03/);
  t=11000;draw(12e6);
  assert.match(rows.at(-1),/无新数据 00:04/);
  t=12000;draw(0);
  assert.match(rows.at(-1),/ 0%.*等待数据 00:00/);
  t=12500;draw(24e6,true);
  assert.match(rows.at(-1),/100%.*24\.0 MB\n$/);
  assert.equal(rows.filter(s=>s.includes('\n')).length,1);
});
test('非终端限制日志行数，未知大小或阶段计时不会编造百分比',()=>{
  assert.equal(formatBytes(367),'367 B');
  assert.equal(formatBytes(4.8e9),'4.8 GB');
  const {rows,stream}=output(false);
  let t=0;
  const draw=meter({total:100,stream,now:()=>t});
  for(let i=0;i<=100;i++){t+=10;draw(i,i===100);}
  assert.equal(rows.length,5);
  assert.ok(rows.every(s=>s.endsWith('\n')&&!/[\r\x1b]/.test(s)));
  const unknown=meter({stream,now:()=>t});
  unknown(0);
  t+=8100;unknown(1000);
  t+=500;unknown(3000,true);
  assert.match(rows.at(-1),/3\.0 KB/);
  assert.doesNotMatch(rows.at(-1),/%|剩余/);
  meter({stream})('npm 正在准备依赖');
  assert.match(rows.at(-1),/准备依赖.*00:00/);
});
test('工作失败时关闭当前行，显示实际进度，窄终端缩短进度条',async()=>{
  const {rows,stream}=output(true,65);
  let bytes=0;
  await assert.rejects(withProgress({stream,total:100},()=>bytes,async()=>{
    bytes=15;
    throw Error('timeout');
  }),/timeout/);
  assert.match(rows[0],/\[----------\].* 0%/);
  assert.match(rows.at(-1),/15%.*\n$/);
  assert.doesNotMatch(rows.join(''),/100%|剩余/);
});
test('一批依赖共用一行进度，换源状态可见，结束只打印一次 100%',()=>{
  const {rows,stream}=output(false);
  let status='选源中';
  const draw=meter({stream,total:100,status:()=>status});
  draw(0);status='清华 · 换源 1 次';
  draw(55);draw(100);draw(100,true);
  assert.match(rows[0],/选源中/);
  assert.match(rows[1],/55%.*清华 · 换源 1 次/);
  assert.equal(rows.filter(s=>s.includes('100%')).length,1);
});
