'use strict';
/*
 * T-073 气泡排版行为回归（纯 node，无 Electron）
 *
 * 用 vm 载入 src/renderer/pet-bubble.js + 一套最小 mock DOM，直接对排版决策做行为断言：
 *   C  数值文本的可读下限（0.6）：到下限改换行 / 省略，不再缩到看不清
 *   A2 正文同样停在下限档，改为按行裁剪（省略号），完整文案留给 title
 *   A3/A4 交接按钮可见标签收敛到单词级，可访问名称保持完整
 *   C2 金额滚动期间不再每帧 fitBubble；滚动结束后补一次
 *   D1 气泡几何（轮廓 path / 锚点 / 包围盒）没有被排版逻辑改动
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const dir = path.join(__dirname, '..', 'src', 'renderer');
const read = (name) => fs.readFileSync(path.join(dir, name), 'utf8');
const bubbleSource = read('pet-bubble.js');
const petSource = read('pet.js');
const html = read('pet.html');
const bubbleCss = read('pet-bubble.css').replace(/\/\*[\s\S]*?\*\//g, '');
const petCss = read('pet.css').replace(/\/\*[\s\S]*?\*\//g, '');

const KEBAB = { 'font-size': 'fontSize', 'white-space': 'whiteSpace', 'line-height': 'lineHeight' };
const STYLE_KEYS = ['fontSize', 'whiteSpace', 'gap', 'lineHeight', 'left', 'top', 'width', 'height'];

function makeStyle(base) {
  const inline = new Map();
  const api = {
    removeProperty(key) { inline.delete(KEBAB[key] || key); },
    setProperty(key, value) { inline.set(KEBAB[key] || key, String(value)); },
    getPropertyValue(key) { return inline.get(KEBAB[key] || key) || ''; },
  };
  for (const key of STYLE_KEYS) {
    Object.defineProperty(api, key, {
      enumerable: true,
      get() { return inline.has(key) ? inline.get(key) : base[key]; },
      set(value) { inline.set(key, String(value)); },
    });
  }
  return api;
}

class DOMPoint {
  constructor(x = 0, y = 0) { this.x = x; this.y = y; }
  matrixTransform(m) {
    return new DOMPoint(m.a * this.x + m.c * this.y + m.e, m.b * this.x + m.d * this.y + m.f);
  }
}

/*
 * 最小 mock DOM。world.fill 决定「文字是否落在云朵轮廓里」：
 *   () => true  → 排版一次就通过
 *   () => false → 任何档位都放不下，用来验证下限与裁剪
 */
