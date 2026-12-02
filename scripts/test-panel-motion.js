'use strict';
/*
 * T-042 项目管理面板入场动画的回归：
 *   1. 菜单路径先按 560 宽隐藏布局，等项目内容落地后只 reveal 一次；
 *   2. 重复点同一个入口不再重读/重播入场/重发尺寸；
 *   3. prefers-reduced-motion 下不加入场 class，但仍能正常 reveal；
 *   4. 主进程窗口先隐藏、透明背景、减动效直接落位。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const mainSource = fs.readFileSync(path.join(ROOT, 'src', 'main', 'main.js'), 'utf8');
const panelHtml = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'panel.html'), 'utf8');
const panelJs = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'panel.js'), 'utf8');

function element(tag = 'div') {
  const classes = new Set();
  return {
    tagName: tag, value: '', disabled: false, open: false, hidden: false, textContent: '', innerHTML: '',
    className: '', title: '', type: '', id: '', children: [], listeners: {}, dataset: {}, checked: false,
    scrollHeight: 300, offsetWidth: 1, scrollWidth: 100, clientWidth: 100, isConnected: true,
    classList: {
      add(...names) { names.forEach((name) => classes.add(name)); },
      remove(...names) { names.forEach((name) => classes.delete(name)); },
      toggle(name, force) { const on = force === undefined ? !classes.has(name) : !!force; if (on) classes.add(name); else classes.delete(name); },
      contains(name) { return classes.has(name); },
    },
    addEventListener(name, callback) { this.listeners[name] = callback; },
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; },
    setAttribute(name, value) { this[name] = value; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    scrollIntoView() {},
    style: { setProperty() {} },
  };
}

function makeContext({ search = '', reduce = false } = {}) {
  const nodes = new Map();
  const panel = element('div');
  const document = {
    documentElement: element('html'),
    querySelector(selector) {
      if (selector === '.panel') return panel;
      if (!nodes.has(selector)) nodes.set(selector, element());
      return nodes.get(selector);
    },
    createElement: (tag) => element(tag),
    createElementNS: (_namespace, tag) => element(tag),
    addEventListener() {},
  };
  const sends = [];
  const reads = [];
  const listeners = new Map();
  const context = {
    console, URLSearchParams, setTimeout, clearTimeout, setImmediate, Promise, Date, Math, JSON,
    document,
    location: { search },
    localStorage: { getItem: () => '', setItem() {} },
    matchMedia: () => ({ matches: reduce }),
    requestAnimationFrame: (callback) => callback(),
    getComputedStyle: () => ({ getPropertyValue: () => '#203170' }),
    window: {
      addEventListener() {},
      pet: {
        invoke: async (channel) => channel === 'project:workspace' ? { project: 'C:/fixture/control' } : null,
        on(channel, callback) { if (!listeners.has(channel)) listeners.set(channel, []); listeners.get(channel).push(callback); },
        send(channel, payload) { sends.push({ ch: channel, p: payload }); },
      },
      projectPanel: {
        read: async (root) => { reads.push(root); return {
          name: 'Fixture', root: 'C:/fixture/control', currentRoot: 'C:/fixture/control', compatibility: 'modern',
          worktrees: [], org: [], tickets: [], attention: [], engagements: [],
        }; },
      },
    },
  };
  context.window.document = document;
  context.window.location = context.location;
  context.window.matchMedia = context.matchMedia;
  context.window.requestAnimationFrame = context.requestAnimationFrame;
  context.window.localStorage = context.localStorage;
  context.window.getComputedStyle = context.getComputedStyle;
  const emit = (channel, payload) => { for (const fn of listeners.get(channel) || []) fn(payload); };
  return { context, document, panel, nodes, sends, reads, emit, listeners };
}

const DATA = {
  character: 'deepseek',
  colors: ['#203170', '#536ba9', '#9fb0d9'],
  characters: [], availableCharacters: [],
  capabilities: { pm: true, handoff: false },
  quotaOnly: false,
  launchLabel: 'Cursor',
  config: { appearance: { character: 'auto', scale: 1, sound: 'off', volume: 0.5, peakMode: 'default', bubbleOn: true, quipsOn: true, snapWindows: false, alwaysOnTop: true }, providers: [] },
  snapshots: {}, ledgers: {}, giftClaims: [],
};

const flush = () => new Promise((resolve) => setImmediate(resolve));

async function boot(options) {
  const ctx = makeContext(options);
  vm.runInContext(panelJs, vm.createContext(ctx.context));
  const view = ctx.document.querySelector('#project-view');
  // vm 里的 details 不会自动派发 toggle；按真实浏览器行为补一次。
  view.listeners.toggle();
  ctx.emit('data', DATA);
  for (let i = 0; i < 6; i++) await flush();
  return { ...ctx, view };
}

const sizeSends = (sends) => sends.filter((send) => send.ch === 'panel:size');

test('menu path lays out at 560 hidden, then reveals once after project data', async () => {
  const run = await boot({ search: '?project=1' });
  const sizes = sizeSends(run.sends);
  assert.ok(sizes.length > 0, '面板没有上报尺寸');
  assert.ok(sizes.every((send) => send.p.w === 560), '首次上报就应是 560 宽，不能先出 296');
  const reveals = sizes.filter((send) => send.p.reveal);
  assert.equal(reveals.length, 1, '只应 reveal 一次');
  assert.equal(reveals[0].p.reduce, false);
  assert.equal(run.reads.length, 1);
  assert.ok(run.panel.classList.contains('panel-in'), '首次 reveal 应重新加入场动画 class');
});

test('repeated menu clicks do not reload or replay the entrance', async () => {
  const run = await boot({ search: '?project=1' });
  const readsBefore = run.reads.length;
  const sendsBefore = run.sends.length;
  for (let i = 0; i < 3; i++) { run.emit('project:open'); await flush(); }
  assert.equal(run.reads.length, readsBefore, '重复点同一入口不应重新读项目');
  assert.equal(run.sends.length, sendsBefore, '重复点同一入口不应重新发尺寸/动画');
  assert.ok(run.panel.classList.contains('panel-in'));
});

test('a different target still refreshes once', async () => {
  const run = await boot({ search: '?project=1' });
  const readsBefore = run.reads.length;
  run.emit('project:open', { root: 'C:/fixture/other', id: 'T-1', source: 'pm' });
  for (let i = 0; i < 6; i++) await flush();
  assert.equal(run.reads.length, readsBefore + 1, '换一个工单目标应重读一次');
});

test('reduced motion reveals without the entrance class and reports the preference', async () => {
  const run = await boot({ search: '?project=1', reduce: true });
  const sizes = sizeSends(run.sends);
  const reveal = sizes.filter((send) => send.p.reveal);
  assert.equal(reveal.length, 1);
  assert.equal(reveal[0].p.reduce, true);
  assert.equal(run.panel.classList.contains('panel-in'), false, '减动效下不应加入场 class');
});

test('main keeps the window hidden, transparent, and snaps when motion is reduced', () => {
  assert.match(panelHtml, /\.panel \{ position: absolute;[^}]*\}/);
  assert.doesNotMatch(panelHtml, /\.panel \{[^}]*animation: panel-in/);
  assert.match(panelHtml, /\.panel\.panel-in \{ animation: panel-in/);
  assert.match(mainSource, /backgroundColor: '#00000000'/);
  assert.match(mainSource, /function panelReveal\(\)/);
  assert.match(mainSource, /const query = project \? \{/);
  assert.match(mainSource, /loadFile\(path\.join\(ROOT, 'src', 'renderer', 'panel\.html'\), query \? \{ query \} : undefined\)/);
  assert.match(mainSource, /panelFallback = setTimeout\(\(\) => showPanelAt\(panelWanted\.h, panelWanted\.w, true\), project \? 5000 : 800\)/);
  assert.match(mainSource, /if \(panelReduceMotion\) \{[\s\S]*?panelWin\.setBounds\(to\);[\s\S]*?if \(reveal\) panelReveal\(\);/);
  assert.match(mainSource, /ipcMain\.on\('panel:size', \(e, \{ h, w, reveal, reduce \} = \{\}\) => \{/);
});
