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
/** 超长活跃 turn 可能把 task_started 顶出 1MB 尾窗；最多再读到 8MB（与 usage-rate 对齐）。 */
const MAX_TAIL_BYTES = 8 * 1024 * 1024;
const PEEK_BYTES = 64 * 1024;
const META_READ_MAX = 1024 * 1024;
const MAX_SESSIONS = 6;
const TICKET_CACHE_MS = 15_000;
const DESKTOP_ORIGIN = /^(?:Codex Desktop|codex_work_desktop)$/i;
const ACTIVITY_TYPES = /^(?:task_started|agent_message|agent_reasoning|token_count|exec_command_begin|exec_command_end|patch_apply_begin|patch_apply_end)$/;
const LIFECYCLE_MARK = /"(?:task_started|task_complete|turn_aborted)"/;
const UUID_RE = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const CODEX_TICKET_PATH_RE = /^codex_ticket_(\d+)$/i;
const FALLBACK_TITLE = '子会话';

/** size+mtime 缓存：未变文件不重复读盘；Windows 可能冻住 LastWriteTimeUtc，仍以事件时间为准。 */
const turnCache = new Map();
/** projectRoot → { at, byId, bySession }；只读 .team/tickets.json，不做模糊猜票。 */
const ticketCache = new Map();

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
  // Codex 偶发写入的会话标题；slug/UUID 不能当标题，后面再筛。
  const sessionTitle = oneLine(
    payload.title || payload.session_title || payload.name || (spawn && (spawn.title || spawn.session_title)),
    80,
  );
  return {
    id,
    parentSession: parent,
    nickname,
    agentPath,
    sessionTitle,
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

/** 读 rollout 切片；失败返回空串。 */
function readSlice(file, start, length) {
  if (length <= 0) return '';
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buffer = Buffer.alloc(length);
    const read = fs.readSync(fd, buffer, 0, length, start);
    return buffer.toString('utf8', 0, read);
  } catch (_) {
    return '';
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch (_) { /* 只读 */ }
    }
  }
}

/**
 * 扫描 rollout 尾部，判断是否仍有未结束的 task_started，并更新 cwd。
 * 默认 1MB；若尾窗内看不到生命周期标记则逐级放大到 MAX_TAIL_BYTES（受限 IO）。
 */
