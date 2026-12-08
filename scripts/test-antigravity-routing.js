'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spectretta-host-'));
process.env.USERPROFILE = tmp;
process.env.APPDATA = path.join(tmp, 'AppData/Roaming');
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const { AGENT_PRESETS, defaultConfig, JsonStore } = require('../src/main/config');
const imports = require('../src/main/importers');
const routes = require('../src/main/quota-route');
const registry = require('../src/main/tool-registry');
const activity = require('../src/main/activity');
const usage = require('../src/shared/usage');
const harness = require('../src/shared/harness-kind');
const preset = AGENT_PRESETS.find(p => p.id === 'antigravity');
const host = { id: 'local-account', type: 'antigravity', name: 'Antigravity', enabled: true, character: 'gemini' };
const cli = { id: 'cli-account', type: 'gemini', name: 'Gemini CLI', enabled: true, auth: 'oauth' };
const main = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
const pet = fs.readFileSync(path.join(__dirname, '../src/renderer/pet.js'), 'utf8');
function functionSource(text, name) {
  const match = new RegExp('^( *)function ' + name + '\\(', 'm').exec(text);
  assert.ok(match, name);
  return text.slice(match.index, text.indexOf('\n' + match[1] + '}', match.index) + match[1].length + 2);
}
function evaluate(text, name, env, args) {
  return vm.runInNewContext('(' + functionSource(text, name) + ')(...args)', { ...env, args });
}
function quotaRows(gemini, claude) {
  return [gemini, claude].flatMap((values, i) => values.map((left, j) => ({
    pool: i ? 'claude-gpt' : 'gemini', period: j ? '5h' : 'weekly', usedPercent: 100 - left,
  })));
}

test('cold startup and upgrades detect the installed app or its own data and create one source', () => {
  const store = new JsonStore(path.join(tmp, 'config.json'), defaultConfig);
  const cfg = store.load();
  cfg.providers = [];
  const empty = { relays: [], isInstalled: () => false };
  fs.mkdirSync(path.join(tmp, '.gemini'), { recursive: true });
  fs.writeFileSync(path.join(tmp, '.gemini/oauth_creds.json'), '{}');
  assert.deepEqual(imports.importConfiguredUsage(cfg, empty).added, []);
  const installed = { ...empty, isInstalled: p => p.id === 'antigravity' };
  const offers = imports.buildPlan(cfg, installed).filter(p => p.type === 'antigravity');
  assert.equal(offers.length, 1);
  assert.deepEqual(imports.applyPlan(offers.map(p => p.id), { ...installed, config: cfg }).added, ['antigravity']);
  assert.deepEqual(imports.importConfiguredUsage(cfg, installed).added, []);

  fs.mkdirSync(path.dirname(preset.sessionDb), { recursive: true });
  fs.writeFileSync(preset.sessionDb, '');
  assert.equal(imports.scan(empty).antigravity, true);
  const upgrade = { agents: [], providers: [cli], providersSeen: ['gemini'] };
  assert.deepEqual(imports.importConfiguredUsage(upgrade, empty).added, ['antigravity']);
  const source = upgrade.providers.find(p => p.type === 'antigravity');
  source.enabled = false;
  upgrade.providersOff = [source.id];
  assert.deepEqual(imports.importConfiguredUsage(upgrade, installed).updated, []);
  assert.equal(source.enabled, false);
  assert.equal(imports.summary(upgrade, installed).accounts.find(p => p.type === 'antigravity').state, 'off');
  upgrade.providers = [cli];
  upgrade.providersOff = [];
  assert.deepEqual(imports.importConfiguredUsage(upgrade, installed).added, []);
  assert.equal(imports.summary(upgrade, installed).accounts.some(p => p.type === 'antigravity'), false);
  assert.match(main, /autoImportOnFirstRun\(firstRun\);\s*syncConfiguredUsage\(\)/);
});

