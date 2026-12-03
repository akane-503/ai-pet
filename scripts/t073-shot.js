'use strict';
/*
 * T-073 离屏证据：ziagent 小气泡/悬停卡显示时主气泡让位。
 *
 * 真实 pet.html + pet.js、charrail.html + charrail.js 各开一个 BrowserWindow，
 * 用 mock 桥 + 本脚本里的协调器复现主进程的让位/排队逻辑；截取两个窗口后拼到同一张
 * 桌面底图上，输出 before / after 对比。
 *
 * 覆盖：hover 卡、pin 工单卡、事件泡排队、主气泡补显、长文本、多宿主、100/125/150% DPI。
 *
 * 用法：
 *   node_modules/electron/dist/electron.exe scripts/t073-shot.js
 * 输出：docs/evidence/T-073/*.png + summary.json
 */
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const geometry = require('../src/shared/geometry');
const bubbleYield = require('../src/shared/bubble-yield');
const { defaultConfig } = require('../src/main/config');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'docs', 'evidence', 'T-073');
const ASSETS = path.join(ROOT, 'assets').replace(/\\/g, '/');
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-t073-shot-'));
const PRELOAD = path.join(PROFILE, 'mock-preload.js');
const COMPOSITE_HTML = path.join(PROFILE, 'composite.html');
const WAIT = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const LONG_TITLE = '更新本机桌宠的五张常驻立绘并核对新版本保留当前模型';
const LONG_GAP = '安装包签名还没在本机验证；换目录安装会清掉现有安装，需要先确认备份路径';

fs.mkdirSync(OUT, { recursive: true });

/* ---------------- mock 桥：两个渲染层共用一套 preload ---------------- */
fs.writeFileSync(PRELOAD, `'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const assetsDir = ${JSON.stringify(ASSETS)};
const on = (prefix, ch, fn) => {
  const h = (_e, payload) => { if (typeof fn === 'function') fn(payload); };
  ipcRenderer.on(prefix + ch, h);
  return () => ipcRenderer.removeListener(prefix + ch, h);
};
contextBridge.exposeInMainWorld('pet', {
  assetsDir,
  send: (ch, payload) => ipcRenderer.send('t073:pet-in', { ch, payload }),
  invoke: async () => null,
  on: (ch, fn) => on('t073:pet-out:', ch, fn),
});
contextBridge.exposeInMainWorld('charRail', {
  ready: () => ipcRenderer.send('t073:rail-in', { ch: 'ready' }),
  resize: (size) => ipcRenderer.send('t073:rail-in', { ch: 'resize', payload: size }),
  ignoreMouse: (ignore) => ipcRenderer.send('t073:rail-in', { ch: 'ignore', payload: !!ignore }),
  overlay: (state) => ipcRenderer.send('t073:rail-in', {
    ch: 'overlay',
    payload: { tip: !!(state && state.tip), list: !!(state && state.list), event: !!(state && state.event) },
  }),
  summon: () => ipcRenderer.send('t073:rail-in', { ch: 'summon' }),
  leave: () => ipcRenderer.send('t073:rail-in', { ch: 'leave' }),
  pin: () => ipcRenderer.send('t073:rail-in', { ch: 'pin' }),
  unpin: () => ipcRenderer.send('t073:rail-in', { ch: 'unpin' }),
  focus: () => {},
  preview: () => {},
  open: () => {},
  on: (ch, fn) => on('t073:rail-out:', ch, fn),
});
`);

