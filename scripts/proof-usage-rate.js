'use strict';
/*
 * T-059 额度消耗速度回放（Electron 离屏，不进 npm test）
 *
 * 输入：docs/evidence/T-059/replay-samples.json（两轮真实 state.json 快照）。
 * 做法：把真实样本喂给真实的 src/main/usage-rate.js，得到 rates，再通过
 * mock preload 送进真实 src/renderer/pet.html + pet.js，读回气泡三行文案并截图。
 *
 * 覆盖：有效样本（值/单位/来源/观察窗口）、共享额度（zcode 与 deepseek 同一源）、
 * 切到无速率源收起、切到另一源换文案、窗口单位 %/h、右键收起不复发、
 * 无样本、网络失败、过期速率。
 *
 * 用法：node_modules/electron/dist/electron.exe scripts/proof-usage-rate.js
 * 输出默认写 docs/evidence/T-059/（可用 AIPET_T059_DIR 覆盖）。
 */
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const geometry = require('../src/shared/geometry');

const ROOT = path.resolve(__dirname, '..');
const PAGE = path.join(ROOT, 'src', 'renderer', 'pet.html');
const ASSETS = path.join(ROOT, 'assets').replace(/\\/g, '/');
const OUT = process.env.AIPET_T059_DIR || path.join(ROOT, 'docs', 'evidence', 'T-059');
const FIXTURE = path.join(OUT, 'replay-samples.json');
const fixture = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
const { createUsageRateTracker } = require(path.join(ROOT, 'src', 'main', 'usage-rate'));

const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-t059-proof-'));
const PRELOAD = path.join(PROFILE, 'mock-preload.js');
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

// 把真实样本平移到“最后一轮 = 1 分钟前”，回放不依赖墙钟，15 分钟观察窗仍然有效。
const REAL_LAST = Math.max(...Object.values(fixture.samples).flat().map((s) => s.at));
const SHIFT = Date.now() - REAL_LAST - 60000;
const shiftAt = (at) => at + SHIFT;
const intervalSec = fixture.intervalSec;
const durationMs = Math.max(15 * 60000, 3 * Math.max(60, intervalSec) * 1000);

function shifted(samples, providerId) {
  return (samples[providerId] || []).map((sample) => ({ ...sample, at: shiftAt(sample.at) }));
}

function buildRates(sampleSets, options = {}) {
  const tracker = createUsageRateTracker();
  const providers = fixture.providers.filter((provider) => sampleSets[provider.id]);
  for (const provider of providers) {
    for (const sample of shifted(sampleSets, provider.id)) {
      tracker.sample(provider, { ok: true, ...sample }, intervalSec, sample.at);
    }
  }
  if (options.failAfter) {
    const provider = providers.find((p) => p.id === options.failAfter);
    const last = shifted(sampleSets, options.failAfter).at(-1);
    tracker.sample(provider, { ok: false, error: 'HTTP 0 fetch failed' }, intervalSec, last.at + 1000);
  }
  const now = options.now ?? Math.max(...providers.flatMap((provider) => shifted(sampleSets, provider.id).map((s) => s.at))) + 1000;
  return { rates: tracker.rates(providers, intervalSec, now), now };
}

function lastSnapshot(samples, providerId) {
  const list = samples[providerId] || [];
  return list.length ? { ok: true, ...list.at(-1) } : { ok: true };
}

