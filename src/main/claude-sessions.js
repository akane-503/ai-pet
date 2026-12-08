'use strict';

/*
 * Claude Code 本地会话（只读）。
 *
 * 目标：从 ~/.claude/projects 下的 jsonl 取 cwd / 标题 / 最近一次真人输入，
 * 让项目面板把 Claude Code 正在用的项目纳入候选，让驾驶舱和值守条把活跃会话
 * 显示成 host=claude 的外部执行会话。
 *
 * 边界：
 *   - 只读 transcript，不写 .team/**，不接受/不接受任何 ticket 写状态命令。
 *   - 只读文件头尾的有界窗口；大文件标记 degraded 但照常给出 cwd/标题/输入时间。
 *   - 只把「type=user 且不是 tool_result/system 注入」的文本算作真人输入；
 *     拿不到真人输入就不参与项目排序，也不冒充活跃。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { normalizeWorkspace } = require('./session-reader');

const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const ACTIVE_MS = 30 * 60 * 1000;
const STALE_MS = 24 * 60 * 60 * 1000;
const MAX_FILE_BYTES = 256 * 1024 * 1024;
const LARGE_FILE_BYTES = 8 * 1024 * 1024;
const HEAD_BYTES = 64 * 1024;
const TAIL_BYTES = 512 * 1024;
const MAX_TAIL_BYTES = 8 * 1024 * 1024;
const MAX_FILES = 80;
const MAX_SESSIONS = 24;
const CACHE_MS = 15 * 1000;
const TICKET_CACHE_MS = 30 * 1000;
const TICKET_FILE_MAX = 8 * 1024 * 1024;

const TICKET_ACTIVE = new Set(['open', 'assigned', 'working', 'waiting', 'ready', 'blocked', 'failed']);
const LEGACY_ACTIVE = new Set(['待认领', '进行中', '待验收', '已集成', '阻塞', '等人', '待仲裁', '驳回']);

const readCache = new Map();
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

function numberOr(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

function statOf(file) {
  try {
    const stat = fs.statSync(file);
    return stat.isFile() ? stat : null;
  } catch (_) {
    return null;
  }
}

function readSlice(file, start, length) {
  if (length <= 0) return '';
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buffer = Buffer.alloc(length);
    const read = fs.readSync(fd, buffer, 0, length, Math.max(0, start));
    return buffer.toString('utf8', 0, read);
  } catch (_) {
    return '';
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch (_) { /* 只读句柄 */ } }
  }
}

function parseLine(line) {
  const text = String(line || '').trim();
  if (!text.startsWith('{')) return null;
  try { return JSON.parse(text); } catch (_) { return null; }
}

