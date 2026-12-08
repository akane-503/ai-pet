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

/* ================================================================== *
 * T-085 按钮重排 / 拉开模式 / 嵌套滚动 / 零回退（只追加，D-022）
 * ================================================================== */
const panelCss = (panelHtml.match(/<style>([\s\S]*?)<\/style>/) || ['', ''])[1];
test('T-085 pull-open (pm-focus) keeps a reachable quit entry outside the hidden button group', () => {
  // 拉开模式隐藏 #info/#why/.row/.toggles/.btns，但退出所在的 .panel-foot 不在隐藏名单里。
  assert.match(panelCss, /\.panel\.pm-focus [^{}]*\.btns \{[^}]*display: none;/);
  assert.doesNotMatch(panelCss, /\.panel\.pm-focus [^{}]*\.panel-foot[^{}]*display:\s*none/, '退出区不得被拉开模式吞掉');
  // 退出是真正的 <button>，文本「退出」就是它的可访问名称。
  assert.match(panelHtml, /<button data-act="quit"[^>]*>退出<\/button>/);
  assert.ok(panelHtml.indexOf('class="panel-foot"') < panelHtml.indexOf('data-act="quit"'), '退出在常驻底部区');
});

test('T-085 only the launch button is emphasized and transfer no longer owns a full row', () => {
  assert.match(panelCss, /\.btns #launch-btn \{[^}]*flex: 1 0 100%;/, '只有打开工具是整行主操作');
  // T-129：转接与刷新/设置同为第二行的图标按钮，三者等分；旧的文字次级宽度规则（flex: 2 1 auto）不再存在。
  assert.match(panelCss, /\.btns \.icon-btn \{[^}]*flex:\s*1\s+1\s+0;/, '第二行图标按钮等分整行');
  assert.doesNotMatch(panelCss, /\.btns #transfer-btn \{[^}]*flex:\s*2\s+1\s+auto;/, '转接不再用文字按钮的次级宽度');
  assert.doesNotMatch(panelCss, /\.btns #transfer-btn \{[^}]*flex:\s*1\s+0\s+100%;/, '转接不得再独占整行');
  // 退出已挪出主行：.btns 这个 div 内部没有 data-act=quit。
  const btnsBlock = (panelHtml.match(/<div class="btns">[\s\S]*?<\/div>/) || [''])[0];
  assert.doesNotMatch(btnsBlock, /data-act="quit"/, '退出不得与刷新/设置同在主行');
});

test('T-085 the four settings controls have label[for] associations', () => {
  for (const id of ['cfg-character', 'cfg-scale', 'cfg-sound', 'cfg-peakMode']) {
    assert.ok(new RegExp('<label for="' + id + '">').test(panelHtml), '缺 label[for=' + id + ']');
  }
  assert.match(panelHtml, /<select id="cfg-character" data-cfg="character">/);
  assert.match(panelHtml, /<input id="cfg-scale" type="range"[^>]*data-cfg="scale">/);
  assert.match(panelHtml, /<select id="cfg-sound" data-cfg="sound">/);
  assert.match(panelHtml, /<select id="cfg-peakMode" data-cfg="peakMode">/);
  assert.match(panelHtml, /<div id="project-picks"[^>]*role="group"[^>]*aria-label="/);
});

test('T-085 panel keeps nested scrolling to two levels', () => {
  const scrollers = (panelCss.match(/[^{}]*overflow-y:\s*auto[^{}]*\}/g) || []).map((rule) => rule.trim());
  assert.equal(scrollers.length, 4, '面板内滚动容器数量');
  assert.match(panelCss, /\.panel \{[^}]*overflow-y:\s*auto/, '缺少滚动容器 .panel');
  assert.match(panelCss, /\.project-picks \{[^}]*overflow-y:\s*auto/, '缺少滚动容器 .project-picks');
  assert.match(panelCss, /\.cp-scroll \{[^}]*overflow-y:\s*auto/, '缺少滚动容器 .cp-scroll');
  assert.match(panelCss, /\.cp-wt-body \{[^}]*overflow-y:\s*auto/, '缺少滚动容器 .cp-wt-body');
  // 去掉的冗余层：#project-results 不再自己滚（不再 max-height:190px / overflow-y:auto）。
  assert.doesNotMatch(panelCss, /#project-results \{[^}]*overflow-y:\s*auto/, '#project-results 不再是滚动容器');
  // .cp-wt-body 是 .cp-scroll 的兄弟（都在 #project-results 下），不是第三层嵌套。
  assert.doesNotMatch(panelCss, /\.cp-scroll[^{}]*\.cp-wt-body/, '工作树明细不得嵌套进泳道滚动区');
});

test('T-085 adds no infinite animation, backdrop-filter, will-change, raw colors or timers', () => {
  assert.equal((panelHtml.match(/\binfinite\b/g) || []).length, 0);
  assert.equal((panelCss.match(/\bbackdrop-filter\b/g) || []).length, 0);
  assert.equal((panelCss.match(/\bwill-change\b/g) || []).length, 0);
  // 不新增常驻定时器：仍是既有 30 秒轮询 + 既有的 2.5s 一次性 scroll watch。
  assert.equal((panelJs.match(/\bsetInterval\s*\(/g) || []).length, 1, '只有一个 30 秒轮询');
  assert.equal((panelJs.match(/\bsetTimeout\s*\(/g) || []).length, 1, '只有一个一次性 scroll watch');
  // 新增的 .panel-foot / .cp-deliverable-open / .cp-evidence / .cp-outcome 规则不带裸色值。
  for (const rule of (panelCss.match(/\.(?:panel-foot|cp-deliverable-open|cp-evidence|cp-outcome)[^{]*\{[^}]*\}/g) || [])) {
    assert.doesNotMatch(rule, /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(/, '新增规则不得带裸色值：' + rule);
  }
});

/* ================================================================== *
 * T-115 拉开宽度时窗口落位：y 也要夹进工作区（只追加）
 * ================================================================== */
const panelGrowPlace = (() => {
  const src = (mainSource.match(/function panelGrowPlace\([\s\S]*?\n\}/) || [''])[0];
  assert.ok(src, 'main.js 缺少 panelGrowPlace 纯函数');
  return vm.runInNewContext('(' + src + ')');
})();
const WA_1080 = { x: 0, y: 0, width: 1920, height: 1080 };

test('T-115 grow branch clamps y into the work area when the pet sits in the lower half', () => {
  const place = panelGrowPlace({ x: 1000, y: 600, width: 296, height: 400 }, 296, 720, WA_1080);
  assert.equal(place.y, WA_1080.height - 720, '窗口上沿应被压到 1080-720');
  assert.ok(place.y + 720 <= WA_1080.height, '窗口底边不得越出工作区');
  // 拉开分支必须走纯函数，正常分支仍用 panelPlace（不顺手改既有行为）。
  assert.match(mainSource, /\(\{ x, y \} = panelGrowPlace\(b, width, h, wa\)\)/, '拉开分支应使用 panelGrowPlace');
  assert.match(mainSource, /\(\{ x, y \} = panelPlace\(width, h\)\)/, '正常分支仍应使用 panelPlace');
});

test('T-115 grow branch keeps y when the pet is in the upper half', () => {
  const place = panelGrowPlace({ x: 1000, y: 100, width: 296, height: 400 }, 296, 720, WA_1080);
  assert.equal(place.y, 100, '上半部不需要无故上移');
});

test('T-115 grow branch still reclaims the right edge', () => {
  const place = panelGrowPlace({ x: 1700, y: 200, width: 296, height: 400 }, 560, 720, WA_1080);
  assert.equal(place.width, 560, '拉开宽度保留');
  assert.equal(place.x, WA_1080.width - 560, 'x 应贴右缘回收');
});

/* ================================================================== *
 * T-116 驾驶舱滚轮链到外层面板：内层到底后继续滚页面（只追加）
 * ================================================================== */
test('T-116 panel html has no overscroll-behavior: contain that would swallow the wheel', () => {
  // overscroll-behavior: contain 会把内层滚到底后的滚轮吃掉，外层面板不再跟着走。
  assert.doesNotMatch(panelCss, /overscroll-behavior\s*:\s*contain/, '面板内不得再截断滚轮链');
  assert.doesNotMatch(panelHtml, /overscroll-behavior\s*:\s*contain/, 'panel.html 里不应残留 overscroll-behavior: contain');
  // 另一类截断写法（scroll-chaining 关闭）同样不允许出现在嵌套滚动容器上。
  assert.doesNotMatch(panelCss, /overscroll-behavior-[xy]\s*:\s*contain/, '不得用分轴写法绕过');
});

test('T-116 .cp-scroll still scrolls itself with its capped height', () => {
  // 只去掉滚轮截断，内层滚动与高度上限都得保留。
  assert.match(panelCss, /\.cp-scroll \{[^}]*max-height:\s*min\(420px,\s*60vh\)/, '.cp-scroll 仍保留高度上限');
  assert.match(panelCss, /\.cp-scroll \{[^}]*overflow-y:\s*auto/, '.cp-scroll 仍是滚动容器');
  assert.match(panelCss, /\.cp-scroll \{[^}]*overflow-x:\s*hidden/, '.cp-scroll 横向仍不外溢');
});
