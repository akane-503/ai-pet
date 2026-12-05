'use strict';

// 在线更新状态机：把 electron-updater 的事件收敛成一份可序列化的状态，
// 供主进程 IPC / 桌宠提示 / 设置页「关于」共用。autoUpdater 由调用方注入（测试用假 EventEmitter），
// 本模块不 require electron-updater，也不启动轮询或定时器。
const NOTES_MAX = 500;
const ERROR_MAX = 200;

function truncate(value, max) {
  const text = value == null ? '' : String(value);
  return text.length > max ? text.slice(0, max) : text;
}

function errorText(error) {
  return truncate(error && error.message ? error.message : error, ERROR_MAX);
}

function createUpdater({ autoUpdater, app, log = () => {} }) {
  if (!autoUpdater || typeof autoUpdater.on !== 'function') {
    throw new Error('autoUpdater with an EventEmitter API is required');
  }
  const currentVersion = () => {
    try { return String(app.getVersion() || ''); } catch (_) { return ''; }
  };
  let status = {
    phase: 'idle',
    current: currentVersion(),
    latest: '',
    percent: 0,
    error: '',
    notes: '',
  };
  const subscribers = new Set();
  const snapshot = () => ({ ...status });

  function publish(patch) {
    status = { ...status, ...patch };
    const view = snapshot();
    for (const fn of [...subscribers]) {
      try { fn(view); } catch (error) { log('updater', 'subscriber failed', errorText(error)); }
    }
    return view;
  }

  // electron-updater 的日志接口是 { info/debug/warn/error }，统一转到应用日志。
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.logger = {
    info: (...args) => log('updater', ...args),
    debug: (...args) => log('updater', ...args),
    warn: (...args) => log('updater', ...args),
    error: (...args) => log('updater', ...args),
  };

  autoUpdater.on('update-available', (info) => {
    publish({
      phase: 'available',
      latest: info && info.version ? String(info.version) : '',
      notes: truncate(info && info.releaseNotes, NOTES_MAX),
      percent: 0,
      error: '',
    });
  });
  autoUpdater.on('update-not-available', () => {
    publish({ phase: 'not-available', percent: 0, error: '' });
  });
  autoUpdater.on('error', (error) => {
    // 更新失败只落到状态里，绝不向调用方抛：设置页只改状态文本，应用继续运行。
    publish({ phase: 'error', error: errorText(error) });
  });
  autoUpdater.on('download-progress', (progress) => {
    publish({ phase: 'downloading', percent: Math.round(Number(progress && progress.percent) || 0), error: '' });
  });
  autoUpdater.on('update-downloaded', (info) => {
    publish({
      phase: 'downloaded',
      latest: info && info.version ? String(info.version) : status.latest,
      percent: 100,
      error: '',
    });
  });

  // 非打包环境（开发版）不联网：直接给出 dev 状态，调用方据此显示「开发版不检查更新」。
  async function check() {
    if (!app.isPackaged) return publish({ phase: 'dev', percent: 0, error: '', notes: '' });
    publish({ phase: 'checking', percent: 0, error: '', notes: '' });
    try {
      await autoUpdater.checkForUpdates();
    } catch (error) {
      publish({ phase: 'error', error: errorText(error) });
    }
    return snapshot();
  }

  async function download() {
    if (status.phase !== 'available') return snapshot();
    publish({ phase: 'downloading', percent: 0, error: '' });
    try {
      await autoUpdater.downloadUpdate();
    } catch (error) {
      publish({ phase: 'error', error: errorText(error) });
    }
    return snapshot();
  }

  function install() {
    if (status.phase !== 'downloaded') return snapshot();
    try {
      // 静默安装（isSilent=false 交给 NSIS 自己的界面策略，第二个参数要求装完自动重启）。
      autoUpdater.quitAndInstall(false, true);
    } catch (error) {
      publish({ phase: 'error', error: errorText(error) });
    }
    return snapshot();
  }

  // 订阅状态变化：先立即回放当前状态，返回取消函数。
  function subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    subscribers.add(fn);
    try { fn(snapshot()); } catch (error) { log('updater', 'subscriber failed', errorText(error)); }
    return () => { subscribers.delete(fn); };
  }

  return { state: snapshot, check, download, install, subscribe };
}

module.exports = { createUpdater };
