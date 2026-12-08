'use strict';

/*
 * ZCode 当前实际模型（只读）。
 *
 * ZCode 把「这一轮用了哪个模型」写在本机 ~/.zcode/cli/db/db.sqlite：
 * message.data 里最新 assistant 消息带 modelId / providerId，session.directory 是项目路径。
 * 桌宠不能把 zcode 固定当成智谱 GLM——那会拿已经用完的免费额度冒充用户正在用的 DeepSeek。
 *
 * 查询边界：
 *   - 先在 session 表按 directory 取最近 N 个会话（session 表只有千行级）；
 *   - 再 join message，按 (session_id, time_created) 索引倒序取 1 条 assistant 消息；
 *   - 不扫 1GB 的 message 全表，不读 part/其它大字段。
 * 读不到、模型不认识、DB 打不开都返回 null；调用方保持原样，不编造额度。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { characterForModel, prettyModel } = require('./cursor-model');

const CACHE_MS = 30 * 1000;
const SESSION_LIMIT = 8;
const DEFAULT_DB = path.join(process.env.USERPROFILE || os.homedir(), '.zcode', 'cli', 'db', 'db.sqlite');

const latestCache = new Map();

function oneLine(value, max) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : text;
}

/**
 * providerId → 第一方厂商。只认能确认的 providerId：中转站（superahhilai、new-provider、UUID…）
 * 即使模型叫 GLM/deepseek/kimi 也只影响立绘，不影响额度归源。
 */
function vendorFromProvider(provider) {
  const text = String(provider || '').toLowerCase();
  if (!text) return null;
  if (text === 'deepseek' || text.startsWith('deepseek:')) return 'deepseek';
  if (text.includes('moonshot') || text.includes('kimi')) return 'kimi';
  if (text.includes('minimax')) return 'minimax';
  if (text === 'zhipu' || text === 'glm' || text === 'zai'
    || text.includes('zhipu') || text.includes('glm') || text.includes('zai')
    || text.includes('bigmodel')) return 'zhipu';
  return null;
}

// ZCode 里 Kimi 的模型名比较杂：kimi-k3 / k3 / kimi-*；characterForModel 只认 kimi/moonshot。
function isKimiModel(bare) {
  return /(^|[-_.:/])(kimi|moonshot)/.test(bare) || /^k3(?=$|[-_.:])/.test(bare);
}

// 只有 ZCode 没记录 providerId 时才允许按模型名推断厂商；有 providerId 就只信 providerId。
function vendorFromModel(bare) {
  if (isKimiModel(bare)) return 'kimi';
  if (/(^|[-_.:/])minimax/.test(bare)) return 'minimax';
  if (/(^|[-_.:/])deepseek/.test(bare)) return 'deepseek';
  if (/(^|[-_.:/])glm/.test(bare) || bare.includes('zhipu') || bare.includes('zai')) return 'zhipu';
  return null;
}

/**
 * modelId/providerId → 桌宠角色与额度厂商。character 仍按模型名映射（中转站下立绘也要对），
 * vendor 只在 providerId 能确认为第一方厂商时才有值，额度路由据此选源。
 */
function mapModel(modelId, providerId) {
  const model = oneLine(modelId, 120);
  if (!model) return null;
  const providerRaw = oneLine(providerId, 120);
  const provider = providerRaw.toLowerCase();
  const bare = model.toLowerCase();
  const vendor = vendorFromProvider(provider);
  if (vendor === 'deepseek') {
    // 返回形状保持不变：面板回归对这条映射做整对象断言。DeepSeek 的 provider 与厂商同值，
    // 额度路由在没有 vendor 字段时按 provider 文本兜底，结论一致。
    return { modelId: model, providerId: providerRaw, provider: 'deepseek', character: 'deepseek', label: 'ZCode · DeepSeek' };
  }
  if (vendor === 'zhipu') {
    return { modelId: model, providerId: providerRaw, provider: 'zhipu', vendor: 'zhipu', character: 'zcode', label: 'ZCode · GLM' };
  }
  if (vendor === 'kimi') {
    return {
      modelId: model,
      providerId: providerRaw,
      provider: 'kimi',
      vendor: 'kimi',
      character: 'kimi',
      label: `ZCode · ${prettyModel(model)}`,
    };
  }
  if (vendor === 'minimax') {
    return {
      modelId: model,
      providerId: providerRaw,
      provider: 'minimax',
      vendor: 'minimax',
      character: 'minimax',
      label: `ZCode · ${prettyModel(model)}`,
    };
  }
  const character = isKimiModel(bare) ? 'kimi' : characterForModel(model, providerRaw);
  if (!character) return null;
  return {
    modelId: model,
    providerId: providerRaw,
    provider,
    // providerId 已知却不是第一方厂商 → vendor:null（中转站/未知，路由不猜厂商）。
    // providerId 缺失时才按模型名兜底，保持旧版「读不到 providerId 也能选源」的行为。
    vendor: provider ? null : vendorFromModel(bare),
    character,
    label: `ZCode · ${prettyModel(model)}`,
  };
}

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

