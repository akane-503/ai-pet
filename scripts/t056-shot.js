'use strict';
/*
 * T-056 离屏证据（不进 npm test）
 *
 * 覆盖：
 *   - 多宿主 + 两个项目：值守条悬停宿主时主宠立绘预览该角色，离开恢复；
 *     卡片/气泡带宿主+项目标识，点确认工单落到驾驶舱「等你确认」泳道并选中。
 *   - 「等你确认」/「进行中」两种工单。
 *   - 100 / 125 / 150% DPI。
 *
 * 用法（工作树里已链接 node_modules）：
 *   .\node_modules\electron\dist\electron.exe scripts\t056-shot.js
 * 输出：docs/evidence/T-056/*.png
 */
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const charrail = require('../src/main/charrail');
const cockpit = require('../src/main/cockpit');
const teamRadar = require('../src/main/team-radar');
const { defaultConfig } = require('../src/main/config');
const geometry = require('../src/shared/geometry');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'docs', 'evidence', 'T-056');
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-t056-shot-'));
const NOW = Date.parse('2026-12-02T10:00:00.000Z');

app.setPath('userData', path.join(PROFILE, 'user'));
app.setPath('sessionData', path.join(PROFILE, 'session'));
app.disableHardwareAcceleration();
// 三个证据窗口顺序创建/销毁；全部关掉时不能让 Electron 默认退出。
app.on('window-all-closed', () => {});

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ---------------- 值守条数据（真实 charrail 模型） ---------------- */

const HOSTS = {
  codex: { label: 'Codex', character: 'codex', model: 'gpt-5-codex', percent: 82 },
  zcode: { label: 'Zcode（智谱 GLM）', character: 'deepseek', model: 'deepseek-chat', percent: 45 },
  cursor: { label: 'Cursor', character: 'grok', model: 'cursor-auto', percent: 55 },
  kimi: { label: 'Kimi 娘', character: 'kimi', model: 'kimi-k2', percent: 33 },
  dsh: { label: 'DSH（DeepSeek）', character: 'deepseek', model: 'deepseek-flash', percent: 91 },
};

function ticket(id, title, lane, extra = {}) {
  return {
    id, source: 'pm', title, lane, needsHuman: lane === 'confirm',
    worktree: 'w-T-056-' + id.toLowerCase(),
    lastActivityAt: new Date(NOW - 120000).toISOString(),
    ...extra,
  };
}

function radarFor(projectName, hosts) {
  const lanes = [
    { key: 'confirm', label: '等你确认', items: [] },
    { key: 'working', label: '进行中', items: [] },
    { key: 'review', label: '待验收', items: [] },
  ];
  const hostFacts = [];
  for (const { host, tickets } of hosts) {
    const meta = HOSTS[host];
    hostFacts.push({
      host, label: meta.label, character: meta.character, provider: host === 'zcode' ? 'zhipu' : host,
      state: 'ok', headroom: meta.percent / 100, percent: meta.percent, note: 'T-056 证据夹具', free: false,
      model: meta.model, costCny: null, amountLabel: '',
    });
    for (const item of tickets) {
      const lane = lanes.find((candidate) => candidate.key === item.lane);
      lane.items.push({
        ...item, host, hostLabel: meta.label, character: meta.character, badges: [],
      });
    }
  }
  return {
    generatedAt: new Date(NOW).toISOString(),
    project: { name: projectName, goal: '多工具多项目并行验证' },
    lanes,
    live: [],
    hosts: hostFacts,
    counts: Object.fromEntries(lanes.map((lane) => [lane.key, lane.items.length])),
  };
}

