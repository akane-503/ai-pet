'use strict';
/*
 * T-070 设置页视觉与行为回归（纯 node，不起 Electron）
 *
 * 断言四组不变量：
 *   A. 设置页接入设计令牌：tokens.css 顺序在 settings.css 之前、settings.css 零裸色值、
 *      无影子 :root、无旧紫色死 fallback，并且**引用的每个 var(--x) 都在 tokens.css 里有定义**
 *      （缺变量会让颜色静默变黑/变透明，这条是最容易漏的回归）。
 *   B. 立绘预览懒加载 + 分档：未进入视口不设 src；进入后 src 指向 assets/characters/tiers 档位文件；
 *      自定义图片原样使用。
 *   C. #n-list 增量更新：相同数据推送两次不重建 DOM（用 vm + mock DOM 做行为断言）。
 *   D. 不新增 infinite 动画 / backdrop-filter / will-change。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const RENDERER = path.join(__dirname, '..', 'src', 'renderer');
const read = (name) => fs.readFileSync(path.join(RENDERER, name), 'utf8');
const settingsHtml = read('settings.html');
const settingsCssRaw = read('settings.css');
const settingsJs = read('settings.js');
const tokensRaw = read('tokens.css');
const portraitTier = require('../src/shared/portrait-tier.js');

const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const settingsCss = strip(settingsCssRaw);
const tokens = strip(tokensRaw);

/* ------------------------------------------------------------------ *
 * 最小 mock DOM：只覆盖 settings.js 的立绘预览与消息列表真正用到的接口。
 * 所有会改动树的动作都记进 MUTATIONS，用来断言「一个 DOM 都没碰」。
 * ------------------------------------------------------------------ */
function makeDom() {
  const MUTATIONS = [];
  let created = 0;

  class TextNode {
    constructor(text) { this.text = String(text); this.parentNode = null; }
    get textContent() { return this.text; }
  }

  class El {
    constructor(tag) {
      this.tagName = String(tag).toLowerCase();
      this._kids = [];
      this._text = '';
      this.parentNode = null;
      this._class = '';
      this._data = {};
      this.href = '';
      this.src = '';
      this.alt = '';
      this.width = 0;
      this.height = 0;
      this.hidden = false;
    }
    get dataset() { return this._data; }
    get childNodes() { return this._kids; }
    get children() { return this._kids.filter((k) => k instanceof El); }
    get className() { return this._class; }
    set className(v) { if (this._class !== v) { this._class = v; MUTATIONS.push(['class', this]); } }
    get classList() {
      const self = this;
      const list = () => String(self._class).split(/\s+/).filter(Boolean);
      return {
        contains: (c) => list().includes(c),
        add(c) { if (!list().includes(c)) self.className = list().concat(c).join(' '); },
        remove(c) { if (list().includes(c)) self.className = list().filter((x) => x !== c).join(' '); },
        toggle(c, on) {
          const want = on === undefined ? !list().includes(c) : !!on;
          if (want) this.add(c); else this.remove(c);
          return want;
        },
      };
    }
    get textContent() {
      if (this._kids.length) return this._kids.map((k) => k.textContent).join('');
      return this._text;
    }
    set textContent(v) {
      for (const k of this._kids) k.parentNode = null;
      this._kids = [];
      this._text = String(v);
      MUTATIONS.push(['text', this]);
    }
    appendChild(node) {
      if (node.parentNode) node.parentNode.removeChild(node);
      node.parentNode = this;
      this._kids.push(node);
      MUTATIONS.push(['append', this, node]);
      return node;
    }
    insertBefore(node, ref) {
      if (node.parentNode) node.parentNode.removeChild(node);
      node.parentNode = this;
      const at = ref ? this._kids.indexOf(ref) : -1;
      if (at < 0) this._kids.push(node); else this._kids.splice(at, 0, node);
      MUTATIONS.push(['insert', this, node]);
      return node;
    }
    removeChild(node) {
      const at = this._kids.indexOf(node);
      if (at >= 0) { this._kids.splice(at, 1); node.parentNode = null; MUTATIONS.push(['removeChild', this, node]); }
      return node;
    }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  }

  const document = {
    createElement(tag) { created += 1; MUTATIONS.push(['create', tag]); return new El(tag); },
    createTextNode(text) { return new TextNode(text); },
  };
  return { El, TextNode, document, MUTATIONS, createdCount: () => created };
}

