'use strict';
/*
 * T-069 桌宠窗口行为回归（node:test，纯 node，不起 Electron）
 *
 * 用 vm 载入 src/renderer/pet.js 的真实代码块 + mock DOM 做行为断言：
 *   - 立绘档位解析（显示尺寸 / dpr / 尺寸变化后重新解析 / 自定义图片不被替换 / 档位失败回落原图）
 *   - 命中测试：新旧实现对 ≥200 个采样点结果逐像素一致，且 mousemove 不再触发同步布局
 *   - 呼吸：document.hidden / 非 idle / char-swap / 减动效时停止，任何时刻只有一个循环，写 transform 8fps
 *   - 单击延后 250ms、双击取消单击
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const renderer = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'pet.js'), 'utf8');
const portraitState = require('../src/shared/portrait-state');
const portraitTier = require('../src/shared/portrait-tier');
const breathModeModule = require('../src/shared/breath-mode');

function block(start, end) {
  const from = renderer.indexOf(start), to = renderer.indexOf(end);
  assert.ok(from >= 0 && to > from, 'block markers missing: ' + start + ' .. ' + end);
  return renderer.slice(from, to);
}

/* ------------------------------ 假时钟 ------------------------------ */
function fakeClock(startMs = 1_700_000_000_000) {
  let now = startMs, seq = 0;
  const timeouts = new Map(), intervals = new Map();
  return {
    get now() { return now; },
    advance(ms) { now += ms; },
    timeouts, intervals,
    Date: { now: () => now },
    setTimeout(fn, ms) { const id = ++seq; timeouts.set(id, { fn, ms: ms || 0, dueAt: now + (ms || 0) }); return id; },
    clearTimeout(id) { timeouts.delete(id); },
    setInterval(fn, ms) { const id = ++seq; intervals.set(id, { fn, ms: ms || 0 }); return id; },
    clearInterval(id) { intervals.delete(id); },
    // 跑掉所有已经到期的一次性定时器（按 dueAt 判定）
    runDue() {
      const due = [...timeouts.entries()].filter(([, t]) => t.dueAt <= now);
      for (const [id, t] of due) { if (!timeouts.has(id)) continue; timeouts.delete(id); t.fn(); }
    },
    // 一次性跑掉当前挂着的全部定时器（不推进时间）
    runAllOnce() {
      const entries = [...timeouts.entries()];
      for (const [id, t] of entries) { if (!timeouts.has(id)) continue; timeouts.delete(id); t.fn(); }
    },
    pendingTimeouts: () => timeouts.size,
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

/* --------------------------- 通用 DOM 零件 --------------------------- */
function classList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...names) => names.forEach((n) => set.add(n)),
    remove: (...names) => names.forEach((n) => set.delete(n)),
    toggle: (name, on) => { if (on === undefined) { if (set.has(name)) set.delete(name); else set.add(name); } else if (on) set.add(name); else set.delete(name); },
    contains: (name) => set.has(name),
    _set: set,
  };
}

/* ====================================================================== *
 * A. 立绘档位解析
 * ====================================================================== */
function characterContext({ rootWidth = 260, dpr = 1, images, customImages, portrait = null } = {}) {
  const clock = fakeClock();
  const updates = [];
  const root = { classList: classList(), offsetWidth: rootWidth, dataset: {} };
  const img = {
    naturalWidth: 0, naturalHeight: 0,
    set src(url) { updates.push(url); },
    get src() { return updates[updates.length - 1] || ''; },
    getAttribute: () => updates[updates.length - 1] || '',
    onload: null, onerror: null,
  };
  const ctx = vm.createContext({
    ...clock,
    window: {
      PetPortrait: portraitState,
      PortraitTier: portraitTier,
      devicePixelRatio: dpr,
    },
    document: {
      createElement: () => ({ width: 0, height: 0, getContext: () => ({ drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(4) }) }) }),
    },
    data: {
      character: 'zcode',
      characterImages: { zcode: 'D:/app/assets/characters/zcode.png', 'deepseek-classic': 'D:/app/assets/characters/deepseek-classic.png', ...images },
      config: { appearance: { customImages: customImages || {} } },
      portrait,
    },
    img, root,
    prevImg: { src: '', hidden: true, getAttribute() { return this.src; }, removeAttribute() { this.src = ''; } },
    character: null, imgSrc: null, portraitTimer: null, gifTimer: null,
    previewCharacter: '', previewHost: '',
    bubbleMode: null, alphaCtx: null, alphaBox: null, alphaCanvas: null,
    reportBox() {}, refreshHitGeometry() {},
    pages: [], pageIdx: 0,
    buildPages: () => [], renderPage() {}, armBubbleTimer() {},
  });
  vm.runInContext(block('  function activePortrait(', '  function applyColors('), ctx);
  return { ctx, clock, img, root, updates, draw: () => vm.runInContext('updatePortrait()', ctx) };
}