/* ---------------- 证据夹具 ---------------- */
const NOW = Date.now();
const CHARACTER_IMAGES = {
  codex: path.join(ROOT, 'assets', 'characters', 'codex.png'),
  zcode: path.join(ROOT, 'assets', 'characters', 'zcode.png'),
  deepseek: path.join(ROOT, 'assets', 'characters', 'deepseek-classic.png'),
  'deepseek-classic': path.join(ROOT, 'assets', 'characters', 'deepseek-classic.png'),
  claude: path.join(ROOT, 'assets', 'characters', 'claude.png'),
  gemini: path.join(ROOT, 'assets', 'characters', 'gemini.png'),
  grok: path.join(ROOT, 'assets', 'characters', 'grok.png'),
};
function face(character) {
  return CHARACTER_IMAGES[character] || CHARACTER_IMAGES.codex;
}
function ticket(id, title, lane, over = {}) {
  return {
    id, source: 'pm', title, lane,
    laneLabel: { working: '进行中', confirm: '等你确认', review: '待验收', blocked: '卡住' }[lane] || lane,
    needsHuman: lane === 'confirm', worktree: 'w-t073-evidence',
    lastActivityAt: new Date(NOW - 120000).toISOString(), ...over,
  };
}
function entry(host, character, label, state, over = {}) {
  const tickets = over.tickets || [ticket('T-073', '小气泡显示时主气泡让位', 'working')];
  return {
    host, character, label, state,
    stateLabel: { working: '在做', blocked: '可能卡住', confirm: '等你确认', idle: '最近活跃' }[state] || state,
    harness: over.harness || host,
    harnessLabel: over.harnessLabel || label,
    project: over.project || 'ai-pet',
    session: over.session || 'T-073 · 主气泡让位',
    sessionLabel: over.sessionLabel || 'T-073 · 主气泡让位',
    parentSession: '',
    observedModel: over.observedModel || '',
    observedModelLabel: over.observedModelLabel || '未知',
    observedModelSource: over.observedModelSource || '',
    observedAt: over.observedAt || '',
    harnessModel: over.harnessModel || '',
    quotaSource: over.quotaSource || '',
    quotaSourceLabel: over.quotaSourceLabel || '',
    reason: over.reason || '',
    count: tickets.length,
    extra: Math.max(0, tickets.length - 1),
    confirmCount: tickets.filter((t) => t.lane === 'confirm').length,
    pendingCount: tickets.filter((t) => t.lane === 'confirm' || t.lane === 'review').length,
    chip: tickets[0] ? { id: tickets[0].id, source: 'pm', title: tickets[0].title } : null,
    worktree: 'w-t073-evidence',
    lastActivityAt: tickets[0] ? tickets[0].lastActivityAt : '',
    lastActivityLabel: '2 分钟前',
    quota: {
      state: over.quotaState || (over.percent === null ? 'unknown' : 'ok'),
      percent: over.percent === undefined ? 82 : over.percent,
      headroom: over.percent === undefined ? 0.82 : (over.percent === null ? null : over.percent / 100),
      free: !!over.free,
      note: over.note || '7 天已用 18%',
      availability: over.availability || '',
      model: over.observedModel || 'gpt-5-codex',
      modelLabel: over.observedModelLabel || '未知',
      observedModel: over.observedModel || '',
      observedModelSource: over.observedModelSource || '',
      harnessModel: over.harnessModel || '',
      source: over.quotaSource || '',
      sourceLabel: over.quotaSourceLabel || '',
      ratePerHour: null,
      rateLabel: '',
      amountLabel: over.amountLabel || '',
    },
    tickets,
    workingCount: tickets.filter((t) => t.lane === 'working').length,
    blockedCount: tickets.filter((t) => t.lane === 'blocked').length,
    reviewCount: tickets.filter((t) => t.lane === 'review').length,
  };
}

function railModel(over = {}) {
  const codex = entry('codex', 'codex', 'Codex', 'working', {
    tickets: [ticket('T-073', LONG_TITLE, 'confirm')],
    harness: 'codex', harnessLabel: 'Codex',
    observedModel: 'gpt-5-codex', observedModelLabel: 'GPT-5 Codex',
    observedAt: new Date(NOW - 120000).toISOString(),
    quotaSource: 'codex-official', quotaSourceLabel: 'Codex 官方额度',
    percent: 82, note: '7 天已用 18%',
  });
  const zcode = entry('zcode', 'zcode', 'ZCode', 'idle', {
    tickets: [],
    harness: 'zcode', harnessLabel: 'ZCode',
    observedModel: 'deepseek-flash', observedModelLabel: 'DeepSeek Flash',
    observedAt: new Date(NOW - 120000).toISOString(),
    percent: null, quotaState: 'unknown', note: '', availability: '未绑定额度源',
    stateLabel: '最近活跃',
  });
  const dsh = entry('dsh', 'deepseek', 'DSH', 'working', {
    tickets: [ticket('T-072', '修复主气泡与 ziagent 悬停卡重叠', 'blocked', { gap: LONG_GAP })],
    observedModel: 'deepseek-flash', observedModelLabel: 'DeepSeek Flash',
    observedAt: new Date(NOW - 300000).toISOString(),
    quotaSource: 'deepseek', quotaSourceLabel: 'DeepSeek 官方', percent: 64,
  });
  const claude = entry('claude', 'claude', 'Claude Code', 'idle', {
    tickets: [ticket('T-071', '本机更新子智能体收起按钮', 'review')],
    percent: null, quotaState: 'unknown', availability: '未绑定额度源',
    observedModel: 'claude-sonnet', observedModelLabel: 'Claude Sonnet',
  });
  const gemini = entry('gemini', 'gemini', 'Gemini', 'idle', {
    tickets: [], percent: 45, quotaSource: 'gemini', quotaSourceLabel: 'Gemini 官方',
    observedModel: 'gemini-2.5-pro', observedModelLabel: 'Gemini 2.5 Pro',
  });
  const entries = [codex, zcode, dsh, claude, gemini];
  return {
    generatedAt: new Date(NOW).toISOString(),
    project: { name: 'ai-pet' },
    mode: 'always',
    entries,
    collapsed: entries.slice(0, 3),
    expanded: entries.slice(0, 6),
    more: { collapsed: Math.max(0, entries.length - 3), expanded: Math.max(0, entries.length - 6) },
    relevant: entries.slice(0, 3),
    relevantMore: 0,
    roster: entries,
    rosterMore: 0,
    characterImages: CHARACTER_IMAGES,
    totals: { hosts: entries.length, working: 2, blocked: 1, confirm: 1 },
    bubbles: over.bubbles || [],
    currentCharacter: 'codex',
    side: over.side || 'left',
  };
}
const EVENT_BUBBLE = {
  key: 't073-event', host: 'zcode', hostLabel: 'ZCode', character: 'zcode',
  kind: 'submitted', type: 'submitted', label: '等你确认', priority: 2,
  text: 'T-073 完成，等你确认', title: 'T-073 验收有缺口：' + LONG_GAP,
  itemId: 'T-073', source: 'pm', lane: 'confirm', providerId: '',
  createdAt: NOW, expiresAt: NOW + 60000,
};

