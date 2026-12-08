'use strict';
// 多模型 agent 工具的「当前模型」读取，供桌宠角色跟随（与 cursor-model 同一套映射规则）。
// WorkBuddy：每条会话在 ~/.workbuddy/workbuddy.db 的 sessions 表里记 model，取最近活跃未删除的一条。
// 元宝（WebView2 的 localStorage leveldb）与 Trae（AI 会话库 ModularData/ai-agent/database.db 加密，
// state.vscdb 的 model_list_map 只有模型目录、无选中标记）都无法可靠读到当前模型——不编造，回落 look。
const fs = require('fs');
const path = require('path');
const { characterForModel, prettyModel } = require('./cursor-model');

const WORKBUDDY_DB = path.join(process.env.USERPROFILE || '', '.workbuddy', 'workbuddy.db');
const MINIMAX_DB = path.join(process.env.USERPROFILE || '', '.minimax', 'v2', 'sqlite', 'runtime-state.sqlite');
const QODER_ROOT = path.join(process.env.USERPROFILE || '', '.qoder-cn', 'projects');
const CACHE_MS = 4000;
// Qoder 会话文件可能很大、变化又不频繁：单独给更长的 TTL，少读盘。
const QODER_CACHE_MS = 30000;
// 只读会话文件尾部：按 256KB → 1MB → 4MB → 16MB 逐级放大，找到就停。
const QODER_TAIL_LIMITS = [256 * 1024, 1024 * 1024, 4 * 1024 * 1024, 16 * 1024 * 1024];
// 真人输入可能落在会话开头（长会话后面全是 assistant 输出）：这一路扫描单独放宽到 64MB，
// 不动 QODER_TAIL_LIMITS，免得把模型扫描的「只读尾部」一起放宽。
const QODER_USER_LIMITS = [...QODER_TAIL_LIMITS, 64 * 1024 * 1024];
// WorkBuddy 自家档位名（算力档，不是厂商模型）：别拿去映射，原样显示
const TIER_RE = /^(?:fast|smart|auto|default)[-_ ]?model$/i;

function readWorkbuddy(dbPath = WORKBUDDY_DB) {
  const fail = (error) => ({ ok: false, model: '', label: '', character: null, auto: true, at: 0, error });
  if (!dbPath || !fs.existsSync(dbPath)) return fail('没找到 WorkBuddy 本地数据');
  let q = null;
  try {
    const { DatabaseSync } = require('node:sqlite');
    q = new DatabaseSync(dbPath, { readOnly: true });
    const row = q.prepare("select model, updated_at from sessions where deleted_at is null and model is not null and model <> '' order by updated_at desc limit 1").get();
    if (!row) return { ok: true, model: '', label: '', character: null, auto: true, at: 0, error: null };
    const model = String(row.model).trim();
    const tier = TIER_RE.test(model);
    return {
      ok: true,
      model,
      label: tier ? model : prettyModel(model),
      character: tier ? null : characterForModel(model, ''),
      auto: tier,
      at: Number(row.updated_at || 0) / 1000,
      error: null,
    };
  } catch (e) {
    return fail(e.message);
  } finally { if (q) { try { q.close(); } catch (_) { /* */ } } }
}