const PROJECT_A = radarFor('ai-pet · 确认入口', [
  { host: 'zcode', tickets: [
    ticket('T-056', '子 Agent 确认入口与主宠立绘归属', 'confirm', { gap: '还差离屏证据' }),
    ticket('T-057', '多项目宿主标识', 'working'),
  ] },
  { host: 'codex', tickets: [
    ticket('T-060', '驾驶舱泳道选中', 'working'),
  ] },
  { host: 'cursor', tickets: [
    ticket('T-061', 'Cursor 角色跟随', 'confirm'),
  ] },
  { host: 'kimi', tickets: [
    ticket('T-062', '长标题在 300px 内收口，不压到操作', 'working'),
  ] },
]);
const PROJECT_B = radarFor('ToolPerch · 发布线', [
  { host: 'codex', tickets: [
    ticket('T-070', '发布包验收', 'confirm'),
  ] },
  { host: 'dsh', tickets: [
    ticket('T-071', 'DeepSeek 额度回填', 'working'),
  ] },
]);

function railModel(radar, currentHost) {
  const model = charrail.buildRail({ radar, currentHost, now: NOW, knownCharacters: [] });
  model.mode = 'always';
  return model;
}

const RAIL_FIXTURES = {
  alpha: railModel(PROJECT_A, 'zcode'),
  beta: railModel(PROJECT_B, 'codex'),
};
// 真实 planBubbles 产出的确认气泡：宿主/项目都来自同一份雷达事件。
const CONFIRM_BUBBLE = charrail.planBubbles({
  events: [{
    type: 'submitted', id: 'T-056', source: 'pm', host: 'zcode',
    hostLabel: 'Zcode（智谱 GLM）', character: 'deepseek', needsHuman: true,
    toLane: 'confirm', title: '子 Agent 确认入口与主宠立绘归属',
    gap: '还差离屏证据', at: new Date(NOW).toISOString(), dedupeKey: 'T-056:->confirm:evidence',
  }],
  visibleHosts: new Set(['zcode']),
  projectName: 'ai-pet · 确认入口',
  project: path.join(PROFILE, 'fixture-project'),
  now: Date.now(),
  ttlMs: 60 * 60 * 1000,
}).added[0];
assert.ok(CONFIRM_BUBBLE, '确认气泡夹具必须能产出一条气泡');
RAIL_FIXTURES.alphaBubble = { ...RAIL_FIXTURES.alpha, bubbles: [CONFIRM_BUBBLE] };

/* ---------------- 驾驶舱数据（真实 team-radar + cockpit） ---------------- */

function cockpitFixture() {
  const status = {
    schemaVersion: 1,
    workers: [
      { ticketId: 'T-056', workerId: 'w-confirm', host: 'zcode', run: { running: false, log: 'D:/fixture/.team/runs/w-confirm.zcode.log', cwd: 'D:/fixture/wt/w-confirm', changedFiles: 2 } },
      { ticketId: 'T-060', workerId: 'w-working', host: 'codex', run: { running: true, idleSec: 45, log: 'D:/fixture/.team/runs/w-working.codex.log', cwd: 'D:/fixture/wt/w-working', changedFiles: 1 } },
    ],
    modules: [], leases: [], hosts: [],
  };
  const tickets = [
    { id: 'T-056', title: '子 Agent 确认入口与主宠立绘归属', status: 'ready', assignment: { workerId: 'w-confirm', worktree: 'D:/fixture/wt/w-confirm', branch: 'team/w-T-056' }, reports: [{ conclusion: '确认入口和立绘归属已实现，等验收', gap: '还差离屏证据', at: '2026-12-02T09:50:00Z' }] },
    { id: 'T-060', title: '驾驶舱泳道选中', status: 'working', assignment: { workerId: 'w-working', worktree: 'D:/fixture/wt/w-working', branch: 'team/w-T-060' }, reports: [{ conclusion: '正在补选中态', at: '2026-12-02T09:55:00Z' }] },
  ];
  const legacyBoard = { project: 'fixture', tasks: {
    'T-201': { id: 'T-201', title: '旧板：确认泳道卡片', status: '待验收', needsHuman: true, dispatch: { worktree: 'D:/fixture/wt/w-confirm', branch: 'team/w-T-201' }, evidence: [{ head: 'abc1234', exit: 0, at: '2026-12-02T09:40:00Z', command: 'npm test', needsHuman: true }] },
    'T-202': { id: 'T-202', title: '旧板：进行中的工作', status: '进行中', dispatch: { worktree: 'D:/fixture/wt/w-working', branch: 'team/w-T-202' } },
  } };
  const worktrees = [
    { path: 'D:/fixture/wt/w-confirm', branch: 'team/w-T-056', head: 'aaa1111', dirty: 2 },
    { path: 'D:/fixture/wt/w-working', branch: 'team/w-T-060', head: 'bbb2222', dirty: 0 },
  ];
  const gitFacts = {
    main: 'main0000',
    branches: {
      'team/w-T-056': { landed: false, changedFiles: 2, head: 'aaa1111' },
      'team/w-T-060': { landed: false, changedFiles: 1, head: 'bbb2222' },
    },
    merged: [], unknownShas: [], worktrees,
  };
  return teamRadar.buildRadar({ status, tickets, legacyBoard, worktrees, gitFacts, now: NOW });
}

