'use strict';
const impls = {
  deepseek: require('./deepseek'),
  codex: require('./codex'),
  newapi: require('./newapi'),
  openai: require('./newapi'),
  gemini: require('./gemini'),
  zhipu: require('./zhipu'),
  'claude-oauth': require('./claude-oauth'),
  cursor: require('./cursor'),
  kimi: require('./kimi'),
  qoder: require('./qoder'),
  antigravity: require('./antigravity'),
  moonshot: require('./moonshot'),
  minimax: require('./minimax'),
  custom: require('./custom'),
};

// family 只用于设置页分组与徽标：官方 harness（订阅/登录）、模型 API（按量余额）、中转与自定义。
const TYPE_META = {
  deepseek: { label: 'DeepSeek 官方', fields: ['apiKey', 'lowBalance'], kind: 'balance', defaultCharacter: 'deepseek', family: 'api' },
  codex: { label: 'Codex / ChatGPT 账号', fields: ['codexHome', 'warnPercent'], kind: 'window', defaultCharacter: 'codex', family: 'harness' },
  newapi: { label: '中转站 (new-api / one-api)', fields: ['baseUrl', 'apiKey', 'accessToken', 'userId', 'lowBalance', 'announcements'], kind: 'balance', defaultCharacter: 'claude', family: 'relay' },
  gemini: { label: 'Gemini CLI（OAuth / 中转站）', fields: ['baseUrl', 'apiKey', 'accessToken', 'userId', 'credentialsPath', 'project', 'auth', 'warnPercent'], kind: 'window', defaultCharacter: 'gemini', family: 'harness' },
  zhipu: { label: '智谱 GLM / Z.ai Coding Plan', fields: ['baseUrl', 'apiKey', 'warnPercent'], kind: 'window', defaultCharacter: 'zcode', family: 'harness' },
  'claude-oauth': { label: 'Claude 订阅 (Claude Code 登录)', fields: ['credentialsPath', 'warnPercent'], kind: 'window', defaultCharacter: 'claude', family: 'harness' },
  cursor: { label: 'Cursor / Grok Bot 订阅（读 Cursor 本机登录）', fields: ['dbPath', 'cookie', 'warnPercent'], kind: 'window', defaultCharacter: 'grok', family: 'harness' },
  kimi: { label: 'Kimi 桌面版（Kimi Work）', fields: ['agentDir', 'warnPercent'], kind: 'window', defaultCharacter: 'kimi', family: 'harness' },
  antigravity: { label: 'Antigravity（桌面额度）', fields: ['warnPercent'], kind: 'window', defaultCharacter: 'gemini', family: 'harness' },
  qoder: { label: 'Qoder（本地额度快照）', fields: ['logDir', 'warnPercent'], kind: 'window', defaultCharacter: 'qoder', family: 'harness' },
  moonshot: { label: 'Kimi API（Moonshot 开放平台）', fields: ['baseUrl', 'apiKey', 'lowBalance'], kind: 'balance', defaultCharacter: 'kimi', family: 'api' },
  minimax: { label: 'MiniMax（M Plan / API）', fields: ['auth', 'baseUrl', 'apiKey', 'manualCredits', 'warnPercent', 'lowBalance'], kind: 'window', defaultCharacter: 'minimax', family: 'api' },
  custom: { label: '自定义 JSON 接口', fields: ['baseUrl', 'apiKey', 'balancePath', 'usedPath', 'limitPath', 'currency', 'warnPercent'], kind: 'window', defaultCharacter: 'deepseek', family: 'relay' },
};

async function fetchSnapshot(provider, ctx) {
  const impl = impls[provider.type];
  if (!impl) return { providerId: provider.id, type: provider.type, name: provider.name, ok: false, error: '未知类型 ' + provider.type, at: Date.now(), windows: [], lines: [] };
  try {
    const s = await impl.fetchSnapshot(provider, ctx || {});
    s.at = s.at || Date.now();
    return s;
  } catch (e) {
    return { providerId: provider.id, type: provider.type, name: provider.name, ok: false, error: e.message, at: Date.now(), windows: [], lines: [] };
  }
}

module.exports = { fetchSnapshot, TYPE_META, impls };
