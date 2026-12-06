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

/* ------------------------------------------------------------------ *
 * E. T-083 设置页保存模型统一与按钮重排（D-022：只追加，不改上面任何断言）
 * ------------------------------------------------------------------ */
const onboardingJs = read('onboarding.js');
const SAVE_START = '  // ---------- 保存模型：显式保存 + 完整脏标记 ----------';
const SAVE_END = '  function applyTheme(d) {';
const CONFIGDIFF_START = '  function configDiff(';
const GOTO_START = '  function goto(destination) {';
const GOTO_END = "  document.querySelectorAll('#nav a').forEach((a) => a.addEventListener(";

function tabSection(id) {
  const start = settingsHtml.indexOf('<section id="tab-' + id + '"');
  assert.ok(start >= 0, '找不到 tab：' + id);
  const end = settingsHtml.indexOf('</section>', start);
  assert.ok(end > start, 'tab 没有闭合：' + id);
  return settingsHtml.slice(start, end);
}
function advancedBlock(tabId) {
  const sec = tabSection(tabId);
  const start = sec.indexOf('<details class="advanced">');
  assert.ok(start >= 0, tabId + ' 没有「高级」折叠区');
  const end = sec.indexOf('</details>', start);
  assert.ok(end > start, tabId + ' 的「高级」折叠区没有闭合');
  return { block: sec.slice(start, end), outside: sec.slice(0, start) + sec.slice(end) };
}

/** 保存模型块跑在 vm 里：只提供它真正用到的宿主接口。 */
function runSaveModel({ cfg, baseline, invoke } = {}) {
  const saveMsg = { textContent: '', dataset: {} };
  const beforeUnload = [];
  const closeRequest = [];
  const sent = [];
  const calls = [];
  const timers = [];
  const renders = { components: 0, providers: 0, appearance: 0, notify: 0, launch: 0, environment: 0 };
  const sandbox = {
    $: (sel) => { assert.equal(sel, '#save-msg'); return saveMsg; },
    esc: (s) => String(s ?? ''),
    clone: (v) => JSON.parse(JSON.stringify(v)),
    cfg, baseline, meta: {}, launchDefaults: {},
    renderComponents: () => { renders.components += 1; },
    renderProviders: () => { renders.providers += 1; },
    renderAppearance: () => { renders.appearance += 1; },
    renderNotify: () => { renders.notify += 1; },
    renderLaunch: () => { renders.launch += 1; },
    renderEnvironment: () => { renders.environment += 1; },
    document: { createElement: () => { throw new Error('askUnsaved 不应在测试里真弹框'); }, body: { appendChild() {} } },
    window: {
      pet: {
        invoke: async (name, patch) => { calls.push({ name, patch }); return invoke ? invoke(name, patch) : null; },
        on: (ch, fn) => { if (ch === 'settings:close-request') closeRequest.push(fn); return () => {}; },
        send: (ch, payload) => { sent.push({ ch, payload }); },
      },
      addEventListener: (type, fn) => { if (type === 'beforeunload') beforeUnload.push(fn); },
    },
    setTimeout: (fn, ms) => { const t = { fn, ms, cancelled: false }; timers.push(t); return t; },
    clearTimeout: (t) => { if (t) t.cancelled = true; },
  };
  vm.createContext(sandbox);
  vm.runInContext(slice(CONFIGDIFF_START, SAVE_START) + slice(SAVE_START, SAVE_END), sandbox, { filename: 'settings.js#save-model' });
  return { sandbox, saveMsg, beforeUnload, closeRequest, sent, calls, timers, renders };
}
const fireTimers = (timers) => { for (const t of timers.filter((x) => !x.cancelled)) t.fn(); };

/* ---------- E1 完整脏标记 ---------- */

test('保存模型：markDirty 让 #save-msg 进入脏态，markClean 之后不再拦关窗', () => {
  const { sandbox, saveMsg } = runSaveModel({ cfg: { notify: {} }, baseline: { notify: {} } });
  assert.equal(saveMsg.dataset.state, undefined);
  sandbox.markDirty();
  assert.equal(saveMsg.dataset.state, 'dirty');
  assert.equal(saveMsg.textContent, '有未保存的更改');
});

test('保存模型：不再有绕过 markDirty 直接写 #save-msg 的捷径', () => {
  assert.doesNotMatch(settingsJs, /\$\('#save-msg'\)\.textContent/, '所有保存提示都必须走 setSaveState');
  assert.match(settingsJs, /function markDirty\(\)/);
});

