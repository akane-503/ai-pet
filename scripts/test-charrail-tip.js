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
const os = require('node:os');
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

test('值守只保留有执行证据的工具，工单停止后立即移除', () => {
  const { buildRail } = require('../src/main/charrail');
  const work = (host, run) => ({ host, id: host, source: 'pm', title: host, run });
  const working = [work('fresh', { running: true, idleSec: 100 }), work('old', { running: true, idleSec: 301 }),
    work('stale', { running: true, stale: true }), work('stopped', { running: false }), work('assigned')];
  const radar = { project: { name: '当前项目' }, lanes: [
    { key: 'working', items: working },
    { key: 'confirm', items: [work('waiting', { running: true })] },
    { key: 'blocked', items: [work('blocked', { running: true })] },
  ], external: [{ host: 'external', active: true, lastActivityAt: new Date().toISOString() }] };
  const options = { radar, currentHost: 'foreground', knownCharacters: ['unused'],
    activeHosts: ['recent'], activityByHost: { recent: Date.now() }, runningHosts: ['codex'] };
  const model = buildRail(options);
  assert.deepEqual(model.roster.map(entry => entry.host), ['codex', 'fresh']);
  assert.equal(model.roster[0].project, '');
  assert.equal(model.roster[1].project, '当前项目');
  assert.equal(model.totals.confirm, 1);
  assert.equal(model.totals.blocked, 1);
  working[0].run.running = false;
  const stopped = buildRail({ ...options, runningHosts: [] });
  assert.deepEqual(stopped.roster, []);
  assert.deepEqual(stopped.relevant, []);
  assert.equal(stopped.relevantMore, 0);
});

test('T-245 Codex GPT 子会话芯片带 sessionId，不挤占其它宿主', () => {
  const { buildRail } = require('../src/main/charrail');
  const sessionTickets = [{
    id: 'Cicero:01a2557b', source: 'codex', title: 'Cicero · spectretta_router', host: 'codex',
    character: 'codex', lane: 'working', sessionLabel: 'Cicero',
    parentSession: '01a253aa-777a-7333-a77b-493998ac88ec',
    sessionId: '01a2557b-1128-7171-8e70-22654a27f0f3',
    run: { running: true, stale: false, idleSec: 3 },
    lastActivityAt: new Date().toISOString(),
  }];
  const radar = {
    project: { name: 'Spectretta' },
    lanes: [{ key: 'working', items: [{
      id: 'T-245', source: 'pm', title: 'cursor 票', host: 'cursor', lane: 'working',
      run: { running: true, stale: false, idleSec: 1 }, lastActivityAt: new Date().toISOString(),
    }] }],
  };
  const model = buildRail({ radar, sessionTickets, runningHosts: ['codex'] });
  assert.deepEqual(model.roster.map((entry) => entry.host).sort(), ['codex', 'cursor']);
  const codex = model.entries.find((entry) => entry.host === 'codex');
  assert.equal(codex.tickets[0].sessionId, '01a2557b-1128-7171-8e70-22654a27f0f3');
  assert.equal(codex.tickets[0].parentSession, '01a253aa-777a-7333-a77b-493998ac88ec');
});

test('未匹配、过期和错误的额度不借用雷达里的旧余额或速率', () => {
  const { buildRail } = require('../src/main/charrail');
  const radar = { hosts: [{ host: 'codex', provider: 'old', state: 'ok', headroom: 0.4, amountLabel: '¥97' }] };
  const model = live => buildRail({ radar, runningHosts: ['codex'], rates: { codex: { kind: 'window', perHour: 2 } },
    live: { host: 'codex', ...live } }).entries[0];
  for (const live of [
    { quotaMode: 'unmatched', providerId: 'old' },
    { quotaMode: 'matched', providerId: 'old', snapshot: { ok: true, stale: true, balance: 65 } },
    { quotaMode: 'matched', providerId: 'relay', snapshot: { ok: false, balance: 65 } },
  ]) {
    const entry = model(live);
    assert.equal(entry.quota.state, 'unknown');
    assert.equal(entry.quota.amountLabel, '');
    assert.equal(entry.quota.percent, null);
    assert.equal(entry.quota.rateLabel, '');
  }
  assert.equal(model({ quotaMode: 'matched', providerId: 'relay', snapshot: { ok: true, balance: 0 } }).quota.state, 'exhausted');
  radar.hosts[0].headroom = 0.01;
  assert.equal(model({}).quota.state, 'exhausted');
  radar.hosts[0].headroom = 0.014;
  assert.equal(model({}).quota.state, 'ok');
});

test('同角色的多个工具各自打开自己的工单', () => {
  const h = railHarness();
  const ticket = { id: 'T-078', source: 'legacy', host: 'dsh', character: 'deepseek', project: '项目 B', lane: 'working', title: '测试' };
  h.push(payload([fullEntry({ chip: null, tickets: [ticket], project: '项目 A' })]));
  h.hover('zcode');
  h.tip().querySelector('.tip-work').emit('click');
  h.hosts()[0].emit('click');
  h.ids['host-list'].querySelector('.ticket').emit('click');
  for (const result of h.sent.open) {
    assert.equal(result.host, 'dsh');
    assert.equal(result.project, '项目 B');
    assert.equal(result.source, 'legacy');
  }
  assert.equal(h.sent.open.length, 2);
});

