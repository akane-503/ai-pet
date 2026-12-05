'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createUpdater } = require('../src/main/updater');
const { installBundledPm } = require('../src/main/components');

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

test('install only runs after downloaded and asks for restart', async () => {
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
  assert.deepEqual(autoUpdater.calls.find((call) => Array.isArray(call)), ['install', false, true]);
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

function pmFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toolperch-update-pm-'));
  const resources = path.join(dir, 'resources');
  const userData = path.join(dir, 'userData');
  const payload = path.join(resources, 'pm-cli');
  fs.mkdirSync(path.join(payload, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(payload, 'bin', 'team.mjs'), '#!/usr/bin/env node\nconsole.log("pm cli 0.4.0");\n');
  fs.writeFileSync(path.join(payload, 'pm-cli.json'), JSON.stringify({ schema: 1, version: '0.4.0' }));
  return { dir, resources, userData, payload };
}

test('bundled PM CLI redeploys on version change and is kept when equal', (t) => {
  const { dir, resources, userData, payload } = pmFixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const first = installBundledPm({ resources, userData });
  assert.equal(first.version, '0.4.0', '首次部署返回内置版本');
  const target = path.join(userData, 'pm-cli');
  const targetCli = path.join(target, 'bin', 'team.mjs');

  // 同版本：已有目标（含用户改动）不重写。
  fs.writeFileSync(targetCli, 'keep this custom content');
  const same = installBundledPm({ resources, userData });
  assert.equal(same.version, '0.4.0');
  assert.equal(fs.readFileSync(targetCli, 'utf8'), 'keep this custom content', '同版本沿用已有目录');

  // 内置版本升级：覆盖重装到新版本。
  fs.writeFileSync(path.join(payload, 'pm-cli.json'), JSON.stringify({ schema: 1, version: '0.5.0' }));
  fs.writeFileSync(path.join(payload, 'bin', 'team.mjs'), '#!/usr/bin/env node\nconsole.log("pm cli 0.5.0");\n');
  const upgraded = installBundledPm({ resources, userData });
  assert.equal(upgraded.version, '0.5.0', '版本变化后覆盖为内置版本');
  assert.equal(fs.readFileSync(targetCli, 'utf8'), '#!/usr/bin/env node\nconsole.log("pm cli 0.5.0");\n');
  assert.deepEqual(fs.readdirSync(userData).sort(), ['pm-cli'], '无 pm-cli.tmp-* 临时残留');
});
