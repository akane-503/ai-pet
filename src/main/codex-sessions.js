'use strict';

/*
 * Codex GPT Desktop 会话（只读）。
 *
 * 从 ~/.codex/sessions 的 rollout-*.jsonl 采集「当前项目里仍在执行」的子 Agent 线程，
 * 供值守条挂到 host=codex 的工单芯片，并带上可点击打开的 sessionId。
 *
 * 边界：
 *   - 只认 Codex Desktop / codex_work_desktop 源；不采集 CLI 或其它工具。
 *   - 只收 thread_source=subagent（含子会话）；父用户线程仍由 runningHosts 负责出头像。
 *   - 必须有执行证据（task_started 未结束，且落在项目目录内）；闲置不挂芯片。
 *   - 不写 .team/**，不推断其它宿主的工单。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const IDLE_MS = 15 * 60 * 1000;
const TAIL_BYTES = 1024 * 1024;
const PEEK_BYTES = 64 * 1024;
const META_READ_MAX = 1024 * 1024;
const MAX_SESSIONS = 6;
const DESKTOP_ORIGIN = /^(?:Codex Desktop|codex_work_desktop)$/i;
const ACTIVITY_TYPES = /^(?:task_started|agent_message|agent_reasoning|token_count|exec_command_begin|exec_command_end|patch_apply_begin|patch_apply_end)$/;

/** size+mtime 缓存：未变文件不重复读盘；Windows 可能冻住 LastWriteTimeUtc，仍以事件时间为准。 */
const turnCache = new Map();

function oneLine(value, max) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : text;
}

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function* rolloutFiles(codexHome) {
  const sessionRoot = path.join(codexHome || path.join(os.homedir(), '.codex'), 'sessions');
  const dated = (dir, pattern, count) => {
    try {
      return fs.readdirSync(dir).filter((name) => pattern.test(name)).sort().slice(-count);
    } catch (_) {
      return [];
    }
  };
  for (const year of dated(sessionRoot, /^\d{4}$/, 2)) {
    const yearDir = path.join(sessionRoot, year);
    for (const month of dated(yearDir, /^\d{2}$/, 2)) {
      const monthDir = path.join(yearDir, month);
      for (const day of dated(monthDir, /^\d{2}$/, 2)) {
        const dayDir = path.join(monthDir, day);
        for (const name of dated(dayDir, /^rollout-.+\.jsonl$/, Infinity)) {
          yield path.join(dayDir, name);
        }
      }
    }
  }
}

/** 读 jsonl 首条完整记录；session_meta 常超过 16KB，不能截断后再 JSON.parse。 */
function readFirstRecord(file, maxBytes = META_READ_MAX) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const stat = fs.fstatSync(fd);
    const size = Math.min(stat.size, maxBytes);
    if (size <= 0) return null;
    const buffer = Buffer.alloc(size);
    const read = fs.readSync(fd, buffer, 0, size, 0);
    const text = buffer.toString('utf8', 0, read);
    const nl = text.indexOf('\n');
    const line = nl >= 0 ? text.slice(0, nl) : text;
    if (!line.trim()) return null;
    if (nl < 0 && stat.size > size) return null; // 首行被截断，宁可不认
    return JSON.parse(line);
  } catch (_) {
    return null;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch (_) { /* 只读句柄 */ }
    }
  }
}

function spawnInfo(payload) {
  const source = payload && payload.source;
  if (!source || typeof source !== 'object') return null;
  const sub = asObject(source.subagent);
  const spawn = sub && asObject(sub.thread_spawn);
  return spawn || null;
}

