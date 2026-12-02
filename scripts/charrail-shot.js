'use strict';
/*
 * 角色值守条离屏截图（证据用，不进 npm test）
 *
 * 用裸 BrowserWindow 加载真实的 charrail.html + charrail.js，只 mock window.pet / window.charRail
 * 的回包，不启动主进程、不读真实 AppData、不创建桌宠。
 *
 * 用法（在已安装 electron 的工作树里）：
 *   node_modules/electron/dist/electron.exe scripts/charrail-shot.js
 * 输出：
 *   out/teamboard/charrail-idle.png      空闲（降饱和）+ 额度未知/免费
 *   out/teamboard/charrail-working.png   在做（呼吸环）+ 3 个 + 「+5」
 *   out/teamboard/charrail-confirm.png   待验收（角标数字）+ 卡住（灰罩）
 *   out/teamboard/charrail-bubble.png    同批三事件只显示一条
 */
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { planBubbles } = require('../src/main/charrail');
const { charRailPlace } = require('../src/shared/geometry');
const { buildCockpit } = require('../src/main/cockpit');
const { defaultConfig } = require('../src/main/config');

const ROOT = path.resolve(__dirname, '..');
const OUT = process.env.AIPET_CHARRAIL_SHOT_DIR || path.join(ROOT, 'out', 'teamboard');
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-charrail-shot-'));
const PRELOAD = path.join(PROFILE, 'mock-preload.js');
const NOW = Date.parse('2026-12-01T10:00:00.000Z');

const HOSTS = {
  codex: { label: 'Codex', character: 'codex' },
  zcode: { label: 'Zcode（智谱 GLM）', character: 'zcode' },
  dsh: { label: 'DSH（DeepSeek）', character: 'deepseek' },
  cursor: { label: 'Cursor', character: 'grok' },
  claude: { label: 'Claude Code（中转站）', character: 'claude' },
  gemini: { label: 'Gemini', character: 'gemini' },
  kimi: { label: 'Kimi', character: 'kimi' },
  deepseek: { label: 'DeepSeek', character: 'deepseek' },
};

const TICKET = (id, title, lane = 'working', extra = {}) => ({
  id, source: 'pm', title, lane,
  laneLabel: { working: '进行中', confirm: '等你确认', review: '待验收', blocked: '卡住' }[lane] || lane,
  needsHuman: lane === 'confirm', worktree: 'w-m-charrail', lastActivityAt: new Date(NOW - 120000).toISOString(),
  ...extra,
});

const ENTRY = (host, over = {}) => {
  const meta = HOSTS[host] || HOSTS.codex;
  const tickets = over.tickets || [TICKET('T-018', '角色值守条与气泡')];
  const confirmCount = tickets.filter((ticket) => ticket.lane === 'confirm').length;
  const blockedCount = tickets.filter((ticket) => ticket.lane === 'blocked').length;
  const workingCount = tickets.filter((ticket) => ticket.lane === 'working').length;
  const state = blockedCount ? 'blocked' : workingCount ? 'working' : (confirmCount || tickets.some((t) => t.lane === 'review')) ? 'confirm' : 'idle';
  return {
    host,
    label: meta.label,
    character: meta.character,
    state,
    stateLabel: { working: '在做', blocked: '可能卡住', confirm: '等你确认', idle: '空闲' }[state],
    reason: blockedCount ? '分支 3 小时没提交' : '',
    count: tickets.length,
    extra: Math.max(0, tickets.length - 1),
    confirmCount,
    pendingCount: confirmCount + tickets.filter((ticket) => ticket.lane === 'review').length,
    chip: tickets[0] ? { id: tickets[0].id, source: 'pm', title: tickets[0].title.slice(0, 12) } : null,
    worktree: tickets[0] ? tickets[0].worktree : '',
    lastActivityAt: tickets[0] ? tickets[0].lastActivityAt : '',
    lastActivityLabel: '2 分钟前',
    quota: {
      state: over.quotaState || (over.percent === null ? 'unknown' : 'ok'),
      percent: over.percent === undefined ? 82 : over.percent,
      headroom: over.percent === undefined ? 0.82 : (over.percent === null ? null : over.percent / 100),
      free: !!over.free,
      note: over.note || '7天已用 18%',
      model: over.model || 'gpt-5-codex',
      ratePerHour: over.rate === undefined ? null : over.rate,
      rateLabel: over.rate === undefined || over.rate === null ? '' : '↓' + over.rate + '%/h',
    },
    tickets,
    workingCount,
    blockedCount,
    reviewCount: tickets.filter((ticket) => ticket.lane === 'review').length,
  };
};