test('悬停期间维持头像位置，停止的宿主没有点击目标，离开后采用最新顺序', () => {
  const entries = ['alpha', 'beta', 'gamma'].map(host => fullEntry({ host, character: host }));
  const h = railHarness();
  const update = hosts => h.push(payload(hosts, { mode: 'summon', roster: hosts, relevant: hosts }));
  update(entries);
  h.rail.emit('mouseenter');
  h.hover('beta');
  const beta = h.hosts()[1];
  update([...entries].reverse());
  assert.equal(h.row.children[1], beta);
  update([entries[2], entries[1]]);
  assert.ok(h.row.children[0].classList.contains('host-gap'));
  assert.equal(h.row.children[1], beta);
  assert.equal(h.hosts().some(node => node.dataset.host === 'alpha'), false);
  beta.emit('click');
  assert.deepEqual(plain(h.sent.focus.at(-1)), { host: 'beta', character: 'beta' });
  h.rail.emit('mouseleave');
  assert.deepEqual(h.hosts().map(node => node.dataset.host), ['gamma', 'beta']);
  assert.equal(h.row.querySelector('.host-gap'), null);
  update([]);
  assert.equal(h.row.children.length, 0);
});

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

test('T-078 没有额度源时省去能力占位文案', () => {
  const h = railHarness();
  h.push(payload([fullEntry({ quotaSourceKind: null, quotaSource: '', quotaSourceLabel: '' })]));
  h.hover('zcode');
  const text = h.tipText();
  assert.equal(countOf(text, '可接 API'), 0, '省去能力占位：' + text);
  assert.equal(h.tip().querySelectorAll('.src-badge').length, 0);

  const exclusive = railHarness();
  exclusive.push(payload([fullEntry({ harnessKind: 'exclusive', quotaSourceKind: null, quotaSource: '', quotaSourceLabel: '' })]));
  exclusive.hover('zcode');
  assert.equal(countOf(exclusive.tipText(), '仅官方'), 0);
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
  assert.equal(empty, null, '没有工单时省去整行');
});