const lastFile = (updates) => updates.at(-1).split('/').at(-1);

test('portrait src is resolved to the tier that matches the displayed size and dpr', () => {
  // 260px 窗口 → 立绘实际显示长边 155px；dpr 1 → 256 档
  const small = characterContext({ rootWidth: 260, dpr: 1 });
  small.draw();
  assert.equal(lastFile(small.updates), 'zcode@256.webp');
  assert.ok(small.updates.at(-1).includes('assets/characters/tiers/'));

  // dpr 2 → 需要 310px → 512 档
  const hidpi = characterContext({ rootWidth: 260, dpr: 2 });
  hidpi.draw();
  assert.equal(lastFile(hidpi.updates), 'zcode@512.webp');

  // 小桌宠（--base 130）→ 显示 78px → 128 档
  const tiny = characterContext({ rootWidth: 130, dpr: 1 });
  tiny.draw();
  assert.equal(lastFile(tiny.updates), 'zcode@128.webp');

  // 大桌宠（--base 624）→ 显示 371px → 512 档
  const big = characterContext({ rootWidth: 624, dpr: 1 });
  big.draw();
  assert.equal(lastFile(big.updates), 'zcode@512.webp');
});

test('the tier is re-resolved when the pet size changes', () => {
  const ctx = characterContext({ rootWidth: 260, dpr: 1 });
  ctx.draw();
  assert.equal(lastFile(ctx.updates), 'zcode@256.webp');
  const before = ctx.updates.length;
  // 尺寸没变：重复解析不重新加载
  vm.runInContext('reapplyPortraitTier()', ctx.ctx);
  assert.equal(ctx.updates.length, before, 'same size must not reload the portrait');
  // 缩放变大 → 重新解析到更高档
  ctx.root.offsetWidth = 624;
  vm.runInContext('reapplyPortraitTier()', ctx.ctx);
  assert.equal(ctx.updates.length, before + 1);
  assert.equal(lastFile(ctx.updates), 'zcode@512.webp');
  // 缩放变小 → 回到低档
  ctx.root.offsetWidth = 130;
  vm.runInContext('reapplyPortraitTier()', ctx.ctx);
  assert.equal(lastFile(ctx.updates), 'zcode@128.webp');
});

test('a custom user image is never replaced by a tier artifact', () => {
  const ctx = characterContext({
    rootWidth: 260, dpr: 2,
    images: { zcode: 'C:/custom/my-zcode.png' },
    customImages: { zcode: 'C:/custom/my-zcode.png' },
  });
  ctx.draw();
  assert.equal(ctx.updates.at(-1), 'file:///C:/custom/my-zcode.png');
  assert.ok(!ctx.updates.at(-1).includes('tiers/'));
});

test('a tier that fails to decode falls back to the original file, then to the base portrait', () => {
  const ctx = characterContext({ rootWidth: 260, dpr: 1 });
  ctx.draw();
  assert.equal(lastFile(ctx.updates), 'zcode@256.webp');
  ctx.img.onerror();
  assert.equal(lastFile(ctx.updates), 'zcode.png', 'tier failure retries the original file first');
  ctx.img.onerror();
  assert.equal(lastFile(ctx.updates), 'deepseek-classic@256.webp', 'then the existing character fallback, itself tiered');
});

