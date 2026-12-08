'use strict';
// MiniMax：M Plan 订阅额度（5 小时/每周窗口）与按量 API 钱包余额。
// 两条端点不是一回事：
//   plan: GET {base}/v1/token_plan/remains  base 默认 https://www.minimax.cn（国际 https://www.minimax.io）
//   api : GET {base}/account/query_balance  base 默认 https://api.minimax.cn
// 响应即使在 HTTP 200 里也可能带 base_resp.status_code（2049 无效 Key / 2062 无套餐 / 1004 未授权），
// 必须检查。M Plan 积分（积分包/已到期订阅）没有 API-Key 查询接口，只能由用户手填 manualCredits 兜底。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { requestRetry } = require('../http');
const { base, num, fmtMoney, fmtCountdown } = require('./util');

const PLAN_BASE_CN = 'https://www.minimax.cn';
const PLAN_BASE_INTL = 'https://www.minimax.io';
const WALLET_BASE_CN = 'https://api.minimax.cn';

// 用户从模板抄来的地址可能带 /v1、/anthropic 之类后缀；两个端点都只认站点根。
function normBase(value, fallback) {
  let text = String(value || '').trim();
  if (!text) return fallback;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = 'https://' + text.replace(/^\/+/, '');
  text = text.replace(/\/+$/, '').replace(/\/v1$/i, '').replace(/\/+$/, '');
  return text || fallback;
}

// 2062 不是“没额度”，而是“没有生效中的订阅窗口”；积分只能去控制台看。
function planError(code, message) {
  const c = num(code, null);
  const detail = String(message || '').replace(/\s+/g, ' ').trim();
  if (c === 2062) return '该 Key 没有活跃的 M Plan 订阅；积分余额需在 MiniMax 控制台查看';
  if (c === 2049) return 'MiniMax API Key 无效';
  return 'MiniMax 额度接口：' + (detail || (c === 0 || c === null ? '响应缺少 model_remains' : 'code ' + c));
}

function windowFrom(total, remaining, percent, endTime, { key, label, windowMinutes, remainsTime }) {
  const totalN = num(total, null);
  const remainN = num(remaining, null);
  const pct = num(percent, null);
  let used = null;
  // current_interval_usage_count / current_weekly_usage_count 是“剩余”语义，
  // 所以无 percent 时用 (total - remaining) / total 才是已用。
  if (pct !== null) used = 100 - pct;
  else if (totalN !== null && totalN > 0 && remainN !== null) used = ((totalN - remainN) / totalN) * 100;
  if (used === null || !Number.isFinite(used)) return null;
  used = Math.max(0, Math.min(100, Math.round(used * 10) / 10));
  const end = num(endTime, null);
  // T-081：total_count=0 的套餐响应没有真实剩余量（usage_count 也恒为 0），
  // 不能把它当成「剩 0」；剩余量置 null，显示退回到 remaining_percent。
  const noTotal = totalN !== null && totalN <= 0;
  return {
    key,
    label,
    usedPercent: used,
    resetsAt: end !== null && end > 0 ? Math.round(end / 1000) : null,
    windowMinutes,
    total: totalN,
    remaining: noTotal ? null : remainN,
    remainsTime: num(remainsTime, null),
  };
}

