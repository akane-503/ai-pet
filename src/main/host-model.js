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

function clearCache() { cache.clear(); latestCache.clear(); }

/**
 * 读本机最近一轮 ZCode 模型（不限定项目）。额度路由在 10 秒轮询里调用，
 * 缓存 30 秒；DB 缺失/打不开/模型不认识都返回 null，由调用方保守处理。
 * @param {{ home?:string, dbPath?:string, now?:number }} options
 */
function latest(options = {}) {
  const home = typeof options.home === 'string' && options.home ? options.home : (process.env.USERPROFILE || os.homedir());
  const dbPath = options.dbPath || path.join(home, '.zcode', 'cli', 'db', 'db.sqlite');
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const key = dbPath.toLowerCase();
  const hit = latestCache.get(key);
  if (hit && now - hit.at < CACHE_MS) return hit.value;

  let value = null;
  const mod = sqlite();
  if (mod && fs.existsSync(dbPath)) {
    let db = null;
    try {
      db = new mod.DatabaseSync(dbPath, { readOnly: true });
      const row = db.prepare(LATEST_QUERY).get(SESSION_LIMIT);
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
  latestCache.set(key, { at: now, value });
  return value;
}

module.exports = { DEFAULT_DB, CACHE_MS, SESSION_LIMIT, MODEL_QUERY, LATEST_QUERY, mapModel, applyHosts, read, latest, clearCache };
