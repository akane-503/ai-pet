'use strict';
/*
 * T-008 快捷面板 / 模块树 / Agent 架构视觉离屏测量（不进 npm test）
 *
 * 用裸 BrowserWindow 加载真实渲染页，mock 掉 preload 的 window.pet 与
 * window.projectPanel，不启动主进程、不读写真实 AppData 配置、不触发自启。
 *
 * 组合：页面状态 × 页面缩放 100 / 125 / 150%（webContents zoomFactor，窗口保持真实 DIP 尺寸）。
 *   panel-quota  296 宽：额度卡 + 设置控件
 *   panel-tree   560 宽（拉开模式）：任务树 + 分组菜单
 *   panel-map    560 宽（拉开模式）：Agent 地图
 *   moduletree   760×640 独立窗口
 *   agentmap     1180×800 独立窗口
 *
 * 指标：
 *   overflow  横向越出视口（或纵向越出且无滚动祖先）的元素数
 *   scroll    只能滚动才能看到的纵向越界元素数（面板/树页允许，单独计数）
 *   hit       关键可点击元素中心 elementFromPoint 命中数 / 视口内可点元素数
 *   contrast  文本/卡片对比度（由计算后的令牌色值算 WCAG 比值），记录最小值与不达标数
 *
 * 用法：node_modules/electron/dist/electron.exe scripts/measure-panel-visual.js [label]
 * 结果与截图写到 AIPET_MEASURE_DIR（默认系统临时目录），不写仓库。
 */
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const RENDERER = path.join(ROOT, 'src', 'renderer');
const LABEL = process.argv[2] || 'run';
const OUT_DIR = process.env.AIPET_MEASURE_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-t008-'));
const PROFILE = path.join(OUT_DIR, 'profile-' + LABEL.replace(/[^\w-]/g, '_'));
const PRELOAD = path.join(PROFILE, 'mock-preload.js');
const SHOTS = path.join(OUT_DIR, 'shots-' + LABEL.replace(/[^\w-]/g, '_'));

fs.mkdirSync(PROFILE, { recursive: true });
fs.mkdirSync(SHOTS, { recursive: true });
// 隔离：userData / sessionData / 缓存全部落在临时目录
app.setPath('userData', PROFILE);
app.setPath('sessionData', path.join(PROFILE, 'session'));
app.disableHardwareAcceleration();

// ---------------------------------------------------------------- fixtures
const NOW = Date.now();
const COLORS = ['#203170', '#536ba9', '#9fb0d9'];

const TICKET = (id, nodeId, status, rawStatus, title, extra = {}) => ({
  id, nodeId, status, rawStatus, title,
  assignment: {
    workerId: 'w-' + id.toLowerCase(), sessionLabel: '会话 ' + id, sessionId: 'sess-' + id,
    worktree: 'D:/worktrees/' + id.toLowerCase(), worktreeRegistered: true, branch: 'team/' + id.toLowerCase(),
  },
  lease: { active: status === 'working', expiresAt: new Date(NOW + 1800000).toISOString() },
  evidence: status === 'done' ? { exit: 0, head: 'abcdef1234567890' } : { exit: 1, head: '1234567890abcdef' },
  summary: '报告 · ' + id + ' 的最近一行结论，用于面板里的一眼读懂。',
  ...extra,
});

