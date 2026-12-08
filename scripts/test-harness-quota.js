'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { detectQuotaRoutes } = require('../src/main/quota-route');
const hostModel = require('../src/main/host-model');

test('ZCode resolves the current project and provider rule before matching a relay account', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-accounts-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dir = path.join(home, '.zcode');
  fs.mkdirSync(path.join(dir, 'cli/db'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'v2'));
  const db = new DatabaseSync(path.join(dir, 'cli/db/db.sqlite'));
  db.exec('create table session(id text, directory text, time_updated integer); create table message(session_id text, time_created integer, data text);');
  const project = path.resolve(home, 'first');
  const other = path.resolve(home, 'second');
  function add(id, cwd, providerId) {
    db.prepare('insert into session values(?,?,?)').run(id, cwd, 101);
    db.prepare('insert into message values(?,?,?)').run(id, 101, JSON.stringify({ role: 'assistant', providerId, modelId: 'gemini-3' }));
    hostModel.clearCache();
  }
  add('a', project, 'google');
  add('b', other, 'alt');
  db.close();
  const baseUrl = 'https://example.invalid/api';
  const providers = ['first', 'second'].map(id => ({ id, type: 'custom', adapter: 'ccswitch-usage', enabled: true, baseUrl, apiKey: id }));
  const rules = [{ providerId: 'alt', key: 'second' }, { providerId: 'google', key: 'first' }].map(({providerId, key}) => ({
    providerId, config: { api: { baseUrl }, access: { apiKey: key } },
  }));
  const save = () => fs.writeFileSync(path.join(dir, 'v2/provider_config.json'), JSON.stringify({ config: { providerConfigRules: { providerRules: rules } } }));
  save();
  const detect = projectRoot => detectQuotaRoutes({ providers }, { home, env: {}, projectRoot }).zcode;
  assert.deepEqual(detect(project), { mode: 'matched', id: 'first' });
  assert.deepEqual(detect(other), { mode: 'matched', id: 'second' });
  const inspect = require('../src/main/tool-registry').inspect;
  const report = inspect({ providers }, {}, { quotaRoutes: { zcode: detect(project) } });
  assert.deepEqual(report.tools.find(t => t.id === 'zcode').providers, [{ id: 'first', name: 'first', enabled: true }]);
  assert.equal(detect().mode, 'unmatched');
  assert.equal(detect(path.resolve(home, 'empty')).mode, 'unmatched');
  rules[1].config.access.apiKey = 'unknown';
  save();
  assert.equal(detect(project).mode, 'unmatched');
  rules.push(rules[1]);
  save();
  assert.equal(detect(project).mode, 'unmatched');
});

test('Pi and OpenCode follow session selections and decline concurrent accounts', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'session-accounts-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  function write(relative, value) {
    const file = path.join(home, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  }
  const baseUrl = 'https://relay.invalid/v1';
  const projects = [path.join(home, 'project-a'), path.join(home, 'project-b')];
  const ids = ['account-a', 'account-b'];
  const providers = ids.map(id => ({ id, type: 'custom', adapter: 'ccswitch-usage', apiKey: id, baseUrl, enabled: true }));
  write('.pi/agent/settings.json', { defaultProvider: ids[1] });
  write('.pi/agent/models.json', { providers: Object.fromEntries(ids.map(id => [id, { baseUrl, apiKey: id }])) });
  write('.config/opencode/opencode.json', { model: ids[1] + '/model', provider: Object.fromEntries(ids.map(id =>
    [id, { options: { baseURL: baseUrl, apiKey: id } }])) });
  const dbPath = path.join(home, 'opencode.db');
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('create table session (id text, directory text, time_updated integer); create table message (session_id text, time_created integer, data text);');
    for (const [i, id] of ids.entries()) {
      write('.pi/agent/sessions/' + id + '/session.jsonl', [
        { type: 'session', cwd: projects[i] }, { type: 'message', message: { role: 'assistant', provider: id } },
      ].map(row => JSON.stringify(row)).join('\n'));
      db.prepare('insert into session values (?,?,?)').run(id, projects[i], 1000 + i);
      db.prepare('insert into message values (?,?,?)').run(id, 1000 + i, JSON.stringify({ role: 'assistant', providerID: id, modelID: 'same-model' }));
    }
  } finally { db.close(); }
  function routes(projectRoot) {
    return detectQuotaRoutes({ providers }, { home, env: { OPENCODE_DB: dbPath }, projectRoot });
  }
  for (const tool of ['pi', 'opencode']) {
    for (const [i, id] of ids.entries()) assert.deepEqual(routes(projects[i])[tool], { mode: 'matched', id });
    assert.deepEqual(routes()[tool], { mode: 'unmatched' });
    assert.deepEqual(routes(path.join(home, 'unknown'))[tool], { mode: 'unmatched' });
  }
});