/** ZCode 的模型记录能确认角色，无法证明该轮与 PM 预算使用同一账户。 */
function applyHosts(hosts, mapping) {
  const list = (Array.isArray(hosts) ? hosts : []).filter((host) => asObject(host));
  const map = asObject(mapping);
  if (!map || !map.modelId) return list;
  return list.map((host) => host.host !== 'zcode' ? host : {
    ...host,
    // label 保留旧的「Harness · 模型」复合值给现有消费者；harnessLabel 单独保存 Harness 身份。
    label: map.label,
    harness: host.host,
    harnessLabel: host.harnessLabel || host.label || host.host,
    harnessModel: host.harnessModel || host.model || '',
    observedModel: map.modelId,
    // 悬停卡里的「模型」只放模型名，不能把「ZCode · …」这种 Harness 前缀混进去。
    observedModelLabel: prettyModel(map.modelId).replace(/^Deepseek\b/, 'DeepSeek'),
    observedModelSource: map.source || 'zcode-db',
    observedAt: map.at || '',
    observedCharacter: map.character || '',
    character: map.character || '',
    provider: '',
    model: map.modelId,
    actualModel: map.modelId,
    state: 'unknown',
    headroom: null,
    percent: null,
    note: `ZCode 当前模型 ${map.modelId}`,
    quotaReason: '未绑定额度源',
    free: false,
    costCny: null,
    amountLabel: '',
  });
}

function sqlite() {
  try { return require('node:sqlite'); } catch (_) { return null; }
}

const MODEL_QUERY = `
  select json_extract(m.data, '$.modelId') as modelId,
         json_extract(m.data, '$.providerId') as providerId,
         m.time_created as at
  from message m
  join (
    select id from session
    where directory = ?
    order by time_updated desc
    limit ?
  ) s on s.id = m.session_id
  where json_extract(m.data, '$.role') = 'assistant'
    and json_extract(m.data, '$.modelId') is not null
  order by m.time_created desc
  limit 1`;

// 额度路由没有项目上下文，只需要「最近一轮用的是哪家模型」；仍按最近会话限量取，不扫全表。
const LATEST_QUERY = `
  select json_extract(m.data, '$.modelId') as modelId,
         json_extract(m.data, '$.providerId') as providerId,
         m.time_created as at
  from message m
  join (
    select id from session
    order by time_updated desc
    limit ?
  ) s on s.id = m.session_id
  where json_extract(m.data, '$.role') = 'assistant'
    and json_extract(m.data, '$.modelId') is not null
  order by m.time_created desc
  limit 1`;

// 先沿单个会话的时间索引取最近的行，再解析其中的 JSON。长会话和其他项目不影响读取量。
const RECENT_MESSAGE_QUERY = `
  select json_extract(m.data, ?) as modelId, json_extract(m.data, ?) as providerId, m.time_created as at
  from message m join (
    select rowid as rid from message where session_id = ? order by time_created desc limit 64
  ) recent on recent.rid = m.rowid
  where json_extract(m.data, '$.role') = 'assistant'
  order by m.time_created desc
  limit 1`;

