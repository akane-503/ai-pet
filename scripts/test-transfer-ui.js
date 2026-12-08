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
  sources: [
    { kind: 'codex', label: 'Codex', current: true },
    { kind: 'zcode', label: 'ZCode', current: false },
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

/* ------------------------------------------------------------------ *
 * E. T-089 A/B/C 的回归：状态分色、来源项目可见、每键重排收敛、交互收敛
 *    只追加：上面的夹具与断言原样保留，新探针都在各测试内部包装。
 *    mock DOM 拿不到计算样式与排版，「显示出来 / 颜色 / 滚动」退回「行为 + 源码契约」两条腿。
 * ------------------------------------------------------------------ */
// transfer.css 里所有规则的 [选择器, 声明体]；先剥掉注释，免得上一条规则的说明被当成选择器的一部分
const cssRules = () => [...transferCss.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^}]*)\}/g)].map((m) => [m[1].trim(), m[2]]);
const ruleBodies = (sel) => cssRules().filter(([s]) => s === sel).map(([, body]) => body);
// 声明体里某个属性的值：按「行首或分号之后」取，overflow 不会撞上 text-overflow
const decl = (body, prop) => {
  const m = body && body.match(new RegExp(`(?:^|;)${prop}:\\s*([^;]+)`));
  return m ? m[1].trim() : null;
};
// mock 里拿不到计算色：退回「状态类 → 规则 → 令牌」这条链，令牌值取自 tokens.css
const colorToken = (body) => {
  const value = decl(body, 'color'), m = value && value.match(/^var\((--[\w-]+)\)$/);
  assert.ok(m, `颜色必须走令牌，实际是 ${value}`);
  return { name: m[1], value: tokenValue(m[1]) };
};
// mock DOM 的可见性：自身与全部祖先都没被 hidden
const isShown = (el) => { for (let n = el; n && n instanceof El; n = n.parentNode) if (n.hidden) return false; return true; };
// 让 transfer:start 按队列应答（夹具默认返回 null），其余通道走夹具原样；返回已发起的启动调用
const answerStart = (h, replies) => {
  const original = h.win.pet.invoke;
  h.win.pet.invoke = async (channel, args) => {
    if (channel !== 'transfer:start') return original(channel, args);
    h.calls.push({ channel, args });
    return replies.shift();
  };
  return () => h.calls.filter((c) => c.channel === 'transfer:start');
};
// 布局探针：把 mock 元素上的布局属性换成带计数的访问器，返回操作日志
// 'r:menu.scrollHeight' = 读，'w:targetList.style.maxHeight' = 写
function probeLayout(h) {
  const log = [];
  const watch = (obj, name, props) => {
    for (const p of props) {
      let value = obj[p];
      Object.defineProperty(obj, p, {
        configurable: true,
        get() { log.push(`r:${name}.${p}`); return value; },
        set(x) { log.push(`w:${name}.${p}`); value = x; },
      });
    }
  };
  watch(h.el('.menu'), 'menu', ['scrollHeight']);
  for (const [sel, name] of [['#target-list', 'targetList'], ['#session-list', 'sessionList'], ['#modes', 'modes']]) {
    watch(h.el(sel), name, ['clientHeight', 'scrollHeight', 'scrollTop']);
    watch(h.el(sel).style, `${name}.style`, ['maxHeight']);
  }
  return log;
}

test('状态行按语义分色：进度 / 错误 / 成功的计算色互不相同，进度文案不是危险色', async () => {
  // 源码契约：三个状态类各走一个令牌；不带状态类的默认色同样不是危险色（原来写死 var(--color-danger)）
  const progress = colorToken(ruleBodies('#status.status-progress')[0]);
  const error = colorToken(ruleBodies('#status.status-error')[0]);
  const ok = colorToken(ruleBodies('#status.status-ok')[0]);
  assert.deepEqual([progress.name, error.name, ok.name], ['--color-text', '--color-danger', '--color-ok']);
  assert.equal(new Set([progress.value, error.value, ok.value]).size, 3, '三个状态的计算色互不相同');
  const danger = ['--color-danger', '--color-danger-strong'].map(tokenValue);
  assert.ok(!danger.includes(progress.value), `进度态不是危险色（${progress.name} = ${progress.value}）`);
  for (const body of ruleBodies('#status')) {
    const base = colorToken(body);
    assert.ok(!danger.includes(base.value), `不带状态类的默认色也不是危险色（${base.name}）`);
    assert.equal(base.value, progress.value, '默认色与进度色一致');
  }

  // 行为：三种文案各带哪个状态类
  const h = await harness();
  const status = h.el('#status');
  const kinds = () => ['progress', 'error', 'ok'].filter((k) => status.classList.contains(`status-${k}`));
  assert.strictEqual(h.doc.querySelector('[role="status"]'), status, 'role="status" 仍挂在 #status 上');
  assert.deepEqual(kinds(), [], '初始空态不带任何状态类');

  const replies = [], starts = answerStart(h, replies);
  const choose = () => h.el('#target-list').emit('click', { target: h.el('#target-list').querySelectorAll('button')[0] });
  choose();
  replies.push({ ok: false, error: '目标工具没有响应' });
  h.el('#start-direct').emit('click');
  assert.equal(status.textContent, '正在启动接手…');
  assert.deepEqual(kinds(), ['progress'], '「正在启动接手…」是进度态，不是错误态');
  assert.equal(starts().length, 1);
  await h.settle();
  assert.equal(status.textContent, '目标工具没有响应');
  assert.deepEqual(kinds(), ['error'], '启动失败的文案是错误态');

  h.el('#back').emit('click');
  assert.equal(status.textContent, '', '换页清空状态行');
  assert.deepEqual(kinds(), [], '清空后不留任何状态类');

  choose();
  replies.push({ ok: true });
  h.el('#start-direct').emit('click');
  assert.deepEqual(kinds(), ['progress'], '再次启动先回到进度态');
  await h.settle();
  assert.equal(status.textContent, '已启动接手，正在关闭菜单…');
  assert.deepEqual(kinds(), ['ok'], '启动成功是完成态');
  assert.equal(h.sent.filter((s) => s.channel === 'transfer:close').length, 1, '成功后请求关闭菜单');

  // 读取来源数据失败同样走错误态
  const failed = await harness({ data: () => { throw new Error('IPC 已断开'); } });
  assert.equal(failed.el('#status').textContent, '读取失败：IPC 已断开');
  assert.deepEqual(['progress', 'error', 'ok'].filter((k) => failed.el('#status').classList.contains(`status-${k}`)), ['error']);
});

