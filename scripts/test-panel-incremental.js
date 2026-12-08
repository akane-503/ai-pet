'use strict';
/*
 * T-068 快捷面板增量更新与轮询卫生（纯 node，不起 Electron）。
 *
 * 用 vm 载入真实 src/renderer/panel.js，配一个节点级 mock DOM（insertBefore / removeChild /
 * firstElementChild / nextElementSibling / getAttribute 都在），直接对行为断言：
 *   1. 相同数据推送两次 → 额度列表零 DOM 写入、行节点身份不变；
 *   2. 只有一行的数值变了 → 只补丁那一行，其余行节点身份与内容都不动；
 *   3. 行集合增删 → 只增删对应节点；
 *   4. availableCharacters 与选中值都没变 → <select> 不被重建；只换选中值 → 也不重建；
 *   5. #info 滚动位置、键盘焦点在推送后保持；
 *   6. document.hidden 时暂停 30 秒定时器且不刷新；恢复可见时立即刷新一次且只有一个定时器。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const panelJs = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'panel.js'), 'utf8');
const usage = require('../src/shared/usage');

function makeElement(tag, stats) {
  const kids = [];
  const attrs = new Map();
  const listeners = {};
  const classes = new Set();
  let inner = '';
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    className: '', textContent: '', value: '', title: '', type: '', id: '',
    hidden: false, open: false, disabled: false, checked: false, tabIndex: -1,
    scrollTop: 0, scrollHeight: 300, scrollWidth: 100, clientWidth: 100, offsetWidth: 1,
    dataset: {}, style: { setProperty() {}, display: '' },
    listeners, parentNode: null, isConnected: true,
    get children() { return kids; },
    get firstElementChild() { return kids[0] || null; },
    get nextElementSibling() {
      if (!el.parentNode) return null;
      const list = el.parentNode.children;
      const at = list.indexOf(el);
      return at >= 0 ? (list[at + 1] || null) : null;
    },
    appendChild(node) { return el.insertBefore(node, null); },
    insertBefore(node, ref) {
      if (node.parentNode) node.parentNode.removeChild(node);
      const at = ref ? kids.indexOf(ref) : -1;
      if (at < 0) kids.push(node); else kids.splice(at, 0, node);
      node.parentNode = el;
      stats.nodeWrites++;
      return node;
    },
    removeChild(node) {
      const at = kids.indexOf(node);
      if (at >= 0) kids.splice(at, 1);
      node.parentNode = null;
      stats.nodeWrites++;
      return node;
    },
    append(...nodes) { for (const node of nodes) el.appendChild(node); },
    replaceChildren(...nodes) {
      while (kids.length) el.removeChild(kids[0]);
      for (const node of nodes) el.appendChild(node);
    },
    setAttribute(name, value) { attrs.set(name, String(value)); stats.attrWrites++; },
    getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
    removeAttribute(name) { attrs.delete(name); stats.attrWrites++; },
    addEventListener(name, callback) { (listeners[name] = listeners[name] || []).push(callback); },
    fire(name, event) { for (const callback of listeners[name] || []) callback(event || {}); },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    closest() { return null; },
    focus() { stats.focused = el; },
    scrollIntoView() {},
    classList: {
      add(...names) { names.forEach((name) => classes.add(name)); },
      remove(...names) { names.forEach((name) => classes.delete(name)); },
      toggle(name, force) { const on = force === undefined ? !classes.has(name) : !!force; if (on) classes.add(name); else classes.delete(name); },
      contains(name) { return classes.has(name); },
    },
  };
  Object.defineProperty(el, 'innerHTML', {
    get() { return inner; },
    set(value) { inner = String(value); stats.innerHtmlWrites++; },
  });
  return el;
}

const PROJECT = {
  name: 'Fixture', root: 'C:/fixture/control', currentRoot: 'C:/fixture/control', compatibility: 'modern',
  worktrees: [], org: [], tickets: [], attention: [], engagements: [],
};

function boot(options = {}) {
  const stats = { nodeWrites: 0, innerHtmlWrites: 0, attrWrites: 0, focused: null };
  const nodes = new Map();
  const docListeners = {};
  const petListeners = {};
  const sends = [];
  const invokes = [];
  const intervals = new Map();
  let nextTimer = 1;
  const document = {
    hidden: false,
    documentElement: makeElement('html', stats),
    querySelector(selector) {
      if (!nodes.has(selector)) nodes.set(selector, makeElement('div', stats));
      return nodes.get(selector);
    },
    createElement: (tag) => makeElement(tag, stats),
    createElementNS: (_namespace, tag) => makeElement(tag, stats),
    addEventListener(name, callback) { (docListeners[name] = docListeners[name] || []).push(callback); },
    dispatch(name, event) { for (const callback of docListeners[name] || []) callback(event || {}); },
  };
  const window = {
    pet: {
      on(channel, callback) { (petListeners[channel] = petListeners[channel] || []).push(callback); },
      send(channel, payload) { sends.push({ ch: channel, p: payload }); },
      invoke: async (channel) => {
        invokes.push(channel);
        // 识别不到 PM 项目：projectOrigin 落成「未识别到当前项目…」，属于 30 秒自动轮询的来源之一。
        if (channel === 'project:workspace') return { project: '', locked: false };
        return null;
      },
    },
    projectPanel: {
      read: async () => PROJECT,
      candidates: async () => ({ candidates: [] }),
      copyReference: () => true,
    },
    PetUsage: usage,
    addEventListener() {},
    setInterval(callback, ms) { const id = nextTimer++; intervals.set(id, { callback, ms }); return id; },
    clearInterval(id) { intervals.delete(id); },
  };
  const context = {
    console, URLSearchParams, setTimeout, clearTimeout, setImmediate, Promise, Date, Math, JSON,
    document, location: { search: options.search || '' },
    localStorage: { getItem: () => '', setItem() {} },
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: (callback) => callback(),
    getComputedStyle: () => ({ getPropertyValue: () => '#203170' }),
    window,
  };
  vm.runInContext(panelJs, vm.createContext(context));
  return {
    stats, document, window, sends, invokes, intervals,
    emit(channel, payload) { for (const callback of petListeners[channel] || []) callback(payload); },
    tickAll() { for (const entry of [...intervals.values()]) entry.callback(); },
    workspaceReads: () => invokes.filter((channel) => channel === 'project:workspace').length,
  };
}

const APPEARANCE = { character: 'grok', scale: 1, sound: 'off', volume: 0.5, peakMode: 'default', bubbleOn: true, quipsOn: true, snapWindows: true, alwaysOnTop: true };

function data(overrides = {}) {
  const base = {
    colors: ['#203170', '#536ba9', '#9fb0d9'],
    character: 'grok', why: '',
    giftClaims: [],
    config: {
      appearance: { ...APPEARANCE },
      providers: [
        { id: 'relay', type: 'newapi', name: 'Claude 中转', baseUrl: 'https://chat.ekti.cc/v1', enabled: true },
        { id: 'codex', type: 'codex', name: 'Codex', enabled: true, warnPercent: 90 },
      ],
    },
    snapshots: {
      relay: { ok: true, currency: 'USD', balance: 12.3 },
      codex: { ok: true, windows: [{ key: 'primary', label: '5 小时', usedPercent: 42 }] },
    },
    ledgers: {},
    availableCharacters: [{ id: 'grok', name: 'Grok 娘 · xAI' }, { id: 'trae', name: 'Trae' }],
    characters: [],
    quotaOnly: false,
    capabilities: { pm: true, handoff: true },
    launchLabel: 'Cursor',
  };
  return { ...base, ...overrides };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));
const snapshotStats = (stats) => ({ ...stats });

test('same payload twice keeps the quota row nodes and writes nothing to the DOM', () => {
  const run = boot();
  run.emit('data', data());
  const info = run.document.querySelector('#info');
  assert.equal(info.children.length, 2, '两个启用的数据源各占一行');
  const before = info.children.slice();
  const stats = snapshotStats(run.stats);
  assert.ok(stats.nodeWrites > 0, '首次推送本来就要建节点');

  run.emit('data', data());

  assert.equal(info.children.length, 2);
  assert.ok(info.children.every((node, i) => node === before[i]), '行节点身份必须不变（没有整表重建）');
  assert.equal(run.stats.nodeWrites, stats.nodeWrites, '相同数据不得增删/移动任何节点');
  assert.equal(run.stats.innerHtmlWrites, stats.innerHtmlWrites, '相同数据不得重写任何 innerHTML');
  assert.equal(run.stats.attrWrites, stats.attrWrites, '相同数据不得重写任何属性');
});

test('a changed value patches only that row and leaves the other rows alone', () => {
  const run = boot();
  run.emit('data', data());
  const info = run.document.querySelector('#info');
  const [relayRow, codexRow] = info.children.slice();
  const codexHtml = codexRow.children[1].innerHTML;
  const relayBefore = relayRow.children[1].innerHTML;
  assert.match(relayBefore, /余额 \$12\.30/);

  const next = data();
  next.snapshots.relay = { ok: true, currency: 'USD', balance: 8.5 };
  run.emit('data', next);

  assert.equal(info.children[0], relayRow, '数值变了的行也复用原节点');
  assert.equal(info.children[1], codexRow, '没变的行节点身份不变');
  assert.match(relayRow.children[1].innerHTML, /余额 \$8\.50/, '变化的数值被补丁');
  assert.equal(codexRow.children[1].innerHTML, codexHtml, '没变的行内容一个字节都不动');
});

test('a changed state class patches the class without replacing the row', () => {
  const run = boot();
  run.emit('data', data());
  const info = run.document.querySelector('#info');
  const codexRow = info.children[1];
  assert.equal(codexRow.className, 'row q-ok');

  const next = data();
  next.snapshots.codex = { ok: true, windows: [{ key: 'primary', label: '5 小时', usedPercent: 96 }] };
  run.emit('data', next);

  assert.equal(info.children[1], codexRow, '状态变化也不换节点');
  assert.equal(codexRow.className, 'row q-hot');
  assert.match(codexRow.children[1].innerHTML, /96%/);
});

const infoText = (info) => info.children
  .map((row) => row.children.map((cell) => cell.innerHTML).join(' '))
  .join('\n');

test('T-146 a stale but valid snapshot shows its clock time, not a refresh failure', () => {
  const run = boot();
  const next = data();
  next.config.providers.push({ id: 'qoder', type: 'qoder', name: 'Qoder', enabled: true });
  next.snapshots.qoder = {
    ok: true, stale: true, error: null, at: new Date(2026, 11, 7, 13, 16).getTime(),
    windows: [{ key: 'primary', label: '套餐积分', usedPercent: 25, remaining: 500 }],
  };
  run.emit('data', next);
  const text = infoText(run.document.querySelector('#info'));
  assert.match(text, /12月7日 13:16 记录/);
  assert.doesNotMatch(text, /刷新失败/);
});

test('T-146 a failed refresh keeps the failure wording in the panel', () => {
  const run = boot();
  const next = data();
  next.config.providers.push({ id: 'qoder', type: 'qoder', name: 'Qoder', enabled: true });
  next.snapshots.qoder = {
    ok: false, stale: true, error: 'HTTP 429 rate limit', at: Date.now(),
    windows: [{ key: 'primary', label: '套餐积分', usedPercent: 25, remaining: 500 }],
  };
  run.emit('data', next);
  const info = run.document.querySelector('#info');
  assert.equal(info.children.length, 3);
  assert.match(infoText(info), /记录/);
  assert.match(info.children.at(-1).getAttribute('title'), /刷新失败（限流），沿用最近值/);
});

test('rows are added and removed one node at a time', () => {
  const run = boot();
  run.emit('data', data());
  const info = run.document.querySelector('#info');
  const before = info.children.slice();

  const grown = data();
  grown.config.providers.push({ id: 'zhipu', type: 'zhipu', name: '智谱', enabled: true });
  grown.snapshots.zhipu = { ok: true, balance: 3.2, currency: 'CNY' };
  run.emit('data', grown);
  assert.equal(info.children.length, 3);
  assert.equal(info.children[0], before[0], '已有行不被替换');
  assert.equal(info.children[1], before[1]);
  assert.match(info.children[2].children[0].innerHTML, /智谱/);

  const shrunk = data();
  shrunk.config.providers = shrunk.config.providers.filter((p) => p.id !== 'relay');
  delete shrunk.snapshots.relay;
  run.emit('data', shrunk);
  assert.equal(info.children.length, 1, '下线的数据源只摘掉自己那一行');
  assert.equal(info.children[0], before[1], '留下的行保持原节点');
  assert.match(info.children[0].children[0].innerHTML, /Codex/);
});

test('the character select is not rebuilt when neither the option list nor the value changed', () => {
  const run = boot();
  run.emit('data', data());
  const select = run.document.querySelector('[data-cfg=character]');
  assert.match(select.innerHTML, /<option value="auto">自动（跟随工具）<\/option>/);
  assert.match(select.innerHTML, /Grok 娘 · xAI/);
  assert.equal(select.value, 'grok');
  const optionsBefore = select.innerHTML;
  const stats = snapshotStats(run.stats);

  run.emit('data', data());
  assert.equal(run.stats.innerHtmlWrites, stats.innerHtmlWrites, '下拉选项不得重建（展开中的下拉框会被合上）');
  assert.equal(select.innerHTML, optionsBefore);
  assert.equal(select.value, 'grok');
});

test('changing only the selected character updates the value without rebuilding the options', () => {
  const run = boot();
  run.emit('data', data());
  const select = run.document.querySelector('[data-cfg=character]');
  const optionsBefore = select.innerHTML;
  const stats = snapshotStats(run.stats);

  const next = data();
  next.config.appearance = { ...APPEARANCE, character: 'trae' };
  run.emit('data', next);

  assert.equal(select.value, 'trae');
  assert.equal(run.stats.innerHtmlWrites, stats.innerHtmlWrites, '只换选中值不重建选项');
  assert.equal(select.innerHTML, optionsBefore);

  // 选项集合真的变了才重建。
  const trimmed = data();
  trimmed.availableCharacters = [{ id: 'grok', name: 'Grok 娘 · xAI' }];
  trimmed.config.appearance = { ...APPEARANCE, character: 'trae' };
  run.emit('data', trimmed);
  assert.doesNotMatch(select.innerHTML, /Trae/, '角色下架后选项必须重建');
  assert.equal(select.value, 'auto', '选中的角色被隐藏时安全回落到「自动」');
});

test('info scroll position and keyboard focus survive a push', () => {
  const run = boot();
  run.emit('data', data());
  const info = run.document.querySelector('#info');
  info.scrollTop = 120;
  const focused = info.children[1];
  focused.focus();
  assert.equal(run.stats.focused, focused);

  run.emit('data', data());
  assert.equal(info.scrollTop, 120, '滚动位置不归零');
  assert.equal(run.stats.focused, focused, '焦点没被重建冲掉');
  assert.equal(focused.parentNode, info, '持有焦点的节点仍挂在列表里');

  // 即便这次推送真的改了数据，焦点所在的行也还在原位。
  const next = data();
  next.snapshots.relay = { ok: true, currency: 'USD', balance: 1 };
  run.emit('data', next);
  assert.equal(info.scrollTop, 120);
  assert.equal(run.stats.focused, focused);
  assert.equal(focused.parentNode, info);
});

test('the 30 second poll pauses while hidden and refreshes once on becoming visible', async () => {
  const run = boot();
  assert.equal(run.intervals.size, 1, '启动后只有一个 30 秒定时器');
  const view = run.document.querySelector('#project-view');
  view.open = true;
  view.fire('toggle');
  await flush();
  const reads = run.workspaceReads();
  assert.ok(reads > 0, '打开项目区会先识别一次当前项目');

  // hidden 时即使定时器还在，回调也不刷新。
  run.document.hidden = true;
  run.tickAll();
  await flush();
  assert.equal(run.workspaceReads(), reads, 'document.hidden 时不得触发刷新');

  // 切到 hidden：定时器整条停掉。
  run.document.dispatch('visibilitychange');
  assert.equal(run.intervals.size, 0, 'hidden 时暂停 30 秒定时器');
  run.tickAll();
  await flush();
  assert.equal(run.workspaceReads(), reads);

  // 恢复可见：立刻补一次刷新，并接上定时器。
  run.document.hidden = false;
  run.document.dispatch('visibilitychange');
  await flush();
  assert.equal(run.workspaceReads(), reads + 1, '恢复可见立即刷新一次');
  assert.equal(run.intervals.size, 1, '恢复后只有一个定时器');

  // 反复切换也不许叠定时器。
  run.document.dispatch('visibilitychange');
  run.document.dispatch('visibilitychange');
  assert.equal(run.intervals.size, 1, '任何时刻只保留一个定时器');
});

/* ================================================================== *
 * T-085 面板驾驶舱增量渲染 / 按钮重排 / 拉开模式 / 占用 / 可达性（只追加，D-022）
 *
 * 复用上方 boot() 的节点级 mock DOM（stats 计 nodeWrites / innerHtmlWrites /
 * attrWrites）。驾驶舱桥 window.cockpit 在 boot 之后注入即可：readCockpit 运行时才
 * 读 window.cockpit，同一个对象引用，所以后注入也能被 vm 内代码看到。
 * ================================================================== */