test('T-078 进度数字只来自真实字段，没有就省略该段', () => {
  const cases = [
    [{ workingCount: 1, blockedCount: 0, pendingCount: 0, confirmCount: 0, count: 1 }, ''],
    [{ workingCount: 0, blockedCount: 2, pendingCount: 0, confirmCount: 0, count: 2 }, '卡住 2'],
    [{ workingCount: 0, blockedCount: 0, pendingCount: 3, confirmCount: 3, count: 3 }, '待验收 3'],
    [{ workingCount: 0, blockedCount: 0, pendingCount: 0, confirmCount: 2, count: 2 }, '待验收 2'],
    [{ workingCount: 0, blockedCount: 0, pendingCount: 0, confirmCount: 0, count: 0 }, ''],
    [{ workingCount: undefined, blockedCount: undefined, pendingCount: undefined, confirmCount: undefined, count: undefined }, ''],
  ];
  for (const [over, expected] of cases) {
    const h = railHarness();
    h.push(payload([fullEntry(over)]));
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
    sessionId: '', parentSession: '',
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
  assert.equal(work, null);
  // 没有项目就没有项目行，也就没有第二个假入口。
  assert.equal(h.tip().querySelector('.tip-where'), null);
});

test('T-258 无票管理会话：蓝行/aria 均为「打开管理会话」，灰行保留项目·昵称·时间', () => {
  const sessionId = '01a2557b-1128-7171-8e70-22654a27f0f3';
  const h = railHarness();
  h.push(payload([fullEntry({
    host: 'codex',
    label: 'Codex',
    harness: 'codex',
    harnessLabel: 'Codex',
    character: 'codex',
    project: 'Spectretta',
    session: 'Cicero',
    sessionLabel: 'Cicero',
    sessionId,
    chip: { id: 'Cicero', source: 'codex', title: '' },
    tickets: [{
      id: 'Cicero', source: 'codex', title: '', lane: 'working', laneLabel: '进行中',
      host: 'codex', character: 'codex', project: 'Spectretta',
      session: 'Cicero', sessionLabel: 'Cicero', sessionId,
    }],
    count: 1, extra: 0, workingCount: 1, pendingCount: 0, confirmCount: 0,
    recentActivityLabel: '1 分钟前',
  })]));
  h.hover('codex');
  const where = h.tip().querySelector('.tip-where');
  const work = h.tip().querySelector('.tip-work');
  const task = work.querySelector('.tip-task');
  assert.equal(task.textContent, '打开管理会话');
  assert.equal(work.getAttribute('aria-label'), '打开管理会话');
  assert.equal(countOf(task.textContent + '\0' + work.getAttribute('aria-label'), 'Cicero'), 0);
  assert.equal(countOf(task.textContent + '\0' + work.getAttribute('aria-label'), '工单'), 0);
  assert.equal(countOf(task.textContent + '\0' + work.getAttribute('aria-label'), sessionId), 0);
  assert.match(where.textContent, /Spectretta/);
  assert.match(where.textContent, /Cicero/);
  assert.match(where.textContent, /最近活动 1 分钟前/);
  work.emit('click');
  assert.deepEqual(plain(h.sent.open.at(-1)), {
    kind: 'item', id: 'Cicero', source: 'codex', host: 'codex', character: 'codex',
    lane: 'working', project: 'Spectretta', sessionId, parentSession: '',
  });
});

test('T-258 有票 T-248：蓝行真实票名且票号仅一次，点击载荷保留 sessionId', () => {
  const sessionId = '01a2564f-68cb-7462-a8f8-09ae501c87ab';
  const title = '实票验证 Codex GPT 子会话的可见证据';
  const h = railHarness();
  h.push(payload([fullEntry({
    host: 'codex',
    label: 'Codex',
    harness: 'codex',
    harnessLabel: 'Codex',
    character: 'codex',
    project: 'Spectretta',
    session: 'Boyle',
    sessionLabel: 'Boyle',
    sessionId,
    chip: { id: 'T-248', source: 'codex', title },
    tickets: [{
      id: 'T-248', source: 'codex', title, lane: 'working', laneLabel: '进行中',
      host: 'codex', character: 'codex', project: 'Spectretta',
      session: 'Boyle', sessionLabel: 'Boyle', sessionId,
    }],
    count: 1, extra: 0, workingCount: 1, pendingCount: 0, confirmCount: 0,
    recentActivityLabel: '2 分钟前',
  })]));
  h.hover('codex');
  const where = h.tip().querySelector('.tip-where');
  const work = h.tip().querySelector('.tip-work');
  const task = work.querySelector('.tip-task');
  assert.equal(task.textContent, 'T-248 · ' + title);
  assert.equal(countOf(task.textContent, 'T-248'), 1);
  assert.equal(work.getAttribute('aria-label'), '打开工单 T-248 · ' + title);
  assert.equal(countOf(work.getAttribute('aria-label'), 'T-248'), 1);
  assert.ok(!task.textContent.includes(sessionId));
  assert.ok(!work.getAttribute('aria-label').includes('Boyle'));
  assert.match(where.textContent, /Spectretta/);
  assert.match(where.textContent, /Boyle/);
  assert.match(where.textContent, /最近活动 2 分钟前/);
  work.emit('click');
  assert.deepEqual(plain(h.sent.open.at(-1)), {
    kind: 'item', id: 'T-248', source: 'codex', host: 'codex', character: 'codex',
    lane: 'working', project: 'Spectretta', sessionId, parentSession: '',
  });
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
    [{ quota: { state: 'exhausted', percent: 0, free: false, note: '', availability: '' } }, '额度不可用', 'exhausted'],
    [{ quota: { state: 'ok', percent: 42, amountLabel: '¥56.00', free: false, note: '', availability: '' } }, '¥56.00', 'ok'],
    [{ quota: { state: 'low', percent: 12, free: false, note: '', availability: '' } }, '余量 12%', 'low'],
    [{ quota: { state: 'unknown', percent: null, free: true, note: '', availability: '' } }, '免费', 'unknown'],
    [{ quota: { state: 'unknown', percent: null, free: false, note: '', availability: '' } }, '', 'unknown'],
    [{ harnessKind: 'exclusive', quota: { state: 'unknown', percent: null, free: false, note: '', availability: '' } }, '', 'unknown'],
  ];
  for (const [over, expected, tone] of cases) {
    const h = railHarness();
    h.push(payload([fullEntry(over)]));
    h.hover('zcode');
    const value = h.tip().querySelector('.tip-quota');
    assert.equal(value?.textContent || '', expected, JSON.stringify(over));
    if (expected) assert.equal(value.dataset.tone, tone);
    else assert.equal(value, null);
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

/* ---------------------------------------------------------------------- *
 * T-090 追加断言（只在本文件末尾追加；上面任何既有断言都未改动）
 *
 * 任务：值守条 render 收敛、mousemove 节流与截断提示。断言口径：
 *   强制布局 —— 上一笔 DOM/样式写之后的第一次布局读（读 offset / scroll / client 才 flush）；
 *   同数据轮询 —— 一次 render 不得让布局失效；结构变化 —— 只允许一次测量（+ 写回后一次尺寸读）。
 *   节点复用 —— 轮询与悬停进出都不得重建头像节点（T-071）。
 * ---------------------------------------------------------------------- */

/* ---------- 布局计数探针：只在测试里给 mock DOM 包一层，返回值与原来完全一致 ---------- */

const layout = { reads: 0, flushes: 0, dirty: false };
const layoutWrite = () => { layout.dirty = true; };
const layoutRead = () => {
  layout.reads += 1;
  if (layout.dirty) { layout.flushes += 1; layout.dirty = false; }
};
const resetLayout = () => { layout.reads = 0; layout.flushes = 0; layout.dirty = false; };
const railReads = { count: 0 };
let railRef = null;
// 模拟「真的被 ellipsis / line-clamp 吃掉」：只让 .title 超宽、.tip-task 超高。
let simulateClipping = false;

const LAYOUT_DEFAULTS = {
  offsetWidth: 100, offsetHeight: 20, offsetLeft: 0, offsetTop: 0,
  scrollWidth: 100, scrollHeight: 20, clientWidth: 100, clientHeight: 20,
};
for (const [prop, fallback] of Object.entries(LAYOUT_DEFAULTS)) {
  Object.defineProperty(RailNode.prototype, prop, {
    configurable: true,
    get() {
      layoutRead();
      if (this === railRef) railReads.count += 1;
      if (simulateClipping) {
        if (prop === 'scrollWidth' && railMatches(this, '.title')) return 999;
        if (prop === 'scrollHeight' && railMatches(this, '.tip-task')) return 999;
      }
      return Object.prototype.hasOwnProperty.call(this, '_' + prop) ? this['_' + prop] : fallback;
    },
    set(value) { this['_' + prop] = value; },
  });
}
for (const name of ['append', 'appendChild', 'insertBefore', 'remove', 'replaceChildren', 'setAttribute', 'removeAttribute']) {
  const original = RailNode.prototype[name];
  RailNode.prototype[name] = function (...args) { layoutWrite(); return original.apply(this, args); };
}
const textDesc = Object.getOwnPropertyDescriptor(RailNode.prototype, 'textContent');
Object.defineProperty(RailNode.prototype, 'textContent', {
  configurable: true,
  get: textDesc.get,
  set(value) { layoutWrite(); textDesc.set.call(this, value); },
});
const classDesc = Object.getOwnPropertyDescriptor(RailNode.prototype, 'className');
Object.defineProperty(RailNode.prototype, 'className', {
  configurable: true,
  get: classDesc.get,
  set(value) { layoutWrite(); classDesc.set.call(this, value); },
});
Object.defineProperty(RailNode.prototype, 'hidden', {
  configurable: true,
  get() { return !!this._hidden; },
  set(value) { if (!!this._hidden !== !!value) layoutWrite(); this._hidden = value; },
});
Object.defineProperty(RailNode.prototype, 'style', {
  configurable: true,
  get() { return this._styleWrap; },
  set(value) {
    const target = value;
    this._styleWrap = {
      props: target.props,
      setProperty(name, val) { layoutWrite(); target.setProperty(name, val); },
      getPropertyValue(name) { return target.getPropertyValue(name); },
      removeProperty(name) { layoutWrite(); return target.removeProperty(name); },
    };
  },
});
const closestCalls = { count: 0 };
const closestOriginal = RailNode.prototype.closest;
RailNode.prototype.closest = function (selector) { closestCalls.count += 1; return closestOriginal.call(this, selector); };

function probeHarness() {
  const h = railHarness();
  railRef = h.rail;
  return h;
}

function dispatchMove(h, target, x = 10, y = 10) {
  for (const fn of h.doc.listeners.mousemove || []) {
    fn({ type: 'mousemove', target, clientX: x, clientY: y, stopPropagation() {}, preventDefault() {} });
  }
}

/* ---------- F.1 布局读收敛 ---------- */

test('T-090 一次 render 最多一次强制布局：首次 1 次、同数据轮询 0 次、数据变化 1 次', () => {
  const h = probeHarness();
  resetLayout();
  railReads.count = 0;
  h.push(payload([fullEntry()]));
  assert.equal(layout.flushes, 1, '首次 render 只允许一次强制布局，实测 ' + layout.flushes);
  // 一次 resizeNow 只读条宽高两个值（改动前每次 render 调 3 次 resizeNow = 6 次读）。
  assert.ok(railReads.count <= 2, '条尺寸一次最多读宽/高两个值，实测 ' + railReads.count);

  resetLayout();
  railReads.count = 0;
  h.push(payload([fullEntry()]));
  assert.equal(layout.flushes, 0, '同数据轮询不得让布局失效，实测 ' + layout.flushes);
  assert.ok(layout.reads > 0, '仍然在同一批读里拿到本轮几何');

  resetLayout();
  h.push(payload([fullEntry({
    chip: { id: 'T-078', source: 'pm', title: '值守条悬停卡去重复（改）' },
    tickets: [{ id: 'T-078', source: 'pm', title: '值守条悬停卡去重复（改）', lane: 'working', laneLabel: '进行中' }],
  })]));
  assert.equal(layout.flushes, 1, '数据真的变了也只允许一次强制布局，实测 ' + layout.flushes);
});

test('T-090 工单卡内容变化时最多两次强制布局（一次测量 + 写回后一次尺寸读）', () => {
  const h = probeHarness();
  h.push(payload([fullEntry()]));
  h.hosts()[0].emit('click');
  resetLayout();
  // 卡片内容变了：写阶段摘 max-width → 一次测量 → 写回条宽/车道 → 写完后读一次条尺寸。
  h.push(payload([fullEntry({
    chip: { id: 'T-078', source: 'pm', title: '值守条悬停卡去重复（改）' },
    tickets: [{ id: 'T-078', source: 'pm', title: '值守条悬停卡去重复（改）', lane: 'working', laneLabel: '进行中' }],
  })]));
  assert.ok(layout.flushes >= 1, '至少要量一次');
  assert.ok(layout.flushes <= 2, '结构变化最多两次强制布局，实测 ' + layout.flushes);
});

/* ---------- F.2 悬停进出不双渲染 ---------- */

test('T-090 悬停进出只做一次增量提交：不整行重建、头像节点复用、合计 ≤2 次强制布局', () => {
  const six = ['zcode', 'codex', 'claude', 'deepseek', 'gemini', 'kimi']
    .map((host) => fullEntry({ host, label: host, character: host }));
  // 收起 3 个、展开 6 个：悬停进出真的会多挂/少挂头像。
  const rail = (h) => h.push(payload(six, { collapsed: six.slice(0, 3), expanded: six }));
  const h = probeHarness();
  rail(h);
  const before = h.hosts();
  assert.equal(before.length, 3, '收起态先只显示 3 个头像');

  let rowRebuilds = 0;
  const originalReplace = h.row.replaceChildren;
  h.row.replaceChildren = function (...args) { rowRebuilds += 1; return originalReplace.apply(this, args); };

  resetLayout();
  h.rail.emit('mouseenter');
  const enterFlushes = layout.flushes;
  assert.equal(h.hosts().length, 6, '悬停展开到 6 个');
  assert.ok(enterFlushes <= 1, 'mouseenter 最多一次强制布局，实测 ' + enterFlushes);
  h.rail.emit('mouseleave');   // 320ms 收起缓冲在 mock 里同步落地
  const cycleFlushes = layout.flushes;
  assert.equal(h.hosts().length, 3, '移开后回到 3 个');
  assert.ok(cycleFlushes - enterFlushes <= 1, 'mouseleave 最多一次强制布局，实测 ' + (cycleFlushes - enterFlushes));
  assert.ok(cycleFlushes <= 2, '进出合计 ≤2 次强制布局（改动前 12 次），实测 ' + cycleFlushes);
  assert.equal(rowRebuilds, 0, '悬停进出不得整行 replaceChildren 重建');
  assert.deepEqual(h.hosts(), before, '头像节点复用（T-071）');
});

/* ---------- F.3 mousemove 节流 ---------- */

test('T-090 mousemove 同一目标只判定一次；穿透结果与逐事件判定完全一致', () => {
  const h = probeHarness();
  h.push(payload([fullEntry()]));
  const host = h.hosts()[0];
  closestCalls.count = 0;
  const ignoreBefore = h.sent.ignore.length;
  for (let i = 0; i < 10; i += 1) dispatchMove(h, host, 10 + i, 10);
  assert.ok(closestCalls.count <= 3, '同一目标连续 10 次移动只做一次判定（最多 3 次 closest：卡片/悬停键/命中），实测 ' + closestCalls.count);
  assert.equal(h.sent.ignore.length - ignoreBefore, 1, '指针进入条内只发一次 ignoreMouse');
  assert.equal(h.sent.ignore.at(-1), false, '条内不穿透');

  // 跨目标序列：每一跳都判定，最终穿透调用序列与不节流时逐条一致。
  const body = h.doc.body;
  const before = h.sent.ignore.length;
  for (const target of [body, body, host, host, body, host]) dispatchMove(h, target);
  assert.deepEqual(h.sent.ignore.slice(before), [true, false, true, false],
    '穿透判定序列不得因为去重而改变');
});

/* ---------- F.4 截断才给 title ---------- */

test('T-090 只有真的被截断才补 title：超宽/超高给全文，恢复后撤掉', () => {
  const h = probeHarness();
  h.push(payload([fullEntry()]));
  const host = h.hosts()[0];
  const title = host.querySelector('.title');
  assert.equal(title.getAttribute('title'), null, '未截断的元素不得有 title（否则满屏 tooltip）');

  simulateClipping = true;
  h.push(payload([fullEntry()]));
  assert.equal(title.getAttribute('title'), '值守条悬停卡去重复', '被 ellipsis 吃掉的工单标题要能看全文');
  const chip = host.querySelector('.chip');
  assert.equal(chip.getAttribute('title'), null, '没超宽的工单号胶囊不给 title');

  // 悬停卡里被 line-clamp 的行同样要能看全文。
  h.hover('zcode');
  const task = h.tip().querySelector('.tip-task');
  assert.ok(task, '悬停卡有「在干什么」行');
  assert.equal(task.getAttribute('title'), null, '自定义悬停卡已展开全文，不再叠加原生气泡');

  simulateClipping = false;
  h.push(payload([fullEntry()]));
  assert.equal(title.getAttribute('title'), null, '不再截断就要撤掉 title');
});

/* ---------- F.5 文案不重复 ---------- */

test('T-090 工单卡标题：三个字段只出现一次，title 只补文本里没有的信息', () => {
  const h = probeHarness();
  h.push(payload([fullEntry()]));
  h.hosts()[0].emit('click');
  const who = h.ids['host-list'].querySelector('.who');
  assert.ok(who, '工单卡有标题行');
  const text = who.textContent;
  assert.equal(countOf(text, 'ZCode · MiniMax M4'), 1, '宿主名 + 模型只出现一次：' + text);
  assert.equal(countOf(text, 'ai-pet'), 1, '项目名只出现一次：' + text);
  assert.equal(who.getAttribute('title'), null, '没被截断、也没有额外信息时不给 title：' + text);

  // 外部会话的卡片：title 只补文本里没有的项目路径，不重复宿主/项目。
  const ext = probeHarness();
  ext.push(payload([fullEntry({
    external: true, chip: null, tickets: [], externalProject: 'D:/repo/ai-pet',
    externalSessions: [{ projectName: 'ai-pet', project: 'D:/repo/ai-pet', title: '外部会话', active: true }],
  })]));
  ext.hosts()[0].emit('click');
  const ewho = ext.ids['host-list'].querySelector('.who');
  assert.equal(ewho.getAttribute('title'), 'D:/repo/ai-pet', 'title 只补项目路径');
  assert.equal(countOf(ewho.textContent, 'ai-pet'), 1, '项目名不在 title 里重复：' + ewho.textContent);
});

/* ---------- F.6 tooltip 语义 ---------- */

test('T-090 #tip 不再是 tooltip 角色；可点行的键盘载荷不变（T-078 不回退）', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'charrail.html'), 'utf8');
  assert.doesNotMatch(html, /role="tooltip"/, '#tip 里放可点行，不能再标 tooltip 语义');
  assert.match(html, /id="tip" class="tip" role="group"/);
  assert.match(html, /id="host-list" class="list" role="group"/);
  assert.match(html, /id="bubbles" aria-live="polite"/);

  const h = probeHarness();
  h.push(payload([fullEntry()]));
  h.hover('zcode');
  const work = h.tip().querySelector('.tip-work');
  assert.equal(work.getAttribute('role'), 'button');
  assert.equal(work.getAttribute('tabindex'), '0');
  assert.equal(work.getAttribute('data-focus'), 'work');
  const before = h.sent.open.length;
  work.emit('keydown', { key: 'Enter' });
  assert.equal(h.sent.open.length, before + 1, 'Enter 仍然打开工单');
  assert.equal(plain(h.sent.open.at(-1)).id, 'T-078');
});