const PROJECT = {
  name: 'Spectretta',
  goal: '让桌宠把额度、任务和进度一眼看清',
  root: 'C:/fixture/control',
  currentRoot: 'C:/fixture/control',
  compatibility: 'modern',
  worktrees: [{ path: 'D:/worktrees/t-001' }, { path: 'D:/worktrees/t-002' }, { path: 'D:/worktrees/t-003' }],
  org: [
    { id: 'pm', title: '项目总控 · 拍板与验收', role: 'L1_pm', sessionLabel: 'PM · 总控' },
    { id: 'w1', title: '界面工作线', role: 'L2_workstream', parentId: 'pm', sessionLabel: 'UI · 工作线' },
    { id: 'e1', title: '执行者甲', role: 'L3_executor', parentId: 'w1', sessionLabel: 'Exec · 甲' },
    { id: 'e2', title: '执行者乙', role: 'L3_executor', parentId: 'w1', sessionLabel: 'Exec · 乙' },
    { id: 'idle', title: '待命节点', role: 'L3_executor', parentId: 'w1', sessionLabel: 'Exec · 待命' },
  ],
  tickets: [
    TICKET('T-001', 'e1', 'done', '已完成', '统一设计令牌与视觉基座'),
    TICKET('T-002', 'e1', 'working', '进行中', '快捷面板视觉打磨'),
    TICKET('T-003', 'e2', 'ready', '待验收', '桌宠气泡配色层次'),
    TICKET('T-004', 'e2', 'blocked', '阻塞', '设置页布局在窄窗口溢出'),
    TICKET('T-005', 'w1', 'failed', '失败', '安装包签名校验'),
    TICKET('T-006', 'w1', 'assigned', '已分派', '模块树连线工整化'),
    TICKET('T-007', 'e1', 'waiting', '等待处理', '交接材料截图校对'),
    TICKET('T-008', 'e2', 'open', '待办', 'Agent 地图节点密度'),
    TICKET('T-009', 'ghost', 'ended', '已结束', '历史工单归档'),
  ],
  attention: [
    { id: 'T-004', kind: 'lease-expired', summary: '租约已过期，需要重新领取后再写。' },
    { id: 'T-005', kind: 'module-gap', summary: '安装包签名校验失败，等待重试。' },
    { id: 'T-007', kind: 'needs-human', summary: '交接材料需要人工核对截图。' },
  ],
  engagements: [
    { id: 'T-100', title: '外部交接材料', host: 'Codex', state: 'delivered', returnedAt: null },
    { id: 'T-101', title: '界面截图校对', host: 'Cursor', state: 'in_progress', returnedAt: null },
  ],
};

const MODULE_TREE = {
  goal: PROJECT.goal,
  modules: [],
  moduleTree: {
    kind: 'goal', id: 'project', title: PROJECT.goal, label: '项目目标', statusLabel: '进行中',
    completed: 2, total: 6,
    children: [
      { kind: 'module', id: 'm1', title: '统一设计令牌', status: 'done', label: '完成', deliverable: 'src/renderer/tokens.css', gap: '' },
      { kind: 'module', id: 'm2', title: '桌宠气泡视觉打磨', status: 'done', label: '完成', deliverable: 'src/renderer/pet-bubble.css', gap: '' },
      { kind: 'module', id: 'm3', title: '快捷面板与模块树视觉打磨', status: 'doing', label: '进行中', deliverable: 'src/renderer/panel.html', gap: '面板在 150% 缩放下还有一处横向溢出' },
      { kind: 'module', id: 'm4', title: '设置页视觉打磨', status: 'review', label: '待验收', deliverable: 'src/renderer/settings.css', gap: '' },
      { kind: 'module', id: 'm5', title: '安装包与更新', status: 'gap', label: '有缺口', deliverable: 'scripts/pack.js', gap: '签名证书还没配好' },
      {
        kind: 'goal', id: 'goal:quality', title: '质量控制', label: '父目标',
        children: [
          { kind: 'module', id: 'm6', title: '回归测试接入', status: 'pending', label: '未开始', deliverable: 'scripts/test-panel-visual.js', gap: '' },
        ],
      },
    ],
  },
};