// MiniMax Code：最近一条未归档且非 hidden 的会话，其 extra_data_json.effectiveModel 形如 minimax/MiniMax-M4。
// 与 WorkBuddy 同一套映射：characterForModel 映射角色、prettyModel 出 label；读不到返回 ok:false，不编造模型。
function readMinimax(dbPath = MINIMAX_DB) {
  const fail = (error) => ({ ok: false, model: '', label: '', character: null, auto: false, at: 0, error });
  if (!dbPath || !fs.existsSync(dbPath)) return fail('没找到 MiniMax Code 本地数据');
  let q = null;
  try {
    const { DatabaseSync } = require('node:sqlite');
    q = new DatabaseSync(dbPath, { readOnly: true });
    const row = q.prepare("select extra_data_json, updated_at_ms from local_runtime_sessions where coalesce(archived, 0) = 0 and coalesce(visibility, 'visible') <> 'hidden' and extra_data_json is not null order by updated_at_ms desc limit 1").get();
    if (!row) return { ok: true, model: '', label: '', character: null, auto: false, at: 0, error: null };
    let edj = null;
    try { edj = JSON.parse(String(row.extra_data_json)); } catch (_) { return fail('extra_data_json 不是 JSON'); }
    const model = String((edj && edj.effectiveModel) || '').trim();
    if (!model) return { ok: true, model: '', label: '', character: null, auto: false, at: 0, error: null };
    // effectiveModel 形如 minimax/MiniMax-M4：厂商前缀不进显示名，正文仍按完整 id 映射角色。
    const modelId = model.includes('/') ? model.slice(model.lastIndexOf('/') + 1) : model;
    return {
      ok: true,
      model,
      label: prettyModel(modelId),
      character: characterForModel(model, ''),
      auto: false,
      at: Number(row.updated_at_ms || 0),
      error: null,
    };
  } catch (e) {
    return fail(e.message);
  } finally { if (q) { try { q.close(); } catch (_) { /* */ } } }
}

// Qoder：~/.qoder-cn/projects/<路径编码>/<uuid>.jsonl，Claude Code 同构。
// 本机 message.model 常是 "gfmodel"/runtime-config 的 "auto"，都不是真实模型名：这些值返回
// ok:false，让调用方回落 look（qwen），不要编造模型。只有能映射到角色的真实模型名才 ok:true。
function qoderHumanUser(o) {
  if (!o || o.type !== 'user' || o.isSidechain || Object.prototype.hasOwnProperty.call(o, 'toolUseResult')) return false;
  const c = o.message && o.message.content;
  if (c === undefined || c === null) return true;
  if (typeof c === 'string') return !!c.trim();
  if (!Array.isArray(c) || !c.length) return true;
  return c.some((x) => x && /^(text|input_text)$/.test(String(x.type || '')) && String(x.text || '').trim());
}
function qoderFiles(root) {
  const out = [];
  try {
    for (const p of fs.readdirSync(root, { withFileTypes: true })) {
      if (!p.isDirectory()) continue;
      const dir = path.join(root, p.name);
      let files = [];
      try { files = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { continue; }
      for (const f of files) {
        if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
        const file = path.join(dir, f.name);
        try { out.push({ file, at: fs.statSync(file).mtimeMs }); } catch (_) { /* 正在被删 */ }
      }
    }
  } catch (_) { /* 目录缺失：上层按读不到处理 */ }
  return out.sort((a, b) => b.at - a.at);
}
// 只读文件尾部：从字节中间开始读会截断首行，丢掉它，免得把半个 JSON 当候选。
function readTailText(file, limit) {
  const stat = fs.statSync(file);
  const start = Math.max(0, stat.size - limit);
  const size = stat.size - start;
  if (!size) return '';
  const buf = Buffer.alloc(size);
  const fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, buf, 0, size, start); } finally { fs.closeSync(fd); }
  const text = buf.toString('utf8');
  if (start > 0) {
    const nl = text.indexOf('\n');
    return nl < 0 ? '' : text.slice(nl + 1);
  }
  return text;
}
// 按 stat 缓存真人输入时间：文件没变就不重复读盘（照 providers/qoder.js 的 scanCache 口径）。
const qoderUserCache = new Map();
function qoderLastUser(file) {
  let stat;
  try { stat = fs.statSync(file); } catch (_) { return 0; }
  const cached = qoderUserCache.get(file);
  if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) return cached.at;
  let best = 0;
  for (const limit of QODER_USER_LIMITS) {
    let text = '';
    try { text = readTailText(file, limit); } catch (_) { break; }
    for (const line of text.split(/\r?\n/)) {
      // 大窗口下先滤掉 assistant/工具行，省掉绝大多数 JSON.parse（真人输入行必然含 "user"）。
      if (!line.includes('"user"')) continue;
      let o; try { o = JSON.parse(line); } catch (_) { continue; }
      if (!qoderHumanUser(o)) continue;
      const t = Date.parse(o.timestamp || '');
      if (t > best) best = t;
    }
    if (best || stat.size <= limit) break;
  }
  qoderUserCache.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, at: best });
  return best;
}
function readQoder(root = QODER_ROOT) {
  const fail = (error) => ({ ok: false, model: '', label: '', character: null, auto: false, at: 0, error });
  if (!root || !fs.existsSync(root)) return fail('没找到 Qoder 本地数据');
  const files = qoderFiles(root);
  if (!files.length) return fail('Qoder 还没有会话记录');
  let file = files[0].file, at = 0;
  // 文件 mtime 会被 assistant/工具输出刷新；只在最近几个候选里按真人输入时间挑。
  for (const f of files.slice(0, 8)) {
    const t = qoderLastUser(f.file);
    if (t > at) { at = t; file = f.file; }
  }
  let model = '';
  try {
    // 模型字段在会话尾部：逐级放大尾部窗口，找到最后一条 assistant 就停。
    const stat = fs.statSync(file);
    for (const limit of QODER_TAIL_LIMITS) {
      const lines = readTailText(file, limit).split(/\r?\n/);
      for (let i = lines.length - 1; i >= 0; i--) {
        let o; try { o = JSON.parse(lines[i]); } catch (_) { continue; }
        if (!o || o.type !== 'assistant') continue;
        const m = String((o.message && o.message.model) || '').trim();
        if (m) { model = m; if (!at) at = Date.parse(o.timestamp || '') || 0; break; }
      }
      if (model || stat.size <= limit) break;
    }
  } catch (e) { return fail(e.message); }
  if (!model) return fail('Qoder 会话里没有模型字段');
  if (/^(gfmodel|auto|default)$/i.test(model)) return fail(`Qoder 的模型字段是 ${model}，不是真实模型名`);
  const character = characterForModel(model, '');
  if (!character) return fail(`Qoder 的模型 ${model} 没有可映射的角色`);
  return { ok: true, model, label: prettyModel(model), character, auto: false, at, error: null };
}