function desktopSubagentMeta(record) {
  const payload = record && record.type === 'session_meta' ? asObject(record.payload) : null;
  if (!payload) return null;
  if (!DESKTOP_ORIGIN.test(String(payload.originator || ''))) return null;
  if (String(payload.thread_source || '') !== 'subagent') return null;
  const id = oneLine(payload.id || payload.session_id, 80);
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) return null;
  const spawn = spawnInfo(payload);
  const parent = oneLine(payload.parent_thread_id || (spawn && spawn.parent_thread_id), 80);
  const nickname = oneLine(spawn && spawn.agent_nickname, 40);
  const agentPath = oneLine(spawn && spawn.agent_path, 120);
  const cwd = typeof payload.cwd === 'string' ? payload.cwd : '';
  return {
    id,
    parentSession: parent,
    nickname,
    agentPath,
    cwd,
    depth: Number.isFinite(spawn && spawn.depth) ? spawn.depth : null,
  };
}

function sameOrInside(root, candidate) {
  if (!root || !candidate || !path.isAbsolute(candidate)) return false;
  let rootKey = path.resolve(root);
  let dirKey = path.resolve(candidate);
  try {
    if (fs.existsSync(rootKey)) rootKey = fs.realpathSync(rootKey);
  } catch (_) { /* 保留 resolve 结果 */ }
  try {
    if (fs.existsSync(dirKey)) dirKey = fs.realpathSync(dirKey);
  } catch (_) { /* 保留 resolve 结果 */ }
  rootKey = rootKey.toLowerCase();
  dirKey = dirKey.toLowerCase();
  if (rootKey === dirKey) return true;
  const rel = path.relative(rootKey, dirKey);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * 廉价尾部探测：Windows 可能冻住 LastWriteTimeUtc，不能靠 mtime 预筛。
 * 只读末尾 PEEK_BYTES，有 idle 窗口内的真实事件时间戳才值得做完整解析。
 */
function hasRecentEventActivity(file, stat, now, idleMs) {
  const size = Math.min(stat.size, PEEK_BYTES);
  if (size <= 0) return false;
  const start = stat.size - size;
  let text = '';
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buffer = Buffer.alloc(size);
    const read = fs.readSync(fd, buffer, 0, size, start);
    text = buffer.toString('utf8', 0, read);
  } catch (_) {
    return false;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch (_) { /* 只读 */ }
    }
  }
  const lines = text.split('\n');
  if (start > 0 && lines.length) lines.shift();
  const floor = now - idleMs;
  const ceiling = now + 5000;
  for (const line of lines) {
    if (!/"event_msg"/.test(line)) continue;
    let event;
    try { event = JSON.parse(line); } catch (_) { continue; }
    if (event.type !== 'event_msg') continue;
    const kind = event.payload && event.payload.type;
    if (!ACTIVITY_TYPES.test(String(kind || ''))) continue;
    const time = Date.parse(event.timestamp);
    if (Number.isFinite(time) && time >= floor && time <= ceiling) return true;
  }
  return false;
}

/** 扫描 rollout 尾部，判断是否仍有未结束的 task_started，并更新 cwd。 */
function turnState(file, stat, seedCwd = '') {
  const cached = turnCache.get(file);
  if (cached && cached.size === stat.size && cached.mtime === stat.mtimeMs) {
    return { running: cached.running, cwd: cached.cwd || seedCwd, at: cached.at };
  }
  const size = Math.min(stat.size, TAIL_BYTES);
  const start = stat.size - size;
  let text = '';
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buffer = Buffer.alloc(size);
    const read = fs.readSync(fd, buffer, 0, size, start);
    text = buffer.toString('utf8', 0, read);
  } catch (_) {
    return { running: false, cwd: seedCwd, at: 0 };
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch (_) { /* 只读 */ }
    }
  }
  const lines = text.split('\n');
  if (start > 0 && lines.length) lines.shift(); // 丢弃可能被截断的首段
  let cwd = seedCwd;
  let running = false;
  let at = 0;
  for (const line of lines) {
    if (!/"(?:session_meta|turn_context|event_msg)"/.test(line)) continue;
    let event;
    try { event = JSON.parse(line); } catch (_) { continue; }
    const payload = event.payload || {};
    if (event.type === 'session_meta' || event.type === 'turn_context') {
      if (typeof payload.cwd === 'string' && payload.cwd) cwd = payload.cwd;
      continue;
    }
    if (event.type !== 'event_msg') continue;
    if (payload.type === 'task_started') {
      running = true;
      at = 0;
    } else if (payload.type === 'task_complete' || payload.type === 'turn_aborted') {
      running = false;
    }
    if (running && ACTIVITY_TYPES.test(payload.type)) {
      const time = Date.parse(event.timestamp);
      if (Number.isFinite(time)) at = Math.max(at, time);
    }
  }
  // 活动时间只认事件时间戳；mtime 可能陈旧，不能当活跃证据兜底。
  const result = { running, cwd, at };
  turnCache.set(file, { ...result, size: stat.size, mtime: stat.mtimeMs });
  if (turnCache.size > 128) turnCache.delete(turnCache.keys().next().value);
  return result;
}