function createHarness() {
  const stats = { computed: 0, fill: 0, range: 0, fits: 0 };
  const world = { fill: () => true };
  const observers = [];
  const frames = new Map();
  let nextFrame = 1;

  function el(tag, opts = {}) {
    const base = {
      fontSize: '124px', whiteSpace: 'normal', lineHeight: '20px',
      left: '0px', top: '0px', width: '0px', height: '0px',
      ...(opts.base || {}),
    };
    const node = {
      tagName: tag,
      hidden: !!opts.hidden,
      dataset: {},
      attributes: {},
      textContent: opts.text || '',
      children: opts.children || [],
      _base: base,
      _available: opts.available || 0,
      _natural: opts.natural || 0,
      _offsetHeight: opts.offsetHeight || 0,
      _rects: opts.rects || null,
      _rect: opts.rect || null,
      _qs: opts.qs || {},
      _qsa: opts.qsa || {},
      classList: {
        _set: new Set(opts.classes || []),
        contains(name) { return this._set.has(name); },
        add(name) { this._set.add(name); },
        remove(name) { this._set.delete(name); },
      },
      setAttribute(key, value) { this.attributes[key] = String(value); },
      getAttribute(key) { return Object.prototype.hasOwnProperty.call(this.attributes, key) ? this.attributes[key] : null; },
      getBoundingClientRect() {
        return this._rect || { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
      },
      get clientWidth() { return this._available; },
      get scrollWidth() {
        const size = parseFloat(this.style.fontSize) || parseFloat(this._base.fontSize);
        return Math.round(this._natural * size / parseFloat(this._base.fontSize));
      },
      get offsetHeight() { return this._offsetHeight; },
      querySelector(selector) { return this._qs[selector] || null; },
      querySelectorAll(selector) { return this._qsa[selector] || []; },
    };
    node.style = makeStyle(base);
    node._computed = () => {
      stats.computed++;
      const s = node.style;
      return {
        whiteSpace: s.whiteSpace, fontSize: s.fontSize, lineHeight: s.lineHeight,
        left: s.left, top: s.top, width: s.width, height: s.height,
      };
    };
    return node;
  }

  const shape = {
    ownerSVGElement: {
      getScreenCTM: () => ({ inverse: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }) }),
    },
    isPointInFill(point) { stats.fill++; return world.fill(point); },
  };

  const lineRects = (width, height) => [{ left: 200, top: 200, right: 200 + width, bottom: 200 + height, width, height }];

  const label = el('div', { base: { fontSize: '68px', whiteSpace: 'nowrap', height: '40px' }, available: 300, natural: 200, offsetHeight: 40, rects: lineRects(200, 40) });
  const amount = el('div', { base: { fontSize: '124px', whiteSpace: 'nowrap', height: '60px' }, available: 300, natural: 200, offsetHeight: 60, rects: lineRects(200, 60) });
  const hint = el('div', { base: { fontSize: '54px', whiteSpace: 'normal', height: '40px' }, available: 300, natural: 200, offsetHeight: 40, rects: lineRects(200, 40) });
  const text = el('div', {
    children: [label, amount, hint],
    base: { left: '454px', top: '259px', width: '600px', height: '100px' },
  });
  const puff = el('div', { base: { fontSize: '44px', whiteSpace: 'nowrap' }, available: 450, natural: 200 });

  const buttons = [
    el('button', { text: '复制指令' }),
    el('button', { text: '已交回', hidden: true }),
    el('button', { text: '去验收', hidden: true }),
    el('button', { text: '取消' }),
    el('button', { text: '收起', hidden: true }),
  ];
  const actions = el('div', { qsa: { button: buttons } });

  const handoffLines = ['handoff-detail', 'handoff-heading', 'handoff-target'].map((id) =>
    el('div', { base: { fontSize: '50px', height: '40px' }, offsetHeight: 40, rects: lineRects(200, 40) }));
  const handoff = el('div', { base: { left: '454px', top: '259px', width: '600px', height: '120px' } });
  const progress = el('div', { rect: { left: 200, top: 300, right: 400, bottom: 310, width: 200, height: 10 } });

  const bubble = el('div', { classes: ['open'], available: 1026, qs: { '.bshape': shape, '.handoff-shape': shape } });
  const root = el('div');

  const byId = {
    bubble, text, 'handoff-message': handoff, root,
    'handoff-bar': progress,
    'handoff-heading': handoffLines[1], 'handoff-detail': handoffLines[0], 'handoff-target': handoffLines[2],
    'puff-text': puff,
  };

  const document = {
    getElementById: (id) => byId[id] || null,
    querySelector: (selector) => (selector === '.handoff-actions' ? actions : null),
    createRange() {
      stats.range++;
      const range = {
        _node: null,
        selectNodeContents(node) { this._node = node; },
        getClientRects() { return this._node && this._node._rects ? this._node._rects : []; },
      };
      return range;
    },
    fonts: { ready: Promise.resolve() },
  };

  class MutationObserver {
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe(target, options) { this.target = target; this.options = options; }
  }
  class ResizeObserver {
    constructor(callback) { this.callback = callback; }
    observe() {}
  }

  const requestAnimationFrame = (fn) => { const id = nextFrame++; frames.set(id, fn); return id; };
  const cancelAnimationFrame = (id) => { frames.delete(id); };
  const getComputedStyle = (node) => node._computed();

  const handlers = new Map();
  const window = { pet: { on: (name, fn) => handlers.set(name, fn) } };

  const context = vm.createContext({
    window, document, getComputedStyle, requestAnimationFrame, cancelAnimationFrame,
    MutationObserver, ResizeObserver, DOMPoint,
  });
  vm.runInContext(bubbleSource, context);

  function notify(kind) {
    for (const observer of observers) {
      if (!observer.options) continue;
      if (kind === 'characterData' && !observer.options.characterData) continue;
      if (kind === 'attributes' && !observer.options.attributes) continue;
      observer.callback([], observer);
    }
  }
  function flushFrames() {
    const pending = [...frames.values()];
    frames.clear();
    for (const fn of pending) fn(0);
    return pending.length;
  }
  function setText(node, value) {
    node.textContent = value;
    notify('characterData');
  }
  function setClass(node, name, on) {
    if (on) node.classList.add(name); else node.classList.remove(name);
    notify('attributes');
  }

  return {
    stats, world, nodes: { label, amount, hint, text, puff, bubble, actions, buttons, handoff, progress, root },
    window, handlers, notify, flushFrames, setText, setClass,
    settle: async () => { await Promise.resolve(); await Promise.resolve(); flushFrames(); },
  };
}

