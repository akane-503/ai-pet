'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ADAPTER = 'ccswitch-usage';

// Match the stored request declaration as data. The extractor is never evaluated.
const REQUEST = /^\s*\(\s*\{\s*request\s*:\s*\{\s*url\s*:\s*(["'])(https:\/\/[^"'\s]+\/v1\/usage)\1\s*,\s*method\s*:\s*(["'])GET\3\s*,\s*headers\s*:\s*\{\s*["']?Authorization["']?\s*:\s*(["'])Bearer \{\{apiKey\}\}\4\s*,?\s*\}\s*,?\s*\}\s*,\s*extractor\s*:/;

// Reviewed extractor fingerprint, including its explicit RMB fallback. Whitespace
// within the expression is retained so comments, rewrites and added code cannot
// inherit its fallback.
const RMB_EXTRACTOR = 'f7293e5fb1ef93dd1d32f0703cd8e50caa81541b72ea0b61ec980cf18077e926';
const DIRECT_EXTRACTOR = /^\(\s*([A-Za-z_$][\w$]*)\s*\)\s*=>\s*\(\s*\{\s*isValid\s*:\s*\1\.isValid\s*,\s*remaining\s*:\s*\1\.remaining\s*,\s*unit\s*:\s*\1\.unit\s*,?\s*\}\s*\)\s*,?\s*\}\s*\)\s*;?$/;

function httpsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash ? url : null;
  } catch (_) {
    return null;
  }
}

function sameAccount(a, b) {
  const url = httpsUrl(a.baseUrl);
  return !!url && url.origin === httpsUrl(b.baseUrl)?.origin && !!a.apiKey && a.apiKey === b.apiKey;
}

function validEndpoint(baseUrl, usageUrl) {
  const inference = httpsUrl(baseUrl);
  const query = httpsUrl(usageUrl);
  return !!inference && !!query && inference.origin === query.origin && query.pathname === '/v1/usage';
}

// Codex stores the selected inference provider in TOML. Only read the small,
// literal subset needed to identify its URL, refusing ambiguous definitions.
function codexBaseUrl(text) {
  if (typeof text !== 'string') return '';
  const sections = new Map();
  let section = '';
  for (const line of text.split(/\r?\n/)) {
    const header = /^\s*\[([^\]]+)\]\s*(?:#.*)?$/.exec(line);
    if (header) {
      section = header[1].trim();
      if (sections.has(section)) return '';
      sections.set(section, new Map());
      continue;
    }
    if (/^\s*\[/.test(line)) {
      section = null;
      continue;
    }
    const field = /^\s*(model_provider|base_url)\s*=\s*(["'])([^"'\\]*)\2\s*(?:#.*)?$/.exec(line);
    if (!field || section === null) continue;
    if (!sections.has(section)) sections.set(section, new Map());
    const fields = sections.get(section);
    if (fields.has(field[1])) return '';
    fields.set(field[1], field[3]);
  }
  const root = sections.get('');
  const selected = root?.get('model_provider');
  if (selected && !/^[\w-]+$/.test(selected)) return '';
  return selected
    ? sections.get('model_providers.' + selected)?.get('base_url')
      || sections.get('model_providers."' + selected + '"')?.get('base_url')
      || sections.get("model_providers.'" + selected + "'")?.get('base_url') || ''
    : root?.get('base_url') || '';
}

function readCredentials(type, config) {
  const env = config?.env || {};
  if (type === 'claude' || type === 'claude-desktop') {
    return { baseUrl: env.ANTHROPIC_BASE_URL, apiKey: env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY || env.OPENROUTER_API_KEY || env.GOOGLE_API_KEY };
  }
  if (type === 'codex') return { baseUrl: codexBaseUrl(config?.config), apiKey: config?.auth?.OPENAI_API_KEY };
  if (type === 'gemini') return { baseUrl: env.GOOGLE_GEMINI_BASE_URL || env.GEMINI_BASE_URL, apiKey: env.GEMINI_API_KEY || env.GOOGLE_API_KEY };
  return null;
}

function parseRow(row) {
  try {
    const auth = readCredentials(row.app_type, JSON.parse(row.settings_config));
    if (!auth || typeof auth.baseUrl !== 'string' || typeof auth.apiKey !== 'string' || !auth.apiKey.trim()) return null;
    const source = { baseUrl: auth.baseUrl.trim(), apiKey: auth.apiKey.trim(), from: 'CC Switch (' + row.app_type + ')' };
    let meta;
    try { meta = JSON.parse(row.meta || '{}'); } catch (_) { return { ...source, manualOnly: true }; }
    const usage = meta?.usage_script;
    if (!usage?.enabled) return source;
    const manual = { ...source, manualOnly: true };
    if (usage.language !== 'javascript' || typeof usage.code !== 'string') return manual;
    // A separate query credential/identity is outside this contract.
    if (usage.apiKey || usage.accessToken || usage.userId || usage.baseUrl) return manual;
    const match = REQUEST.exec(usage.code);
    if (!match || !validEndpoint(source.baseUrl, match[2])) return manual;
    const extractor = usage.code.slice(match[0].length).trim().replace(/\r\n/g, '\n');
    const fingerprint = crypto.createHash('sha256').update(extractor).digest('hex');
    const usageCurrency = fingerprint === RMB_EXTRACTOR ? 'CNY' : null;
    if (!usageCurrency && !DIRECT_EXTRACTOR.test(extractor)) return manual;
    return { ...source, type: 'custom', adapter: ADAPTER, usageUrl: new URL(match[2]).href, usageCurrency };
  } catch (_) {
    return null;
  }
}

function discover(home) {
  const file = path.join(home, '.cc-switch', 'cc-switch.db');
  if (!fs.existsSync(file)) return [];
  let db;
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(file, { readOnly: true });
    const rows = db.prepare('SELECT app_type, settings_config, meta FROM providers ORDER BY app_type, id').all();
    return rows.map(parseRow).filter(Boolean);
  } catch (_) {
    return [];
  } finally {
    db?.close();
  }
}

module.exports = { ADAPTER, discover, parseRow, validEndpoint, sameAccount };