function model(entries, bubbles = [], mode = 'always') {
  return {
    generatedAt: new Date(NOW).toISOString(),
    project: { name: 'ai-pet', goal: '团队驾驶舱' },
    entries,
    collapsed: entries.slice(0, 3),
    expanded: entries.slice(0, 6),
    more: { collapsed: Math.max(0, entries.length - 3), expanded: Math.max(0, entries.length - 6) },
    mode,
    totals: { hosts: entries.length, working: 0, blocked: 0, confirm: 0 },
    bubbles,
  };
}

const IDLE = model([
  ENTRY('kimi', { tickets: [], percent: null, note: '额度未知' }),
  ENTRY('cursor', { tickets: [], quotaState: 'low', percent: 28, note: '共享周额度已用 72%', model: 'cursor-auto' }),
  ENTRY('claude', { tickets: [], quotaState: 'exhausted', percent: 0, note: '余额 -0.34 USD', model: 'claude-opus' }),
]);

const WORKING = model([
  ENTRY('codex', { percent: 82, rate: 2.1 }),
  ENTRY('zcode', { tickets: [TICKET('T-018', '角色值守条与气泡'), TICKET('T-022', '六泳道雷达')], percent: 45, free: true, model: 'glm-5' }),
  ENTRY('dsh', { tickets: [TICKET('T-017', '数据层与事件去重')], percent: 91, rate: 0.8, model: 'deepseek-chat' }),
  ENTRY('cursor', { tickets: [TICKET('T-016', '面板首屏')], percent: 12, quotaState: 'low' }),
  ENTRY('claude', { tickets: [TICKET('T-015', '额度一致性')], percent: 0, quotaState: 'exhausted' }),
  ENTRY('gemini', { tickets: [TICKET('T-014', '模块树')], percent: 62 }),
  ENTRY('kimi', { tickets: [TICKET('T-013', '发布验证')], percent: 33 }),
  ENTRY('deepseek', { tickets: [TICKET('T-012', '桌宠气泡')], percent: 77 }),
]);

const CONFIRM = model([
  ENTRY('codex', { tickets: [TICKET('T-011', '等你确认的票', 'confirm'), TICKET('T-010', '另一张待确认', 'confirm'), TICKET('T-009', '第三张', 'confirm')], percent: 82 }),
  ENTRY('claude', { tickets: [TICKET('T-008', '卡住的分支', 'blocked')], percent: 0, quotaState: 'exhausted' }),
  ENTRY('zcode', { tickets: [TICKET('T-007', '待管理员验收', 'review')], percent: 45, free: true }),
  ENTRY('cursor', { tickets: [], percent: 55 }),
]);

const event = (host, kind, id, extra = {}) => ({
  host, character: HOSTS[host].character, type: kind, id, source: 'pm', dedupeKey: id, ...extra,
});
const planned = (events, options = {}) => planBubbles({ events, ttlMs: 60000, ...options }).active;
const TICKET_EVENTS = [
  event('codex', 'submitted', 'T-018', { title: '角色值守条与气泡', needsHuman: true }),
  event('zcode', 'landed', 'T-038'),
  event('dsh', 'quota', 'dsh', { quotaState: 'low' }),
];
const BUBBLE = model(WORKING.entries.slice(0, 3), planned(TICKET_EVENTS));

