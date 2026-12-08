'use strict';
/*
 * T-009 桌宠视觉离屏测量（不进 npm test）
 *
 * 用裸 BrowserWindow 加载真实渲染页 src/renderer/pet.html，mock 掉 preload 的
 * window.pet 接口，不启动主进程、不读写真实 AppData 配置、不触发自启。
 *
 * 组合：pet 缩放 100 / 125 / 150% × 右 / 左朝向 × 短 / 长消息 = 12 组。
 * 每组在同一窗口里测两个状态：
 *   message：短消息 = 三行信息气泡；长消息 = 长公告通知气泡
 *   handoff：一键交接气泡（含右侧操作按钮，T-005 关心的控件）
 *
 * 指标：
 *   overflowCount  可见控件越出窗口边界（或尺寸为 0 被裁切）的次数
 *   centerHit      气泡包围盒中心 elementFromPoint 是否命中气泡内部
 *   bubbleRect / textRect / fonts  静止态几何，用于改前/改后对照（应完全一致）
 *
 * 用法：node_modules/electron/dist/electron.exe scripts/measure-pet-visual.js [label]
 * 结果写到 AIPET_MEASURE_DIR（默认系统临时目录），不写仓库。
 */
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const geometry = require('../src/shared/geometry');

const ROOT = path.resolve(__dirname, '..');
const PAGE = path.join(ROOT, 'src', 'renderer', 'pet.html');
const ASSETS = path.join(ROOT, 'assets').replace(/\\/g, '/');
const LABEL = process.argv[2] || 'run';
const OUT_DIR = process.env.AIPET_MEASURE_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-t009-'));
const PROFILE = path.join(OUT_DIR, 'profile-' + LABEL.replace(/[^\w-]/g, '_'));
const PRELOAD = path.join(PROFILE, 'mock-preload.js');

fs.mkdirSync(PROFILE, { recursive: true });
// 隔离：userData / sessionData / 缓存全部落在临时目录
app.setPath('userData', PROFILE);
app.setPath('sessionData', path.join(PROFILE, 'session'));
app.disableHardwareAcceleration();

fs.writeFileSync(PRELOAD, `'use strict';
const listeners = new Map();
const sent = [];
window.pet = {
  assetsDir: ${JSON.stringify(ASSETS)},
  send: (ch, payload) => { sent.push({ ch, payload }); },
  invoke: async () => null,
  on: (ch, fn) => { if (!listeners.has(ch)) listeners.set(ch, []); listeners.get(ch).push(fn); return () => {}; },
};
window.__petHarness = {
  emit: (ch, payload) => { for (const fn of listeners.get(ch) || []) fn(payload); },
  sent,
};
`);

const D = { t: 'DeepSeek 余额', s: 'A' };
const SHORT = [D, { t: '¥12.34', s: 'B' }, { t: '今日已用 ¥1.20', s: 'C' }];
const NOTICE = {
  id: 'measure-notice', kind: 'news',
  title: '【公告】DeepSeek 高峰时段额度说明与使用建议',
  body: '今日 08:00–12:00 与 14:00–18:00 为高峰时段，期间请求可能排队等待。若长时间无响应，请稍后重试或切换到其他数据源。当前余额与用量仍会正常显示，不会影响已保存的会话记录。',
  link: null,
};
const HANDOFF = {
  id: 'measure-handoff', step: 2, target: 'Codex', heading: '整理交接材料',
  detail: '正在汇总项目上下文与最近会话记录，准备交给目标工具。', progress: 0.5,
  canCopy: true, canMarkReturned: true, done: false, steps: ['ok', 'ok', '', ''],
};

function payload(scale) {
  return {
    snapshots: {}, ledgers: {},
    config: {
      appearance: {
        bubbleOn: true, bubbleSeconds: 30, quipsOn: false, scale,
        peakMode: 'off', deepseekSkin: 'classic', headpatStyle: 'rub', idleQuipMin: 0,
        sound: 'off', volume: 0, handoffActionStyle: 'classic', alwaysOnTop: false, opacity: 1,
      },
      providers: [],
    },
    activity: {}, character: 'deepseek', quotaOnly: false,
    characters: [{ id: 'deepseek', name: 'DeepSeek', keys: ['deepseek'], colors: ['#203170', '#536ba9', '#9fb0d9'] }],
    characterImages: { 'deepseek-classic': ASSETS + '/characters/deepseek-classic.png' },
    colors: ['#203170', '#536ba9', '#9fb0d9'],
    notifications: [], giftClaims: [], snapAvailable: true, refreshing: false, quips: {},
  };
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const flush = (win, script) => win.webContents.executeJavaScript(script, true);

// 等气泡出现/收起与文字阶梯动画真正静止（适配计算可能把首帧推迟数百毫秒）
async function settle(win) {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    const done = await flush(win, `(() => {
      const bubble = document.getElementById('bubble');
      const running = bubble.getAnimations({ subtree: true }).filter((a) => a.playState === 'running');
      const translate = getComputedStyle(bubble).translate;
      return running.length === 0 && (translate === 'none' || translate === '0px');
    })()`);
    if (done) return true;
    await wait(100);
  }
  return false;
}

