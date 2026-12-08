'use strict';

/*
 * Harness 的「真实观察模型」（只读）。
 *
 * 一个 Harness（DSH / Claude Code / Codex）可以切模型；PM status 里的 host.model
 * 只是宿主/配置默认，不是这一轮实际用的模型。这里从本机自己的会话记录里找
 * 「最近一次请求/回复用了哪个模型」，读不到就返回 null，由调用方显式写「未知」，
 * 绝不拿宿主默认模型或额度源冒充当前模型。
 *
 * 覆盖：
 *   - dsh：~/.dsh/sessions/<cwd>/session-XXXX/session.v4.jsonl.zstd
 *          （追加写入的 zstd 帧；也兼容未压缩 .jsonl）。
 *   - claude：~/.claude/projects/<cwd>/*.jsonl（attachment.model / api-request.params.model）。
 *   - codex：~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl（turn_context.model）。
 *
 * 边界：只读、不扫大表、只读最近文件尾部；单个文件 ≤ 64 MB，只取末尾 256 KiB；
 * 任何一个环节失败都当作「读不到」，不抛错、不阻塞主进程。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const { characterForModel, prettyModel } = require('./cursor-model');

const CACHE_MS = 5000;
const ACTIVE_MS = 24 * 60 * 60 * 1000;
const TAIL_BYTES = 256 * 1024;
const MAX_FILE = 64 * 1024 * 1024;
const MAX_CANDIDATES = 40;
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const HARNESSES = new Set(['dsh', 'claude', 'codex']);

const cache = new Map();

function oneLine(value, max) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

/** 模型 id → 展示名；只做大小写美化，不改模型标识。 */
function modelLabel(model) {
  return prettyModel(model).replace(/^Deepseek\b/, 'DeepSeek').replace(/^Opencode\b/, 'OpenCode');
}

/** 明确「观察到了什么模型」；无法映射角色时 character 留空，不借用别家立绘。 */
function info(harness, { model, provider, source, at } = {}) {
  const id = oneLine(model, 120);
  if (!id) return null;
  return {
    ok: true,
    harness,
    model: id,
    provider: oneLine(provider, 80),
    label: modelLabel(id),
    character: characterForModel(id, provider) || '',
    auto: false,
    source: oneLine(source, 40),
    at: Number.isFinite(at) ? new Date(at).toISOString() : '',
  };
}

/**
 * DSH 把项目目录编码成会话目录名：`D:\a\b` → `--D-a-b--`；
 * 非 ASCII 按 UTF-16 code unit 写成 `~XXXX~`（与 DSH 自身一致）。
 */
function sessionDirName(projectRoot) {
  const root = path.resolve(projectRoot);
  let out = '';
  for (const ch of root) {
    const code = ch.codePointAt(0);
    if (ch === ':') continue;
    if (ch === '\\' || ch === '/') { out += '-'; continue; }
    if (/[A-Za-z0-9._-]/.test(ch)) { out += ch; continue; }
    if (code > 0xffff) {
      const text = String.fromCodePoint(code);
      for (let i = 0; i < text.length; i++) out += '~' + text.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0') + '~';
    } else {
      out += '~' + code.toString(16).toUpperCase().padStart(4, '0') + '~';
    }
  }
  return '--' + out + '--';
}

function readTail(file, bytes = TAIL_BYTES, maxFileSize = MAX_FILE) {
  let fd;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > maxFileSize) return '';
    const length = Math.min(stat.size, bytes);
    const buffer = Buffer.alloc(length);
    fd = fs.openSync(file, 'r');
    const read = fs.readSync(fd, buffer, 0, length, Math.max(0, stat.size - length));
    const text = buffer.toString('utf8', 0, read);
    // 从中间截断时丢掉第一行，避免半个 JSON。
    return stat.size > length ? text.slice(text.indexOf('\n') + 1) : text;
  } catch (_) {
    return '';
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch (_) { /* 只读句柄 */ } }
  }
}