const COCKPIT_MODEL = cockpit.buildCockpit(cockpitFixture(), { now: NOW });
const CONFIRM_ID = COCKPIT_MODEL.lanes.find((lane) => lane.key === 'confirm').items[0];
assert.ok(CONFIRM_ID, '驾驶舱夹具必须有一条「等你确认」工单');

/* ---------------- mock preloads ---------------- */

const railPreload = path.join(PROFILE, 'rail-preload.js');
fs.writeFileSync(railPreload, `'use strict';
const fixtures = ${JSON.stringify(RAIL_FIXTURES)};
const handlers = {};
window.__push = (name) => { if (handlers.data) handlers.data(Object.assign({}, fixtures[name], { side: 'right' })); };
window.__event = (name, value) => handlers[name] && handlers[name](value);
window.__previews = [];
window.__opens = [];
window.__resizes = [];
window.__ignores = [];
window.pet = {
  assetsDir: ${JSON.stringify(path.join(ROOT, 'assets').replace(/\\/g, '/'))},
  send: () => {},
  on: (channel, fn) => { handlers[channel] = fn; return () => {}; },
};
window.charRail = {
  ready: () => {},
  resize: (size) => window.__resizes.push({ w: size.width, h: size.height }),
  ignoreMouse: (ignore) => window.__ignores.push(ignore),
  preview: (target) => window.__previews.push(target),
  open: (target) => window.__opens.push(target),
  summon: () => {},
  leave: () => {},
  pin: () => {},
  unpin: () => {},
  focus: () => {},
  on: (channel, fn) => { handlers[channel] = fn; return () => {}; },
};
`);

const panelPreload = path.join(PROFILE, 'panel-preload.js');
const PANEL_PAYLOAD = {
  config: { appearance: { character: 'auto', scale: 1, sound: 'off', volume: 0, peakMode: 'default', bubbleOn: true, quipsOn: false, snapWindows: false, alwaysOnTop: true }, providers: [] },
  quotaOnly: false, snapshots: {}, ledgers: {}, giftClaims: [], characters: [], availableCharacters: [], character: 'codex',
};
fs.writeFileSync(panelPreload, `'use strict';
const model = ${JSON.stringify(COCKPIT_MODEL)};
const handlers = {};
window.__pushData = (payload) => { if (handlers.data) handlers.data(payload); };
window.__event = (name, value) => handlers[name] && handlers[name](value);
window.__opens = [];
window.complete = () => {};
window.cockpit = {
  read: async () => model,
  ack: async () => ({ model }),
  open: async () => true,
  openAcceptanceDeliverable: async () => true,
};
window.projectPanel = {
  read: async () => ({ tickets: [], org: [], attention: [], engagements: [], worktrees: [], name: 'ai-pet' }),
  copyReference: () => true,
};
window.pet = {
  assetsDir: ${JSON.stringify(path.join(ROOT, 'assets').replace(/\\/g, '/'))},
  send: () => {},
  invoke: async () => ({ project: 'D:/fixture-project' }),
  on: (channel, fn) => { handlers[channel] = fn; return () => {}; },
};
`);

