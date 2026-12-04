'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const hostModel = require('./host-model');

const SWITCH_ORIGIN = 'https://aicoding.2233.ai';
const NATIVE_TYPES = { claude: 'claude-oauth', codex: 'codex', gemini: 'gemini', zcode: 'zhipu' };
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
    const route = { baseUrl, key, dir: path.dirname(file), switchFile: 'claude-code.json' };
    // 环境变量里的地址只是候选：本机没有对应源时仍按官方登录，不能把原生工具判成中转站。
    return configured == null ? { ...route, native: OFFICIAL } : route;
  }
  return env.ANTHROPIC_BASE_URL
    ? { baseUrl: env.ANTHROPIC_BASE_URL, key: env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY, native: MANUAL }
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

function readCodex(activity, providers, home, env) {
  const dir = providers.find((p) => p?.type === 'codex' && p.codexHome)?.codexHome
    || env.CODEX_HOME || activity.codexDir || path.join(home, '.codex');
  const text = readText(path.join(dir, 'config.toml'));
  if (text === null) return UNMATCHED;
  const manifest = tomlSections(text || '');
  const root = manifest.get('');
  const profile = root.profile ? manifest.get('profiles.' + root.profile) : null;
  const id = profile?.model_provider || root.model_provider || 'openai';
  const selected = manifest.get('model_providers.' + id);
  // 只有 config.toml 自己写了 base_url 才算显式指定中转站；OPENAI_BASE_URL 只是候选，
  // 本机没有匹配源时仍按 Codex 原生配置走，不能把 native 工具判成中转站。
  const configuredBaseUrl = selected?.base_url;
  const envOnly = !configuredBaseUrl && id === 'openai' && !!env.OPENAI_BASE_URL;
  const baseUrl = configuredBaseUrl || (envOnly ? env.OPENAI_BASE_URL : undefined);
  if (!baseUrl) return id === 'openai' ? (text === undefined ? MANUAL : OFFICIAL) : UNMATCHED;
  if (urlFor(baseUrl)?.origin === 'https://api.openai.com') return OFFICIAL;
  const key = selected?.env_key ? env[selected.env_key]
    : selected?.experimental_bearer_token || (envOnly ? env.OPENAI_API_KEY : undefined);
  const route = { baseUrl, key, dir, switchFile: 'codex.json' };
  return envOnly ? { ...route, native: text === undefined ? MANUAL : OFFICIAL } : route;
}

function readGemini(activity, providers, home, env) {
  const saved = providers.find((p) => p?.type === 'gemini' && (p.geminiDir || p.envPath));
  const dir = saved?.geminiDir || activity.geminiDir || path.join(home, '.gemini');
  const text = readText(saved?.envPath || path.join(dir, '.env'));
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

function field(data, selector) {
  return String(selector || '').split('.').filter(Boolean).reduce((value, name) =>
    value && Object.hasOwn(value, name) ? value[name] : undefined, data);
}

function readConfiguredRoute(adapter) {
  const { file, baseUrlPath, apiKeyPath } = adapter || {};
  if (!file || typeof file !== 'string' || typeof baseUrlPath !== 'string' || !baseUrlPath) return MANUAL;
  const config = readJson(file);
  if (!config) return config === undefined ? MANUAL : UNMATCHED;
  const baseUrl = field(config, baseUrlPath);
  return baseUrl ? { baseUrl, key: apiKeyPath && field(config, apiKeyPath) } : UNMATCHED;
}

function readOpenCode(home, env) {
  const file = env.OPENCODE_CONFIG || path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'opencode', 'opencode.json');
  const config = readJson(file);
  if (!config) return config === undefined ? MANUAL : UNMATCHED;
  const id = typeof config.model === 'string' && config.model.split('/')[0];
  const options = id && config.provider?.[id]?.options;
  if (!options?.baseURL) return MANUAL;
  return { baseUrl: options.baseURL, key: options.apiKey };
}