// ---------------------------------------------------------------- C

test('C: a numeric amount stops at the 0.6 floor and wraps instead of shrinking further', () => {
  const h = createHarness();
  const { amount } = h.nodes;
  // 需要的缩放比 (300-1)/900 ≈ 0.33，远低于下限；旧实现会把字号压到 ~41px。
  amount._natural = 900;
  h.setText(amount, '¥123,456,789.00');
  h.flushFrames();

  const base = 124;
  const size = parseFloat(amount.style.fontSize);
  assert.ok(Number.isFinite(size), 'the amount must have been scaled');
  assert.ok(Math.abs(size - base * 0.6) < 0.01, `numeric floor broken: ${size}px (want ${base * 0.6}px)`);
  assert.equal(amount.style.whiteSpace, 'normal', 'at the floor the amount wraps instead of shrinking');
});

test('C: an amount that fits above the floor is still scaled to fit and stays on one line', () => {
  const h = createHarness();
  const { amount } = h.nodes;
  amount._natural = 400; // (300-1)/400 ≈ 0.7475 > 0.6
  h.setText(amount, '¥12.34');
  h.flushFrames();

  const size = parseFloat(amount.style.fontSize);
  assert.ok(size > 124 * 0.6 && size < 124, `expected a fit between the floor and the base, got ${size}px`);
  assert.notEqual(amount.style.whiteSpace, 'normal', 'a fitting amount must stay nowrap');
});

test('C: the compact puff keeps one line at the floor and lets CSS ellipsis do the rest', () => {
  const h = createHarness();
  const { puff, bubble } = h.nodes;
  puff._natural = 900;
  h.setClass(bubble, 'compact', true);
  h.flushFrames();

  const size = parseFloat(puff.style.fontSize);
  assert.ok(Math.abs(size - 44 * 0.6) < 0.01, `puff floor broken: ${size}px`);
  assert.notEqual(puff.style.whiteSpace, 'normal', 'the one-line puff must not wrap into the clipped cloud');
});

test('C: the numeric floor is a real constant and no longer passes minimum=0', () => {
  assert.match(bubbleSource, /const MIN_SCALE = 0\.6;/);
  assert.doesNotMatch(bubbleSource, /numeric \? 0 : minimum/, 'the amount must not be fitted with minimum 0 any more');
  assert.match(bubbleSource, /element === amount && numeric \? MIN_SCALE : minimum/);
});

// ---------------------------------------------------------------- A2

test('A2: copy that cannot fit stops at the 0.6 tier and is line-clamped, never shrunk below it', () => {
  const h = createHarness();
  h.world.fill = () => false; // 任何档位都放不下
  h.setText(h.nodes.amount, '很长很长很长很长很长很长很长很长很长很长很长很长很长的正文');
  h.flushFrames();

  const { label, amount, hint, text } = h.nodes;
  for (const [node, base] of [[label, 68], [amount, 124], [hint, 54]]) {
    const size = parseFloat(node.style.fontSize);
    assert.ok(Math.abs(size - base * 0.6) < 0.01, `line must stay at the 0.6 tier, got ${size}px for base ${base}px`);
  }
  // 下限字号下仍放不下 → 交给 limitExtremeCopy 按行裁剪（CSS -webkit-line-clamp 提供省略号）
  const clamped = [label, amount, hint].filter((node) => node.style.getPropertyValue('--bubble-lines'));
  assert.ok(clamped.length > 0, 'unfittable copy must be line-clamped instead of shrunk to 0.05');
  assert.ok(text.title.length > 0, 'the full copy must stay reachable through the bubble title');
  assert.doesNotMatch(bubbleSource, /let low = 0\.05;/, 'the sub-floor binary search must be gone');
});

// ---------------------------------------------------------------- A3 / A4