const petPreload = path.join(PROFILE, 'pet-preload.js');
const PET_CONFIG = defaultConfig();
PET_CONFIG.appearance.scale = 1;
PET_CONFIG.appearance.sound = 'off';
PET_CONFIG.appearance.volume = 0;
const PET_CHARACTERS = [
  { id: 'codex', name: '龙娘 · Codex', colors: ['#66547d', '#89739f', '#a294b4'] },
  { id: 'deepseek', name: '鲸鱼娘 · DeepSeek', colors: ['#203170', '#536ba9', '#7b8cb3'] },
  { id: 'zcode', name: 'Zcode 黑狐娘 · 智谱 GLM', colors: ['#363343', '#5a556a', '#8f899c'] },
];
const PET_IMAGES = (() => {
  const dir = path.join(ROOT, 'assets', 'characters');
  return Object.fromEntries(fs.readdirSync(dir)
    .filter((name) => /\.(png|webp|gif)$/i.test(name))
    .map((name) => [name.replace(/\.[^.]+$/, ''), path.join(dir, name).replace(/\\/g, '/')]));
})();
fs.writeFileSync(petPreload, `'use strict';
const handlers = {};
window.__errors = [];
window.__event = (name, value) => {
  for (const fn of handlers[name] || []) {
    try { fn(value); }
    catch (error) { window.__errors.push(String(error && error.stack || error)); }
  }
};
window.pet = {
  assetsDir: ${JSON.stringify(path.join(ROOT, 'assets').replace(/\\/g, '/'))},
  send: () => {},
  invoke: async () => null,
  on: (channel, fn) => { (handlers[channel] || (handlers[channel] = [])).push(fn); return () => {}; },
};
`);

/* ---------------- 截图工具 ---------------- */

async function attachDebugger(win) {
  const dbg = win.webContents.debugger;
  if (!dbg.isAttached()) dbg.attach('1.3');
  await dbg.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  return dbg;
}

async function dpi(dbg, scale) {
  await dbg.sendCommand('Emulation.setDeviceMetricsOverride', {
    width: 0, height: 0, deviceScaleFactor: scale, mobile: false,
  });
}

async function shot(dbg, file) {
  const { data } = await dbg.sendCommand('Page.captureScreenshot', { format: 'png', fromSurface: true });
  fs.writeFileSync(path.join(OUT, file), Buffer.from(data, 'base64'));
}

function newWindow(width, height, preload) {
  const win = new BrowserWindow({
    width, height, show: false, frame: false, skipTaskbar: true, transparent: true,
    webPreferences: {
      preload, contextIsolation: false, nodeIntegration: false, sandbox: false,
      backgroundThrottling: false, spellcheck: false,
    },
  });
  win.setMenu(null);
  win.setOpacity(0);
  return win;
}

// 真实主进程会把值守条窗口拉到渲染层上报的尺寸；这里的离线窗口固定，
// 截图前手动跟一次，避免 150% 下卡片或头像被固定窗口裁掉。
async function fitRail(win) {
  const size = await win.webContents.executeJavaScript(`(() => {
    const rail = document.getElementById('rail');
    return { w: Math.ceil(rail.offsetWidth), h: Math.ceil(rail.offsetHeight) };
  })()`);
  if (size.w < 1 || size.h < 1) return;
  win.setContentSize(size.w, size.h);
  await wait(90);
}

/* ---------------- 值守条：悬停预览 + 卡片标识 + 点击入口 ---------------- */

