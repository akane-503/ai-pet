'use strict';
/*
 * 团队驾驶舱离屏截图（证据用，不进 npm test）
 *
 * 用裸 BrowserWindow 加载真实的 panel.html + panel.js，只 mock window.cockpit /
 * window.projectPanel / window.pet 的回包，不启动主进程、不读写真实 AppData、
 * 不创建桌宠。六泳道模型由真实的 team-radar + cockpit 模块生成，不是手写假数据。
 *
 * 用法（在已安装 electron 的工作树里）：
 *   node_modules/electron/dist/electron.exe scripts/cockpit-shot.js
 * 输出：
 *   out/teamboard/cockpit-confirm.png   「等你确认」卡片展开 + 有问题原因输入
 *   out/teamboard/cockpit-working.png   六泳道 + 工作树四组
 *   out/teamboard/cockpit-empty.png     没有任何任务时的空态
 */
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'out', 'teamboard');
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-cockpit-shot-'));
const PRELOAD = path.join(PROFILE, 'mock-preload.js');
const NOW = Date.parse('2026-12-02T09:00:00.000Z');

const teamRadar = require('../src/main/team-radar');
const cockpit = require('../src/main/cockpit');

function radarFixture() {
  const status = {
    schemaVersion: 1,
    workers: [
      { ticketId: 'T-101', workerId: 'w-cdp', host: 'codex', run: { running: true, idleSec: 45, log: 'D:/ai-pet/.team/runs/w-cdp.codex.log', cwd: 'D:/ai-pet.wt/w-cdp', changedFiles: 3, lastLine: '正在接六泳道面板' } },
      { ticketId: 'T-102', workerId: 'w-rail', host: 'zcode', run: { running: true, idleSec: 180, log: 'D:/ai-pet/.team/runs/w-rail.zcode.log', cwd: 'D:/ai-pet.wt/w-rail', changedFiles: 1 } },
    ],
    modules: [], leases: [], hosts: [],
  };
  const tickets = [
    { id: 'T-101', title: '团队驾驶舱·六泳道面板', status: 'working', assignment: { workerId: 'w-cdp', worktree: 'D:/ai-pet.wt/w-cdp', branch: 'team/w-cdp' }, reports: [{ conclusion: '六泳道和确认台账已经接上，正在补工作树区', at: '2026-12-02T08:59:00Z' }] },
    { id: 'T-102', title: '角色值守条与每角色小气泡', status: 'working', assignment: { workerId: 'w-rail', worktree: 'D:/ai-pet.wt/w-rail', branch: 'team/w-rail' }, reports: [{ conclusion: '值守条跟随桌宠', at: '2026-12-02T08:40:00Z' }] },
    { id: 'T-103', title: '雷达数据层', status: 'done', reports: [{ conclusion: '六泳道数据层已合入 main', at: '2026-12-02T07:30:00Z' }] },
    { id: 'T-104', title: '窗口吸附回归', status: 'ready', assignment: { worktree: 'D:/ai-pet.wt/w-review' }, reports: [{ conclusion: '自测通过，等管理员验收', at: '2026-12-02T08:20:00Z' }] },
  ];
  const legacyBoard = { tasks: {
    'T-201': { id: 'T-201', title: '快捷面板视觉打磨', status: '待验收', needsHuman: true, dispatch: { worktree: 'D:/ai-pet.wt/w-done', branch: 'team/w-done' }, evidence: [{ head: 'abc1234', exit: 0, at: '2026-12-02T08:00:00Z', command: 'npm test', needsHuman: true }] },
    'T-204': { id: 'T-204', title: '桌宠气泡文案调整', status: '待验收', needsHuman: true, dispatch: { worktree: 'D:/ai-pet.wt/w-cdp', branch: 'team/w-cdp' }, evidence: [{ head: 'def5678', exit: 0, at: '2026-12-02T08:30:00Z', command: 'npm test', needsHuman: true }] },
    'T-202': { id: 'T-202', title: '安装包签名', status: '阻塞', blockedReason: '等证书回复' },
    'T-203': { id: 'T-203', title: '托盘菜单收口', status: '待认领' },
  } };
  const worktrees = [
    { path: 'D:/ai-pet.wt/w-cdp', branch: 'team/w-cdp', head: 'aaa1111', dirty: 2 },
    { path: 'D:/ai-pet.wt/w-rail', branch: 'team/w-rail', head: 'bbb2222', dirty: 0 },
    { path: 'D:/ai-pet.wt/w-done', branch: 'team/w-done', head: 'ccc3333', dirty: 0 },
    { path: 'D:/ai-pet.wt/product-build', branch: '', head: 'ddd4444', dirty: 0 },
    { path: 'D:/ai-pet.wt/orphan-tree', branch: '', head: 'eee5555', dirty: 0 },
  ];
  const gitFacts = {
    main: 'main0000',
    branches: {
      'team/w-cdp': { landed: false, changedFiles: 4, head: 'aaa1111' },
      'team/w-rail': { landed: 'ancestor', changedFiles: 2, head: 'bbb2222' },
      'team/w-done': { landed: 'ancestor', changedFiles: 3, head: 'ccc3333' },
    },
    merged: [], unknownShas: [], worktrees,
  };
  return teamRadar.buildRadar({ status, tickets, legacyBoard, worktrees, gitFacts, now: NOW });
}