/** 解析 token_plan/remains（纯函数）。返回 { ok:false, code, error } 或窗口结果。 */
function parsePlan(payload) {
  if (!payload || typeof payload !== 'object') return { ok: false, code: null, error: planError(null, '') };
  const resp = payload.base_resp && typeof payload.base_resp === 'object' ? payload.base_resp : {};
  const code = num(resp.status_code, null);
  const message = typeof resp.status_msg === 'string' ? resp.status_msg : '';
  if (code !== null && code !== 0) return { ok: false, code, error: planError(code, message) };
  const list = Array.isArray(payload.model_remains)
    ? payload.model_remains.filter((item) => item && typeof item === 'object') : [];
  if (!list.length) return { ok: false, code, error: planError(code, message) };

  let chosen = null;
  for (const item of list) {
    const windows = [];
    const interval = windowFrom(
      item.current_interval_total_count,
      item.current_interval_usage_count,
      item.current_interval_remaining_percent,
      item.end_time,
      { key: '5h', label: '5小时', windowMinutes: 300, remainsTime: item.remains_time },
    );
    if (interval) windows.push(interval);
    const weekly = windowFrom(
      item.current_weekly_total_count,
      item.current_weekly_usage_count,
      item.current_weekly_remaining_percent,
      item.weekly_end_time !== undefined ? item.weekly_end_time : item.end_time,
      { key: 'weekly', label: '每周', windowMinutes: 10080, remainsTime: item.weekly_remains_time },
    );
    if (weekly) windows.push(weekly);
    if (!windows.length) continue;
    if (!chosen) chosen = { name: String(item.model_name || '').trim(), windows };
  }
  if (!chosen) return { ok: false, code, error: planError(code, 'model_remains 缺少用量字段') };

  // 任一窗口（5 小时或每周）最紧的那个决定 fraction，避免只盯短窗口把周额度用光。
  const worst = chosen.windows.reduce((max, window) => Math.max(max, window.usedPercent), 0);
  return {
    ok: true,
    plan: chosen.name || null,
    windows: chosen.windows,
    models: list.map((item) => String(item.model_name || '').trim()).filter(Boolean),
    fraction: Math.max(0, Math.min(1, 1 - worst / 100)),
  };
}

/** 解析 account/query_balance（纯函数）。available_amount 是真正可用余额（CNY）。 */
function parseWallet(payload) {
  if (!payload || typeof payload !== 'object') return { ok: false, code: null, error: 'MiniMax 余额接口返回为空' };
  const resp = payload.base_resp && typeof payload.base_resp === 'object' ? payload.base_resp : {};
  const code = num(resp.status_code, null);
  const message = typeof resp.status_msg === 'string' ? resp.status_msg : '';
  if (code !== null && code !== 0) {
    return {
      ok: false,
      code,
      error: code === 2049 ? 'MiniMax API Key 无效' : 'MiniMax 余额接口：' + (message || 'code ' + code),
    };
  }
  const data = payload.data && typeof payload.data === 'object' ? payload.data : payload;
  const available = num(data.available_amount, null);
  if (available === null) return { ok: false, code, error: 'MiniMax 余额接口缺少 available_amount' };
  return {
    ok: true,
    currency: 'CNY',
    balance: available,
    available,
    cash: num(data.cash_balance, null),
    voucher: num(data.voucher_balance, null),
    credit: num(data.credit_balance, null),
  };
}

// p.auth 优先；没有显式 auth 时按 Key/地址猜：sk-cp- 是 M Plan 订阅 Key，api.* 是按量钱包。
function resolveAuth(p) {
  const explicit = String((p && p.auth) || '').toLowerCase();
  if (explicit === 'plan' || explicit === 'api') return explicit;
  if (String((p && p.apiKey) || '').startsWith('sk-cp-')) return 'plan';
  if (String((p && p.baseUrl) || '').includes('api.')) return 'api';
  return 'plan';
}

function manualCreditsOf(p) {
  const value = num(p && p.manualCredits, null);
  return value !== null && value >= 0 ? value : null;
}

function manualFallback(s, credits, failure) {
  s.ok = true;
  s.kind = 'window';
  s.manual = true;
  s.credits = credits;
  s.balance = credits;
  s.currency = '积分';
  s.fraction = null;
  s.lines = ['积分余额（手填） ' + credits, 'M Plan 订阅不可查询（积分包/已到期）'];
  // 保留接口失败原因供悬停/排查，不覆盖手填值。
  s.extra.planError = failure || null;
  return s;
}

function detail(data) {
  const message = data && data.base_resp && data.base_resp.status_msg;
  return typeof message === 'string' && message.trim() ? ' ' + message.replace(/\s+/g, ' ').slice(0, 80) : '';
}