async function railScenes() {
  const win = newWindow(470, 260, railPreload);
  await win.loadFile(path.join(ROOT, 'src', 'renderer', 'charrail.html'));
  await wait(220);
  win.showInactive();
  const dbg = await attachDebugger(win);
  await win.webContents.executeJavaScript("document.documentElement.style.background = '#dbe3f0'; true");
  const results = [];

  for (const scale of [1, 1.25, 1.5]) {
    await dpi(dbg, scale);
    await win.webContents.executeJavaScript("document.dispatchEvent(new MouseEvent('mouseleave')); window.__event('closing'); window.__previews.length = 0; window.__opens.length = 0; window.__push('alpha'); window.__event('shown'); true");
    await wait(320);
    // 悬停 zcode：角色应是 deepseek（ZCode 的实际模型），而不是宿主名。
    await win.webContents.executeJavaScript("document.querySelector('.host[data-host=\"zcode\"]').dispatchEvent(new MouseEvent('mouseenter')); true");
    await wait(280);
    const hover = await win.webContents.executeJavaScript(`(() => ({
      dpr: devicePixelRatio,
      tip: !document.getElementById('tip').hidden,
      preview: window.__previews.at(-1),
      tipText: document.getElementById('tip').textContent,
      project: document.querySelector('.host[data-host="zcode"]')?.tipEntry?.project,
    }))()`);
    assert.equal(hover.dpr, scale, 'rail DPR ' + scale);
    assert.equal(hover.tip, true, 'rail hover tip must be visible at ' + scale);
    assert.equal(hover.preview?.host, 'zcode');
    assert.equal(hover.preview?.character, 'deepseek');
    assert.equal(hover.project, 'ai-pet · 确认入口');
    assert.match(hover.tipText, /ai-pet · 确认入口/);
    await fitRail(win);
    await shot(dbg, 'rail-hover-ai-pet-' + Math.round(scale * 100) + '.png');

    // 离开先保留 260ms 再还原前台角色。
    const atLeave = await win.webContents.executeJavaScript(`(() => {
      document.querySelector('.host[data-host="zcode"]').dispatchEvent(new MouseEvent('mouseleave'));
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 1, clientY: 1 }));
      return window.__previews.at(-1);
    })()`);
    assert.equal(atLeave?.character, 'deepseek', '离开瞬间不能清掉预览');
    await wait(110);
    assert.equal(await win.webContents.executeJavaScript('window.__previews.at(-1)?.character'), 'deepseek',
      '260ms 缓冲未到不还原');
    await wait(220);
    assert.equal(await win.webContents.executeJavaScript('window.__previews.at(-1) ?? null'), null,
      '260ms 缓冲后恢复前台角色');

    // 确认气泡也要带宿主/项目，点它同样落到「等你确认」。
    if (Math.round(scale * 100) === 125) {
      await win.webContents.executeJavaScript("window.__push('alphaBubble'); true");
      await wait(320);
      const bubble = await win.webContents.executeJavaScript(`(() => {
        const node = document.querySelector('.bubble');
        return {
          text: node?.textContent || '',
          meta: node?.querySelector('.meta')?.textContent || '',
          tone: node?.dataset.tone || '',
          host: node?.dataset.host || '',
          hidden: !node,
        };
      })()`);
      assert.equal(bubble.hidden, false, '确认气泡必须出现在对应宿主上');
      assert.equal(bubble.host, 'zcode');
      assert.equal(bubble.tone, 'confirm');
      assert.match(bubble.text, /T-056/);
      assert.equal(bubble.meta, 'Zcode（智谱 GLM） · ai-pet · 确认入口');
      await fitRail(win);
      await shot(dbg, 'rail-bubble-ai-pet-125.png');
      await win.webContents.executeJavaScript("document.querySelector('.bubble').click(); true");
      const bubbleOpen = await win.webContents.executeJavaScript('window.__opens.at(-1)');
      assert.equal(bubbleOpen?.kind, 'item');
      assert.equal(bubbleOpen?.id, 'T-056');
      assert.equal(bubbleOpen?.lane, 'confirm');
      assert.equal(bubbleOpen?.character, 'deepseek');
      await wait(180);
    }

    // 点击宿主展开工单卡：卡片带宿主/项目；确认工单点击目标带 confirm 泳道。
    await win.webContents.executeJavaScript("document.querySelector('.host[data-host=\"zcode\"]').click(); true");
    await wait(320);
    const card = await win.webContents.executeJavaScript(`(() => {
      const list = document.getElementById('host-list');
      const confirm = list.querySelector('.ticket[data-lane="confirm"]');
      return {
        hidden: list.hidden,
        who: list.querySelector('.who')?.textContent || '',
        project: list.dataset.project,
        host: list.dataset.host,
        ticketProject: confirm?.dataset.project,
        ticketHost: confirm?.dataset.host,
        ticketText: confirm?.textContent || '',
        preview: window.__previews.at(-1),
      };
    })()`);
    assert.equal(card.hidden, false);
    assert.match(card.who, /ai-pet · 确认入口/);
    assert.match(card.who, /Zcode/);
    assert.equal(card.project, 'ai-pet · 确认入口');
    assert.equal(card.host, 'zcode');
    assert.equal(card.ticketProject, 'ai-pet · 确认入口');
    assert.equal(card.ticketHost, 'zcode');
    assert.match(card.ticketText, /等你确认/);
    assert.equal(card.preview?.character, 'deepseek', '点击宿主也保持该角色预览');
    await fitRail(win);
    await shot(dbg, 'rail-card-ai-pet-' + Math.round(scale * 100) + '.png');

    await win.webContents.executeJavaScript("document.querySelector('.ticket[data-lane=\"confirm\"]').click(); true");
    const opened = await win.webContents.executeJavaScript('window.__opens.at(-1)');
    assert.equal(opened?.kind, 'item');
    assert.equal(opened?.id, 'T-056');
    assert.equal(opened?.lane, 'confirm');
    assert.equal(opened?.host, 'zcode');
    assert.equal(opened?.project, 'ai-pet · 确认入口');

    results.push({ scale, dpr: hover.dpr, cardWho: card.who, opened });
  }

  // 第二个项目：同一排宿主换项目名，证明卡片/悬停归属跟项目走。
  await dpi(dbg, 1.25);
  await win.webContents.executeJavaScript("document.dispatchEvent(new MouseEvent('mouseleave')); window.__event('closing'); window.__previews.length = 0; window.__push('beta'); window.__event('shown'); true");
  await wait(320);
  await win.webContents.executeJavaScript("document.querySelector('.host[data-host=\"codex\"]').dispatchEvent(new MouseEvent('mouseenter')); true");
  await wait(280);
  const beta = await win.webContents.executeJavaScript(`(() => ({
    preview: window.__previews.at(-1),
    project: document.querySelector('.host[data-host="codex"]')?.tipEntry?.project,
    tip: document.getElementById('tip').textContent,
  }))()`);
  assert.equal(beta.project, 'ToolPerch · 发布线');
  assert.equal(beta.preview?.host, 'codex');
  assert.equal(beta.preview?.character, 'codex');
  assert.match(beta.tip, /ToolPerch · 发布线/);
  await fitRail(win);
  await shot(dbg, 'rail-hover-toolperch-125.png');

  dbg.detach();
  win.destroy();
  return results;
}

