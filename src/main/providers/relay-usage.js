'use strict';

const { createHash } = require('node:crypto');
const { base, fmtMoney } = require('./util');
const { validEndpoint } = require('../cc-switch-usage');

function parse(data, usageCurrency = null) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  if (data.isValid === false || data.is_active === false || data.success === false) return null;
  const balance = data.quota?.remaining ?? data.remaining ?? data.balance;
  if (!Number.isFinite(balance)) return null;
  const unit = data.quota?.unit ?? data.unit ?? usageCurrency;
  const currency = typeof unit === 'string' && /^(RMB|CNY|USD|EUR|JPY|HKD)$/i.test(unit) ? unit.toUpperCase() : null;
  return { balance, currency: currency === 'RMB' ? 'CNY' : currency };
}

async function fetchSnapshot(p, request = require('../http').request) {
  const s = base(p);
  s.kind = 'balance';
  s.source = 'api';
  if (!validEndpoint(p.baseUrl, p.usageUrl) || typeof p.apiKey !== 'string' || !p.apiKey.trim()) {
    s.error = '缺少有效的 CC Switch 余额查询配置';
    return s;
  }
  try {
    const result = await request(p.usageUrl, {
      headers: { Authorization: 'Bearer ' + p.apiKey },
      redirect: 'manual',
      timeoutMs: 15000,
    });
    if (!result.ok) {
      s.error = '余额查询失败（HTTP ' + result.status + '）';
      return s;
    }
    const parsed = parse(result.data, p.usageCurrency);
    if (!parsed) {
      s.error = '接口未返回可用余额';
      return s;
    }
    Object.assign(s, parsed, { ok: true });
    const wallet = result.data.wallet_id ?? result.data.walletId ?? result.data.quota?.wallet_id;
    if ((typeof wallet === 'string' && wallet.trim()) || Number.isSafeInteger(wallet)) {
      s.extra.walletId = createHash('sha256').update(String(wallet)).digest('hex');
    }
    s.lines = [p.name + ' 余额 ' + fmtMoney(s.balance, s.currency)];
    return s;
  } catch (_) {
    s.error = '无法连接余额查询接口';
    return s;
  }
}

module.exports = { fetchSnapshot, parse };