function petPayload(scale, { rate = true, bubbleOn = true } = {}) {
  const config = defaultConfig();
  config.appearance.scale = scale;
  config.appearance.bubbleOn = bubbleOn;
  config.appearance.bubbleSeconds = 5;
  config.appearance.quipsOn = false;
  config.appearance.charRailOn = true;
  config.appearance.charRailMode = 'always';
  const provider = { id: 'newapi', name: 'chat.ekti.cc', type: 'newapi', enabled: true, baseUrl: 'https://chat.ekti.cc', character: 'codex' };
  config.providers = [provider];
  const data = {
    config,
    snapshots: {
      newapi: {
        providerId: 'newapi', type: 'newapi', name: 'chat.ekti.cc', ok: true, at: NOW,
        kind: 'balance', currency: 'USD', balance: 123.45, windows: [], stale: false,
        lines: ['chat.ekti.cc 余额 $123.45'], extra: {},
      },
    },
    ledgers: {}, activity: {}, character: 'codex', portrait: null,
    characters: [{ id: 'codex', name: 'Codex', colors: ['#66547d', '#89739f', '#a294b4'] }],
    characterImages: CHARACTER_IMAGES,
    quotaProviderIds: ['newapi'], activeProviders: ['newapi'],
    usageRates: rate ? {
      newapi: {
        kind: 'money', perHour: 91.9, currency: 'USD', label: '',
        expiresAt: NOW + 3600000, elapsedMs: 15 * 60000, lastConsumptionAt: NOW,
      },
    } : {},
    quotaRoute: { mode: 'matched', id: 'newapi', label: 'chat.ekti.cc', tool: 'codex' },
    notifications: [], giftClaims: [], colors: ['#66547d', '#89739f', '#a294b4'], why: 'T-073 evidence',
  };
  return data;
}

/* ---------------- 主进程协调器（复现 main.js T-073 让位逻辑） ---------------- */
let petWin = null, railWin = null, compositeWin = null;
let petDebugger = null, railDebugger = null;
let forwardOverlay = true;
let overlay = bubbleYield.overlayState(null);
let railBubbles = [];
let deferred = [];
let railSize = { width: 360, height: 240 };
let petBubbleState = { open: false, mode: '' };
let railModelState = null;
let petScale = 1.25;
let petBounds = { x: -1800, y: -1200 };
const consoleErrors = [];
const log = [];
const results = [];