const cockpitCard = (id, lane, title) => ({
  source: 'pm', id, lane, title,
  summary: '结论', gap: '无', badges: [], hostLabel: 'manager', lastActivityLabel: '刚提交',
  worktreeName: 'task/' + id, stageLabel: '进行中', branch: 'task/' + id, head: 'abc1234',
  landedLabel: '未合入', laneLabel: '进行中', lineage: { merged: false },
  ack: null, canAck: false, needsHuman: false,
  deliverablePath: null, deliverable: '—', run: null, worktree: 'C:/wt/' + id, lastActivityAt: null, evidenceAt: null,
});
const cockpitModel = () => ({
  project: { name: 'Fixture' },
  empty: false,
  summary: { headline: '六条泳道都已读' },
  sources: { pm: 'ok', legacy: 'ok', git: 'ok' },
  external: [],
  lanes: [
    { key: 'confirm', label: '待确认', count: 1, items: [cockpitCard('T-1', 'confirm', '验收样例')] },
    { key: 'working', label: '进行中', count: 1, items: [cockpitCard('T-2', 'working', '干活样例')] },
    { key: 'review', label: '待验收', count: 0, items: [] },
    { key: 'queued', label: '排队', count: 0, items: [] },
    { key: 'landed', label: '已落地', count: 0, items: [] },
    { key: 'blocked', label: '卡住', count: 0, items: [] },
  ],
  worktrees: { summary: { total: 0, cleanable: 0 }, groups: [] },
});
function bootCockpit(model) {
  const run = boot();
  const m = model || cockpitModel();
  run.window.cockpit = {
    read: async () => m,
    open: async () => true,
    ack: async () => ({ model: m }),
    openAcceptanceDeliverable: async () => true,
  };
  return run;
}
async function renderCockpitOnce(run, root) {
  run.document.querySelector('#project-root').value = root || 'C:/fixture/control';
  run.document.querySelector('#project-form').fire('submit', { preventDefault() {} });
  await flush(); await flush();
}
function cockpitTree(run) {
  const results = run.document.querySelector('#project-results');
  const scroll = results.children.find((n) => n.className === 'cp-scroll');
  const lanes = scroll.children.find((n) => n.className === 'cp-lanes');
  return { results, scroll, lanes };
}
function cockpitCards(run) {
  const out = [];
  for (const section of cockpitTree(run).lanes.children) {
    if (section.__cp && section.__cp.cards) for (const node of section.__cp.cards.children) out.push(node);
  }
  return out;
}
const cardTitle = (node) => node.children[0].children[2].textContent;