const PANEL_DATA = {
  character: 'deepseek',
  why: '额度满格，适合干活',
  colors: COLORS,
  characters: [{ id: 'deepseek', name: 'DeepSeek', keys: ['deepseek'], colors: COLORS }],
  launchLabel: 'Cursor',
  quotaOnly: false,
  config: {
    appearance: {
      character: 'auto', scale: 1, sound: 'off', volume: 0.5, peakMode: 'default',
      bubbleOn: true, quipsOn: true, snapWindows: false, alwaysOnTop: true,
    },
    providers: [
      { id: 'deepseek', name: 'DeepSeek', type: 'deepseek', enabled: true, warnPercent: 90 },
      { id: 'glm', name: 'GLM', type: 'glm', enabled: true, warnPercent: 90 },
      { id: 'relay', name: '中转站', type: 'newapi', enabled: true },
      { id: 'unconf', name: '未配置源', type: 'deepseek', enabled: true },
      { id: 'stale', name: '过期源', type: 'glm', enabled: true },
      { id: 'rate', name: '限流源', type: 'deepseek', enabled: true },
      { id: 'net', name: '网络源', type: 'deepseek', enabled: true },
      { id: 'missing', name: '缺字段源', type: 'deepseek', enabled: true },
      { id: 'pending', name: '读取中源', type: 'glm', enabled: true },
    ],
  },
  snapshots: {
    deepseek: { ok: true, currency: 'CNY', windows: [{ label: '今日', usedPercent: 42, remaining: 12345, resetsAt: Math.round(NOW / 1000 + 3600) }] },
    glm: { ok: true, currency: 'CNY', windows: [{ label: '5 小时', usedPercent: 96, remaining: 120, resetsAt: Math.round(NOW / 1000 + 7200) }] },
    relay: { ok: true, currency: 'USD', balance: 12.34, relay: true, extra: { mode: 'token' } },
    unconf: { ok: false, unconfigured: true, error: '未配置 API Key' },
    stale: { ok: true, stale: true, currency: 'CNY', balance: 5 },
    rate: { ok: false, error: 'HTTP 429 rate limit' },
    net: { ok: false, error: 'fetch failed: ERR_NETWORK timeout' },
    missing: { ok: false, error: '无额度字段' },
  },
  ledgers: { relay: { todayUsage: 1.2 } },
  giftClaims: [
    { key: 'gift-1', kind: 'gift', providerName: 'DeepSeek', label: '赠送额度', remaining: 1000000, resetsAt: Math.round(NOW / 1000 + 86400) },
    { key: 'stuck-1', kind: 'stuck', providerName: 'GLM', label: '额度', resetsAt: Math.round(NOW / 1000 + 7200) },
  ],
};

const PRELOAD_SOURCE = `'use strict';
const listeners = new Map();
const sent = [];
window.pet = {
  assetsDir: '',
  send: (ch, payload) => { sent.push({ ch, payload }); },
  invoke: async (ch) => {
    if (ch === 'project:workspace') return { project: ${JSON.stringify(PROJECT.root)} };
    if (ch === 'module-tree:read') return ${JSON.stringify(MODULE_TREE)};
    return null;
  },
  on: (ch, fn) => { if (!listeners.has(ch)) listeners.set(ch, []); listeners.get(ch).push(fn); return () => {}; },
};
window.projectPanel = {
  read: async () => (${JSON.stringify(PROJECT)}),
  copyReference: () => true,
};
window.__harness = {
  emit: (ch, payload) => { for (const fn of listeners.get(ch) || []) fn(payload); },
  sent,
};
`;

fs.writeFileSync(PRELOAD, PRELOAD_SOURCE);