/** 把追加写入的多个 zstd 帧逐个解开；解不开的帧跳过。 */
function unzstdFrames(buffer) {
  if (typeof zlib.zstdDecompressSync !== 'function') return '';
  const offsets = [];
  for (let i = 0; i <= buffer.length - 4; i++) {
    if (buffer[i] === ZSTD_MAGIC[0] && buffer[i + 1] === ZSTD_MAGIC[1]
      && buffer[i + 2] === ZSTD_MAGIC[2] && buffer[i + 3] === ZSTD_MAGIC[3]) offsets.push(i);
  }
  if (!offsets.length) return '';
  let out = '';
  for (let i = 0; i < offsets.length; i++) {
    const start = offsets[i];
    const end = i + 1 < offsets.length ? offsets[i + 1] : buffer.length;
    try { out += zlib.zstdDecompressSync(buffer.subarray(start, end)).toString('utf8'); } catch (_) { /* 帧写了一半 */ }
  }
  return out;
}

function readSessionText(file) {
  try {
    const raw = fs.readFileSync(file);
    if (raw.length > MAX_FILE) return '';
    if (raw[0] === 0x28 && raw[1] === 0xb5 && raw[2] === 0x2f && raw[3] === 0xfd) return unzstdFrames(raw);
    // 大文件只取尾部；小文件整读。
    return raw.length > TAIL_BYTES ? raw.toString('utf8', raw.length - TAIL_BYTES) : raw.toString('utf8');
  } catch (_) {
    return '';
  }
}

function parseLines(text) {
  return String(text || '').split('\n').flatMap((line) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) return [];
    try { return [JSON.parse(trimmed)]; } catch (_) { return []; }
  });
}

/** 同一个目录里挑最近写入的会话文件。 */
function newestSessionFile(dir) {
  let best = null;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return null; }
  for (const entry of entries) {
    const sub = path.join(dir, entry.name);
    const files = [];
    if (entry.isDirectory()) {
      try {
        for (const name of fs.readdirSync(sub)) {
          if (/^session.*\.(?:jsonl|jsonl\.zstd|zst)$/i.test(name)) files.push(path.join(sub, name));
        }
      } catch (_) { /* 单个会话目录读不到 */ }
    } else if (/^session.*\.(?:jsonl|jsonl\.zstd|zst)$/i.test(entry.name)) {
      files.push(sub);
    }
    for (const file of files) {
      try {
        const stat = fs.statSync(file);
        if (!stat.isFile() || stat.size > MAX_FILE) continue;
        if (!best || stat.mtimeMs > best.at) best = { file, at: stat.mtimeMs, size: stat.size };
      } catch (_) { /* 正在写 */ }
    }
  }
  return best;
}

function modelOfDsh(events) {
  let found = null;
  for (const event of events) {
    const data = event && typeof event.data === 'object' && event.data ? event.data : null;
    if (!data) continue;
    let model = '';
    let provider = '';
    if (event.type === 'assistant/message') {
      const source = data.message && data.message.source;
      if (source && source.kind === 'model' && typeof source.model === 'string') {
        model = source.model;
        provider = source.provider || '';
      }
    } else if (event.type === 'request/context') {
      model = data.model;
      provider = data.provider;
    } else if (event.type === 'request/header') {
      const config = data.header && data.header.config;
      if (config) { model = config.model; provider = config.provider; }
    }
    if (typeof model === 'string' && model.trim()) found = { model, provider };
  }
  return found;
}

function dshSessionDir(root, overrides = {}) {
  const base = overrides.sessionsDir || path.join(overrides.home || os.homedir(), '.dsh', 'sessions');
  const direct = path.join(base, sessionDirName(root));
  try { if (fs.statSync(direct).isDirectory()) return direct; } catch (_) { /* 没有这个项目的会话 */ }
  return '';
}