/* ---------- F.7 焦点存活 ---------- */

test('T-090 焦点存活：#tip 与 #host-list 内聚焦的元素在 render 后仍然聚焦', () => {
  const h = probeHarness();
  h.push(payload([fullEntry()]));
  h.hover('zcode');
  const work = h.tip().querySelector('.tip-work');
  work.focus();
  h.push(payload([fullEntry()]));
  assert.equal(h.doc.activeElement?.getAttribute('data-focus'), 'work', '悬停卡里的焦点在刷新后保留');

  // 工单卡内容变了会整卡重建：焦点要按 data-focus 找回同一张工单。
  h.hosts()[0].emit('click');
  const ticket = h.ids['host-list'].querySelector('.ticket');
  ticket.focus();
  h.push(payload([fullEntry({
    chip: { id: 'T-078', source: 'pm', title: '改过的标题' },
    tickets: [{ id: 'T-078', source: 'pm', title: '改过的标题', lane: 'working', laneLabel: '进行中' }],
  })]));
  const active = h.doc.activeElement;
  assert.equal(active?.getAttribute('data-focus'), 'ticket:pm:T-078', '工单卡里的焦点在整卡重建后保留');
  assert.equal(active.querySelector('.ttl').textContent, '改过的标题');
});

/* ---------- F.8 零回退 ---------- */