function pathKey(value) {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function physicalDirectory(value) {
  try { return pathKey(fs.realpathSync.native(value)); } catch (_) { return ''; }
}

// 只认精确路径或仍能解析到同一实体的目录。一次探测内，同一路径不重复碰文件系统。
function projectMatch(root, physical) {
  const exact = pathKey(root);
  const matches = new Map([[exact, true]]);
  return directory => {
    if (!directory || !path.isAbsolute(directory)) return false;
    const key = pathKey(directory);
    if (!matches.has(key)) matches.set(key, !!physical && physicalDirectory(directory) === physical);
    return matches.get(key);
  };
}

const DIRECTORY_LIMIT = 128;

function projectSessions(db, root, physical) {
  const limit = SESSION_LIMIT + 1;
  if (!root) return db.prepare('select id, time_updated from session order by time_updated desc limit ?').all(limit);
  // 先保留精确项目。旧名可能是指向新实体的 junction，只有库里记录的旧名才能反查到它。
  const byDirectory = db.prepare('select id, time_updated from session where directory = ? order by time_updated desc limit ?');
  const sessions = byDirectory.all(root, limit);
  const matches = projectMatch(root, physical);
  const directories = db.prepare(`
    select directory, max(time_updated) as newest from session
    where directory != ? group by directory order by newest desc limit ?`).all(root, DIRECTORY_LIMIT + 1);
  let newest = sessions[0]?.time_updated ?? -Infinity;
  for (const [i, row] of directories.entries()) {
    if (row.newest < newest - CACHE_MS) break;
    if (i === DIRECTORY_LIMIT) return null; // 尚未核过的同时间目录可能还有另一条路线。
    if (!matches(row.directory)) continue;
    newest = Math.max(newest, row.newest);
    sessions.push(...byDirectory.all(row.directory, limit));
  }
  return sessions.sort((a, b) => b.time_updated - a.time_updated).slice(0, limit);
}

async function read(options = {}) {
  const root = typeof options.projectRoot === 'string' ? options.projectRoot.trim() : '';
  if (!root) return null;
  const mapping = latest({ ...options, projectRoot: root });
  return mapping?.character ? mapping : null;
}

function clearCache() { latestCache.clear(); }

/**
 * 按项目读取最近的 ZCode/OpenCode 模型；未指定项目才查询最近的全局记录。
 * 缓存 30 秒；DB 缺失/打不开/模型不认识都返回 null，由调用方保守处理。
 * @param {{ home?:string, dbPath?:string, projectRoot?:string, harness?:string, now?:number }} options
 */
function latest(options = {}) {
  const home = typeof options.home === 'string' && options.home ? options.home : (process.env.USERPROFILE || os.homedir());
  const dbPath = options.dbPath || path.join(home, '.zcode', 'cli', 'db', 'db.sqlite');
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const root = options.projectRoot ? path.resolve(options.projectRoot) : '';
  const openCode = options.harness === 'opencode';
  const physical = root ? physicalDirectory(root) : '';
  const key = JSON.stringify([dbPath, physical || root, openCode]);
  const hit = latestCache.get(key);
  if (hit && now - hit.at < CACHE_MS) return hit.value;

  let value = null;
  const mod = sqlite();
  if (mod && fs.existsSync(dbPath)) {
    let db = null;
    try {
      db = new mod.DatabaseSync(dbPath, { readOnly: true });
      db.exec('pragma busy_timeout=25; begin');
      const sessions = projectSessions(db, root, physical);
      const routes = new Set();
      const providerPath = openCode ? '$.providerID' : '$.providerId';
      const modelPath = openCode ? '$.modelID' : '$.modelId';
      const messageOf = db.prepare(RECENT_MESSAGE_QUERY);
      let row = null;
      for (const session of sessions || []) {
        if (sessions[0].time_updated - session.time_updated > CACHE_MS) break;
        const message = messageOf.get(modelPath, providerPath, session.id);
        routes.add(message?.providerId || '');
        if (message && (!row || message.at > row.at)) row = message;
      }
      if (!sessions || routes.size > 1 || (sessions.length > SESSION_LIMIT && sessions[0].time_updated - sessions.at(-1).time_updated <= CACHE_MS)) {
        row = null;
        value = { ambiguous: true };
      }
      if (row && row.modelId) {
        const mapping = mapModel(row.modelId, row.providerId) || (row.providerId ? { modelId: row.modelId, providerId: row.providerId } : null);
        if (mapping) value = { ...mapping, at: Number.isFinite(row.at) ? new Date(row.at).toISOString() : '', source: 'zcode-db' };
      }
    } catch (_) {
      value = null;
    } finally {
      if (db) { try { db.close(); } catch (_) { /* 只读句柄关不掉不影响结果 */ } }
    }
  }
  latestCache.set(key, { at: now, value });
  return value;
}

// owner/PID 只标识打开的客户端。值守还需要未结束的 assistant 消息及最近的原生执行事件。
const EXECUTION_FRESH_MS = 5 * 60_000;
const PRESENCE_LIMIT = 256;

function currentPart(part, now) {
  if (!part) return false;
  let at = part.created;
  if (part.type !== 'step-start') {
    const streaming = (part.type === 'reasoning' || part.type === 'text') && part.end == null;
    const tool = part.type === 'tool' && part.status === 'running' && part.toolEnd == null;
    const start = tool ? part.toolStart : part.start;
    if ((!tool && !streaming) || !Number.isFinite(start) || start <= 0 || start > now) return false;
    at = part.updated;
    if (at < start) return false;
  }
  return Number.isFinite(at) && at > 0 && at <= now && now - at <= EXECUTION_FRESH_MS;
}

function ownerAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; } catch (_) { return false; }
}