test('the cross-fade only stacks a second bitmap for tier artifacts', () => {
  const ctx = characterContext({ rootWidth: 260, dpr: 1 });
  const prevImg = { src: '', hidden: true, removeAttribute() { this.src = ''; } };
  ctx.ctx.prevImg = prevImg;
  ctx.draw(); // 第一次没有旧图可淡出
  assert.equal(prevImg.src, '');
  ctx.ctx.previewCharacter = 'deepseek';
  ctx.draw();
  assert.ok(prevImg.src.endsWith('zcode@256.webp'), 'outgoing tier image is stacked for the fade');
  assert.equal(prevImg.hidden, false);
  // 走原图兜底时不再解码第二张全尺寸位图
  const legacy = characterContext({ rootWidth: 260, dpr: 1, images: { zcode: 'C:/custom/mine.png' }, customImages: { zcode: 'C:/custom/mine.png' } });
  const legacyPrev = { src: '', hidden: true, removeAttribute() { this.src = ''; } };
  legacy.ctx.prevImg = legacyPrev;
  legacy.draw();
  legacy.ctx.previewCharacter = 'deepseek';
  legacy.draw();
  assert.equal(legacyPrev.src, '', 'no second full-size bitmap is decoded into #char-prev');
});

/* ====================================================================== *
 * B. 命中测试
 * ====================================================================== */
// 改动前的命中算法（逐字保留自 T-069 之前的 pet.js），作为逐像素对照的基准。
function legacyHitTest(point, g, alphaAt) {
  if (point.x < g.left || point.x >= g.right || point.y < g.top || point.y >= g.bottom) return false;
  if (!g.nw || !g.nh || !g.width || !g.height) return false;
  const s = Math.min((g.width / g.chub) / g.nw, g.height / g.nh);
  const dw = g.nw * s * g.chub, dh = g.nh * s;
  let px = Math.floor((point.x - (g.left + (g.width - dw) / 2)) / (s * g.chub));
  const py = Math.floor((point.y - (g.bottom - dh)) / s);
  if (g.flip) px = g.nw - 1 - px;
  if (px < 0 || py < 0 || px >= g.canvasW || py >= g.canvasH) return false;
  return alphaAt(px, py) > 24;
}

// 合成一张 64×64 的立绘：实心圆 + 中间一个透明洞 + 四角透明，边缘/透明区都有样本。
function syntheticPortrait(size = 64) {
  const alpha = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x - size / 2 + 0.5, dy = y - size / 2 + 0.5;
      const d = Math.sqrt(dx * dx + dy * dy);
      let a = d < size * 0.42 ? 255 : 0;
      if (d < size * 0.12) a = 0;               // 中间的透明洞
      if (a && (x + y) % 17 === 0) a = 24;      // 阈值边界上的像素（>24 才算命中）
      alpha[y * size + x] = a;
    }
  }
  return { size, alphaAt: (x, y) => (x < 0 || y < 0 || x >= size || y >= size ? 0 : alpha[y * size + x]) };
}

function hitContext({ portrait, rect, chub = 1, flip = false, maskScale = 1 }) {
  const sent = [];
  const events = new Map();
  const calls = { rect: 0, style: 0 };
  const natural = portrait.size;
  const maskW = Math.round(natural / maskScale), maskH = Math.round(natural / maskScale);
  const ctx = vm.createContext({
    window: { pet: { send: (ch, v) => sent.push([ch, v]), on: (name, fn) => events.set(name, fn) } },
    document: {
      documentElement: {},
      elementFromPoint: () => null,
      addEventListener: (name, fn) => events.set(name, fn),
    },
    root: { classList: { contains: (n) => (n === 'left' ? flip : false), toggle() {}, add() {} } },
    bubble: { classList: { contains: () => false } },
    body: { classList: { remove() {} } },
    img: {
      naturalWidth: natural, naturalHeight: natural,
      getBoundingClientRect: () => { calls.rect++; return { ...rect }; },
    },
    alphaCanvas: { width: maskW, height: maskH },
    alphaCtx: { getImageData(x, y) { return { data: [0, 0, 0, portrait.alphaAt(Math.floor(x * maskScale), Math.floor(y * maskScale))] }; } },
    getComputedStyle: () => { calls.style++; return { getPropertyValue: () => String(chub) }; },
    setTimeout, clearTimeout,
  });
  vm.runInContext(block('  let pointerHit = ', '  // 菜单固定贴'), ctx);
  return { ctx, events, sent, calls };
}