test('T-085 cockpit re-renders the same payload with zero DOM writes and keeps node identity', async () => {
  const run = bootCockpit();
  await renderCockpitOnce(run);
  const before = cockpitCards(run);
  assert.equal(before.length, 2, '六泳道里两张卡');
  const stats = snapshotStats(run.stats);
  assert.ok(stats.nodeWrites > 0, '首帧本来就要建节点');

  await renderCockpitOnce(run);

  assert.equal(run.stats.nodeWrites, stats.nodeWrites, '相同驾驶舱数据不得增删/移动任何节点');
  assert.equal(run.stats.attrWrites, stats.attrWrites, '相同驾驶舱数据不得重写任何属性');
  assert.equal(run.stats.innerHtmlWrites, stats.innerHtmlWrites, '相同驾驶舱数据不得重写 innerHTML');
  const after = cockpitCards(run);
  assert.equal(after.length, before.length);
  after.forEach((node, i) => assert.equal(node, before[i], '第 ' + i + ' 张卡节点身份必须不变（没有整树重建）'));
});

test('T-085 cockpit patches only the changed card and reuses its node', async () => {
  const model = cockpitModel();
  const run = bootCockpit(model);
  await renderCockpitOnce(run);
  const before = cockpitCards(run);
  const t2 = before.find((n) => n.dataset.id === 'T-2');
  const t1 = before.find((n) => n.dataset.id === 'T-1');
  assert.ok(t1 && t2);

  model.lanes[1].items[0].title = '改过标题';
  await renderCockpitOnce(run);

  const after = cockpitCards(run);
  const t2After = after.find((n) => n.dataset.id === 'T-2');
  const t1After = after.find((n) => n.dataset.id === 'T-1');
  assert.equal(t2After, t2, '改过的卡也复用原节点，只换内部');
  assert.equal(t1After, t1, '没改的卡节点身份不变');
  assert.equal(cardTitle(t2After), '改过标题');
  assert.equal(cardTitle(t1After), '验收样例', '没改的卡内容一字不动');
});

