'use strict';
// 从本机已有配置里发现凭据（只在本机读取，用于首次自动填充；用户可在设置里覆盖）
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { AGENT_PRESETS, defaultConfig } = require('./config');
const ccUsage = require('./cc-switch-usage');

const HOME = process.env.USERPROFILE || '';
function readText(p) { try { return fs.readFileSync(p, 'utf8'); } catch (_) { return ''; } }
function readJson(p) { try { return JSON.parse(readText(p)); } catch (_) { return null; } }
function exists(p) { try { return fs.existsSync(p); } catch (_) { return false; } }

function findDeepSeekKey() {
  const cands = [];
  const j = readJson(path.join(HOME, '.codex', 'big-fish-pet', 'deepseek-credentials.json'));
  if (j) { const k = j.apiKey || j.api_key || j.DEEPSEEK_API_KEY || j.key; if (k) cands.push({ key: k, from: '旧大肥鱼 deepseek-credentials.json' }); }
  for (const f of ['deepseek.config.toml', 'config.toml']) {
    const t = readText(path.join(HOME, '.codex', f));
    const m = /(?:DEEPSEEK_API_KEY|api_key)\s*=\s*["']?(sk-[A-Za-z0-9]{20,})/.exec(t);
    if (m) cands.push({ key: m[1], from: '~/.codex/' + f });
  }
  if (process.env.DEEPSEEK_API_KEY) cands.push({ key: process.env.DEEPSEEK_API_KEY, from: '环境变量' });
  const ds = readJson(path.join(HOME, '.dsh', 'credentials.json'));
  if (ds && ds.DEEPSEEK_API_KEY) cands.push({ key: ds.DEEPSEEK_API_KEY, from: '~/.dsh/credentials.json' });
  return cands;
}

function claudeSettingsCandidates() {
  const dirs = [path.join(HOME, '.claude')];
  const cc = readJson(path.join(HOME, '.cc-switch', 'settings.json'));
  if (cc && cc.claudeConfigDir) dirs.push(cc.claudeConfigDir);
  const out = [];
  for (const d of dirs) {
    const s = readJson(path.join(d, 'settings.json'));
    const env = s && s.env;
    if (env && env.ANTHROPIC_BASE_URL && (env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY)) {
      out.push({ baseUrl: env.ANTHROPIC_BASE_URL, apiKey: env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY, model: env.ANTHROPIC_MODEL || null, from: path.join(d, 'settings.json') });
    }
  }
  return out;
}

// ZCode（智谱桌面 agent）自己的 provider 配置里有 Z.ai / bigmodel 的 API Key
function zcodeCandidates() {
  const j = readJson(path.join(HOME, '.zcode', 'v2', 'config.json'));
  const out = [];
  const provs = (j && j.provider) || {};
  for (const [id, p] of Object.entries(provs)) {
    const o = (p && p.options) || {};
    if (!o.apiKey || !o.baseURL) continue;
    const u = String(o.baseURL).toLowerCase();
    if (!(u.includes('z.ai') || u.includes('bigmodel'))) continue;
    out.push({ baseUrl: u.includes('bigmodel') ? 'https://open.bigmodel.cn' : 'https://api.z.ai', apiKey: o.apiKey, from: 'ZCode ' + (p.name || id), planKey: u.includes('zcode-plan') });
  }
  const seen = new Set();
  return out.filter((c) => { const k = c.baseUrl + '|' + c.apiKey; if (seen.has(k)) return false; seen.add(k); return true; });
}

// Gemini CLI 走中转站时，地址和 Key 在 ~/.gemini/.env（官方 OAuth 则只有 oauth_creds.json）
function geminiCandidates() {
  const env = require('./providers/gemini').readEnvFile(path.join(HOME, '.gemini', '.env'));
  const baseUrl = env.GOOGLE_GEMINI_BASE_URL || env.GEMINI_BASE_URL || '';
  const apiKey = env.GEMINI_API_KEY || env.GOOGLE_API_KEY || '';
  if (!baseUrl || /googleapis\.com/i.test(baseUrl)) return [];
  return [{ baseUrl, apiKey, from: '~/.gemini/.env' }];
}

// ZCode 的 providerRules 里也可能配了 Kimi API（moonshot-kimi / kimi-code-*）。
// 只取 base/Key 供「填入」，不打印 Key；识别逻辑与启动补种共用 providers/moonshot。
function kimiCandidates() {
  try {
    const found = require('./providers/moonshot').detectFromZcode({ home: HOME });
    return found ? [{ baseUrl: found.baseUrl, apiKey: found.apiKey, from: found.from || 'ZCode Kimi API' }] : [];
  } catch (_) { return []; }
}

// ZCode 的 providerRules 里也可能配了 MiniMax（minimax-m-plan-* 订阅 / 普通按量 API）。
// 只取 base/Key/auth 供「填入」，不打印 Key；识别逻辑与启动补种共用 providers/minimax。
function minimaxCandidates() {
  try {
    const found = require('./providers/minimax').detectFromZcode({ home: HOME });
    const list = Array.isArray(found) ? found : found ? [found] : [];
    return list.map((item) => ({
      baseUrl: item.baseUrl, apiKey: item.apiKey, auth: item.auth, from: item.from || 'ZCode MiniMax',
    }));
  } catch (_) { return []; }
}

function classify(baseUrl) {
  const u = String(baseUrl || '').toLowerCase();
  if (u.includes('bigmodel.cn') || u.includes('z.ai')) return 'zhipu';
  if (u.includes('api.deepseek.com')) return 'deepseek';
  if (u.includes('api.anthropic.com') || u.includes('api.openai.com')) return 'official';
  return 'newapi';
}

function antigravityDetected(isInstalled) {
  const preset = AGENT_PRESETS.find(p => p.id === 'antigravity');
  return !!preset && (exists(preset.sessionDb) || !!isInstalled?.(preset));
}

function scan(opts = {}) {
  const ccRows = ccUsage.discover(HOME);
  const configuredUsage = ccRows.filter((r) => r.adapter === ccUsage.ADAPTER);
  const relays = [...claudeSettingsCandidates(), ...ccRows.filter((r) => !r.adapter)];
  return {
    deepseek: findDeepSeekKey(),
    relays: [
      ...configuredUsage,
      ...relays.map((r) => ({ ...r, type: classify(r.baseUrl) })),
      ...zcodeCandidates().map((r) => ({ ...r, type: 'zhipu' })),
      ...geminiCandidates().map((r) => ({ ...r, type: 'gemini' })),
      ...kimiCandidates().map((r) => ({ ...r, type: 'moonshot' })),
      ...minimaxCandidates().map((r) => ({ ...r, type: 'minimax' })),
    ],
    antigravity: antigravityDetected(opts.isInstalled),
    codexAuth: exists(path.join(HOME, '.codex', 'auth.json')),
    claudeCreds: require('./activity').detectClaudeDirs({}).map((d) => path.join(d, '.credentials.json')).filter(exists),
    geminiCreds: exists(path.join(HOME, '.gemini', 'oauth_creds.json')),
  };
}

// ---------- 导入计划 ----------
// 扫描只回答「本机有什么」；buildPlan 对照当前配置回答「哪些该导入、现在是什么状态」。
// 计划项只带给人看的元信息（不含 Key）；applyPlan 再按 id 重新扫描取回写入载荷。
// 用户目录下的 Roaming 目录按 USERPROFILE 推：证据脚本把 USERPROFILE 指向临时假用户时，
// APPDATA 可能还是真实用户，直接读 APPDATA 会碰到真实凭据。
function roamingDir() {
  if (!HOME) return process.env.APPDATA || '';
  return path.join(HOME, 'AppData', 'Roaming');
}
const CURSOR_DB = path.join(roamingDir(), 'Cursor', 'User', 'globalStorage', 'state.vscdb');
const KIMI_AGENT_DIR = path.join(roamingDir(), 'kimi-desktop', 'kimi-agent');
const DEFAULT_CODEX_AUTH = path.join(HOME, '.codex', 'auth.json');
const DEFAULT_CLAUDE_CRED = path.join(HOME, '.claude', '.credentials.json');
const DEFAULT_GEMINI_CRED = path.join(HOME, '.gemini', 'oauth_creds.json');

// 内置服务商的稳定 id：用来识别「用户删过的账号」，也作为新账号缺省槽位。
const DEFAULT_PROVIDER_ID = {
  deepseek: 'deepseek', zhipu: 'zhipu', moonshot: 'kimi-api',
  antigravity: 'antigravity', codex: 'codex', 'claude-oauth': 'claude-oauth', gemini: 'gemini', cursor: 'cursor', kimi: 'kimi',
};

function digest(value) { return crypto.createHash('sha1').update(String(value || '')).digest('hex'); }
// id = 类型 + 地址 + 凭据指纹 的短哈希：两次扫描之间稳定，且不含 Key 明文。
function planId(kind, type, address, credential) {
  return digest([kind, type, address || '', digest(credential || '')].join('|')).slice(0, 12);
}
function samePath(a, b) { return path.resolve(String(a || '')).toLowerCase() === path.resolve(String(b || '')).toLowerCase(); }

function defaultProviderId(item) {
  if (item.type === 'minimax') return item.auth === 'api' ? '' : 'minimax-plan';
  return DEFAULT_PROVIDER_ID[item.type] || '';
}

// 「填入」的复用规则（原 settings.js 的唯一实现）：同类型、同地址、同读取方式的账号复用。
function keyAccountMatches(p, payload) {
  return !!p && p.type === payload.type
    && (!payload.baseUrl || !p.baseUrl || p.baseUrl === payload.baseUrl)
    && (!payload.auth || !p.auth || p.auth === payload.auth);
}

function configuredUsageMatch(providers, seed) {
  const matches = providers.filter((provider) => provider && ccUsage.sameAccount(provider, seed));
  const imported = matches.find((provider) => provider.type === 'custom' && provider.adapter === ccUsage.ADAPTER);
  if (imported) return imported;
  const legacy = matches.filter((provider) => ['newapi', 'openai'].includes(provider.type)
    && !provider.adapter && !provider.accessToken && !provider.userId);
  return legacy.length === 1 ? legacy[0] : null;
}

function loginAccountPath(type, p) {
  if (type === 'codex') return p.authPath || DEFAULT_CODEX_AUTH;
  if (type === 'claude-oauth') return p.credentialsPath || DEFAULT_CLAUDE_CRED;
  if (type === 'gemini') return p.credentialsPath || DEFAULT_GEMINI_CRED;
  if (type === 'cursor') return p.dbPath || CURSOR_DB;
  if (type === 'kimi') return p.agentDir || KIMI_AGENT_DIR;
  return '';
}
function loginAccountMatches(p, payload) {
  if (!p || p.type !== payload.type) return false;
  if (p.type === 'antigravity') return true; // The desktop client supplies a single active local account.
  // Gemini 中转站是 Key 类条目，不能当成本机登录
  if (payload.type === 'gemini' && (p.baseUrl || p.apiKey)) return false;
  return samePath(loginAccountPath(payload.type, p), payload.path);
}

// 出厂模板（全新安装里 enabled:false 的默认条目）还没有真正「用上」这份登录凭据：
// 首次启动可以把它当作可导入；用户自己停用过的账号（字段被改过）不再自动启用。
function isPristineLoginDefault(p, type) {
  if (!p || p.enabled) return false;
  const def = defaultConfig().providers.find((d) => d.type === type);
  if (!def) return false;
  const fields = { codex: ['authPath', 'codexHome'], 'claude-oauth': ['credentialsPath'], gemini: ['credentialsPath', 'auth'], cursor: ['dbPath'], kimi: ['agentDir'] }[type] || [];
  return fields.every((f) => String(p[f] || '') === String(def[f] || ''));
}

function loginSeeds(scanned) {
  const out = [];
  if (scanned.antigravity) {
    out.push({ type: 'antigravity', name: 'Antigravity', source: '本机 Antigravity', path: '',
      apply: { type: 'antigravity' } });
  }
  if (scanned.codexAuth) {
    out.push({ type: 'codex', name: 'Codex 登录', source: '~/.codex/auth.json', path: DEFAULT_CODEX_AUTH,
      apply: { type: 'codex', authPath: DEFAULT_CODEX_AUTH, codexHome: path.dirname(DEFAULT_CODEX_AUTH) } });
  }
  for (const cred of scanned.claudeCreds || []) {
    out.push({ type: 'claude-oauth', name: 'Claude 订阅', source: cred, path: cred, apply: { type: 'claude-oauth', credentialsPath: cred } });
  }
  if (scanned.geminiCreds) {
    out.push({ type: 'gemini', name: 'Gemini CLI 登录', source: '~/.gemini/oauth_creds.json', path: DEFAULT_GEMINI_CRED,
      apply: { type: 'gemini', auth: 'oauth', credentialsPath: DEFAULT_GEMINI_CRED } });
  }
  if (exists(CURSOR_DB)) {
    out.push({ type: 'cursor', name: 'Cursor 登录', source: path.join('AppData', 'Roaming', 'Cursor', 'User', 'globalStorage', 'state.vscdb'), path: CURSOR_DB,
      apply: { type: 'cursor', dbPath: CURSOR_DB } });
  }
  if (exists(KIMI_AGENT_DIR)) {
    out.push({ type: 'kimi', name: 'Kimi 桌面版', source: path.join('AppData', 'Roaming', 'kimi-desktop', 'kimi-agent'), path: KIMI_AGENT_DIR,
      apply: { type: 'kimi', agentDir: KIMI_AGENT_DIR } });
  }
  return out;
}

function stateNote(state) {
  if (state === 'imported') return '已导入且启用中';
  if (state === 'off') return '已有账号，当前已停用';
  if (state === 'conflict') return '已有账号用的是另一个 Key，没有改动';
  return '可导入并启用';
}

function relayName(type, auth) {
  if (type === 'zhipu') return 'GLM';
  if (type === 'newapi') return '中转站';
  if (type === 'gemini') return 'Gemini 中转站';
  if (type === 'moonshot') return 'Kimi API';
  if (type === 'minimax') return auth === 'api' ? 'MiniMax API' : 'MiniMax M Plan';
  if (type === 'deepseek') return 'DeepSeek';
  return type;
}

// 扫描 + 对照配置，产出计划项与写入载荷（载荷只在主进程内使用，不进摘要）。
function collect(cfg, opts = {}) {
  const data = cfg && cfg.data ? cfg.data : (cfg || {});
  const providers = Array.isArray(data.providers) ? data.providers : [];
  const seen = Array.isArray(data.providersSeen) ? data.providersSeen : [];
  const off = new Set(Array.isArray(data.providersOff) ? data.providersOff : []);
  const agentList = Array.isArray(data.agents) ? data.agents : [];
  const scanned = opts.scan || scan(opts);
  const presets = Array.isArray(opts.presets) ? opts.presets : AGENT_PRESETS;
  const isInstalled = typeof opts.isInstalled === 'function' ? opts.isInstalled : () => false;
  const items = [];
  const payloads = new Map();
  const usedIds = new Set();
  // 用户删过的内置账号不复活：id 记在 providersSeen 里、但 providers 里已经没有。
  const removed = (id) => !!id && seen.includes(id) && !providers.some((p) => p && p.id === id);

  const push = (item, payload) => {
    usedIds.add(item.id);
    if (payload) payloads.set(item.id, payload);
    items.push(item);
  };

  const keySeeds = [];
  for (const d of scanned.deepseek || []) {
    keySeeds.push({ type: 'deepseek', baseUrl: '', apiKey: d.key, auth: '', source: d.from || '本机' });
  }
  const configuredUsage = (scanned.relays || []).filter((r) => r.adapter === ccUsage.ADAPTER
    && ccUsage.validEndpoint(r.baseUrl, r.usageUrl)).sort((a, b) => Number(!!b.usageCurrency) - Number(!!a.usageCurrency));
  const usageAccounts = new Map();
  for (const seed of configuredUsage) {
    const id = planId('key', ccUsage.ADAPTER, new URL(seed.usageUrl).href, seed.apiKey);
    if (usageAccounts.has(id)) continue;
    const match = configuredUsageMatch(providers, seed);
    const stableId = 'ccswitch-' + id;
    if (!match && (removed(stableId) || off.has(stableId))) continue;
    // Preserve an existing route URL when adding a query to that same account.
    const baseUrl = match?.baseUrl || seed.baseUrl;
    const host = new URL(baseUrl).hostname;
    const label = '中转站余额 · ' + host;
    usageAccounts.set(id, { seed, match, stableId, baseUrl, label });
  }

  const usageAccountIds = new Set();
  const usedNames = new Set(providers.map((provider) => provider?.name).filter(Boolean));
  const accountsByLabel = new Map();
  for (const { label } of usageAccounts.values()) accountsByLabel.set(label, (accountsByLabel.get(label) || 0) + 1);
  // Sort by opaque plan ID so a changed SQLite row order cannot change numbering.
  for (const [id, { seed, match, stableId, baseUrl, label }] of [...usageAccounts].sort(([a], [b]) => a.localeCompare(b))) {
    const target = match ? match.id : stableId;
    const apply = { type: 'custom', adapter: ccUsage.ADAPTER, baseUrl, apiKey: seed.apiKey, usageUrl: seed.usageUrl, usageCurrency: seed.usageCurrency || null };
    const several = accountsByLabel.get(label) > 1;
    const generated = match?.id === stableId && (match.name === label || match.name === match.usageDefaultName);
    let name = match?.name || label;
    if (!match || generated) {
      if (several && name === label) {
        let number = 1;
        while (usedNames.has(label + '（' + number + '）')) number += 1;
        name = label + '（' + number + '）';
        usedNames.add(name);
      } else if (!several) {
        name = label;
      }
      if (!match || name !== match.name) {
        apply.name = name;
        apply.usageDefaultName = name;
      }
    }
    const unchanged = match && Object.entries(apply).every(([key, value]) => match[key] === value);
    const state = match && (!match.enabled || off.has(match.id)) ? 'off'
      : (unchanged ? 'imported' : 'importable');
    usageAccountIds.add(target);
    push({ id, kind: 'key', type: 'custom', name, source: 'CC Switch', state, providerId: target, note: stateNote(state) }, apply);
  }

  for (const r of scanned.relays || []) {
    if (r.adapter || (opts.automatic && r.manualOnly) || configuredUsage.some((seed) => ccUsage.sameAccount(seed, r))) continue;
    const type = r.type === 'official' ? 'newapi' : r.type;
    keySeeds.push({ type, baseUrl: r.baseUrl || '', apiKey: r.apiKey || '', auth: r.auth || '', source: r.from || '本机' });
  }
  for (const seed of keySeeds) {
    const id = planId('key', seed.type, seed.baseUrl, seed.apiKey);
    if (usedIds.has(id)) continue;
    const match = providers.find((p) => keyAccountMatches(p, seed)) || null;
    const target = match ? match.id : defaultProviderId(seed);
    if (usageAccountIds.has(target) && match && ccUsage.sameAccount(match, seed)) continue;
    if (!match && removed(target)) continue;
    const holds = !!match && String(match.apiKey || '') === String(seed.apiKey || '');
    // 同一槽位（同类型、同地址或一方为空）已经是另一个 Key：不是「可导入」，是冲突。
    // 一键导入绝不能静默换掉用户正在用的 Key；只有用户对单项明确 replace 才替换。
    const state = holds ? (match.enabled ? 'imported' : 'off')
      : (match && String(match.apiKey || '') ? 'conflict' : 'importable');
    const name = seed.type === 'deepseek' ? 'DeepSeek Key' : relayName(seed.type, seed.auth);
    push({ id, kind: 'key', type: seed.type, name, source: seed.source, state, providerId: target, note: stateNote(state) },
      { type: seed.type, baseUrl: seed.baseUrl, apiKey: seed.apiKey, auth: seed.auth });
  }

  for (const seed of loginSeeds(scanned)) {
    const id = planId('login', seed.type, '', seed.path);
    if (usedIds.has(id)) continue;
    const match = providers.find((p) => loginAccountMatches(p, seed)) || null;
    const target = match ? match.id : defaultProviderId(seed);
    if (!match && (removed(target) || off.has(target))) continue;
    if (seed.type === 'antigravity' && !match && (providers.some(p => p?.id === target)
      || (data.agentsSeen?.includes(target) && !agentList.some(a => a?.id === target)))) continue;
    let state = 'importable';
    if (match) state = off.has(target) ? 'off' : match.enabled ? 'imported' : (isPristineLoginDefault(match, seed.type) ? 'importable' : 'off');
    push({ id, kind: 'login', type: seed.type, name: seed.name, source: seed.source, state, providerId: target, note: stateNote(state) },
      { type: seed.type, path: seed.path, apply: seed.apply });
  }

  for (const preset of presets) {
    if (!preset || !preset.id) continue;
    if (agentList.some((a) => a && a.id === preset.id)) continue;
    if (!isInstalled(preset)) continue;
    const id = planId('agent', 'agent', '', preset.id);
    if (usedIds.has(id)) continue;
    push({ id, kind: 'agent', type: 'agent', name: preset.name || preset.id, source: '本机已安装', state: 'importable', providerId: preset.id, note: '可加入工具列表' }, { kind: 'agent', preset });
  }

  return { items, payloads };
}

// 导入计划：每项 { id, kind, type, name, source, state, providerId, note }，不含任何 Key。
function buildPlan(cfg, opts = {}) {
  return collect(cfg, opts).items;
}

function nextAccountId(providers, type) {
  const base = type + '-' + Date.now().toString(36);
  let id = base;
  let n = 2;
  while (providers.some((p) => p && p.id === id)) { id = base + '-' + n; n += 1; }
  return id;
}

// 把选中的计划项写进配置。规则与设置页「填入」等价（唯一实现）：
// 同类型/同地址/同读取方式复用账号，否则新建并启用；中转站名字带地址；GLM 去掉 /api 后缀；
// MiniMax 补 auth，按量时 lowBalance 用 5。overwrite:false 时绝不覆盖账号里已有的别的 Key。
// overwrite:false 时冲突项记进 skipped（绝不覆盖）；返回 { added, updated, skipped }。
function applyPlan(ids, opts = {}) {
  const data = opts.config && opts.config.data ? opts.config.data : opts.config;
  if (!data || typeof data !== 'object') throw new Error('applyPlan 需要配置对象');
  const overwrite = !!opts.overwrite;
  const wanted = new Set((Array.isArray(ids) ? ids : []).filter((x) => typeof x === 'string'));
  const added = [];
  const updated = [];
  const skipped = [];
  if (!wanted.size) return { added, updated, skipped };
  const { items, payloads } = collect(data, opts);
  const byId = new Map(items.map((i) => [i.id, i]));
  const providers = Array.isArray(data.providers) ? data.providers : (data.providers = []);
  let meta = {};
  try { meta = require('./providers').TYPE_META || {}; } catch (_) { meta = {}; }

  for (const id of wanted) {
    const item = byId.get(id);
    const payload = payloads.get(id);
    if (!item || !payload) continue;
    if (item.state === 'imported') continue;

    if (item.kind === 'agent') {
      data.agents = Array.isArray(data.agents) ? data.agents : [];
      if (data.agents.some((a) => a && a.id === item.providerId)) continue;
      data.agents.push({ ...payload.preset });
      added.push(item.providerId);
      continue;
    }

    if (item.kind === 'login') {
      // 已有账号但被停用：不偷偷启用；只有「还没有账号」或出厂模板才新建/启用。
      if (item.state === 'off') continue;
      const existing = providers.find((p) => loginAccountMatches(p, payload));
      if (existing) {
        const before = JSON.stringify(existing);
        Object.assign(existing, payload.apply, { enabled: true });
        if (JSON.stringify(existing) !== before) updated.push(existing.id);
        continue;
      }
      const def = meta[payload.type] || {};
      const stable = payload.type === 'antigravity';
      const account = { id: stable ? item.providerId : nextAccountId(providers, payload.type), type: payload.type, name: item.name, enabled: true, character: def.defaultCharacter, lowBalance: 1, warnPercent: 90, ...payload.apply };
      if (stable) data.providersSeen = [...new Set([...(data.providersSeen || []), account.id])];
      providers.push(account);
      added.push(account.id);
      continue;
    }

    if (payload.adapter === ccUsage.ADAPTER) {
      if (item.state === 'off') continue;
      const target = configuredUsageMatch(providers, payload);
      if (target) {
        Object.assign(target, payload);
        updated.push(target.id);
      } else {
        const account = { id: item.providerId, name: item.name, enabled: true, character: meta.custom?.defaultCharacter,
          lowBalance: 1, warnPercent: 90, ...payload };
        providers.push(account);
        added.push(account.id);
      }
      data.providersSeen = [...new Set([...(Array.isArray(data.providersSeen) ? data.providersSeen : []), 'ccswitch-' + id])];
      continue;
    }

    // key：与设置页「填入」同一套合并规则
    let target = providers.find((p) => keyAccountMatches(p, payload)) || null;
    if (target && !overwrite && String(target.apiKey || '') && String(target.apiKey) !== String(payload.apiKey || '')) { skipped.push(item.id); continue; }
    let created = false;
    if (!target) {
      const def = meta[payload.type] || {};
      const name = payload.type === 'minimax'
        ? (payload.auth === 'api' ? 'MiniMax API' : 'MiniMax M Plan')
        : (def.label || item.name);
      target = { id: nextAccountId(providers, payload.type), type: payload.type, name, enabled: true, character: def.defaultCharacter, lowBalance: 1, warnPercent: 90 };
      providers.push(target);
      created = true;
    }
    const before = JSON.stringify(target);
    Object.assign(target, payload, { enabled: true });
    if (payload.baseUrl && payload.type === 'newapi') target.name = '中转站 ' + String(payload.baseUrl).replace(/^https?:\/\//, '');
    if (target.type === 'minimax') {
      target.auth = payload.auth || target.auth || 'plan';
      if (target.auth === 'api' && target.lowBalance === 1) target.lowBalance = 5;
    }
    if (target.type === 'zhipu' && payload.baseUrl) target.baseUrl = String(payload.baseUrl).replace(/\/api\/(anthropic|paas\/v4).*$/, '');
    if (created) added.push(target.id);
    else if (JSON.stringify(target) !== before) updated.push(target.id);
  }

  return { added, updated, skipped };
}

// 升级与手动重扫共用导入计划的去重和停用判断，仅补已发现的原生额度与中转查询。
function importConfiguredUsage(config, opts = {}) {
  const relays = (opts.relays || ccUsage.discover(HOME)).filter((row) => row.adapter === ccUsage.ADAPTER);
  const antigravity = opts.isInstalled && antigravityDetected(opts.isInstalled);
  if (!relays.length && !antigravity) return { added: [], updated: [], skipped: [] };
  const planOptions = { config, scan: { relays, antigravity }, presets: [] };
  const ids = buildPlan(config, planOptions)
    .filter((item) => ['custom', 'antigravity'].includes(item.type) && item.state === 'importable').map((item) => item.id);
  return applyPlan(ids, planOptions);
}

// 设置页「导入」tab 用的摘要：{ at, autoImport, accounts, tools }，只含元信息。
function summary(cfg, opts = {}) {
  const data = cfg && cfg.data ? cfg.data : (cfg || {});
  const { items } = collect(data, opts);
  return {
    at: Date.now(),
    autoImport: data.autoImport || null,
    accounts: items.filter((i) => i.kind !== 'agent'),
    tools: items.filter((i) => i.kind === 'agent'),
  };
}

module.exports = { scan, classify, buildPlan, applyPlan, importConfiguredUsage, summary };