test('hit testing matches the previous implementation pixel for pixel on >=200 sample points', () => {
  const portrait = syntheticPortrait(64);
  const rect = { left: 40, top: 30, right: 40 + 155, bottom: 30 + 155, width: 155, height: 155 };
  // 采样点覆盖窗口内外、矩形边缘、圆弧边缘、透明洞与四角透明区
  const points = [];
  for (let y = 26; y <= 190; y += 4) for (let x = 36; x <= 200; x += 4) points.push({ x, y });
  assert.ok(points.length >= 200, 'need at least 200 sample points, got ' + points.length);

  let hits = 0, misses = 0;
  for (const flip of [false, true]) {
    const legacyGeom = {
      left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom,
      width: rect.width, height: rect.height, chub: 1, nw: portrait.size, nh: portrait.size,
      canvasW: portrait.size, canvasH: portrait.size, flip,
    };
    const harness = hitContext({ portrait, rect, chub: 1, flip });
    const hitTest = vm.runInContext('hitTest', harness.ctx);
    const mismatches = [];
    for (const point of points) {
      const expected = legacyHitTest(point, legacyGeom, portrait.alphaAt);
      const actual = hitTest({ target: { closest: () => null }, clientX: point.x, clientY: point.y });
      if (expected) hits++; else misses++;
      if (expected !== actual) mismatches.push({ point, expected, actual });
    }
    assert.deepEqual(mismatches, [], 'hit results diverged (flip=' + flip + ')');
  }
  assert.ok(hits > 20 && misses > 20, 'the fixture must exercise both hits and misses: ' + hits + '/' + misses);
});

test('mousemove no longer forces a synchronous layout once the geometry cache is warm', () => {
  const portrait = syntheticPortrait(64);
  const rect = { left: 40, top: 30, right: 195, bottom: 185, width: 155, height: 155 };
  const harness = hitContext({ portrait, rect, chub: 1 });
  const move = harness.events.get('mousemove');
  const target = { closest: () => null };
  // 冷缓存：第一次必须算一次（reportBox / applyMood 在真实窗口里会先把它算好）
  move({ target, clientX: 100, clientY: 100 });
  const cold = { rect: harness.calls.rect, style: harness.calls.style };
  assert.ok(cold.rect >= 1 && cold.style >= 1, 'a cold cache computes the geometry once');
  // 预热后再移动：一次同步布局都不许有
  vm.runInContext('refreshHitGeometry()', harness.ctx);
  const warm = { ...harness.calls };
  for (let i = 0; i < 200; i++) move({ target, clientX: 60 + (i % 120), clientY: 60 + (i % 100) });
  assert.equal(harness.calls.rect, warm.rect, 'getBoundingClientRect must not run on mousemove');
  assert.equal(harness.calls.style, warm.style, 'getComputedStyle must not run on mousemove');
  // 缓存被作废（换图 / --chub 变化 / resize）后才会重算一次
  vm.runInContext('hitGeom = null', harness.ctx);
  move({ target, clientX: 100, clientY: 100 });
  assert.equal(harness.calls.rect, warm.rect + 1, 'an invalidated cache recomputes exactly once');
  const after = { ...harness.calls };
  for (let i = 0; i < 50; i++) move({ target, clientX: 70 + i, clientY: 70 + i });
  assert.deepEqual({ ...harness.calls }, after, 'and then stops again');
});

test('the hit test reads the small mask and maps pointer coordinates into mask space', () => {
  const portrait = syntheticPortrait(64);
  const rect = { left: 0, top: 0, right: 64, bottom: 64, width: 64, height: 64 };
  const reads = [];
  const harness = hitContext({ portrait, rect, chub: 1, maskScale: 2 });
  // 换成记录型蒙版，确认读到的是蒙版坐标而不是原图坐标
  harness.ctx.alphaCtx.getImageData = (x, y) => { reads.push([x, y]); return { data: [0, 0, 0, 255] }; };
  vm.runInContext('maskScaleX = 2; maskScaleY = 2;', harness.ctx);
  const hitTest = vm.runInContext('hitTest', harness.ctx);
  hitTest({ target: { closest: () => null }, clientX: 41, clientY: 22 });
  assert.deepEqual(reads.at(-1), [20, 11], 'natural (41,22) must be read at mask (20,11) when maskScale=2');
});

/* ====================================================================== *
 * C. 呼吸
 * ====================================================================== */