function readDsh({ projectRoot, home, dirs, now }) {
  const dir = dshSessionDir(projectRoot, { home, ...dirs });
  if (!dir) return null;
  const newest = newestSessionFile(dir);
  if (!newest || newest.at < now - ACTIVE_MS) return null;
  const events = parseLines(readSessionText(newest.file));
  const session = events.find((event) => event && event.type === 'session');
  const cwd = session && session.data && session.data.cwd;
  if (cwd && path.resolve(String(cwd)).toLowerCase() !== path.resolve(projectRoot).toLowerCase()) return null;
  const found = modelOfDsh(events);
  if (!found) return null;
  return info('dsh', { model: found.model, provider: found.provider, source: 'dsh-session', at: newest.at });
}

function claudeProjectDir(root, home) {
  const base = path.join(home || os.homedir(), '.claude', 'projects');
  const direct = path.join(base, path.resolve(root).replace(/[^A-Za-z0-9-]/g, '-'));
  try { if (fs.statSync(direct).isDirectory()) return direct; } catch (_) { /* 试下面的扫描 */ }
  // 路径里含中文时 Claude 的编码不完全可逆：只认最近一小时内写过、cwd 对得上的目录。
  let entries = [];
  try { entries = fs.readdirSync(base, { withFileTypes: true }); } catch (_) { return ''; }
  const cutoff = Date.now() - 60 * 60 * 1000;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(base, entry.name);
    try { if (fs.statSync(dir).mtimeMs < cutoff) continue; } catch (_) { continue; }
    const file = newestJsonl(dir);
    if (!file) continue;
    const first = parseLines(readTail(file.file, 64 * 1024))[0];
    const cwd = first && (first.cwd || (first.payload && first.payload.cwd));
    if (cwd && path.resolve(String(cwd)).toLowerCase() === path.resolve(root).toLowerCase()) return dir;
  }
  return '';
}

function newestJsonl(dir) {
  let best = null;
  let names = [];
  try { names = fs.readdirSync(dir); } catch (_) { return null; }
  for (const name of names) {
    if (!name.endsWith('.jsonl')) continue;
    const file = path.join(dir, name);
    try {
      const stat = fs.statSync(file);
      if (stat.isFile() && stat.size <= MAX_FILE && (!best || stat.mtimeMs > best.at)) best = { file, at: stat.mtimeMs, size: stat.size };
    } catch (_) { /* 正在写 */ }
  }
  return best;
}

function modelOfClaude(events) {
  let found = null;
  for (const event of events) {
    if (!event || typeof event !== 'object') continue;
    let model = '';
    if (event.type === 'attachment' && event.attachment && event.attachment.type === 'model') {
      model = event.attachment.identity && event.attachment.identity.modelId;
    } else if (event.type === 'api-request' && event.params) {
      model = event.params.model;
    } else if (event.type === 'assistant' && event.message) {
      model = event.message.model;
    }
    if (typeof model === 'string' && model.trim()) found = { model };
  }
  return found;
}

function readClaude({ projectRoot, home, dirs, now }) {
  const dir = (dirs && dirs.claudeProjectDir) || claudeProjectDir(projectRoot, home);
  if (!dir) return null;
  const file = newestJsonl(dir);
  if (!file || file.at < now - ACTIVE_MS) return null;
  const events = parseLines(readTail(file.file, TAIL_BYTES));
  const found = modelOfClaude(events);
  if (!found) return null;
  return info('claude', { model: found.model, source: 'claude-transcript', at: file.at });
}

