'use strict';
// T-105 桌宠右键自绘菜单：模型 + 渲染端 + 零回退。
// 模型：vm 载入 main.js 的 petMenuModel 段，喂不同能力组合断言 id / icon / 危险项 / 可序列化。
// 渲染：vm 载入 petmenu.js，配一套最小 DOM / window.petMenu，断言渲染、子菜单、禁用、run、键盘。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const MAIN = path.join(__dirname, '..', 'src', 'main', 'main.js');
const PETMENU_JS = path.join(__dirname, '..', 'src', 'renderer', 'petmenu.js');
const read = (p) => fs.readFileSync(p, 'utf8');

/* ------------------------------------------------------------------ *
 * 模型：petMenuModel 从 petMenuTemplate 生成可序列化结构
 * ------------------------------------------------------------------ */
const FULL_BUILD = [
  { id: 'headpat', label: '摸摸头', click: () => {} },
  { id: 'launch-current', label: '打开 Codex', click: () => {} },
  { id: 'handoff', label: '转接到其他工具…', click: () => {} },
  { id: 'notifications', label: '消息记录（2 条未读）', click: () => {} },
  { id: 'project-menu', label: '项目与架构', submenu: [
    { id: 'project-progress', label: '项目进度…', click: () => {} },
    { id: 'project-modules', label: '模块进度…', click: () => {} },
    { id: 'agent-map', label: 'Agent 架构图…', click: () => {} },
  ] },
  { id: 'settings', label: '设置…', click: () => {} },
];

// 与 main.js CHARACTERS 的 deepseek / minimax 真实调色板一致（供 petMenuModel 的 colors 断言用）。
const TEST_CHARACTERS = [
  { id: 'deepseek', name: 'DeepSeek', keys: ['deepseek'], colors: ['#203170', '#536ba9', '#7b8cb3'] },
  { id: 'minimax', name: 'MiniMax', keys: ['minimax'], colors: ['#733650', '#9c5775', '#ba849c'] },
];

function modelContext({ handoff = true, pm = true, job = null, parked = null, source = null, build = FULL_BUILD, character = null } = {}) {
  return {
    canUseHandoff: () => handoff,
    canUsePm: () => pm,
    canUseModelApi: () => true,
    liveCapabilities: () => ({}),
    buildMenuTemplate: () => build,
    handoffJob: job,
    lastHandoffJob: parked ? { ...parked } : null,
    currentHandoffSource: () => source,
    handoffAction: () => {},
    sendPet: () => {},
    setPetVisible: () => {},
    // 角色调色板：与 main.js CHARACTERS 里 deepseek / minimax 的真实色值一致。
    CHARACTERS: TEST_CHARACTERS,
    allCharacters: () => TEST_CHARACTERS,
    currentCharacter: character,
    resolveCharacter: () => character || 'deepseek',
  };
}

function loadModel(overrides) {
  const src = read(MAIN);
  const ctx = vm.createContext(modelContext(overrides));
  vm.runInContext(src.slice(src.indexOf('function petMenuTemplate('), src.indexOf('function updateTrayMenu(')), ctx);
  const { groups, clicks, colors } = vm.runInContext('petMenuModel()', ctx);
  return { groups: JSON.parse(JSON.stringify(groups)), clicks, colors };
}
const flatten = (groups) => {
  const out = [];
  for (const g of groups) for (const it of g.items) { out.push(it); for (const c of it.children || []) out.push(c); }
  return out;
};
const idsOf = (groups) => flatten(groups).map((i) => i.id);