test('来源项目可见：#source-project 显示在来源行里，长项目名单行省略、不撑宽窗口', async () => {
  // 源码契约：没有任何规则把 #source-project 藏起来；:empty 是唯一例外（没内容就不占这一行）
  const projectRules = cssRules().filter(([sel]) => /#source-project(?![\w-])/.test(sel));
  assert.ok(projectRules.length >= 2, '有 #source-project 的基础规则与 :empty 规则');
  for (const [sel, body] of projectRules) {
    if (sel.endsWith(':empty')) assert.equal(decl(body, 'display'), 'none', '没内容时不占行');
    else assert.notEqual(decl(body, 'display'), 'none', `${sel} 不得 display:none`);
  }
  // 放得下：flex 子项允许收缩，项目名单行、超出列宽裁成省略号
  const column = ruleBodies('.source>div').join(';');
  assert.equal(decl(column, 'min-width'), '0', 'flex 子项允许收缩到 0');
  assert.equal(decl(column, 'overflow'), 'hidden', '来源行列自身裁掉溢出');
  const project = ruleBodies('#source-project').join(';');
  assert.equal(decl(project, 'white-space'), 'nowrap', '项目名单行');
  assert.equal(decl(project, 'overflow'), 'hidden', '超出列宽就裁掉');
  assert.equal(decl(project, 'text-overflow'), 'ellipsis', '裁掉的部分显示省略号');
  // 窗口不横向溢出：页面不滚，外层菜单横向不可滚（overflow 简写或 overflow-x 都行，只要是不可滚）
  assert.equal(decl(ruleBodies('html,body')[0], 'overflow'), 'hidden');
  for (const body of ruleBodies('.menu')) {
    assert.ok(['hidden', 'clip'].includes(decl(body, 'overflow-x') ?? decl(body, 'overflow')), '.menu 不出横向滚动条');
  }

  // 行为：mock DOM 里自身与全部祖先都没被 hidden；内容跟着来源走
  const h = await harness();
  const el = h.el('#source-project');
  assert.strictEqual(el.closest('.source'), h.el('.source'), '放在来源行内');
  assert.ok(isShown(el), '来源行及各层祖先都没有 hidden');
  assert.equal(el.textContent, 'Codex', '没选会话时显示来源工具');
  h.el('#change-source').emit('click');
  await h.settle();
  h.el('#session-list').emit('click', { target: h.el('#session-list').querySelectorAll('button')[1] });
  await h.settle();
  assert.equal(el.textContent, 'D:/proj/beta', '选了会话就显示会话所属项目');
  assert.ok(isShown(el));
  assert.equal(h.el('.source').title, '会话二\nD:/proj/beta', 'hover 提示照旧');

  // 超长项目名：内容完整写入，靠上面的省略号收在列宽里
  const long = 'D:/' + '很长的目录名/'.repeat(40);
  const wide = await harness({ data: () => ({ ...baseData(), sourceLabel: long }) });
  assert.equal(wide.el('#source-project').textContent, long);
  assert.ok(isShown(wide.el('#source-project')));
});

test('根变量零冗余写入：同一份 payload 连续 render，第二次起零 setProperty；颜色变了只写变的那个', async () => {
  // 来源先报「加载中」再由轮询读完：第 2 次读到同样的颜色，第 3 次才有 --text 变了
  const COLORS = ['#203170', '#536ba9', '#9fb0d9'];
  let loads = 0;
  const h = await harness({ data: () => {
    loads++;
    return { ...baseData(), loading: loads < 3, colors: loads < 3 ? COLORS : ['#203170', '#111111', '#9fb0d9'] };
  } });
  const style = h.doc.documentElement.style;
  assert.deepEqual(style.props, { '--line': '#203170', '--text': '#536ba9', '--hint': '#9fb0d9' }, '首次渲染把三个来源颜色写到根上');
  const writes = [], original = style.setProperty.bind(style);
  style.setProperty = (k, v) => { writes.push([k, v]); original(k, v); };

  for (const q of ['c', 'cl', 'cla', 'clau', 'claud', 'claude', 'claude ', 'claude c', 'claude co', 'claude cod']) {
    h.el('#search').value = q; h.el('#search').emit('input');
  }
  h.flushFrames();
  assert.deepEqual(writes, [], '同一份 payload 连续 10 次按键触发的 render：零 setProperty');

  h.flushTimers(); await h.settle(); // 重新读来源，payload 与上一次相同
  assert.deepEqual(writes, [], '重新加载拿到同样的颜色：仍然零写入');

  h.flushTimers(); await h.settle(); // 这一次 --text 的颜色变了
  assert.deepEqual(writes, [['--text', '#111111']], '三个颜色里只有 --text 变了，就只写它');
  assert.deepEqual(style.props, { '--line': '#203170', '--text': '#111111', '--hint': '#9fb0d9' }, '根上的值已是新值');
});

test('强制布局收敛：连续输入 10 个字符，可见行数没变的按键不排帧不读布局，变了的按键只测一次', async () => {
  // 来源先报「加载中」，留一次续轮到最后用：续轮只把来源项目文案变长，其余影响高度的输入一个不变
  let loads = 0;
  const h = await harness({ data: () => (++loads === 1 ? { ...baseData(), loading: true } : { ...baseData(), sourceLabel: 'Codex · ' + 'x'.repeat(200) }) });
  h.flushFrames();
  const log = probeLayout(h);
  // 每次测量都以读菜单高度开场；测量读 = rAF 回调里的 scrollHeight / clientHeight
  // （render() 开头保存列表滚动位置的 scrollTop 读是既有行为，不在收敛目标里，不计入）
  const frames = () => log.filter((l) => l === 'r:menu.scrollHeight').length;
  const measureReads = () => log.filter((l) => /^r:.*\.(?:scrollHeight|clientHeight)$/.test(l)).length;
  const maxHeightWrites = () => log.filter((l) => /^w:.*\.style\.maxHeight$/.test(l)).length;
  const sizeSends = h.sizeSends().length;

  const list = h.el('#target-list');
  const shown = () => list.querySelectorAll('button').filter((b) => !b.hidden).length;
  let query = '', previous = shown();
  const framesByKey = [], changedByKey = [];
  for (const ch of 'claude cod') {
    query += ch;
    h.el('#search').value = query; h.el('#search').emit('input');
    assert.ok(h.frames.length <= 1, '一次按键至多排一帧');
    h.flushFrames();
    framesByKey.push(frames());
    changedByKey.push(shown() !== previous);
    previous = shown();
  }
  // 10 个字符里只有 1 个改变了可见行数；其余按键决定高度的输入一个没变，不该再量
  assert.equal(changedByKey.filter(Boolean).length, 1);
  const cumulative = changedByKey.map((_, i) => changedByKey.slice(0, i + 1).filter(Boolean).length);
  assert.deepEqual(framesByKey, cumulative, '可见行数没变的按键 0 帧测量，变了的按键恰好 1 帧');
  assert.equal(frames(), 1, '10 次按键总共只量了 1 次（改前每键 1 帧）');
  assert.equal(measureReads(), 3, '那一次测量读了 3 个布局属性：菜单高度、列表可视高度、列表内容高度（改前 30）');
  assert.equal(maxHeightWrites(), 0, '算出的 maxHeight 没变就不写');
  assert.equal(h.sizeSends().length, sizeSends, '过滤不改变高度：不发 transfer:size');

  // 每次测量都是「读完 → 再写」：写完 maxHeight 之后不再读（写后又读 = 第二次强制布局）
  const readAfterWrite = [];
  let phase = 'idle';
  for (const entry of log) {
    if (entry === 'r:menu.scrollHeight') { phase = 'read'; continue; }
    if (/^r:.*\.(?:scrollHeight|clientHeight)$/.test(entry)) { if (phase !== 'read') readAfterWrite.push(entry); }
    else if (/^w:.*\.style\.maxHeight$/.test(entry)) phase = 'written';
  }
  assert.deepEqual(readAfterWrite, [], '测量里没有「写完又读」');

  // 收敛没有把该测的也跳掉：窗口尺寸变了、「更多方式」开合，都强制重新测量
  h.menu.scrollHeight = 260;
  h.win.emit('resize'); h.flushFrames();
  assert.equal(frames(), 2, 'resize 事件强制测量');
  assert.equal(measureReads(), 6);
  assert.equal(h.sizeSends().length, sizeSends + 1, '高度真的变了 → 上报一次');
  h.el('#more').open = true; h.el('#more').emit('toggle'); h.flushFrames();
  assert.equal(frames(), 3, '「更多方式」展开强制测量');
  assert.equal(measureReads(), 9);
  assert.equal(h.sizeSends().length, sizeSends + 1, '高度没跟着变，所以不再上报');

  // 接手方式页同理：换页量一次，3 个读
  h.el('#target-list').emit('click', { target: list.querySelectorAll('button')[1] });
  h.flushFrames();
  assert.equal(measureReads(), 12);

  // 尺寸键不能漏掉看得见的内容：来源项目这一行是 A 节新显示出来的，它的文案变长也得重新量
  const sizeText = transferSource.match(/SIZE_TEXT=\[([^\]]*)\]/);
  assert.ok(sizeText, 'requestSize 有一份「决定高度的输入」文案清单');
  assert.ok(sizeText[1].includes("'#source-project'"), '清单里有 #source-project');
  assert.equal(h.el('#source-project').textContent.length, 5);
  const before = frames();
  h.flushTimers(); await h.settle(); h.flushFrames(); // 续轮读到的来源项目变长
  assert.ok(h.el('#source-project').textContent.length > 200);
  assert.equal(frames(), before + 1, '来源项目文案变长 → 重新量一次');
  assert.equal(measureReads(), 3 * frames(), '每一帧都是恰好 3 个读的一次测量');
});