function railData() {
  if (!railModelState) return;
  railModelState.bubbles = railBubbles;
  railWin.webContents.send('t073:rail-out:data', railModelState);
}
function sendPetOverlay(force = false) {
  if (!forwardOverlay || !petWin || petWin.isDestroyed()) return;
  petWin.webContents.send('t073:pet-out:charrail-overlay', { ...overlay, force: !!force });
}
function deferRailBubbles(list) {
  const seen = new Set(deferred.map((bubble) => bubble && bubble.key));
  for (const bubble of list || []) {
    if (!bubble || !bubble.key || seen.has(bubble.key)) continue;
    seen.add(bubble.key);
    deferred.push(bubble);
  }
}
function showNextDeferred() {
  if (!deferred.length || overlay.cards) return;
  const bubble = deferred.shift();
  if (!bubble) return;
  railBubbles = [{ ...bubble, expiresAt: Date.now() + 60000 }];
  if (!overlay.event) overlay = bubbleYield.overlayState({ ...overlay, event: true });
  railData();
  sendPetOverlay();
}
function setOverlay(input, options = {}) {
  const prev = overlay;
  let next = bubbleYield.overlayState(input);
  const cardsClosed = prev.cards && !next.cards;
  const eventEnded = prev.event && !next.event && !next.cards;
  const chain = (cardsClosed || eventEnded) && !next.event && deferred.length > 0;
  if (chain) next = bubbleYield.overlayState({ ...next, event: true });
  if (bubbleYield.sameOverlay(prev, next)) {
    if (chain && eventEnded) setTimeout(showNextDeferred, 300);
    if (next.open && options.force) sendPetOverlay(true);
    return;
  }
  overlay = next;
  sendPetOverlay(!!options.force);
  if (next.cards && !prev.cards) {
    if (railBubbles.length) {
      deferRailBubbles(railBubbles);
      railBubbles = [];
      railData();
    }
  } else if (cardsClosed && chain) {
    showNextDeferred();
  } else if (eventEnded) {
    setTimeout(showNextDeferred, 300);
  }
}
function resetOverlay() {
  deferred = [];
  railBubbles = [];
  overlay = bubbleYield.overlayState(null);
  if (railModelState) railData();
  if (petWin && !petWin.isDestroyed()) {
    // 归零时不受 forwardOverlay 影响，避免上一场的让位状态遗留到下一场。
    petWin.webContents.send('t073:pet-out:charrail-overlay', {
      open: false, cards: false, event: false, tip: false, list: false, kinds: [],
    });
  }
}

ipcMain.on('t073:pet-in', (_event, message) => {
  if (!message || typeof message !== 'object') return;
  if (message.ch === 'pet:bubble') {
    petBubbleState = { open: !!(message.payload && message.payload.open), mode: message.payload && message.payload.mode || '' };
    log.push({ at: Date.now(), channel: 'pet:bubble', ...petBubbleState });
    if (forwardOverlay && overlay.open && petBubbleState.open) {
      // 极端同显兜底：渲染层已收到让位却还开着，主进程再催一次。
      sendPetOverlay(true);
    }
  }
});
ipcMain.on('t073:rail-in', (_event, message) => {
  if (!message || typeof message !== 'object') return;
  if (message.ch === 'resize') {
    const next = message.payload || {};
    railSize = { width: Math.max(1, Math.round(next.width || 0)), height: Math.max(1, Math.round(next.height || 0)) };
    layoutRail();
    return;
  }
  if (message.ch === 'overlay') {
    log.push({ at: Date.now(), overlay: message.payload, before: overlay });
    setOverlay(message.payload);
  }
  if (message.ch === 'ready' && railModelState) railData();
});

/* ---------------- 窗口与截图 ---------------- */
function createPetWindow() {
  const size = geometry.windowSize(petScale);
  petWin = new BrowserWindow({
    width: size.width, height: size.height, x: petBounds.x, y: petBounds.y,
    show: false, frame: false, skipTaskbar: true, transparent: true, focusable: false,
    webPreferences: { preload: PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false },
  });
  petWin.setMenu(null);
  petWin.setOpacity(0);
  return petWin.loadFile(path.join(ROOT, 'src', 'renderer', 'pet.html'));
}
function createRailWindow() {
  railWin = new BrowserWindow({
    width: railSize.width, height: railSize.height, x: petBounds.x - 420, y: petBounds.y,
    show: false, frame: false, skipTaskbar: true, transparent: true, focusable: false,
    webPreferences: { preload: PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false },
  });
  railWin.setMenu(null);
  railWin.setOpacity(0);
  return railWin.loadFile(path.join(ROOT, 'src', 'renderer', 'charrail.html'));
}
function layoutRail() {
  if (!railWin || railWin.isDestroyed() || !petWin || petWin.isDestroyed()) return;
  const size = geometry.windowSize(petScale);
  const pet = { x: petBounds.x + size.padding, y: petBounds.y + size.padding, width: size.base, height: size.base };
  const area = { x: -2000, y: -2000, width: 4000, height: 4000 };
  const place = geometry.charRailPlace(pet, area, railSize, 2);
  railWin.setBounds({ x: place.x, y: place.y, width: railSize.width, height: railSize.height });
  railWin.__side = place.side;
}
async function setScale(scale) {
  petScale = scale;
  const size = geometry.windowSize(scale);
  petWin.setContentSize(size.width, size.height);
  petDebugger = petDebugger || petWin.webContents.debugger;
  if (!petDebugger.isAttached()) petDebugger.attach('1.3');
  await petDebugger.sendCommand('Emulation.setDeviceMetricsOverride', { width: 0, height: 0, deviceScaleFactor: scale, mobile: false });
  railDebugger = railDebugger || railWin.webContents.debugger;
  if (!railDebugger.isAttached()) railDebugger.attach('1.3');
  await railDebugger.sendCommand('Emulation.setDeviceMetricsOverride', { width: 0, height: 0, deviceScaleFactor: scale, mobile: false });
  layoutRail();
  await WAIT(250);
}
async function emit(channel, payload) {
  if (channel.startsWith('pet:')) petWin.webContents.send('t073:pet-out:' + channel.slice(4), payload);
  else railWin.webContents.send('t073:rail-out:' + channel.slice(5), payload);
}
async function petJs(code) { return petWin.webContents.executeJavaScript(code, true); }
async function railJs(code) { return railWin.webContents.executeJavaScript(code, true); }

