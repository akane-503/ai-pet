'use strict';

const fs = require('node:fs');
const { quotaWindows, walletIdentity } = require('../shared/usage');
const { quotaSourceIdentity } = require('./quota-route');
const path = require('node:path');

const HOUR = 3600000;
// 至少观察满一分钟才发布速度：手动连点刷新或时钟毛刺造成的 1 秒样本不是有效样本。
const MIN_RATE_ELAPSED_MS = 60000;
const CODEX_LOG_IDLE_MS = 15 * 60000;
const CODEX_LOG_TAIL_BYTES = 1024 * 1024;

function* codexRollouts(codexHome) {
  const sessionRoot = path.join(codexHome, 'sessions');
  const datedDirs = (dir, pattern, count) => {
    try { return fs.readdirSync(dir).filter((name) => pattern.test(name)).sort().slice(-count); }
    catch (_) { return []; }
  };
  for (const year of datedDirs(sessionRoot, /^\d{4}$/, 2)) {
    const yearDir = path.join(sessionRoot, year);
    for (const month of datedDirs(yearDir, /^\d{2}$/, 2)) {
      const monthDir = path.join(yearDir, month);
      for (const day of datedDirs(monthDir, /^\d{2}$/, 2)) {
        const dayDir = path.join(monthDir, day);
        for (const file of datedDirs(dayDir, /^rollout-.+\.jsonl$/, Infinity)) yield path.join(dayDir, file);
      }
    }
  }
}

const activityCache = new Map();

function codexActivity(file, stat) {
  const cached = activityCache.get(file);
  if (cached && cached.size === stat.size && cached.mtime === stat.mtimeMs) return cached;
  const extending = cached && stat.size > cached.size && stat.size - cached.offset <= CODEX_LOG_TAIL_BYTES;
  let start = extending ? cached.offset : Math.max(0, stat.size - CODEX_LOG_TAIL_BYTES);
  let bytes = readCodexBytes(file, start, stat.size - start);
  // A long-running tool can put the lifecycle event outside the last megabyte.
  // Read further only when establishing a baseline. Subsequent polls read complete appended lines.
  if (!extending && start && !/"(?:task_started|task_complete|turn_aborted)"/.test(bytes.toString())) {
    const earlier = Math.max(0, stat.size - 8 * CODEX_LOG_TAIL_BYTES);
    bytes = Buffer.concat([readCodexBytes(file, earlier, start - earlier), bytes]);
    start = earlier;
  }
  let cwd = extending ? cached.cwd : '';
  if (!extending && start) {
    const head = readCodexLog(file, 0, Math.min(stat.size, 65536)).split('\n', 1)[0];
    try { const row = JSON.parse(head); if (row.type === 'session_meta') cwd = row.payload?.cwd || ''; } catch {}
  }
  let running = extending ? cached.running : false;
  let at = extending ? cached.at : 0;
  const end = bytes.lastIndexOf(10) + 1;
  const offset = start + end;
  const lines = bytes.toString('utf8', 0, end).split('\n');
  if (!extending && start) lines.shift();
  for (const line of lines) {
    if (!/"(?:session_meta|turn_context|event_msg|response_item)"/.test(line)) continue;
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    const payload = event.payload || {};
    if (event.type === 'session_meta' || event.type === 'turn_context') {
      if (typeof payload.cwd === 'string') cwd = payload.cwd;
      continue;
    }
    if (event.type === 'event_msg') {
      if (payload.type === 'task_started') { running = true; at = 0; }
      if (payload.type === 'task_complete' || payload.type === 'turn_aborted') running = false;
      if (!/^(?:task_started|agent_message|agent_reasoning|token_count|exec_command_begin|exec_command_end|patch_apply_begin|patch_apply_end)$/.test(payload.type)) continue;
    } else if (event.type !== 'response_item' || !/^(?:function_call|function_call_output|custom_tool_call|custom_tool_call_output|reasoning|message)$/.test(payload.type)) continue;
    if (running) {
      const time = Date.parse(event.timestamp);
      // Early rollout formats omitted timestamps. Touching the file cannot extend its creation time.
      const fallback = stat.birthtimeMs;
      at = Math.max(at, Number.isFinite(time) ? time : fallback);
    }
  }
  const result = { running, cwd, at, size: stat.size, offset, mtime: stat.mtimeMs };
  activityCache.delete(file);
  activityCache.set(file, result);
  if (activityCache.size > 128) activityCache.delete(activityCache.keys().next().value);
  return result;
}

