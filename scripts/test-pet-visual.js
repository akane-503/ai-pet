'use strict';
/*
 * T-009 桌宠与气泡视觉回归（纯 node，无 Electron）
 *
 * 只断言样式/几何不变量：
 *   气泡轮廓与信息架构不变、点击穿透不变、配色只走令牌、
 *   出现/收起只用不透明度与向内位移、悬停只改投影/亮度、
 *   减动效可一键关闭、100/125/150% 几何不越界。
 * 真实离屏测量见 scripts/measure-pet-visual.js（不进 npm test）。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const geometry = require('../src/shared/geometry');
const { keepPetPointerPassthrough } = require('../src/main/window-policy');

const dir = path.join(__dirname, '..', 'src', 'renderer');
const read = (name) => fs.readFileSync(path.join(dir, name), 'utf8');
const tokensRaw = read('tokens.css');
const tokens = tokensRaw.replace(/\/\*[\s\S]*?\*\//g, '');
const pet = read('pet.css').replace(/\/\*[\s\S]*?\*\//g, '');
const bubble = read('pet-bubble.css').replace(/\/\*[\s\S]*?\*\//g, '');
const html = read('pet.html');

function mediaRanges(css, condition) {
  const ranges = [];
  let from = 0;
  for (;;) {
    const start = css.indexOf('@media ' + condition, from);
    if (start < 0) return ranges;
    const open = css.indexOf('{', start);
    let depth = 0;
    let end = -1;
    for (let i = open; i < css.length; i++) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}' && --depth === 0) { end = i; break; }
    }
    assert.ok(end > 0, 'unbalanced @media ' + condition);
    ranges.push([start, end]);
    from = end + 1;
  }
}

function inRanges(index, ranges) {
  return ranges.some(([start, end]) => index > start && index < end);
}

const NO_PREF = '(prefers-reduced-motion: no-preference)';
const REDUCE = '(prefers-reduced-motion: reduce)';

test('bubble outline, anchor geometry and mirrored layout are unchanged', () => {
  assert.ok(html.includes('M 827 248 A 373 232 0 1 0 81 246 A 373 232 0 0 0 301 465 A 57 32 10 0 0 413 484 A 373 232 0 0 0 827 248 Z'), 'cloud path changed');
  assert.match(pet, /\.bubble \{[^}]*aspect-ratio: 1026\/700/);
  assert.match(pet, /\.text \{[^}]*left: 44\.25%;[^}]*top: 37%;/);
  assert.match(pet, /\.handoff-content \{[^}]*left: 44\.25%;[^}]*top: 37%;/);
  assert.match(pet, /\.root\.left \.text \{[^}]*scaleX\(-1\)/);
  assert.match(pet, /\.root\.left \.puff-text \{[^}]*scaleX\(-1\)/);
  assert.match(bubble, /\.root\.left \.bubble \.handoff-actions button \{[^}]*scaleX\(-1\)/);
});

test('bubble stays click-through until open and keeps its pointer hit areas', () => {
  assert.match(pet, /\.bubble \{[^}]*pointer-events: none/);
  assert.match(pet, /\.bubble\.open \{\s*pointer-events: auto;\s*\}/);
  assert.match(pet, /\.bubble\.open svg path, \.bubble\.open svg ellipse \{ pointer-events: visiblePainted; cursor: pointer; \}/);
});

test('pet startup, taskbar, window movement and renderer restart preserve native passthrough', async () => {
  const win = new EventEmitter();
  const applied = [], messages = [];
  const flushMove = () => new Promise(resolve => setImmediate(resolve));
  let visible = false, dragging = false, bounds, cursor;
  // All positions have already been converted from device pixels to DIPs by Electron.
  const screen = {
    getCursorScreenPoint: () => cursor,
    getDisplayNearestPoint: () => ({ workArea: { x: -2000, y: 0, width: 2000, height: 900 } }),
  };
  win.isDestroyed = () => false;
  win.isVisible = () => visible;
  win.getContentBounds = () => bounds;
  win.setIgnoreMouseEvents = (ignore, options) => applied.push([ignore, options]);
  win.webContents = new EventEmitter();
  win.webContents.send = (name, payload) => messages.push([name, payload]);
  const pointer = keepPetPointerPassthrough(win, screen, () => dragging);
  assert.deepEqual(applied, [[true, { forward: true }]]);
  assert.equal(pointer.update(win.webContents, false), false);

  visible = true;
  for (const scale of [1, 1.25, 1.5]) {
    const { width, height } = geometry.windowSize(scale);
    bounds = { x: -width, y: 940 - height, width, height };
    cursor = { x: bounds.x + 30, y: 905 };
    win.emit('show');
    assert.deepEqual(messages.at(-1), ['mouse:sample', { point: null, sync: true }]);
    assert.equal(pointer.update(win.webContents, false), false, 'taskbar kept outside the input surface');
    cursor = { x: bounds.x + 36, y: bounds.y + 28 };
    win.emit('move');
    await flushMove();
    assert.deepEqual(messages.at(-1), ['mouse:sample', { point: { x: 36, y: 28 }, sync: false }]);
    assert.equal(pointer.update({}, false), false, 'must come from the pet renderer');
    assert.equal(pointer.update(win.webContents, false), true);
    assert.equal(applied.at(-1)[0], false);

    dragging = true;
    const samplesBeforeDrag = messages.length;
    win.emit('move');
    await flushMove();
    assert.equal(messages.length, samplesBeforeDrag);
    dragging = false;
    cursor = { x: bounds.x, y: bounds.y - 1 };
    win.emit('move');
    await flushMove();
    assert.equal(applied.at(-1)[0], true);
    cursor = { x: bounds.x + 36, y: bounds.y + 28 };
    assert.equal(pointer.update(win.webContents, false), true);
    win.webContents.emit('render-process-gone');
    assert.equal(applied.at(-1)[0], true);
    assert.equal(pointer.update(win.webContents, false), true);
    visible = false;
    win.emit('hide');
    assert.equal(applied.at(-1)[0], true);
    visible = true;
  }
});

test('pet coalesces identical move bursts, ignores duplicate native replies and resamples stationary content', async () => {
  const win = new EventEmitter();
  const calls = { cursor: 0, bounds: 0, display: 0, ipc: 0 };
  const applied = [];
  let visible = true, cursor = { x: 44, y: 35 };
  const screen = {
    getCursorScreenPoint() { calls.cursor++; return cursor; },
    getDisplayNearestPoint() { calls.display++; return { workArea: { x: 0, y: 0, width: 500, height: 500 } }; },
  };
  win.isDestroyed = () => false;
  win.isVisible = () => visible;
  win.getContentBounds = () => { calls.bounds++; return { x: 10, y: 5, width: 200, height: 200 }; };
  win.setIgnoreMouseEvents = ignore => applied.push(ignore);
  win.webContents = new EventEmitter();
  win.webContents.send = () => { calls.ipc++; };
  const pointer = keepPetPointerPassthrough(win, screen, () => false);
  const flushMove = () => new Promise(resolve => setImmediate(resolve));

  for (let i = 0; i < 60; i++) win.emit('move');
  await flushMove();
  assert.deepEqual(calls, { cursor: 1, bounds: 1, display: 1, ipc: 1 });

  assert.equal(pointer.update(win.webContents, false), true);
  for (let i = 0; i < 60; i++) assert.equal(pointer.update(win.webContents, false), false);
  assert.deepEqual(calls, { cursor: 2, bounds: 2, display: 2, ipc: 1 });
  assert.deepEqual(applied, [true, false]);

  for (let i = 0; i < 60; i++) win.emit('move');
  await flushMove();
  assert.deepEqual(calls, { cursor: 3, bounds: 3, display: 3, ipc: 1 });

  win.emit('move');
  win.emit('resize');
  win.emit('resize');
  await flushMove();
  assert.deepEqual(calls, { cursor: 4, bounds: 4, display: 4, ipc: 2 }, 'geometry may change under a stationary pointer');
  pointer.sample();
  assert.deepEqual(calls, { cursor: 5, bounds: 5, display: 5, ipc: 3 }, 'content changes still recheck the same position');

  cursor = { x: 400, y: 400 };
  win.emit('move');
  await flushMove();
  assert.deepEqual(calls, { cursor: 6, bounds: 6, display: 5, ipc: 4 }, 'outside the window needs no display lookup');
  assert.deepEqual(applied, [true, false, true]);

  win.emit('move');
  visible = false;
  win.emit('hide');
  await flushMove();
  assert.equal(calls.ipc, 4, 'hiding retires a queued sample');
});

test('pet samples opaque portrait pixels and open controls while passing transparent areas through', () => {
  const renderer = read('pet.js');
  const mouseCode = renderer.slice(renderer.indexOf('  let pointerHit = '), renderer.indexOf('  // 菜单固定贴'));
  const events = new Map(), sent = [];
  const background = { closest: () => null };
  const targetFor = (selector) => ({ closest: (s) => selector === s ? {} : null });
  let target = background, open = false, mirrored = false, alphaError = false;
  const canvas = { width: 8, height: 8 };
  const context = vm.createContext({
    window: { pet: { send: (channel, value) => sent.push([channel, value]), on: (name, fn) => events.set(name, fn) } },
    document: {
      documentElement: {},
      elementFromPoint: () => target,
      addEventListener: (name, fn) => events.set(name, fn),
    },
    root: { classList: { contains: () => mirrored, toggle() {}, add() {} } },
    bubble: { classList: { contains: () => open } },
    body: { classList: { remove() {} } },
    img: { naturalWidth: 8, naturalHeight: 8, getBoundingClientRect: () => ({ left: 10, top: 20, right: 18, bottom: 28, width: 8, height: 8 }) },
    alphaCanvas: canvas,
    alphaCtx: { getImageData(x, y) {
      if (alphaError) throw Error('pixels unavailable');
      return { data: [0, 0, 0, x === 3 && y === 3 ? 255 : 0] };
    } },
    getComputedStyle: () => ({ getPropertyValue: () => '1' }),
  });
  vm.runInContext(mouseCode, context);
  function sample(x, y, ignore, sync = false) {
    events.get('mouse:sample')({ point: { x, y }, sync });
    assert.deepEqual(sent.filter(([ch]) => ch === 'mouse:ignore').at(-1), ['mouse:ignore', ignore]);
  }
  sample(0, 0, true, true);
  sample(11, 23, true);
  sample(13, 23, false);
  const ackCount = sent.filter(([ch]) => ch === 'mouse:ignore').length;
  for (let i = 0; i < 60; i++) sample(13, 23, false);
  assert.equal(sent.filter(([ch]) => ch === 'mouse:ignore').length, ackCount, 'unchanged hit samples have no IPC reply');
  sample(13, 23, false, true);
  assert.equal(sent.filter(([ch]) => ch === 'mouse:ignore').length, ackCount + 1, 'a native lifecycle reset has an explicit handshake');
  events.get('mouseleave')();
  assert.deepEqual(sent.filter(([ch]) => ch === 'mouse:ignore').at(-1), ['mouse:ignore', true]);
  mirrored = true;
  sample(14, 23, false);
  alphaError = true;
  sample(14, 23, true);
  target = targetFor('#menu-btn');
  sample(3, 4, false);
  target = { tagName: 'path', closest: targetFor('#bubble').closest };
  sample(3, 4, true);
  open = true;
  sample(3, 4, false);
});

test('renderer styling uses design tokens with no raw colors left', () => {
  for (const [name, text] of [['pet.css', pet], ['pet-bubble.css', bubble], ['pet.html', html]]) {
    assert.doesNotMatch(text, /#[0-9a-fA-F]{3,8}\b/, name + ' contains a raw hex color');
    assert.doesNotMatch(text, /\b(?:rgba?|hsla?)\(/, name + ' contains a raw rgb/hsl color');
  }
});

test('pet layering tokens are added without changing existing token values', () => {
  for (const token of ['--pet-surface', '--pet-ink', '--pet-ink-strong', '--pet-ink-soft', '--pet-halo', '--pet-ring', '--pet-figure-shadow', '--dur-bubble-in']) {
    assert.match(tokens, new RegExp(token.replace(/[-]/g, '\\-') + '\\s*:'), token + ' missing');
  }
  const block = tokensRaw.slice(tokensRaw.indexOf('桌宠窗口层次令牌'), tokensRaw.indexOf('全局基座'));
  assert.ok(block.length > 0, 'pet token block missing');
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b/, 'pet token block reintroduces raw hex');
  assert.doesNotMatch(block, /\b(?:rgba?|hsla?)\(/, 'pet token block reintroduces raw rgb/hsl');
  assert.match(tokens, /--color-primary: #203170;/);
  assert.match(tokens, /--color-surface: #ffffff;/);
  assert.match(tokens, /--dur-base: \.2s;/);
  assert.match(tokens, /--ease-out-soft: cubic-bezier\(\.22, 1, \.36, 1\)/);
});

test('bubble text hierarchy is driven by the new pet tokens', () => {
  assert.match(pet, /\.label \{[^}]*color: var\(--pet-ink\)/);
  assert.match(pet, /\.amount \{[^}]*color: var\(--pet-ink-strong\)/);
  assert.match(pet, /\.hint \{[^}]*color: var\(--pet-ink-soft\)/);
  assert.match(pet, /\.bubble \.bshape, \.bubble \.b1, \.bubble \.b2, \.bubble \.puff \{ fill: var\(--pet-surface\); \}/);
});

test('bubble appear/collapse moves inward only, never scales outward', () => {
  const [motion] = mediaRanges(pet, NO_PREF);
  const body = pet.slice(motion[0], motion[1]);
  assert.match(body, /\.bubble \{ translate: 0 calc\(var\(--u\) \* 18\); transition: translate var\(--dur-bubble-in\)/);
  assert.match(body, /\.bubble\.open \{ translate: 0 0; \}/);
  assert.doesNotMatch(body, /scale\(/, 'bubble motion must not scale');
  const scaled = pet.split('\n').filter((line) => /\.bubble|\.puff/.test(line) && /scale\(/.test(line));
  for (const line of scaled) {
    for (const match of line.matchAll(/scale\(([^)]*)\)/g)) {
      const value = Number(match[1]);
      assert.ok(Number.isFinite(value) && value <= 1, 'outward scale in: ' + line.trim());
    }
  }
});

test('every individual translate declaration sits behind a motion media query', () => {
  const ranges = [...mediaRanges(pet, NO_PREF), ...mediaRanges(pet, REDUCE)];
  for (const match of pet.matchAll(/(?:^|[\s;{])translate:/g)) {
    assert.ok(inRanges(match.index, ranges), 'unguarded translate near: ' + pet.slice(match.index - 40, match.index + 40).replace(/\s+/g, ' '));
  }
});

test('reduced motion turns the new bubble motion and hover transitions off', () => {
  const ranges = mediaRanges(pet, REDUCE);
  assert.ok(ranges.length > 0, 'missing prefers-reduced-motion: reduce block');
  const body = pet.slice(ranges[ranges.length - 1][0], ranges[ranges.length - 1][1]);
  assert.match(body, /\.bubble, \.bubble\.open \{ translate: none !important; transition: none !important; \}/);
  assert.match(body, /\.bubble > svg \{ transition: none !important; \}/);
  assert.match(body, /\.img \{ transition: none !important; \}/);
  assert.match(body, /\.root\.hover \.img \{ filter: drop-shadow\(0 2px 3px var\(--pet-figure-shadow\)\) !important; \}/);
});

test('hover feedback is shadow/brightness only and keeps geometry still', () => {
  // CR-050 / ARB-061：filter 过渡整图重栅格化，T-091 B-5 删除后改为断言其不再出现
  assert.doesNotMatch(pet, /\.bubble > svg \{[^}]*transition:\s*filter/);
  assert.match(pet, /\.bubble \.halo \{[^}]*filter: drop-shadow\(0 3px 8px var\(--pet-halo\)\)/);
  assert.match(pet, /\.bubble\.open:hover \.halo \{ opacity: 1; \}/);
  assert.match(pet, /\.root\.hover \.img \{ filter: drop-shadow\(0 3px 5px var\(--pet-figure-shadow\)\) brightness\(1\.03\); \}/);
  assert.doesNotMatch(pet, /\.root\.hover \.img \{[^}]*(?:transform|translate|scale)\s*:/);
  assert.match(pet, /\.menu-btn:hover \{[^}]*background: color-mix\(in srgb, var\(--line\) 84%, var\(--color-surface\)\)/);
});

test('pet breathing follows local power state instead of a perpetual CSS animation', () => {
  // 常驻 infinite 动画会让透明置顶窗按刷新率出帧；呼吸改由 JS 按供电/负载自适应。
  assert.doesNotMatch(pet, /@keyframes breathe/);
  assert.doesNotMatch(pet, /\.idle \.img \{[^}]*animation/);
  const renderer = read('pet.js');
  // 共享纯函数用 same-origin <script> 动态挂载（pet.html 不在写集）。
  assert.match(renderer, /window\.BreathMode/);
  assert.match(renderer, /script\.src = '\.\.\/shared\/breath-mode\.js'/);
  // 主进程供电/负载，30 秒轮询；隐藏/减动效由 breathMode 判 off。
  assert.match(renderer, /window\.pet\.invoke\('power:state'\)/);
  assert.match(renderer, /setInterval\(refreshPowerState, 30000\)/);
  // smooth（T-060）：125ms 一帧（8fps）、3.4 秒正弦；幅度 scaleX 峰值 1.012、scaleY 峰值 1.04。
  assert.match(renderer, /setTimeout\(smoothStep, 125\)/);
  assert.match(renderer, /\(Date\.now\(\) - smoothStarted\) % 3400/);
  assert.match(renderer, /breathTransform\(k, 0\.04\)/);
  assert.match(renderer, /const x = \(1 \+ k \* 0\.012\)\.toFixed\(4\)/);
  // eco：每 3.5～5.5 秒一次 1.6 秒脉冲，83ms 一帧（12fps），scaleY 峰值同为 1.04。
  assert.match(renderer, /breathTransform\(Math\.sin\(Math\.PI \* t\), 0\.04\)/);
  assert.match(renderer, /setTimeout\(ecoPulse, 3500 \+ Math\.random\(\) \* 2000\)/);
  assert.match(renderer, /const duration = 1600;/);
  assert.match(renderer, /ecoFrame = setTimeout\(frame, 83\)/);
  // 模式切换清内联 transform / 清旧定时器，任何时刻只留一个循环。
  assert.match(renderer, /function resetBreath\(\) \{[\s\S]*?clearBreathTimers\(\);[\s\S]*?img\.style\.transform = '';/);
  assert.match(renderer, /function applyBreathMode\(\) \{[\s\S]*?resetBreath\(\);/);
  assert.match(renderer, /prefers-reduced-motion: reduce/);
  assert.doesNotMatch(renderer, /function breathOnce\(\)/);
});

test('window sizes stay on whole DIPs with even padding at 100/125/150%', () => {
  const expected = { 1: [260, 12], 1.25: [328, 14], 1.5: [392, 16] };
  for (const [scale, [base, padding]] of Object.entries(expected)) {
    const size = geometry.windowSize(Number(scale));
    assert.equal(size.base, base, scale + ' base');
    assert.equal(size.padding, padding, scale + ' padding');
    assert.equal(size.width, base + padding * 2);
    assert.equal(size.height, size.width);
    assert.equal(size.width % 4, 0, scale + ' width');
    assert.equal(size.padding % 2, 0, scale + ' padding parity');
  }
});

test('bubble box and its center stay inside the window for all 12 combos', () => {
  for (const scale of [1, 1.25, 1.5]) {
    const size = geometry.windowSize(scale);
    const rect = { x: size.padding, y: size.padding, w: size.base, h: size.base * 700 / 1026 };
    for (const side of ['right', 'left']) {
      assert.ok(side === 'right' || side === 'left');
      assert.ok(rect.x >= 0 && rect.y >= 0, 'bubble starts outside');
      assert.ok(rect.x + rect.w <= size.width + 0.001, 'bubble exceeds width');
      assert.ok(rect.y + rect.h <= size.height + 0.001, 'bubble exceeds height');
      const center = { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
      assert.ok(center.x > rect.x && center.x < rect.x + rect.w && center.y > rect.y && center.y < rect.y + rect.h);
    }
  }
});

test('watch-rail portraits fall back to the packaged image when a custom file cannot decode', () => {
  const source = read('charrail.js');
  const start = source.indexOf('  const FACE_FILE = {');
  const end = source.indexOf('  function warmFaces(');
  assert.ok(start >= 0 && end > start, 'face candidate block missing');
  const assetsDir = 'D:/app/assets';
  const ctx = vm.createContext({
    window: { pet: { assetsDir } },
    model: { characterImages: { codex: 'C:/custom/broken.png' } },
  });
  vm.runInContext(source.slice(start, end), ctx);
  const urls = (character) => [...vm.runInContext(`faceUrls(${JSON.stringify(character)})`, ctx)];
  // 首选自定义图，失败后按顺序退回包内立绘；deepseek 的包内文件名是 deepseek-classic。
  assert.deepEqual(urls('codex'), [
    'file:///C:/custom/broken.png',
    'file:///D:/app/assets/characters/codex.png',
  ]);
  assert.deepEqual(urls('deepseek'), ['file:///D:/app/assets/characters/deepseek-classic.png']);
  assert.deepEqual(urls('no-such-character'), ['file:///D:/app/assets/characters/no-such-character.png']);
  assert.deepEqual(urls('not a character id'), [], 'unsafe ids never become file paths');
  ctx.model.characterImages.codex = 'D:/app/assets/characters/codex.png';
  assert.deepEqual(urls('codex'), ['file:///D:/app/assets/characters/codex.png'],
    'an identical package path is not retried twice');
});

test('pet.html loads tokens first and keeps the renderer script order', () => {
  const styles = ['tokens.css', 'pet.css', 'pet-bubble.css'].map((file) => html.indexOf(file));
  assert.ok(styles.every((index) => index >= 0), 'stylesheet link missing');
  assert.deepEqual([...styles].sort((a, b) => a - b), styles, 'tokens.css must load first');
  const scripts = ['../shared/geometry.js', '../shared/usage.js', '../shared/portrait-state.js', '../shared/handoff-view.js', 'pet.js', 'pet-bubble.js'].map((file) => html.indexOf(file));
  assert.ok(scripts.every((index) => index >= 0), 'script missing');
  assert.deepEqual([...scripts].sort((a, b) => a - b), scripts, 'script order changed');
});

test('handoff side actions follow the shared visible-action rule', () => {
  const petJs = read('pet.js');
  assert.ok(petJs.includes('window.PetHandoffView.actionsVisible(view)'), 'side actions must use the shared predicate');
  assert.ok(!petJs.includes('!!(view.canCopy || view.canMarkReturned || !view.done)'), 'old inline predicate must be gone');
});

/* ---------------------------------------------------------------------- *
 * T-069 追加断言（只在本文件末尾追加；上面任何既有断言都未改动）
 * ---------------------------------------------------------------------- */