test('T-085 cockpit adds and removes cards one node at a time', async () => {
  const model = cockpitModel();
  const run = bootCockpit(model);
  await renderCockpitOnce(run);
  const before = cockpitCards(run);

  model.lanes[0].items.push(cockpitCard('T-3', 'confirm', '新增样例'));
  model.lanes[0].count = 2;
  await renderCockpitOnce(run);
  const grown = cockpitCards(run);
  assert.equal(grown.length, 3);
  assert.equal(grown[0], before[0], '已有卡不被替换');

  model.lanes[0].items = model.lanes[0].items.filter((c) => c.id !== 'T-1');
  model.lanes[0].count = 1;
  await renderCockpitOnce(run);
  const shrunk = cockpitCards(run);
  assert.equal(shrunk.length, 2, '摘掉一张卡就少一个节点');
  assert.equal(shrunk[0].dataset.id, 'T-3');
  assert.equal(shrunk[0], grown[1], '留下的节点身份不变');
});

test('T-085 cockpit keeps open state, scrollTop and focus when another lane changes', async () => {
  const model = cockpitModel();
  const run = bootCockpit(model);
  await renderCockpitOnce(run);
  const { scroll } = cockpitTree(run);
  const t1 = cockpitCards(run).find((n) => n.dataset.id === 'T-1');
  t1.open = true;
  scroll.scrollTop = 123;
  const summary = t1.children[0];
  summary.focus();
  assert.equal(run.stats.focused, summary);

  // 改的是另一条泳道的卡，重渲染应该只 patch 那一处，T-1 的展开态 / 滚动 / 焦点全都不丢。
  model.lanes[1].items[0].title = '改的是另一张卡';
  await renderCockpitOnce(run);

  const t1After = cockpitCards(run).find((n) => n.dataset.id === 'T-1');
  assert.equal(t1After, t1, '没改的卡节点身份不变');
  assert.equal(t1After.open, true, '展开态跨渲染存活');
  assert.equal(cockpitTree(run).scroll.scrollTop, 123, '滚动位置跨渲染存活');
  assert.equal(run.stats.focused, summary, '焦点跨渲染存活');
});