const COLLECT = `(() => {
  const round = (n) => Math.round(n * 100) / 100;
  const rectOf = (el) => { const r = el.getBoundingClientRect(); return { x: round(r.left), y: round(r.top), w: round(r.width), h: round(r.height) }; };
  const bubble = document.getElementById('bubble');
  const text = document.getElementById('text');
  const amount = document.getElementById('l2');
  const controls = [...document.querySelectorAll('#bubble button, #menu-btn')].filter((el) => el.getClientRects().length > 0);
  const items = controls.map((el) => {
    const r = el.getBoundingClientRect();
    const overflow = r.left < -0.5 || r.top < -0.5 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5;
    // 被祖先 overflow:hidden/clip 裁切：控件包围盒超出最近裁剪祖先的 padding box
    let clipped = false;
    for (let p = el.parentElement; p && !clipped; p = p.parentElement) {
      const s = getComputedStyle(p);
      if (!/(hidden|clip|auto|scroll)/.test(s.overflowX + s.overflowY)) continue;
      const pr = p.getBoundingClientRect();
      clipped = r.left < pr.left - 0.5 || r.top < pr.top - 0.5 || r.right > pr.right + 0.5 || r.bottom > pr.bottom + 0.5;
    }
    return { control: el.id || el.className, rect: rectOf(el), overflow, clipped };
  });
  const br = bubble.getBoundingClientRect();
  const hit = document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2);
  const hitInside = !!(hit && (hit === bubble || bubble.contains(hit)));
  return {
    viewport: { w: innerWidth, h: innerHeight },
    controls: items,
    overflow: items.filter((i) => i.overflow).length,
    clipped: items.filter((i) => i.clipped).length,
    bubbleRect: rectOf(bubble),
    bubbleTranslate: getComputedStyle(bubble).translate,
    textTranslate: getComputedStyle(text).translate,
    textRect: text.offsetParent ? rectOf(text) : null,
    fontSize: amount ? parseFloat(getComputedStyle(amount).fontSize) : null,
    center: { x: round(br.left + br.width / 2), y: round(br.top + br.height / 2) },
    centerHit: hitInside,
    centerTag: hit ? (hit.id || hit.tagName.toLowerCase()) : null,
  };
})()`;

async function measureCombo(browserScale, side, message) {
  const { width, height } = geometry.windowSize(browserScale);
  const win = new BrowserWindow({
    width, height, show: false, frame: false, transparent: true, backgroundColor: '#00000000',
    skipTaskbar: true, name: 'measure',
    webPreferences: {
      preload: PRELOAD, contextIsolation: false, nodeIntegration: false, sandbox: false,
      backgroundThrottling: false, spellcheck: false,
    },
  });
  win.setContentSize(width, height);
  await win.loadFile(PAGE, { hash: side === 'left' ? 'left' : '' });
  await flush(win, 'document.fonts.ready.then(() => true)');
  await flush(win, `window.__petHarness.emit('data', ${JSON.stringify(payload(browserScale))}); true`);
  await flush(win, `window.__petHarness.emit('snap', { flip: ${side === 'left'} }); true`);
  await wait(250);

  let messageState;
  if (message === 'short') {
    await flush(win, `window.__petHarness.emit('cmd', { name: 'say', lines: ${JSON.stringify(SHORT)}, seconds: 30 }); true`);
  } else {
    await flush(win, `window.__petHarness.emit('notify', ${JSON.stringify(NOTICE)}); true`);
  }
  await wait(300);
  const messageSettled = await settle(win);
  messageState = await flush(win, COLLECT);

  await flush(win, `window.__petHarness.emit('cmd', { name: 'hide' }); true`);
  await wait(700);
  await flush(win, `window.__petHarness.emit('handoff', ${JSON.stringify(HANDOFF)}); true`);
  await wait(300);
  const handoffSettled = await settle(win);
  const handoffState = await flush(win, COLLECT);

  const states = { message: messageState, handoff: handoffState };
  const overflow = states.message.overflow + states.handoff.overflow + states.message.clipped + states.handoff.clipped;
  const centerHit = states.message.centerHit && states.handoff.centerHit;
  win.destroy();
  return {
    scale: browserScale, side, messageKind: message, window: { width, height }, settled: messageSettled && handoffSettled,
    overflow, centerHit,
    messageState: {
      overflow: messageState.overflow + messageState.clipped, centerHit: messageState.centerHit,
      centerTag: messageState.centerTag, bubbleRect: messageState.bubbleRect,
      bubbleTranslate: messageState.bubbleTranslate, textTranslate: messageState.textTranslate,
      textRect: messageState.textRect, fontSize: messageState.fontSize,
    },
    handoffState: {
      overflow: handoffState.overflow + handoffState.clipped, centerHit: handoffState.centerHit,
      centerTag: handoffState.centerTag, bubbleRect: handoffState.bubbleRect,
      bubbleTranslate: handoffState.bubbleTranslate, controls: handoffState.controls,
    },
  };
}