const SUMMON = model(WORKING.entries.slice(0, 5), [], 'summon');
// 召唤花名册：活跃角色彩色在前，其余已知角色补灰点；最多 10 + N。
const PLACEHOLDER = (character) => ({
  host: character, label: character, character, state: 'idle', stateLabel: '空闲', reason: '',
  count: 0, extra: 0, confirmCount: 0, pendingCount: 0, chip: null, worktree: '',
  lastActivityAt: '', lastActivityLabel: '', tickets: [], workingCount: 0, blockedCount: 0, reviewCount: 0,
  quota: { state: 'unknown', percent: null, headroom: null, free: false, note: '', model: '', ratePerHour: null, rateLabel: '', amountLabel: '' },
});
const ACTIVE_ROSTER = WORKING.entries.filter((entry) => entry.character !== 'claude').slice(0, 4);
const ROSTER = [...ACTIVE_ROSTER];
for (const character of ['deepseek', 'codex', 'zcode', 'grok', 'gemini', 'kimi', 'qwen', 'mimo', 'hy', 'seed']) {
  if (ROSTER.some((entry) => entry.character === character) || ROSTER.length >= 10) continue;
  ROSTER.push(PLACEHOLDER(character));
}
SUMMON.relevant = ACTIVE_ROSTER.slice(0, 3);
SUMMON.relevantMore = Math.max(0, ROSTER.length - SUMMON.relevant.length);
SUMMON.roster = ROSTER;
SUMMON.rosterMore = 1;
const LEFT = { ...SUMMON, side: 'left', bubbles: planned([
  ...TICKET_EVENTS,
  event('dsh', 'blocked', 'T-017', { title: '工作树验证未通过，需要重新核对测试文件与最新提交' }),
]) };
const RIGHT = { ...SUMMON, side: 'right', bubbles: planned([
  event('codex', 'quota', 'codex', { source: 'quota', quotaState: 'exhausted',
    providerId: 'codex-official', providerLabel: 'Codex 官方额度' }),
]) };
const QUIET = { ...CONFIRM, bubbles: planned(TICKET_EVENTS, { quiet: true }) };
const FIXTURES = { idle: IDLE, working: WORKING, confirm: CONFIRM, bubble: BUBBLE,
  summon: SUMMON, quiet: QUIET, left: LEFT, right: RIGHT };

const PANEL_PROJECT = 'D:/fixture-project';
const COCKPIT = buildCockpit({
  project: { name: '气泡来源项目' },
  lanes: [
    { key: 'blocked', items: [
      ...Array.from({ length: 5 }, (_, i) => TICKET('T-00' + i, '其他卡住工单', 'blocked')),
      TICKET('T-017', '工作树验证未通过', 'blocked'),
    ] },
    { key: 'working', items: [TICKET('T-017', '另一个来源的同号工单', 'working', { source: 'legacy' })] },
  ],
});
const SETTINGS = defaultConfig();
SETTINGS.providers = [
  { id: 'another', name: '另一个额度源', type: 'codex', enabled: true },
  { id: 'codex-official', name: 'Codex 官方额度', type: 'codex', enabled: true },
];
const META = { types: { codex: { label: 'Codex', fields: [], defaultCharacter: 'codex' } }, characters: [] };

const PRELOAD_SOURCE = `'use strict';
const fixtures = ${JSON.stringify(FIXTURES)};
const handlers = {};
window.__push = (name, override) => { if (handlers.data) handlers.data(Object.assign({}, fixtures[name], override)); };
window.__event = (name, value) => handlers[name](value);
window.__readRoots = [];
window.__clicks = [];
window.__ignore = [];
window.pet = {
  assetsDir: ${JSON.stringify(path.join(ROOT, 'assets').replace(/\\/g, '/'))},
  send: () => {},
  invoke: async (name) => ({
    meta: ${JSON.stringify(META)},
    'config:get': ${JSON.stringify(SETTINGS)},
    'state:get': {},
    'environment:scan': { tools: [], at: Date.now() },
    'launch:defaults': {},
    'agents:presets': [],
    'quips:state': {},
    'project:workspace': { project: 'D:/wrong-current-project' },
  })[name] ?? null,
  on: (ch, fn) => { handlers[ch] = fn; return () => {}; },
};
window.projectPanel = {};
window.cockpit = { read: async (root) => { window.__readRoots.push(root); return ${JSON.stringify(COCKPIT)}; } };
window.charRail = {
  ready: () => {},
  resize: () => {},
  ignoreMouse: (ignore) => window.__ignore.push(ignore),
  open: (target) => window.__clicks.push(target),
  on: (ch, fn) => { handlers[ch] = fn; return () => {}; },
};
`;
fs.writeFileSync(PRELOAD, PRELOAD_SOURCE);