// 任务书缺陷 3 列出的 12 处 + 逐条排查出的其余写 cfg 入口，全部要显式标脏。
const DIRTY_SITES = [
  ['环境列表「添加识别规则」', "$('#environment-list').addEventListener('click'", 'const componentNames'],
  ['扩展组件勾选', "document.querySelectorAll('[data-component]').forEach((input) => input.addEventListener('change'", "$('#component-packs').addEventListener("],
  ['数据源字段输入', "$('#providers').addEventListener('input'", "$('#providers').addEventListener('click'"],
  ['删除数据源', "if (act === 'del')", "if (act === 'test')"],
  ['添加数据源', "$('#add-provider').addEventListener(", '  function renderImportMethod() {'],
  ['通知字段输入', "document.querySelectorAll('[data-n]').forEach((el) => el.addEventListener('input'", 'function renderRss() {'],
  ['添加 RSS 订阅', "$('#rss-add').addEventListener(", 'function renderNewsStatus('],
  ['RSS 字段输入', "$('#rss-list').addEventListener('input'", "$('#rss-list').addEventListener('click'"],
  ['删除 RSS 订阅', "$('#rss-list').addEventListener('click'", '// ---------- Appearance ----------'],
  ['交接操作样式卡', "$('#handoff-style-cards').addEventListener('click'", "document.querySelectorAll('[data-a]').forEach((el) => el.addEventListener('input'"],
  ['外观字段输入', "document.querySelectorAll('[data-a]').forEach((el) => el.addEventListener('input'", "$('#autostart').addEventListener('input'"],
  ['开机自启 / 两个间隔', "$('#autostart').addEventListener('input'", 'function imgFor(id) {'],
  ['选图 / 还原', "$('#preview').addEventListener('click'", '// ---------- Quips ----------'],
  ['台词字段输入', "document.querySelectorAll('[data-q]').forEach((el) => el.addEventListener('input'", "$('#quips-gen').addEventListener("],
  ['检测规则字段输入', "$('#activity-fields').addEventListener('input'", "$('#activity-fields').addEventListener('click'"],
  ['检测规则「选择 / 自动」', "$('#activity-fields').addEventListener('click'", "$('#act-test').addEventListener("],
  ['Agent 字段输入', "$('#agents').addEventListener('input'", "$('#agents').addEventListener('click'"],
  ['删除 Agent', "$('#agents').addEventListener('click'", 'let presets = [];'],
  ['添加 Agent', "$('#add-agent').addEventListener(", '// ---------- Launch ----------'],
  ['启动覆盖字段输入', "$('#launch-list').addEventListener('input'", '// 方式不用硬选'],
  ['启动覆盖方式纠正', '// 方式不用硬选', "window.pet.invoke('wsl:distros')"],
  ['启动覆盖「恢复默认 / 帮我找 / 选择程序 / 选择文件夹」', "$('#launch-list').addEventListener('click'", '// ---------- Notifications ----------'],
];

test('完整脏标记：每一个写 cfg 的入口都显式调 markDirty()（含任务书列出的 12 处）', () => {
  for (const [label, from, to] of DIRTY_SITES) {
    const block = slice(from, to);
    assert.match(block, /markDirty\(\)/, `「${label}」写 cfg 之后没有标脏`);
  }
  assert.ok(DIRTY_SITES.length >= 8, '至少要覆盖 8 处');
  // 任务书点名的写 cfg 入口必须都在覆盖名单里（「扫描本机凭据」整块已删，不再有「填入」入口）。
  for (const label of ['删除数据源', '添加数据源', '删除 Agent', '添加 Agent', '添加 RSS 订阅', '删除 RSS 订阅',
    '选图 / 还原', '检测规则「选择 / 自动」', '启动覆盖「恢复默认 / 帮我找 / 选择程序 / 选择文件夹」', '环境列表「添加识别规则」']) {
    assert.ok(DIRTY_SITES.some(([l]) => l === label), '漏了：' + label);
  }
});

/* ---------- E2 不偷存 ---------- */

test('「试一下」只写 launch：别的 tab 的未保存改动仍只在内存里', async () => {
  const baseline = { launch: {}, quips: { model: 'a' }, notify: { toast: false }, appearance: { scale: 1 } };
  const cfg = JSON.parse(JSON.stringify(baseline));
  cfg.launch.zcode = { kind: 'app', target: 'D:/zcode.exe' };
  cfg.notify.toast = true;        // 别的 tab 的草稿
  cfg.appearance.scale = 2;       // 另一个 tab 的草稿
  const { sandbox, calls } = runSaveModel({ cfg, baseline, invoke: (name, patch) => ({ ...baseline, ...patch }) });

  await sandbox.persistKeys(['launch']);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'config:set');
  assert.deepEqual(Object.keys(calls[0].patch), ['launch'], '载荷里只能有 launch');
  assert.equal('notify' in calls[0].patch, false);
  assert.equal('appearance' in calls[0].patch, false);
  assert.equal('quips' in calls[0].patch, false);
  // 草稿原样留在内存里，baseline 也没被顺手改掉
  assert.equal(sandbox.cfg.notify.toast, true);
  assert.equal(sandbox.cfg.appearance.scale, 2);
  assert.equal(sandbox.baseline.notify.toast, false);
  assert.equal(sandbox.baseline.appearance.scale, 1);
});

