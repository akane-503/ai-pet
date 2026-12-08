'use strict';
// 检测“当前在用哪个 agent”：看各家本地会话目录最近写入时间
const fs = require('fs');
const path = require('path');

function statMtime(p) { try { return fs.statSync(p).mtimeMs; } catch (_) { return 0; } }

function newestInDir(dir, { depth = 1, filter = null, limitDirs = 6 } = {}) {
  let best = 0;
  try {
    const ents = fs.readdirSync(dir, { withFileTypes: true });
    const dirs = [];
    for (const e of ents) {
      const fp = path.join(dir, e.name);
      if (e.isDirectory()) { if (depth > 0) dirs.push(fp); }
      else if (!filter || filter(e.name)) best = Math.max(best, statMtime(fp));
    }
    if (depth > 0 && dirs.length) {
      const scored = dirs.map((d) => ({ d, m: statMtime(d) })).sort((a, b) => b.m - a.m).slice(0, limitDirs);
      for (const { d } of scored) best = Math.max(best, newestInDir(d, { depth: depth - 1, filter, limitDirs }));
    }
  } catch (_) { /* ignore */ }
  return best;
}

function codexActivity(codexDir) {
  const root = path.join(codexDir, 'sessions');
  let best = 0;
  try {
    const years = fs.readdirSync(root).filter((x) => /^\d{4}$/.test(x)).sort().slice(-1);
    for (const y of years) {
      const months = fs.readdirSync(path.join(root, y)).filter((x) => /^\d{2}$/.test(x)).sort().slice(-1);
      for (const m of months) {
        const days = fs.readdirSync(path.join(root, y, m)).filter((x) => /^\d{2}$/.test(x)).sort().slice(-2);
        for (const d of days) best = Math.max(best, newestInDir(path.join(root, y, m, d), { depth: 0, filter: (n) => n.endsWith('.jsonl') }));
      }
    }
  } catch (_) { /* */ }
  // history.jsonl 在桌面版空闲时也会被改写，不能拿它判断「人正在用 Codex」。
  return best;
}

// MiniMax Code：会话在 ~/.minimax/v2/sqlite/runtime-state.sqlite（WAL）。
// 只认「人」的消息：后台 agent 会写 role='assistant'，按任意消息判断会把它和 ZCode 来回抢。
// 也不拿 local_runtime_sessions.updated_at_ms 兜底：该字段随状态机写，后台运行同样会更新。
// 读库失败（不存在/被锁/表缺失）一律返回 0，不影响其它工具。
function minimaxActivity(dbPath) {
  if (!dbPath) return 0;
  let db;
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(dbPath, { readOnly: true });
  } catch (_) { return 0; }
  try {
    const m = db.prepare("select coalesce(max(created_at_ms), 0) t from local_runtime_message_rows where role = 'user'").get();
    return m ? (Number(m.t) || 0) : 0;
  } catch (_) { return 0; }
  finally { try { db.close(); } catch (_) { /* */ } }
}

// Antigravity：~/.gemini/antigravity/conversation_summaries.db 的 last_user_input_time 是真人输入时间（UTC 文本）。
// 0001-01-01 是「还没输入过」的哨兵行，要滤掉，否则 Date.parse 会给出 2001 年的假时间。
// 读库失败/无行/解析失败/未来时间一律返回 0，不影响其它工具。
function antigravityActivity(dbPath) {
  if (!dbPath) return 0;
  let db;
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(dbPath, { readOnly: true });
  } catch (_) { return 0; }
  try {
    const m = db.prepare("select max(last_user_input_time) t from conversation_summaries where last_user_input_time not like '0001%'").get();
    const raw = m && m.t ? String(m.t) : '';
    if (!raw) return 0;
    const at = Date.parse(raw);
    if (!at || at > Date.now()) return 0;
    return at;
  } catch (_) { return 0; }
  finally { try { db.close(); } catch (_) { /* */ } }
}