test('T-090 零回退：无 infinite 动画 / 常驻定时器 / 裸色值，节点复用与命中区仍在', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'charrail.html'), 'utf8');
  for (const [name, text] of [['charrail.js', charRailJs], ['charrail.html', html]]) {
    assert.doesNotMatch(text, /animation:[^;]*\binfinite\b/, name + ' 不得新增 infinite 动画');
    assert.doesNotMatch(text, /#[0-9a-fA-F]{3,8}\b/, name + ' 不得出现裸色值');
    assert.doesNotMatch(text, /\b(?:rgba?|hsla?)\(/, name + ' 不得出现裸 rgb/hsl 颜色');
  }
  assert.doesNotMatch(charRailJs, /setInterval\(/, '不得新增常驻定时器');
  assert.match(html, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*animation: none !important;[\s\S]*transition: none !important;/);

  // T-071 节点复用：同样的数据再推一次，头像节点还是原来那几个对象。
  const h = probeHarness();
  h.push(payload([fullEntry()]));
  const first = h.hosts();
  h.push(payload([fullEntry()]));
  assert.deepEqual(h.hosts(), first, '轮询不得重建头像节点');

  // 命中区外扩与字号下限（T-071 / T-078）的 CSS 钉子仍在；四态环保持静态。
  assert.match(html, /\.tip-work\.clickable::after \{ content: ''; position: absolute; inset: 0 -2px -10px -2px; \}/);
  assert.match(html, /font-size: var\(--font-size-2xs\)/);
  assert.match(html, /\.quota \{ width: 56px; height: 4px;/);
  assert.doesNotMatch(html, /animation:[^;]*\.ring/);
});

/* ---------- F.9 T-148 值守条项目来源 ---------- */

function projectParserBlock(source) {
  const start = source.indexOf('const PROJECT_SOURCE_KINDS');
  const end = source.indexOf('let transferDialog = null;');
  assert.ok(start > 0 && end > start, '项目解析器应独立于交接来源');
  return source.slice(start, end);
}

test('T-148 项目来源纳入 Qoder / MiniMax Code：前台是它们时能解析到项目', (t) => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-rail-source-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const qoderProject = path.join(root, 'qoder-project');
  const minimaxProject = path.join(root, 'minimax-project');
  fs.mkdirSync(path.join(qoderProject, '.team'), { recursive: true });
  fs.mkdirSync(path.join(minimaxProject, '.team'), { recursive: true });
  const now = Date.now();
  const projectTarget = require('../src/main/project-target');
  projectTarget.setProjectTargetDeps({ git: () => { throw new Error('测试里的项目都自带 .team'); } });
  t.after(() => projectTarget.setProjectTargetDeps());
  const scanned = [];
  const ctx = vm.createContext({
    fs, path,
    config: { data: { projectLock: '', activity: {}, providers: [] }, save() {} },
    lastAgentWin: { hwnd: 'qoder-window', title: 'Qoder', tool: 'qoder', character: 'qoder' },
    winsnap: { titledWindows: () => [{ hwnd: 'minimax-window', title: 'MiniMax Code' }], findWindow: () => null },
    activity: { routeForWindow: (w) => (w.title === 'MiniMax Code' ? 'minimax-code' : 'qoder') },
    agents: () => [],
    handoffApi: {
      KINDS: { qoder: 'qoder', minimax: 'minimax', 'minimax-code': 'minimax' },
      projectSessions: (kind) => {
        scanned.push(kind);
        if (kind === 'qoder') return [{ project: qoderProject, at: now - 60e3, title: 'qoder' }];
        if (kind === 'minimax') return [{ project: minimaxProject, at: now - 120e3, title: 'minimax' }];
        return [];
      },
    },
    projectTarget,
    transcriptDirs: (kind) => ['fixture-' + kind],
    log: () => {},
  });
  vm.runInContext(projectParserBlock(source), ctx);

  assert.deepEqual([...vm.runInContext('PROJECT_SOURCE_KINDS', ctx)].sort(),
    ['claude', 'codex', 'cursor', 'minimax', 'qoder', 'workbuddy', 'zcode']);
  const picked = vm.runInContext('currentProjectWorkspace()', ctx);
  assert.equal(picked.project, qoderProject, 'Qoder 的最近输入要能当当前项目');
  assert.equal(picked.source, 'qoder');
  assert.ok(scanned.includes('qoder') && scanned.includes('minimax'), '两种来源都要参与候选');
});

test('T-148 没有项目时用 24h 内最近一次成功项目兜底，超期或失效则日志写清原因', (t) => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  const start = source.indexOf('const CHARRAIL_PROJECT_TTL');
  const end = source.indexOf('function createCharRailWindow');
  assert.ok(start > 0 && end > start, 'charRailProject block missing');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-rail-fallback-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const main = path.join(root, 'ai-pet');
  fs.mkdirSync(path.join(main, '.team'), { recursive: true });
  const worktree = path.join(root, 'ai-pet.wt', 'w-148');
  const now = Date.now();
  let workspace = {
    project: '', reason: 'no-team',
    skippedAll: [{ project: worktree, source: 'qoder' }], tried: ['qoder', 'minimax'],
  };
  const state = { data: { projectFallback: { root: main, at: now - 3600e3 } }, saves: 0, saveSoon() { this.saves++; } };
  const logs = [];
  const projectTarget = require('../src/main/project-target');
  projectTarget.setProjectTargetDeps({ git: () => { throw new Error('测试里不跑真 git'); } });
  t.after(() => projectTarget.setProjectTargetDeps());
  const ctx = vm.createContext({
    Date: { now: () => now },
    canUsePm: () => true,
    currentProjectWorkspace: () => workspace,
    runningRailHosts: [],
    log: (...args) => logs.push(args),
    state,
    projectTarget,
  });
  vm.runInContext('let charRailRoot = "", charRailRootAt = 0;', ctx);
  vm.runInContext(source.slice(start, end), ctx);
  const project = () => vm.runInContext('charRailProject(true)', ctx);
  const detail = () => vm.runInContext('charRailProject.detail', ctx);

  // 24h 内：沿用上次成功的项目根，值守条不整条消失。
  assert.equal(project(), main);
  assert.ok(logs.some((entry) => String(entry[0]).includes('charrail project fallback')), '兜底要留下日志');
  assert.equal(detail(), '');

  // 超过 24h：不再兜底，原因里要写明工具和候选目录。
  state.data.projectFallback = { root: main, at: now - 25 * 3600e3 };
  assert.equal(project(), '');
  assert.match(detail(), /no-team/);
  assert.match(detail(), /qoder/);
  assert.match(detail(), /w-148/);

  // 重新识别成功：写回兜底记录，供下一次断档使用。
  workspace = { project: main, source: 'minimax', at: now };
  state.data.projectFallback = null;
  assert.equal(project(), main);
  assert.equal(state.data.projectFallback.root, main);
  assert.equal(state.data.projectFallback.at, now);
  assert.equal(state.saves, 1);

  // 项目被删 / .team 被移走：旧兜底立即失效，不显示死目录。
  fs.rmSync(path.join(main, '.team'), { recursive: true, force: true });
  state.data.projectFallback = { root: main, at: now - 60e3 };
  workspace = { project: '', reason: 'none', tried: ['qoder'] };
  assert.equal(project(), '');
  assert.match(detail(), /none/);
  assert.match(detail(), /qoder/);
});

