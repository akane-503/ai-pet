'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createUpdater, scheduleUpdateChecks } = require('../src/main/updater');
const { installBundledPm } = require('../src/main/components');
const { JsonStore, defaultState } = require('../src/main/config');

// electron-updater 的 autoUpdater 是 EventEmitter；假实例只记录调用、由测试手动发事件。
function fakeAutoUpdater() {
  const updater = new EventEmitter();
  updater.calls = [];
  updater.checkForUpdates = () => { updater.calls.push('check'); return Promise.resolve(); };
  updater.downloadUpdate = () => { updater.calls.push('download'); return Promise.resolve(); };
  updater.quitAndInstall = (...args) => { updater.calls.push(['install', ...args]); };
  return updater;
}

function makeUpdater({ packaged = true, version = '2.0.23' } = {}) {
  const autoUpdater = fakeAutoUpdater();
  const app = { isPackaged: packaged, getVersion: () => version };
  const logs = [];
  const updater = createUpdater({ autoUpdater, app, log: (...args) => logs.push(args.join(' ')) });
  return { autoUpdater, app, updater, logs };
}

test('dev build reports dev without touching autoUpdater', async () => {
  const { autoUpdater, updater } = makeUpdater({ packaged: false });
  const state = await updater.check();
  assert.equal(state.phase, 'dev');
  assert.equal(state.current, '2.0.23');
  assert.deepEqual(autoUpdater.calls, [], '开发版不联网检查');
  assert.equal(autoUpdater.autoDownload, false, '下载必须由用户显式触发');
  assert.equal(autoUpdater.autoInstallOnAppQuit, true, '退出时已下载的更新仍应安装');
});

test('packaged update-available records latest and truncates notes', async () => {
  const { autoUpdater, updater } = makeUpdater();
  const checking = updater.check();
  assert.equal(updater.state().phase, 'checking');
  autoUpdater.emit('update-available', { version: '2.0.24', releaseNotes: 'x'.repeat(600) });
  await checking;
  const state = updater.state();
  assert.equal(state.phase, 'available');
  assert.equal(state.latest, '2.0.24');
  assert.equal(state.notes.length, 500, 'releaseNotes 最多保留 500 字');
  assert.deepEqual(autoUpdater.calls, ['check']);
});

test('release summaries use a complete compact line from plain text or formatted notes', () => {
  const { autoUpdater, updater } = makeUpdater();
  const summary = (releaseNotes) => {
    autoUpdater.emit('update-available', { version: '2.0.24', releaseNotes });
    return updater.state().summary;
  };
  assert.equal(summary('更新后可看摘要'), '更新后可看摘要');
  assert.equal(summary('## 更新说明\n- 这条更新说明太长了无法放入气泡\n- **修复通知**'), '修复通知');
  assert.equal(summary('<h2>更新</h2>\n<ul>\n<li><strong>更新</strong>&#21518;可看摘要</li>\n</ul>'), '更新后可看摘要');
  assert.equal(summary('1234567890123456'), '1234567890123456');
  assert.equal(summary('WWWWWWWWW'), '');
  assert.equal(summary('- 改善交接\n  还有较长的后续说明应保留完整'), '');
  assert.equal(summary('这条更新说明太长了无法放入气泡'), '');
  assert.equal(summary(''), '');
});

test('release summary is derived before settings notes are clipped', () => {
  const { autoUpdater, updater } = makeUpdater();
  const prefix = 'x'.repeat(494) + '\n\n- ';
  autoUpdater.emit('update-available', { version: '2.0.24', releaseNotes: prefix + '完整的内容太长无法在提醒气泡中显示' });
  assert.equal(updater.state().notes, prefix + '完整');
  assert.equal(updater.state().summary, '');
  autoUpdater.emit('update-available', {
    version: '2.0.24',
    releaseNotes: prefix + '完整的内容太长无法在提醒气泡中显示\n- 修复气泡',
  });
  assert.equal(updater.state().summary, '修复气泡');
});