function payload({ character, route, rates, samples = fixture.samples }) {
  const providers = fixture.providers.map((p) => ({ ...p }));
  return {
    snapshots: Object.fromEntries(providers.map((p) => [p.id, lastSnapshot(samples, p.id)])),
    ledgers: {},
    config: {
      appearance: {
        bubbleOn: true, bubbleSeconds: 30, quipsOn: false, scale: 1,
        peakMode: 'off', deepseekSkin: 'classic', headpatStyle: 'rub', idleQuipMin: 0,
        sound: 'off', volume: 0, handoffActionStyle: 'classic', alwaysOnTop: false, opacity: 1,
      },
      providers,
    },
    activity: {},
    character,
    quotaRoute: route || null,
    quotaProviderIds: providers.filter((p) => p.enabled).map((p) => p.id),
    usageRates: rates,
    characters: providers.map((p, i) => ({
      id: p.character, name: p.name, keys: [p.id],
      colors: [['#203170', '#536ba9', '#9fb0d9'], ['#3a2a1f', '#8a6a4f', '#d6c1a8']][i % 2],
    })),
    characterImages: { 'deepseek-classic': ASSETS + '/characters/deepseek-classic.png' },
    colors: ['#203170', '#536ba9', '#9fb0d9'],
    notifications: [], giftClaims: [], snapAvailable: true, refreshing: false, quips: {},
  };
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const flush = (win, script) => win.webContents.executeJavaScript(script, true);

// 隐藏窗口里 CSS 过渡不一定推进；等气泡出现动画结束再读文案/截图。
async function settle(win) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const done = await flush(win, `(() => {
      const bubble = document.getElementById('bubble');
      if (!bubble.classList.contains('open')) return true;
      const running = bubble.getAnimations({ subtree: true }).filter((a) => a.playState === 'running');
      const translate = getComputedStyle(bubble).translate;
      return running.length === 0 && (translate === 'none' || translate === '0px');
    })()`);
    if (done) return true;
    await wait(100);
  }
  return false;
}

const READ = `(() => {
  const bubble = document.getElementById('bubble');
  const text = (id) => (document.getElementById(id)?.textContent || '').trim();
  return { open: bubble.classList.contains('open'), lines: [text('l1'), text('l2'), text('l3')] };
})()`;