/* ---------- F.10 T-150 ZCode 空工作区 ---------- */

/** 用真实 project-target 读 fixture setting.json，只在 vm 里跑项目解析块。 */
function zcodeProjectContext(t, { zcodeDir, workspace, qoderProject }) {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  const settingFile = path.join(zcodeDir, 'v2', 'setting.json');
  fs.mkdirSync(path.dirname(settingFile), { recursive: true });
  fs.writeFileSync(settingFile, JSON.stringify({
    lastActiveTabIndex: 0,
    lastActiveWorkspace: { kind: 'local', workspacePath: workspace },
  }));
  const now = Date.now();
  const logs = [];
  const projectTarget = require('../src/main/project-target');
  // fixture 里没有真实 git 仓库：teamRoot 只能靠目录自带的 .team。
  projectTarget.setProjectTargetDeps({ reset: true, git: () => { throw new Error('测试里不跑真 git'); } });
  t.after(() => projectTarget.setProjectTargetDeps());
  const ctx = vm.createContext({
    fs, path,
    config: { data: { projectLock: '', activity: {}, providers: [] }, save() {} },
    // ZCode 在跑；Qoder 是另一个仍开着的工具，有真实的 PM 项目会话。
    lastAgentWin: { hwnd: 'qoder-window', title: 'Qoder', tool: 'qoder', character: 'qoder' },
    winsnap: { titledWindows: () => [], findWindow: () => ({ hwnd: 'zcode-window', title: 'ZCode' }) },
    activity: { routeForWindow: () => 'qoder' },
    agents: () => [],
    handoffApi: {
      KINDS: {
        qoder: 'qoder', zcode: 'zcode', claude: 'claude', minimax: 'minimax',
        cursor: 'cursor', codex: 'codex', workbuddy: 'workbuddy',
      },
      projectSessions: (kind) => (kind === 'qoder'
        ? [{ project: qoderProject, at: now - 60e3, title: 'qoder' }]
        : []),
    },
    projectTarget,
    transcriptDirs: (kind) => (kind === 'zcode' ? [zcodeDir] : ['fixture-' + kind]),
    log: (...args) => logs.push(args),
  });
  vm.runInContext(projectParserBlock(source), ctx);
  return {
    logs,
    active: () => vm.runInContext('activeZcodeWorkspace()', ctx),
    picked: () => vm.runInContext('currentProjectWorkspace()', ctx),
  };
}

function zcodeFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-zcode-scratch-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('T-150 ZCode 数据目录里的工作区被忽略：即使有项目文件，也不挡 Qoder 的 PM 项目', (t) => {
  const root = zcodeFixture(t);
  const zcodeDir = path.join(root, '.zcode');
  // 真实的 log 路径：~/.zcode/workspace/<id>；故意放 package.json，证明不是靠「空目录」判定。
  const workspace = path.join(zcodeDir, 'workspace', '1796273556037-593b958c-fe30-438d-91af-e3803de1276a');
  fs.mkdirSync(workspace, { recursive: true });
  fs.writeFileSync(path.join(workspace, 'package.json'), '{}');
  const qoderProject = path.join(root, 'ai-pet');
  fs.mkdirSync(path.join(qoderProject, '.team'), { recursive: true });

  const h = zcodeProjectContext(t, { zcodeDir, workspace, qoderProject });
  assert.equal(h.active(), null, 'zcodeDir 内的路径直接视为没打开项目');
  const picked = h.picked();
  assert.equal(picked.project, qoderProject, '发现流程继续看其它候选，Qoder 的 PM 项目胜出');
  assert.equal(picked.source, 'qoder');
  assert.ok(h.logs.some((args) => String(args[0]).includes('zcode workspace ignored') && String(args[1]) === workspace),
    '日志要写清被忽略的 ZCode 工作区');
  assert.ok(h.logs.some((args) => args.some((value) => String(value).includes('ZCode 数据目录'))), '日志要说明忽略原因');
});