test('A3/A4: handoff buttons show a word-level label while keeping the full accessible name', async () => {
  const h = createHarness();
  await h.settle();
  const expected = {
    '复制指令': '复制',
    '已交回': '交回',
    '去验收': '验收',
    '取消': '取消',
    '收起': '收起',
  };
  for (const button of h.nodes.buttons) {
    assert.equal(button.getAttribute('aria-label'), button.textContent, 'the accessible name must stay the full copy');
    assert.equal(button.dataset.label, expected[button.textContent], 'the visible label must be the short word');
    assert.ok(button.dataset.label.length <= 4 || button.dataset.label.includes('\n'), 'visible labels must stay word-level');
  }
  assert.equal(String(h.nodes.actions.dataset.count), '2', 'only the visible buttons are counted');

  // 「复制给原 AI」换行成两行短词；复制完成后切到「已复制」。
  h.setText(h.nodes.buttons[0], '复制给原 AI');
  h.flushFrames();
  assert.equal(h.nodes.buttons[0].getAttribute('aria-label'), '复制给原 AI');
  assert.equal(h.nodes.buttons[0].dataset.label, '复制给\n原 AI');
  h.setText(h.nodes.buttons[0], '已复制');
  h.flushFrames();
  assert.equal(h.nodes.buttons[0].getAttribute('aria-label'), '已复制');
  assert.equal(h.nodes.buttons[0].dataset.label, '已复制');
});

// ---------------------------------------------------------------- C2

test('C2: text changes during the amount roll do not refit every frame, and the end state is refit once', async () => {
  const h = createHarness();
  await h.settle();
  h.flushFrames();
  const { amount } = h.nodes;
  const fit = h.window.PetBubbleFit;
  assert.ok(fit && typeof fit.suspend === 'function' && typeof fit.resume === 'function',
    'pet-bubble.js must expose the roll gate');

  // 滚动开始：已排过一次（由 setLines 的文本变更触发）
  h.setText(amount, '¥100.00');
  h.flushFrames();
  const atStart = h.stats.computed;
  assert.ok(atStart > 0, 'the roll must start from one fitted layout');

  fit.suspend();
  // 700ms @ 60fps ≈ 42 帧，每帧都改写 #l2 的文本
  const FRAMES = 42;
  for (let i = 1; i <= FRAMES; i++) {
    h.setText(amount, '¥' + (100 - i).toFixed(2));
    h.flushFrames();
  }
  const during = h.stats.computed - atStart;
  assert.equal(during, 0, `no layout pass may run during the roll, got ${during} getComputedStyle calls`);

  // 滚动结束：必须补一次
  fit.resume();
  const after = h.stats.computed - atStart;
  assert.ok(after > 0, 'the final number must be refitted once the roll ends');
  assert.ok(after <= 3, `the end-of-roll refit must be a single pass, got ${after} getComputedStyle calls`);

  // 对照：同一个 mock 若不挂起，42 帧就会排 42 次（证明断言不是空转）
  const control = createHarness();
  await control.settle();
  control.flushFrames();
  control.setText(control.nodes.amount, '¥100.00');
  control.flushFrames();
  const controlStart = control.stats.computed;
  for (let i = 1; i <= FRAMES; i++) {
    control.setText(control.nodes.amount, '¥' + (100 - i).toFixed(2));
    control.flushFrames();
  }
  const controlDuring = control.stats.computed - controlStart;
  assert.ok(controlDuring >= FRAMES * 3,
    `the mock must be able to reproduce per-frame refits, got ${controlDuring}`);
  assert.ok(controlDuring > during * 10, 'gating must remove the per-frame passes');
});

test('C2: suspend/resume is idempotent and resume outside a roll is a no-op', async () => {
  const h = createHarness();
  await h.settle();
  h.flushFrames();
  const fit = h.window.PetBubbleFit;
  const before = h.stats.computed;
  fit.resume();
  assert.equal(h.stats.computed, before, 'resume without suspend must not refit');
  fit.suspend();
  fit.suspend();
  fit.resume();
  fit.resume();
  assert.equal(h.stats.computed, before + 3, 'only the first resume refits');
});

