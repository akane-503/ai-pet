'use strict';
// Kimi API（Moonshot 开放平台）：按量余额查询。
// 与 Kimi 桌面版（providers/kimi.js，本地上下文用量）不是一回事：
// 这里读的是 https://api.moonshot.cn/v1/users/me/balance，需要用户自己的 API Key。
// 只读查询，不在模块加载时发请求；解析逻辑拆成纯函数方便单测。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { requestRetry } = require('../http');
const { base, num, fmtMoney } = require('./util');

const DEFAULT_BASE = 'https://api.moonshot.cn';

// ZCode providerRules 里的模板 → 余额接口所在域名。kimi-code-* 是 Kimi Code 订阅端点，
// 余额接口可能 404；仍保留归一化，错误文案里会明确说明。
const TEMPLATE_BASES = {
  'moonshot-kimi': 'https://api.moonshot.cn',
  'kimi-code-cn': 'https://api.kimi.com',
  'kimi-code-intl': 'https://api.kimi.ai',
};

// ZCode 里能给到 Kimi API Key 的 providerId 都含 moonshot/kimi（例如 moonshot-kimi）。
function isKimiProviderId(value) {
  const text = String(value || '').toLowerCase();
  return text.includes('moonshot') || text.includes('kimi');
}

// 用户从模板填出来的 base 常带 /anthropic、/coding/v1、/v1 后缀；余额接口只认站点根。
function normBase(value) {
  let text = String(value || '').trim();
  if (!text) return DEFAULT_BASE;
  // 用户从模板里抄出来的地址可能没有协议头（api.moonshot.cn/v1）。
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = 'https://' + text.replace(/^\/+/, '');
  text = text.replace(/\/+$/, '');
  const stripped = text
    .replace(/\/anthropic$/i, '')
    .replace(/\/coding\/v1$/i, '')
    .replace(/\/v1$/i, '')
    .replace(/\/+$/, '');
  return stripped || DEFAULT_BASE;
}

// Kimi Code 订阅端点不提供按量余额接口；404 时给出可读原因。
function isKimiCodeBase(value) {
  const text = String(value || '');
  let host = '';
  try { host = new URL(text).hostname.toLowerCase(); } catch (_) { host = text.toLowerCase(); }
  return /(^|\.)kimi\.(com|ai)$/.test(host) || /\/coding(\/|$)/i.test(text);
}

/** 解析余额响应（纯函数）。返回 null 表示缺少可用金额，调用方按失败处理。 */
function parseBalance(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const data = payload.data && typeof payload.data === 'object' ? payload.data : payload;
  const balance = num(data.available_balance, null);
  if (balance === null) return null;
  return {
    balance,
    granted: num(data.voucher_balance, null),
    toppedUp: num(data.cash_balance, null),
    currency: 'CNY',
  };
}

function failureDetail(data) {
  const detail = data && (data.error?.message || data.error?.type || data.msg || data.message);
  return typeof detail === 'string' && detail.trim() ? ' ' + detail.replace(/\s+/g, ' ').slice(0, 80) : '';
}

async function fetchSnapshot(p, ctx) {
  const s = base(p);
  s.kind = 'balance';
  s.currency = 'CNY';
  if (!p.apiKey) { s.error = '未配置 API Key'; return s; }
  const root = normBase(p.baseUrl);
  const headers = { Authorization: 'Bearer ' + p.apiKey, Accept: 'application/json' };
  let r = null;
  try {
    r = await requestRetry(root + '/v1/users/me/balance', { headers, timeoutMs: 20000 });
  } catch (e) {
    s.error = '余额接口请求失败 ' + (e && e.message ? e.message : '');
    return s;
  }
  if (!r || !r.ok || !r.data) {
    s.error = `余额接口 HTTP ${r ? r.status : 0}` + failureDetail(r && r.data)
      + (r && r.status === 404 && isKimiCodeBase(root) ? ' Kimi Code 订阅未提供余额接口' : '');
    return s;
  }
  const parsed = parseBalance(r.data);
  if (!parsed) {
    s.error = '余额数据为空' + failureDetail(r.data);
    return s;
  }
  s.ok = true;
  s.currency = parsed.currency;
  s.balance = parsed.balance;
  s.granted = parsed.granted;
  s.toppedUp = parsed.toppedUp;
  if (ctx && ctx.wantModels) {
    try {
      const m = await requestRetry(root + '/v1/models', { headers, timeoutMs: 15000 });
      if (m.ok && m.data && Array.isArray(m.data.data)) s.models = m.data.data.map((x) => x.id).filter(Boolean).sort();
    } catch (_) { /* 模型列表只是锦上添花，失败不影响余额 */ }
  }
  s.lines = [`Kimi API 余额 ${fmtMoney(s.balance, s.currency)}`];
  if (num(s.granted, 0) > 0) s.lines.push(`其中赠送 ${fmtMoney(s.granted, s.currency)}`);
  return s;
}