// Qoder：~/.qoder-cn/projects/<路径编码>/<uuid>.jsonl，Claude Code 同构。
// Qoder 会把工具结果也写成 type:'user'（带 toolUseResult / content[].type='tool_result'），
// 那不是人打的字；activity 只认真正的用户消息（文本），assistant 与文件 mtime 同样不算。
// 大文件只读尾部（最近的用户消息必然在写入端）；mtime 早于判定窗口的文件直接跳过。
const QODER_TAIL = 512 * 1024;
const QODER_FULL_MAX = 2 * 1024 * 1024;
function qoderHumanUser(o) {
  if (!o || o.type !== 'user' || o.isSidechain || Object.prototype.hasOwnProperty.call(o, 'toolUseResult')) return false;
  const c = o.message && o.message.content;
  if (c === undefined || c === null) return true;
  if (typeof c === 'string') return !!c.trim();
  if (!Array.isArray(c) || !c.length) return true;
  return c.some((x) => x && /^(text|input_text)$/.test(String(x.type || '')) && String(x.text || '').trim());
}
function qoderNewestUser(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const bytes = size <= QODER_FULL_MAX ? size : QODER_TAIL;
    const start = Math.max(0, size - bytes);
    const b = Buffer.alloc(size - start);
    if (b.length) fs.readSync(fd, b, 0, b.length, start);
    const lines = b.toString('utf8').split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      let o; try { o = JSON.parse(lines[i]); } catch (_) { continue; }
      if (!qoderHumanUser(o)) continue;
      const t = Date.parse(o.timestamp || '');
      if (t) return t;
    }
  } catch (_) { /* 正在写的半截行/读不到就跳过 */ }
  finally { if (fd !== undefined) { try { fs.closeSync(fd); } catch (_) { /* */ } } }
  return 0;
}
function qoderActivity(dir, { since = 0 } = {}) {
  let best = 0;
  if (!dir) return 0;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const proj = path.join(dir, e.name);
      let files = [];
      try { files = fs.readdirSync(proj, { withFileTypes: true }); } catch (_) { continue; }
      for (const f of files) {
        if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
        const file = path.join(proj, f.name);
        // 用户时间不可能晚于文件 mtime：早于窗口的文件不必读
        if (since && statMtime(file) < since) continue;
        best = Math.max(best, qoderNewestUser(file));
      }
    }
  } catch (_) { /* 目录缺失/不可读：静默跳过 */ }
  return best;
}

function claudeActivity(claudeDir) {
  if (!claudeDir) return 0;
  return newestInDir(path.join(claudeDir, 'projects'), { depth: 1, filter: (n) => n.endsWith('.jsonl'), limitDirs: 5 });
}

function readText(p) { try { return fs.readFileSync(p, 'utf8'); } catch (_) { return ''; } }

function detectClaudeDirs(cfg) {
  const out = [];
  if (cfg.claudeDir) out.push(cfg.claudeDir);
  const home = process.env.USERPROFILE || '';
  if (home) out.push(path.join(home, '.claude'));
  try {
    const cc = JSON.parse(readText(path.join(home, '.cc-switch', 'settings.json')));
    if (cc && cc.claudeConfigDir) out.push(cc.claudeConfigDir);
  } catch (_) { /* */ }
  out.push(...wslClaudeDirs());
  return Array.from(new Set(out.filter(Boolean)));
}

// WSL 里的 Claude Code：注册表列发行版，再找 \\wsl.localhost\<发行版>\home\*\.claude
// shortcut: 每次运行只探测一次，新装发行版/新建用户要重启桌宠才认
let wslDirs = null;
function wslDistros(regOut) {
  return [...String(regOut).matchAll(/DistributionName\s+REG_SZ\s+(.+?)\s*$/gm)].map((m) => m[1]);
}
function wslClaudeDirs() {
  if (wslDirs) return wslDirs;
  wslDirs = [];
  if (process.platform !== 'win32') return wslDirs;
  try {
    const reg = require('child_process').execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss', '/s', '/v', 'DistributionName'], { encoding: 'utf8', timeout: 5000, windowsHide: true });
    for (const distro of wslDistros(reg)) {
      const homeDir = `\\\\wsl.localhost\\${distro}\\home`;
      let users = [];
      try { users = fs.readdirSync(homeDir); } catch (_) { continue; }
      for (const u of users) { const d = path.join(homeDir, u, '.claude'); if (statMtime(d)) wslDirs.push(d); }
    }
  } catch (_) { /* 没装 WSL */ }
  return wslDirs;
}