const mainSource = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
const vm = require('node:vm');

test('one verified wallet retains one ledger, notification and rate across route failure, restart and rename', () => {
  const { walletIdentity } = require('../src/shared/usage');
  const notifyEngine = require('../src/main/notify');
  const usageRate = require('../src/main/usage-rate').createUsageRateTracker();
  const events = [];
  const state = { data: { snapshots: {}, ledgers: {} } };
  const context = { state, walletIdentity, notifyEngine, usageRate, idleProvider: () => false,
    config: { data: { notify: { lowBalance: true, gifts: true }, refresh: { intervalSec: 60 } } },
    pushNotification: event => events.push(event) };
  const begin = mainSource.indexOf('function observeWallets(');
  const observe = vm.runInNewContext(mainSource.slice(begin, mainSource.indexOf('async function refreshAll(', begin)) + '\nobserveWallets', context);
  const a = { id: 'a', type: 'newapi', baseUrl: 'https://relay.invalid/v1', walletGroup: 'shared', lowBalance: 10 };
  const b = { ...a, id: 'b', baseUrl: 'https://relay.invalid/other' };
  const now = Date.now();
  function round(readings) {
    const samples = readings.map(([provider, balance, at]) => ({ provider, snapshot: balance == null ? { ok: false, at }
      : { ok: true, balance, currency: 'USD', at } }));
    observe(samples);
    for (const { provider, snapshot } of samples) if (snapshot.ok) state.data.snapshots[provider.id] = snapshot;
  }
  round([[a, 20, now-120000], [b, 20, now-120000]]);
  state.data = JSON.parse(JSON.stringify(state.data));
  round([[a, null, now-60000], [b, 15, now-60000]]);
  a.name = 'renamed';
  round([[a, 8, now], [b, 9, now-1000]]);
  assert.equal(events.length, 1);
  assert.equal(state.data.ledgers.a.todayUsage, 12);
  assert.equal(state.data.ledgers.a, state.data.ledgers.b);
  assert.equal(usageRate.rates([a,b], 60, now).a.perHour, 360);
  assert.equal(usageRate.rates([a,b], 60, now).b.perHour, 360);
  round([[a, 8, now-3000], [b, 9, now-1000]]);
  assert.equal(state.data.ledgers.a.lastBalance, 8);
  const other = { ...a, id: 'other', walletGroup: '' };
  assert.equal(walletIdentity(other, state.data.snapshots.a), '');
  const switched = { ...a, walletGroup: 'another' };
  delete state.data.snapshots.a; // a changed definition is pruned before the refresh
  round([[switched, 80, now+1000]]);
  assert.equal(state.data.ledgers.a.todayUsage, 0);
  assert.equal(Object.keys(state.data.walletAccounts).length, 2);
});

test('always-on and summoned rail both require a loaded window with real running entries', () => {
  const begin = mainSource.indexOf('function charRailShowable()');
  const end = mainSource.indexOf('function applyCharRailVisibility', begin);
  const context = { charRailEnabled: () => true, petWin: { isDestroyed: () => false, isVisible: () => true },
    charRailModeValue: () => context.mode, charRailRelevant: 0, charRailReadyData: false, charRailLoadDone: true, charRailSummoned: true };
  const show = vm.runInNewContext(mainSource.slice(begin,end) + '\ncharRailShowable', context);
  for (const mode of ['always','summon']) {
    context.mode = mode;
    context.charRailReadyData = false;
    context.charRailRelevant = 0;
    assert.equal(show(), false);
    context.charRailReadyData = true;
    context.charRailRelevant = 1;
    assert.equal(show(), true);
  }
  context.charRailLoadDone = false;
  assert.equal(show(), false);
});

test('draft startup test uses the settings sender and never writes the saved launcher', async () => {
  const begin = mainSource.indexOf("ipcMain.handle('launch:test'");
  const end = mainSource.indexOf('// 「帮我找」', begin);
  const saved = { custom: { kind: 'cli', command: 'old' } };
  let handle;
  const context = { ipcMain: { handle: (_id, fn) => { handle = fn; } }, fromSettingsWindow: e => e === 'settings',
    agentLaunch: () => saved, launcher: { launch: (id, launch) => launch[id] } };
  vm.runInNewContext(mainSource.slice(begin,end), context);
  const override = { kind: 'app', target: 'draft' };
  assert.equal(await handle('settings', { id: 'custom', override }), override);
  assert.equal(saved.custom.command, 'old');
  assert.throws(() => handle('pet', { id: 'custom', override }), /设置/);
});