const RADAR = radarFixture();
const MODELS = {
  working: cockpit.buildCockpit(RADAR, { now: NOW }),
  confirm: cockpit.buildCockpit(RADAR, { now: NOW }),
  empty: cockpit.buildCockpit(teamRadar.buildRadar({ now: NOW }), { now: NOW }),
};

const PAYLOAD = {
  config: {
    appearance: {
      character: 'auto', scale: 1, sound: 'off', volume: 0.5, peakMode: 'default',
      bubbleOn: true, quipsOn: true, snapWindows: false, alwaysOnTop: true,
    },
    providers: [],
  },
  quotaOnly: false, snapshots: {}, ledgers: {}, giftClaims: [],
  characters: [], availableCharacters: [], character: '',
};

const PRELOAD_SOURCE = `'use strict';
const fixtures = ${JSON.stringify(MODELS)};
const handlers = {};
let current = 'working';
window.__setFixture = (name) => { current = name; };
window.__pushData = (payload) => { if (handlers.data) handlers.data(payload); };
window.cockpit = {
  read: async () => fixtures[current],
  ack: async () => ({ ok: true, model: fixtures[current] }),
  open: async () => true,
};
window.projectPanel = {
  read: async () => ({ tickets: [], org: [], attention: [], engagements: [], worktrees: [], name: 'ai-pet' }),
  copyReference: () => true,
};
window.pet = {
  assetsDir: ${JSON.stringify(path.join(ROOT, 'assets').replace(/\\/g, '/'))},
  send: () => {},
  invoke: async (channel) => (channel === 'project:workspace' ? { project: 'D:/fixture/ai-pet' } : null),
  on: (channel, fn) => { handlers[channel] = fn; return () => { delete handlers[channel]; }; },
};
`;
fs.writeFileSync(PRELOAD, PRELOAD_SOURCE);

