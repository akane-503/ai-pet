'use strict';
// 窗口枚举（koffi/EnumWindows）是同步原生调用：一旦某个窗口或系统调用卡住，
// 主进程的 Node 线程会一直停在里边，日志、IPC、气泡全部停摆，而 Chromium 的
// 原生 UI 线程仍在跑，任务管理器里看起来还是「Responding」。
//
// 所以交接/启动相关的枚举都放到 utilityProcess：主进程只等一个有上限的结果，
// 超时就杀掉 worker 并返回调用方指定的降级值（空列表 / null），绝不把 UI 拖死。
const path = require('path');

const DEFAULT_TIMEOUT_MS = 6000;
let utilityProcess = null;
try { ({ utilityProcess } = require('electron')); } catch (_) { /* 纯 Node 测试/脚本 */ }

function defaultFork() {
  if (!utilityProcess || typeof utilityProcess.fork !== 'function') return null;
  return utilityProcess.fork(path.join(__dirname, 'window-scan-worker.js'));
}

function createWindowScan({ fork = defaultFork, timeoutMs = DEFAULT_TIMEOUT_MS, onTimeout = null } = {}) {
  let worker = null;
  let seq = 0;
  const pending = new Map();
  const debug = (...args) => { if (process.env.AIPET_DEBUG) console.warn('[window-scan]', ...args); };

  function settle(id, value) {
    const item = pending.get(id);
    if (!item) return false;
    pending.delete(id);
    clearTimeout(item.timer);
    item.resolve(value);
    return true;
  }

  function failAll() {
    for (const id of [...pending.keys()]) {
      const item = pending.get(id);
      settle(id, item.fallback);
    }
    worker = null;
  }

  // utilityProcess.kill() 会同步等子进程退出，实测可阻塞主线程 3 秒；超时降级时改发信号，
  // 让 OS 异步回收，主进程立即拿回事件循环。
  function killProcess(w) {
    if (!w) return;
    if (w.pid) { try { process.kill(w.pid); return; } catch (_) { /* 回退到 kill */ } }
    try { w.kill(); } catch (_) { /* 已退出 */ }
  }

  function ensure() {
    if (worker) return worker;
    if (typeof fork !== 'function') return null;
    try {
      const started = Date.now();
      const w = fork();
      worker = w;
      debug('fork returned in', Date.now() - started, 'ms');
      w.on('message', (message) => {
        if (!message || message.id === undefined) return;
        debug('response', message.id, message.ok, Array.isArray(message.value) ? message.value.length : message.value);
        settle(message.id, message.ok ? message.value : null);
      });
      // 旧 worker 退出不能清掉后来新建的 worker 或它的 pending 请求。
      w.on('exit', (code) => { debug('worker exit', code); if (worker === w) { worker = null; failAll(); } });
      return w;
    } catch (_) {
      worker = null;
      return null;
    }
  }

  function drop(reason) {
    debug('drop', reason);
    const w = worker;
    worker = null;
    killProcess(w);
    failAll();
    if (typeof onTimeout === 'function') { try { onTimeout(reason); } catch (_) { /* 日志失败不影响降级 */ } }
  }

  function request(op, args = [], { timeout = timeoutMs, fallback = null } = {}) {
    const w = ensure();
    if (!w) return Promise.resolve(fallback);
    return new Promise((resolve) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        resolve(fallback);
        drop(`${op} 超过 ${timeout} ms`);
      }, Math.max(1, Number(timeout) || DEFAULT_TIMEOUT_MS));
      pending.set(id, { resolve, timer, fallback });
      try { w.postMessage({ id, op, args }); } catch (_) {
        clearTimeout(timer);
        pending.delete(id);
        resolve(fallback);
      }
    });
  }

  return {
    request,
    titledWindows: (opts = {}) => request('titledWindows', [], { fallback: [], ...opts }),
    listWindows: (exclude = [], opts = {}) => request('listWindows', [exclude], { fallback: [], ...opts }),
    findWindow: (pattern, processName = null, opts = {}) => request('findWindow', [pattern, processName], { fallback: null, ...opts }),
    foregroundWindow: (opts = {}) => request('foregroundWindow', [], { fallback: null, ...opts }),
    // 启动后预热：utilityProcess 冷启动在部分机器上要 4 秒，别让第一次交接撞上。
    warmup: () => request('titledWindows', [], { timeout: 15000, fallback: [] }).catch(() => []),
    close() {
      const w = worker;
      worker = null;
      killProcess(w);
      failAll();
    },
    get active() { return !!worker; },
  };
}

const scan = createWindowScan();
module.exports = {
  ...scan,
  createWindowScan,
  DEFAULT_TIMEOUT_MS,
};
