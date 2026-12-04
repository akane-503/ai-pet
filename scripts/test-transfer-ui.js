'use strict';
// T-066 转接菜单：过滤不重建 DOM、尺寸上报去回环、点击目标与令牌。
// 纯 node：用 vm 载入 src/renderer/transfer.js，配一套够用的 mock DOM / window.pet，
// 做行为断言；只有 CSS 尺寸与令牌这类拿不到计算样式的地方才退回源码契约断言。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const RENDERER = path.join(__dirname, '..', 'src', 'renderer');
const read = (f) => fs.readFileSync(path.join(RENDERER, f), 'utf8');
const transferSource = read('transfer.js');
const transferCss = read('transfer.css');
const transferHtml = read('transfer.html');
const tokensCss = read('tokens.css');

/* ------------------------------------------------------------------ *
 * 最小 DOM：只需覆盖 transfer.js 真正用到的那几个接口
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
    this.open = Object.prototype.hasOwnProperty.call(attrs, 'open');
    this.value = attrs.value || '';
    this.disabled = Object.prototype.hasOwnProperty.call(attrs, 'disabled');
    this.title = attrs.title || '';
    this.scrollTop = 0;
    this.clientHeight = 0;
    this.scrollHeight = 0;
    this.innerHTMLWrites = 0; // 用来断言「没有整表重建」
    this.style = { maxHeight: '', props: {}, setProperty(k, v) { this.props[k] = v; } };
  }
  get dataset() {
    const out = {};
    for (const [k, v] of Object.entries(this.attrs)) {
      if (k.startsWith('data-')) out[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v;
    }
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
  set textContent(v) {
    this.childNodes = [];
    if (v !== '' && v !== null && v !== undefined) this.childNodes.push({ text: String(v) });
  }
  get innerHTML() { return this.childNodes.map((n) => (n instanceof El ? n.outerHTML : n.text)).join(''); }
  set innerHTML(html) {
    this.innerHTMLWrites++;
    this.childNodes = [];
    parseInto(this, String(html));
  }
  get outerHTML() {
    const attrs = Object.entries(this.attrs).map(([k, v]) => (v === '' ? ` ${k}` : ` ${k}="${v}"`)).join('');
    return `<${this.tagName}${attrs}>${this.innerHTML}</${this.tagName}>`;
  }
  appendChild(node) { node.parentNode = this; this.childNodes.push(node); return node; }
  querySelectorAll(sel) {
    const out = [];
    const visit = (node) => {
      for (const c of node.childNodes) {
        if (!(c instanceof El)) continue;
        if (matches(c, sel)) out.push(c);
        visit(c);
      }
    };
    visit(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  closest(sel) {
    let n = this;
    while (n) { if (matches(n, sel)) return n; n = n.parentNode; }
    return null;
  }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  emit(type, props = {}) {
    const ev = { type, target: this, preventDefault() {}, stopPropagation() {}, ...props };
    for (const fn of this.listeners[type] || []) fn(ev);
  }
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

/* ------------------------------------------------------------------ *
 * 夹具：真实 transfer.html + 真实 transfer.js，mock 掉 window.pet 与计时器
 * ------------------------------------------------------------------ */
const baseData = () => ({
  sourceLabel: 'Codex', autoName: '自动识别', readable: true, canSummarize: true, loading: false,
  hasFile: true, file: 'C:/handoff/latest.md', fileDir: 'handoff',
  colors: ['#203170', '#536ba9', '#9fb0d9'],
  tools: [
    { index: 0, label: 'Claude Code', kindLabel: 'CLI', workspace: true, models: [] },
    { index: 1, label: 'Codex', kindLabel: '桌面', workspace: true, models: [{ id: 'gpt', name: 'GPT' }, { id: 'o3', name: 'o3' }] },
    { index: 2, label: 'ZCode', kindLabel: 'IDE', workspace: false, models: [] },
  ],
  sessions: [
    { file: 's1', name: '会话一', project: 'D:/proj/alpha', fresh: '3 分钟前' },
    { file: 's2', name: '会话二', project: 'D:/proj/beta', fresh: '1 小时前' },
  ],
});

