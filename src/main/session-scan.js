'use strict';
// 会话记录读取（Cursor 的 771 MB state.vscdb、WSL 目录、ZCode sqlite）是同步 IO：
// 放在主进程会把交接菜单、气泡和日志一起卡住。统一丢给 utilityProcess，并给每次
// 请求一个上限；超时就杀掉 worker、返回降级结果，调用方继续走「自动定位/报错气泡」。
const path = require('path');

const DEFAULT_TIMEOUT_MS = 8000;
let utilityProcess = null;
try { ({ utilityProcess } = require('electron')); } catch (_) { /* 纯 Node 测试/脚本 */ }

function defaultFork() {
  if (!utilityProcess || typeof utilityProcess.fork !== 'function') return null;
  return utilityProcess.fork(path.join(__dirname, 'session-worker.js'));
}

function createSessionScan({ fork = defaultFork, timeoutMs = DEFAULT_TIMEOUT_MS, onTimeout = null } = {}) {
  let worker = null;
  let seq = 0;
  const pending = new Map();
  const debug = (...args) => { if (process.env.AIPET_DEBUG) console.warn('[session-scan]', ...args); };

  function settle(id, value) {
    const item = pending.get(id);
    if (!item) return;
    pending.delete(id);
    clearTimeout(item.timer);
    item.resolve(value);
  }

  function failAll(value) {
    for (const id of [...pending.keys()]) settle(id, value);
    worker = null;
  }

  // 同 window-scan：utilityProcess.kill() 会同步等待，改用信号让 OS 异步回收。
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
        debug('response', message.id, message.ok);
        if (!message.ok) {
          const err = new Error(message.error || '会话读取失败');
          settle(message.id, { failed: true, error: err.message });
          return;
        }
        settle(message.id, message.value || null);
      });
      w.on('exit', () => { if (worker === w) { worker = null; failAll({ failed: true, timedOut: true }); } });
      return w;
    } catch (_) {
      worker = null;
      return null;
    }
  }

  function drop(reason) {
    const w = worker;
    worker = null;
    killProcess(w);
    failAll({ timedOut: true, failed: true });
    if (typeof onTimeout === 'function') { try { onTimeout(reason); } catch (_) { /* 日志失败不影响降级 */ } }
  }

  function request(message, { timeout = timeoutMs } = {}) {
    const w = ensure();
    if (!w) return Promise.resolve({ failed: true, unavailable: true });
    return new Promise((resolve) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        resolve({ timedOut: true, failed: true });
        drop(`${message.op || 'recent'} 超过 ${timeout} ms`);
      }, Math.max(1, Number(timeout) || DEFAULT_TIMEOUT_MS));
      pending.set(id, { resolve, timer });
      try { w.postMessage({ id, ...message }); } catch (_) {
        clearTimeout(timer);
        pending.delete(id);
        resolve({ failed: true });
      }
    });
  }

  return {
    request,
    recent: ({ kind, dirs, title }, opts = {}) => request({ op: 'recent', kind, dirs, title }, opts),
    pointer: ({ kind, dirs, title, session }, opts = {}) => request({ op: 'pointer', kind, dirs, title, session }, opts),
    prepare: ({ kind, dirs, title, session }, opts = {}) => request({ op: 'prepare', kind, dirs, title, session }, opts),
    // 预热 utilityProcess：首次会话扫描的进程启动成本不落到用户点击上。
    warmup: () => request({ op: 'recent', kind: 'claude', dirs: [], title: '' }, { timeout: 15000 }).catch(() => null),
    close() {
      const w = worker;
      worker = null;
      killProcess(w);
      failAll({ failed: true, timedOut: true });
    },
    get active() { return !!worker; },
  };
}

const scan = createSessionScan();
module.exports = {
  ...scan,
  createSessionScan,
  DEFAULT_TIMEOUT_MS,
};
