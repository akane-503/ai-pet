'use strict';

// 在线更新状态机：把 electron-updater 的事件收敛成一份可序列化的状态，
// 供主进程 IPC / 桌宠提示 / 设置页「关于」共用。autoUpdater 由调用方注入（测试用假 EventEmitter），
// 本模块不 require electron-updater；主进程就绪后才启动打包版的定时检查。
const NOTES_MAX = 500;
const ERROR_MAX = 200;
const SUMMARY_WIDTH = 16;
const STARTUP_CHECK_DELAY_MS = 15_000;
const UPDATE_CHECK_INTERVAL_MS = 30 * 60_000;

function truncate(value, max) {
  const text = value == null ? '' : String(value);
  return text.length > max ? text.slice(0, max) : text;
}

function errorText(error) {
  return truncate(error && error.message ? error.message : error, ERROR_MAX);
}

function releaseSummary(releaseNotes, version) {
  const notes = Array.isArray(releaseNotes)
    ? releaseNotes.find((entry) => entry?.version === version)?.note
    : releaseNotes;
  if (typeof notes !== 'string') return '';
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  const lines = notes.replace(/\r\n?/g, '\n')
    .replace(/^\s*```[^\n]*\n[\s\S]*?^\s*```[^\n]*$/gm, '')
    .replace(/<(pre|script|style|h[1-6])\b[^>]*>[\s\S]*?<\/\1>/gi, '\n')
    .replace(/<(p|li)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, tag, body) =>
      '\n' + (tag.toLowerCase() === 'li' ? '- ' : '') + body.replace(/\s+/g, ' ') + '\n')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .split('\n');
  const bullets = [], paragraphs = [];
  const marker = /^[\t ]*(?:[-+*•]|\d+[.)])\s+/;
  let bullet = -1;
  for (const raw of lines) {
    const line = raw.trim();
    const isProse = line && !/^(?:#{1,6}\s|>|[-=]{3,}$)/.test(line);
    if (marker.test(raw)) {
      bullet = bullets.push(raw.replace(marker, '').trim()) - 1;
    } else if (isProse && bullet >= 0) {
      bullets[bullet] += ' ' + line;
    } else {
      bullet = -1;
      if (isProse) paragraphs.push(line);
    }
  }
  // 发布说明的首条要点宜简洁，气泡只能显示一条完整的短说明。
  for (const item of bullets.length ? bullets : paragraphs) {
    const text = item.replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/(\*\*|__|\*|_|`)([^\r\n]+?)\1/g, '$2')
      .replace(/&(amp|lt|gt|quot|apos|nbsp|#(?:x[\da-f]{1,6}|\d{1,7}));/gi, (entity, code) => {
        if (!code.startsWith('#')) return entities[code.toLowerCase()];
        const point = /^#x/i.test(code) ? parseInt(code.slice(2), 16) : Number(code.slice(1));
        return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : entity;
      })
      .replace(/\s+/g, ' ').trim();
    const width = [...text].reduce((sum, char) => sum + (/^[\x00-\x7f]$/.test(char) && !/[MW]/.test(char) ? 1 : 2), 0);
    if (width <= SUMMARY_WIDTH && /[\p{L}\p{N}]/u.test(text)) return text;
  }
  return '';
}

function scheduleUpdateChecks({ app, check, log = () => {} }) {
  if (!app.isPackaged) return () => {};
  let timer = setTimeout(function runCheck() {
    timer = setTimeout(runCheck, UPDATE_CHECK_INTERVAL_MS);
    check().catch((error) => log('updater', 'scheduled check failed', errorText(error)));
  }, STARTUP_CHECK_DELAY_MS);
  return () => clearTimeout(timer);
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
    summary: '',
    checkedAt: 0, // 最近一次检查完成时间（epoch ms；0 = 尚未检查）
  };
  let checkInFlight = null;
  const subscribers = new Set();
  const snapshot = () => ({ ...status });
  const hasDownload = () => status.phase === 'downloading' || status.phase === 'downloaded';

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
    if (hasDownload()) return;
    const latest = info?.version ? String(info.version) : '';
    publish({
      phase: 'available',
      latest,
      notes: truncate(info?.releaseNotes, NOTES_MAX),
      summary: releaseSummary(info?.releaseNotes, latest),
      percent: 0,
      error: '',
    });
  });
  autoUpdater.on('update-not-available', () => {
    if (hasDownload()) return;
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
  function check() {
    if (hasDownload()) return Promise.resolve(snapshot());
    if (checkInFlight) return checkInFlight;
    if (!app.isPackaged) return Promise.resolve(publish({ phase: 'dev', percent: 0, error: '', notes: '' }));
    checkInFlight = Promise.resolve()
      .then(() => autoUpdater.checkForUpdates())
      .catch((error) => {
        if (status.phase === 'checking') publish({ phase: 'error', error: errorText(error) });
      })
      // 无论成功 / 无更新 / 有更新 / 失败，检查一结束就记录完成时间。
      .then(() => publish({ checkedAt: Date.now() }))
      .then(snapshot)
      .finally(() => { checkInFlight = null; });
    publish({ phase: 'checking', percent: 0, error: '', notes: '' });
    return checkInFlight;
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
      // 静默安装（与安装包 setup 的静默安装一致）：不弹 NSIS 向导，装完自动重启进新版。
      autoUpdater.quitAndInstall(true, true);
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

module.exports = { createUpdater, scheduleUpdateChecks };