/** 真人输入：Claude Code 的 tool_result、slash 命令、技能正文、系统注入都不算。 */
function humanTextOf(event) {
  const source = asObject(event);
  if (!source || source.type !== 'user' || source.isMeta) return '';
  const message = asObject(source.message);
  if (!message || message.role !== 'user') return '';
  const content = message.content;
  let text = '';
  if (typeof content === 'string') text = content;
  else if (Array.isArray(content)) {
    if (content.some((block) => asObject(block) && block.type === 'tool_result')) return '';
    text = content
      .filter((block) => asObject(block) && block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('\n');
  }
  text = String(text || '').replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '').replace(/\r\n/g, '\n').trim();
  if (!text) return '';
  if (/^(?:<command-|<local-command|<system-reminder|<ide_|<user-prompt-submit-hook|Base directory for this skill:|\[Request interrupted by user|Caveat: The messages below were generated)/i.test(text)) return '';
  return text;
}

function isInternalProject(dir) {
  const text = String(dir || '').replace(/[\\/]+$/, '');
  return /(?:^|[\\/])\.(?:claude|codex|dsh|zcode)(?:[\\/]|$)/i.test(text)
    // 只挡临时目录本身；临时目录下面的真实工作副本仍可能是项目。
    || /[\\/]AppData[\\/]Local[\\/]Temp$/i.test(text);
}

/**
 * 读一个有界窗口：先看文件头拿 cwd，再从尾部向前找标题和最后一次真人输入。
 * 找不到就逐级放大尾部窗口，最多 maxTailBytes；仍找不到时显式标记 tail-limited。
 */
function readSession(file, options = {}) {
  const stat = options.stat || statOf(file);
  if (!stat) return null;
  const now = numberOr(options.now, Date.now());
  const headBytes = numberOr(options.headBytes, HEAD_BYTES);
  const tailBytes = numberOr(options.tailBytes, TAIL_BYTES);
  const maxTailBytes = Math.max(tailBytes, numberOr(options.maxTailBytes, MAX_TAIL_BYTES));
  const largeBytes = numberOr(options.largeBytes, LARGE_FILE_BYTES);
  const size = stat.size;
  const key = [path.resolve(file).toLowerCase(), size, stat.mtimeMs, headBytes, tailBytes, maxTailBytes, largeBytes].join('|');
  const hit = readCache.get(key);
  if (hit && now - hit.at < CACHE_MS) return hit.value;

  const head = readSlice(file, 0, Math.min(size, headBytes));
  let cwd = '';
  let title = '';
  let titleSource = '';
  let lastUserAt = 0;
  let lastUserText = '';
  for (const line of head.split(/\r?\n/)) {
    const event = parseLine(line);
    if (!event) continue;
    if (!cwd && event.cwd) cwd = normalizeWorkspace(event.cwd);
    if (!title && event.type === 'ai-title' && event.aiTitle) { title = oneLine(event.aiTitle, 120); titleSource = 'ai-title'; }
    const userText = humanTextOf(event);
    if (userText) {
      const at = Date.parse(event.timestamp || '');
      if (Number.isFinite(at)) { lastUserAt = at; lastUserText = userText; }
    }
  }

  let truncated = false;
  let tailLimited = false;
  let tailCwd = '';
  let tailTitle = '';
  let tailUserAt = 0;
  let tailUserText = '';
  let bytes = tailBytes;
  for (;;) {
    const start = Math.max(0, size - bytes);
    let text = readSlice(file, start, size - start);
    if (start > 0) {
      const newline = text.indexOf('\n');
      text = newline >= 0 ? text.slice(newline + 1) : '';
      truncated = true;
    }
    const lines = text.split(/\r?\n/);
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const event = parseLine(lines[index]);
      if (!event) continue;
      if (!tailCwd && event.cwd) tailCwd = normalizeWorkspace(event.cwd);
      if (!tailTitle && event.type === 'ai-title' && event.aiTitle) tailTitle = oneLine(event.aiTitle, 120);
      if (tailUserAt) continue;
      const userText = humanTextOf(event);
      if (!userText) continue;
      const at = Date.parse(event.timestamp || '');
      if (!Number.isFinite(at)) continue;
      tailUserAt = at;
      tailUserText = userText;
    }
    if (tailUserAt || start === 0 || bytes >= maxTailBytes) {
      tailLimited = !tailUserAt && start > 0;
      break;
    }
    bytes = Math.min(maxTailBytes, bytes * 2);
  }
  if (tailCwd) cwd = tailCwd;
  if (tailTitle) { title = tailTitle; titleSource = 'ai-title'; }
  if (tailUserAt) { lastUserAt = tailUserAt; lastUserText = tailUserText; }

  const sessionId = path.basename(file).replace(/\.jsonl$/i, '');
  const large = size > largeBytes;
  const degraded = large ? 'large-transcript' : tailLimited ? 'tail-limited' : '';
  const at = lastUserAt || 0;
  const value = {
    file,
    sessionId,
    size,
    project: cwd,
    projectName: cwd ? path.basename(cwd) : '',
    title: title || oneLine(lastUserText, 120) || sessionId,
    titleSource: titleSource || (lastUserText ? 'user-input' : 'session-id'),
    userText: oneLine(lastUserText, 200),
    lastRealInputAt: at ? new Date(at).toISOString() : '',
    at,
    active: !!at && now - at >= 0 && now - at <= ACTIVE_MS,
    stale: !at || now - at > STALE_MS,
    hasTeam: !!cwd && isDirectory(path.join(cwd, '.team')),
    large,
    degraded,
    truncated,
  };
  if (readCache.size >= 240) readCache.delete(readCache.keys().next().value);
  readCache.set(key, { at: now, value });
  return value;
}

function isDirectory(dir) {
  try { return fs.statSync(dir).isDirectory(); } catch (_) { return false; }
}

function collectTranscripts(dir, depth, out) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
  for (const entry of entries) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (depth > 0) collectTranscripts(file, depth - 1, out);
    } else if (entry.isFile() && /\.jsonl$/i.test(entry.name)) {
      out.push(file);
    }
  }
}