test('download progress then completion drive downloading/downloaded', async () => {
  const { autoUpdater, updater } = makeUpdater();
  const checking = updater.check();
  autoUpdater.emit('update-available', { version: '2.0.24' });
  await checking;
  const downloading = updater.download();
  autoUpdater.emit('download-progress', { percent: 50.4 });
  await downloading;
  let state = updater.state();
  assert.equal(state.phase, 'downloading');
  assert.equal(state.percent, 50);
  autoUpdater.emit('update-downloaded', { version: '2.0.24' });
  state = updater.state();
  assert.equal(state.phase, 'downloaded');
  assert.equal(state.percent, 100);
  assert.deepEqual(autoUpdater.calls, ['check', 'download']);
});

test('install only runs after downloaded and silently installs (静默安装)', async () => {
  const { autoUpdater, updater } = makeUpdater();
  const checking = updater.check();
  autoUpdater.emit('update-available', { version: '2.0.24' });
  await checking;
  updater.install();
  assert.equal(autoUpdater.calls.filter((call) => Array.isArray(call)).length, 0, '仅 available 时不能安装');
  const downloading = updater.download();
  autoUpdater.emit('update-downloaded', { version: '2.0.24' });
  await downloading;
  updater.install();
  assert.deepEqual(autoUpdater.calls.find((call) => Array.isArray(call)), ['install', true, true], '静默安装：不弹 setup 向导，装完自动重启');
});

test('error event becomes a truncated error state and never throws', () => {
  const { autoUpdater, updater } = makeUpdater();
  assert.doesNotThrow(() => autoUpdater.emit('error', new Error('y'.repeat(400))));
  const state = updater.state();
  assert.equal(state.phase, 'error');
  assert.equal(state.error.length, 200, '错误文本最多保留 200 字');
  assert.deepEqual(autoUpdater.calls, []);
});

test('subscribe replays current state and can unsubscribe', () => {
  const { autoUpdater, updater } = makeUpdater();
  const seen = [];
  const off = updater.subscribe((state) => seen.push(state.phase));
  assert.deepEqual(seen, ['idle'], '订阅时立即回放当前状态');
  autoUpdater.emit('update-not-available');
  assert.deepEqual(seen, ['idle', 'not-available']);
  off();
  autoUpdater.emit('update-available', { version: '9.9.9' });
  assert.deepEqual(seen, ['idle', 'not-available'], '取消订阅后不再收到变化');
});

test('manual and scheduled checks share one in-flight request and can retry after error', async () => {
  const { autoUpdater, updater } = makeUpdater();
  let rejectCheck;
  autoUpdater.checkForUpdates = () => {
    autoUpdater.calls.push('check');
    return new Promise((resolve, reject) => { rejectCheck = reject; });
  };
  const first = updater.check();
  const second = updater.check();
  assert.equal(first, second);
  await Promise.resolve();
  assert.deepEqual(autoUpdater.calls, ['check']);
  rejectCheck(new Error('offline'));
  assert.equal((await first).error, 'offline');
  autoUpdater.checkForUpdates = async () => {
    autoUpdater.calls.push('check');
    autoUpdater.emit('update-not-available');
  };
  assert.equal((await updater.check()).phase, 'not-available');
  assert.deepEqual(autoUpdater.calls, ['check', 'check']);
});

test('checking does not discard download progress or a staged install', async () => {
  const { autoUpdater, updater } = makeUpdater();
  autoUpdater.checkForUpdates = async () => {
    autoUpdater.calls.push('check');
    autoUpdater.emit('update-available', { version: '2.0.24' });
  };
  await updater.check();
  await updater.download();
  autoUpdater.emit('download-progress', { percent: 42 });
  assert.deepEqual(await updater.check(), updater.state());
  assert.equal(updater.state().phase, 'downloading');
  assert.equal(updater.state().percent, 42);
  autoUpdater.emit('update-downloaded', { version: '2.0.24' });
  autoUpdater.emit('update-not-available');
  assert.equal((await updater.check()).phase, 'downloaded');
  assert.deepEqual(autoUpdater.calls, ['check', 'download']);
});