// ---------------------------------------------------------------- probe
const PROBE = `(() => {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const clamp = (n) => Math.max(0, Math.min(255, n));
  function toRGBA(input) {
    const value = String(input || '').trim();
    let m = value.match(/^rgba?\\(([^)]+)\\)$/i);
    if (m) {
      const parts = m[1].split(/[,\\s/]+/).filter(Boolean).map(Number);
      return [clamp(parts[0] || 0), clamp(parts[1] || 0), clamp(parts[2] || 0), parts.length > 3 ? parts[3] : 1];
    }
    m = value.match(/^#([0-9a-f]{3,8})$/i);
    if (m) {
      const hex = m[1];
      const step = hex.length >= 6 ? 2 : 1;
      const part = (i) => parseInt(hex.slice(i * step, i * step + step).padEnd(2, hex.length >= 6 ? '0' : hex.slice(i * step, i * step + step)), 16);
      return [part(0), part(1), part(2), hex.length === 4 ? part(3) / 255 : hex.length === 8 ? part(3) / 255 : 1];
    }
    m = value.match(/^color\\(srgb\\s+([^)]+)\\)$/i);
    if (m) {
      const parts = m[1].split(/[\\s/]+/).filter(Boolean).map(Number);
      return [clamp(parts[0] * 255), clamp(parts[1] * 255), clamp(parts[2] * 255), parts.length > 3 ? parts[3] : 1];
    }
    // 未知色空间交给 canvas 解析一次，读回像素
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = value || 'transparent';
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2], d[3] / 255];
  }
  function over(fg, bg) {
    const a = fg[3];
    return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a), 1];
  }
  function lum(c) {
    const f = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
  }
  function ratio(fg, bg) {
    const a = lum(fg), b = lum(bg);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  }
  function effectiveBg(el) {
    const layers = [];
    for (let node = el; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      const c = toRGBA(style.backgroundColor);
      layers.push(c);
      if (c[3] >= 0.999) break;
      if (node === document.documentElement) break;
    }
    let out = [255, 255, 255, 1];
    for (let i = layers.length - 1; i >= 0; i--) out = over(layers[i], out);
    return out;
  }
  const round = (n) => Math.round(n * 100) / 100;
  const visible = (el) => {
    const style = getComputedStyle(el);
    if (!el.getClientRects().length || style.visibility === 'hidden' || style.display === 'none') return false;
    const closed = el.closest('details:not([open])');
    return !closed || el === closed.querySelector(':scope > summary');
  };
  function overflowKind(el, allowScrollX) {
    const r = el.getBoundingClientRect();
    const outX = r.left < -0.5 || r.right > innerWidth + 0.5;
    const outY = r.top < -0.5 || r.bottom > innerHeight + 0.5;
    if (!outX && !outY) return { kind: 'none' };
    for (let node = el.parentElement; node; node = node.parentElement) {
      if (node === document.body || node === document.documentElement) break;
      const style = getComputedStyle(node);
      if (outX && allowScrollX && /(auto|scroll)/.test(style.overflowX)) return { kind: 'scroll', rect: [round(r.left), round(r.top), round(r.width), round(r.height)] };
      if (outY && /(auto|scroll)/.test(style.overflowY)) return { kind: 'scroll', rect: [round(r.left), round(r.top), round(r.width), round(r.height)] };
    }
    return { kind: 'overflow', rect: [round(r.left), round(r.top), round(r.width), round(r.height)] };
  }
  function hit(el) {
    const r = el.getBoundingClientRect();
    if (r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) return { kind: 'offscreen' };
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    for (let node = el.parentElement; node; node = node.parentElement) {
      if (node === document.body || node === document.documentElement) break;
      const style = getComputedStyle(node);
      if (!/(auto|scroll)/.test(style.overflowX + style.overflowY)) continue;
      const box = node.getBoundingClientRect();
      if (x < box.left || x > box.right || y < box.top || y > box.bottom) return { kind: 'offscreen' };
    }
    const found = document.elementFromPoint(x, y);
    if (!found) return { kind: 'miss', tag: 'null' };
    return found === el || el.contains(found) || found.contains(el)
      ? { kind: 'hit' }
      : { kind: 'miss', tag: (found.id || found.className || found.tagName) + '' };
  }
  function contrastOf(selector, bgTokens) {
    const elements = [...document.querySelectorAll(selector)];
    if (!elements.length) return { selector, count: 0, min: null, fail: 0 };
    let min = Infinity, fail = 0, sample = null;
    const details = [];
    for (const el of elements) {
      const fg = toRGBA(getComputedStyle(el).color);
      const gradientTokens = ['--panel-grad-to', '--color-primary-soft'];
      const gradientToken = gradientTokens.find((token) => getComputedStyle(document.documentElement).getPropertyValue(token).trim());
      const bgs = bgTokens === 'gradient'
        ? ['--line', gradientToken || '--color-primary-soft'].map((token) => toRGBA(getComputedStyle(document.documentElement).getPropertyValue(token).trim()))
        : bgTokens && bgTokens.length
          ? bgTokens.map((token) => toRGBA(getComputedStyle(document.documentElement).getPropertyValue(token).trim()))
          : [effectiveBg(el)];
      let best = Infinity;
      for (const bg of bgs) best = Math.min(best, ratio(over(fg, bg), bg));
      if (best < 4.5) fail++;
      details.push({ cls: el.className + '', ratio: round(best) });
      if (!sample) sample = { color: getComputedStyle(el).color, background: bgTokens ? 'token' : getComputedStyle(el).backgroundColor, effective: effectiveBg(el).map((n) => Math.round(n)), ratio: round(best), element: el.className || el.tagName };
      min = Math.min(min, best);
    }
    return { selector, count: elements.length, min: round(min), fail, sample, details };
  }
  function collect(config) {
    const controls = [];
    const seenEl = new Set();
    for (const selector of config.controls || []) {
      for (const el of document.querySelectorAll(selector)) {
        if (!visible(el) || seenEl.has(el)) continue;
        seenEl.add(el);
        const h = hit(el);
        controls.push({ selector, name: el.id || el.className || el.textContent.trim().slice(0, 14), hit: h.kind, hitTag: h.tag });
      }
    }
    const unique = controls;
    const cards = [];
    for (const selector of config.cards || []) {
      for (const el of document.querySelectorAll(selector)) {
        if (!visible(el)) continue;
        const found = overflowKind(el, !!config.allowScrollX);
        cards.push({ selector, name: el.className || el.tagName.toLowerCase(), rect: found.rect || [round(el.getBoundingClientRect().left), round(el.getBoundingClientRect().top), round(el.getBoundingClientRect().width), round(el.getBoundingClientRect().height)], ...found });
      }
    }
    const contrast = (config.contrast || []).map(([selector, bgTokens]) => contrastOf(selector, bgTokens));
    return {
      viewport: { w: innerWidth, h: innerHeight },
      rects: cards.map((c) => ({ name: c.name, rect: c.rect, kind: c.kind })),
      controls: unique,
      hits: unique.filter((c) => c.hit === 'hit').length,
      onscreen: unique.filter((c) => c.hit !== 'offscreen').length,
      offscreen: unique.filter((c) => c.hit === 'offscreen').length,
      misses: unique.filter((c) => c.hit === 'miss').map((c) => c.name + ' -> ' + c.hitTag),
      overflow: cards.filter((c) => c.kind === 'overflow').map((c) => c.name + ' @' + JSON.stringify(c.rect)),
      scroll: cards.filter((c) => c.kind === 'scroll').length,
      docOverflowX: Math.max(0, Math.round(document.documentElement.scrollWidth - innerWidth)),
      contrast,
      contrastMin: Math.min(...contrast.filter((c) => c.min !== null).map((c) => c.min)),
      contrastFail: contrast.reduce((n, c) => n + c.fail, 0),
      doc: {
        panelScroll: (() => { const p = document.querySelector('.panel'); return p ? { client: p.clientHeight, full: p.scrollHeight, width: p.clientWidth } : null; })(),
      },
    };
  }
  window.__probe = { collect, toRGBA, effectiveBg, ratio };
  return true;
})()`;

