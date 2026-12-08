'use strict';

const { readFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { base, num, fmtMoney } = require('./util');

const QUOTA_URL = 'https://api.wildai.net/aicoding0011/xapi/orders/total_tokens';

function parseQuota(data, now) {
  const planTotal = num(data.total_amount);
  const planUsed = num(data.total_used_amount);
  const dailyLimit = num(data.total_daily_limit_amount);
  const dailyUsed = num(data.today_used_amount);
  const recharge = num(data.recharge_available_amount);
  const expiresAt = Date.parse(data.subscription_expired_at);
  const rechargeExpiresAt = Date.parse(data.recharge_expired_at);
  const activePlan = planTotal > 0 && (!Number.isFinite(expiresAt) || expiresAt > now);
  if (activePlan && (planUsed === null || (dailyLimit > 0 && dailyUsed === null))) return null;
  if (planTotal === null && recharge === null) return null;

  const planRemaining = activePlan ? planTotal - planUsed : 0;
  const dailyRemaining = dailyLimit > 0 ? dailyLimit - dailyUsed : Infinity;
  const rechargeRemaining = rechargeExpiresAt <= now ? 0 : Math.max(0, recharge ?? 0);
  const balance = Math.max(0, Math.min(planRemaining, dailyRemaining)) + rechargeRemaining;
  const usedTotal = activePlan && !rechargeRemaining ? planUsed : undefined;
  return { balance, usedTotal };
}

async function fetchSnapshot(provider, { fetch = globalThis.fetch, home = os.homedir() } = {}) {
  const snapshot = base(provider);
  let token;
  try {
    const authPath = path.join(home, '.code-switch', 'auth.json');
    const auth = JSON.parse((await readFile(authPath, 'utf8')).replace(/^\uFEFF/, ''));
    token = auth?.user_info?.token;
  } catch (_) { /* Login can be missing or replaced while Code Switch refreshes it. */ }
  if (typeof token !== 'string' || !token.trim()) {
    snapshot.error = '请先登录 0011 Code Switch';
    return snapshot;
  }

  try {
    const response = await fetch(QUOTA_URL, {
      method: 'GET',
      redirect: 'error',
      headers: { accesstoken: token, clienttype: '1', language: 'zh', Accept: 'application/json' },
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      snapshot.error = response.status === 401 || response.status === 403
        ? '0011 登录已过期，请重新登录 Code Switch'
        : `0011 额度查询失败（HTTP ${response.status}）`;
      return snapshot;
    }

    const { code, data } = await response.json();
    if (code === 401 || code === 403) {
      snapshot.error = '0011 登录已过期，请重新登录 Code Switch';
      return snapshot;
    }

    const quota = (code === 0 || code === 200) && data && parseQuota(data, snapshot.at);
    if (!quota) {
      snapshot.error = '0011 额度接口未返回有效数据';
      return snapshot;
    }

    return {
      ...snapshot,
      ok: true,
      currency: 'USD',
      ...quota,
      lines: [`${provider.name} 可用额度 ${fmtMoney(quota.balance, 'USD')}`],
    };
  } catch (_) {
    snapshot.error = '0011 额度查询失败';
    return snapshot;
  }
}

module.exports = { fetchSnapshot };