function readPi(home, env) {
  const dir = env.PI_CODING_AGENT_DIR || path.join(home, '.pi', 'agent');
  const settings = readJson(path.join(dir, 'settings.json'));
  if (!settings) return settings === undefined ? MANUAL : UNMATCHED;
  if (typeof settings.defaultProvider !== 'string' || !settings.defaultProvider) return MANUAL;
  const selected = readJson(path.join(dir, 'models.json'))?.providers?.[settings.defaultProvider];
  if (!selected?.baseUrl) return MANUAL;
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

function matchRelayRoute(route, providers, home) {
  const url = urlFor(route.baseUrl);
  if (!url) return UNMATCHED;
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.origin === SWITCH_ORIGIN || (local && verifiedSwitchProxy(route, url, home))) {
    const matching = providers.filter((p) => p?.adapter === 'codeswitch0011');
    return matching.length === 1 ? { mode: 'matched', id: matching[0].id } : UNMATCHED;
  }
  // 普通中转站可以有多个账户，域名一致只能确认站点。
  if (local || typeof route.key !== 'string' || !route.key.trim()) return UNMATCHED;
  const matching = providers.filter((p) => p && RELAY_TYPES.includes(p.type) && p.adapter !== 'codeswitch0011'
    && !(p.type === 'gemini' && p.auth === 'oauth')
    && urlFor(p.baseUrl)?.origin === url.origin && route.key === p.apiKey);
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
  if (/moonshot/i.test(url.hostname) || /(^|\.)kimi\.(com|ai)$/i.test(url.hostname)) return 'kimi';
  if (/(^|\.)(minimax\.(cn|io|com)|minimaxi\.com)$/i.test(url.hostname)) return 'minimax';
  if (/deepseek/i.test(url.hostname)) return 'deepseek';
  if (/(^|\.)z\.ai$/i.test(url.hostname) || /(^|\.)bigmodel\.cn$/i.test(url.hostname)) return 'zhipu';
  return null;
}

// MiniMax 的订阅（m-plan）与按量 API 共用 type:'minimax'。ZCode 记录里的 m-plan 模板优先
// 订阅源，普通 minimax 模板优先按量源；其它情况（无 providerId）仍按 Key/origin 匹配。
function zcodeMinimaxAuth(mapping) {
  const text = `${(mapping && mapping.providerId) || ''} ${(mapping && mapping.provider) || ''}`.toLowerCase();
  if (!text.trim()) return null;
  if (text.includes('m-plan')) return 'plan';
  if (text.includes('minimax')) return 'api';
  return null;
}

function minimaxProviderAuth(provider) {
  const explicit = String((provider && provider.auth) || '').toLowerCase();
  if (explicit === 'plan' || explicit === 'api') return explicit;
  if (String((provider && provider.apiKey) || '').startsWith('sk-cp-')) return 'plan';
  return String((provider && provider.baseUrl) || '').includes('api.') ? 'api' : 'plan';
}

function zcodeKeys(home) {
  const keys = new Set();
  const add = (value) => { if (typeof value === 'string' && value.trim()) keys.add(value.trim()); };
  const config = readJson(path.join(home, '.zcode', 'v2', 'config.json'));
  const providers = config && typeof config === 'object' && config.provider;
  if (providers && typeof providers === 'object') {
    for (const provider of Object.values(providers)) add(provider?.options?.apiKey);
  }
  const rules = readJson(path.join(home, '.zcode', 'v2', 'provider_config.json'))
    ?.config?.providerConfigRules?.providerRules;
  for (const rule of Array.isArray(rules) ? rules : []) add(rule?.config?.access?.apiKey);
  return keys;
}

// DB 读不到时的退路：按 ZCode 自己配置的 provider 顺序，取第一个有 Key 的厂商。
function zcodeConfiguredVendor(home) {
  const rules = readJson(path.join(home, '.zcode', 'v2', 'provider_config.json'))
    ?.config?.providerConfigRules?.providerRules;
  for (const rule of Array.isArray(rules) ? rules : []) {
    const access = rule?.config?.access;
    if (typeof access?.apiKey !== 'string' || !access.apiKey.trim()) continue;
    const vendor = zcodeVendor(rule.providerId) || zcodeVendor(rule.templateId) || zcodeVendorForUrl(access.baseUrl);
    if (vendor) return vendor;
  }
  return null;
}

function zcodeRoute(home, env, model) {
  const baseUrl = env.ZCODE_BASE_URL;
  const url = urlFor(baseUrl);
  // 环境变量地址只用来找本机匹配的额度源；客户端地址本身不是中转站。
  const relayCandidate = !!url && !ZCODE_CLIENT_ORIGINS.has(url.origin);
  let mapping = model;
  if (!mapping) { try { mapping = hostModel.latest({ home }); } catch (_) { mapping = null; } }
  return { zcode: true, baseUrl, key: env.ZCODE_API_KEY, native: true, relayCandidate, model: mapping };
}

