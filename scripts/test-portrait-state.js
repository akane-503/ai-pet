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
    portraitOnly: (id) => ['mimo', 'hy'].includes(id),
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