const PANEL_CONTROLS_QUOTA = [
  '#launch-btn', '#transfer-btn', '[data-act=refresh]', '[data-act=settings]', '[data-act=quit]',
  '.toggles input', '[data-cfg=character]', '[data-cfg=scale]', '[data-cfg=peakMode]',
  '#project-view > summary', '.info .row.claim',
];
const PANEL_CONTROLS_PROJECT = [
  '#launch-btn', '.pm-viewtabs button', '.gt-task > summary', '.gt-task > button', '.pm-ag > summary',
  '#project-root', '#project-refresh',
];
const PANEL_CARDS = [
  '.info .row', '.btns button', '.toggles label', '.gt-root', '.gt-node', '.gt-task', '.pm-root-card', '.pm-ag', '.pm-viewtabs',
];
const PANEL_CONTRAST = [
  ['.info .k', null],
  ['.info .v', null],
  ['.info .v.stale', null],
  ['.info .v.err', null],
  ['.why', null],
  ['.info .row.claim .v', null],
  ['.gt-task .gt-title', null],
  ['.gt-task .task-meta', null],
  ['.gt-node .gt-node-name', null],
  ['.gt-task .pm-chip', null],
  ['.pm-chip.st-ready', null],
  ['.pm-ag .pm-chip.st-blocked', null],
  ['.pm-brief', null],
  ['.pm-ag .pm-node-row b', null],
  ['.gt-root .gt-name', 'gradient'],
  ['.pm-root-card b', 'gradient'],
  ['.pm-root-card .pm-chip', 'gradient'],
  ['.pm-viewtabs button.on', null],
  ['.gt-task > button', null],
];
const MODULE_CONTROLS = ['#root', '#pick', '#read', '.mod-summary'];
const MODULE_CARDS = ['header', '.mod-root', '.mod-parent', '.mod-card', '.mod-list'];
const MODULE_CONTRAST = [
  ['.mod-goal', 'gradient'],
  ['.mod-root .mod-label', 'gradient'],
  ['.mod-card .mod-name', null],
  ['.mod-card .mod-label', null],
  ['.mod-body', null],
  ['.mod-parent-name', null],
  ['header b', null],
  ['#source', null],
];
const AGENTMAP_CONTROLS = ['#map-root', '#map-detect', '#map-read', '.mm-node'];
const AGENTMAP_CARDS = ['header', '.mm-graph', '.mm-node', '.mm-legend'];
const AGENTMAP_CONTRAST = [
  ['.mm-node:not(.root) .mm-title', null],
  ['.mm-node:not(.root) .mm-chip', null],
  ['.mm-chip.st-ready', null],
  ['.mm-detail', null],
  ['.mm-legend', null],
  ['#map-root', null],
  ['header b', null],
  ['.mm-node.root .mm-title', 'gradient'],
  ['.mm-node.root .mm-chip', 'gradient'],
];

