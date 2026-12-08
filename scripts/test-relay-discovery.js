'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const ccUsage = require('../src/main/cc-switch-usage');
const imports = require('../src/main/importers');
const relay = require('../src/main/providers/relay-usage');

const BASE = 'https://relay.example.invalid/anthropic';
const QUERY = 'https://relay.example.invalid/v1/usage';
const KEY = 'fixture-relay-credential';

function row({ url = QUERY, key = KEY, app = 'claude', method = 'GET', override } = {}) {
  const usage = {
    enabled: true,
    language: 'javascript',
    code: `({ request: { url: "${url}", method: "${method}", headers: { "Authorization": "Bearer {{apiKey}}" } },
      extractor: (data) => ({ isValid: data.isValid, remaining: data.remaining, unit: data.unit }) })`,
  };
  if (override) usage.apiKey = override;
  const settings = app === 'codex' ? {
    auth: { OPENAI_API_KEY: key },
    config: 'model_provider = "relay"\n[model_providers.wrong]\nbase_url = "https://elsewhere.example.invalid/v1"\n[model_providers.relay]\nbase_url = "https://relay.example.invalid/v1"',
  } : { env: { ANTHROPIC_AUTH_TOKEN: key, ANTHROPIC_BASE_URL: BASE } };
  return { app_type: app, settings_config: JSON.stringify(settings), meta: JSON.stringify({ usage_script: usage }) };
}

test('CC Switch discovery reads structured SQLite and deduplicates one balance account across tools', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-cc-switch-'));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  fs.mkdirSync(path.join(home, '.cc-switch'));
  const db = new DatabaseSync(path.join(home, '.cc-switch', 'cc-switch.db'));
  db.exec('CREATE TABLE providers (id TEXT, app_type TEXT, settings_config TEXT, meta TEXT)');
  const insert = db.prepare('INSERT INTO providers VALUES (?, ?, ?, ?)');
  const rows = [row(), row({ app: 'codex' }), row({ key: 'second-fixture-credential' })];
  rows.forEach((r, index) => insert.run(String(index), r.app_type, r.settings_config, r.meta));
  db.close();

  const relays = ccUsage.discover(home);
  assert.equal(relays.length, 3);
  assert.equal(relays.find((r) => r.from === 'CC Switch (codex)').baseUrl, 'https://relay.example.invalid/v1');
  const config = { providers: [] };
  const opts = { scan: { relays }, presets: [], config };
  const plan = imports.buildPlan(config, opts).filter((p) => p.type === 'custom');
  assert.equal(plan.length, 2);
  assert.equal(JSON.stringify(plan).includes(KEY), false);
  const ids = plan.map((p) => p.id);
  assert.equal(imports.applyPlan(ids, opts).added.length, 2);
  assert.equal(imports.applyPlan(ids, opts).added.length, 0);
  assert.equal(config.providers[0].usageUrl, QUERY);
  assert.equal(config.providers[0].baseUrl, BASE);
  config.providers.shift();
  assert.equal(imports.applyPlan(ids, opts).added.length, 0, 'deleted accounts stay deleted');
});

test('import upgrades an existing matching relay in place and preserves another account and disabled state', () => {
  const relays = [ccUsage.parseRow(row())];
  const config = { providers: [
    { id: 'same', type: 'newapi', name: 'Existing', enabled: true, apiKey: KEY, baseUrl: BASE, lowBalance: 6 },
    { id: 'different', type: 'newapi', enabled: true, apiKey: 'different-fixture', baseUrl: BASE },
  ] };
  const opts = { config, scan: { relays }, presets: [] };
  const [candidate] = imports.buildPlan(config, opts).filter((p) => p.type === 'custom');
  assert.equal(candidate.providerId, 'same');
  assert.deepEqual(imports.applyPlan([candidate.id], opts), { added: [], updated: ['same'], skipped: [] });
  assert.equal(config.providers[0].name, 'Existing');
  assert.equal(config.providers[0].lowBalance, 6);
  assert.equal(config.providers[1].type, 'newapi');
  config.providers[0].enabled = false;
  assert.equal(imports.buildPlan(config, opts).find((p) => p.id === candidate.id).state, 'off');
  assert.deepEqual(imports.applyPlan([candidate.id], opts), { added: [], updated: [], skipped: [] });
});