function codexTurnActive(codexHome, now = Date.now(), projectRoot = '') {
  for (const file of codexRollouts(codexHome)) {
    try {
      const stat = fs.statSync(file);
      if (stat.mtimeMs < now - CODEX_LOG_IDLE_MS) continue;
      const turn = codexActivity(file, stat);
      if (!turn.running || turn.at < now - CODEX_LOG_IDLE_MS || turn.at > now + 5000) continue;
      if (projectRoot) {
        if (!turn.cwd || !path.isAbsolute(turn.cwd)) continue;
        const relative = path.relative(projectRoot, turn.cwd);
        if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) continue;
      }
      return true;
    } catch (_) { /* Rollout files can move while Codex is running. */ }
  }
  return false;
}

function readCodexLog(file, start, size) { return readCodexBytes(file, start, size).toString('utf8'); }

function readCodexBytes(file, start, size) {
  const fd = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(size);
    const bytes = fs.readSync(fd, buffer, 0, buffer.length, start);
    return buffer.subarray(0, bytes);
  } finally { fs.closeSync(fd); }
}

function* codexTurnEvents(file, stat) {
  const size = Math.min(stat.size, CODEX_LOG_TAIL_BYTES);
  const start = stat.size - size;
  const lines = readCodexLog(file, start, size).split('\n');
  for (let i = lines.length - 1; i >= (start ? 1 : 0); i--) {
    const line = lines[i];
    if (!/(?:"task_started"|"task_complete"|"turn_aborted")/.test(line)) continue;
    let event;
    try { event = JSON.parse(line); } catch (_) { continue; }
    if (event.type === 'event_msg' && ['task_started', 'task_complete', 'turn_aborted'].includes(event.payload?.type)) yield event;
  }
}

const CODEX_COMPLETE_MS = 6000;
const DESKTOP_SIGNALS = new Set(['composer', 'edit_user_message', 'plan_implementation']);
function readCodexDesktop(file, stat) {
  const head = readCodexLog(file, 0, Math.min(stat.size, 256 * 1024));
  const first = head.slice(0, head.indexOf('\n'));
  const row = JSON.parse(first);
  const meta = row.type === 'session_meta' && row.payload;
  return meta?.source === 'vscode' && meta.thread_source === 'user' && !meta.parent_thread_id
    && /^(?:Codex Desktop|codex_work_desktop)$/i.test(meta.originator || '');
}

function latestCodexDesktopTurn(file, stat) {
  const events = codexTurnEvents(file, stat);
  const latest = events.next().value;
  if (!latest) return null;
  const payload = latest.payload;
  const turnId = payload.turn_id;
  const at = Date.parse(latest.timestamp);
  if (!turnId || !Number.isFinite(at)) return null;
  const type = payload.type;
  const interactive = type === 'task_started' && payload.root_turn_id === turnId
    && DESKTOP_SIGNALS.has(payload.turn_attribution?.turn_trigger);
  let completed = type === 'task_complete' && payload.root_turn_id === turnId && payload.error == null;
  if (completed) {
    // If an abort and a subsequent finalization were appended in one tick, do not celebrate it.
    for (const earlier of events) {
      if (earlier.payload.turn_id !== turnId) continue;
      if (earlier.payload.type === 'turn_aborted') completed = false;
      if (earlier.payload.type !== 'task_complete') break;
    }
  }
  return { file, turnId, at, type, interactive, completed };
}

