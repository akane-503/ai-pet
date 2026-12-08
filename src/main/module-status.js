'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { buildModuleTree } = require('./module-tree');
const cursorModel = require('./cursor-model');

const exec = promisify(execFile);

const { locateProject, samePath, cliPath, readLegacyProject } = require('./project-status');

/** 宿主 → 桌宠角色（与 Schlenk 的 HOST_CHARACTER 同口径；Cursor 不给固定角色）。 */
const HOST_CHARACTER = Object.freeze({
  codex: 'codex',
  zcode: 'zcode',
  dsh: 'deepseek',
  deepseek: 'deepseek',
  claude: 'claude',
  gemini: 'gemini',
  antigravity: 'gemini',
  kimi: 'kimi',
});

const HOST_LABELS = Object.freeze({
  codex: 'Codex',
  cursor: 'Cursor',
  zcode: 'Zcode',
  dsh: 'DSH（DeepSeek）',
  deepseek: 'DeepSeek',
  claude: 'Claude Code',
  gemini: 'Gemini',
  antigravity: 'Antigravity',
  kimi: 'Kimi',
});

const PHASE_LABELS = Object.freeze({
  starting: '启动中',
  thinking: '思考推理中',
  editing: '正在改代码',
  running_cmd: '正在跑命令',
  killed: '进程被中断',
});

const INTERRUPT_LABELS = Object.freeze({
  'plan-confirm': '计划待确认',
  'decision-escalation': '过线决策待批',
  'accept-gap': '验收缺口待拍板',
});

const STAGE_LABELS = Object.freeze({
  queued: '排队中',
  open: '待办',
  assigned: '进行中',
  working: '进行中',
  'in-progress': '进行中',
  waiting: '暂等',
  blocked: '卡住了',
  failed: '失败了',
  review: '待验收',
  ready: '待验收',
  'for-review': '待验收',
  done: '完成',
  ended: '已结束',
  canceled: '已取消',
  cancelled: '已取消',
});

const DONE_STAGES = new Set(['done', 'ended', 'canceled', 'cancelled']);
const ACTIVE_STAGES = new Set(['in-progress', 'working', 'assigned']);
const HOST_STATE_LABELS = Object.freeze({
  ok: '额度充足',
  low: '额度偏低',
  exhausted: '额度用尽',
  unknown: '额度未知',
});
const TONE_ORDER = Object.freeze({ stuck: 0, active: 1, idle: 2, review: 3, off: 4 });