function codexCandidates(home, now, sessionsDir) {
  const base = sessionsDir || path.join(home || os.homedir(), '.codex', 'sessions');
  const out = [];
  for (let day = 0; day < 3; day++) {
    const date = new Date(now - day * 86400000);
    // Codex 的目录名按本机日期分，不是 UTC。
    const dir = path.join(base, String(date.getFullYear()), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0'));
    let names = [];
    try { names = fs.readdirSync(dir); } catch (_) { continue; }
    for (const name of names) {
      if (!/^rollout-.*\.jsonl$/i.test(name)) continue;
      const file = path.join(dir, name);
      try {
        const stat = fs.statSync(file);
        if (stat.isFile() && now - stat.mtimeMs <= ACTIVE_MS) out.push({ file, at: stat.mtimeMs, size: stat.size, ino: stat.ino, birth: stat.birthtimeMs });
      } catch (_) { /* 正在写 */ }
    }
  }
  return out.sort((a, b) => b.at - a.at);
}

// Session metadata is immutable when a rollout is appended. Cache only the two routing
// fields, never the instruction text, message contents or authentication material.
const codexHeaders = new Map();
const MAX_HEADER_BYTES = 512 * 1024;

function codexHeader(candidate) {
  const { file, size, ino, birth, at } = candidate;
  const cached = codexHeaders.get(file);
  if (cached && cached.ino === ino && cached.birth === birth &&
      ((size === cached.size && at === cached.at) || (cached.value && size > cached.size))) return cached.value;
  let fd, value = null;
  try {
    fd = fs.openSync(file, 'r');
    const chunks = [];
    let offset = 0;
    while (offset < size && offset < MAX_HEADER_BYTES) {
      const chunk = Buffer.allocUnsafe(Math.min(16384, size - offset, MAX_HEADER_BYTES - offset));
      const count = fs.readSync(fd, chunk, 0, chunk.length, offset);
      if (!count) break;
      const end = chunk.subarray(0, count).indexOf(10);
      chunks.push(chunk.subarray(0, end >= 0 ? end : count));
      offset += count;
      if (end >= 0 || offset === size) {
        const row = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (row.type === 'session_meta') value = {
          cwd: typeof row.payload?.cwd === 'string' ? row.payload.cwd : '',
          provider: typeof row.payload?.model_provider === 'string' ? row.payload.model_provider : '',
        };
        break;
      }
    }
  } catch { /* An unreadable or incomplete header cannot identify an account. */ }
  finally { if (fd !== undefined) fs.closeSync(fd); }
  if (!codexHeaders.has(file) && codexHeaders.size >= 128) codexHeaders.delete(codexHeaders.keys().next().value);
  codexHeaders.set(file, { size, ino, birth, at, value });
  return value;
}

function projectPath(directory) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) return '';
  let absolute;
  try { absolute = fs.realpathSync.native(directory); } catch { absolute = path.resolve(directory); }
  return process.platform === 'win32' ? path.toNamespacedPath(absolute).toLowerCase() : absolute;
}

function codexSessionProvider(home, dir, projectRoot) {
  const candidates = codexCandidates(home, Date.now(), path.join(dir, 'sessions'));
  const root = projectRoot ? projectPath(projectRoot) : '';
  let latestAt = 0;
  const ids = new Set();
  for (const [i, candidate] of candidates.entries()) {
    if (latestAt && latestAt - candidate.at > 30000) break;
    if (i === MAX_CANDIDATES) return null;
    const header = codexHeader(candidate);
    if (!header) return null;
    if (projectRoot) {
      const sessionRoot = projectPath(header.cwd);
      if (!root || !sessionRoot) return null;
      if (sessionRoot !== root) continue;
    }
    if (!header.provider) return null;
    ids.add(header.provider);
    if (ids.size > 1) return null;
    latestAt ||= candidate.at;
  }
  return [...ids][0];
}

function modelOfCodex(events) {
  let found = null;
  let cwd = '';
  for (const event of events) {
    if (!event || !event.payload) continue;
    if (event.type === 'session_meta') cwd = event.payload.cwd || cwd;
    if (event.type === 'turn_context') {
      cwd = event.payload.cwd || cwd;
      if (typeof event.payload.model === 'string' && event.payload.model.trim()) found = { model: event.payload.model };
    }
    if (event.type === 'event_msg' && event.payload.type === 'task_started' && !found) {
      // 有的 rollout 只在 session_meta 里记 provider，没有 model；这里不编造。
    }
  }
  return { ...(found || {}), cwd };
}