/* ---------------- 驾驶舱：点确认工单直接落到「等你确认」并选中 ---------------- */

async function cockpitScenes() {
  // 生产和这里的窗口起步一致：面板先以 296×400 隐藏创建，内容落地后主进程才拉到最终尺寸。
  // 选中发生在窄窗里，放大后必须靠尺寸监听补定位，否则卡片/操作会被重排顶出视野。
  const win = newWindow(296, 400, panelPreload);
  await win.loadFile(path.join(ROOT, 'src', 'renderer', 'panel.html'));
  await wait(240);
  win.showInactive();
  const dbg = await attachDebugger(win);
  await win.webContents.executeJavaScript("document.documentElement.style.background = '#e7edf7'; window.__pushData(" + JSON.stringify(PANEL_PAYLOAD) + "); true");
  await wait(220);
  await win.webContents.executeJavaScript("document.getElementById('project-view').open = true; true");
  await wait(620);
  const results = [];
  const readState = () => win.webContents.executeJavaScript(`(() => {
    const card = document.querySelector('.cp-card.selected');
    const scroll = document.querySelector('.cp-scroll');
    const lane = card && card.closest('.cp-lane');
    const ack = card && card.querySelector('.cp-ack');
    const ok = card && card.querySelector('.cp-ack-ok');
    const issue = card && card.querySelector('.cp-ack-issue');
    const view = scroll && scroll.getBoundingClientRect();
    const box = card && card.getBoundingClientRect();
    const ackBox = ack && ack.getBoundingClientRect();
    const laneBox = lane && lane.getBoundingClientRect();
    const visible = (r) => !!r && r.bottom > view.top + 1 && r.top < view.bottom - 1;
    return {
      dpr: devicePixelRatio,
      zoom: window.devicePixelRatio,
      cardId: card?.dataset.id,
      cardOpen: !!card?.open,
      lane: lane?.dataset.lane,
      focused: document.activeElement === card?.querySelector('summary'),
      selectors: !!card?.querySelector('summary')?.hasAttribute('aria-current'),
      okVisible: visible(ok?.getBoundingClientRect()),
      issueVisible: visible(issue?.getBoundingClientRect()),
      cardVisible: visible(box),
      laneVisible: visible(laneBox),
      ackInScroll: !!ackBox && ackBox.top >= view.top - 1 && ackBox.bottom <= view.bottom + 1,
      overflow: { scroll: scroll.scrollWidth, client: scroll.clientWidth },
    };
  })()`);
  const verify = (state, label) => {
    assert.equal(state.cardId, CONFIRM_ID.id, 'selected card ' + label);
    assert.equal(state.cardOpen, true, 'selected card must be expanded ' + label);
    assert.equal(state.lane, 'confirm', 'selected card must sit in confirm lane ' + label);
    assert.equal(state.focused, true, 'card summary should receive focus ' + label);
    assert.equal(state.selectors, true, 'aria-current marks the selected card ' + label);
    assert.ok(state.okVisible, '通过按钮必须直接可见 ' + label);
    assert.ok(state.issueVisible, '有问题按钮必须直接可见 ' + label);
    assert.ok(state.laneVisible, '「等你确认」泳道必须在视图内 ' + label);
    assert.ok(state.ackInScroll, '通过/有问题必须在滚动区内完整可见 ' + label);
    assert.ok(state.overflow.scroll <= state.overflow.client + 1, 'no horizontal overflow ' + label);
  };

  for (const scale of [1, 1.25, 1.5]) {
    await dpi(dbg, scale);
    // 同时用 zoom 验证布局不会横向溢出（DPI 只改像素密度，zoom 改 CSS 尺度）。
    win.webContents.setZoomFactor(scale);
    win.setContentSize(296, 400);
    await wait(90);
    // 每档用独立 root 强制重新读一次，避免同一个 project:open 签名把后续档位去重掉。
    await win.webContents.executeJavaScript("window.__event('project:open', " + JSON.stringify({
      root: 'D:/fixture-project-' + Math.round(scale * 100), id: CONFIRM_ID.id, source: CONFIRM_ID.source, lane: 'confirm',
    }) + "); true");
    await wait(300);
    // 模拟主进程在内容落地后把窄窗拉到 560×720；选中卡和按钮必须还在视野内。
    win.setContentSize(560, 720);
    await wait(560);
    const state = await readState();
    verify(state, String(scale));
    await win.webContents.executeJavaScript('document.fonts.ready.then(() => true)');
    await wait(120);
    await shot(dbg, 'cockpit-confirm-' + Math.round(scale * 100) + '.png');
    results.push(state);
  }

  // 同一条入口/同一个目标：用户把卡片折叠后再点一次值守条卡，必须重新展开并滚回操作区，
  // 不能因为 project:open 签名相同就直接忽略。
  win.webContents.setZoomFactor(1);
  await dpi(dbg, 1);
  win.setContentSize(560, 720);
  await wait(220);
  const sameTarget = {
    root: 'D:/fixture-project-150', id: CONFIRM_ID.id, source: CONFIRM_ID.source, lane: 'confirm',
  };
  await win.webContents.executeJavaScript("document.querySelector('.cp-card.selected').open = false; true");
  await wait(120);
  assert.equal(await win.webContents.executeJavaScript("!!document.querySelector('.cp-card.selected')?.open"), false,
    'card should be collapsed before re-open');
  await win.webContents.executeJavaScript("window.__event('project:open', " + JSON.stringify(sameTarget) + "); true");
  await wait(500);
  const again = await readState();
  verify(again, 'same-target');
  results.push({ ...again, reopen: true });

  win.webContents.setZoomFactor(1);
  dbg.detach();
  win.destroy();
  return results;
}