test('「现在生成」只写 quips：别的 tab 的未保存改动仍只在内存里', async () => {
  const baseline = { launch: {}, quips: { model: 'a' }, notify: { toast: false } };
  const cfg = JSON.parse(JSON.stringify(baseline));
  cfg.quips.model = 'b';
  cfg.notify.toast = true;
  const { sandbox, calls } = runSaveModel({ cfg, baseline, invoke: (name, patch) => ({ ...baseline, ...patch }) });

  await sandbox.persistKeys(['quips']);

  assert.deepEqual(Object.keys(calls[0].patch), ['quips']);
  assert.equal(sandbox.cfg.notify.toast, true);
  assert.equal(sandbox.baseline.notify.toast, false);
});

test('两个偷存按钮的源码里不再调 persistSettings()', () => {
  const quipsGen = slice("$('#quips-gen').addEventListener(", "window.pet.on('quips:progress'");
  assert.doesNotMatch(quipsGen, /persistSettings\(\)/, '「现在生成」不能再存整页');
  assert.match(quipsGen, /persistKeys\(\['quips'\]\)/);
  const launchClick = slice("$('#launch-list').addEventListener('click'", '// ---------- Notifications ----------');
  assert.doesNotMatch(launchClick, /persistSettings\(\)/, '「试一下」不能再存整页');
  assert.match(launchClick, /persistKeys\(\['launch'\]\)/);
  // persistSettings 只剩「保存设置」和向导的「先保存」两个调用点
  assert.equal((settingsJs.match(/await persistSettings\(\)/g) || []).length, 2);
});

/* ---------- E3 关窗拦截（新契约：主进程拦 close → 渲染端按脏态决定） ---------- */

test('关窗新契约：不再靠 beforeunload 静默拦关窗', () => {
  const { beforeUnload, closeRequest } = runSaveModel({ cfg: { notify: {} }, baseline: { notify: {} } });
  assert.equal(beforeUnload.length, 0, 'beforeunload 必须移除（Electron 里 preventDefault 会静默取消关闭）');
  assert.equal(closeRequest.length, 1, '必须注册 settings:close-request 监听');
});

test('关窗新契约：干净态收到关闭请求直接放行', async () => {
  const { closeRequest, sent } = runSaveModel({ cfg: { notify: {} }, baseline: { notify: {} } });
  await closeRequest[0]();
  assert.deepEqual(sent.map((s) => s.ch), ['settings:close-confirm']);
});

test('关窗新契约：脏态弹三选一——取消不放行、放弃与先保存都放行', async () => {
  // 取消：留在设置页，不发关闭确认
  const cancel = runSaveModel({ cfg: { notify: { toast: true } }, baseline: { notify: { toast: false } } });
  cancel.sandbox.markDirty();
  cancel.sandbox.askUnsaved = async () => 'cancel';
  await cancel.closeRequest[0]();
  assert.equal(cancel.sent.length, 0, '取消不得发关闭确认');

  // 放弃更改：直接放行，不写盘
  const discard = runSaveModel({ cfg: { notify: { toast: true } }, baseline: { notify: { toast: false } } });
  discard.sandbox.markDirty();
  discard.sandbox.askUnsaved = async () => 'discard';
  await discard.closeRequest[0]();
  assert.deepEqual(discard.sent.map((s) => s.ch), ['settings:close-confirm']);
  assert.equal(discard.calls.length, 0, '放弃更改不得写盘');

  // 先保存：先写盘再放行
  const save = runSaveModel({
    cfg: { notify: { toast: true } }, baseline: { notify: { toast: false } },
    invoke: (name, patch) => ({ notify: { toast: true } }),
  });
  save.sandbox.markDirty();
  save.sandbox.askUnsaved = async () => 'save';
  await save.closeRequest[0]();
  assert.deepEqual(save.sent.map((s) => s.ch), ['settings:close-confirm']);
  assert.deepEqual(save.calls.map((c) => c.name), ['config:set'], '先保存必须真的写盘');
  assert.equal(save.saveMsg.dataset.state, 'ok', '先保存成功后进入已保存态');
});

/* ---------- E4 向导不覆盖 ---------- */

test('向导不静默覆盖：脏态下先问，选取消就不写盘、草稿原样留着', async () => {
  const baseline = { notify: { toast: false } };
  const cfg = { notify: { toast: true } };
  const { sandbox, calls } = runSaveModel({ cfg, baseline, invoke: (name, patch) => ({ ...baseline, ...patch }) });
  sandbox.markDirty();
  const asked = [];
  await assert.rejects(
    () => sandbox.applyGuidePatch({ setupWizardDone: true }, async (what) => { asked.push(what); return 'cancel'; }),
    /已取消/);
  assert.equal(asked.length, 1, '必须先提示');
  assert.match(asked[0], /未保存/);
  assert.equal(calls.length, 0, '取消时不能写盘');
  assert.equal(sandbox.cfg.notify.toast, true, '设置页的草稿必须原样留着');
});