test('scheduled checks start after 15 seconds and recur every 30 minutes until stopped', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { app, autoUpdater, updater } = makeUpdater();
  const requests = [];
  const stop = scheduleUpdateChecks({ app, check: () => {
    const request = updater.check();
    requests.push(request);
    return request;
  } });
  t.mock.timers.tick(14_999);
  assert.equal(requests.length, 0);
  t.mock.timers.tick(1);
  assert.equal(requests.length, 1);
  await requests[0];
  t.mock.timers.tick(30 * 60_000 - 1);
  assert.equal(requests.length, 1);
  t.mock.timers.tick(1);
  assert.equal(requests.length, 2);
  await requests[1];
  stop();
  t.mock.timers.tick(60 * 60_000);
  assert.equal(requests.length, 2);
  assert.deepEqual(autoUpdater.calls, ['check', 'check']);
});

test('quitting before the first check and development builds schedule no update requests', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let attempts = 0;
  const check = async () => { attempts++; };
  const stop = scheduleUpdateChecks({ app: { isPackaged: true }, check });
  scheduleUpdateChecks({ app: { isPackaged: false }, check });
  stop();
  t.mock.timers.tick(5 * 60 * 60_000);
  assert.equal(attempts, 0);
});

function mainUpdateFixture(state) {
  const main = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const source = main.slice(main.indexOf('// ---------- 在线更新 ----------'), main.indexOf('function publicConfig()'));
  const autoUpdater = fakeAutoUpdater();
  const messages = [];
  const ctx = vm.createContext({
    createUpdater, state, require: () => ({ autoUpdater }),
    app: { isPackaged: true, getVersion: () => '2.0.28' },
    log: () => {}, sendSettings: (channel, update) => messages.push([channel, update]),
    quitting: false, handoffJob: null, charRailOverlay: { open: false },
    petBubbleState: { open: false }, pendingNotices: [], petReady: true,
    petWin: {
      isDestroyed: () => false, isVisible: () => true,
      webContents: {
        isLoadingMainFrame: () => false, isCrashed: () => false,
        send: (channel, payload) => messages.push([channel, payload]),
      },
    },
  });
  const updater = vm.runInContext(source + '\nupdaterController()', ctx);
  return {
    autoUpdater, ctx, updater,
    retry: () => vm.runInContext('showUpdateReminder()', ctx),
    bubbles: () => messages.filter(([channel]) => channel === 'cmd').map(([, payload]) => payload),
    lastSettingsState: () => messages.findLast(([channel]) => channel === 'update:state')?.[1],
  };
}

test('reminder waits for a visible, idle desktop and persists each dispatched version across restart', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toolperch-update-reminder-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json');
  const state = new JsonStore(file, defaultState);
  state.load();
  const first = mainUpdateFixture(state);
  const checkVersion = async (fixture, version, releaseNotes) => {
    fixture.autoUpdater.checkForUpdates = async () => fixture.autoUpdater.emit('update-available', { version, releaseNotes });
    await fixture.updater.check();
  };
  first.ctx.petWin.isVisible = () => false;
  await checkVersion(first, '2.0.29');
  assert.equal(first.lastSettingsState().latest, '2.0.29', '关于页仍收到检查结果');
  assert.equal(state.data.updateRemindedVersions, undefined);
  first.ctx.petWin.isVisible = () => true;
  first.ctx.handoffJob = { id: 1 };
  first.retry();
  first.ctx.handoffJob = null;
  first.ctx.petBubbleState = { open: true, mode: 'status' };
  first.retry();
  first.ctx.petBubbleState = { open: false };
  first.ctx.charRailOverlay.open = true;
  first.retry();
  assert.equal(first.bubbles().length, 0);
  assert.equal(state.data.updateRemindedVersions, undefined);
  first.ctx.charRailOverlay.open = false;
  first.retry();
  assert.deepEqual(Array.from(first.bubbles()[0].lines, (line) => line.t), ['发现新版本 2.0.29', '关于页更新']);
  await checkVersion(first, '2.0.29');
  assert.equal(first.bubbles().length, 1);

  const restartedState = new JsonStore(file, defaultState);
  restartedState.load();
  const restarted = mainUpdateFixture(restartedState);
  await checkVersion(restarted, '2.0.29');
  assert.equal(restarted.bubbles().length, 0);
  await checkVersion(restarted, '2.0.30', '<ul><li>更新后可看摘要</li></ul>');
  await checkVersion(restarted, '2.0.29');
  assert.equal(restarted.bubbles().length, 1);
  assert.equal(restarted.bubbles()[0].lines[1].t, '更新后可看摘要');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).updateRemindedVersions, ['2.0.29', '2.0.30']);
});