app.setPath('userData', path.join(PROFILE, 'user'));
app.setPath('sessionData', path.join(PROFILE, 'session'));
app.disableHardwareAcceleration();

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 100/125/150% 缩放下横向都不许溢出；面板本身只能在窗口内滚动。 */
async function checkZoom(win, factor) {
  win.webContents.setZoomFactor(factor);
  await wait(350);
  const metrics = await win.webContents.executeJavaScript(`(() => {
    const panel = document.querySelector('.panel');
    const scroll = document.querySelector('.cp-scroll');
    const lanes = document.querySelector('.cp-lanes');
    const measure = (node) => (node ? { scroll: node.scrollWidth, client: node.clientWidth } : null);
    const rect = panel.getBoundingClientRect();
    return {
      viewport: { scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth },
      panel: measure(panel),
      scroll: measure(scroll),
      lanes: measure(lanes),
      rect: { right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height },
      window: { width: window.innerWidth, height: window.innerHeight },
    };
  })()`);
  const issues = [];
  const wide = (name, size) => {
    if (size && size.scroll > size.client + 1) issues.push(name + ' ' + size.scroll + '>' + size.client);
  };
  wide('document', metrics.viewport);
  wide('panel', metrics.panel);
  wide('cp-scroll', metrics.scroll);
  wide('cp-lanes', metrics.lanes);
  if (metrics.rect.right > metrics.window.width + 1) issues.push('panel right edge outside window');
  if (metrics.rect.bottom > metrics.window.height + 1) issues.push('panel bottom edge outside window');
  if (issues.length) throw new Error('zoom ' + factor + ' overflow: ' + issues.join(', '));
  console.log('zoom', factor, 'ok', JSON.stringify(metrics));
  return metrics;
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const win = new BrowserWindow({
    width: 572, height: 720, show: false, frame: false, skipTaskbar: true, transparent: true,
    webPreferences: {
      preload: PRELOAD, contextIsolation: false, nodeIntegration: false, sandbox: false,
      backgroundThrottling: false, spellcheck: false,
    },
  });
  win.setMenu(null);
  await win.loadFile(path.join(ROOT, 'src', 'renderer', 'panel.html'));
  await wait(250);
  win.setOpacity(0);
  win.showInactive();
  const dbg = win.webContents.debugger;
  if (!dbg.isAttached()) dbg.attach('1.3');
  await dbg.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  // 透明面板在纯透明背景上看不清圆角；垫一层桌面感的浅色只为截图证据，不影响真实窗口。
  await win.webContents.executeJavaScript("document.documentElement.style.background = '#e7edf7'; true");
  await win.webContents.executeJavaScript(`window.__pushData(${JSON.stringify(PAYLOAD)}); true`);
  await wait(200);
  await win.webContents.executeJavaScript("document.getElementById('project-view').open = true; true");
  await wait(700);
  // 100 / 125 / 150% 三档缩放：横向都不许溢出，面板不许越出窗口。
  for (const factor of [1, 1.25, 1.5]) await checkZoom(win, factor);
  win.webContents.setZoomFactor(1);
  await wait(300);

  const shots = [
    {
      name: 'confirm',
      fixture: 'confirm',
      after: `(() => {
        const card = document.querySelector('.cp-card.cp-confirm');
        if (card) card.open = true;
        const issue = document.querySelector('.cp-ack-issue');
        if (issue) issue.click();
        const scroll = document.querySelector('.cp-scroll');
        if (scroll) scroll.scrollTop = 0;
        return true;
      })()`,
    },
    {
      name: 'working',
      fixture: 'working',
      after: "document.querySelectorAll('.cp-card[open]').forEach((card) => { card.open = false; }); document.querySelector('.cp-scroll').scrollTop = 0; true",
    },
    { name: 'empty', fixture: 'empty', after: "document.querySelector('.cp-scroll').scrollTop = 0; true" },
  ];

  for (const shot of shots) {
    await win.webContents.executeJavaScript(`window.__setFixture(${JSON.stringify(shot.fixture)}); document.getElementById('project-form').dispatchEvent(new Event('submit', { cancelable: true })); true`);
    await wait(450);
    await win.webContents.executeJavaScript(`new Promise((resolve) => {
      const started = Date.now();
      const timer = setInterval(() => {
        if (document.querySelector('.cp-lanes') || Date.now() - started > 4000) { clearInterval(timer); resolve(true); }
      }, 50);
    })`);
    if (shot.after) {
      await win.webContents.executeJavaScript(shot.after);
      await wait(250);
    }
    await win.webContents.executeJavaScript('document.fonts.ready.then(() => true)');
    win.webContents.invalidate();
    await wait(150);
    const image = await win.webContents.capturePage();
    fs.writeFileSync(path.join(OUT, 'cockpit-' + shot.name + '.png'), image.toPNG());
  }

  dbg.detach();
  win.destroy();
  app.quit();
}

app.whenReady().then(main).catch((error) => {
  console.error(error);
  app.exit(1);
});
