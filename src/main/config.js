'use strict';
// 配置与持久化状态（JSON 文件，存放在 %APPDATA%/ai-pet/）
const fs = require('fs');
const path = require('path');
const os = require('os');

const WIN_HOME = process.env.USERPROFILE || os.homedir();

// 常见 agent 预设：process 进程名（| 分隔）、title 窗口标题正则、dir 会话目录、look 借用哪个内置角色的立绘
const AGENT_PRESETS = [
  { id: 'cursor', name: 'Cursor', process: 'Cursor.exe', look: 'claude', url: 'https://cursor.com' },
  { id: 'trae', name: 'Trae', process: 'Trae.exe|Trae CN.exe', look: 'seed', url: 'https://www.trae.ai' },
  { id: 'windsurf', name: 'Windsurf', process: 'Windsurf.exe', look: 'gemini', url: 'https://windsurf.com' },
  { id: 'kiro', name: 'Kiro', process: 'Kiro.exe', look: 'grok', url: 'https://kiro.dev' },
  // Qoder 的会话是两层目录：~/.qoder-cn/projects/<路径编码>/<uuid>.jsonl；活动扫描要单独下钻一层。
  { id: 'qoder', name: 'Qoder', process: 'Qoder IDE.exe|Qoder.exe', look: 'qoder', dir: path.join(WIN_HOME, '.qoder-cn', 'projects'), url: 'https://qoder.com' },
  { id: 'codebuddy', name: 'CodeBuddy', process: 'CodeBuddy.exe', look: 'kimi', url: 'https://www.codebuddy.ai' },
  { id: 'workbuddy', name: 'WorkBuddy', process: 'WorkBuddy.exe', look: 'qwen', dir: path.join(WIN_HOME, '.workbuddy', 'sessions'), url: 'https://www.workbuddy.cn' },
  { id: 'pi', name: 'Pi', look: 'claude', dir: path.join(WIN_HOME, '.pi', 'agent', 'sessions'), modelFile: path.join(WIN_HOME, '.pi', 'agent', 'settings.json'), modelPath: 'defaultModel', modelCatalog: [path.join(WIN_HOME, '.pi', 'agent', 'models.json'), path.join(WIN_HOME, '.pi', 'agent', 'models-store.json')], cli: 'pi', url: 'https://pi.dev' },
  // MiniMax Code 只有精确进程名可认（exe 名含空格，别写成通配）。会话在 sqlite，不填 dir/modelFile（不走目录扫描）。
  // sessionDb 是只读活动/会话来源：~/.minimax/v2/sqlite/runtime-state.sqlite（WAL 模式）。
  { id: 'minimax-code', name: 'MiniMax Code', process: 'MiniMax Code.exe', look: 'minimax', sessionDb: path.join(WIN_HOME, '.minimax', 'v2', 'sqlite', 'runtime-state.sqlite'), url: 'https://www.minimax.io' },
  // Antigravity：会话在 ~/.gemini/antigravity 的 sqlite（不填 dir：目录里后台 agent 常驻写，mtime 噪声大）。
  // sessionDb 是只读活动来源：conversation_summaries.last_user_input_time = 最近一次真人输入时间。
  { id: 'antigravity', name: 'Antigravity', process: 'Antigravity.exe', look: 'gemini', sessionDb: path.join(WIN_HOME, '.gemini', 'antigravity', 'conversation_summaries.db'), url: 'https://antigravity.google' },
  { id: 'yuanbao', name: '元宝', process: 'yuanbao.exe', title: '^腾讯元宝', look: 'deepseek', url: 'https://yuanbao.tencent.com' },
];