test('T-085 readCockpit keeps the previous frame while reading and never leaves it blank', async () => {
  const model = cockpitModel();
  const run = bootCockpit(model);
  await renderCockpitOnce(run);
  const results = run.document.querySelector('#project-results');
  assert.ok(results.children.length > 0, '首帧已渲染');

  // 第二次读取挂起：await 之前不得清空上一帧。
  let resolveRead;
  run.window.cockpit.read = () => new Promise((resolve) => { resolveRead = resolve; });
  run.document.querySelector('#project-form').fire('submit', { preventDefault() {} });
  await flush();
  assert.ok(results.children.length > 0, '读取期间保留上一帧，不闪白');

  // 读取途中 root 被改：提前 return 也不得留下空白容器。
  run.document.querySelector('#project-root').value = 'C:/other';
  resolveRead(model);
  await flush(); await flush();
  assert.ok(results.children.length > 0, 'root 变化提前返回时容器不为空');
});

test('T-085 cockpit first screen renders the view switcher with tree / map / big-map entries', async () => {
  const run = bootCockpit();
  await renderCockpitOnce(run);
  const results = run.document.querySelector('#project-results');
  const tabs = results.children.find((n) => n.className === 'pm-viewtabs');
  assert.ok(tabs, '驾驶舱首屏应有视图切换条');
  const ids = tabs.children.map((n) => n.id);
  assert.ok(ids.includes('project-mode-cockpit'));
  assert.ok(ids.includes('project-mode-tree'), '任务树入口在驾驶舱可见');
  assert.ok(ids.includes('project-mode-map'), '架构图入口在驾驶舱可见');
  assert.ok(ids.includes('project-open-agentmap'), '大图（Agent 架构独立窗）入口在驾驶舱可见');
});