/* ---------------- 主宠：预览角色与恢复前台角色 ---------------- */

async function petScenes() {
  const win = newWindow(320, 320, petPreload);
  await win.loadFile(path.join(ROOT, 'src', 'renderer', 'pet.html'));
  await wait(260);
  win.showInactive();
  const dbg = await attachDebugger(win);
  await win.webContents.executeJavaScript("document.documentElement.style.background = '#e7edf7'; true");
  const results = [];

  for (const scale of [1, 1.25, 1.5]) {
    const size = geometry.windowSize(scale);
    win.setContentSize(size.width, size.height);
    await dpi(dbg, scale);
    const config = JSON.parse(JSON.stringify(PET_CONFIG));
    config.appearance.scale = scale;
    const payload = {
      config, snapshots: {}, ledgers: {}, activity: {}, character: 'codex', portrait: null,
      characters: PET_CHARACTERS, characterImages: PET_IMAGES, notifications: [], usageRates: {},
      quotaProviderIds: [], activeProviders: [], giftClaims: [], colors: ['#66547d', '#89739f', '#a294b4'],
      quotaRoute: null, why: '证据夹具',
    };
    await win.webContents.executeJavaScript("window.__event('char-preview', null); window.__event('data', " + JSON.stringify(payload) + "); true");
    await wait(420);
    const base = await win.webContents.executeJavaScript(`(() => ({
      src: document.getElementById('char-img').getAttribute('src') || '',
      preview: document.getElementById('root').dataset.preview || '',
      dpr: devicePixelRatio,
      errors: window.__errors || [],
    }))()`);
    assert.deepEqual(base.errors, [], 'pet renderer errors');
    assert.match(base.src, /codex\.png$/i, JSON.stringify(base));
    assert.equal(base.preview, '');
    await shot(dbg, 'pet-foreground-codex-' + Math.round(scale * 100) + '.png');

    // 悬停值守条 zcode 宿主 → 主宠立绘临时切到 DeepSeek，离开再恢复 Codex。
    await win.webContents.executeJavaScript("window.__event('char-preview', { host: 'zcode', character: 'deepseek', label: 'Zcode（智谱 GLM）' }); true");
    await wait(420);
    const previewed = await win.webContents.executeJavaScript(`(() => ({
      src: document.getElementById('char-img').getAttribute('src') || '',
      prev: document.getElementById('char-prev').getAttribute('src') || '',
      preview: document.getElementById('root').dataset.preview || '',
      color: getComputedStyle(document.documentElement).getPropertyValue('--line').trim(),
    }))()`);
    assert.match(previewed.src, /deepseek-classic\.png$/i);
    assert.equal(previewed.preview, 'deepseek');
    assert.equal(previewed.color, '#203170');
    await shot(dbg, 'pet-preview-deepseek-' + Math.round(scale * 100) + '.png');

    await win.webContents.executeJavaScript("window.__event('char-preview', null); true");
    await wait(420);
    const restored = await win.webContents.executeJavaScript(`(() => ({
      src: document.getElementById('char-img').getAttribute('src') || '',
      preview: document.getElementById('root').dataset.preview || '',
      color: getComputedStyle(document.documentElement).getPropertyValue('--line').trim(),
    }))()`);
    assert.match(restored.src, /codex\.png$/i);
    assert.equal(restored.preview, '');
    assert.equal(restored.color, '#66547d');
    await shot(dbg, 'pet-restored-codex-' + Math.round(scale * 100) + '.png');
    results.push({ scale, base, previewed, restored });
  }

  dbg.detach();
  win.destroy();
  return results;
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const rails = await railScenes();
  const panels = await cockpitScenes();
  const pets = await petScenes();
  console.log(JSON.stringify({
    railScenes: rails,
    cockpitScenes: panels.map((scene) => ({ dpr: scene.dpr, lane: scene.lane, card: scene.cardId })),
    petScenes: pets.map((scene) => ({ scale: scene.scale, preview: scene.previewed.src.split('/').pop(), restored: scene.restored.src.split('/').pop() })),
  }, null, 2));
  app.quit();
}

app.whenReady().then(main).catch((error) => {
  console.error(error);
  app.exit(1);
});