async function captureToPng(win) {
  win.webContents.invalidate();
  await WAIT(120);
  return win.webContents.capturePage();
}
async function composite(name, caption, shots) {
  const images = [];
  for (const shot of shots) {
    const image = await captureToPng(shot.win);
    const size = image.getSize();
    images.push({
      data: image.toPNG().toString('base64'), width: shot.width, height: shot.height,
      x: shot.x, y: shot.y, size,
    });
  }
  const html = `<!doctype html><meta charset="utf-8"><style>
    html,body{margin:0;width:1100px;height:720px;overflow:hidden;background:
      radial-gradient(900px 520px at 72% 30%, #6a4b9c 0%, #3c2a67 48%, #221a3f 100%);
      font-family:"Microsoft YaHei UI","Segoe UI",sans-serif;color:#fff;}
    .grain{position:absolute;inset:0;background:
      radial-gradient(1px 1px at 12% 18%,rgba(255,255,255,.25),transparent),
      radial-gradient(1px 1px at 78% 62%,rgba(255,255,255,.18),transparent),
      radial-gradient(2px 2px at 44% 86%,rgba(255,255,255,.12),transparent);}
    .caption{position:absolute;left:22px;top:16px;z-index:5;max-width:760px;
      padding:8px 14px;border-radius:12px;background:rgba(16,12,30,.62);
      border:1px solid rgba(255,255,255,.18);font-size:15px;line-height:22px;}
    .caption b{color:#ffd76a}.caption span{display:block;font-size:12px;color:#c9c2df;margin-top:2px}
    img.win{position:absolute;z-index:2;image-rendering:auto;}
  </style><div class="grain"></div><div class="caption"><b>${caption.title}</b><span>${caption.note}</span></div>
  ${images.map((img) => `<img class="win" style="left:${img.x}px;top:${img.y}px;width:${img.width}px;height:${img.height}px" src="data:image/png;base64,${img.data}">`).join('')}`;
  fs.writeFileSync(COMPOSITE_HTML, html);
  if (!compositeWin) {
    compositeWin = new BrowserWindow({ width: 1100, height: 720, show: false, frame: false, transparent: false });
  }
  await compositeWin.loadFile(COMPOSITE_HTML);
  compositeWin.setOpacity(0);
  compositeWin.showInactive();
  await WAIT(220);
  compositeWin.webContents.invalidate();
  await WAIT(120);
  const image = await compositeWin.webContents.capturePage();
  // 系统 DPI 2x 时 capturePage 会是 2200×1440；证据图按画布逻辑尺寸落盘，避免 20MB 级 PNG。
  const output = typeof image.resize === 'function'
    ? image.resize({ width: 1100, height: 720, quality: 'best' }) : image;
  fs.writeFileSync(path.join(OUT, name + '.png'), output.toPNG());
  compositeWin.hide();
}

function layoutForComposite(scale) {
  const size = geometry.windowSize(scale);
  const petX = Math.round(1100 - size.width - 18);
  const petY = Math.round(720 - size.height - 12);
  const railX = Math.max(12, Math.round(petX - railSize.width + 170));
  const railY = Math.max(48, Math.round(petY + size.height - railSize.height - 2));
  return {
    pet: { win: petWin, x: petX, y: petY, width: size.width, height: size.height },
    rail: { win: railWin, x: railX, y: railY, width: railSize.width, height: railSize.height },
  };
}