test('#model-select 不重建：选项与当前值都没变时 innerHTML 写入为 0，变了才重建一次', async () => {
  // 来源先报「加载中」，留一次续轮：接手方式页里一次真实的 render 来源
  let loads = 0;
  const h = await harness({ data: () => ({ ...baseData(), loading: ++loads === 1 }) });
  const select = h.el('#model-select');
  const choose = (index) => h.el('#target-list').emit('click', { target: h.el('#target-list').querySelectorAll('button')[index] });
  assert.equal(select.innerHTMLWrites, 0, '没进接手方式页时不碰下拉');

  choose(1); // Codex：带启动模型
  assert.equal(select.innerHTMLWrites, 1, '首次建出选项');
  const built = select.innerHTML;
  assert.match(built, /value="gpt" selected/, '默认选中它当前在用的模型');

  // 同一页里再来几次 render：搜索框输入事件、来源轮询重新读完
  for (const q of ['q', 'qq', 'qqq']) { h.el('#search').value = q; h.el('#search').emit('input'); }
  assert.equal(select.innerHTMLWrites, 1, '选项与当前值都没变：零 innerHTML 写入');
  h.flushTimers(); await h.settle();
  assert.equal(select.innerHTMLWrites, 1, '轮询更新之后的 render 也不重建');
  assert.equal(select.innerHTML, built, '选项原样');

  // 当前值变了：下拉里换了启动模型 → 下一次 render 才重建，把新的选中项落进 option
  select.emit('change', { target: { value: 'o3' } });
  h.el('#search').emit('input');
  assert.equal(select.innerHTMLWrites, 2, '值变了 → 重建一次');
  assert.match(select.innerHTML, /value="o3" selected/);
  h.el('#search').emit('input');
  assert.equal(select.innerHTMLWrites, 2, '之后值不再变：又不重建了');

  // 选项变了：换到模型列表不同的目标 → 重建；回到默认值没变的同一页 → 不重建
  const k = await harness({ data: () => ({ ...baseData(), tools: [
    { index: 0, label: 'Pi', kindLabel: 'CLI', workspace: true, models: [{ id: 'p1', name: 'P1' }] },
    { index: 1, label: 'Codex', kindLabel: '桌面', workspace: true, models: [{ id: 'gpt', name: 'GPT' }, { id: 'o3', name: 'o3' }] },
  ] }) });
  const other = k.el('#model-select');
  const pick = (index) => k.el('#target-list').emit('click', { target: k.el('#target-list').querySelectorAll('button')[index] });
  pick(1);
  assert.equal(other.innerHTMLWrites, 1);
  k.el('#back').emit('click'); pick(1);
  assert.equal(other.innerHTMLWrites, 1, '离开再回到同一页、默认选中项没变：不重建');
  k.el('#back').emit('click'); pick(0);
  assert.equal(other.innerHTMLWrites, 2, '换到模型列表不同的目标 → 重建');
  assert.match(other.innerHTML, /value="p1" selected/);
  k.el('#back').emit('click'); pick(1);
  assert.equal(other.innerHTMLWrites, 3, '换回来时选中项从 p1 变回 gpt：重建');
  assert.match(other.innerHTML, /value="gpt" selected/);
});