test('T-085 quit is a two-step confirm and never quits on the first click', () => {
  const run = boot();
  const quitBtn = run.document.querySelector('#quit-btn');
  const quitCancel = run.document.querySelector('#quit-cancel');
  quitBtn.dataset.act = 'quit';
  const clickQuit = () => run.document.dispatch('click', { target: { closest: () => quitBtn } });

  clickQuit();
  assert.ok(!run.sends.some((s) => s.ch === 'quit'), '第一次点击不得直接退出');
  assert.equal(quitBtn.textContent, '确认退出');
  assert.equal(quitCancel.hidden, false, '取消按钮随之出现');

  clickQuit();
  assert.ok(run.sends.some((s) => s.ch === 'quit'), '确认后才真正退出');
});

test('T-085 render() writes nothing and reads no layout on an identical payload', () => {
  const run = boot();
  const reads = { scrollWidth: 0, clientWidth: 0, scrollHeight: 0 };
  const lb = run.document.querySelector('#launch-btn');
  const panel = run.document.querySelector('.panel');
  Object.defineProperty(lb, 'scrollWidth', { get() { reads.scrollWidth++; return 100; }, configurable: true });
  Object.defineProperty(lb, 'clientWidth', { get() { reads.clientWidth++; return 100; }, configurable: true });
  Object.defineProperty(panel, 'scrollHeight', { get() { reads.scrollHeight++; return 300; }, configurable: true });
  let setPropertyCalls = 0;
  const de = run.document.documentElement;
  de.style.setProperty = () => { setPropertyCalls++; };

  run.emit('data', data());
  assert.equal(setPropertyCalls, 3, '首帧写三个根变量');
  assert.equal(reads.scrollWidth, 1, '首帧只量一次启动按钮');
  assert.equal(reads.clientWidth, 1);
  const stats = snapshotStats(run.stats);
  const layoutAfterFirst = { ...reads };
  assert.ok(stats.nodeWrites > 0, '首帧本来就要建节点');

  run.emit('data', data());

  assert.equal(run.stats.nodeWrites, stats.nodeWrites, '相同 payload 不增删节点');
  assert.equal(run.stats.attrWrites, stats.attrWrites, '相同 payload 不重写属性');
  assert.equal(run.stats.innerHtmlWrites, stats.innerHtmlWrites, '相同 payload 不重写 innerHTML');
  assert.equal(setPropertyCalls, 3, '相同 payload 不再写根变量');
  assert.equal(reads.scrollWidth, layoutAfterFirst.scrollWidth, '不再读 scrollWidth（无强制同步布局）');
  assert.equal(reads.clientWidth, layoutAfterFirst.clientWidth, '不再读 clientWidth');
  assert.equal(reads.scrollHeight, layoutAfterFirst.scrollHeight, '不再读 scrollHeight');
});