async function hideRailCards() {
  await railJs(`document.dispatchEvent(new MouseEvent('mouseleave'));
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 1, clientY: 1 })); true`);
  await WAIT(360);
}
async function hoverCodex() {
  await railJs(`(() => {
    const node = document.querySelector('.host[data-host="codex"]');
    const r = node.getBoundingClientRect();
    node.dispatchEvent(new MouseEvent('mouseenter'));
    document.dispatchEvent(new MouseEvent('mousemove', {
      clientX: Math.round((r.left + r.right) / 2), clientY: Math.round((r.top + r.bottom) / 2),
    }));
    return true;
  })()`);
  await WAIT(280);
}
async function clickCodex() {
  await railJs("document.querySelector('.host[data-host=\"codex\"]').click(); true");
  await WAIT(340);
}
async function resetScene({ dpi, rate = true, bubbleOn = true }) {
  forwardOverlay = false;
  await hideRailCards();
  // 模拟值守条真正收起再出现：清掉上一场 pin 住的 selected / 展开态。
  railWin.webContents.send('t073:rail-out:closing');
  await WAIT(80);
  railWin.webContents.send('t073:rail-out:shown');
  resetOverlay();
  petWin.webContents.send('t073:pet-out:cmd', { name: 'hide' });
  railModelState = railModel();
  railData();
  petWin.webContents.send('t073:pet-out:data', petPayload(dpi, { rate, bubbleOn }));
  await WAIT(360);
  if (!rate) petWin.webContents.send('t073:pet-out:cmd', { name: 'bubble' });
  await WAIT(320);
}
function mainRailState() {
  return { overlay, deferred: deferred.length, railBubbles: railBubbles.length,
    modelBubbles: railModelState && Array.isArray(railModelState.bubbles) ? railModelState.bubbles.length : null };
}
async function railState() {
  return railJs(`(() => {
    const tip = document.getElementById('tip');
    const list = document.getElementById('host-list');
    const bubble = document.querySelector('#bubbles .bubble');
    return { tip: !tip.hidden, list: !list.hidden, event: !!bubble,
      tipText: tip.textContent, listText: list.textContent, eventText: bubble?.textContent || '',
      dbg: window.__t073RailDbg ? window.__t073RailDbg() : null };
  })()`);
}
async function petState() {
  return petJs(`(() => {
    const bubble = document.getElementById('bubble');
    return { open: bubble.classList.contains('open'), yielding: bubble.classList.contains('yielding'),
      visible: getComputedStyle(bubble).visibility, mode: bubble.className,
      l1: document.getElementById('l1').textContent, l2: document.getElementById('l2').textContent,
      l3: document.getElementById('l3').textContent,
      dbg: window.__t073Dbg ? window.__t073Dbg() : null };
  })()`);
}