const READERS = { workbuddy: readWorkbuddy, 'minimax-code': readMinimax, qoder: readQoder };
const cache = new Map();
const lastGood = new Map();
function readModelFile(file, field) {
  try {
    if (fs.statSync(file).size > 1024 * 1024) throw new Error('模型状态文件超过 1 MB');
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    const value = field ? String(field).split('.').reduce((v,k)=>v?.[k],JSON.parse(text)) : text.trim();
    if (typeof value !== 'string' || !value.trim() || value.length > 256) throw new Error('模型字段必须是长度不超过 256 的非空字符串');
    const model=value.trim(), auto=TIER_RE.test(model)||/^(auto|default)$/i.test(model);
    return {ok:true,model,label:auto?model:prettyModel(model),character:auto?null:characterForModel(model,''),auto,at:fs.statSync(file).mtimeMs};
  } catch(e) { return {ok:false,model:'',label:'',character:null,auto:true,error:e.message}; }
}
function info(agentId, { dbPath, sessionDb, modelFile, modelPath, dir } = {}) {
  const reader = modelFile ? () => readModelFile(modelFile, modelPath) : READERS[agentId];
  if (!reader) return null;
  // Qoder 的会话根就是 agent.dir；其它工具仍按 dbPath/sessionDb 取。
  const db = dbPath || sessionDb || (agentId === 'qoder' ? dir : '');
  const cacheKey = JSON.stringify([agentId, db || '', modelFile || '', modelPath || '']);
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < (agentId === 'qoder' ? QODER_CACHE_MS : CACHE_MS)) return hit.info;
  const next = reader(db);
  // 读失败（工具正写库/锁住）沿用上一次成功结果，避免角色闪动；读到档位名是真实状态，不沿用
  if (next.ok) lastGood.set(cacheKey, next);
  else if (lastGood.has(cacheKey) && !modelFile) { const prev = lastGood.get(cacheKey); cache.set(cacheKey, { at: Date.now(), info: prev }); return prev; }
  cache.set(cacheKey, { at: Date.now(), info: next });
  return next;
}
function resetCache() { cache.clear(); lastGood.clear(); qoderUserCache.clear(); }

module.exports = { info, resetCache, readWorkbuddy, readMinimax, readQoder, readModelFile, WORKBUDDY_DB, MINIMAX_DB, QODER_ROOT };