test('C2: pet.js brackets the roll with suspend/resume and keeps the 700ms cubic easing and format', () => {
  assert.match(petSource, /const fit = window\.PetBubbleFit;/);
  assert.match(petSource, /if \(fit\) fit\.suspend\(\);/);
  assert.match(petSource, /if \(k < 1\) requestAnimationFrame\(step\); else if \(fit\) fit\.resume\(\);/);
  assert.match(petSource, /version !== rollVersion \|\| bubbleMode !== 'info'\) \{ if \(fit\) fit\.resume\(\); return; \}/,
    'an aborted roll must release the gate');
  // 观感不变：700ms、三次方缓出、fmtMoney 格式化
  assert.match(petSource, /const k = Math\.min\(1, \(t - t0\) \/ 700\), e = 1 - Math\.pow\(1 - k, 3\);/);
  assert.match(petSource, /l2\.textContent = fmtMoney\(from \+ \(target - from\) \* e, roll\.cur\);/);
  // characterData 观察不能被整体删掉
  assert.match(bubbleSource, /characterData: true, subtree: true/);
});

// ---------------------------------------------------------------- B1 / B2

function loadPetHelpers() {
  const start = petSource.indexOf('  function quotaResetText(text) {');
  const end = petSource.indexOf('  function showNotice(n) {');
  assert.ok(start > 0 && end > start, 'quota notice helpers missing');
  const relayStart = petSource.indexOf('  function relayHint(metric, provider, staleText) {');
  const relayEnd = petSource.indexOf('  function currentHarness() {');
  assert.ok(relayStart > 0 && relayEnd > relayStart, 'relayHint missing');
  const ctx = vm.createContext({ quotaHostname: (p) => 'host:' + p.id });
  vm.runInContext(
    petSource.slice(start, end) + '\n' + petSource.slice(relayStart, relayEnd) +
    '\nglobalThis.api = { quotaResetText, quotaNoticeLines, relayHint };',
    ctx,
  );
  return ctx.api;
}

// vm 里的对象来自另一个 realm，deepEqual 会因原型不同而失败；统一拍平后再比。
const plain = (value) => JSON.parse(JSON.stringify(value));

test('B1: exhausted-quota notices become source / status + recovery / action, and unknown copy falls back', () => {
  const { quotaNoticeLines, quotaResetText } = loadPetHelpers();
  const action = '点击停止提醒';

  const credits = quotaNoticeLines('🍗 Codex 5小时用完了',
    '5小时用完了。还有 12.5 credits 可以顶上（继续跑会消耗 credits）；或者5h12m后自动重置。', action);
  assert.deepEqual(plain(credits), [
    { t: 'Codex', s: 'A', w: true },
    { t: '5 小时额度已用完', recoveryLines: ['可用 12.5 credits 继续运行', '5 小时 12 分钟后重置'], s: 'S', w: true },
    { t: action, s: 'C', w: true },
  ]);

  const zcode = quotaNoticeLines('🍗 智谱 GLM 5小时用完了',
    '5小时用完了。ZCode 端内闲时会发「重置机会」，留意输入框右下角的重置提示，点一下立即回满；没有的话等下个周期自动重置。', action);
  assert.equal(zcode[0].t, '智谱 GLM');
  assert.deepEqual(plain(zcode[1].recoveryLines), ['ZCode 闲时发重置机会', '点输入框右下角提示即回满', '下个周期自动重置']);

  const again = quotaNoticeLines('🍗 Claude 5小时又用完了', '5小时用完了，2天3h后自动重置。', action);
  assert.equal(again[1].t, '5 小时额度又用完了');
  assert.deepEqual(plain(again[1].recoveryLines), ['2 天 3 小时后重置']);

  const reminder = quotaNoticeLines('🍗 Codex 5小时还没额度', '5小时用完了，30m后自动重置。', action);
  assert.equal(reminder[0].t, 'Codex');
  assert.equal(reminder[1].t, '5 小时额度已用完');
  assert.deepEqual(plain(reminder[1].recoveryLines), ['30 分钟后重置']);

  // 历史提醒 / 别的通知类型对不上时必须原样回退，不能编造结构
  assert.equal(quotaNoticeLines('【公告】DeepSeek 高峰时段说明', '今日 08:00–12:00 为高峰时段。', action), null);
  assert.equal(quotaNoticeLines('🍗 Codex 5小时用完了', '完全不同的正文', action), null);
  assert.equal(quotaNoticeLines('🍗 Codex 5小时用完了', '5小时用完了，5h后自动重置。', action)[0].t, 'Codex');

  assert.equal(quotaResetText('等下个周期自动重置。'), '下个周期自动重置');
  assert.equal(quotaResetText('5h后自动重置'), '5 小时后重置');
  assert.equal(quotaResetText('任意文案'), '任意文案');
});

