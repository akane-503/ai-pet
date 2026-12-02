'use strict';
/*
 * T-066 离屏证据（不进 npm test）
 *
 * 用真实 main.js 的 roleQuotaRoute / currentPortraitState / focusedQuotaRoute /
 * activeProviderIds 算出桌宠 payload，再交给真实 pet.html 渲染，截图核对：
 *   - zcode→deepseek 路由、zhipu 每周 100%：zcode 角色出 rest（眼罩），额度卡先列 ZCode 计划；
 *   - zcode 角色、zhipu 健康、deepseek 余额 0：不出 rest（不能拿 DeepSeek 的耗尽冒充）；
 *   - 按实际模型切成 deepseek 角色：改用 DeepSeek 余额，17.82 时不因 zhipu 100% 出眼罩。
 *
 * 用法：
 *   node_modules/electron/dist/electron.exe scripts/t066-shot.js
 * 输出：docs/evidence/T-066/*.png + summary.json
 */
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const geometry = require('../src/shared/geometry');
const { defaultConfig } = require('../src/main/config');
const portraitState = require('../src/shared/portrait-state');
const { providerTool } = require('../src/main/quota-route');
const { errorKind } = require('../src/shared/usage');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'docs', 'evidence', 'T-066');
const PAGE = path.join(ROOT, 'src', 'renderer', 'pet.html');
const ASSETS = path.join(ROOT, 'assets').replace(/\\/g, '/');
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-t066-shot-'));
const PRELOAD = path.join(PROFILE, 'mock-preload.js');
const NOW = Date.now();

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(PRELOAD, `'use strict';
const listeners = new Map();
window.pet = {
  assetsDir: ${JSON.stringify(ASSETS)},
  send: () => {},
  invoke: async () => null,
  on: (ch, fn) => { if (!listeners.has(ch)) listeners.set(ch, []); listeners.get(ch).push(fn); return () => {}; },
};
window.__emit = (ch, payload) => { for (const fn of listeners.get(ch) || []) fn(payload); };
`);

app.setPath('userData', path.join(PROFILE, 'user'));
app.setPath('sessionData', path.join(PROFILE, 'session'));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const flush = (win, script) => win.webContents.executeJavaScript(script, true);

/* ---------------- 主进程逻辑（真实源码切片） ---------------- */

const main = fs.readFileSync(path.join(ROOT, 'src', 'main', 'main.js'), 'utf8');
const deepseek = { id: 'deepseek', type: 'deepseek', name: 'DeepSeek', character: 'deepseek' };
const zhipu = { id: 'zhipu', type: 'zhipu', name: 'Z.ai Coding Plan', character: 'zcode' };
const providers = [deepseek, zhipu];
const DEEPSEEK_ROUTE = { mode: 'matched', id: 'deepseek' };
const ZHIPU_ROUTE = { mode: 'matched', id: 'zhipu' };

const zhipuWindows = (weeklyUsed) => [
  { key: 'primary', label: '5小时 积分', usedPercent: 0, resetsAt: null, total: 2000, used: 0, remaining: 2000, unit: 3 },
  { key: 'secondary:10080:每周 积分', label: '每周 积分', usedPercent: weeklyUsed, resetsAt: weeklyUsed >= 100 ? NOW / 1000 + 3 * 86400 : null,
    total: 10000, used: weeklyUsed >= 100 ? 10065 : 0, remaining: weeklyUsed >= 100 ? 0 : 10000, unit: 6 },
];
function snapshots({ weeklyUsed, deepseekBalance }) {
  const z = {
    providerId: 'zhipu', type: 'zhipu', name: 'Z.ai Coding Plan', ok: true, at: NOW, error: null,
    kind: 'window', currency: null, balance: null, windows: zhipuWindows(weeklyUsed), plan: 'lite',
    lines: ['Z.ai Coding Plan · LITE', '5小时 积分已用 0%', '每周 积分已用 ' + weeklyUsed + '%'], extra: {}, stale: false,
  };
  const d = {
    providerId: 'deepseek', type: 'deepseek', name: 'DeepSeek', ok: true, at: NOW, error: null,
    kind: 'balance', currency: 'CNY', balance: deepseekBalance, granted: 0, toppedUp: deepseekBalance,
    windows: [], plan: null, lines: ['DeepSeek 余额 ¥' + deepseekBalance.toFixed(2)], extra: {}, stale: false,
    todayUsage: 12.34,
  };
  return { zhipu: z, deepseek: d };
}