/** 从 .claude 目录或 .claude/projects 目录收集最近写入的 transcript。 */
function listTranscripts(dirs, options = {}) {
  const now = numberOr(options.now, Date.now());
  const maxAgeMs = numberOr(options.maxAgeMs, MAX_AGE_MS);
  const maxFiles = numberOr(options.maxFiles, MAX_FILES);
  const files = [];
  const seen = new Set();
  for (const raw of Array.isArray(dirs) ? dirs : []) {
    const base = String(raw || '').trim();
    if (!base) continue;
    const projects = path.basename(base).toLowerCase() === 'projects' ? base : path.join(base, 'projects');
    const found = [];
    collectTranscripts(projects, 2, found);
    for (const file of found) {
      const key = path.resolve(file).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const stat = statOf(file);
      if (!stat || stat.size > MAX_FILE_BYTES) continue;
      if (now - stat.mtimeMs > maxAgeMs) continue;
      files.push({ file, size: stat.size, mtimeMs: stat.mtimeMs, stat });
    }
  }
  return files.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, maxFiles);
}

/**
 * 扫最近 transcript，按「最近真人输入」倒序返回。
 * 无 cwd、项目目录已不存在、或只看到工具结果的会话会被跳过。
 */
function scan(options = {}) {
  const now = numberOr(options.now, Date.now());
  const home = options.home || os.homedir();
  const dirs = Array.isArray(options.dirs) && options.dirs.length
    ? options.dirs.filter((dir) => typeof dir === 'string' && dir)
    : [path.join(home, '.claude')];
  const files = listTranscripts(dirs, {
    now, maxAgeMs: options.maxAgeMs, maxFiles: options.maxFiles,
  });
  const sessions = [];
  const homeKey = home ? path.resolve(home).toLowerCase() : '';
  for (const item of files) {
    const session = readSession(item.file, { ...options, now, stat: item.stat });
    if (!session || !session.at || !session.project) continue;
    if (!isDirectory(session.project) || isInternalProject(session.project)) continue;
    const projectKey = path.resolve(session.project).toLowerCase();
    if (projectKey === path.parse(session.project).root.toLowerCase()) continue;
    if (homeKey && projectKey === homeKey) continue;
    sessions.push(session);
  }
  sessions.sort((a, b) => b.at - a.at);
  const maxSessions = numberOr(options.maxSessions, MAX_SESSIONS);
  return {
    generatedAt: new Date(now).toISOString(),
    dirs,
    scanned: files.length,
    sessions: sessions.slice(0, maxSessions),
  };
}

/** 项目候选：同一项目多个会话合并，按最近真人输入倒序；无 .team 也保留给面板提示。 */
function projectCandidates(options = {}) {
  const result = scan(options);
  const groups = new Map();
  for (const session of result.sessions) {
    const key = path.resolve(session.project).toLowerCase();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(session);
  }
  const candidates = [...groups.values()].map((sessions) => {
    const sorted = sessions.slice().sort((a, b) => b.at - a.at);
    const latest = sorted[0];
    return {
      source: 'claude',
      kind: 'claude',
      project: latest.project,
      projectName: latest.projectName || path.basename(latest.project),
      at: latest.at,
      lastRealInputAt: latest.lastRealInputAt,
      title: latest.title,
      latestTitle: latest.title,
      sessionCount: sorted.length,
      active: sorted.some((session) => session.active),
      stale: latest.stale,
      hasTeam: latest.hasTeam,
      degraded: sorted.find((session) => session.degraded)?.degraded || '',
      sessions: sorted.map((session) => ({
        sessionId: session.sessionId,
        title: session.title,
        at: session.at,
        lastRealInputAt: session.lastRealInputAt,
        active: session.active,
        stale: session.stale,
        degraded: session.degraded,
        large: session.large,
        hasTeam: session.hasTeam,
        project: session.project,
      })),
    };
  }).sort((a, b) => b.at - a.at);
  return {
    generatedAt: result.generatedAt,
    source: 'claude',
    scanned: result.scanned,
    candidates,
  };
}

function readJson(file) {
  const stat = statOf(file);
  if (!stat || stat.size > TICKET_FILE_MAX) return { value: null, at: 0 };
  try { return { value: JSON.parse(fs.readFileSync(file, 'utf8')), at: stat.mtimeMs }; }
  catch (_) { return { value: null, at: 0 }; }
}

