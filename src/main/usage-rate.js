'use strict';

const fs = require('node:fs');
const path = require('node:path');

const HOUR = 3600000;
const CODEX_LOG_IDLE_MS = 15 * 60000;
const CODEX_LOG_TAIL_BYTES = 1024 * 1024;

function codexTurnActive(codexHome, now = Date.now()) {
  const sessionRoot = path.join(codexHome, 'sessions');
  const cutoff = now - CODEX_LOG_IDLE_MS;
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
        for (const file of datedDirs(dayDir, /^rollout-.+\.jsonl$/, Infinity)) {
          if (hasOpenCodexTurn(path.join(dayDir, file), cutoff)) return true;
        }
      }
    }
  }
  return false;
}

function hasOpenCodexTurn(file, cutoff) {
  let fd;
  try {
    const stat = fs.statSync(file);
    if (stat.mtimeMs < cutoff) return false;
    const tail = Buffer.alloc(Math.min(stat.size, CODEX_LOG_TAIL_BYTES));
    const start = stat.size - tail.length;
    fd = fs.openSync(file, 'r');
    const bytes = fs.readSync(fd, tail, 0, tail.length, start);
    const lines = tail.toString('utf8', 0, bytes).split('\n');
    for (let i = lines.length - 1; i >= (start ? 1 : 0); i--) {
      const line = lines[i];
      if (!/(?:"task_started"|"task_complete"|"turn_aborted")/.test(line)) continue;
      let event;
      try { event = JSON.parse(line); } catch (_) { continue; }
      if (event.type !== 'event_msg') continue;
      const kind = event.payload?.type;
      if (kind === 'task_started') return true;
      if (kind === 'task_complete' || kind === 'turn_aborted') return false;
    }
  } catch (_) {
    // Rollout files can move or rotate while Codex is running.
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  return false;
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

function metrics(s) {
  const money = Number.isFinite(s.usedTotal) ? ['used', s.usedTotal, s.currency || 'USD']
    : Number.isFinite(s.balance) ? ['balance', -s.balance, s.currency] : null;
  if (money) {
    const [key, value, currency] = money;
    return [{ key, value, currency, kind: 'money', granted: s.granted }];
  }
  const windows = (s.windows || []).filter((w) => !w.expired && w.key !== 'context' && w.key !== 'work' && Number.isFinite(w.usedPercent));
  const ordered = [...windows.filter((w) => w.key === 'primary'), ...windows.filter((w) => w.key !== 'primary')];
  return ordered.map((w) => ({ key: w.key, value: w.usedPercent, kind: 'window', label: w.label, resetsAt: w.resetsAt, windowMinutes: w.windowMinutes, total: w.total }));
}

function createUsageRateTracker() {
  const history = new Map();

  function sample(provider, snapshot, intervalSec, now = Date.now()) {
    if (!snapshot.ok || snapshot.stale) {
      history.delete(provider.id);
      return;
    }
    const at = snapshot.at || now;
    const identity = JSON.stringify(provider);
    const previous = history.get(provider.id);
    const comparable = previous?.identity === identity && previous.source === snapshot.source
      && previous.relay === snapshot.relay;
    const cutoff = now - observationMs(intervalSec);
    const series = metrics(snapshot).map((metric) => {
      const prior = comparable && previous.series.find((item) => item.key === metric.key);
      const current = { ...metric, at, intervals: [] };
      if (!prior || prior.kind !== metric.kind || prior.currency !== metric.currency
        || prior.label !== metric.label || prior.total !== metric.total
        || !sameWindow(prior, current) || prior.windowMinutes !== metric.windowMinutes
        || (metric.key === 'balance' && metric.granted > (prior.granted ?? 0))
        || prior.at < cutoff || metric.value < prior.value) return current;
      if (at === prior.at && metric.value === prior.value) return prior;
      if (at <= prior.at) return current;
      current.intervals = prior.intervals.filter((interval) => interval.end > cutoff);
      current.intervals.push({ start: prior.at, end: at, delta: metric.value - prior.value });
      return current;
    });
    history.set(provider.id, { identity, source: snapshot.source, relay: snapshot.relay, series });
  }

  function rates(providers, intervalSec, now = Date.now()) {
    const activeIds = new Set(providers.map((provider) => provider.id));
    for (const id of history.keys()) if (!activeIds.has(id)) history.delete(id);
    const duration = observationMs(intervalSec);
    const out = {};
    for (const provider of providers) {
      const entry = history.get(provider.id);
      if (!entry || entry.identity !== JSON.stringify(provider)) continue;
      for (const metric of entry.series) {
        if (metric.resetsAt && metric.resetsAt * 1000 <= now) continue;
        const intervals = metric.intervals.filter((interval) => interval.end > now - duration);
        const amount = intervals.reduce((sum, interval) => sum + interval.delta, 0);
        if (!(amount > 0)) continue;
        const elapsedMs = intervals.at(-1).end - intervals[0].start;
        const lastConsumptionAt = intervals.findLast((interval) => interval.delta > 0).end;
        const expiresAt = Math.min(lastConsumptionAt + duration, metric.resetsAt ? metric.resetsAt * 1000 : Infinity);
        out[provider.id] = {
          kind: metric.kind, currency: metric.currency, label: metric.label,
          perHour: amount * HOUR / elapsedMs, elapsedMs, lastConsumptionAt, expiresAt,
        };
        break;
      }
    }
    return out;
  }

  return { sample, rates };
}

module.exports = { codexTurnActive, createUsageRateTracker };