// ---------------------------------------------------------------- helpers
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const flush = (win, script) => win.webContents.executeJavaScript(script, true);

async function poll(win, script, timeout = 6000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await flush(win, script);
    if (value) return value;
    await wait(120);
  }
  return null;
}

function makeWindow(width, height, page, zoom) {
  const win = new BrowserWindow({
    width, height, show: false, frame: false, skipTaskbar: true,
    webPreferences: {
      preload: PRELOAD, contextIsolation: false, nodeIntegration: false, sandbox: false,
      backgroundThrottling: false, spellcheck: false, zoomFactor: zoom,
    },
  });
  win.setMenu(null);
  return { win, page };
}

async function open(win, file, zoom = 1) {
  await win.loadFile(path.join(RENDERER, file));
  // Chromium 的缩放按来源记在 session 里，窗口之间会串；每个窗口显式落一次。
  win.webContents.setZoomFactor(zoom);
  await wait(160);
  await flush(win, 'document.fonts.ready.then(() => true)');
  try {
    await flush(win, PROBE);
  } catch (error) {
    throw new Error('probe injection failed for ' + file + ': ' + (error && error.message || error));
  }
}

async function lastPanelSize(win, width) {
  return poll(win, `(() => {
    const hit = window.__harness.sent.filter((m) => m.ch === 'panel:size' && Number(m.payload && m.payload.w) === ${width}).pop();
    return hit ? hit.payload : null;
  })()`);
}

async function stablePanelSize(win, width) {
  let last = null, stable = 0;
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const hit = await lastPanelSize(win, width);
    if (hit) {
      if (last && hit.h === last.h && hit.w === last.w) stable++;
      else stable = 0;
      if (stable >= 3) return hit;
      last = hit;
    }
    await wait(120);
  }
  return last;
}

async function measure(win, config, label, shotName) {
  const result = await flush(win, `window.__probe.collect(${JSON.stringify(config)})`);
  if (shotName && config.shotScript) {
    await flush(win, config.shotScript);
    await wait(180);
  }
  if (shotName) {
    try {
      // 截图前强制减动效，让入场动画的最终态（否则离屏窗口里停在 opacity:0）出现在图里。
      win.setOpacity(0);
      win.showInactive();
      await wait(120);
      const dbg = win.webContents.debugger;
      if (!dbg.isAttached()) dbg.attach('1.3');
      await dbg.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      win.webContents.invalidate();
      await wait(320);
      const image = await win.webContents.capturePage();
      fs.writeFileSync(path.join(SHOTS, shotName + '.png'), image.toPNG());
      dbg.detach();
    } catch (error) {
      result.shotError = String(error && error.message || error);
    }
  }
  const contrastDetail = result.contrast.filter((c) => c.count > 0).map((c) => `${c.selector.replace(/^[.#]/, '')}=${c.min}`).join(' ');
  console.log(
    `${label.padEnd(22)} | overflow ${String(result.overflow.length).padStart(2)} | scroll ${String(result.scroll).padStart(2)}` +
    ` | hit ${result.hits}/${result.onscreen}${result.misses.length ? ' miss:' + result.misses.join(',') : ''}` +
    ` | contrast min ${result.contrastMin} fail ${result.contrastFail} | viewport ${result.viewport.w}x${result.viewport.h}`
  );
  return { label, ...result, contrastDetail };
}