function turnState(file, stat, seedCwd = '') {
  const cached = turnCache.get(file);
  if (cached && cached.size === stat.size && cached.mtime === stat.mtimeMs) {
    return { running: cached.running, cwd: cached.cwd || seedCwd, at: cached.at };
  }

  const maxBytes = Math.min(stat.size, MAX_TAIL_BYTES);
  let bytes = Math.min(stat.size, TAIL_BYTES);
  let start = Math.max(0, stat.size - bytes);
  let text = readSlice(file, start, bytes);
  // 长工具输出会把 task_started 顶出首个尾窗；无标记时再扩，避免整文件盲读。
  while (start > 0 && bytes < maxBytes && !LIFECYCLE_MARK.test(text)) {
    bytes = Math.min(maxBytes, Math.max(bytes * 2, bytes + TAIL_BYTES));
    start = Math.max(0, stat.size - bytes);
    text = readSlice(file, start, bytes);
  }
  if (!text && stat.size > 0) {
    return { running: false, cwd: seedCwd, at: 0 };
  }

  const lines = text.split('\n');
  if (start > 0 && lines.length) lines.shift(); // 丢弃可能被截断的首段（含超长行切开）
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

/** slug / UUID / 下划线标识不能当用户可见标题。 */
function isOpaqueLabel(value) {
  const text = String(value || '').trim();
  if (!text) return true;
  if (UUID_RE.test(text)) return true;
  if (CODEX_TICKET_PATH_RE.test(text)) return true;
  if (/^t-\d+$/i.test(text)) return true;
  // spectretta_router / codex_work_desktop 一类路径叶
  if (/^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/i.test(text) && !/[\u4e00-\u9fff]/.test(text)) return true;
  return false;
}

function stripDupPrefix(title, prefix) {
  const text = oneLine(title, 120);
  const head = oneLine(prefix, 80);
  if (!text || !head) return text;
  const escaped = head.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return oneLine(text.replace(new RegExp(`^(?:${escaped}\\s*[·•|:：\\-/]+\\s*)+`, 'i'), ''), 120) || text;
}

function pushSessionBinding(bySession, sidRaw, entry) {
  const sid = oneLine(sidRaw, 80).toLowerCase();
  if (!UUID_RE.test(sid) || !entry) return;
  if (!bySession.has(sid)) bySession.set(sid, []);
  const bucket = bySession.get(sid);
  if (!bucket.some((hit) => hit && hit.id === entry.id)) bucket.push(entry);
}

/** 只收录完整 UUID 的显式绑定：ticket/assignment/launch/ledger.lastSessionId。 */
function indexTicketRecord(raw, byId, bySession) {
  if (!raw || typeof raw !== 'object') return;
  const id = oneLine(raw.id || raw.ticketId, 40);
  if (!/^T-\d+$/i.test(id)) return;
  const title = oneLine(raw.title || raw.sessionLabel, 80);
  const entry = byId.get(id.toUpperCase()) || { id: id.toUpperCase(), title: '' };
  if (title && !isOpaqueLabel(title)) entry.title = title;
  else if (!entry.title) entry.title = title;
  byId.set(entry.id, entry);

  for (const key of ['sessionId', 'session_id', 'lastSessionId']) {
    pushSessionBinding(bySession, raw[key], entry);
  }
  const assignment = asObject(raw.assignment) || {};
  const launch = asObject(raw.launch) || {};
  for (const sid of [
    assignment.sessionId, launch.sessionId,
    asObject(launch.headless) && launch.headless.sessionId,
  ]) {
    pushSessionBinding(bySession, sid, entry);
  }
}

/** 只读 `.team/ledgers/T-*.json` 的 lastSessionId；不猜票号、不读路径叶名。 */
function attachLedgerBindings(projectRoot, byId, bySession) {
  const root = projectRoot ? path.resolve(String(projectRoot)) : '';
  if (!root) return;
  const dir = path.join(root, '.team', 'ledgers');
  let names = [];
  try { names = fs.readdirSync(dir); } catch (_) { return; }
  for (const name of names) {
    if (!/^T-\d+\.json$/i.test(name)) continue;
    let data = null;
    try {
      data = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    } catch (_) { continue; }
    const ticketId = oneLine((data && data.ticketId) || name.replace(/\.json$/i, ''), 40);
    indexTicketRecord({
      id: ticketId,
      title: (byId.get(ticketId.toUpperCase()) || {}).title || '',
      lastSessionId: data && data.lastSessionId,
    }, byId, bySession);
  }
}

function readTicketIndex(projectRoot, now = Date.now(), injected = null) {
  if (injected && typeof injected === 'object') {
    const byId = new Map();
    const bySession = new Map();
    const list = Array.isArray(injected) ? injected
      : (Array.isArray(injected.tickets) ? injected.tickets : Object.values(injected));
    for (const raw of list) indexTicketRecord(raw, byId, bySession);
    return { byId, bySession };
  }
  const root = projectRoot ? path.resolve(String(projectRoot)) : '';
  if (!root) return { byId: new Map(), bySession: new Map() };
  const cacheKey = root.toLowerCase();
  const cached = ticketCache.get(cacheKey);
  if (cached && now - cached.at < TICKET_CACHE_MS) return cached;
  let tickets = [];
  try {
    const raw = fs.readFileSync(path.join(root, '.team', 'tickets.json'), 'utf8');
    const data = JSON.parse(raw);
    if (Array.isArray(data.tickets)) tickets = data.tickets;
  } catch (_) {
    tickets = [];
  }
  const index = readTicketIndex(null, now, tickets);
  attachLedgerBindings(root, index.byId, index.bySession);
  ticketCache.set(cacheKey, { ...index, at: now });
  if (ticketCache.size > 16) ticketCache.delete(ticketCache.keys().next().value);
  return index;
}

/**
 * 只做精确关联：唯一完整 sessionId（含 ledger.lastSessionId 显式绑定）。
 * 禁止用 agent_path / codex_ticket_N / 同名 / 同 slug 猜票。
 */
function resolveLinkedTicket(meta, index) {
  const bySession = index && index.bySession instanceof Map ? index.bySession : new Map();
  const sid = oneLine(meta && meta.id, 80).toLowerCase();
  if (!UUID_RE.test(sid)) return null;
  const hits = bySession.get(sid) || [];
  const unique = [];
  const seen = new Set();
  for (const hit of hits) {
    if (!hit || seen.has(hit.id)) continue;
    seen.add(hit.id);
    unique.push(hit);
  }
  if (unique.length !== 1) return null; // 0 或多票：禁止模糊猜
  const only = unique[0];
  return only.title && !isOpaqueLabel(only.title) ? only : { id: only.id, title: '' };
}

/**
 * 可见标题：精确关联优先真实票名；否则真实会话标题；再否则简明本地化回退。
 * 不用 slug/UUID；去掉与昵称/票号重复的前缀。
 */
function titleOf(meta, linked = null) {
  const nick = oneLine(meta && meta.nickname, 40);
  if (linked && linked.title && !isOpaqueLabel(linked.title)) {
    let title = stripDupPrefix(linked.title, linked.id);
    title = stripDupPrefix(title, nick);
    return title || linked.title;
  }
  const sessionTitle = oneLine(meta && meta.sessionTitle, 80);
  if (sessionTitle && !isOpaqueLabel(sessionTitle)) {
    return stripDupPrefix(sessionTitle, nick) || sessionTitle;
  }
  // 未关联：昵称本身可读就用昵称；否则「子会话」。不把 agent_path 叶名当标题。
  if (nick && !isOpaqueLabel(nick)) return nick;
  return FALLBACK_TITLE;
}

/**
 * 列表/悬停会直接展示 id：关联票用 T-N；无票用人话标题，禁止 UUID 短前缀。
 */
function itemIdOf(meta, linked) {
  if (linked && linked.id) return linked.id;
  return titleOf(meta, null);
}

/**
 * @returns {Array<{id:string,source:string,title:string,host:string,hostLabel:string,character:string,
 *   lane:string,sessionLabel:string,parentSession:string,sessionId:string,ticketId?:string,
 *   worktree:string,lastActivityAt:string,run:object}>}
 */
function ticketItems(options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const home = options.home || path.join(os.homedir(), '.codex');
  const projectRoot = options.projectRoot ? String(options.projectRoot) : '';
  const idleMs = Number.isFinite(options.idleMs) ? options.idleMs : IDLE_MS;
  const limit = Number.isFinite(options.limit) ? options.limit : MAX_SESSIONS;
  const index = readTicketIndex(projectRoot, now, options.tickets || null);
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
    const linked = resolveLinkedTicket(meta, index);
    const label = (meta.nickname && !isOpaqueLabel(meta.nickname))
      ? meta.nickname
      : (linked ? linked.id : FALLBACK_TITLE);
    const id = itemIdOf(meta, linked);
    let title = titleOf(meta, linked);
    // 悬停/chip 会拼 id · title；无票且两者相同只留一侧，避免「Cicero · Cicero」。
    if (!linked && title && id === title) title = '';
    out.push({
      // 精确关联时用票号；打开线程仍只认 sessionId（完整 UUID）。
      id,
      source: 'codex',
      title,
      host: 'codex',
      hostLabel: 'Codex',
      character: 'codex',
      lane: 'working',
      sessionLabel: label,
      parentSession: meta.parentSession,
      sessionId: meta.id,
      ticketId: linked ? linked.id : '',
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
  TAIL_BYTES,
  MAX_TAIL_BYTES,
  MAX_SESSIONS,
  PEEK_BYTES,
  FALLBACK_TITLE,
  readFirstRecord,
  desktopSubagentMeta,
  sameOrInside,
  hasRecentEventActivity,
  turnState,
  ticketItems,
  titleOf,
  itemIdOf,
  isOpaqueLabel,
  resolveLinkedTicket,
  readTicketIndex,
};