app.setPath('userData', path.join(PROFILE, 'user'));
app.setPath('sessionData', path.join(PROFILE, 'session'));
app.disableHardwareAcceleration();

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const win = new BrowserWindow({
    width: 470, height: 240, show: false, frame: false, skipTaskbar: true, transparent: true,
    webPreferences: {
      preload: PRELOAD, contextIsolation: false, nodeIntegration: false, sandbox: false,
      backgroundThrottling: false, spellcheck: false,
    },
  });
  const consoleErrors = [];
  win.webContents.on('console-message', (message) => {
    if (message.level === 'error') consoleErrors.push(message.message);
  });
  win.setMenu(null);
  await win.loadFile(path.join(ROOT, 'src', 'renderer', 'charrail.html'));
  await wait(250);
  win.setOpacity(0);
  win.showInactive();
  const dbg = win.webContents.debugger;
  if (!dbg.isAttached()) dbg.attach('1.3');
  await dbg.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  // 透明条在纯透明背景上看不清：垫一层桌面感的浅灰，只为截图证据，不影响真实窗口。
  await win.webContents.executeJavaScript("document.documentElement.style.background = '#dbe3f0'; true");
  for (const name of Object.keys(FIXTURES)) {
    const scale = name === 'left' ? 1.25 : name === 'right' ? 1.5 : 1;
    await dbg.sendCommand('Emulation.setDeviceMetricsOverride', { width: 0, height: 0, deviceScaleFactor: scale, mobile: false });
    await win.webContents.executeJavaScript(`window.__push(${JSON.stringify(name)}); true`);
    await wait(300);
    if (name === 'summon') {
      // 悬停第一个头像，截出额度小气泡。
      await win.webContents.executeJavaScript("document.querySelector('.host').dispatchEvent(new MouseEvent('mouseenter')); true");
      await wait(200);
    }
    // 只截值守条本身：按渲染后的真实尺寸收紧窗口，避免大片空白。
    const box = await win.webContents.executeJavaScript(
      "(() => { const r = document.getElementById('rail').getBoundingClientRect(); return { w: Math.ceil(r.width) + 8, h: Math.ceil(r.height) + 8 }; })()",
    );
    // 用同一几何函数验证屏幕边缘下的窗口范围；浏览器页仍在透明窗口内离屏采样。
    const area = { x: -1280, y: 0, width: 1280, height: 800 };
    const pet = { x: name === 'left' ? -92 : -1280, y: 1, width: 92, height: 120 };
    const place = charRailPlace(pet, area, { width: Math.ceil(box.w / 4) * 4, height: Math.ceil(box.h / 4) * 4 }, 2);
    assert.ok(place.x >= area.x && place.x + place.width <= area.x + area.width);
    assert.ok(place.y >= area.y && place.y + place.height <= area.y + area.height);
    if (name === 'left' || name === 'right') assert.equal(place.side, name);
    win.setContentSize(place.width, place.height);
    await wait(180);
    await win.webContents.executeJavaScript('document.fonts.ready.then(() => true)');
    win.webContents.invalidate();
    await wait(120);
    const metrics = await win.webContents.executeJavaScript(`(() => {
      const bubble = document.querySelector('.bubble');
      const host = [...document.querySelectorAll('.host')].find((node) => node.dataset.host === bubble?.dataset.host);
      const rect = bubble?.getBoundingClientRect();
      const ring = host?.querySelector('.ring').getBoundingClientRect();
      const tail = bubble && parseFloat(bubble.style.getPropertyValue('--tail-x'));
      return { count: document.querySelectorAll('.bubble').length, host: bubble?.dataset.host,
        x: rect?.left, right: rect?.right, tail: rect && rect.left + tail,
        center: ring && (ring.left + ring.right) / 2, dpr: devicePixelRatio, width: innerWidth };
    })()`);
    assert.equal(metrics.count, FIXTURES[name].bubbles.length, name);
    assert.equal(metrics.dpr, scale, name);
    if (metrics.count) {
      assert.equal(metrics.host, FIXTURES[name].bubbles[0].host);
      assert.ok(metrics.x >= 0 && metrics.right <= metrics.width, name);
      assert.ok(Math.abs(metrics.center - metrics.tail) <= 3, name + ' tail follows the exact avatar');
    }
    const image = await win.webContents.capturePage();
    fs.writeFileSync(path.join(OUT, 'charrail-' + name + '.png'), image.toPNG());
  }
  await win.webContents.executeJavaScript("window.__push('left'); true");
  const click = await win.webContents.executeJavaScript(`(() => {
    const bubble = document.querySelector('.bubble');
    const r = bubble.getBoundingClientRect();
    const move = (x, y) => document.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y }));
    move(1, 1);
    move(Math.round((r.left + r.right) / 2), Math.round((r.top + r.bottom) / 2));
    document.querySelector('.host').dispatchEvent(new MouseEvent('mouseenter'));
    const hoverSuppressed = document.querySelector('.tip').hidden;
    bubble.click();
    window.__push('left');
    return { target: window.__clicks.at(-1), ignored: window.__ignore.slice(-2), hoverSuppressed,
      stayedDismissed: !document.querySelector('.bubble') };
  })()`);
  assert.deepEqual(click.target, { kind: 'item', id: 'T-017', source: 'pm', host: 'dsh', providerId: '' });
  assert.deepEqual(click.ignored, [true, false], '透明留白穿透，泡本身可点击');
  assert.ok(click.hoverSuppressed && click.stayedDismissed);
  const quota = await win.webContents.executeJavaScript(`(() => {
    window.__push('right');
    document.querySelector('.bubble').click();
    return window.__clicks.at(-1);
  })()`);
  assert.deepEqual(quota, { kind: 'quota', id: '', source: 'quota', host: 'codex', providerId: 'codex-official' });
  const closeAndSwitch = await win.webContents.executeJavaScript(`(() => {
    const fixtures = 'bubble';
    window.__push(fixtures);
    document.querySelector('.host[data-host="zcode"]').click();
    const switched = !document.querySelector('.bubble');
    window.__push('left');
    window.__event('closing');
    window.__event('shown');
    window.__push('left');
    return switched && !document.querySelector('.bubble');
  })()`);
  assert.equal(closeAndSwitch, true, '切换角色和重新召唤都不会重播旧泡');
  await win.webContents.executeJavaScript(`window.__push('right', { bubbles: [{ key: 'expires', host: 'codex',
    kind: 'quota', text: '额度已用完', expiresAt: Date.now() + 50 }] }); true`);
  assert.equal(await win.webContents.executeJavaScript("!!document.querySelector('.bubble')"), true);
  await wait(105);
  assert.equal(await win.webContents.executeJavaScript("!!document.querySelector('.bubble')"), false);
  await dbg.sendCommand('Emulation.clearDeviceMetricsOverride');
  win.setContentSize(560, 700);
  await win.loadFile(path.join(ROOT, 'src', 'renderer', 'panel.html'));
  const ticketTarget = { root: PANEL_PROJECT, id: click.target.id, source: click.target.source };
  const panelData = { config: { appearance: SETTINGS.appearance, providers: [] }, snapshots: {}, ledgers: {} };
  await win.webContents.executeJavaScript(`window.__event('project:open', ${JSON.stringify(ticketTarget)});
    window.__event('data', ${JSON.stringify(panelData)}); true`);
  await wait(200);
  const ticketPage = await win.webContents.executeJavaScript(`(() => ({
    roots: window.__readRoots,
    open: [...document.querySelectorAll('.cp-card[open]')].map((el) => [el.dataset.source, el.dataset.id]),
    stillFolded: !!document.querySelector('.cp-card[data-source="legacy"]:not([open])'),
  }))()`);
  assert.deepEqual(ticketPage, { roots: [PANEL_PROJECT], open: [['pm', 'T-017']], stillFolded: true });
  await win.loadFile(path.join(ROOT, 'src', 'renderer', 'settings.html'),
    { hash: 'providers?source=' + encodeURIComponent(quota.providerId) });
  await wait(200);
  assert.equal(await win.webContents.executeJavaScript(
    "document.activeElement.value === 'Codex 官方额度' && !document.getElementById('tab-providers').classList.contains('hidden')"
  ), true);
  await win.webContents.executeJavaScript("window.__event('goto', 'providers?source=another'); true");
  assert.equal(await win.webContents.executeJavaScript('document.activeElement.value'), '另一个额度源');
  assert.deepEqual(consoleErrors, []);
  console.log('8 Electron scenes passed, including exact task and provider destinations.');
  dbg.detach();
  win.destroy();
  app.quit();
}

app.whenReady().then(main).catch((error) => {
  console.error(error);
  app.exit(1);
});
