'use strict';
(function (root) {
  // 中转站计费口径：new-api 类数据源，或 Gemini CLI 走中转站时（快照里带 relay 标记）
  const isRelay = (p, s) => !!(p && (p.type === 'newapi' || p.type === 'openai'
    || (s && s.relay === true)
    || (p.type === 'gemini' && (p.auth === 'relay' || !!p.baseUrl))));
  function relayMetric(snapshot, ledger, now = new Date()) {
    const s = snapshot || {}, currency = s.currency || 'USD';
    if (Number.isFinite(s.balance)) return { label: '余额', value: s.balance, currency, hint: s.extra && s.extra.mode === 'token' ? '令牌剩余额度' : '账户余额' };
    // 本地 ledger 只覆盖桌宠运行时的余额/累计差额，不能代表完整自然日。
    // billing usage 还可能忽略日期参数；禁止拿观测值或累计值冒充今日用量。
    return { label: '账户余额', value: null, currency, hint: '需配置系统访问令牌＋用户 ID；API Key 无法查询账户余额' };
  }
  // 五态分类：有效零走正常展示（红色已用百分比），其余四态从错误文本归类，气泡与面板共用一套口径。
  function errorKind(error) {
    const e = String(error || '');
    if (/401|403|令牌|凭证|登录|unauthorized|forbidden/i.test(e)) return { kind: 'auth', label: '凭证失效' };
    if (/429|rate.?limit|限流|throttl/i.test(e)) return { kind: 'rate', label: '限流' };
    if (/无额度字段|缺字段|无可用数据|日志已过期/i.test(e)) return { kind: 'missing', label: '数据不可用' };
    if (/HTTP 0|fetch|network|ERR_|timeout|timed?.?out|aborted|ECONN|reset|HTTP 5\d\d/i.test(e)) return { kind: 'network', label: '网络失败' };
    return { kind: 'unknown', label: '获取失败' };
  }
  const usage = { isRelay, relayMetric, errorKind };
  if (typeof module === 'object' && module.exports) module.exports = usage;
  else root.PetUsage = usage;
})(typeof globalThis === 'object' ? globalThis : this);