test('T-150 zcodeDir 外的空工作区同样忽略：.v2c/.video_agent/out 不是项目', (t) => {
  const root = zcodeFixture(t);
  const zcodeDir = path.join(root, '.zcode');
  const workspace = path.join(root, 'scratch-workspace');
  for (const dir of ['.v2c', '.video_agent', 'out']) fs.mkdirSync(path.join(workspace, dir), { recursive: true });
  const qoderProject = path.join(root, 'ai-pet');
  fs.mkdirSync(path.join(qoderProject, '.team'), { recursive: true });

  const h = zcodeProjectContext(t, { zcodeDir, workspace, qoderProject });
  assert.equal(h.active(), null, '没有 .team、也没有常见项目文件 → 按空工作区忽略');
  const picked = h.picked();
  assert.equal(picked.project, qoderProject);
  assert.ok(h.logs.some((args) => args.some((value) => String(value).includes('空工作区'))), '日志要写清空工作区被忽略');
});

test('T-150 真实的非 PM 项目仍保持 skipped 短路，不拿别的项目顶替', (t) => {
  const root = zcodeFixture(t);
  const zcodeDir = path.join(root, '.zcode');
  const workspace = path.join(root, 'real-app');
  fs.mkdirSync(workspace, { recursive: true });
  fs.writeFileSync(path.join(workspace, 'package.json'), '{}');
  const qoderProject = path.join(root, 'ai-pet');
  fs.mkdirSync(path.join(qoderProject, '.team'), { recursive: true });

  const h = zcodeProjectContext(t, { zcodeDir, workspace, qoderProject });
  const active = h.active();
  assert.ok(active, '有项目文件的目录仍然作为 ZCode 当前工作区');
  assert.equal(active.hasTeam, false);
  assert.equal(active.candidate, workspace);

  const picked = h.picked();
  assert.equal(picked.project, '', '真实非 PM 目录不拿 Qoder 的项目顶替');
  assert.equal(picked.reason, 'no-team');
  assert.equal(picked.skipped.project, workspace);
  assert.equal(picked.skipped.source, 'ZCode 当前工作区');
  assert.ok(!h.logs.some((args) => String(args[0]).includes('zcode workspace ignored')), '不能把真实项目当空工作区忽略');
});