function titleOf(meta) {
  const nick = meta.nickname || '子 Agent';
  const leaf = meta.agentPath ? path.posix.basename(meta.agentPath.replace(/\\/g, '/')) : '';
  return leaf ? `${nick} · ${leaf}` : nick;
}

/**
 * @returns {Array<{id:string,source:string,title:string,host:string,hostLabel:string,character:string,
 *   lane:string,sessionLabel:string,parentSession:string,sessionId:string,worktree:string,
 *   lastActivityAt:string,run:object}>}
 */
function ticketItems(options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const home = options.home || path.join(os.homedir(), '.codex');
  const projectRoot = options.projectRoot ? String(options.projectRoot) : '';
  const idleMs = Number.isFinite(options.idleMs) ? options.idleMs : IDLE_MS;
  const limit = Number.isFinite(options.limit) ? options.limit : MAX_SESSIONS;
  const out = [];
  const seen = new Set();

  for (const file of rolloutFiles(home)) {
    let stat;
    try { stat = fs.statSync(file); } catch (_) { continue; }
    if (!stat.isFile() || stat.size <= 0) continue;
    // mtime 新鲜走快路径；mtime 陈旧时用尾部事件时间戳廉价探测（勿写盘改 mtime）。
    const mtimeFresh = stat.mtimeMs >= now - idleMs;
    if (!mtimeFresh && !hasRecentEventActivity(file, stat, now, idleMs)) continue;
    const record = readFirstRecord(file);
    const meta = desktopSubagentMeta(record);
    if (!meta || seen.has(meta.id.toLowerCase())) continue;
    const turn = turnState(file, stat, meta.cwd);
    if (!turn.running) continue;
    // 必须以事件活动时间为准；无事件时间则视为无活跃证据（避免陈旧 mtime 冒充）。
    if (!turn.at || turn.at < now - idleMs || turn.at > now + 5000) continue;
    const cwd = turn.cwd || meta.cwd;
    if (projectRoot && !sameOrInside(projectRoot, cwd)) continue;
    seen.add(meta.id.toLowerCase());
    const idleSec = Math.max(0, Math.round((now - turn.at) / 1000));
    const label = meta.nickname || oneLine(meta.id, 12);
    out.push({
      // 列表里用短 id；打开线程只认 sessionId（完整 UUID）。
      id: `${label}:${meta.id.slice(0, 8)}`,
      source: 'codex',
      title: titleOf(meta),
      host: 'codex',
      hostLabel: 'Codex',
      character: 'codex',
      lane: 'working',
      sessionLabel: label,
      parentSession: meta.parentSession,
      sessionId: meta.id,
      worktree: cwd,
      lastActivityAt: new Date(turn.at).toISOString(),
      run: { running: true, stale: false, idleSec },
    });
  }

  out.sort((a, b) => (Date.parse(b.lastActivityAt) || 0) - (Date.parse(a.lastActivityAt) || 0));
  return out.slice(0, Math.max(0, limit));
}

module.exports = {
  IDLE_MS,
  MAX_SESSIONS,
  PEEK_BYTES,
  readFirstRecord,
  desktopSubagentMeta,
  sameOrInside,
  hasRecentEventActivity,
  turnState,
  ticketItems,
  titleOf,
};