test('外层 .menu 可滚动：纵向允许滚动、不出横向滚动条，任一页面的滚动容器不超过两层', () => {
  assert.ok(ruleBodies('.menu').length >= 1, 'transfer.css 里有 .menu 规则');
  for (const body of ruleBodies('.menu')) {
    assert.ok(['auto', 'scroll'].includes(decl(body, 'overflow-y')), '.menu 纵向允许滚动（原来是 overflow:hidden，内容被裁掉且够不到）');
    assert.ok(['hidden', 'clip'].includes(decl(body, 'overflow-x')), '.menu 不出横向滚动条');
    assert.equal(decl(body, 'overflow'), null, '不用 overflow 简写，免得把纵向又改回不可滚');
  }
  assert.match(ruleBodies('.menu')[0], /max-height:\s*calc\(100vh - 12px\)/, '高度仍封顶在视口内，超出才滚');

  // 原则 7「每页最多两层滚动容器」：可滚动的只有外层 .menu 和三个内层；
  // 三个内层各在一页里、互斥显示 ⇒ 任一页面同时可见的滚动容器 = .menu + 至多一个内层
  const scrollable = (body) => ['auto', 'scroll'].includes(decl(body, 'overflow')) || ['auto', 'scroll'].includes(decl(body, 'overflow-x')) || ['auto', 'scroll'].includes(decl(body, 'overflow-y'));
  assert.deepEqual(cssRules().filter(([, body]) => scrollable(body)).map(([sel]) => sel), ['.menu', '.choices', '#modes']);
  const root = new El('#root', {});
  parseInto(root, transferHtml);
  const sectionOf = (node) => { let n = node; while (n && n.tagName !== 'section') n = n.parentNode; return n; };
  assert.deepEqual(['#target-list', '#session-list', '#modes'].map((sel) => sectionOf(root.querySelector(sel)).attrs.id), ['targets', 'sessions', 'modes']);
  assert.equal(root.querySelector('#modes').querySelector('.choices'), null, '接手方式页里没有第二个内层列表');
});

test('「更多方式」保持展开：同一页里的动作之后 #more.open 仍为 true，换了页面才收起', async () => {
  const h = await harness();
  const more = h.el('#more');
  const choose = () => h.el('#target-list').emit('click', { target: h.el('#target-list').querySelectorAll('button')[0] });
  const openMore = () => { more.open = true; more.emit('toggle'); };

  choose();
  assert.equal(more.open, false);
  openMore();
  h.el('#start-summary').emit('click'); // 进入确认态，会 render
  assert.equal(more.open, true, '同一页里进入确认态不收起');
  h.el('#search').emit('input'); // 同一页里再来一次 render
  assert.equal(more.open, true, '同一页里再次 render 不收起');
  h.el('#back').emit('click');
  assert.equal(more.open, false, '返回（换页）才收起');

  // 用户自己收起 = 放弃确认
  choose();
  openMore();
  h.el('#start-summary').emit('click');
  more.open = false; more.emit('toggle');
  assert.equal(h.el('#start-summary-label').textContent, 'DS 总结后接手', '收起「更多方式」即取消确认');
  assert.equal(h.calls.filter((c) => c.channel === 'transfer:start').length, 0, '取消确认不发 transfer:start');

  // 会话页里再点一次「更换」= 同一页内的动作（重新读来源会话），展开态保持
  h.el('#back').emit('click');
  h.el('#change-source').emit('click');
  await h.settle();
  openMore();
  h.el('#change-source').emit('click');
  assert.equal(more.open, true, '同一页内的动作保持展开态');
  await h.settle();
  h.el('#session-list').emit('click', { target: h.el('#session-list').querySelectorAll('button')[0] });
  assert.equal(more.open, false, '选了会话回到首页（换页）才收起');
  await h.settle();
});

test('#start-summary 要二次确认：第一次点击只进入确认并说清发什么到哪里，第二次才 transfer:start', async () => {
  const h = await harness();
  const replies = [], starts = answerStart(h, replies);
  const choose = () => h.el('#target-list').emit('click', { target: h.el('#target-list').querySelectorAll('button')[0] });
  const more = h.el('#more');
  const openMore = () => { more.open = true; more.emit('toggle'); };
  const summary = h.el('#start-summary'), label = h.el('#start-summary-label'), hint = h.el('#start-summary-hint');
  const idleLabel = label.textContent;
  assert.equal(idleLabel, 'DS 总结后接手');
  assert.match(h.el('#start-summary-hint').textContent, /会发送会话材料/, '未确认时的副标题照旧提示会用 API');
  const refuse = () => replies.push({ ok: false, error: '测试桩：不真的启动' });

  choose();
  openMore();

  // 直接接手：点一次就启动，不需要确认
  refuse();
  h.el('#start-direct').emit('click');
  assert.equal(starts().length, 1);
  assert.equal(starts()[0].args.mode, 'direct');
  await h.settle();

  // DS 总结：第一次点击只进入确认，不发 transfer:start
  summary.emit('click');
  assert.equal(starts().length, 1, '第一次点击不发 transfer:start');
  assert.notEqual(label.textContent, idleLabel, '按钮变成确认态');
  assert.match(label.textContent, /确认/);
  assert.match(label.textContent, /会话材料/, '写清会发送什么');
  assert.match(label.textContent, /DeepSeek API/, '写清发到哪里');
  assert.match(hint.textContent, /确认/);
  assert.match(hint.textContent, /取消/, '写清怎么取消');

  // 第二次点击才真的启动
  refuse();
  summary.emit('click');
  assert.equal(starts().length, 2);
  assert.deepEqual(starts()[1].args, { target: 0, mode: 'summary', session: null, model: '' });
  assert.equal(label.textContent, idleLabel, '启动后按钮文案复原');
  await h.settle();

  // 取消一：确认态下返回
  summary.emit('click');
  assert.notEqual(label.textContent, idleLabel);
  h.el('#back').emit('click');
  assert.equal(label.textContent, idleLabel, '返回即取消确认');
  assert.equal(starts().length, 2);

  // 取消二：确认态下收起「更多方式」
  choose(); openMore();
  summary.emit('click');
  more.open = false; more.emit('toggle');
  assert.equal(label.textContent, idleLabel, '收起「更多方式」即取消确认');
  assert.equal(starts().length, 2);

  // 确认态下点「直接接手」：按直接方式启动（它本来不需要确认），不会误发 summary
  openMore();
  summary.emit('click');
  refuse();
  h.el('#start-direct').emit('click');
  assert.equal(starts().length, 3);
  assert.equal(starts()[2].args.mode, 'direct');
  assert.equal(label.textContent, idleLabel);
  await h.settle();

  // 接手已有交接文件：点一次就启动，不需要确认
  refuse();
  h.el('#start-file').emit('click');
  assert.equal(starts().length, 4);
  assert.equal(starts()[3].args.mode, 'file');
  assert.equal(starts().filter((s) => s.args.mode === 'summary').length, 1, '整个过程只有确认后的那一次 summary');
  await h.settle();
});