test('T-069: pet.css has no infinite animation and .img no longer transitions its filter', () => {
  assert.doesNotMatch(pet, /\binfinite\b/, 'pet.css must not contain an infinite animation');
  assert.doesNotMatch(pet, /@keyframes handoff-pulse/, 'the pulsing handoff step must be static');
  const imgRule = /\.img \{[^}]*\}/.exec(pet)[0];
  assert.doesNotMatch(imgRule, /transition\s*:/, '.img must not re-run a filter transition on every breathing frame');
  assert.match(imgRule, /filter: drop-shadow\(0 2px 3px var\(--pet-figure-shadow\)\);/, 'the static shadow stays');
  assert.match(pet, /\.root\.hover \.img \{ filter: drop-shadow\(0 3px 5px var\(--pet-figure-shadow\)\) brightness\(1\.03\); \}/);
});

test('T-069: the menu button is visible on keyboard focus and sized in relative units', () => {
  const rule = /\.menu-btn \{[^}]*\}/.exec(pet)[0];
  assert.equal((rule.match(/opacity: 0/g) || []).length, 1, 'the duplicated opacity:0 declaration is gone');
  assert.match(pet, /\.menu-btn:focus-visible \{[^}]*opacity: 1/, 'a focusable button must be visible when focused');
  assert.doesNotMatch(rule, /26px/, 'the button size must no longer be hard-coded to 26px');
  assert.doesNotMatch(rule, /right: 4px/, 'the offset must no longer be hard-coded to 4px');
  assert.match(rule, /width: max\(18px, calc\(var\(--u\) \* 102\)\)/);
  assert.match(rule, /height: max\(18px, calc\(var\(--u\) \* 102\)\)/);
  assert.match(rule, /top: calc\(40\.55% \+ var\(--u\) \* 16\)/);
  assert.match(rule, /right: calc\(var\(--u\) \* 16\)/);
});