function readCodex({ projectRoot, home, dirs, now }) {
  const candidates = (dirs && dirs.codexSessionsDir)
    ? (() => {
      const out = [];
      let names = [];
      try { names = fs.readdirSync(dirs.codexSessionsDir); } catch (_) { return []; }
      for (const name of names) {
        if (!/^rollout-.*\.jsonl$/i.test(name)) continue;
        const file = path.join(dirs.codexSessionsDir, name);
        try {
          const stat = fs.statSync(file);
          if (stat.isFile() && now - stat.mtimeMs <= ACTIVE_MS) out.push({ file, at: stat.mtimeMs, size: stat.size, ino: stat.ino, birth: stat.birthtimeMs });
        } catch (_) { /* 正在写 */ }
      }
      return out.sort((a, b) => b.at - a.at).slice(0, MAX_CANDIDATES);
    })()
    : codexCandidates(home, now).slice(0, MAX_CANDIDATES);
  for (const candidate of candidates) {
    const events = parseLines(readTail(candidate.file, TAIL_BYTES, Infinity));
    const found = modelOfCodex(events);
    if (!found.model) continue;
    if (projectPath(found.cwd || codexHeader(candidate)?.cwd) !== projectPath(projectRoot)) continue;
    return info('codex', { model: found.model, source: 'codex-rollout', at: candidate.at });
  }
  return null;
}

/**
 * 读一个 harness 在指定项目里最近观察到的模型。读不到返回 null（显式未知）。
 * @param {{ harness:string, projectRoot:string, home?:string, now?:number, dirs?:object }} options
 */
function read(options = {}) {
  const harness = oneLine(options.harness, 20).toLowerCase();
  const projectRoot = typeof options.projectRoot === 'string' ? options.projectRoot.trim() : '';
  if (!HARNESSES.has(harness) || !projectRoot) return null;
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const home = options.home || os.homedir();
  const key = [harness, home, projectRoot, options.dirs ? JSON.stringify(options.dirs) : ''].join('|').toLowerCase();
  const hit = cache.get(key);
  if (hit && now - hit.at < CACHE_MS) return hit.value;
  let value = null;
  try {
    if (harness === 'dsh') value = readDsh({ projectRoot, home, dirs: options.dirs, now });
    else if (harness === 'claude') value = readClaude({ projectRoot, home, dirs: options.dirs, now });
    else if (harness === 'codex') value = readCodex({ projectRoot, home, dirs: options.dirs, now });
  } catch (_) { value = null; }
  if (cache.size >= 32) cache.delete(cache.keys().next().value);
  cache.set(key, { at: now, value });
  return value;
}

/** 观测结果只覆盖对应 harness；observation 缺省时保留宿主默认并显式标「未知」。 */
function applyHosts(hosts, observations) {
  const map = new Map((Array.isArray(observations) ? observations : [])
    .filter((item) => item && item.harness).map((item) => [item.harness, item]));
  return (Array.isArray(hosts) ? hosts : []).filter((host) => host && typeof host === 'object').map((host) => {
    const obs = map.get(host.host);
    const base = {
      ...host,
      harness: host.host,
      harnessLabel: host.harnessLabel || host.label || host.host,
      harnessModel: host.harnessModel || host.model || '',
    };
    if (!obs) {
      return {
        ...base,
        observedModel: '',
        observedModelLabel: '未知',
        observedModelSource: '',
        observedCharacter: '',
        observedAt: '',
      };
    }
    return {
      ...base,
      observedModel: obs.model,
      observedModelLabel: obs.label || modelLabel(obs.model),
      observedModelSource: obs.source || '',
      observedCharacter: obs.character || '',
      observedAt: obs.at || '',
      // 观察到哪个模型就换哪个角色；观察到了但无法映射时留空，不借用别家立绘。
      character: obs.character || '',
    };
  });
}

function clearCache() { cache.clear(); codexHeaders.clear(); }

module.exports = {
  codexSessionProvider,
  CACHE_MS,
  ACTIVE_MS,
  sessionDirName,
  modelLabel,
  info,
  read,
  applyHosts,
  clearCache,
  // 纯函数导出，便于回归测试。
  modelOfDsh,
  modelOfClaude,
  modelOfCodex,
  parseLines,
};