function relativeInside(parent, child) {
  if (!parent || !child) return false;
  const base = path.resolve(parent).toLowerCase();
  const target = path.resolve(child).toLowerCase();
  if (base === target) return true;
  return target.startsWith(base + path.sep);
}

/**
 * 项目里真实存在的进行中工单，用于外部会话的「可见关联」。
 * 只读 .team/tickets.json 与旧板；不推导状态、不把项目归属说成会话归属。
 */
function projectTickets(root, cwd, options = {}) {
  if (!root) return [];
  const now = numberOr(options.now, Date.now());
  const key = path.resolve(root).toLowerCase();
  const hit = ticketCache.get(key);
  if (hit && now - hit.at < TICKET_CACHE_MS) return hit.value.map((ticket) => ({ ...ticket, scope: ticketScope(ticket, cwd) }));
  const tickets = [];
  const pm = readJson(path.join(root, '.team', 'tickets.json'));
  if (pm.value && Array.isArray(pm.value.tickets)) {
    for (const ticket of pm.value.tickets) {
      if (!asObject(ticket) || !ticket.id) continue;
      const status = oneLine(ticket.status, 24).toLowerCase();
      if (!TICKET_ACTIVE.has(status)) continue;
      const assignment = asObject(ticket.assignment) || {};
      const launch = asObject(ticket.launch) || {};
      tickets.push({
        id: oneLine(ticket.id, 40),
        title: oneLine(ticket.title, 80) || '未命名工单',
        status,
        source: 'pm',
        worktree: oneLine(assignment.worktree || launch.cwd, 400),
        sessionLabel: oneLine(assignment.sessionLabel, 80),
      });
    }
  }
  const legacy = readJson(path.join(root, '.team', 'local', 'board.json'));
  const tasks = legacy.value && asObject(legacy.value.tasks) ? Object.entries(legacy.value.tasks) : [];
  for (const [id, task] of tasks) {
    if (!asObject(task)) continue;
    const status = oneLine(task.status, 24);
    if (!LEGACY_ACTIVE.has(status)) continue;
    const dispatch = asObject(task.dispatch) || {};
    tickets.push({
      id: oneLine(task.id || id, 40),
      title: oneLine(task.title, 80) || '未命名任务',
      status,
      source: 'legacy',
      worktree: oneLine(dispatch.worktree, 400),
      sessionLabel: oneLine(task.sessionName, 80),
    });
  }
  const value = tickets.slice(0, 8);
  ticketCache.set(key, { at: now, value });
  return value.map((ticket) => ({ ...ticket, scope: ticketScope(ticket, cwd) }));
}

function ticketScope(ticket, cwd) {
  return ticket && ticket.worktree && cwd && relativeInside(ticket.worktree, cwd) ? 'worktree' : 'project';
}

/** 驾驶舱/值守条用的外部执行会话：host 固定 claude，工单只做真实关联。 */
function externalSessions(options = {}) {
  const result = scan(options);
  const now = numberOr(options.now, Date.now());
  const out = result.sessions.map((session) => {
    const tickets = session.hasTeam ? projectTickets(session.project, session.project, { now }) : [];
    return {
      id: 'claude:' + session.sessionId,
      host: 'claude',
      hostLabel: 'Claude Code',
      character: 'claude',
      project: session.project,
      projectName: session.projectName || path.basename(session.project),
      title: session.title,
      sessionId: session.sessionId,
      lastActivityAt: session.lastRealInputAt,
      lastRealInputAt: session.lastRealInputAt,
      idleMinutes: session.at ? Math.max(0, Math.round((now - session.at) / 60000)) : null,
      active: session.active,
      stale: session.stale,
      hasTeam: session.hasTeam,
      large: session.large,
      degraded: session.degraded,
      userText: session.userText,
      projectTickets: tickets,
      ticketMatch: tickets.some((ticket) => ticket.scope === 'worktree') ? 'worktree'
        : tickets.length ? 'project' : '',
    };
  });
  return {
    generatedAt: result.generatedAt,
    scanned: result.scanned,
    sessions: out,
  };
}

function clearCache() {
  readCache.clear();
  ticketCache.clear();
}

module.exports = {
  ACTIVE_MS,
  STALE_MS,
  MAX_AGE_MS,
  MAX_TAIL_BYTES,
  MAX_FILE_BYTES,
  LARGE_FILE_BYTES,
  humanTextOf,
  readSession,
  listTranscripts,
  scan,
  projectCandidates,
  projectTickets,
  externalSessions,
  clearCache,
};
