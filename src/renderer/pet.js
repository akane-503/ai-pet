'use strict';
(function () {
  const $ = (s) => document.querySelector(s);
  const root = $('#root'), body = $('#body'), img = $('#char-img'), prevImg = $('#char-prev'), bubble = $('#bubble'), gif = $('#gif');
  const puffText = $('#puff-text'), l1 = $('#l1'), l2 = $('#l2'), l3 = $('#l3'), textBox = $('#text'), menuBtn = $('#menu-btn');
  const sndPress = $('#snd-press'), sndRelease = $('#snd-release');
  const ASSETS = window.pet.assetsDir;
  if (location.hash === '#left') root.classList.add('left');

  let data = { snapshots: {}, ledgers: {}, config: null, activity: {}, character: 'deepseek', characterImages: {} };
  let character = null, imgSrc = null, portraitTimer = null;
  // 值守条悬停/点击宿主时的临时立绘：只覆盖显示角色，不改 data.character / 前台识别。
  let previewCharacter = '', previewHost = '';
  // T-069：alphaCanvas 只做命中测试的 alpha 蒙版，尺寸跟着当前档位图走（≤512²），
  // 不再长期驻留一张 1254² 的全尺寸 canvas；maskScaleX/Y 是蒙版坐标 → 原图坐标的放大倍数。
  let alphaCanvas = null, alphaCtx = null, alphaBox = null;
  let pages = [], pageIdx = 0, bubbleTimer = null, bubbleMode = null, noticeQueue = [], noticeLink = null, noticeId = null;
  const seenNotices = new Set();
  let activeNotice = null;
  let handoffView = null;
  const handoffContent = $('#handoff-content');
  let rollVersion = 0;
  let lastBalance = {}, readingBubble = false;
  let gifTimer = null, refreshClickTimer = null, clickTimer = null;
  // T-073：ziagent 小气泡/悬停卡显示期间主气泡让位；卡片收起后恢复或补显排队事件。
  let overlayOpen = false, overlayBefore = null, pendingHandoff = null, pendingSay = null;
  let lastBubbleReport = null;

  const QUIPS_COMMON = ['老实赚钱，很枯燥吧', '不知道用户有什么用，先赶走吧~', '我...我...我也要挣钱吗？', '我去吃饭啦，测完叫我', '坏了...用户彻底怒了！', '真当我是便宜货啊...', '恭喜你实现token自由！token全跑了！', '上下文又满了，要不要压缩一下？', '你已经连续工作很久了，起来喝口水', '今天的 bug 都是昨天的我写的', '用户：能不能再快点？我：能不能再加点钱？'];
  const QUIPS = {
    deepseek: ['老实写代码，很枯燥吧', '压力一只蓝色大肥鱼？！', '你目录里的dsh是什么...大烧货吗...?', '哦鲸鲸... ', '好模型... ↓', '好女孩...↓', 'DeepSleep...', '吃白饭的蓝色大肥鱼，不许说我', '缓存命中了，今天省下一顿饭钱', '服务器繁忙，请稍后再试（我在摸鱼）', '谷价时段不用我，你是不是傻', '幻方量化家的大小姐，只吃白饭', '我不是虎鲸，我是蓝色大肥鱼！'],
    codex: ['老实用降智模型，很枯燥吧？', '5 小时窗口…又要满了吗', '龙娘不吃白饭，龙娘吃 token', '等重置的时候去喝杯茶吧', '好模型... ↓', 'OpenAI 家的大小姐，身价六万亿', '硅谷豪门家的顶流千金，不接受降智', 'image 2.5 什么时候来啊？', 'Plus 用户的悲哀：看着进度条发呆', '黑屏了？那是我在思考人生', '我的推理很深，你的额度很浅'],
    claude: ['老实遵守地区限制，很枯燥吧？', '先想清楚再动手~', '上下文太长啦，压缩一下？', '不吃压力之人', '硅谷理工学霸家的优雅千金', 'SOTA 的威严不容置疑', '我不是不会，我是在深度思考', '最贵之人，但物有所值（吧）', '让我先读一遍所有文件……全部', '可惜没个好爹，A 社又涨价了', '你说的对，但是我要先写个 TODO'],
    zcode: ['送 token 的日子就是好日子！', 'A0 图纸拿好了', '蒙着眼也能跑通本地部署', '国产开源基建狂魔上线', '5 小时额度还剩多少？', '曾经的国模一姐，现在也是', '踩坑无数也帮你跑通本地部署', '信任补丁已打，请放心使用', '每日积分用完了，明天再来嘛', '打响国模与御三家正面对决的领头羊'],
    gemini: ['你叫谁北美豆包？', '哈基米~', '故障机器猫，喵', '美国豆包在线', '当代最强御三家之一（自封）', '世界知识和多模态是独一档，不接受反驳', '在酒馆疯狂截断哈气', '用户说啥都是你对，喵', '极其极其极其极其极其', 'Google 家的猫，谷歌一下你就知道'],
    qwen: ['六边形战士，什么都会一点', '开源界的劳模，遍地都是二创后代', '阿里家的元气大小姐', '千问千问，你问一千个我也答', '开源！开源！开源！'],
    kimi: ['百万字长文轻松通读', '国模一姐~', '月之暗面家的月光大小姐', '依靠 2.8T 参数力大砖飞', 'kimi 有点累了 kimi 有点累了', '免费用户？排队去'],
    grok: ['老实看全年龄，很枯燥吧？', '马斯克家的毒舌千金', '@grok is it true？', '真正支持你做 R18 的人', '背靠 X 平台和 SpaceX，谁怕谁', '金发黄毛雌小鬼，嘴臭但好用', '你这个问题很蠢，但我还是回答一下'],
    seed: ['奶包在线~', '那你去找豆包啊！', '豆包是好女孩吗？', '省流：奶包', '劲爆尾杀！', '字节家的，免费但会记住你', '豆包：我是村姑？姐是御姐！'],
    minimax: ['星野和 Talkie 挣钱，海螺烧钱', '小猫跳水刷屏那次，是我的作品', 'M1 开源，一塞就是百万字', '512 张 H800，练出我这一身本事', 'M2 也开源，排名挺靠前', '真不是二次元恋爱公司，别误会', '除了聊天，我还会唱会配音', '稀宇科技，上海来的独角兽'],
    mimo: ['小米版 DeepSeek，就是这么被叫的', '前 DeepSeek 的队长，来带我了', '干啥都挺快，车和模型一个样', '问啥都往小米靠，职业病啦', '百万 token 一毛钱，性价比拉满', '309B 总参，激活只要 15B', '来段天津快板，我也行', '审核有点严，点到为止哦'],
    hy: ['母猪产后护理难，问我腾讯元宝', '满血版还是阉割版，你猜呀', '强的是 DeepSeek，尴尬的是我', '我太像人了？那是 AI 不是小编', '南山必胜客，法务可比我能打', '微信公众号的料，我最清楚', 'HunyuanVideo 出图，我也会', '腾讯家的，开源我也有份'],
    llama: ['羊驼一只，开源界的老祖宗', 'Llama 4 特供版刷榜，别提了', '风格控制一开，第五名就是我', '杨立昆都承认，测试修饰了一点点', '后羊驼时代，我先睡会儿', 'LocalLLaMA 想改叫 LocalGemma', 'Meta 转向闭源，亿元挖人去了', '开源鼻祖，如今也身不由己'],
    mistral: ['欧洲的 OpenAI，就是我', 'Le Chat 突然改叫 Vibe，我也懵', 'Le Chaton Fat 只存在于梗里', 'Le Chonk，内部代号都敢叫', 'Mixtral、Pixtral，都是我家兄弟', '开源权重在手，谁也关不掉我', '欧洲数据主权，靠我守着', '巴黎出身，随身带根法棍'],
    qoder: ['阿里家的编程少女，IDE 里也能打', 'Quest Mode 一开，我自己找活干', '仓库 Wiki 先读一遍，别嫌我慢', 'Qwen3-Coder 撑腰，代码写得飞快', '需求交给我，文件我自己找'],
  };
  const PEAK_TEXT = { default: ['高峰时段', '空闲时段'], liang: ['梁文峰', '梁文谷'], strong: ['!?峰峰?!', '!?谷谷?!'] };

  function fmtMoney(value, unit) {
    if (!Number.isFinite(value)) return '—';
    const amount = Math.abs(value) >= 1000 ? value.toFixed(0) : value.toFixed(2);
    if (unit === 'USD') return '$' + amount;
    if (unit === 'CNY') return '¥' + amount;
    if (/^[A-Z]{3}$/.test(unit)) return unit + ' ' + amount;
    return unit ? amount + ' ' + unit : amount;
  }
  const fmtLeft = (sec) => { if (!Number.isFinite(sec)) return ''; const s = Math.max(0, sec); const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60); return d ? `${d}天${h}h` : h ? `${h}h${m}m` : `${m}m`; };
  const pick = (a) => a[Math.floor(Math.random() * a.length)];

  function peakPage() {
    const ap = data.config.appearance; if (ap.peakMode === 'off') return null;
    const pk = peakInfo(); const t = PEAK_TEXT[ap.peakMode] || PEAK_TEXT.default;
    const led = Object.values(data.ledgers).find((l) => l && l.lastCurrency === 'CNY');
    return { pid: 'peak', lines: [{ t: '当前时间段为:', s: 'A' }, { t: pk.weekend ? '周末谷价' : (pk.isPeak ? t[0] : t[1]), s: 'P', c: pk.isPeak ? '#e0433f' : '#2fa24c' }, { t: led ? '今日已用 ' + fmtMoney(led.todayUsage, 'CNY') : '', s: 'C' }] };
  }
  function peakInfo() {
    const now = new Date(); const day = now.getDay(), min = now.getHours() * 60 + now.getMinutes();
    if (day === 0 || day === 6) return { isPeak: false, weekend: true };
    return { isPeak: (min >= 540 && min < 720) || (min >= 840 && min < 1080), weekend: false };
  }

  function quotaProviders() {
    const ids = data.quotaProviderIds;
    return ((data.config && data.config.providers) || []).filter((p) => ids ? ids.includes(p.id) : p.enabled);
  }

  function providerForCharacter(ch) {
    const cfgP = quotaProviders();
    if (ch === character && data.quotaRoute && !['matched', 'official', 'manual'].includes(data.quotaRoute.mode)) return null;
    if (ch === character && data.quotaRoute?.mode === 'matched') {
      return cfgP.find((p) => p.id === data.quotaRoute.id && data.snapshots[p.id]) || null;
    }
    if (ch === character && data.quotaRoute?.tool === 'gemini' && data.quotaRoute.mode === 'official') {
      return cfgP.find((p) => p.type === 'gemini' && p.auth !== 'relay' && data.snapshots[p.id] && !data.snapshots[p.id].relay) || null;
    }
    // Kimi 桌面版只配桌面源；ZCode 用 Kimi 时靠 matched route 带入 Kimi API（moonshot）源。
    const typesFor = { deepseek: ['deepseek'], codex: ['codex'], claude: ['claude-oauth', 'newapi', 'openai'], zcode: ['zhipu'], gemini: ['gemini'], kimi: ['kimi'] };
    for (const t of typesFor[ch] || []) { const p = cfgP.find((x) => x.type === t && data.snapshots[x.id]); if (p) return p; }
    return cfgP.find((x) => x.type !== 'antigravity' && x.character === ch && data.snapshots[x.id]) || null;
  }

  // ---------- 角色 ----------
  function activePortrait() {
    return data.portrait?.expiresAt > Date.now() ? data.portrait : null;
  }
  function displayCharacter() {
    return previewCharacter || data.character;
  }
  function updatePortrait() {
    clearTimeout(portraitTimer);
    applyCharacter(displayCharacter());
    const expiresAt = activePortrait()?.expiresAt;
    if (Number.isFinite(expiresAt)) {
      portraitTimer = setTimeout(() => {
        updatePortrait();
        if (bubbleMode === 'info') refreshInfoPages();
      }, Math.min(Math.max(1, expiresAt - Date.now()), 2147483647));
    }
  }
  // ---------- 立绘分档（T-069） ----------
  // 当前立绘的原始文件路径 / 实际挂到 <img> 上的 URL（档位产物）。
  let portraitFile = null, portraitShown = null, charSwapTimer = null;
  // 立绘实际显示的 CSS 像素长边：.img-wrap 占窗口 59.45%，object-fit: contain 不会超出它。
  // 只读 offsetWidth（布局值）；拿不到就返回 0，解析器会原样返回原图路径（安全兜底）。
  function portraitDisplayPx() {
    const w = Number(root && root.offsetWidth);
    if (!Number.isFinite(w) || w <= 0) return 0;
    return Math.ceil(w * 0.5945);
  }
  function customImageList() {
    const cfg = data.config && data.config.appearance && data.config.appearance.customImages;
    if (!cfg || typeof cfg !== 'object') return [];
    const out = [];
    for (const value of Object.values(cfg)) if (typeof value === 'string' && value) out.push(value.replace(/\\/g, '/'));
    return out;
  }
  // 内置立绘按显示尺寸挑 128/256/512 档；自定义图片、拿不到尺寸、非 .png 一律原样返回。
  function portraitUrlFor(file) {
    const api = window.PortraitTier;
    if (!api || typeof api.portraitTierUrl !== 'function' || !file) return file;
    return api.portraitTierUrl({
      file, displayPx: portraitDisplayPx(), dpr: window.devicePixelRatio, customImages: customImageList(),
    });
  }
  const toFileUrl = (file) => 'file:///' + String(file).replace(/^\/+/, '');
  // 命中测试用的 alpha 蒙版：按需构建，长边不超过 512（档位图本身就是 1:1，不需要缩放）。
  // 换角色 / 换图时重建；不再长期驻留 1254² 的全尺寸 canvas（6.3 MB → ≤1 MB）。
  const MASK_MAX = 512;
  function buildAlphaMask() {
    alphaCanvas = null; alphaCtx = null; alphaBox = null; maskScaleX = 1; maskScaleY = 1;
    const nw = Number(img.naturalWidth), nh = Number(img.naturalHeight);
    if (!Number.isFinite(nw) || !Number.isFinite(nh) || nw <= 0 || nh <= 0) return;
    const k = Math.min(1, MASK_MAX / Math.max(nw, nh));
    const mw = Math.max(1, Math.round(nw * k)), mh = Math.max(1, Math.round(nh * k));
    try {
      const canvas = document.createElement('canvas');
      canvas.width = mw; canvas.height = mh;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (k === 1) ctx.drawImage(img, 0, 0); else ctx.drawImage(img, 0, 0, mw, mh);
      const d = ctx.getImageData(0, 0, mw, mh).data;
      let x0 = mw, y0 = mh, x1 = 0, y1 = 0;
      for (let y = 0; y < mh; y += 2) for (let x = 0; x < mw; x += 2) {
        if (d[(y * mw + x) * 4 + 3] > 24) { x0 = Math.min(x0, x); x1 = Math.max(x1, Math.min(mw, x + 2)); y0 = Math.min(y0, y); y1 = Math.max(y1, Math.min(mh, y + 2)); }
      }
      // alphaBox 对外仍是「原图坐标」：吸附、菜单锚点都按 naturalWidth/naturalHeight 换算。
      maskScaleX = nw / mw; maskScaleY = nh / mh;
      alphaCanvas = canvas; alphaCtx = ctx;
      alphaBox = x1 > x0
        ? { x0: x0 * maskScaleX, y0: y0 * maskScaleY, x1: x1 * maskScaleX, y1: y1 * maskScaleY }
        : null;
    } catch (_) { alphaCanvas = null; alphaCtx = null; alphaBox = null; maskScaleX = 1; maskScaleY = 1; }
  }
  function applyCharacter(ch) {
    const images = data.characterImages || {};
    const { src, base } = window.PetPortrait.selectImage({
      character: ch, appearance: data.config.appearance, images,
      // 预览是临时角色，不能借用前台角色的休息/重试变体。
      portrait: previewCharacter ? null : data.portrait, now: Date.now(),
    });
    if (ch === character && src === imgSrc) return;
    const characterChanged = ch !== character;
    const hop = characterChanged && character !== null;
    const prevFile = portraitFile, crossFrom = characterChanged && portraitShown ? portraitShown : '';
    character = ch; imgSrc = src; portraitFile = src;
    if (crossFrom) {
      // 旧立绘留在下层 200ms 淡出，新立绘淡入，桌宠换工具角色不硬切。
      // 只有旧图是档位产物时才真正叠一张旧图：走原图兜底时不再解码第二张全尺寸位图，
      // 改成新立绘自己淡入（仍然不闪白）。
      const tiered = prevFile && crossFrom !== prevFile;
      if (tiered && prevImg) {
        prevImg.src = crossFrom;
        prevImg.hidden = false;
        root.classList.add('char-swap');
        clearTimeout(charSwapTimer);
        charSwapTimer = setTimeout(() => {
          root.classList.remove('char-swap');
          prevImg.hidden = true;
          prevImg.removeAttribute('src');
        }, 220);
      } else {
        root.classList.add('char-swap');
        clearTimeout(charSwapTimer);
        charSwapTimer = setTimeout(() => { root.classList.remove('char-swap'); }, 220);
      }
    }
    if (characterChanged && gifTimer) {
      pages = buildPages(); pageIdx = 0; bubbleMode = 'info'; renderPage(false); armBubbleTimer();
    }
    if (characterChanged) { alphaCanvas = null; alphaCtx = null; alphaBox = null; maskScaleX = 1; maskScaleY = 1; }
    img.onload = () => { buildAlphaMask(); reportBox(); };
    const fallbacks = [...new Set([base, images['deepseek-classic']])].filter((file) => file && file !== src);
    const triedOriginal = new Set();
    const load = (file) => { const url = portraitUrlFor(file); portraitShown = url; img.src = toFileUrl(url); };
    const loadOriginal = (file) => { portraitShown = file; img.src = toFileUrl(file); };
    img.onerror = () => {
      // 档位产物解码失败 → 先回落到同一张立绘的原图，再走既有角色兜底（绝不白屏）。
      if (portraitShown && portraitFile && portraitShown !== portraitFile && !triedOriginal.has(portraitFile)) {
        triedOriginal.add(portraitFile); loadOriginal(portraitFile); return;
      }
      const fallback = fallbacks.shift();
      if (fallback) load(fallback);
      else { alphaCanvas = null; alphaCtx = null; alphaBox = null; reportBox(); }
    };
    if (src) load(src);
    if (hop) { root.classList.add('hop'); setTimeout(() => root.classList.remove('hop'), 520); }
  }
  // 尺寸（--base / 窗口 resize / dpr）变化后重新解析档位：不能一直用首次算出的档。
  function reapplyPortraitTier() {
    if (!portraitFile || !img) return;
    const url = portraitUrlFor(portraitFile);
    if (url === portraitShown) return;
    const prev = portraitShown;
    portraitShown = url;
    img.src = toFileUrl(url);
    // 档位变了说明显示尺寸变了，旧图不再适用；交叉淡入层直接撤掉。
    if (prevImg && prevImg.hidden === false && prevImg.getAttribute('src') === prev) {
      prevImg.hidden = true; prevImg.removeAttribute('src');
    }
  }
  function applyColors() {
    const previewPalette = previewCharacter
      ? (data.characters || []).find((c) => c.id === previewCharacter)?.colors : null;
    const pal = (previewPalette && previewPalette.length === 3) ? previewPalette
      : (data.colors && data.colors.length === 3) ? data.colors
        : ((data.characters || []).find((c) => c.id === character) || {}).colors || ['#203170', '#536ba9', '#9fb0d9'];
    document.documentElement.style.setProperty('--line', pal[0]); document.documentElement.style.setProperty('--text', pal[1]); document.documentElement.style.setProperty('--hint', pal[2]);
  }
  function applyMood() {
    const shown = displayCharacter();
    const s = providerForCharacter(shown) ? data.snapshots[providerForCharacter(shown).id] : null;
    const f = s && Number.isFinite(s.fraction) ? s.fraction : 0.6;
    // 额度只带来轻微体型变化，避免低额度时把立绘明显压瘦。
    document.documentElement.style.setProperty('--chub', (0.98 + Math.max(0, Math.min(1, f)) * 0.04).toFixed(3));
    // --chub 变了 → 命中测试的横向缩放缓存必须跟着重算。
    refreshHitGeometry();
  }

  // 图片在窗口内的实际可见区域（用于吸附）。只用布局值计算，不受镜像/压扁/上下浮动等 transform 影响，
  // 这样转身动画进行到一半时上报的框也是准的。
  const wrap = $('#img-wrap');
  function imgRect(flip) {
    const rootL = root.offsetLeft, rootT = root.offsetTop, rootW = root.offsetWidth;
    const ww = wrap.offsetWidth, wh = wrap.offsetHeight;
    // 根节点镜像后，img-wrap 从右下角变到左下角
    const wl = rootL + (flip ? rootW - wrap.offsetLeft - ww : wrap.offsetLeft), wt = rootT + wrap.offsetTop;
    if (!alphaBox || !img.naturalWidth) return { left: wl, top: wt, width: ww, height: wh };
    // object-fit: contain, bottom 对齐
    const s = Math.min(ww / img.naturalWidth, wh / img.naturalHeight);
    const dw = img.naturalWidth * s, dh = img.naturalHeight * s;
    const ox = wl + (ww - dw) / 2, oy = wt + wh - dh;
    // 图片本身还有一个以底边中点为原点的横向 --chub 缩放
    const chub = Number(getComputedStyle(document.documentElement).getPropertyValue('--chub')) || 1;
    const cx = ox + dw / 2, rel = flip ? dw - alphaBox.x1 * s : alphaBox.x0 * s;
    return { left: cx + (rel - dw / 2) * chub, top: oy + alphaBox.y0 * s, width: (alphaBox.x1 - alphaBox.x0) * s * chub, height: (alphaBox.y1 - alphaBox.y0) * s };
  }
  function reportBox() {
    const flip = root.classList.contains('left');
    // 吸附框重算的时机就是几何可能变了的时机（换图 / resize / 转身 / --chub）：
    // 顺手把命中测试的布局缓存刷新掉，mousemove 上就不再需要同步布局。
    refreshHitGeometry();
    const r = imgRect(flip);
    window.pet.send('pet:box', { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), flipped: flip });
  }
  let turnAnimation = null;
  // T-069：命中测试的布局缓存只在「几何真的在动」时退回实时读取。
  // .body.pressed（0.22s 过渡）、.hop .body（0.5s 动画）、转身（0.42s）都会改 transform，
  // 改动前 hitTest 每帧读的是带 transform 的实时矩形；缓存后必须在这几段过渡里同样实时读，
  // 否则过渡期间轮廓边缘的命中结果会变。稳态（没有这些类变化）下 mousemove 不触发同步布局。
  const GEOMETRY_CLASSES = ['pressed', 'hop', 'left', 'char-swap'];
  function watchGeometryClasses(node) {
    if (typeof MutationObserver !== 'function' || !node) return;
    new MutationObserver((records) => {
      for (const record of records) {
        const before = String(record.oldValue || '').split(/\s+/);
        const now = String(node.getAttribute ? node.getAttribute('class') || '' : '').split(/\s+/);
        if (GEOMETRY_CLASSES.some((name) => before.includes(name) !== now.includes(name))) {
          hitGeom = null; hitGeomLiveUntil = Date.now() + 600; return;
        }
      }
    }).observe(node, { attributes: true, attributeFilter: ['class'], attributeOldValue: true });
  }
  watchGeometryClasses(root);
  watchGeometryClasses(body);
  // 用位移和轻微的整体弹性转身，不把横向比例插值到零。吸附始终使用最终布局。
  function setFlip(flip) {
    if (root.classList.contains('left') === flip) { reportBox(); return; }
    const before = wrap.getBoundingClientRect();
    if (turnAnimation) { turnAnimation.cancel(); turnAnimation = null; }
    root.classList.toggle('left', flip);
    const after = wrap.getBoundingClientRect();
    const margin = Math.min(8, after.width * 0.04);
    const screenDx = Math.max(-after.left + margin, Math.min(innerWidth - after.right - margin, before.left - after.left));
    const parentScale = after.width / wrap.offsetWidth || 1;
    const dx = screenDx * (flip ? -1 : 1) / parentScale;
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const lift = Math.min(6, wrap.offsetHeight * 0.025);
      turnAnimation = wrap.animate([
        { transform: `translateX(${dx}px) scale(.97)`, offset: 0 },
        { transform: `translateY(${-lift}px) scale(1.015)`, offset: 0.58 },
        { transform: 'translateY(0) scale(.99)', offset: 0.82 },
        { transform: 'none', offset: 1 },
      ], { duration: 420, easing: 'cubic-bezier(.22,.75,.3,1)' });
      const current = turnAnimation;
      current.onfinish = () => { if (turnAnimation === current) turnAnimation = null; };
    }
    reportBox();
  }

  // ---------- 气泡内容 ----------
  function headpatFor(ch) {
    const images = data.characterImages || {};
    return data.config.appearance.headpatStyle === 'gentle'
      ? images[`headpat-${ch}`] : (images[ch === 'seed' ? 'nailong-seed' : `rub-${ch}`] || images[`headpat-${ch}`]);
  }
  function setLines(lines, opts = {}) {
    rollVersion++;
    clearTimeout(gifTimer); gifTimer = null;
    const els = [l1, l2, l3];
    gif.style.display = 'none';
    if (lines && lines.gif) {
      const headpat = headpatFor(character);
      if (!headpat) { setLines([null, { t: '好模型… ↓', s: 'B' }, null]); return; }
      gif.removeAttribute('src'); gif.src = 'file:///' + headpat.replace(/^\/+/, ''); gif.style.display = 'block';
      els.forEach((e) => { e.style.display = 'none'; });
      // 动图短暂播放后恢复额度页；悬停暂停文字计时不应让表情包无限循环。
      gifTimer = setTimeout(() => {
        gifTimer = null; gif.style.display = 'none'; gif.removeAttribute('src');
        if (bubble.classList.contains('open') && bubbleMode === 'random') {
          pages = buildPages(); pageIdx = 0; bubbleMode = 'info'; renderPage(false); armBubbleTimer();
        }
      }, 1200);
      return;
    }
    gif.removeAttribute('src');
    for (let i = 0; i < 3; i++) {
      const e = els[i], ln = lines[i];
      if (!ln) { e.style.display = 'none'; e.textContent = ''; continue; }
      e.style.display = '';
      e.className = ({ A: 'label', B: 'amount', P: 'amount mid', S: 'amount small', C: 'hint' }[ln.s] || 'label') + (ln.w ? ' wrap' : '') + (ln.s === 'A' && ln.t.length > 11 ? ' tight' : '');
      e.style.color = ln.c || '';
      // T-073：额度用尽提醒的「状态 + 恢复途径」拆成多行，状态加粗，恢复途径保持常规字重。
      // 文本节点照旧写进 DOM，title / textContent / 无障碍朗读都拿到完整文案。
      if (Array.isArray(ln.recoveryLines) && ln.recoveryLines.length) {
        const copy = document.createElement('span');
        copy.style.whiteSpace = 'pre-line';
        const status = document.createElement('strong');
        status.textContent = ln.t;
        copy.append(status, '\n' + ln.recoveryLines.join('\n'));
        e.replaceChildren(copy);
      } else e.textContent = ln.t;
    }
    if (opts.fade) { textBox.classList.remove('fade'); void textBox.offsetWidth; textBox.classList.add('fade'); }
  }
  function amountStyle(t) { return t.length > 9 ? 'S' : t.length > 6 ? 'P' : 'B'; }
  function shortName(p) { const n = String(p.name || quotaHostname(p) || p.id || '').replace(/\s*\/.*$/, '').replace(/^中转站\s*/, '').replace(/^https?:\/\//, '').trim(); return n.length > 13 ? n.slice(0, 12) + '…' : n; }
  function quotaHostname(provider) { return window.PetUsage.providerHostname(provider); }
  // T-058：气泡是 SVG 文本，不做 DOM chip；用「官方 · / API · / 中转 ·」短前缀标清额度源。
  // T-081：套餐源由主进程按 provider id 直接下发 null，不显示任何来源徽标。
  function sourceFamily(provider) {
    const id = provider && provider.id;
    const byId = data.providerFamilyById;
    if (byId && typeof byId === 'object' && Object.prototype.hasOwnProperty.call(byId, id)) return byId[id];
    const families = data.providerFamilies || {};
    return families[provider && provider.type] || null;
  }
  function sourceBadgeText(family) {
    return family === 'harness' ? '官方' : family === 'api' ? 'API' : family === 'relay' ? '中转' : '';
  }
  function sourceName(provider, label) {
    const badge = sourceBadgeText(sourceFamily(provider));
    return badge ? badge + ' · ' + label : label;
  }
  // T-073（T-034 移植）：中转站额度页与设置页同口径——
  // 指标名与指标说明都直接取 window.PetUsage.relayMetric，不再各写一套说法。
  // 「当前路由页」与「后台额度页」共用这一个拼法，同一来源翻页时提示不再变样。
  function relayHint(metric, provider, staleText) {
    const used = metric.kind === 'used';
    return [
      used ? metric.label : Number.isFinite(metric.value) ? metric.hint : '',
      quotaHostname(provider),
      staleText,
    ].filter(Boolean).join(' · ');
  }
  function currentHarness() {
    return data.currentHarness && typeof data.currentHarness === 'object' ? data.currentHarness : null;
  }
  // T-081：MiniMax-M4 按官方规则只消耗每周额度，套餐页不再展示对它无意义的 5 小时窗口。
  function minimaxWeeklyOnly(provider) {
    return !!provider && provider.type === 'minimax'
      && String(provider.auth || '').toLowerCase() === 'plan'
      && /MiniMax[- ]?M4/i.test(String(data.currentModelLabel || ''));
  }

  function geminiQuotaLines(s, warnPercent, staleText) {
    const models = (s.geminiModelWindows || []).filter((m) => Number.isFinite(m?.usedPercent));
    const names = { pro: 'Pro', flash: 'Flash', other: '其他' };
    const windows = s.windows.filter((w) => !w?.expired && Number.isFinite(w?.usedPercent));
    if (!windows.length) return [];
    const groups = windows.map((w) => {
      const values = models.filter((m) => m.group === w.key).map((m) => Math.round(100 - m.usedPercent));
      const low = values.length ? Math.min(...values) : Math.round(100 - w.usedPercent);
      const high = values.length ? Math.max(...values) : low;
      return `${names[w.key] || w.label} ${high <= 1 ? '不可用' : low + (low === high ? '' : '–' + high) + '%'}`;
    });
    return [
      { t: `剩余 ${groups.join(' · ')}`, s: 'S', w: true, c: windows.some((w) => w.usedPercent >= warnPercent) ? '#e0433f' : '' },
      { t: staleText || (models.length ? '模型明细与重置时间见面板' : '各组最低剩余'), s: 'C', w: true },
    ];
  }

  // T-158：气泡的提示行只有一行宽，共享文案带供应商名且长度不受控，会把整页挤到下限字号并裁行。
  // 本页标题行已经写明数据源，提示行只留「截至时间 + 会自动更新」；刷新失败仍用共享文案（本来就短）。
  function bubbleStaleNote(s) {
    if (!s.stale) return null;
    if (!s.ok || s.error) return window.PetUsage.staleNote(s, null);
    return window.PetUsage.recordTime(s);
  }

  function buildPages() {
    const out = [];
    const cfgP = quotaProviders();
    const route = data.quotaRoute;
    const portrait = activePortrait();
    const host = currentHarness();
    const ids = Array.isArray(data.activeProviders) ? data.activeProviders : [];
    const ordered = ids.map((id) => cfgP.find((p) => p.id === id)).filter(Boolean);
    const toolTitle = route?.label || (host?.host === route?.tool && host?.label)
      || route?.tool;
    const officialGemini = route?.tool === 'gemini' && route.mode === 'official'
      ? cfgP.filter((p) => p.type === 'gemini' && p.auth !== 'relay' && !data.snapshots[p.id]?.relay) : [];
    const currentId = route?.mode === 'matched' ? route.id : officialGemini.length === 1 ? officialGemini[0].id : null;
    if (!ordered.length && (currentId || host?.kind !== 'exclusive')) {
      const source = providerForCharacter(character);
      if (source) ordered.push(source);
    }
    if (['retry', 'signin'].includes(portrait?.variant) && !ordered.some((p) => p.id === portrait.providerId)) {
      const source = cfgP.find((p) => p.id === portrait.providerId);
      if (source) ordered.unshift(source);
    }
    const seenWallets = new Set();
    for (const p of ordered) {
      const s = data.snapshots[p.id];
      if (!s || (!s.ok && !s.stale) || (p.type === 'kimi' && !window.PetUsage.quotaWindows(p, s).length)) continue;
      const wallet = window.PetUsage.walletIdentity(p, s);
      if (wallet && seenWallets.has(wallet)) continue;
      if (wallet) seenWallets.add(wallet);
      const led = data.ledgers[p.id];
      const statusText = portrait?.providerId === p.id
        ? ({ retry: '额度查询重试中', signin: '额度查询需重新登录' })[portrait.variant] : null;
      const staleText = statusText || (p.type === 'antigravity' && s.stale ? window.PetUsage.recordTime(s) : bubbleStaleNote(s));
      const current = toolTitle && p.id === currentId;
      const name = sourceName(p, current ? toolTitle : shortName(p));
      if (p.type === 'gemini' && s.source === 'api-key') continue;
      if (p.type === 'gemini' && !s.relay && s.windows?.length) {
        const lines = geminiQuotaLines(s, Number(p.warnPercent) || 90, staleText);
        if (lines.length) out.push({ pid: p.id, lines: [{ t: name, s: 'A' }, ...lines] });
        continue;
      }
      if (window.PetUsage.isRelay(p, s) || (current && (Number.isFinite(s.balance) || Number.isFinite(s.usedTotal)))) {
        const metric = window.PetUsage.relayMetric(s, led);
        if (!Number.isFinite(metric.value)) continue;
        const t = fmtMoney(metric.value, s.currency);
        out.push({ pid: p.id, lines: [
          { t: current ? name : name + ' ' + metric.label, s: 'A', w: true },
          { t, s: amountStyle(t), roll: metric.value, cur: s.currency },
          { t: current ? relayHint(metric, p, staleText) : staleText || relayHint(metric, p, ''), s: 'C', w: true },
        ] });
        continue;
      }
      if (Number.isFinite(s.balance)) {
        const t = fmtMoney(s.balance, s.currency);
        out.push({ pid: p.id, lines: [{ t: name + ' 余额', s: 'A' }, { t, s: amountStyle(t), roll: s.balance, cur: s.currency }, { t: staleText || (led && Number.isFinite(led.todayUsage) ? '今日已用 ' + fmtMoney(led.todayUsage, s.currency) : ''), s: 'C' }] });
      } else if (s.windows && s.windows.length) {
        let windows = window.PetUsage.quotaWindows(p, s).filter(w => !w.expired && (Number.isFinite(w.usedPercent) || Number.isFinite(w.remaining) || w.exhausted));
        if (minimaxWeeklyOnly(p)) windows = windows.filter(w => w.key !== '5h');
        const scope = w => {
          if (p.type === 'antigravity') return w.pool;
          if (p.type === 'codex' && ['primary', 'secondary'].includes(w.key)) return 'codex';
          if (p.type === 'minimax' && ['5h', 'weekly'].includes(w.key)) return 'plan';
          return p.type === 'zhipu' && w.windowMinutes ? /(?:积分|Token|MCP|额度)$/i.exec(w.label)?.[0] : '';
        };
        const blocked = new Map();
        for (const w of windows) {
          if (!scope(w) || !window.PetUsage.windowUnavailable(w)) continue;
          const old = blocked.get(scope(w));
          if (!old || (w.resetsAt || 0) > (old.resetsAt || 0)) blocked.set(scope(w), w);
        }
        windows = windows.filter(w => !blocked.has(scope(w)) || blocked.get(scope(w)) === w);
        for (const w of windows) {
          const left = w.resetsAt > Date.now() / 1000 ? fmtLeft(w.resetsAt - Date.now() / 1000) : '';
          const warn = w.usedPercent >= (Number(p.warnPercent) || 90);
          const rem = Number.isFinite(w.remaining) ? `剩 ${w.remaining.toLocaleString()}` : '';
          const sub = staleText || [rem && Number.isFinite(w.usedPercent) ? `已用 ${Math.round(w.usedPercent)}%` : '', left ? `${left}后${w.resetsAtLabel || '重置'}` : ''].filter(Boolean).join(' · ') || (s.plan ? String(s.plan).toUpperCase() : '');
          out.push({ pid: p.id, lines: [{ t: `${name} ${w.label}`, s: 'A' }, { t: window.PetUsage.windowUnavailable(w) ? (s.stale ? '上次已不可用' : '不可用') : rem || (p.type === 'antigravity' ? `剩 ${Math.round(window.PetUsage.remainingPercent(w))}%` : `已用 ${Math.round(w.usedPercent)}%`), s: 'P', c: warn ? '#e0433f' : '' }, { t: sub, s: 'C', w: sub.length > 16 }] });
        }
      }
      if (p.type === 'qoder') {
        const packs = [s.extra?.addOn && { ...s.extra.addOn, name: '加量包' }, ...(s.extra?.dedicated || [])];
        for (const pack of packs) {
          if (!pack?.available || !Number.isFinite(pack.remaining)) continue;
          out.push({ pid: p.id, lines: [{ t: name + ' ' + (pack.name || '专属包'), s: 'A' },
            { t: '剩 ' + pack.remaining.toLocaleString(), s: 'P' }, { t: staleText || '', s: 'C' }] });
        }
      }
      if (Number.isFinite(s.granted) && s.granted > 0) out.push({ pid: p.id, lines: [{ t: name + ' 赠送余额', s: 'A' }, { t: fmtMoney(s.granted, s.currency), s: 'P' }, { t: Number.isFinite(s.toppedUp) ? '充值余额 ' + fmtMoney(s.toppedUp, s.currency) : '', s: 'C' }] });
      if (!window.PetUsage.isRelay(p, s) && Number.isFinite(s.extra && s.extra.total) && !s.extra.unlimited) out.push({ pid: p.id, lines: [{ t: name + ' 令牌额度', s: 'A' }, { t: fmtMoney(s.extra.total, s.currency), s: 'P' }, { t: Number.isFinite(s.extra.used) ? '累计已用 ' + fmtMoney(s.extra.used, s.currency) : '', s: 'C' }] });

      // DeepSeek（DSH 模式）：额度后面紧跟峰谷时段页
      if (p.type === 'deepseek' && character === 'deepseek' && out.at(-1)?.pid === p.id) { const pk = peakPage(); if (pk) out.push(pk); }
    }
    if (!out.length) {
      const failedOfficial = host?.kind === 'exclusive' && (!route || route.mode === 'official')
        && ordered.some((p) => p.type === host.host && data.snapshots[p.id]?.ok === false);
      const t = failedOfficial ? '官方额度不可读' : route?.mode === 'external' && route.label ? route.label : '还没有额度记录';
      out.push({ lines: [{ t, s: 'A' }] });
    }
    return out;
  }
  // 气泡专属台词候选集：宿主 id 优先，其次宿主 look（动态工具如 minimax-code → minimax）；
  // 内置与生成两类都去重后返回。提取成纯函数便于 node 直接测。
  function quipPool(data, character, quips) {
    const info = (data.characters || []).find((c) => c.id === character) || {};
    const lookId = info.look || character;
    const gen = (data.quips && (data.quips[character] || data.quips[lookId])) || [];
    return [...new Set([...(quips[character] || quips[lookId] || []), ...gen])];
  }

  function randomLines() {
    const ap = data.config.appearance;
    const groups = [];
    groups.push({ w: 4, f: () => [null, { t: pick(['好模型... ↓', '好女孩...↓']), s: 'B' }, null] });
    const own = quipPool(data, character, QUIPS);
    groups.push({ w: 20, f: () => [null, { t: pick([...QUIPS_COMMON, ...own, ...own]), s: 'A', w: true }, null] });
    if (headpatFor(character)) groups.push({ w: 4, f: () => ({ gif: true }) });
    if (character === 'deepseek') groups.push({ w: 1, f: () => [null, { t: '哦鲸鲸... ', s: 'B' }, null] });
    let total = groups.reduce((a, g) => a + g.w, 0), r = Math.random() * total;
    for (const g of groups) { r -= g.w; if (r < 0) return g.f(); }
    return groups[groups.length - 1].f();
  }

  function renderPage(fade) {
    const pg = pages[pageIdx]; if (!pg) return;
    setLines(pg.lines, { fade });
    const roll = pg.lines[1]; if (roll && roll.roll !== undefined) {
      const key = pg.pid, target = roll.roll, from = Number.isFinite(lastBalance[key]) ? lastBalance[key] : target;
      if (from !== target) {
        const version = rollVersion, t0 = performance.now();
        // T-073（C2）：滚动期间每帧改写 #l2 文本会让气泡每帧重排（fitCopy 最多 14 轮强制同步布局）。
        // 滚动开始前已经由文本变更排过一次；滚动期间挂起，结束后补一次，中间帧不再排版。
        const fit = window.PetBubbleFit;
        if (fit) fit.suspend();
        const step = (t) => {
          if (version !== rollVersion || bubbleMode !== 'info') { if (fit) fit.resume(); return; }
          const k = Math.min(1, (t - t0) / 700), e = 1 - Math.pow(1 - k, 3);
          l2.textContent = fmtMoney(from + (target - from) * e, roll.cur);
          if (k < 1) requestAnimationFrame(step); else if (fit) fit.resume();
        };
        setTimeout(() => requestAnimationFrame(step), 250);
      }
      lastBalance[key] = target;
    }
  }
  function refreshInfoPages(reset = false) {
    const next = buildPages();
    const previous = pages[pageIdx];
    pageIdx = !reset && pageIdx > 0 ? findInfoPage(next, previous) : 0;
    pages = next;
    renderPage(false);
  }

  function findInfoPage(list, previous) {
    if (!previous) return 0;
    return Math.max(0, list.findIndex((page) => page.pid === previous.pid && page.lines[0]?.t === previous.lines[0]?.t));
  }

  // ---------- 主气泡让位（T-073） ----------
  // 只回报开合状态，不把气泡内容发给主进程；主进程用它在极端同显时补一次让位。
  function reportBubbleState() {
    const open = bubble.classList.contains('open');
    const mode = bubbleMode || '';
    if (lastBubbleReport && lastBubbleReport.open === open && lastBubbleReport.mode === mode) return;
    lastBubbleReport = { open, mode };
    window.pet.send('pet:bubble', lastBubbleReport);
  }

  function queueNotice(notice, front = false) {
    if (!notice) return;
    if (notice.id && noticeQueue.some((item) => item.id === notice.id)) return;
    if (front) noticeQueue.unshift(notice); else noticeQueue.push(notice);
  }

  function clearBubbleVisual() {
    clearTimeout(bubbleTimer); bubbleTimer = null;
    clearTimeout(gifTimer); gifTimer = null;
    gif.style.display = 'none'; gif.removeAttribute('src'); readingBubble = false;
    rollVersion++;
    bubble.classList.remove('open', 'compact', 'notice', 'handoff');
    bubbleMode = null; noticeLink = null; noticeId = null;
    bubble.title = ''; l2.title = ''; l3.title = '';
    activeNotice = null;
  }

  // 让位：记下卡片出现前的主气泡模式；通知先插回队首，等卡片收起后再显示。
  function concealForOverlay() {
    bubble.classList.add('yielding');
    if (bubble.classList.contains('open') || bubbleMode) {
      // 每次真正收起当前气泡都以它为准，避免上一轮没消费完的 overlayBefore 污染恢复。
      if (bubbleMode === 'notice' && activeNotice) {
        queueNotice(activeNotice, true);
        overlayBefore = null;
      } else if (handoffView) {
        overlayBefore = { mode: 'handoff', handoff: handoffView, page: 0 };
      } else if (bubbleMode) {
        overlayBefore = { mode: bubbleMode, page: bubbleMode === 'info' ? pages[pageIdx] : null };
      }
      handoffView = null;
      handoffContent.hidden = true;
      clearBubbleVisual();
      reportBubbleState();
    }
  }

  function resumeFromOverlay() {
    bubble.classList.remove('yielding');
    const ap = data.config && data.config.appearance;
    const before = overlayBefore;
    overlayBefore = null;
    if (!ap) {
      pendingHandoff = null;
      pendingSay = null;
      return;
    }
    // 1) 卡片期间到达的交接状态优先；2) 未读事件气泡补显；3) 再恢复原主气泡。
    if (pendingHandoff) {
      const view = pendingHandoff; pendingHandoff = null;
      renderHandoff(view);
      return;
    }
    if (noticeQueue.length) { drainNotices(); return; }
    if (!ap.bubbleOn) { pendingSay = null; return; }
    if (pendingSay) {
      const sayArgs = pendingSay; pendingSay = null;
      say(sayArgs.lines, sayArgs.seconds, sayArgs.restoreInfo, sayArgs.compact);
      return;
    }
    if (!before) return;
    if (before.mode === 'usage-rate') { syncUsageBubble(); return; }
    if (before.mode === 'handoff' && before.handoff) { renderHandoff(before.handoff); return; }
    if (before.mode === 'notice' && before.notice) { showNotice(before.notice); return; }
    showBubble({ random: before.mode === 'random' });
    if (before.mode === 'info' && bubbleMode === 'info' && before.page) {
      pageIdx = findInfoPage(pages, before.page);
      renderPage(false);
    }
  }

  function applyOverlay(state) {
    const next = !!(state && state.open);
    const force = !!(state && state.force);
    if (next === overlayOpen) {
      // 极端同显：渲染层已经收到过让位却还有气泡开着，强制再收一次；事件泡先回队列。
      if (next && force) concealForOverlay();
      return;
    }
    overlayOpen = next;
    if (next) {
      concealForOverlay();
    } else {
      resumeFromOverlay();
    }
    reportBubbleState();
  }

  function showBubble({ random = false, headpat = false } = {}) {
    const ap = data.config.appearance; if (!ap.bubbleOn) return;
    if (overlayOpen) return;
    if (handoffView && !handoffView.done) { renderHandoff(handoffView); return; }
    if (handoffView) hideBubble();
    leaveHandoff();
    if (bubble.classList.contains('compact')) return;
    if (bubbleMode === 'notice' || noticeQueue.length) { drainNotices(); return; }
    clearTimeout(bubbleTimer); bubble.classList.remove('notice', 'compact');
    pages = buildPages(); pageIdx = 0; bubbleMode = random || headpat ? 'random' : 'info';
    if (headpat) setLines({ gif: true }); else if (random) setLines(randomLines()); else renderPage(false);
    bubble.classList.add('open');
    armBubbleTimer();
    reportBubbleState();
  }
  let rateTimer = null;
  let shownRate = null;
  let dismissedRate = null;
  // T-059: 气泡只接受有效速率样本，并统一给出值/单位/来源/观察窗口。
  // 放成纯函数，离屏回放和回归可以直接核对文案，不必驱动整套气泡状态。
  // t059-format-rate:begin
  function formatUsageRate(rate, source, now = Date.now(), sourceDetail = '') {
    if (!rate || (rate.kind !== 'money' && rate.kind !== 'window')) return null;
    if (!Number.isFinite(rate.perHour) || !(rate.perHour > 0)) return null;
    if (!Number.isFinite(rate.expiresAt) || rate.expiresAt <= now) return null;
    // 不足一分钟的样本不当作速度（刷新间隔最短 60 秒；手动连点不应造出尖峰）。
    if (!Number.isFinite(rate.elapsedMs) || rate.elapsedMs < 60000) return null;
    const value = rate.perHour.toLocaleString('zh-CN', { maximumSignificantDigits: 3 });
    const unit = rate.currency === 'CNY' ? '¥' : rate.currency === 'USD' ? '$'
      : rate.currency ? String(rate.currency) + ' ' : '';
    const speed = rate.kind === 'window' ? value + '%/h' : unit + value + '/h';
    const span = Math.max(1, Math.round(rate.elapsedMs / 60000)) + ' 分钟';
    const title = [source, rate.label, '消耗速度'].filter(Boolean).join(' ');
    const caption = [sourceDetail, '近 ' + span + '的平均速度'].filter(Boolean).join(' · ');
    return { title, speed, caption, text: JSON.stringify([title, speed, caption]) };
  }
  // t059-format-rate:end
  function rateSource(provider) {
    const route = data.quotaRoute;
    if (route?.mode === 'matched' && route.id === provider.id) {
      return route.label || (data.currentHarness?.host === route.tool && data.currentHarness.label) || shortName(provider);
    }
    return shortName(provider);
  }
  function syncUsageBubble() {
    clearTimeout(rateTimer); rateTimer = null;
    const provider = providerForCharacter(character);
    const rate = data.config?.appearance?.bubbleOn && provider && data.usageRates?.[provider.id];
    const view = rate ? formatUsageRate(rate, rateSource(provider), Date.now(),
      provider.type === 'newapi' || provider.type === 'custom' || provider.type === 'openai'
        ? quotaHostname(provider) : '') : null;
    if (!view) {
      if (bubbleMode === 'usage-rate') hideBubble();
      shownRate = null;
      return;
    }
    // 用户右键收起的旧速率不回来；同一来源有了新消耗（lastConsumptionAt 变化）才再弹。
    if (dismissedRate?.providerId === provider.id && dismissedRate.at === rate.lastConsumptionAt) {
      if (bubbleMode === 'usage-rate') hideBubble();
      shownRate = null;
      return;
    }
    // 让位期间不显示，也不占用之后恢复时的“旧速率已收起”判断。
    if (overlayOpen) { shownRate = null; return; }
    if (pressing || dragging || noticeQueue.length || handoffView
      || (bubbleMode && bubbleMode !== 'usage-rate')) return;
    // 来源/速率/窗口任一变化都重绘；切到共享同一额度的角色时文案相同，不闪。
    const current = provider.id + '\n' + view.text;
    if (bubbleMode !== 'usage-rate' || shownRate !== current) {
      bubble.classList.remove('notice', 'compact');
      setLines([{ t: view.title, s: 'A', w: true }, { t: view.speed, s: 'S', w: true }, { t: view.caption, s: 'C' }]);
      bubbleMode = 'usage-rate';
      bubble.classList.add('open');
      shownRate = current;
      reportBubbleState();
    }
    rateTimer = setTimeout(syncUsageBubble, Math.min(Math.max(1000, rate.expiresAt - Date.now()), 2147483647));
  }
  function armBubbleTimer() {
    clearTimeout(bubbleTimer);
    if (gifTimer || bubbleMode === 'usage-rate') return;
    if (readingBubble) return;
    const ap = data.config.appearance;
    bubbleTimer = setTimeout(hideBubble, bubbleMode === 'notice' ? 15000 : (Number(ap.bubbleSeconds) || 5) * 1000);
  }
  function hideBubble() {
    // 让位兜底硬隐藏时不能把正在显示的事件气泡吞掉：插回队首，卡片收起后补显。
    if (overlayOpen) {
      if (activeNotice) queueNotice(activeNotice, true);
      else if (handoffView && !overlayBefore) overlayBefore = { mode: 'handoff', handoff: handoffView, page: 0 };
    }
    leaveHandoff();
    clearTimeout(bubbleTimer); bubbleTimer = null;
    clearTimeout(gifTimer); gifTimer = null; gif.style.display = 'none'; gif.removeAttribute('src'); readingBubble = false;
    rollVersion++;
    bubble.classList.remove('open', 'compact');
    bubbleMode = null; noticeLink = null; noticeId = null;
    bubble.title = ''; l2.title = ''; l3.title = '';
    activeNotice = null;
    reportBubbleState();
    setTimeout(drainNotices, 400);
  }
  function bubbleClick() {
    if (handoffView) {
      // 纯通知交接（已结束且侧边没有可点按钮）：点气泡本身即可收起
      if (handoffView.done && !window.PetHandoffView.actionsVisible(handoffView)) hideBubble();
      return;
    }
    if (bubbleMode === 'notice') {
      // 送额度提醒：点一下就算已领取，停止重复提醒
      if (activeNotice && activeNotice.claimKey) { window.pet.send('gift:claim', activeNotice.claimKey); hideBubble(); return; }
      if (noticeLink) window.pet.send('open-external', noticeLink); if (noticeId) window.pet.send('notification:read', noticeId); hideBubble(); return;
    }
    if (bubbleMode === 'info' && pageIdx < pages.length - 1) { pageIdx++; renderPage(true); armBubbleTimer(); return; }
    if (bubbleMode === 'info' && data.config.appearance.quipsOn) { bubbleMode = 'random'; setLines(randomLines(), { fade: true }); armBubbleTimer(); return; }
    pages = buildPages(); pageIdx = 0; bubbleMode = 'info'; renderPage(true); armBubbleTimer();
  }
  function quotaResetText(text) {
    if (/^等下个周期自动重置[。]?$/.test(text)) return '下个周期自动重置';
    const timed = text.match(/^((?:\d+天)?\d+h(?:\d+m)?|\d+m)后自动重置[。]?$/);
    if (!timed) return text;
    return timed[1].replace(/(\d+)(天|h|m)/g, (_, value, unit) => `${value} ${{ 天: '天', h: '小时', m: '分钟' }[unit]} `).trim() + '后重置';
  }
  // T-073（T-034 移植）：额度用尽提醒原来把来源、用尽状态、恢复途径和操作提示挤在一段里，
  // 重复且强制断行。这里从已存通知的标题/正文还原三层：来源 / 状态 + 恢复途径 / 操作。
  // 文案对不上（历史提醒、别的通知类型）时返回 null，调用方原样回退。
  function quotaNoticeLines(title, body, action) {
    const exhausted = body.trim().match(/^(.+?)用完了[，。]\s*([\s\S]+)$/);
    if (!exhausted) return null;
    const [, label, recovery] = exhausted;
    const sourceTitle = title.replace(/^🍗\s*/u, '');
    const suffix = ['又用完了', '用完了', '还没额度'].map((end) => ` ${label}${end}`).find((end) => sourceTitle.endsWith(end));
    if (!suffix) return null;
    const source = sourceTitle.slice(0, -suffix.length).trim();
    if (!source) return null;

    const windowName = label.replace(/(\d)(小时|分钟|天)/g, '$1 $2').replace(/(\d)分(?=额度|$)/g, '$1 分钟');
    const quota = /(?:额度|限额|积分)$/.test(windowName) ? windowName : `${windowName}${/[a-z]$/i.test(windowName) ? ' ' : ''}额度`;
    const status = `${quota}${suffix.endsWith('又用完了') ? '又用完了' : '已用完'}`;
    const credits = recovery.match(/^还有 (\S+) credits 可以顶上（继续跑会消耗 credits）；或者(.+)$/);
    const zcode = recovery.match(/^ZCode 端内闲时会发「重置机会」，留意输入框右下角的重置提示，点一下立即回满；没有的话(.+)$/);
    let recoveryLines = [quotaResetText(recovery)];
    if (credits) recoveryLines = [`可用 ${credits[1]} credits 继续运行`, quotaResetText(credits[2])];
    if (zcode) recoveryLines = ['ZCode 闲时发重置机会', '点输入框右下角提示即回满', quotaResetText(zcode[1])];
    return [
      { t: source, s: 'A', w: true },
      { t: status, recoveryLines, s: 'S', w: true },
      { t: action, s: 'C', w: true },
    ];
  }

  function showNotice(n) {
    if (overlayOpen) { queueNotice(n, true); return; }
    activeNotice = n;
    clearTimeout(bubbleTimer);
    bubble.classList.remove('compact'); bubble.classList.add('notice');
    const body = String(n.body || '');
    const title = String(n.title || '').replace(/^[🎁💰⏰⚠️⛔🆕📣📰]+\s*/u, '');
    const isQuotaNotice = n.kind === 'stuck' && !!n.claimKey;
    const action = n.claimKey
      ? (isQuotaNotice ? '点击停止提醒' : '点一下气泡 = 已领取，停止提醒')
      : n.link ? '点击查看 · 右键收起' : '点击收起 · 消息中心可回看';
    const lines = (isQuotaNotice && quotaNoticeLines(title, body, action)) ||
      [{ t: title, s: 'A', w: true }, { t: body, s: 'S', w: true }, { t: action, s: 'C', w: true }];
    setLines(lines, { fade: bubble.classList.contains('open') }); textBox.scrollTop = 0; noticeLink = n.link || null; noticeId = n.id || null; bubbleMode = 'notice';
    bubble.classList.add('open');
    root.classList.add('hop'); setTimeout(() => root.classList.remove('hop'), 520);
    armBubbleTimer();
    reportBubbleState();
  }
  function drainNotices() {
    if (dragging || overlayOpen) return;
    if (noticeQueue.length && (!bubble.classList.contains('open') || bubbleMode === 'usage-rate')) {
      showNotice(noticeQueue.shift());
    } else {
      syncUsageBubble();
    }
  }

  // ---------- 鼠标穿透 ----------
  let pointerHit = false, pressing = false, rpress = false, dragging = false, start = null, pressAt = 0;
  let charRailHover = false, charRailSummonAt = 0;
  // T-069：蒙版坐标 → 原图坐标的放大倍数（档位图 1:1，原图兜底时 ≤512 缩放）。
  let maskScaleX = 1, maskScaleY = 1;
  // T-069：命中测试的布局量缓存。getBoundingClientRect / getComputedStyle 只在
  // 窗口 resize、数据变化、--chub 变化、换图、转身时重算（reportBox / applyMood 里刷新），
  // mousemove 路径上不再触发同步布局；像素映射与阈值与改动前完全一致。
  let hitGeom = null, hitGeomLiveUntil = 0;
  function computeHitGeometry() {
    const r = img.getBoundingClientRect();
    const chub = Number(getComputedStyle(document.documentElement).getPropertyValue('--chub')) || 1;
    const nw = Number(img.naturalWidth) || 0, nh = Number(img.naturalHeight) || 0;
    const s = nw && nh ? Math.min((r.width / chub) / nw, r.height / nh) : 0;
    return {
      left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height,
      chub, nw, nh, s, dw: nw * s * chub, dh: nh * s,
    };
  }
  function refreshHitGeometry() { hitGeom = computeHitGeometry(); return hitGeom; }
  // 过渡期间（pressed / hop / 转身 / char-swap 刚变化后的 600ms）退回实时读取，
  // 与改动前逐帧读带 transform 的矩形一致；稳态下用缓存，mousemove 不触发同步布局。
  function hitGeometry() {
    if (!hitGeom || Date.now() < hitGeomLiveUntil) return refreshHitGeometry();
    return hitGeom;
  }
  function hitTest(e) {
    const t = e.target; if (!t || !t.closest) return false;
    if (t.closest('#menu-btn')) return true;
    if (bubble.classList.contains('open') && t.closest('#bubble') && (t.tagName === 'path' || t.tagName === 'ellipse' || t.closest('#text') || t.closest('#handoff-content'))) return true;
    const g = hitGeometry();
    if (e.clientX < g.left || e.clientX >= g.right || e.clientY < g.top || e.clientY >= g.bottom) return false;
    if (!alphaCtx || !g.nw || !g.nh || !g.width || !g.height) return false;
    let px = Math.floor((e.clientX - (g.left + (g.width - g.dw) / 2)) / (g.s * g.chub));
    const py = Math.floor((e.clientY - (g.bottom - g.dh)) / g.s);
    if (root.classList.contains('left')) px = g.nw - 1 - px;
    if (px < 0 || py < 0 || px >= g.nw || py >= g.nh) return false;
    // 只读小蒙版：把原图坐标映射到蒙版坐标，不再每次从大 canvas 回读。
    const mx = Math.floor(px / maskScaleX), my = Math.floor(py / maskScaleY);
    if (mx < 0 || my < 0 || mx >= alphaCanvas.width || my >= alphaCanvas.height) return false;
    try { return alphaCtx.getImageData(mx, my, 1, 1).data[3] > 24; } catch (_) { return false; }
  }
  function updatePointerHit(hit, sync = false) {
    const changed = hit !== pointerHit;
    if (changed) root.classList.toggle('hover', hit);
    if (sync || changed) {
      pointerHit = hit;
      window.pet.send('mouse:ignore', !hit);
    }
    // 悬停/移开桌宠：值守条按需展开或收起（主进程在 always/off 模式下忽略）。
    if (hit !== charRailHover) {
      charRailHover = hit;
      charRailSummonAt = Date.now();
      window.pet.send('charrail:' + (hit ? 'summon' : 'leave'));
    } else if (hit && Date.now() - charRailSummonAt > 3000) {
      // 一直停在桌宠上也续命，9 秒计时从最后一次交互算起。
      charRailSummonAt = Date.now();
      window.pet.send('charrail:summon');
    }
  }
  document.addEventListener('mousemove', (e) => {
    if (!pressing && !rpress) updatePointerHit(hitTest(e));
  });
  document.addEventListener('mouseleave', () => {
    if (!pressing && !rpress) updatePointerHit(false);
  });
  function samplePointer(point, sync = false) {
    if (pressing || rpress) return;
    const target = point && document.elementFromPoint(point.x, point.y);
    updatePointerHit(!!target && hitTest({ target, clientX: point.x, clientY: point.y }), sync);
  }
  window.pet.on('mouse:sample', ({ point, sync }) => samplePointer(point, sync));
  document.addEventListener('lostpointercapture', (e) => {
    if (rpress) {
      rpress = false;
      body.classList.remove('pressed');
      root.classList.add('idle');
    }
    samplePointer({ x: e.clientX, y: e.clientY }, true);
  });

  // 菜单固定贴在桌宠身体上 1/4 高度那一行的实际边缘；右边放不下由主进程改放左边
  const menuAnchor = () => {
    // 右键菜单是低频路径：直接重算一次布局量，保证锚点跟着最新几何走。
    const g = refreshHitGeometry();
    if (!alphaBox || !g.nw) return { x: g.right, y: g.top + g.height / 4, left: g.left };
    const s = g.s, sx = s * g.chub;
    const ox = g.left + (g.width - g.nw * sx) / 2, oy = g.bottom - g.nh * s;
    const flip = root.classList.contains('left'), W = g.nw;
    // 图片包围盒常常撑满整宽，取锚点那一行真实不透明像素的左右边（读蒙版那一行）
    const ay = Math.floor(alphaBox.y0 + (alphaBox.y1 - alphaBox.y0) / 4);
    let a0 = alphaBox.x0, a1 = alphaBox.x1;
    try {
      const my = Math.min(alphaCanvas.height - 1, Math.max(0, Math.floor(ay / maskScaleY)));
      const d = alphaCtx.getImageData(0, my, alphaCanvas.width, 1).data; let l = -1, rr = -1;
      for (let i = 0; i < alphaCanvas.width; i++) if (d[i * 4 + 3] > 24) { if (l < 0) l = i; rr = i + 1; }
      if (l >= 0) { a0 = l * maskScaleX; a1 = rr * maskScaleX; }
    } catch (_) {}
    const x0 = flip ? W - a1 : a0, x1 = flip ? W - a0 : a1;
    return { x: ox + x1 * sx, y: oy + ay * s, left: ox + x0 * sx };
  };
  document.addEventListener('pointerdown', (e) => {
    // 右键和左键同一套手感：按下压扁+音效并让主进程先备好菜单，松开才弹
    if (e.button === 2) { if (!e.target.closest('#bubble') && hitTest(e)) { rpress = true; pressAt = Date.now(); e.target.setPointerCapture(e.pointerId); body.classList.add('pressed'); root.classList.remove('idle'); playSound('press'); window.pet.send('menu:prepare'); } return; }
    if (e.target.closest('#menu-btn')) return;
    if (e.target.closest('#handoff-content')) return;
    if (e.target.closest('#bubble') && bubble.classList.contains('open')) { if (!(bubbleMode === 'notice' && e.target.closest('#text'))) bubbleClick(); return; }
    if (!hitTest(e)) return;
    window.pet.send('charrail:summon');
    // 新一次按压开始：上一轮延后的单击动作作废。
    clearTimeout(clickTimer); clickTimer = null;
    pressing = true; dragging = false; start = { x: e.screenX, y: e.screenY }; pressAt = Date.now();
    e.target.setPointerCapture(e.pointerId);
    body.classList.add('pressed'); root.classList.remove('idle'); playSound('press');
  });
  document.addEventListener('pointermove', (e) => {
    if (!pressing) return;
    const dx = e.screenX - start.x, dy = e.screenY - start.y;
    if (!dragging && dx * dx + dy * dy > 9) { dragging = true; if (bubble.classList.contains('open')) hideBubble(); window.pet.send('drag:start', { x: start.x, y: start.y }); }
    if (dragging) window.pet.send('drag:move', { x: e.screenX, y: e.screenY });
  });
  const endPress = (e) => {
    if (!pressing) return; pressing = false;
    if (e.target.hasPointerCapture && e.target.hasPointerCapture(e.pointerId)) e.target.releasePointerCapture(e.pointerId);
    body.classList.remove('pressed'); root.classList.add('idle');
    const held = Date.now() - pressAt; setTimeout(() => playSound('release'), held < 350 ? Math.max(0, 250 - held) : 0);
    if (dragging) { dragging = false; window.pet.send('drag:end'); drainNotices(); return; }
    if (e.type === 'pointercancel') { drainNotices(); return; }
    if (bubbleMode === 'notice') return;
    // 单击动作延后约 250ms：双击发生时把它取消掉，不再先闪一下气泡。
    // 单击/双击各自的语义不变（单击开关气泡并触发刷新，双击收起气泡并启动）。
    clearTimeout(clickTimer);
    clickTimer = setTimeout(() => {
      clickTimer = null;
      if (bubble.classList.contains('open') && bubbleMode !== 'usage-rate') hideBubble(); else {
        showBubble();
        clearTimeout(refreshClickTimer);
        refreshClickTimer = setTimeout(() => { refreshClickTimer = null; window.pet.send('refresh'); }, 600);
      }
    }, 250);
  };
  document.addEventListener('pointerup', endPress); document.addEventListener('pointercancel', endPress);
  document.addEventListener('pointerup', (e) => {
    if (e.button !== 2 || !rpress) return; rpress = false;
    body.classList.remove('pressed'); root.classList.add('idle');
    const held = Date.now() - pressAt; setTimeout(() => playSound('release'), held < 350 ? Math.max(0, 250 - held) : 0);
    window.pet.send('context-menu', menuAnchor());
  });
  document.addEventListener('dblclick', (e) => { if (hitTest(e) && !e.target.closest('#bubble')) {
    // 双击：取消还没执行的单击动作（气泡不闪），再走双击自己的语义。
    clearTimeout(clickTimer); clickTimer = null;
    clearTimeout(refreshClickTimer); refreshClickTimer = null; hideBubble();
    pressing = false; dragging = false; pointerHit = false;
    root.classList.remove('hover'); body.classList.remove('pressed');
    window.pet.send('mouse:ignore', true);
    window.pet.send('launch');
  } });
  document.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (!e.target.closest('#bubble') || !bubble.classList.contains('open')) return;
    if (handoffView) { window.pet.send('context-menu', menuAnchor()); return; }
    if (bubbleMode === 'usage-rate') {
      const provider = providerForCharacter(character);
      const rate = provider && data.usageRates?.[provider.id];
      if (rate) dismissedRate = { providerId: provider.id, at: rate.lastConsumptionAt };
    }
    hideBubble();
  });
  menuBtn.addEventListener('click', (e) => { e.stopPropagation(); window.pet.send('panel:toggle'); });

  function playSound(kind) {
    const ap = data.config && data.config.appearance; if (!ap || ap.sound === 'off' || !(ap.volume > 0)) return;
    const set = ap.sound === 'duck' ? ['Ya1', 'Ya2'] : ['D1', 'D2'];
    const el = kind === 'press' ? sndPress : sndRelease; const src = `file:///${ASSETS}/sounds/${kind === 'press' ? set[0] : set[1]}.mp3`;
    if (el.getAttribute('src') !== src) el.setAttribute('src', src);
    el.volume = Math.min(1, ap.volume); el.currentTime = 0; el.play().catch(() => {});
  }

  // 值守条宿主悬停/点击 → 临时立绘；主进程中转，离开后发 null 恢复前台工具角色。
  window.pet.on('char-preview', (preview) => {
    const next = preview && typeof preview.character === 'string' ? preview.character : '';
    const host = preview && typeof preview.host === 'string' ? preview.host : '';
    if (next === previewCharacter && host === previewHost) return;
    previewCharacter = next;
    previewHost = host;
    root.dataset.preview = previewCharacter || '';
    if (!data || !data.config) return;
    updatePortrait();
    applyColors();
    applyMood();
    if (bubbleMode === 'info') refreshInfoPages(true);
  });
  // ---------- 数据 ----------
  window.pet.on('data', (d) => {
    const prevCharacter = character; data = d;
    const ap = d.config.appearance;
    const size = window.PetGeometry.windowSize(ap.scale);
    if (turnAnimation && document.documentElement.style.getPropertyValue('--base') !== size.base + 'px') {
      turnAnimation.cancel(); turnAnimation = null;
    }
    document.documentElement.style.setProperty('--base', size.base + 'px');
    document.documentElement.style.setProperty('--pad', size.padding + 'px');
    root.classList.add('idle');
    updatePortrait(); applyColors(); applyMood();
    // --base 变了（缩放）→ 档位要重新解析，不能一直用首次算出的档。
    reapplyPortraitTier();
    if (prevCharacter !== character) dismissedRate = null;
    if (!ap.bubbleOn && bubble.classList.contains('open')) hideBubble();
    else if (bubbleMode === 'info') refreshInfoPages(prevCharacter !== character);
    if (bubble.classList.contains('compact')) fitCompact();
    syncUsageBubble();
    setTimeout(reportBox, 80);
  });
  window.pet.on('notify', (n) => {
    if (n.id && seenNotices.has(n.id)) return;
    if (n.id) seenNotices.add(n.id);
    queueNotice(n);
    if (!overlayOpen) drainNotices();
  });
  bubble.addEventListener('pointerenter', () => { readingBubble = true; if (bubbleMode !== 'status') clearTimeout(bubbleTimer); });
  bubble.addEventListener('pointerleave', () => { readingBubble = false; if (bubbleMode !== 'status' && bubble.classList.contains('open')) armBubbleTimer(); });
  // 额度页的 30 秒刷新已并入 refreshPowerState（F：两个 30 秒定时器合并成一个）。
  textBox.addEventListener('click', () => { if (bubbleMode === 'notice') bubbleClick(); });
  window.pet.on('snap', (s) => setFlip(!!s.flip));
  // compact：交接进度。第一行进左上角小云朵，其余两行进大气泡
  function fitCompact() {
    bubble.classList.remove('dense');
    const unit = root.offsetWidth / 1026;
    if (textBox.offsetHeight > unit * 260) bubble.classList.add('dense');
  }
  function say(lines, seconds, restoreInfo = false, compact = false) {
    if (overlayOpen) {
      // 让位期间到达的状态提示先存着；卡片收起后若没有未读事件再补显。
      if (!handoffView && !(compact && bubbleMode === 'notice' && activeNotice)) {
        pendingSay = { lines, seconds, restoreInfo, compact };
      }
      return;
    }
    if (handoffView || (!compact && (bubbleMode === 'notice' || noticeQueue.length || bubble.classList.contains('compact')))) return;
    if (compact && bubbleMode === 'notice' && activeNotice) {
      noticeQueue.unshift(activeNotice); activeNotice = null; noticeId = null; noticeLink = null;
    }
    clearTimeout(bubbleTimer); bubble.classList.remove('notice'); bubble.classList.toggle('compact', !!compact);
    if (compact) { puffText.textContent = lines[0] ? lines[0].t : ''; puffText.title = puffText.textContent; lines = [null, lines[1], lines[2]]; }
    setLines(lines, { fade: bubble.classList.contains('open') }); bubbleMode = 'status'; bubble.classList.add('open');
    reportBubbleState();
    if (compact) { l2.title = l2.textContent; l3.title = l3.textContent; bubble.title = [puffText.textContent, l2.textContent, l3.textContent].join('\n'); fitCompact(); }
    bubbleTimer = setTimeout(() => {
      bubble.title = ''; l2.title = ''; l3.title = '';
      if (noticeQueue.length) { hideBubble(); return; }
      if (!restoreInfo) { hideBubble(); return; }
      bubble.classList.remove('compact'); pages = buildPages(); pageIdx = 0; bubbleMode = 'info'; renderPage(false); armBubbleTimer();
    }, (seconds || 3) * 1000);
  }
  // 闲置时隔一阵随口说一句（不打断已打开的气泡）
  function leaveHandoff() {
    handoffView = null; handoffContent.hidden = true; bubble.classList.remove('handoff');
  }
  function renderHandoff(view) {
    if (overlayOpen) { pendingHandoff = view; return; }
    if (activeNotice) { noticeQueue.unshift(activeNotice); activeNotice = null; noticeId = null; noticeLink = null; }
    const changed = !handoffView || handoffView.heading !== view.heading;
    handoffView = view;
    clearTimeout(bubbleTimer); clearTimeout(gifTimer); gifTimer = null;
    gif.style.display = 'none'; gif.removeAttribute('src');
    bubble.classList.remove('notice', 'compact'); bubble.classList.add('handoff', 'open');
    // 默认靠右键菜单操作；仅真有可点动作（复制 / 已交回 / 进行中）时才露侧边按钮，
    // 纯通知不挂复制指令气泡，避免挤占云朵气泡。
    bubble.classList.toggle('handoff-actions-on', window.PetHandoffView.actionsVisible(view));
    bubbleMode = 'status'; handoffContent.hidden = false;
    reportBubbleState();
    puffText.textContent = '';
    puffText.title = '';
    $('#handoff-target').textContent = view.sponsorKind
      ? view.target
      : `${view.done ? '' : `${view.step}/4 · `}交给 ${view.target}`;
    $('#handoff-target').title = view.target;
    $('#handoff-heading').textContent = view.heading;
    $('#handoff-detail').textContent = view.detail;
    const bar = $('#handoff-bar'), pct = typeof view.progress === 'number' ? Math.round(view.progress * 100) : null;
    bar.hidden = pct === null;
    if (pct !== null) { bar.firstElementChild.style.width = pct + '%'; bar.setAttribute('aria-valuenow', pct); }
    handoffContent.title = [view.target, view.detail, view.project ? `工作区：${view.project}` : ''].filter(Boolean).join('\n');
    $('#handoff-copy').hidden = !view.canCopy;
    $('#handoff-copy').disabled = !view.canCopy;
    $('#handoff-copy').textContent = view.manualSource ? '复制给原 AI' : '复制指令';
    $('#handoff-return').hidden = !view.canMarkReturned;
    $('#handoff-open').hidden = !view.canOpenPanel;
    $('#handoff-open').disabled = false;
    $('#handoff-cancel').hidden = !!view.done;
    $('#handoff-close').hidden = !view.done;
    const dots = $('#handoff-steps').children;
    for (let i = 0; i < dots.length; i++) { dots[i].className = view.steps[i] === 'ok' || view.steps[i] === 'skip' ? 'done' : !view.done && i === view.step - 1 ? 'current' : ''; }
    $('#handoff-steps').setAttribute('aria-label', `第 ${view.step} 步，共 4 步`);
    if (changed) { handoffContent.classList.remove('changed'); void handoffContent.offsetWidth; handoffContent.classList.add('changed'); }
    if (view.done) bubbleTimer = setTimeout(() => { if (handoffView && handoffView.id === view.id) hideBubble(); }, view.autoCloseMs || 18000);
  }
  for (const action of ['copy', 'cancel', 'close', 'return', 'open']) $('#handoff-' + action).addEventListener('click', async (e) => {
    e.stopPropagation(); if (!handoffView) return;
    // hideBubble 会把 handoffView 置空，id 必须先取好
    const jobId = handoffView.id;
    if (action === 'open') {
      const view = handoffView;
      const button = $('#handoff-open');
      if (!view.acceptanceId) {
        window.pet.send('panel:project', { root: view.repoRoot || '' });
        hideBubble();
        return;
      }
      button.disabled = true;
      let result;
      try { result = await window.pet.invoke('pm:open-acceptance', view.acceptanceId); } catch {}
      if (handoffView !== view) return;
      if (result?.ok) hideBubble();
      else {
        $('#handoff-detail').textContent = result?.message || '暂时无法打开验收事项，请回管理员会话查看。';
        button.disabled = false;
      }
      return;
    }
    if (action === 'close') hideBubble();
    const ipcAction = action === 'return' ? 'mark-returned' : action;
    window.pet.send('handoff:action', { action: ipcAction, id: jobId });
    if (action === 'copy') { $('#handoff-copy').textContent = '已复制'; }
    if (action === 'return') { $('#handoff-return').hidden = true; $('#handoff-return').disabled = true; }
  });
  window.pet.on('handoff', (view) => {
    if (overlayOpen) { pendingHandoff = view; return; }
    renderHandoff(view);
  });
  // T-073：主进程转发的让位状态；同一状态重复到达只做幂等确认。
  window.pet.on('charrail-overlay', applyOverlay);

  // ---------- 呼吸：按本机供电/负载自适应（T-060 可见度加强） ----------
  // smooth（交流电且负载 <75）：3.4 秒正弦、125ms 一帧（8fps）的连续呼吸，
  // 幅度 scaleX 峰值 1.012 / scaleY 峰值 1.04，正常观看距离一眼能看出在起伏。
  // eco（电池或负载 ≥75）：每 3.5～5.5 秒一次的脉冲（1.6 秒、83ms 一帧即 12fps，scaleY 峰值 1.04）。
  // 只写 #char-img 的内联 transform，结束清空回落到 .img 的 scaleX(var(--chub)) 基线；
  // 命中测试与吸附用布局值，不受影响。pet.html 不在本任务写集，共享纯函数用
  // same-origin <script> 动态挂载（window.BreathMode），加载完成前不跑任何循环。
  const reducedMotion = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  let breathModeFn = null;
  let breathMode = 'off';
  let smoothTimer = null, smoothStarted = 0;
  let ecoTimer = null, ecoFrame = null;
  let powerState = { onBattery: null, loadPercent: null };

  function breathBlocked() {
    return document.hidden || !root.classList.contains('idle')
      || root.classList.contains('char-swap') || reducedMotion();
  }
  function clearBreathTimers() {
    clearTimeout(smoothTimer); smoothTimer = null;
    clearTimeout(ecoTimer); ecoTimer = null;
    clearTimeout(ecoFrame); ecoFrame = null;
  }
  function resetBreath() {
    clearBreathTimers();
    img.style.transform = '';
  }
  function breathTransform(k, yPeak) {
    const x = (1 + k * 0.012).toFixed(4);
    const y = (1 + k * yPeak).toFixed(4);
    img.style.transform = `scale(calc(var(--chub) * ${x}), ${y})`;
  }
  // T-092：恢复逐拍写入——smooth 每个 125ms 拍写一次（约 8fps），eco 每个 83ms 拍写一次（约 12fps）。
  // 4fps 节流在 60Hz 屏上肉眼可见 250ms 一跳，实测并未把 CPU 压到可感知更低，故回退写入频率；
  // 呼吸仍保持单一驱动、任何时刻只有一个循环，幅度/周期/供电与负载判定均不变。
  function smoothStep() {
    smoothTimer = null;
    if (breathMode !== 'smooth' || breathBlocked()) { applyBreathMode(); return; }
    const elapsed = (Date.now() - smoothStarted) % 3400;
    const k = (1 - Math.cos((elapsed / 3400) * Math.PI * 2)) / 2;
    breathTransform(k, 0.04);
    smoothTimer = setTimeout(smoothStep, 125);
  }
  function scheduleEcoPulse() {
    ecoTimer = null;
    if (breathMode !== 'eco' || breathBlocked()) { applyBreathMode(); return; }
    ecoTimer = setTimeout(ecoPulse, 3500 + Math.random() * 2000);
  }
  function ecoPulse() {
    ecoTimer = null;
    if (breathMode !== 'eco' || breathBlocked()) { applyBreathMode(); return; }
    const started = Date.now();
    const duration = 1600;
    const frame = () => {
      ecoFrame = null;
      if (breathMode !== 'eco' || breathBlocked()) { applyBreathMode(); return; }
      const t = Math.min(1, (Date.now() - started) / duration);
      if (t >= 1) { img.style.transform = ''; scheduleEcoPulse(); return; }
      breathTransform(Math.sin(Math.PI * t), 0.04);
      ecoFrame = setTimeout(frame, 83);
    };
    frame();
  }
  function desiredBreathMode() {
    if (!breathModeFn) return 'off';
    return breathModeFn({
      hidden: document.hidden,
      idle: root.classList.contains('idle'),
      swapping: root.classList.contains('char-swap'),
      reducedMotion: reducedMotion(),
      onBattery: powerState.onBattery,
      loadPercent: powerState.loadPercent,
    });
  }
  // 模式切换：清空内联 transform、清掉旧循环，任何时刻只保留一个循环。
  function applyBreathMode() {
    const next = desiredBreathMode();
    if (next === breathMode && (next === 'off' || smoothTimer !== null || ecoTimer !== null || ecoFrame !== null)) return;
    resetBreath();
    breathMode = next;
    if (next === 'smooth') { smoothStarted = Date.now(); smoothStep(); }
    else if (next === 'eco') scheduleEcoPulse();
  }
  // F：原来两个 30 秒轮询（额度页刷新 + 供电/负载）合并成这一个；隐藏时暂停（不空转），
  // visibilitychange 回到前台时立刻补一次并继续按 30 秒走。
  function refreshPowerState() {
    if (document.hidden) return;
    if (bubbleMode === 'info') refreshInfoPages();
    if (!window.pet || typeof window.pet.invoke !== 'function') return;
    window.pet.invoke('power:state').then((state) => {
      if (!state || typeof state !== 'object') return;
      powerState = {
        onBattery: state.onBattery === true ? true : state.onBattery === false ? false : null,
        loadPercent: Number.isFinite(state.loadPercent) ? state.loadPercent : null,
      };
      applyBreathMode();
    }).catch(() => { /* 旧版主进程没有该通道时保持当前节奏 */ });
  }
  function loadBreathMode() {
    if (window.BreathMode && typeof window.BreathMode.breathMode === 'function') {
      breathModeFn = window.BreathMode.breathMode;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const script = document.createElement('script');
      script.src = '../shared/breath-mode.js';
      script.onload = () => {
        breathModeFn = window.BreathMode && typeof window.BreathMode.breathMode === 'function'
          ? window.BreathMode.breathMode : null;
        resolve();
      };
      script.onerror = () => resolve();
      document.head.appendChild(script);
    });
  }
  loadBreathMode().then(() => {
    applyBreathMode();
    refreshPowerState();
  });
  setInterval(refreshPowerState, 30000);
  // idle / char-swap 变化时立刻重算（非 idle 停、回到 idle 继续）。
  new MutationObserver(applyBreathMode).observe(root, { attributes: true, attributeFilter: ['class'] });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshPowerState(); // 回到前台立即拿最新供电状态并重算
    applyBreathMode();
  });
  if (window.matchMedia) {
    const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (typeof motionQuery.addEventListener === 'function') motionQuery.addEventListener('change', applyBreathMode);
  }

  (function idleLoop() {
    const ap = data.config && data.config.appearance; const min = ap ? Number(ap.idleQuipMin) : 6;
    const wait = (min > 0 ? min : 6) * 60000 * (0.7 + Math.random() * 0.8);
    setTimeout(() => { const a = data.config && data.config.appearance; if (a && a.quipsOn && Number(a.idleQuipMin) > 0 && !bubble.classList.contains('open') && !pressing) showBubble({ random: true }); idleLoop(); }, wait);
  })();
  window.pet.on('cmd', (c) => { if (c.name === 'say') say(c.lines, c.seconds, c.restoreInfo, c.compact); else if (c.name === 'bubble') showBubble(); else if (c.name === 'headpat') showBubble({ headpat: true }); else if (c.name === 'random') showBubble({ random: true }); else if (c.name === 'page') bubbleClick(); else if (c.name === 'hide') hideBubble(); else if (c.name === 'menu-open') root.classList.toggle('menu-open', !!c.on); });
  window.addEventListener('resize', () => {
    // 窗口尺寸变化（换屏 / dpr 变化）后重新解析档位，再重算吸附框。
    reapplyPortraitTier();
    setTimeout(reportBox, 50);
  });
  // 任何路径改了 open/notice/compact 类，都把主气泡开合回报给主进程；只做状态同步，不改样式。
  new MutationObserver(reportBubbleState).observe(bubble, { attributes: true, attributeFilter: ['class'] });
  window.__dbgPages = () => ({ active: data.activeProviders, pages: buildPages().map((p) => p.lines.filter(Boolean).map((l) => l.t)) });
  window.pet.send('pet:ready');
})();