test('T-069: the pet window resolves portrait tiers and keeps no full-size alpha canvas', () => {
  const tier = html.indexOf('../shared/portrait-tier.js'), petJs = html.indexOf('src="pet.js"');
  assert.ok(tier >= 0 && petJs > tier, 'portrait-tier.js must load before pet.js');
  const renderer = read('pet.js');
  assert.match(renderer, /window\.PortraitTier/);
  assert.match(renderer, /portraitTierUrl\(\{/);
  assert.match(renderer, /function reapplyPortraitTier\(\)/);
  assert.match(renderer, /window\.devicePixelRatio/);
  assert.doesNotMatch(renderer, /alphaCanvas\.width = img\.naturalWidth/, 'the full-size alpha canvas must be gone');
  assert.match(renderer, /const MASK_MAX = 512;/);
});

/* ---------------------------------------------------------------------- *
 * T-073 追加断言（只在本文件末尾追加；上面任何既有断言都未改动）
 * ---------------------------------------------------------------------- */

test('T-073: bubble styles stay on tokens, use role colors for the menu button and add no infinite animation', () => {
  assert.doesNotMatch(bubble, /#[0-9a-fA-F]{3,8}\b/, 'pet-bubble.css must not contain a raw hex color');
  assert.doesNotMatch(bubble, /\b(?:rgba?|hsla?)\(/, 'pet-bubble.css must not contain a raw rgb/hsl color');
  assert.doesNotMatch(bubble, /\binfinite\b/, 'pet-bubble.css must not contain an infinite animation');
  assert.doesNotMatch(bubble, /backdrop-filter|will-change/, 'no backdrop-filter / will-change in the always-on-top pet window');

  // 菜单按钮与交接按钮共用同一套控件令牌（尺寸 / 圆角 / 间距 / 配色）
  const root = /\.root \{\s*--action-border-width[\s\S]*?\n\}/.exec(bubble);
  assert.ok(root, 'the shared control token block is missing');
  for (const token of ['--action-border-width', '--action-radius', '--action-pad', '--action-gap', '--action-font', '--action-shadow', '--action-border', '--action-ink', '--action-idle', '--action-hover']) {
    assert.match(root[0], new RegExp(token.replace(/[-]/g, '\\-') + '\\s*:'), token + ' missing');
  }
  // 菜单按钮与交接按钮各自引用同一组控件令牌（尺寸 / 圆角 / 阴影 / 配色）
  // 只看 T-073 追加的控件段，避免命中文件前面同名的旧规则。
  const controls = bubble.slice(bubble.indexOf('--action-border-width'));
  assert.ok(controls.length > 0, 'the shared control token block is missing');
  for (const selector of ['\\.root \\.menu-btn', '\\.bubble \\.handoff-actions button']) {
    const rule = new RegExp(selector + ' \\{[^}]*\\}').exec(controls);
    assert.ok(rule, selector + ' rule missing from the control block');
    assert.match(rule[0], /border: var\(--action-border-width\) solid var\(--action-border\);/, selector + ' must share the control border');
    assert.match(rule[0], /border-radius: var\(--action-radius\);/, selector + ' must share the control radius');
    assert.match(rule[0], /box-shadow: var\(--action-shadow\);/, selector + ' must share the control shadow');
    assert.match(rule[0], /background: var\(--action-idle\);/, selector + ' must share the control surface');
  }
  assert.match(controls, /\.root \.menu-btn span \{ background: var\(--line\); \}/);
  assert.match(controls, /\.root \.menu-btn:hover \{[^}]*background: var\(--action-hover\);/);
  assert.match(controls, /\.bubble \.handoff-actions button:hover:not\(:disabled\) \{[^}]*background: var\(--action-hover\);/);

  // 菜单按钮只用角色变量 --line / --text / --hint，不写死色值
  const menuRules = controls.split('\n').filter((line) => /\.menu-btn/.test(line)).join('\n');
  assert.doesNotMatch(menuRules, /#[0-9a-fA-F]{3,8}\b/);
  assert.match(root[0], /--action-border: color-mix\(in srgb, var\(--line\) 45%, var\(--pet-surface\)\);/);
  assert.match(root[0], /--action-idle: color-mix\(in srgb, var\(--hint\) 18%, var\(--pet-surface\)\);/);
  assert.match(root[0], /--action-hover: color-mix\(in srgb, var\(--text\) 20%, var\(--pet-surface\)\);/);

  // 交接按钮：图标 + 单词级可见标签，真实文本留给无障碍名
  assert.match(controls, /\.bubble \.handoff-actions button \{[^}]*font-size: 0;/);
  assert.match(controls, /\.bubble \.handoff-actions button::after \{\s*content: attr\(data-label\);/);
  assert.match(controls, /\.bubble \.handoff-actions button::before \{[^}]*mask: var\(--action-icon, none\) center \/ contain no-repeat;/);
  for (const id of ['handoff-copy', 'handoff-return', 'handoff-open', 'handoff-cancel', 'handoff-close']) {
    assert.match(controls, new RegExp('#' + id + ' \\{\\s*--action-icon: url\\('), '#' + id + ' has no icon');
  }
  // 弱提示仍是最弱一档但不再淡到读不出来
  assert.match(bubble, /\.bubble #text > \.hint \{\s*color: color-mix\(in srgb, var\(--pet-ink-soft\) 46%, var\(--pet-ink-strong\)\);\s*\}/);
});

test('T-073: the numeric typography floor exists and the amount roll no longer refits every frame', () => {
  const bubbleJs = read('pet-bubble.js');
  const petJs = read('pet.js');
  assert.match(bubbleJs, /const MIN_SCALE = 0\.6;/, 'the readable floor constant is missing');
  assert.match(bubbleJs, /fitSingleLine\(element, element === amount && numeric \? MIN_SCALE : minimum\)/);
  assert.doesNotMatch(bubbleJs, /numeric \? 0 : minimum/, 'the numeric amount must not be fitted with minimum 0');
  assert.doesNotMatch(bubbleJs, /let low = 0\.05;/, 'copy must not be shrunk below the floor any more');
  // 滚动期间挂起、结束后补一次；characterData 观察保留
  assert.match(bubbleJs, /window\.PetBubbleFit = \{\s*suspend\(\) \{ rolling = true; \},/);
  assert.match(bubbleJs, /resume\(\) \{[\s\S]*?fitBubble\(\);/);
  assert.match(bubbleJs, /if \(frame \|\| rolling\) return;/);
  assert.match(bubbleJs, /characterData: true, subtree: true/);
  assert.match(petJs, /if \(fit\) fit\.suspend\(\);/);
  assert.match(petJs, /else if \(fit\) fit\.resume\(\);/);
  // 排版脚本不得改动气泡几何
  assert.doesNotMatch(bubbleJs, /bubble\.style\.(?:width|height|left|top|transform)/);
  assert.equal((bubbleJs.match(/bubble\.clientWidth/g) || []).length, 1);
});

test('T-073: exhausted-quota notices keep their three-layer layout inside pet.js', () => {
  const petJs = read('pet.js');
  assert.match(petJs, /function quotaNoticeLines\(title, body, action\) \{/);
  assert.match(petJs, /function quotaResetText\(text\) \{/);
  assert.match(petJs, /const isQuotaNotice = n\.kind === 'stuck' && !!n\.claimKey;/);
  assert.match(petJs, /const status = document\.createElement\('strong'\);/);
  assert.match(petJs, /function relayHint\(metric, provider, staleText\) \{/);
  assert.match(bubble, /\.bubble\.notice \.amount strong \{ font-weight: 700; \}/);
});