function roleState({ character, tool, route, snaps }) {
  const ctx = vm.createContext({
    Date: { now: () => NOW },
    foreground: { character, tool, quotaTool: tool, at: NOW },
    recent: {},
    quotaRoutes: route ? { [tool]: route } : {},
    portraitOnly: () => false,
    enabledProviders: () => providers,
    portraitState, providerTool, errorKind,
    portraitQuotaChecks: new Map(),
    portraitRetrySources: new Set(),
    config: { data: { appearance: {}, refresh: { intervalSec: 300 }, notify: {} } },
    state: { data: { snapshots: snaps, ledgers: {}, models: {}, maxBalanceSeen: {} }, saveSoon() {} },
    lastActivity: { details: { zcode: NOW } },
    currentCharacter: character, mascotOf: (id) => id,
  });
  for (const provider of providers) {
    if (snaps[provider.id]) ctx.portraitQuotaChecks.set(provider.id, { snapshot: snaps[provider.id], source: JSON.stringify(provider), at: NOW });
  }
  vm.runInContext(main.slice(main.indexOf('function characterFocus('), main.indexOf('function providerById(')), ctx);
  vm.runInContext(main.slice(main.indexOf('function focusedQuotaRoute('), main.indexOf('function characterFocus(')), ctx);
  vm.runInContext(main.slice(main.indexOf('function activeProviderIds('), main.indexOf('// ---------- 台词生成')), ctx);
  ctx.character = character;
  ctx.sources = providers;
  const portrait = vm.runInContext('currentPortraitState(character, sources)', ctx);
  const quotaRoute = vm.runInContext(`focusedQuotaRoute(${JSON.stringify(character)})`, ctx);
  return {
    portrait: portrait ? { ...portrait } : null,
    quotaRoute: quotaRoute ? { ...quotaRoute } : null,
    activeProviders: Array.from(vm.runInContext('activeProviderIds()', ctx)),
  };
}

/* ---------------- 渲染 payload ---------------- */

const characters = [
  { id: 'zcode', name: 'Zcode 黑狐娘 · 智谱 GLM', colors: ['#363343', '#5a556a', '#8f899c'] },
  { id: 'deepseek', name: '鲸鱼娘 · DeepSeek', colors: ['#203170', '#536ba9', '#7b8cb3'] },
];
const characterImages = (() => {
  const dir = path.join(ROOT, 'assets', 'characters');
  return Object.fromEntries(fs.readdirSync(dir)
    .filter((name) => /\.(png|webp|gif)$/i.test(name))
    .map((name) => [name.replace(/\.[^.]+$/, ''), path.join(dir, name).replace(/\\/g, '/')]));
})();

function payload(scene) {
  const config = defaultConfig();
  Object.assign(config.appearance, {
    scale: 1, bubbleOn: true, bubbleSeconds: 30, quipsOn: false, sound: 'off', volume: 0,
    peakMode: 'off', deepseekSkin: 'classic', opacity: 1,
  });
  config.providers = providers.map((provider) => ({ ...provider, enabled: true }));
  const colors = (characters.find((item) => item.id === scene.character) || characters[0]).colors;
  return {
    snapshots: scene.snaps, ledgers: {},
    config, activity: {}, character: scene.character, capabilities: { handoff: false, pm: false, modelApi: false },
    characters, availableCharacters: characters, characterImages,
    notifications: [], maxBalanceSeen: {}, usageRates: {},
    quotaProviderIds: providers.map((provider) => provider.id),
    quotaRoute: scene.state.quotaRoute, portrait: scene.state.portrait,
    giftClaims: [], snapAvailable: false, refreshing: false, launchLabel: null,
    colors, why: 'T-066 离屏证据', activeProviders: scene.state.activeProviders, quips: {},
  };
}

/* ---------------- 截图 ---------------- */