test('only known same-origin read-only query declarations are discoverable', () => {
  assert.ok(ccUsage.parseRow(row()));
  assert.equal(ccUsage.parseRow(row({ url: 'https://elsewhere.example.invalid/v1/usage' })).manualOnly, true);
  assert.equal(ccUsage.parseRow(row({ url: 'https://relay.example.invalid/other/v1/usage' })).manualOnly, true);
  assert.equal(ccUsage.parseRow(row({ method: 'POST' })).manualOnly, true);
  assert.equal(ccUsage.parseRow(row({ override: 'other-identity' })).manualOnly, true);
  const unknown = row();
  const meta = JSON.parse(unknown.meta);
  meta.usage_script.code = 'throw new Error("configuration is only data")';
  unknown.meta = JSON.stringify(meta);
  assert.equal(ccUsage.parseRow(unknown).manualOnly, true);
});

test('the balance adapter sends the validated GET without redirects, and preserves zero balance', async () => {
  const account = { id: 'fixture', name: 'Fixture', ...ccUsage.parseRow(row()) };
  let calls = 0;
  const snapshot = await relay.fetchSnapshot(account, async (url, options) => {
    calls++;
    assert.equal(url, QUERY);
    assert.equal(options.redirect, 'manual');
    assert.equal(options.method || 'GET', 'GET');
    assert.equal(options.headers.Authorization, 'Bearer ' + KEY);
    return { ok: true, data: { isValid: true, quota: { remaining: 0, unit: 'RMB' } } };
  });
  assert.equal(snapshot.ok, true);
  assert.equal(snapshot.currency, 'CNY');
  assert.equal(snapshot.balance, 0);
  assert.deepEqual(snapshot.windows, []);
  assert.equal((await relay.fetchSnapshot({ ...account, usageUrl: 'https://elsewhere.example.invalid/v1/usage' }, () => { calls++; })).ok, false);
  assert.equal(calls, 1);
  assert.equal(relay.parse({ isValid: false, remaining: 20 }), null);
  assert.equal(relay.parse({ isValid: true, remaining: '20' }), null);
});

test('startup import preserves tombstones and keeps rotated credentials as a new account', () => {
  const config = { providers: [{ id: 'legacy', type: 'newapi', enabled: true, apiKey: KEY, baseUrl: BASE }] };
  const relays = [ccUsage.parseRow(row())];
  assert.equal(imports.importConfiguredUsage(config, { relays }).updated[0], 'legacy');
  config.providers[0].enabled = false;
  assert.deepEqual(imports.importConfiguredUsage(config, { relays }), { added: [], updated: [], skipped: [] });
  config.providers.pop();
  assert.deepEqual(imports.importConfiguredUsage(config, { relays }), { added: [], updated: [], skipped: [] });
  const rotated = ccUsage.parseRow(row({ key: 'rotated-fixture-key' }));
  assert.equal(imports.importConfiguredUsage(config, { relays: [rotated] }).added.length, 1);
  assert.equal(config.providers[0].apiKey, 'rotated-fixture-key');
});

test('unsupported scripted accounts stay available only to manual generic import', () => {
  const candidate = row();
  const meta = JSON.parse(candidate.meta);
  meta.usage_script.code = meta.usage_script.code.replace('data.unit', 'data.unit ?? "RMB"');
  candidate.meta = JSON.stringify(meta);
  const discovered = ccUsage.parseRow(candidate);
  assert.equal(discovered.adapter, undefined);
  assert.equal(discovered.usageCurrency, undefined);
  const config = { providers: [] };
  const options = { config, scan: { relays: [{ ...discovered, type: 'newapi' }] }, presets: [] };
  const [item] = imports.buildPlan(config, options);
  assert.equal(item.type, 'newapi');
  assert.equal(imports.buildPlan(config, { ...options, automatic: true }).some((p) => p.id === item.id), false);
  assert.equal(imports.applyPlan([item.id], options).added.length, 1);
  assert.equal(config.providers[0].usageUrl, undefined);
});