/* ---------------- 场景 ---------------- */
async function scene(scale) {
  const tag = Math.round(scale * 100);
  await setScale(scale);

  // A. hover 卡：before = 主气泡还在（重叠）；after = 让位。
  await resetScene({ dpi: scale, rate: true });
  await hoverCodex();
  const beforeRail = await railState();
  const beforePet = await petState();
  if (!beforeRail.tip || !beforePet.open) throw new Error('hover before missing: ' + JSON.stringify({ beforeRail, beforePet }));
  await composite('t073-hover-before-' + tag, {
    title: 'BEFORE · ' + tag + '% DPI · 主气泡压住悬停卡',
    note: '旧的同显行为：ziagent 悬停卡与桌宠消耗速度气泡同时出现，文字被盖住。',
  }, [layoutForComposite(scale).rail, layoutForComposite(scale).pet]);

  forwardOverlay = true;
  sendPetOverlay();
  await WAIT(300);
  const afterRail = await railState();
  const afterPet = await petState();
  if (!afterRail.tip || afterPet.open || !afterPet.yielding) throw new Error('hover after not yielding: ' + JSON.stringify({ afterRail, afterPet }));
  await composite('t073-hover-after-' + tag, {
    title: 'AFTER · ' + tag + '% DPI · 悬停卡期间主气泡让位',
    note: '悬停卡完整可读；主气泡收起并保持不可见，卡片收起后再恢复。',
  }, [layoutForComposite(scale).rail, layoutForComposite(scale).pet]);

  // B. 卡片期间来的事件气泡排队，卡片收起后补显。
  petWin.webContents.send('t073:pet-out:notify', {
    id: 't073-notice-' + tag, kind: 'team', title: 'T-073 验收通知',
    body: '主气泡让位已就绪，卡片收起后补显这条事件。', link: null, claimKey: null, ts: Date.now(),
  });
  await WAIT(240);
  const queuedPet = await petState();
  if (queuedPet.open) throw new Error('event notice leaked while card open: ' + JSON.stringify(queuedPet));
  await hideRailCards();
  await WAIT(420);
  const queuedRail = await railState();
  const queuedAfter = await petState();
  if (!queuedAfter.open || !queuedAfter.l1.includes('T-073')) {
    throw new Error('queued notice missing: ' + JSON.stringify({ beforeRail, afterRail, queuedRail, queuedAfter }));
  }
  await composite('t073-event-after-card-' + tag, {
    title: 'AFTER · ' + tag + '% DPI · 卡片收起后补显事件气泡',
    note: '卡片期间到达的验收通知没有丢，收起后按队列显示。',
  }, [layoutForComposite(scale).rail, layoutForComposite(scale).pet]);

  // C. 卡片前的信息主气泡恢复。
  petWin.webContents.send('t073:pet-out:cmd', { name: 'hide' });
  await WAIT(200);
  petWin.webContents.send('t073:pet-out:data', petPayload(scale, { rate: false }));
  await WAIT(220);
  petWin.webContents.send('t073:pet-out:cmd', { name: 'bubble' });
  await WAIT(320);
  const infoBefore = await petState();
  if (!infoBefore.open) throw new Error('info bubble missing before card: ' + JSON.stringify(infoBefore));
  await hoverCodex();
  forwardOverlay = true;
  sendPetOverlay();
  await WAIT(260);
  const infoHidden = await petState();
  if (infoHidden.open) throw new Error('info bubble did not yield: ' + JSON.stringify(infoHidden));
  await hideRailCards();
  await WAIT(420);
  const infoRestored = await petState();
  if (!infoRestored.open) throw new Error('info bubble did not restore: ' + JSON.stringify({ infoBefore, infoHidden, infoRestored }));
  await composite('t073-info-restored-' + tag, {
    title: 'AFTER · ' + tag + '% DPI · 卡片收起后恢复主气泡',
    note: '悬停卡收起后，卡片出现前的额度主气泡恢复显示。',
  }, [layoutForComposite(scale).rail, layoutForComposite(scale).pet]);

  // C2. 气泡超时：卡片期间排队的短暂状态提示在收起后显示，并按自己的秒数收起。
  await hoverCodex();
  forwardOverlay = true;
  sendPetOverlay();
  await WAIT(260);
  petWin.webContents.send('t073:pet-out:cmd', {
    name: 'say', seconds: 1, restoreInfo: false,
    lines: [{ t: '气泡超时验证', s: 'A' }, { t: '1 秒后自动收起', s: 'S' }, { t: '', s: 'C' }],
  });
  await WAIT(220);
  const timeoutQueued = await petState();
  if (timeoutQueued.open) throw new Error('timeout say leaked while card open: ' + JSON.stringify(timeoutQueued));
  await hideRailCards();
  await WAIT(420);
  const timeoutShown = await petState();
  if (!timeoutShown.open || !timeoutShown.l1.includes('气泡超时')) {
    throw new Error('queued say missing after card: ' + JSON.stringify(timeoutShown));
  }
  await WAIT(1200);
  const timeoutGone = await petState();
  if (timeoutGone.open) throw new Error('say bubble did not time out: ' + JSON.stringify(timeoutGone));

  // D. pin 工单卡：同样让位，且卡片本身完整。
  await resetScene({ dpi: scale, rate: true });
  await clickCodex();
  forwardOverlay = true;
  sendPetOverlay();
  await WAIT(300);
  const pinRail = await railState();
  const pinPet = await petState();
  if (!pinRail.list || pinPet.open) throw new Error('pin list did not yield: ' + JSON.stringify({ pinRail, pinPet }));
  await composite('t073-pin-after-' + tag, {
    title: 'AFTER · ' + tag + '% DPI · pin 工单卡期间主气泡让位',
    note: '点击头像 pin 住的工单卡同样让主气泡；多宿主、长标题保留。',
  }, [layoutForComposite(scale).rail, layoutForComposite(scale).pet]);

  results.push({ scale, before: { rail: beforeRail, pet: beforePet }, after: { rail: afterRail, pet: afterPet },
    queued: { rail: queuedRail, pet: queuedAfter }, infoRestored, pin: { rail: pinRail, pet: pinPet },
    timeout: { queued: timeoutQueued, shown: timeoutShown, gone: timeoutGone } });
}