// ---------------------------------------------------------------- pages
async function measurePanel(zoom, state) {
  const { win } = makeWindow(296, 640, 'panel.html', zoom);
  await open(win, 'panel.html', zoom);
  await flush(win, `window.__harness.emit('data', ${JSON.stringify(PANEL_DATA)}); true`);
  await wait(260);
  const base = await stablePanelSize(win, 296);
  if (!base) throw new Error('panel did not report its size');
  win.setContentSize(296, Math.ceil(base.h * zoom));
  await wait(220);

  let measured;
  if (state === 'quota') {
    measured = await measure(win, {
      controls: PANEL_CONTROLS_QUOTA, cards: PANEL_CARDS, contrast: PANEL_CONTRAST,
    }, `panel-quota ${Math.round(zoom * 100)}%`, zoom === 1 || zoom === 1.5 ? 'panel-quota' + (zoom === 1 ? '' : '-150') : null);
  } else {
    win.setContentSize(560, Math.ceil(560 * zoom));
    await wait(160);
    await flush(win, 'document.getElementById("project-view").open = true; true');
    await poll(win, 'document.querySelector(".gt") ? true : null');
    if (state === 'map') {
      await poll(win, 'document.getElementById("project-mode-map") ? true : null');
      await flush(win, 'document.getElementById("project-mode-map").click(); true');
      await poll(win, 'document.querySelector(".pm-map-wrap") ? true : null');
    }
    await wait(320);
    const size = await stablePanelSize(win, 560);
    if (!size) throw new Error('panel wide size missing');
    win.setContentSize(560, Math.ceil(size.h * zoom));
    await wait(260);
    measured = await measure(win, {
      controls: state === 'map' ? PANEL_CONTROLS_PROJECT.filter((s) => s !== '.gt-task > summary' && s !== '.gt-task > button') : PANEL_CONTROLS_PROJECT,
      cards: PANEL_CARDS,
      contrast: state === 'map'
        ? PANEL_CONTRAST.filter(([selector]) => !selector.includes('.gt-task'))
        : PANEL_CONTRAST,
      shotScript: state === 'map'
        ? '(() => { const d = [...document.querySelectorAll(".pm-ag")].find((el) => el.querySelector(".task-meta")); if (d) d.open = true; return true; })()'
        : '(() => { const d = document.querySelector(".gt-task"); if (d) d.open = true; return true; })()',
    }, `panel-${state} ${Math.round(zoom * 100)}%`, zoom === 1 || zoom === 1.5 ? 'panel-' + state + (zoom === 1 ? '' : '-150') : null);
  }
  win.destroy();
  return measured;
}

async function measureModuleTree(zoom) {
  const { win } = makeWindow(760, 640, 'moduletree.html', zoom);
  await open(win, 'moduletree.html', zoom);
  await poll(win, 'document.querySelector(".mod-card") ? true : null');
  await wait(240);
  const result = await measure(win, {
    controls: MODULE_CONTROLS, cards: MODULE_CARDS, contrast: MODULE_CONTRAST,
    shotScript: '(() => { const d = document.querySelector(".mod-card"); if (d) d.open = true; return true; })()',
  }, `moduletree ${Math.round(zoom * 100)}%`, zoom === 1 || zoom === 1.5 ? 'moduletree' + (zoom === 1 ? '' : '-150') : null);
  win.destroy();
  return result;
}

async function measureAgentMap(zoom) {
  const { win } = makeWindow(1180, 800, 'agentmap.html', zoom);
  await open(win, 'agentmap.html', zoom);
  await flush(win, `document.getElementById('map-root').value = ${JSON.stringify(PROJECT.root)}; document.getElementById('map-read').click(); true`);
  await poll(win, 'document.querySelector(".mm-node") ? true : null');
  await wait(320);
  // 离屏窗口里 offsetHeight 可能还没参与布局；点开再收起一个节点，让页面自己重排一次。
  await flush(win, `(() => {
    const node = [...document.querySelectorAll('.mm-node')].find((el) => el.querySelector('.mm-detail'));
    if (node) { node.click(); node.click(); }
    return true;
  })()`);
  await wait(260);
  const result = await measure(win, {
    controls: AGENTMAP_CONTROLS, cards: AGENTMAP_CARDS, contrast: AGENTMAP_CONTRAST, allowScrollX: true,
    shotScript: '(() => { const n = [...document.querySelectorAll(".mm-node")].find((el) => el.querySelector(".mm-detail")); if (n) n.click(); return true; })()',
  }, `agentmap ${Math.round(zoom * 100)}%`, zoom === 1 || zoom === 1.5 ? 'agentmap' + (zoom === 1 ? '' : '-150') : null);
  win.destroy();
  return result;
}