test('balance currency uses response unit or a reviewed explicit fallback, and unknown units remain unlabeled', () => {
  assert.deepEqual(relay.parse({ remaining: 1 }), { balance: 1, currency: null });
  assert.deepEqual(relay.parse({ remaining: 1, unit: 'points' }), { balance: 1, currency: null });
  assert.deepEqual(relay.parse({ remaining: 1 }, 'CNY'), { balance: 1, currency: 'CNY' });
  assert.deepEqual(relay.parse({ remaining: 1, unit: 'USD' }, 'CNY'), { balance: 1, currency: 'USD' });
});

test('same-station query accounts get stable display numbers while preserving chosen names', () => {
  const relays = [ccUsage.parseRow(row()), ccUsage.parseRow(row({ key: 'another-fixture-key' }))];
  const config = { providers: [] };
  assert.equal(imports.importConfiguredUsage(config, { relays }).added.length, 2);
  const initialNames = config.providers.map((p) => p.name);
  assert.equal(new Set(initialNames).size, 2);
  assert.ok(initialNames.every((name) => /（[12]）$/.test(name)));
  assert.ok(initialNames.every((name) => !/fixture/.test(name)));
  relays.reverse();
  assert.deepEqual(imports.importConfiguredUsage(config, { relays }), { added: [], updated: [], skipped: [] });
  assert.deepEqual(config.providers.map((p) => p.name), initialNames);

  const renamed = config.providers[0];
  renamed.name = '自定义名称';
  const previouslyGenerated = config.providers[1];
  previouslyGenerated.name = '中转站余额 · relay.example.invalid';
  delete previouslyGenerated.usageDefaultName;
  assert.deepEqual(imports.importConfiguredUsage(config, { relays }).updated, [previouslyGenerated.id]);
  assert.equal(renamed.name, '自定义名称');
  assert.match(previouslyGenerated.name, /（[12]）$/);
  assert.deepEqual(imports.importConfiguredUsage(config, { relays }), { added: [], updated: [], skipped: [] });

  const single = { providers: [] };
  imports.importConfiguredUsage(single, { relays: [relays[0]] });
  assert.equal(single.providers[0].name, '中转站余额 · relay.example.invalid');
});

test('wallet identity requires the same site, currency and confirmed billing identity', async () => {
  const { walletIdentity, windowUnavailable } = require('../src/shared/usage');
  const provider = { ...ccUsage.parseRow(row()), id: 'a', name: 'Fixture' };
  const fetch = fields => relay.fetchSnapshot(provider, async () => ({ ok: true,
    data: { balance: 42, unit: 'RMB', ...fields } }));
  const unverified = await fetch({ userId: 'may-own-several-wallets' });
  assert.equal(walletIdentity(provider, unverified), '');
  const snapshot = await fetch({ wallet_id: 'fixture-wallet' });
  const id = walletIdentity(provider, snapshot);
  assert.ok(id);
  assert.doesNotMatch(id, /fixture-wallet|fixture-relay-credential/);
  assert.equal(walletIdentity({ ...provider, id: 'b', apiKey: 'different-key' }, snapshot), id);
  assert.notEqual(walletIdentity({ ...provider, baseUrl: 'https://other.invalid' }, snapshot), id);
  assert.notEqual(walletIdentity(provider, { ...snapshot, currency: 'USD' }), id);
  assert.equal(windowUnavailable({ usedPercent: 99 }), true);
  assert.equal(windowUnavailable({ usedPercent: 98.99 }), false);
  assert.equal(windowUnavailable({ remaining: 102, total: 10000, usedPercent: 99 }), false);
  assert.equal(windowUnavailable({ remaining: 0 }), true);
  assert.equal(windowUnavailable({}), false);
});
