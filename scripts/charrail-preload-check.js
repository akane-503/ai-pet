'use strict';
/*
 * 角色值守条真实 preload 离屏验收（证据用，不进 npm test）
 *
 * 用 src/main/preload.js（不是 mock）加载 charrail.html，验证：
 *   1. window.charRail 被真实 preload 暴露；
 *   2. charrail:ready / charrail:resize 真的到达主进程；
 *   3. 窗口在隐藏状态下也能收到启动 resize 和含数据的 resize；
 *   4. 数据到达后 showInactive 可见。
 *
 * 用法（已安装 electron 的工作树）：
 *   node_modules/electron/dist/electron.exe scripts/charrail-preload-check.js
 * 输出：PASS/FAIL 行，失败时退出码 1。
 */
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' :: ' + detail : ''));
}

const ENTRY = (host, character, state, percent) => ({
  host, label: host, character, state, stateLabel: state, reason: '', count: 1, extra: 0,
  confirmCount: 0, pendingCount: 0, chip: { id: 'T-018', source: 'pm', title: '角色值守条' },
  worktree: 'w-m-charrail', lastActivityAt: '', lastActivityLabel: '', tickets: [],
  quota: {
    state: percent > 50 ? 'ok' : 'low', percent, headroom: percent / 100, free: false,
    note: '', model: '', ratePerHour: null, rateLabel: '',
  },
  workingCount: state === 'working' ? 1 : 0, blockedCount: 0, reviewCount: 0,
});
const MODEL = {
  generatedAt: new Date().toISOString(),
  project: { name: 'ai-pet' },
  mode: 'always',
  entries: [
    ENTRY('codex', 'codex', 'working', 80),
    ENTRY('zcode', 'zcode', 'confirm', 45),
    ENTRY('dsh', 'deepseek', 'idle', 0),
  ],
  collapsed: [], expanded: [], more: { collapsed: 0, expanded: 0 }, bubbles: [],
};
MODEL.collapsed = MODEL.entries.slice(0, 3);
MODEL.expanded = MODEL.entries.slice(0, 3);

app.setPath('userData', path.join(ROOT, 'out', 'teamboard', '.preload-check-user'));
app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false, width: 220, height: 96, focusable: false, skipTaskbar: true, transparent: true, frame: false,
    webPreferences: {
      preload: path.join(ROOT, 'src', 'main', 'preload.js'), contextIsolation: true,
      nodeIntegration: false, sandbox: false, backgroundThrottling: false, spellcheck: false,
    },
  });
  const events = { ready: 0, resize: [] };
  ipcMain.on('charrail:ready', () => { events.ready += 1; });
  ipcMain.on('charrail:resize', (_e, size) => { events.resize.push(size); });
  win.webContents.on('console-message', (ev) => {
    const { level, message } = ev;
    if (level !== 'info' && level !== 'debug') console.log('[renderer]', message);
  });

  await win.loadFile(path.join(ROOT, 'src', 'renderer', 'charrail.html'));
  const bridge = await win.webContents.executeJavaScript('typeof window.charRail');
  check('real preload exposes window.charRail', bridge === 'object', bridge);
  await wait(400);
  check('charrail:ready reached main', events.ready === 1, 'ready=' + events.ready);
  check('hidden window still sent startup resize', events.resize.length >= 1,
    JSON.stringify(events.resize[0] || null));

  win.webContents.send('charrail:data', MODEL);
  await wait(700);
  const sized = events.resize.find((size) => size.width > 100);
  check('data render sent content resize while hidden', !!sized, JSON.stringify(sized || null));
  const hosts = await win.webContents.executeJavaScript("document.querySelectorAll('.host').length");
  check('data rendered three hosts', hosts === 3, 'hosts=' + hosts);

  if (sized) {
    win.setContentSize(Math.max(40, sized.width), Math.max(20, sized.height));
    win.showInactive();
    await wait(200);
  }
  check('rail becomes visible after data + resize', win.isVisible(), 'visible=' + win.isVisible());
  win.destroy();
  app.quit();
  process.exitCode = results.every((item) => item.ok) ? 0 : 1;
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