test('模型：交接进行中 + 有来源，出现交接组 / 动作组 / 项目组，图标与危险项齐全', () => {
  const { groups, clicks } = loadModel({ job: { id: 9, text: 'fixture', canMarkReturned: true }, source: { title: 'live' } });
  const all = flatten(groups);
  const ids = idsOf(groups);
  for (const id of ['handoff-copy', 'handoff-returned', 'handoff-close', 'handoff-cancel']) assert.ok(ids.includes(id), '交接组有 ' + id);
  for (const id of ['headpat', 'pet-say', 'launch-current', 'handoff', 'notifications']) assert.ok(ids.includes(id), '快捷动作有 ' + id);
  for (const id of ['project-menu', 'project-progress', 'project-modules', 'agent-map', 'settings', 'pet-hide']) assert.ok(ids.includes(id), '项目与设置组有 ' + id);
  assert.equal(all.find((i) => i.id === 'handoff-cancel').danger, true, '取消交接是危险项');
  assert.equal(all.find((i) => i.id === 'handoff-copy').icon, '📋');
  assert.equal(all.find((i) => i.id === 'handoff-returned').icon, '✅');
  assert.equal(all.find((i) => i.id === 'handoff-close').icon, '⏹');
  assert.equal(all.find((i) => i.id === 'headpat').icon, '✋');
  assert.equal(all.find((i) => i.id === 'pet-say').icon, '💬');
  assert.equal(all.find((i) => i.id === 'launch-current').icon, '🚀');
  assert.equal(all.find((i) => i.id === 'handoff').icon, '🔁');
  assert.equal(all.find((i) => i.id === 'notifications').icon, '📨');
  assert.equal(all.find((i) => i.id === 'project-menu').icon, '📊');
  assert.equal(all.find((i) => i.id === 'settings').icon, '⚙️');
  assert.equal(all.find((i) => i.id === 'pet-hide').icon, '🙈');
  assert.equal(new Set(ids).size, ids.length, 'id 全局唯一');
  assert.equal(typeof clicks.get('handoff-copy'), 'function', '交接动作进 Map');
  assert.equal(typeof clicks.get('project-progress'), 'function', '子菜单动作进 Map');
  // 可序列化：JSON.stringify 不抛、无函数
  assert.doesNotThrow(() => JSON.stringify(groups));
  assert.ok(!JSON.stringify(groups).includes('function'));
});

test('模型：无交接时不出现交接组与转接', () => {
  const { groups } = loadModel({ job: null, parked: null, source: null });
  const ids = idsOf(groups);
  for (const id of ['handoff-copy', 'handoff-returned', 'handoff-close', 'handoff-cancel', 'handoff']) assert.equal(ids.includes(id), false, '无 ' + id);
});

test('模型：仅 parked 时交接组只有「已交回」', () => {
  const { groups } = loadModel({ job: null, parked: { id: 3, canMarkReturned: true, returned: false, closed: false }, source: null });
  const ids = idsOf(groups);
  assert.ok(ids.includes('handoff-returned'));
  assert.equal(ids.includes('handoff-copy'), false);
  assert.equal(ids.includes('handoff-close'), false);
  assert.equal(ids.includes('handoff-cancel'), false);
});

test('模型：PM 关闭整组不出现；工具不可用「打开当前工具」整行不出现', () => {
  const noPm = loadModel({ build: FULL_BUILD.filter((i) => i.id !== 'project-menu') });
  assert.equal(idsOf(noPm.groups).includes('project-menu'), false, '无 PM 时整组不出现');
  const noTool = loadModel({ build: FULL_BUILD.filter((i) => i.id !== 'launch-current'), source: null });
  assert.equal(idsOf(noTool.groups).includes('launch-current'), false, '工具不可用时整行不出现');
});

/* ------------------------------------------------------------------ *
 * 最小 DOM（沿用 test-transfer-ui 的手法）
 * ------------------------------------------------------------------ */
