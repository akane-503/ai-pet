'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const hostModel = require('./host-model');

const SWITCH_ORIGIN = 'https://aicoding.2233.ai';
const NATIVE_TYPES = { claude: 'claude-oauth', codex: 'codex', gemini: 'gemini', zcode: 'zhipu', qoder: 'qoder', antigravity: 'antigravity' };
const RELAY_TYPES = ['newapi', 'openai', 'custom', 'gemini'];
// ZCode 客户端把 ZCODE_BASE_URL 固定写成应用地址，不是当前模型的 API 端点；
// 这些域名只用于解释「不是中转站」，额度源要按实际模型/计划挑。
const ZCODE_CLIENT_ORIGINS = new Set(['https://zcode.z.ai', 'https://api.z.ai', 'https://open.bigmodel.cn']);
// Kimi 桌面版（type:'kimi'）永不参与 ZCode 候选：ZCode 的 Kimi 是 Moonshot API 余额。
// MiniMax 的 M Plan（订阅窗口）与 API（钱包余额）都归 type:'minimax'，按 Key/地址选具体源。
const ZCODE_TYPES = { deepseek: 'deepseek', zhipu: 'zhipu', kimi: 'moonshot', minimax: 'minimax' };
const MANUAL = { mode: 'manual' };
const OFFICIAL = { mode: 'official' };
const UNMATCHED = { mode: 'unmatched' };
const DIRECT = { mode: 'direct' };

function readText(file) {
  try { return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); }
  catch (err) { return err.code === 'ENOENT' ? undefined : null; }
}

function readJson(file) {
  const text = readText(file);
  if (text == null) return text;
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch (_) { return null; }
}

function urlFor(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url : null;
  } catch (_) { return null; }
}

function readClaude(activity, home, env) {
  const files = [
    activity.claudeSettingsPath,
    activity.claudeDir && path.join(activity.claudeDir, 'settings.json'),
    env.CLAUDE_CONFIG_DIR && path.join(env.CLAUDE_CONFIG_DIR, 'settings.json'),
    path.join(home, '.claude', 'settings.json'),
  ].filter(Boolean);
  for (const file of new Set(files)) {
    const settings = readJson(file);
    if (settings === undefined) continue;
    if (!settings) return UNMATCHED;
    const selected = settings.env || {};
    const configured = selected.ANTHROPIC_BASE_URL;
    const baseUrl = configured ?? env.ANTHROPIC_BASE_URL;
    const key = selected.ANTHROPIC_AUTH_TOKEN || selected.ANTHROPIC_API_KEY
      || env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY;
    if (!baseUrl || urlFor(baseUrl)?.origin === 'https://api.anthropic.com') return OFFICIAL;
    return { baseUrl, key, dir: path.dirname(file), switchFile: 'claude-code.json' };
  }
  return env.ANTHROPIC_BASE_URL
    ? { baseUrl: env.ANTHROPIC_BASE_URL, key: env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY }
    : MANUAL;
}