test('B1: only stuck claims with a claimKey take the condensed layout; the click hint is shortened', () => {
  assert.match(petSource, /const isQuotaNotice = n\.kind === 'stuck' && !!n\.claimKey;/);
  assert.match(petSource, /\(isQuotaNotice && quotaNoticeLines\(title, body, action\)\) \|\|/);
  assert.match(petSource, /isQuotaNotice \? '点击停止提醒' : '点一下气泡 = 已领取，停止提醒'/);
  // 状态行加粗、恢复途径保持常规字重，且都留在 DOM 文本里
  assert.match(petSource, /const status = document\.createElement\('strong'\);/);
  assert.match(petSource, /copy\.append\(status, '\\n' \+ ln\.recoveryLines\.join\('\\n'\)\);/);
  assert.match(bubbleCss, /\.bubble\.notice \.amount strong \{ font-weight: 700; \}/);
  assert.match(bubbleCss, /\.bubble\.notice \.amount \{[^}]*white-space: pre-line;/);
});

test('B2: both relay quota pages share one hint built from the settings-page relayMetric fields', () => {
  const { relayHint } = loadPetHelpers();
  const provider = { id: 'p1' };
  // 逐字保持 scripts/test-data.js 钉住的「当前路由页」文案（Gemini CLI 那一组断言），
  // 再让「后台额度页」复用同一个拼法，同一来源翻页时提示不再变样。
  assert.equal(relayHint({ kind: 'balance', label: '余额', value: 12.3, hint: '账户余额' }, provider, ''),
    '账户余额 · host:p1');
  assert.equal(relayHint({ kind: 'used', label: '累计已用', value: 7, hint: '该站不提供剩余余额' }, provider, ''),
    '累计已用 · host:p1 · 该站不提供剩余余额');
  assert.equal(relayHint({ kind: 'unknown', label: '账户余额', value: null, hint: '需配置系统访问令牌＋用户 ID；API Key 无法查询账户余额' }, provider, ''),
    'host:p1');
  assert.equal(relayHint({ kind: 'balance', label: '余额', value: 12.3, hint: '账户余额' }, provider, '刷新失败（限流），沿用最近值'),
    '账户余额 · host:p1 · 刷新失败（限流），沿用最近值');
  // 不可查询时用设置页同一个指标名，不再自造「余额不可查询」
  assert.match(petSource, /: metric\.label \+ '不可查询'/);
  assert.doesNotMatch(petSource, /'余额不可查询'/);
  // 两个分支都走 relayHint，不再各拼各的
  assert.match(petSource, /\{ t: relayHint\(metric, p, staleText\), s: 'C', w: true \}/);
  assert.match(petSource, /\{ t: staleText \|\| relayHint\(metric, p, ''\), s: 'C', w: true \}/);
});

// ---------------------------------------------------------------- D1 几何

test('D1: bubble outline, anchors and box are untouched by the typography work', () => {
  assert.ok(html.includes('M 827 248 A 373 232 0 1 0 81 246 A 373 232 0 0 0 301 465 A 57 32 10 0 0 413 484 A 373 232 0 0 0 827 248 Z'),
    'cloud path changed');
  assert.match(petCss, /\.bubble \{[^}]*aspect-ratio: 1026\/700/);
  assert.match(petCss, /\.text \{[^}]*left: 44\.25%;[^}]*top: 37%;/);
  assert.match(petCss, /\.handoff-content \{[^}]*left: 44\.25%;[^}]*top: 37%;/);
  // 排版脚本只读包围盒宽度换算 --u，从不写气泡尺寸
  const reads = bubbleSource.match(/bubble\.clientWidth/g) || [];
  assert.equal(reads.length, 1, 'bubble.clientWidth must only be read once (unit = width / 1026)');
  assert.match(bubbleSource, /const unit = bubble\.clientWidth \/ 1026;/);
  assert.doesNotMatch(bubbleSource, /bubble\.style\.(?:width|height|left|top|transform)/,
    'the fitting code must never write bubble geometry');
  assert.doesNotMatch(bubbleSource, /window\.pet\.send\('pet:box'/, 'the fitting code must not report a new box');
  // 命中测试与穿透不在本文件里被改动
  assert.match(bubbleCss, /\.root\.left \.bubble \.handoff-actions button \{[^}]*scaleX\(-1\)/);
});