async function capture(scene, file) {
  const { width, height } = geometry.windowSize(1);
  const win = new BrowserWindow({
    width, height, show: false, frame: false, transparent: true, skipTaskbar: true,
    webPreferences: { preload: PRELOAD, contextIsolation: false, nodeIntegration: false, sandbox: false, backgroundThrottling: false, spellcheck: false },
  });
  win.setMenu(null);
  win.setOpacity(0);
  await win.loadFile(PAGE);
  await flush(win, 'document.fonts.ready.then(() => true)');
  win.showInactive();
  const dbg = win.webContents.debugger;
  if (!dbg.isAttached()) dbg.attach('1.3');
  await dbg.sendCommand('Emulation.setDeviceMetricsOverride', { width: 0, height: 0, deviceScaleFactor: 2, mobile: false });
  await dbg.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await flush(win, `document.documentElement.style.background = '#e7edf7'; window.__emit('data', ${JSON.stringify(payload(scene))}); true`);
  await flush(win, `new Promise((resolve) => {
    const img = document.getElementById('char-img');
    if (img.complete && img.naturalWidth) return resolve(img.getAttribute('src'));
    img.addEventListener('load', () => resolve(img.getAttribute('src')), { once: true });
    img.addEventListener('error', () => resolve('error:' + img.getAttribute('src')), { once: true });
  })`);
  // 打开额度卡；rest 场景翻到「每周 积分 100%」那一页，截图上能看到耗尽窗口。
  await flush(win, `window.__emit('cmd', { name: 'bubble' }); true`);
  await wait(350);
  if (scene.page) { await flush(win, `window.__emit('cmd', { name: 'page' }); true`); await wait(260); }
  await wait(500);
  const visible = await flush(win, `(() => ({
    character: document.getElementById('char-img').getAttribute('src'),
    open: document.getElementById('bubble').classList.contains('open'),
    lines: [document.getElementById('l1').textContent, document.getElementById('l2').textContent, document.getElementById('l3').textContent],
  }))()`);
  const { data } = await dbg.sendCommand('Page.captureScreenshot', { format: 'png', fromSurface: true });
  fs.writeFileSync(path.join(OUT, file), Buffer.from(data, 'base64'));
  win.destroy();
  return visible;
}

async function mainShot() {
  const restSnaps = snapshots({ weeklyUsed: 100, deepseekBalance: 17.82 });
  const rest = roleState({ character: 'zcode', tool: 'zcode', route: DEEPSEEK_ROUTE, snaps: restSnaps });
  const scenes = [];

  const restShot = await capture({ character: 'zcode', snaps: restSnaps, state: rest, page: 1 },
    'zcode-rest-zhipu-100.png');
  scenes.push({ name: 'zcode-rest-zhipu-100', state: rest, visible: restShot });

  const healthySnaps = snapshots({ weeklyUsed: 0, deepseekBalance: 0 });
  const healthy = roleState({ character: 'zcode', tool: 'zcode', route: DEEPSEEK_ROUTE, snaps: healthySnaps });
  const healthyShot = await capture({ character: 'zcode', snaps: healthySnaps, state: healthy },
    'zcode-healthy-plan-deepseek-zero.png');
  scenes.push({ name: 'zcode-healthy-plan-deepseek-zero', state: healthy, visible: healthyShot });

  const switchedSnaps = snapshots({ weeklyUsed: 100, deepseekBalance: 17.82 });
  const switched = roleState({ character: 'deepseek', tool: 'zcode', route: DEEPSEEK_ROUTE, snaps: switchedSnaps });
  const switchedShot = await capture({ character: 'deepseek', snaps: switchedSnaps, state: switched },
    'deepseek-role-balance-17.82.png');
  scenes.push({ name: 'deepseek-role-balance-17.82', state: switched, visible: switchedShot });

  fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify({
    generatedAt: new Date().toISOString(),
    fixture: '真实本机快照的等价夹具：zhipu 5 小时 0% / 每周 100%，deepseek 余额 ¥17.82',
    source: { zcodeModel: 'deepseek-flash', route: DEEPSEEK_ROUTE, zhipuWeeklyUsed: 100, deepseekBalance: 17.82 },
    scenes,
  }, null, 2) + '\n');
  console.log(JSON.stringify(scenes, null, 2));
  app.exit(0);
}

app.whenReady().then(() => mainShot().catch((error) => {
  console.error('t066 shot failed:', error && error.stack || error);
  app.exit(1);
}));