// 动效探针：正常 / 减动效下关键过渡与动画是否归零
async function motionProbe() {
  const pages = [
    ['panel', 'panel.html', PANEL_DATA, ['.panel', '.gt-task', '.pm-ag', '.btns button', '.pm-viewtabs button']],
    ['moduletree', 'moduletree.html', null, ['.mod-card', '.mod-summary', '.mod-dot', '.mod-body']],
    ['agentmap', 'agentmap.html', null, ['.mm-node', '.mm-node .mm-avatar', '.mm-graph svg path.lk-active']],
  ];
  const out = {};
  for (const [name, file, payload, selectors] of pages) {
    const width = name === 'panel' ? 560 : name === 'moduletree' ? 760 : 1180;
    const height = name === 'panel' ? 600 : name === 'moduletree' ? 640 : 800;
    const { win } = makeWindow(width, height, file, 1);
    await open(win, file, 1);
    if (payload) await flush(win, `window.__harness.emit('data', ${JSON.stringify(payload)}); true`);
    if (name === 'moduletree') await poll(win, 'document.querySelector(".mod-card") ? true : null');
    if (name === 'agentmap') {
      await flush(win, `document.getElementById('map-root').value = ${JSON.stringify(PROJECT.root)}; document.getElementById('map-read').click(); true`);
      await poll(win, 'document.querySelector(".mm-node") ? true : null');
    }
    await wait(300);
    const read = () => flush(win, `(${JSON.stringify(selectors)}).map((selector) => {
      const el = document.querySelector(selector);
      if (!el) return { selector, missing: true };
      const style = getComputedStyle(el);
      return { selector, transition: style.transitionDuration, animation: style.animationName + ' ' + style.animationDuration };
    })`);
    const normal = await read();
    let reduced = null;
    try {
      const dbg = win.webContents.debugger;
      dbg.attach('1.3');
      await dbg.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await wait(260);
      reduced = await read();
      reduced.push({ selector: 'matchMedia', value: await flush(win, `matchMedia('(prefers-reduced-motion: reduce)').matches`) });
    } catch (error) {
      reduced = { error: String(error && error.message || error) };
    }
    out[name] = { normal, reduced };
    win.destroy();
  }
  return out;
}

async function main() {
  const rows = [];
  const only = (process.env.AIPET_MEASURE_ONLY || '').split(',').filter(Boolean);
  const want = (name) => !only.length || only.includes(name);
  for (const zoom of [1, 1.25, 1.5]) {
    if (want('quota')) rows.push(await measurePanel(zoom, 'quota'));
  }
  for (const zoom of [1, 1.25, 1.5]) {
    if (want('tree')) rows.push(await measurePanel(zoom, 'tree'));
  }
  for (const zoom of [1, 1.25, 1.5]) {
    if (want('map')) rows.push(await measurePanel(zoom, 'map'));
  }
  for (const zoom of [1, 1.25, 1.5]) {
    if (want('moduletree')) rows.push(await measureModuleTree(zoom));
  }
  for (const zoom of [1, 1.25, 1.5]) {
    if (want('agentmap')) rows.push(await measureAgentMap(zoom));
  }
  const motion = process.env.AIPET_MEASURE_NO_MOTION ? null : await motionProbe();
  const totals = {
    rows: rows.length,
    overflow: rows.reduce((n, r) => n + r.overflow.length + (r.docOverflowX > 1 ? 1 : 0), 0),
    scroll: rows.reduce((n, r) => n + r.scroll, 0),
    hits: rows.reduce((n, r) => n + r.hits, 0),
    onscreen: rows.reduce((n, r) => n + r.onscreen, 0),
    contrastMin: Math.min(...rows.map((r) => r.contrastMin)),
    contrastFail: rows.reduce((n, r) => n + r.contrastFail, 0),
  };
  const summary = {
    label: LABEL,
    generatedAt: new Date().toISOString(),
    method: 'offscreen BrowserWindow, mocked preload, isolated userData, zoomFactor 1/1.25/1.5 on real DIP window sizes',
    rows,
    motion,
    totals,
  };
  const file = path.join(OUT_DIR, `measure-panel-${LABEL.replace(/[^\w-]/g, '_')}.json`);
  fs.writeFileSync(file, JSON.stringify(summary, null, 2) + '\n');
  console.log(`TOTAL rows=${totals.rows} overflow=${totals.overflow} scroll=${totals.scroll} hit=${totals.hits}/${totals.onscreen} contrastMin=${totals.contrastMin} contrastFail=${totals.contrastFail}`);
  console.log(`saved ${file}`);
  console.log(`shots ${SHOTS}`);
  app.exit(0);
}

app.whenReady().then(() => main().catch((error) => {
  console.error('measure failed:', error && error.stack || error);
  app.exit(1);
}));
app.on('window-all-closed', () => {});