async function fetchPlan(s, p, manual) {
  s.kind = 'window';
  const root = normBase(p.baseUrl, PLAN_BASE_CN);
  const headers = { Authorization: 'Bearer ' + p.apiKey, Accept: 'application/json' };
  let failure = null;
  let payload = null;
  try {
    const response = await requestRetry(root + '/v1/token_plan/remains', { headers, timeoutMs: 20000 });
    payload = response && response.data;
    if (!response || !response.ok) {
      // HTTP 200 也可能失败；先看 base_resp 的精确错误，再退回状态码。
      const parsed = payload ? parsePlan(payload) : null;
      failure = parsed && !parsed.ok ? parsed.error
        : 'MiniMax 额度接口 HTTP ' + (response ? response.status : 0) + detail(payload);
    } else if (!payload) {
      failure = 'MiniMax 额度接口返回为空';
    }
  } catch (error) {
    failure = 'MiniMax 额度接口请求失败 ' + (error && error.message ? error.message : '');
  }

  if (!failure) {
    const parsed = parsePlan(payload);
    if (!parsed.ok) failure = parsed.error;
    else {
      s.ok = true;
      s.plan = parsed.plan;
      s.windows = parsed.windows;
      s.fraction = parsed.fraction;
      s.lines = [parsed.plan ? `MiniMax M Plan · ${parsed.plan}` : 'MiniMax M Plan'];
      const now = Date.now() / 1000;
      for (const window of parsed.windows) {
        const left = window.resetsAt ? fmtCountdown(window.resetsAt - now) : '';
        s.lines.push(`${window.label}剩余 ${Math.round(100 - window.usedPercent)}%` + (left ? ` · ${left}后重置` : ''));
      }
      return s;
    }
  }

  // 积分包/已到期订阅的最常见表现就是 2062；手填积分让用户仍能在桌宠里管理余额。
  if (manual !== null) return manualFallback(s, manual, failure);
  s.error = failure || 'MiniMax 额度接口返回为空';
  return s;
}

async function fetchWallet(s, p, ctx) {
  s.kind = 'balance';
  s.currency = 'CNY';
  const root = normBase(p.baseUrl, WALLET_BASE_CN);
  const headers = { Authorization: 'Bearer ' + p.apiKey, Accept: 'application/json' };
  let response = null;
  try {
    response = await requestRetry(root + '/account/query_balance', { headers, timeoutMs: 20000 });
  } catch (error) {
    s.error = 'MiniMax 余额接口请求失败 ' + (error && error.message ? error.message : '');
    return s;
  }
  if (!response || !response.ok || !response.data) {
    const parsed = response && response.data ? parseWallet(response.data) : null;
    s.error = parsed && !parsed.ok ? parsed.error
      : `MiniMax 余额接口 HTTP ${response ? response.status : 0}` + detail(response && response.data);
    return s;
  }
  const parsed = parseWallet(response.data);
  if (!parsed.ok) { s.error = parsed.error; return s; }
  s.ok = true;
  s.currency = parsed.currency;
  s.balance = parsed.balance;
  s.granted = parsed.voucher;
  s.toppedUp = parsed.cash;
  s.extra.credit = parsed.credit;
  s.lines = [`MiniMax 余额 ${fmtMoney(s.balance, s.currency)}`];
  if (num(s.granted, 0) > 0) s.lines.push(`其中赠送 ${fmtMoney(s.granted, s.currency)}`);
  if (ctx && ctx.wantModels) {
    // MiniMax 没有稳定的按量模型列表端点；保持 null，不用失败请求制造噪音。
  }
  return s;
}

async function fetchSnapshot(p, ctx) {
  const s = base(p);
  if (!p.apiKey) { s.error = '未配置 API Key'; return s; }
  const manual = manualCreditsOf(p);
  if (resolveAuth(p) === 'api') return fetchWallet(s, p, ctx);
  return fetchPlan(s, p, manual);
}

function ruleApiKey(rule) {
  const key = rule?.config?.access?.apiKey || rule?.config?.apiKey || rule?.apiKey;
  return typeof key === 'string' && key.trim() ? key.trim() : '';
}

/**
 * 从 ZCode 的 providerRules 里找所有 MiniMax Key（只读，不打印 Key）。
 * m-plan 订阅按 CN/国际选不同端点；普通 minimax 规则按量钱包。同一 auth+Key 去重。
 * 没有可用规则返回空数组。
 */