// 表现层探针：出现/收起位移、悬停光晕、减动效关闭（只在 100% 右朝向做一次）
async function motionProbe() {
  const { width, height } = geometry.windowSize(1);
  const win = new BrowserWindow({
    width, height, show: false, frame: false, transparent: true, backgroundColor: '#00000000',
    skipTaskbar: true,
    webPreferences: {
      preload: PRELOAD, contextIsolation: false, nodeIntegration: false, sandbox: false,
      backgroundThrottling: false, spellcheck: false,
    },
  });
  await win.loadFile(PAGE);
  await flush(win, 'document.fonts.ready.then(() => true)');
  await flush(win, `window.__petHarness.emit('data', ${JSON.stringify(payload(1))}); true`);
  await wait(300);
  const read = () => flush(win, `(() => {
    const bubble = document.getElementById('bubble');
    const svg = document.querySelector('#bubble > svg');
    const puff = document.getElementById('puff-text');
    return {
      closed: !bubble.classList.contains('open'),
      translate: getComputedStyle(bubble).translate,
      transition: getComputedStyle(bubble).transitionDuration,
      svgFilter: getComputedStyle(svg).filter,
      puffTranslate: getComputedStyle(puff).translate,
    };
  })()`);
  const closed = await read();
  await flush(win, `window.__petHarness.emit('cmd', { name: 'say', lines: ${JSON.stringify(SHORT)}, seconds: 30 }); true`);
  await wait(300);
  await settle(win);
  const open = await read();

  const dbg = win.webContents.debugger;
  let hover = null;
  try {
    dbg.attach('1.3');
    await dbg.sendCommand('DOM.enable');
    await dbg.sendCommand('CSS.enable');
    const { root } = await dbg.sendCommand('DOM.getDocument', { depth: -1 });
    const { nodeId } = await dbg.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: '#bubble' });
    await dbg.sendCommand('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['hover'] });
    await wait(1200);
    hover = await read();
    await dbg.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await wait(300);
    hover.reduced = await read();
    hover.reduceMatched = await flush(win, `matchMedia('(prefers-reduced-motion: reduce)').matches`);
  } catch (error) {
    hover = { error: String(error && error.message || error) };
  }
  win.destroy();
  return { closed, open, hover };
}

async function main() {
  const combos = [];
  for (const scale of [1, 1.25, 1.5]) {
    for (const side of ['right', 'left']) {
      for (const message of ['short', 'long']) {
        const row = await measureCombo(scale, side, message);
        combos.push(row);
        console.log(
          `${String(Math.round(scale * 100)).padStart(3)}% ${side.padEnd(5)} ${message.padEnd(4)}` +
          ` | overflow ${row.overflow} | centerHit ${row.centerHit ? 1 : 0} (${row.messageState.centerTag}/${row.handoffState.centerTag})` +
          ` | bubble ${row.messageState.bubbleRect.w}x${row.messageState.bubbleRect.h} | amount ${row.messageState.fontSize}px`
        );
      }
    }
  }
  const motion = await motionProbe();
  const summary = {
    label: LABEL,
    generatedAt: new Date().toISOString(),
    combos,
    motion,
    totals: {
      combos: combos.length,
      overflow: combos.reduce((n, r) => n + r.overflow, 0),
      centerHit: combos.filter((r) => r.centerHit).length,
      settled: combos.filter((r) => r.settled).length,
    },
  };
  const file = path.join(OUT_DIR, `measure-${LABEL.replace(/[^\w-]/g, '_')}.json`);
  fs.writeFileSync(file, JSON.stringify(summary, null, 2) + '\n');
  console.log(`TOTAL combos=${summary.totals.combos} overflow=${summary.totals.overflow} centerHit=${summary.totals.centerHit}/${summary.totals.combos} settled=${summary.totals.settled}/${summary.totals.combos}`);
  console.log(`MOTION closed=${motion.closed.translate} open=${motion.open.translate} hover=${motion.hover && motion.hover.svgFilter || motion.hover && motion.hover.error} reduce=${motion.hover && motion.hover.reduced && motion.hover.reduced.translate}`);
  console.log(`saved ${file}`);
  app.exit(summary.totals.overflow === 0 && summary.totals.centerHit === combos.length && summary.totals.settled === combos.length ? 0 : 2);
}

app.whenReady().then(() => main().catch((error) => {
  console.error('measure failed:', error && error.stack || error);
  app.exit(1);
}));
// 每组合关窗后不能让 Electron 因“所有窗口已关闭”自动退出
app.on('window-all-closed', () => {});