function oneLine(value, max) {
  const text = String(value ?? '')
    .replace(/\u001b\[[0-9;]*m/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

/** 看板优先显示中文进展；只有英文日志时退回下一步候选，避免一屏英文。 */
function preferChinese(...values) {
  for (const value of values) {
    const text = oneLine(value, 120);
    if (text && /[\u4e00-\u9fff]/.test(text)) return text;
  }
  return '';
}

function hostCharacter(host) {
  return HOST_CHARACTER[host] || '';
}

function hostLabel(host, hostConfig, labels) {
  const configured = hostConfig && hostConfig.hosts && hostConfig.hosts[host];
  const fromStatus = labels && labels.get(host);
  return oneLine(fromStatus || (configured && configured.label) || HOST_LABELS[host] || host || '未知工具', 32);
}

function stageClass(stage) {
  if (stage === 'for-review' || stage === 'review' || stage === 'ready') return 'review';
  if (stage === 'blocked' || stage === 'failed') return 'stuck';
  if (stage === 'queued' || stage === 'open') return 'queued';
  if (stage === 'waiting') return 'waiting';
  if (stage === 'done') return 'done';
  return 'doing';
}

function ago(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '一段时间';
  if (seconds < 60) return '不到 1 分钟';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return minutes + ' 分钟';
  const hours = Math.round(minutes / 60);
  if (hours < 48) return hours + ' 小时';
  return Math.round(hours / 24) + ' 天';
}

/** 心跳只给一句人话：活跃（含 Schlenk 实时动作阶段）、空闲多久、可能卡住或已经停了。 */
function heartbeatOf(stage, run) {
  if (stage === 'for-review' || stage === 'review' || stage === 'ready') return { tone: 'review', text: '等待验收' };
  if (stage === 'blocked') return { tone: 'stuck', text: '卡住了' };
  if (stage === 'failed') return { tone: 'stuck', text: '执行失败' };
  if (stage === 'waiting') return { tone: 'idle', text: '暂等中' };
  if (!run) return { tone: 'off', text: '还没有运行记录' };
  if (!run.running) {
    if (run.phase === 'killed') return { tone: 'stuck', text: '后台进程被中断' };
    return { tone: 'off', text: '已经停了' };
  }
  if (run.stale || (run.idleSec !== null && run.idleSec > 300)) {
    return { tone: 'stuck', text: '可能卡住 · ' + ago(run.idleSec) + '没动静' };
  }
  if (run.idleSec !== null && run.idleSec > 60) {
    return { tone: 'idle', text: '空闲 ' + ago(run.idleSec) };
  }
  const phaseText = run.phase && PHASE_LABELS[run.phase];
  return { tone: 'active', text: phaseText ? '活跃 · ' + phaseText : '活跃 · 刚刚有进展' };
}

function sanitizeRun(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    log: typeof raw.log === 'string' ? raw.log : '',
    cwd: typeof raw.cwd === 'string' ? raw.cwd : '',
    running: !!raw.running,
    phase: typeof raw.phase === 'string' ? oneLine(raw.phase, 24) : '',
    lastAction: typeof raw.lastAction === 'string' ? oneLine(raw.lastAction, 120) : '',
    idleSec: Number.isFinite(raw.idleSec) ? raw.idleSec : null,
    stale: !!raw.stale,
    changedFiles: Number.isFinite(raw.changedFiles) ? raw.changedFiles : null,
    lastLine: oneLine(raw.lastLine, 160),
    tokensUsed: Number.isFinite(raw.tokensUsed) ? raw.tokensUsed : null,
  };
}

function workerView(raw, hostConfig, labels, cursorInfo) {
  const stage = oneLine(raw.stage, 24).toLowerCase();
  const host = oneLine(raw.host, 24);
  const run = sanitizeRun(raw.run);
  // Cursor 的角色/模型只认本机当前会话；本机读不到就显示未知，不沿用 PM 的 grok / cursor-auto。
  const cursor = host === 'cursor' ? cursorModel.hostFields(cursorInfo) : null;
  const history = (Array.isArray(raw.hostHistory) ? raw.hostHistory : [])
    .filter((item) => typeof item === 'string' && item)
    .map((item) => ({
      host: item,
      character: item === 'cursor' ? (cursor ? cursor.character : '') : hostCharacter(item),
      label: hostLabel(item, hostConfig, labels),
    }));
  const progress = preferChinese(raw.conclusion, run && run.lastAction, raw.reason, run && run.lastLine, raw.gap)
    || '还没有新的进展回写。';
  return {
    title: oneLine(raw.title, 80) || '未命名工单',
    stage,
    stageLabel: STAGE_LABELS[stage] || '进行中',
    working: ACTIVE_STAGES.has(stage) && run?.running === true,
    stageClass: stageClass(stage),
    host,
    hostLabel: hostLabel(host, hostConfig, labels),
    character: cursor ? cursor.character : (oneLine(raw.character, 24) || hostCharacter(host)),
    history,
    rerouted: !!raw.rerouted || history.length > 1,
    progress,
    gap: preferChinese(raw.gap),
    heartbeat: heartbeatOf(stage, run),
    run,
  };
}

function hostCosts(workers, hostConfig) {
  const costs = new Map();
  if (!hostConfig || !hostConfig.hosts) return costs;
  for (const worker of workers) {
    if (!worker || typeof worker !== 'object') continue;
    const host = oneLine(worker.host, 24);
    const tokens = worker.run && Number.isFinite(worker.run.tokensUsed) ? worker.run.tokensUsed : 0;
    if (!host || !tokens) continue;
    const model = hostConfig.hosts[host] && hostConfig.hosts[host].model;
    if (!model) continue;
    const price = Number(model.outPrice) || 0;
    const currency = model.currency || 'CNY';
    const fx = Number(hostConfig.fx && hostConfig.fx[currency]) || (currency === 'USD' ? 7.2 : 1);
    costs.set(host, (costs.get(host) || 0) + tokens / 1e6 * price * fx);
  }
  for (const [host, value] of costs) costs.set(host, Math.round(value * 100) / 100);
  return costs;
}

function hostView(raw, hostConfig, costs, cursorInfo) {
  const host = oneLine(raw.host, 24);
  const reported = HOST_STATE_LABELS[raw.state] ? raw.state : 'unknown';
  const headroom = reported !== 'unknown' && Number.isFinite(raw.headroom) ? Math.max(0, Math.min(1, raw.headroom)) : null;
  const state = headroom !== null && headroom <= 0.01 ? 'exhausted' : reported;
  const cost = costs.has(host) ? costs.get(host) : null;
  const cursor = host === 'cursor' ? cursorModel.hostFields(cursorInfo) : null;
  return {
    host,
    label: oneLine(raw.label, 40) || hostLabel(host, hostConfig),
    character: cursor ? cursor.character : (oneLine(raw.character, 24) || hostCharacter(host)),
    state,
    stateLabel: HOST_STATE_LABELS[state],
    headroom,
    percent: headroom === null ? null : Math.round(headroom * 100),
    note: oneLine(raw.note, 120),
    free: !!raw.free,
    model: cursor ? (cursorInfo?.ok ? cursor.model : '') : oneLine(raw.model, 40),
    costCny: cost,
  };
}

function stripTicketIds(text) {
  return String(text ?? '')
    .replace(/\[?[TD]-\d+\]?\s*[·:：-]?\s*/gi, '')
    .trim();
}

/**
 * 提取 Schlenk 置顶审批屏障卡片（status.inbox.barrier 或 personQueue 待赞助人事项）。
 * 隐藏内部 T-xxx / D-xxx 编号，只给人类可直接阅读的置顶审批与缓冲计数。
 */
function buildBarrierView(source) {
  const rawBarrier = source && source.inbox && source.inbox.barrier;
  let pinned = Array.isArray(rawBarrier && rawBarrier.pinned) ? rawBarrier.pinned : [];
  if (!pinned.length && Array.isArray(source && source.personQueue)) {
    pinned = source.personQueue
      .filter((item) => item && item.waitingOn === 'sponsor')
      .map((item) => ({
        interrupt: item.interrupt || item.kind || 'decision-escalation',
        title: item.title || item.from || '',
        question: item.question || item.summary || '',
      }));
  }
  if (!pinned.length) return null;
  const bufferedCount = Number.isFinite(Number(rawBarrier && rawBarrier.bufferedCount))
    ? Math.max(0, Number(rawBarrier.bufferedCount))
    : 0;
  const items = pinned.slice(0, 5).map((item) => {
    const kindLabel = INTERRUPT_LABELS[item.interrupt] || '待拍板事项';
    const cleanTitle = oneLine(stripTicketIds(item.title), 80) || kindLabel;
    const cleanQuestion = oneLine(stripTicketIds(item.question), 140);
    return {
      kindLabel,
      title: cleanTitle,
      question: cleanQuestion && cleanQuestion !== cleanTitle ? cleanQuestion : '',
    };
  });
  const headline = '有 ' + pinned.length + ' 项等你确认';
  return {
    active: true,
    pinnedCount: pinned.length,
    bufferedCount,
    headline,
    items,
  };
}

function compareWorkers(a, b) {
  const order = (TONE_ORDER[a.heartbeat.tone] ?? 9) - (TONE_ORDER[b.heartbeat.tone] ?? 9);
  return order || a.title.localeCompare(b.title, 'zh-CN');
}

/**
 * 把 team status --json 的 workers[] / hosts[] 变成协作看板可直接渲染的人话数据。
 * 不返回 ticketId、日志正文或任何旧版 org/report 字段。
 */
function buildTeamboard(status, options = {}) {
  const source = status && typeof status === 'object' ? status : {};
  const tree = buildModuleTree(source);
  let total = tree.root.total || 0;
  let done = tree.root.completed || 0;
  if (!total && source.ticketSummary && Number.isFinite(source.ticketSummary.total)) {
    const counts = source.ticketSummary.counts || {};
    total = Math.max(0, source.ticketSummary.total - (counts.canceled || 0) - (counts.ended || 0));
    done = counts.done || 0;
  }
  const hostConfig = options.hostConfig || null;
  const cursorInfo = options.cursorInfo;
  const rawWorkers = Array.isArray(source.workers) ? source.workers : [];
  const rawHosts = Array.isArray(source.hosts) ? source.hosts : [];
  const labels = new Map(rawHosts
    .filter((host) => host && typeof host === 'object' && typeof host.host === 'string')
    .map((host) => [host.host, host.label]));
  const costs = hostCosts(rawWorkers, hostConfig);
  const workers = rawWorkers
    .filter((worker) => worker && typeof worker === 'object')
    .map((worker) => workerView(worker, hostConfig, labels, cursorInfo))
    .filter((worker) => !DONE_STAGES.has(worker.stage))
    .sort(compareWorkers);
  const activeWorkers = workers.filter(worker => worker.working).length;
  const remaining = Math.max(0, total - done);
  const awaitingReview = workers.filter(worker => worker.heartbeat.tone === 'review').length;
  const hosts = rawHosts
    .filter((host) => host && typeof host === 'object')
    .map((host) => hostView(host, hostConfig, costs, cursorInfo));
  const barrier = buildBarrierView(source);
  return {
    goal: tree.goal,
    progress: {
      done,
      total,
      remaining,
      activeWorkers,
      awaitingReview,
      percent: total ? Math.round(done / total * 100) : 0,
    },
    ...(barrier ? { barrier } : {}),
    workers,
    hosts,
    generatedAt: typeof source.generatedAt === 'string' ? source.generatedAt : '',
  };
}

async function readHostConfig(root) {
  const file = path.join(root, '.team', 'hosts.json');
  const info = await fs.stat(file).catch(() => null);
  if (!info?.isFile() || info.size > 512 * 1024) return null;
  try {
    const data = JSON.parse(await fs.readFile(file, 'utf8'));
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

async function runStatus(root) {
  const cli = cliPath();
  if (!cli || !(await fs.stat(cli).catch(() => null))?.isFile()) {
    throw new Error('未找到 Schlenk。请在设置的扩展页检查命令行路径。');
  }
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  delete env.NODE_OPTIONS;
  const { stdout } = await exec(process.execPath, [cli, 'status', '--json'], {
    cwd: root, env, encoding: 'utf8', timeout: 20000, maxBuffer: 4 * 1024 * 1024, windowsHide: true,
  });
  return JSON.parse(stdout);
}

/**
 * Reads `team status --json` and returns the project goal, module tree and a
 * user-facing collaboration board (workers, heartbeat, quota and cost).
 */
async function readModuleProgress(directory, options = {}) {
  const location = await locateProject(directory);
  const { root } = location;
  const teamDir = path.join(root, '.team');
  const legacy = await fs.stat(path.join(teamDir, 'local', 'board.json')).catch(() => null);
  const current = await fs.stat(path.join(teamDir, 'board.json')).catch(() => null);
  if (legacy?.isFile() && !current?.isFile()) {
    const project = await readLegacyProject(location);
    const stages = { open: 'pending', working: 'doing', ready: 'review', blocked: 'gap',
      waiting: 'gap', done: 'done', ended: 'canceled' };
    const modules = project.tickets.map((task) => ({
      id: task.id, title: task.title, status: stages[task.status] || task.status,
      parentGoal: task.nodeId.replace(/^module:/, ''), gap: task.summary,
    }));
    const tree = buildModuleTree({ name: project.name, modules });
    const teamboard = buildTeamboard({ name: project.name, charter: { goal: tree.goal }, modules });
    return { root, name: project.name, goal: tree.goal, modules: tree.modules, moduleTree: tree.root, teamboard };
  }
  const status = await (options.run || runStatus)(root);
  if (!status || status.schemaVersion !== 1 || typeof status.repo?.root !== 'string'
    || !samePath(status.repo.root, root)) {
    throw new Error('无法读取项目状态，请检查 Schlenk 项目目录。');
  }
  const tree = buildModuleTree(status);
  const hostConfig = await readHostConfig(root);
  return {
    root,
    name: status.repo.name || path.basename(root),
    goal: tree.goal,
    modules: tree.modules,
    moduleTree: tree.root,
    teamboard: buildTeamboard(status, { hostConfig, cursorInfo: options.cursorInfo }),
  };
}

module.exports = { readModuleProgress, buildTeamboard };