function detectFromZcode({ home } = {}) {
  const root = typeof home === 'string' && home ? home : (process.env.USERPROFILE || os.homedir());
  const file = path.join(root, '.zcode', 'v2', 'provider_config.json');
  let config = null;
  try { config = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (_) { return []; }
  const rules = config?.config?.providerConfigRules?.providerRules;
  if (!Array.isArray(rules)) return [];
  const found = [];
  const seen = new Set();
  for (const rule of rules) {
    if (!rule || typeof rule !== 'object') continue;
    const ids = [rule.providerId, rule.templateId]
      .filter((value) => typeof value === 'string' && value.trim())
      .map((value) => value.toLowerCase());
    if (!ids.some((value) => value.includes('minimax'))) continue;
    const apiKey = ruleApiKey(rule);
    if (!apiKey) continue;
    const idText = ids.join(' ');
    const templateId = rule.templateId || rule.providerId || '';
    let detected;
    if (idText.includes('m-plan')) {
      const providerName = String(rule.providerName || rule.name || '');
      const cn = idText.includes('-cn') || /[\u3400-\u9fff]/.test(providerName);
      detected = {
        auth: 'plan',
        baseUrl: cn ? PLAN_BASE_CN : PLAN_BASE_INTL,
        apiKey,
        templateId,
        from: 'ZCode MiniMax',
      };
    } else {
      detected = { auth: 'api', baseUrl: WALLET_BASE_CN, apiKey, templateId, from: 'ZCode MiniMax' };
    }
    const key = detected.auth + '\u0000' + apiKey;
    if (seen.has(key)) continue;
    seen.add(key);
    found.push(detected);
  }
  return found;
}

function providerAuth(provider) {
  const explicit = String((provider && provider.auth) || '').toLowerCase();
  if (explicit === 'plan' || explicit === 'api') return explicit;
  return resolveAuth(provider);
}

// 用户显式停用的源（墓碑 id）：主进程在补种前告知，命中的源只补 Key、不启用。
let offIdsDefault = new Set();
function setOffIds(ids) {
  offIdsDefault = ids instanceof Set ? ids : new Set(Array.isArray(ids) ? ids : []);
}

/**
 * 幂等补种（支持 plan+api 多条）：
 * - 已有同 auth 的 minimax 源且带 Key 时完全不动（尊重名称/启停/地址）；
 * - 缺 Key 的条目（默认模板或刚添加未填）补上 Key 并启用，否则补种出来的源永远不可见；
 * - 没有同 auth 条目才新增，id 固定 minimax-plan / minimax-api。
 * @param {Set<string>|string[]} [offIds] 墓碑 id 集合：用户显式停用过的源只补 Key，不启用。
 * @returns {boolean} 是否改动了 providers
 */
function seedProvider(providers, detected, offIds) {
  if (!Array.isArray(providers) || !detected) return false;
  const off = offIds === undefined ? offIdsDefault : (offIds instanceof Set ? offIds : new Set(Array.isArray(offIds) ? offIds : []));
  const list = Array.isArray(detected) ? detected : [detected];
  let changed = false;
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const apiKey = typeof item.apiKey === 'string' ? item.apiKey.trim() : '';
    if (!apiKey) continue;
    const auth = item.auth === 'api' ? 'api' : 'plan';
    const existing = providers.find((provider) => provider && provider.type === 'minimax' && providerAuth(provider) === auth);
    if (existing) {
      if (typeof existing.apiKey === 'string' && existing.apiKey.trim()) continue;
      existing.apiKey = apiKey;
      // 没有 Key 的默认模板不算用户主动停用；补 Key 与 Kimi API 一样同时启用。
      // 墓碑里的源是用户显式停用过的：补 Key 也不启用。
      if (!off.has(existing.id)) existing.enabled = true;
      changed = true;
      continue;
    }
    const baseUrl = item.baseUrl || (auth === 'plan' ? PLAN_BASE_CN : WALLET_BASE_CN);
    const stem = auth === 'plan' ? 'minimax-plan' : 'minimax-api';
    let id = stem;
    let index = 2;
    while (providers.some((provider) => provider && provider.id === id)) id = stem + '-' + index++;
    providers.push({
      id,
      type: 'minimax',
      name: auth === 'plan' ? 'MiniMax M Plan' : 'MiniMax API',
      enabled: true,
      character: 'minimax',
      auth,
      baseUrl,
      apiKey,
      warnPercent: 90,
      lowBalance: auth === 'api' ? 5 : undefined,
    });
    changed = true;
  }
  return changed;
}

module.exports = {
  PLAN_BASE_CN,
  PLAN_BASE_INTL,
  WALLET_BASE_CN,
  normBase,
  planError,
  parsePlan,
  parseWallet,
  resolveAuth,
  fetchSnapshot,
  detectFromZcode,
  seedProvider,
  setOffIds,
};
