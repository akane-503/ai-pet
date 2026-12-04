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
  assert.match(select.innerHTML, /<option value="auto">自动（跟随 agent）<\/option>/);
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