test('real foreground, tool scan, quota page and rail use the Antigravity account even with a Gemini portrait', () => {
  const config = { providers: [cli, host], agents: [preset], activity: {} };
  const tool = activity.routeForWindow({ processName: 'Antigravity.exe', title: 'Gemini · Antigravity' }, {}, config.providers, config.agents);
  assert.equal(tool, 'antigravity');
  const detected = routes.detectQuotaRoutes(config, { home: tmp, env: {} });
  assert.deepEqual(detected[tool], { mode: 'matched', id: host.id });
  assert.notEqual(detected.gemini.id, host.id);
  assert.equal(routes.providerTool(host), tool);
  assert.equal(harness.isExclusive(tool), true);
  const inspection = registry.inspect(config, {}, { quotaRoutes: detected }).tools.find(t => t.id === tool);
  assert.deepEqual(inspection.providers.map(p => p.id), [host.id]);
  assert.equal(inspection.dataFound, true);
  assert.equal(evaluate(main, 'charOf', { agents: () => config.agents }, [tool]), tool);
  const foreground = { character: 'gemini', tool, quotaTool: tool };
  const focus = evaluate(main, 'focusedQuotaRoute', { foreground, recent: {}, quotaRoutes: detected,
    roleQuotaRoute: (_character, _tool, route) => route, enabledProviders: () => config.providers }, ['gemini']);
  assert.equal(focus.tool, tool);
  assert.equal(focus.id, host.id);
  const active = evaluate(main, 'activeProviderIds', { foreground, recent: {}, currentCharacter: 'gemini',
    enabledProviders: () => config.providers, lastActivity: { details: { gemini: Date.now() } },
    focusedQuotaRoute: () => focus, harnessKind: harness }, []);
  assert.deepEqual([...active], [host.id]);
  const snapshot = { ok: true, windows: quotaRows([1, 42], [85, 90]) };
  const data = { quotaRoute: focus, snapshots: { [host.id]: snapshot, [cli.id]: { ok: true } } };
  const bubbleEnv = { character: 'gemini', data, quotaProviders: () => config.providers };
  assert.equal(evaluate(pet, 'providerForCharacter', bubbleEnv, ['gemini']).id, host.id);
  const rail = evaluate(main, 'charRailLiveInfo', { foreground, quotaRoutes: detected, harnessKind: harness,
    providerById: id => config.providers.find(p => p.id === id), providers: { TYPE_META: { antigravity: { family: 'harness' } } },
    state: { data: { snapshots: data.snapshots } } }, [tool, null]);
  assert.equal(rail.providerId, host.id);
  assert.equal(rail.snapshot, snapshot);
  for (const ambiguous of [[cli], [cli, { ...host, enabled: false }], [cli, host, { ...host, id: 'second' }]]) {
    const unknown = routes.detectQuotaRoutes({ ...config, providers: ambiguous }, { home: tmp, env: {} })[tool];
    assert.equal(unknown.mode, 'unmatched');
    assert.equal(evaluate(pet, 'providerForCharacter', { ...bubbleEnv, data: { ...data, quotaRoute: { ...unknown, tool } } }, ['gemini']), null);
  }
});

test('remaining 1% blocks only its pool; unknown or historical readings cannot declare availability', () => {
  const snapshot = { ok: true, windows: quotaRows([1, 80], [55, 84]) };
  const env = { window: { PetUsage: usage }, character: 'gemini',
    data: { quotaRoute: { tool: 'antigravity', mode: 'matched', id: host.id }, activeProviders: [host.id],
      snapshots: { [host.id]: snapshot }, ledgers: {} },
    quotaProviders: () => [host], activePortrait: () => null, currentHarness: () => ({ host: 'antigravity', label: 'Antigravity' }),
    sourceName: () => 'Antigravity', bubbleStaleNote: () => '', minimaxWeeklyOnly: () => false };
  const pages = evaluate(pet, 'buildPages', env, []);
  assert.deepEqual([...pages].map(page => page.lines[1].t), ['不可用', '剩 55%', '剩 84%']);
  const panel = fs.readFileSync(path.join(__dirname, '../src/renderer/panel.js'), 'utf8');
  const windowScope = (p, w) => evaluate(panel, 'windowScope', {}, [p, w]);
  const groups = evaluate(panel, 'quotaWindowGroups', { windowScope, window: { PetUsage: usage } }, [host, snapshot.windows]);
  assert.deepEqual([...groups.keys()], ['gemini', 'claude-gpt']);
  assert.equal(groups.get('gemini')[0].w.period, 'weekly');
  assert.equal(groups.get('claude-gpt').length, 2);
  assert.equal(usage.antigravityQuotaSummary(snapshot).amountLabel, 'Claude/GPT 可用');
  assert.equal(usage.antigravityQuotaSummary({ ...snapshot, stale: true }).state, 'unknown');
  assert.equal(usage.antigravityQuotaSummary({ ok: true, windows: quotaRows([1, 80], [88, 0]) }).state, 'exhausted');
  assert.equal(usage.antigravityQuotaSummary({ ok: true, windows: quotaRows([1, 80], [88]) }).state, 'unknown');
  assert.equal(usage.antigravityQuotaSummary({ ok: true, windows: quotaRows([8, 6], [7, 9]) }).state, 'low');
});

test('only identified same-account or closed-window history can retain an observation', () => {
  const saved = { ok: true, accountKey: 'first', at: 100, windows: quotaRows([60, 85], [40, 65]) };
  const closed = { ok: false, accountKey: null, discardPrevious: false, extra: { reason: 'panel-closed' } };
  assert.equal(routes.previousQuotaSnapshot(host, closed, saved).at, 100);
  assert.equal(routes.previousQuotaSnapshot(host, { ...closed, accountKey: 'second' }, saved), null);
  assert.equal(routes.previousQuotaSnapshot(host, { accountKey: 'first', extra: { reason: 'models-closed' } }, saved), saved);
  assert.equal(routes.previousQuotaSnapshot(host, { ok: true, accountKey: 'second' }, saved), null);
  assert.equal(routes.previousQuotaSnapshot(host, { ...closed, discardPrevious: true }, saved), null);
  assert.equal(routes.previousQuotaSnapshot(host, { ok: false }, saved), null);
});