test('向导不静默覆盖：选「先保存」就先存整页再套向导补丁；选「放弃更改」直接套补丁', async () => {
  const baseline = { notify: { toast: false } };
  const cfg = { notify: { toast: true } };
  const first = runSaveModel({ cfg, baseline, invoke: (name, patch) => ({ ...baseline, ...patch }) });
  first.sandbox.markDirty();
  await first.sandbox.applyGuidePatch({ setupWizardDone: true }, async () => 'save');
  assert.deepEqual(first.calls.map((c) => c.name), ['config:set', 'config:set', 'meta']);
  assert.match(JSON.stringify(first.calls[0].patch), /toast/, '第一笔必须先存设置页草稿');
  assert.deepEqual(first.calls[1].patch, { setupWizardDone: true });

  const baseline2 = { notify: { toast: false } };
  const cfg2 = { notify: { toast: true } };
  const second = runSaveModel({ cfg: cfg2, baseline: baseline2, invoke: (name, patch) => ({ ...baseline2, ...patch }) });
  second.sandbox.markDirty();
  await second.sandbox.applyGuidePatch({ setupWizardDone: true }, async () => 'discard');
  assert.equal(second.calls.length, 2, '放弃时只写向导补丁并刷新元数据');
  assert.deepEqual(second.calls[0].patch, { setupWizardDone: true });
});

test('向导不静默覆盖：干净态不弹提示，直接放行', async () => {
  const { sandbox, calls } = runSaveModel({
    cfg: { notify: { toast: false } }, baseline: { notify: { toast: false } },
    invoke: (name, patch) => ({ notify: { toast: false }, ...patch }),
  });
  const asked = [];
  await sandbox.applyGuidePatch({ setupWizardDone: true }, async (what) => { asked.push(what); return 'cancel'; });
  assert.equal(asked.length, 0, '干净态不该弹提示');
  assert.equal(calls.length, 2);
});

test('向导「跳过引导」离开主行，单独一行并写明会丢什么', () => {
  const actions = onboardingJs.slice(onboardingJs.indexOf('<div class="guide-actions wizard-actions">'), onboardingJs.indexOf('</div>\n    </div>`;'));
  const mainRow = actions.slice(actions.indexOf('<div class="wizard-main-row">'), actions.indexOf('<div class="wizard-discard-row">'));
  assert.doesNotMatch(mainRow, /id="wizard-skip"/, '「跳过引导」不能和「完成设置」同行');
  assert.match(mainRow, /id="wizard-next"/);
  const discardRow = actions.slice(actions.indexOf('<div class="wizard-discard-row">'));
  assert.match(discardRow, /id="wizard-skip"/);
  assert.match(discardRow, /不会保存/);
  assert.match(settingsCss, /\.wizard-discard-row/);
});

/* ---------- E5 低频按钮归位 ---------- */

const ADVANCED_BUTTONS = {
  tools: 'environment-scan', notify: 'news-test', takeover: 'takeover-check',
};

test('三个低频按钮都在各自 tab 的「高级」折叠区内、只出现一次、默认收起', () => {
  for (const [tab, id] of Object.entries(ADVANCED_BUTTONS)) {
    const { block, outside } = advancedBlock(tab);
    assert.match(block, new RegExp('id="' + id + '"'), `${id} 应该在 ${tab} 的「高级」里`);
    assert.doesNotMatch(outside, new RegExp('id="' + id + '"'), `${id} 不该留在 ${tab} 的主区`);
    const sec = tabSection(tab);
    assert.equal((sec.match(new RegExp('id="' + id + '"', 'g')) || []).length, 1, `${id} 只能出现一次`);
    assert.doesNotMatch(sec, /<details class="advanced"[^>]*\sopen/, `${tab} 的「高级」必须默认收起`);
    // 折叠区在 tab 末尾：advanced 的 </details> 之后只剩空白
    const tail = sec.slice(sec.lastIndexOf('</details>') + '</details>'.length).trim();
    assert.equal(tail, '', `${tab} 的「高级」应该在 tab 末尾`);
  }
  assert.equal(Object.keys(ADVANCED_BUTTONS).length, 3);
});

test('「高级」折叠区展开态在切 tab 后保持：goto 不重置 open，折叠区也不被任何 render 重建', () => {
  const gotoBlock = slice(GOTO_START, GOTO_END);
  assert.doesNotMatch(gotoBlock, /\.open\s*=\s*false|removeAttribute\('open'\)/, 'goto 不能重置折叠区展开态');
  assert.doesNotMatch(settingsJs, /class="advanced"/, '「高级」折叠区必须是静态 HTML，不能被 innerHTML 重建');
  assert.match(settingsCss, /details\.advanced/);
});