async function harness({ data = baseData, workspace = () => ({ project: 'D:/proj/alpha', name: 'alpha' }) } = {}) {
  const root = new El('#root', {});
  parseInto(root, transferHtml);
  const doc = {
    root,
    documentElement: root.querySelector('html'),
    body: root.querySelector('body'),
    activeElement: root.querySelector('body'),
    querySelector: (s) => root.querySelector(s),
    querySelectorAll: (s) => root.querySelectorAll(s),
    createElement: (tag) => new El(String(tag).toLowerCase(), {}),
  };
  for (const el of root.querySelectorAll('*')) el.ownerDocument = doc;
  El.currentDocument = doc;

  const sent = [], calls = [], frames = [], timers = [];
  let frameSeq = 0, dataCalls = 0;
  const win = {
    innerHeight: 800, innerWidth: 400, listeners: {},
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
    emit(type, props = {}) { const ev = { type, target: win, ...props }; for (const fn of this.listeners[type] || []) fn(ev); },
    TransferFlow: require('../src/shared/transfer-flow'),
    pet: {
      send(channel, payload) { sent.push({ channel, payload }); },
      async invoke(channel, args) {
        calls.push({ channel, args });
        if (channel === 'transfer:data') return data(++dataCalls);
        if (channel === 'transfer:workspace') return workspace(args);
        return null;
      },
    },
  };
  const sandbox = {
    window: win, document: doc, console,
    innerHeight: win.innerHeight, innerWidth: win.innerWidth,
    requestAnimationFrame: (fn) => { frames.push({ id: ++frameSeq, fn }); return frameSeq; },
    cancelAnimationFrame: (id) => { const i = frames.findIndex((f) => f.id === id); if (i >= 0) frames.splice(i, 1); },
    // 定时器只记账不真跑：既能断言「没有新增常驻定时器」，也能手动推进轮询
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: () => {},
  };
  vm.runInContext(transferSource, vm.createContext(sandbox), { filename: 'transfer.js' });

  // 布局度量：mock 里没有排版引擎，给出确定的数值
  const menu = doc.querySelector('.menu');
  menu.scrollHeight = 200;
  doc.querySelector('#target-list').clientHeight = 60;
  doc.querySelector('#target-list').scrollHeight = 120;
  doc.querySelector('#session-list').clientHeight = 60;
  doc.querySelector('#session-list').scrollHeight = 90;
  doc.querySelector('#modes').clientHeight = 100;
  doc.querySelector('#modes').scrollHeight = 140;

  const h = {
    doc, win, sent, calls, frames, timers, menu,
    el: (sel) => doc.querySelector(sel),
    sizeSends: () => sent.filter((s) => s.channel === 'transfer:size'),
    async settle(rounds = 6) { for (let i = 0; i < rounds; i++) await new Promise((r) => setImmediate(r)); },
    flushFrames(limit = 20) { let n = 0; while (frames.length && n++ < limit) frames.shift().fn(); },
    flushTimers() { const pending = timers.splice(0, timers.length); for (const t of pending) t.fn(); },
  };
  await h.settle();
  h.flushFrames();
  return h;
}

/* ------------------------------------------------------------------ *
 * A. 过滤不再重建 DOM
 * ------------------------------------------------------------------ */
test('连续输入多个字符只切 hidden：按钮节点身份不变，没有整表 innerHTML 重写', async () => {
  const h = await harness();
  const list = h.el('#target-list');
  const before = list.querySelectorAll('button');
  assert.equal(before.length, 3, '首次渲染建出三个工具按钮');
  assert.equal(list.innerHTMLWrites, 1, '首次渲染只写一次容器');

  const search = h.el('#search');
  // 注意：Codex / ZCode 也含 "code"，所以用 claude 做只命中一条的查询
  for (const q of ['c', 'cl', 'cla', 'clau']) { search.value = q; search.emit('input'); }

  const after = list.querySelectorAll('button');
  assert.equal(after.length, before.length, '节点数量不变');
  for (let i = 0; i < before.length; i++) assert.strictEqual(after[i], before[i], `第 ${i} 个按钮是同一个节点`);
  assert.equal(list.innerHTMLWrites, 1, '输入事件里没有再重写容器 innerHTML');
  assert.deepEqual(after.map((b) => b.hidden), [false, true, true], '只有匹配的 Claude Code 可见');
});

test('过滤后焦点、滚动位置与 hover 目标都不丢；无匹配时显示既有空态', async () => {
  const h = await harness();
  const list = h.el('#target-list');
  const buttons = list.querySelectorAll('button');
  buttons[2].focus();
  list.scrollTop = 42;

  const search = h.el('#search');
  for (const q of ['z', 'zc']) { search.value = q; search.emit('input'); }
  assert.strictEqual(h.doc.activeElement, buttons[2], '键盘焦点仍在原按钮上（节点没被换掉）');
  assert.equal(list.scrollTop, 42, '列表滚动位置不跳');
  assert.equal(buttons[2].hidden, false, '被聚焦的条目仍可见');

  search.value = 'zzz'; search.emit('input');
  const empty = list.querySelector('p');
  assert.ok(empty, '空态节点存在');
  assert.equal(empty.hidden, false, '无匹配时显示空态，不留白');
  assert.equal(empty.textContent, '没有匹配的工具。', '空态文案不变');
  assert.deepEqual(list.querySelectorAll('button').map((b) => b.hidden), [true, true, true]);
  assert.equal(list.innerHTMLWrites, 1, '空态切换同样不重建容器');
});