test('downloaded version bubbles once, survives restart, and re-arms for a new version', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toolperch-update-ready-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json');
  const state = new JsonStore(file, defaultState);
  state.load();
  const first = mainUpdateFixture(state);
  first.autoUpdater.emit('update-downloaded', { version: '2.0.29' });
  assert.equal(first.bubbles().length, 1);
  assert.deepEqual(Array.from(first.bubbles()[0].lines, (line) => line.t), ['新版本 2.0.29 已下载', '重启桌宠完成更新']);
  first.autoUpdater.emit('update-downloaded', { version: '2.0.29' });
  assert.equal(first.bubbles().length, 1, '同版本只弹一次');
  assert.equal(state.data.updateRemindedVersions, undefined, '已下载去重与发现新版本去重分离');

  const restartedState = new JsonStore(file, defaultState);
  restartedState.load();
  const restarted = mainUpdateFixture(restartedState);
  restarted.autoUpdater.emit('update-downloaded', { version: '2.0.29' });
  assert.equal(restarted.bubbles().length, 0, '重启后同版本仍不重复');
  restarted.autoUpdater.emit('update-downloaded', { version: '2.0.30' });
  assert.equal(restarted.bubbles().length, 1, '新版本可再弹');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).updateReadyNotified, ['2.0.29', '2.0.30']);
});

test('resume triggers one update check and never throws', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toolperch-update-resume-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const state = new JsonStore(path.join(dir, 'state.json'), defaultState);
  state.load();
  const fixture = mainUpdateFixture(state);
  let checks = 0;
  const runResume = () => vm.runInContext('checkUpdatesOnResume()', fixture.ctx);
  fixture.updater.check = () => { checks++; return Promise.resolve(fixture.updater.state()); };
  runResume();
  assert.equal(checks, 1, '恢复后补查一次');
  fixture.updater.check = () => { checks++; throw new Error('resume check boom'); };
  assert.doesNotThrow(runResume, 'check 抛错只记日志不向上抛');
  assert.equal(checks, 2);
  const main = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  assert.match(main, /powerMonitor\.on\('resume', checkUpdatesOnResume\)/, '主进程在 resume 时接入补查');
});

function pmFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toolperch-update-pm-'));
  const resources = path.join(dir, 'resources');
  const userData = path.join(dir, 'userData');
  const payload = path.join(resources, 'pm-cli');
  fs.mkdirSync(path.join(payload, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(payload, 'skill', 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(payload, 'src'), { recursive: true });
  fs.writeFileSync(path.join(payload, 'bin', 'team.mjs'), '#!/usr/bin/env node\nconsole.log("pm cli 0.4.0");\n');
  fs.writeFileSync(path.join(payload, 'bin', 'schlenk.mjs'), '#!/usr/bin/env node\nconsole.log("schlenk 0.4.0");\n');
  fs.writeFileSync(path.join(payload, 'skill', 'pm-rules.json'), '{}');
  fs.writeFileSync(path.join(payload, 'skill', 'scripts', 'team.mjs'), '// skill\n');
  fs.writeFileSync(path.join(payload, 'src', 'board.mjs'), '// board\n');
  fs.writeFileSync(path.join(payload, 'pm-cli.json'), JSON.stringify({
    schema: 1, appVersion: '2.0.41', source: 'schlenk', version: '0.4.0'
  }));
  return { dir, resources, userData, payload };
}

test('bundled PM CLI redeploys on version change and is kept when equal', (t) => {
  const { dir, resources, userData, payload } = pmFixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const first = installBundledPm({ resources, userData });
  assert.equal(first.version, '0.4.0', '首次部署返回内置版本');
  assert.equal(first.cli, path.join(userData, 'pm-cli', 'bin', 'schlenk.mjs'));
  const target = path.join(userData, 'pm-cli');
  const targetCli = path.join(target, 'bin', 'schlenk.mjs');

  // 同版本：已有目标（含用户改动）不重写。
  fs.writeFileSync(targetCli, 'keep this custom content');
  const same = installBundledPm({ resources, userData });
  assert.equal(same.version, '0.4.0');
  assert.equal(fs.readFileSync(targetCli, 'utf8'), 'keep this custom content', '同版本沿用已有目录');

  // 内置版本升级：覆盖重装到新版本。
  fs.writeFileSync(path.join(payload, 'pm-cli.json'), JSON.stringify({
    schema: 1, appVersion: '2.0.41', source: 'schlenk', version: '0.5.0'
  }));
  fs.writeFileSync(path.join(payload, 'bin', 'schlenk.mjs'), '#!/usr/bin/env node\nconsole.log("schlenk 0.5.0");\n');
  const upgraded = installBundledPm({ resources, userData });
  assert.equal(upgraded.version, '0.5.0', '版本变化后覆盖为内置版本');
  assert.equal(fs.readFileSync(targetCli, 'utf8'), '#!/usr/bin/env node\nconsole.log("schlenk 0.5.0");\n');
  assert.deepEqual(fs.readdirSync(userData).sort(), ['pm-cli'], '无 pm-cli.tmp-* 临时残留');
});

// 关于页源码级回归：版本信息始终可见、状态文案带当前/最新版本、手动安装包入口指向发布页。
test('about page shows current/latest versions and a manual release entry', () => {
  const repoRoot = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(repoRoot, 'src/renderer/settings.html'), 'utf8');
  const js = fs.readFileSync(path.join(repoRoot, 'src/renderer/settings.js'), 'utf8');
  assert.match(html, /id="update-versions"/, '版本信息行常显');
  assert.match(html, /当前版本 — · 最新版本 —/, '未拿到状态时显示占位');
  assert.match(js, /当前版本 ' \+ current \+ ' · 最新版本 ' \+ latest/, '拿到状态后填当前/最新版本');
  assert.match(js, /正在检查更新…（当前 /, 'checking 文案带当前版本');
  assert.match(js, /已是最新版本（/, 'not-available 文案带当前版本');
  assert.match(js, /发现新版本 ' \+ \(latest \|\| ''\) \+ \(current \? '（当前 '/, 'available 文案带最新与当前版本');
  assert.match(js, /正在下载 ' \+ \(latest \? latest \+ '… ' : ''\)/, 'downloading 文案带最新版本');
  assert.match(js, /已下载，重启即可安装/, 'downloaded 文案带最新版本');
  assert.match(html, /id="update-manual"/, '手动安装包入口存在');
  assert.match(html, /打开发布页（手动安装包）/, '入口文案');
  assert.match(js, /https:\/\/github\.com\/akane-503\/ai-pet\/releases\/latest/, '入口指向发布页');
});

// T-131：关于页打开即显示最近检查状态与时间——状态机新增 checkedAt（epoch ms）。
test('state starts with checkedAt 0 and subscribe replays it', () => {
  const { updater } = makeUpdater();
  assert.equal(updater.state().checkedAt, 0, '尚未检查时 checkedAt 为 0');
  const seen = [];
  updater.subscribe((state) => seen.push(state.checkedAt));
  assert.deepEqual(seen, [0], '订阅回放也要带上 checkedAt');
});

test('check() stamps a finite epoch ms checkedAt and advances it on the next check', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  // 模拟时钟默认从 epoch 0 起；先拨到真实时间量级，确保断言的是「正的时间戳」而非测试夹具。
  t.mock.timers.setTime(1_700_000_000_000);
  const { autoUpdater, updater } = makeUpdater();
  autoUpdater.checkForUpdates = async () => autoUpdater.emit('update-not-available');
  const first = await updater.check();
  assert.equal(first.phase, 'not-available');
  assert.ok(Number.isFinite(first.checkedAt) && first.checkedAt > 0, '检查完成后 checkedAt 是正有限时间戳');
  t.mock.timers.tick(60_000);
  const second = await updater.check();
  assert.ok(second.checkedAt > first.checkedAt, '再次检查后 checkedAt 更新');
});

test('failed check still stamps checkedAt', async () => {
  const { autoUpdater, updater } = makeUpdater();
  autoUpdater.checkForUpdates = () => Promise.reject(new Error('offline'));
  const state = await updater.check();
  assert.equal(state.phase, 'error');
  assert.ok(Number.isFinite(state.checkedAt) && state.checkedAt > 0, '失败检查也记录 checkedAt');
});