test('rail renderer crash clears the preview, backs off and stops rebuilding after three retries', () => {
  const begin = mainSource.indexOf('function createCharRailWindow()');
  const end = mainSource.indexOf('function updateCharRailPosition', begin);
  const { EventEmitter } = require('node:events');
  const timers = [];
  let overlays = 0, previews = 0, created = 0;
  class Window extends EventEmitter {
    constructor() {
      super(); created++; this.webContents = new EventEmitter();
      this.dead = false;
    }
    destroy() { this.dead = true; this.emit('closed'); }
    isDestroyed() { return this.dead; }
    setMenu() {} setAlwaysOnTop() {} setIgnoreMouseEvents() {} setVisibleOnAllWorkspaces() {}
    loadFile() { return Promise.resolve(); }
  }
  const ctx = { BrowserWindow: Window, charRailWin: null, petWin: new Window(), charRailLoadDone: true,
    charRailNoProject: false, charRailPinned: true, charRailModel: null, charRailCrashes: [], charRailRecoveryTimer: null,
    quitting: false, charRailEnabled: () => true, petRect: () => ({}), areaFor() {}, displayFor() {}, charRailSize: {},
    geometry: { charRailPlace: () => ({ width: 100, height: 60, x: 0, y: 0 }) },
    __dirname, ROOT: __dirname, path, process, resetCharRailOverlay: () => overlays++, clearCharRailPreview: () => previews++,
    clearCharRailConversation() {}, refreshCharRail() {}, log() {}, setTimeout: (fn, delay) => { timers.push({fn,delay}); return fn; }, clearTimeout() {} };
  const create = vm.runInNewContext(mainSource.slice(begin, end) + '\ncreateCharRailWindow', ctx);
  create();
  for (let i = 1; i <= 4; i++) {
    ctx.charRailWin.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
    assert.equal(ctx.charRailWin, null);
    assert.equal(ctx.charRailPinned, false);
    if (i <= 3) {
      const retry = timers.shift();
      assert.equal(retry.delay, i * 500);
      retry.fn();
    }
  }
  assert.equal(timers.length, 0);
  assert.equal(created, 5);
  assert.ok(overlays >= 4 && previews >= 4);
});

test('environment scan keeps saved provider credentials and matches actual ZCode and readable sessions', async () => {
  const start = mainSource.indexOf("ipcMain.handle('environment:scan'");
  const end = mainSource.indexOf('// 接手技能', start);
  const providers = [{type:'newapi',id:'relay',apiKey:'fixture-only'}];
  let handle;
  const sender = {};
  const project = path.join(os.tmpdir(),'spectretta-scan-project');
  const ctx = { ipcMain:{handle:(_id,fn)=>{handle=fn;}},
    settingsWin:{isDestroyed:()=>false,webContents:sender},config:{data:{providers,agents:[],activity:{}}},
    launcher:{discover:async()=>{},defaults:()=>({}),localAvailable:()=>true},launchCache:null,charCache:null,
    require:()=>({definitions:()=>[{id:'zcode',transcript:'zcode'}],inspect:(_cfg,_spec,opt)=>({
      route:opt.quotaRoutes.zcode, readable:opt.readableKinds, model:opt.modelInfo('zcode',{}),
    })}), lockedProjectRoot:()=>'',quotaProjectRoot:()=>project,homeDir:()=>os.tmpdir(),
    detectQuotaRoutes:(cfg,options)=>{ assert.equal(cfg.providers,providers); assert.equal(options.projectRoots.zcode,project);
      return {zcode:{mode:'matched',id:'relay'}}; },fs,path,transcriptDirs:()=>[os.tmpdir()],
    sessionScan:{recent:async()=>({list:[{}]})},hostModel:{latest:opts=>{assert.equal(opts.projectRoot,project);return {modelId:'fixture-model'};}} };
  vm.runInNewContext(mainSource.slice(start,end),ctx);
  const result = await handle({sender},{providers:[{id:'relay'}],activity:{zcodeDir:'draft'}});
  assert.equal(result.model.model,'fixture-model');
  assert.equal(result.route.id,'relay');
  assert.deepEqual(Array.from(result.readable),['zcode']);
  assert.equal(ctx.config.data.activity.zcodeDir,undefined);
  assert.ok(!JSON.stringify(result).includes('fixture-only'));
});

