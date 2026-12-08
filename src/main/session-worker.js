// 在 utilityProcess 里扫会话：WSL 下的 Claude 记录、Cursor 的 700 MB state.vscdb
// 一次要几百毫秒到数秒，放主进程会卡住拖动、右键、转接菜单和窗口响应。
const handoffApi = require('./handoff-api');

function scan({ kind, dirs, title }) {
  let list = [];
  try { list = handoffApi.recentSessions(kind, dirs, 12); } catch (_) { /* 读不到就不列 */ }
  // 自动挑的是哪个会话直接写出来：跟真正交接时同一个 newestTranscript 规则
  let auto = '';
  if (list.length >= 2) {
    try { const file = handoffApi.newestTranscript(kind, dirs, title); auto = file ? ((list.find((s) => s.file === file) || handoffApi.threadLabel(kind, file, dirs[0])).name || '') : ''; } catch (_) { /* 识别不了就不写名字 */ }
  }
  return { kind, list, auto };
}

function handle(message) {
  const { op, kind, dirs, title, session } = message || {};
  if (op === 'pointer') return { pointer: handoffApi.sessionPointer(kind, dirs, title, session) };
  if (op === 'prepare') return { prepared: handoffApi.prepareSource({ kind, dirs, winTitle: title, session }) };
  return scan({ kind, dirs, title });
}

if (process.parentPort) {
  process.parentPort.on('message', (event) => {
    const message = (event && event.data) || {};
    if (!message.id) return;
    try {
      process.parentPort.postMessage({ id: message.id, ok: true, value: handle(message) });
    } catch (error) {
      process.parentPort.postMessage({ id: message.id, ok: false, error: String(error && error.message || error) });
    }
  });
}
module.exports = { scan, handle };