function sameLines(actual, expected) {
  return expected.every((line, index) => actual[index] === line);
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const real = buildRates(fixture.samples);
  const windowRates = buildRates({ cursor: fixture.synthetic['cursor-window-pair'] }).rates;
  const noSample = buildRates({ deepseek: fixture.samples.deepseek.slice(0, 1) }).rates;
  const failed = buildRates(fixture.samples, { failAfter: 'deepseek' }).rates;
  const expired = buildRates(fixture.samples, { now: shiftAt(REAL_LAST) + durationMs + 1000 }).rates;
  const staleRate = { ...real.rates.deepseek, expiresAt: Date.now() - 1 };

  const cases = [
    {
      name: 'valid-deepseek', character: 'deepseek', route: null, rates: real.rates,
      expect: { open: true, lines: ['DeepSeek 消耗速度', '¥7.44/h', '近 5 分钟的平均速度'] },
    },
    {
      // 本机实际路由：ZCode 的模型是 DeepSeek，额度源与 DeepSeek 角色共用一份。
      name: 'shared-zcode-deepseek', character: 'zcode', route: fixture.routes.zcode, rates: real.rates,
      expect: { open: true, lines: ['DeepSeek 消耗速度', '¥7.44/h', '近 5 分钟的平均速度'] },
    },
    {
      name: 'switch-to-cursor-no-rate', character: 'grok', route: null, rates: real.rates,
      expect: { open: false },
    },
    {
      name: 'switch-to-claude-rate', character: 'claude', route: fixture.routes.claude, rates: real.rates,
      expect: { open: true, lines: ['Claude 中转 ch… 消耗速度', '$142/h', 'chat.ekti.cc · 近 5 分钟的平均速度'] },
    },
    {
      name: 'window-unit', character: 'grok', route: null, rates: windowRates,
      samples: { cursor: fixture.synthetic['cursor-window-pair'] },
      expect: { open: true, lines: ['Cursor 共享周额度 消耗速度', '12%/h', '近 5 分钟的平均速度'] },
    },
    {
      name: 'no-sample', character: 'deepseek', route: null, rates: noSample,
      expect: { open: false },
    },
    {
      name: 'network-failure', character: 'deepseek', route: null, rates: failed,
      expect: { open: false },
    },
    {
      name: 'idle-expired', character: 'deepseek', route: null, rates: expired,
      expect: { open: false },
    },
    {
      name: 'stale-rate-object', character: 'deepseek', route: null,
      rates: { deepseek: staleRate },
      expect: { open: false },
    },
    {
      name: 'switch-back-deepseek', character: 'deepseek', route: null, rates: real.rates,
      expect: { open: true, lines: ['DeepSeek 消耗速度', '¥7.44/h', '近 5 分钟的平均速度'] },
    },
  ];

  const { width, height } = geometry.windowSize(1);
  const win = new BrowserWindow({
    width, height, show: false, frame: false, transparent: true, backgroundColor: '#00000000',
    skipTaskbar: true,
    webPreferences: {
      preload: PRELOAD, contextIsolation: false, nodeIntegration: false, sandbox: false,
      backgroundThrottling: false, spellcheck: false,
    },
  });
  win.setContentSize(width, height);
  await win.loadFile(PAGE);
  await flush(win, 'document.fonts.ready.then(() => true)');

  const results = [];
  for (const item of cases) {
    await flush(win, `window.__petHarness.emit('data', ${JSON.stringify(payload(item))}); true`);
    await wait(250);
    const settled = await settle(win);
    await wait(120);
    const state = await flush(win, READ);
    const errors = [];
    if (!settled) errors.push('bubble animation did not settle');
    if (state.open !== item.expect.open) errors.push(`open ${state.open} != ${item.expect.open}`);
    if (item.expect.lines && !sameLines(state.lines, item.expect.lines)) {
      errors.push(`lines ${JSON.stringify(state.lines)} != ${JSON.stringify(item.expect.lines)}`);
    }
    if (state.open) {
      await win.webContents.capturePage(); // 触发一次实际绘制，隐藏窗口的首帧才是当前 DOM
      await wait(200);
      const image = await win.webContents.capturePage();
      fs.writeFileSync(path.join(OUT, `bubble-${item.name}.png`), image.toPNG());
    }
    results.push({ name: item.name, character: item.character, passed: errors.length === 0, state, expected: item.expect, errors });
  }

  // 右键收起：同一份速率再次下发也不能复弹，直到出现新的消耗时间点。
  await flush(win, `window.__petHarness.emit('data', ${JSON.stringify(payload({ character: 'grok', route: null, rates: windowRates }))}); true`);
  await wait(250);
  await settle(win);
  await wait(120);
  await flush(win, `document.getElementById('bubble').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); true`);
  await wait(250);
  const dismissed = await flush(win, READ);
  await flush(win, `window.__petHarness.emit('data', ${JSON.stringify(payload({ character: 'grok', route: null, rates: windowRates }))}); true`);
  await wait(250);
  await settle(win);
  await wait(120);
  const afterDismiss = await flush(win, READ);
  const dismissErrors = [];
  if (dismissed.open || afterDismiss.open) dismissErrors.push(`dismissed open=${dismissed.open} after=${afterDismiss.open}`);
  results.push({ name: 'dismiss-right-click', passed: dismissErrors.length === 0, dismissed, afterDismiss, errors: dismissErrors });

  const summary = {
    ticket: fixture.ticket,
    generatedAt: new Date().toISOString(),
    fixture: path.relative(ROOT, FIXTURE).replace(/\\/g, '/'),
    shiftMs: SHIFT,
    observationWindowMs: durationMs,
    realRates: real.rates,
    cases: results,
    totals: { cases: results.length, passed: results.filter((item) => item.passed).length },
  };
  fs.writeFileSync(path.join(OUT, 'replay-result.json'), JSON.stringify(summary, null, 2) + '\n');
  for (const item of results) {
    console.log(`${item.passed ? 'PASS' : 'FAIL'} ${item.name}${item.errors.length ? ' :: ' + item.errors.join('; ') : ''}`);
  }
  console.log(`TOTAL ${summary.totals.passed}/${summary.totals.cases} → ${path.join(OUT, 'replay-result.json')}`);
  win.destroy();
  app.exit(summary.totals.passed === summary.totals.cases ? 0 : 2);
}

app.whenReady().then(() => main().catch((error) => {
  console.error('proof failed:', error && error.stack || error);
  app.exit(1);
}));
app.on('window-all-closed', () => {});
app.on('quit', () => { try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (_) {} });