test('会话列表：选中态在既有按钮上切 class，回到列表页仍可见且不重建', async () => {
  const h = await harness();
  h.el('#change-source').emit('click');
  const sessionList = h.el('#session-list');
  const before = sessionList.querySelectorAll('button');
  assert.equal(before.length, 2);
  const writes = sessionList.innerHTMLWrites;

  sessionList.emit('click', { target: before[1] });
  await h.settle();
  h.el('#change-source').emit('click');

  const after = sessionList.querySelectorAll('button');
  assert.equal(after.length, 2);
  for (let i = 0; i < before.length; i++) assert.strictEqual(after[i], before[i], '选会话不重建列表');
  assert.equal(sessionList.innerHTMLWrites, writes, '选会话不重写容器');
  assert.equal(after[0].classList.contains('selected'), false);
  assert.equal(after[1].classList.contains('selected'), true, '已选条目仍带选中态');
  assert.equal(after[1].hidden, false, '已选条目仍可见');
});

test('数据集合真的变化（轮询拿到新工具）时才重建一次', async () => {
  const extra = { index: 3, label: 'Gemini CLI', kindLabel: 'CLI', workspace: true, models: [] };
  const h = await harness({
    data: (n) => (n === 1 ? { ...baseData(), loading: true } : { ...baseData(), tools: [...baseData().tools, extra] }),
  });
  const list = h.el('#target-list');
  const before = list.querySelectorAll('button');
  assert.equal(before.length, 3);
  assert.equal(list.innerHTMLWrites, 1);
  assert.equal(h.timers.length, 1, '只有来源会话轮询这一个既有定时器');

  h.flushTimers();
  await h.settle();
  h.flushFrames();

  const after = list.querySelectorAll('button');
  assert.equal(after.length, 4, '新工具出现');
  assert.notStrictEqual(after[0], before[0], '数据集变化时确实重建');
  assert.equal(list.innerHTMLWrites, 2, '重建只发生一次');

  h.el('#search').value = 'gem'; h.el('#search').emit('input');
  assert.equal(list.innerHTMLWrites, 2, '重建之后继续过滤仍然不重写');
  assert.deepEqual(list.querySelectorAll('button').map((b) => b.hidden), [true, true, true, false]);
});

/* ------------------------------------------------------------------ *
 * B. 尺寸上报去回环
 * ------------------------------------------------------------------ */
test('尺寸未变化不重复发 transfer:size，变化时只发一次（measure→resize→measure 回环断开）', async () => {
  const h = await harness();
  const first = h.sizeSends().length;
  assert.ok(first >= 1, '首次渲染上报一次尺寸');
  const requested = h.sizeSends()[first - 1].payload;
  assert.deepEqual(Object.keys(requested), ['height'], '载荷仍是 {height}，IPC 契约不变');

  // 主进程改窗口尺寸 → resize 事件回来 → 再量一次：高度相同就不再发
  for (let i = 0; i < 6; i++) { h.win.emit('resize'); h.flushFrames(); }
  assert.equal(h.sizeSends().length, first, '尺寸没变时一次都不重发');

  // 连续打字也不该产生尺寸风暴
  for (const q of ['c', 'co', 'cod']) { h.el('#search').value = q; h.el('#search').emit('input'); h.flushFrames(); }
  assert.equal(h.sizeSends().length, first, '过滤不触发新的尺寸上报');

  // 高度真的变了 → 只发一次
  h.menu.scrollHeight = 260;
  h.win.emit('resize'); h.flushFrames();
  assert.equal(h.sizeSends().length, first + 1, '尺寸变化时发一次');
  assert.ok(h.sizeSends()[first].payload.height > requested.height);
  h.win.emit('resize'); h.flushFrames();
  assert.equal(h.sizeSends().length, first + 1, '变化后同样的高度不再重发');

  // ±1px 取整抖动被吸收
  h.menu.scrollHeight = 260.4;
  h.win.emit('resize'); h.flushFrames();
  assert.equal(h.sizeSends().length, first + 1, '1px 以内的取整抖动不上报');
});

test('requestSize 不留常驻定时器：每次调用都先取消上一帧', async () => {
  const h = await harness();
  assert.equal(h.timers.length, 0, '非加载态没有任何定时器');
  for (let i = 0; i < 5; i++) { h.el('#search').value = `q${i}`; h.el('#search').emit('input'); }
  h.flushFrames();
  assert.equal(h.frames.length, 0, 'rAF 回调跑完即弃，不堆积');
  assert.equal(h.timers.length, 0, '没有新增常驻定时器');
});