test('polls 按轮重置：第二轮加载能续轮的次数与第一轮相同', async () => {
  // 一轮 = 1 次读取 + 最多 60 次续轮。来源会话一直读不完时，数到预算用尽为止
  const drain = async (h) => {
    let retries = 0;
    while (h.timers.length && retries < 200) { h.flushTimers(); await h.settle(); retries++; }
    return retries;
  };
  const dataCalls = (h) => h.calls.filter((c) => c.channel === 'transfer:data').length;

  const h = await harness({ data: () => ({ ...baseData(), loading: true }) });
  assert.equal(await drain(h), 60, '第一轮：续轮 60 次后停');
  assert.equal(dataCalls(h), 61);
  assert.equal(h.timers.length, 0, '预算用尽不再排定时器');

  h.el('#change-source').emit('click'); // 「更换」= 重新读来源会话，第二轮
  await h.settle();
  assert.equal(await drain(h), 60, '第二轮拿回完整的 60 次（原来计数从不归零，第二轮一次都续不了）');
  assert.equal(dataCalls(h), 122, '两轮读取次数相同');
  assert.equal(h.timers.length, 0);

  // 第一轮提前读完（只花掉几次预算）再开第二轮：同样是完整的 60 次
  let round = 1, pending = 3;
  const k = await harness({ data: () => ({ ...baseData(), loading: round === 1 ? pending-- > 0 : true }) });
  await drain(k);
  assert.equal(dataCalls(k), 4, '第一轮：1 次读取 + 3 次续轮后读完');
  round = 2;
  k.el('#change-source').emit('click');
  await k.settle();
  assert.equal(await drain(k), 60, '第二轮不因第一轮用掉的次数而缩水');
});

test('两个离开按钮可区分：#back 与 #close 的可访问名称不同，各自写清后果，字号走令牌', async () => {
  // 可访问名称取 aria-label（两个按钮的可见文本只有 ‹ 和 ×）；title 是 hover 提示，与之一致
  const h = await harness();
  const back = h.el('#back'), close = h.el('#close');
  const name = (el) => el.attrs['aria-label'] || el.attrs.title || el.textContent;
  assert.ok(back.attrs['aria-label'] && close.attrs['aria-label'], '两个按钮都有 aria-label');
  assert.notEqual(name(back), name(close), '可访问名称不同');
  assert.match(name(back), /返回/, '#back 说自己是返回');
  assert.match(name(back), /保留/, '#back 说清已选会话保留');
  assert.match(name(close), /关闭/, '#close 说自己是关闭');
  assert.match(name(close), /丢弃/, '#close 说清丢弃当前选择');
  assert.equal(back.title, name(back), '#back 的 hover 提示与可访问名称一致');
  assert.equal(close.title, name(close), '#close 的 hover 提示与可访问名称一致');

  // 文案说的后果与实际行为对得上
  assert.equal(back.hidden, true, '首页没有可回退的层，不显示返回');
  h.el('#change-source').emit('click');
  await h.settle();
  h.el('#session-list').emit('click', { target: h.el('#session-list').querySelectorAll('button')[0] });
  await h.settle();
  h.el('#target-list').emit('click', { target: h.el('#target-list').querySelectorAll('button')[1] });
  assert.equal(back.hidden, false, '不在首页时才有返回');
  const closes = () => h.sent.filter((s) => s.channel === 'transfer:close').length;
  back.emit('click');
  assert.equal(h.el('#heading').textContent, '转接工具', '#back 只回退一层');
  assert.equal(h.el('#source-name').textContent, '会话一', '已选会话保留');
  assert.equal(closes(), 0, '#back 不关窗');
  close.emit('click');
  assert.equal(closes(), 1, '#close 关掉窗口');

  // 键盘退出路径与两个按钮同一语义：首页 Esc = 关闭，其余页面 Esc = 返回
  const k = await harness();
  const kCloses = () => k.sent.filter((s) => s.channel === 'transfer:close').length;
  k.win.emit('keydown', { key: 'Escape' });
  assert.equal(kCloses(), 1, '首页 Esc = 关闭');
  k.el('#target-list').emit('click', { target: k.el('#target-list').querySelectorAll('button')[0] });
  k.win.emit('keydown', { key: 'Escape' });
  assert.equal(k.el('#heading').textContent, '转接工具', '非首页 Esc = 返回');
  assert.equal(kCloses(), 1, '返回不关窗');

  // 字号走令牌，且不超过令牌里最大的一档（原来写死 19px）
  const fontToken = decl(ruleBodies('#back,#close')[0], 'font-size');
  assert.match(fontToken, /^var\(--font-size-[\w]+\)$/);
  const sizes = [...tokensCss.matchAll(/--font-size-[\w]+:\s*([\d.]+)px/g)].map((m) => parseFloat(m[1]));
  assert.ok(sizes.length >= 2, 'tokens.css 里有多档字号');
  assert.ok(parseFloat(tokenValue(fontToken.slice(4, -1))) <= Math.max(...sizes), '不超过令牌上限');
});