// ---------------------------------------------------------------- T-091
// 样式令牌 / reduced-motion / filter 过渡的源码契约（只追加，上面任何断言未改动）

test('T-091: no bare white/black color keyword survives in the pet stylesheets', () => {
  // test-pet-visual.js 的守卫只抓 hex/rgb，具名关键字（white/black）是盲区 —— 这里补齐。
  // (?![\w-]) 放过 white-space 这类属性名；(?:^|[^-\w]) 要求前面不是标识符的一部分。
  const bare = /(?:^|[^-\w])(?:white|black)(?![\w-])/;
  assert.doesNotMatch(petCss, bare, 'pet.css still uses a bare white/black color keyword');
  assert.doesNotMatch(bubbleCss, bare, 'pet-bubble.css still uses a bare white/black color keyword');
});

test('T-091: no transition targets the filter property anywhere in pet.css', () => {
  // 过渡 filter 不是合成器属性，每一帧都要重栅格化整张 SVG（T-056 透明置顶窗的硬规矩的延伸）
  assert.doesNotMatch(petCss, /transition\s*:[^;{}]*[\s:]filter\b/, 'transitioning filter re-rasterizes the whole SVG every frame');
  // 光晕本体保留：只去掉过渡，hover 仍有一次静态 drop-shadow（观感主体不变）
  assert.match(petCss, /\.bubble \.halo \{[^}]*filter: drop-shadow\(0 3px 8px var\(--pet-halo\)\)/,
    'the hover halo must survive on the overlay layer, not on the svg');
  assert.doesNotMatch(petCss, /\.bubble\.open:hover > svg \{[^}]*filter/,
    'the svg itself must no longer carry the hover drop-shadow filter');
});

test('T-091: the reduced-motion block covers text, cloud parts, puff and menu button', () => {
  const start = petCss.lastIndexOf('@media (prefers-reduced-motion: reduce)');
  assert.ok(start > 0, 'the trailing reduced-motion block must exist');
  const block = petCss.slice(start);
  // .bshape/.b1/.b2 在 no-preference 守卫之外无条件生效，必须在 reduce 块显式关掉
  for (const [name, re] of [
    ['.text', /\.text(?![\w-])/],
    ['.text.fade (tfade)', /\.text\.fade/],
    ['.bshape', /\.bshape(?![\w-])/],
    ['.b1', /\.b1(?![\w-])/],
    ['.b2', /\.b2(?![\w-])/],
    ['.puff', /\.puff(?![\w-])/],
    ['.puff-text', /\.puff-text(?![\w-])/],
    ['.menu-btn', /\.menu-btn(?![\w-])/],
  ]) {
    assert.ok(re.test(block), `reduced-motion must also cover ${name}`);
  }
});

test('T-091: every var(--x) in the pet stylesheets is defined in tokens.css, locally, or injected with a fallback', () => {
  // 照 test-settings-visual.js 的做法；缺定义的变量会静默失效，颜色/时长回落到初始值
  const defined = new Set([...read('tokens.css').matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)].map((m) => m[1]));
  const sheets = petCss + bubbleCss;
  const local = new Set([...sheets.matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)].map((m) => m[1]));
  const used = new Set([...sheets.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)/g)].map((m) => m[1]));
  assert.ok(used.size > 0, 'the pet stylesheets must reference tokens at all');
  // pet.js / pet-bubble.js 运行时注入、CSS 引用处均带兜底值的变量，不在令牌体系内
  local.add('--pad');
  local.add('--bubble-lines');
  const missing = [...used].filter((name) => !defined.has(name) && !local.has(name)).sort();
  assert.deepEqual(missing, [], 'these variables resolve to nothing and silently break styling');
});