async function railEventScene() {
  // E. 值守条自己事件气泡：卡片期间不渲染，卡片收起后补显。
  await setScale(1.25);
  forwardOverlay = true;
  await hideRailCards();
  // 清掉上一场 pin 住的 selected / 展开态，否则事件气泡会被工单卡压住。
  railWin.webContents.send('t073:rail-out:closing');
  await WAIT(80);
  railWin.webContents.send('t073:rail-out:shown');
  await WAIT(80);
  resetOverlay();
  railModelState = railModel({ bubbles: [EVENT_BUBBLE] });
  railBubbles = [{ ...EVENT_BUBBLE, expiresAt: Date.now() + 60000 }];
  overlay = bubbleYield.overlayState({ event: true });
  railData();
  sendPetOverlay();
  await WAIT(360);
  const eventBefore = await railState();
  const petEventBefore = await petState();
  if (!eventBefore.event || petEventBefore.open) throw new Error('rail event did not suppress pet: ' + JSON.stringify({ eventBefore, petEventBefore }));
  await composite('t073-rail-event-' + 125, {
    title: 'BEFORE · 125% DPI · 值守条事件气泡出现',
    note: '事件气泡本身也让主气泡让位，主气泡保持不可见。',
  }, [layoutForComposite(1.25).rail, layoutForComposite(1.25).pet]);

  await hoverCodex();
  await WAIT(220);
  const eventDeferred = await railState();
  if (eventDeferred.event || !eventDeferred.tip) throw new Error('rail event not deferred under card: ' + JSON.stringify(eventDeferred));
  await composite('t073-rail-event-deferred-' + 125, {
    title: 'DURING · 125% DPI · 悬停卡优先，事件气泡排队',
    note: '悬停卡打开时事件气泡不抢占；事件不丢，等卡片收起。',
  }, [layoutForComposite(1.25).rail, layoutForComposite(1.25).pet]);

  await hideRailCards();
  await WAIT(420);
  const eventRestored = await railState();
  if (!eventRestored.event) throw new Error('rail event not restored: ' + JSON.stringify({ eventDeferred, eventRestored, main: mainRailState(), log: log.slice(-8) }));
  await composite('t073-rail-event-restored-' + 125, {
    title: 'AFTER · 125% DPI · 卡片收起后事件气泡补显',
    note: '排队的事件气泡补显，同时主气泡继续让位到事件气泡收起。',
  }, [layoutForComposite(1.25).rail, layoutForComposite(1.25).pet]);
  results.push({ scale: 1.25, railEvent: { before: eventBefore, deferred: eventDeferred, restored: eventRestored } });
}

async function fallbackScene() {
  // F. 极端同显：绕过状态机强行给气泡加 open，CSS 兜底仍然隐藏。
  await setScale(1.25);
  await resetScene({ dpi: 1.25, rate: true });
  forwardOverlay = true;
  await hoverCodex();
  const forced = await petJs(`(() => {
    const bubble = document.getElementById('bubble');
    bubble.classList.add('open');
    return { visibility: getComputedStyle(bubble).visibility,
      opacity: getComputedStyle(bubble).opacity, pointer: getComputedStyle(bubble).pointerEvents };
  })()`);
  if (forced.visibility !== 'hidden' || forced.opacity !== '0' || forced.pointer !== 'none') {
    throw new Error('extreme co-display fallback failed: ' + JSON.stringify(forced));
  }
  results.push({ scale: 1.25, fallback: forced });
}

async function main() {
  await createPetWindow();
  await createRailWindow();
  for (const win of [petWin, railWin]) {
    win.webContents.on('console-message', (event) => {
      if (event.level === 'error') consoleErrors.push({ window: win === petWin ? 'pet' : 'rail', message: event.message });
    });
  }
  petWin.showInactive();
  railWin.showInactive();
  await WAIT(400);

  railModelState = railModel();
  railData();
  petWin.webContents.send('t073:pet-out:data', petPayload(1.25));
  await WAIT(500);

  for (const scale of [1, 1.25, 1.5]) await scene(scale);
  await railEventScene();
  await fallbackScene();
  if (consoleErrors.length) throw new Error('renderer console errors: ' + JSON.stringify(consoleErrors));

  fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify({
    ticket: 'T-073', generatedAt: new Date().toISOString(),
    cover: { hover: true, pin: true, eventQueue: true, longText: true, multiHost: true, dpi: [100, 125, 150], fallback: true },
    results, log,
  }, null, 2));
  console.log('T-073 evidence captured:', results.length, 'scenes');
  app.quit();
}

app.setPath('userData', path.join(PROFILE, 'user'));
app.setPath('sessionData', path.join(PROFILE, 'session'));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
app.whenReady().then(main).catch((error) => {
  console.error(error);
  fs.writeFileSync(path.join(OUT, 'error.log'), String(error && error.stack || error));
  app.exit(1);
});