test('零回退：A/B/C 之后没有裸色值与动效，交互走完不留常驻定时器与堆积的 rAF，可点的东西都是 button', async () => {
  // 行为：完整走一遍（打字、换页、开合「更多方式」、确认与取消）之后的残留
  const h = await harness();
  const search = h.el('#search');
  for (const q of ['c', 'cl', 'cla', 'clau', 'claud', 'claude', 'claude ', 'claude c', 'claude co', 'claude cod']) { search.value = q; search.emit('input'); }
  h.flushFrames();
  const more = h.el('#more');
  h.el('#target-list').emit('click', { target: h.el('#target-list').querySelectorAll('button')[0] });
  more.open = true; more.emit('toggle');
  h.el('#start-summary').emit('click');
  more.open = false; more.emit('toggle');
  h.el('#back').emit('click');
  h.el('#change-source').emit('click');
  await h.settle();
  h.el('#session-list').emit('click', { target: h.el('#session-list').querySelectorAll('button')[0] });
  await h.settle();
  h.flushFrames();
  assert.equal(h.timers.length, 0, '非加载态没有常驻定时器');
  assert.equal(h.frames.length, 0, 'rAF 回调跑完即弃');
  assert.equal(h.calls.filter((c) => c.channel === 'transfer:start').length, 0, '确认被取消：没有误发 transfer:start');
  assert.deepEqual(Object.keys(h.doc.documentElement.style.props).sort(), ['--hint', '--line', '--text'], '根上只写来源颜色那三个变量');

  // 样式：transfer.css 仍然没有任何过渡与动画；transfer.html 没有内联样式 / 内联事件 / <style> 绕过守卫
  assert.equal((transferCss.match(/\b(?:transition|animation)\s*:/g) || []).length, 0, '没有任何 transition / animation 声明');
  assert.equal((transferHtml.match(/\sstyle\s*=/g) || []).length, 0, '没有内联 style');
  assert.equal((transferHtml.match(/\son[a-z]+\s*=/g) || []).length, 0, '没有内联事件脚本');
  assert.equal((transferHtml.match(/<style\b/g) || []).length, 0, '没有 <style> 块');
  // 原则 6：可点的东西必须是 button —— 没有把 div / span / p / a 做成假按钮
  assert.equal((transferHtml.match(/<(?:div|span|p|li|a)\b[^>]*\b(?:onclick|role="button"|tabindex="0")/g) || []).length, 0);
  // 脚本：计时来源只有 requestSize 的那一个 rAF 与来源会话轮询的那一个 setTimeout
  assert.equal((transferSource.match(/\brequestAnimationFrame\s*\(/g) || []).length, 1, '只有一处 rAF');
  assert.equal((transferSource.match(/\bsetTimeout\s*\(/g) || []).length, 1, '只有一处 setTimeout');
  assert.equal((transferSource.match(/\bsetInterval\s*\(/g) || []).length, 0, '没有 setInterval');
  assert.equal((transferSource.match(/\brequestIdleCallback\s*\(/g) || []).length, 0, '没有 requestIdleCallback');
  assert.equal((transferSource.match(/new\s+(?:Worker|EventSource|WebSocket)\b/g) || []).length, 0, '没有新增后台线程或长连接');
});

/* ------------------------------------------------------------------ *
 * F. T-134 来源可手选：来源页渲染、切换后会话列表重建、
 *    主进程 allowedSessions 重算与无前台来源时的默认回退（只追加）
 * ------------------------------------------------------------------ */
const MAIN_SOURCE = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
// 让 transfer:source 按队列应答（夹具默认返回 null），其余通道走夹具原样；返回已发起的切换调用
const answerSource = (h, replies) => {
  const original = h.win.pet.invoke;
  h.win.pet.invoke = async (channel, args) => {
    if (channel !== 'transfer:source') return original(channel, args);
    h.calls.push({ channel, args });
    return replies.shift();
  };
  return () => h.calls.filter((c) => c.channel === 'transfer:source');
};

test('T-134 来源页渲染：点「更换」进入来源列表，当前来源标 selected，每个来源都是 button', async () => {
  const h = await harness();
  assert.equal(h.el('#sources').hidden, true, '初始在首页，来源页隐藏');
  h.el('#change-source').emit('click');
  await h.settle();
  assert.equal(h.el('#sources').hidden, false, '点「更换」进入来源页');
  assert.equal(h.el('#targets').hidden, true, '首页收起');
  assert.equal(h.el('#heading').textContent, '选择来源工具', '来源页标题');
  const buttons = h.el('#source-list').querySelectorAll('button');
  assert.equal(buttons.length, 2, '来源列表渲染出两个可读来源');
  for (const b of buttons) assert.equal(b.tagName.toLowerCase(), 'button', '每个来源都是 button');
  assert.equal(buttons[0].classList.contains('selected'), true, '当前来源有选中态');
  assert.equal(buttons[1].classList.contains('selected'), false);
  assert.ok(isShown(h.el('#source-list')), '来源列表自身及各层祖先都没有 hidden');
  // 返回键回首页：不关窗，来源页收起
  h.el('#back').emit('click');
  await h.settle();
  assert.equal(h.el('#sources').hidden, true, '来源页返回后收起');
  assert.equal(h.el('#targets').hidden, false, '回到首页');
});

test('T-134 切换来源：transfer:source 入参 {kind}，用返回 payload 重画，来源行与会话列表同步更新', async () => {
  const replies = [];
  const h = await harness();
  const sources = answerSource(h, replies);
  h.el('#change-source').emit('click');
  await h.settle();
  const srcButtons = h.el('#source-list').querySelectorAll('button');
  const beforeSessions = h.el('#session-list').querySelectorAll('button');
  assert.equal(beforeSessions.length, 2, '切换前会话列表还是旧来源的');

  replies.push({
    ...baseData(),
    sourceLabel: 'ZCode',
    sources: [
      { kind: 'codex', label: 'Codex', current: false },
      { kind: 'zcode', label: 'ZCode', current: true },
    ],
    sessions: [{ file: 'z1', name: 'ZCode 会话', project: 'D:/proj/z', fresh: '刚刚' }],
  });
  h.el('#source-list').emit('click', { target: srcButtons[1] });
  await h.settle();
  h.flushFrames();

  assert.equal(sources().length, 1, '发起一次 transfer:source');
  assert.deepEqual(sources()[0].args, { kind: 'zcode' }, '入参是 {kind}');
  assert.equal(h.el('#sources').hidden, true, '切换后离开来源页');
  assert.equal(h.el('#sessions').hidden, false, '切换后进入该来源的会话列表');
  assert.equal(h.el('#targets').hidden, true, '还没回首页，等挑定会话');
  assert.equal(h.el('#heading').textContent, '选择来源会话', '进入会话选择页');
  assert.equal(h.el('#source-project').textContent, 'ZCode', '来源行更新为新工具');
  const afterSessions = h.el('#session-list').querySelectorAll('button');
  assert.equal(afterSessions.length, 1, '会话列表重建为新来源的会话');
  assert.notStrictEqual(afterSessions[0], beforeSessions[0], '会话列表确实重建（节点替换）');
  assert.ok(afterSessions[0].textContent.includes('ZCode 会话'), '新来源会话名出现');
  // 换来源后确认态清空（summaryArmed=false），来源相关的临时态跟着新来源重算
  assert.equal(h.el('#start-summary-label').textContent, 'DS 总结后接手', 'summary 确认态已复位');
  // 能从列表里挑任意旧会话：选中后回到首页，来源行显示这条会话
  h.el('#session-list').emit('click', { target: afterSessions[0] });
  await h.settle();
  assert.equal(h.el('#sessions').hidden, true, '挑定会话后离开会话页');
  assert.equal(h.el('#targets').hidden, false, '挑定会话后回到首页');
  assert.equal(h.el('#source-name').textContent, 'ZCode 会话', '来源行显示挑中的旧会话');
});

test('T-134 切换来源失败：主进程拒绝时给错误态，视图留在来源页不静默', async () => {
  const replies = [];
  const h = await harness();
  const sources = answerSource(h, replies);
  h.el('#change-source').emit('click');
  await h.settle();
  const srcButtons = h.el('#source-list').querySelectorAll('button');
  replies.push({ ok: false, error: '该来源读不到本机会话记录' });
  h.el('#source-list').emit('click', { target: srcButtons[1] });
  await h.settle();
  assert.equal(sources().length, 1, '发起了 transfer:source');
  assert.equal(h.el('#status').textContent, '切换来源失败：该来源读不到本机会话记录', '错误态给出原因');
  assert.deepEqual(['progress', 'error', 'ok'].filter((k) => h.el('#status').classList.contains(`status-${k}`)), ['error']);
});

test('T-134 主进程：transferPayload 只定义一次，transfer:source 清空 allowedSessions 并复用同一份 payload', () => {
  assert.equal((MAIN_SOURCE.match(/function transferPayload\(/g) || []).length, 1, 'transferPayload 只定义一次');
  assert.match(MAIN_SOURCE, /transfer:data[^{]*\{[\s\S]*?return payload;/, 'transfer:data 返回 transferPayload 的 payload');
  assert.match(MAIN_SOURCE, /transfer:source[^{]*\{[\s\S]*?return transferPayload\(dialog\);/, 'transfer:source 也返回 transferPayload，不复制逻辑');
  assert.match(MAIN_SOURCE, /dialog\.allowedSessions\.clear\(\);/, '切换来源先清空 allowedSessions（旧来源会话立刻失效）');
  assert.match(MAIN_SOURCE, /sessionCache=null;sessionPending='';/, '切换来源重置会话缓存与扫描挂起态');
  assert.match(MAIN_SOURCE, /log\('transfer source switch',kind\)/, '切换来源写一行排查日志');
  // payload 带 sources：来自 readableSources，当前来源标 current
  assert.match(MAIN_SOURCE, /sources:readableSources\(\)\.map/, 'payload 带 sources');
  assert.match(MAIN_SOURCE, /current:s\.kind===sourceKey/, '当前来源标 current');
  // readableSources 白名单：tool-registry 带 transcript、KINDS 里存在、目录存在，才列为可读来源
  assert.match(MAIN_SOURCE, /definitions\(config\.data\)/, '来源清单来自 tool-registry definitions');
  assert.match(MAIN_SOURCE, /!t\.transcript/, '只保留带 transcript 的条目');
  assert.match(MAIN_SOURCE, /handoffApi\.KINDS\[t\.id\]/, 'kind 必须在 KINDS 白名单内');
  assert.match(MAIN_SOURCE, /fs\.existsSync\(d\)/, '记录目录存在才保留（existsSync 级别，不读会话文件）');
});

test('T-134 主进程：无前台来源时 openTransferPicker 回退到最近有会话的可读工具', () => {
  assert.match(MAIN_SOURCE, /function defaultHandoffSource\(/, '有默认来源回退函数');
  const picker = MAIN_SOURCE.slice(MAIN_SOURCE.indexOf('function openTransferPicker('), MAIN_SOURCE.indexOf('function openHandoffPicker('));
  assert.match(picker, /!sourceReadable\(resolved\)/, '来源为空或不可读才回退');
  assert.match(picker, /defaultHandoffSource\(\)/, '回退到默认可读来源');
  assert.match(MAIN_SOURCE, /function sourceReadable\(/, '来源可读性判断独立成函数');
  const fallback = MAIN_SOURCE.slice(MAIN_SOURCE.indexOf('function defaultHandoffSource('), MAIN_SOURCE.indexOf('function openTransferPicker('));
  assert.match(fallback, /st\.mtimeMs > at/, '按记录目录 mtime 挑最近来源（轻量 stat）');
  assert.doesNotMatch(fallback, /recentSessions|jsonlFiles|readSession/, '回退只 stat 目录，不扫会话文件');
});

/* ------------------------------------------------------------------ *
 * G. T-149 首页「选择会话」直达：pick 直接进 sessions、back 回 targets、
 *    选完会话回 targets；「使用自动识别的会话」仍回自动识别（只追加）
 * ------------------------------------------------------------------ */
const TransferFlow = require('../src/shared/transfer-flow');
const dataCalls = (h) => h.calls.filter((c) => c.channel === 'transfer:data').length;

test('T-149 TransferFlow.pick：进入 sessions、target=null、保留已选会话，back 仍回 targets', () => {
  const state = { ...TransferFlow.initial(), session: { file: 's1' }, target: 2 };
  const picked = TransferFlow.change(state, { type: 'pick' });
  assert.equal(picked.view, 'sessions', 'pick 直达会话列表');
  assert.equal(picked.target, null, 'pick 后没有目标工具');
  assert.equal(picked.session.file, 's1', '已选会话保留，进入列表时仍可见选中态');
  const back = TransferFlow.change(picked, { type: 'back' });
  assert.equal(back.view, 'targets', 'back 回首页');
  assert.equal(back.target, null, 'back 后 target 仍为 null');
});

test('T-149 首页「选择会话」：直接进入当前来源的会话列表并重新拉取，不经过来源页', async () => {
  const h = await harness();
  const pick = h.el('#pick-session');
  assert.ok(pick, '首页来源区有「选择会话」按钮');
  assert.equal(pick.textContent, '选择会话', '按钮文案');
  assert.strictEqual(pick.closest('.source'), h.el('.source'), '按钮在来源区');
  assert.strictEqual(pick.parentNode, h.el('#change-source').parentNode, '与「更换」并排');
  assert.equal(pick.hidden, false, '首页可见');
  // 显眼：实心主色 + 可点高度与「更换」同级
  const rule = ruleBodies('#pick-session')[0];
  assert.ok(rule, 'transfer.css 有 #pick-session 规则');
  assert.equal(decl(rule, 'background'), 'var(--line)', '实心主色，比「更换」更显眼');
  assert.ok(parseFloat(decl(rule, 'min-height')) >= 24, '可点高度 ≥ 24px');
  assert.match(decl(rule, 'font-size'), /^var\(--font-size-[\w]+\)$/, '字号走令牌');

  const before = dataCalls(h);
  pick.emit('click');
  await h.settle();

  assert.equal(h.el('#sessions').hidden, false, '直接进入 sessions 视图');
  assert.equal(h.el('#targets').hidden, true, '首页收起');
  assert.equal(h.el('#sources').hidden, true, '没有经过来源页');
  assert.equal(h.el('#heading').textContent, '选择来源会话', '标题是选择来源会话');
  assert.equal(dataCalls(h), before + 1, '进入时按当前来源重新拉取会话列表');
  assert.equal(h.el('#session-list').querySelectorAll('button').length, 2, '当前来源的会话已渲染');
  assert.equal(h.el('#back').hidden, false, '会话页可返回');
  assert.equal(pick.hidden, true, '会话页不再重复显示直达按钮');
});

test('T-149 pick 直达沿用现有加载态与空态文案', async () => {
  let loads = 0;
  const loading = await harness({ data: () => ({ ...baseData(), sessions: [], loading: ++loads > 1 }) });
  loading.el('#pick-session').emit('click');
  await loading.settle();
  const loadingNote = loading.el('#session-list').querySelector('p');
  assert.equal(loadingNote.textContent, '正在读取来源会话…', '加载态沿用既有文案');
  assert.equal(loadingNote.hidden, false, '加载时显示这一行');

  const empty = await harness({ data: () => ({ ...baseData(), sessions: [] }) });
  empty.el('#pick-session').emit('click');
  await empty.settle();
  const emptyNote = empty.el('#session-list').querySelector('p');
  assert.equal(emptyNote.textContent, '没有读到会话。可返回使用自动识别，或重新打开此窗口检查。', '空态沿用既有文案');
  assert.equal(emptyNote.hidden, false, '没有会话时显示空态');
});

test('T-149 pick 后 back 回首页且不关窗，首页按钮与目标列表恢复', async () => {
  const h = await harness();
  h.el('#pick-session').emit('click');
  await h.settle();
  assert.equal(h.el('#back').hidden, false, '会话页有返回');

  h.el('#back').emit('click');
  assert.equal(h.el('#back').hidden, true, '回到首页后不再显示返回');
  assert.equal(h.el('#sessions').hidden, true, '会话页收起');
  assert.equal(h.el('#targets').hidden, false, '目标工具列表回来');
  assert.equal(h.el('#heading').textContent, '转接工具', '标题回到首页');
  assert.equal(h.sent.filter((s) => s.channel === 'transfer:close').length, 0, '返回不关窗');
  assert.equal(h.el('#pick-session').hidden, false, '「选择会话」入口仍在');
  assert.equal(h.el('#target-list').querySelectorAll('button').length, 3, '三个目标工具原样');
});

test('T-149 pick 后选中会话回首页：来源行换成该会话，仍可再次直达会话页并回到自动识别', async () => {
  const h = await harness();
  h.el('#pick-session').emit('click');
  await h.settle();
  const sessions = h.el('#session-list').querySelectorAll('button');
  h.el('#session-list').emit('click', { target: sessions[1] });
  await h.settle();

  assert.equal(h.el('#sessions').hidden, true, '选完会话离开会话页');
  assert.equal(h.el('#targets').hidden, false, '选完会话回到首页');
  assert.equal(h.el('#source-name').textContent, '会话二', '来源行显示挑中的旧会话');
  assert.equal(h.el('#source-project').textContent, 'D:/proj/beta', '项目跟着会话走');
  assert.equal(h.el('#pick-session').hidden, false, '回首页后又能直接再挑');

  h.el('#pick-session').emit('click');
  await h.settle();
  const again = h.el('#session-list').querySelectorAll('button');
  assert.equal(again[1].classList.contains('selected'), true, '再次进入时会话仍保留选中态');

  h.el('#auto-source').emit('click');
  await h.settle();
  assert.equal(h.el('#sessions').hidden, true, '「使用自动识别的会话」离开会话页');
  assert.equal(h.el('#targets').hidden, false, '回到首页');
  assert.notEqual(h.el('#source-name').textContent, '会话二', '不再显示手选会话');
  assert.equal(h.el('#session-list').querySelectorAll('button')[1].classList.contains('selected'), false, '自动识别会清掉选中态');
});

test('当前来源不可读时可改选其他来源，随后直接选择该工具的会话', async () => {
  const h = await harness({ data: () => ({ ...baseData(), readable: false, tools: [] }) });
  assert.equal(h.el('#change-source').hidden, false);
  assert.equal(h.el('#change-source').disabled, false);
  assert.equal(h.el('#pick-session').hidden, true);
  h.el('#change-source').emit('click');
  const invoke = h.win.pet.invoke;
  h.win.pet.invoke = async (ch, arg) => ch === 'transfer:source'
    ? { ...baseData(), sourceLabel: 'ZCode', sources: [{ kind: 'zcode', label: 'ZCode', current: true }] }
    : invoke(ch, arg);
  const zcode = h.el('#source-list').querySelectorAll('button').find(b => b.dataset.source === 'zcode');
  h.el('#source-list').emit('click', { target: zcode });
  await h.settle();
  assert.equal(h.el('#sessions').hidden, false);
  assert.equal(h.el('#session-list').querySelectorAll('button').length, 2);
});

test('缺少可用摘要、交接文件和来源时隐藏对应操作', async () => {
  const h = await harness({ data: () => ({ ...baseData(), sources: [], readable: false, canSummarize: false, hasFile: false }) });
  for (const selector of ['#more', '#change-source', '#start-direct', '#pick-session']) assert.equal(h.el(selector).hidden, true);
});

test('直接接手展示本地会话和代码导航，显式文档仍在折叠入口', () => {
  assert.match(transferHtml, /id="start-direct"[^>]*>直接接手<span>读取本机会话，按需定位代码<\/span>/);
  assert.match(transferHtml, /<details id="more">.*<button id="start-file"/);
});