function breathContext({ hidden = false, idle = true, swapping = false, reducedMotion = false, onBattery = false, loadPercent = 10 } = {}) {
  const clock = fakeClock();
  const state = { hidden, idle, swapping, reducedMotion };
  const root = { classList: { contains: (n) => (n === 'idle' ? state.idle : n === 'char-swap' ? state.swapping : false) } };
  const img = { style: { transform: '' } };
  const writes = [];
  let observer = null;
  const listeners = new Map();
  const ctx = vm.createContext({
    ...clock,
    document: {
      get hidden() { return state.hidden; },
      addEventListener: (name, fn) => listeners.set(name, fn),
      head: { appendChild() {} },
    },
    root, img,
    window: {
      matchMedia: () => ({ get matches() { return state.reducedMotion; }, addEventListener() {} }),
      BreathMode: breathModeModule,
      pet: { invoke: () => Promise.resolve({ onBattery, loadPercent }) },
    },
    MutationObserver: class { constructor(fn) { observer = fn; } observe() {} },
    bubbleMode: null,
    refreshInfoPages() {},
    performance: { now: () => clock.now },
  });
  // 记录每一次内联 transform 写入
  const styleProxy = new Proxy(img.style, {
    set(target, key, value) { if (key === 'transform') writes.push(value); target[key] = value; return true; },
  });
  img.style = styleProxy;
  vm.runInContext(block('  const reducedMotion = ()', '  (function idleLoop() {'), ctx);
  return {
    ctx, clock, state, root, img, writes, listeners,
    triggerMutation: () => observer && observer(),
    breathMode: () => vm.runInContext('breathMode', ctx),
    pending: () => clock.pendingTimeouts(),
  };
}

test('breathing stops while hidden, busy, swapping characters or under reduced motion', async () => {
  const h = breathContext();
  await flush();
  await flush();
  assert.equal(h.breathMode(), 'smooth');
  assert.equal(h.pending(), 1, 'exactly one breath loop is armed');
  h.clock.runAllOnce();
  assert.ok(h.writes.length >= 1, 'breathing writes a transform while idle and visible');

  for (const [label, apply] of [
    ['document.hidden', () => { h.state.hidden = true; h.listeners.get('visibilitychange')(); }],
    ['not idle', () => { h.state.idle = false; h.triggerMutation(); }],
    ['char-swap', () => { h.state.swapping = true; h.triggerMutation(); }],
    ['reduced motion', () => { h.state.reducedMotion = true; h.triggerMutation(); }],
  ]) {
    const before = h.writes.length;
    h.state.hidden = false; h.state.idle = true; h.state.swapping = false; h.state.reducedMotion = false;
    h.clock.runAllOnce();
    apply();
    assert.equal(h.breathMode(), 'off', label + ' must stop the loop');
    assert.equal(h.pending(), 0, label + ' must leave no timer behind');
    const after = h.writes.length;
    h.clock.runAllOnce();
    assert.equal(h.writes.length, after, label + ' must not write any transform');
    assert.equal(after >= before, true);
    // 恢复条件后重新开始，并且只留一个循环
    h.state.hidden = false; h.state.idle = true; h.state.swapping = false; h.state.reducedMotion = false;
    h.triggerMutation();
    assert.equal(h.breathMode(), 'smooth', 'breathing resumes once the blocker clears');
    assert.equal(h.pending(), 1, 'and only one loop is armed');
  }
});

test('only one breath loop exists at any moment, including across mode switches', async () => {
  const h = breathContext({ onBattery: true }); // eco
  await flush();
  await flush();
  assert.equal(h.breathMode(), 'eco');
  assert.equal(h.pending(), 1);
  // 反复触发模式重算（MutationObserver / visibilitychange / 供电状态轮询都会这么做）
  for (let i = 0; i < 20; i++) { h.triggerMutation(); h.listeners.get('visibilitychange')(); }
  assert.ok(h.pending() <= 1, 'mode recomputation must never stack loops, got ' + h.pending());
  // smooth 模式同理
  const s = breathContext({ onBattery: false, loadPercent: 5 });
  await flush();
  await flush();
  for (let i = 0; i < 20; i++) { s.triggerMutation(); s.listeners.get('visibilitychange')(); }
  assert.equal(s.breathMode(), 'smooth');
  assert.ok(s.pending() <= 1, 'smooth must never stack loops, got ' + s.pending());
});

