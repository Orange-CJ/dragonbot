import {existsSync} from 'node:fs';
import {checkId, json, publishEntry, readEntry, receipt, regular} from './store.mjs';
import {validateShared} from './build.mjs';
import {assertIdle, healthy} from './windows.mjs';

export function destination(paths, action, explicit) {
  const active = readEntry(paths);
  if (explicit !== undefined) return checkId(explicit);
  if (action === 'rollback') {
    if (!active.previous) throw Error('还没有上一版，当前入口未改动');
    return active.previous;
  }
  if (!existsSync(paths.ready)) throw Error('没有待启用的版本，请先准备版本');
  return checkId(json(regular(paths.ready)).id);
}

// Start the exact candidate first. The one durable selection is the launcher
// itself. A crash, failed login or failed atomic replacement leaves it unchanged.
export async function activate(paths, id, host, log = console.log) {
  const active = readEntry(paths);
  const target = receipt(paths, id, true);
  if (id !== 'legacy') {
    const runtime = validateShared(paths);
    if (runtime.withMemory !== target.memory) throw Error('本机向量组件已变化，请重新准备版本');
  }
  const before = await host.read();
  if (active.current === id && before && healthy(before, id, before.pid)) {
    log('该版本已经在线，无需重新启动');
    return before;
  }
  assertIdle(before);
  if (before?.release && !['source', active.current].includes(before.release)) {
    throw Error('检测到其他部署目录的实例，已取消切换');
  }
  if (before) await host.stop(before);
  let trial;
  try {
    log('正在启动 ' + id + '，等待伙伴和已启用的 QQ 连接就绪…');
    trial = await host.start(id);
    const state = await host.check(trial, id);
    publishEntry(paths, active, id);
    return state;
  } catch (failure) {
    // Never stop a new, unrelated instance or publish a failed candidate.
    try {
      if (trial) await host.stop(trial);
      if (active.current && active.current !== id && !(await host.read())) {
        receipt(paths, active.current, true);
        log('未切换启动入口，正在重新启动 ' + active.current);
        const restored = await host.start(active.current);
        await host.check(restored, active.current);
        log('上一版已恢复在线');
      }
    } catch (recovery) {
      throw Error(failure.message + '。启动入口未切换，恢复状态请检查面板。' + recovery.message);
    }
    throw Error(failure.message + '。启动入口未切换');
  }
}