function createCodexCompletionTracker() {
  let cache = new Map();
  let previous = null;
  return function observe({ home, focus, now = Date.now() }) {
    if (!focus || !previous || previous.home !== home || previous.focus !== focus || now - previous.at > 3000) {
      cache = new Map();
      previous = focus ? { home, focus, at: now, turn: null, expiresAt: 0 } : null;
      return 0;
    }
    const files = [];
    for (const file of codexRollouts(home)) {
      try {
        const stat = fs.statSync(file);
        if (stat.mtimeMs >= now - CODEX_LOG_IDLE_MS) files.push({ file, stat });
      } catch (_) { /* Rollout files can move while Codex is running. */ }
      if (files.length > 32) { previous = { home, focus, at: now, turn: null, expiresAt: 0 }; return 0; }
    }

    const turns = [];
    const nextCache = new Map();
    for (const { file, stat } of files) {
      try {
        const prior = cache.get(file);
        const cached = prior?.ino === stat.ino && prior.birthtime === stat.birthtimeMs ? prior : null;
        const desktop = cached?.desktop ?? readCodexDesktop(file, stat);
        const unchanged = cached?.mtime === stat.mtimeMs && cached.size === stat.size;
        const latest = desktop ? (unchanged ? cached.latest : latestCodexDesktopTurn(file, stat)) : null;
        nextCache.set(file, { desktop, latest, ino: stat.ino, birthtime: stat.birthtimeMs, mtime: stat.mtimeMs, size: stat.size });
        if (latest && latest.at <= now && latest.at >= now - CODEX_LOG_IDLE_MS) turns.push(latest);
      } catch (_) { /* Incomplete or older metadata is not a verifiable desktop session. */ }
    }
    cache = nextCache;

    const working = turns.filter((turn) => turn.type === 'task_started');
    const [started] = working;
    const tracked = previous.turn;
    const latest = tracked && turns.find((turn) => turn.file === tracked.file && turn.turnId === tracked.turnId);
    const competing = tracked && turns.some((turn) => turn.file !== tracked.file && turn.at >= tracked.at);
    let turn = null;
    let expiresAt = working.length ? 0 : previous.expiresAt;
    if (latest && !competing && !working.length && latest.completed && latest.at >= previous.at && latest.at + CODEX_COMPLETE_MS > now) {
      expiresAt = latest.at + CODEX_COMPLETE_MS;
    }
    if (working.length === 1 && started.interactive && (started === latest || started.at >= previous.at)) turn = started;
    previous = { home, focus, at: now, turn, expiresAt };
    return expiresAt > now ? expiresAt : 0;
  };
}

function observationMs(intervalSec) {
  return Math.max(15 * 60000, 3 * Math.max(60, Number(intervalSec) || 300) * 1000);
}

function sameWindow(prior, current) {
  if (prior.resetsAt === current.resetsAt) return true;
  // Codex can derive resetsAt from a relative countdown, which can vary by a few seconds.
  return prior.resetsAt && current.resetsAt && current.at < prior.resetsAt * 1000
    && Math.abs(prior.resetsAt - current.resetsAt) <= 5;
}

function metrics(provider, s) {
  const money = Number.isFinite(s.usedTotal) ? ['used', s.usedTotal, s.currency || 'USD']
    : Number.isFinite(s.balance) ? ['balance', -s.balance, s.currency] : null;
  if (money) {
    const [key, value, currency] = money;
    return [{ key, value, currency, kind: 'money', granted: s.granted }];
  }
  const windows = quotaWindows(provider, s).filter(w => !w.expired && Number.isFinite(w.usedPercent));
  const ordered = [...windows.filter((w) => w.key === 'primary'), ...windows.filter((w) => w.key !== 'primary')];
  return ordered.map((w) => ({ key: w.key, value: w.usedPercent, kind: 'window', label: w.label, resetsAt: w.resetsAt, windowMinutes: w.windowMinutes, total: w.total }));
}