function tomlSections(text) {
  const sections = new Map([['', Object.create(null)]]);
  let section = sections.get('');
  for (const line of text.split(/\r?\n/)) {
    const header = /^\s*\[\s*([^\]]+)\s*\]\s*(?:#.*)?$/.exec(line);
    if (header) {
      const key = header[1].trim().replace(/["']/g, '');
      section = Object.create(null);
      sections.set(key, section);
      continue;
    }
    const value = /^\s*([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')\s*(?:#.*)?$/.exec(line);
    if (value) section[value[1]] = value[2] ?? value[3];
  }
  return sections;
}

function readCodex(activity, providers, home, env, projectRoot) {
  const dir = activity.codexDir || env.CODEX_HOME || providers.find((p) => p?.type === 'codex' && p.codexHome)?.codexHome
    || path.join(home, '.codex');
  const text = readText(path.join(dir, 'config.toml'));
  if (text === null) return UNMATCHED;
  const manifest = tomlSections(text || '');
  const root = manifest.get('');
  const profile = root.profile ? manifest.get('profiles.' + root.profile) : null;
  const observed = require('./harness-model').codexSessionProvider(home, dir, projectRoot);
  if (observed === null) return UNMATCHED;
  const id = observed || profile?.model_provider || root.model_provider || 'openai';
  const selected = manifest.get('model_providers.' + id);
  // 进程环境只补 openai 默认端点；自定义 provider 使用其选中的配置。
  const configuredBaseUrl = selected?.base_url;
  const envOnly = !configuredBaseUrl && id === 'openai' && !!env.OPENAI_BASE_URL;
  const baseUrl = configuredBaseUrl || (envOnly ? env.OPENAI_BASE_URL : undefined);
  if (!baseUrl) return id === 'openai' ? (text === undefined ? MANUAL : OFFICIAL) : UNMATCHED;
  if (urlFor(baseUrl)?.origin === 'https://api.openai.com') return OFFICIAL;
  const key = selected?.env_key ? env[selected.env_key]
    : selected?.experimental_bearer_token || (envOnly ? env.OPENAI_API_KEY : readJson(path.join(dir, 'auth.json'))?.OPENAI_API_KEY);
  return { baseUrl, key, dir, switchFile: 'codex.json' };
}

function readGemini(activity, providers, home, env) {
  const saved = providers.find((p) => p?.type === 'gemini' && (p.geminiDir || p.envPath));
  const dir = activity.geminiDir || saved?.geminiDir || path.join(home, '.gemini');
  const text = readText((!activity.geminiDir && saved?.envPath) || path.join(dir, '.env'));
  if (text === null) return UNMATCHED;
  const values = Object.create(null);
  for (const line of (text || '').split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?(\w+)\s*=\s*(.*?)\s*$/.exec(line);
    if (match) values[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  const baseUrl = env.GOOGLE_GEMINI_BASE_URL || env.GEMINI_BASE_URL
    || values.GOOGLE_GEMINI_BASE_URL || values.GEMINI_BASE_URL;
  const key = env.GEMINI_API_KEY || env.GOOGLE_API_KEY || values.GEMINI_API_KEY || values.GOOGLE_API_KEY;
  const auth = readJson(path.join(dir, 'settings.json'))?.security?.auth?.selectedType;
  if (auth === 'oauth-personal') return OFFICIAL;
  if ((!baseUrl || urlFor(baseUrl)?.hostname === 'generativelanguage.googleapis.com')
    && (auth === 'gemini-api-key' || (!auth && key))) return DIRECT;
  if (!baseUrl) return MANUAL;
  if (urlFor(baseUrl)?.origin === 'https://generativelanguage.googleapis.com') return OFFICIAL;
  return { baseUrl, key };
}

// Qoder 没有可读的账号配置，额度源就是启用的 type:'qoder'（默认 id 'qoder'）。
// 多个同时启用时不猜，交回手动；当前工具 qoder 就不会误挂别人的额度。
function readQoder(providers) {
  const list = (Array.isArray(providers) ? providers : [])
    .filter((provider) => provider && provider.enabled && provider.type === 'qoder');
  if (list.length === 1) return { mode: 'matched', id: list[0].id };
  return list.length ? MANUAL : UNMATCHED;
}

function field(data, selector) {
  return String(selector || '').split('.').filter(Boolean).reduce((value, name) =>
    value && Object.hasOwn(value, name) ? value[name] : undefined, data);
}

function readConfiguredRoute(adapter) {
  const { file, baseUrlPath, apiKeyPath } = adapter || {};
  if (!file || typeof file !== 'string' || typeof baseUrlPath !== 'string' || !baseUrlPath) return UNMATCHED;
  const config = readJson(file);
  if (!config) return UNMATCHED;
  const baseUrl = field(config, baseUrlPath);
  return baseUrl ? { baseUrl, key: apiKeyPath && field(config, apiKeyPath) } : UNMATCHED;
}

function readOpenCode(home, env, projectRoot) {
  const file = env.OPENCODE_CONFIG || path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'opencode', 'opencode.json');
  const config = readJson(file);
  if (!config) return UNMATCHED;
  const dbPath = env.OPENCODE_DB || path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'opencode', 'opencode.db');
  const observed = hostModel.latest({ dbPath, projectRoot, harness: 'opencode' });
  const id = observed?.providerId;
  const options = id && config.provider?.[id]?.options;
  if (!options?.baseURL) return UNMATCHED;
  const ref = typeof options.apiKey === 'string' && /^\{env:(\w+)\}$/.exec(options.apiKey);
  return { baseUrl: options.baseURL, key: ref ? env[ref[1]] : options.apiKey };
}

// Pi records the provider on model_change and assistant messages. The header cwd
// scopes observations to the project. Only a bounded tail of recent files is read.
function readPi(home, env, projectRoot) {
  const dir = env.PI_CODING_AGENT_DIR || path.join(home, '.pi', 'agent');
  const sessions = path.join(dir, 'sessions');
  const recent = [];
  try {
    for (const folder of fs.readdirSync(sessions, { withFileTypes: true })) {
      if (!folder.isDirectory()) continue;
      for (const name of fs.readdirSync(path.join(sessions, folder.name))) {
        if (!name.endsWith('.jsonl')) continue;
        const file = path.join(sessions, folder.name, name);
        const at = fs.statSync(file).mtimeMs;
        if (Date.now() - at < 86400000) recent.push({ file, at });
      }
    }
  } catch (_) { return UNMATCHED; }
  recent.sort((a, b) => b.at - a.at);
  const ids = new Set();
  let latestAt = 0;
  for (const { file, at } of recent) {
    if (latestAt && latestAt - at > 30000) break;
    let fd;
    try {
      fd = fs.openSync(file, 'r');
      const size = fs.fstatSync(fd).size;
      const head = Buffer.alloc(Math.min(size, 8192));
      fs.readSync(fd, head, 0, head.length, 0);
      const header = JSON.parse(head.toString().split('\n')[0]);
      if (projectRoot && (!header.cwd || path.resolve(header.cwd) !== path.resolve(projectRoot))) continue;
      const tail = Buffer.alloc(Math.min(size, 131072));
      fs.readSync(fd, tail, 0, tail.length, size - tail.length);
      let id = '';
      for (const line of tail.toString().split('\n').reverse()) {
        let row;
        try { row = JSON.parse(line); } catch (_) { continue; }
        if (row.type === 'model_change' || row.message?.role === 'assistant') {
          id = row.provider || row.message?.provider || '';
          break;
        }
      }
      latestAt ||= at;
      ids.add(id);
    } catch (_) { return UNMATCHED; }
    finally { if (fd !== undefined) fs.closeSync(fd); }
  }
  if (ids.size !== 1) return UNMATCHED;
  const [id] = ids;
  const selected = id && readJson(path.join(dir, 'models.json'))?.providers?.[id];
  if (!selected?.baseUrl) return UNMATCHED;
  return { baseUrl: selected.baseUrl, key: env[selected.apiKey] || selected.apiKey };
}

function verifiedSwitchProxy(route, url, home) {
  if (!(route.dir && route.switchFile && url.port === '18100')) return false;
  const marker = readJson(path.join(route.dir, 'cc-studio.proxy.marker.json'));
  const providers = readJson(path.join(home, '.code-switch', route.switchFile))?.providers;
  const enabled = Array.isArray(providers) ? providers.filter((p) => p?.enabled === true) : [];
  return marker?.hosting_state === 'active_proxy' && marker?.transaction_state === 'committed'
    && urlFor(marker.relay_base_url)?.origin === url.origin && enabled.length === 1
    && urlFor(enabled[0].apiUrl)?.origin === SWITCH_ORIGIN;
}

function endpoint(value) {
  const url = urlFor(value);
  if (!url || url.search || url.hash) return null;
  return url.origin + url.pathname.replace(/\/+$/, '').replace(/\/v1(?:beta)?$/, '');
}

function matchRelayRoute(route, providers, home) {
  const url = urlFor(route.baseUrl);
  if (!url) return UNMATCHED;
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (local && verifiedSwitchProxy(route, url, home)) {
    const matching = providers.filter((p) => p?.adapter === 'codeswitch0011');
    return matching.length === 1 ? { mode: 'matched', id: matching[0].id } : UNMATCHED;
  }
  // 普通中转站可以有多个账户，域名一致只能确认站点。
  if (local || typeof route.key !== 'string' || !route.key.trim()) return UNMATCHED;
  const address = endpoint(route.baseUrl);
  if (!address) return UNMATCHED;
  const matching = providers.filter((p) => p && RELAY_TYPES.includes(p.type) && p.adapter !== 'codeswitch0011'
    && !(p.type === 'gemini' && p.auth === 'oauth')
    && endpoint(p.baseUrl) === address && route.key === p.apiKey);
  return matching.length === 1 ? { mode: 'matched', id: matching[0].id } : UNMATCHED;
}

/**
 * ZCode providerId → 第一方厂商。只认能确认的 providerId 本身：
 * 中转站（superahhilai / new-provider / UUID…）即使模型叫 GLM/deepseek 也不归厂商，
 * 交给中转站 key+baseUrl 匹配或 MANUAL/UNMATCHED。
 */
function zcodeVendor(value) {
  const text = String(value || '').toLowerCase();
  if (!text) return null;
  if (text === 'deepseek' || text.startsWith('deepseek:')) return 'deepseek';
  if (text.includes('moonshot') || text.includes('kimi')) return 'kimi';
  if (text.includes('minimax')) return 'minimax';
  if (text === 'zhipu' || text === 'glm' || text === 'zai'
    || text.includes('zhipu') || text.includes('glm') || text.includes('zai')
    || text.includes('bigmodel')) return 'zhipu';
  return null;
}

function zcodeVendorForUrl(value) {
  const url = urlFor(value);
  if (!url) return null;
  if (url.origin === 'https://zcode.z.ai') return null; // 客户端地址，不指向某一家
  if (/(^|\.)moonshot\.(cn|ai)$/i.test(url.hostname) || /(^|\.)kimi\.(com|ai)$/i.test(url.hostname)) return 'kimi';
  if (/(^|\.)(minimax\.(cn|io|com)|minimaxi\.com)$/i.test(url.hostname)) return 'minimax';
  if (/(^|\.)deepseek\.com$/i.test(url.hostname)) return 'deepseek';
  if (/(^|\.)z\.ai$/i.test(url.hostname) || /(^|\.)bigmodel\.cn$/i.test(url.hostname)) return 'zhipu';
  return null;
}

function zcodeRoute(home, env, model, projectRoot, configuredDir) {
  const dir = configuredDir || path.join(home, '.zcode');
  const mapping = model || hostModel.latest({ dbPath: path.join(dir, 'cli', 'db', 'db.sqlite'), projectRoot });
  if (mapping?.ambiguous) return UNMATCHED;
  const id = mapping?.providerId || mapping?.provider;
  if (id) {
    const rules = readJson(path.join(dir, 'v2', 'provider_config.json'))
      ?.config?.providerConfigRules?.providerRules;
    const hits = (Array.isArray(rules) ? rules : []).filter(rule => rule?.providerId === id);
    if (hits.length > 1) return UNMATCHED;
    const rule = hits[0]?.config;
    const native = readJson(path.join(dir, 'v2', 'config.json'))?.provider?.[id]?.options;
    if (rule || native) {
      const key = rule ? rule.access?.apiKey : native.apiKey;
      const baseUrl = rule ? rule.api?.baseUrl || rule.access?.baseUrl : native.baseURL;
      return { key, baseUrl, vendor: zcodeVendor(id) };
    }
    return UNMATCHED;
  }
  if (projectRoot || mapping) return UNMATCHED;
  const baseUrl = env.ZCODE_BASE_URL;
  if (!env.ZCODE_API_KEY || !baseUrl || ZCODE_CLIENT_ORIGINS.has(urlFor(baseUrl)?.origin)) return UNMATCHED;
  return { baseUrl, key: env.ZCODE_API_KEY };
}

function matchRoute(route, providers, home) {
  if (route.mode) return route;
  const relay = matchRelayRoute(route, providers, home);
  if (relay.mode === 'matched') return relay;
  if (route.vendor && typeof route.key === 'string' && route.key.trim()
    && (!route.baseUrl || zcodeVendorForUrl(route.baseUrl) === route.vendor)) {
    const matches = providers.filter(p => p?.enabled && p.type === ZCODE_TYPES[route.vendor] && p.apiKey === route.key);
    if (matches.length === 1) return { mode: 'matched', id: matches[0].id };
  }
  return relay;
}

// 这些含凭据的路由仅用于主进程账户核对；检测结果只公开模式和源 ID。
function readRoutes(config, { home = os.homedir(), env = process.env, zcodeModel = null, projectRoot = null, projectRoots = {} } = {}) {
  const activity = config.activity || {};
  const providers = config.providers || [];
  const adapters = Object.create(null);
  for (const agent of config.agents || []) {
    if (agent?.id && agent.quotaRoute) adapters[agent.id] = readConfiguredRoute(agent.quotaRoute);
  }
  const antigravity = providers.filter(p => p?.type === 'antigravity');
  if (antigravity.length || config.agents?.some(a => a?.id === 'antigravity')) {
    const enabled = antigravity.filter(p => p.enabled);
    adapters.antigravity = enabled.length === 1 ? { mode: 'matched', id: enabled[0].id } : UNMATCHED;
  }
  return {
    claude: readClaude(activity, home, env),
    codex: readCodex(activity, providers, home, env, projectRoot),
    gemini: readGemini(activity, providers, home, env),
    zcode: zcodeRoute(home, env, zcodeModel, projectRoots.zcode || projectRoot, activity.zcodeDir),
    opencode: readOpenCode(home, env, projectRoot),
    pi: readPi(home, env, projectRoot),
    qoder: readQoder(providers),
    ...adapters,
  };
}

function detectQuotaRoutes(config, { home = os.homedir(), env = process.env, zcodeModel = null, projectRoot = null, projectRoots = {} } = {}) {
  const providers = config.providers || [];
  const routes = readRoutes(config, { home, env, zcodeModel, projectRoot, projectRoots });
  return Object.fromEntries(Object.entries(routes).map(([tool, route]) => [tool, matchRoute(route, providers, home)]));
}

function providerTool(provider) {
  if (provider.type === 'antigravity') return 'antigravity';
  if (typeof provider.quotaTool === 'string' && provider.quotaTool) return provider.quotaTool;
  const native = Object.keys(NATIVE_TYPES).find((tool) => NATIVE_TYPES[tool] === provider.type);
  if (native) return native;
  if (provider.character === 'claude' && RELAY_TYPES.includes(provider.type)) return 'claude';
  return null;
}

// 额度路由只回答「当前工具用哪个源」，不再决定哪些源可以刷新/出现在余额页。
// 所有启用源都照常刷新并显示自己的余额或窗口；停用源仍在这里被挡掉，由
// pruneDisabledState 清掉旧快照（Gemini 旧中转站快照不会因此复活）。
function effectiveQuotaProviders(providers) {
  return (Array.isArray(providers) ? providers : []).filter((provider) => provider && provider.enabled);
}

function previousQuotaSnapshot(provider, current, saved) {
  if (provider.type !== 'antigravity' || !saved) return saved;
  if (current.discardPrevious === true || !saved.accountKey) return null;
  if (current.accountKey) return current.accountKey === saved.accountKey ? saved : null;
  // A closed settings window can only retain a timestamped historical reading.
  if (!current.ok && current.extra?.reason === 'panel-closed') return saved;
  return null;
}

function quotaSourceIdentity(provider) {
  // Display and reminder settings can change without replacing the underlying account.
  const { id, enabled, name, character, quotaTool, lowBalance, warnPercent, announcements, ...source } = provider;
  return JSON.stringify(Object.fromEntries(Object.entries(source).sort(([first], [second]) => first.localeCompare(second))));
}

// 启动/配置变更/刷新后清理停用数据源的旧快照、模型列表与账本，避免旧文案继续被渲染。
function pruneDisabledState(state, activeIds) {
  if (!state || typeof state !== 'object') return false;
  // 跨 vm realm 的 Set 不能靠 instanceof 判断，直接按可迭代对象重建。
  const ids = new Set(activeIds && typeof activeIds[Symbol.iterator] === 'function' ? activeIds : []);
  let changed = false;
  // T-185：活跃度记录也按源 id 存，删源/改源时一并清掉。
  for (const bucket of ['snapshots', 'models', 'announcements', 'ledgers', 'maxBalanceSeen', 'lastUsedAt']) {
    const map = state[bucket];
    if (!map || typeof map !== 'object' || Array.isArray(map)) continue;
    for (const id of Object.keys(map)) {
      if (ids.has(id)) continue;
      delete map[id];
      changed = true;
    }
  }
  return changed;
}

module.exports = { detectQuotaRoutes, effectiveQuotaProviders, providerTool, pruneDisabledState, quotaSourceIdentity, previousQuotaSnapshot, readQoder, readRoutes, urlFor, zcodeVendor, NATIVE_TYPES, RELAY_TYPES };