test('T-085 render() does not fight a scale slider the user is dragging', () => {
  const run = boot();
  run.emit('data', data());
  const scaleEl = run.document.querySelector('[data-cfg=scale]');
  assert.equal(scaleEl.value, '1');

  scaleEl.value = '1.5'; // 用户拖到 150%
  run.document.dispatch('input', { target: { dataset: { cfg: 'scale' }, value: '1.5' } });
  assert.equal(run.document.querySelector('#scale-val').textContent, '150%');

  run.emit('data', data()); // 推送里的 scale 还是 1
  assert.equal(scaleEl.value, '1.5', '用户拖动的值不被推送抢回');
  assert.equal(run.document.querySelector('#scale-val').textContent, '150%');
});

test('T-085 claim rows are keyboard reachable and fire gift:claim on Enter/Space', () => {
  const run = boot();
  const d = data();
  d.giftClaims = [{ key: 'c1', kind: 'gift', providerName: 'Kimi', label: '套餐', remaining: 100, resetsAt: null }];
  run.emit('data', d);
  const info = run.document.querySelector('#info');
  const claim = info.children.find((n) => String(n.className).indexOf('claim') >= 0);
  assert.ok(claim, '有领取行');
  assert.equal(claim.getAttribute('role'), 'button');
  assert.equal(claim.getAttribute('tabindex'), '0');

  const fake = { getAttribute: (name) => name === 'role' ? 'button' : null, dataset: { claim: 'c1' } };
  run.document.dispatch('keydown', { key: 'Enter', target: { closest: () => fake }, preventDefault() {} });
  assert.ok(run.sends.some((s) => s.ch === 'gift:claim' && s.p === 'c1'), 'Enter 触发 gift:claim');

  run.document.dispatch('keydown', { key: ' ', target: { closest: () => fake }, preventDefault() {} });
  assert.equal(run.sends.filter((s) => s.ch === 'gift:claim').length, 2, 'Space 也触发 gift:claim');
});

function toggleQuota(run, row, viaKeyboard = false) {
  const detail = row.getAttribute('data-detail');
  assert.ok(detail, 'row has a disclosure action');
  const target = { dataset: { detail }, closest: selector => selector === '[data-detail]' ? target : null };
  run.document.dispatch(viaKeyboard ? 'keydown' : 'click', { target, key: 'Enter', preventDefault() {} });
}

