'use strict';
// 独立进程里做窗口枚举：koffi 同步调用再慢也只卡这个 worker，主进程按超时降级。
const winsnap = require('./winsnap');

const OPS = {
  titledWindows: () => winsnap.titledWindows(),
  listWindows: (exclude) => winsnap.listWindows(exclude || []),
  findWindow: (pattern, processName) => winsnap.findWindow(pattern, processName || null),
  foregroundWindow: () => winsnap.foregroundWindow(),
};

function run({ id, op, args }) {
  const fn = OPS[op];
  if (!fn) throw new Error(`未知窗口枚举操作：${op}`);
  return fn(...(Array.isArray(args) ? args : []));
}

if (process.parentPort) {
  process.parentPort.on('message', (event) => {
    const message = (event && event.data) || {};
    if (!message.id) return;
    try {
      process.parentPort.postMessage({ id: message.id, ok: true, value: run(message) });
    } catch (error) {
      process.parentPort.postMessage({ id: message.id, ok: false, error: String(error && error.message || error) });
    }
  });
}