test('breathing writes the transform at about 8 frames per second and keeps its amplitude', async () => {
  const h = breathContext();
  await flush();
  await flush();
  h.writes.length = 0;
  // 走满 1 秒（8 个 125ms 拍）
  for (let i = 0; i < 8; i++) { h.clock.advance(125); h.clock.runAllOnce(); }
  assert.ok(h.writes.length <= 8, 'smooth must write at most 8 transforms per second, got ' + h.writes.length);
  assert.ok(h.writes.length >= 7, 'smooth must write nearly once per 125ms tick (8fps), got ' + h.writes.length + ' writes');
  // 幅度不变：scaleX 峰值 1.012、scaleY 峰值 1.04
  const scaled = h.writes.filter((w) => w !== '');
  const ys = scaled.map((w) => Number(/,\s*([\d.]+)\)/.exec(w)[1]));
  assert.ok(Math.max(...ys) > 1.02, 'scaleY amplitude must stay visible, peak was ' + Math.max(...ys));
  assert.ok(scaled.every((w) => /^scale\(calc\(var\(--chub\) \* 1\.\d+\), [\d.]+\)$/.test(w)), 'transform shape unchanged: ' + JSON.stringify(scaled));
});

/* ====================================================================== *
 * D. 单击 / 双击
 * ====================================================================== */
function clickContext() {
  const clock = fakeClock();
  const sent = [];
  const listeners = new Map();
  const fire = (name, event) => (listeners.get(name) || []).forEach((fn) => fn(event));
  const calls = { show: 0, hide: 0 };
  const bubble = { classList: classList() };
  const body = { classList: classList() };
  const root = { classList: classList(['idle']) };
  const target = {
    closest: () => null,
    tagName: 'DIV',
    setPointerCapture() {}, hasPointerCapture: () => true, releasePointerCapture() {},
  };
  const ctx = vm.createContext({
    ...clock,
    window: { pet: { send: (ch, v) => sent.push([ch, v]) } },
    document: { addEventListener: (name, fn) => { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(fn); } },
    bubble, body, root,
    menuBtn: { addEventListener() {} },
    hitTest: () => true,
    playSound() {},
    drainNotices() {},
    hideBubble() { calls.hide++; bubble.classList.remove('open'); },
    showBubble() { calls.show++; bubble.classList.add('open'); },
    bubbleMode: null,
    pressing: false, rpress: false, dragging: false, start: null, pressAt: 0,
    pointerHit: false,
    gifTimer: null, refreshClickTimer: null, clickTimer: null,
  });
  vm.runInContext(block("  document.addEventListener('pointerdown', (e) => {", '  function playSound('), ctx);
  const press = () => fire('pointerdown', { button: 0, target, pointerId: 1, screenX: 10, screenY: 10, clientX: 10, clientY: 10 });
  // 松手前先按住 400ms：松手音效的补偿定时器落在 0ms，不会和延后单击的 250ms 撞在一起
  const release = () => { clock.advance(400); fire('pointerup', { button: 0, target, pointerId: 1, type: 'pointerup' }); };
  const dblclick = () => fire('dblclick', { target, clientX: 10, clientY: 10 });
  // 只数延后单击那一个定时器（松手音效自己也有一个 0ms 定时器）
  const deferredClicks = () => [...clock.timeouts.values()].filter((t) => t.ms === 250).length;
  return { ctx, clock, sent, calls, bubble, press, release, dblclick, deferredClicks };
}

test('a single click is deferred by ~250ms so a double click never flashes the bubble', () => {
  const h = clickContext();
  h.press();
  h.release();
  assert.equal(h.calls.show, 0, 'the single-click action must not run immediately');
  assert.equal(h.deferredClicks(), 1, 'it is armed instead');
  h.clock.advance(249); h.clock.runDue();
  assert.equal(h.calls.show, 0, 'still nothing at 249ms');
  h.clock.advance(1); h.clock.runDue();
  assert.equal(h.calls.show, 1, 'and it runs once the 250ms delay elapses');
  assert.equal(h.sent.filter(([ch]) => ch === 'refresh').length, 0, 'refresh is still on its own 600ms timer');
  h.clock.advance(600); h.clock.runDue();
  assert.equal(h.sent.filter(([ch]) => ch === 'refresh').length, 1);
});