/* ------------------------------------------------------------------ *
 * C / D. 点击目标、令牌与动效契约（mock DOM 拿不到计算样式，退回源码契约）
 * ------------------------------------------------------------------ */
const declarationBodies = (css) => css.match(/\{[^}]*\}/g) || [];
const tokenValue = (name) => {
  const m = tokensCss.match(new RegExp(`${name}\\s*:\\s*([^;]+);`));
  return m ? m[1].trim() : null;
};

test('#change-source 的可点击高度 ≥ 24px，且不改变视觉字号', () => {
  const rule = transferCss.match(/#change-source\{([^}]*)\}/);
  assert.ok(rule, 'transfer.css 里有 #change-source 规则');
  const decl = rule[1];
  const minHeight = decl.match(/min-height:\s*([\d.]+)px/);
  assert.ok(minHeight, '用 min-height 撑高可点区域');
  const fontSize = decl.match(/font-size:\s*var\((--[\w-]+)\)/);
  assert.ok(fontSize, '字号仍走令牌');
  const fontPx = parseFloat(tokenValue(fontSize[1]));
  const pad = decl.match(/padding:\s*([\d.]+)px\s+([\d.]+)px/);
  assert.ok(pad, '内边距保留');
  const natural = fontPx * 1.4 + 2 * parseFloat(pad[1]); // body line-height:1.4
  assert.ok(natural < 24, `自然高度 ${natural}px 本来不达标，所以必须显式 min-height`);
  const clickable = Math.max(parseFloat(minHeight[1]), natural);
  assert.ok(clickable >= 24, `可点击高度 ${clickable}px ≥ 24px`);
});

test('transfer.css 零裸色值：颜色一律走 tokens.css 变量', () => {
  const bad = [];
  for (const body of declarationBodies(transferCss)) {
    const hex = body.match(/#[0-9a-fA-F]{3,8}\b/g);
    if (hex) bad.push(`hex ${hex.join(',')}`);
    const fn = body.match(/\b(?:rgba?|hsla?)\s*\(/g);
    if (fn) bad.push(`fn ${fn.join(',')}`);
    const named = body.match(/(?:[:,\s])(white|black|red|blue|green|gray|grey|yellow|silver|orange|purple)\b/g);
    if (named) bad.push(`named ${named.map((s) => s.trim()).join(',')}`);
  }
  assert.deepEqual(bad, [], '声明体里没有 #fff / rgb() / rgba() / 具名颜色');
  // transparent 是透明置顶窗必须的透明底，不是色值；除此之外只剩变量
  const leftovers = transferCss.replace(/transparent/g, '').match(/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\s*\(/g);
  assert.deepEqual(leftovers, null, '除 transparent 外没有裸色值');
  assert.ok(transferCss.includes('var(--color-surface)'), '原来写死 #fff 的地方改走 --color-surface');
});

test('transfer.html 先链接 tokens.css 再链接自身样式', () => {
  const tokens = transferHtml.indexOf('href="tokens.css"');
  const own = transferHtml.indexOf('href="transfer.css"');
  assert.ok(tokens >= 0, '链接了 tokens.css');
  assert.ok(own > tokens, 'tokens.css 在 transfer.css 之前');
});

test('不新增 infinite 动画、backdrop-filter、will-change，也不新增常驻定时器', () => {
  assert.equal((transferCss.match(/infinite/g) || []).length, 0, '没有 infinite 动画');
  assert.equal((transferCss.match(/@keyframes/g) || []).length, 0, '没有新增关键帧');
  assert.equal((transferCss.match(/backdrop-filter/g) || []).length, 0, '透明置顶窗不加 backdrop-filter');
  assert.equal((transferCss.match(/will-change/g) || []).length, 0, '不加 will-change');
  assert.equal((transferCss.match(/animation\s*:/g) || []).length, 0, '没有任何持续动画');
  assert.equal((transferSource.match(/setInterval/g) || []).length, 0, '没有 setInterval');
  const timeouts = transferSource.match(/setTimeout\(/g) || [];
  assert.equal(timeouts.length, 1, '只有来源会话轮询那一个既有 setTimeout，没有新增');
  assert.ok(transferSource.includes('cancelAnimationFrame(resizeFrame)'), 'rAF 每次先取消上一帧');
  // 减动效行为仍在 tokens.css 的全局基座里，transfer.css 不覆盖它
  assert.ok(/prefers-reduced-motion:\s*reduce/.test(tokensCss), '保留 prefers-reduced-motion 关闭行为');
});