/** 从 settings.js 里切出一段自包含源码，交给 vm 执行（避免整份脚本的初始化依赖）。 */
function slice(startAnchor, endAnchor) {
  const from = settingsJs.indexOf(startAnchor);
  const to = settingsJs.indexOf(endAnchor, from);
  assert.ok(from >= 0, '切片起点不存在：' + startAnchor);
  assert.ok(to > from, '切片终点不存在：' + endAnchor);
  return settingsJs.slice(from, to);
}

const PREVIEW_START = '  // 预览立绘按 CSS 实际尺寸';
const PREVIEW_END = "  $('#preview').addEventListener(";
const IMGFOR_START = '  function imgFor(id) {';
const NOTIF_START = '  // ---------- Notifications ----------';
const NOTIF_END = "  $('#n-list').addEventListener(";

/* ------------------------------------------------------------------ *
 * A. 令牌接入
 * ------------------------------------------------------------------ */
test('settings.html 先链接 tokens.css，再链接 settings.css', () => {
  const links = [...settingsHtml.matchAll(/<link[^>]*rel="stylesheet"[^>]*href="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(links.includes('tokens.css'), 'settings.html 没有链接 tokens.css');
  assert.ok(links.includes('settings.css'), 'settings.html 没有链接 settings.css');
  assert.ok(links.indexOf('tokens.css') < links.indexOf('settings.css'),
    'tokens.css 必须排在 settings.css 之前，否则 settings.css 的覆盖会赢');
});

test('settings.html 在 settings.js 之前载入 portrait-tier 解析器', () => {
  const scripts = [...settingsHtml.matchAll(/<script[^>]*src="([^"]+)"/g)].map((m) => m[1]);
  const tier = scripts.findIndex((s) => s.includes('portrait-tier.js'));
  const settings = scripts.indexOf('settings.js');
  assert.ok(tier >= 0, 'settings.html 没有载入 portrait-tier.js');
  assert.ok(tier < settings, 'portrait-tier.js 必须在 settings.js 之前');
});

test('settings.css 不再声明影子 :root，也不再写旧紫色死 fallback', () => {
  assert.doesNotMatch(settingsCss, /:root\s*\{/, 'settings.css 不应再声明 :root（颜色一律由 tokens.css 供给）');
  assert.doesNotMatch(settingsCssRaw, /#66547d/i, '旧紫色 fallback var(--line,#66547d) 必须删除');
  assert.doesNotMatch(settingsCssRaw, /rgba\(255,\s*255,\s*255,\s*\.?72\)/i, '旧紫色 fallback var(--card,rgba(255,255,255,.72)) 必须删除');
  assert.doesNotMatch(settingsCss, /var\(--[a-z-]+,\s*(#|rgba?\()/i, 'settings.css 不应再出现带色值兜底的 var()');
});

test('settings.css 零裸色值：颜色一律走令牌', () => {
  const offenders = [];
  settingsCss.split('\n').forEach((line, i) => {
    if (/#[0-9a-fA-F]{3,8}\b/.test(line)) offenders.push(`${i + 1}: ${line.trim()}`);
    if (/\brgba?\s*\(/.test(line)) offenders.push(`${i + 1}: ${line.trim()}`);
    // 具名颜色只允许出现在 white-space 之类的属性名里，不能当颜色值用
    if (/(?:^|[\s:,(])(white|black)\s*(?:[;,)])/.test(line)) offenders.push(`${i + 1}: ${line.trim()}`);
  });
  assert.deepEqual(offenders, [], 'settings.css 仍有裸色值');
});

test('settings.css 引用的每个 var(--x) 都在 tokens.css 里有定义（缺变量会让颜色静默失效）', () => {
  const defined = new Set([...tokens.matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)].map((m) => m[1]));
  const used = new Set([...settingsCss.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)/g)].map((m) => m[1]));
  assert.ok(used.size > 0, 'settings.css 一个令牌都没引用，断言失去意义');
  const missing = [...used].filter((name) => !defined.has(name)).sort();
  assert.deepEqual(missing, [], '这些变量在 tokens.css 里找不到定义，颜色会静默变黑/变透明');
});

test('settings.css 的圆角与尺寸走既有令牌刻度，不再自造 --r / --h', () => {
  assert.doesNotMatch(settingsCss, /var\(--r\)/, '--r 应改用 --radius-lg');
  assert.doesNotMatch(settingsCss, /var\(--h\)/, '--h 应改用令牌间距刻度');
  assert.doesNotMatch(settingsCss, /--r\s*:|--h\s*:/, 'settings.css 不应再自定义 --r / --h');
  assert.match(settingsCss, /var\(--radius-lg\)/);
  assert.match(settingsCss, /calc\(var\(--space-4\) \* 2\)/);
});

test('settings.css 保留 prefers-reduced-motion 关闭动效的行为', () => {
  assert.match(settingsCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(settingsCss, /transition:\s*none\s*!important/);
});

test('settings.css 不新增 infinite 动画、backdrop-filter、will-change', () => {
  assert.doesNotMatch(settingsCss, /\binfinite\b/);
  assert.doesNotMatch(settingsCss, /backdrop-filter/);
  assert.doesNotMatch(settingsCss, /will-change/);
  assert.doesNotMatch(settingsCss, /@keyframes/);
});

/* ------------------------------------------------------------------ *
 * B. 立绘预览懒加载 + 分档
 * ------------------------------------------------------------------ */
function runPreview({ withObserver = true, customImages = {}, characters, dpr = 1 } = {}) {
  const dom = makeDom();
  const box = new dom.El('div');
  const observed = [];
  let instance = null;
  class MockIntersectionObserver {
    constructor(cb, options) { this.cb = cb; this.options = options; this.targets = new Set(); instance = this; }
    observe(el) { this.targets.add(el); observed.push(el); }
    unobserve(el) { this.targets.delete(el); }
    disconnect() { this.targets.clear(); }
  }
  const cfg = { appearance: { customImages, deepseekSkin: 'classic' } };
  const meta = {
    characters: characters || [
      { id: 'zcode', name: 'ZCode' },
      { id: 'claude', name: 'Claude' },
      { id: 'nopic', name: '无图角色' },
    ],
    characterImages: {
      zcode: 'D:/app/assets/characters/zcode.png',
      claude: 'D:/app/assets/characters/claude.png',
    },
  };
  const sandbox = {
    document: dom.document,
    window: { devicePixelRatio: dpr, PortraitTier: portraitTier },
    IntersectionObserver: withObserver ? MockIntersectionObserver : undefined,
    cfg,
    meta,
    $: (sel) => { assert.equal(sel, '#preview'); return box; },
  };
  vm.createContext(sandbox);
  vm.runInContext(slice(IMGFOR_START, PREVIEW_START) + slice(PREVIEW_START, PREVIEW_END), sandbox, { filename: 'settings.js#preview' });
  sandbox.renderPreview();
  return { dom, box, observed, observer: instance, sandbox };
}

test('立绘预览：未进入视口前不给 <img> 设 src（不再一次性解码全部立绘）', () => {
  const { box, observed, observer } = runPreview();
  const imgs = box.children.map((card) => card.children[0]).filter((el) => el.tagName === 'img');
  assert.equal(imgs.length, 2, '只有两个角色有立绘');
  for (const img of imgs) {
    assert.equal(img.src, '', '未进入视口时 src 必须为空');
    assert.ok(img.dataset.src, 'src 暂存在 data-src 里，等进视口再赋');
  }
  assert.equal(observed.length, 2, '每张图都要被 IntersectionObserver 观察');
  assert.equal(observer.targets.size, 2);
});

test('立绘预览：进入视口后 src 指向 assets/characters/tiers 的 256 档产物', () => {
  const { box, observer } = runPreview();
  const imgs = box.children.map((card) => card.children[0]).filter((el) => el.tagName === 'img');
  observer.cb([{ isIntersecting: true, target: imgs[0] }]);
  assert.equal(imgs[0].src, 'file:///D:/app/assets/characters/tiers/zcode@256.webp');
  assert.equal(imgs[0].dataset.src, undefined, '赋完 src 后 data-src 要清掉');
  assert.equal(imgs[1].src, '', '没进视口的图仍然不能解码');
  assert.equal(observer.targets.has(imgs[0]), false, '已加载的图要取消观察');
});

test('立绘预览：离开视口（isIntersecting=false）不加载', () => {
  const { box, observer } = runPreview();
  const img = box.children[0].children[0];
  observer.cb([{ isIntersecting: false, target: img }]);
  assert.equal(img.src, '');
  assert.equal(observer.targets.has(img), true, '仍需继续观察');
});

test('立绘预览：140×168 显示按实际 CSS 长边挑档，dpr=1 落 256 档', () => {
  assert.equal(portraitTier.pickTier(168), 256);
  const { box, observer } = runPreview({ dpr: 1 });
  observer.cb(box.children.map((card) => ({ isIntersecting: true, target: card.children[0] })));
  const srcs = box.children.map((c) => c.children[0]).filter((e) => e.tagName === 'img').map((e) => e.src);
  for (const src of srcs) assert.match(src, /assets\/characters\/tiers\/[a-z0-9_-]+@256\.webp$/i);
});

test('立绘预览：自定义用户图片原样使用，不被替换成分档产物', () => {
  const { box, observer } = runPreview({
    customImages: { zcode: 'D:\\pics\\my-zcode.png' },
  });
  const imgs = box.children.map((c) => c.children[0]).filter((e) => e.tagName === 'img');
  assert.equal(imgs[0].dataset.src, 'file:///D:/pics/my-zcode.png');
  observer.cb([{ isIntersecting: true, target: imgs[0] }]);
  assert.equal(imgs[0].src, 'file:///D:/pics/my-zcode.png');
});

test('立绘预览：没有立绘的角色显示占位块，不产生 <img>', () => {
  const { box } = runPreview();
  const card = box.children.find((c) => c.dataset.id === 'nopic');
  assert.ok(card);
  assert.equal(card.children[0].tagName, 'div');
  assert.equal(card.children[0].className, 'pv-empty');
  assert.equal(card.children[0].textContent, '无立绘');
});

test('立绘预览：没有 IntersectionObserver 时退化为直接加载，不能静默丢图', () => {
  const { box } = runPreview({ withObserver: false });
  const imgs = box.children.map((c) => c.children[0]).filter((e) => e.tagName === 'img');
  assert.equal(imgs.length, 2);
  for (const img of imgs) assert.match(img.src, /assets\/characters\/tiers\/[a-z0-9_-]+@256\.webp$/i);
});

test('立绘预览：重新渲染前先断开旧观察，不留悬挂引用', () => {
  const { sandbox, observer, observed } = runPreview();
  const before = observed.length;
  sandbox.renderPreview();
  assert.ok(observed.length > before, '新一批卡片要重新观察');
  assert.equal(observer.targets.size, 2, '旧卡片必须从观察器里清掉');
});

/* ------------------------------------------------------------------ *
 * C. #n-list 增量更新
 * ------------------------------------------------------------------ */
function runNotifications(initial) {
  const dom = makeDom();
  const box = new dom.El('div');
  const unread = new dom.El('span');
  const sandbox = {
    document: dom.document,
    data: initial,
    $: (sel) => (sel === '#n-list' ? box : unread),
    esc: (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])),
    visibleMessage: (body) => String(body || '').trim(),
  };
  vm.createContext(sandbox);
  vm.runInContext(slice(NOTIF_START, NOTIF_END), sandbox, { filename: 'settings.js#notifications' });
  return { dom, box, unread, sandbox, push: (d) => { sandbox.data = d; sandbox.renderNotifications(); } };
}

const note = (over = {}) => ({
  id: 'n' + (over.id || '1'), ts: 1730000000000, title: '额度重置', body: 'Codex 5h 窗口已重置', read: false, link: null, claimKey: null, ...over,
});
const feed = (items, giftClaims = []) => ({ notifications: items, giftClaims });

test('#n-list 首次推送按数据建节点', () => {
  const { box, push } = runNotifications(feed([note({ id: 'a' }), note({ id: 'b', read: true })]));
  push(feed([note({ id: 'a' }), note({ id: 'b', read: true })]));
  assert.equal(box.children.length, 2);
  assert.equal(box.children[0].className, 'n-item unread');
  assert.equal(box.children[1].className, 'n-item');
});

test('#n-list 相同数据推送两次不重建 DOM（一个节点都不碰）', () => {
  const { dom, box, push } = runNotifications(null);
  const items = [note({ id: 'a' }), note({ id: 'b' }), note({ id: 'c', link: 'https://example.com' })];
  push(feed(items));
  const nodesAfterFirst = box.children.slice();
  const createdAfterFirst = dom.createdCount();
  const mutationsAfterFirst = dom.MUTATIONS.length;

  push(feed(items.map((n) => ({ ...n })))); // 内容相同、对象换了

  assert.equal(dom.MUTATIONS.length, mutationsAfterFirst, '第二次推送不应产生任何 DOM 改动');
  assert.equal(dom.createdCount(), createdAfterFirst, '第二次推送不应创建任何元素');
  assert.deepEqual(box.children.slice(), nodesAfterFirst, '节点身份必须保持不变（hover / 焦点 / 滚动位置因此不丢）');
});

test('#n-list 只有一条字段变化时，只补丁那一条，其余节点身份不变', () => {
  const { dom, box, push } = runNotifications(null);
  push(feed([note({ id: 'a' }), note({ id: 'b' }), note({ id: 'c' })]));
  const before = box.children.slice();
  const createdBefore = dom.createdCount();

  push(feed([note({ id: 'a' }), note({ id: 'b', read: true }), note({ id: 'c' })])); // 只把 b 标为已读

  assert.equal(dom.createdCount(), createdBefore, '不应新建节点');
  assert.deepEqual(box.children.slice(), before, '三条节点身份全部保留');
  assert.equal(box.children[1].className, 'n-item', 'b 的已读态要更新');
  assert.equal(box.children[0].className, 'n-item unread');
  assert.equal(box.children[2].className, 'n-item unread');
});

test('#n-list 标题与正文变化时只改文本，不替换节点', () => {
  const { box, push } = runNotifications(null);
  push(feed([note({ id: 'a' })]));
  const node = box.children[0];
  const b = node.children[1];
  const titleEl = b.children[0];
  const msgEl = b.children[1];
  push(feed([note({ id: 'a', title: '新标题', body: '新正文' })]));
  assert.equal(box.children[0], node, '节点身份不变');
  assert.equal(b.children[0], titleEl, '标题节点不被替换');
  assert.equal(b.children[1], msgEl, '正文节点不被替换');
  assert.equal(titleEl.textContent, '新标题');
  assert.equal(msgEl.textContent, '新正文');
});

test('#n-list 增删条目只增删对应节点，已有节点保留', () => {
  const { box, push } = runNotifications(null);
  push(feed([note({ id: 'a' }), note({ id: 'b' })]));
  const [a, b] = box.children.slice();
  push(feed([note({ id: 'x' }), note({ id: 'a' }), note({ id: 'b' })])); // 头部插一条
  assert.equal(box.children.length, 3);
  assert.equal(box.children[1], a, 'a 节点被复用');
  assert.equal(box.children[2], b, 'b 节点被复用');
  push(feed([note({ id: 'a' })])); // 删掉 x 和 b
  assert.equal(box.children.length, 1);
  assert.equal(box.children[0], a, 'a 节点仍然保留');
});

test('#n-list 「打开」与「已领取」链接按需增删，节点不整体重写', () => {
  const { box, push } = runNotifications(null);
  push(feed([note({ id: 'a' })]));
  const node = box.children[0];
  const b = node.children[1];
  assert.equal(b.children.filter((e) => e.tagName === 'a').length, 0);

  push(feed([note({ id: 'a', link: 'https://example.com' })]));
  assert.equal(box.children[0], node);
  const link = b.children.find((e) => e.tagName === 'a');
  assert.equal(link.dataset.link, 'https://example.com');
  assert.equal(link.textContent, '打开');

  push(feed([note({ id: 'a' })]));
  assert.equal(b.children.filter((e) => e.tagName === 'a').length, 0, '链接消失时要移除');

  push(feed([note({ id: 'a', claimKey: 'gift-1' })], [{ key: 'gift-1', claimed: false, resolved: false }]));
  const claim = b.children.find((e) => e.tagName === 'a');
  assert.equal(claim.dataset.claim, 'gift-1');
  assert.equal(claim.textContent, '已领取');

  push(feed([note({ id: 'a', claimKey: 'gift-1' })], [{ key: 'gift-1', claimed: true, resolved: false }]));
  assert.equal(b.children.filter((e) => e.tagName === 'a').length, 0, '已领取后链接要撤掉');
});

test('#n-list 空列表显示既有空态文案，再推送相同空数据也不重写', () => {
  const { dom, box, push } = runNotifications(null);
  push(feed([]));
  assert.equal(box.children.length, 1);
  assert.equal(box.children[0].tagName, 'p');
  assert.equal(box.children[0].className, 'hint');
  assert.match(box.children[0].textContent, /还没有消息/);
  const emptyNode = box.children[0];
  const mutations = dom.MUTATIONS.length;
  push(feed([]));
  assert.equal(dom.MUTATIONS.length, mutations, '重复的空数据推送不应再动 DOM');
  assert.equal(box.children[0], emptyNode);
});

test('#n-list 空态与有条目之间来回切换不报错', () => {
  const { box, push } = runNotifications(null);
  push(feed([]));
  push(feed([note({ id: 'a' })]));
  assert.equal(box.children.length, 1);
  assert.equal(box.children[0].tagName, 'div');
  push(feed([]));
  assert.equal(box.children.length, 1);
  assert.equal(box.children[0].tagName, 'p');
});

test('#n-list 内容完全相同的两条通知不会互相顶掉', () => {
  const { box, push } = runNotifications(null);
  const twin = () => note({ id: 'same' });
  push(feed([twin(), twin()]));
  assert.equal(box.children.length, 2, '两条都要渲染出来');
  push(feed([twin(), twin()]));
  assert.equal(box.children.length, 2);
});

test('#n-list 未读角标随数据更新', () => {
  const { unread, push } = runNotifications(null);
  push(feed([note({ id: 'a' }), note({ id: 'b', read: true })]));
  assert.equal(unread.textContent, '1');
  assert.equal(unread.classList.contains('hidden'), false);
  push(feed([note({ id: 'a', read: true }), note({ id: 'b', read: true })]));
  assert.equal(unread.textContent, '0');
  assert.equal(unread.classList.contains('hidden'), true);
});

/* ------------------------------------------------------------------ *
 * D. 源码契约：懒加载与增量更新不靠定时器 / 整表 innerHTML
 * ------------------------------------------------------------------ */
test('立绘预览源码：不再整表 innerHTML，也不用常驻定时器轮询', () => {
  const block = slice(PREVIEW_START, PREVIEW_END);
  assert.doesNotMatch(block, /innerHTML\s*=/, '预览区不应再整表 innerHTML 重写');
  assert.match(block, /IntersectionObserver/);
  assert.match(block, /portraitTierUrl/);
  assert.doesNotMatch(block, /setInterval/);
});

test('消息列表源码：不再整表 innerHTML，也不用常驻定时器轮询', () => {
  const block = slice(NOTIF_START, NOTIF_END);
  assert.doesNotMatch(block, /innerHTML\s*=/, '消息列表不应再整表 innerHTML 重写');
  assert.doesNotMatch(block, /setInterval/);
});

test('settings.js 全文不新增常驻定时器', () => {
  assert.doesNotMatch(settingsJs, /setInterval\s*\(/);
});