test('T-091: handoff buttons keep searchable text nodes behind the font-size:0 label scheme', () => {
  // 可见标签是 ::after(attr(data-label))（font-size:0 隐藏真实文本），但真实文本节点
  // 必须留在 DOM 里供 Ctrl+F / 文本选择检索；完整可访问名由 aria-label 承载（A3/A4 已断言）
  for (const label of ['复制指令', '已交回', '去验收', '取消', '收起']) {
    assert.ok(html.includes('>' + label + '</button>'), `the ${label} button must keep its real text node`);
  }
  assert.match(bubbleCss, /\.bubble \.handoff-actions button::after \{\s*content: attr\(data-label\);/,
    'the visible label must keep coming from data-label via ::after');
  assert.match(bubbleCss, /font-size: 0;/, 'the font-size:0 hiding scheme must stay as-is');
});

test('T-091: no infinite animation, persistent timer, backdrop-filter or will-change added', () => {
  for (const [name, text] of [['pet.css', petCss], ['pet-bubble.css', bubbleCss]]) {
    assert.doesNotMatch(text, /\binfinite\b/, name + ' must not add infinite animations');
    assert.doesNotMatch(text, /backdrop-filter|will-change/, name + ' must not add backdrop-filter/will-change');
  }
  assert.doesNotMatch(bubbleSource, /setInterval\(/, 'pet-bubble.js must not add a persistent timer');
});

// ---------------------------------------------------------------- T-114
// 台词按「宿主 id → 宿主 look」回退 + 五个 portraitOnly 角色的内置梗（只追加，上面任何断言未改动）

function loadQuips() {
  const start = petSource.indexOf('  const QUIPS = {');
  const end = petSource.indexOf('  const PEAK_TEXT');
  assert.ok(start > 0 && end > start, 'QUIPS block missing');
  const ctx = vm.createContext({});
  vm.runInContext(petSource.slice(start, end) + '\nglobalThis.QUIPS = QUIPS;', ctx);
  return ctx.QUIPS;
}

function loadQuipPool() {
  const start = petSource.indexOf('  function quipPool(');
  const end = petSource.indexOf('  function randomLines(');
  assert.ok(start > 0 && end > start, 'quipPool helper missing');
  const ctx = vm.createContext({});
  vm.runInContext(petSource.slice(start, end) + '\nglobalThis.quipPool = quipPool;', ctx);
  return ctx.quipPool;
}

test('T-114: the five portraitOnly characters each have their own built-in quips', () => {
  const QUIPS = loadQuips();
  for (const id of ['minimax', 'mimo', 'hy', 'llama', 'mistral']) {
    const lines = QUIPS[id];
    assert.ok(Array.isArray(lines) && lines.length >= 5, `${id} must have at least 5 quips`);
    assert.equal(new Set(lines).size, lines.length, `${id} quips must not repeat`);
    for (const line of lines) {
      assert.equal(typeof line, 'string', `${id} quip must be a string`);
      assert.ok(line.length >= 4 && line.length <= 40, `${id} quip length out of range: ${line.length}「${line}」`);
      assert.doesNotMatch(line, /["'“”]/, `${id} quip must not carry quotes`);
    }
  }
});

test('T-114: quipPool falls back to the host look when the host has no own lines', () => {
  const quipPool = loadQuipPool();
  const data = { characters: [{ id: 'minimax-code', name: 'MiniMax Code', look: 'minimax' }], quips: {} };
  const quips = { minimax: ['海螺本螺，视频出圈'] };
  assert.deepEqual(plain(quipPool(data, 'minimax-code', quips)), ['海螺本螺，视频出圈'],
    'a dynamic tool with no own lines must borrow its look role quips');
});

test('T-114: quipPool prefers the host own lines over the look, and dedups overlaps', () => {
  const quipPool = loadQuipPool();
  // 宿主自己有内置与生成：用宿主自己的，不掺 look 的。
  const own = quipPool(
    { characters: [{ id: 'tool', look: 'minimax' }], quips: { tool: ['我自己的生成'], minimax: ['look 生成'] } },
    'tool',
    { tool: ['我自己的内置'], minimax: ['look 内置'] },
  );
  assert.deepEqual(plain(own), ['我自己的内置', '我自己的生成'], 'host own lines must win over look lines');
  // 宿主没有内置、生成与 look 内置重复时，去重后只保留一次。
  const dedup = quipPool(
    { characters: [{ id: 'tool', look: 'minimax' }], quips: { tool: ['重复句', 'gen独有'] } },
    'tool',
    { minimax: ['重复句', 'look独有'] },
  );
  assert.deepEqual(plain(dedup), ['重复句', 'look独有', 'gen独有'], 'host/look overlap must be deduped');
});