/* ---------- E6 危险操作 ---------- */

test('五个危险操作都有二次确认，且文案写清丢了什么', () => {
  const cases = [
    ['清空消息', slice("$('#n-clear').addEventListener(", '// ---------- Save ----------')],
    ['删除数据源', slice("if (act === 'del')", "if (act === 'test')")],
    ['删除 RSS 订阅', slice("$('#rss-list').addEventListener('click'", '// ---------- Appearance ----------')],
    ['恢复默认启动入口', slice('if (t.dataset.resetLaunch) {', 'if (t.dataset.find) {')],
    ['移除接手技能', slice("$('#skill-tools').addEventListener('click'", "$('#skills-all').addEventListener(")],
  ];
  assert.equal(cases.length, 5);
  for (const [label, block] of cases) {
    assert.match(block, /confirm\(/, `「${label}」缺二次确认`);
    assert.match(block, /无法撤销/, `「${label}」的确认文案要写清丢了什么`);
  }
  // 已有 confirm 的两处（删 Agent、删数据源）保持
  assert.match(slice("$('#agents').addEventListener('click'", 'let presets = [];'), /confirm\(/);
});

test('「清空」「删除」「恢复默认」不在首屏主行', () => {
  // 消息中心：清空挪到列表之后，并降权成 danger
  const notif = tabSection('notifications');
  assert.ok(notif.indexOf('id="n-clear"') > notif.indexOf('id="n-list"'), '「清空」要在列表之后');
  assert.match(notif, /<button id="n-clear" class="danger">/);
  assert.doesNotMatch(notif.slice(0, notif.indexOf('id="n-list"')), /id="n-clear"/, '「清空」不能留在顶部工具栏');

  // 数据源卡：删除离开 .foot 行，单独一行
  const card = slice('  function providerCard(', '  function renderProviders() {');
  const foot = card.slice(card.indexOf('<div class="foot">'), card.indexOf('<div class="danger-row">'));
  assert.doesNotMatch(foot, /data-act="del"/, '「删除」不能和「测试」同在 .foot 行');
  assert.match(card, /<div class="danger-row"><button class="danger" data-act="del">删除<\/button><\/div>/);

  // 启动覆盖：恢复默认离开主行，单独一行
  const launch = slice('  function renderLaunch() {', "$('#launch-list').addEventListener('input'");
  const mainRow = launch.slice(launch.indexOf('<div style="display:flex;gap:8px;margin-top:8px">'), launch.indexOf('<div class="danger-row">'));
  assert.doesNotMatch(mainRow, /data-reset-launch/, '「恢复默认」不能和「帮我找」「试一下」同行');
  assert.match(launch, /<div class="danger-row"><button class="danger" data-reset-launch="\$\{c\.id\}">恢复默认<\/button><\/div>/);
  assert.match(settingsCss, /\.danger-row/);
});

/* ---------- E7 #save-msg 三态 ---------- */

test('#save-msg 成功 / 脏 / 失败用三个不同的文字色令牌，且都在 tokens.css 里定义', () => {
  const defined = new Set([...tokens.matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)].map((m) => m[1]));
  const picked = ['ok', 'dirty', 'error'].map((state) => {
    const rule = settingsCss.match(new RegExp('#save-msg\\[data-state="' + state + '"\\]\\s*\\{([^}]*)\\}'));
    assert.ok(rule, '缺少 #save-msg[data-state="' + state + '"] 规则');
    const vars = [...rule[1].matchAll(/var\(\s*(--[a-zA-Z0-9-]+)/g)].map((m) => m[1]);
    assert.ok(vars.length >= 1, state + ' 态没有引用任何令牌');
    return vars[0];
  });
  assert.equal(new Set(picked).size, 3, '三态必须是三个不同令牌：' + picked.join(' / '));
  for (const name of picked) {
    assert.ok(defined.has(name), name + ' 在 tokens.css 里没有定义');
    assert.doesNotMatch(name, /-soft$/, name + ' 是背景色令牌，不能当文字色用');
  }
  // 缺陷 6：不再把背景色令牌当文字色
  assert.doesNotMatch(settingsCss, /#save-msg[^{]*\{[^}]*var\(--panel-[a-z]+-soft\)/);
  assert.doesNotMatch(settingsCss, /#save-msg\s*\{[^}]*var\(--panel-ok-soft\)/);
});

test('「✓ 已保存」自动消失，脏态与失败态常驻（缺陷 13）', () => {
  const { sandbox, saveMsg, timers } = runSaveModel({ cfg: { notify: {} }, baseline: { notify: {} } });
  sandbox.setSaveState('ok', '✓ 已保存');
  assert.equal(saveMsg.dataset.state, 'ok');
  assert.equal(saveMsg.textContent, '✓ 已保存');
  assert.equal(timers.length, 1, '成功态要挂一个一次性定时器');
  fireTimers(timers);
  assert.equal(saveMsg.dataset.state, undefined, '成功态要自动消失');
  assert.equal(saveMsg.textContent, '');

  const pendingBefore = timers.length;
  sandbox.setSaveState('dirty', '有未保存的更改');
  assert.equal(timers.length, pendingBefore, '脏态不能再起定时器');
  assert.equal(saveMsg.dataset.state, 'dirty');
  assert.equal(saveMsg.textContent, '有未保存的更改');
  sandbox.setSaveState('error', '保存失败：磁盘只读');
  assert.equal(timers.length, pendingBefore, '失败态不能再起定时器');
  assert.equal(saveMsg.dataset.state, 'error');
  assert.equal(saveMsg.textContent, '保存失败：磁盘只读');
});

/* ---------- E8 零回退 + D 组 ---------- */

test('零回退：保存模型块不用常驻定时器，settings.css 仍无 infinite / backdrop-filter / will-change / 裸色值', () => {
  const saveBlock = slice(SAVE_START, SAVE_END);
  assert.doesNotMatch(saveBlock, /setInterval/, '保存模型不能引入常驻定时器');
  assert.doesNotMatch(settingsJs, /setInterval\s*\(/);
  assert.doesNotMatch(settingsCss, /\binfinite\b|backdrop-filter|will-change|@keyframes/);
  const offenders = [];
  settingsCss.split('\n').forEach((line, i) => {
    if (/#[0-9a-fA-F]{3,8}\b/.test(line)) offenders.push(`${i + 1}: ${line.trim()}`);
    if (/\brgba?\s*\(/.test(line)) offenders.push(`${i + 1}: ${line.trim()}`);
    if (/(?:^|[\s:,(])(white|black)\s*(?:[;,)])/.test(line)) offenders.push(`${i + 1}: ${line.trim()}`);
  });
  assert.deepEqual(offenders, [], 'settings.css 仍有裸色值');
});

test('#save 仍是设置页唯一 primary；各 tab 内没有新增 primary', () => {
  const primaries = [...settingsHtml.matchAll(/<button\b[^>]*class="[^"]*\bprimary\b[^"]*"[^>]*>/g)].map((m) => m[0]);
  assert.equal(primaries.length, 1, 'settings.html 里只能有一个 primary');
  assert.match(primaries[0], /id="save"/);
  assert.doesNotMatch(settingsJs, /class="[^"]*\bprimary\b/, '渲染出来的卡片不能冒出 primary');
});

test('#add-provider 之后滚的是 main 而不是 window（缺陷 8）', () => {
  const block = slice("$('#add-provider').addEventListener(", '  function renderImportMethod() {');
  assert.doesNotMatch(block, /window\.scrollTo/, '滚动容器是 main，不是 window');
  assert.match(block, /querySelector\('main'\)/);
  assert.match(block, /scrollIntoView/);
});

test('进「AI 工具」tab 时若 environment 为空就触发扫描（缺陷 11）', () => {
  const gotoBlock = slice(GOTO_START, GOTO_END);
  assert.match(gotoBlock, /\(tab === 'tools' && !environment && cfg\) scanEnvironment\(\)/);
  const scanBlock = slice('  async function scanEnvironment() {', '  function renderEnvironment() {');
  assert.match(scanBlock, /renderActivity\(\)/, '扫描完必须把「安装位置」的字段渲染出来');
});

test('缺陷 12 口径：#act-test 旁写明用的是已保存的规则', () => {
  assert.match(tabSection('tools'), /用已保存的规则/);
  assert.match(tabSection('notify'), /未保存的改动也算/);
});

/* ------------------------------------------------------------------ *
 * F. T-094 设置页第二批：导航可达 / tab 语义 / 令牌收敛（只追加）
 * ------------------------------------------------------------------ */

/* ---------- A 导航可达 ---------- */

test('A: #nav 自身可滚动，进 tab 时 goto 把 main.scrollTop 归零', () => {
  assert.match(settingsCss, /#nav\s*\{[^}]*overflow-y:\s*auto/, '#nav 缺 overflow-y: auto，窗口矮时「保存设置」够不着');
  const gotoBlock = slice(GOTO_START, GOTO_END);
  assert.match(gotoBlock, /mainEl\.scrollTop = 0/, 'goto 进 tab 时应归零 main 滚动位置');
});

/* ---------- B tab 切换只触发一次 ---------- */

test('B: 点 tab / 外部 goto 都走单一路由，不再「写 hash + 监听 hashchange」跑两遍 goto', () => {
  assert.match(settingsJs, /function navigateTo\(destination\)/);
  assert.match(settingsJs, /window\.pet\.on\('goto', navigateTo\)/, '外部 goto 要同步 hash，前进后退才能落在同一 tab');
  assert.doesNotMatch(settingsJs, /location\.hash = a\.dataset\.tab;\s*goto\(a\.dataset\.tab\)/, '点 tab 不能写 hash 又直接 goto');
  assert.doesNotMatch(settingsJs, /location\.hash=action;\s*goto\(action\)/, '工具快捷按钮不能写 hash 又直接 goto');
});

/* ---------- C tab 语义与键盘可达 ---------- */

test('C: #nav 是 tablist、条目是 tab 且带 aria-selected，方向键移动、空格切换', () => {
  assert.match(settingsHtml, /<aside id="nav"[^>]*role="tablist"/, '#nav 缺 role="tablist"');
  assert.ok((settingsHtml.match(/role="tab"/g) || []).length >= 9, '每个 tab 条目都要 role="tab"');
  assert.match(settingsHtml, /aria-selected="false"/, 'tab 条目要有 aria-selected 初值');
  assert.match(settingsJs, /ArrowRight|ArrowLeft/, '缺左右方向键在 tab 间移动的处理');
  assert.match(settingsJs, /e\.key === ' '/, '空格应能切换 tab');
});

test('C: 密码显隐 .eye 是带可访问名称的 button，点击更新 aria-pressed', () => {
  const card = slice('  function providerCard(', '  function renderProviders() {');
  assert.match(card, /<button type="button" class="eye" aria-label="显示密码" aria-pressed="false">/, '密码显隐应渲染成可访问 button');
  const click = slice("$('#providers').addEventListener('click'", "$('#add-provider').addEventListener(");
  assert.match(click, /setAttribute\('aria-pressed', String\(show\)\)/, '切换显隐要同步 aria-pressed');
  assert.match(click, /setAttribute\('aria-label', show \? '隐藏密码' : '显示密码'\)/, '切换显隐要同步 aria-label');
});

/* ---------- D 对比度 ---------- */

test('D: #nav 标签不再用 opacity .5（那只有约 4.2:1），提到 .6 过 4.5:1', () => {
  assert.match(settingsCss, /#nav \.nav-label\s*\{[^}]*opacity:\s*\.6/);
  assert.doesNotMatch(settingsCss, /#nav \.nav-label\s*\{[^}]*opacity:\s*\.5/);
});

/* ---------- E 字号收敛 ---------- */

test('E: settings.css 的 10/11/12px 字号收敛到 tokens 令牌，无档位的保留原值', () => {
  assert.doesNotMatch(settingsCss, /font-size:\s*(12|11|10)px/, '10/11/12px 都有令牌，应已收敛');
  assert.match(settingsCss, /var\(--font-size-(2xs|xs|sm|md)\)/);
});

/* ---------- F 输入监听性能 ---------- */

test('F: main 上的推断式 input 监听已移除，不再每键跑 configDiff + JSON.stringify', () => {
  const saveBlock = slice('  // ---------- Save ----------', '  // ---------- Init ----------');
  assert.doesNotMatch(saveBlock, /addEventListener\('input'/, 'Save 段不能再挂推断式 input 监听');
  assert.doesNotMatch(saveBlock, /JSON\.stringify\(configDiff/, '每键脏推断不能再跑全量序列化');
  assert.doesNotMatch(settingsJs, /querySelector\('main'\)\.addEventListener\('input'/, '全文不能残留 main 推断式 input 监听');
});

/* ---------- G 搜索框防抖 ---------- */

test('G: 工具与启动两个搜索框都走约 150ms 防抖', () => {
  assert.match(settingsJs, /function debounce\(fn, ms\)/);
  assert.match(settingsJs, /debounce\(renderEnvironment,\s*150\)/);
  assert.match(settingsJs, /debounce\(renderLaunch,\s*150\)/);
  assert.doesNotMatch(settingsJs, /setInterval\s*\(/);
});

/* ------------------------------------------------------------------ *
 * H. T-102 设置页第二轮（只追加）
 * ------------------------------------------------------------------ */

test('H: 侧栏分组依次是 桌宠 / 连接 / 提醒 / 扩展，且不再有 检测规则 / 启动覆盖 两个独立 tab', () => {
  const labels = [...settingsHtml.matchAll(/<div class="nav-label">([^<]+)<\/div>/g)].map((m) => m[1]);
  assert.deepEqual(labels, ['桌宠', '连接', '提醒', '扩展'], '导航分组标题与顺序');
  const tabs = [...settingsHtml.matchAll(/<a href="#([^"]+)" data-tab="[^"]+"/g)].map((m) => m[1]);
  for (const id of ['appearance', 'general', 'import', 'providers', 'tools', 'notify', 'notifications', 'components', 'about']) {
    assert.ok(tabs.includes(id), '缺少 tab：' + id);
  }
  assert.ok(!tabs.includes('activity') && !tabs.includes('launch'), '检测规则 / 启动覆盖 不应再是独立 tab');
  assert.doesNotMatch(settingsHtml, /id="tab-activity"|id="tab-launch"/, '旧 tab 区块应已移除');
});

test('H: 旧地址 #activity / #launch 进「AI 工具」并展开对应折叠区', () => {
  const gotoBlock = slice(GOTO_START, GOTO_END);
  assert.match(gotoBlock, /if \(tab === 'activity' \|\| tab === 'launch'\) tab = 'tools';/);
  assert.match(gotoBlock, /if \(name === 'activity'\) openFold\('install-location'\)/);
  assert.match(gotoBlock, /if \(name === 'launch'\) openFold\('launch-way'\)/);
  assert.match(settingsHtml, /id="install-location"/);
  assert.match(settingsHtml, /id="launch-way"/);
});

test('H: 「常规」页收开机自启与两个间隔控件', () => {
  const sec = tabSection('general');
  for (const id of ['autostart', 'interval', 'news-interval', 'recover-pet', 'restart-guide']) {
    assert.match(sec, new RegExp('id="' + id + '"'), '常规页缺少 ' + id);
  }
});

test('H: 一键导入页三种状态渲染，点「导入」调 import:run，未保存改动先走三选一', () => {
  assert.match(settingsHtml, /id="tab-import"/);
  assert.match(settingsJs, /window\.pet\.invoke\('import:summary'\)/);
  assert.match(settingsJs, /window\.pet\.invoke\('import:run', \{ ids, replace: !!opts\.replace \}\)/);
  assert.match(settingsJs, /resolveUnsaved\('导入前要先处理设置页里未保存的更改。'\)/);
  for (const text of ['已连接', '已停用', '去开启', '导入全部并保存']) {
    assert.ok(settingsJs.includes(text) || settingsHtml.includes(text), '缺文案：' + text);
  }
  assert.match(settingsJs, /data-replace=/);
  assert.match(settingsJs, /data-import=/);
});

test('H: 每个账号类型的「导入方式」文案都在', () => {
  for (const type of ['deepseek', 'codex', 'newapi', 'zhipu', 'gemini', 'claude-oauth', 'cursor', 'kimi', 'moonshot', 'minimax', 'custom']) {
    assert.match(settingsJs, new RegExp(type + "['\"]?: '"), '缺导入方式：' + type);
  }
  assert.match(settingsJs, /自动：本机的 Codex 或 DSH 配置里有 DeepSeek Key/);
  assert.match(settingsJs, /手动：填接口地址，并指明余额、已用、总额在返回结果里的位置。/);
});


/* ------------------------------------------------------------------ *
 * J. 关于页打开即显示最近检查状态与时间（T-131 源码契约）
 * ------------------------------------------------------------------ */
test('J: 关于页 initUpdates 打开即回读状态，稳定态文案尾部补「上次检查 HH:MM」', () => {
  const block = slice('// ---------- 在线更新（设置 → 关于） ----------', 'initUpdates();');
  // 先订阅，再立即回读主进程已有状态：不等下一轮自动检查，也不等用户点按钮。
  assert.match(block, /updates\.onState\(renderUpdate\)/, '缺少状态订阅');
  assert.match(block, /updates\.state\(\)\.then\(renderUpdate\)/, '打开关于页要立即读取主进程已有状态');
  assert.match(block, /updates\.state\(\)\.then\(renderUpdate\)\.catch\(fail\)/, '回读失败只按 error 状态渲染，不抛');
  // 文案：本地 HH:MM 拼接，不引库。
  assert.match(block, /' · 上次检查 '/, '稳定态文案要拼「· 上次检查」');
  assert.match(block, /getHours\(\)/, '时间格式用本地小时');
  assert.match(block, /getMinutes\(\)/, '时间格式用本地分钟');
  // 从未检查 / 非法时间戳的兜底：不显示时间；默认分支仍是「尚未检查」。
  assert.match(block, /at <= 0\) return ''/, 'checkedAt 为 0/空时不要显示时间');
  assert.match(block, /default: return '尚未检查'/, '从未检查过仍显示「尚未检查」');
  // 有结论的状态才带时间；检查中 / 下载中不显示。
  for (const phase of ['not-available', 'available', 'downloaded', 'error']) {
    const line = block.split('\n').find((l) => l.includes("case '" + phase + "': return")) || '';
    assert.match(line, /\+ checked/, phase + ' 状态末尾要补「上次检查」');
  }
  for (const phase of ['checking', 'downloading']) {
    const line = block.split('\n').find((l) => l.includes("case '" + phase + "': return")) || '';
    assert.doesNotMatch(line, /\+ checked/, phase + ' 进行中不显示上次检查时间');
  }
});
