'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const portraitState = require('../src/shared/portrait-state');
const { characterForModel, prettyModel } = require('../src/main/cursor-model');
const { errorKind } = require('../src/shared/usage');
const { providerTool } = require('../src/main/quota-route');

const root = path.join(__dirname, '..');
const main = fs.readFileSync(path.join(root, 'src/main/main.js'), 'utf8');
const renderer = fs.readFileSync(path.join(root, 'src/renderer/pet.js'), 'utf8');
const now = 1_800_000_000_000;
const zhipu = { id: 'zhipu', type: 'zhipu', name: 'ZCode' };
const relay = { id: 'relay', type: 'newapi', name: '中转站', character: 'deepseek' };
const windowQuota = (usedPercent, seconds = 30) => ({ windows: [{ usedPercent, resetsAt: now / 1000 + seconds }], ok: true });
const exhausted = windowQuota(100);
const failure = { ok: false, error: '额度接口 HTTP 0', at: now, windows: [] };

function evaluateBlock(source, start, end, context) {
  vm.runInContext(source.slice(source.indexOf(start), source.indexOf(end)), context);
}

function simulateTimers() {
  let nextId = 0;
  const timers = new Map();
  return {
    timers,
    setTimeout(callback, delay) {
      const id = ++nextId;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    fire(id) {
      const { callback } = timers.get(id);
      timers.delete(id);
      callback();
    },
  };
}

function mainContext(extra = {}) {
  const context = vm.createContext({
    Date: { now: () => now },
    foreground: { character: 'zcode', tool: 'zcode', quotaTool: 'zcode', at: now },
    recent: {},
    quotaRoutes: { zcode: { mode: 'manual' } },
    portraitOnly: (id) => ['mimo', 'hy', 'minimax'].includes(id),
    portraitState, providerTool, errorKind,
    portraitQuotaChecks: new Map(),
    portraitRetrySources: new Set(),
    config: { data: { appearance: {}, refresh: { intervalSec: 300 }, notify: {} } },
    state: { data: { snapshots: { zhipu: exhausted }, ledgers: {}, models: {}, maxBalanceSeen: {} }, saveSoon() {} },
    ...extra,
  });
  evaluateBlock(main, 'function characterFocus(', 'function providerById(', context);
  return context;
}

function readPortrait(context, character = 'zcode', sourceList = [zhipu]) {
  context.character = character;
  context.sourceList = sourceList;
  const portrait = vm.runInContext('currentPortraitState(character, sourceList)', context);
  return portrait && { ...portrait };
}

test('MiMo and HY map only explicit model IDs, including routed and retained version labels', () => {
  for (const id of ['mimo-v2.6-pro', 'xiaomi/MiMo-V2-Flash', 'openai/mimov2', 'mimo-v2[thinking=true]']) {
    assert.equal(characterForModel(id), 'mimo', id);
  }
  for (const id of ['hunyuan', 'hunyuan-turbo', 'tencent/hy3-preview', 'tencent/Hy3Preview', 'hy-v2.0-think', 'hy4-flash']) {
    assert.equal(characterForModel(id), 'hy', id);
  }
  for (const id of ['my-mimosas', 'hybrid-3', 'hy-bridge', 'default', 'auto', 'custom-mimoish']) {
    assert.equal(characterForModel(id), null, id);
  }
  assert.equal(prettyModel('mimo-v2-6-pro'), 'MiMo V2 6 Pro');
  assert.equal(characterForModel('gpt-5.3-codex'), 'codex');
});

test('a verified current source is explicit or the single named native source', () => {
  const sourceFor = (tool, route, providers) => portraitState.sourceFor({ tool, route, providers, toolFor: providerTool });
  assert.equal(sourceFor('zcode', { mode: 'matched', id: 'relay' }, [zhipu, relay]), relay);
  assert.equal(sourceFor('zcode', { mode: 'matched', id: 'relay' }, [zhipu]), null);
  for (const mode of ['unmatched', 'direct', 'external']) assert.equal(sourceFor('zcode', { mode }, [zhipu]), null);
  assert.equal(sourceFor('zcode', { mode: 'manual' }, [zhipu, relay]), zhipu);
  assert.equal(sourceFor('zcode', { mode: 'manual' }, [zhipu, { ...zhipu, id: 'second' }]), null);
  assert.equal(sourceFor('cursor', null, [zhipu, { id: 'cursor', type: 'cursor' }]).id, 'cursor');
  assert.equal(sourceFor('deepseek', null, [relay]), null);
  assert.equal(sourceFor('deepseek', null, [{ id: 'unrelated', type: 'deepseek', quotaTool: 'pi' }]), null);
});

test('rest only follows valid, recent exhaustion and expires at the last exhausted window reset', () => {
  const freshUntil = now + 60000;
  const variant = (snapshot, extra = {}) => portraitState.quotaVariant({ character: 'zcode', snapshot, now, freshUntil, ...extra });
  assert.deepEqual(variant(exhausted), { variant: 'rest', expiresAt: now + 30000 });
  assert.deepEqual(variant({ ...exhausted, windows: [...exhausted.windows, ...windowQuota(100, 45).windows] }), { variant: 'rest', expiresAt: now + 45000 });
  assert.deepEqual(variant({ ok: true, balance: 0 }), { variant: 'rest', expiresAt: freshUntil });
  for (const snapshot of [windowQuota(99.99), windowQuota(100, 0), { ok: true, windows: [{ usedPercent: 100 }] },
    { ...exhausted, stale: true }, { ...exhausted, source: 'session-log' }, { balance: 0, ok: false },
    { ok: true, balance: null, usedTotal: 100 }, { ok: true, balance: 0, extra: { unlimited: true } },
    { ok: true, balance: 0.00001 }]) {
    assert.equal(variant(snapshot), null);
  }
  assert.equal(variant(exhausted, { freshUntil: now }), null);
  assert.deepEqual(variant(failure, { retrying: true }), { variant: 'retry', expiresAt: freshUntil });
  assert.equal(variant(failure, { character: 'deepseek', retrying: true }), null);
});

test('changing the foreground account or tool invalidates draft portrait observations', () => {
  const ctx = mainContext();
  assert.equal(readPortrait(ctx), null, 'a disk-cached snapshot does not prove current exhaustion');
  ctx.portraitQuotaChecks.set('zhipu', { snapshot: exhausted, source: JSON.stringify(zhipu), at: now });
  assert.deepEqual(readPortrait(ctx), { variant: 'rest', providerId: 'zhipu', expiresAt: now + 30000 });
  assert.equal(readPortrait(ctx, 'zcode', [{ ...zhipu, apiKey: 'new-account-fixture' }]), null);
  ctx.quotaRoutes.zcode = { mode: 'matched', id: 'relay' };
  assert.equal(readPortrait(ctx, 'zcode', [relay, zhipu]), null);
  ctx.quotaRoutes.zcode = { mode: 'manual' };
  ctx.foreground = { character: 'zcode', tool: 'cursor', quotaTool: 'cursor', at: now };
  assert.equal(readPortrait(ctx, 'zcode', [zhipu]), null, 'GLM in Cursor cannot use ZCode native quota');
  ctx.foreground = { character: 'zcode', tool: 'zcode', quotaBrowser: true, at: now };
  assert.equal(readPortrait(ctx), null, 'the browser cannot use desktop credentials');
  ctx.foreground = { character: 'mimo', tool: 'workbuddy', at: now };
  assert.equal(vm.runInContext('launchCharacterFor("mimo")', ctx), 'workbuddy');
  assert.equal(vm.runInContext('launchCharacterFor("hy")', ctx), 'hy');
  assert.equal(vm.runInContext('launchCharacterFor("zcode")', ctx), 'zcode');
});

test('network retry is scheduled across a busy refresh and clears on auth failure or a successful quota read', async () => {
  const clock = simulateTimers();
  let response = failure;
  let completeNews;
  let includeNews = true;
  const seen = [];
  const ctx = mainContext({
    ...clock,
    quotaRouteRevision: 0, quotaProviderRevisions: new Map(),
    enabledProviders: () => [zhipu], syncQuotaRoutes() {},
    pruneDisabledProviderState: () => new Set([zhipu.id]),
    providers: { fetchSnapshot: async () => response },
    lastModelsCheck: now, lastRssCheck: 0, failRetryTimer: null, refreshing: false,
    usageRate: { sample() {} }, notifyEngine: { diffSnapshots: () => [] },
    news: {
      feedsFor: () => includeNews ? ['feed'] : [],
      checkFeeds: () => new Promise((resolve) => { completeNews = resolve; }),
    },
    pushData: () => seen.push(readPortrait(ctx)?.variant || 'base'),
    log(error, ...details) {
      if (error === 'refresh error') throw details[0];
    },
  });
  evaluateBlock(main, 'async function refreshAll(', 'function scheduleRefresh(', ctx);
  const refresh = () => vm.runInContext('refreshAll()', ctx);
  const first = refresh();
  await new Promise(setImmediate);
  assert.equal(seen.at(-1), 'retry');
  const scheduled = ctx.failRetryTimer;
  clock.fire(scheduled);
  assert.equal(clock.timers.get(ctx.failRetryTimer).delay, 1000);
  assert.equal(seen.at(-1), 'retry');
  completeNews({ ids: [], status: {}, events: [] });
  await first;

  includeNews = false;
  response = { ...failure, error: '额度接口 HTTP 429' };
  await refresh();
  assert.deepEqual(seen.slice(-2), ['retry', 'base']);
  assert.ok(ctx.failRetryTimer, 'generic provider retry still supports limit errors');
  response = { ...failure, error: '额度接口 HTTP 401' };
  await refresh();
  assert.equal(seen.at(-1), 'base');
  response = { ...exhausted, at: now, balance: null };
  await refresh();
  assert.equal(seen.at(-1), 'rest');
  assert.equal(ctx.failRetryTimer, null);
  response = { ...windowQuota(13), at: now, balance: null };
  await refresh();
  assert.equal(seen.at(-1), 'base');
});

test('the selected expression leaves the base, custom artwork and Q version available', () => {
  const images = {
    zcode: 'zcode.png', 'zcode-rest': 'zcode-rest.png', 'zcode-retry': 'zcode-retry.png',
    'deepseek-classic': 'whale.png', 'deepseek-classic-rest': 'whale-rest.png', 'deepseek-chibi': 'chibi.png',
  };
  const portrait = { variant: 'rest', expiresAt: now + 1 };
  const select = (character, appearance = {}, overrides = {}) => portraitState.selectImage({ character, appearance, images, portrait, now, ...overrides });
  assert.deepEqual(select('zcode'), { src: 'zcode-rest.png', base: 'zcode.png' });
  assert.deepEqual(select('zcode', {}, { images: { ...images, 'zcode-rest': undefined } }), { src: 'zcode.png', base: 'zcode.png' });
  assert.deepEqual(select('zcode', {}, { now: now + 1 }), { src: 'zcode.png', base: 'zcode.png' });
  assert.deepEqual(select('deepseek'), { src: 'whale-rest.png', base: 'whale.png' });
  assert.deepEqual(select('deepseek', { deepseekSkin: 'chibi' }), { src: 'chibi.png', base: 'chibi.png' });
  assert.deepEqual(select('deepseek', { customImages: { deepseek: 'D:\\custom.png' } }, { images: { ...images, deepseek: 'D:/custom.png' } }),
    { src: 'D:/custom.png', base: 'D:/custom.png' });
  assert.deepEqual(select('zcode', { customImages: { zcode: 'custom.png' } }, { images: { ...images, zcode: 'custom.png' } }),
    { src: 'custom.png', base: 'custom.png' });
});

test('the renderer expires a portrait in place, falls back to the same base and preserves a playful GIF', () => {
  const { timers, fire, ...clock } = simulateTimers();
  const updates = [];
  let timestamp = now;
  let hops = 0;
  const img = { set src(url) { updates.push(url); } };
  const ctx = vm.createContext({
    ...clock,
    Date: { now: () => timestamp },
    data: {
      character: 'zcode', characterImages: { zcode: 'zcode.png', 'zcode-rest': 'rest.png', 'zcode-retry': 'retry.png', 'deepseek-classic': 'other.png' },
      config: { appearance: {} },
    },
    img, character: 'zcode', imgSrc: 'zcode.png', portraitTimer: null, gifTimer: 1,
    // T-056 的临时预览变量声明在 pet.js 顶部的 IIFE 里，不在被抽取的块内，夹具要显式给出。
    previewCharacter: '', previewHost: '',
    bubbleMode: 'random', alphaCtx: { existing: true }, alphaBox: {}, reportBox() {},
    root: { classList: { add: () => hops++ } }, window: { PetPortrait: portraitState },
  });
  evaluateBlock(renderer, '  function activePortrait(', '  function applyColors(', ctx);
  const draw = () => vm.runInContext('updatePortrait()', ctx);
  ctx.data.portrait = { variant: 'rest', expiresAt: timestamp + 10 };
  draw();
  draw();
  assert.equal(updates.length, 1, 'the same state does not request the image again');
  assert.equal(hops, 0);
  assert.equal(ctx.gifTimer, 1);
  assert.equal(ctx.alphaCtx.existing, true);
  assert.equal(timers.size, 1);
  timestamp += 10;
  fire(ctx.portraitTimer);
  assert.deepEqual(updates.map((file) => file.split('/').at(-1)), ['rest.png', 'zcode.png']);
  ctx.data.portrait = { variant: 'retry', expiresAt: timestamp + 10 };
  draw();
  img.onerror();
  assert.deepEqual(updates.map((file) => file.split('/').at(-1)), ['rest.png', 'zcode.png', 'retry.png', 'zcode.png']);
  assert.equal(ctx.gifTimer, 1);
});

test('the kimi role falls back to the desktop source and never borrows the Kimi API balance', () => {
  const ctx = vm.createContext({
    data: {
      config: { providers: [
        { id: 'kimi-api', type: 'moonshot', name: 'Kimi API', character: 'kimi', enabled: true },
        { id: 'kimi-local', type: 'kimi', name: 'Kimi', character: 'kimi', enabled: true },
      ] },
      snapshots: { 'kimi-api': { ok: true, balance: 61.2, currency: 'CNY' }, 'kimi-local': { ok: true } },
      quotaProviderIds: ['kimi-api', 'kimi-local'],
    },
    character: 'kimi',
  });
  evaluateBlock(renderer, '  function quotaProviders(', '  // ---------- 角色 ----------', ctx);
  const pick = () => vm.runInContext('providerForCharacter("kimi")', ctx);
  assert.equal(pick().id, 'kimi-local', '类型兜底只认 Kimi 桌面版');
  ctx.data.quotaRoute = { tool: 'zcode', mode: 'matched', id: 'kimi-api' };
  assert.equal(pick().id, 'kimi-api', 'ZCode 的 matched route 仍优先于类型兜底');
  ctx.data.quotaRoute = { tool: 'zcode', mode: 'manual' };
  assert.equal(pick().id, 'kimi-local');
});

test('hover preview shows the host base portrait and never borrows the foreground rest state', () => {
  const clock = simulateTimers();
  const updates = [];
  let timestamp = now;
  const img = { set src(url) { updates.push(url); }, getAttribute: () => '' };
  const ctx = vm.createContext({
    ...clock,
    Date: { now: () => timestamp },
    data: {
      character: 'zcode',
      characterImages: {
        zcode: 'zcode.png', 'zcode-rest': 'rest.png',
        'deepseek-classic': 'whale.png', 'deepseek-classic-rest': 'whale-rest.png',
      },
      config: { appearance: {} },
    },
    img, character: 'zcode', imgSrc: 'zcode.png', portraitTimer: null, gifTimer: 0,
    previewCharacter: '', previewHost: '',
    bubbleMode: 'random', alphaCtx: {}, alphaBox: {}, reportBox() {},
    root: { classList: { add: () => {}, remove: () => {} } }, window: { PetPortrait: portraitState },
  });
  evaluateBlock(renderer, '  function activePortrait(', '  function applyColors(', ctx);
  const draw = () => vm.runInContext('updatePortrait()', ctx);
  const files = () => updates.map((file) => file.split('/').at(-1));

  ctx.data.portrait = { variant: 'rest', expiresAt: timestamp + 10 };
  draw();
  assert.deepEqual(files(), ['rest.png']);
  // 悬停别的宿主只换基础立绘：不借前台 zcode 的休息变体。
  ctx.previewCharacter = 'deepseek';
  draw();
  assert.deepEqual(files(), ['rest.png', 'whale.png']);
  // 预览结束回前台角色；此时 zcode 的休息状态已过期，回退基础立绘。
  timestamp += 10;
  ctx.previewCharacter = '';
  draw();
  assert.deepEqual(files(), ['rest.png', 'whale.png', 'zcode.png']);
});

test('Gemini activity requires a terminal title and preserves an exact foreground identity for live summaries', () => {
  const ctx = mainContext();
  evaluateBlock(main, 'function nativeCodexFocus(', '// ---------- 渲染进程通信', ctx);
  const terminal = { hwnd: '1', pid: 3, processName: 'WindowsTerminal.exe' };
  const detect = (title, previous = {}, props = {}) => {
    ctx.windowFixture = { ...terminal, ...props, title };
    ctx.previous = previous;
    return vm.runInContext('geminiCliTitle(windowFixture, previous)', ctx);
  };
  const exact = detect('⏲  Working… (project)');
  assert.equal(exact.working, true);
  const prior = { ...terminal, quotaTool: 'gemini', geminiTitle: exact, at: now - 1000 };
  assert.equal(detect('✦  Looking at tests(project)', prior).working, true);
  assert.equal(detect('◇  Ready (project)', prior).working, false);
  assert.equal(detect('✋  Action Required (project)', prior).working, false);
  for (const title of ['Gemini CLI', '✦  No folder', '✦  New cwd (another)']) assert.equal(detect(title, prior), null);
  assert.equal(detect('✦  Looking at tests(project)'), null);
  assert.equal(detect('✦  Looking at tests(project)', prior, { hwnd: 'new' }), null);
  assert.equal(detect('✦  Looking at tests(project)', prior, { pid: 11 }), null);
  assert.equal(detect('✦  Looking at tests(project)', { ...prior, at: now - 10000 }), null);
  assert.equal(detect('⏲  Working… (project)', prior, { processName: 'Gemini.exe' }), null);
  assert.equal(detect('⏲  Working… (project)', prior, { processName: 'chrome.exe' }), null);

  const codexWindow = { hwnd: 'codex', pid: 9, title: 'Codex', processName: 'Codex.exe' };
  ctx.windowFixture = codexWindow;
  ctx.focus = { ...codexWindow, quotaTool: 'codex' };
  ctx.windowsFixture = [codexWindow];
  assert.equal(vm.runInContext('nativeCodexFocus(windowFixture, focus, windowsFixture)', ctx), '9:codex:Codex');
  ctx.windowsFixture = [codexWindow, { ...codexWindow, hwnd: 'other' }];
  assert.equal(vm.runInContext('nativeCodexFocus(windowFixture, focus, windowsFixture)', ctx), null);
  ctx.windowsFixture = [codexWindow];
  ctx.windowFixture = { ...codexWindow, processName: 'ChatGPT.exe' };
  assert.equal(vm.runInContext('nativeCodexFocus(windowFixture, focus, windowsFixture)', ctx), null);
});

function tempFixture(t) {
  const temp = require('node:os').tmpdir();
  const folder = fs.mkdtempSync(path.join(temp, 'aipet-expressions-'));
  t.after(() => { if (path.dirname(folder) === temp) fs.rmSync(folder, { recursive: true }); });
  return folder;
}

test('Claude sign-in state requires the current native OAuth probe and the same credentials file', (t) => {
  const folder = tempFixture(t);
  const credentialsPath = path.join(folder, 'oauth.json');
  const userSettings = path.join(folder, 'settings.json');
  fs.writeFileSync(credentialsPath, 'first-fixture');
  const provider = { id: 'claude-native', type: 'claude-oauth', credentialsPath };
  const snapshot = { ok: true, stale: true, error: '用量接口 HTTP 401' };
  const ctx = mainContext({
    fs, path, os: { homedir: () => folder }, process: { env: {} },
    foreground: { character: 'claude', tool: 'claude', quotaTool: 'claude', at: now },
    quotaRoutes: { claude: { mode: 'official' } },
  });
  ctx.config.data.activity = { claudeSettingsPath: userSettings };
  ctx.state.data.snapshots[provider.id] = snapshot;
  ctx.source = provider;
  const credentialRevision = vm.runInContext('claudeCredentialRevision(source)', ctx);
  const verified = { snapshot, source: JSON.stringify(provider), at: now, credentialRevision, signinRequired: true };
  ctx.portraitQuotaChecks.set(provider.id, verified);
  const status = () => readPortrait(ctx, 'claude', [provider, relay]);
  assert.equal(status().variant, 'signin');
  ctx.portraitQuotaChecks.set(provider.id, { ...verified, signinRequired: false });
  assert.equal(status(), null, 'only explicit provider signals are eligible');
  ctx.portraitQuotaChecks.set(provider.id, verified);
  ctx.quotaRoutes.claude = { mode: 'matched', id: 'relay' };
  assert.equal(status(), null, 'a routed relay cannot inherit native OAuth failure');
  ctx.quotaRoutes.claude = { mode: 'official' };
  ctx.process.env.ANTHROPIC_API_KEY = 'fixture';
  assert.equal(status(), null);
  delete ctx.process.env.ANTHROPIC_API_KEY;
  fs.writeFileSync(userSettings, JSON.stringify({ env: { ANTHROPIC_AUTH_TOKEN: 'fixture' } }));
  assert.equal(status(), null);
  fs.writeFileSync(userSettings, '{}');
  assert.equal(status().variant, 'signin');
  fs.writeFileSync(credentialsPath, 'new-account-fixture-longer');
  assert.equal(status(), null);
});

test('Codex celebrates once for the tracked foreground root turn and rejects competing, old and failed turns', (t) => {
  const { createCodexCompletionTracker } = require('../src/main/usage-rate');
  const temp = tempFixture(t);
  const base = Date.now();
  const event = (type, id, ms, extra = {}) => ({
    type: 'event_msg', timestamp: new Date(base + ms).toISOString(),
    payload: { type, turn_id: id, root_turn_id: id, turn_attribution: { turn_trigger: 'composer' }, ...extra },
  });
  function setup(name) {
    const home = path.join(temp, name);
    const day = path.join(home, 'sessions', '2026', '11', '30');
    fs.mkdirSync(day, { recursive: true });
    const track = createCodexCompletionTracker();
    const observe = (ms, focus = 'pid:window') => track({ home, focus, now: base + ms });
    const append = (id, value) => fs.appendFileSync(path.join(day, 'rollout-' + id + '.jsonl'), JSON.stringify(value) + '\n');
    const meta = (id, extra = {}) => append(id, { type: 'session_meta',
      payload: { id, source: 'vscode', thread_source: 'user', originator: 'Codex Desktop', ...extra } });
    return { observe, append, meta };
  }

  const good = setup('good');
  good.meta('front');
  assert.equal(good.observe(100), 0);
  good.append('front', event('task_started', 'turn-a', 200));
  assert.equal(good.observe(1000), 0);
  good.append('front', event('task_complete', 'turn-a', 1100));
  assert.equal(good.observe(2000), base + 7100);
  for (const ms of [3000, 4000, 5000, 6000, 7000]) assert.equal(good.observe(ms), base + 7100);
  assert.equal(good.observe(7100), 0);
  assert.equal(good.observe(7200), 0);

  for (const mode of ['old', 'abort', 'error', 'blur', 'competing', 'background', 'child']) {
    const { observe, append, meta } = setup(mode);
    meta('front', mode === 'child' ? { parent_thread_id: 'parent', thread_source: 'subagent' } : {});
    observe(100);
    append('front', event('task_started', 'turn-a', mode === 'old' ? 30 : 200, mode === 'background'
      ? { turn_attribution: { turn_trigger: 'automation_heartbeat_scheduled' } } : {}));
    if (mode === 'competing') {
      meta('competing');
      append('competing', event('task_started', 'turn-b', 300));
    }
    assert.equal(observe(1000), 0);
    if (mode === 'abort') append('front', event('turn_aborted', 'turn-a', 1200));
    append('front', event('task_complete', 'turn-a', 1500, mode === 'error' ? { error: { detail: 'failure' } } : {}));
    assert.equal(observe(2000, mode === 'blur' ? 'other-window' : 'pid:window'), 0, mode);
  }
});

test('valid expression keys keep the base and custom portraits for every new role', () => {
  for (const [character, variant] of [
    ['gemini', 'working'], ['claude', 'signin'], ['codex', 'complete'],
  ]) {
    const images = { [character]: 'base.png', [character + '-' + variant]: 'state.png', [character + '-retry']: 'unexpected.png' };
    const portrait = { variant, expiresAt: now + 1000 };
    const select = (options = {}) => portraitState.selectImage({ images, character, appearance: {}, portrait, now, ...options });
    assert.deepEqual(select(), { src: 'state.png', base: 'base.png' });
    assert.equal(select({ appearance: { customImages: { [character]: 'base.png' } } }).src, 'base.png');
    assert.equal(select({ portrait: { ...portrait, variant: 'retry' } }).src, 'base.png');
  }
});

test('MiniMax IDs identify the model without replacing its host launcher', () => {
  for (const id of [
    'MiniMax-M2', 'MiniMax-M3.1-Flash', 'openrouter/minimax/minimax-m2.7',
    'minimax.minimax-m2', 'us.minimax.minimax-m2.1-v1:0',
    'MiniMaxAI/MiniMax-Text-01', 'minimax_vl_01', 'minimax/m2.5',
  ]) assert.equal(characterForModel(id, 'cursor'), 'minimax', id);
  for (const id of ['minimax', 'minimax/custom', 'minimax-median', 'm2.5', 'minimax-m20x', 'minimaxish-m2', 'auto']) {
    assert.equal(characterForModel(id, 'minimax'), null, id);
  }
  assert.equal(characterForModel('openai/gpt-5-minimax-m2'), 'codex');
  assert.equal(prettyModel('minimax-m3.1-flash'), 'MiniMax M3.1 Flash');

  const ctx = mainContext({ foreground: { character: 'minimax', tool: 'cursor', at: now } });
  assert.equal(vm.runInContext('launchCharacterFor("minimax")', ctx), 'cursor');
  assert.equal(readPortrait(ctx, 'minimax'), null, 'MiniMax has a normal portrait only');
});

test('the five new rest portraits follow verified tool quota, keeping unknown and old observations out', () => {
  const uses = [
    ['mimo', 'pi', relay, { mode: 'matched', id: relay.id }],
    ['hy', 'workbuddy', { id: 'hy-route', type: 'custom', quotaTool: 'workbuddy' }, null],
    ['qwen', 'qwen', { id: 'qwen-route', type: 'custom', quotaTool: 'qwen' }, null],
    ['kimi', 'kimi', { id: 'kimi-local', type: 'kimi' }, null],
    ['grok', 'cursor', { id: 'cursor-real', type: 'cursor' }, null],
  ];
  for (const [character, tool, provider, route] of uses) {
    const ctx = mainContext({ foreground: { character, tool, quotaTool: tool, at: now }, quotaRoutes: { [tool]: route } });
    const check = { snapshot: exhausted, source: JSON.stringify(provider), at: now };
    const unrelated = { id: 'other', character, type: 'custom' };
    ctx.state.data.snapshots[provider.id] = exhausted;
    ctx.state.data.snapshots[unrelated.id] = exhausted;
    ctx.portraitQuotaChecks.set(unrelated.id, { ...check, source: JSON.stringify(unrelated) });
    ctx.portraitQuotaChecks.set(provider.id, check);
    assert.deepEqual(readPortrait(ctx, character, [provider, unrelated]), {
      variant: 'rest', providerId: provider.id, expiresAt: now + 30000,
    }, character);
    assert.equal(readPortrait(ctx, character, [unrelated]), null);
    assert.equal(readPortrait(ctx, character, [{ ...provider, apiKey: 'different-account-fixture' }]), null);
    ctx.portraitQuotaChecks.set(provider.id, { ...check, at: now - 700000 });
    assert.equal(readPortrait(ctx, character, [provider]), null);
    for (const snapshot of [failure, { ...exhausted, stale: true }, { ...exhausted, source: 'session-log' },
      { ok: true, balance: null, windows: [{ key: 'work', usedPercent: 100, resetsAt: null }] },
      { ok: true, windows: [{ key: 'context', usedPercent: 100, resetsAt: now / 1000 + 30 }] }]) {
      ctx.state.data.snapshots[provider.id] = snapshot;
      ctx.portraitQuotaChecks.set(provider.id, { ...check, snapshot });
      assert.equal(readPortrait(ctx, character, [provider]), null);
    }
    ctx.state.data.snapshots[provider.id] = exhausted;
    ctx.portraitQuotaChecks.set(provider.id, check);
    ctx.foreground.quotaBrowser = true;
    assert.equal(readPortrait(ctx, character, [provider]), null);
  }
});

test('new rest portraits cannot infer a source from generic relay roles or an unrelated Cursor account', () => {
  const sourceFor = (tool, route, providers) => portraitState.sourceFor({
    tool, route, providers, toolFor: providerTool, requireExplicit: true,
  });
  const claudeRelay = { id: 'claimed', type: 'newapi', character: 'claude' };
  const cursor = { id: 'cursor-real', type: 'cursor' };
  const kimi = { id: 'kimi-local', type: 'kimi' };
  for (const mode of ['manual', 'official', 'unmatched', 'direct', 'external']) {
    assert.equal(sourceFor('claude', { mode }, [claudeRelay]), null);
  }
  assert.equal(sourceFor('claude', { mode: 'matched', id: claudeRelay.id }, [claudeRelay]), claudeRelay);
  assert.equal(sourceFor('kimi', null, [kimi]), kimi);
  assert.equal(sourceFor('kimi', null, [kimi, { ...kimi, id: 'second-account' }]), null);
  assert.equal(sourceFor('qwen', { mode: 'official' }, [{ id: 'missing-type' }]), null);
  assert.equal(sourceFor('grok', null, [cursor]), null);
  assert.equal(sourceFor('cursor', null, [{ ...cursor, cookie: 'possibly-another-account-fixture' }]), null);
  assert.equal(sourceFor('cursor', null, [cursor]), cursor);
});

test('new rest images retain custom artwork and fall back to the original when missing', () => {
  for (const character of ['mimo', 'hy', 'qwen', 'kimi', 'grok']) {
    const images = { [character]: 'base.png', [character + '-rest']: 'rest.png' };
    const portrait = { variant: 'rest', expiresAt: now + 1000 };
    const select = (options = {}) => portraitState.selectImage({ character, appearance: {}, images, portrait, now, ...options });
    assert.equal(portraitState.supportsQuotaRest(character), true);
    assert.equal(select().src, 'rest.png');
    assert.equal(select({ appearance: { customImages: { [character]: 'base.png' } } }).src, 'base.png');
    assert.equal(select({ images: { [character]: 'base.png' } }).src, 'base.png');
    assert.equal(select({ now: portrait.expiresAt }).src, 'base.png');
  }
  assert.equal(portraitState.supportsQuotaRest('constructor'), false);
});

test('approved standalone portraits can be selected from the character menu without an installed tool', () => {
  const appearance = { character: 'auto' };
  const saved = [];
  const context = vm.createContext({
    ASSETS: path.join(root, 'assets'), fs, path,
    config: { data: { appearance }, saveSoon: () => saved.push(appearance.character) },
    state: { data: { notifications: [] } },
    foreground: {}, recent: {}, lastActivity: {},
    activity: require('../src/main/activity'), mascotOf: (id) => id,
    launchCfg: () => ({}),
    launcher: { resolve: (id) => id, menuAvailable: (id) => id === 'codex' },
    canUseHandoff: () => true, canUsePm: () => true, canUseModelApi: () => true,
    currentCharacter: null, launchCharacterFor: (id) => id, launchTargets: () => [],
    petWin: null, winsnap: { available: () => false },
    updateTrayMenu: () => {}, pushData: () => {},
  });
  evaluateBlock(main, 'const CHARACTERS =', 'function agentLaunch(', context);
  evaluateBlock(main, 'function characterImages(', 'let petWin =', context);
  evaluateBlock(main, 'function characterSelection(', 'function activeProviderIds(', context);
  evaluateBlock(main, 'function buildMenuTemplate(', 'function updateTrayMenu(', context);
  evaluateBlock(main, 'function setAppearance(', 'function startupLnk(', context);

  const roles = vm.runInContext('menuCharacters()', context);
  assert.equal(roles.some(({ id }) => id === 'codex'), true);
  assert.equal(roles.some(({ id }) => id === 'kimi'), false, 'unavailable tool-backed roles stay hidden');
  const images = vm.runInContext('characterImages()', context);
  const menu = () => vm.runInContext('buildMenuTemplate()', context).find(({ id }) => id === 'appearance').submenu.find(({ id }) => id === 'character').submenu;
  const approvedRoles = ['mimo', 'hy', 'minimax', 'llama', 'mistral'];
  for (const id of approvedRoles) {
    const role = roles.find((character) => character.id === id);
    assert.ok(role, id + ' is available in the shared character picker');
    menu().find(({ label }) => label === role.name).click();
    assert.equal(vm.runInContext('resolveCharacter()', context), id);
    assert.equal(menu().find(({ label }) => label === role.name).checked, true);

    const expected = path.join(root, 'assets', 'characters', id + '.png').replace(/\\/g, '/');
    const image = portraitState.selectImage({ character: id, appearance, images, now });
    assert.equal(image.src, expected);
  }
  assert.deepEqual(saved, approvedRoles);
});