function ruleApiKey(rule) {
  const key = rule?.config?.access?.apiKey || rule?.config?.apiKey || rule?.apiKey;
  return typeof key === 'string' && key.trim() ? key.trim() : '';
}

function ruleBase(rule) {
  const configured = rule?.config?.api?.baseUrl || rule?.config?.access?.baseUrl;
  if (typeof configured === 'string' && configured.trim()) return normBase(configured);
  const id = String(rule?.templateId || rule?.providerId || '').toLowerCase();
  if (TEMPLATE_BASES[id]) return TEMPLATE_BASES[id];
  if (id.includes('moonshot')) return 'https://api.moonshot.cn';
  if (id.includes('kimi')) return 'https://api.kimi.com';
  return null;
}

/**
 * 从 ZCode 的 provider 配置里找 Kimi API 的 Key 和 base（只读，不打印 Key）。
 * 找不到、文件损坏或没有 Key 都返回 null。
 */
function detectFromZcode({ home } = {}) {
  const root = typeof home === 'string' && home ? home : (process.env.USERPROFILE || os.homedir());
  const file = path.join(root, '.zcode', 'v2', 'provider_config.json');
  let config = null;
  try {
    config = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (_) { return null; }
  const rules = config?.config?.providerConfigRules?.providerRules;
  if (!Array.isArray(rules)) return null;
  for (const rule of rules) {
    if (!rule || typeof rule !== 'object') continue;
    if (!isKimiProviderId(rule.providerId) && !isKimiProviderId(rule.templateId)) continue;
    const apiKey = ruleApiKey(rule);
    if (!apiKey) continue;
    const baseUrl = ruleBase(rule);
    if (!baseUrl) continue;
    return { baseUrl, apiKey, templateId: rule.templateId || rule.providerId || '', from: 'ZCode Kimi API' };
  }
  return null;
}

// 用户显式停用的源（墓碑 id）：主进程在补种前告知，命中的源只补 Key、不启用。
let offIdsDefault = new Set();
function setOffIds(ids) {
  offIdsDefault = ids instanceof Set ? ids : new Set(Array.isArray(ids) ? ids : []);
}

/**
 * 幂等补种：已有 moonshot 源且带 Key 时完全不动（尊重用户名称/启停/地址）；
 * 缺 Key 的条目（默认模板或刚添加未填）补上 Key 并启用，否则补种出来的源永远不可见。
 * 用户显式删除源后，若 ZCode 仍配置该 Key，下次启动会再次补种（与 Kimi 桌面版规则一致）。
 * @param {Set<string>|string[]} [offIds] 墓碑 id 集合：用户显式停用过的源只补 Key，不启用。
 * @returns {boolean} 是否改动了 providers
 */
function seedProvider(providers, detected, offIds) {
  if (!Array.isArray(providers) || !detected) return false;
  const apiKey = typeof detected.apiKey === 'string' ? detected.apiKey.trim() : '';
  if (!apiKey) return false;
  const off = offIds === undefined ? offIdsDefault : (offIds instanceof Set ? offIds : new Set(Array.isArray(offIds) ? offIds : []));
  const existing = providers.find((p) => p && p.type === 'moonshot');
  if (existing) {
    if (typeof existing.apiKey === 'string' && existing.apiKey.trim()) return false;
    existing.apiKey = apiKey;
    if (!existing.baseUrl && detected.baseUrl) existing.baseUrl = normBase(detected.baseUrl);
    // 墓碑里的源是用户显式停用过的：补 Key 也不启用。
    if (!off.has(existing.id)) existing.enabled = true;
    return true;
  }
  let id = 'kimi-api';
  let n = 2;
  while (providers.some((p) => p && p.id === id)) id = 'kimi-api-' + n++;
  providers.push({
    id,
    type: 'moonshot',
    name: 'Kimi API',
    enabled: true,
    character: 'kimi',
    baseUrl: normBase(detected.baseUrl),
    apiKey,
    lowBalance: 5,
    warnPercent: 90,
  });
  return true;
}

module.exports = {
  DEFAULT_BASE,
  TEMPLATE_BASES,
  normBase,
  isKimiCodeBase,
  parseBalance,
  fetchSnapshot,
  detectFromZcode,
  seedProvider,
  setOffIds,
};