test('a double click cancels the pending single-click action and keeps its own semantics', () => {
  const h = clickContext();
  h.press();
  h.release();
  assert.equal(h.deferredClicks(), 1);
  h.dblclick();
  assert.equal(h.deferredClicks(), 0, 'the pending single click is cancelled');
  h.clock.advance(1000); h.clock.runDue();
  assert.equal(h.calls.show, 0, 'the bubble never flashes');
  assert.equal(h.calls.hide, 1, 'the double click still collapses the bubble');
  assert.deepEqual(h.sent.filter(([ch]) => ch === 'launch').length, 1, 'and still launches');
  assert.deepEqual(h.sent.filter(([ch]) => ch === 'mouse:ignore').at(-1), ['mouse:ignore', true]);
});

test('a second press cancels the previous deferred click', () => {
  const h = clickContext();
  h.press();
  h.release();
  h.press();
  h.release();
  assert.equal(h.deferredClicks(), 1, 'only the newest click stays armed');
  h.clock.advance(250); h.clock.runDue();
  assert.equal(h.calls.show, 1, 'the stale click never fires');
});

/* ====================================================================== *
 * E. 定时器
 * ====================================================================== */
test('the two 30s polls are merged into one and pause while the window is hidden', () => {
  const source = renderer;
  const intervals = source.match(/setInterval\([^)]*\)/g) || [];
  assert.deepEqual(intervals, ['setInterval(refreshPowerState, 30000)'], 'exactly one 30s interval remains');
  const refresh = block('  function refreshPowerState() {', '  function loadBreathMode() {');
  assert.match(refresh, /if \(document\.hidden\) return;/, 'the merged poll pauses while hidden');
  assert.match(refresh, /if \(bubbleMode === 'info'\) refreshInfoPages\(\);/, 'and covers the info-page refresh');
  assert.match(source, /addEventListener\('visibilitychange'/, 'returning to the foreground re-runs it immediately');
});

test('geometry-affecting class changes fall back to live reads during the transition', () => {
  const portrait = syntheticPortrait(64);
  const rect = { left: 40, top: 30, right: 195, bottom: 185, width: 155, height: 155 };
  const harness = hitContext({ portrait, rect, chub: 1 });
  const move = harness.events.get('mousemove');
  const target = { closest: () => null };
  vm.runInContext('refreshHitGeometry()', harness.ctx);
  const warm = { ...harness.calls };
  for (let i = 0; i < 20; i++) move({ target, clientX: 80 + i, clientY: 80 + i });
  assert.deepEqual({ ...harness.calls }, warm, 'steady state must not touch layout on mousemove');
  // 压扁 / hop / 转身的 transform 过渡期间退回实时读取，与改动前逐帧读带 transform 的矩形一致
  vm.runInContext('hitGeom = null; hitGeomLiveUntil = Date.now() + 600;', harness.ctx);
  const before = harness.calls.rect;
  for (let i = 0; i < 5; i++) move({ target, clientX: 90 + i, clientY: 90 + i });
  assert.equal(harness.calls.rect, before + 5, 'live reads while the transform transition runs');
});

test('root/body class changes that move the portrait invalidate the hit-test cache', () => {
  const observers = [];
  let rootClass = 'root idle';
  const ctx = vm.createContext({
    MutationObserver: class { constructor(fn) { observers.push(fn); } observe() {} },
    Date: { now: () => 1000 },
    hitGeom: { cached: true }, hitGeomLiveUntil: 0,
    root: { getAttribute: () => rootClass },
    body: { getAttribute: () => 'body' },
  });
  vm.runInContext(block('  const GEOMETRY_CLASSES', '  // 用位移和轻微的整体弹性转身'), ctx);
  assert.equal(observers.length, 2, 'root and body are both watched');
  // hover / idle / menu-open 不动几何：缓存继续有效
  rootClass = 'root idle hover';
  observers[0]([{ oldValue: 'root idle' }]);
  assert.deepEqual(vm.runInContext('hitGeom', ctx), { cached: true }, 'a non-geometric class keeps the cache');
  assert.equal(vm.runInContext('hitGeomLiveUntil', ctx), 0);
  // hop / pressed / left / char-swap 会动几何：作废缓存并开一段实时窗口
  rootClass = 'root idle hop';
  observers[0]([{ oldValue: 'root idle hover' }]);
  assert.equal(vm.runInContext('hitGeom', ctx), null);
  assert.equal(vm.runInContext('hitGeomLiveUntil', ctx), 1600);
});