function detect(cfg, providers, agents = []) {
  const defaults = require('./config').defaultConfig().activity;
  cfg = { ...cfg };
  for (const key of ['codexDir','geminiDir','qwenDir','zcodeDir','kimiDir']) if (!cfg[key]) cfg[key] = defaults[key];
  const now = Date.now();
  const windowMs = (Number(cfg.windowMin) || 15) * 60000;
  const det = {};
  const codexP = providers.find((p) => p.type === 'codex' && p.enabled);
  const codexDir = (codexP && codexP.codexHome) || cfg.codexDir;
  if (codexDir) {
    const t = codexActivity(codexDir);
    // Codex 如果被路由到 DeepSeek（旧大肥鱼桥接），算 DeepSeek 活跃
    const key = codexRoute(cfg, providers);
    det[key] = Math.max(det[key] || 0, t);
  }
  let claudeT = 0;
  for (const d of detectClaudeDirs(cfg)) claudeT = Math.max(claudeT, claudeActivity(d));
  if (claudeT) {
    // Claude Code 当前接的是谁：看 settings.json 的 BASE_URL
    const key = claudeRoute(cfg);
    det[key] = Math.max(det[key] || 0, claudeT);
  }
  const zcodeDir = cfg.zcodeDir || path.join(process.env.USERPROFILE || '', '.zcode');
  if (zcodeDir) {
    let t = 0;
    for (const sub of [['cli', 'rollout'], ['v2', 'checkpoints'], ['workspace']]) t = Math.max(t, newestInDir(path.join(zcodeDir, ...sub), { depth: 2, limitDirs: 4 }));
    if (t) det.zcode = Math.max(det.zcode || 0, t);
  }
  if (cfg.geminiDir) { const t = newestInDir(path.join(cfg.geminiDir, 'tmp'), { depth: 2, limitDirs: 4 }); if (t) det.gemini = Math.max(det.gemini || 0, t); }
  if (cfg.qwenDir) { const t = newestInDir(path.join(cfg.qwenDir, 'projects'), { depth: 1, limitDirs: 4 }); if (t) det.qwen = Math.max(det.qwen || 0, t); }
  // Kimi 桌面版：kimi-agent 目录下的状态文件（会话用量/模型/改动日志）随 Kimi Work 干活更新
  if (cfg.kimiDir) { const t = newestInDir(cfg.kimiDir, { depth: 0, filter: (n) => n.endsWith('.json') }); if (t) det.kimi = Math.max(det.kimi || 0, t); }
  // Qoder 的目录是两层且必须按真人消息判活跃：不能走这层 mtime 扫描（见下面的 qoderActivity）。
  for (const a of agents) { if (a.id === 'qoder') continue; const t = a.dir ? newestInDir(a.dir, { depth: 1, limitDirs: 4 }) : 0; if (t) det[a.id] = Math.max(det[a.id] || 0, t); }
  // MiniMax Code：预置没有 dir，会话在 sqlite；用 agent 的 sessionDb（测试可覆盖）否则用预置默认路径。
  const minimaxDb = (agents.find((a) => a && a.id === 'minimax-code' && a.sessionDb) || {}).sessionDb
    || (require('./config').AGENT_PRESETS.find((a) => a.id === 'minimax-code') || {}).sessionDb;
  if (minimaxDb) { const t = minimaxActivity(minimaxDb); if (t) det['minimax-code'] = Math.max(det['minimax-code'] || 0, t); }
  // Antigravity：预置没有 dir，会话在 sqlite；只认用户已加进工具列表的 agent（它的 sessionDb 来自预置）。
  const antigravityDb = (agents.find((a) => a && a.id === 'antigravity' && a.sessionDb) || {}).sessionDb;
  if (antigravityDb) { const t = antigravityActivity(antigravityDb); if (t) det['antigravity'] = Math.max(det['antigravity'] || 0, t); }
  // Qoder：预置的 dir 是 projects 根，下面还有一层「项目目录」；测试可用 agent.dir 覆盖。
  const qoderDir = (agents.find((a) => a && a.id === 'qoder' && a.dir) || {}).dir
    || (require('./config').AGENT_PRESETS.find((a) => a.id === 'qoder') || {}).dir;
  if (qoderDir) { const t = qoderActivity(qoderDir, { since: now - windowMs }); if (t) det.qoder = Math.max(det.qoder || 0, t); }
  let active = null, at = 0;
  for (const [k, t] of Object.entries(det)) { if (t > at) { at = t; active = k; } }
  if (!active || now - at > windowMs) return { active: null, at, details: det };
  return { active, at, details: det };
}