/**
 * ZCode 的额度源：先看模型/计划确定的厂商，再有 Key 证据时认账户，
 * 最后在只有唯一启用源时兜底。没有厂商标识就不猜，交回 MANUAL。
 */
function zcodeSelection(route, providers, home) {
  // 厂商只认实际 providerId（host-model 的 vendor）。有 providerId 却认不出第一方厂商时，
  // 不再按模型名或配置顺序猜；providerId 为空才允许按模型名兜底（旧配置/旧 DB 记录）。
  const mapping = route.model;
  const providerId = mapping ? String(mapping.providerId || '').trim() : '';
  const providerText = mapping ? String(mapping.provider || '').trim() : '';
  const modelVendor = mapping
    ? (Object.hasOwn(mapping, 'vendor')
      ? mapping.vendor
      : (zcodeVendor(providerText) || ((providerId || providerText) ? null : zcodeVendor(mapping.modelId))))
    : null;
  if (mapping && !modelVendor) return { vendor: null, provider: null };
  const vendor = modelVendor || (mapping ? null : (zcodeVendorForUrl(route.baseUrl) || zcodeConfiguredVendor(home)));
  let candidates = providers.filter((p) => p && p.enabled
    && (vendor ? p.type === ZCODE_TYPES[vendor] : p.type === 'deepseek' || p.type === 'zhipu'));
  // 两个 MiniMax Key 同时在 ZCode 配置里时，仅凭 key/origin 会二义；按实际模型规则先选 plan/api。
  if (vendor === 'minimax') {
    const preferred = zcodeMinimaxAuth(mapping);
    if (preferred) {
      const preferredProviders = candidates.filter((p) => minimaxProviderAuth(p) === preferred);
      if (preferredProviders.length) candidates = preferredProviders;
    }
  }
  const hasKey = (p) => typeof p.apiKey === 'string' && !!p.apiKey.trim();
  const routeKey = typeof route.key === 'string' ? route.key.trim() : '';
  if (routeKey) {
    const hits = candidates.filter((p) => hasKey(p) && p.apiKey === routeKey);
    if (hits.length === 1) return { vendor, provider: hits[0] };
  }
  const known = zcodeKeys(home);
  const byKey = candidates.filter((p) => hasKey(p) && known.has(p.apiKey));
  if (byKey.length === 1) return { vendor, provider: byKey[0] };
  const url = urlFor(route.baseUrl);
  if (url) {
    const byOrigin = candidates.filter((p) => urlFor(p.baseUrl)?.origin === url.origin);
    if (byOrigin.length === 1) return { vendor, provider: byOrigin[0] };
  }
  return { vendor, provider: candidates.length === 1 ? candidates[0] : null };
}

function matchRoute(route, providers, home) {
  if (route.mode) return route;
  if (route.zcode) {
    const relay = route.relayCandidate === false ? UNMATCHED : matchRelayRoute(route, providers, home);
    if (relay.mode === 'matched') return relay;
    const { vendor, provider } = zcodeSelection(route, providers, home);
    if (provider) return { mode: 'matched', id: provider.id };
    // 已经知道该用哪一家却没有启用源：如实报未匹配，不能拿别家额度冒充。
    return vendor ? UNMATCHED : MANUAL;
  }
  const relay = matchRelayRoute(route, providers, home);
  if (relay.mode === 'matched') return relay;
  return route.native || relay;
}

function detectQuotaRoutes(config, { home = os.homedir(), env = process.env, zcodeModel = null } = {}) {
  const activity = config.activity || {};
  const providers = config.providers || [];
  const adapters = Object.create(null);
  for (const agent of config.agents || []) {
    if (agent?.id && agent.quotaRoute) adapters[agent.id] = readConfiguredRoute(agent.quotaRoute);
  }
  const routes = {
    claude: readClaude(activity, home, env),
    codex: readCodex(activity, providers, home, env),
    gemini: readGemini(activity, providers, home, env),
    zcode: zcodeRoute(home, env, zcodeModel),
    opencode: readOpenCode(home, env),
    pi: readPi(home, env),
    ...adapters,
  };
  return Object.fromEntries(Object.entries(routes).map(([tool, route]) => [tool, matchRoute(route, providers, home)]));
}

function providerTool(provider) {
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
  for (const bucket of ['snapshots', 'models', 'announcements', 'ledgers', 'maxBalanceSeen']) {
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

module.exports = { detectQuotaRoutes, effectiveQuotaProviders, providerTool, pruneDisabledState, quotaSourceIdentity, zcodeVendor };
