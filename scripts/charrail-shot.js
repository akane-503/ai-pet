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
const BASELINE = process.env.AIPET_CHARRAIL_BASELINE_RENDERER;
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
const LONG_TITLE = '更新本机桌宠的五张常驻立绘并核对新版本保留当前模型';
const LONG_GAP = '安装包签名还没在本机验证；换目录安装会清掉现有安装，需要先确认备份路径';
const GAP_TICKET = TICKET('T-043', LONG_TITLE, 'confirm', { gap: LONG_GAP });
const GAP = model([
  ENTRY('codex', { tickets: [GAP_TICKET], percent: 82 }),
], planned([
  event('codex', 'submitted', 'T-043', { title: LONG_TITLE, gap: LONG_GAP, needsHuman: true }),
]));
const codexConfirm = ENTRY('codex', { tickets: [TICKET('T-029', LONG_TITLE, 'confirm')], percent: 82,
  note: '7 天已用 18%' });
codexConfirm.chip.title = LONG_TITLE;
const fish = ENTRY('dsh', { tickets: [], percent: null, model: 'deepseek-flash' });
fish.host = 'zcode';
fish.label = 'ZCode · DeepSeek';
fish.harness = 'zcode';
fish.harnessLabel = 'ZCode';
fish.observedModel = 'deepseek-flash';
fish.observedModelLabel = 'DeepSeek Flash';
fish.observedModelSource = 'zcode-db';
fish.observedAt = new Date(NOW - 120000).toISOString();
fish.harnessModel = 'deepseek-flash';
fish.quotaSource = '';
fish.quotaSourceLabel = '';
fish.stateLabel = '最近活跃';
fish.recentActivity = true;
fish.recentActivityLabel = '2 分钟前';
fish.quota.note = '';
fish.quota.availability = '未绑定额度源';
const HOVER = { ...model([codexConfirm, fish], [], 'summon'), relevant: [codexConfirm, fish], relevantMore: 11 };
const HOVER_CASES = {
  'hover-codex': { fixture: { ...HOVER, side: 'left' }, anchor: '[data-host="codex"]', scale: 1.25 },
  'hover-deepseek': { fixture: { ...HOVER, side: 'right' }, anchor: '[data-host="zcode"]', scale: 1.5 },
  'hover-more': { fixture: HOVER, anchor: '.more', scale: 1 },
};
// 选中头像后的工单小气泡：长标题顶到 300px 上限，短标题只包内容；都贴着被点的头像。
const LIST_ENTRY = ENTRY('codex', { tickets: [TICKET('T-029', LONG_TITLE, 'confirm')], percent: 82 });
LIST_ENTRY.label = 'codex';
const LIST_SHORT_ENTRY = ENTRY('zcode', { tickets: [TICKET('T-9', '短标题', 'review')], percent: 45, free: true, model: 'glm-5' });
LIST_SHORT_ENTRY.label = 'zcode';
const LIST_ONLY = { ...model([LIST_ENTRY, LIST_SHORT_ENTRY], [], 'summon'),
  relevant: [LIST_ENTRY, LIST_SHORT_ENTRY], relevantMore: 11, side: 'left' };
const LIST_BUBBLE = { ...model([LIST_ENTRY, LIST_SHORT_ENTRY], planned([
  event('codex', 'submitted', 'T-029', { title: LONG_TITLE, needsHuman: true }),
]), 'always'), side: 'left' };
// 3 个头像收起 / 6 个头像展开的常驻条，用来看展开收起时工单卡是否跟着被点头像。
const LIST_EXPAND = { ...WORKING, mode: 'always', side: 'left' };
const LIST_CASES = [
  { name: 'list', fixture: LIST_ONLY, anchor: '.host[data-host="codex"]', short: false, bubble: false },
  { name: 'list-short', fixture: LIST_ONLY, anchor: '.host[data-host="zcode"]', short: true, bubble: false },
  { name: 'list-bubble', fixture: LIST_BUBBLE, anchor: '.host[data-host="codex"]', short: false, bubble: true },
];
const FIXTURES = { idle: IDLE, working: WORKING, confirm: CONFIRM, bubble: BUBBLE, gap: GAP,
  summon: SUMMON, quiet: QUIET, left: LEFT, right: RIGHT,
  ...Object.fromEntries(Object.entries(HOVER_CASES).map(([name, props]) => [name, props.fixture])) };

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
window.__resize = [];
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
  resize: (size) => window.__resize.push({ w: size.width, h: size.height }),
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