test('shared time windows show the limiting cycle and expand from the keyboard', () => {
  const run = boot(), next = data();
  next.snapshots.codex.windows.push({ key: 'secondary', label: '7天', usedPercent: 99 });
  run.emit('data', next);
  const info = run.document.querySelector('#info'), weekly = info.children[1];
  assert.match(infoText(info), /7天 不可用/);
  assert.doesNotMatch(infoText(info), /5 小时/);
  toggleQuota(run, weekly, true);
  assert.match(infoText(info), /5 小时 已用 42%/);
  assert.equal(weekly.getAttribute('aria-expanded'), 'true');
  toggleQuota(run, weekly);
  assert.equal(weekly.getAttribute('aria-expanded'), 'false');
  assert.equal(info.children.length, 2);
});

test('identical fresh route readings share one display value while confirmed wallets share one account', () => {
  const run = boot(), next = data(), first = next.config.providers[0];
  const second = { ...first, id: 'relay-b', name: 'Gemini 中转' };
  next.config.providers = [first, second];
  next.snapshots[second.id] = { ...next.snapshots[first.id] };
  next.quotaRoutes = { zcode: { mode: 'matched', id: second.id }, claude: { mode: 'matched', id: first.id } };
  run.emit('data', next);
  const info = run.document.querySelector('#info');
  assert.equal(info.children.length, 1);
  assert.deepEqual(infoText(info).match(/余额 \$12\.30/g), ['余额 $12.30']);
  assert.doesNotMatch(infoText(info), /2 条线路|24\.60/);
  toggleQuota(run, info.children[0]);
  assert.match(infoText(info), /claude 余额 \$12\.30/);
  assert.match(infoText(info), /zcode 余额 \$12\.30/);
  first.walletGroup = second.walletGroup = 'shared account';
  run.emit('data', next);
  assert.deepEqual(infoText(info).match(/余额 \$12\.30/g), ['余额 $12.30']);
  assert.match(infoText(info), /claude、zcode/);
  toggleQuota(run, info.children[0], true);
  assert.equal(info.children.length, 1);
  assert.match(infoText(info), /余额 \$12\.30/);
});

test('a cumulative-only station shows usage once and historical Kimi observations occupy no quota row', () => {
  const run = boot(), next = data();
  next.config.providers.push({ type: 'kimi', id: 'work', name: 'Kimi Work', enabled: true });
  next.snapshots.work = { ok: true, windows: [{ key: 'context', usedPercent: 15 }, { key: 'work', usedPercent: 100 }] };
  next.snapshots.relay = { ok: true, balance: null, usedTotal: 43.68, currency: 'USD' };
  run.emit('data', next);
  const info = run.document.querySelector('#info');
  assert.doesNotMatch(infoText(info), /Kimi|余额未知/);
  assert.deepEqual(infoText(info).match(/累计已用 \$43\.68/g), ['累计已用 $43.68']);
  assert.equal(info.children[0].getAttribute('data-detail'), null);
});

test('mixed currencies, stale or failed responses and raw balances that only round alike stay separate', () => {
  for (const difference of [{ currency: 'CNY' }, { stale: true }, { ok: false, error: 'HTTP 401' }, { balance: 12.301 }]) {
    const run = boot(), next = data(), first = next.config.providers[0];
    next.config.providers = [first, { ...first, id: 'second', name: '第二条' }];
    next.snapshots.second = { ...next.snapshots.relay, ...difference };
    run.emit('data', next);
    const info = run.document.querySelector('#info'), summary = info.children[0];
    assert.equal(info.children.length, 1);
    assert.doesNotMatch(infoText(info), /余额 \$12/);
    assert.match(infoText(info), difference.error ? /凭证失效/ : /2 条线路/);
    toggleQuota(run, summary, true);
    assert.match(infoText(info), /Claude 中转 余额 \$12\.30/);
    assert.match(infoText(info), /第二条/);
    toggleQuota(run, summary);
    assert.equal(info.children.length, 1);
  }
});

test('providers with no available quota stay in settings, and future reset durations use Chinese units', () => {
  const run = boot(), next = data();
  next.snapshots.relay = { ok: true, balance: null };
  next.snapshots.codex.windows[0].resetsAt = Math.floor(Date.now() / 1000) + 86410;
  run.emit('data', next);
  const info = run.document.querySelector('#info');
  assert.equal(info.children.length, 1);
  assert.match(infoText(info), /1天后重置/);
  assert.doesNotMatch(infoText(info), /0h|0m|余额未知/);
  next.snapshots.codex.windows[0].resetsAt = Math.ceil(Date.now() / 1000) + 20;
  run.emit('data', next);
  assert.match(infoText(info), /不到1分钟后重置/);
});