function defaultConfig() {
  return {
    version: 1,
    // 顶层：项目锁定（绝对路径；空字符串 = 自动跟随最近真实输入）。
    // ZCode 单窗口内切项目时焦点不可读，锁定后不再跟随，重启保持。
    projectLock: '',
    // Schlenk 命令行（优先 bin/schlenk.mjs，兼容旧 team.mjs）：绝对路径；空 = 自动查找全局安装。
    pmCliPath: '',
    appearance: {
      scale: 1.25,
      character: 'auto',          // auto | deepseek | codex | claude | glm | gemini | cat ...
      favorite: 'deepseek',       // auto 模式下无活动时回落的角色
      deepseekSkin: 'classic',    // classic(原版胸像) | chibi(Q版胸像) | svg
      customImages: {},           // characterId -> 本机图片路径（覆盖内置立绘）
      bubbleOn: true,
      handoffActionStyle: 'classic', // classic | orbit | edge
      bubbleSeconds: 5,
      headpatStyle: 'rub',        // rub(原版揉头节奏) | gentle(轻拍差分)
      sound: 'off',               // off | duck | fx1
      volume: 0.6,
      peakMode: 'default',        // default | liang | strong | off
      alwaysOnTop: true,
      showOverFullscreen: true,   // 其他应用全屏时仍显示；关闭后仅在桌宠所在屏幕临时隐藏
      snapScreen: true,
      snapWindows: true,
      charRailOn: true,           // 旧开关（兼容）；新界面用 charRailMode
      charRailMode: 'summon',     // summon(默认：鼠标靠近/点击桌宠才展开) | always(常显完整信息) | off
      fullAmountCNY: 100,         // 余额多少算“吃饱”（影响体型）
      opacity: 1,
      quipsOn: true,
      idleQuipMin: 6,             // 闲置时每隔约 N 分钟随口说一句（0 关闭）
    },
    refresh: { intervalSec: 300, newsIntervalMin: 60 },
    providers: [
      { id: 'cursor', type: 'cursor', name: 'Cursor / Grok Bot', enabled: false, warnPercent: 90, character: 'grok' },
      { id: 'deepseek', type: 'deepseek', name: 'DeepSeek', enabled: false, apiKey: '', lowBalance: 5, character: 'deepseek' },
      { id: 'codex', type: 'codex', name: 'Codex / ChatGPT', enabled: false, authPath: path.join(WIN_HOME, '.codex', 'auth.json'), codexHome: path.join(WIN_HOME, '.codex'), warnPercent: 90, character: 'codex' },
      { id: 'zhipu', type: 'zhipu', name: '智谱 GLM / Z.ai Coding Plan', enabled: false, baseUrl: 'https://api.z.ai', apiKey: '', warnPercent: 90, character: 'zcode' },
      { id: 'claude-oauth', type: 'claude-oauth', name: 'Claude 订阅', enabled: false, credentialsPath: path.join(WIN_HOME, '.claude', '.credentials.json'), warnPercent: 90, character: 'claude' },
      { id: 'gemini', type: 'gemini', name: 'Gemini CLI', enabled: false, baseUrl: '', apiKey: '', accessToken: '', userId: '', credentialsPath: path.join(WIN_HOME, '.gemini', 'oauth_creds.json'), project: '', auth: 'auto', warnPercent: 90, character: 'gemini' },
      { id: 'kimi', type: 'kimi', name: 'Kimi', enabled: false, agentDir: '', warnPercent: 90, character: 'kimi' },
      // Qoder 桌面版：只读本机日志里的额度快照（不读凭据、不联网），默认停用（用户自己开）。
      { id: 'qoder', type: 'qoder', name: 'Qoder', enabled: false, logDir: '', warnPercent: 90, character: 'qoder' },
      // Kimi API（Moonshot 开放平台）：按量余额，和 Kimi 桌面版不是同一个额度源。
      // 默认停用；启动时若 ZCode 里配了 moonshot-kimi 的 Key，会补种 Key 并启用（见 main.js）。
      { id: 'kimi-api', type: 'moonshot', name: 'Kimi API', enabled: false, baseUrl: 'https://api.moonshot.cn', apiKey: '', lowBalance: 5, warnPercent: 90, character: 'kimi' },
      // MiniMax：M Plan 订阅（5 小时/每周窗口）与按量 API（钱包余额）共用 type。
      // 默认停用；启动时若 ZCode 里配了 minimax-m-plan-* 的 Key，会补种 Key 并启用（见 main.js）。
      { id: 'minimax-plan', type: 'minimax', name: 'MiniMax M Plan', enabled: false, auth: 'plan', baseUrl: 'https://www.minimax.cn', character: 'minimax', warnPercent: 90 },
    ],
    providersSeen: [],         // 合入过配置的内置服务商 id；新版本新增项据此补进老配置，删除过的不会复活
    providersOff: [],           // 用户显式停用的源 id 墓碑（主进程独占）：自动启用不碰它
    features: { handoff: false }, // 兼容旧版配置的交接偏好
    components: { modelApi: false, handoff: false, pm: false },
    notify: {
      toast: false, bubble: true, sound: false,
      alertMode: 'quiet',       // quiet(默认：仅角标 + 使用时气泡) | toast(系统通知) | bubble(全部气泡)
      resets: true, gifts: true, newModels: false, lowBalance: true, announcements: false, rss: false,
      toolNews: false, toolNewsIntervalMin: 10,
      giftRemindMin: 30,        // 送额度待领取的重复提醒间隔（分钟，0 = 只提醒一次）
      stuckTips: true,          // 额度用完时提示出路（ZCode 重置机会 / Codex credits / 等自动重置）
      quietHours: '',            // 例如 "23:00-08:00"
      rssFeeds: [],              // { name, url, enabled }
    },
    activity: {
      mode: 'auto',
      windowMin: 15,
      codexDir: path.join(WIN_HOME, '.codex'),
      claudeDir: '',              // 自动探测（WSL 或本机）
      geminiDir: path.join(WIN_HOME, '.gemini'),
      qwenDir: path.join(WIN_HOME, '.qwen'),
      zcodeDir: path.join(WIN_HOME, '.zcode'),
      kimiDir: path.join(process.env.APPDATA || path.join(WIN_HOME, 'AppData', 'Roaming'), 'kimi-desktop', 'kimi-agent'),
      claudeSettingsPath: '',
    },
    quips: { enabled: false, reuseQuotaKey: false, apiKey: '', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', intervalHours: 24, perCharacter: 25, keep: 80 },   // 用户主动启用后，使用自己的 DeepSeek Key 生成台词
    agents: null,               // null = 首次启动时按本机已装的 AGENT_PRESETS 自动填
    agentsSeen: [],             // 合入过配置的工具预置 id；用户删过的内置预置不会在这里复活
    launch: {},                 // characterId -> { kind: app|store|wsl-cli|cli|url, label, target, match, distro, command, cwd }
    layout: { x: null, y: null, snapped: null },
    autostart: false,
    firstRunDone: false,
    quotaOnboardingDone: false,
  };
}

function deepMerge(base, extra) {
  if (Array.isArray(base) || Array.isArray(extra)) return extra !== undefined ? extra : base;
  if (typeof base !== 'object' || base === null) return extra !== undefined ? extra : base;
  const out = { ...base };
  for (const k of Object.keys(extra || {})) {
    out[k] = (typeof base[k] === 'object' && base[k] !== null && !Array.isArray(base[k]) && typeof extra[k] === 'object' && extra[k] !== null && !Array.isArray(extra[k]))
      ? deepMerge(base[k], extra[k]) : extra[k];
  }
  return out;
}

// Windows 记事本 / PowerShell 5 保存 UTF-8 时会在开头写 BOM；JSON.parse 不认，
// 会把正常配置误判为损坏并回退旧备份，导致用户最近的设置静默丢失。
function parseJsonFile(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

function isConfigObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

class JsonStore {
  constructor(file, defaults) {
    this.file = file;
    this.defaults = defaults;
    this.data = null;
    this._timer = null;
  }
  load() {
    let raw = null;
    try { raw = parseJsonFile(this.file); if (!isConfigObject(raw)) throw new Error('配置格式错误'); }
    catch (e) {
      if (e.code !== 'ENOENT') {
        try { fs.copyFileSync(this.file, this.file + '.broken-' + Date.now(), fs.constants.COPYFILE_EXCL); } catch (_) { /* 保留原文件 */ }
        console.error('JSON 文件异常，尝试恢复备份:', path.basename(this.file));
      }
      try { raw = parseJsonFile(this.file + '.bak'); } catch (_) { raw = null; }
      if (!isConfigObject(raw)) raw = null;
    }
    this.data = deepMerge(this.defaults(), raw || {});
    // 组件选择只认真实存盘值：旧版配置按当时生效的行为迁移，全新配置保持全部关闭。
    if (this.data.components) require('./components').applyComponentMigration(this.data, raw || {});
    normalizeHandoffStyle(this.data);
    // providers 数组：补齐默认项缺失字段，并把新版本新增的内置服务商补进老配置
    if (Array.isArray(this.data.providers)) {
      const defs = this.defaults().providers;
      this.data.providers = this.data.providers.filter(isConfigObject).map((p) => {
        const d = defs.find((x) => x.id === p.id) || defs.find((x) => x.type === p.type) || {};
        return { ...d, ...p };
      });
      // 中继站不再是内置源：老配置里遗留的默认 relay 条目移除，用户真要时在设置里显式添加。
      this.data.providers = this.data.providers.filter((p) => !(p && p.id === 'relay' && p.type === 'newapi'));
      // providersSeen 记录已合入过的 id；用户删除过的内置项不会在这里复活
      const seen = (Array.isArray(this.data.providersSeen) ? this.data.providersSeen : []).filter((id) => id !== 'relay');
      for (const d of defs) if (!seen.includes(d.id) && !this.data.providers.some((p) => p.id === d.id)) this.data.providers.push({ ...d });
      this.data.providersSeen = [...new Set([...seen, ...defs.map((x) => x.id)])].filter((id) => id !== 'relay');
    }
    // providersOff 墓碑：只认非空字符串 id 并去重（渲染端整份回写不覆盖主进程这一份）。
    this.data.providersOff = [...new Set((Array.isArray(this.data.providersOff) ? this.data.providersOff : []).filter((id) => typeof id === 'string' && id.trim()))];
    return this.data;
  }
  save() {
    normalizeHandoffStyle(this.data);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
      try { const prev = parseJsonFile(this.file); if (isConfigObject(prev)) fs.copyFileSync(this.file, this.file + '.bak'); } catch (_) { /* 首次保存或损坏文件不覆盖有效备份 */ }
      fs.renameSync(tmp, this.file);
      return true;
    } catch (e) { console.error('save failed', this.file, e.message); return false; }
  }
  saveSoon() {
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this.save(), 400);
  }
}