const VOID = new Set(['meta', 'link', 'input', 'br', 'img', 'hr', 'source', 'track', 'area', 'base', 'col', 'embed', 'param', 'wbr']);
const decode = (s) => String(s).replace(/&(amp|lt|gt|quot|apos|#39);/g, (_, n) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", 39: "'" })[n]);
class El {
  constructor(tag, attrs = {}) {
    this.tagName = tag;
    this.attrs = attrs;
    this.childNodes = [];
    this.parentNode = null;
    this.listeners = {};
    this.hidden = Object.prototype.hasOwnProperty.call(attrs, 'hidden');
    this.disabled = Object.prototype.hasOwnProperty.call(attrs, 'disabled');
    this.value = attrs.value || '';
    this.scrollWidth = 0;
    this.scrollHeight = 0;
  }
  get dataset() {
    const out = {};
    for (const [k, v] of Object.entries(this.attrs)) if (k.startsWith('data-')) out[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v;
    return out;
  }
  get classList() {
    const self = this;
    const readList = () => String(self.attrs.class || '').split(/\s+/).filter(Boolean);
    const writeList = (l) => { self.attrs.class = l.join(' '); };
    return {
      contains: (c) => readList().includes(c),
      add(c) { const l = readList(); if (!l.includes(c)) { l.push(c); writeList(l); } },
      remove(c) { writeList(readList().filter((x) => x !== c)); },
      toggle(c, on) { const want = on === undefined ? !readList().includes(c) : !!on; if (want) this.add(c); else this.remove(c); return want; },
    };
  }
  get textContent() { return this.childNodes.map((n) => (n instanceof El ? n.textContent : n.text)).join(''); }
  set textContent(v) { this.childNodes = []; if (v !== '' && v !== null && v !== undefined) this.childNodes.push({ text: String(v) }); }
  get innerHTML() { return this.childNodes.map((n) => (n instanceof El ? n.outerHTML : n.text)).join(''); }
  set innerHTML(html) { this.childNodes = []; parseInto(this, String(html)); }
  get outerHTML() { const attrs = Object.entries(this.attrs).map(([k, v]) => (v === '' ? ` ${k}` : ` ${k}="${v}"`)).join(''); return `<${this.tagName}${attrs}>${this.innerHTML}</${this.tagName}>`; }
  appendChild(node) { node.parentNode = this; this.childNodes.push(node); return node; }
  querySelectorAll(sel) { const out = []; const visit = (node) => { for (const c of node.childNodes) { if (!(c instanceof El)) continue; if (matches(c, sel)) out.push(c); visit(c); } }; visit(this); return out; }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  closest(sel) { let n = this; while (n) { if (matches(n, sel)) return n; n = n.parentNode; } return null; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  emit(type, props = {}) { const ev = { type, target: this, preventDefault() {}, stopPropagation() {}, ...props }; for (const fn of this.listeners[type] || []) fn(ev); }
  focus() { El.currentDocument.activeElement = this; }
}
El.currentDocument = null;
function matches(el, sel) {
  let rest = String(sel).trim();
  const tag = rest.match(/^[a-zA-Z][a-zA-Z0-9]*/);
  if (tag) { if (el.tagName !== tag[0].toLowerCase()) return false; rest = rest.slice(tag[0].length); }
  const re = /([.#])([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/g;
  let part;
  while ((part = re.exec(rest))) {
    if (part[1] === '#') { if (el.attrs.id !== part[2]) return false; }
    else if (part[1] === '.') { if (!el.classList.contains(part[2])) return false; }
    else if (!(part[3] in el.attrs)) return false;
    else if (part[4] !== undefined && el.attrs[part[3]] !== part[4]) return false;
  }
  return true;
}
function parseInto(parent, html) {
  const stack = [parent];
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)([^>]*)>|([^<]+)/g;
  let m;
  while ((m = re.exec(html))) {
    const top = stack[stack.length - 1];
    if (m[4] !== undefined) { top.childNodes.push({ text: decode(m[4]) }); continue; }
    if (m[1] === '/') { if (stack.length > 1) stack.pop(); continue; }
    const tag = m[2].toLowerCase(), raw = m[3] || '';
    const attrs = {};
    const ar = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*"([^"]*)"|\s*=\s*'([^']*)'|\s*=\s*([^\s"'>]+))?/g;
    let a;
    while ((a = ar.exec(raw))) attrs[a[1].toLowerCase()] = decode(a[2] ?? a[3] ?? a[4] ?? '');
    const el = new El(tag, attrs);
    top.appendChild(el);
    if (!VOID.has(tag) && !/\/\s*$/.test(raw)) stack.push(el);
  }
}

const RENDER_MODEL = {
  groups: [
    { items: [
      { id: 'headpat', label: '摸摸头', icon: '✋', enabled: true },
      { id: 'pet-say', label: '说句话', icon: '💬', enabled: true },
      { id: 'noop', label: '禁用项', icon: '🚫', enabled: false },
      { id: 'project-menu', label: '项目与架构', icon: '📊', enabled: true, children: [
        { id: 'project-progress', label: '项目进度…', icon: '', enabled: true },
        { id: 'agent-map', label: 'Agent 架构图…', icon: '', enabled: true },
      ] },
    ] },
  ],
};

function rendererHarness(model = RENDER_MODEL) {
  const menu = new El('div', { id: 'menu', class: 'menu' });
  menu.scrollWidth = 240; menu.scrollHeight = 200;
  const rootStyle = {};
  const doc = {
    getElementById: (id) => (id === 'menu' ? menu : null),
    querySelector: (s) => menu.querySelector(s),
    querySelectorAll: (s) => menu.querySelectorAll(s),
    activeElement: null,
    documentElement: { style: { setProperty: (k, v) => { rootStyle[k] = v; } } },
  };
  El.currentDocument = doc;
  const runs = [], closes = [], resizes = [];
  const win = {
    listeners: {},
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
    emit(type, props = {}) { const ev = { type, preventDefault() {}, ...props }; for (const fn of this.listeners[type] || []) fn(ev); },
    petMenu: {
      onModel: (fn) => { win.__onModel = fn; },
      run: (id) => runs.push(id),
      close: () => closes.push(1),
      resize: (size) => resizes.push(size),
    },
  };
  vm.runInContext(read(PETMENU_JS), vm.createContext({ window: win, document: doc, console }), { filename: 'petmenu.js' });
  win.__onModel(model);
  return { menu, doc, win, runs, closes, resizes, rootStyle, q: (s) => menu.querySelector(s) };
}

test('渲染：行文本与 emoji 图标落位，尺寸回传一次', () => {
  const h = rendererHarness();
  assert.equal(h.menu.querySelectorAll('button').length, 6, '三个普通项 + 子菜单父项 + 两个子项');
  const headpat = h.q('[data-id="headpat"]');
  assert.equal(headpat.querySelector('.label').textContent, '摸摸头');
  assert.equal(headpat.querySelector('.icon').textContent, '✋');
  assert.equal(h.q('[data-id="pet-say"]').querySelector('.label').textContent, '说句话');
  assert.equal(h.q('[data-id="project-menu"]').querySelector('.icon').textContent, '📊');
  assert.equal(h.q('[data-id="project-menu"]').querySelector('.chevron').textContent, '▸');
  assert.equal(h.resizes.length, 1, '渲染完回传一次尺寸');
  assert.equal(h.resizes[0].width, 240, '宽度按 scrollWidth');
  assert.equal(h.resizes[0].height, 200, '高度按 scrollHeight');
});

test('渲染：子菜单行内展开收起，再点收起', () => {
  const h = rendererHarness();
  const project = h.q('[data-id="project-menu"]');
  const sub = h.q('[data-sub="project-menu"]');
  assert.equal(sub.hidden, true, '初始折叠');
  h.menu.emit('click', { target: project });
  assert.equal(sub.hidden, false, '点一次展开');
  assert.equal(project.querySelector('.chevron').textContent, '▾');
  h.menu.emit('click', { target: project });
  assert.equal(sub.hidden, true, '再点收起');
  assert.equal(project.querySelector('.chevron').textContent, '▸');
});

test('渲染：禁用项不可点，叶子项 run 只发一次', () => {
  const h = rendererHarness();
  h.menu.emit('click', { target: h.q('[data-id="noop"]') });
  assert.deepEqual(h.runs, [], '禁用项点击不触发 run');
  const headpat = h.q('[data-id="headpat"]');
  h.menu.emit('click', { target: headpat });
  assert.deepEqual(h.runs, ['headpat'], '一次点击只发一次 run 且 id 正确');
});

test('渲染：Esc 关闭，↑/↓ 移动焦点，← 收起子菜单', () => {
  const h = rendererHarness();
  // 渲染后焦点落在第一个可聚焦项（禁用项被跳过）
  const headpat = h.q('[data-id="headpat"]');
  const petSay = h.q('[data-id="pet-say"]');
  assert.equal(h.doc.activeElement, headpat);
  h.win.emit('keydown', { key: 'ArrowDown' });
  assert.equal(h.doc.activeElement, petSay, '↓ 移到下一项');
  h.win.emit('keydown', { key: 'ArrowUp' });
  assert.equal(h.doc.activeElement, headpat, '↑ 移回上一项');
  // 展开子菜单后 ↓ 进入子项，← 收起并把焦点还给父项
  const project = h.q('[data-id="project-menu"]');
  h.menu.emit('click', { target: project });
  project.focus();
  h.win.emit('keydown', { key: 'ArrowDown' });
  assert.equal(h.doc.activeElement, h.q('[data-id="project-progress"]'), '子菜单展开后 ↓ 进入子项');
  h.win.emit('keydown', { key: 'ArrowLeft' });
  assert.equal(h.q('[data-sub="project-menu"]').hidden, true, '← 收起子菜单');
  assert.equal(h.doc.activeElement, project, '焦点还给父项');
  h.win.emit('keydown', { key: 'Escape' });
  assert.deepEqual(h.closes, [1], 'Esc 触发 close 一次');
});

test('零回退：渲染端零定时器、零轮询；主进程菜单段只有两个一次性 setTimeout', () => {
  assert.doesNotMatch(read(PETMENU_JS), /setTimeout|setInterval|requestAnimationFrame/, '渲染端零定时器');
  const mainSrc = read(MAIN);
  const start = mainSrc.indexOf('// ---------- 自绘右键菜单（T-105）');
  const end = mainSrc.indexOf('registerTransferIpc()', start);
  const block = start >= 0 ? mainSrc.slice(start, end > start ? end : undefined) : '';
  assert.ok(block.length > 0, '找到自绘菜单源码段');
  assert.doesNotMatch(block, /setInterval/, '无轮询');
  assert.equal((block.match(/setTimeout/g) || []).length, 2, '仅 blur 120ms 与 800ms 兜底两个一次性 setTimeout');
});

/* ------------------------------------------------------------------ *
 * T-110 配色跟随角色：模型 colors + 渲染端写 --line/--text/--hint + 样式源码
 * ------------------------------------------------------------------ */
test('模型：petMenuModel 返回 colors 与当前角色调色板一致，切到 minimax 变', () => {
  const deepseek = loadModel({});
  assert.ok(Array.isArray(deepseek.colors) && deepseek.colors.length === 3, 'colors 是 3 项数组');
  for (const c of deepseek.colors) assert.match(c, /^#[0-9a-f]{6}$/i, 'colors 都是 #rrggbb');
  assert.deepEqual(deepseek.colors, ['#203170', '#536ba9', '#7b8cb3'], '默认角色（deepseek）调色板一致');
  const minimax = loadModel({ character: 'minimax' });
  assert.deepEqual(minimax.colors, ['#733650', '#9c5775', '#ba849c'], '切到 minimax 调色板一致');
  assert.notDeepEqual(minimax.colors, deepseek.colors, '角色切换后颜色变');
});

test('渲染：喂模型后写 --line/--text/--hint，复用窗口再喂另一套会覆盖', () => {
  const h = rendererHarness({ ...RENDER_MODEL, colors: ['#111111', '#222222', '#333333'] });
  assert.equal(h.rootStyle['--line'], '#111111');
  assert.equal(h.rootStyle['--text'], '#222222');
  assert.equal(h.rootStyle['--hint'], '#333333');
  h.win.__onModel({ ...RENDER_MODEL, colors: ['#444444', '#555555', '#666666'] });
  assert.equal(h.rootStyle['--line'], '#444444', '复用窗口后 --line 被覆盖');
  assert.equal(h.rootStyle['--text'], '#555555', '复用窗口后 --text 被覆盖');
  assert.equal(h.rootStyle['--hint'], '#666666', '复用窗口后 --hint 被覆盖');
});

test('渲染：colors 缺失或不是 3 个合法色值时回退 tokens 默认值，不抛错', () => {
  const h1 = rendererHarness({ ...RENDER_MODEL });
  assert.equal(h1.rootStyle['--line'], '#203170', '缺失 colors 回退默认 --line');
  assert.equal(h1.rootStyle['--text'], '#536ba9', '缺失 colors 回退默认 --text');
  assert.equal(h1.rootStyle['--hint'], '#9fb0d9', '缺失 colors 回退默认 --hint');
  const h2 = rendererHarness({ ...RENDER_MODEL, colors: ['red', '#000', 123] });
  assert.equal(h2.rootStyle['--line'], '#203170', '非法 colors 回退默认 --line');
  assert.equal(h2.rootStyle['--text'], '#536ba9', '非法 colors 回退默认 --text');
  assert.equal(h2.rootStyle['--hint'], '#9fb0d9', '非法 colors 回退默认 --hint');
});

test('样式：petmenu.css 面板/描边/悬停由 --line + --pet-surface 派生，不再用 --color-ink/--color-hint', () => {
  const css = read(path.join(__dirname, '..', 'src', 'renderer', 'petmenu.css'));
  assert.match(css, /--menu-bg:\s*color-mix\([^)]*var\(--line\)[^)]*var\(--pet-surface\)/, '面板由 --line + --pet-surface 派生');
  assert.match(css, /--menu-line:\s*color-mix\([^)]*var\(--line\)[^)]*var\(--pet-surface\)/, '描边由 --line + --pet-surface 派生');
  assert.match(css, /--menu-hover:\s*color-mix\([^)]*var\(--line\)[^)]*var\(--pet-surface\)/, '悬停由 --line + --pet-surface 派生');
  assert.match(css, /--menu-focus:\s*color-mix\([^)]*var\(--line\)[^)]*var\(--pet-surface\)/, '焦点由 --line + --pet-surface 派生');
  assert.doesNotMatch(css, /--color-ink/, '不再引用 --color-ink');
  assert.doesNotMatch(css, /--color-hint/, '不再引用 --color-hint');
});