async function verifyOverflow(win, dbg) {
  win.setContentSize(620, 240);
  await win.loadFile(path.join(BASELINE || path.join(ROOT, 'src', 'renderer'), 'charrail.html'));
  await wait(240);
  const pushRoster = (side, count) => win.webContents.executeJavaScript(
    `window.__push('summon', { side: ${JSON.stringify(side)}, relevantMore: ${count}, rosterMore: 0 }); true`);
  const readOverflow = () => win.webContents.executeJavaScript(`(() => {
    const control = document.querySelector('.more');
    const pill = control.querySelector('.more-pill');
    const rect = control.getBoundingClientRect();
    const lastHost = [...document.querySelectorAll('.host')].at(-1)?.getBoundingClientRect();
    const x = Math.floor(rect.x + rect.width / 2);
    const y = Math.floor(rect.y + rect.height / 2);
    return {
      text: control.textContent, expanded: control.getAttribute('aria-expanded'),
      label: control.getAttribute('aria-label'), arrow: pill && getComputedStyle(pill, '::after').transform,
      hosts: document.querySelectorAll('.host').length, focused: control === document.activeElement,
      x, y, width: rect.width, height: rect.height,
      fits: rect.right <= window.__resize.at(-1).w && (!lastHost || rect.left > lastHost.right),
      hit: document.elementFromPoint(x, y) === control,
      tip: document.querySelector('#tip .tip-name')?.textContent,
    };
  })()`);
  const clickOverflow = async (open, count) => {
    const state = await readOverflow();
    assert.equal(state.expanded, String(open));
    assert.equal(state.label, open ? '收起角色列表' : '展开其余 ' + count + ' 个角色');
    assert.equal(state.text, BASELINE ? (open ? '收起' : '展开 +' + count) : (open ? '' : '+' + count));
    assert.equal(state.hosts, (open ? SUMMON.roster : SUMMON.relevant).length);
    assert.ok(state.fits && state.hit, state.label + '在报告的窗口范围内，鼠标能命中');
    for (const type of ['mousePressed', 'mouseReleased']) {
      await dbg.sendCommand('Input.dispatchMouseEvent', { type, x: state.x, y: state.y, button: 'left', clickCount: 1 });
    }
  };
  const screenshot = async (name) => {
    await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
    const rect = await win.webContents.executeJavaScript(`(() => {
      document.documentElement.style.background = '#dbe3f0';
      const rail = document.querySelector('.rail').getBoundingClientRect();
      return { x: 0, y: Math.floor(rail.bottom - 62), width: Math.ceil(rail.width), height: 62 };
    })()`);
    await wait(330);
    const image = await win.webContents.capturePage(rect);
    fs.writeFileSync(path.join(OUT, 'charrail-roster-' + name + '.png'), image.toPNG());
  };

  const arrows = {};
  for (const side of ['right', 'left']) {
    await pushRoster(side, 11);
    const closed = await readOverflow();
    if (side === 'right') await screenshot('collapsed');
    await clickOverflow(false, 11);
    await wait(140);
    const open = await readOverflow();
    assert.ok(open.expanded === 'true' && open.focused);
    assert.deepEqual([open.width, open.height], [closed.width, closed.height], '展开不改变按钮的命中尺寸');
    arrows[side] = { open: open.arrow, closed: closed.arrow };
    if (side === 'right') {
      // 花名册里的 HY 必须从真实资源成功解码。T-071 之后头像走 128 档分档图，
      // 所以这里断言的是 tiers/hy@128.webp，而不是原图 assets/characters/hy.png。
      const hyLoaded = await win.webContents.executeJavaScript(`(() => {
        const host = document.querySelector('.host[data-character="hy"]');
        const img = host?.querySelector('.face');
        return !!img && img.complete && img.naturalWidth > 0 && host.dataset.mono !== '1';
      })()`);
      assert.ok(hyLoaded, '花名册中 HY 能加载 assets/characters/tiers/hy@128.webp');
      await screenshot('expanded');
    }
    await pushRoster(side, 100);
    assert.ok((await readOverflow()).focused, '轮询刷新保留收起按钮焦点');
    await clickOverflow(true, 100);
    const triple = await readOverflow();
    await pushRoster(side, 1);
    const single = await readOverflow();
    assert.deepEqual([single.x, single.width, single.height], [triple.x, triple.width, triple.height], '计数变化不移动按钮');
    assert.ok(single.focused);
    if (!BASELINE) assert.equal(single.tip, '展开其余 1 个角色', '焦点提示随计数更新');
    await clickOverflow(false, 1);
    await clickOverflow(true, 1);
    assert.equal((await readOverflow()).expanded, 'false', '反复操作仍能收起');
  }
  if (!BASELINE) {
    assert.notEqual(arrows.right.open, arrows.right.closed, '箭头随展开状态翻转');
    assert.deepEqual(arrows.left, { open: arrows.right.closed, closed: arrows.right.open }, '箭头随桌宠贴边翻转');
  }

  await win.webContents.executeJavaScript(`document.activeElement?.blur(); true`);
  const neighbor = await win.webContents.executeJavaScript(`(() => {
    const host = [...document.querySelectorAll('.host')].at(-1);
    const rect = host.getBoundingClientRect();
    return { x: Math.floor(rect.right - 4), y: Math.floor(rect.y + rect.height / 2), host: host.dataset.host };
  })()`);
  await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: neighbor.x, y: neighbor.y });
  await wait(210);
  const nearTip = await win.webContents.executeJavaScript(`(() => {
    const hovered = document.querySelector('.host[aria-describedby="tip"]');
    return { hidden: document.querySelector('#tip').hidden, host: hovered?.dataset.host };
  })()`);
  assert.deepEqual(nearTip, { hidden: false, host: neighbor.host }, '邻近头像悬停仍属于头像');
}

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
  await win.loadFile(path.join(BASELINE || path.join(ROOT, 'src', 'renderer'), 'charrail.html'));
  // 调试证据脚本：executeJavaScript 失败时把具体片段写入日志，避免只剩 Electron 的通用错误。
  const runScript = win.webContents.executeJavaScript.bind(win.webContents);
  win.webContents.executeJavaScript = async (code, ...rest) => {
    try { return await runScript(code, ...rest); } catch (error) {
      fs.appendFileSync(path.join(OUT, 'charrail-shot-failed-script.log'),
        'FAILED SCRIPT:\n' + String(code).slice(0, 1200) + '\nERROR: ' + (error && error.stack || error) + '\n\n');
      throw error;
    }
  };
  await wait(250);
  win.setOpacity(0);
  win.showInactive();
  const dbg = win.webContents.debugger;
  if (!dbg.isAttached()) dbg.attach('1.3');
  await dbg.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  // 透明条在纯透明背景上看不清：垫一层桌面感的浅灰，只为截图证据，不影响真实窗口。
  await win.webContents.executeJavaScript("document.documentElement.style.background = '#dbe3f0'; true");
  if (process.env.AIPET_CHARRAIL_OVERFLOW_ONLY) {
    await verifyOverflow(win, dbg);
    console.log('Overflow verified for both edges and +1 / +11 / +100.');
    dbg.detach();
    win.destroy();
    app.quit();
    return;
  }
  const scenes = BASELINE ? Object.keys(HOVER_CASES) : Object.keys(FIXTURES);
  for (const name of scenes) {
    const hover = HOVER_CASES[name];
    const scale = hover?.scale ?? (name === 'left' ? 1.25 : name === 'right' ? 1.5 : 1);
    await dbg.sendCommand('Emulation.setDeviceMetricsOverride', { width: 0, height: 0, deviceScaleFactor: scale, mobile: false });
    await win.webContents.executeJavaScript(`document.dispatchEvent(new MouseEvent('mouseleave')); window.__push(${JSON.stringify(name)}); true`);
    await wait(300);
    if (hover || name === 'summon') {
      const target = JSON.stringify(hover?.anchor || '.host');
      await win.webContents.executeJavaScript(`document.querySelector(${target}).dispatchEvent(new MouseEvent('mouseenter')); true`);
      await wait(280);
    }
    // 只截值守条本身：按渲染后的真实尺寸收紧窗口，避免大片空白。
    const box = await win.webContents.executeJavaScript(
      "(() => { const r = document.getElementById('rail').getBoundingClientRect(); return { w: Math.ceil(r.width) + 8, h: Math.ceil(r.height) + 8 }; })()",
    );
    // 用同一几何函数验证屏幕边缘下的窗口范围；浏览器页仍在透明窗口内离屏采样。
    const area = { x: -1280, y: 0, width: 1280, height: 800 };
    const left = name === 'left' || hover?.fixture.side === 'left';
    const pet = { x: left ? -92 : -1280, y: hover ? 680 : 1, width: 92, height: 120 };
    const place = charRailPlace(pet, area, { width: Math.ceil(box.w / 4) * 4, height: Math.ceil(box.h / 4) * 4 }, 2);
    assert.ok(place.x >= area.x && place.x + place.width <= area.x + area.width);
    assert.ok(place.y >= area.y && place.y + place.height <= area.y + area.height);
    if (name === 'left' || name === 'right') assert.equal(place.side, name);
    if (hover) assert.equal(place.y + place.height, area.y + area.height - 2, '悬停时头像继续贴脚');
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
    let tipSpot = null;
    if (hover && !BASELINE) {
      const info = await win.webContents.executeJavaScript(`(() => {
        const tip = document.getElementById('tip');
        const anchor = document.querySelector(${JSON.stringify(hover.anchor)});
        const box = tip.getBoundingClientRect();
        const face = anchor.querySelector('.face');
        const task = tip.querySelector('.tip-task');
        const events = window.__ignore;
        const x = Math.round((box.left + box.right) / 2);
        const y = Math.round((box.top + box.bottom) / 2);
        const shown = !tip.hidden;
        const owner = anchor.getAttribute('aria-describedby');
        const taskHeight = task?.getBoundingClientRect().height;
        const ring = anchor.getBoundingClientRect().top;
        document.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y }));
        return { shown, shownAfter: !tip.hidden, text: tip.textContent, x: box.left, right: box.right,
          bottom: box.bottom, top: box.top, width: innerWidth, ring,
          pointer: getComputedStyle(tip).pointerEvents, ignored: events.at(-1),
          nativeTitles: document.querySelectorAll('.rail [title]').length, owner,
          taskLines: task ? taskHeight / parseFloat(getComputedStyle(task).lineHeight) : 0,
          filter: face && getComputedStyle(face).filter };
      })()`);
      tipSpot = { x: Math.round((info.x + info.right) / 2), y: Math.round((info.top + info.bottom) / 2) };
      assert.ok(info.shown && info.shownAfter && info.owner === 'tip' && info.nativeTitles === 0, name + ' ' + JSON.stringify(info));
      assert.ok(info.x >= 0 && info.right <= info.width && info.top >= 0 && info.bottom < info.ring, name + ' ' + JSON.stringify(info));
      // 卡片可悬停：指针移到卡片上时窗口保持可交互，不会因为“透明区穿透”把卡片收掉。
      assert.equal(info.pointer, 'auto');
      assert.equal(info.ignored, false);
      if (name === 'hover-codex') {
        assert.ok(info.text.includes(LONG_TITLE) && info.taskLines >= 2);
      } else if (name === 'hover-deepseek') {
        assert.ok(info.text.includes('最近活跃') && info.text.includes('deepseek-flash') && info.text.includes('未绑定额度源'));
        assert.ok(info.text.includes('Harness · ZCode') && info.text.includes('DeepSeek Flash'),
          'Harness 与真实观察模型分开显示：' + info.text);
        assert.equal(info.filter, 'none');
      } else {
        assert.ok(info.text.includes('展开其余 11 个角色'));
      }
      // 自造 mousemove 落在卡片上只算继续停留，指针回到头像重取截图。
      await win.webContents.executeJavaScript(`document.querySelector(${JSON.stringify(hover.anchor)})
        .dispatchEvent(new MouseEvent('mouseenter')); true`);
      await wait(220);
    }
    const image = await win.webContents.capturePage();
    fs.writeFileSync(path.join(OUT, 'charrail-' + name + '.png'), image.toPNG());
    if (hover && !BASELINE) {
      // 离开有 260ms 缓冲：先确认当下没立刻闪掉，再等它收。
      const leaveStart = await win.webContents.executeJavaScript(`(() => {
        document.querySelector(${JSON.stringify(hover.anchor)}).dispatchEvent(new MouseEvent('mouseleave'));
        document.dispatchEvent(new MouseEvent('mousemove', { clientX: 1, clientY: 1 }));
        return document.getElementById('tip').hidden;
      })()`);
      assert.equal(leaveStart, false, '离开头像的瞬间卡片不闪掉');
      await wait(110);
      assert.equal(await win.webContents.executeJavaScript("document.getElementById('tip').hidden"), false,
        '离开缓冲未到时不收起（轻移/间隙不闪）');
      await wait(220);
      const left = await win.webContents.executeJavaScript("document.getElementById('tip').hidden");
      assert.equal(left, true, '离开缓冲后卡片收起');
      // 卡片收起后原位置只剩透明留白：指针扫过不重新触发卡片，也不拦下面窗口的点击。
      const ghost = await win.webContents.executeJavaScript(`(() => {
        document.dispatchEvent(new MouseEvent('mousemove', { clientX: ${tipSpot.x}, clientY: ${tipSpot.y} }));
        return { hidden: document.getElementById('tip').hidden, ignored: window.__ignore.at(-1) };
      })()`);
      assert.deepEqual(ghost, { hidden: true, ignored: true }, name + ' 卡片留白穿透: ' + JSON.stringify(ghost));
      await wait(200);
      assert.equal(await win.webContents.executeJavaScript("document.getElementById('tip').hidden"), true,
        name + ' 透明留白不触发悬停卡');
    }
  }
  if (BASELINE) {
    console.log('Baseline Electron hover scenes captured.');
    dbg.detach();
    win.destroy();
    app.quit();
    return;
  }
  // 透明留白仍然穿透，主泡本身可点击。
  await win.webContents.executeJavaScript("document.dispatchEvent(new MouseEvent('mouseleave')); true");
  await wait(360);
  const pass = await win.webContents.executeJavaScript(`(() => {
    window.__ignore.length = 0;
    window.__push('left');
    const move = (x, y) => document.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y }));
    const bubble = document.querySelector('.bubble');
    if (!bubble) return { missing: true, tipHidden: document.getElementById('tip').hidden };
    const r = bubble.getBoundingClientRect();
    const bx = Math.round((r.left + r.right) / 2), by = Math.round((r.top + r.bottom) / 2);
    move(bx, by);
    move(1, 1);
    move(bx, by);
    return window.__ignore.slice(-3);
  })()`);
  assert.ok(Array.isArray(pass), '事件气泡应存在: ' + JSON.stringify(pass));
  assert.deepEqual(pass, [false, true, false], '透明留白穿透，主泡本身可点击: ' + JSON.stringify(pass));

  // T-073：悬停卡出现时事件气泡让位；卡片收起后事件气泡再补显。
  await win.webContents.executeJavaScript(`window.__push('left'); window.__resize.length = 0;
    document.querySelector('.host[data-host="codex"]').dispatchEvent(new MouseEvent('mouseenter')); true`);
  await wait(260);
  const firstSize = await win.webContents.executeJavaScript(
    '({ count: window.__resize.length, last: window.__resize.at(-1) || null })',
  );
  const coexist = await win.webContents.executeJavaScript(`(() => {
    const tip = document.getElementById('tip');
    const bubble = document.querySelector('.bubble');
    return { tipShown: !tip.hidden, bubbleShown: !!bubble,
      text: tip.textContent, bubbleText: bubble?.textContent || '' };
  })()`);
  assert.ok(coexist.tipShown && !coexist.bubbleShown,
    '悬停卡显示时事件气泡让位: ' + JSON.stringify(coexist));
  assert.ok(coexist.text.includes('Codex'));
  // 记录让位证据（卡片在、事件泡不在）。
  const coexistBox = await win.webContents.executeJavaScript(
    "(() => { const r = document.getElementById('rail').getBoundingClientRect(); return { w: Math.ceil(r.width) + 8, h: Math.ceil(r.height) + 8 }; })()",
  );
  win.setContentSize(Math.ceil(coexistBox.w / 4) * 4, Math.ceil(coexistBox.h / 4) * 4);
  await wait(160);
  fs.writeFileSync(path.join(OUT, 'charrail-hover-yield-bubble.png'), (await win.webContents.capturePage()).toPNG());
  // 卡片收起：事件气泡补显（渲染层自己保留气泡状态，主进程 deferred 在真实链路里兜底）。
  await win.webContents.executeJavaScript(`
    document.querySelector('.host[data-host="codex"]').dispatchEvent(new MouseEvent('mouseleave'));
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 1, clientY: 1 }));
    true`);
  await wait(320);
  const restoredBubble = await win.webContents.executeJavaScript(`(() => {
    const tip = document.getElementById('tip');
    const bubble = document.querySelector('.bubble');
    return { tipHidden: tip.hidden, bubbleShown: !!bubble, text: bubble?.textContent || '' };
  })()`);
  assert.ok(restoredBubble.tipHidden && restoredBubble.bubbleShown,
    '悬停卡收起后事件气泡补显: ' + JSON.stringify(restoredBubble));

  // 轻移：指针在头像和旁边 4px 间隙之间来回抖，卡片不闪、不重复 resize；
  // 停回头像后，抖动途中起过的收起计时器不会迟到把卡片收掉。
  await win.webContents.executeJavaScript(
    "document.querySelector('.host[data-host=\"codex\"]').dispatchEvent(new MouseEvent('mouseenter')); true");
  await wait(220);
  const wobbleBase = await win.webContents.executeJavaScript(
    '({ count: window.__resize.length, last: window.__resize.at(-1) || null })',
  );
  const wobble = await win.webContents.executeJavaScript(`(() => {
    const tip = document.getElementById('tip');
    const r = document.querySelector('.host[data-host="codex"]').getBoundingClientRect();
    const y = Math.round((r.top + r.bottom) / 2);
    const on = Math.round((r.left + r.right) / 2), gap = Math.round(r.right + 2);
    const seen = [];
    for (const x of [on, gap, on, gap, on]) {
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y }));
      seen.push(tip.hidden);
    }
    return { seen, text: tip.textContent,
      gapKey: document.elementFromPoint(gap, y)?.closest('[data-tip-key]')?.dataset.tipKey || '' };
  })()`);
  assert.equal(wobble.gapKey, '', '头像间隙不属于任何头像: ' + JSON.stringify(wobble));
  assert.deepEqual(wobble.seen, [false, false, false, false, false], '轻移抖动时卡片不闪');
  await wait(320);
  const settled = await win.webContents.executeJavaScript(`(() => {
    const tip = document.getElementById('tip');
    return { hidden: tip.hidden, text: tip.textContent, count: window.__resize.length };
  })()`);
  assert.ok(!settled.hidden && settled.text === wobble.text, '抖完停在头像上卡片保持: ' + JSON.stringify(settled));
  assert.equal(settled.count, wobbleBase.count, '轻移抖动不触发窗口 resize');

  // 相邻头像切换：先保持旧卡，驻留到新头像后才换内容，不闪空档。
  const jitter = await win.webContents.executeJavaScript(`(() => {
    const tip = document.getElementById('tip');
    const before = tip.textContent;
    document.querySelector('.host[data-host="codex"]').dispatchEvent(new MouseEvent('mouseleave'));
    document.querySelector('.host[data-host="zcode"]').dispatchEvent(new MouseEvent('mouseenter'));
    return { hidden: tip.hidden, before };
  })()`);
  assert.equal(jitter.hidden, false, '相邻头像切换时卡片不闪掉');
  await wait(110);
  assert.equal(await win.webContents.executeJavaScript("document.getElementById('tip').textContent.includes('Zcode')"), false,
    '驻留未到不抢换内容');
  await wait(120);
  const switchedTip = await win.webContents.executeJavaScript("document.getElementById('tip').textContent");
  assert.ok(switchedTip.includes('Zcode'), '驻留到位后切到新头像内容');
  const afterSize = await win.webContents.executeJavaScript(
    '({ count: window.__resize.length, last: window.__resize.at(-1) || null })',
  );
  assert.equal(afterSize.count, wobbleBase.count, '相邻头像之间换卡不重复 resize 窗口');
  assert.deepEqual(afterSize.last, wobbleBase.last);

  // 点击主泡：泡消失，卡片仍在，不互相取消。
  // T-073 后事件气泡在卡片期间让位，先收起悬停卡让事件气泡回来。
  await win.webContents.executeJavaScript(`
    document.querySelector('.host[data-host="zcode"]')?.dispatchEvent(new MouseEvent('mouseleave'));
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 1, clientY: 1 }));
    true`);
  await wait(340);
  const click = await win.webContents.executeJavaScript(`(() => {
    const bubble = document.querySelector('.bubble');
    bubble.click();
    window.__push('left');
    return { target: window.__clicks.at(-1), tipHidden: document.getElementById('tip').hidden,
      stayedDismissed: !document.querySelector('.bubble') };
  })()`);
  assert.deepEqual(click.target, { kind: 'item', id: 'T-017', source: 'pm', host: 'dsh', character: 'deepseek', lane: '', providerId: '' });
  assert.ok(click.stayedDismissed && click.tipHidden, '点掉主泡不会重开悬停卡: ' + JSON.stringify(click));

  // 卡片所属头像被数据刷新移走，而指针已停到另一个头像上：新头像的卡要接上，不能悬空等不到。
  const withoutZcode = LEFT.relevant.filter((entry) => entry.host !== 'zcode');
  await win.webContents.executeJavaScript(`document.querySelector('.host[data-host="codex"]').dispatchEvent(new MouseEvent('mouseenter'));
    window.__push('left', { relevant: ${JSON.stringify(withoutZcode)} }); true`);
  await wait(220);
  const handover = await win.webContents.executeJavaScript(`(() => {
    const tip = document.getElementById('tip');
    return { hidden: tip.hidden, text: tip.textContent, gone: !document.querySelector('.host[data-host="zcode"]'),
      owner: document.querySelector('[aria-describedby="tip"]')?.dataset.host || '' };
  })()`);
  assert.ok(handover.gone && !handover.hidden && handover.owner === 'codex' && handover.text.includes('Codex'),
    '旧卡头像消失后接上指针所在头像的卡: ' + JSON.stringify(handover));
  await win.webContents.executeJavaScript(`
    document.dispatchEvent(new MouseEvent('mouseleave'));
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 1, clientY: 1 }));
    true`);
  await wait(340);
  const quota = await win.webContents.executeJavaScript(`(() => {
    window.__push('right');
    document.querySelector('.bubble').click();
    return window.__clicks.at(-1);
  })()`);
  assert.deepEqual(quota, { kind: 'quota', id: '', source: 'quota', host: 'codex', character: 'codex', lane: '', providerId: 'codex-official' });
  const closeAndSwitch = await win.webContents.executeJavaScript(`(() => {
    const fixtures = 'bubble';
    window.__push(fixtures);
    document.querySelector('.host[data-host="zcode"]').click();
    const switched = !document.querySelector('.bubble');
    window.__push('left');
    window.__event('closing');
    window.__event('shown');
    window.__push('left');
    return { switched, afterClosing: !document.querySelector('.bubble') };
  })()`);
  assert.ok(closeAndSwitch.switched && closeAndSwitch.afterClosing,
    '切换角色和重新召唤都不会重播旧泡: ' + JSON.stringify(closeAndSwitch));
  await win.webContents.executeJavaScript(`window.__push('right', { bubbles: [{ key: 'expires', host: 'codex',
    kind: 'quota', text: '额度已用完', expiresAt: Date.now() + 50 }] }); true`);
  assert.equal(await win.webContents.executeJavaScript("!!document.querySelector('.bubble')"), true);
  await wait(105);
  assert.equal(await win.webContents.executeJavaScript("!!document.querySelector('.bubble')"), false);

  // ---- 选中头像的工单小气泡：白底=内容盒、贴头像、100/125/150% DPI 不裁切 ----
  const readList = (anchorSelector) => win.webContents.executeJavaScript(`(() => {
    const R = (el) => { if (!el) return null; const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom, top: r.top }; };
    const list = document.getElementById('host-list');
    const ticket = list.querySelector('.ticket');
    const lane = ticket && ticket.querySelector('.lane');
    const tip = document.getElementById('tip');
    const anchor = document.querySelector(${JSON.stringify(anchorSelector)});
    const ring = anchor.querySelector('.ring');
    const bubble = document.querySelector('.bubble');
    return { dpr: devicePixelRatio, width: innerWidth, height: innerHeight,
      list: R(list), ticket: R(ticket), lane: R(lane), ring: R(ring), bubble: R(bubble), tip: R(tip),
      tipShown: !tip.hidden, tipText: tip.textContent, shown: !list.hidden,
      tail: parseFloat(list.style.getPropertyValue('--list-tail-x')) || 0,
      marker: list.dataset.marker || '', text: list.textContent };
  })()`);
  const syncWindow = async () => {
    for (let i = 0; i < 4; i++) {
      const size = await win.webContents.executeJavaScript(
        "(() => { const r = document.getElementById('rail').getBoundingClientRect(); return { w: Math.max(1, Math.round(r.width)), h: Math.max(1, Math.round(r.height)) }; })()",
      );
      win.setContentSize(size.w, size.h);
      await wait(100);
    }
  };
  for (const scale of [1, 1.25, 1.5]) {
    for (const scene of LIST_CASES) {
      await dbg.sendCommand('Emulation.setDeviceMetricsOverride', { width: 0, height: 0, deviceScaleFactor: scale, mobile: false });
      await win.webContents.executeJavaScript(
        `document.getElementById('rail').click(); window.__event('data', ${JSON.stringify(scene.fixture)}); true`,
      );
      await wait(280);
      await win.webContents.executeJavaScript(`document.querySelector(${JSON.stringify(scene.anchor)}).click(); true`);
      await wait(340);
      await syncWindow();
      const geo = await readList(scene.anchor);
      const label = scene.name + ' @' + Math.round(scale * 100) + '% ' + JSON.stringify(geo);
      assert.equal(geo.dpr, scale, label);
      assert.ok(geo.shown && geo.list.w > 0, '工单卡显示: ' + label);
      assert.ok(geo.list.x >= -0.5 && geo.list.right <= geo.width + 0.5, '工单卡在窗口内: ' + label);
      assert.ok(geo.lane && geo.lane.right <= geo.list.right - 4, '工单行不被白底裁掉: ' + label);
      assert.ok(geo.list.right - geo.ticket.right <= 8, '白底右侧只留内边距: ' + label);
      assert.ok(geo.ticket.x - geo.list.x <= 9, '白底左侧只留内边距: ' + label);
      assert.ok(geo.list.w - geo.ticket.w <= 16, '白底与内容同宽: ' + label);
      assert.ok(geo.list.bottom < geo.ring.top, '工单卡在头像上方: ' + label);
      assert.ok(Math.abs((geo.list.x + geo.tail) - (geo.ring.x + geo.ring.w / 2)) <= 3, '尾巴对准被点头像: ' + label);
      if (scene.short) assert.ok(geo.list.w < 280, '短内容不铺满 300px 白板: ' + label);
      if (scene.bubble) {
        assert.equal(geo.bubble, null, '工单卡显示时事件泡让位: ' + label);
      }
      const shot = await dbg.sendCommand('Page.captureScreenshot', { format: 'png', fromSurface: true });
      fs.writeFileSync(path.join(OUT, 'charrail-' + scene.name + '-' + Math.round(scale * 100) + '.png'),
        Buffer.from(shot.data, 'base64'));
    }
  }

  // 刷新、相邻头像、260ms 缓冲、主泡弹出/收起：卡片本身不重造、不移动。
  await dbg.sendCommand('Emulation.setDeviceMetricsOverride', { width: 0, height: 0, deviceScaleFactor: 1.5, mobile: false });
  await win.webContents.executeJavaScript(
    `document.getElementById('rail').click(); window.__event('data', ${JSON.stringify(LIST_ONLY)}); true`,
  );
  await wait(280);
  await win.webContents.executeJavaScript("document.querySelector('.host[data-host=\"codex\"]').click(); true");
  await wait(340);
  await syncWindow();
  const base = await readList('.host[data-host="codex"]');
  const readRowTop = () => win.webContents.executeJavaScript(
    "document.getElementById('row').getBoundingClientRect().top",
  );
  const rowBase = await readRowTop();
  const baseRel = { x: Math.round(base.list.x), w: Math.round(base.list.w),
    gap: Math.round((rowBase - base.list.bottom) * 10) / 10, tail: Math.round(base.list.x + base.tail) };
  await win.webContents.executeJavaScript(
    "document.getElementById('host-list').dataset.marker='keep'; window.__event('data', " + JSON.stringify(LIST_ONLY) + "); true",
  );
  await wait(240);
  const refreshed = await readList('.host[data-host="codex"]');
  assert.equal(refreshed.marker, 'keep', '轮询刷新不重造工单卡');
  assert.deepEqual({ x: Math.round(refreshed.list.x), w: Math.round(refreshed.list.w),
    gap: Math.round(((await readRowTop()) - refreshed.list.bottom) * 10) / 10, tail: Math.round(refreshed.list.x + refreshed.tail) },
  baseRel, '刷新时卡片不跳');
  // 相邻头像换悬停卡：先停在 codex，再移到 zcode，卡片不跟着换也不移动。
  await win.webContents.executeJavaScript(`(() => {
    const n = document.querySelector('.host[data-host="zcode"]');
    const r = n.getBoundingClientRect();
    n.dispatchEvent(new MouseEvent('mouseenter'));
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: Math.round((r.left + r.right) / 2), clientY: Math.round((r.top + r.bottom) / 2) }));
    return true;
  })()`);
  await wait(260);
  const hovered = await readList('.host[data-host="codex"]');
  assert.ok(hovered.tipShown && hovered.tipText.includes('zcode'), '相邻头像悬停显示自己的卡');
  assert.ok(hovered.text.includes('T-029'), '选中的工单卡内容不被悬停卡换掉');
  assert.deepEqual({ x: Math.round(hovered.list.x), w: Math.round(hovered.list.w),
    gap: Math.round(((await readRowTop()) - hovered.list.bottom) * 10) / 10, tail: Math.round(hovered.list.x + hovered.tail) },
  baseRel, '相邻头像切换时工单卡不动');
  // 离开头像 110ms（缓冲内）和 330ms（缓冲后）卡片都不动。
  await win.webContents.executeJavaScript(`document.querySelector('.host[data-host="zcode"]').dispatchEvent(new MouseEvent('mouseleave'));
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 1, clientY: 1 })); true`);
  await wait(110);
  const during = await readList('.host[data-host="codex"]');
  assert.deepEqual({ x: Math.round(during.list.x), w: Math.round(during.list.w),
    gap: Math.round(((await readRowTop()) - during.list.bottom) * 10) / 10, tail: Math.round(during.list.x + during.tail) },
  baseRel, '260ms 缓冲内工单卡不动');
  await wait(220);
  const after = await readList('.host[data-host="codex"]');
  assert.deepEqual({ x: Math.round(after.list.x), w: Math.round(after.list.w),
    gap: Math.round(((await readRowTop()) - after.list.bottom) * 10) / 10, tail: Math.round(after.list.x + after.tail) },
  baseRel, '越过 260ms 缓冲后工单卡不动');
  // 工单卡期间事件泡让位；数据变化仍不移动卡片。
  await win.webContents.executeJavaScript(
    `window.__event('data', Object.assign({}, ${JSON.stringify(LIST_ONLY)}, { bubbles: [${JSON.stringify({
      key: 'list-bubble', host: 'codex', character: 'codex', type: 'submitted', kind: 'submitted',
      label: '需要处理', title: LONG_TITLE, itemId: 'T-029', source: 'pm', dedupeKey: 'list-bubble', expiresAt: Date.now() + 60000,
    })}] })); true`,
  );
  await wait(300);
  const popped = await readList('.host[data-host="codex"]');
  assert.equal(popped.bubble, null, '工单卡显示时事件泡让位');
  assert.deepEqual({ x: Math.round(popped.list.x), w: Math.round(popped.list.w),
    gap: Math.round(((await readRowTop()) - popped.list.bottom) * 10) / 10, tail: Math.round(popped.list.x + popped.tail) },
  baseRel, '事件泡到达时工单卡不跳');
  await win.webContents.executeJavaScript(`window.__event('data', ${JSON.stringify(LIST_ONLY)}); true`);
  await wait(300);
  const collapsed = await readList('.host[data-host="codex"]');
  assert.deepEqual({ x: Math.round(collapsed.list.x), w: Math.round(collapsed.list.w),
    gap: Math.round(((await readRowTop()) - collapsed.list.bottom) * 10) / 10, tail: Math.round(collapsed.list.x + collapsed.tail) },
  baseRel, '事件泡收起时工单卡不跳');

  // 展开/收起：3→6 个头像时卡片继续贴着头像；收起后选中清空、卡片和车道一起消失。
  await win.webContents.executeJavaScript(
    `document.getElementById('rail').click(); window.__event('data', ${JSON.stringify(LIST_EXPAND)}); true`,
  );
  await wait(280);
  await win.webContents.executeJavaScript("document.querySelector('.host[data-host=\"codex\"]').click(); true");
  await wait(340);
  await syncWindow();
  const beforeExpand = await readList('.host[data-host="codex"]');
  assert.ok(beforeExpand.shown, '展开前工单卡显示');
  await win.webContents.executeJavaScript(
    "document.getElementById('host-list').dataset.marker='expand'; document.getElementById('rail').dispatchEvent(new MouseEvent('mouseenter')); true",
  );
  await wait(300);
  const expandedState = await readList('.host[data-host="codex"]');
  assert.ok(expandedState.shown, '展开后工单卡仍显示');
  assert.equal(expandedState.marker, 'expand', '展开不重建工单卡');
  assert.ok(expandedState.list.bottom < expandedState.ring.top, '展开后工单卡仍在头像上方');
  assert.ok(Math.abs((expandedState.list.x + expandedState.tail) - (expandedState.ring.x + expandedState.ring.w / 2)) <= 3,
    '展开后尾巴仍对准被点头像');
  await win.webContents.executeJavaScript("document.getElementById('rail').dispatchEvent(new MouseEvent('mouseleave')); true");
  await wait(430);
  const collapsedState = await win.webContents.executeJavaScript(`(() => {
    const list = document.getElementById('host-list');
    return { hidden: list.hidden, listSpace: document.querySelector('.bubbles').style.getPropertyValue('--list-space'),
      railMin: document.getElementById('rail').style.getPropertyValue('min-width') };
  })()`);
  assert.deepEqual(collapsedState, { hidden: true, listSpace: '', railMin: '' }, '收起后工单卡和车道一起消失');
  await win.webContents.executeJavaScript("document.getElementById('rail').click(); true");
  await wait(160);

  await verifyOverflow(win, dbg);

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
  console.log(`${scenes.length} Electron scenes and ${LIST_CASES.length * 3} list DPI scenes passed, including hover cards and exact task and provider destinations.`);
  dbg.detach();
  win.destroy();
  app.quit();
}

app.whenReady().then(main).catch((error) => {
  console.error(error);
  app.exit(1);
});