// 窗口标题 → 角色。本地 agent 只认应用主窗口标题；网页类只认浏览器标签页标题以服务名开头的情况
const BROWSER_RE = /(Google Chrome|Microsoft​? Edge|Mozilla Firefox|Chromium|Opera|Vivaldi|Brave|哔哩哔哩|bilibili)/i;
const BROWSER_EXE = /^(chrome|msedge|firefox|brave|opera|vivaldi|chromium|360chrome|360se|qqbrowser|quark|sogouexplorer)\.exe$/i;
// 浏览器窗口标题是「页面名 - Google Chrome」。先剥掉浏览器尾巴，再认页面名，避免「Google Gemini - Google Chrome」对不上 /^Gemini/。
const BROWSER_TAIL = /(?:\s+and \d+ more pages|\s+和另(?:外|其他)?\s*\d+\s*个(?:标签页|页面|标签))?(?:\s+-\s+(?:Personal|Work|个人|个人资料(?:\s*\d+)?|Profile \d+))?\s+-\s+(?:Google Chrome|Microsoft\u200b? Edge|Mozilla Firefox|Chromium|Opera|Vivaldi|Brave|360极速浏览器|360安全浏览器|QQ浏览器|夸克)\s*$/i;
function browserPageTitle(title) {
  return String(title || '').trim().replace(BROWSER_TAIL, '').trim();
}
// Claude Code 终端标题：空闲 "✳ Claude Code"，干活时 "◑ <任务摘要>"（开头是转圈符号）
const SPINNER_RE = /^[✳✶✷✸✹✺✻✼✽◐◑◒◓●○◉◌◍⏺⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏·]\s/;
const NATIVE_RULES = [
  [/^Grok Bot(\s*[-–—|]|$)/i, 'grok'],
  [/DeepSeek Harness|^DSH (?:Desktop|NEXT)(\s*[-–—|]|$)/i, 'deepseek'],
  [/^ZCode(\s*[-–—|]|$)/i, 'zcode'],
  [/Claude Code/i, 'claude'],
  // pi 在终端里跑，且把自己的标题设成「π - 项目名」（希腊字母 π，不是拉丁 pi）；cmd 兜底是命令行 pi 开头
  [/^[ππ](\s*[-–—|:]|$)/i, 'pi'],
  [/^pi(\s|\.|[-–—:）)]|$)/i, 'pi'],
  [/^(Codex|ChatGPT)(\s*[-–—|]|$)/i, 'codex'],
  [/^(?:Google\s+)?Gemini(\s*[-–—|]|$)/i, 'gemini'],
  [/^Kimi\s*(智能助手)?(\s*[-–—|]|$)/, 'kimi'],
];
const WEB_RULES = [
  [/^(?:Google\s+)?Gemini\b/i, 'gemini'], [/^(?:NotebookLM|NoteLLM)\b/i, 'gemini'],
  [/^Kimi\b/i, 'kimi'], [/^(Qwen|千问|通义)/i, 'qwen'], [/^Grok\b/i, 'grok'], [/^(豆包|Doubao)/i, 'seed'],
  [/^(DeepSeek)\b/i, 'deepseek'], [/^(ChatGPT|Codex)\b/i, 'codex'], [/^Claude\b/i, 'claude'], [/^(智谱|GLM|Z\.ai|ZCode)\b/i, 'zcode'],
];
function webCharacter(title) {
  const page = browserPageTitle(title);
  for (const [re, id] of WEB_RULES) if (re.test(page)) return id;
  // 对话标题在前、产品名在后：「帮我改设置 - Gemini」，文章标题里顺带提到 Gemini 不算。
  if (/(?:[-–—|·])\s*(?:Google\s+)?Gemini\s*$/i.test(page)) return 'gemini';
  if (/(?:[-–—|·])\s*(?:NotebookLM|NoteLLM)\s*$/i.test(page)) return 'gemini';
  return null;
}
const WINDOW_RULES = [...NATIVE_RULES, ...WEB_RULES];
function characterForTitle(title) {
  if (!title) return null;
  const t = String(title).trim();
  if (BROWSER_RE.test(t)) return webCharacter(t);
  for (const [re, id] of NATIVE_RULES) if (re.test(t)) return id;
  return null;
}
// 自定义 agent：进程名（| 分隔）或窗口标题正则，优先于内置规则。
function agentForWindow(win, agents = []) {
  const exe = String(win.processName || '').toLowerCase(), title = String(win.title || '').trim();
  for (const a of agents) {
    if (a.process && String(a.process).toLowerCase().split('|').map((x) => x.trim()).includes(exe)) return a.id;
    if (a.title && title) { try { if (new RegExp(a.title, 'i').test(title)) return a.id; } catch (_) { /* 用户正则写错就跳过 */ } }
  }
  return null;
}
// 原生应用看进程名，标题可随会话变化；转圈标题只在终端中判定。
function characterForWindow(win, agents = []) {
  if (!win) return null;
  const custom = agentForWindow(win, agents); if (custom) return custom;
  const exe = String(win.processName || '').toLowerCase();
  const native = { 'chatgpt.exe': 'codex', 'codex.exe': 'codex', 'dsh desktop.exe': 'deepseek', 'dsh next.exe': 'deepseek', 'zcode.exe': 'zcode', 'claude.exe': 'claude', 'gemini.exe': 'gemini', 'kimi.exe': 'kimi', 'qianwen.exe': 'qwen' };
  if (exe === 'grok bot.exe') return 'grok';
  if (native[exe]) return native[exe];
  if (BROWSER_EXE.test(exe) || BROWSER_RE.test(win.title || '')) return webCharacter(win.title);
  const terminal = /^(windowsterminal|openconsole|conhost|mintty|wezterm-gui)\.exe$/.test(exe) || /CASCADIA|ConsoleWindowClass|mintty/i.test(win.cls || '');
  if (terminal && SPINNER_RE.test(String(win.title || '').trim())) return 'claude';
  return characterForTitle(win.title);
}
function codexRoute(cfg, providers = []) {
  const p = providers.find((x) => x.type === 'codex' && x.enabled);
  const dir = (p && p.codexHome) || cfg.codexDir;
  if (!dir) return 'codex';
  const mode = readText(path.join(dir, 'big-fish-pet', 'conversation-mode.txt')).trim();
  const match = /^\s*model_provider\s*=\s*"([^"]+)"/m.exec(readText(path.join(dir, 'config.toml')));
  const name = (match ? match[1] : '').toLowerCase();
  if (mode === 'deepseek' || name.includes('deepseek')) return 'deepseek';
  if (/zhipu|glm|zcode/.test(name)) return 'zcode';
  return 'codex';
}
function routeForWindow(win, cfg, providers = [], agents = []) {
  const custom = win && agentForWindow(win, agents); if (custom) return custom;
  const key = characterForWindow(win);
  // 网页的服务名就是角色，不能被本地 CLI 的路由配置覆盖。
  const browser = BROWSER_EXE.test(win && win.processName || '') || BROWSER_RE.test(win && win.title || '');
  if (browser) return key;
  return key === 'claude' ? claudeRoute(cfg) : key === 'codex' ? codexRoute(cfg, providers) : key;
}
// Claude Code 实际接的是谁（看 settings.json 的 BASE_URL）
function claudeRoute(cfg) {
  const files = [...(cfg.claudeSettingsPath ? [cfg.claudeSettingsPath] : []), ...detectClaudeDirs(cfg).map((d) => path.join(d, 'settings.json'))];
  for (const file of files) {
    const st = readText(file);
    const m = /"ANTHROPIC_BASE_URL"\s*:\s*"([^"]+)"/.exec(st);
    if (m) { const u = m[1].toLowerCase(); if (u.includes('bigmodel') || u.includes('z.ai')) return 'zcode'; if (u.includes('deepseek')) return 'deepseek'; return 'claude'; }
  }
  return 'claude';
}
// 前台和用户最近的选择优先，防止后台日志/定时任务抢角色。
function isBrowserWindow(win) {
  if (!win) return false;
  return BROWSER_EXE.test(String(win.processName || '')) || BROWSER_RE.test(win.title || '');
}
function selectCharacter({ appearance, foreground = {}, recent = {}, activity = {}, now = Date.now(), charOf = (k) => k }) {
  if (appearance.character && appearance.character !== 'auto') return { character: appearance.character, why: '手动指定' };
  if (foreground.character && now - foreground.at < 3000) return { character: foreground.character, why: `前台是 ${foreground.label || foreground.character}` };
  // 前台是浏览器但页面名对不上任何工具：不要让 ~/.codex 的后台写入把角色抢走。
  if (foreground.browsing && !foreground.character) {
    if (recent.character && now - recent.at < 2 * 60000) return { character: recent.character, why: '这个网页还没认出，先沿用刚才的角色' };
    return { character: appearance.favorite || 'deepseek', why: '网页认不出，不跟后台日志' };
  }
  if (recent.character && now - recent.at < 10000) return { character: recent.character, why: `最近${recent.reason === 'launch' ? '打开' : '用过'} ${recent.label || recent.character}` };
  const recentWrites = Object.entries(activity.details || {}).filter(([, t]) => now - t >= 0 && now - t < 90000).sort((a, b) => b[1] - a[1]);
  for (const [key] of recentWrites) { const character = charOf(key); if (character) return { character, why: `${key} 最近有更新` }; }
  if (recent.character && now - recent.at < 10 * 60000) return { character: recent.character, why: `最近用过 ${recent.character}` };
  if (activity.active) { const character = charOf(activity.active); if (character) return { character, why: `最近活跃 ${activity.active}` }; }
  return { character: appearance.favorite || 'deepseek', why: '空闲，回落角色' };
}
module.exports = { detect, detectClaudeDirs, wslDistros, qoderActivity, antigravityActivity, characterForTitle, characterForWindow, routeForWindow, codexRoute, claudeRoute, selectCharacter, isBrowserWindow, browserPageTitle, webCharacter, WINDOW_RULES };