test('Codex rail scopes the actual cwd and only dated execution can renew a live turn', t => {
  const { codexTurnActive } = require('../src/main/usage-rate');
  const home = fs.mkdtempSync(path.join(os.tmpdir(),'spectretta-turn-'));
  t.after(() => fs.rmSync(home,{recursive:true,force:true}));
  const dir = path.join(home,'sessions','2026','12','08');
  fs.mkdirSync(dir,{recursive:true});
  const file = path.join(dir,'rollout-run.jsonl');
  const root = path.join(home,'a');
  const other = path.join(home,'ab');
  const now = Date.now();
  const append = (type,payload,at) => fs.appendFileSync(file,JSON.stringify({type,payload,timestamp:new Date(at).toISOString()})+'\n');
  append('session_meta',{cwd:other},now-3600000);
  append('turn_context',{cwd:path.join(root,'child')},now-3600000);
  append('event_msg',{type:'task_started'},now-3600000);
  fs.utimesSync(file,new Date(now),new Date(now));
  assert.equal(codexTurnActive(home,now),false,'touch cannot reopen an old turn');
  append('response_item',{type:'function_call_output'},now-1000);
  assert.equal(codexTurnActive(home,now),true);
  assert.equal(codexTurnActive(home,now,root),true);
  assert.equal(codexTurnActive(home,now,other),false);
  append('event_msg',{type:'turn_aborted'},now);
  append('event_msg',{type:'token_count'},now);
  assert.equal(codexTurnActive(home,now,root),false);
});

test('large Codex rollout metadata selects the same relay account in the foreground, including junction projects', t => {
  const model = require('../src/main/harness-model');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'spectretta-codex-account-'));
  t.after(() => { model.clearCache(); fs.rmSync(home, { recursive: true, force: true }); });
  const project = path.join(home, 'project');
  const sibling = path.join(home, 'other');
  const alias = path.join(home, 'project-alias');
  fs.mkdirSync(project);
  fs.mkdirSync(sibling);
  fs.symlinkSync(project, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const scope = process.platform === 'win32' ? alias.toUpperCase() : alias;
  const dir = path.join(home, '.codex');
  const now = new Date();
  const sessions = path.join(dir, 'sessions', String(now.getFullYear()), String(now.getMonth()+1).padStart(2,'0'), String(now.getDate()).padStart(2,'0'));
  fs.mkdirSync(sessions, { recursive: true });
  function add(name, cwd, provider, padding) {
    const file = path.join(sessions, 'rollout-' + name + '.jsonl');
    const payload = {cwd, instructions:'大'.repeat(padding), model_provider:provider};
    fs.writeFileSync(file, JSON.stringify({type:'session_meta',payload}) + '\n');
    return file;
  }
  const large = add('large', project, 'custom', 9500);
  fs.truncateSync(large, 65 * 1024 * 1024);
  fs.appendFileSync(large,'\n'+JSON.stringify({type:'turn_context', payload:{model:'observed-large'}})+'\n');
  add('sibling', sibling, 'other', 0);
  const url = 'https://relay.invalid/v1';
  fs.writeFileSync(path.join(dir,'config.toml'), 'model_provider="default"\n[model_providers.custom]\nbase_url="'+url+'"\nenv_key="FIXTURE_KEY"\n');
  const env = {FIXTURE_KEY:'fixture-b'};
  const providers = ['a','b'].map(id => ({id, type:'newapi', baseUrl:url, apiKey:'fixture-'+id,enabled:true}));
  const routes = root => detectQuotaRoutes({providers}, {home,env,projectRoot:root});
  const chosen = routes(scope);
  assert.deepEqual(chosen.codex,{mode:'matched',id:'b'});
  assert.equal(model.read({harness:'codex',home,projectRoot:scope}).model,'observed-large');
  const first = mainSource.indexOf('function focusedQuotaRoute(');
  const last = mainSource.indexOf('function launchCharacterFor(', first);
  const focused = vm.runInNewContext(mainSource.slice(first,last) + "\nfocusedQuotaRoute('codex')", {
    foreground:{tool:'codex',character:'codex'}, recent:{}, quotaRoutes:chosen, enabledProviders:()=>providers,
  });
  assert.deepEqual({...focused},{tool:'codex',mode:'matched',id:'b'});
  assert.deepEqual(routes(null).codex,{mode:'unmatched'},'two recent projects selected different providers');
  env.FIXTURE_KEY = 'no-account';
  assert.deepEqual(routes(scope).codex,{mode:'unmatched'},'a matching endpoint alone cannot select a key');
  env.FIXTURE_KEY = 'fixture-b';
  const competing = add('competing', project, 'openai', 0);
  assert.deepEqual(routes(scope).codex,{mode:'unmatched'},'concurrent providers in one project');
  fs.unlinkSync(competing);
  const invalid = add('oversize', project, 'openai', 200000);
  assert.deepEqual(routes(scope).codex,{mode:'unmatched'},'unreadable recent metadata cannot fall back to a different provider');
  fs.unlinkSync(invalid);
  assert.deepEqual(routes(scope).codex,{mode:'matched',id:'b'});
});
