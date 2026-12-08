'use strict';
const { app, BrowserWindow, ipcMain, screen, Tray, Menu, Notification, shell, nativeImage, powerMonitor, dialog, clipboard, globalShortcut } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { randomUUID } = require('node:crypto');
const { JsonStore, defaultConfig, defaultState, deepMerge, AGENT_PRESETS } = require('./config');
const providers = require('./providers');
const { detectQuotaRoutes, effectiveQuotaProviders, providerTool, pruneDisabledState, quotaSourceIdentity, previousQuotaSnapshot, NATIVE_TYPES, RELAY_TYPES } = require('./quota-route');
const notifyEngine = require('./notify');
const { errorKind, windowUnavailable, quotaWindows, walletIdentity } = require('../shared/usage');
const portraitState = require('../shared/portrait-state');
const portraitGate = require('../shared/portrait-gate');
const harnessKind = require('../shared/harness-kind');
const { codexTurnActive, createCodexCompletionTracker, createUsageRateTracker } = require('./usage-rate');
const usageRate = createUsageRateTracker();
const observeCodexCompletion = createCodexCompletionTracker();
const gifts = require('./gifts');
const activity = require('./activity');
const importers = require('./importers');
const news = require('./news');
const winsnap = require('./winsnap');
const { keepPetPointerPassthrough } = require('./window-policy');
const launcher = require('./launcher');
const windowScan = require('./window-scan');
const sessionScan = require('./session-scan');
const handoffEstimate = require('./handoff-estimate');
const handoffApi = require('./handoff-api');
const projectTarget = require('./project-target');
const cursorModel = require('./cursor-model');
const agentModel = require('./agent-model');
const http = require('./http');
const geometry = require('./geometry');
const teamRadar = require('./team-radar');
const cockpit = require('./cockpit');
const charrail = require('./charrail');
const bubbleYield = require('../shared/bubble-yield');
const hostModel = require('./host-model');
const harnessModel = require('./harness-model');
const alertPolicy = require('./alert-policy');
const EDITION = require('./edition');
const components = require('./components');
const { createUpdater, scheduleUpdateChecks } = require('./updater');
const projectStatus = require('./project-status');
const claudeSessions = require('./claude-sessions');
const codexSessions = require('./codex-sessions');
let handoff, handoffReturn, handoffExternal, desktopDraft, skills, quipsGen, handoffModel;
// 交接启动前的「目标是否已开着」也走带超时的窗口枚举：枚举卡住时当作没开着继续启动，
// 由用户看到目标窗口/错误气泡，而不是把主进程 Node 线程停住。
launcher.setWindowLookup((pattern, processName) => windowScan.findWindow(pattern, processName, { timeoutMs: 1500, fallback: null }));

const ROOT = path.resolve(__dirname, '..', '..');
const ASSETS = path.join(ROOT, 'assets');
const IS_WIN = process.platform === 'win32';
const dataDirArg = process.argv.find((arg) => arg.startsWith('--data-dir='));
if (dataDirArg) app.setPath('userData', path.resolve(dataDirArg.slice('--data-dir='.length)));
else app.setPath('userData', path.join(app.getPath('appData'), EDITION.oldName));

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
// 全局 disable-renderer-backgrounding 已移除：设置页/架构页等普通窗口该被节流就节流；
// 桌宠与值守条窗口各自带 backgroundThrottling:false，前台跟手不受影响。
if (IS_WIN) app.setAppUserModelId(app.isPackaged ? EDITION.id : process.execPath);
app.on('browser-window-created', (_event, win) => {
  // 设置是普通窗口：要能最小化到任务栏。桌宠、面板、转接菜单仍不占任务栏。
  if (win.getTitle() === 'Spectretta · 设置') return;
  require('./window-policy').keepOffTaskbar(win);
});

const userData = app.getPath('userData');
// 用户主目录口径：Windows 上 Electron 的 app.getPath('home') 走系统已知文件夹，不跟随
// USERPROFILE（证据脚本据此把用户目录指到临时假目录）。全文件统一走这里，环境变量优先。
function homeDir() { return process.env.USERPROFILE || app.getPath('home'); }
let componentRoots = {};
let componentStatus = components.describeComponents(componentRoots, {}, false);
function canUseModelApi() { return componentStatus.modelApi.available; }
function canUseHandoff() { return componentStatus.handoff.available; }
function canUsePm() { return componentStatus.pm.available; }
function liveCapabilities() {
  return { modelApi: canUseModelApi(), handoff: canUseHandoff(), pm: canUsePm() };
}

function refreshComponentStatus() {
  componentRoots = components.componentRoots({
    packaged: app.isPackaged, sourceRoot: ROOT, userData, resources: process.resourcesPath, version: app.getVersion(),
  });
  const componentFile = (id, name) => path.join(componentRoots[id], 'src', 'main', name + '.js');
  const selected = config.data.components;
  if (selected.modelApi && componentRoots['model-api']) {
    try {
      quipsGen = require(componentFile('model-api', 'quips'));
      handoffModel = require(componentFile('model-api', 'handoff-model'));
    } catch {
      delete componentRoots['model-api'];
    }
  }
  if (selected.handoff && componentRoots.handoff) {
    try {
      handoff = require(componentFile('handoff', 'handoff'));
      handoffReturn = require(componentFile('handoff', 'handoff-return'));
      handoffExternal = require(componentFile('handoff', 'handoff-external'));
      desktopDraft = require(componentFile('handoff', 'desktop-draft'));
      skills = require(componentFile('handoff', 'skills'));
    } catch {
      delete componentRoots.handoff;
    }
  }
  const pmAvailable = projectStatus.pmCliAvailable();
  componentStatus = components.describeComponents(componentRoots, config.data, pmAvailable);
  if (pmAvailable) Object.assign(componentStatus.pm, projectStatus.pmCliInfo(userData));
  for (const [key, id] of [['modelApi', 'model-api'], ['handoff', 'handoff']]) {
    const status = componentStatus[key];
    if (!status.installed) {
      status.reason = fs.existsSync(path.join(userData, 'components', id)) ? '版本不匹配或文件校验失败' : '尚未安装扩展';
    }
  }
}
const config = new JsonStore(path.join(userData, 'config.json'), defaultConfig);
const state = new JsonStore(path.join(userData, 'state.json'), defaultState);
config.load(); state.load();
// 配置已加载：启动时就把设置里的 PM CLI 路径交给 project-status，
// 之后每一次组建状态判断（含首次 refreshComponentStatus）都用它。
// 没有配置路径、也没有全局/环境变量 CLI 时，用安装包内置的 PM 命令行（装完即用，离线可用）。
projectStatus.setCliPath(config.data.pmCliPath);
if (!projectStatus.pmCliAvailable() || path.dirname(path.dirname(projectStatus.cliPath())) === path.join(userData, 'pm-cli')) {
  const bundled = components.installBundledPm({ resources: process.resourcesPath, userData });
  if (bundled) {
    if (!config.data.pmCliPath || path.dirname(path.dirname(config.data.pmCliPath)) === path.join(userData, 'pm-cli')) config.data.pmCliPath = bundled.cli;
    config.save();
    log('pm cli', 'bundled', bundled.version);
  }
}
// 设置里若仍指向旧全局 project-team-pm，而本机已有 Schlenk，则改写到新入口并落盘。
{
  const migrated = projectStatus.migrateLegacyPmCliPath(config.data.pmCliPath || '');
  if (migrated && migrated !== (config.data.pmCliPath || '')) {
    config.data.pmCliPath = migrated;
    config.save();
    log('pm cli', 'migrated-legacy', migrated);
  }
}
projectStatus.setCliPath(config.data.pmCliPath);
// 首启向导取代了安装器里的功能勾选：老配置按已有标记视为已完成，新安装才跑向导
try {
  if (config.data.setupWizardDone === undefined) {
    config.data.setupWizardDone = !!(config.data.firstRunDone || config.data.quotaOnboardingDone);
    config.save();
  }
} catch (_) { /* 配置还没成形就从没设置过 */ }
// Cursor 是多模型工具，没有单独的 cursor 立绘：旧配置里指向不存在的 cursor 角色，统一回落 Claude 娘；
// 真正的角色由 cursor-model 按当前模型决定（见 mascotOf）。
try {
  let fixed = false;
  for (const p of config.data.providers || []) {
    if (p && p.type === 'cursor' && (!p.character || p.character === 'cursor')) { p.character = 'claude'; fixed = true; }
  }
  if (fixed) config.save();
} catch (_) { /* 配置还没成形就不迁移 */ }
// Kimi 桌面版接入：旧配置没有 kimi 数据源，补默认项；本机已有 Kimi Work 数据就直接启用。
// 补种门控与托盘角色菜单同口径（launcher.menuAvailable）：工具本机不存在就不补种——
// 卸载后删掉的源重启不复活，面板额度列表也不多出无效行；显式配置的条目（含手动停用）不受影响。
// （启动期直接用 config.data.launch：CHARACTERS 还没初始化，launchCfg() 此处会踩 TDZ；
//   对内置角色两者等价，resolve 只读自己的那个键。）
try {
  const ps = config.data.providers || [];
  if (!ps.some((p) => p && p.type === 'kimi') && launcher.menuAvailable(launcher.resolve('kimi', config.data.launch))) {
    const d = defaultConfig().providers.find((p) => p.type === 'kimi');
    const dir = d.agentDir || require('./providers/kimi').AGENT_DIR;
    d.enabled = fs.existsSync(dir);
    ps.push(d);
    config.save();
  }
} catch (_) { /* 配置还没成形就不迁移 */ }
// 安装器把填的 DeepSeek Key 留在 install-key.txt（NSIS 不好改 JSON），首次启动并入配置后删掉
try {
  const seed = path.join(userData, 'install-key.txt');
  const key = fs.readFileSync(seed, 'utf8').replace(/^\uFEFF/, '').trim();
  fs.unlinkSync(seed);
  // Key 只会是可见 ASCII；NSIS 按 ANSI 写中文会变乱码，进了请求头直接报 ByteString 错
  if (/^sk-[\x21-\x7e]+$/.test(key)) { config.data.quips.apiKey ||= key; config.save(); }
} catch (_) { /* 没有就是没填 */ }
// 安装器把「启用工具转接」的选择留在 install-features.txt（handoff=1/0）；每次启动读走并入配置——重装时改选项即生效
try {
  const fseed = path.join(userData, 'install-features.txt');
  const fv = fs.readFileSync(fseed, 'utf8').replace(/^\uFEFF/, '').trim();
  fs.unlinkSync(fseed);
  if (/^handoff=0$/m.test(fv)) {
    config.data.features.handoff = false;
    config.data.components.handoff = false;
    config.save();
  }
} catch (_) { /* 没有就是沿用现状 */ }
// Kimi API（Moonshot 开放平台）：ZCode 的 providerRules 里有 moonshot/kimi 的 Key 时补一个余额源。
// 与 Kimi 桌面版不同，这不依赖本机安装了什么：Key 是用户在 ZCode 里的配置证据。
// 幂等：已有带 Key 的 moonshot 源完全不动（尊重名称/启停/地址）；缺 Key 的默认模板补 Key 并启用。
// 用户显式删源后，若 ZCode 仍配置该 Key，下次启动会再次补种（与 Kimi 桌面版规则一致；
// 想彻底停用请从 ZCode 移除该 provider 或清掉 Key）。读不到 ZCode 配置时不报错、不补种。
try {
  const ps = config.data.providers || [];
  const moonshot = require('./providers/moonshot');
  moonshot.setOffIds(providersOff()); // 墓碑里的源只补 Key，不启用
  const detected = moonshot.detectFromZcode({ home: homeDir() });
  if (moonshot.seedProvider(ps, detected)) config.save();
} catch (_) { /* 配置/用户目录还没成形就不迁移 */ }
// MiniMax：ZCode 里可能有 m-plan 订阅和普通按量两条 minimax 规则，detect 返回数组。
// 缺 Key 的默认模板补 Key 并启用；已有 Key 的条目完全不动（用户停用就保持停用）。
try {
  const ps = config.data.providers || [];
  const minimax = require('./providers/minimax');
  minimax.setOffIds(providersOff()); // 墓碑里的源只补 Key，不启用
  const detected = minimax.detectFromZcode({ home: homeDir() });
  if (minimax.seedProvider(ps, detected)) config.save();
} catch (_) { /* 配置/用户目录还没成形就不迁移 */ }

// colors: [描边/主色, 正文, 提示]
const CHARACTERS = [
  { id: 'deepseek', name: '鲸鱼娘 · DeepSeek', keys: ['deepseek'], colors: ['#203170', '#536ba9', '#7b8cb3'] },
  { id: 'codex', name: '龙娘 · Codex', keys: ['codex', 'openai', 'gpt'], colors: ['#66547d', '#89739f', '#a294b4'] },
  { id: 'claude', name: 'Claude 娘', keys: ['claude', 'anthropic'], colors: ['#8a3d12', '#bc602f', '#b88a72'] },
  { id: 'zcode', name: 'Zcode 黑狐娘 · 智谱 GLM', keys: ['glm', 'zhipu', 'zcode'], colors: ['#363343', '#5a556a', '#8f899c'] },
  { id: 'gemini', name: '哈基米 · Gemini', keys: ['gemini'], colors: ['#6656ac', '#8670c6', '#a494bc'] },
  { id: 'qwen', name: '千问娘 · Qwen', keys: ['qwen', 'dashscope'], colors: ['#4f5e9d', '#7785b7', '#95a0bb'] },
  { id: 'kimi', name: 'Kimi 娘 · 月之暗面', keys: ['kimi', 'moonshot'], colors: ['#625974', '#91869f', '#a79aaf'] },
  { id: 'grok', name: 'Grok 娘 · xAI', keys: ['grok', 'xai'], colors: ['#6f4b35', '#957045', '#a28c74'] },
  { id: 'mimo', name: 'MiMo 娘 · 小米', keys: ['mimo'], colors: ['#8b4928', '#ac6038', '#be927a'], portraitOnly: true },
  { id: 'hy', name: '混元娘 · HY', keys: ['hy', 'hunyuan'], colors: ['#2e6259', '#4d8074', '#80a59a'], portraitOnly: true },
  { id: 'minimax', name: 'MiniMax 娘 · 稀宇科技', keys: ['minimax'], colors: ['#733650', '#9c5775', '#ba849c'], portraitOnly: true },
  { id: 'llama', name: '羊驼娘 · Llama', keys: ['llama'], colors: ['#51406f', '#7a659a', '#9989ae'], portraitOnly: true },
  { id: 'mistral', name: '法棍猫娘 · Mistral', keys: ['mistral'], colors: ['#792b36', '#a64d52', '#ba7f75'], portraitOnly: true },
  { id: 'qoder', name: 'Qoder 娘 · Qoder', keys: ['qoder'], colors: ['#5b3a8c', '#8465b8', '#a894cf'], portraitOnly: true },
  { id: 'seed', name: '豆包（经典）', keys: ['doubao', 'seed', 'volc'], colors: ['#4a3732', '#795c52', '#a18a7d'] },
];
function agents() { return (config.data.agents || []).filter((a) => a && a.id && !CHARACTERS.some((c) => c.id === a.id && !c.portraitOnly)); }
function portraitOnly(character) { return CHARACTERS.some((c) => c.id === character && c.portraitOnly); }
function allCharacters() {
  return [...CHARACTERS, ...agents().filter((a) => !portraitOnly(a.id)).map((a) => ({ id: a.id, name: a.name || a.id, keys: [a.id], look: a.look, colors: (CHARACTERS.find((c) => c.id === a.look) || CHARACTERS[0]).colors }))];
}
function agentLaunch() { return Object.fromEntries(agents().map((a) => [a.id, launcher.agentSpec(a)]).filter(([, v]) => v)); }
function launchCfg() { return { ...agentLaunch(), ...config.data.launch }; }
let recent = { character: null, at: 0, reason: '' };   // 最近一次“打开/聚焦”的 agent
let lastAgentWin = null; // 最近在前台的 AI 窗口，一键交接从它交出
let handoffJob = null;    // 进行中的一键交接
let lastHandoffJob = null;
let handoffSerial = 0;
let externalHandoffAt = 0;       // 已播报的 latest.txt mtime
let externalHandoffSuppressUntil = 0; // 本进程自己写交接后的短抑制窗
let externalHandoffTimer = null;
let externalHandoffMemory = {};  // engageKey → { phase, file, at }；外包收件箱节流
let foreground = { character: null, at: 0 };           // 当前前台窗口对应的 agent
let knownAgentWins = null;                              // 上次看到的 agent 窗口 hwnd -> 角色
function charOf(key) {
  // Antigravity borrows the Gemini portrait through its preset; keep its own tool ID.
  if (key === 'antigravity' && agents().some(a => a.id === key)) return key;
  const p = enabledProviders().find((x) => x.type === key || (key === 'zcode' && x.type === 'zhipu'));
  if (p && p.character) return p.character;
  const c = allCharacters().find((x) => x.keys.includes(key) || x.id === key);
  return c ? c.id : null;
}
// Cursor 一个窗口里可能换着模型用：角色跟着 state.vscdb 里当前 composer 的模型走。
// 读不到模型（Auto / 旧版 / 没装）时不借用别的模型娘，返回 null 让角色选择保持原样。
function cursorDbPath() {
  const p = (config.data.providers || []).find((x) => x.type === 'cursor' && x.dbPath);
  return p ? p.dbPath : undefined;
}
function cursorInfo() { return cursorModel.info(cursorDbPath()); }
// 立绘闸门用：本机每个在用工具当前读到的模型 id；读不到（Auto/档位名/没有读取器）一律返回空串，按 harness 计。
function toolModelId(tool) {
  try {
    if (tool === 'cursor') { const i = cursorInfo(); return i && i.ok && !i.auto ? i.model : ''; }
    if (tool === 'zcode') { const a = hostModel.latest({ projectRoot: quotaProjectRoot() }); return (a && a.modelId) || ''; }
    // activity.detect 产出的 DSH Desktop 工具 id 是 deepseek，harness-model 只认 dsh。
    const harness = tool === 'deepseek' ? 'dsh' : tool;
    if (harness === 'dsh' || harness === 'claude' || harness === 'codex') {
      const root = charRailProject();
      const o = root ? harnessModel.read({ harness, projectRoot: root, home: homeDir() }) : null;
      return (o && o.model) || '';
    }
    const m = agentModel.info(tool, (config.data.agents || []).find((a) => a.id === tool) || {});
    return m && m.ok && !m.auto ? m.model : '';
  } catch (_) { return ''; }
}
// shortcut: 30 秒内复用上次计数，避免立绘随每秒的检测轮次抖动；读模型变慢或闸门误判时再升级成按工具事件重算
const IN_USE_MODELS_TTL = 30000;
let inUseModelsCache = { at: 0, models: null };
function inUseModels() {
  const now = Date.now();
  if (now - inUseModelsCache.at < IN_USE_MODELS_TTL) return inUseModelsCache.models;
  let models = null;
  try {
    const details = (lastActivity && lastActivity.details) || {};
    const windowMs = (Number((config.data.activity || {}).windowMin) || 15) * 60000;
    models = Object.keys(details).filter((tool) => now - details[tool] < windowMs).map(toolModelId);
  } catch (_) { models = null; }
  inUseModelsCache = { at: now, models };
  return models;
}
function modelMascotOf(key) {
  if (key === 'cursor') {
    const info = cursorInfo();
    return (info && info.character) || null;
  }
  // WorkBuddy 等多模型 agent：会话模型能映射到厂商角色就跟随，否则回落到 agent 自己的 look
  const m = agentModel.info(key, (config.data.agents || []).find(a => a.id === key) || {});
  if (m && m.character) return m.character;
  return charOf(key) || key;
}
// 桌宠主立绘：在用模型 ≥ 3 个时改用 harness 立绘（工具自身角色图），否则按模型立绘。
function mascotOf(key) {
  return portraitGate.useHarnessPortrait(inUseModels()) ? charOf(key) || key : modelMascotOf(key);
}
function characterImages() {
  const out = {};
  try { for (const f of fs.readdirSync(path.join(ASSETS, 'characters'))) { const m = /^([a-z0-9_-]+)\.(png|webp|gif)$/i.exec(f); if (m) out[m[1]] = path.join(ASSETS, 'characters', f).replace(/\\/g, '/'); } } catch (_) { /* */ }
  // 自定义 agent 没有立绘就借 look 角色的（含摸头动图）
  for (const a of agents()) {
    if (a.image && fs.existsSync(a.image)) out[a.id] = String(a.image).replace(/\\/g, '/');
    const lookImg = { '': out[a.look] || out[a.look + '-classic'], 'rub-': out[a.look === 'seed' ? 'nailong-seed' : 'rub-' + a.look], 'headpat-': out['headpat-' + a.look] };
    for (const [pre, src] of Object.entries(lookImg)) if (!out[pre + a.id] && src) out[pre + a.id] = src;
  }
  for (const [id, fp] of Object.entries((config.data.appearance && config.data.appearance.customImages) || {})) { if (fp && fs.existsSync(fp)) out[id] = String(fp).replace(/\\/g, '/'); }
  return out;
}

let petWin = null, settingsWin = null, panelWin = null, tray = null, agentMapWin = null, moduleTreeWin = null, charRailWin = null;
let petPointer = null;
let petReady = false, pendingNotices = [];
let boxReceived = false;
let petBox = { x: 0, y: 0, w: 200, h: 240 };
let drag = null;
let attach = null; // { hwnd, dx, dy, mode }
let flipped = false; // 当前是否贴左镜像
let pendingSettle = null; // 等渲染层完成转身、上报新框后再落位
let lastActivity = { active: null, at: 0, details: {} };
let codexWorking = false;
let runningRailHosts = [];
let railHostSample = { at: 0, scope: '', hosts: [] };
let refreshTimer = null, activityTimer = null, attachTimer = null, animTimer = null;
let lastModelsCheck = 0, lastRssCheck = 0, refreshing = false;
let quotaRoutes = {};
let quotaRouteRevision = 0;
const portraitQuotaChecks = new Map();
let portraitRetrySources = new Set();
let failRetryTimer = null; // 刷新失败时的补试：不等下一个整轮周期，尽快自愈
let currentCharacter = null;
let currentLaunchTarget = null;
let displayedClaudeSignin = false;
let quitting = false;
// 托盘角标：confirm + blocked 总数，复用角色值守条的轮询结果，不新增定时器。
let teamPulse = { confirm: 0, blocked: 0, total: 0 };

// ---------- 工具 ----------
function log(...a) {
  const line = [new Date().toISOString().slice(11, 19), ...a].join(' ');
  console.log(line);
  try {
    const f = path.join(userData, 'app.log');
    if (fs.existsSync(f) && fs.statSync(f).size > 1024 * 1024) fs.renameSync(f, f + '.old'); // 只留当前 + 上一份，各 ≤1MB
    fs.appendFileSync(f, new Date().toISOString().slice(0, 10) + ' ' + line + '\n');
  } catch (_) { /* 日志写不进去不影响运行 */ }
}
function winSizeForScale(scale) { return geometry.windowSize(scale); }
let desktopAreas = new Map();
let areaMotion = null;
function areaFor(display) { return desktopAreas.get(display.id) || display.workArea; }
function updateScreenAreas() {
  const displays = screen.getAllDisplays();
  const nativeBars = winsnap.taskbars();
  const bars = nativeBars && nativeBars.map(bar => {
    const m = bar.monitor;
    const center = screen.screenToDipPoint({ x: Math.round((m.left + m.right) / 2), y: Math.round((m.top + m.bottom) / 2) });
    const d = screen.getDisplayNearestPoint(center), sf = d.scaleFactor;
    return { ...bar, displayId: d.id, rect: {
      left: d.bounds.x + (bar.rect.left - m.left) / sf, top: d.bounds.y + (bar.rect.top - m.top) / sf,
      right: d.bounds.x + (bar.rect.right - m.left) / sf, bottom: d.bounds.y + (bar.rect.bottom - m.top) / sf,
    } };
  });
  const next = new Map(displays.map(d => [d.id, geometry.workArea(d, bars)]));
  const changed = JSON.stringify([...next]) !== JSON.stringify([...desktopAreas]);
  desktopAreas = next;
  if (!changed || !petWin || !boxReceived || drag || attach || pendingSettle) return;
  const rect = petRect(), area = areaFor(displayFor(rect)), sn = config.data.layout.snapped || {};
  const p = geometry.clampPosition(rect, area);
  if (sn.h === 'left') p.x = area.x;
  if (sn.h === 'right') p.x = area.x + area.width - rect.width;
  if (sn.v === 'top') p.y = area.y;
  if (sn.v === 'bottom') p.y = area.y + area.height - rect.height;
  const x = Math.round(p.x - petBox.x), y = Math.round(p.y - petBox.y);
  animateTo(x, y, () => {
    Object.assign(config.data.layout, { x, y }); config.saveSoon();
  }, { desktopArea: true });
}
// 余额页与刷新都用启用源全集；quotaRoutes 只参与当前工具归属，不裁掉其它源。
function enabledProviders() { return effectiveQuotaProviders(config.data.providers || []); }
// 额度源绑定的本机工具被删掉后不再占额度行（与角色菜单同一个「已删除」信号）。
// 纯 API/Key 源没有本机工具，永远不隐藏。
function toolBoundProviderAlive(p) {
  const tool = providerTool(p);
  if (!tool) return true;
  if (!AGENT_PRESETS.some((x) => x.id === tool)) return true;
  return (config.data.agents || []).some((a) => a && a.id === tool);
}
// T-184：长期不活跃的额度源自动隐藏（只影响推送层显示，不动 enabled）。
const IDLE_HIDE_MS = 7 * 24 * 3600 * 1000;
// 只有本机工具型源才有「工具用过没有」这个信号；中转站/纯 API 源被 providerTool 映射成 claude，
// 那是路由归类不是工具 id，所以它们只按数据变化判定。
const NATIVE_TOOL_BY_TYPE = { 'claude-oauth': 'claude', codex: 'codex', gemini: 'gemini', 'zhipu': 'zcode', qoder: 'qoder', antigravity: 'antigravity' };
// gemini 类型同时覆盖官方 OAuth 与中转站/api-key 直连：官方 OAuth 的额度记在本机 Gemini CLI 账号上，
// 中转/api-key 的额度记在中转站或 Key 上——本机 CLI 停用不代表它没在用，所以后者不看工具信号。
// 判据：快照的 source 说明这次读到的是哪条路（oauth=官方，relay/api-key=别的）；读不出来时看配置的 auth。
// 仍判不出官方 OAuth 就当不是：宁可少隐藏，也不把在用的中转站误隐藏。
function geminiOfficialOAuth(p, snap) {
  const source = snap && snap.source;
  if (source === 'relay' || source === 'api-key') return false;
  if (source === 'oauth') return true;
  if (p.auth === 'oauth') return true;
  return false;
}
// 数据有没有变：余额、累计用量、各窗口已用比例与重置时间。
function quotaSignature(s) {
  if (!s) return '';
  const wins = (Array.isArray(s.windows) ? s.windows : []).map((w) => `${w.key || ''}:${w.usedPercent}:${w.resetsAt ?? ''}`).join(',');
  return `${s.balance ?? ''}|${s.usedTotal ?? ''}|${wins}`;
}
// 记「最近一次数据有变化」的时间；第一次见到用数据自身的时间播种（本地源数据旧就立刻不活跃）。
function noteQuotaActivity(p, s, prev, now) {
  const used = state.data.lastUsedAt || (state.data.lastUsedAt = {});
  if (!used[p.id]) used[p.id] = s.at || now;
  else if (quotaSignature(s) !== quotaSignature(prev)) used[p.id] = now;
}
// 记各工具最近活动时间（details 的键是路由归类，和 quota-route 的工具键同一套名字）。
function noteToolActivity(details) {
  const map = state.data.toolLastActiveAt || (state.data.toolLastActiveAt = {});
  let dirty = false;
  for (const [tool, t] of Object.entries(details || {})) {
    if (!t || t <= (map[tool] || 0)) continue;
    map[tool] = t; dirty = true;
  }
  if (dirty) state.saveSoon();
}
// 本机工具信号只给真正绑本机工具的源：gemini 只有官方 OAuth 才算（见 geminiOfficialOAuth）。
function idleNativeTool(p, snap) {
  if (p.type === 'gemini') return geminiOfficialOAuth(p, snap) ? 'gemini' : null;
  return NATIVE_TOOL_BY_TYPE[p.type] || null;
}
// 长期不活跃 = 数据超过 7 天没变，或本机工具超过 7 天没用过。
// 报错（含 stale）、未配置、额度用尽的源永不隐藏；没有时间信息的源也不隐藏（无法证明它不活跃）。
function idleProvider(p, snap) {
  const s = snap || state.data.snapshots[p.id];
  if (!s || !s.ok || s.error || s.stale || s.unconfigured) return false;
  if (quotaWindows(p, s).some(windowUnavailable)) return false;
  if (s.balance !== null && s.balance !== undefined && Number(s.balance) <= 0) return false;
  const usedAt = (state.data.lastUsedAt || {})[p.id] || s.at || 0;
  if (!usedAt) return false;
  if (Date.now() - usedAt > IDLE_HIDE_MS) return true;
  const tool = idleNativeTool(p, s);
  if (tool) {
    const at = (state.data.toolLastActiveAt || {})[tool];
    if (at && Date.now() - at > IDLE_HIDE_MS) return true;
  }
  return false;
}
// 已禁用 provider 的宿主/额度/通知不再渲染或弹出（state.json 里的旧快照也要挡）。
function enabledProviderIdentity() {
  const ids = new Set();
  for (const provider of enabledProviders()) { if (provider.id) ids.add(provider.id); if (provider.type) ids.add(provider.type); }
  return ids;
}
// T-185：长期不活跃被隐藏的源（推送层口径）：面板不显示，赠送提醒也不弹。
function hiddenQuotaProviderIds() {
  const ids = new Set();
  for (const provider of enabledProviders()) if (idleProvider(provider)) ids.add(provider.id);
  return ids;
}
function filterDisabledHosts(radar) {
  return charrail.filterEnabledHosts(radar, enabledProviderIdentity());
}

// T-185：删源时清掉它占用的本机工具活动记录（还有别的源在用这个工具就留着）。
// 工具键和隐藏判定同一套映射（NATIVE_TOOL_BY_TYPE），中转站/纯 API 源不算本机工具。
function pruneToolActivity(removedTypes) {
  const map = state.data.toolLastActiveAt;
  if (!map || typeof map !== 'object' || !removedTypes || !removedTypes.size) return false;
  const used = new Set(enabledProviders().map((provider) => NATIVE_TOOL_BY_TYPE[provider.type]).filter(Boolean));
  let changed = false;
  for (const type of removedTypes) {
    const key = NATIVE_TOOL_BY_TYPE[type];
    if (!key || used.has(key)) continue;
    delete map[key];
    changed = true;
  }
  return changed;
}
// 停用 provider 的旧快照/模型/账本一律清掉（Gemini 停用后就不再出现旧中转站文案）。
function pruneDisabledProviderState() {
  const active = new Set(enabledProviders().map((provider) => provider.id));
  if (pruneDisabledState(state.data, active)) state.saveSoon();
  for (const id of portraitQuotaChecks.keys()) if (!active.has(id)) portraitQuotaChecks.delete(id);
  return active;
}

function resetChangedQuotaSources(previousProviders) {
  const current = new Map(enabledProviders().map(provider => [provider.id, provider]));
  const retained = new Set(current.keys());
  let changed = current.size !== previousProviders.length;
  // T-185：源被删掉/停用时记下它的类型，清掉对应的工具活动记录。
  const removedTypes = new Set();
  for (const previous of previousProviders) {
    const next = current.get(previous.id);
    if (next && quotaSourceIdentity(next) === quotaSourceIdentity(previous)) continue;
    if (next?.walletGroup && !previous.walletGroup && quotaSourceIdentity({ ...previous, walletGroup: next.walletGroup }) === quotaSourceIdentity(next)) {
      // 初次标记同一钱包时，让新账本从现有路线中最新的单份历史继续。
      changed = true;
      continue;
    }
    changed = true;
    retained.delete(previous.id);
    portraitQuotaChecks.delete(previous.id);
    usageRate.sample(previous, null);
    if (!current.has(previous.id)) removedTypes.add(previous.type);
  }
  if (!changed) return;
  // T-185：retained 里没有改源/删掉的源，pruneDisabledState 连它的 lastUsedAt 一起清掉。
  if (pruneDisabledState(state.data, retained)) state.saveSoon();
  if (pruneToolActivity(removedTypes)) state.saveSoon();
  quotaRouteRevision++;
}

function quotaProjectRoot() {
  const active = activeZcodeWorkspace();
  return active?.candidate || active?.project || '';
}
function syncQuotaRoutes() {
  const zcodeProject = quotaProjectRoot();
  const projectRoot = lockedProjectRoot() || zcodeProject;
  const next = detectQuotaRoutes(config.data, { home: homeDir(), projectRoot, projectRoots: { zcode: zcodeProject || projectRoot } });
  if (JSON.stringify(next) === JSON.stringify(quotaRoutes)) { pruneDisabledProviderState(); return false; }
  quotaRoutes = next;
  quotaRouteRevision++;
  pruneDisabledProviderState();
  return true;
}

