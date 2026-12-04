'use strict';
/*
 * T-078 值守条悬停卡：去重复 + 「在干什么」与进度 + 可点行（纯 node，无 Electron）
 *
 * 用 vm 载入真实的 src/renderer/charrail.js + 一套够用的 mock DOM 做行为断言：
 *   去重 —— 同一个事实（多久没动 / 模型名 / 宿主名 / 能接什么源）在卡片文本里只出现一次；
 *   不丢字段 —— 去重后每个事实仍至少出现一次；
 *   在干什么 —— chip / 只有 tickets / 什么都没有 三态，进度数字必须来自真实计数；
 *   点击 —— 可点行发正确的 api.open 载荷，头像仍然发 api.focus；没工单/没项目不给假入口；
 *   额度不动 —— 额度数值与额度源徽标文本与改动前一致。
 * 排版引擎拿不到的地方（命中区高度、字号、infinite 动画）由 scripts/test-panel-visual.js 末尾追加的源码契约断言负责。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const charRailJs = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'charrail.js'), 'utf8');

/* ---------- mock DOM（够 charrail.js 用） ---------- */

class RailText {
  constructor(data, doc) { this.data = String(data); this.ownerDocument = doc; this.parentNode = null; }
  get textContent() { return this.data; }
}

class RailNode {
  constructor(tag, doc) {
    this.tagName = String(tag).toUpperCase();
    this.ownerDocument = doc;
    this.parentNode = null;
    this.childNodes = [];
    this.attrs = {};
    this.dataset = {};
    this._class = '';
    this.hidden = false;
    this.listeners = {};
    this.offsetWidth = 100;
    this.offsetHeight = 20;
    this.offsetLeft = 0;
    this.style = {
      props: {},
      setProperty(key, value) { this.props[key] = value; },
      getPropertyValue(key) { return this.props[key] || ''; },
      removeProperty(key) { delete this.props[key]; },
    };
  }
  get className() { return this._class; }
  set className(value) { this._class = String(value); }
  get classList() {
    const self = this;
    const list = () => self._class.split(/\s+/).filter(Boolean);
    return {
      contains: (name) => list().includes(name),
      add(...names) { const next = list(); for (const n of names) if (!next.includes(n)) next.push(n); self._class = next.join(' '); },
      remove(...names) { self._class = list().filter((x) => !names.includes(x)).join(' '); },
      toggle(name, force) {
        const want = force === undefined ? !list().includes(name) : !!force;
        if (want) this.add(name); else this.remove(name);
        return want;
      },
    };
  }
  get textContent() {
    return this.childNodes.map((n) => (n instanceof RailNode ? n.textContent : n.data)).join('');
  }
  set textContent(value) {
    this.childNodes = [];
    if (value !== '' && value !== null && value !== undefined) this.childNodes.push(new RailText(value, this.ownerDocument));
  }
  get children() { return this.childNodes.filter((n) => n instanceof RailNode); }
  get firstElementChild() { return this.children[0] || null; }
  get nextElementSibling() {
    if (!this.parentNode) return null;
    const siblings = this.parentNode.children;
    return siblings[siblings.indexOf(this) + 1] || null;
  }
  get parentElement() { return this.parentNode instanceof RailNode ? this.parentNode : null; }
  append(...nodes) {
    for (const n of nodes) {
      // charrail.js 偶尔直接 append 字符串（who.append(' ')）：按文本节点处理。
      const node = typeof n === 'string' ? new RailText(n, this.ownerDocument) : n;
      node.parentNode = this;
      this.childNodes.push(node);
    }
  }
  appendChild(node) { node.parentNode = this; this.childNodes.push(node); return node; }
  insertBefore(node, ref) {
    if (node.parentNode) {
      const at = node.parentNode.childNodes.indexOf(node);
      if (at >= 0) node.parentNode.childNodes.splice(at, 1);
    }
    node.parentNode = this;
    if (!ref) { this.childNodes.push(node); return node; }
    const index = this.childNodes.indexOf(ref);
    this.childNodes.splice(index < 0 ? this.childNodes.length : index, 0, node);
    return node;
  }
  remove() {
    if (!this.parentNode) return;
    const at = this.parentNode.childNodes.indexOf(this);
    if (at >= 0) this.parentNode.childNodes.splice(at, 1);
    this.parentNode = null;
  }
  replaceChildren(...nodes) {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
    this.append(...nodes);
  }
  contains(other) {
    let node = other;
    while (node) { if (node === this) return true; node = node.parentNode; }
    return false;
  }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null; }
  removeAttribute(name) { delete this.attrs[name]; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  listenerCount(type) { return (this.listeners[type] || []).length; }
  emit(type, props = {}) {
    const event = { type, target: this, stopPropagation() {}, preventDefault() {}, ...props };
    for (const fn of this.listeners[type] || []) fn(event);
  }
  matches(selector) { return railMatches(this, selector); }
  closest(selector) {
    let node = this;
    while (node instanceof RailNode) { if (railMatches(node, selector)) return node; node = node.parentNode; }
    return null;
  }
  querySelectorAll(selector) {
    const out = [];
    const visit = (node) => { for (const child of node.children) { if (railMatches(child, selector)) out.push(child); visit(child); } };
    visit(this);
    return out;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  focus() { this.ownerDocument.activeElement = this; }
}

const railCamel = (name) => name.replace(/^data-/, '').replace(/-([a-z])/g, (_, c) => c.toUpperCase());

function railMatches(el, selector) {
  if (!(el instanceof RailNode)) return false;
  for (const part of String(selector).split(',')) {
    const sel = part.trim();
    if (!sel || sel.startsWith(':')) continue; // 伪类（:focus-visible）在 mock 里一律不匹配
    let rest = sel;
    let ok = true;
    const tag = /^[a-zA-Z][a-zA-Z0-9]*/.exec(rest);
    if (tag) {
      if (el.tagName !== tag[0].toUpperCase()) ok = false;
      rest = rest.slice(tag[0].length);
    }
    const re = /([.#])([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/g;
    let m;
    while (ok && (m = re.exec(rest))) {
      if (m[1] === '#') { if (el.attrs.id !== m[2]) ok = false; continue; }
      if (m[1] === '.') { if (!el.classList.contains(m[2])) ok = false; continue; }
      const camel = railCamel(m[3]);
      const inAttrs = Object.prototype.hasOwnProperty.call(el.attrs, m[3]);
      const inData = Object.prototype.hasOwnProperty.call(el.dataset, camel);
      if (!inAttrs && !inData) { ok = false; continue; }
      if (m[4] !== undefined && (inAttrs ? el.attrs[m[3]] : el.dataset[camel]) !== m[4]) ok = false;
    }
    if (ok) return true;
  }
  return false;
}

function railHarness() {
  const sent = { resize: [], ignore: [], overlay: [], open: [], preview: [], focus: [], summon: 0, leave: 0 };
  const handlers = {};
  const ids = {};
  const doc = {
    activeElement: null,
    listeners: {},
    body: null,
    createElement: (tag) => new RailNode(tag, doc),
    createTextNode: (text) => new RailText(text, doc),
    getElementById: (id) => ids[id] || null,
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
    elementFromPoint: () => null,
  };
  const outer = new RailNode('div', doc);
  outer.className = 'bubbles';
  for (const [id, className, hidden] of [
    ['rail', 'rail', false], ['row', 'row', false], ['bubbles', '', false],
    ['host-list', 'list', true], ['tip', 'tip', true],
  ]) {
    ids[id] = new RailNode('div', doc);
    ids[id].className = className;
    ids[id].hidden = hidden;
    ids[id].setAttribute('id', id);
  }
  outer.append(ids['host-list'], ids.tip, ids.bubbles);
  ids.rail.append(outer, ids.row);
  doc.body = new RailNode('body', doc);

  const api = {
    on: (channel, fn) => { handlers[channel] = fn; return () => {}; },
    ready: () => {},
    resize: (size) => sent.resize.push(size),
    ignoreMouse: (value) => sent.ignore.push(value),
    open: (target) => sent.open.push(target),
    overlay: (state) => sent.overlay.push(state),
    preview: (target) => sent.preview.push(target),
    focus: (target) => sent.focus.push(target),
    unpin: () => {},
    summon: () => { sent.summon += 1; },
    leave: () => { sent.leave += 1; },
  };
  const sandbox = {
    window: {
      charRail: api,
      pet: { assetsDir: 'D:/app/assets' },
      devicePixelRatio: 1,
      PortraitTier: null,
    },
    document: doc,
    console,
    // 同步执行：requestTip 的 160ms 驻留立刻落地，测试不用等真实计时器。
    setTimeout: (fn) => { fn(); return 0; },
    clearTimeout: () => {},
  };
  vm.runInContext(charRailJs, vm.createContext(sandbox), { filename: 'charrail.js' });
  return {
    doc, ids, sent, handlers, row: ids.row, rail: ids.rail, outer,
    push: (payload) => handlers.data(payload),
    hosts: () => ids.row.querySelectorAll('.host'),
    tip: () => ids.tip,
    tipText: () => ids.tip.textContent,
    // 悬停某个宿主：走真实的 mouseenter → requestTip → showTip 链路。
    hover: (host) => {
      const node = ids.row.querySelectorAll('.host').find((item) => item.dataset.host === host);
      assert.ok(node, 'host 节点不存在：' + host);
      node.emit('mouseenter');
      return ids.tip;
    },
  };
}

/* ---------- 条目数据 ---------- */

// 字段齐全的普通宿主：标题同时含宿主名与模型名（截图里那张卡就是这样）。
const fullEntry = (over = {}) => ({
  host: 'zcode',
  label: 'ZCode · MiniMax M4',
  harness: 'zcode',
  harnessLabel: 'ZCode',
  harnessKind: 'open',
  character: 'minimax',
  state: 'working',
  stateLabel: '在做',
  placeholder: false,
  project: 'ai-pet',
  session: 'T-078',
  sessionLabel: 'T-078',
  observedModel: 'MiniMax-M4',
  observedModelLabel: 'MiniMax M4',
  observedAt: new Date(Date.now() - 60 * 1000).toISOString(),
  quotaSource: 'minimax-api',
  quotaSourceLabel: 'MiniMax API',
  quotaSourceKind: 'api',
  recentActivity: true,
  recentActivityLabel: '3 分钟前',
  lastActivityLabel: '5 分钟前',
  reason: '',
  external: false,
  chip: { id: 'T-078', source: 'pm', title: '值守条悬停卡去重复' },
  tickets: [{ id: 'T-078', source: 'pm', title: '值守条悬停卡去重复', lane: 'working', laneLabel: '进行中' }],
  count: 6,
  extra: 5,
  workingCount: 2,
  blockedCount: 0,
  pendingCount: 1,
  confirmCount: 1,
  reviewCount: 0,
  worktree: 'T-078',
  quota: { state: 'ok', percent: 42, free: false, note: '', availability: '' },
  ...over,
});

const payload = (entries, over = {}) => ({
  mode: 'always',
  side: 'right',
  currentCharacter: entries[0] ? entries[0].character : '',
  entries,
  collapsed: entries.map((entry) => ({ ...entry })),
  expanded: entries.map((entry) => ({ ...entry })),
  roster: [],
  relevant: [],
  relevantMore: 0,
  rosterMore: 0,
  more: { collapsed: 0 },
  bubbles: [],
  project: { name: 'ai-pet' },
  projectMode: 'auto',
  characterImages: {},
  ...over,
});

const countOf = (text, needle) => text.split(needle).length - 1;
// vm 沙箱里的对象原型来自另一个 realm，deepStrictEqual 会因原型不同而失败：先摊平成本 realm 的普通对象。
const plain = (value) => ({ ...value });

/* ---------- A：去重复 ---------- */

test('T-078 悬停卡去重复：多久没动 / 模型名 / 宿主名 / 能接什么源各自只出现一次', () => {
  const h = railHarness();
  h.push(payload([fullEntry()]));
  h.hover('zcode');
  const text = h.tipText();

  // 1) 多久没动：改动前「上次活动 X」与「最近活动 X」渲染同一个 recentActivityLabel。
  assert.equal(countOf(text, '3 分钟前'), 1, 'recentActivityLabel 只能出现一次：' + text);
  assert.equal(countOf(text, '最近活动'), 1, '时间只写一处：' + text);
  assert.doesNotMatch(text, /上次活动/, '「上次活动」与「最近活动」不再同时出现');
  assert.doesNotMatch(text, /5 分钟前/, '另一份时间标签不再重复渲染');

  // 2) 模型名：标题、modelText、rawModel 改动前是 3 次。
  assert.equal(countOf(text, 'MiniMax M4'), 1, '模型显示名只能出现一次：' + text);
  assert.equal(countOf(text, 'MiniMax-M4'), 0, '原始 id 与显示名重复时不再单独显示：' + text);

  // 3) 宿主名：标题与「Harness · ZCode」改动前是 2 次。
  assert.equal(countOf(text, 'ZCode'), 1, '宿主名只能出现一次：' + text);
  assert.doesNotMatch(text, /Harness ·/, '标题已含宿主名时不再重复前缀');

  // 4) 能接什么源：tip-meta 的「可接 API」与额度源徽标只留徽标。
  assert.doesNotMatch(text, /可接 API|仅官方/, '有额度源徽标时不再重复写「可接 API」');
  const badge = h.tip().querySelector('.src-badge');
  assert.ok(badge, '额度源徽标仍在');
  assert.equal(badge.textContent, 'API');
  assert.equal(badge.dataset.kind, 'api');
});

test('T-078 去重不丢字段：每个事实仍至少出现一次', () => {
  const h = railHarness();
  h.push(payload([fullEntry()]));
  h.hover('zcode');
  const text = h.tipText();
  for (const fact of [
    'ZCode · MiniMax M4',        // 身份（宿主 + 模型）
    '在做',                      // 状态
    'ai-pet',                    // 项目
    '最近活动 3 分钟前',          // 多久没动
    'T-078 · 值守条悬停卡去重复',  // 在干什么（工单号 + 标题）
    '进行中 2 · 待验收 1 · 共 6', // 进度
    'MiniMax API',               // 额度源名
    '余量 42%',                  // 额度数值
  ]) {
    assert.ok(text.includes(fact), '卡片丢了事实「' + fact + '」：' + text);
  }
});

test('T-078 标题不含宿主名/模型名时，前缀与模型段照旧保留；原始 id 有额外信息时保留括号', () => {
  const h = railHarness();
  // 标题既不含宿主名也不含模型名；原始 id 带来显示名之外的信息（minimax-flagship ≠ M4 的装饰写法）。
  h.push(payload([fullEntry({
    label: '值班机',
    harnessLabel: 'ZCode',
    observedModelLabel: 'M4',
    observedModel: 'minimax-flagship',
  })]));
  h.hover('zcode');
  const text = h.tipText();
  assert.match(text, /Harness · ZCode/, '标题不含宿主名时保留前缀：' + text);
  assert.match(text, /模型 M4（minimax-flagship）/, '原始 id 带额外信息时保留括号：' + text);
  // 宿主名与模型名此时各只出现一次。
  assert.equal(countOf(text, 'ZCode'), 1, text);
  assert.equal(countOf(text, 'M4'), 1, text);
});

test('T-078 没有任何额度源徽标时，「可接 API / 仅官方」仍然兜底出现一次', () => {
  const h = railHarness();
  h.push(payload([fullEntry({ quotaSourceKind: null, quotaSource: '', quotaSourceLabel: '' })]));
  h.hover('zcode');
  const text = h.tipText();
  assert.equal(countOf(text, '可接 API'), 1, '没有徽标时这一行兜底出现：' + text);
  assert.equal(h.tip().querySelectorAll('.src-badge').length, 0);

  const exclusive = railHarness();
  exclusive.push(payload([fullEntry({ harnessKind: 'exclusive', quotaSourceKind: null, quotaSource: '', quotaSourceLabel: '' })]));
  exclusive.hover('zcode');
  assert.equal(countOf(exclusive.tipText(), '仅官方'), 1);
});

test('T-078 卡片从 7 行降到 4 行左右（身份 / 位置与时间 / 在干什么 / 额度）', () => {
  const h = railHarness();
  h.push(payload([fullEntry()]));
  h.hover('zcode');
  const rows = h.tip().children;
  assert.deepEqual(rows.map((row) => row.className), ['tip-head', 'tip-meta tip-where clickable', 'tip-work clickable', 'tip-details'],
    '卡片块数：' + rows.map((row) => row.className).join(' | '));
});

/* ---------- B：在干什么 + 进度 ---------- */

test('T-078 「在干什么」三态：chip / 只有 tickets / 什么都没有', () => {
  // 1) 有 chip：工单号 + 标题 + 真实进度
  const withChip = railHarness();
  withChip.push(payload([fullEntry()]));
  withChip.hover('zcode');
  const work = withChip.tip().querySelector('.tip-work');
  assert.equal(work.querySelector('.tip-task').textContent, 'T-078 · 值守条悬停卡去重复');
  assert.equal(work.querySelector('.tip-progress').textContent, '进行中 2 · 待验收 1 · 共 6');

  // 2) chip 为空但 tickets 有：从 tickets 取第一张
  const ticketsOnly = railHarness();
  ticketsOnly.push(payload([fullEntry({ chip: null })]));
  ticketsOnly.hover('zcode');
  assert.equal(ticketsOnly.tip().querySelector('.tip-work').querySelector('.tip-task').textContent,
    'T-078 · 值守条悬停卡去重复');

  // 3) 都没有：明确的「暂无关联工单」，不留空
  const none = railHarness();
  none.push(payload([fullEntry({ chip: null, tickets: [], count: 0, extra: 0, workingCount: 0, pendingCount: 0, confirmCount: 0 })]));
  none.hover('zcode');
  const empty = none.tip().querySelector('.tip-work');
  assert.equal(empty.querySelector('.tip-task').textContent, '暂无关联工单');
  assert.equal(empty.querySelector('.tip-progress'), null, '没有真实计数就不写进度');
});

test('T-078 进度数字只来自真实字段，没有就省略该段', () => {
  const cases = [
    [{ workingCount: 1, blockedCount: 0, pendingCount: 0, confirmCount: 0, count: 1 }, '进行中 1 · 共 1'],
    [{ workingCount: 0, blockedCount: 2, pendingCount: 0, confirmCount: 0, count: 2 }, '卡住 2 · 共 2'],
    [{ workingCount: 0, blockedCount: 0, pendingCount: 3, confirmCount: 3, count: 3 }, '待验收 3 · 共 3'],
    [{ workingCount: 0, blockedCount: 0, pendingCount: 0, confirmCount: 2, count: 2 }, '待验收 2 · 共 2'],
    [{ workingCount: 0, blockedCount: 0, pendingCount: 0, confirmCount: 0, count: 0 }, ''],
    [{ workingCount: undefined, blockedCount: undefined, pendingCount: undefined, confirmCount: undefined, count: undefined }, ''],
  ];
  for (const [over, expected] of cases) {
    const h = railHarness();
    h.push(payload([fullEntry({ chip: null, tickets: [], ...over })]));
    h.hover('zcode');
    const progress = h.tip().querySelector('.tip-progress');
    assert.equal(progress ? progress.textContent : '', expected, JSON.stringify(over));
  }
});

test('T-078 「在干什么」行在位置与时间之下、额度之上', () => {
  const h = railHarness();
  h.push(payload([fullEntry()]));
  h.hover('zcode');
  const classes = h.tip().children.map((row) => row.className);
  const whereAt = classes.findIndex((name) => name.includes('tip-where'));
  const workAt = classes.findIndex((name) => name.includes('tip-work'));
  const quotaAt = classes.findIndex((name) => name.includes('tip-details'));
  assert.ok(whereAt >= 0 && workAt === whereAt + 1 && quotaAt > workAt,
    '顺序应为 位置与时间 → 在干什么 → 额度：' + classes.join(' | '));
});

test('T-078 外部 Claude Code 会话分支保持既有显示（会话列表 + 项目内工单）', () => {
  const h = railHarness();
  h.push(payload([fullEntry({
    external: true,
    chip: null,
    tickets: [],
    externalProjectName: 'ai-pet',
    externalSessions: [{ projectName: 'ai-pet', project: 'D:/repo/ai-pet', title: '外部会话', idleMinutes: 2, active: true }],
    linkedTicketCount: 1,
    linkedTickets: [{ id: 'T-070', status: '进行中' }],
  })]));
  h.hover('zcode');
  const text = h.tipText();
  assert.match(text, /Claude Code 外部会话/, text);
  assert.match(text, /最近输入 3 分钟前/, text);
  assert.match(text, /外部会话/, text);
  assert.match(text, /项目内工单 · T-070（进行中）/, text);
  // 外部分支不新增「在干什么」行，也不重复渲染同一份时间。
  assert.equal(h.tip().querySelector('.tip-work'), null);
  assert.equal(countOf(text, '3 分钟前'), 1, text);
});

/* ---------- C：点击 ---------- */

test('T-078 「在干什么」行可点：点击与键盘都发正确的 api.open 载荷', () => {
  const h = railHarness();
  h.push(payload([fullEntry()]));
  h.hover('zcode');
  const work = h.tip().querySelector('.tip-work');
  assert.equal(work.getAttribute('role'), 'button');
  assert.equal(work.getAttribute('tabindex'), '0');
  assert.match(work.getAttribute('aria-label'), /打开工单 T-078/);
  assert.ok(work.classList.contains('clickable'));

  work.emit('click');
  assert.deepEqual(plain(h.sent.open.at(-1)), {
    kind: 'item', id: 'T-078', source: 'pm', host: 'zcode', character: 'minimax', lane: 'working', project: 'ai-pet',
  });

  work.emit('keydown', { key: 'Enter' });
  assert.equal(h.sent.open.length, 2, 'Enter 也能打开');
  work.emit('keydown', { key: ' ' });
  assert.equal(h.sent.open.length, 3, 'Space 也能打开');
  work.emit('keydown', { key: 'a' });
  assert.equal(h.sent.open.length, 3, '其它按键不触发');
});

test('T-078 项目行可点：走既有 api.open 进项目面板', () => {
  const h = railHarness();
  h.push(payload([fullEntry({ sessionLabel: '会话-A', session: '会话-A' })]));
  h.hover('zcode');
  const where = h.tip().querySelector('.tip-where');
  assert.equal(where.getAttribute('role'), 'button');
  where.emit('click');
  assert.deepEqual(plain(h.sent.open.at(-1)), { kind: 'item', host: 'zcode', character: 'minimax', project: 'ai-pet' });
});

test('T-078 没工单 / 没项目时不给假入口：纯文本、不可点、无键盘可达', () => {
  const h = railHarness();
  h.push(payload([fullEntry({
    chip: null, tickets: [], count: 0, extra: 0, workingCount: 0, pendingCount: 0, confirmCount: 0,
    project: '', sessionLabel: '', session: '', recentActivityLabel: '', lastActivityLabel: '',
  })]));
  h.hover('zcode');
  const work = h.tip().querySelector('.tip-work');
  assert.equal(work.textContent, '暂无关联工单');
  assert.equal(work.getAttribute('role'), null);
  assert.equal(work.getAttribute('tabindex'), null);
  assert.ok(!work.classList.contains('clickable'), '不可点行不能带 clickable（否则会拿到 cursor:pointer 与 hover 态）');
  assert.equal(work.listenerCount('click'), 0);
  assert.equal(work.listenerCount('keydown'), 0);
  work.emit('click');
  assert.equal(h.sent.open.length, 0, '不可点行点击不发 api.open');
  // 没有项目就没有项目行，也就没有第二个假入口。
  assert.equal(h.tip().querySelector('.tip-where'), null);
});

test('T-078 头像点击语义不变：召唤态仍发 api.focus 切工具', () => {
  const entry = fullEntry();
  const h = railHarness();
  h.push(payload([entry], { mode: 'summon', relevant: [{ ...entry }] }));
  const host = h.hosts()[0];
  host.emit('click');
  assert.deepEqual(plain(h.sent.focus.at(-1)), { host: 'zcode', character: 'minimax' });
  assert.ok(h.sent.summon > 0, '召唤态点头像仍然召唤');

  // 展开态点头像是选中/展开，不再发 focus。
  const always = railHarness();
  always.push(payload([entry]));
  always.hosts()[0].emit('click');
  assert.equal(always.sent.focus.length, 0);
});

/* ---------- 额度不动 ---------- */

test('T-078 额度数值与额度源徽标文本与改动前一致', () => {
  const cases = [
    [{ quota: { state: 'exhausted', percent: 0, free: false, note: '', availability: '' } }, '额度已用完', 'exhausted'],
    [{ quota: { state: 'ok', percent: 42, amountLabel: '¥56.00', free: false, note: '', availability: '' } }, '¥56.00', 'ok'],
    [{ quota: { state: 'low', percent: 12, free: false, note: '', availability: '' } }, '余量 12%', 'low'],
    [{ quota: { state: 'unknown', percent: null, free: true, note: '', availability: '' } }, '免费', 'unknown'],
    [{ quota: { state: 'unknown', percent: null, free: false, note: '', availability: '' } }, '未匹配额度源', 'unknown'],
    [{ harnessKind: 'exclusive', quota: { state: 'unknown', percent: null, free: false, note: '', availability: '' } }, '官方额度不可读', 'unknown'],
  ];
  for (const [over, expected, tone] of cases) {
    const h = railHarness();
    h.push(payload([fullEntry(over)]));
    h.hover('zcode');
    const value = h.tip().querySelector('.tip-quota');
    assert.equal(value.textContent, expected, JSON.stringify(over));
    assert.equal(value.dataset.tone, tone, JSON.stringify(over));
  }

  // 额度源徽标：三种 kind 的文案与 data-kind 都不动。
  for (const [kind, label] of [['official', '官方'], ['api', 'API'], ['relay', '中转']]) {
    const h = railHarness();
    h.push(payload([fullEntry({ quotaSourceKind: kind })]));
    h.hover('zcode');
    const badge = h.tip().querySelector('.src-badge');
    assert.equal(badge.textContent, label);
    assert.equal(badge.dataset.kind, kind);
    assert.match(h.tipText(), /额度源/, '额度源文案保留');
  }

  // 额度源徽标仍在底部额度块里，额度数值没有被挪走或改写。
  const h = railHarness();
  h.push(payload([fullEntry()]));
  h.hover('zcode');
  const details = h.tip().querySelector('.tip-details');
  assert.ok(details.querySelector('.src-badge'), '额度源徽标在额度块内');
  assert.ok(details.querySelector('.tip-quota'), '额度数值在额度块内');
  // 与改动前逐字对齐：改动前这一段的原文是「… · 额度源 API MiniMax API」，改动后只去掉了
  // 重复的宿主前缀与重复的模型段，额度源这一段本身一字未动。
  assert.match(h.tipText(), /额度源 API MiniMax API/, h.tipText());
  assert.equal(details.querySelector('.tip-quota').textContent, '余量 42%');
});