function createUsageRateTracker() {
  const history = new Map();
  const bindings = new Map();

  function sample(provider, snapshot, intervalSec, now = Date.now()) {
    if (!snapshot || !snapshot.ok || snapshot.stale) {
      bindings.delete(provider.id);
      history.delete(provider.id);
      return;
    }
    const at = Number.isFinite(snapshot.at) ? snapshot.at : now;
    const wallet = walletIdentity(provider, snapshot);
    const key = wallet || provider.id;
    const identity = quotaSourceIdentity(provider);
    bindings.set(provider.id, { key, identity });
    const previous = history.get(key);
    const comparable = previous && (wallet || (previous.identity === identity && previous.source === snapshot.source
      && previous.relay === snapshot.relay));
    const cutoff = now - observationMs(intervalSec);
    const series = metrics(provider, snapshot).map((metric) => {
      const prior = comparable && previous.series.find((item) => item.key === metric.key);
      const current = { ...metric, at, intervals: [] };
      if (!prior || prior.kind !== metric.kind || prior.currency !== metric.currency
        || prior.label !== metric.label || prior.total !== metric.total
        || !sameWindow(prior, current) || prior.windowMinutes !== metric.windowMinutes
        || (metric.key === 'balance' && metric.granted > (prior.granted ?? 0))
        || prior.at < cutoff || metric.value < prior.value) return current;
      // 本地日志/缓存源可能重复返回同一个时间戳：保留已验证的历史区间。
      // 若把时间戳相同但数值不同的样本当成新基线，速度会周期性闪没。
      if (at <= prior.at) return prior;
      current.intervals = prior.intervals.filter((interval) => interval.end > cutoff);
      current.intervals.push({ start: prior.at, end: at, delta: metric.value - prior.value });
      return current;
    });
    history.set(key, { identity, source: snapshot.source, relay: snapshot.relay, series });
  }

  function rates(providers, intervalSec, now = Date.now()) {
    const activeIds = new Set(providers.map((provider) => provider.id));
    for (const id of bindings.keys()) if (!activeIds.has(id)) bindings.delete(id);
    const activeKeys = new Set([...bindings.values()].map(b => b.key));
    for (const key of history.keys()) if (!activeKeys.has(key)) history.delete(key);
    const duration = observationMs(intervalSec);
    const out = {};
    for (const provider of providers) {
      const binding = bindings.get(provider.id);
      if (!binding || binding.identity !== quotaSourceIdentity(provider)) continue;
      const entry = history.get(binding.key);
      if (!entry) continue;
      for (const metric of entry.series) {
        if (metric.resetsAt && metric.resetsAt * 1000 <= now) continue;
        const intervals = metric.intervals.filter((interval) => interval.end > now - duration);
        const amount = intervals.reduce((sum, interval) => sum + interval.delta, 0);
        if (!(amount > 0)) continue;
        const elapsedMs = intervals.at(-1).end - intervals[0].start;
        if (!(elapsedMs >= MIN_RATE_ELAPSED_MS)) continue;
        const perHour = amount * HOUR / elapsedMs;
        if (!(perHour > 0) || !Number.isFinite(perHour)) continue;
        const lastConsumptionAt = intervals.findLast((interval) => interval.delta > 0).end;
        const expiresAt = Math.min(lastConsumptionAt + duration, metric.resetsAt ? metric.resetsAt * 1000 : Infinity);
        out[provider.id] = {
          kind: metric.kind, currency: metric.currency, label: metric.label, metricKey: metric.key,
          perHour, elapsedMs, windowMs: duration, lastConsumptionAt, expiresAt,
        };
        break;
      }
    }
    return out;
  }

  function share(provider, wallet) {
    bindings.set(provider.id, { key: wallet, identity: quotaSourceIdentity(provider) });
  }
  return { sample, share, rates };
}

module.exports = { codexTurnActive, createCodexCompletionTracker, createUsageRateTracker };