function normalizeHandoffStyle(config) {
  if (config?.appearance && !['classic', 'orbit', 'edge'].includes(config.appearance.handoffActionStyle)) {
    config.appearance.handoffActionStyle = 'classic';
  }
}

function defaultState() {
  return {
    handoffReturns: [],   // project/tool -> original local session reference; no transcript text
    handoffWorkspaces: [], // 来源会话引用 -> 已确认的项目目录；不跨会话复用
    handoffTimings: [],   // completed request durations/workload only, no conversation contents
    snapshots: {},        // providerId -> 最近一次成功结果
    ledgers: {},          // providerId -> { date, lastBalance, lastCurrency, todayUsage, history[] }
    models: {},           // providerId -> [model ids]
    announcements: {},    // providerId -> [ids]
    rssSeen: {},          // url -> [guids]
    newsStatus: {},       // url -> latest public feed check; no account credentials
    notifications: [],    // { id, ts, kind, title, body, providerId, read }
    giftClaims: [],       // 送额度待领取：{ key, providerId, windowKey, label, granted, remaining, resetsAt, claimed }
    lastActive: null,     // 最近活跃的 providerId
    lastActiveAt: 0,
    codexModels: [],      // codex models_cache 里的 slug 列表
    maxBalanceSeen: {},   // providerId -> 观测过的最大余额（用于体型）
    lastUsedAt: {},       // providerId -> 最近一次「数据有变化」的时间戳（毫秒）
    toolLastActiveAt: {}, // 工具键 -> 最近一次工具活动时间戳（毫秒）
    alertPolicy: { version: 1, lastPopupAt: '', lastPopupByHost: {}, lastDigestAt: '' }, // 提醒冷却（全局/同宿主/每日汇总）
    quips: { updatedAt: 0, byCharacter: {}, lastError: null },
  };
}

module.exports = { JsonStore, defaultConfig, defaultState, deepMerge, WIN_HOME, AGENT_PRESETS };