/** 同步只读探测。对未记录开始/结束事件的宿主不猜测，对关闭的会话不缓存阳性结果。 */
function runningHosts({ home = os.homedir(), zcodeDir, projectRoot, now = Date.now() } = {}) {
  const mod = sqlite();
  const dbPath = path.join(zcodeDir || path.join(home, '.zcode'), 'cli', 'db', 'db.sqlite');
  if (!mod || !fs.existsSync(dbPath)) return [];
  const root = projectRoot ? path.resolve(projectRoot) : '';
  let db;
  try {
    db = new mod.DatabaseSync(dbPath, { readOnly: true });
    db.exec('pragma busy_timeout=25; begin');
    // 先取有界 presence，再按 session 主键取目录。排最近会话只排序这些小行，永不排序 message/part 的 JSON。
    const candidates = db.prepare(`
      with owners as materialized (
        select session_id, process_id from session_runtime_presence order by rowid desc limit ?
      )
      select s.id, s.directory, owners.process_id as pid from owners
      join session s on s.id = owners.session_id
      where s.time_deleted is null and s.time_archived is null
      order by s.time_updated desc`).all(PRESENCE_LIMIT);
    const matches = root ? projectMatch(root, physicalDirectory(root)) : () => true;
    const sessions = new Map();
    for (const row of candidates) {
      if (!matches(row.directory)) continue;
      if (!sessions.has(row.id)) {
        if (sessions.size >= SESSION_LIMIT) continue;
        sessions.set(row.id, []);
      }
      sessions.get(row.id).push(row.pid);
    }
    // session 最近一条（包括 user）才可能是当前请求。固定索引让缺索引旧库直接降级，
    // 避免在轮询中扫描整张 message/part；仅解析有界大小的一条 JSON。
    const message = db.prepare(`
      select id, case when octet_length(data) <= 262144 and json_valid(data) then
        json_extract(data,'$.role') = 'assistant' and json_type(data,'$.time.created') = 'integer'
        and json_extract(data,'$.time.created') between 1 and ?
        and json_extract(data,'$.time.completed') is null and json_extract(data,'$.finish') is null
        and json_extract(data,'$.error') is null end as open
      from message indexed by message_session_time_created_id_idx where session_id = ?
      order by time_created desc, id desc limit 1`);
    const latestPart = db.prepare(`
      with latest as materialized (
        select time_created, time_updated, case when octet_length(data) <= 524288 and json_valid(data) then data end as d
        from part indexed by part_message_sequence_idx where message_id = ?
        order by sequence desc, time_created desc, id desc limit 1
      )
      select time_created as created, time_updated as updated, json_extract(d,'$.type') as type,
        json_extract(d,'$.state.status') as status, json_extract(d,'$.state.time.start') as toolStart,
        json_extract(d,'$.state.time.end') as toolEnd, json_extract(d,'$.time.start') as start,
        json_extract(d,'$.time.end') as end from latest`);
    for (const [id, pids] of sessions) {
      const latest = message.get(now, id);
      if (latest?.open && currentPart(latestPart.get(latest.id), now) && pids.some(ownerAlive)) return ['zcode'];
    }
  } catch (_) {
    // 数据库忙、schema 不支持或记录不完整时，值守不补头像。
  } finally {
    if (db) { try { db.close(); } catch (_) { /* 只读连接 */ } }
  }
  return [];
}

module.exports = { DEFAULT_DB, CACHE_MS, SESSION_LIMIT, MODEL_QUERY, LATEST_QUERY, mapModel, applyHosts, read, latest, runningHosts, clearCache };
