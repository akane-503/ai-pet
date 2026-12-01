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

const cache = new Map();

function oneLine(value, max) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : text;
}

/**
 * modelId/providerId → 桌宠角色与额度来源。deepseek 和智谱是 ZCode 的两条主路径，
 * 其余交给 cursor-model 的 characterForModel（ZCode 里也会用 Claude / GPT / Gemini）。
 */
function mapModel(modelId, providerId) {
  const model = oneLine(modelId, 120);
  if (!model) return null;
  const providerRaw = oneLine(providerId, 120);
  const provider = providerRaw.toLowerCase();
  const bare = model.toLowerCase();
  if (provider === 'deepseek' || provider.startsWith('deepseek:') || /(^|[-_.:/])deepseek/.test(bare)) {
    return { modelId: model, providerId: providerRaw, provider: 'deepseek', character: 'deepseek', label: 'ZCode · DeepSeek' };
  }
  if (/zhipu|z\.ai|zai|glm/.test(provider) || /(^|[-_.:/])glm|zhipu|zai/.test(bare)) {
    return { modelId: model, providerId: providerRaw, provider: 'zhipu', character: 'zcode', label: 'ZCode · GLM' };
  }
  const character = characterForModel(model, providerRaw);
  if (!character) return null;
  return {
    modelId: model,
    providerId: providerRaw,
    provider,
    character,
    label: `ZCode · ${prettyModel(model)}`,
  };
}

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

/**
 * 把 radar.hosts 里的 zcode 条目换成实际模型的角色/额度来源：
 *   - 角色与 label 用映射结果；
 *   - 额度从「同 provider 的宿主」取（ZCode+DeepSeek → dsh 的 DeepSeek 余额）；
 *   - 找不到来源就置未知，绝不沿用智谱的旧额度。
 * 纯函数，返回新数组；mapping 为空时原样返回。
 */
function applyHosts(hosts, mapping) {
  const list = (Array.isArray(hosts) ? hosts : []).filter((host) => asObject(host));
  const map = asObject(mapping);
  if (!map || !map.character || !map.modelId) return list;
  let index = list.findIndex((host) => host.host === 'zcode');
  if (index < 0) index = list.findIndex((host) => host.provider === 'zhipu' || host.provider === 'zai');
  if (index < 0) return list;
  const target = list[index];
  const donor = target.provider === map.provider
    ? target
    : list.find((host) => host.host !== target.host && host.provider === map.provider) || null;
  const next = {
    ...target,
    label: map.label,
    character: map.character,
    provider: map.provider,
    model: map.modelId,
    actualModel: map.modelId,
  };
  if (donor) {
    next.state = donor.state;
    next.headroom = donor.headroom;
    next.percent = donor.percent;
    next.note = donor.note;
    next.free = donor.free;
    next.costCny = donor.costCny;
    const balance = /余额\s*([0-9]+(?:\.[0-9]+)?)\s*(CNY|USD)/i.exec(donor.note || '');
    next.amountLabel = balance ? (balance[2].toUpperCase() === 'USD' ? '$' : '¥') + balance[1] : '';
  } else {
    next.state = 'unknown';
    next.headroom = null;
    next.percent = null;
    next.note = `ZCode 当前模型 ${map.modelId}`;
    next.free = false;
    next.costCny = null;
    next.amountLabel = '';
  }
  return list.map((host, at) => (at === index ? next : host));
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

/**
 * 读当前项目最新 assistant 消息的模型。缓存 30 秒；失败/无模型返回 null。
 * @param {{ projectRoot:string, dbPath?:string, now?:number }} options
 */
async function read(options = {}) {
  const root = typeof options.projectRoot === 'string' ? options.projectRoot.trim() : '';
  if (!root) return null;
  const dbPath = options.dbPath || DEFAULT_DB;
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const key = `${dbPath.toLowerCase()}|${path.resolve(root).toLowerCase()}`;
  const hit = cache.get(key);
  if (hit && now - hit.at < CACHE_MS) return hit.value;

  let value = null;
  const mod = sqlite();
  if (mod && fs.existsSync(dbPath)) {
    let db = null;
    try {
      db = new mod.DatabaseSync(dbPath, { readOnly: true });
      const row = db.prepare(MODEL_QUERY).get(path.resolve(root), SESSION_LIMIT);
      if (row && row.modelId) {
        const mapping = mapModel(row.modelId, row.providerId);
        if (mapping) value = { ...mapping, at: Number.isFinite(row.at) ? new Date(row.at).toISOString() : '', source: 'zcode-db' };
      }
    } catch (_) {
      value = null;
    } finally {
      if (db) { try { db.close(); } catch (_) { /* 只读句柄关不掉不影响结果 */ } }
    }
  }
  cache.set(key, { at: now, value });
  return value;
}

function clearCache() { cache.clear(); }

module.exports = { DEFAULT_DB, CACHE_MS, SESSION_LIMIT, MODEL_QUERY, mapModel, applyHosts, read, clearCache };