function focusedQuotaRoute(character) {
  const focus = foreground.character === character ? foreground
    : recent.character === character && Date.now() - recent.at < 10000 ? recent : null;
  if (focus?.quotaDisplay) return { tool: 'gemini', mode: 'external', label: focus.quotaDisplay };
  if (foreground.character === character && foreground.quotaBrowser) return null;
  // Gemini 桌面版 / 网页版没有公开额度接口，额度由 Google 账号管理；只有终端里的
  // Gemini CLI（quotaTool === 'gemini'）才挂 CLI 数据源，无前台时不能回落到 ~/.gemini。
  if (character === 'gemini' && !focus?.quotaTool) return { tool: 'gemini', mode: 'external', label: 'Gemini 网页版' };
  const tool = focus?.quotaTool || focus?.tool || character;
  const route = roleQuotaRoute(character, tool, quotaRoutes[tool], enabledProviders());
  if (tool === 'gemini') return { tool, ...route, label: 'Gemini CLI' };
  return route ? { tool, ...route } : null;
}
// 醒睡差分只认当前工具；页面、空闲回落和模型厂商名都不代表用量来源。
function characterFocus(character) {
  if (foreground.browsing || (foreground.character && foreground.character !== character)) return null;
  if (foreground.character === character && Date.now() - foreground.at < 3000) return foreground;
  return recent.character === character && Date.now() - recent.at < 10000 ? recent : null;
}
// 立绘选择和额度归属互相独立。
function roleQuotaRoute(_character, _tool, route) {
  return route;
}
function launchCharacterFor(character) {
  if (portraitOnly(character)) return characterFocus(character)?.tool || character;
  // ZCode 按实际模型换立绘（Kimi K3 / DeepSeek / GLM）时，启动目标仍是 ZCode：
  // 立绘只是同一宿主的脸，不能因为画的是 Kimi 娘就去启动 Kimi Work。
  const host = (foreground && foreground.tool) || (recent && recent.character === character ? recent.tool : '') || '';
  if (host === 'zcode' && character !== 'zcode') return 'zcode';
  return character;
}
function claudeCredentialRevision(provider) {
  if (provider.type !== 'claude-oauth' || !provider.credentialsPath) return null;
  try {
    const stat = fs.statSync(provider.credentialsPath);
    return `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  } catch (_) { return null; }
}
function claudeUsesAlternateCredential() {
  const hasCredential = (env) => ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN']
    .some((name) => typeof env?.[name] === 'string' && env[name].trim());
  if (hasCredential(process.env)) return true;
  const activity = config.data.activity || {};
  const dirs = [activity.claudeDir, process.env.CLAUDE_CONFIG_DIR, path.join(os.homedir(), '.claude')];
  const files = [activity.claudeSettingsPath, ...dirs.filter(Boolean).map((dir) => path.join(dir, 'settings.json'))];
  for (const file of new Set(files.filter(Boolean))) {
    try {
      const settings = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
      if (!settings || hasCredential(settings.env) || settings.apiKeyHelper) return true;
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes(error.code)) return true;
    }
  }
  return false;
}
function currentPortraitState(character, sources) {
  if (character === 'codex') {
    const expiresAt = foreground.codexCompleteUntil;
    return foreground.character === character && expiresAt > Date.now() ? { variant: 'complete', expiresAt } : null;
  }
  if (character === 'gemini') return foreground.character === character && foreground.geminiTitle?.working
    ? { variant: 'working', expiresAt: Infinity } : null;
  if (character !== 'claude' && !portraitState.supportsQuotaRest(character)) return null;
  const focus = characterFocus(character);
  if (!focus || focus.quotaBrowser || focus.quotaDisplay) return null;
  const tool = focus.quotaTool || focus.tool;
  if (character === 'claude' && tool !== 'claude') return null;
  const provider = portraitState.sourceFor({
    tool, route: roleQuotaRoute(character, tool, quotaRoutes[tool], sources), providers: sources, toolFor: providerTool,
    // 新增的休息立绘不能借用仅按角色归类的额度来源。
    requireExplicit: !['claude', 'zcode', 'deepseek'].includes(character),
  });
  if (!provider) return null;
  const check = portraitQuotaChecks.get(provider.id);
  const snapshot = state.data.snapshots[provider.id];
  if (!check || check.snapshot !== snapshot || check.source !== JSON.stringify(provider)) return null;
  const now = Date.now();
  const maxAge = Math.max(60, Number(config.data.refresh.intervalSec) || 300) * 2000;
  const focusUntil = focus === recent ? recent.at + 10000 : Infinity;
  const freshUntil = Math.min(check.at + maxAge, focusUntil);
  if (character === 'claude') {
    return check.signinRequired && freshUntil > now && check.credentialRevision
      && check.credentialRevision === claudeCredentialRevision(provider) && !claudeUsesAlternateCredential()
      ? { variant: 'signin', expiresAt: freshUntil, providerId: provider.id } : null;
  }
  const result = portraitState.quotaVariant({
    character, snapshot, now,
    retrying: portraitRetrySources.has(provider.id) && errorKind(snapshot.error).kind === 'network',
    freshUntil,
  });
  return result && { ...result, providerId: provider.id };
}
function providerById(id) { return (config.data.providers || []).find((p) => p.id === id); }

function characterSelection() { return activity.selectCharacter({ appearance: config.data.appearance, foreground, recent, activity: lastActivity, charOf: mascotOf }); }
function resolveCharacter() { return characterSelection().character; }
// 当前角色的额度在前，再按最近活跃顺序附上其他角色的额度。
function activeProviderIds() {
  const now = Date.now(); const windowMs = 90000;
  const det = Object.entries((lastActivity && lastActivity.details) || {}).filter(([, t]) => now - t < windowMs).sort((a, b) => b[1] - a[1]);
  const ps = enabledProviders(); const out = [];
  const add = (p) => { if (p && !out.includes(p.id)) out.push(p.id); };
  // Kimi 桌面版只配桌面源；ZCode 用 Kimi 时由 matched route 带入 moonshot（Kimi API）源。
  const typesFor = { deepseek: ['deepseek'], codex: ['codex'], claude: ['claude-oauth', 'newapi', 'openai'], zcode: ['zhipu'], gemini: ['gemini'], kimi: ['kimi'] };
  const forChar = (c) => {
    if (!c) return;
    const types = typesFor[c];
    if (types) ps.filter((p) => types.includes(p.type)).forEach(add);
    ps.filter((p) => p.character === c && (!types || p.type === 'custom')).forEach(add);
  };
  // 排他 harness 只加自己的官方源，跳过后面的「同角色兜底」：
  // Kimi Work 不会挂 Kimi API，Codex 不会挂 DeepSeek；用户显式配置的中转仍按 matched 保留。
  const addForHost = (tool, route, character) => {
    if (!tool) return;
    if (route?.mode === 'matched') { add(ps.find((p) => p.id === route.id)); return; }
    if (route?.mode === 'unmatched') return;
    if (harnessKind.isExclusive(tool)) {
      for (const id of harnessKind.officialProviderIds({ host: tool, providers: ps, route }) || []) {
        add(ps.find((p) => p.id === id));
      }
      return;
    }
    if (!route) { forChar(character); return; }
    if (route.mode === 'official') ps.filter((p) => providerTool(p) === tool
      && !(tool === 'gemini' && p.auth === 'relay')).forEach(add);
    else if (route.mode !== 'unmatched' && route.mode !== 'direct') forChar(character);
  };
  // Cursor 的额度属于 Cursor 本身，不跟模型娘绑定：正在用它就把它排最前
  if (foreground && foreground.tool === 'cursor') ps.filter((p) => p.type === 'cursor').forEach(add);
  const cur = currentCharacter || resolveCharacter();
  const focused = focusedQuotaRoute(cur);
  if (focused?.mode === 'external' || focused?.mode === 'direct') return [];
  // 当前宿主：额度卡优先（ZCode·Kimi K3 的 quotaTool 仍是 zcode），其次前台工具。
  const currentHost = focused?.tool || (foreground && foreground.tool) || cur;
  addForHost(currentHost, focused, cur);
  if (currentHost === 'antigravity') return out;
  for (const [tool] of det) {
    // 额度排序要的是模型角色，不能跟着立绘闸门走成 harness 角色。
    addForHost(tool, quotaRoutes[tool], modelMascotOf(tool));
  }
  return out;
}
// ---------- 台词生成（DeepSeek API） ----------
let quipsBusy = false;
function codexHome() { const p = (config.data.providers || []).find((x) => x.type === 'codex' && x.codexHome); return (p && p.codexHome) || (config.data.activity || {}).codexDir || path.join(homeDir(), '.codex'); }
function quipsKey() { return canUseModelApi() ? components.modelKey(config.data) : ''; }
function modelRequest(url, options) {
  if (!quipsKey()) throw new Error('模型 API 已停用');
  return http.request(url, options);
}
async function refreshQuips({ force = false, draft = null } = {}) {
  if (!canUseModelApi()) return { ok: false, message: '请在设置中启用模型 API 扩展' };
  const q = { ...config.data.quips, ...draft };
  if (quipsBusy) return { ok: false, message: '正在生成中' };
  if (!q.enabled && !force) return { ok: false, message: '已关闭' };
  const key = components.modelKey({ ...config.data, quips: q }); if (!key) return { ok: false, message: '没有可用的 DeepSeek API Key' };
  const st = state.data.quips || (state.data.quips = { updatedAt: 0, byCharacter: {}, lastError: null });
  const ids = CHARACTERS.map((c) => c.id);
  const due = force ? ids : quipsGen.dueCharacters(q, st, ids);
  if (!due.length) return { ok: true, message: '还没到时间' };
  quipsBusy = true; sendSettings('quips:progress', { text: '开始生成…' });
  try {
    const keep = Number(q.keep) || 80;
    const r = await quipsGen.generateAll({ ...q, apiKey: key, request: (url, options) => {
      if (!canUseModelApi()) throw new Error('模型 API 已停用');
      return http.request(url, options);
    } }, due, st.byCharacter, (id, n, err) => { log('quips', id, n, err || ''); sendSettings('quips:progress', { text: `${id}: ${err ? '失败 ' + err : n + ' 句'}` }); });
    for (const [id, lines] of Object.entries(r.quips)) {
      const prev = (st.byCharacter[id] || []).filter((x) => !lines.includes(x));
      st.byCharacter[id] = [...lines, ...prev].slice(0, keep);
      (st.characterAt || (st.characterAt = {}))[id] = Date.now();
    }
    if (Object.keys(r.quips).length) st.updatedAt = Date.now();
    st.failed = [...new Set([...(st.failed || []).filter((id) => !due.includes(id)), ...Object.keys(r.errors)])];
    st.retryAfter = st.failed.length ? Date.now() + 30 * 60000 : 0;
    st.lastError = Object.keys(r.errors).length ? JSON.stringify(r.errors).slice(0, 300) : null;
    state.saveSoon(); pushData();
    const total = Object.values(r.quips).reduce((a, l) => a + l.length, 0);
    sendSettings('quips:progress', { text: `完成：新增 ${total} 句` + (st.lastError ? '，部分失败' : ''), done: true });
    return { ok: total > 0, message: total ? `新增 ${total} 句${st.failed.length ? '，失败角色稍后重试' : ''}` : '生成失败，保留已有台词，稍后重试', errors: r.errors };
  } catch (e) { st.lastError = e.message; state.saveSoon(); sendSettings('quips:progress', { text: '失败：' + e.message, done: true }); return { ok: false, message: e.message }; }
  finally { quipsBusy = false; }
}
function whyCharacter() { return characterSelection().why; }
let petManuallyHidden=false,petFullscreenHidden=false;
function applyPetVisibility() {
  if(!petWin||petWin.isDestroyed())return;
  const visible=require('./visibility').petVisible({manualHidden:petManuallyHidden,fullscreenHidden:petFullscreenHidden});
  if(visible&&!petWin.isVisible())petWin.showInactive();
  else if(!visible&&petWin.isVisible()){closePanel();petWin.hide();}
  applyCharRailVisibility();
}
// 关闭桌宠窗口 = 隐藏（托盘可唤回），并允许窗口被外部销毁后重建，避免只剩托盘图标的幽灵进程
function setPetVisible(visible) {
  petManuallyHidden = !visible;
  const recreated = visible && (!petWin || petWin.isDestroyed());
  if (recreated) createPetWindow(); else applyPetVisibility();
  updateTrayMenu();
}
function updatePetFullscreenVisibility(fg) {
  if(!petWin||petWin.isDestroyed())return;
  const display=displayFor(petRect()),origin=screen.dipToScreenPoint({x:display.bounds.x,y:display.bounds.y});
  const monitor={left:origin.x,top:origin.y,right:origin.x+display.bounds.width*display.scaleFactor,bottom:origin.y+display.bounds.height*display.scaleFactor};
  const ownWindows=BrowserWindow.getAllWindows().map(w=>{try{const b=w.getNativeWindowHandle();return String(b.length>=8?b.readBigUInt64LE(0):b.readUInt32LE(0));}catch(_){return '';}});
  const hidden=require('./visibility').shouldHideForFullscreen({showOverFullscreen:config.data.appearance.showOverFullscreen,foreground:fg,rect:fg?winsnap.windowRect(fg.hwnd):null,monitor,ownWindows});
  if(hidden!==petFullscreenHidden){petFullscreenHidden=hidden;applyPetVisibility();updateTrayMenu();}
}
// 每秒看前台窗口，进程身份不受会话标题变化影响。
function checkWindows() {
  try {
    const previousForeground = foreground;
    const fg = winsnap.foregroundWindow();
    updatePetFullscreenVisibility(fg);
    const geminiTitle = geminiCliTitle(fg, previousForeground);
    const fgc = displayRouteForWindow(fg, previousForeground);
    if (fgc && fg.hwnd !== ownHwnd()) {
      // ZCode 立绘跟随本机实际模型（hostModel.latest 自带 30 秒缓存，不扫全表）；
      // 排他 harness 不猜模型：Kimi Work 固定 kimi、Codex 固定 codex、Cursor 仍走 cursor-model。
      let actual = null;
      if (fgc === 'zcode') { try { actual = hostModel.latest({ projectRoot: quotaProjectRoot() }); } catch (_) { actual = null; } }
      const mascot = actual && actual.character ? actual.character : mascotOf(fgc);
      const quotaBrowser = activity.isBrowserWindow(fg);
      const geminiDesktop = fgc === 'gemini' && /^gemini\.exe$/i.test(fg.processName || '');
      const quotaDisplay = fgc === 'gemini' && quotaBrowser
        ? /\b(?:NotebookLM|NoteLLM)\b/i.test(fg.title || '') ? 'NotebookLM 网页' : 'Gemini 网页'
        : geminiDesktop ? 'Gemini 桌面版' : null;
      const ownLabel = quotaDisplay || (fgc === 'gemini' ? 'Gemini CLI' : null);
      const agent = agents().find(a => a.id === fgc);
      const info = ownLabel ? null : fgc === 'cursor' ? cursorInfo() : agentModel.info(fgc, agent || {});
      const toolName = fgc === 'cursor' ? 'Cursor' : agent?.name || fgc;
      // Cursor 的模型只认本机会话；Auto/读不到就写「未知」，不沿用 PM 固定映射的 cursor-auto。
      const modelLabel = fgc === 'cursor'
        ? cursorModel.displayLabel(info)
        : info && info.ok ? info.label || info.model : '';
      const label = ownLabel || (actual && actual.label) || (modelLabel ? `${toolName} · ${modelLabel}` : null);
      const nativeTool = activity.characterForWindow(fg, agents());
      const quotaTool = quotaBrowser || geminiDesktop ? null : ['claude', 'codex'].includes(nativeTool) ? nativeTool : fgc;
      foreground = { hwnd: fg.hwnd, pid: fg.pid, character: mascot, at: Date.now(), tool: fgc, label, quotaBrowser, quotaTool, quotaDisplay, geminiTitle };
      lastAgentWin = { hwnd: fg.hwnd, title: fg.title, tool: fgc, character: fgc, mascot };
      recent = { character: mascot, at: Date.now(), reason: 'focus', tool: fgc, label, quotaBrowser, quotaTool, quotaDisplay };
    } else if (fg && fg.hwnd !== ownHwnd() && activity.isBrowserWindow(fg)) {
      foreground = { character: null, at: Date.now(), browsing: true };
    } else foreground = { character: null, at: 0 };
    const wins = winsnap.titledWindows();
    const codexFocus = nativeCodexFocus(fg, foreground, wins);
    foreground.codexCompleteUntil = observeCodexCompletion({ focus: codexFocus, home: codexFocus ? codexHome() : null });

    const agentWins = new Map();
    for (const w of wins) {
      const c = displayRouteForWindow(w, foreground);
      if (c && !w.iconic) agentWins.set(w.hwnd, mascotOf(c));
    }
    if (knownAgentWins && !foreground.character && !foreground.browsing) {
      // 前台已经是某个工具或浏览器时，后台窗口的标题变化不能把角色抢走。
      for (const [h, c] of agentWins) if (knownAgentWins.get(h) !== c) { recent = { character: c, at: Date.now(), reason: 'launch' }; log('agent window appeared ->', c); break; }
    }
    knownAgentWins = agentWins;
    const ch = resolveCharacter();
    const claudeSignin = ch === 'claude' && currentPortraitState(ch, enabledProviders())?.variant === 'signin';
    // 前后台切换：桌宠立绘由 pushData 交叉淡入，值守条同步高亮并按新宿主重排。
    if (ch !== currentCharacter) {
      sendCharRailActive(ch);
      if (charRailEnabled()) setTimeout(() => { refreshCharRail({ force: true }); }, 120);
    }
    if (ch !== currentCharacter || claudeSignin !== displayedClaudeSignin
      || !!foreground.geminiTitle?.working !== !!previousForeground.geminiTitle?.working
      || (foreground.codexCompleteUntil || 0) !== (previousForeground.codexCompleteUntil || 0)
      || foreground.tool !== previousForeground.tool || foreground.label !== previousForeground.label
      || foreground.quotaTool !== previousForeground.quotaTool || foreground.quotaBrowser !== previousForeground.quotaBrowser
      || foreground.browsing !== previousForeground.browsing || launchCharacterFor(ch) !== currentLaunchTarget) pushData();
  } catch (e) { log('checkWindows error', e.message); }
}

function nativeCodexFocus(win, focus, windows) {
  const codex = (candidate) => /^codex\.exe$/i.test(candidate?.processName || '');
  if (!codex(win) || !win.pid || focus.hwnd !== win.hwnd || focus.quotaTool !== 'codex' || focus.quotaBrowser) return null;
  const native = windows.filter((candidate) => codex(candidate) && !candidate.iconic);
  if (native.length !== 1 || native[0].hwnd !== win.hwnd || native[0].pid !== win.pid) return null;
  return `${win.pid}:${win.hwnd}:${win.title}`;
}
function isTerminal(win) {
  return /^(windowsterminal|openconsole|conhost|mintty|wezterm-gui)\.exe$/i.test(win?.processName || '')
    || /CASCADIA|ConsoleWindowClass|mintty/i.test(win?.cls || '');
}
function geminiCliTitle(win, previous) {
  if (!isTerminal(win)) return null;
  const title = String(win.title || '').trim();
  const exact = /^(◇ {2}Ready|✋ {2}Action Required|[⏲✦] {2}Working…) \((.+)\)$/.exec(title);
  if (exact) return { folder: exact[2], working: exact[1].endsWith('Working…') };
  const summary = /^✦ {2}\S.*?\s*\((.+)\)$/.exec(title);
  if (summary && previous.quotaTool === 'gemini' && previous.hwnd === win.hwnd && previous.pid === win.pid
    && Date.now() - previous.at < 3000 && previous.geminiTitle?.folder === summary[1]) return { folder: summary[1], working: true };
  return null;
}
function displayRouteForWindow(win, previous = {}) {
  if (isTerminal(win)) {
    const title = String(win.title || '').trim();
    // 同一个窗口的无目录摘要仍可保留工具识别，但只有可验证的标题才触发工作差分。
    if (/^Gemini CLI(?:\s|$)/i.test(title) || geminiCliTitle(win, previous)
      || (previous.quotaTool === 'gemini' && previous.hwnd === win.hwnd && /^✦ {2}\S/.test(title))) return 'gemini';
  }
  return activity.routeForWindow(win, config.data.activity, config.data.providers, agents());
}

// ---------- 渲染进程通信 ----------
function sendPet(ch, payload) { if (petWin && !petWin.isDestroyed()) petWin.webContents.send(ch, payload); }
function sendSettings(ch, payload) { if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send(ch, payload); }
function sendPanel(ch, payload) { if (panelWin && !panelWin.isDestroyed()) panelWin.webContents.send(ch, payload); }

// ---------- 在线更新 ----------
// electron-updater 惰性 require：打包裁剪/依赖缺失时用一个只会报错的替身，绝不挡住启动。
// 状态机本身在 updater.js 里，只注入 autoUpdater，不在这里绑事件。
let updater = null;
let stopUpdateChecks;
function showUpdateReminder(update = updater?.state()) {
  if (!update?.latest || quitting) return;
  let field;
  let lines;
  if (update.phase === 'available') {
    field = 'updateRemindedVersions';
    lines = [{ t: '发现新版本 ' + update.latest, s: 'A' }, { t: update.summary || '关于页更新', s: 'C' }];
  } else if (update.phase === 'downloaded') {
    field = 'updateReadyNotified';
    lines = [{ t: '新版本 ' + update.latest + ' 已下载', s: 'A' }, { t: '重启桌宠完成更新', s: 'C' }];
  } else {
    return;
  }
  const seen = Array.isArray(state.data[field]) ? state.data[field] : [];
  if (seen.includes(update.latest)) return;
  if (!petReady || !petWin || petWin.isDestroyed() || !petWin.isVisible() || handoffJob
    || charRailOverlay.open || pendingNotices.length || (petBubbleState.open && petBubbleState.mode !== 'usage-rate')) return;
  const contents = petWin.webContents;
  if (contents.isLoadingMainFrame() || contents.isCrashed()) return;
  try {
    contents.send('cmd', { name: 'say', seconds: 5, lines });
  } catch (error) {
    log('updater', 'reminder dispatch failed', error.message);
    return;
  }
  state.data[field] = [...seen, update.latest];
  state.save();
}
function updaterController() {
  if (updater) return updater;
  let autoUpdater = null;
  try {
    autoUpdater = require('electron-updater').autoUpdater;
  } catch (error) {
    log('updater', 'electron-updater unavailable', error && error.message);
  }
  if (!autoUpdater) {
    const { EventEmitter } = require('node:events');
    autoUpdater = new EventEmitter();
    autoUpdater.checkForUpdates = () => Promise.reject(new Error('更新组件不可用'));
    autoUpdater.downloadUpdate = () => Promise.reject(new Error('更新组件不可用'));
    autoUpdater.quitAndInstall = () => {};
  }
  updater = createUpdater({ autoUpdater, app, log });
  updater.subscribe((update) => {
    sendSettings('update:state', update);
    showUpdateReminder(update);
  });
  return updater;
}
// 系统从睡眠/休眠恢复后立即补查一次更新：错误只记日志，绝不向上抛，避免影响恢复流程。
function checkUpdatesOnResume() {
  try {
    updaterController().check().catch((error) => log('updater', 'resume check failed', error && error.message));
  } catch (error) {
    log('updater', 'resume check failed', error && error.message);
  }
}
function publicConfig() { return config.data; }
function pushData() {
  const menuChars = menuCharacters(); // 面板「角色」下拉同口径清单；隐藏选中的安全回退在这里先行生效
  const character = resolveCharacter();
  const launchTarget = launchCharacterFor(character);
  if (character !== currentCharacter || launchTarget !== currentLaunchTarget) {
    currentCharacter = character;
    currentLaunchTarget = launchTarget;
    updateTrayMenu();
  }
  const sources = enabledProviders();
  const quotaRoute = focusedQuotaRoute(character);
  const usageRates = usageRate.rates(sources, config.data.refresh.intervalSec);
  if (!codexWorking) {
    for (const source of sources) {
      if (source.type === 'codex' || (quotaRoute?.tool === 'codex' && source.id === quotaRoute.id)) delete usageRates[source.id];
    }
  }
  const portrait = currentPortraitState(character, sources);
  displayedClaudeSignin = portrait?.variant === 'signin';
  // 宿主徽标：当前宿主的 harness 类型（exclusive/open）+ 值守条里出现的宿主；
  // 数据源 family 直接来自 TYPE_META，渲染层不再各自维护一张表。
  const harnessHost = (quotaRoute && quotaRoute.tool)
    || (typeof foreground !== 'undefined' && foreground && foreground.tool) || '';
  const harnessInfo = (host) => {
    const info = harnessKind.harnessKind(host);
    return { kind: info.kind, label: info.label };
  };
  const harnessKinds = {};
  if (harnessHost) harnessKinds[harnessHost] = harnessInfo(harnessHost);
  const railHosts = typeof charRailRadar !== 'undefined' && charRailRadar && Array.isArray(charRailRadar.hosts)
    ? charRailRadar.hosts : [];
  for (const host of railHosts) {
    if (host && host.host && !harnessKinds[host.host]) harnessKinds[host.host] = harnessInfo(host.host);
  }
  const currentHarness = harnessHost ? { host: harnessHost, ...harnessKinds[harnessHost] } : null;
  const providerFamilies = Object.fromEntries(Object.entries(providers.TYPE_META)
    .map(([type, meta]) => [type, meta.family]));
  // T-081：套餐源（MiniMax M Plan）不挂来源徽标；同一个 type 的按量 API 仍标 API。
  const providerFamilyById = Object.fromEntries(sources.map((provider) => {
    const family = provider && provider.type === 'minimax'
      ? (String(provider.auth || '').toLowerCase() === 'api' ? 'api' : null)
      : (providers.TYPE_META[provider.type] || {}).family || null;
    return [provider.id, family];
  }));
  // T-081：MiniMax-M4 只消耗每周额度，渲染层需要当前实际模型来判断是否隐藏 5 小时窗口。
  const currentModelLabel = (typeof foreground !== 'undefined' && foreground && foreground.label)
    || (typeof recent !== 'undefined' && recent && recent.label) || '';
  // 已禁用 provider 的旧快照/通知不再下发给任何窗口（state.json 里残留也不渲染）。
  const enabledIds = new Set(sources.map((source) => source.id));
  // 额度行只认工具还活着的源；赠送提示跟着同一口径，避免面板上出现没有对应行的提示。
  // T-184：长期不活跃的源在推送层隐藏（不改 enabled），数值一变自动恢复显示。
  // T-185：只数真正因不活跃而隐藏的源（工具已删的源本来就不占额度行，不重复计）。
  const hiddenProviderIds = sources.filter((p) => toolBoundProviderAlive(p) && idleProvider(p)).map((p) => p.id);
  const quotaIds = sources.filter((p) => toolBoundProviderAlive(p) && !idleProvider(p)).map((p) => p.id);
  const visibleNotifications = state.data.notifications.filter((n) => !n.providerId || enabledIds.has(n.providerId));
  const payload = {
    snapshots: Object.fromEntries(Object.entries(state.data.snapshots).filter(([id]) => enabledIds.has(id))), ledgers: state.data.ledgers, config: publicConfig(), activity: lastActivity, character, capabilities: liveCapabilities(),
    characters: allCharacters(), availableCharacters: menuChars, characterImages: characterImages(), notifications: visibleNotifications.slice(0, 50), maxBalanceSeen: state.data.maxBalanceSeen,
    usageRates, quotaProviderIds: quotaIds, quotaRoute, hiddenProviderIds,
    quotaRoutes: Object.fromEntries(Object.entries(quotaRoutes).map(([tool, route]) => [tool, { mode: route.mode, id: route.id }])),
    portrait,
    giftClaims: (state.data.giftClaims || []).filter((c) => !c.claimed && !c.resolved && (!c.providerId || quotaIds.includes(c.providerId))),
    snapAvailable: winsnap.available(), refreshing, launchLabel: (launcher.resolve(launchTarget, launchCfg()) || {}).label || null,
    colors: (allCharacters().find((c) => c.id === character) || CHARACTERS[0]).colors, why: whyCharacter(), activeProviders: activeProviderIds(),
    providerFamilies, providerFamilyById, currentModelLabel, harnessKinds, currentHarness,
    quips: canUseModelApi() ? state.data.quips?.byCharacter || {} : {},
  };
  sendPet('data', payload);
  sendSettings('data', payload);
  sendPanel('data', payload);
}

// 面板堆在角色头顶上方：底边贴着角色图片顶部，水平居中于角色；放不下就往下压（盖住角色也没关系，面板在上层）
function panelPlace(W, H) {
  const pb = petWin.getBounds(); const wa = screen.getDisplayMatching(pb).workArea;
  const petLeft = pb.x + petBox.x, petTop = pb.y + petBox.y, petW = petBox.w;
  let x = petLeft + petW / 2 - W / 2; x = Math.min(Math.max(x, wa.x), wa.x + wa.width - W);
  let y = petTop - H - 6; if (y < wa.y) y = wa.y;
  if (y + H > wa.y + wa.height) y = Math.max(wa.y, wa.y + wa.height - H);
  return { x: Math.round(x), y: Math.round(y) };
}
// 拉开/收起时的窗口落位：宽度按 296 下限与工作区右缘收缩；x 贴右缘回收；y 上下都夹进工作区，
// 否则桌宠在屏幕下半部时底边越出屏幕，滚到底的内容永远在屏幕之外。
function panelGrowPlace(b, w, h, wa) {
  const width = Math.max(296, Math.min(Number(w) || Number(b.width) || 296, wa.width - 12));
  const x = Math.max(wa.x, Math.min(b.x, wa.x + wa.width - width));
  const y = Math.max(wa.y, Math.min(b.y, wa.y + wa.height - h));
  return { width, x: Math.round(x), y: Math.round(y) };
}
let panelShown = false, panelFallback = null, panelTween = null;
let panelReduceMotion = false, panelWanted = { h: 400, w: 296 }, pendingProjectTarget = null;
// 面板先按最终尺寸摆好、内容落地后再 show()；入场动画由渲染层在 reveal 前重新起播。
function panelReveal() {
  if (!panelWin || panelWin.isDestroyed() || panelShown) return;
  clearTimeout(panelFallback);
  panelShown = true;
  panelWin.show();
  panelWin.moveTop();
  panelWin.focus();
}
function togglePanel(options = {}) {
  if(transferDialog && !transferDialog.win.isDestroyed())transferDialog.win.close();
  if (panelWin && !panelWin.isDestroyed()) { closePanel(); return; }
  if (!petWin) return;
  const W = 296, H = 400;
  const project = !!(options && options.project);
  const target = options && options.target;
  const { x, y } = panelPlace(project ? 560 : W, H);
  panelShown = false;
  panelReduceMotion = false;
  pendingProjectTarget = null;
  panelWanted = { h: H, w: project ? 560 : W };
  panelWin = new BrowserWindow({ width: W, height: H, x, y, transparent: true, frame: false, resizable: false, skipTaskbar: true, hasShadow: false, alwaysOnTop: true, show: false, parent: petWin, backgroundColor: '#00000000',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false, spellcheck: false } });
  panelWin.setMenu(null); panelWin.setAlwaysOnTop(true, 'screen-saver', 1);
  // 菜单打开项目面板时把意图放进 query：首帧就按 560 宽/项目展开布局，避免先出 296 再追尺寸。
  const query = project ? {
    project: '1',
    root: target && target.root ? target.root : '',
    id: target && target.id ? target.id : '',
    source: target && target.source ? target.source : '',
    lane: target && target.lane ? target.lane : '',
    kind: target?.kind || '',
    reason: target?.reason || '',
  } : undefined;
  panelWin.loadFile(path.join(ROOT, 'src', 'renderer', 'panel.html'), query ? { query } : undefined);
  // 等渲染进程报了真实尺寸、内容也落地后再显示；项目面板首屏读取慢一点时多留一点时间，避免先露骨架再跳。
  clearTimeout(panelFallback); panelFallback = setTimeout(() => showPanelAt(panelWanted.h, panelWanted.w, true), project ? 5000 : 800);
  panelWin.once('closed', () => clearTimeout(panelFallback));
  // 首次加载期间又点了别的工单：只保留最后一个目标，加载完补发一次，不叠加多个 did-finish-load。
  panelWin.webContents.once('did-finish-load', () => {
    if (!pendingProjectTarget) return;
    const next = pendingProjectTarget;
    pendingProjectTarget = null;
    sendPanel('project:open', next);
  });
  panelWin.on('blur', () => setTimeout(() => { if (panelWin && !panelWin.isDestroyed() && !panelWin.isFocused()) closePanel(); }, 120));
  panelWin.on('closed', () => { panelWin = null; sendPet('cmd', { name: 'menu-open', on: false }); });
  sendPet('cmd', { name: 'menu-open', on: true });
}
function showPanelAt(h, w, reveal = false) {
  if (!panelWin || panelWin.isDestroyed()) return;
  clearTimeout(panelFallback);
  const b = panelWin.getBounds();
  const wa = screen.getDisplayMatching(petWin.getBounds()).workArea;
  h = Math.max(80, Math.min(h, wa.height - 12));
  const width = Math.max(296, Math.min(Number(w) || b.width, wa.width - 12));
  let x, y;
  if (width > b.width) {
    // 项目管理拉开：左缘固定、向右扩宽；x 贴右缘回收，y 上下都夹进工作区（底边不得越屏）
    ({ x, y } = panelGrowPlace(b, width, h, wa));
  } else {
    ({ x, y } = panelPlace(width, h));
  }
  panelWanted = { h: Math.round(h), w: width };
  const to = { x, y, width, height: Math.round(h) };
  if (!panelShown || width === b.width) {
    panelWin.setBounds(to);
    if (!panelShown && reveal) panelReveal();
    return;
  }
  if (panelReduceMotion) {
    panelWin.setBounds(to);
    if (reveal) panelReveal();
    return;
  }
  // 拉开/收起做尺寸补间，窗口不瞬间跳变；减动效时上面已直接落位。
  if (panelTween) clearInterval(panelTween);
  const from = { ...b }, steps = 9;
  let i = 0;
  panelTween = setInterval(() => {
    i++;
    if (!panelWin || panelWin.isDestroyed()) { clearInterval(panelTween); panelTween = null; return; }
    const t = i / steps, e = 1 - Math.pow(1 - t, 3);
    panelWin.setBounds({
      x: Math.round(from.x + (to.x - from.x) * e), y: Math.round(from.y + (to.y - from.y) * e),
      width: Math.round(from.width + (to.width - from.width) * e), height: Math.round(from.height + (to.height - from.height) * e),
    });
    if (i >= steps) { clearInterval(panelTween); panelTween = null; if (reveal) panelReveal(); }
  }, 16);
}
function closePanel() {
  if (panelTween) { clearInterval(panelTween); panelTween = null; }
  clearTimeout(panelFallback);
  pendingProjectTarget = null;
  panelShown = false;
  panelWanted = { h: 400, w: 296 };
  if (panelWin && !panelWin.isDestroyed()) panelWin.close();
  panelWin = null;
}
function openProjectPanel(target) {
  if (!canUsePm()) return;
  if (!petWin || petWin.isDestroyed()) return;
  if (!petWin.isVisible()) setPetVisible(true);
  if (panelWin && !panelWin.isDestroyed()) {
    // 首次加载已经带着项目意图：重复点击只合并目标，不再叠加 project:open 或重播入场。
    if (panelWin.webContents.isLoadingMainFrame()) {
      if (target) pendingProjectTarget = target;
      return;
    }
    if (!panelShown) {
      // 页面已加载但项目读取还没落地：把新目标交给渲染层，显示仍等 reveal。
      if (target) sendPanel('project:open', target);
      return;
    }
    sendPanel('project:open', target);
    if (!panelWin.isVisible()) panelWin.show();
    panelWin.focus();
    return;
  }
  togglePanel({ project: true, target });
}

// ---------- 通知 ----------
// 额度类提醒和值守条共用一道门槛：宿主不活跃时只更新状态/消息中心，不弹气泡。
const QUOTA_POPUP_KINDS = new Set(['low', 'reset', 'gift']);
function pushNotification(ev, providerId) {
  // 已停用的数据源（例如移除中转站后残留的旧快照）不再生成任何提醒。
  if (providerId && !enabledProviderIdentity().has(providerId)) return null;
  const dupe = state.data.notifications.find((x) => ev.eventKey ? x.providerId === providerId && x.eventKey === ev.eventKey : x.title === ev.title && x.body === ev.body && Date.now() - x.ts < 86400000);
  if (dupe) return null;
  const n = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), ts: Date.now(), kind: ev.kind, title: ev.title, body: ev.body, eventKey: ev.eventKey || null, link: ev.link || null, providerId: providerId || null, read: false };
  state.data.notifications.unshift(n);
  state.data.notifications = state.data.notifications.slice(0, 300);
  state.saveSoon();
  const nc = config.data.notify;
  const quiet = notifyEngine.inQuietHours(nc.quietHours);
  if (providerId && QUOTA_POPUP_KINDS.has(ev.kind)) {
    const alertMode = alertPolicy.normalizeMode(nc.alertMode);
    // 卡片事件（充值/赠送/提前重置）是罕见正向事件：气泡开启且非免打扰时主动念一句。
    // low / reset 不在此列，仍只进消息中心/托盘，避免回到「额度消息乱弹」。
    if (alertPolicy.isCardEvent(ev.kind) && alertMode !== 'toast' && nc.bubble && !quiet) {
      const now = Date.now();
      const host = alertPolicy.hostForProvider(providerById(providerId));
      const verdict = alertPolicy.gate({ mode: 'bubble', host, quiet, now, policy: alertPolicyState() });
      saveAlertPolicy(verdict.policy);
      if (verdict.allow) {
        // 送额度待领取保持未读，直到用户点「已领取」；其余气泡念过即已读。
        if (!ev.claim) n.read = true;
        if (petReady) sendPet('notify', n); else pendingNotices.push(n);
      }
    } else if (alertMode === 'toast') {
      // 系统通知模式保持原状；quiet / 冷却 / 不活跃时只更新托盘与消息中心。
      const now = Date.now();
      const host = alertPolicy.hostForProvider(providerById(providerId));
      const verdict = alertPolicy.gate({
        mode: nc.alertMode,
        host,
        hostActive: hostActiveOf(host, now),
        interacting: userInteracting(now),
        activeOnly: true,
        quiet,
        now,
        policy: alertPolicyState(),
      });
      saveAlertPolicy(verdict.policy);
      // 后台额度变化不再走桌宠气泡；只进消息中心/托盘「额度提醒」。显式 toast 模式才弹系统通知。
      if (verdict.channel === 'toast') notifyToast(n.title, n.body);
    }
    // quiet / 冷却 / 不活跃：只更新托盘与消息中心，不弹任何气泡。
  } else {
    if (nc.toast && !quiet && Notification.isSupported()) {
      try {
        const t = new Notification({ title: n.title, body: n.body, icon: path.join(ASSETS, 'app.ico'), silent: !nc.sound });
        t.on('click', () => { if (n.link) shell.openExternal(n.link); else openSettings('notifications'); });
        t.show();
      } catch (e) { log('toast failed', e.message); }
    }
    // 气泡已经念过的就算读过，消息记录里不再堆未读红点；只有免打扰时段错过的才留未读。
    // 送额度待领取例外：保持未读，直到用户点「已领取」（托盘未读数也是领取提醒的一部分）
    if (nc.bubble && !quiet) { if (!ev.claim) n.read = true; if (petReady) sendPet('notify', n); else pendingNotices.push(n); }
  }
  sendSettings('notification', n);
  updateTrayMenu();
  return n;
}

// ---------- 送额度待领取 ----------
// 纯逻辑在 gifts.js：这里负责把结果落到通知、气泡和数据库
function upsertGiftClaim(p, claim, notif) { return gifts.upsertGiftClaim(state.data.giftClaims || (state.data.giftClaims = []), p, claim, notif ? notif.id : null); }
function checkGiftReminders() {
  const enabledIds = enabledProviderIdentity();
  const all = (state.data.giftClaims || []).filter((claim) => !claim.providerId || enabledIds.has(claim.providerId));
  if (!all.length) return;
  // T-185：隐藏中的源不弹赠送提醒（与面板同一口径），登记留着，源恢复后继续提醒。
  const hidden = hiddenQuotaProviderIds();
  const list = all.filter((claim) => !claim.providerId || !hidden.has(claim.providerId));
  if (!list.length) return;
  const nc = config.data.notify;
  const r = gifts.collectGiftReminders(list, { snapshots: state.data.snapshots, providerById, notify: nc, quiet: notifyEngine.inQuietHours(nc.quietHours) });
  for (const u of r.recordUpdates) { const rec = state.data.notifications.find((x) => x.id === u.id); if (rec) { rec.ts = u.ts; rec.body = u.body; rec.read = false; } }
  for (const id of r.readIds) { const rec = state.data.notifications.find((x) => x.id === id); if (rec && !rec.read) rec.read = true; }
  // 额度类后台提醒只进托盘/消息中心，不弹桌宠气泡。
  for (const n of r.notices) { sendSettings('notification', n); }
  updateTrayMenu();
  const pruned = gifts.pruneGiftClaims(all);
  if (pruned.length !== all.length) state.data.giftClaims = pruned;
  if (r.dirty || pruned.length !== all.length) { state.saveSoon(); updateTrayMenu(); pushData(); }
}

// ---------- 刷新 ----------
function observeWallets(samples) {
  const accounts = state.data.walletAccounts || (state.data.walletAccounts = {});
  const wallets = new Map();
  for (const { provider: p, snapshot: snap } of samples) {
    const previous = state.data.snapshots[p.id];
    const wallet = walletIdentity(p, snap.ok ? snap : previous);
    if (!wallet) continue;
    if (!wallets.has(wallet)) wallets.set(wallet, { winner: null, previous: null, ledger: null, routes: [] });
    const group = wallets.get(wallet);
    group.routes.push(p);
    if (snap.ok && !snap.stale && (!group.winner || (snap.at || 0) > (group.winner.snapshot.at || 0))) {
      group.winner = { provider: p, snapshot: snap };
    }
    if (walletIdentity(p, previous) === wallet && (!group.previous || previous.at > group.previous.at)) {
      group.previous = previous;
      group.ledger = state.data.ledgers[p.id];
    }
  }
  for (const [wallet, group] of wallets) {
    if (!group.winner) continue;
    const { provider, snapshot } = group.winner;
    const prior = accounts[wallet];
    if (prior?.snapshot?.at > snapshot.at) {
      for (const route of group.routes) state.data.ledgers[route.id] = prior.ledger;
      continue;
    }
    const previous = prior?.snapshot || group.previous;
    const ledger = notifyEngine.updateLedger(prior?.ledger || group.ledger, snapshot.balance, snapshot.currency);
    accounts[wallet] = { ledger, snapshot: { ok: true, at: snapshot.at, balance: snapshot.balance, currency: snapshot.currency,
      granted: snapshot.granted, extra: { isAvailable: snapshot.extra?.isAvailable } } };
    usageRate.sample(provider, snapshot, config.data.refresh.intervalSec);
    for (const route of group.routes) {
      state.data.ledgers[route.id] = ledger;
      usageRate.share(route, wallet);
    }
    if (!idleProvider(provider, snapshot) || !previous || previous.balance !== snapshot.balance) {
      for (const event of notifyEngine.diffSnapshots(previous, snapshot, provider, config.data.notify)) pushNotification(event, provider.id);
    }
  }
  return wallets;
}

async function refreshAll({ force = false, reason = 'timer' } = {}) {
  if (refreshing) return;
  syncQuotaRoutes();
  const routeRevision = quotaRouteRevision;
  refreshing = true; pushData();
  const now = Date.now();
  const wantModels = config.data.notify.newModels && (force || (now - lastModelsCheck > (Number(config.data.refresh.newsIntervalMin) || 60) * 60000));
  if (wantModels) lastModelsCheck = now;
  try {
    const list = enabledProviders();
    const requestedSources = list.map((p) => JSON.stringify(p));
    const credentialRevisions = list.map(claudeCredentialRevision);
    const results = await Promise.all(list.map((p) => providers.fetchSnapshot(p, p.type === 'antigravity'
      ? { wantModels, previousSnapshot: state.data.snapshots[p.id] } : { wantModels })));
    syncQuotaRoutes();
    const active = enabledProviders();
    const activeById = new Map(active.map((provider) => [provider.id, provider]));
    const samples = list.flatMap((provider, index) => {
      const activeSource = activeById.get(provider.id);
      if (!activeSource) return [];
      const sameDefinition = JSON.stringify(activeSource) === requestedSources[index];
      if (!sameDefinition && quotaSourceIdentity(activeSource) !== quotaSourceIdentity(JSON.parse(requestedSources[index]))) return [];
      return [{ provider, snapshot: results[index], index, sameDefinition }];
    });
    const wallets = observeWallets(samples);
    let failedCount = 0;
    const networkFailures = new Set();
    for (const { provider: p, snapshot: s, index: i, sameDefinition } of samples) {
      const saved = state.data.snapshots[p.id];
      const prev = p.type === 'antigravity' ? previousQuotaSnapshot(p, s, saved) : saved;
      if (saved && !prev) usageRate.sample(p, null);
      const wallet = walletIdentity(p, s.ok ? s : prev);
      if (!wallet) usageRate.sample(p, s, config.data.refresh.intervalSec);
      else if (!wallets.get(wallet)?.winner) usageRate.sample(p, null);
      if (!wallet && prev && walletIdentity(p, prev) && s.ok) delete state.data.ledgers[p.id];
      if (s.ok) {
        // 余额类：记账 + 体型基准
        if (s.balance === null && Number.isFinite(s.usedTotal)) {
          // 只有累计用量（不限额令牌）：把 -用量 当作余额记账，得到今日已用
          state.data.ledgers[p.id] = notifyEngine.updateLedger(state.data.ledgers[p.id], -s.usedTotal, (s.currency || 'USD') + '#used');
        } else if (s.balance !== null && s.balance !== undefined) {
          if (!wallet && !s.stale) state.data.ledgers[p.id] = notifyEngine.updateLedger(state.data.ledgers[p.id], s.balance, s.currency);
          const mx = state.data.maxBalanceSeen[p.id] || 0;
          if (s.balance > mx) state.data.maxBalanceSeen[p.id] = s.balance;
          const full = p.type === 'deepseek' ? (Number(config.data.appearance.fullAmountCNY) || 100) : Math.max(state.data.maxBalanceSeen[p.id] || 0, s.currency === 'USD' ? 20 : 100);
          s.fraction = Math.max(0, Math.min(1, s.balance / full));
        }
        // T-184：数据变了才算「用过」；隐藏期间不推该源的通知。
        noteQuotaActivity(p, s, prev, now);
        // T-185：隐藏中的源连模型/公告提醒也不弹（数据照旧更新，恢复后不补发旧消息）。
        const hidden = idleProvider(p, s);
        const events = hidden || wallet ? [] : notifyEngine.diffSnapshots(prev, s, p, config.data.notify);
        for (const ev of events) {
          const n = pushNotification(ev, p.id);
          if (ev.claim && n) { n.claimKey = ev.claim.key; if (upsertGiftClaim(p, ev.claim, n) === 'exists') n.read = true; }
        }
        if (Array.isArray(s.models)) {
          if (!hidden) for (const ev of notifyEngine.diffModels(state.data.models[p.id], s.models, p, config.data.notify)) pushNotification(ev, p.id);
          state.data.models[p.id] = s.models;
        }
        if (Array.isArray(s.announcements)) {
          const r = notifyEngine.diffAnnouncements(state.data.announcements[p.id], s.announcements, p, config.data.notify);
          if (!hidden) for (const ev of r.events) pushNotification(ev, p.id);
          state.data.announcements[p.id] = r.ids;
        }
        // 保留最近一次成功数据；失败时沿用（标记 stale）。
        // provider 自己按数据时间判定的 stale（Qoder 日志快照可能停在几小时前）要原样保留。
        s.todayUsage = state.data.ledgers[p.id] ? state.data.ledgers[p.id].todayUsage : null;
        state.data.snapshots[p.id] = { ...s, models: undefined, announcements: (s.announcements || []).slice(0, 5), stale: s.stale === true };
      } else {
        if (!s.unconfigured) {
          failedCount++;
          if (errorKind(s.error).kind === 'network') networkFailures.add(p.id);
        }
        const changedSource = p.type === 'gemini' && (
          (typeof s.relay === 'boolean' && s.relay !== !!prev?.relay) || s.source === 'api-key');
        if (prev && prev.ok && !changedSource) state.data.snapshots[p.id] = { ...prev, stale: true, error: s.error, lastTry: now };
        else state.data.snapshots[p.id] = { ...s, stale: false };
        if (!prev || prev.error !== s.error) log('provider failed', p.id, s.error); // 同一错误每轮刷新只记一次
      }
      if (sameDefinition) {
        const snapshot = state.data.snapshots[p.id];
        portraitQuotaChecks.set(p.id, {
          source: requestedSources[i], snapshot, at: s.at,
          signinRequired: p.type === 'claude-oauth' && s.signinRequired === true,
          credentialRevision: credentialRevisions[i],
        });
      }
    }
    // 清理已删除/禁用的
    for (const id of Object.keys(state.data.snapshots)) {
      if (active.some((p) => p.id === id)) continue;
      delete state.data.snapshots[id];
      portraitQuotaChecks.delete(id);
    }
    pruneDisabledProviderState();
    // 额度用完给出路提示：ZCode 端内重置机会 / Codex credits / 等自动重置
    if (config.data.notify.stuckTips) {
      for (const ev of gifts.scanStuckClaims(state.data.giftClaims || (state.data.giftClaims = []), { snapshots: state.data.snapshots, providers: active })) {
        const n = { id: ev.claim.key.replace(/[^a-z0-9]/gi, '') + ':' + Date.now().toString(36), ts: Date.now(), kind: 'stuck', title: ev.title, body: ev.body, eventKey: ev.claim.key, link: null, providerId: ev.claim.providerId, claimKey: ev.claim.key, read: false };
        state.data.notifications.unshift(n);
        state.data.notifications = state.data.notifications.slice(0, 300);
        ev.claim.notifId = n.id;
        // 后台额度提醒改走托盘与消息中心，不再弹桌宠气泡。
        sendSettings('notification', n);
        state.saveSoon(); updateTrayMenu();
      }
    }

    // 有数据源失败时提前补试一轮（网络抖动/限流自愈），全部成功则取消挂起的补试。
    clearTimeout(failRetryTimer);
    failRetryTimer = null;
    portraitRetrySources = networkFailures;
    if (failedCount) {
      const intervalMs = Math.max(60, Number(config.data.refresh.intervalSec) || 300) * 1000;
      const wait = Math.min(intervalMs, Math.max(60000, Math.round(intervalMs / 3)));
      const retry = () => {
        if (refreshing) {
          failRetryTimer = setTimeout(retry, 1000);
          return;
        }
        failRetryTimer = null;
        refreshAll({ force: false, reason: 'retry' });
      };
      failRetryTimer = setTimeout(retry, wait);
    }

    // Public news has its own cadence; quota snapshots remain the only source of actual account resets.
    const newsFeeds = news.feedsFor(config.data.notify);
    const newsDue = force || now - lastRssCheck >= Math.max(5, Number(config.data.notify.toolNewsIntervalMin) || 10) * 60000;
    if (newsDue && newsFeeds.length) {
      pushData();
      lastRssCheck = now;
      const r = await news.checkFeeds(newsFeeds, state.data.rssSeen, config.data.notify);
      state.data.rssSeen = r.seen;
      state.data.newsStatus = r.status;
      for (const ev of r.events) {
        // Tibo 额度动态附上自己账号的实时状态：预告≠你的额度变了，自己的接口才是真相
        if (ev.accountHint) {
          const line = news.accountStatusLine(state.data.snapshots, config.data.providers, ev.accountHint);
          if (line) ev.body += '\n' + line;
        }
        pushNotification(ev, null);
      }
    }
    state.saveSoon();
  } catch (e) { log('refresh error', e); }
  refreshing = false;
  pushData();
  if (routeRevision !== quotaRouteRevision) refreshAll({ reason: 'quota-route' });
}

function scheduleRefresh() {
  clearInterval(refreshTimer);
  clearTimeout(failRetryTimer); // 周期重排时丢掉旧补试，由下一轮刷新结果重新决定
  failRetryTimer = null;
  portraitRetrySources.clear();
  const sec = Math.max(60, Number(config.data.refresh.intervalSec) || 300);
  refreshTimer = setInterval(() => refreshAll({ reason: 'timer' }), sec * 1000);
}

// T-188：自动启用额度源 + 显式停用墓碑。
// 范围：工具型源（本机原生工具的账号）+ cc-switch 当前生效的中转站。
// 护栏：只对单个源试探（fetchSnapshot），试探成功才启用；失败不启用，也不写墓碑。
// 去抖：每个源每进程只试一次（试探会发网络请求），失败不重试。
const autoEnableTried = new Set();
// 用户显式停用的源（墓碑）：只认主进程这一份。
function providersOff() {
  return Array.isArray(config.data.providersOff) ? config.data.providersOff : [];
}

// enabled 的写入口只有「设置页显式切换」。设置页整份回写时：
// 停用一律忽略（用户没碰过的源不能被静默关掉），启用只对不在墓碑里的源生效。
function applyProviderEnabled(beforeEnabled) {
  const off = new Set(providersOff());
  for (const p of config.data.providers || []) {
    if (!p || !p.id) continue;
    const was = beforeEnabled.get(p.id);
    if (was === undefined) continue; // 新加的源：听渲染端的
    if (was) { p.enabled = true; continue; } // 主进程已启用：整份回写不能把它关掉
    if (p.enabled && !off.has(p.id)) continue; // 停用→启用：不在墓碑里才生效
    p.enabled = false; // 墓碑里的源不因整份回写复活
  }
}

// 源有没有可用凭据/路径：什么都没有的源不试探。
function hasCredential(p) {
  if (p.type === 'qoder') return true; // Qoder 读本机日志，没有 Key
  if (typeof p.apiKey === 'string' && p.apiKey.trim()) return true;
  if (typeof p.accessToken === 'string' && p.accessToken.trim()) return true;
  for (const file of [p.credentialsPath, p.authPath].filter(Boolean)) if (fs.existsSync(file)) return true;
  if (p.codexHome && fs.existsSync(path.join(p.codexHome, 'auth.json'))) return true;
  return false;
}

// 工具型源的工具键：只认原生那五个（claude/codex/gemini/zcode/qoder）。
function nativeToolOf(p) {
  const tool = providerTool(p);
  if (!tool || NATIVE_TYPES[tool] !== p.type) return null;
  if (p.type === 'gemini' && p.baseUrl) return null; // 填了地址就是中转/直连账户，不是本机 CLI
  return tool;
}

async function autoEnableSources(a) {
  const off = new Set(providersOff());
  const all = (config.data.providers || []).filter(Boolean);
  const candidates = all.filter((p) => !p.enabled && !off.has(p.id) && hasCredential(p));
  if (!candidates.length) return;
  const windowMs = (Number(config.data.activity && config.data.activity.windowMin) || 15) * 60000;
  const now = Date.now();
  const details = (a && a.details) || {};
  let matchedIds = null;
  for (const p of candidates) {
    const tool = nativeToolOf(p);
    let eligible = false;
    if (tool) {
      const t = details[tool];
      eligible = !!t && now - t <= windowMs; // 工具在活跃窗口内用过
    } else if (RELAY_TYPES.includes(p.type)) {
      if (!matchedIds) matchedIds = new Set(Object.values(quotaRoutes).filter(route => route?.mode === 'matched').map(route => route.id));
      eligible = matchedIds.has(p.id);
    }
    if (!eligible || autoEnableTried.has(p.id)) continue;
    autoEnableTried.add(p.id); // 每源每进程只试一次，失败不重试
    let s = null;
    try { s = await providers.fetchSnapshot(p, { wantModels: false }); }
    catch (e) { log('auto-enable probe error', p.id, e.message); continue; }
    if (!s || s.ok !== true) continue; // 试探失败：不启用、不写墓碑
    p.enabled = true;
    config.save();
    state.data.snapshots[p.id] = { ...s, models: undefined, announcements: (s.announcements || []).slice(0, 5), stale: s.stale === true };
    state.saveSoon();
    pushData();
    // 设置页开着时整份回写会盖掉刚启用的源：让它重读配置。
    if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('config:changed');
    log('auto enabled provider', p.id);
  }
}

function checkActivity() {
  try {
    const routesChanged = syncQuotaRoutes();
    const a = activity.detect(config.data.activity, config.data.providers || [], agents());
    const changed = a.active !== lastActivity.active;
    const now = Date.now();
    const home = codexHome();
    const nextCodexWorking = codexTurnActive(home, now);
    const zcodeDir = config.data.activity.zcodeDir;
    const lockRoot = lockedProjectRoot();
    const projectRoot = lockRoot || quotaProjectRoot();
    const scope = JSON.stringify([zcodeDir, projectRoot]);
    if (scope !== railHostSample.scope || now - railHostSample.at >= 2000) {
      railHostSample = { at: now, scope, hosts: hostModel.runningHosts({ home: homeDir(), zcodeDir, projectRoot, now }) };
    }
    const running = [...railHostSample.hosts];
    if (nextCodexWorking && (!lockRoot || codexTurnActive(home, now, lockRoot))) running.push('codex');
    if (running.join() !== runningRailHosts.join()) {
      runningRailHosts = running;
      refreshCharRail({ force: true });
    }
    const codexWorkingChanged = codexWorking !== nextCodexWorking;
    codexWorking = nextCodexWorking;
    lastActivity = a;
    // T-188：工具用过、或 cc-switch 切到中转站时自动启用对应额度源（不阻塞活动检测）。
    autoEnableSources(a).catch((e) => log('auto-enable error', e.message));
    if (a.active) { state.data.lastActive = a.active; state.data.lastActiveAt = a.at; }
    noteToolActivity(a.details);
    if (changed) log('activity ->', a.active);
    if (routesChanged && !refreshing) refreshAll({ reason: 'quota-route' });
    else if (routesChanged || changed || codexWorkingChanged || resolveCharacter() !== currentCharacter) pushData();
  } catch (e) { log('activity error', e.message); }
}

// 重置点附近刷新一次，网络失败后每分钟重试，避免等满常规刷新间隔。
let resetRefreshAt = 0;
const checkedResets = new Set();
function checkQuotaResets() {
  if (refreshing || Date.now() - resetRefreshAt < 60000) return;
  const now = Date.now() / 1000;
  const due = [];
  for (const [id, s] of Object.entries(state.data.snapshots)) {
    if (!s.ok) continue;
    for (const w of s.windows || []) {
      const key = `${id}:${w.key}:${w.resetsAt}`;
      if (w.resetsAt && w.resetsAt <= now && !w.expired && !checkedResets.has(key)) due.push({ id, key, at: w.resetsAt, windowKey: w.key });
    }
  }
  if (!due.length) return;
  resetRefreshAt = Date.now();
  refreshAll({ reason: 'quota-reset' }).then(() => {
    for (const d of due) {
      const s = state.data.snapshots[d.id], w = s && (s.windows || []).find((x) => x.key === d.windowKey);
      if (s && !s.stale && w && (w.expired || w.resetsAt > d.at)) checkedResets.add(d.key);
    }
    if (checkedResets.size > 200) checkedResets.delete(checkedResets.values().next().value);
  });
}

// ---------- 窗口 ----------
function createPetWindow() {
  const { width, height } = winSizeForScale(config.data.appearance.scale);
  const lay = config.data.layout || {};
  let x = lay.x, y = lay.y;
  const prim = areaFor(screen.getPrimaryDisplay());
  if (typeof x !== 'number' || typeof y !== 'number') { x = prim.x + prim.width - width - 20; y = prim.y + prim.height - height; }
  flipped = typeof lay.flipped === 'boolean' ? lay.flipped : !!(lay.snapped && lay.snapped.h === 'left');
  petWin = new BrowserWindow({
    width, height, x: Math.round(x), y: Math.round(y),
    transparent: true, frame: false, resizable: false, movable: false, minimizable: false, maximizable: false,
    skipTaskbar: true, hasShadow: false, alwaysOnTop: !!config.data.appearance.alwaysOnTop, show: false, focusable: true,
    title: 'Spectretta', icon: path.join(ASSETS, 'app.ico'), backgroundColor: '#00000000',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false, spellcheck: false },
  });
  petWin.setMenu(null);
  if (config.data.appearance.alwaysOnTop) petWin.setAlwaysOnTop(true, 'screen-saver');
  petWin.setOpacity(Math.max(0.25, Math.min(1, Number(config.data.appearance.opacity) || 1)));
  petWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false });
  petPointer = keepPetPointerPassthrough(petWin, screen, () => !!drag);
  // 置顶会被别的 topmost 窗口顶掉，隔几秒补一次；失焦时不重排窗口，避免干扰应用激活。
  // 始终启动：运行中再打开「始终置顶」也生效，关着时回调里直接跳过
  const keepTop = setInterval(() => {
    if (!petWin || petWin.isDestroyed()) return clearInterval(keepTop);
    if (!config.data.appearance.alwaysOnTop || !petWin.isVisible()) return;
    petWin.setAlwaysOnTop(true, 'screen-saver');
  }, 5000);
  petWin.on('closed', () => clearInterval(keepTop));
  // Alt+F4 / 外部关闭只隐藏；真正退出时 quitting 已置位，窗口照常销毁
  petWin.on('close', (e) => { if (!quitting) { e.preventDefault(); setPetVisible(false); } });
  petWin.loadFile(path.join(ROOT, 'src', 'renderer', 'pet.html'), { hash: flipped ? 'left' : '' });
  petWin.once('ready-to-show', () => { updatePetFullscreenVisibility(winsnap.foregroundWindow());applyPetVisibility();ensureOnScreen(); });
  petWin.webContents.on('console-message', (ev) => { const { level, message, lineNumber, sourceId } = ev; if (level !== 'info' && level !== 'debug' || process.env.AIPET_DEBUG) log('[renderer]', message, sourceId ? `(${path.basename(String(sourceId))}:${lineNumber})` : ''); });
  petWin.webContents.on('render-process-gone', (e, d) => log('renderer gone', d.reason));
  if (process.env.AIPET_DEBUG) setTimeout(async () => { try { const img = await petWin.webContents.capturePage(); fs.writeFileSync(path.join(ROOT, 'debug-pet.png'), img.toPNG()); log('debug capture saved', petWin.getBounds(), petBox); } catch (e) { log('capture failed', e.message); } }, 8000);
  petWin.on('closed', () => { petWin = null; petPointer = null; petReady = false; });
  petWin.webContents.on('before-input-event', (e, input) => { if (input.key === 'F12' && input.type === 'keyDown') petWin.webContents.toggleDevTools(); });
}

function movePet(x, y) { if (!petWin) return; const { width, height } = winSizeForScale(config.data.appearance.scale); petWin.setBounds({ x: Math.round(x), y: Math.round(y), width, height }); updateCharRailPosition(); }
function stopAnimation() { clearInterval(animTimer); animTimer = null; areaMotion = null; }
function displayFor(rect) { return screen.getDisplayNearestPoint({ x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) }); }
function petRect() { const b = petWin.getBounds(); return { x: b.x + petBox.x, y: b.y + petBox.y, width: petBox.w, height: petBox.h }; }
function ensureOnScreen() {
  if (!petWin) return;
  const b = petWin.getBounds();
  const d = areaFor(displayFor(petRect()));
  if (areaMotion) {
    // Display-metrics events must not snap to the end halfway through a safe lift/drop.
    const target = { x: areaMotion.x + petBox.x, y: areaMotion.y + petBox.y, width: petBox.w, height: petBox.h };
    const safe = geometry.clampPosition(target, d);
    if (safe.x === target.x && safe.y === target.y) return;
    stopAnimation();
  }
  const x = Math.min(Math.max(b.x, d.x - petBox.x), d.x + d.width - petBox.x - petBox.w);
  const y = Math.min(Math.max(b.y, d.y - petBox.y), d.y + d.height - petBox.y - petBox.h);
  if (x !== b.x || y !== b.y) movePet(x, y);
}

function openSettings(tab) {
  if (settingsWin && !settingsWin.isDestroyed()) { if(settingsWin.isMinimized())settingsWin.restore();settingsWin.show(); settingsWin.focus(); if (tab) sendSettings('goto', tab); return; }
  settingsWin = new BrowserWindow({
    width: 960, height: 700, minWidth: 760, minHeight: 520, skipTaskbar: false, minimizable: true, title: 'Spectretta · 设置', icon: path.join(ASSETS, 'app.ico'), autoHideMenuBar: true, backgroundColor: '#f6f7fb',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false, spellcheck: false },
  });
  settingsWin.setMenu(null);
  settingsWin.loadFile(path.join(ROOT, 'src', 'renderer', 'settings.html'), { hash: tab || 'tools' });
  settingsWin.on('closed', () => { settingsWin = null; });
  // 关窗流程：拦下关闭请求，交给渲染进程按脏态决定（干净直接关 / 脏态三选一）。
  // 应用退出（quitting 已置位）和带放行标记的请求不拦，直接关；系统关机走退出路径同样放行。
  settingsWin.on('close', (e) => {
    if (quitting || settingsWin.__closeAllowed) { settingsWin.__closeAllowed = false; return; }
    e.preventDefault();
    if (settingsWin.webContents.isLoading()) { settingsWin.__closeAllowed = true; settingsWin.close(); return; }
    settingsWin.webContents.send('settings:close-request');
  });
  settingsWin.webContents.on('before-input-event', (e, input) => { if (input.key === 'F12' && input.type === 'keyDown') settingsWin.webContents.toggleDevTools(); });
  settingsWin.webContents.once('did-finish-load', () => pushData());
}

// Agent 架构思维导图：独立窗口，从桌宠右键/托盘菜单进入
function openAgentMap() {
  if (!canUsePm()) return openSettings('components');
  if (agentMapWin && !agentMapWin.isDestroyed()) { if (agentMapWin.isMinimized()) agentMapWin.restore(); agentMapWin.show(); agentMapWin.focus(); return; }
  agentMapWin = new BrowserWindow({
    width: 1180, height: 800, minWidth: 780, minHeight: 560, skipTaskbar: false, minimizable: true, title: 'Spectretta · Agent 架构', icon: path.join(ASSETS, 'app.ico'), autoHideMenuBar: true, backgroundColor: '#f2f5fa',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false, spellcheck: false },
  });
  agentMapWin.setMenu(null);
  agentMapWin.loadFile(path.join(ROOT, 'src', 'renderer', 'agentmap.html'));
  agentMapWin.on('closed', () => { agentMapWin = null; });
  agentMapWin.webContents.on('before-input-event', (e, input) => { if (input.key === 'F12' && input.type === 'keyDown') agentMapWin.webContents.toggleDevTools(); });
}

function openModuleTree() {
  if (!canUsePm()) return openSettings('components');
  if (moduleTreeWin && !moduleTreeWin.isDestroyed()) { if (moduleTreeWin.isMinimized()) moduleTreeWin.restore(); moduleTreeWin.show(); moduleTreeWin.focus(); return; }
  moduleTreeWin = new BrowserWindow({
    width: 760, height: 640, minWidth: 480, minHeight: 360, skipTaskbar: true, title: 'Spectretta · 模块进度', icon: path.join(ASSETS, 'app.ico'), autoHideMenuBar: true, backgroundColor: '#f2f5fa',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false, spellcheck: false },
  });
  moduleTreeWin.setMenu(null);
  moduleTreeWin.loadFile(path.join(ROOT, 'src', 'renderer', 'moduletree.html'));
  moduleTreeWin.on('closed', () => { moduleTreeWin = null; });
}

// ---------- 角色值守条（桌宠旁的一排宿主头像 + 每个角色自己的小气泡） ----------
// 数据来自只读的 team-radar；事件台账写 userData/team-radar-events.json。
// 窗口无边框、透明、置顶、不占任务栏、不抢焦点；空白区由渲染端回报后放行点击。
const CHARRAIL_POLL_MS = 30000;
let charRailTimer = null, charRailBusy = false, charRailReadyData = false;
let charRailPrev = null, charRailBubbles = [], charRailModel = null;
let charRailSize = { width: 220, height: 96 }, charRailPosAt = 0, charRailSide = '';
let charRailRoot = '', charRailRootAt = 0, charRailLastError = '', charRailPrevRoot = '';
let charRailLoadDone = false, charRailNoProject = false, charRailLastResizeLog = '';
let charRailRadar = null, charRailPrevConfirmTotal = null, charRailRelevant = 0, charRailCloseTimer = null;
let charRailSummoned = false, charRailPinned = false, charRailHideTimer = null, charRailLeaveTimer = null;
// 隐藏（summon 未召唤）时不必每 30 秒都跑雷达：距上次成功刷新 <90 秒直接跳过这一 tick。
let charRailLastOkAt = 0, charRailRefreshPending = false;
let charRailRecoveryTimer = null, charRailCrashes = [];
// T-073：ziagent 小气泡/悬停卡与桌宠主气泡互斥。卡片打开时先把值守条事件气泡收进 deferred，
// 卡片收起后再按新鲜 TTL 补显；主气泡那边由 charrail-overlay 通知让位/恢复。
let charRailOverlay = bubbleYield.overlayState(null);
let charRailDeferredBubbles = [];
let charRailDeferredTimer = null;
let petBubbleState = { open: false, mode: '' };
let petYieldFallbackTimer = null, petYieldHardTimer = null;
// 悬停/点击值守条宿主时的主宠立绘预览。只影响送进桌宠渲染层的显示角色，
// 不写 foreground/recent/currentCharacter，前台识别和 260ms 悬停缓冲保持原样。
let charRailPreview = null;
const CHARRAIL_SUMMON_MS = 9000;
let userInteractAt = 0;

// ---------- 提醒门槛（quiet / toast / bubble） ----------
// 只有相关宿主最近 15 分钟有活动，或用户正在和桌宠/面板/值守条交互时才弹气泡；
// 后台变化只更新状态环与托盘 tooltip。冷却状态存 state.data.alertPolicy。
function markUserInteract() { userInteractAt = Date.now(); }
function userInteracting(now = Date.now()) {
  if (now - userInteractAt < 60000) return true;
  return !!(panelWin && !panelWin.isDestroyed() && panelWin.isVisible());
}
function alertPolicyState() {
  if (!state.data.alertPolicy) state.data.alertPolicy = alertPolicy.emptyPolicy();
  return alertPolicy.normalizePolicy(state.data.alertPolicy);
}
function saveAlertPolicy(policy) {
  state.data.alertPolicy = policy;
  state.saveSoon();
}
function anyHostActive(now = Date.now()) {
  if (alertPolicy.hostActiveFromItems(charrail.radarItems(charRailRadar), '', now)) return true;
  return !!(lastActivity.active && lastActivity.at && now - lastActivity.at < alertPolicy.HOST_ACTIVE_MS);
}
function hostActiveOf(host, now = Date.now()) {
  if (!host) return anyHostActive(now);
  if (lastActivity.active && alertPolicy.hostForTool(lastActivity.active) === host
    && lastActivity.at && now - lastActivity.at < alertPolicy.HOST_ACTIVE_MS) return true;
  return alertPolicy.hostActiveFromItems(charrail.radarItems(charRailRadar), host, now);
}
// 当前活动的工具 → 团队宿主；用于过滤时不把「正在用的 ZCode」当闲置源藏掉。
function currentHostName() {
  const focused = alertPolicy.hostForTool(foreground && foreground.tool);
  if (focused) return focused;
  return runningRailHosts.length === 1 ? runningRailHosts[0] : '';
}
// 召唤花名册：所有已知模型角色（relay/Claude 被禁用时不出现），没额度也留一个灰点。
function rosterCharacters() {
  const ids = enabledProviderIdentity();
  const claudeEnabled = ids.has('relay') || ids.has('claude-oauth') || ids.has('claude');
  return availableCharacters()
    .filter((character) => character.id !== 'claude' || claudeEnabled)
    .map((character) => ({ character: character.id, label: character.name || character.id }));
}

const HOST_TOOL = Object.freeze({
  codex: 'codex', cursor: 'cursor', zcode: 'zcode', dsh: 'deepseek', deepseek: 'deepseek',
  claude: 'claude', gemini: 'gemini', antigravity: 'antigravity', kimi: 'kimi', qwen: 'qwen', grok: 'cursor',
  mimo: 'mimo', hy: 'hy', minimax: 'minimax', seed: 'seed',
});
function toolForHost(host, character) {
  return HOST_TOOL[host] || HOST_TOOL[character] || character || host || '';
}
function sendCharRailActive(character) {
  if (!character || !charRailWin || charRailWin.isDestroyed()) return;
  charRailWin.webContents.send('charrail:active', character);
}
function normalizePreview(target) {
  const source = target && typeof target === 'object' ? target : null;
  if (!source) return null;
  const text = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  const host = text(source.host, 40);
  const character = text(source.character, 40);
  if (!character || !/^[a-z0-9_-]+$/i.test(character)) return null;
  return { host, character, label: text(source.label, 40) };
}
function clearCharRailPreview() {
  if (!charRailPreview) return;
  charRailPreview = null;
  sendPet('char-preview', null);
}
function setCharRailPreview(target) {
  const next = normalizePreview(target);
  if (!next) { clearCharRailPreview(); return; }
  if (charRailPreview && charRailPreview.host === next.host && charRailPreview.character === next.character) return;
  charRailPreview = next;
  sendPet('char-preview', next);
}
// 点头像切工具：激活已有窗口；CLI 没窗口就打开项目面板详情。
async function focusHostTool(host, character) {
  const tool = toolForHost(host, character);
  if (!tool) { openProjectPanel(); return { ok: false, reason: 'no-tool' }; }
  let match = null;
  try {
    match = winsnap.titledWindows().filter((win) => !win.iconic && win.hwnd).find((win) => {
      const route = displayRouteForWindow(win, foreground);
      const ch = activity.characterForWindow(win, agents());
      return route === tool || ch === tool || (!!character && ch === character);
    }) || null;
  } catch (_) { match = null; }
  if (match) {
    const activated = await winsnap.activateWindow(match.hwnd);
    if (activated) {
      // 「cursor」只是未知角色的占位符，不是模型娘；不能把它当角色塞给桌宠。
      const nextCharacter = character && character !== 'cursor' ? character : mascotOf(tool);
      recent = { character: nextCharacter, tool, at: Date.now(), reason: 'focus' };
      sendCharRailActive(nextCharacter);
      pushData();
      return { ok: true, tool, hwnd: match.hwnd };
    }
  }
  // CLI 没有可激活窗口：打开面板详情，让用户看到这个宿主的工单。
  openProjectPanel();
  return { ok: false, tool, reason: match ? 'activate-failed' : 'no-window' };
}
// ZCode / Cursor / DSH / Claude Code / Codex 各自可能切模型：PM 的 host.model 只是配置默认。
// 这里用本机会话记录补「真实观察模型」，与 Harness 身份、额度源分开；读不到就显式未知。
async function applyActualHostModel(radar, projectRoot) {
  if (!radar || !Array.isArray(radar.hosts)) return radar;
  try {
    const observations = [];
    for (const harness of ['dsh', 'claude', 'codex']) {
      if (!radar.hosts.some((host) => host && host.host === harness)) continue;
      const observation = harnessModel.read({ harness, projectRoot, home: homeDir() });
      if (observation) observations.push(observation);
    }
    radar.hosts = harnessModel.applyHosts(radar.hosts, observations);
  } catch (_) { /* 只读探测失败：不冒充模型 */ }
  try {
    const mapping = await hostModel.read({ projectRoot });
    if (mapping) radar.hosts = hostModel.applyHosts(radar.hosts, mapping);
  } catch (_) { /* 只读探测失败：不冒充模型，沿用 radar 原值 */ }
  try {
    radar.hosts = cursorModel.applyHostFields(radar.hosts, cursorInfo());
  } catch (_) { /* Cursor 读不到也不能拦住宿主展示 */ }
  return radar;
}
function recentCharRailActivity() {
  const details = { ...lastActivity.details };
  if (lastActivity.active && lastActivity.at) details[lastActivity.active] = lastActivity.at;
  if (foreground.tool && foreground.at) details[foreground.tool] = Math.max(details[foreground.tool] || 0, foreground.at);
  const hosts = {};
  for (const [tool, at] of Object.entries(details)) {
    const host = alertPolicy.hostForTool(tool);
    if (host && Number.isFinite(at)) hosts[host] = Math.max(hosts[host] || 0, at);
  }
  return hosts;
}

function visibleRadarHosts(radar, now = Date.now(), activeHosts = []) {
  if (!radar || !Array.isArray(radar.hosts)) return radar;
  radar.hosts = charrail.filterHosts(radar, { currentHost: currentHostName(), now, activeHosts });
  return radar;
}
function notifyToast(title, body, onClick = () => openSettings('notifications')) {
  if (!Notification.isSupported()) return false;
  try {
    const t = new Notification({ title, body, icon: path.join(ASSETS, 'app.ico'), silent: true });
    t.on('click', onClick);
    t.show();
    return true;
  } catch (e) { log('toast failed', e.message); return false; }
}
function sendQuietNotice(notice) {
  const n = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    ts: Date.now(), kind: notice.kind || 'team', title: notice.title, body: notice.body,
    eventKey: null, link: null, providerId: null, read: true,
  };
  if (petReady) sendPet('notify', n); else pendingNotices.push(n);
}

function charRailModeValue() {
  const mode = config.data.appearance.charRailMode;
  return ['summon', 'always', 'off'].includes(mode) ? mode : 'summon';
}
// 托盘角标：没有数字图标，用 tooltip 表达「N 项等你确认」。
function pruneDisabledNotifications() {
  const ids = enabledProviderIdentity();
  const next = state.data.notifications.filter((n) => !n.providerId || ids.has(n.providerId));
  if (next.length === state.data.notifications.length) return;
  state.data.notifications = next;
  state.saveSoon();
  updateTrayMenu();
}

function charRailEnabled() { return canUsePm() && charRailModeValue() !== 'off'; }
function charRailOwns(e) { return !!(charRailWin && !charRailWin.isDestroyed() && e.sender === charRailWin.webContents); }

// T-073：把值守条的“卡片/事件泡可见”状态转给桌宠。正常路径是渲染层上报后立即让位；
// 兜底路径是桌宠回报主气泡仍开着时再催一次，最后 500ms 仍未收起才硬隐藏。
function sendPetOverlay(force = false) {
  sendPet('charrail-overlay', { ...charRailOverlay, force: !!force });
}
function clearPetYieldFallback() {
  clearTimeout(petYieldFallbackTimer);
  clearTimeout(petYieldHardTimer);
  petYieldFallbackTimer = null;
  petYieldHardTimer = null;
}
function armPetYieldFallback() {
  clearPetYieldFallback();
  if (!charRailOverlay.open) return;
  petYieldFallbackTimer = setTimeout(() => {
    petYieldFallbackTimer = null;
    if (!charRailOverlay.open || !petBubbleState.open) return;
    log('charrail overlay fallback: re-send main bubble yield');
    sendPetOverlay(true);
    petYieldHardTimer = setTimeout(() => {
      petYieldHardTimer = null;
      if (charRailOverlay.open && petBubbleState.open) {
        log('charrail overlay fallback: hide main bubble');
        sendPet('cmd', { name: 'hide' });
      }
    }, 500);
  }, 180);
}
function deferCharRailBubbles(bubbles) {
  const seen = new Set(charRailDeferredBubbles.map((bubble) => bubble && bubble.key));
  for (const bubble of bubbles || []) {
    if (!bubble || typeof bubble !== 'object') continue;
    if (bubble.key && seen.has(bubble.key)) continue;
    if (bubble.key) seen.add(bubble.key);
    charRailDeferredBubbles.push(bubble);
  }
}
function showNextCharRailDeferredBubble(delay = 0) {
  clearTimeout(charRailDeferredTimer);
  charRailDeferredTimer = null;
  if (!charRailDeferredBubbles.length || charRailOverlay.cards) return;
  const show = () => {
    charRailDeferredTimer = null;
    if (!charRailDeferredBubbles.length || charRailOverlay.cards) return;
    if (charrail.activeBubbles(charRailBubbles, Date.now()).length) return;
    charRailBubbles = [];
    const bubble = charRailDeferredBubbles.shift();
    if (!bubble || typeof bubble !== 'object') { showNextCharRailDeferredBubble(); return; }
    // 事件在卡片期间过期也算“没丢”：恢复时重新给一个完整展示窗口。
    charRailBubbles = [{ ...bubble, expiresAt: Date.now() + charrail.BUBBLE_MS }];
    if (charRailModel) {
      charRailModel.bubbles = charRailBubbles;
      sendCharRailData();
    }
    if (!charRailOverlay.event) setCharRailOverlay({ ...charRailOverlay, event: true });
  };
  if (delay > 0) charRailDeferredTimer = setTimeout(show, delay);
  else show();
}
function setCharRailOverlay(input, options = {}) {
  const prev = charRailOverlay;
  let next = bubbleYield.overlayState(input);
  const cardsClosed = prev.cards && !next.cards;
  const eventEnded = prev.event && !next.event && !next.cards;
  // 卡片收起或上一条事件结束时还有排队事件：保持让位态直接接上下一条，避免主气泡闪一下。
  const chain = (cardsClosed || eventEnded) && !next.event && charRailDeferredBubbles.length > 0;
  if (chain) next = bubbleYield.overlayState({ ...next, event: true });
  if (bubbleYield.sameOverlay(prev, next)) {
    if (chain && eventEnded) showNextCharRailDeferredBubble(300);
    if (next.open && options.force) sendPetOverlay(true);
    return;
  }
  charRailOverlay = next;
  sendPetOverlay(!!options.force);
  if (next.cards && !prev.cards) {
    // 悬停卡/工单卡优先：正在显示的事件气泡先收起来，卡片收起后按顺序补显。
    if (charRailBubbles.length) {
      deferCharRailBubbles(charRailBubbles);
      charRailBubbles = [];
      if (charRailModel) {
        charRailModel.bubbles = [];
        sendCharRailData();
      }
    }
  } else if (cardsClosed) {
    if (chain) showNextCharRailDeferredBubble();
  } else if (eventEnded) {
    showNextCharRailDeferredBubble(300);
  }
  if (next.open) armPetYieldFallback();
  else clearPetYieldFallback();
}
function resetCharRailOverlay() {
  clearTimeout(charRailDeferredTimer);
  charRailDeferredTimer = null;
  charRailDeferredBubbles = [];
  setCharRailOverlay(null);
  clearPetYieldFallback();
}

// 和快捷面板同一套「当前项目」判定；没有可用项目时用最近一次成功根兜底。
// T-060：缓存从 180 秒缩到 20 秒；悬停展开时 force 重算，切项目后不必等旧缓存过期。
// T-148：找不到项目不再直接隐藏：24h 内成功识别过的项目根兜底；真没有时日志写清哪个工具/候选被跳过。
const CHARRAIL_PROJECT_TTL = 20000;
function charRailProjectMissReason(info) {
  const label = (hit) => {
    const who = (hit && (hit.source || hit.kind)) || '未知工具';
    const where = hit && (hit.candidate || hit.project) ? ` ${hit.candidate || hit.project}` : '';
    return who + where;
  };
  const tried = (info && Array.isArray(info.tried) ? info.tried : []).join('/') || '无';
  if (info && info.reason === 'no-team') {
    const list = (Array.isArray(info.skippedAll) && info.skippedAll.length ? info.skippedAll : [info.skipped]).filter(Boolean).map(label);
    return `没有找到带 .team 的项目（no-team：跳过 ${list.join('、') || '无候选'}；尝试来源 ${tried}）`;
  }
  if (info && info.reason === 'stale') {
    return `没有找到带 .team 的项目（stale：最近输入已超 24h，${label(info.stale)}；尝试来源 ${tried}）`;
  }
  return `没有找到带 .team 的项目（${(info && info.reason) || 'none'}；尝试来源 ${tried}）`;
}
function charRailProject(force = false, allowFallback = true) {
  if (!canUsePm()) return '';
  const now = Date.now();
  if (!force && charRailRoot && now - charRailRootAt < CHARRAIL_PROJECT_TTL) return charRailRoot;
  charRailRootAt = now;
  let root = '', current = null;
  try {
    current = currentProjectWorkspace();
    root = current && typeof current.project === 'string' ? current.project : '';
  } catch { root = ''; current = null; }
  let detail = '';
  if (!root) {
    detail = charRailProjectMissReason(current);
    // 兜底：最近一次成功识别且 24h 内的项目根还能用就继续显示，不整条消失。
    let fallback = null;
    try {
      const record = typeof state !== 'undefined' && state.data ? state.data.projectFallback : null;
      if (record && typeof projectTarget !== 'undefined' && projectTarget.fallbackProject) fallback = projectTarget.fallbackProject(record, { now });
    } catch (_) { fallback = null; }
    if (fallback && allowFallback) {
      log('charrail project fallback:', fallback.root, '原因：' + detail);
      root = fallback.root;
      detail = '';
    }
  } else if (typeof state !== 'undefined' && state.data) {
    // 记下最近一次真实识别到的项目根，供以后 24h 内兜底；同项目 5 分钟内不重复写盘。
    try {
      const record = state.data.projectFallback;
      if (!record || record.root !== root || now - (Number(record.at) || 0) > 5 * 60000) {
        state.data.projectFallback = { root, at: now };
        state.saveSoon();
      }
    } catch (_) { /* 状态写不进去不影响本次识别 */ }
  }
  charRailProject.detail = detail;
  if (root !== charRailRoot) log('project ->', root || '(none)');
  charRailRoot = root;
  return charRailRoot;
}

function createCharRailWindow() {
  if (charRailWin && !charRailWin.isDestroyed()) return charRailWin;
  if (!petWin || petWin.isDestroyed()) return null;
  // 贴着角色可见框（petRect）放外侧 gap 2px、脚底对齐（向上 2px）；窗口层级比桌宠高，透明边距不会挡住点击。
  const pet = petRect();
  const place = geometry.charRailPlace(pet, areaFor(displayFor(pet)), charRailSize, 2);
  charRailWin = new BrowserWindow({
    width: place.width, height: place.height, x: place.x, y: place.y,
    transparent: true, frame: false, resizable: false, skipTaskbar: true, hasShadow: false,
    alwaysOnTop: true, show: false, focusable: false, backgroundColor: '#00000000',
    title: 'Spectretta · 角色值守条',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false, spellcheck: false },
  });
  charRailLoadDone = false;
  charRailNoProject = false;
  charRailWin.setMenu(null);
  // 比桌宠窗口（screen-saver 0 级）更高，并在显示时 moveTop，避免透明边距区域压住桌宠点击。
  charRailWin.setAlwaysOnTop(true, 'screen-saver', 2);
  charRailWin.setIgnoreMouseEvents(true, { forward: true });
  charRailWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false });
  charRailWin.webContents.on('console-message', (ev) => {
    const { level, message, lineNumber, sourceId } = ev;
    if ((level !== 'info' && level !== 'debug') || process.env.AIPET_DEBUG) log('[charrail]', message, sourceId ? `(${path.basename(String(sourceId))}:${lineNumber})` : '');
  });
  const win = charRailWin;
  function recover(reason) {
    if (win !== charRailWin || win.isDestroyed()) return;
    log('charrail recovery', reason);
    clearCharRailPreview();
    resetCharRailOverlay();
    clearCharRailConversation();
    charRailPinned = false;
    win.destroy();
    const now = Date.now();
    charRailCrashes = charRailCrashes.filter(at => now - at < 60000);
    charRailCrashes.push(now);
    if (quitting || !charRailEnabled() || charRailCrashes.length > 3) return;
    clearTimeout(charRailRecoveryTimer);
    charRailRecoveryTimer = setTimeout(() => {
      charRailRecoveryTimer = null;
      if (!quitting && charRailEnabled()) { createCharRailWindow(); refreshCharRail({ force: true }); }
    }, charRailCrashes.length * 500);
  }
  win.webContents.on('render-process-gone', (_event, details) => recover(details.reason));
  win.webContents.on('did-fail-load', (_event, code, description, _url, mainFrame) => {
    if (mainFrame !== false && code !== -3) recover(description);
  });
  charRailWin.webContents.on('did-finish-load', () => {
    charRailLoadDone = true;
    if (charRailModel) sendCharRailData();
    log('charrail load done');
    // 先按初始尺寸显示，不等 resize：隐藏窗口里渲染端的旧实现可能永远量不到尺寸。
    applyCharRailVisibility('load');
  });
  charRailWin.loadFile(path.join(ROOT, 'src', 'renderer', 'charrail.html')).catch(error => recover(error.message));
  charRailWin.on('closed', () => { charRailWin = null; charRailLoadDone = false; resetCharRailOverlay(); clearCharRailPreview(); });
  return charRailWin;
}

function updateCharRailPosition(force = false) {
  if (!charRailWin || charRailWin.isDestroyed() || !petWin || petWin.isDestroyed()) return;
  const now = Date.now();
  if (!force && now - charRailPosAt < 16) return;
  charRailPosAt = now;
  const pet = petRect();
  const place = geometry.charRailPlace(pet, areaFor(displayFor(pet)), charRailSize, 2);
  const sideChanged = charRailSide !== place.side;
  charRailSide = place.side;
  const b = charRailWin.getBounds();
  if (b.x !== place.x || b.y !== place.y || b.width !== place.width || b.height !== place.height) {
    charRailWin.setBounds(place);
  }
  if (sideChanged) sendCharRailData();
}

function sendCharRailData() {
  if (!charRailWin || charRailWin.isDestroyed() || !charRailModel) return;
  charRailWin.webContents.send('charrail:data', { ...charRailModel, side: charRailSide });
}

function clearCharRailConversation() {
  charRailBubbles = [];
  if (charRailModel) charRailModel.bubbles = [];
}

// 桌宠隐藏 / 全屏让位 / 设置关闭时一并隐藏；没有项目时保持隐藏。
// always 模式常显；summon 模式只有召唤后才显示（数据未到时先不露空窗）。
function charRailShowable() {
  const mode = charRailModeValue();
  const petVisible = !!petWin && !petWin.isDestroyed() && petWin.isVisible();
  const ready = charRailLoadDone && charRailReadyData && charRailRelevant > 0;
  return charRailEnabled() && petVisible && (mode === 'always' || charRailSummoned) && ready;
}

function applyCharRailVisibility(reason = '') {
  if (!charRailWin || charRailWin.isDestroyed()) return;
  if (charRailShowable()) {
    if (charRailCloseTimer) {
      clearTimeout(charRailCloseTimer);
      charRailCloseTimer = null;
      charRailWin.webContents.send('charrail:shown', reason || 'visible');
    }
    updateCharRailPosition(true);
    if (!charRailWin.isVisible()) {
      charRailWin.showInactive();
      charRailWin.moveTop();
      charRailWin.webContents.send('charrail:shown', reason || 'visible');
      log('charrail shown:', reason || 'visible');
    }
  } else if (charRailWin.isVisible() && !charRailCloseTimer) {
    clearCharRailPreview();
    clearCharRailConversation();
    // 收起先让渲染端播 140ms 反向动画，再真正隐藏窗口。
    charRailWin.webContents.send('charrail:closing', reason || 'not showable');
    charRailCloseTimer = setTimeout(() => {
      charRailCloseTimer = null;
      if (charRailWin && !charRailWin.isDestroyed() && !charRailShowable()) {
        // 窗口已经不可见：主气泡立即恢复，悬停卡状态和排队事件一并作废。
        resetCharRailOverlay();
        charRailWin.hide();
        log('charrail hidden:', reason || 'not showable');
      }
    }, 140);
  }
}

function clearCharRailTimers() {
  clearTimeout(charRailHideTimer);
  clearTimeout(charRailLeaveTimer);
  charRailHideTimer = null;
  charRailLeaveTimer = null;
}

function armCharRailHideTimer(ms = CHARRAIL_SUMMON_MS) {
  clearTimeout(charRailHideTimer);
  charRailHideTimer = null;
  if (!charRailEnabled() || charRailModeValue() !== 'summon' || charRailPinned) return;
  charRailHideTimer = setTimeout(() => dismissCharRail('summon-timeout'), ms);
}

// 鼠标移到/点一下桌宠：在脚边展开头像串；8–10 秒无交互或鼠标移开自动收起。
function summonCharRail(reason = 'pet') {
  if (!charRailEnabled() || charRailModeValue() !== 'summon') return;
  const opening = !charRailSummoned;
  charRailSummoned = true;
  if (opening) markUserInteract();
  // 展开瞬间强制重算项目根（T-060）：悬停看到的值守条必须是当前项目；
  // 悬停续命的 summon 不重复扫会话，仍走 20 秒缓存。
  if (opening) charRailProject(true);
  clearCharRailTimers();
  if (!charRailWin || charRailWin.isDestroyed()) syncCharRail();
  applyCharRailVisibility('summon:' + reason);
  // 重新展开时实时数据超过 30 秒就强制刷新，避免隐藏期 90 秒节流让首次悬停看到旧模型/额度源。
  if (opening || !charRailModel || !charRailLastOkAt || Date.now() - charRailLastOkAt > 30000) {
    refreshCharRail({ force: true });
  }
  armCharRailHideTimer();
}

function leaveCharRail(reason = 'leave') {
  if (!charRailEnabled() || charRailModeValue() !== 'summon' || charRailPinned) return;
  clearTimeout(charRailLeaveTimer);
  charRailLeaveTimer = setTimeout(() => { if (!charRailPinned) dismissCharRail(reason); }, 600);
}

function dismissCharRail(reason = 'dismiss') {
  if (charRailModeValue() !== 'summon') return;
  charRailSummoned = false;
  charRailPinned = false;
  resetCharRailOverlay();
  clearCharRailPreview();
  clearCharRailConversation();
  clearCharRailTimers();
  applyCharRailVisibility(reason);
}

function pinCharRail() {
  charRailPinned = true;
  clearCharRailTimers();
  charRailSummoned = true;
}

function unpinCharRail() {
  charRailPinned = false;
  if (charRailModeValue() === 'summon') armCharRailHideTimer();
}

function stopCharRailPolling() { clearInterval(charRailTimer); charRailTimer = null; }

function syncCharRail() {
  if (!charRailEnabled()) {
    stopCharRailPolling();
    clearTimeout(charRailRecoveryTimer); charRailRecoveryTimer = null; charRailCrashes = [];
    clearCharRailTimers();
    resetCharRailOverlay();
    clearCharRailPreview();
    charRailSummoned = false; charRailPinned = false;
    if (charRailWin && !charRailWin.isDestroyed()) charRailWin.destroy();
    charRailWin = null; charRailReadyData = false; charRailPrev = null; charRailPrevRoot = ''; charRailBubbles = []; charRailModel = null;
    charRailLoadDone = false; charRailNoProject = false; charRailRadar = null; charRailPrevConfirmTotal = null;
    charRailRelevant = 0;
    if (charRailCloseTimer) { clearTimeout(charRailCloseTimer); charRailCloseTimer = null; }
    applyTeamPulse(null);
    return;
  }
  if (!petWin || petWin.isDestroyed()) return;
  createCharRailWindow();
  if (!charRailTimer) charRailTimer = setInterval(() => { refreshCharRail(); }, CHARRAIL_POLL_MS);
  if (charRailModeValue() === 'always') {
    charRailSummoned = true;
    applyCharRailVisibility('always');
  } else {
    charRailSummoned = false;
    charRailPinned = false;
    clearCharRailTimers();
    applyCharRailVisibility('summon-idle');
  }
  refreshCharRail({ force: true });
}

function charRailRates(radar) {
  const providers = enabledProviders();
  if (!providers.length) return {};
  const rates = usageRate.rates(providers, config.data.refresh.intervalSec);
  const byHost = {};
  for (const host of (radar && Array.isArray(radar.hosts) ? radar.hosts : [])) {
    if (host && host.provider && rates[host.provider]) byHost[host.host] = rates[host.provider];
  }
  return byHost;
}

function hideCharRail(reason = '') {
  resetCharRailOverlay();
  clearCharRailPreview();
  clearCharRailConversation();
  charRailPrev = null;
  charRailPrevRoot = '';
  charRailReadyData = false;
  charRailNoProject = true;
  charRailModel = null;
  charRailRadar = null;
  charRailPrevConfirmTotal = null;
  charRailRelevant = 0;
  applyTeamPulse(null);
  if (charRailWin && !charRailWin.isDestroyed()) {
    if (charRailWin.isVisible()) {
      charRailWin.hide();
      log('charrail hidden:', reason || 'hidden');
    } else if (reason && reason !== charRailLastError) {
      log('charrail hidden:', reason);
    }
    charRailWin.webContents.send('charrail:data', null);
  }
  if (reason) charRailLastError = reason;
}

/**
 * 当前宿主的实时归源。PM radar 的 provider 只是配置默认；桌宠/面板看的是
 * focusedQuotaRoute 的 matched 源（例如 ZCode 实际用 Kimi K3 时是 Kimi API）。
 * 不改变其它宿主，也不写回 radar。
 */
function charRailLiveInfo(host, projectRoot) {
  if (!host) return null;
  const registry = harnessKind.harnessKind(host);
  const live = { host, harnessLabel: registry.label };
  if (foreground && foreground.tool === host) {
    // ZCode 的实时模型只认本机 DB（hostModel.latest 自带 30 秒缓存）；别的宿主不能拿 ZCode 的记录冒充。
    let actual = null;
    if (host === 'zcode') { try { actual = hostModel.latest({ projectRoot: projectRoot || quotaProjectRoot() }); } catch (_) { actual = null; } }
    if (actual) {
      live.modelId = actual.modelId || '';
      live.modelLabel = actual.label || foreground.label || '';
    } else if (foreground.label) live.modelLabel = foreground.label;
  }
  const route = projectRoot ? detectQuotaRoutes(config.data, { home: homeDir(), projectRoot })[host] : quotaRoutes[host];
  live.quotaMode = route?.mode;
  const provider = route && route.mode === 'matched' ? providerById(route.id) : null;
  if (!provider || provider.enabled === false) return live;
  const family = (providers.TYPE_META[provider.type] || {}).family || null;
  const badge = harnessKind.sourceBadge(family);
  live.providerId = provider.id;
  live.providerType = provider.type;
  live.sourceLabel = provider.name || provider.label || provider.id;
  live.sourceKind = badge ? badge.kind : null;
  live.snapshot = state.data.snapshots[provider.id] || null;
  live.lowBalance = Number(provider.lowBalance);
  live.warnPercent = Number(provider.warnPercent);
  return live;
}

/**
 * 轮询一次：读雷达 → diff 事件 → 预算气泡 → 写台账 → 渲染。
 * 雷达本身有 60 秒事实缓存，轮询 30 秒不会重复跑 git/team CLI。
 */
async function refreshCharRail(options = {}) {
  if (!charRailEnabled()) return;
  if (!charRailWin || charRailWin.isDestroyed()) return;
  if (charRailBusy) { charRailRefreshPending ||= !!options.force; return; }
  const sourceWindow = charRailWin;
  // 值守条隐藏且 90 秒内刚刷新成功：这次 30 秒 tick 直接跳过；展开/常显仍按 30 秒刷新。
  if (!options.force && charRailModeValue() !== 'always' && !charRailSummoned
    && charRailLastOkAt && Date.now() - charRailLastOkAt < 90000) return;
  const root = charRailProject(!!options.force, !runningRailHosts.length);
  if (!root && !runningRailHosts.length) { hideCharRail(charRailProject.detail || '没有找到带 .team 的项目'); return; }
  if (charRailPrevRoot && charRailPrevRoot !== root) clearCharRailPreview();
  if (!options.force && charRailModel) {
    const generated = Date.parse(charRailModel.generatedAt || '');
    if (Number.isFinite(generated) && Date.now() - generated < 6000) return;
  }
  charRailBusy = true;
  try {
    const radar = root ? await teamRadar.readRadar({ projectRoot: root, userDataDir: userData, claudeDirs: transcriptDirs('claude') }) : { hosts: [], lanes: [], live: [], project: null };
    const now = Date.now();
    // ZCode 的 zhipu 默认映射先按 DB 实际模型改掉，再挡掉已禁用 provider 与不活跃耗尽源。
    if (root) await applyActualHostModel(radar, root);
    if (!charRailEnabled() || sourceWindow !== charRailWin) return;
    filterDisabledHosts(radar);
    const activityByHost = recentCharRailActivity();
    visibleRadarHosts(radar, now, Object.keys(activityByHost).filter((host) =>
      activityByHost[host] <= now && now - activityByHost[host] <= alertPolicy.HOST_ACTIVE_MS));
    // 托盘角标和值守条共用这一次雷达结果；不再单独起第二个定时器。
    applyTeamPulse(radar);
    const ledger = await charrail.readEventLedger(userData);
    if (!charRailEnabled() || sourceWindow !== charRailWin) return;
    const sameProject = charRailPrevRoot === root;
    const events = charrail.collectEvents({ prev: sameProject ? charRailPrev : null, next: radar });
    charRailRadar = radar;
    const mode = alertPolicy.normalizeMode(config.data.notify.alertMode);
    const quietNow = notifyEngine.inQuietHours(config.data.notify.quietHours);
    const interacting = userInteracting(now);
    const currentHost = currentHostName();
    const railMode = charRailModeValue();
    const lockRoot = lockedProjectRoot();
    // Codex GPT 子 Agent：有执行证据才挂芯片；按当前项目 cwd 过滤，不串其它宿主。
    let sessionTickets = [];
    try {
      if (root) {
        sessionTickets = codexSessions.ticketItems({
          home: codexHome(), projectRoot: root, now,
        });
      }
    } catch (error) {
      log('codex sessions', error.message);
      sessionTickets = [];
    }
    const model = charrail.buildRail({
      radar, rates: charRailRates(radar), now, currentHost, activityByHost, runningHosts: runningRailHosts,
      sessionTickets,
      knownCharacters: rosterCharacters(),
      // 悬停卡需要区分「已锁定」与「跟随最近输入」，不能只显示项目名。
      projectMode: lockRoot ? 'locked' : 'auto',
      projectLocked: !!lockRoot,
      sourceLabels: Object.fromEntries(enabledProviders().map((provider) => [provider.id, provider.name || provider.label || provider.id])),
      // providerId → TYPE_META.family；buildRail 把它写成 quotaSourceKind（官方/API/中转）。
      sourceKinds: Object.fromEntries(enabledProviders().map((provider) => [provider.id,
        (providers.TYPE_META[provider.type] || {}).family || null])),
      // 当前宿主用实时 matched 源和快照，覆盖 PM radar 的配置默认；其它宿主不受影响。
      live: charRailLiveInfo(currentHost, root),
    });
    // 角色立绘路径由主进程统一给出（含 asar 包内路径与用户自定义图），渲染层不再维护易漏的白名单。
    model.characterImages = characterImages();
    const visibleHosts = new Set();
    if (petWin && !petWin.isDestroyed() && petWin.isVisible() && (railMode === 'always' || charRailSummoned)) {
      const shown = railMode === 'summon' ? model.relevant : model.collapsed;
      for (const { host } of shown) visibleHosts.add(host);
    }
    let policy = alertPolicyState();
    const planned = charrail.planBubbles({
      events,
      active: sameProject ? charRailBubbles : [],
      project: root,
      projectName: model.project && model.project.name,
      visibleHosts,
      currentHost,
      now,
      quiet: quietNow,
      toast: mode === 'toast',
      ledger,
      deliver: (event) => {
        if (event.type === 'quota') {
          const source = providerById(event.providerId);
          if (!source?.enabled) return null;
          event.providerLabel = source.name;
        }
        const verdict = alertPolicy.gate({
          mode, host: event.host, hostActive: hostActiveOf(event.host, now),
          interacting, quiet: quietNow, now, policy,
        });
        policy = verdict.policy;
        return verdict.allow ? verdict.channel : null;
      },
    });
    saveAlertPolicy(policy);
    if (planned.toast) {
      const event = planned.toast;
      const onClick = event.type === 'submitted'
        ? () => openAcceptancePanel({ root, id: event.id, source: event.source }) : undefined;
      notifyToast(`Spectretta · ${event.hostLabel || event.host}`, charrail.bubbleText(event), onClick);
    }
    // T-073：悬停卡/工单卡打开期间不抢事件气泡，先排队，卡片收起后补显。
    if (charRailOverlay.cards) {
      if (planned.added.length) deferCharRailBubbles(planned.active);
      charRailBubbles = [];
    } else {
      charRailBubbles = planned.active;
    }
    model.bubbles = charRailBubbles;
    model.mode = railMode;
    model.currentCharacter = currentCharacter || resolveCharacter();
    charRailRelevant = Array.isArray(model.relevant) ? model.relevant.length : 0;
    charRailPrev = radar;
    charRailPrevRoot = root;
    charRailRoot = root;
    charRailModel = model;
    charRailReadyData = model.entries.length > 0;
    if (!charRailReadyData) { clearCharRailPreview(); resetCharRailOverlay(); charRailPinned = false; }
    charRailLastOkAt = Date.now();
    charRailNoProject = !charRailReadyData;
    // 「N 项等你确认」每天最多一次；首次快照只记基线，避免启动就弹。
    const prevConfirm = sameProject ? charRailPrevConfirmTotal : null;
    charRailPrevConfirmTotal = model.totals.confirm;
    if (prevConfirm !== null && model.totals.confirm > prevConfirm && !planned.added.length && !planned.toast) {
      const digest = alertPolicy.gate({
        mode, host: '', hostActive: anyHostActive(now), interacting, digest: true, quiet: quietNow, now, policy: alertPolicyState(),
      });
      saveAlertPolicy(digest.policy);
      if (digest.allow) {
        const title = `${model.totals.confirm} 项等你确认`;
        const first = charrail.radarItems(radar).find((ticket) => ticket.lane === 'confirm');
        const more = model.totals.confirm > 1 ? ` 等 ${model.totals.confirm} 项` : '';
        const body = first
          ? `${first.id} ${first.title}${more}；打开项目进度，在「等你确认」点通过或标有问题`
          : '打开项目进度，在「等你确认」点通过或标有问题';
        if (digest.channel === 'toast') notifyToast('Spectretta · 等你确认', body);
        else if (digest.channel === 'bubble') sendQuietNotice({ kind: 'confirm-digest', title, body });
      }
    }
    if (!charRailWin || charRailWin.isDestroyed()) return;
    sendCharRailData();
    // 数据到达也能显示（不等 resize）；随后渲染端按真实内容报尺寸再长开。
    applyCharRailVisibility('data');
    if (charRailReadyData) charRailLastError = '';
    await charrail.writeEventLedger(userData, planned.ledger);
  } catch (error) {
    const message = error && error.message ? error.message : '读取失败';
    if (message !== charRailLastError) log('charrail refresh failed', message);
    charRailLastError = message;
    hideCharRail();
  } finally {
    charRailBusy = false;
    if (charRailRefreshPending) { charRailRefreshPending = false; refreshCharRail({ force: true }); }
  }
}

// ---------- 吸附 ----------
function physToDip(r) {
  const a = screen.screenToDipPoint({ x: r.left, y: r.top });
  const b = screen.screenToDipPoint({ x: r.right, y: r.bottom });
  return { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y, right: b.x, bottom: b.y };
}
function ownHwnd() {
  try { const buf = petWin.getNativeWindowHandle(); return String(buf.length >= 8 ? buf.readBigUInt64LE(0) : buf.readUInt32LE(0)); } catch (_) { return null; }
}
function otherWindows() {
  if (!config.data.appearance.snapWindows || !winsnap.available()) return [];
  const ex = [ownHwnd()];
  if (settingsWin && !settingsWin.isDestroyed() && !process.env.AIPET_DEBUG_SNAP) { try { const b = settingsWin.getNativeWindowHandle(); ex.push(String(b.length >= 8 ? b.readBigUInt64LE(0) : b.readUInt32LE(0))); } catch (_) { /* */ } }
  const list = winsnap.listWindows(ex.filter(Boolean));
  const displays = screen.getAllDisplays();
  return list.map((w) => ({ ...w, d: physToDip(w.rect) })).filter((w) => {
    // 忽略几乎铺满显示器的窗口（最大化/全屏），它们的边就是屏幕边
    return !displays.some((dsp) => { const b = dsp.bounds; return Math.abs(w.d.x - b.x) < 20 && Math.abs(w.d.y - b.y) < 20 && Math.abs(w.d.right - (b.x + b.width)) < 20 && Math.abs(w.d.bottom - (b.y + b.height)) < 20; });
  });
}

function computeSnap() {
  const b = petWin.getBounds();
  const pet = { x: b.x + petBox.x, y: b.y + petBox.y, w: petBox.w, h: petBox.h };
  pet.cx = pet.x + pet.w / 2; pet.cy = pet.y + pet.h / 2; pet.right = pet.x + pet.w; pet.bottom = pet.y + pet.h;
  const T = 40;
  let tx = pet.x, ty = pet.y, h = null, v = null, att = null;
  pet.width = pet.w; pet.height = pet.h;
  // 1) 窗口吸附（优先）
  let best = null;
  for (const w of otherWindows()) {
    const d = w.d;
    const hOverlap = pet.cx > d.x - 10 && pet.cx < d.right + 10;
    const vOverlap = pet.cy > d.y - 10 && pet.cy < d.bottom + 10;
    const cands = [];
    if (hOverlap) {
      cands.push({ dist: Math.abs(pet.bottom - d.y), apply: () => { ty = d.y - pet.h; v = 'bottom'; att = { hwnd: w.hwnd, mode: 'top', dx: pet.x - d.x, dy: -pet.h }; } });
      cands.push({ dist: Math.abs(pet.bottom - d.bottom), apply: () => { ty = d.bottom - pet.h; v = 'bottom'; att = { hwnd: w.hwnd, mode: 'bottom', dx: pet.x - d.x, dy: d.h - pet.h }; } });
    }
    if (vOverlap) {
      cands.push({ dist: Math.abs(pet.x - d.right), apply: () => { tx = d.right; h = 'left'; att = { hwnd: w.hwnd, mode: 'right', dx: d.w, dy: pet.y - d.y }; } });
      cands.push({ dist: Math.abs(pet.right - d.x), apply: () => { tx = d.x - pet.w; h = 'right'; att = { hwnd: w.hwnd, mode: 'left', dx: -pet.w, dy: pet.y - d.y }; } });
    }
    for (const c of cands) if (c.dist < T && (!best || c.dist < best.dist)) best = c;
  }
  // 屏幕边缘离得更近（或一样近）时优先贴屏幕边，免得被旁边窗口的边抢走差几个像素
  if (best && config.data.appearance.snapScreen) {
    const wa0 = areaFor(displayFor(pet));
    const edges = [pet.x - wa0.x, wa0.x + wa0.width - pet.right, pet.y - wa0.y, wa0.y + wa0.height - pet.bottom].map(Math.abs).filter((d) => d < T);
    if (edges.length && Math.min(...edges) <= best.dist) best = null;
  }
  if (best) {
    best.apply();
    // 贴着窗口顶/底时，若同时接近窗口左右边，也对齐一下
    if (att && (att.mode === 'top' || att.mode === 'bottom')) {
      const w = otherWindows().find((x) => x.hwnd === att.hwnd);
      if (w) {
        if (Math.abs(pet.x - w.d.x) < T) { tx = w.d.x; att.dx = 0; }
        else if (Math.abs(pet.right - w.d.right) < T) { tx = w.d.right - pet.w; att.dx = w.d.w - pet.w; }
      }
    }
  } else if (config.data.appearance.snapScreen) {
    // 2) 屏幕边缘：只在离边 T 以内（含拖出屏幕外）时吸附。按角色中心所在的显示器算，
    //    相邻显示器之间的内边也吸（离得近说明是有意放到交界处）
    const wa = areaFor(displayFor(pet));
    if (pet.x - wa.x < T) { tx = wa.x; h = 'left'; }
    else if (wa.x + wa.width - pet.right < T) { tx = wa.x + wa.width - pet.w; h = 'right'; }
    if (pet.y - wa.y < T) { ty = wa.y; v = 'top'; }
    else if (wa.y + wa.height - pet.bottom < T) { ty = wa.y + wa.height - pet.h; v = 'bottom'; }
  }
  // 3) 钳制到整个虚拟桌面（允许跨屏），但不能落到没有显示器的地方
  const wa = areaFor(displayFor({ x: tx, y: ty, width: pet.w, height: pet.h }));
  const safe = geometry.clampPosition({ x: tx, y: ty, width: pet.w, height: pet.h }, wa);
  tx = safe.x; ty = safe.y;
  if (process.env.AIPET_DEBUG_SCRIPT) log('snap', JSON.stringify({ pet: { x: pet.x, y: pet.y, w: pet.w, h: pet.h }, wa, tx, ty, h, v, att: !!att, disp: screen.getAllDisplays().map((d) => ({ b: d.bounds, wa: d.workArea, sf: d.scaleFactor })) }));
  // 返回角色图片应落到的屏幕位置；换算成窗口位置放在 finishSettle 里做（翻转后 petBox 会变，要等渲染层上报）
  // 没贴左右边时保持原来的朝向，不来回转身
  return { tx, ty, h, v, att, flip: h === 'left' ? true : h === 'right' ? false : flipped };
}

function animateTo(x, y, done, opts = {}) {
  stopAnimation();
  const b = petWin.getBounds();
  const sx = b.x, sy = b.y, t0 = Date.now(), dur = opts.desktopArea ? 360 : 240;
  if (Math.abs(sx - x) < 2 && Math.abs(sy - y) < 2) { movePet(x, y); done && done(); return; }
  if (opts.desktopArea) areaMotion = { x, y };
  animTimer = setInterval(() => {
    const t = Math.min(1, (Date.now() - t0) / dur);
    const e = opts.desktopArea ? t * t * (3 - 2 * t) : 1 - Math.pow(1 - t, 3); // 缓入缓出，不过冲
    movePet(sx + (x - sx) * e, sy + (y - sy) * e);
    if (t >= 1) { stopAnimation(); done && done(); }
  }, 16);
}

function settle() {
  if (!petWin) return;
  const r = computeSnap();
  attach = r.att;
  sendPet('snap', { h: r.h, v: r.v, flip: r.flip, attached: !!r.att, title: r.att ? (otherWindows().find((w) => w.hwnd === r.att.hwnd) || {}).title : null });
  // 以渲染层上报的实际朝向为准（petBox.flipped），避免两边状态错开
  const cur = typeof petBox.flipped === 'boolean' ? petBox.flipped : flipped;
  if (r.flip !== cur) {
    // 渲染层镜像后上报稳定边界（pet:box 里带 flipped），再挪窗口并滑到目标；超时兜底
    flipped = r.flip; pendingSettle = r;
    setTimeout(() => { if (pendingSettle === r) { pendingSettle = null; finishSettle(r); } }, 600);
    return;
  }
  finishSettle(r);
}
function finishSettle(r) {
  if (!petWin) return;
  const x = Math.round(r.tx - petBox.x), y = Math.round(r.ty - petBox.y);
  animateTo(x, y, () => { config.data.layout = { x, y, snapped: { h: r.h, v: r.v }, flipped: r.flip }; config.saveSoon(); });
  startAttachLoop();
}

function startAttachLoop() {
  clearInterval(attachTimer);
  if (!attach) return;
  let lastKey = '';
  attachTimer = setInterval(() => {
    if (!petWin || drag) return;
    const rect = winsnap.windowRect(attach.hwnd);
    if (!rect) {
      attach = null; clearInterval(attachTimer); stopAnimation(); pendingSettle = null;
      // 工具关闭/最小化时保留当前朝向，避免无 flip 的消息把角色翻到窗口另一侧、挤出屏幕。
      flipped = !!petBox.flipped;
      sendPet('snap', { h: null, v: null, flip: flipped, attached: false });
      ensureOnScreen();
      const b = petWin.getBounds();
      config.data.layout = { x: b.x, y: b.y, snapped: { h: null, v: null }, flipped };
      config.saveSoon();
      return;
    }
    const d = physToDip(rect);
    const key = `${d.x},${d.y},${d.w},${d.h}:${JSON.stringify([...desktopAreas])}`;
    if (key === lastKey) return;
    lastKey = key;
    let px, py;
    switch (attach.mode) {
      case 'top': px = d.x + attach.dx; py = d.y - petBox.h; break;
      case 'bottom': px = d.x + attach.dx; py = d.bottom - petBox.h; break;
      case 'right': px = d.right; py = d.y + attach.dy; break;
      default: px = d.x - petBox.w; py = d.y + attach.dy;
    }
    const safe = geometry.clampPosition({ x: px, y: py, width: petBox.w, height: petBox.h }, areaFor(displayFor({ x: px, y: py, width: petBox.w, height: petBox.h })));
    movePet(safe.x - petBox.x, safe.y - petBox.y);
  }, 50);
}

// ---------- 托盘 / 菜单 ----------
// 托盘角标：confirm + blocked 总数。数字没变就不重建菜单，避免每轮轮询都刷一次。
let teamPulseKey = '';
function applyTeamPulse(radar) {
  const pulse = cockpit.trayPulse(radar);
  const key = `${pulse.confirm}:${pulse.blocked}`;
  teamPulse = pulse;
  if (key === teamPulseKey) return pulse;
  teamPulseKey = key;
  updateTrayMenu();
  return pulse;
}

// 后台额度变化只进托盘：菜单「额度提醒」+ tooltip，不再弹桌宠气泡。
function quotaReminderCount() {
  const ids = enabledProviderIdentity();
  return state.data.notifications.filter((n) => !n.read && n.providerId && ids.has(n.providerId) && QUOTA_POPUP_KINDS.has(n.kind)).length;
}

function buildMenuTemplate() {
  const ap = config.data.appearance;
  const unread = state.data.notifications.filter((n) => !n.read).length;
  const quotaUnread = typeof quotaReminderCount === 'function' ? quotaReminderCount() : 0;
  // 角色子菜单跟随工具真实存在性（判定口径与 launchTargets 的 menuAvailable 一致）：
  // 没装/没接入的内置角色不再出现，用户自加的动态角色保持现状不参与过滤；「自动」永远在列。
  // 清单与「隐藏选中安全回退」由 menuCharacters 统一提供，快捷面板「角色」下拉共用同一口径。
  const chars = menuCharacters();
  const charItems = [{ label: '自动（跟随当前 agent）', type: 'radio', checked: ap.character === 'auto', click: () => setAppearance({ character: 'auto' }) },
    ...chars.map((c) => ({ label: c.name, type: 'radio', checked: ap.character === c.id, click: () => setAppearance({ character: c.id }) }))];
  // 菜单只挂当前真实存在的工具入口：当前角色的入口和「打开其他/转接」都过同一个 menuAvailable
  // （与 launchTargets 同一判定）。没装/没接入的工具不占菜单行，免得点进去只剩「打不开...」。
  // id 供右键菜单按语义挑选条目，别依赖数组下标（下面的行会随工具存在性增减）。
  const toolItems = [];
  if (canUseHandoff() || canUsePm()) {
    const spec = launcher.resolve(launchCharacterFor(currentCharacter || resolveCharacter()), launchCfg());
    if (launcher.menuAvailable(spec)) toolItems.push({ id: 'launch-current', label: `打开 ${spec.label || '对应工具'}`, click: () => launchCurrent() });
    const targets = launchTargets();
    if (targets.length) {
      toolItems.push({ id: 'launch-others', label: '打开其他…', submenu: targets.map((t) => ({ id: 'launch-target:' + t.id, label: t.spec.label, click: () => launchFor(t.id, t.spec) })) });
      if (canUseHandoff()) toolItems.push({ id: 'handoff', label: '转接到其他工具…', click: () => openHandoffPicker() });
    }
  }
  // 菜单可能被单独抽出来在无 Electron 的环境里测试；没有角标状态就不占行。
  const pulse = typeof teamPulse === 'object' && teamPulse ? teamPulse : { total: 0 };
  // 外观与开关共 10 行原样收进一个子菜单（顺序不变），托盘顶层只占一行；这些项在设置页「外观」tab 里都有
  const appearanceItems = [
    { id: 'character', label: '角色', submenu: charItems },
    { id: 'scale', label: '大小', submenu: [0.7, 0.85, 1, 1.2, 1.5, 1.8, 2.2].map((s) => ({ label: `${Math.round(s * 100)}%`, type: 'radio', checked: Math.abs(ap.scale - s) < 0.01, click: () => setAppearance({ scale: s }) })) },
    { id: 'sound', label: '音效', submenu: [['off', '关'], ['duck', '小黄鸭'], ['fx1', '音效1']].map(([v, l]) => ({ label: l, type: 'radio', checked: ap.sound === v, click: () => setAppearance({ sound: v }) })) },
    { id: 'peak-mode', label: '峰谷文案', submenu: [['default', '默认'], ['liang', '梁文峰谷'], ['strong', '!?强强?!'], ['off', '关闭']].map(([v, l]) => ({ label: l, type: 'radio', checked: ap.peakMode === v, click: () => setAppearance({ peakMode: v }) })) },
    { type: 'separator' },
    { id: 'bubble-on', label: '启用气泡', type: 'checkbox', checked: !!ap.bubbleOn, click: (m) => setAppearance({ bubbleOn: m.checked }) },
    { id: 'quips-on', label: '随机台词', type: 'checkbox', checked: !!ap.quipsOn, click: (m) => setAppearance({ quipsOn: m.checked }) },
    { id: 'always-on-top', label: '始终置顶', type: 'checkbox', checked: !!ap.alwaysOnTop, click: (m) => setAppearance({ alwaysOnTop: m.checked }) },
    { id: 'snap-screen', label: '吸附屏幕边缘', type: 'checkbox', checked: !!ap.snapScreen, click: (m) => setAppearance({ snapScreen: m.checked }) },
    { id: 'snap-windows', label: '吸附到窗口', type: 'checkbox', checked: !!ap.snapWindows, enabled: winsnap.available(), click: (m) => setAppearance({ snapWindows: m.checked }) },
    { id: 'autostart', label: '开机自启', type: 'checkbox', checked: !!config.data.autostart, click: (m) => setAutostart(m.checked) },
  ];
  // 分组交给 joinMenuGroups 拼装：空组不占位，分隔线只出现在相邻两个非空组之间
  return joinMenuGroups([
    canUsePm() && pulse.total ? [
      { id: 'team-confirm', label: pulse.label, click: () => openProjectPanel() },
    ] : [],
    quotaUnread ? [
      { id: 'quota-reminder', label: `额度提醒（${quotaUnread}）`, click: () => openSettings('providers') },
    ] : [],
    toolItems,
    [
      { label: '刷新额度', click: () => refreshAll({ force: true, reason: 'menu' }) },
      { label: '显示气泡', click: () => sendPet('cmd', { name: 'bubble' }) },
      { label: '随便说句话', click: () => sendPet('cmd', { name: 'random' }) },
      { id: 'headpat', label: '摸摸头', click: () => sendPet('cmd', { name: 'headpat' }) },
      { id: 'notifications', label: `消息记录${unread ? `（${unread} 条未读）` : ''}`, click: () => openSettings('notifications') },
    ],
    [{ id: 'appearance', label: '外观与开关', submenu: appearanceItems }],
    [
      // 项目相关入口收进一个子菜单：托盘和右键都只占一行，三处入口按固定顺序排列
      ...(canUsePm() ? [{ id: 'project-menu', label: '项目与架构', submenu: [
        { id: 'project-progress', label: '项目进度…', click: () => openProjectPanel() },
        { id: 'project-modules', label: '模块进度…', click: () => openModuleTree() },
        { id: 'agent-map', label: 'Agent 架构图…', click: () => openAgentMap() },
      ] }] : []),
      { id: 'settings', label: '设置…', click: () => openSettings('tools') },
      { label: petWin && petWin.isVisible() ? '隐藏桌宠' : '显示桌宠', click: () => { if (petWin) setPetVisible(!petWin.isVisible()); } },
      { label: '退出', click: () => { quitting = true; app.quit(); } },
    ],
  ]);
}
// 内置角色按 menuAvailable 过滤（同 launchTargets 的判定与 30s 缓存口径，tools:refresh 时失效），
// 用户自加的动态角色原样保留——存在性以设置页的启动入口为准，未配置启动的动态角色不凭空隐藏。
function availableCharacters() {
  const cfgKey = JSON.stringify(launchCfg());
  if (charCache && charCache.cfgKey === cfgKey && Date.now() - charCache.at < 30000) return charCache.list;
  const list = [
    ...CHARACTERS.filter((c) => {
      if (!c.portraitOnly) return launcher.menuAvailable(launcher.resolve(c.id, launchCfg()));
      // 只有立绘的角色（如 Qoder 娘）背后是一个工具预置：用户删了这个工具条目、或本机没装，就不占菜单；
      // 纯立绘（mimo/hy/minimax/llama/mistral）没有对应工具，永远可选。
      const preset = AGENT_PRESETS.find((p) => p.id === c.id);
      if (!preset) return true;
      if (!(config.data.agents || []).some((a) => a && a.id === c.id)) return false;
      const spec = launcher.agentSpec(preset);
      return !!(spec && spec.kind === 'app') || !!(preset.dir && fs.existsSync(preset.dir));
    }),
    ...agents().filter((a) => !portraitOnly(a.id)),
  ];
  charCache = { cfgKey, at: Date.now(), list };
  return list;
}
let charCache = null;
// 托盘「角色」子菜单与快捷面板「角色」下拉共用同一份清单与安全回退：
// 手动指定的角色被隐藏时回退到「自动」，只改这一个字段，不丢其他配置；
// pushData 在解析当前角色前先走这里，保证托盘、面板和实际角色一致回落。
function menuCharacters() {
  const chars = availableCharacters();
  const ap = config.data.appearance;
  if (ap.character && ap.character !== 'auto' && !chars.some((c) => c.id === ap.character)) {
    ap.character = 'auto'; config.saveSoon(); pushData();
  }
  return chars;
}
// 宠物右键只放快捷动作；外观 / 开关在右上角面板，完整列表留给托盘。
// 交接 / 项目能力关掉时也走同一套挑选（只剩摸头、说句话、消息、设置、隐藏桌宠），不再把整张托盘菜单端出来。
// 托盘「打开其他…」在右键里不重复：右键换成「打开当前工具」，并新增「说句话」；每项带稳定 id 供 petMenuModel 取图标与动作。
function petMenuTemplate() {
  const all = buildMenuTemplate();
  const job = canUseHandoff() ? handoffJob : null;
  const parked = canUseHandoff() && !job && lastHandoffJob && lastHandoffJob.canMarkReturned && !lastHandoffJob.returned && !lastHandoffJob.closed ? lastHandoffJob : null;
  const pick = (id) => all.find((m) => m.id === id);
  const launchCurrent = pick('launch-current'), handoffEntry = pick('handoff');
  return joinMenuGroups([
    job && job.text ? [
      { id: 'handoff-copy', label: '复制交接指令', click: () => handoffAction({ action: 'copy', id: job.id }) },
      ...(job.canMarkReturned ? [{ id: 'handoff-returned', label: '已交回', click: () => handoffAction({ action: 'mark-returned', id: job.id }) }] : []),
      { id: 'handoff-close', label: '收起交接提示', click: () => handoffAction({ action: 'close', id: job.id }) },
      { id: 'handoff-cancel', label: '取消交接', danger: true, click: () => handoffAction({ action: 'cancel', id: job.id }) },
    ] : [],
    parked ? [
      { id: 'handoff-returned', label: '已交回', click: () => handoffAction({ action: 'mark-returned', id: parked.id }) },
    ] : [],
    [
      pick('headpat'), // ✋ 摸摸头
      { id: 'pet-say', label: '说句话', click: () => sendPet('cmd', { name: 'random' }) }, // 💬 说句话
      ...(launchCurrent ? [launchCurrent] : []), // 🚀 打开当前工具（工具不可用整行不出现）
      ...(typeof currentHandoffSource === 'function' && currentHandoffSource() && handoffEntry ? [handoffEntry] : []), // 🔁 转接到其他工具…
      pick('notifications'), // 📨 消息记录
    ].filter(Boolean),
    [pick('project-menu')].filter(Boolean), // 📊 项目与架构（无 PM 时整组不出现）
    [
      pick('settings'), // ⚙️ 设置…
      { id: 'pet-hide', label: '隐藏桌宠', click: () => setPetVisible(false) }, // 🙈 隐藏桌宠
    ].filter(Boolean),
  ]);
}
// 菜单分组之间才插分隔线：空组不占位，所以首元素不会是分隔线，也不会连着出两条
function joinMenuGroups(groups) {
  const out = [];
  for (const items of groups) {
    if (!items.length) continue;
    if (out.length) out.push({ type: 'separator' });
    out.push(...items);
  }
  return out;
}
// 右键菜单图标表：只在自绘菜单里用（托盘 buildMenuTemplate 的 label 保持无 emoji）。
const PET_MENU_ICONS = {
  'handoff-copy': '📋', 'handoff-returned': '✅', 'handoff-close': '⏹', 'handoff-cancel': '❌',
  headpat: '✋', 'pet-say': '💬', 'launch-current': '🚀', handoff: '🔁', notifications: '📨',
  'project-menu': '📊', settings: '⚙️', 'pet-hide': '🙈',
};
// 自绘右键菜单模型：从 petMenuTemplate() 生成可序列化结构 { groups:[{ items:[...] }] }，
// 并把 id -> click 收进一个 Map（每次打开重建，动作函数留在主进程，不进渲染端）。
// 校验：groups 里不允许出现函数（JSON.stringify 可用）。
function petMenuModel() {
  const character = currentCharacter || resolveCharacter();
  const colors = (allCharacters().find((c) => c.id === character) || CHARACTERS[0]).colors;
  const clicks = new Map();
  const groups = [];
  const toItem = (m) => {
    const item = {
      id: m.id || '',
      label: m.label || '',
      icon: PET_MENU_ICONS[m.id] || '',
      enabled: m.enabled !== false,
      danger: !!m.danger,
    };
    if (typeof m.click === 'function') clicks.set(item.id, m.click);
    if (Array.isArray(m.submenu) && m.submenu.length) {
      item.children = m.submenu.map((s) => {
        const child = { id: s.id || '', label: s.label || '', icon: PET_MENU_ICONS[s.id] || '', enabled: s.enabled !== false, danger: !!s.danger };
        if (typeof s.click === 'function') clicks.set(child.id, s.click);
        return child;
      });
    }
    return item;
  };
  let current = [];
  const flush = () => { if (current.length) { groups.push({ items: current }); current = []; } };
  for (const m of petMenuTemplate()) {
    if (m.type === 'separator') { flush(); continue; }
    current.push(toItem(m));
  }
  flush();
  return { groups, clicks, colors };
}
function updateTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate(buildMenuTemplate()));
  const base = teamPulse?.tooltip || 'Spectretta';
  tray.setToolTip(quotaReminderCount() ? `${base} · 额度提醒` : base);
}
function createTray() {
  try {
    const img = nativeImage.createFromPath(path.join(ASSETS, 'app.ico'));
    tray = new Tray(img);
    tray.setToolTip('Spectretta');
  tray.on('click', () => { setPetVisible(true); sendPet('cmd', { name: 'bubble' }); });
  tray.on('double-click', () => openSettings('providers'));
    updateTrayMenu();
  } catch (e) { log('tray failed', e.message); }
}

// 可启动的工具；Windows 本机的 Claude Code 和 WSL 版并存时单独列一项
// 每项都要去 PATH 里找可执行文件（约 40 ms），一次菜单会用好几回：配置没变就短时复用
function launchTargets() {
  const cfgKey = JSON.stringify(launchCfg());
  if (launchCache && launchCache.cfgKey === cfgKey && Date.now() - launchCache.at < 30000) return launchCache.list;
  const out = allCharacters().map((c) => ({ id: c.id, spec: launcher.resolve(c.id, launchCfg()) })).filter((t) => launcher.menuAvailable(t.spec));
  const cl = out.find((t) => t.id === 'claude' && t.spec.kind === 'wsl-cli');
  const win = cl && launcher.claudeWinSpec(true);
  if (win) out.splice(out.indexOf(cl) + 1, 0, { id: 'claude', spec: win });
  launchCache = { cfgKey, at: Date.now(), list: out };
  return out;
}
let launchCache = null;
async function launchFor(characterId, spec = null, opts = {}) {
  const options = opts.session && canUseHandoff() ? { ...opts, resumeSupport: handoffReturn } : opts;
  const r = await launcher.launch(characterId, spec ? { ...launchCfg(), [characterId]: spec } : launchCfg(), options);
  if (r.ok) {
    const mascot = mascotOf(characterId);
    // Cursor 模型未知时 mascot 为 null：别把 "cursor" 当成角色塞进 recent，保持原角色。
    const next = characterId === 'cursor' ? mascot : (portraitOnly(mascot) ? mascot : characterId);
    recent = { character: next, tool: characterId, at: Date.now(), reason: 'launch' };
    pushData();
  }
  log('launch', characterId, JSON.stringify(r));
  if (!opts.handoff) sendPet('cmd', { name: 'say', seconds: r.ok ? 1.2 : 3, restoreInfo: true, lines: [{ t: r.ok ? (r.already ? '已经开着啦~' : '出发！') : '打不开...', s: 'P', c: r.ok ? '' : '#e0433f' }, { t: r.message, s: 'C', w: true }] });
  return r;
}
// Cursor 也是可读来源（state.vscdb），但它的模型娘可能是 Claude，来源键必须保持 cursor
function handoffSourceKey(src) {
  if (!src) return null;
  if (src.tool === 'cursor') return 'cursor';
  return charOf(src.character) || src.character;
}
function handoffSourceName(src) {
  if (!src) return '这个来源';
  return src.tool === 'cursor' ? 'Cursor' : (charOf(src.character) || src.character || '这个来源');
}
// 同一工具开着多个会话时，让人自己选一个：默认仍是「最近更新的」，但选错不再是静默的
// 扫会话（WSL 下的 Claude 记录、700 MB 的 Cursor 库）放在后台进程：菜单只用现成结果，
// 过期了先用旧的、后台再刷新；每次扫描有上限，超时降级为空列表，不阻塞转接菜单。
let sessionCache = null, sessionPending = '';
function sessionsFor(src) {
  const kind = src && handoffApi.KINDS[handoffSourceKey(src)];
  if (!kind) return null;
  const key = `${kind}|${src.title}`;
  const hit = sessionCache && sessionCache.key === key ? sessionCache : null;
  if (!hit || Date.now() - hit.at > 20000) refreshSessions(kind, key, src.title);
  return hit;
}
function refreshSessions(kind, key, title) {
  if (sessionPending === key) return;
  sessionPending = key;
  const scanner = typeof sessionScan !== 'undefined' ? sessionScan : null;
  if (!scanner || typeof scanner.recent !== 'function') { sessionPending = ''; return; }
  scanner.recent({ kind, dirs: transcriptDirs(kind), title }, { timeoutMs: 8000 }).then((r) => {
    if (sessionPending !== key) return;
    if (!r || r.failed) {
      sessionCache = { key, kind, list: [], auto: '', at: Date.now(), degraded: r && r.timedOut ? 'timeout' : 'failed' };
      log('session scan degraded', kind, r && r.timedOut ? 'timeout' : (r && r.error) || 'failed');
      return;
    }
    sessionCache = { key, kind, list: r.list || [], auto: r.auto || '', at: Date.now() };
  }).catch((e) => { log('session scan failed', e.message); }).finally(() => { if (sessionPending === key) sessionPending = ''; });
}
// 一键看「哪些工具现在读得到」：读得到的才会用 DeepSeek 整理，读不到的会退回让原 AI 自己写
function probeSources() {
  const rows = [['claude', 'Claude'], ['codex', 'Codex'], ['cursor', 'Cursor'], ['workbuddy', 'WorkBuddy'], ['zcode', 'ZCode'], ['dsh', 'DSH']].map(([kind, label]) => {
    let s = null;
    try { s = handoffApi.recentSessions(kind, transcriptDirs(kind), 1)[0] || null; } catch (_) { /* 读不到 */ }
    if (!s) return { ok: false, label, text: '没找到记录' };
    return { ok: true, label, name: s.name, project: s.project || '', fresh: s.fresh || '', text: `${s.name}${s.project ? `（${s.project}）` : ''} · ${s.fresh || ''}`.trim() };
  });
  const ok = rows.filter((r) => r.ok).length;
  log('handoff probe', rows.map((r) => `${r.label}：${r.text}`).join(' | '));
  // 用右键菜单展示：系统字号、跟「来源会话」一个样式；气泡三行放不下，系统对话框又太像报错
  try {
    const template = [
      { label: `可读来源 ${ok}/${rows.length}`, enabled: false },
      { type: 'separator' },
      ...rows.map((r) => ({ label: `${r.ok ? '✓' : '✗'} ${r.label}：${r.text}`, enabled: false })),
    ];
    if (petWin) {
      // popup 的 x/y 是「相对窗口左上角」的偏移，不是屏幕坐标：
      // 先把目标位置夹进屏幕工作区，再减掉窗口原点，菜单才会稳稳贴在桌宠左边
      const b = petWin.getBounds();
      const wa = screen.getDisplayMatching(b).workArea;
      const ax = Math.max(wa.x + 8, Math.min(b.x - 340, wa.x + wa.width - 348));
      const ay = Math.max(wa.y + 8, Math.min(b.y + 60, wa.y + wa.height - 280));
      Menu.buildFromTemplate(template).popup({ window: petWin, x: ax - b.x, y: ay - b.y });
    }
  } catch (_) { /* 窗口还没建好 */ }
  return rows;
}
// 右键菜单每次构建都要问「有没有来源窗口」：这里只用最近一次前台识别结果，绝不再同步枚举。
// 来源窗口刚关掉也不会把主进程卡住；真正读取会话/定位工作区时另走带超时的 worker。
function currentHandoffSource() { return lastAgentWin || null; }
async function workspaceForSource(source, session) {
  const kind=source&&handoffApi.KINDS[handoffSourceKey(source)];
  if(!kind)return null;
  const scanned=await handoffSessionPointer(kind,transcriptDirs(kind),source.title,session);
  if(scanned.timedOut)return {timedOut:true};
  const pointer=scanned.pointer;
  if(!pointer)return null;
  const key=handoffApi.referenceKey(pointer.ref),remembered=(state.data.handoffWorkspaces||[]).find(r=>(r.key||handoffApi.referenceKey(r.ref))===key);
  let project=pointer.project;
  if(!project&&remembered){try{if(fs.statSync(remembered.project).isDirectory())project=remembered.project;}catch(_){}}
  return {kind,pointer,project:project||''};
}
// 项目进度跟随「最近真实用户输入」：前台工具窗口仍是强信号，但它的会话必须有近期输入才可采用；
// 同时开着的其它工具也参与比较，闲置数天的旧会话（如 11-20 的 Codex）不能把面板钉在旧项目上。
const PROJECT_SOURCE_KINDS = new Set(['claude', 'codex', 'zcode', 'cursor', 'workbuddy', 'qoder', 'minimax']);
// 锁定的项目根必须是绝对路径且是真的 PM 项目（目录里有 .team）；其它一律判无效。
function validProjectRoot(root) {
  if (typeof root !== 'string') return '';
  const value = root.trim();
  if (!value || !path.isAbsolute(value)) return '';
  try {
    return fs.statSync(value).isDirectory() && fs.existsSync(path.join(value, '.team')) ? value : '';
  } catch (_) { return ''; }
}
// 锁定失效（目录被删/.team 被移走）自动回自动跟随，并清掉配置里的旧路径。
function lockedProjectRoot() {
  const locked = typeof config.data.projectLock === 'string' ? config.data.projectLock.trim() : '';
  if (!locked) return '';
  const valid = validProjectRoot(locked);
  if (valid) return valid;
  config.data.projectLock = '';
  try { config.save(); } catch (_) { /* 保存失败也不能让失效锁定继续生效 */ }
  log('project lock cleared:', locked);
  return '';
}
function projectSourceCandidates() {
  const list = [], seen = new Set();
  const add = (src) => {
    if (!src) return;
    const kind = src.tool === 'cursor' ? 'cursor' : handoffApi.KINDS[src.tool || src.character];
    if (!kind || !PROJECT_SOURCE_KINDS.has(kind) || seen.has(kind)) return;
    seen.add(kind); list.push({ kind, src });
  };
  // 最后在前台的来源窗口：即使刚关掉，只要真敲过字仍可代表当前项目
  add(lastAgentWin);
  // 其它还开着的工具窗口（只取有可读会话的工具；deepseek 路由既可能是 DSH 也可能是接了 DS 的 Claude，跳过）
  try {
    for (const w of winsnap.titledWindows()) {
      const route = activity.routeForWindow(w, config.data.activity, config.data.providers, agents());
      add({ hwnd: w.hwnd, title: w.title, tool: route, character: route });
    }
  } catch (_) { /* 窗口枚举失败时只用 lastAgentWin */ }
  return list;
}
// ZCode 当前工作区：setting.json 的 lastActiveWorkspace 在切标签/切项目时就更新，
// 不要求用户先在新会话里发消息，比「最近真实输入」更接近用户此刻在看的项目。
// 但 ZCode 关掉后不能继续钉在旧工作区：窗口存在性检查单独缓存 10 秒，避免面板刷新时反复枚举。
const ZCODE_RUNNING_TTL = 10000;
let zcodeRunningCache = { at: -Infinity, value: false };
function zcodeRunning(now = Date.now()) {
  if (now >= zcodeRunningCache.at && now - zcodeRunningCache.at < ZCODE_RUNNING_TTL) return zcodeRunningCache.value;
  let value = false;
  try {
    if (typeof winsnap.findWindow === 'function') value = !!winsnap.findWindow(/^ZCode$/i, 'ZCode.exe');
  } catch (_) { value = false; }
  zcodeRunningCache = { at: now, value };
  return value;
}
// 返回 { project, tabIndex, at, hasTeam } 或 null。
// null = 没有可用信号（ZCode 没运行 / 设置读不到 / 工作区目录不存在），调用方走 fallback；
// hasTeam=false = 当前工作区不是 PM 项目，面板应提示 skipped，不能退回另一个项目。
// T-150：ZCode 自身的空工作区（~/.zcode/workspace/<id>，或没有 .team 也没有常见项目文件的目录）
// 视为「没打开项目」，返回 null 让发现流程继续看 Qoder 等候选；真实非 PM 项目仍然短路。
function activeZcodeWorkspace(now = Date.now()) {
  if (!zcodeRunning(now)) return null;
  let info = null, zcodeDir = '';
  try {
    const dirs = transcriptDirs('zcode');
    zcodeDir = dirs[0] || '';
    info = projectTarget.activeWorkspace(projectTarget.activeWorkspaceFile({ zcodeDir: dirs[0] }), { now });
  } catch (_) { return null; }
  if (!info || !info.project) return null;
  try { if (!fs.statSync(info.project).isDirectory()) return null; } catch (_) { return null; }
  // 位于 ZCode 数据目录内的工作区不是用户项目；没有 .team、也没有常见项目文件的目录同样不算打开项目。
  const inZcodeDir = !!zcodeDir && projectTarget.isInsideDir(info.project, zcodeDir);
  // 当前工作区就是 <repo>.wt/<worker> 这类工作树时，项目根要回到主仓（.team 在主仓里）。
  const root = inZcodeDir ? '' : projectTarget.teamRoot(info.project);
  if (!root && (inZcodeDir || projectTarget.looksLikeEmptyWorkspace(info.project))) {
    log('charrail zcode workspace ignored:', info.project,
      inZcodeDir ? '(ZCode 数据目录)' : '(空工作区：无 .team 且无常见项目文件)');
    return null;
  }
  return { ...info, project: root || info.project, candidate: info.project, hasTeam: !!root };
}
function currentProjectWorkspace() {
  const now = Date.now();
  // 显式锁定优先于所有自动信号：ZCode 单窗口内切项目时焦点读不到，
  // 用户锁定的项目必须一直代表「当前项目」，不能在别的项目打字后切走。
  const lockRoot = lockedProjectRoot();
  if (lockRoot) return { project: lockRoot, source: 'locked', locked: true, lockRoot, at: now };
  // 未锁定时先看 ZCode 正在打开哪个工作区：切标签/切项目即时跟随，不用先输入。
  const active = activeZcodeWorkspace(now);
  if (active) {
    if (active.hasTeam) {
      return {
        project: active.project, source: 'ZCode 当前工作区', active: true,
        tabIndex: active.tabIndex, at: active.at, locked: false, lockRoot: '',
      };
    }
    // 当前工作区不是 PM 项目：给出 skipped 让面板保留上次目录并提示，不拿另一个项目的最近输入顶上来。
    return {
      project: '', reason: 'no-team',
      skipped: { project: active.candidate || active.project, source: 'ZCode 当前工作区', tabIndex: active.tabIndex },
      skippedAll: [{ project: active.candidate || active.project, source: 'ZCode 当前工作区', tabIndex: active.tabIndex }],
      tried: ['zcode'], locked: false, lockRoot: '',
    };
  }
  const candidates = [];
  const kinds = new Set();
  for (const { kind, src } of projectSourceCandidates()) {
    kinds.add(kind);
    let list = [];
    try { list = handoffApi.projectSessions(kind, transcriptDirs(kind), kind === 'claude' ? 5 : 3); } catch (_) { list = []; }
    for (const hit of list) candidates.push({ kind, project: hit.project, at: hit.at, title: hit.title || src.title || '' });
  }
  // Claude Code 的 transcript 即使窗口没在前台，也代表用户真实在哪个项目里输入。
  // 不能只等前台窗口候选，否则具身智能这类会话永远不会进入项目面板。
  if (!kinds.has('claude')) {
    try {
      for (const hit of handoffApi.projectSessions('claude', transcriptDirs('claude'), 5)) {
        candidates.push({ kind: 'claude', project: hit.project, at: hit.at, title: hit.title || '' });
      }
    } catch (_) { /* 读不到 transcript 就沿用窗口候选 */ }
  }
  const result = projectTarget.resolveProject(candidates, { now });
  const tried = [...kinds];
  if (result.project) return { project: result.project.project, source: result.project.kind, title: result.project.title, at: result.project.at, candidate: result.project.candidate, locked: false, lockRoot: '' };
  const skippedAll = (result.skippedAll || []).map((hit) => ({ project: hit.project, source: hit.kind, title: hit.title, candidate: hit.candidate }));
  if (result.skipped) return { project: '', reason: 'no-team', skipped: { project: result.skipped.project, source: result.skipped.kind, title: result.skipped.title, candidate: result.skipped.candidate }, skippedAll, tried, locked: false, lockRoot: '' };
  if (result.stale) return { project: '', reason: 'stale', stale: { project: result.stale.project, source: result.stale.kind, at: result.stale.at, candidate: result.stale.candidate }, tried, locked: false, lockRoot: '' };
  return { project: '', reason: 'none', tried, locked: false, lockRoot: '' };
}
let transferDialog = null;
const TRANSFER_MAX_H = 440;
function placeTransferMenu(height) {
  const dialog=transferDialog;if(!dialog||dialog.win.isDestroyed()||!petWin||petWin.isDestroyed())return;
  const pet=petRect(),area=screen.getDisplayMatching(pet).workArea;
  // transfer-flow 属于交接组件，基础包按设计不打包它；这里必须从组件根加载，
  // 否则安装版打开转接菜单会抛 MODULE_NOT_FOUND，菜单永远不显示。
  const flow=require(path.join(componentRoots.handoff,'src','shared','transfer-flow.js'));
  const width=Math.min(300,area.width-16),limit=Math.min(TRANSFER_MAX_H,area.height-16);
  const requested=Math.max(100,Math.min(Number(height)||dialog.win.getBounds().height,limit));
  // 锚点按「最高一页」预留：先短后长时窗口只往下长。以前按首次高度算锚点，
  // 桌宠在屏幕下半屏时后面更长的页面会被压扁，底部内容看起来像被切掉。
  if(!dialog.anchor)dialog.anchor=flow.beside(pet,area,width,limit,8,dialog.openPoint);
  const next=flow.fit(dialog.anchor,area,width,requested),prev=dialog.win.getBounds();
  if(Object.keys(next).some(k=>next[k]!==prev[k]))dialog.win.setBounds(next);
  if(!dialog.win.isVisible()){dialog.shownAt=Date.now();dialog.win.show();dialog.win.focus();}
}
// 多模型 harness（pi 等）的可选模型目录：只取 id/name/provider，绝不外带 apiKey 等其他字段。
// 本机没配置凭据的 provider（常见于只有 models-store 缓存的条目）不再列模型；
// 整份目录都拿不到配置信息时回退全收，避免把下拉清空。
function readCatalogFile(file, entries) {
  try {
    if (fs.statSync(file).size > 4 * 1024 * 1024) return;
    const visit = (obj, key, provider) => {
      if (!obj || typeof obj !== 'object') return;
      if (Array.isArray(obj.models)) {
        // provider 身份用「所在映射键 + 自身 id/name」一起认：models.json 和 models-store.json 用哪个字段都能对上
        const keys = [key, obj.id, obj.name].filter((k) => typeof k === 'string' && k && !/^\d+$/.test(k));
        const name = typeof obj.name === 'string' && obj.name ? obj.name : (typeof obj.id === 'string' && obj.id ? obj.id : provider);
        entries.push({ keys, name, models: obj.models, configured: catalogHasCredential(obj) || obj.models.some(catalogHasCredential) });
      }
      for (const [k, v] of Object.entries(obj)) if (v && typeof v === 'object') visit(v, k, typeof obj.id === 'string' ? obj.id : provider);
    };
    visit(JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')), '', '');
  } catch (_) { /* 目录文件缺失或损坏就跳过这一份 */ }
}
const CATALOG_CREDENTIAL_KEYS = ['apiKey', 'api_key', 'apikey', 'token', 'auth', 'accessToken', 'access_token'];
function catalogHasCredential(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  return CATALOG_CREDENTIAL_KEYS.some((k) => typeof obj[k] === 'string' && obj[k].trim());
}
function modelCatalogFor(agent) {
  if (!agent || !Array.isArray(agent.modelCatalog) || !agent.modelCatalog.length) return { ok: false, models: [], current: '' };
  const entries = [];
  for (const f of agent.modelCatalog) readCatalogFile(f, entries);
  // 配置优先：有凭据的 provider 记为已配置，缓存文件里的同名条目只做补充。
  const configured = new Set();
  for (const entry of entries) if (entry.configured) for (const k of entry.keys) configured.add(k);
  const bag = new Map();
  for (const entry of entries) {
    // 拿不到任何配置信息（configured 为空）或匿名旧式目录时保持旧行为全收，避免下拉为空。
    if (configured.size && entry.keys.length && !entry.keys.some((k) => configured.has(k))) continue;
    for (const m of entry.models) {
      if (m && typeof m.id === 'string' && m.id && !bag.has(m.id)) bag.set(m.id, { id: m.id, name: (typeof m.name === 'string' && m.name) || m.id, provider: entry.name || '' });
    }
  }
  const current = agentModel.info(agent.id, agent);
  const models = [...bag.values()];
  if (current && current.ok && current.model) {
    const at = models.findIndex((m) => m.id === current.model);
    if (at < 0) models.unshift({ id: current.model, name: current.label || current.model, provider: '' });
    else if (at > 0) models.unshift(models.splice(at, 1)[0]);
  }
  return { ok: models.length > 0, models, current: current && current.ok ? current.model : '' };
}
// 转接启动模型只允许干净的 id，拼命令行前先过正则，防注入。
const MODEL_ID_RE = /^[\w][\w.\/:@+-]{0,120}$/;

// 转接来源白名单：本机「读得到会话记录」的工具（tool-registry 里带 transcript 的条目，且记录目录存在）。
// 只做 fs.existsSync 级别的目录判断，不在这里读会话文件——来源菜单与转接窗都要秒开。
function readableSources() {
  let defs = [];
  try { defs = require('./tool-registry').definitions(config.data); } catch (_) { return []; }
  const out = [];
  for (const t of defs) {
    if (!t.transcript || !handoffApi.KINDS[t.id]) continue;
    const dirs = transcriptDirs(handoffApi.KINDS[t.id]);
    if (!dirs.some((d) => { try { return fs.existsSync(d); } catch (_) { return false; } })) continue;
    out.push({ kind: t.id, label: t.name || t.id });
  }
  return out;
}
// 来源是否可读：来源键必须在 KINDS 里，且对应记录目录存在
function sourceReadable(src) {
  const kind = src && handoffSourceKey(src);
  if (!kind || !handoffApi.KINDS[kind]) return false;
  return transcriptDirs(handoffApi.KINDS[kind]).some((d) => { try { return fs.existsSync(d); } catch (_) { return false; } });
}
function sourceFromKind(kind) {
  const hit = readableSources().find((s) => s.kind === kind);
  return hit ? { tool: hit.kind, character: hit.kind, title: hit.label } : null;
}
// 没有前台来源时退回「最近有会话记录的可读工具」：只 stat 记录目录，不扫 jsonl
function defaultHandoffSource() {
  const sources = readableSources();
  if (!sources.length) return null;
  let best = sources[0], bestAt = -Infinity;
  for (const s of sources) {
    let at = -Infinity;
    for (const d of transcriptDirs(handoffApi.KINDS[s.kind])) {
      try { const st = fs.statSync(d); if (st.mtimeMs > at) at = st.mtimeMs; } catch (_) { /* 目录没了 */ }
    }
    if (at > bestAt) { bestAt = at; best = s; }
  }
  return { tool: best.kind, character: best.kind, title: best.label };
}

function openTransferPicker(source) {
  if (!canUseHandoff()) return;
  if (handoffJob) { lastSaid=''; pushHandoff(); return; }
  if (transferDialog && !transferDialog.win.isDestroyed()) {placeTransferMenu();transferDialog.win.focus();return;}
  // 只有转接菜单用得到窗口/会话枚举：在这里 fire-and-forget 预热，失败按需再起，不占启动内存。
  try { windowScan.warmup(); } catch (_) { /* 预热失败按需再起 */ }
  try { sessionScan.warmup(); } catch (_) { /* 同上 */ }
  // 来源用最近一次前台识别结果，不再为了「复核窗口还在不在」等一次进程启动/枚举：
  // 菜单立刻出现；来源失效时 transfer:start 会给出错误，工作区探测也有超时降级。
  let resolved = source === undefined ? currentHandoffSource() : source;
  // 没有前台来源（或它读不到记录）时，自动落到最近有会话的可读工具，别让菜单停在「先打开来源工具」
  if (source === undefined && !sourceReadable(resolved)) resolved = defaultHandoffSource();
  closePanel();
  if (process.env.AIPET_DEBUG) log('openTransferPicker source', resolved && resolved.title || '(none)');
  const win = new BrowserWindow({width:300,height:380,frame:false,transparent:true,resizable:false,skipTaskbar:true,alwaysOnTop:true,show:false,hasShadow:false,parent:petWin,title:'Spectretta：工具转接',
    webPreferences:{preload:path.join(__dirname,'preload.js'),contextIsolation:true,nodeIntegration:false,sandbox:false,spellcheck:false}});
  const targetStarted = Date.now();
  const targetList = launchTargets();
  if (process.env.AIPET_DEBUG) log('openTransferPicker targets', targetList.length, Date.now() - targetStarted + 'ms');
  transferDialog={win,source:resolved,targets:targetList,allowedSessions:new Map(),openPoint:screen.getCursorScreenPoint(),anchor:null,workspaceProbe:null};
  win.setMenu(null);win.setAlwaysOnTop(true,'screen-saver',1);win.loadFile(path.join(componentRoots.handoff,'src','renderer','transfer.html'));
  if (process.env.AIPET_DEBUG) log('openTransferPicker load ready');
  const fallback=setTimeout(()=>{if(transferDialog?.win===win&&!win.isVisible())placeTransferMenu(380);},800);
  win.on('blur',()=>setTimeout(()=>{
    if(win.isDestroyed()||win.isFocused())return;
    // 刚显示就被抢焦点（点开菜单的那一下还在传递、工具窗口抢前台）不算「点了外面」，
    // 否则菜单会闪一下就自己关掉
    if(Date.now()-(transferDialog?.shownAt||0)<600)return;
    win.close();
  },140));
  sendPet('cmd',{name:'menu-open',on:true});
  win.on('closed',()=>{clearTimeout(fallback);if(transferDialog?.win===win)transferDialog=null;sendPet('cmd',{name:'menu-open',on:false});});
}
// 保留原函数名给菜单/IPC：内部同步建窗，调用方无需等 Promise。
function openHandoffPicker(source) { return openTransferPicker(source); }
function transferAccess(e) {return canUseHandoff() && transferDialog && !transferDialog.win.isDestroyed() && e.sender===transferDialog.win.webContents?transferDialog:null;}
// transfer:data 与 transfer:source 共用同一份 payload：换来源后立刻按新来源重算会话与目标列表
function transferPayload(dialog) {
  const source=dialog.source, cache=sessionsFor(source), sourceKey=source&&handoffSourceKey(source);
  for(const session of cache?.list||[]) dialog.allowedSessions.set(session.file,{kind:cache.kind,file:session.file,name:session.name});
  const readable=!!(source&&handoffApi.KINDS[sourceKey]);
  const fromLatest=handoff.latest();
  return {sourceLabel:source?.title||'',autoName:cache?.auto||'',readable,canSummarize:readable&&!!quipsKey(),loading:readable&&(!cache||!!sessionPending),hasFile:!!fromLatest,
    // 用哪个交接文件要写在按钮上：latest.txt 里最后一条可能来自别的项目
    file:fromLatest?fromLatest.file:'',fileDir:fromLatest?path.basename(path.dirname(fromLatest.file)):'',
    colors:(allCharacters().find(c=>c.id===currentCharacter)||CHARACTERS[0]).colors,
    // 来源列表：本机读得到记录的工具，当前来源标 current，让「更换」页有选中态
    sources:readableSources().map((s)=>({kind:s.kind,label:s.label,current:s.kind===sourceKey})),
    // 来源工具不进目标列表：转到同一个工具只会把指令发回它自己的旧对话
    tools:dialog.targets.map((t,index)=>({t,index})).filter(x=>x.t.id!==sourceKey).map(({t,index})=>{
      const cat=modelCatalogFor(agents().find(a=>a.id===t.id));
      return {index,label:t.spec.label,
        kindLabel:({'app':'桌面工具','store':'桌面工具','cli':'本机终端','wsl-cli':'WSL 终端','url':'浏览器入口'})[t.spec.kind]||t.spec.kind,
        workspace:launcher.supportsWorkspace(t.spec),
        models:cat.ok?cat.models:[],
        currentModel:cat.current};
    }),
    sessions:(cache?.list||[]).map(s=>({file:s.file,name:s.name,project:s.project||'',fresh:s.fresh||''}))};
}
function registerTransferIpc() {
ipcMain.on('transfer:size',(e,size)=>{if(transferAccess(e)&&Number.isFinite(size?.height))placeTransferMenu(size.height);});
ipcMain.handle('transfer:data', e=>{
  const startedAt=Date.now();
  const dialog=transferAccess(e);if(!dialog)throw new Error('仅转接窗口可读取此信息');
  const payload=transferPayload(dialog);
  const sourceKey=dialog.source&&handoffSourceKey(dialog.source);
  const spent=Date.now()-startedAt;
  if(process.env.AIPET_DEBUG)log('transfer data done',spent+'ms',sourceKey||'(no source)');
  if(spent>300)log('transfer data slow',spent+'ms',sourceKey||'(no source)');
  return payload;
});
ipcMain.handle('transfer:source',(e,request)=>{
  const dialog=transferAccess(e);if(!dialog)throw new Error('仅转接窗口可切换来源');
  const kind=String(request?.kind||'').trim();
  const next=sourceFromKind(kind);
  if(!next)return {ok:false,error:'该来源读不到本机会话记录'};
  dialog.source=next;
  dialog.allowedSessions.clear();
  sessionCache=null;sessionPending='';
  log('transfer source switch',kind);
  return transferPayload(dialog);
});
ipcMain.handle('transfer:workspace',async (e,request)=>{
  const startedAt=Date.now();
  const dialog=transferAccess(e);if(!dialog)throw new Error('仅转接菜单可定位工作区');
  dialog.workspaceProbe=null;
  const pin=request?.session?dialog.allowedSessions.get(request.session):null;
  if(request?.session&&!pin)return {project:'',delegated:true};
  const workspace=await workspaceForSource(dialog.source,pin?.file);
  // 来源会话读取超时：降级为「由接手 AI 自动定位」，不让菜单一直转圈。
  if(workspace?.timedOut){log('transfer workspace degraded: source timeout',Date.now()-startedAt+'ms');return {project:'',delegated:true,degraded:'source-timeout'};}
  if(!workspace)return {project:'',delegated:true};
  const {kind,pointer,project}=workspace;
  dialog.workspaceProbe={selection:request?.session||null,pin:{kind,file:pointer.ref,name:pointer.title||pin?.name||''}};
  return {project:project||'',delegated:!project,name:pointer.title||pin?.name||''};
});
ipcMain.handle('transfer:start',(e,request)=>{
  const dialog=transferAccess(e);if(!dialog)throw new Error('仅转接窗口可启动接手');
  if(!canUseHandoff()||handoffJob)return {ok:false,error:'当前不可开始新的转接'};
  const target=Number.isInteger(request?.target)?dialog.targets[request.target]:null;
  if(!target||!['direct','summary','file'].includes(request.mode))return {ok:false,error:'请选择目标工具和接手方式'};
  if(dialog.source&&target.id===handoffSourceKey(dialog.source))return {ok:false,error:'目标工具就是来源工具，请换一个再接'};
  const pin=request.session?dialog.allowedSessions.get(request.session):(dialog.workspaceProbe?.selection===null?dialog.workspaceProbe.pin:null);
  if(request.session&&!pin)return {ok:false,error:'来源会话已失效，请重新选择'};
  const readable=!!(dialog.source&&handoffApi.KINDS[handoffSourceKey(dialog.source)]);
  if(request.mode==='direct'&&!readable)return {ok:false,error:'当前来源没有可读会话，请先使用来源工具'};
  if(request.mode==='summary'&&(!readable||!quipsKey()))return {ok:false,error:'DS 总结需要可读来源和 DeepSeek Key'};
  if(request.mode==='file'&&!handoff.latest())return {ok:false,error:'没有可用的交接文件'};
  const agent=agents().find(a=>a.id===target.id);
  const cat=modelCatalogFor(agent);
  // 启动模型必须在目标自己的目录里，且过干净 id 正则，才允许拼进命令行
  const model=request.model&&cat.ok&&cat.models.some((m)=>m.id===request.model)&&MODEL_ID_RE.test(request.model)?request.model:'';
  setImmediate(()=>runHandoff(target.id,target.spec,request.mode==='file'?null:dialog.source,pin,{direct:request.mode==='direct',summaryOnly:request.mode==='summary',model}));
  return {ok:true};
});
ipcMain.on('transfer:close',e=>{const dialog=transferAccess(e);if(dialog)dialog.win.close();});
ipcMain.on('transfer:open',e=>{if(e.sender===petWin?.webContents||e.sender===panelWin?.webContents||e.sender===settingsWin?.webContents)openHandoffPicker();});
}
// 进度用桌宠自己的聊天气泡显示：只说当前这一步，结束后说结论
let lastSaid = '';
function pushHandoff(j = handoffJob) {
  if (!j) return;
  let i = j.steps.findIndex((x) => x.s === 'run');
  if (i < 0) i = j.steps.findIndex((x) => x.s === 'fail');
  if (i < 0) i = j.steps.map((x) => x.s).lastIndexOf('ok');
  const cur = j.steps[i];
  // 标题进左上角小云朵，大气泡写“第几步”和细节；结束后写结论
  const failed = !!j.error || j.steps.some((x) => x.s === 'fail');
  const headings = j.direct ? ['认来源会话', '定位工作区', '正在打开工具', j.cli ? '正在发送指令' : '正在复制指令'] : [j.viaApi ? '读对话记录' : '请原 AI 写交接', j.viaApi ? 'DeepSeek 整理中' : '等 AI 整理好', '正在打开工具', j.cli ? '正在发送指令' : j.fillingDraft ? '正在填入指令' : '正在复制指令'];
  // 还没走成任何一步、又已经知道退回了老流程时，先说清楚原因
  const beforeAnyOk = !j.steps.some((x) => x.s === 'ok');
  const where = j.prefillLabel || j.target || '目标工具';
  const heading = j.received ? '新 AI 已接手' : j.done ? (j.cancelled ? '交接已停止' : failed ? '还差一步' : j.returning ? (j.cli ? '原会话继续中' : j.prefilled ? `在 ${where} 确认发送` : '已请求返回原会话') : j.cli ? '接手指令已发送' : j.prefilled ? `在 ${where} 确认发送` : '到新对话粘贴') : (j.fallback && beforeAnyOk ? '退回原流程' : headings[Math.max(0, i)]);
  const shortProject = j.project && ([...j.project].length > 12 ? [...j.project].slice(0, 12).join('') + '…' : j.project);
  // 旧版被替换掉多少行、读的是哪个对话：都写进气泡，别让唯一真相源被悄悄重写
  const replaced = j.replaced ? `\n旧版 ${j.replaced} 行已备份` : '';
  const srcLine = j.sourceLabel ? `\n读的是 ${j.sourceLabel}${j.sourceStale ? '（可能不是你正开着的对话）' : ''}` : '';
  const fromLine = j.fromLatest ? `\n用的是最近一次交接：${j.fromLatest}` : '';
  // 桌面目标已经开着时，指令会落进旧对话：粘之前必须新建会话，否则接手方会接着旧上下文
  const paste = j.hinted && j.steps[3]?.d ? j.steps[3].d : j.already && !j.returning ? `在 ${j.already} 新建会话，Ctrl+V 后发送` : 'Ctrl+V 后发送';
  const detail = j.received ? '指令已发出，气泡马上收起' : j.done ? (j.cancelled ? '已停止后续操作，指令仍可复制' : failed ? j.note || '指令已保留，可复制后手动继续' : j.cli ? `已发送给新终端，等待 AI 接手${replaced}${srcLine}${fromLine}` : `${shortProject ? `工作区：${shortProject}\n` : ''}${j.returning ? (j.prefilled ? '增量指令已预填，确认后发送' : '增量交接已复制，请在原会话粘贴发送') : j.prefilled ? '指令已预填，剪贴板也留了一份' : j.draftPresent ? '保留原草稿，指令在剪贴板' : paste}${replaced}${srcLine}${fromLine}`) : j.manualSource ? '请在原 AI 对话粘贴并发送指令' : i === 1 ? `${j.sourceLabel ? `读的是 ${j.sourceLabel}${j.sourceStale ? '（可能不是你正开着的对话）' : ''}；` : ''}${cur && cur.d || '写好后会自动打开目标工具'}` : i === 2 ? (shortProject ? `工作区：${shortProject}` : '正在唤起目标工具') : (j.fallback && beforeAnyOk) ? `${j.fallback}，改让原 AI 写交接（会耗来源额度）` : '连按两下 Esc 可取消';
  const view = { id: j.id, target: j.target, heading, detail, project: j.project || '', step: Math.max(1, i + 1), steps: j.steps.map((x) => x.s), done: j.done, cancelled: j.cancelled, failed, manualSource: !!j.manualSource, canCopy: !!j.text,
    progress: j.done ? undefined : j.progress, autoCloseMs: j.received || (j.cli && j.sent) ? 4000 : j.watching ? 30 * 60000 : undefined };
  const said = JSON.stringify(view); if (said === lastSaid) return; lastSaid = said;
  sendPet('handoff', view);
}
function jobStep(job, i, s, note) {
  if (handoffJob !== job || job.cancelled) return;
  if (i !== null) job.steps[i].s = s;
  if (note !== undefined) job.note = note;
  log('handoff', i, s, note || '');
  pushHandoff();
}
function finishJob(job) {
  if (handoffJob !== job) return;
  job.done = true; for (const x of job.steps) if (x.s === 'run' || x.s === 'wait') x.s = job.cancelled ? 'cancelled' : x.s;
  if (handoffJob !== job) return;
  pushHandoff(); lastHandoffJob = job; handoffJob = null; lastSaid = ''; updateTrayMenu(); escToCancel(false);
  markExternalHandoffBaseline();
}
// Esc 仲裁（只在交接期间占用全局 Esc）：桌宠自己在前台 → 一下就取消；别的应用在前台 → 第一下原样还给它，
// 1 秒内再按一下才算取消交接。还键时先注销热键再补按，稍后重新注册，否则补按的那一下会被自己再截住
let escAt = 0;
function onHandoffEsc() {
  if (!handoffJob) return;
  const now = Date.now();
  if (BrowserWindow.getFocusedWindow() || now - escAt < 1000) { escAt = 0; handoffAction({ action: 'cancel', id: handoffJob.id }); return; }
  escAt = now;
  globalShortcut.unregister('Escape'); winsnap.tapKey(0x1B);
  setTimeout(() => { if (handoffJob) escToCancel(true); }, 60);
}
// 没有 koffi 就还不了键：宁可不占 Esc，只留气泡里的取消按钮；注册失败（被别的程序占用）同样静默
function escToCancel(on) {
  try {
    if (!on) { globalShortcut.unregister('Escape'); escAt = 0; }
    else if (winsnap.available() && !globalShortcut.isRegistered('Escape')) globalShortcut.register('Escape', onHandoffEsc);
  } catch (_) { /* 快捷键不可用 */ }
}
function handoffAction({ action, id } = {}) {
  const job = handoffJob || lastHandoffJob;
  if (!job || job.id !== id) return;
  if (action === 'copy' && job.text) {
    // 外部交接：复制路径 + takeover 提示，方便粘到目标工具
    if (job.external && job.file) {
      const tool = handoffExternal.toolForExternalHandoff(job.file);
      clipboard.writeText(handoff.routerTakeoverPrompt(job.file, { tool, home: os.homedir() }));
    } else clipboard.writeText(job.text);
  }
  if (action === 'mark-returned') {
    if (!job.canMarkReturned || !job.engageId) return;
    try {
      const repoRoot = job.repoRoot || handoff.workspaceOf(job.file) || handoffExternal.repoRootFromBrief(
        handoffExternal.metaFromHandoff(job.file).briefPath,
      ) || '';
      const receipt = handoffExternal.writeReturnReceipt({
        engageId: job.engageId,
        repoRoot,
        host: job.host || '',
      });
      // Suppress re-announce of our own RETURN write; update bubble in place.
      externalHandoffSuppressUntil = Date.now() + 4000;
      try {
        const st = fs.statSync(receipt.handoffFile);
        externalHandoffAt = Math.max(externalHandoffAt || 0, st.mtimeMs);
      } catch (_) { /* ignore */ }
      job.canMarkReturned = false;
      job.returned = true;
      job.target = '已交回';
      const view = handoffExternal.returnedView({ job, receipt, repoRoot });
      lastSaid = JSON.stringify(view);
      setPetVisible(true);
      sendPet('handoff', view);
      if (tray) tray.setToolTip(`Spectretta · 已交回：${job.engageId}`);
      updateTrayMenu();
      log('engage return receipt', receipt.handoffFile, receipt.returnedMarker || '(no repo marker)');
    } catch (e) {
      log('mark-returned failed', e.message);
    }
    return;
  }
  if (action === 'cancel' && job === handoffJob) { job.cancelled = true; job.draftController?.abort(); finishJob(job); }
  if (action === 'close') { job.closed = true; sendPet('cmd', { name: 'hide' }); }
}

const acceptanceRoutes = new Map();

function openAcceptancePanel({ root, id, source = 'pm', reason = '此提醒未提供可直达的管理员会话' }) {
  const project = validProjectRoot(root);
  if (!project || !canUsePm()) return false;
  openProjectPanel({ kind: 'acceptance', root: project, id, source, lane: 'confirm', reason });
  return true;
}

async function openAcceptanceNotice(id) {
  const route = acceptanceRoutes.get(id);
  const root = validProjectRoot(route?.root);
  if (canUsePm() && root) {
    if (route.managerTarget && await launcher.openManagerSession(route.managerTarget)) return { ok: true };
    if (openAcceptancePanel({
      root,
      id: route.ticketId,
      reason: route.managerTarget ? '管理员会话未能打开' : undefined,
    })) return { ok: true };
  }
  return { ok: false, message: '找不到此提醒的项目。请回发起验收的管理员会话查看。' };
}

/** 外部写入 ~/.handoff/latest.txt：只在 sponsor-gate / deliverable-ready / returned 通知，同 engage+kind 只响一次 */
function announceExternalHandoff(latest) {
  if (handoffExternal.isScratchHandoff(latest && latest.file, (file) => handoff.workspaceOf(file))) {
    log('external handoff skip scratch', latest && latest.file);
    return;
  }
  const decision = handoffExternal.decideAnnounce(latest, externalHandoffMemory);
  if (['sponsor-gate', 'deliverable-ready'].includes(decision.phase) && !canUsePm()) return;
  externalHandoffMemory = handoffExternal.rememberAnnounce(externalHandoffMemory, decision, latest);
  if (decision.channel === 'skip') return;

  const repoRoot = handoff.workspaceOf(latest.file) || '';
  const view = handoffExternal.viewFromLatest(latest, handoff.goalOf, { repoRoot });
  view.canOpenPanel = !!view.canOpenPanel && canUsePm();
  if (view.acceptance) {
    const route = view.acceptance;
    delete view.acceptance;
    view.canOpenPanel = !!validProjectRoot(route.root);
    if (view.canOpenPanel) {
      view.acceptanceId = randomUUID();
      acceptanceRoutes.set(view.acceptanceId, route);
      if (acceptanceRoutes.size > 40) acceptanceRoutes.delete(acceptanceRoutes.keys().next().value);
    } else {
      view.detail = '找不到此提醒的项目目录。请回发起验收的管理员会话查看。';
    }
  }
  const note = handoffExternal.notificationFromLatest(latest, handoff.goalOf);
  const tool = handoffExternal.toolForExternalHandoff(latest.file);

  // 交回闭环：无论 channel，都刷新 lastHandoffJob，保证右键「已交回」可用
  lastHandoffJob = {
    id: view.id,
    target: view.target,
    text: handoff.routerTakeoverPrompt(latest.file, { tool, home: os.homedir() }),
    file: latest.file,
    external: true,
    host: tool,
    engageId: view.engageId || '',
    canMarkReturned: !!view.canMarkReturned,
    returned: !!view.returned,
    repoRoot: view.repoRoot || repoRoot || '',
    done: true,
    cancelled: false,
    steps: [{ s: 'ok' }, { s: 'ok' }, { s: 'ok' }, { s: 'ok' }],
    project: view.repoRoot || repoRoot || '',
  };

  if (decision.channel === 'silent') {
    log('external handoff silent', decision.reason, latest.file, 'host', tool);
    return;
  }

  if (decision.channel === 'bubble') {
    setPetVisible(true);
    lastSaid = JSON.stringify(view);
    sendPet('handoff', view);
    if (tray) tray.setToolTip(`Spectretta · 交接更新：${note.body}`);
    updateTrayMenu();
    log('external handoff bubble', decision.reason, latest.file, 'host', tool);
    return;
  }

  // inbox：toast + 合并同 engage 收件箱行 + 气泡
  const nc = config.data.notify || {};
  const quiet = notifyEngine.inQuietHours(nc.quietHours);
  if (nc.toast !== false && !quiet && Notification.isSupported()) {
    try {
      const t = new Notification({ title: note.title, body: note.body, icon: path.join(ASSETS, 'app.ico'), silent: !nc.sound });
      t.on('click', async () => {
        if (view.acceptanceId) {
          const result = await openAcceptanceNotice(view.acceptanceId);
          if (result.ok) return;
          view.detail = result.message;
        }
        setPetVisible(true);
        sendPet('handoff', view);
      });
      t.show();
    } catch (e) { log('external handoff toast', e.message); }
  }
  const draft = {
    id: `ext-h-${decision.key || latest.at}`,
    title: note.title,
    body: note.body,
    kind: 'handoff-external',
    file: latest.file,
    host: tool,
    engageId: view.engageId || '',
    engageKey: decision.key || '',
    phase: decision.phase,
  };
  const up = handoffExternal.upsertHandoffNotification(state.data.notifications, draft);
  state.data.notifications = up.list;
  state.saveSoon();
  sendSettings('notification', up.notification);
  setPetVisible(true);
  lastSaid = JSON.stringify(view);
  sendPet('handoff', view);
  if (tray) tray.setToolTip(`Spectretta · 新交接：${note.body}`);
  updateTrayMenu();
  log('external handoff', decision.reason, latest.file, 'host', tool, view.canMarkReturned ? 'can-return' : '', up.merged ? 'merged' : 'new');
}

function pollExternalHandoff() {
  if (!canUseHandoff()) return;
  const latest = handoff.latest();
  if (!handoffExternal.shouldAnnounce(latest, {
    lastAt: externalHandoffAt,
    busy: !!handoffJob,
    selfWriteUntil: externalHandoffSuppressUntil,
  })) return;
  externalHandoffAt = latest.at;
  announceExternalHandoff(latest);
}

function markExternalHandoffBaseline() {
  const latest = handoff.latest();
  externalHandoffAt = latest?.at || Date.now();
  externalHandoffSuppressUntil = Date.now() + 4000;
}
function transcriptDirs(kind, cfg = config.data) {
  if (kind === 'codex') return [cfg.providers?.find(p => p.type === 'codex' && p.codexHome)?.codexHome || cfg.activity?.codexDir || path.join(homeDir(), '.codex')];
  if (kind === 'cursor') return [cfg.providers?.find(p => p.type === 'cursor' && p.dbPath)?.dbPath || cursorModel.DEFAULT_DB];
  if (kind === 'dsh') return [process.env.DSH_HOME || path.join(homeDir(), '.dsh')];
  if (kind === 'workbuddy') return [(cfg.agents || []).find(a=>a.id==='workbuddy')?.sessionHome || process.env.WORKBUDDY_HOME || path.join(homeDir(), '.workbuddy')];
  if (kind === 'zcode') return [(cfg.activity || {}).zcodeDir || process.env.ZCODE_HOME || path.join(homeDir(), '.zcode')];
  if (kind === 'minimax') return [((AGENT_PRESETS.find((a) => a.id === 'minimax-code') || {}).sessionDb) || path.join(homeDir(), '.minimax', 'v2', 'sqlite', 'runtime-state.sqlite')];
  if (kind === 'qoder') return [((cfg.agents || []).find((a) => a.id === 'qoder' && a.dir) || AGENT_PRESETS.find((a) => a.id === 'qoder') || {}).dir || path.join(homeDir(), '.qoder-cn', 'projects')];
  return activity.detectClaudeDirs(cfg.activity || {});
}
// 桌面目标没法知道用户何时发送：盯新 AI 的对话记录，接手指令出现了就说一声并收起；读不到记录的工具照旧定时收起
function watchReceived(job, targetId, spec) {
  // Cursor 的模型娘可能叫 Claude，但目标工具仍是 cursor，不能去盯 Claude 的记录
  const kind = targetId === 'cursor' ? 'cursor' : handoffApi.KINDS[charOf(targetId) || targetId];
  if (!kind || (kind === 'dsh' && !desktopDraft.isDsh(spec))) return;
  // 指令里已经没有路径了，盯的是这条指令本身：新 AI 的对话记录里出现它，就是用户发出去了
  const check = handoffApi.watchSent(kind, transcriptDirs(kind), job.text);
  job.watching = true; pushHandoff(job);
  const t0 = Date.now();
  const timer = setInterval(() => {
    let hit = false; try { hit = check(); } catch (e) { log('handoff watch', e.message); }
    if (hit && lastHandoffJob === job && !handoffJob && !job.closed) { job.received = true; job.watching = false; pushHandoff(job); log('handoff received'); }
    // 两分钟还没等到发送：ZCode 的旧草稿聊天会绑死临时工作区，任何消息都报「发送失败」且桌宠看不见，
    // 必须主动告诉用户出路（新建会话），而不是静默等到 30 分钟超时
    if (!hit && !job.hinted && Date.now() - t0 > 2 * 60000) {
      job.hinted = true;
      job.steps[3].d = kind === 'zcode' ? '若发送失败，点 + 新建会话，再粘贴发送' : '还没等到发送，请确认指令已发出';
      pushHandoff(job);
    }
    if (hit || handoffJob || lastHandoffJob !== job || job.closed || Date.now() - t0 > 30 * 60000) clearInterval(timer);
  }, 3000);
}

// 一键交接：让来源 AI 写 HANDOFF → 等 latest.txt 更新 → 在项目目录打开目标工具 → 粘贴接手指令
// targetWaitMs / launchTimeoutMs / sourceTimeoutMs 有生产默认值；测试可注入短值验证超时路径。
async function runHandoff(targetId, spec, src, pin, { direct = false, summaryOnly = false, model = '', targetWaitMs = 60000, launchTimeoutMs = 20000, sourceTimeoutMs = 8000 } = {}) {
  if (!canUseHandoff()) return;
  if (handoffJob) { lastSaid = ''; pushHandoff(); return; }
  // 终端能自动粘贴。Codex / Cursor 用官方深链预填，等人确认后才发送。其余桌面应用打开工作区后由用户粘贴。
  const cli = /cli$/.test(spec.kind);
  const job = handoffJob = { id: ++handoffSerial, target: spec.label, cli, direct, model: MODEL_ID_RE.test(model) ? model : '', workspace: launcher.supportsWorkspace(spec), cancelled: false, done: false, sent: false, text: src && !direct ? handoff.writePrompt(handoffSourceKey(src)) : '', note: '',
    title: direct ? `直接接手 → ${spec.label}` : summaryOnly ? `DS 总结后接手 → ${spec.label}` : `交接 → ${spec.label}`,
    steps: direct
      ? [{ t: '认来源会话', s: 'wait' }, { t: '定位工作区', s: 'wait' }, { t: cli ? '启动目标终端' : '打开目标工具', s: 'wait' }, { t: cli ? '发送接手指令' : '指令放进剪贴板', s: 'wait' }]
      : [{ t: '让 AI 写交接', s: src ? 'wait' : 'skip' }, { t: '等交接文件', s: src ? 'wait' : 'skip' }, { t: cli ? '启动目标终端' : '打开目标工具', s: 'wait' }, { t: cli ? '发送接手指令' : '指令放进剪贴板', s: 'wait' }] };
  pushHandoff(); updateTrayMenu(); escToCancel(true);
  const sourceId = src && handoffSourceKey(src);
  const sourceSession = file => {
    if (!sourceId || !file) return null;
    try { return launchTargets().filter(t => t.id === sourceId).map(t => handoffReturn.sessionOf(sourceId, file, t.spec)).find(Boolean) || null; }
    catch (_) { return null; }
  };
  if (pin && pin.kind === handoffApi.KINDS[sourceId]) job.routeSource = sourceSession(pin.file);
  let ws = '', returnSession = null;
  try {
    if (summaryOnly && (!src || !quipsKey() || !handoffApi.KINDS[handoffSourceKey(src)])) { jobStep(job, 0, 'fail', 'DS 总结需要可读的来源会话和 DeepSeek Key；可改用直接接手'); return; }
    if (direct) {
      // 直接转接：不整理、不写文件，只把「来源会话指针」交给目标 AI，由它自己读记录开工
      const srcKind = src && handoffApi.KINDS[handoffSourceKey(src)];
      if (!src || !srcKind) { jobStep(job, 0, 'fail', src ? '这个来源读不到会话记录，请改用普通交接' : '没找到正在用的 AI 窗口，请先用普通交接'); return; }
      jobStep(job, 0, 'run');
      const scanned = await handoffSessionPointer(srcKind, transcriptDirs(srcKind), src.title, pin && pin.kind === srcKind ? pin.file : undefined, sourceTimeoutMs);
      if (job.cancelled) return;
      if (scanned.timedOut) { jobStep(job, 0, 'fail', `读取来源会话超过 ${Math.round(sourceTimeoutMs / 1000)} 秒，请重试或改用普通交接；指令仍可复制`); return; }
      const p = scanned.pointer;
      if (!p || !p.ref) { jobStep(job, 0, 'fail', '没找到来源会话记录'); return; }
      job.routeSource = sourceSession(p.ref);
      if (job.routeSource && p.project) job.routeSource.projectRoot = p.project;
      jobStep(job, 0, 'ok');
      jobStep(job, 1, 'run');
      const isDirectory = value => { try { return !!value && fs.statSync(value).isDirectory(); } catch (_) { return false; } };
      const sourceKey = handoffApi.referenceKey ? handoffApi.referenceKey(p.ref) : p.ref;
      const remembered = (state.data.handoffWorkspaces || []).find(row => (row.key || (handoffApi.referenceKey?handoffApi.referenceKey(row.ref):row.ref)) === sourceKey);
      ws = isDirectory(p.project) ? p.project : isDirectory(remembered?.project) ? remembered.project : '';
      job.routeWorkspace = ws;
      if (job.routeSource && ws) job.routeSource.projectRoot = ws;
      if(ws) {
        state.data.handoffWorkspaces = [{ref:p.ref,key:sourceKey,project:ws}, ...(state.data.handoffWorkspaces || []).filter(row=>(row.key || (handoffApi.referenceKey?handoffApi.referenceKey(row.ref):row.ref))!==sourceKey)].slice(0,80);
        state.saveSoon();
      }
      log('direct workspace',srcKind,ws||'(locate in receiving AI)',sourceKey);
      let ref = p.ref;
      if (spec.kind === 'wsl-cli') {
        const m = /^(zcode|cursor|minimax|qoder):(.+?)(?:#([^#]+))?$/.exec(ref);
        const sourcePath = m ? m[2] : ref;
        for (const file of [sourcePath, ws].filter(Boolean)) {
          const unc = /^\\\\wsl(?:\.localhost|\$)\\([^\\]+)/i.exec(file);
          if ((unc && unc[1].toLowerCase() !== String(spec.distro || '').toLowerCase()) || !handoff.toWslPath(file).startsWith('/')) {
            throw new Error('当前 WSL 发行版无法访问来源路径');
          }
        }
        ref = m ? m[1] + ':' + handoff.toWslPath(sourcePath) + (m[3] ? '#' + m[3] : '') : handoff.toWslPath(ref);
      }
      job.handoffPath = ref;
      let reader = app.isPackaged ? path.join(process.resourcesPath, 'app.asar.unpacked', 'src', 'main', 'session-reader.js') : path.join(__dirname, 'session-reader.js');
      if (spec.kind === 'wsl-cli') reader = handoff.toWslPath(reader);
      job.text = handoff.takeoverPrompt(null, { project: path.basename(ws), tool: targetId, from: ref, reader, workspace: ws ? (spec.kind === 'wsl-cli' ? handoff.toWslPath(ws) : ws) : '', locateWorkspace:!ws });
      job.steps[1].d = ws ? path.basename(ws) : '接手 AI 自动定位，不要求选目录';
      job.project = launcher.supportsWorkspace(spec) ? path.basename(ws) : '';
      returnSession = ws ? handoffReturn.find(state.data.handoffReturns, ws, targetId, sourceId, spec) : null;
      jobStep(job, 1, 'ok', '');
    }
    if (!direct) {
    const lastHandoff = handoff.latest();
    let file = lastHandoff && lastHandoff.file;
    // 没找到来源窗口时用的是「上一次交接」的文件——把是哪个项目说出来，别让人以为是自己这个项目
    if (!src) job.fromLatest = file ? path.basename(path.dirname(file)) : '';
    // 来源是 Claude 且有 DeepSeek Key：桌宠自己读对话记录交给 DeepSeek 整理，不耗来源工具额度；失败再退回让来源 AI 写
    let viaApi = false;
    const srcKind = src && quipsKey() && handoffApi.KINDS[handoffSourceKey(src)];
    // 用户以为在用「省额度」的新流程，实际退回了老流程时必须让他看见原因，不能悄悄扣额度
    if (src && !srcKind) {
      job.fallback = !quipsKey() ? '没有可用的 DeepSeek Key' : `${handoffSourceName(src)} 的对话记录读不到`;
      log('handoff api skipped', job.fallback); pushHandoff();
    }
    if (srcKind) {
      job.viaApi = true; job.steps[0].t = '读对话记录'; job.steps[1].t = 'DeepSeek 整理'; jobStep(job, 0, 'run');
      let tick = null;
      try {
        // 会话记录先交给后台进程读：Cursor 的 700 MB state.vscdb / WSL 目录都可能在主线程卡数秒。
        // 超时直接出错误气泡；失败则回落到原流程（让来源 AI 自己写），不静默冒充成功。
        let prepared = null;
        const scanner = typeof sessionScan !== 'undefined' ? sessionScan : null;
        if (scanner && typeof scanner.prepare === 'function') {
          const prep = await scanner.prepare({ kind: srcKind, dirs: transcriptDirs(srcKind), title: src.title, session: pin && pin.kind === srcKind ? pin.file : undefined }, { timeoutMs: sourceTimeoutMs });
          if (job.cancelled) return;
          if (prep && prep.timedOut) { jobStep(job, 0, 'fail', `读取来源会话超过 ${Math.round(sourceTimeoutMs / 1000)} 秒，请重试或改用普通交接；指令仍可复制`); return; }
          if (prep && prep.prepared) prepared = prep.prepared;
        }
        const q = config.data.quips || {};
        file = await handoffApi.run({ kind: srcKind, dirs: transcriptDirs(srcKind), winTitle: src.title, session: pin && pin.kind === srcKind ? pin.file : undefined, prepared, api: { apiKey: quipsKey(), baseUrl: q.baseUrl, model: q.model }, chat: handoffModel.chat, request: (url, options) => {
            if (!canUseHandoff()) throw new Error('Spectretta Relay已停用');
            return modelRequest(url, options);
          },
          history: state.data.handoffTimings,
          onTiming: sample => { if (!job.cancelled) { state.data.handoffTimings = [...(state.data.handoffTimings || []), sample].slice(-24); state.saveSoon(); } },
          onPhase: phase => { job.phase = phase; },
          onRead: (root, meta) => {
            job.routeSource = sourceSession(meta && meta.transcript);
            if (job.routeSource && root) job.routeSource.projectRoot = root;
            job.estimate = meta && meta.estimate;
            // 气泡里带上「读的是哪个对话、多久没动过」：Codex 可能取到别的线程，用户能当场取消
            const L = (meta && meta.label) || {};
            const lbl = L.name ? `《${L.name}》${L.age ? ' · ' + L.age : ''}${L.fresh ? ' · ' + L.fresh : ''}` : '';
            job.sourceLabel = lbl; job.sourceName = L.name || '';
            // 十分钟没动过就基本不可能是你眼下正在用的对话，直接说出来
            job.sourceStale = L.minutes !== null && L.minutes !== undefined && L.minutes >= 10;
            job.steps[0].d = [root ? path.basename(root) : '没认出项目', lbl].filter(Boolean).join(' ');
            jobStep(job, 0, 'ok'); jobStep(job, 1, 'run');
            // 模型不报进度：按经验时长估一个只涨不满的条，加秒数，让人知道没卡住
            const t0 = Date.now();
            job.steps[1].d = handoffEstimate.status(job.estimate, 0);
            pushHandoff();
            tick = setInterval(() => { const sec = Math.round((Date.now() - t0) / 1000); job.progress = job.estimate ? Math.min(0.95, sec / (sec + job.estimate.seconds)) : undefined; job.steps[1].d = handoffEstimate.status(job.estimate, sec, job.phase || '整理'); pushHandoff(); }, 1000);
          },
          // 覆盖 old HANDOFF.md 之前先记下来：替换了几行、备份到哪，收尾时写进气泡
          onWrite: (info) => {
            job.replaced = info.prevLines; job.backup = info.backup;
            job.steps[1].d = info.prevLines ? `替换 ${info.prevLines} 行旧版，已备份` : '';
          } });
        clearInterval(tick); job.progress = undefined;
        if (job.cancelled) return;
        log('handoff api wrote', file);
        // 攒太多的旧交接文件挪去 backups/pruned，不删、不碰 HANDOFF.md
        const pruned = handoffApi.pruneOldHandoffs ? handoffApi.pruneOldHandoffs(path.dirname(file)) : [];
        if (pruned.length) log('handoff pruned', pruned.join(', '));
        job.steps[1].d = job.replaced ? `替换 ${job.replaced} 行旧版，已备份` : path.basename(path.dirname(file));
        jobStep(job, 1, 'ok', ''); viaApi = true;
      } catch (e) {
        clearInterval(tick); job.progress = undefined; job.viaApi = false;
        if (job.cancelled) return;
        if (e.code === 'SOURCE_SELECTION_REQUIRED') { jobStep(job, 0, 'fail', e.message); return; }
        log('handoff api failed', e.message);
        if (summaryOnly) { jobStep(job, 1, 'fail', 'DS 总结失败：' + String(e.message || '调用失败').split('\n')[0].slice(0,100) + '；可改用直接接手'); return; }
        job.fallback = String(e.message || '调用失败').split('\n')[0].slice(0, 60);
        job.steps[0] = { t: '让 AI 写交接', s: 'wait', d: 'API 没成功，改让 AI 写' }; job.steps[1] = { t: '等交接文件', s: 'wait' };
        pushHandoff();
      }
    }
    if (src && !viaApi) {
      const before = (handoff.latest() || {}).at || 0;
      // 读不到记录的工具，只能等它自己写文件；没有本地记录的 IDE（Cursor/Trae 等）多半等不到，少等一会儿早点报错
      const canRead = !!(srcKind && handoffApi.KINDS[handoffSourceKey(src)]);
      const waitMs = canRead ? 20 * 60000 : 8 * 60000;
      jobStep(job, 0, 'run');
      const sent = await pasteTo(src.hwnd, job.text, () => job.cancelled);
      if (job.cancelled) return;
      if (sent) jobStep(job, 0, 'ok');
      else { job.manualSource = true; jobStep(job, 0, 'wait'); }
      jobStep(job, 1, 'run');
      const t0 = Date.now();
      const done = await waitFor(() => {
        const l = handoff.latest(); if (l && l.at > before) return l;
        const m = Math.floor((Date.now() - t0) / 60000); job.steps[1].d = m ? `已等 ${m} 分钟（最多 ${waitMs / 60000}）` : ''; pushHandoff();
        return null;
      }, waitMs, job, 2000);
      if (job.cancelled) return;
      if (!done) { jobStep(job, 1, 'fail', `${waitMs / 60000} 分钟没等到交接完成` + (canRead ? '' : '（这类工具读不到记录，建议换成 Claude/Codex/DSH/WorkBuddy 当来源）')); return; }
      file = done.file; job.manualSource = false; job.steps[0].s = 'ok'; job.steps[1].d = path.basename(path.dirname(file)); jobStep(job, 1, 'ok', '');
    }
    if (!file) { jobStep(job, 2, 'fail', '没有交接文件'); return; }
    ws = handoff.workspaceOf ? handoff.workspaceOf(file) : path.dirname(file);
    if (!ws) {
      const picked = await dialog.showOpenDialog(petWin, { title: '未识别项目目录，请选择本次交接的实际工作区', properties: ['openDirectory'] });
      if (job.cancelled || picked.canceled || !picked.filePaths?.[0]) { jobStep(job, 2, 'fail', '未选择实际工作区，已停止转接'); return; }
      ws = picked.filePaths[0];
      file = handoff.placeInWorkspace(file, ws);
    }
    job.routeWorkspace = ws;
    returnSession = handoffReturn.find(state.data.handoffReturns, ws, targetId, sourceId, spec);
    job.project = launcher.supportsWorkspace(spec) ? path.basename(ws) : '';
    // 指令只写技能命令 + 任务名，具体读哪个文件由 takeover 技能自己找（见 skills/takeover/SKILL.md）
    const shown = (f, base) => {
      const rel = handoff.shortPath ? handoff.shortPath(f, base) : f;
      return spec.kind === 'wsl-cli' ? handoff.toWslPath(rel).replace(/\\/g, '/') : rel;
    };
    job.handoffPath = spec.kind === 'wsl-cli' ? handoff.toWslPath(file) : file;
    job.text = handoff.takeoverPrompt(job.handoffPath, { project: path.basename(ws), goal: handoff.goalOf ? handoff.goalOf(file) : '', session: job.sourceName, tool: targetId });
    // 回原会话时 AI 的工作目录是那个会话自己的目录（桌面版按线程，CLI 按项目目录），相对路径按它算
    if (returnSession) { job.text = handoffReturn.prompt(shown(file, job.cli ? ws : (returnSession.cwd || ws)), { project: path.basename(ws), goal: handoff.goalOf ? handoff.goalOf(file) : '', session: job.sourceName, tool: targetId }); job.returning = true; }
    }
    await clipboard.writeText(job.text);
    if (job.cancelled) return;
    job.steps[2].d = launcher.supportsWorkspace(spec) ? (ws ? `工作区 ${path.basename(ws)}` : '由接手 AI 从来源记录定位工作区') : '不支持指定工作区';
    jobStep(job, 2, 'run');
    if (!cli) {
      // 桌面应用已经开着时，再启动只会把它唤到前台而不是新开对话：接手指令会落进旧对话，
      // 目标 AI 就照着旧上下文（甚至旧 HANDOFF）开工。先在气泡里说清楚要新建会话。
      // Codex 走 codex://threads/new 本来就会新开线程，不用提示。
      let already = null;
      if (!returnSession && spec.kind === 'app') { try { already = (await launcher.isRunning(spec)) ? spec.label : null; } catch (_) { already = null; } }
      if (already) job.already = already;
      const launchTimeout = { ok: false, message: `启动 ${spec.label} 超过 ${Math.round(launchTimeoutMs / 1000)} 秒，指令在剪贴板` };
      let r = await withTimeout(launchFor(targetId, spec, { cwd: direct&&!ws?null:ws, prompt: job.text, session: returnSession, handoff: true, model: job.model }), launchTimeoutMs, launchTimeout);
      if (!r.ok && returnSession && !job.cancelled) {
        job.returning = false;
        if (!direct) job.text = handoff.takeoverPrompt(job.handoffPath, { project: path.basename(ws), tool: targetId });
        await clipboard.writeText(job.text);
        if (job.cancelled) return;
        r = await withTimeout(launchFor(targetId, spec, { cwd: ws, prompt: job.text, handoff: true, model: job.model }), launchTimeoutMs, launchTimeout);
      }
      if (job.cancelled) return;
      if (!r.ok) { jobStep(job, 2, 'fail', r.message || '工具没打开，指令在剪贴板'); return; }
      job.prefilled = !!r.draftPrepared;
      if (desktopDraft.isDsh(spec)) {
        job.fillingDraft = true;
        jobStep(job, 2, 'ok'); job.steps[3].t = '填入接手指令'; jobStep(job, 3, 'run');
        const window = await waitFor(() => handoffScanFind('.', path.basename(spec.target || 'DSH Desktop.exe')), 12000, job, 300, sec => { if (sec && sec % 4 === 0) { job.steps[3].d = `已等 ${sec} 秒（最多 12）`; pushHandoff(); } });
        if (job.cancelled) return;
        if (window && winsnap.bringToFront(window.hwnd)) {
          job.draftController = new AbortController();
          const draft = await desktopDraft.prefillDsh({ hwnd: window.hwnd, workspace: ws, prompt: job.text, signal: job.draftController.signal, spec });
          if (job.cancelled) return;
          job.prefilled = draft.prefilled; job.prefillLabel = 'DSH'; job.draftPresent = draft.code === 'draft-present';
          log('handoff DSH draft', draft.code, 'workspaceVerified', draft.workspaceVerified === true);
          if (!draft.workspaceVerified) {
            jobStep(job, 3, 'fail', draft.code === 'workspace-unregistered' ? 'DSH 工作区未注册或名称重复，请在 DSH 添加本项目后重试；指令已保留在剪贴板' : '未确认 DSH 已切到目标工作区，请先手动选择本项目；指令已保留在剪贴板');
            return;
          }
        } else {
          jobStep(job, 3, 'fail', '未找到可操作的 DSH 窗口，指令已保留在剪贴板');
          return;
        }
      }
      jobStep(job, 2, 'ok'); jobStep(job, 3, 'ok', job.prefilled && !desktopDraft.isDsh(spec) ? '请在确认框里发送' : 'Ctrl+V 粘贴接手指令');
      return;
    }
    // 等新开终端里的 Claude 起来（标题变成 Claude Code）
    const existing = new Set((await handoffScanTitled()).map((w) => w.hwnd));
    // 自定义 agent（pi 等）以 agent id 为准：charOf('pi') 返回它的模型角色，拿去比对目标 id 永远不相等
    const routed = (w) => { const c = activity.routeForWindow(w, config.data.activity, config.data.providers, agents()); if (!c) return false; return agents().some((a) => a.id === targetId) ? c === targetId : (charOf(c) || c) === targetId; };
    const findTarget = async () => (await handoffScanTitled()).find((w) => routed(w) && w.hwnd !== (src && src.hwnd) && w.hwnd !== ownHwnd() && !existing.has(w.hwnd));
    const r = await withTimeout(launchFor(targetId, spec, { cwd: direct&&!ws?null:ws, session: returnSession, handoff: true, model: job.model }), launchTimeoutMs, { ok: false, message: `启动 ${spec.label} 超过 ${Math.round(launchTimeoutMs / 1000)} 秒，指令在剪贴板` });
    if (job.cancelled) return;
    if (!r.ok) { jobStep(job, 2, 'fail', r.message || '终端没打开，指令在剪贴板'); return; }
    const win = await waitFor(findTarget, targetWaitMs, job, 1000, sec => {
      if (sec && sec % 5 === 0) { job.steps[2].d = `已等 ${sec} 秒（最多 ${Math.round(targetWaitMs / 1000)}）`; pushHandoff(); }
    });
    if (job.cancelled) return;
    if (!win) { jobStep(job, 2, 'fail', `${Math.round(targetWaitMs / 1000)} 秒没等到目标窗口，指令在剪贴板`); return; }
    jobStep(job, 2, 'ok'); jobStep(job, 3, 'run');
    await sleep(2500); // 等 Claude 输入框就绪
    if (job.cancelled) return;
    if (await pasteTo(win.hwnd, job.text, () => job.cancelled)) { job.sent = true; jobStep(job, 3, 'ok', '交接完成'); }
    else jobStep(job, 3, 'fail', '切不过去：指令在剪贴板，请 Ctrl+V 发送');
  } catch (e) { job.error = true; log('handoff failed', e.message); jobStep(job, null, null, '出错：' + e.message); }
  finally {
    if (!job.cancelled && !job.error && job.routeSource && job.routeWorkspace && !job.steps.some(x => x.s === 'fail' || x.s === 'wait' || x.s === 'run')) {
      state.data.handoffReturns = handoffReturn.remember(state.data.handoffReturns, job.routeWorkspace, job.routeSource, targetId);
      state.saveSoon();
    }
    finishJob(job);
    if (!job.cancelled && !job.error && !job.sent && job.handoffPath && !job.steps.some((x) => x.s === 'fail')) watchReceived(job, targetId, spec);
  }
}
// —— 交接异步助手：都放在 runHandoff 之后（函数声明会提升），这样单测按
// 「async function runHandoff」切片加载时，超时/降级逻辑也在同一段脚本里。——
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 交接相关的窗口枚举统一走带超时的 utilityProcess；纯 Node/单测没有注入时退回 winsnap。
async function handoffScanTitled(timeoutMs = 6000) {
  const scanner = typeof windowScan !== 'undefined' ? windowScan : null;
  if (scanner && typeof scanner.titledWindows === 'function') {
    const list = await scanner.titledWindows({ timeoutMs, fallback: [] });
    return Array.isArray(list) ? list : [];
  }
  try { return winsnap.titledWindows(); } catch (_) { return []; }
}
async function handoffScanFind(pattern, processName, timeoutMs = 6000) {
  const scanner = typeof windowScan !== 'undefined' ? windowScan : null;
  if (scanner && typeof scanner.findWindow === 'function') return scanner.findWindow(pattern, processName, { timeoutMs, fallback: null });
  try { return winsnap.findWindow(pattern, processName); } catch (_) { return null; }
}
async function handoffScanForeground(timeoutMs = 3000) {
  const scanner = typeof windowScan !== 'undefined' ? windowScan : null;
  if (scanner && typeof scanner.foregroundWindow === 'function') return scanner.foregroundWindow({ timeoutMs, fallback: null });
  try { return winsnap.foregroundWindow(); } catch (_) { return null; }
}
// 来源会话读取同样有上限：Cursor 的 state.vscdb 再大也只卡 worker，主进程拿到 timeout 标记后出错误气泡。
async function handoffSessionPointer(kind, dirs, title, session, timeoutMs = 8000) {
  const scanner = typeof sessionScan !== 'undefined' ? sessionScan : null;
  if (scanner && typeof scanner.pointer === 'function') {
    const r = await scanner.pointer({ kind, dirs, title, session }, { timeoutMs });
    if (!r || r.failed) return { pointer: null, timedOut: !!(r && r.timedOut), error: r && r.error };
    return { pointer: r.pointer || null };
  }
  try { return { pointer: handoffApi.sessionPointer(kind, dirs, title, session) }; } catch (e) { return { pointer: null, error: e.message }; }
}
// 目标等待：每次探测都是异步的（窗口枚举有自己的超时），整体也有上限；
// onTick 用来把「已等 N 秒」写进气泡，避免看起来像卡死。
async function waitFor(fn, ms, job, step = 1000, onTick = null) {
  const started = Date.now();
  for (;;) {
    if (job.cancelled) return null;
    let value = null;
    try { value = await fn(); } catch (_) { value = null; }
    if (value) return value;
    const elapsed = Date.now() - started;
    if (elapsed >= ms) return null;
    if (onTick) { try { onTick(Math.floor(elapsed / 1000)); } catch (_) { /* 气泡更新失败不影响等待 */ } }
    await sleep(Math.min(Math.max(1, step), ms - elapsed));
  }
}
// 目标启动本身也必须有时限：spawn/事件回调丢一次不能把整个交接挂住。
function withTimeout(promise, ms, fallback) {
  let timer = null;
  return Promise.race([
    Promise.resolve(promise).catch((e) => ({ ok: false, message: e && e.message ? e.message : String(e) })),
    new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), Math.max(1, ms)); }),
  ]).finally(() => { if (timer) { try { clearTimeout(timer); } catch (_) { /* 单测上下文可能没有 clearTimeout */ } } });
}
// 复制并发到指定窗口；切不到前台就只留在剪贴板，绝不往别的窗口按键
async function pasteTo(hwnd, text, stopped = () => false) {
  if (stopped()) return false;
  await clipboard.writeText(text);
  if (stopped()) return false;
  if (!winsnap.bringToFront(hwnd)) return false;
  await sleep(400);
  const foreground = await handoffScanForeground(1000);
  if (stopped() || (foreground || {}).hwnd !== hwnd) return false;
  return winsnap.pasteKeys(true, hwnd, stopped);
}
function launchCurrent() { if (!canUseHandoff() && !canUsePm()) return openSettings('providers'); launchFor(launchCharacterFor(currentCharacter || resolveCharacter())); }

function setAppearance(patch) {
  const before = { ...config.data.appearance };
  Object.assign(config.data.appearance, patch);
  config.saveSoon();
  if (petWin) {
    if (patch.scale !== undefined && patch.scale !== before.scale) {
      const { width, height } = winSizeForScale(patch.scale);
      const b = petWin.getBounds();
      // 以角色所在角为固定点缩放（右下 / 左下）
      const flip = config.data.layout && config.data.layout.snapped && config.data.layout.snapped.h === 'left';
      petWin.setBounds({ x: flip ? b.x : b.x + b.width - width, y: b.y + b.height - height, width, height });
      setTimeout(() => settle(), 200);
    }
    if (patch.alwaysOnTop !== undefined) petWin.setAlwaysOnTop(!!patch.alwaysOnTop, 'screen-saver');
    if (patch.opacity !== undefined) petWin.setOpacity(Math.max(0.25, Math.min(1, Number(patch.opacity) || 1)));
  }
  if (patch.charRailOn !== undefined || patch.charRailMode !== undefined) syncCharRail();
  updateTrayMenu();
  pushData();
}

function startupLnk(name = 'Spectretta') {
  return path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', name + '.lnk');
}
function ownedStartupLinks() {
  return ['Spectretta', 'ToolPerch', 'AI桌宠', EDITION.oldName].map(startupLnk).filter(file => {
    try {
      const link = shell.readShortcutLink(file);
      if (path.relative(path.dirname(process.execPath), path.dirname(link.target)) !== '') return false;
      return app.isPackaged
        ? ['spectretta.exe', 'toolperch.exe', 'ai 桌宠.exe', 'ai桌宠.exe'].includes(path.basename(link.target).toLowerCase())
        : path.relative(link.target, process.execPath) === '' && link.args === '"' + ROOT + '"';
    } catch { return false; }
  });
}
function setAutostart(on) {
  try {
    const links = ownedStartupLinks();
    const current = startupLnk();
    if (on) {
      if (fs.existsSync(current) && !links.includes(current)) throw new Error('同名启动项已被其他安装使用');
      if (!shell.writeShortcutLink(current, 'create', { target: process.execPath,
        args: app.isPackaged ? '' : '"' + ROOT + '"', cwd: app.isPackaged ? path.dirname(process.execPath) : ROOT,
        icon: app.isPackaged ? process.execPath : path.join(ASSETS, 'app.ico'), iconIndex: 0 })) throw new Error('无法写入启动项');
    }
    for (const file of links) if (!on || file !== current) fs.unlinkSync(file);
    config.data.autostart = !!on;
    config.saveSoon();
  } catch (e) { log('autostart failed', e.message); }
  updateTrayMenu();
}

// ---------- IPC ----------
ipcMain.on('pet:ready', () => {
  petReady = true;
  petBubbleState = { open: false, mode: '' };
  pushData();
  // 桌宠重载时同步一次让位状态：值守条可能已经开着悬停卡/事件泡。
  sendPetOverlay();
  for (const n of pendingNotices.splice(0)) sendPet('notify', n);
  petPointer?.sample();
});
ipcMain.on('pet:box', (e, box) => {
  const prev = petBox; petBox = box;
  if (pendingSettle && !drag && !!box.flipped === !!pendingSettle.flip) {
    // 镜像的瞬间角色在窗口里换了边：把窗口反向挪同样的距离，角色在屏幕上原地不动，然后再滑向吸附点
    const r = pendingSettle; pendingSettle = null;
    const b = petWin.getBounds(); movePet(b.x + prev.x - box.x, b.y + prev.y - box.y);
    finishSettle(r);
  } else if (boxReceived && petWin && !drag && !pendingSettle && !!prev.flipped === !!box.flipped && (prev.x !== box.x || prev.y !== box.y || prev.w !== box.w || prev.h !== box.h)) {
    // 换立绘或胖瘦时保留原来的贴边落点，避免透明边距差异把角色挤出屏幕。
    const b = petWin.getBounds();
    const old = { x: b.x + prev.x, y: b.y + prev.y, width: prev.w, height: prev.h };
    const wa = areaFor(displayFor(old));
    const sn = config.data.layout.snapped || {};
    let x = b.x + prev.x - box.x, y = b.y + prev.y + prev.h - box.y - box.h;
    if (!attach && sn.h === 'left') x = wa.x - box.x;
    else if (!attach && sn.h === 'right') x = wa.x + wa.width - box.x - box.w;
    else if (attach && attach.mode === 'left') x = b.x + prev.x + prev.w - box.x - box.w;
    if (!attach && sn.v === 'top') y = wa.y - box.y;
    else if (!attach && sn.v === 'bottom') y = wa.y + wa.height - box.y - box.h;
    const safe = geometry.clampPosition({ x: x + box.x, y: y + box.y, width: box.w, height: box.h }, wa);
    x = safe.x - box.x; y = safe.y - box.y;
    movePet(x, y);
    config.data.layout.x = Math.round(x); config.data.layout.y = Math.round(y); config.saveSoon();
    if (attach) startAttachLoop();
  }
  if (!boxReceived) {
    boxReceived = true;
    // 透明边距或立绘尺寸变化后，启动时也按保存的吸附边恢复，而非保留旧窗口坐标造成空隙。
    const rect = petRect(), area = areaFor(displayFor(rect)), sn = config.data.layout.snapped || {};
    let x = rect.x, y = rect.y;
    if (sn.h === 'left') x = area.x;
    if (sn.h === 'right') x = area.x + area.width - rect.width;
    if (sn.v === 'top') y = area.y;
    if (sn.v === 'bottom') y = area.y + area.height - rect.height;
    movePet(x - box.x, y - box.y);
    ensureOnScreen();
  }
  updateCharRailPosition(true);
  petPointer?.sample();
});
ipcMain.on('mouse:ignore', (e, ignore) => {
  if (!petPointer?.update(e.sender, ignore)) return;
  markUserInteract();
  // 鼠标进到桌宠上：趁还没点，让后台先扫会话、主进程备好工具列表
  if (canUseHandoff() && !handoffJob) setImmediate(() => { try { sessionsFor(currentHandoffSource()); launchTargets(); } catch (_) { /* 右键时再扫 */ } });
});
ipcMain.on('drag:start', (e, pt) => { if (!petWin) return; markUserInteract(); stopAnimation(); closePanel(); const b = petWin.getBounds(); drag = { sx: pt.x, sy: pt.y, wx: b.x, wy: b.y }; attach = null; pendingSettle = null; clearInterval(attachTimer); });
ipcMain.on('drag:move', (e, pt) => { if (!petWin || !drag) return; movePet(drag.wx + pt.x - drag.sx, drag.wy + pt.y - drag.sy); });
ipcMain.on('drag:end', () => { if (!petWin) return; drag = null; settle(); petPointer?.sample(); });
// ---------- 自绘右键菜单（T-105） ----------
// 会话列表要扫 transcript（每种工具几十~上百 ms），右键按下时先建好模型与隐藏窗口，松开直接显示，跟左键一样跟手。
let preparedPetMenu = null; // { groups, clicks, at }
let petMenuWin = null;
let petMenuClicks = null; // id -> click 动作表（每次打开重建）
let petMenuLoaded = false; // 渲染端已 load（did-finish-load）
let petMenuAnchor = null; // 屏幕坐标锚点 { x: 右缘, left: 左缘, y: 1/4 高度 }
let petMenuGroups = null; // 待渲染端就绪后发送的模型分组
let petMenuColors = null; // 待渲染端就绪后发送的角色调色板（每次打开重写）
let petMenuBlurTimer = null; // 关闭宽限 120ms
let petMenuFallbackTimer = null; // 渲染端 800ms 未就绪回落原生菜单

function destroyPetMenu() {
  if (petMenuBlurTimer) { clearTimeout(petMenuBlurTimer); petMenuBlurTimer = null; }
  if (petMenuFallbackTimer) { clearTimeout(petMenuFallbackTimer); petMenuFallbackTimer = null; }
  petMenuClicks = null; petMenuAnchor = null; petMenuGroups = null; petMenuColors = null;
  const win = petMenuWin; petMenuWin = null; petMenuLoaded = false;
  if (win && !win.isDestroyed()) win.destroy();
}
// 极慢机器 / 建窗失败时回落到原有原生菜单，保证右键永远有反应
function fallbackPetMenuPopup(pt) {
  if (!petWin) return;
  const c = screen.getCursorScreenPoint(), b = petWin.getBounds();
  const at = pt && Number.isFinite(pt.x) && Number.isFinite(pt.y) ? { x: Math.round(pt.x), y: Math.round(pt.y) } : { x: c.x - b.x, y: c.y - b.y };
  if (pt && Number.isFinite(pt.left)) {
    const wa = screen.getDisplayMatching(b).workArea;
    if (wa.x + wa.width - (b.x + at.x) < 260) at.x = Math.round(pt.left) - 260;
  }
  Menu.buildFromTemplate(petMenuTemplate()).popup({ window: petWin, ...at });
}
function ensurePetMenuWindow() {
  if (petMenuWin && !petMenuWin.isDestroyed()) return petMenuWin;
  const win = new BrowserWindow({
    width: 200, height: 200, x: -10000, y: -10000,
    transparent: true, frame: false, resizable: false, skipTaskbar: true, hasShadow: false,
    alwaysOnTop: true, show: false, focusable: true, backgroundColor: '#00000000',
    title: 'Spectretta · 菜单',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false, spellcheck: false },
  });
  win.setMenu(null);
  win.setAlwaysOnTop(true, 'screen-saver', 3);
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false });
  win.webContents.on('console-message', (ev) => {
    const { level, message, lineNumber, sourceId } = ev;
    if ((level !== 'info' && level !== 'debug') || process.env.AIPET_DEBUG) log('[petmenu]', message, sourceId ? `(${path.basename(String(sourceId))}:${lineNumber})` : '');
  });
  win.webContents.on('render-process-gone', () => destroyPetMenu());
  win.on('blur', () => {
    if (petMenuBlurTimer) clearTimeout(petMenuBlurTimer);
    petMenuBlurTimer = setTimeout(() => { if (petMenuWin === win && !win.isDestroyed()) destroyPetMenu(); }, 120);
  });
  win.on('closed', () => { petMenuWin = null; petMenuLoaded = false; petMenuClicks = null; petMenuAnchor = null; petMenuGroups = null; petMenuColors = null; });
  win.loadFile(path.join(ROOT, 'src', 'renderer', 'petmenu.html'));
  win.webContents.on('did-finish-load', () => {
    petMenuLoaded = true;
    if (petMenuGroups && petMenuWin === win) { win.webContents.send('petmenu:model', { groups: petMenuGroups, colors: petMenuColors }); petMenuGroups = null; petMenuColors = null; }
  });
  petMenuWin = win;
  return win;
}
ipcMain.on('menu:prepare', () => {
  if (!petWin) return;
  const t = Date.now();
  preparedPetMenu = { ...petMenuModel(), at: Date.now() };
  if (preparedPetMenu.at - t > 80) log('pet menu slow', preparedPetMenu.at - t, 'ms');
  try { ensurePetMenuWindow(); } catch (_) { /* 建窗失败在 context-menu 回落原生菜单 */ }
});
ipcMain.on('context-menu', (_e, pt) => {
  if (!petWin) return;
  const prepared = preparedPetMenu && Date.now() - preparedPetMenu.at < 3000 ? preparedPetMenu : petMenuModel();
  preparedPetMenu = null;
  let win = null;
  try { win = ensurePetMenuWindow(); } catch (_) { win = null; }
  if (!win || win.isDestroyed()) { fallbackPetMenuPopup(pt); return; }
  petMenuClicks = prepared.clicks;
  const b0 = petWin.getBounds();
  petMenuAnchor = {
    x: b0.x + (pt && Number.isFinite(pt.x) ? pt.x : 0),
    left: b0.x + (pt && Number.isFinite(pt.left) ? pt.left : 0),
    y: b0.y + (pt && Number.isFinite(pt.y) ? pt.y : 0),
  };
  if (petMenuLoaded) win.webContents.send('petmenu:model', { groups: prepared.groups, colors: prepared.colors });
  else { petMenuGroups = prepared.groups; petMenuColors = prepared.colors; }
  if (petMenuFallbackTimer) clearTimeout(petMenuFallbackTimer);
  petMenuFallbackTimer = setTimeout(() => {
    if (petMenuWin === win && !win.isDestroyed() && !win.isVisible()) { destroyPetMenu(); fallbackPetMenuPopup(pt); }
  }, 800);
});
ipcMain.on('petmenu:resize', (e, size) => {
  if (!petMenuWin || e.sender !== petMenuWin.webContents || !petWin || !petMenuAnchor) return;
  const width = Math.max(1, Math.round(Number(size && size.width) || 0));
  const height = Math.max(1, Math.round(Number(size && size.height) || 0));
  if (petMenuFallbackTimer) { clearTimeout(petMenuFallbackTimer); petMenuFallbackTimer = null; }
  const pet = petRect();
  const place = geometry.petMenuPlace({ anchor: petMenuAnchor, size: { width, height }, workArea: areaFor(displayFor(pet)), pet });
  const wasShown = petMenuWin.isVisible();
  petMenuWin.setBounds({ x: place.x, y: place.y, width, height });
  if (!wasShown) { petMenuWin.show(); petMenuWin.focus(); }
});
ipcMain.on('petmenu:run', (e, id) => {
  if (!petMenuWin || e.sender !== petMenuWin.webContents) return;
  const click = petMenuClicks && petMenuClicks.get(id);
  destroyPetMenu(); // 先隐藏菜单再跑动作，设置/面板打开时菜单不能浮在上面
  if (typeof click === 'function') click();
});
ipcMain.on('petmenu:close', (e) => {
  if (!petMenuWin || e.sender !== petMenuWin.webContents) return;
  destroyPetMenu();
});
registerTransferIpc();
ipcMain.on('handoff:action', (e, action) => { if (canUseHandoff() && petWin && e.sender === petWin.webContents) handoffAction(action); });
ipcMain.handle('pm:open-acceptance', (e, id) => {
  if (!petWin || e.sender !== petWin.webContents || typeof id !== 'string') return { ok: false };
  return openAcceptanceNotice(id);
});
ipcMain.on('panel:toggle', () => togglePanel());
ipcMain.on('panel:project', (e, payload) => {
  if (!petWin || !canUsePm() || e.sender !== petWin.webContents) return;
  const root = payload && typeof payload.root === 'string' ? payload.root : '';
  openAcceptancePanel({ root });
});
ipcMain.on('panel:close', () => closePanel());
ipcMain.on('panel:size', (e, { h, w, reveal, reduce } = {}) => {
  if (!panelWin || panelWin.isDestroyed()) return;
  if (reduce !== undefined) panelReduceMotion = !!reduce;
  const b = panelWin.getBounds();
  if (panelShown && Math.abs(b.height - h) < 2 && (Number(w) || b.width) === b.width) {
    if (reveal) panelReveal();
    return;
  }
  showPanelAt(h, w, !!reveal);
});
ipcMain.on('panel:ready', () => pushData());
ipcMain.on('charrail:ready', (e) => {
  if (!charRailOwns(e)) return;
  log('charrail ready');
  if (charRailModel) {
    sendCharRailData();
    applyCharRailVisibility('ready');
  } else {
    refreshCharRail({ force: true });
  }
});
ipcMain.on('charrail:resize', (e, size) => {
  if (!charRailOwns(e) || !size) return;
  // 4 DIP 对齐，常见 DPI 比例换算后不会裁掉末端的物理像素。
  const next = {
    width: Math.max(40, Math.min(900, Math.ceil((Number(size.width) || 0) / 4) * 4)),
    height: Math.max(20, Math.min(600, Math.ceil((Number(size.height) || 0) / 4) * 4)),
  };
  const key = next.width + 'x' + next.height;
  if (charRailSize.width !== next.width || charRailSize.height !== next.height) {
    charRailSize = next;
    if (key !== charRailLastResizeLog) { charRailLastResizeLog = key; log('charrail resize:', key); }
  } else {
    charRailSize = next;
  }
  updateCharRailPosition(true);
  // 只挪窗口，不改显隐：悬停卡收放会 resize，若这里再 apply 一次，
  // 正在收起的条会被重新 show（或重播入场），看起来就是闪烁。
});
ipcMain.on('charrail:ignore', (e, ignore) => {
  if (!charRailOwns(e) || !charRailWin) return;
  if (!ignore) { markUserInteract(); summonCharRail('rail'); }
  charRailWin.setIgnoreMouseEvents(!!ignore, { forward: true });
});
ipcMain.on('charrail:open', (e, target) => {
  if (!charRailOwns(e) || !target || typeof target !== 'object') return;
  if (target.kind === 'quota') {
    const provider = providerById(target.providerId);
    openSettings(provider ? 'providers?source=' + encodeURIComponent(provider.id) : 'providers');
  } else if (target.kind === 'external') {
    // 外部 Claude Code 会话没有 ticket 状态：只切到它真实所在的项目，不伪造卡片。
    if (typeof target.project === 'string' && path.isAbsolute(target.project)) {
      openProjectPanel({ kind: 'external', root: target.project });
    }
  } else if (target.kind === 'acceptance') {
    openAcceptancePanel({ root: target.project, id: target.id, source: target.source });
  } else if (target.kind === 'item') {
    // Codex GPT 工单/子会话：优先打开对应线程，失败再回退到项目面板。
    const sessionId = typeof target.sessionId === 'string' ? target.sessionId : '';
    if (target.host === 'codex' && sessionId) {
      launcher.openManagerSession({ host: 'codex', sessionId }).then((opened) => {
        if (opened) return;
        if (charRailPrevRoot) {
          openProjectPanel({ root: charRailPrevRoot, id: target.id, source: target.source, lane: target.lane });
        }
      }).catch(() => {
        if (charRailPrevRoot) {
          openProjectPanel({ root: charRailPrevRoot, id: target.id, source: target.source, lane: target.lane });
        }
      });
      return;
    }
    if (charRailPrevRoot) {
      openProjectPanel({ root: charRailPrevRoot, id: target.id, source: target.source, lane: target.lane });
    }
  }
});
ipcMain.on('charrail:focus', (e, target) => {
  if (!charRailOwns(e) || !target || typeof target !== 'object') return;
  const host = typeof target.host === 'string' ? target.host : '';
  const character = typeof target.character === 'string' ? target.character : '';
  focusHostTool(host, character);
});
ipcMain.on('charrail:preview', (e, target) => {
  if (!charRailOwns(e)) return;
  setCharRailPreview(target);
});
// 桌宠悬停/点击 → 召唤头像串；离开/超时自动收起；点头像后 pinned 不自动收。
ipcMain.on('charrail:summon', (e) => {
  const fromPet = !!(petWin && !petWin.isDestroyed() && e.sender === petWin.webContents);
  if (!fromPet && !charRailOwns(e)) return;
  summonCharRail(fromPet ? 'pet' : 'rail');
});
ipcMain.on('charrail:leave', (e) => {
  const fromPet = !!(petWin && !petWin.isDestroyed() && e.sender === petWin.webContents);
  if (!fromPet && !charRailOwns(e)) return;
  leaveCharRail(fromPet ? 'pet-leave' : 'rail-leave');
});
ipcMain.on('charrail:pin', (e) => {
  if (!charRailOwns(e)) return;
  pinCharRail();
});
ipcMain.on('charrail:unpin', (e) => {
  if (!charRailOwns(e)) return;
  unpinCharRail();
});
// T-073：值守条渲染层上报“悬停卡/工单卡/事件泡是否可见”，主进程转给桌宠让位。
ipcMain.on('charrail:overlay', (e, state) => {
  if (!charRailOwns(e)) return;
  setCharRailOverlay(state);
});
// 桌宠主气泡的开合回报：极端同显时主进程再催一次让位，仍开着才硬隐藏。
ipcMain.on('pet:bubble', (e, state) => {
  if (!petWin || petWin.isDestroyed() || e.sender !== petWin.webContents) return;
  const next = {
    open: !!(state && state.open),
    mode: state && typeof state.mode === 'string' ? state.mode : '',
  };
  const becameOpen = next.open && !petBubbleState.open;
  petBubbleState = next;
  petPointer?.sample();
  if (charRailOverlay.open && next.open) {
    setCharRailOverlay(charRailOverlay, { force: true });
    if (becameOpen) armPetYieldFallback();
  } else if (!next.open) {
    clearPetYieldFallback();
  }
});
// ---------- 团队驾驶舱（面板首屏） ----------
// 只读雷达 + 本地验收台账；台账只写 userData/team-acks.json，不碰 .team/**。
async function cockpitProjectRoot(directory) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw new Error('请输入项目的完整目录路径。');
  const direct = await fs.promises.stat(path.join(directory, '.team')).catch(() => null);
  if (direct && direct.isDirectory()) return directory;
  const location = await projectStatus.locateProject(directory).catch(() => null);
  if (!location) throw new Error('此目录没有可读取的 .team，请确认项目目录。');
  return location.root;
}

async function buildAcceptanceView(radar, root) {
  const model = cockpit.buildCockpit(radar);
  const cards = model.lanes.filter((lane) => ['confirm', 'review'].includes(lane.key)).flatMap((lane) => lane.items);
  await Promise.all(cards.filter((item) => item.source === 'pm').map(async (item) => {
    const candidate = await components.resolveDeliverable(root, item.deliverable);
    if (candidate) item.deliverablePath = candidate;
  }));
  return model;
}

function assertPmPanel(event) {
  if (!canUsePm() || !panelWin || panelWin.isDestroyed() || event.sender !== panelWin.webContents) {
    throw new Error('仅启用了 PM 的项目面板可执行此操作');
  }
}

ipcMain.handle('project:read', (e, directory, options) => {
  const isProjectWindow = [panelWin, agentMapWin].some((window) => window && !window.isDestroyed() && e.sender === window.webContents);
  if (!canUsePm() || !isProjectWindow) throw new Error('请在设置中连接 Schlenk');
  // 「刷新」强制重读：只清缓存，不无条件失效；不传 force 的行为一字不变。
  if (options && options.force) {
    projectStatus.clearProjectStatusCache();
    projectStatus.resetGitGraphCache();
    teamRadar.clearRadarCache();
  }
  return projectStatus.readProjectStatus(directory);
});
// Claude Code 会话候选：窗口不在前台也能从 transcript 认出项目/标题/最近真人输入。
ipcMain.handle('project:candidates', (e) => {
  const isProjectWindow = [panelWin, agentMapWin].some((window) => window && !window.isDestroyed() && e.sender === window.webContents);
  if (!canUsePm() || !isProjectWindow) throw new Error('请在设置中连接 Schlenk');
  return claudeSessions.projectCandidates({ dirs: transcriptDirs('claude'), now: Date.now() });
});

ipcMain.handle('cockpit:read', async (e, directory) => {
  assertPmPanel(e);
  const root = await cockpitProjectRoot(directory);
  const radar = await teamRadar.readRadar({ projectRoot: root, userDataDir: userData, claudeDirs: transcriptDirs('claude') });
  await applyActualHostModel(radar, root);
  filterDisabledHosts(radar);
  visibleRadarHosts(radar);
  applyTeamPulse(radar);
  return buildAcceptanceView(radar, root);
});
ipcMain.handle('cockpit:ack', async (e, payload) => {
  assertPmPanel(e);
  const input = payload && typeof payload === 'object' ? payload : {};
  const root = await cockpitProjectRoot(input.root);
  const currentRadar = await teamRadar.readRadar({ projectRoot: root, userDataDir: userData, claudeDirs: transcriptDirs('claude') });
  const confirm = currentRadar.lanes.find((lane) => lane.key === 'confirm');
  const item = confirm?.items.find((item) => item.id === input.id && item.head === input.head &&
    (!input.source || item.source === input.source));
  if (!item?.head) throw new Error('工单已更新或缺少提交版本，请刷新后再验收。');
  const ack = await cockpit.writeAck(userData, {
    projectRoot: root,
    id: item.id,
    decision: input.decision,
    note: input.note,
    head: item.head,
  });
  // 台账每次 buildRadar 都重新读，写完立即重算即可看到条目换泳道。
  const radar = await teamRadar.readRadar({ projectRoot: root, userDataDir: userData, claudeDirs: transcriptDirs('claude') });
  await applyActualHostModel(radar, root);
  filterDisabledHosts(radar);
  visibleRadarHosts(radar);
  applyTeamPulse(radar);
  return { ok: true, ack, model: await buildAcceptanceView(radar, root) };
});
ipcMain.handle('cockpit:open', async (e, payload) => {
  assertPmPanel(e);
  const input = payload && typeof payload === 'object' ? payload : {};
  if (typeof input.target !== 'string' || !path.isAbsolute(input.target)) return false;
  const kind = input.kind === 'dir' ? 'dir' : 'log';
  const info = await fs.promises.stat(input.target).catch(() => null);
  if (!info || (kind === 'dir' ? !info.isDirectory() : !info.isFile())) return false;
  const error = await shell.openPath(input.target);
  return !error;
});
ipcMain.handle('cockpit:deliverable', async (e, payload) => {
  assertPmPanel(e);
  const { root: location } = payload || {};
  const root = await cockpitProjectRoot(location);
  const radar = await teamRadar.readRadar({ projectRoot: root, userDataDir: userData, claudeDirs: transcriptDirs('claude') });
  const card = components.acceptanceCard(radar, payload);
  if (!card?.deliverable) return false;
  return components.openDeliverable({ project: root, value: card.deliverable, shell });
});
function projectWindowSender(e) {
  return [panelWin, settingsWin, agentMapWin, moduleTreeWin]
    .some((win) => win && !win.isDestroyed() && e.sender === win.webContents);
}
ipcMain.handle('project:workspace', (e) => {
  if (!projectWindowSender(e)) throw new Error('仅项目窗口或设置页可定位工作区');
  if (!canUsePm()) return { project: '', locked: false, lockRoot: '' };
  try {
    // 只影响「项目进度读哪个项目」：转接仍用 currentHandoffSource/lastAgentWin。
    return currentProjectWorkspace();
  } catch {
    return { project: '', reason: 'error', locked: false, lockRoot: '' };
  }
});
// 项目锁定：空 root 解除；有效绝对路径 + .team 才写入配置并持久化。
ipcMain.handle('project:lock', (e, payload) => {
  if (!projectWindowSender(e)) throw new Error('仅项目窗口或设置页可锁定项目');
  if (!canUsePm()) return { ok: false, error: '项目管理组件未启用' };
  const input = payload && typeof payload === 'object' ? payload : {};
  const root = typeof input.root === 'string' ? input.root.trim() : '';
  if (!root) {
    config.data.projectLock = '';
    config.save();
    // 缓存的项目根立刻失效；锁定状态变化必须马上反映到值守条。
    charRailRoot = ''; charRailRootAt = 0;
    if (charRailEnabled()) refreshCharRail({ force: true });
    return { ok: true, project: '', locked: false };
  }
  const valid = validProjectRoot(root);
  if (!valid) return { ok: false, error: '目录不存在或不是 PM 项目' };
  config.data.projectLock = valid;
  config.save();
  charRailRoot = ''; charRailRootAt = 0;
  if (charRailEnabled()) refreshCharRail({ force: true });
  return { ok: true, project: valid, locked: true };
});
ipcMain.on('cmd:pet', (e, c) => sendPet('cmd', c));
ipcMain.on('open-settings', (e, tab) => openSettings(tab));
// 渲染进程走完三选一（干净 / 保存 / 放弃）后带放行标记请求真正关闭。
ipcMain.on('settings:close-confirm', (e) => {
  if (!settingsWin || settingsWin.isDestroyed() || e.sender !== settingsWin.webContents) return;
  settingsWin.__closeAllowed = true;
  settingsWin.close();
});
ipcMain.on('open-agent-map', () => openAgentMap());
// 在线更新只对设置窗口开放：状态、检查、下载、重启安装。状态变化由 updater 订阅推给设置页。
const fromSettingsWindow = (e) => !!settingsWin && !settingsWin.isDestroyed() && e.sender === settingsWin.webContents;
ipcMain.handle('update:state', (e) => {
  if (!fromSettingsWindow(e)) throw new Error('仅设置窗口可查看更新');
  return updaterController().state();
});
ipcMain.handle('update:check', async (e) => {
  if (!fromSettingsWindow(e)) throw new Error('仅设置窗口可检查更新');
  return updaterController().check();
});
ipcMain.handle('update:download', async (e) => {
  if (!fromSettingsWindow(e)) throw new Error('仅设置窗口可下载更新');
  return updaterController().download();
});
ipcMain.handle('update:install', (e) => {
  if (!fromSettingsWindow(e)) throw new Error('仅设置窗口可安装更新');
  return updaterController().install();
});
ipcMain.on('launch', (e, id) => {
  const fromSettings = settingsWin && !settingsWin.isDestroyed() && e.sender === settingsWin.webContents;
  if (!(fromSettings || canUseHandoff() || canUsePm())) return openSettings('providers');
  return id ? launchFor(id) : launchCurrent();
});
ipcMain.handle('agents:presets', async () => { await launcher.discover(AGENT_PRESETS); return AGENT_PRESETS.map((a) => ({ ...a, installed: launcher.agentSpec(a).kind === 'app' })); });
ipcMain.handle('launch:defaults', async () => { await launcher.discover(agents()); return { ...launcher.defaults(), ...agentLaunch() }; });
ipcMain.handle('environment:scan', async (e, draft) => {
  if (!settingsWin || settingsWin.isDestroyed() || e.sender !== settingsWin.webContents) throw new Error('仅设置窗口可检查本机环境');
  const next = { ...config.data, ...Object.fromEntries(['agents', 'launch', 'activity'].filter(k => draft?.[k]).map(k => [k, draft[k]])) };
  const definitions = require('./tool-registry').definitions(next);
  await launcher.discover(definitions.map(t => t.agent || t.preset).filter(Boolean), { force: true });
  launchCache = null; charCache = null;
  const specs = { ...launcher.defaults(), ...Object.fromEntries(definitions.filter(t=>t.agent||t.preset).map(t=>[t.id,launcher.agentSpec(t.agent||t.preset)])) };
  for (const [id, override] of Object.entries(next.launch || {})) if (override?.kind) specs[id] = launcher.resolve(id, next.launch);
  const zcodeProject = quotaProjectRoot();
  const projectRoot = lockedProjectRoot() || zcodeProject || (canUsePm() && currentProjectWorkspace()?.project) || '';
  const home = homeDir();
  const routes = detectQuotaRoutes(next, { home, projectRoot, projectRoots: { zcode: zcodeProject || projectRoot } });
  const kinds = [...new Set(definitions.map(t => t.transcript).filter(Boolean))];
  const readable = await Promise.all(kinds.map(async kind => {
    const dirs = transcriptDirs(kind, next);
    if (!dirs.some(dir => fs.existsSync(dir))) return null;
    const result = await sessionScan.recent({ kind, dirs, title: '' }, { timeout: 15000 }).catch(() => null);
    return result?.list?.length ? kind : null;
  }));
  const modelInfo = (id, agent) => {
    if (agent.modelFile) return agentModel.info(id, agent);
    if (id === 'zcode') {
      const dbPath = path.join(transcriptDirs(id, next)[0], 'cli', 'db', 'db.sqlite');
      const model = hostModel.latest({ home, dbPath, projectRoot: zcodeProject || projectRoot });
      return model?.modelId ? { ok: true, model: model.modelId, at: model.at } : null;
    }
    const harness = id === 'deepseek' ? 'dsh' : id;
    return harnessModel.read({ harness, home, projectRoot })
      || agentModel.info(id, agent);
  };
  return { projectRoot, ...require('./tool-registry').inspect(next, specs, {
    readableKinds: readable.filter(Boolean), quotaRoutes: routes, available: launcher.localAvailable, modelInfo,
    cursorInfo: () => cursorModel.info(next.providers.find(p => p.type === 'cursor')?.dbPath),
  }) };
});
// 接手技能：安装器不再拷技能，由首启向导和设置页按工具部署/移除
ipcMain.handle('skills:list', (e) => {
  if (!settingsWin || settingsWin.isDestroyed() || e.sender !== settingsWin.webContents) throw new Error('仅设置窗口可查看技能部署');
  if (!canUseHandoff()) return { tools: [] };
  const source = path.join(componentRoots.handoff, 'skills');
  return { source, tools: skills.list({ source }) };
});
ipcMain.handle('skills:set', (e, patch) => {
  if (!settingsWin || settingsWin.isDestroyed() || e.sender !== settingsWin.webContents) throw new Error('仅设置窗口可部署技能');
  if (!canUseHandoff()) throw new Error('请在设置中启用Spectretta Relay');
  const source = path.join(componentRoots.handoff, 'skills');
  const tools = Array.isArray(patch && patch.tools) ? patch.tools.filter((id) => typeof id === 'string') : [];
  if (!tools.length) throw new Error('请先选择要部署技能的工具');
  const action = patch.action;
  if (!['install', 'remove', 'repair'].includes(action)) throw new Error('未知技能操作');
  const options = { tools, source, skills: patch.skills, repairLink: action === 'repair' };
  const result = action === 'remove' ? skills.remove(options) : skills.deploy(options);
  return { ...result, action, tools: skills.list({ source }) };
});
ipcMain.handle('takeover:inspect', (e, ref) => {
  if (!settingsWin || settingsWin.isDestroyed() || e.sender !== settingsWin.webContents) throw new Error('仅设置窗口可校验接手来源');
  if (!canUseHandoff()) return { ok: false, error: '请在设置中启用Spectretta Relay' };
  try {
    const r = require('./session-reader').readSession(ref);
    return {ok:true,ref:r.ref,kind:r.kind,project:handoffApi.sessionWorkspace(r),title:r.title,messages:r.messages.length,truncated:r.truncated,repaired:r.repaired};
  } catch(err) { return {ok:false,error:err.message}; }
});
ipcMain.handle('launch:test', (e, { id, override } = {}) => {
  if (!fromSettingsWindow(e) || typeof id !== 'string') throw new Error('仅设置窗口可测试启动方式');
  const launch = { ...agentLaunch() };
  if (override?.kind) launch[id] = override;
  return launcher.launch(id, launch);
});
// 「帮我找」：等一次本机扫描结束后按内置规则定位工具；用户填了自定义入口时不覆盖，只返回检测结果
ipcMain.handle('launch:find', async (e, id) => {
  await launcher.discover(agents(), { force: true });
  launchCache = null; charCache = null;
  const a = agents().find((x) => x.id === id);
  const spec = launcher.resolve(id, {}) || (a ? launcher.agentSpec(a) : null);
  return spec && (spec.target || spec.command) ? spec : null;
});
// WSL 发行版列表（wsl -l -q，输出可能是 UTF-16），缓存 5 分钟
let wslDistroCache = { at: 0, list: [] };
ipcMain.handle('wsl:distros', async () => {
  if (Date.now() - wslDistroCache.at < 5 * 60000) return wslDistroCache.list;
  const list = await new Promise((resolve) => {
    require('child_process').execFile('wsl.exe', ['-l', '-q'], { windowsHide: true, timeout: 8000 }, (e, out) => {
      resolve(e ? [] : require('../shared/launch').parseWslList(String(out)));
    });
  });
  wslDistroCache = { at: Date.now(), list };
  return list;
});
ipcMain.handle('quips:generate', (e, draft) => {
  if (!settingsWin || settingsWin.isDestroyed() || e.sender !== settingsWin.webContents) {
    throw new Error('仅设置窗口可生成台词');
  }
  return refreshQuips({ force: true, draft });
});
ipcMain.handle('quips:state', () => ({ updatedAt: (state.data.quips || {}).updatedAt || 0, lastError: (state.data.quips || {}).lastError || null, counts: Object.fromEntries(Object.entries((state.data.quips || {}).byCharacter || {}).map(([k, v]) => [k, v.length])), hasKey: !!quipsKey() }));
ipcMain.on('open-external', (e, url) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); });
ipcMain.on('refresh', () => refreshAll({ force: true, reason: 'ui' }));
ipcMain.on('quit', () => { quitting = true; app.quit(); });
ipcMain.on('appearance:set', (e, patch) => setAppearance(patch || {}));
ipcMain.on('notifications:read', () => { state.data.notifications.forEach((n) => { n.read = true; }); state.saveSoon(); updateTrayMenu(); pushData(); });
ipcMain.on('notification:read', (e, id) => { const n = state.data.notifications.find((x) => x.id === id); if (n) { n.read = true; state.saveSoon(); updateTrayMenu(); } });
ipcMain.on('notifications:clear', () => { state.data.notifications = []; state.saveSoon(); updateTrayMenu(); pushData(); });
ipcMain.on('gift:claim', (e, key) => {
  const c = gifts.claimGift(state.data.giftClaims || (state.data.giftClaims = []), key);
  if (!c) return;
  const rec = state.data.notifications.find((x) => x.id === c.notifId);
  if (rec) rec.read = true;
  state.saveSoon(); updateTrayMenu(); pushData();
  sendPet('cmd', { name: 'say', seconds: 2.5, restoreInfo: true, lines: [null, { t: '好耶，已领取！', s: 'P' }, { t: '记得把赠送额度用掉~', s: 'C' }] });
});
ipcMain.on('resnap', () => settle());
ipcMain.on('pet:recover', () => {
  if (!petWin) return;
  stopAnimation(); clearInterval(attachTimer); attach = null; pendingSettle = null; drag = null;
  const wa = areaFor(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()));
  config.data.layout.snapped = { h: 'right', v: 'bottom' };
  movePet(wa.x + wa.width - petBox.x - petBox.w, wa.y + wa.height - petBox.y - petBox.h);
  flipped = false; sendPet('snap', { flip: false });
  setPetVisible(true);
  setTimeout(() => { ensureOnScreen(); const b = petWin.getBounds(); Object.assign(config.data.layout, { x: b.x, y: b.y, flipped: false }); config.saveSoon(); }, 250);
});
ipcMain.handle('config:get', () => config.data);
ipcMain.handle('config:set', (e, next) => {
  const previousProviders = next.providers ? enabledProviders() : null;
  // enabled 的基准快照（含停用的源）：整份回写不得把主进程已启用的源关掉。
  const beforeEnabled = new Map((config.data.providers || []).map((p) => [p.id, !!p.enabled]));
  const appearance = next.appearance;
  const rest = { ...next }; delete rest.appearance;
  if (next.providers && (config.data.providers || []).some(p => p.type === 'antigravity')
    && !next.providers.some(p => p.type === 'antigravity')) {
    rest.providersSeen = [...new Set([...(config.data.providersSeen || []), ...(rest.providersSeen || []), 'antigravity'])];
  }
  delete rest.providersOff; // 墓碑只认主进程这一份，渲染端整份回写不覆盖
  config.data = deepMerge(config.data, rest);
  applyProviderEnabled(beforeEnabled);
  if (next.features && typeof next.features.handoff === 'boolean' && !next.components) {
    config.data.components.handoff = next.features.handoff;
  }
  config.data.components = components.componentSettings(config.data);
  config.data.features.handoff = config.data.components.handoff;
  // 设置页填的 PM CLI 路径：先交给 project-status，下面的组建状态重算才会用它。
  if (next.pmCliPath !== undefined) projectStatus.setCliPath(next.pmCliPath);
  if (previousProviders) resetChangedQuotaSources(previousProviders);
  // 先保留原外观，让 setAppearance 能比较前后值并真正改变窗口大小。
  if (appearance) setAppearance(appearance);
  if (!config.save()) throw new Error('设置未能写入，请检查本机文件是否可写');
  if (next.autostart !== undefined && !dataDirArg) setAutostart(next.autostart);
  if (next.refresh) scheduleRefresh();
  if (next.notify && charRailBubbles.length) { clearCharRailConversation(); sendCharRailData(); }
  if (next.components || next.quips || next.features || next.providers || next.pmCliPath !== undefined) {
    updateComponentServices();
    updateTrayMenu();
  }
  if (next.agents) { updateTrayMenu(); launcher.discover(agents()); }
  // 账号或工具变了，导入摘要（按会话缓存）就过期了。
  if (next.providers || next.agents) importSummaryCache = null;
  const routesChanged = syncQuotaRoutes();
  if (next.providers || routesChanged) pruneDisabledNotifications();
  if ((next.providers || routesChanged) && !refreshing) refreshAll({ force: true, reason: 'config' });
  else pushData();
  return config.data;
});
ipcMain.handle('provider:test', async (e, p) => providers.fetchSnapshot(p, { wantModels: false }));
// 「恢复自动」：把源从墓碑里去掉，之后它就能被自动启用重新捡起来。
ipcMain.handle('providers:auto-restore', (e, id) => {
  if (!settingsWin || settingsWin.isDestroyed() || e.sender !== settingsWin.webContents) throw new Error('仅设置窗口可恢复自动');
  const key = typeof id === 'string' ? id : '';
  if (!key) throw new Error('缺少额度源 id');
  config.data.providersOff = providersOff().filter((x) => x !== key);
  if (!config.save()) throw new Error('设置未能写入，请检查本机文件是否可写');
  pushData();
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('config:changed');
  return config.data;
});
// 启用开关 = 用户的显式动作：当场入/出墓碑。墓碑只由这一步产生，
// 设置页整份回写不产生墓碑（否则用户没碰过的源会被悄悄关掉并永久墓碑化）。
ipcMain.handle('providers:toggle', (e, payload) => {
  if (!settingsWin || settingsWin.isDestroyed() || e.sender !== settingsWin.webContents) throw new Error('仅设置窗口可切换额度源');
  const id = payload && typeof payload.id === 'string' ? payload.id : '';
  const enabled = !!(payload && payload.enabled);
  if (!id) throw new Error('缺少额度源 id');
  const p = (config.data.providers || []).find((x) => x && x.id === id);
  if (!p) throw new Error('找不到这个额度源');
  p.enabled = enabled;
  const off = new Set(providersOff());
  if (enabled) off.delete(id); else off.add(id);
  const ids = new Set((config.data.providers || []).map((x) => x && x.id).filter(Boolean));
  config.data.providersOff = [...off].filter((x) => ids.has(x));
  if (!config.save()) throw new Error('设置未能写入，请检查本机文件是否可写');
  pushData();
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('config:changed');
  return config.data;
});
ipcMain.handle('importers:scan', async () => importers.scan(importPlanOptions()));
// 导入计划与摘要：工具预设要拿 launcher 的本机探测结果（启动时已经 discover 过，这里不强制重扫）。
function importPlanOptions() {
  return {
    isInstalled: (preset) => launcher.agentSpec(preset)?.kind === 'app' || !!(preset.dir && fs.existsSync(preset.dir))
      || !!(preset.id === 'antigravity' && preset.sessionDb && fs.existsSync(preset.sessionDb)),
  };
}
let importSummaryCache = null;
function syncConfiguredUsage() {
  const previous = enabledProviders().map(p => ({ ...p }));
  const changed = importers.importConfiguredUsage(config.data, importPlanOptions());
  if (!changed.added.length && !changed.updated.length) return;
  resetChangedQuotaSources(previous);
  config.save();
  importSummaryCache = null;
  syncQuotaRoutes();
  sendSettings('config:changed');
  refreshAll({ force: true, reason: 'import' }).catch(e => log('quota import refresh failed', e.message));
}
async function readImportSummary() {
  const opts = importPlanOptions();
  await launcher.discover(AGENT_PRESETS);
  return importers.summary(config.data, opts);
}
ipcMain.handle('import:summary', async (e, payload) => {
  if (!settingsWin || settingsWin.isDestroyed() || e.sender !== settingsWin.webContents) throw new Error('仅设置窗口可读取导入情况');
  // 「重新扫描」明确要求重读：跳过会话缓存，重扫后把新结果写回缓存。
  const force = !!(payload && payload.force === true);
  if (force) syncConfiguredUsage();
  if (!force && importSummaryCache) return importSummaryCache;
  importSummaryCache = await readImportSummary();
  return importSummaryCache;
});
// 用户点了「导入」：明确动作，直接写盘生效，不走「保存设置」。
// 默认 overwrite:false：账号里已有另一个 Key 的冲突项跳过并记进 skipped，绝不静默替换；
// 只有用户对单项明确点「替换」（payload.replace === true）才允许覆盖。
ipcMain.handle('import:run', async (e, payload) => {
  if (!settingsWin || settingsWin.isDestroyed() || e.sender !== settingsWin.webContents) throw new Error('仅设置窗口可运行导入');
  const ids = payload && Array.isArray(payload.ids) ? payload.ids.filter((id) => typeof id === 'string') : [];
  const replace = !!(payload && payload.replace === true);
  const result = importers.applyPlan(ids, { ...importPlanOptions(), overwrite: replace, config: config.data });
  // 显式导入的源不再算「用户停用过」：从墓碑里去掉。
  const imported = [...(result.added || []), ...(result.updated || [])];
  if (imported.length) config.data.providersOff = providersOff().filter((id) => !imported.includes(id));
  config.save();
  importSummaryCache = null;
  pushData();
  // 用户点了导入：立刻拉一次额度，别让新启用的源空着等下一轮定时刷新。
  // 不 await（IPC 立即返回摘要），刷新失败也不影响本次导入结果。
  try { refreshAll({ force: true, reason: 'import' }).catch(() => {}); } catch (_) { /* 刷新失败不影响导入结果 */ }
  importSummaryCache = await readImportSummary();
  return { ...importSummaryCache, added: result.added, updated: result.updated, skipped: result.skipped || [] };
});
ipcMain.handle('meta', () => ({ types: providers.TYPE_META, harnessKinds: harnessKind.all(), characters: allCharacters(), characterImages: characterImages(), userData, root: ROOT, components: componentStatus, setupNeeded: !config.data.setupWizardDone, snapAvailable: winsnap.available(), version: app.getVersion(), electron: process.versions.electron }));
ipcMain.handle('state:get', () => state.data);
ipcMain.handle('notifications:list', () => state.data.notifications);
ipcMain.handle('news:presets', () => news.PRESETS.map((p) => p.name));
ipcMain.handle('news:check', async (e, cfg) => {
  if (!settingsWin || settingsWin.isDestroyed() || e.sender !== settingsWin.webContents) return null;
  const r = await news.checkFeeds(news.feedsFor(cfg || config.data.notify), {}, {});
  return r.status; // Test only: no notifications and no mutation of the saved baseline.
});
ipcMain.handle('pick-file', async () => { const r = await dialog.showOpenDialog({ properties: ['openFile', 'showHiddenFiles'] }); return r.canceled ? null : r.filePaths[0]; });
ipcMain.handle('pick-directory', async () => { const r = await dialog.showOpenDialog({ properties: ['openDirectory'] }); return r.canceled ? null : r.filePaths[0]; });
ipcMain.handle('module-tree:read', async (e, directory) => {
  if (!canUsePm() || !moduleTreeWin || moduleTreeWin.isDestroyed() || e.sender !== moduleTreeWin.webContents) throw new Error('仅模块进度窗口可读取');
  const { readModuleProgress } = require('./module-status');
  return readModuleProgress(directory, { cursorInfo: cursorInfo() });
});
ipcMain.handle('module-tree:open', async (e, request) => {
  if (!canUsePm() || !moduleTreeWin || moduleTreeWin.isDestroyed() || e.sender !== moduleTreeWin.webContents) throw new Error('仅协作看板窗口可打开路径');
  const kind = request && request.kind;
  const target = request && request.target;
  if (kind === 'manager') {
    const root = validProjectRoot(target);
    if (!root) throw new Error('项目目录不存在');
    let ticketIds = [];
    try {
      const view = await teamRadar.readRadar({ projectRoot: root, userDataDir: userData, claudeDirs: transcriptDirs('claude') });
      ticketIds = charrail.radarItems(view).filter(t => t.lane === 'confirm').map(t => t.id);
      const modules = JSON.parse(await fs.promises.readFile(path.join(root, '.team', 'modules.json'), 'utf8'));
      const targets = ticketIds.map(id => modules.acceptanceManagers?.[id]);
      if (targets.length && targets.every(t => t?.host === 'codex' && t.sessionId === targets[0]?.sessionId)
        && await launcher.openManagerSession(targets[0])) return true;
    } catch (error) { log('manager session lookup', error.code || error.name); }
    return openAcceptancePanel({ root, id: ticketIds.length === 1 ? ticketIds[0] : '', reason: '在项目里选择待验收事项' });
  }
  if (kind !== 'log' && kind !== 'dir') throw new Error('只能打开日志或工作树目录');
  if (typeof target !== 'string' || !path.isAbsolute(target)) throw new Error('路径无效');
  const info = await fs.promises.stat(target).catch(() => null);
  if (!info) throw new Error(kind === 'log' ? '日志文件不存在' : '工作树目录不存在');
  if (kind === 'log' && !info.isFile()) throw new Error('日志文件不存在');
  if (kind === 'dir' && !info.isDirectory()) throw new Error('工作树目录不存在');
  const message = await shell.openPath(target);
  if (message) throw new Error(message);
  return true;
});
ipcMain.handle('pick-dir', async () => { const r = await dialog.showOpenDialog({ properties: ['openDirectory', 'showHiddenFiles'] }); return r.canceled ? null : r.filePaths[0]; });
ipcMain.handle('activity:now', () => { checkActivity(); return lastActivity; });

// ---------- 本机供电 / 负载（呼吸节奏用） ----------
// os.cpus() 的累积时间做 20 秒滑窗：单次采样 <1ms，不 spawn 子进程。
const POWER_SAMPLE_MS = 5000;
const POWER_WINDOW_MS = 20000;
let powerSamples = [];
let powerLoadPercent = null;
function cpuTimes() {
  let idle = 0, total = 0;
  for (const cpu of os.cpus()) {
    const times = cpu && cpu.times;
    if (!times) continue;
    idle += Number(times.idle) || 0;
    total += (Number(times.user) || 0) + (Number(times.nice) || 0) + (Number(times.sys) || 0)
      + (Number(times.idle) || 0) + (Number(times.irq) || 0);
  }
  return { idle, total };
}
function samplePowerLoad() {
  const now = Date.now();
  const current = cpuTimes();
  if (!(current.total > 0)) { powerSamples = []; powerLoadPercent = null; return; }
  const last = powerSamples[powerSamples.length - 1];
  // 累积计数器回退（热插拔/休眠）时丢掉旧窗口，避免算出负负载。
  if (last && (current.total < last.total || current.idle < last.idle)) powerSamples = [];
  powerSamples.push({ at: now, idle: current.idle, total: current.total });
  while (powerSamples.length > 1 && now - powerSamples[0].at > POWER_WINDOW_MS) powerSamples.shift();
  const first = powerSamples[0];
  const totalDelta = current.total - first.total;
  if (powerSamples.length < 2 || totalDelta <= 0) { powerLoadPercent = null; return; }
  const idleDelta = Math.max(0, current.idle - first.idle);
  powerLoadPercent = Math.max(0, Math.min(100, Math.round((1 - idleDelta / totalDelta) * 100)));
}
ipcMain.handle('power:state', () => {
  let onBattery = null;
  try { onBattery = powerMonitor.isOnBatteryPower(); } catch (_) { onBattery = null; }
  // 本地复测用：AIPET_POWER_FORCE=battery|ac|load:NN 覆盖本机状态，平时不设置就没有影响。
  const forced = process.env.AIPET_POWER_FORCE || '';
  if (forced === 'battery') onBattery = true;
  else if (forced === 'ac') onBattery = false;
  const forcedLoad = /^load:(\d{1,3})$/.exec(forced);
  return { onBattery, loadPercent: forcedLoad ? Math.min(100, Number(forcedLoad[1])) : powerLoadPercent };
});

// 组件切换后撤销入口和后台服务；已经写入的设置与历史记录留在用户目录。
let quipsTimer = null, quipsInitial = null;
function updateComponentServices({ refresh = true } = {}) {
  const hadPm = canUsePm();
  if (refresh) refreshComponentStatus();
  if (canUseHandoff()) {
    if (!externalHandoffTimer) {
      markExternalHandoffBaseline();
      externalHandoffTimer = setInterval(pollExternalHandoff, 2000);
    }
  } else if (externalHandoffTimer) {
    clearInterval(externalHandoffTimer);
    externalHandoffTimer = null;
    if (transferDialog && !transferDialog.win.isDestroyed()) transferDialog.win.close();
    if (handoffJob) {
      handoffJob.cancelled = true;
      handoffJob.draftController?.abort();
      finishJob(handoffJob);
    }
    if (sessionScan) sessionScan.close();
    sessionPending = '';
  }
  if (componentStatus.modelApi.ready && config.data.quips.enabled) {
    if (!quipsTimer) {
      quipsInitial = setTimeout(() => { quipsInitial = null; refreshQuips(); }, 20000);
      quipsTimer = setInterval(refreshQuips, 10 * 60000);
    }
  } else {
    clearTimeout(quipsInitial);
    clearInterval(quipsTimer);
    quipsInitial = null;
    quipsTimer = null;
  }
  if (hadPm !== canUsePm() || !refresh) syncCharRail();
  if (!canUsePm() && hadPm) {
    if (agentMapWin && !agentMapWin.isDestroyed()) agentMapWin.close();
    if (moduleTreeWin && !moduleTreeWin.isDestroyed()) moduleTreeWin.close();
  }
}

// 首次启动自动导入：把本机已有的凭据与已装工具一次写进配置，替代原来手点的首启引导。
// 只在首次启动调用；已有安装升级后不扫描、不写盘，也不会启用用户停用过的账号。
function autoImportOnFirstRun(enabled) {
  if (!enabled) return false;
  const opts = { ...importPlanOptions(), automatic: true };
  const plan = importers.buildPlan(config.data, opts);
  const ids = plan.filter((item) => item.state === 'importable').map((item) => item.id);
  const result = importers.applyPlan(ids, { ...opts, overwrite: false, config: config.data });
  config.data.autoImport = { at: Date.now(), added: result.added, updated: result.updated };
  config.data.setupWizardDone = true;
  config.data.setupGuideSeen = true;
  config.save();
  importSummaryCache = null;
  updateTrayMenu();
  pushData();
  // 首启时设置页已经在等（whenReady 里先 openSettings('import')，自动导入在探测回调里才跑完）：
  // 通知渲染层重读配置，否则它手里还是导入前的旧快照，之后一保存就把刚导入并启用的账号覆盖回去。
  if (typeof settingsWin !== 'undefined' && settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('config:changed');
  return true;
}

// ---------- 生命周期 ----------
app.on('second-instance', () => { setPetVisible(true); sendPet('cmd', { name: 'bubble' }); });
app.on('window-all-closed', (e) => { /* 托盘常驻 */ });
app.on('before-quit', () => { quitting = true; stopUpdateChecks?.(); closePanel(); config.save(); state.save(); try { windowScan.close(); } catch (_) { /* 已退出 */ } try { sessionScan.close(); } catch (_) { /* 已退出 */ } });

app.whenReady().then(() => {
  updateScreenAreas();
  const firstRun = !config.data.setupWizardDone;
  if (firstRun) { config.data.firstRunDone = true; config.save(); }
  // 内置扩展「装完即配好」：基础包已带 payload，启动时部署到 userData/components。
  // 只在全新安装首启自动启用本次真正部署成功的组件；升级用户只补装缺失文件、不动既有开关。
  // 开发环境 process.resourcesPath 指向 electron 自带 resources，没有 catalog/payload，自然跳过。
  // 部署失败绝不挡住应用启动。
  try {
    const boot = components.installBundledComponents({ resources: process.resourcesPath, userData, version: app.getVersion() });
    log('components boot', 'installed=' + boot.installed.join(','), 'skipped=' + boot.skipped.map((s) => s.id + ':' + s.reason).join(','));
    if (firstRun && boot.installed.length) {
      const componentConfigKey = { 'model-api': 'modelApi', handoff: 'handoff' };
      let componentChanged = false;
      for (const id of boot.installed) {
        const key = componentConfigKey[id];
        if (key && config.data.components[key] !== true) { config.data.components[key] = true; componentChanged = true; }
      }
      if (componentChanged) config.save();
    }
  } catch (_) { /* 部署失败不能挡住应用启动 */ }
  syncQuotaRoutes();
  pruneDisabledNotifications();
  // 首启且 PM CLI 可用（内置部署或本机已有全局/环境路径）时启用 PM；升级安装不改开关。
  // 包一层 try/catch：源码切片测试里没有 projectStatus，这里不能因缺桩而抛。
  try {
    if (firstRun && projectStatus.pmCliAvailable()) {
      if (config.data.components.pm !== true) { config.data.components.pm = true; config.save(); }
    }
  } catch (_) { /* 配置还没成形就不启用 */ }
  refreshComponentStatus();
  createTray();
  createPetWindow();
  syncCharRail();
  updateComponentServices({ refresh: false });
  // 设置页在自动导入完成前就打开了，旧三步引导会依据此时读到的配置把整页盖住、挡住导入结果；
  // 所以先把「已看过引导」落盘。只置 setupGuideSeen，setupWizardDone 仍由 autoImportOnFirstRun 负责；
  // 引导随时可从「设置 → 常规 → 新手引导」重开。
  if (firstRun) { config.data.setupGuideSeen = true; config.save(); }
  // 设置页还没有 import tab，会按现有规则回落到 providers；首次启动先把落点定在新的导入页。
  if (firstRun) openSettings('import');
  checkActivity();
  // 首次：只把本机装了的预设 agent 加进来
  launcher.discover([...agents(), ...AGENT_PRESETS]).then(() => {
    // 探测刚跑完，30s 的角色/启动缓存要失效，否则本机刚装上的工具进不了菜单。
    charCache = null; launchCache = null;
    // 自动导入必须在探测之后（要拿工具预设的安装结果）、在老配置补预设之前（避免同一条加两遍）。
    autoImportOnFirstRun(firstRun);
    syncConfiguredUsage();
    if (config.data.agents) {
      // 老配置补新预设：
      // 1) 目录存在的 dir 型 agent（如 Pi）缺失就整条补进来；
      //    已有条目缺后续版本新增的模型字段（modelFile/modelPath/modelCatalog）也按 preset 合并，不动用户改过的部分。
      // 2) 没有可用会话目录、但有 process 的预置（如 MiniMax Code），只看本机能否确认装了 exe（agentSpec.kind === 'app'）。
      //    找不到的（url/cli/null）不补，避免给没装的工具塞死入口；已有同 id 条目一律不动。
      const MODEL_KEYS = ['modelFile', 'modelPath', 'modelCatalog'];
      // 用户删过的预置不再复活：agentsSeen 记下已合入过的预置 id，删掉的条目不会被补回来。
      const seen = Array.isArray(config.data.agentsSeen) ? config.data.agentsSeen : [];
      let changed = false;
      for (const preset of AGENT_PRESETS) {
        const tombstoned = seen.includes(preset.id);
        const dirReady = !!(preset.dir && fs.existsSync(preset.dir))
          || !!(preset.id === 'antigravity' && preset.sessionDb && fs.existsSync(preset.sessionDb));
        if (!dirReady) {
          if (!preset.process) continue;
          const spec = launcher.agentSpec(preset);
          if (!spec || spec.kind !== 'app') continue;
          if (!config.data.agents.find((a) => a && a.id === preset.id)) {
            if (tombstoned) continue;
            config.data.agents.push({ ...preset }); changed = true;
          }
          continue;
        }
        const existing = config.data.agents.find((a) => a && a.id === preset.id);
        if (!existing) {
          if (tombstoned) continue;
          config.data.agents.push({ ...preset }); changed = true; continue;
        }
        for (const key of MODEL_KEYS) {
          if (preset[key] !== undefined && JSON.stringify(existing[key]) !== JSON.stringify(preset[key])) { existing[key] = preset[key]; changed = true; }
        }
      }
      // 只记真的进过 agents 的预置 id：没装的预置不该打墓碑，否则之后装上也永远进不来。
      config.data.agentsSeen = [...new Set([
        ...seen,
        ...AGENT_PRESETS.filter((p) => config.data.agents.some((a) => a && a.id === p.id)).map((p) => p.id),
      ])];
      if (changed) { config.save(); updateTrayMenu(); pushData(); }
      return;
    }
    config.data.agents = AGENT_PRESETS.filter((a) => launcher.agentSpec(a).kind === 'app' || (a.dir && fs.existsSync(a.dir))
      || (a.id === 'antigravity' && a.sessionDb && fs.existsSync(a.sessionDb)));
    config.data.agentsSeen = config.data.agents.map((a) => a.id);
    config.save(); updateTrayMenu(); pushData();
  });
  refreshAll({ force: true, reason: 'startup' });
  scheduleRefresh();
  stopUpdateChecks = scheduleUpdateChecks({ app, check: () => updaterController().check(), log });
  activityTimer = setInterval(checkActivity, 10000);
  samplePowerLoad();
  setInterval(samplePowerLoad, POWER_SAMPLE_MS);
  // 前台窗口 1 秒一次（角色跟手）；任务栏/工作区探测 5 秒一次即可，首次仍在 whenReady 开头立即跑。
  setInterval(() => {
    checkWindows();
    showUpdateReminder();
  }, 1000);
  checkWindows();
  setInterval(updateScreenAreas, 5000);
  setInterval(checkQuotaResets, 15000);
  setInterval(checkGiftReminders, 60000);
  powerMonitor.on('resume', () => setTimeout(() => refreshAll({ force: true, reason: 'resume' }), 5000));
  powerMonitor.on('resume', checkUpdatesOnResume);
  screen.on('display-metrics-changed', () => setTimeout(() => { updateScreenAreas(); ensureOnScreen(); updateCharRailPosition(true); }, 500));
  if (IS_WIN && !dataDirArg) {
    const links = ownedStartupLinks();
    if (links.some(file => file !== startupLnk())) setAutostart(true);
    else { config.data.autostart = links.length > 0; updateTrayMenu(); }
  }
  if (!app.isPackaged && process.env.AIPET_DEBUG_SCRIPT) {
    try { require(process.env.AIPET_DEBUG_SCRIPT)({ app, petWin: () => petWin, settingsWin: () => settingsWin, setAppearance, refreshAll, sendPet, checkWindows, currentSelection: characterSelection, openSettings, openHandoffPicker, updatePetFullscreenVisibility, setPetVisible, settle, log, ROOT, emit: (ch, payload) => ipcMain.emit(ch, {}, payload), petBox: () => petBox, buildMenuTemplate, openProjectPanel, closePanel, panel: () => panelWin, panelShown: () => panelShown, refreshQuips, shot: async (file, x, y, w, h) => { const { desktopCapturer } = require('electron'); const d = screen.getPrimaryDisplay(); const sf = d.scaleFactor; const srcs = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: Math.round(d.size.width * sf), height: Math.round(d.size.height * sf) } }); const src = srcs.find((s) => String(s.display_id) === String(d.id)) || srcs[0]; const img = src.thumbnail.crop({ x: Math.round(x * sf), y: Math.round(y * sf), width: Math.round(w * sf), height: Math.round(h * sf) }); fs.writeFileSync(path.join(ROOT, file), img.toPNG()); log('shot', file); }, capture: async (win, file) => { const img = await win.webContents.capturePage(); fs.writeFileSync(path.join(ROOT, file), img.toPNG()); log('captured', file, win.getBounds()); } }); } catch (e) { log('debug script failed', e); }
  }
  if (process.argv.includes('--smoke-test') && dataDirArg) {
    require('./smoke-test')({ app, petWin: () => petWin, settingsWin: () => settingsWin, setAppearance, config, state, pushData, userData, ROOT, CHARACTERS, winsnap, liveCapabilities, componentStatus });
  }
});
