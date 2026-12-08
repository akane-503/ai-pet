'use strict';

/*
 * 团队驾驶舱数据层（m-team-radar）。
 *
 * 只读：合并 PM 票（.team/tickets.json）、旧任务板（.team/local/board.json）、
 * git 事实与活动心跳，按 .team/specs/team-cockpit.md 第 2-6 节输出统一六泳道模型。
 * 本模块不写 .team/**、不改 package.json、不调用 accept/integrate/merge/reject、
 * 不删除工作树，也不写验收台账和事件账本（写操作属于界面/事件模块）。
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const { cliPath } = require('./project-status');
const { readAckLedger, ackProjectKey, ackForTicket } = require('./cockpit');
const cursorModel = require('./cursor-model');
const claudeSessions = require('./claude-sessions');

const exec = promisify(execFile);

const GIT = ['--no-optional-locks', '--no-pager', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath='];

/** 六泳道，顺序即界面顺序。 */
const LANES = Object.freeze([
  { key: 'confirm', label: '等你确认' },
  { key: 'review', label: '待管理员验收' },
  { key: 'working', label: '进行中' },
  { key: 'queued', label: '排队中' },
  { key: 'landed', label: '已落地' },
  { key: 'blocked', label: '卡住' },
]);

const PM_ARCHIVED = new Set(['done', 'ended', 'canceled', 'cancelled']);
const LEGACY_ARCHIVED = new Set(['已完成', '关闭']);
const PM_SUBMITTED = new Set(['ready']);
const LEGACY_SUBMITTED = new Set(['待验收', '已集成']);
const PM_WORKING = new Set(['assigned', 'working']);
const LEGACY_WORKING = new Set(['进行中']);
const BLOCKED_STATUS = new Set(['blocked', 'failed', '待仲裁', '阻塞']);
const STUCK_IDLE_MINUTES = 180;
const WORKTREE_RECENT_MS = 24 * 60 * 60 * 1000;

const STAGE_LABELS = Object.freeze({
  open: '待办',
  assigned: '已指派',
  working: '进行中',
  waiting: '暂等',
  ready: '待验收',
  blocked: '卡住',
  failed: '失败',
  done: '完成',
  ended: '已结束',
  canceled: '已取消',
  待认领: '待认领',
  进行中: '进行中',
  待验收: '待验收',
  已集成: '已集成',
  已完成: '已完成',
  关闭: '关闭',
  阻塞: '阻塞',
  等人: '等人',
  待仲裁: '待仲裁',
  驳回: '驳回',
});

const HOST_CHARACTER = Object.freeze({
  codex: 'codex', zcode: 'zcode', dsh: 'deepseek', deepseek: 'deepseek',
  claude: 'claude', gemini: 'gemini', antigravity: 'gemini', kimi: 'kimi',
});

const HOST_LABELS = Object.freeze({
  codex: 'Codex', cursor: 'Cursor', zcode: 'Zcode', dsh: 'DSH（DeepSeek）', deepseek: 'DeepSeek',
  claude: 'Claude Code', gemini: 'Gemini', antigravity: 'Antigravity', kimi: 'Kimi',
});

/** 额度状态四态，未知不冒充充足。 */
const HOST_STATES = new Set(['ok', 'low', 'exhausted']);

const WORKTREE_SCRATCH_TOKENS = ['product-', 'install-', 'local-', '-local', 'before-'];

const CACHE_MS = 60 * 1000;
const GIT_FACT_TTL_MS = 5 * 60 * 1000;
const STATUS_FAIL_TTL_MS = 10 * 60 * 1000;
const WORKTREE_FACT_MAX = 128;
const BRANCH_FACT_MAX = 256;
const MERGE_FACT_MAX = 256;
const PATH_CACHE_MAX = 512;
const PATH_CACHE_TTL_MS = 5 * 60 * 1000;

const radarCache = new Map();
const statusCache = new Map();
// 本机旧版 CLI 会把 status --json 报成 bad status：失败也记 10 分钟，
// 免得每次 60 秒刷新都白等一次 1.8 秒的进程启动。
const statusFailCache = new Map();
// 工作树的 head/status/log：只给被看板/票据引用的树补，5 分钟内不重复 spawn。
const worktreeFactsCache = new Map();
// 分支落地事实与 mergeSha 祖先结论：key 带 main 头，main 一变自然失效。
const branchFactsCache = new Map();
const mergeFactsCache = new Map();
// 工作树路径的 realpath：雷达里最热的系统调用，同一路径只算一次。
const canonicalCache = new Map();

function cacheRead(map, key, ttlMs, now = Date.now()) {
  const hit = map.get(key);
  if (!hit) return null;
  if (now - hit.at >= ttlMs) { map.delete(key); return null; }
  return hit.value;
}

/** 超过上限丢最旧（Map 插入序）：删掉再写回，命中会顺带续期顺序。 */
function cacheWrite(map, key, value, max, now = Date.now()) {
  map.delete(key);
  map.set(key, { at: now, value });
  while (max > 0 && map.size > max) map.delete(map.keys().next().value);
}

function oneLine(value, max) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

function isoOf(value) {
  if (value === null || value === undefined || value === '') return '';
  const ms = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : '';
}

function minutesBetween(at, now) {
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, Math.round((now - ms) / 60000));
}

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function hostCharacter(host) {
  return HOST_CHARACTER[host] || '';
}

function hostLabelOf(host) {
  return HOST_LABELS[host] || host || '';
}

/**
 * 宿主的额度事实：优先 team status --json 的 hosts[]（有 headroom/state 实况），
 * 缺的宿主用 .team/hosts.json 补角色、模型与免费标记，不补额度数字。
 */
function hostFact(raw, hostConfig) {
  const source = asObject(raw) || {};
  const host = oneLine(source.host, 24);
  if (!host) return null;
  const cfg = hostConfig && asObject(hostConfig.hosts) ? asObject(hostConfig.hosts[host]) : null;
  const modelCfg = cfg && asObject(cfg.model) ? cfg.model : null;
  const headroom = Number.isFinite(source.headroom) ? Math.max(0, Math.min(1, source.headroom)) : null;
  // Cursor 是多模型工具：PM status 只按宿主写死 grok / cursor-auto，先当未知，
  // 由主进程读到本机当前 composer 后再覆盖（见 cursor-model.applyHostFields）。
  const fixedModel = oneLine(source.model, 60) || oneLine(modelCfg && modelCfg.id, 60);
  const pinned = cursorModel.isPinnedHost(host, fixedModel);
  const provider = oneLine(source.provider, 40) || oneLine(cfg && cfg.provider, 40);
  const label = oneLine(source.label, 40) || oneLine(cfg && cfg.label, 40) || hostLabelOf(host);
  return {
    host,
    harness: host,
    label,
    harnessLabel: label,
    character: pinned ? '' : (oneLine(source.character, 24) || hostCharacter(host)),
    provider,
    quotaSource: provider,
    state: HOST_STATES.has(source.state) ? source.state : 'unknown',
    headroom,
    percent: headroom === null ? null : Math.round(headroom * 100),
    note: oneLine(source.note, 120),
    free: !!source.free,
    // model 是宿主/配置默认（旧字段，保留兼容）；observedModel 只由本机会话证据填写。
    model: pinned ? '' : fixedModel,
    harnessModel: pinned ? '' : fixedModel,
    observedModel: '',
    observedModelLabel: '未知',
    observedModelSource: '',
    observedAt: '',
    observedCharacter: '',
    costCny: Number.isFinite(source.costCny) ? source.costCny : null,
  };
}

function buildHosts(status, hostConfig) {
  const out = new Map();
  const listed = status && Array.isArray(status.hosts) ? status.hosts : [];
  for (const raw of listed) {
    const host = hostFact(raw, hostConfig);
    if (host) out.set(host.host, host);
  }
  const configured = hostConfig && asObject(hostConfig.hosts) ? Object.keys(hostConfig.hosts) : [];
  for (const key of configured) {
    const host = oneLine(key, 24);
    if (!host || out.has(host)) continue;
    out.set(host, hostFact({ host }, hostConfig));
  }
  return [...out.values()];
}

function sameRevision(a, b) {
  const left = String(a || '').toLowerCase();
  const right = String(b || '').toLowerCase();
  if (!left || !right) return false;
  return left === right || (left.length >= 7 && right.startsWith(left)) || (right.length >= 7 && left.startsWith(right));
}

function sanitizeRun(raw) {
  const source = asObject(raw);
  if (!source) return null;
  return {
    running: source.running === true,
    stale: !!source.stale,
    idleSec: Number.isFinite(source.idleSec) ? source.idleSec : null,
    log: typeof source.log === 'string' ? source.log : '',
    cwd: typeof source.cwd === 'string' ? source.cwd : '',
    lastLine: oneLine(source.lastLine, 160),
    phase: typeof source.phase === 'string' ? oneLine(source.phase, 24) : '',
    lastAction: typeof source.lastAction === 'string' ? oneLine(source.lastAction, 160) : '',
    tokensUsed: Number.isFinite(source.tokensUsed) ? source.tokensUsed : null,
    changedFiles: Number.isFinite(source.changedFiles) ? source.changedFiles : null,
  };
}

/** 兼容只读历史台账查询，阶段归位使用完整项目与版本标识。 */
function readAcks(userDataDir) {
  return Object.fromEntries(Object.entries(asObject(readAckLedger(userDataDir).acks) || {})
    .filter(([, ack]) => asObject(ack) && (ack.decision === 'ok' || ack.decision === 'issue')));
}

function branchFact(gitFacts, branch) {
  if (!gitFacts || !branch) return null;
  const branches = asObject(gitFacts.branches);
  return branches && asObject(branches[branch]) ? branches[branch] : null;
}

/** git 事实优先于板面状态；integration.mergeSha 已是 main 祖先也算落地。 */
function landedOf(fact, mergeSha, gitFacts) {
  // 分支 tip 与 main 同头：票刚切出分支、改动还没提交，git 只能说「是 main 的祖先」，
  // 不能据此算落地（T-017 就吃过这个亏，进行中的人被算进「已落地」）。宁可报未落地。
  if (fact && gitFacts && gitFacts.main && fact.head && sameRevision(fact.head, gitFacts.main)) return false;
  if (fact && (fact.landed === 'ancestor' || fact.landed === 'content')) return fact.landed;
  const merged = gitFacts && Array.isArray(gitFacts.merged) ? gitFacts.merged : [];
  if (mergeSha && merged.some((sha) => sameRevision(sha, mergeSha))) return 'ancestor';
  const unknown = gitFacts && Array.isArray(gitFacts.unknownShas) ? gitFacts.unknownShas : [];
  if (mergeSha && unknown.some((sha) => sameRevision(sha, mergeSha))) return 'unknown';
  if (fact) return fact.landed === 'unknown' ? 'unknown' : false;
  // 没有分支事实时，mergeSha 只能证明「已合入」；证明不了就是问不到，不当成未合入。
  if (mergeSha) return gitFacts && gitFacts.main ? false : 'unknown';
  return 'unknown';
}

/** 工作树路径对比：realpath 只算一次并缓存；路径不存在时退回 resolve。 */
function canonicalPath(value) {
  const text = String(value || '');
  if (!text) return '';
  const cached = cacheRead(canonicalCache, text, PATH_CACHE_TTL_MS);
  if (cached) return cached;
  let resolved;
  try { resolved = fs.realpathSync.native(text); } catch { resolved = path.resolve(text); }
  cacheWrite(canonicalCache, text, resolved, PATH_CACHE_MAX);
  return resolved;
}

function sameTreePath(a, b) {
  return !!a && !!b && path.relative(canonicalPath(a), canonicalPath(b)) === '';
}

/** 一次建好 规范路径 → 树 的索引；140 张票 × 100 棵树不再逐对进系统调用。 */
function treeIndexOf(trees) {
  const index = new Map();
  for (const tree of trees) {
    const key = tree && canonicalPath(tree.path);
    if (key && !index.has(key)) index.set(key, tree);
  }
  return index;
}

function treeFor(trees, index, worktree) {
  if (!worktree) return null;
  const hit = index ? index.get(canonicalPath(worktree)) : null;
  if (hit) return hit;
  // 大小写/别名差异兜底；canonical 已缓存，这里只是字符串比较。
  return trees.find((tree) => sameTreePath(tree.path, worktree)) || null;
}

function activityFromRun(run, now) {
  if (!run) return '';
  if (Number.isFinite(run.idleSec)) return isoOf(now - run.idleSec * 1000);
  if (run.running || run.lastLine) return isoOf(now);
  return '';
}

/**
 * 活动心跳按 2.5 的优先级取：PM run → .team/runs 日志 mtime → 工作树脏且 HEAD 较新。
 * 都没有就留空，界面显示「还没有运行记录」。
 */
function activityOf({ run, runLog, tree, now }) {
  let at = activityFromRun(run, now);
  if (at) return { at, source: 'run' };
  if (runLog && runLog.at) return { at: isoOf(runLog.at), source: 'log' };
  const fresh = tree && tree.headAt && now - Date.parse(tree.headAt) <= WORKTREE_RECENT_MS;
  if (tree && tree.dirty > 0 && fresh) return { at: isoOf(tree.headAt), source: 'worktree' };
  return { at: '', source: '' };
}

function pmItem(ticket, context) {
  const { now, workers, modules, worktrees, treeIndex, gitFacts, runLogs, leases } = context;
  const assignment = asObject(ticket.assignment) || {};
  const workerId = oneLine(assignment.workerId, 80);
  const worker = workers.find((item) => asObject(item) && (item.ticketId === ticket.id
    || (workerId && item.workerId === workerId))) || null;
  const workerStatus = worker && asObject(worker) ? worker : {};
  const status = oneLine(ticket.status, 32).toLowerCase();
  const worktree = oneLine(assignment.worktree || ticket.worktree || (asObject(ticket.launch) && ticket.launch.cwd), 400);
  const mod = asObject(modules['t:' + ticket.id]) || asObject(modules['w:' + workerId]);
  const branch = oneLine(assignment.branch || ticket.branch || (mod && mod.branch), 200);
  const host = oneLine(workerStatus.host, 24);
  const run = sanitizeRun(workerStatus.run);
  const runLog = workerId ? runLogs.get(workerId) || null : null;
  const tree = treeFor(worktrees, treeIndex, worktree);
  const activity = activityOf({ run, runLog, tree, now });
  const reports = Array.isArray(ticket.reports) ? ticket.reports.filter((report) => asObject(report)) : [];
  const last = reports.length ? reports[reports.length - 1] : null;
  const lease = leases.find((item) => item && item.ownerId && workerId && item.ownerId === workerId) || null;
  const leaseExpired = !!lease && Number.isFinite(Date.parse(lease.expiresAt)) && Date.parse(lease.expiresAt) <= now;
  return {
    id: oneLine(ticket.id, 40),
    source: 'pm',
    title: oneLine(ticket.title, 80) || '未命名工单',
    status,
    stage: status,
    stageLabel: STAGE_LABELS[status] || status,
    module: oneLine(ticket.nodeId, 80),
    host,
    hostLabel: hostLabelOf(host) || '未记录宿主',
    character: hostCharacter(host),
    sessionLabel: oneLine(assignment.sessionLabel, 80),
    workerId,
    worktree,
    worktreeRegistered: !!tree,
    branch,
    head: tree ? tree.head || '' : '',
    lastActivityAt: activity.at,
    activitySource: activity.source,
    idleMinutes: activity.at ? minutesBetween(activity.at, now) : null,
    needsHuman: false,
    landed: landedOf(branchFact(gitFacts, branch), '', gitFacts),
    changedFiles: branchFact(gitFacts, branch) ? branchFact(gitFacts, branch).changedFiles : null,
    blockedReason: '',
    leaseExpired,
    leaseActive: !!lease && !leaseExpired,
    summary: oneLine(last && (last.conclusion || last.summary), 200),
    gap: oneLine(last && last.gap, 200),
    deliverable: oneLine(last && last.deliverable, 300),
    evidenceAt: oneLine(last && last.at, 40),
    run,
    legacy: null,
  };
}

function legacyItem(id, task, context) {
  const { now, worktrees, treeIndex, gitFacts, runLogs } = context;
  const key = oneLine(task.id || id, 40);
  const dispatch = asObject(task.dispatch) || {};
  const evidence = Array.isArray(task.evidence) ? task.evidence.filter((item) => asObject(item)) : [];
  const last = evidence.length ? evidence[evidence.length - 1] : null;
  const status = oneLine(task.status, 32);
  const worktree = oneLine(dispatch.worktree, 400);
  const branch = oneLine(dispatch.branch, 200);
  const mergeSha = oneLine(asObject(task.integration) && task.integration.mergeSha, 64);
  const needsHuman = !!task.needsHuman || !!(last && last.needsHuman);
  const tree = treeFor(worktrees, treeIndex, worktree);
  const runLog = runLogs.get(key) || null;
  const activity = activityOf({ run: null, runLog, tree, now });
  const lease = asObject(task.claim) && Number.isFinite(Number(task.claim.expiresAt))
    ? { expiresAt: new Date(Number(task.claim.expiresAt)).toISOString(), ownerId: oneLine(task.claim.owner, 80) }
    : null;
  const leaseExpired = !!lease && Date.parse(lease.expiresAt) <= now;
  const exit = last && Number.isFinite(last.exit) ? last.exit : null;
  const lastAction = last ? `${oneLine(last.command, 80) || '自测'}${exit === 0 ? ' 通过' : exit === null ? '' : ' 未通过'}` : '';
  return {
    id: key,
    source: 'legacy',
    title: oneLine(task.title, 80) || '未命名任务',
    status,
    stage: status,
    stageLabel: STAGE_LABELS[status] || status,
    module: oneLine(task.module, 80),
    host: oneLine((runLog && runLog.host) || task.host, 24),
    hostLabel: hostLabelOf(oneLine((runLog && runLog.host) || task.host, 24)) || '旧任务板',
    character: hostCharacter(oneLine((runLog && runLog.host) || task.host, 24)),
    sessionLabel: oneLine(task.sessionName || task.sessionId, 80),
    workerId: '',
    worktree,
    worktreeRegistered: !!tree,
    branch,
    head: oneLine(last && last.head, 64) || (tree ? tree.head || '' : ''),
    lastActivityAt: activity.at,
    activitySource: activity.source,
    idleMinutes: activity.at ? minutesBetween(activity.at, now) : null,
    needsHuman,
    landed: landedOf(branchFact(gitFacts, branch), mergeSha, gitFacts),
    changedFiles: branchFact(gitFacts, branch) ? branchFact(gitFacts, branch).changedFiles : null,
    blockedReason: oneLine(task.blockedReason, 200),
    leaseExpired,
    leaseActive: !!lease && !leaseExpired,
    summary: oneLine(task.blockedReason, 200) || lastAction || oneLine(task.context, 120),
    gap: oneLine(task.blockedReason, 200) || (exit !== null && exit !== 0 ? oneLine(last && last.command, 80) : ''),
    deliverable: oneLine(Array.isArray(task.write) ? task.write.join(', ') : '', 300),
    evidenceAt: oneLine(last && last.at, 40),
    run: null,
    legacy: null,
  };
}

function stageFlags(item) {
  const pm = item.source === 'pm';
  const archived = pm ? PM_ARCHIVED.has(item.status) : LEGACY_ARCHIVED.has(item.status);
  const submitted = pm ? PM_SUBMITTED.has(item.status) : LEGACY_SUBMITTED.has(item.status);
  const working = pm ? PM_WORKING.has(item.status) : LEGACY_WORKING.has(item.status);
  const blocked = BLOCKED_STATUS.has(item.status)
    || !!item.blockedReason
    || (working && item.leaseExpired)
    || (working && item.idleMinutes !== null && item.idleMinutes > STUCK_IDLE_MINUTES);
  const landed = item.landed === 'ancestor' || item.landed === 'content';
  return { archived, submitted, working, blocked, landed };
}

/** 泳道唯一：按规格 §3 的优先级，命中即停。 */
function laneOf(item) {
  const flags = stageFlags(item);
  const ack = item.ack;
  const ackedIssue = !!item.needsHuman && !!ack && ack.decision === 'issue';
  const ackedOk = !!item.needsHuman && !!ack && ack.decision === 'ok';
  // 1 归档优先：已完成/关闭的票一律算落地，needsHuman 与 blockedReason 都不能再翻案。
  //   （T-022 关闭但带 blockedReason、T-023 关闭但 needsHuman，之前分别被塞进卡住和等你确认。）
  if (flags.archived) return 'landed';
  // 2 卡住：你说有问题 > 状态卡住 > 租约/心跳异常。
  if (ackedIssue) return 'blocked';
  if (flags.blocked) return 'blocked';
  // 3 进行中优先于落地与待确认：人明确在做的事不能因为分支状态显示成「已落地」。
  if (flags.working) return 'working';
  // 4 需要人看的项先进「等你确认」，是否已合入只做徽标，不能把它藏进「已落地」。
  if (item.needsHuman) {
    if (ackedOk) return 'landed';
    if (flags.submitted) return 'confirm';
  }
  // 5 其余按 git 事实与板面阶段归位。
  if (flags.landed) return 'landed';
  if (flags.submitted) return 'review';
  return 'queued';
}

/** 徽标只放短词，不放路径。 */
function badgesOf(item, lane) {
  const badges = [];
  const push = (text) => { if (text && !badges.includes(text)) badges.push(text); };
  if (item.landed === 'ancestor' || item.landed === 'content') push('已合入 main');
  else if (item.landed === false && (lane === 'confirm'
    || (item.needsHuman && item.ack && item.ack.decision === 'ok'))) push('未合入');
  if (item.needsHuman && lane === 'confirm') push('等你看样子');
  if (item.needsHuman && item.ack && item.ack.decision === 'ok') push('你已确认');
  if (lane === 'blocked' && item.ack && item.ack.decision === 'issue') push('你说有问题');
  // 租约过期只对「真在跑」的进行中/排队项有意义；21 条待确认都挂这个徽标纯粹是噪音。
  if (item.leaseExpired && (lane === 'working' || lane === 'queued')) push('租约过期');
  if (lane !== 'landed' && item.idleMinutes !== null && item.idleMinutes > STUCK_IDLE_MINUTES) {
    const hours = Math.max(1, Math.round(item.idleMinutes / 60));
    push(`${hours} 小时没动静`);
  }
  return badges;
}

function publicItem(item) {
  const out = {
    id: item.id,
    source: item.source,
    title: item.title,
    status: item.status,
    stage: item.stage,
    stageLabel: item.stageLabel,
    lane: item.lane,
    module: item.module,
    host: item.host,
    hostLabel: item.hostLabel,
    character: item.character,
    sessionLabel: item.sessionLabel,
    worktree: item.worktree,
    worktreeRegistered: item.worktreeRegistered,
    branch: item.branch,
    head: item.head,
    lastActivityAt: item.lastActivityAt,
    idleMinutes: item.idleMinutes,
    needsHuman: item.needsHuman,
    landed: item.landed,
    summary: item.summary,
    gap: item.gap,
    deliverable: item.deliverable,
    evidenceAt: item.evidenceAt,
    ack: item.ack ? { decision: item.ack.decision, at: item.ack.at, note: item.ack.note } : null,
    badges: item.badges,
    blockedReason: item.blockedReason,
    leaseExpired: !!item.leaseExpired,
    run: item.run,
    legacy: item.legacy ? publicItem(item.legacy) : null,
  };
  return out;
}

function liveOf(item) {
  return {
    id: item.id,
    source: item.source,
    title: item.title,
    host: item.host,
    hostLabel: item.hostLabel,
    character: item.character,
    stage: item.stage,
    summary: item.summary,
    lastActivityAt: item.lastActivityAt,
    idleMinutes: item.idleMinutes,
    worktree: item.worktree,
    branch: item.branch,
    needsHuman: item.needsHuman,
    landed: item.landed,
    evidenceAt: item.evidenceAt,
    leaseExpired: !!item.leaseExpired,
  };
}

/**
 * 两套 ID 空间会撞车（T-0xx 两边都有），所以只在 id 与标题都相同时才认作同一张票：
 * PM 记录优先，旧板记录挂到 legacy 字段；其余一律各自成条，用 source 区分。
 */
function mergeSources(items) {
  const pm = new Map();
  for (const item of items) if (item.source === 'pm') pm.set(item.id, item);
  const kept = [];
  for (const item of items) {
    if (item.source === 'legacy') {
      const twin = pm.get(item.id);
      if (twin && twin.title && twin.title === item.title) {
        twin.legacy = item;
        // 旧板说是需要人看的，就不能被 PM 的完成状态盖掉。
        if (item.needsHuman) {
          twin.needsHuman = true;
          twin.head = item.head;
        }
        if (item.landed === 'ancestor' || item.landed === 'content') {
          if (twin.landed !== 'ancestor' && twin.landed !== 'content') twin.landed = item.landed;
        }
        continue;
      }
    }
    kept.push(item);
  }
  return kept;
}

function scratchName(basename) {
  return WORKTREE_SCRATCH_TOKENS.some((token) => basename.includes(token));
}

/** 只有真在跑（进行中/排队）的票才把工作树算作 active。 */
const ACTIVE_LANES = new Set(['working', 'queued']);

/** 待确认/待验收的树只有在内容确实进了 main 时才算落地树。 */
function treeLandedOwner(item) {
  if (item.lane === 'landed') return true;
  if (item.lane !== 'confirm' && item.lane !== 'review') return false;
  return item.landed === 'ancestor' || item.landed === 'content';
}

function classifyWorktrees(trees, items) {
  const groups = { active: [], landed: [], scratch: [], orphan: [] };
  const referenced = new Set();
  const refs = new Map();
  const index = treeIndexOf(trees);
  for (const item of items) {
    const owners = item.legacy ? [item, item.legacy] : [item];
    for (const owner of owners) {
      if (!owner.worktree) continue;
      const tree = index.get(canonicalPath(owner.worktree))
        || trees.find((candidate) => sameTreePath(candidate.path, owner.worktree));
      if (!tree) continue;
      const key = tree.path.toLowerCase();
      referenced.add(key);
      if (!refs.has(key)) refs.set(key, []);
      refs.get(key).push(owner);
    }
  }
  let cleanable = 0;
  for (const tree of trees) {
    const key = tree.path.toLowerCase();
    const owners = refs.get(key) || [];
    const activeOwner = owners.some((item) => ACTIVE_LANES.has(item.lane));
    const landedOwner = owners.some(treeLandedOwner);
    const clean = tree.dirty === 0;
    const leased = owners.some((item) => item.leaseActive);
    const base = {
      path: tree.path,
      name: path.basename(tree.path),
      branch: tree.branch || '',
      head: tree.head || '',
      dirty: Number.isFinite(tree.dirty) ? tree.dirty : -1,
      items: owners.map((item) => ({ id: item.id, source: item.source, title: item.title, lane: item.lane })),
    };
    let group;
    if (activeOwner) group = 'active';
    else if (landedOwner && clean) group = 'landed';
    else if (!referenced.has(key) && scratchName(path.basename(tree.path))) group = 'scratch';
    else group = 'orphan';
    if (group === 'landed' && !leased) cleanable += 1;
    groups[group].push(base);
  }
  groups.summary = {
    total: trees.length,
    active: groups.active.length,
    landed: groups.landed.length,
    scratch: groups.scratch.length,
    orphan: groups.orphan.length,
    cleanable,
  };
  return groups;
}

/**
 * 外部执行会话：Claude Code 的 transcript 只证明「有人在哪个项目里工作」，
 * 不证明任何 PM 票的阶段。这里不生成 lane/status，只带项目、标题、最近真人输入
 * 和项目里真实存在的工单关联，避免把外部会话伪装成 ticket。
 */
function externalSessionOf(raw, now) {
  const source = asObject(raw);
  if (!source) return null;
  const host = oneLine(source.host, 24) || 'claude';
  const at = isoOf(source.lastActivityAt || source.lastRealInputAt || source.at);
  const idleMinutes = at ? minutesBetween(at, now) : null;
  const tickets = (Array.isArray(source.projectTickets) ? source.projectTickets : [])
    .filter((ticket) => asObject(ticket) && ticket.id)
    .slice(0, 8)
    .map((ticket) => ({
      id: oneLine(ticket.id, 40),
      title: oneLine(ticket.title, 80) || '未命名工单',
      status: oneLine(ticket.status, 24),
      source: ticket.source === 'legacy' ? 'legacy' : 'pm',
      scope: ticket.scope === 'worktree' ? 'worktree' : 'project',
      worktree: oneLine(ticket.worktree, 400),
    }));
  return {
    id: oneLine(source.id, 80) || `${host}:${oneLine(source.sessionId, 80)}`,
    kind: 'session',
    source: 'external',
    host,
    hostLabel: oneLine(source.hostLabel, 40) || hostLabelOf(host),
    character: oneLine(source.character, 24) || hostCharacter(host),
    project: oneLine(source.project, 400),
    projectName: oneLine(source.projectName, 80) || (source.project ? path.basename(String(source.project)) : ''),
    title: oneLine(source.title, 120) || 'Claude Code 会话',
    sessionId: oneLine(source.sessionId, 80),
    lastActivityAt: at,
    idleMinutes,
    active: !!source.active,
    stale: !!source.stale,
    hasTeam: !!source.hasTeam,
    large: !!source.large,
    degraded: oneLine(source.degraded, 40),
    userText: oneLine(source.userText, 200),
    ticketMatch: oneLine(source.ticketMatch, 20)
      || (tickets.some((ticket) => ticket.scope === 'worktree') ? 'worktree' : tickets.length ? 'project' : ''),
    tickets,
  };
}

/**
 * 外部会话是否属于当前雷达项目：整机扫描 `~/.claude/projects` 会把别的项目也扫进来，
 * 驾驶舱只该显示「有人在本项目里用 Claude Code」。
 * 只按项目路径判断：同项目，或项目子目录（worktree）。
 * 缺 project / 缺 projectRoot 时保留（老数据与未知来源，行为不变）。
 * 注意：不能用会话语料自己的 ticketMatch 兜底——那是会话所在项目的工单关联，
 * 不携带「当前雷达项目」语义，别的项目有工单也会被误判成属于本项目。
 * 路径统一 resolve 后小写比较：Windows 大小写不敏感，与项目里其它路径口径一致。
 */
function externalSessionInProject(item, projectRoot) {
  const root = String(projectRoot || '').trim();
  if (!root) return true;
  const raw = String(item && item.project ? item.project : '').trim();
  if (!raw) return true;
  const rootKey = path.resolve(root).toLowerCase();
  const projectKey = path.resolve(raw).toLowerCase();
  if (rootKey === projectKey) return true;
  const rel = path.relative(rootKey, projectKey);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * 纯函数：由已经读到的数据生成六泳道雷达模型。
 *
 * @param {{ projectRoot?: string, userDataDir?: string, status?: object, tickets?: object[],
 *   legacyBoard?: object, worktrees?: object[], gitFacts?: object, runLogs?: Map<string, object>,
 *   externalSessions?: object[], now?: number }} input
 */
function buildRadar(input = {}) {
  const now = Number.isFinite(input.now) ? input.now : Date.now();
  const status = asObject(input.status);
  const tickets = Array.isArray(input.tickets) ? input.tickets.filter((ticket) => asObject(ticket)) : [];
  const legacyBoard = asObject(input.legacyBoard);
  const gitFacts = asObject(input.gitFacts);
  const worktrees = Array.isArray(input.worktrees) && input.worktrees.length
    ? input.worktrees
    : (gitFacts && Array.isArray(gitFacts.worktrees) ? gitFacts.worktrees : []);
  const ackLedger = readAckLedger(input.userDataDir);
  const projectKey = ackProjectKey(input.projectRoot);
  const modules = {};
  for (const mod of (status && Array.isArray(status.modules) ? status.modules : [])) {
    if (!asObject(mod)) continue;
    if (mod.ticketId) modules['t:' + mod.ticketId] = mod;
    if (mod.workerId) modules['w:' + mod.workerId] = mod;
  }
  const context = {
    now,
    workers: status && Array.isArray(status.workers) ? status.workers.filter((item) => asObject(item)) : [],
    modules,
    leases: status && Array.isArray(status.leases) ? status.leases.filter((item) => asObject(item)) : [],
    worktrees,
    treeIndex: treeIndexOf(worktrees),
    gitFacts,
    runLogs: input.runLogs instanceof Map ? input.runLogs : new Map(),
  };
  const items = [];
  for (const ticket of tickets) if (ticket.id) items.push(pmItem(ticket, context));
  const legacyTasks = legacyBoard && asObject(legacyBoard.tasks) ? Object.entries(legacyBoard.tasks) : [];
  for (const [id, task] of legacyTasks) if (asObject(task)) items.push(legacyItem(id, task, context));
  const merged = mergeSources(items);

  for (const item of merged) {
    item.ack = item.needsHuman ? ackForTicket(ackLedger, projectKey, item) : null;
    item.lane = laneOf(item);
    item.badges = badgesOf(item, item.lane);
    if (item.legacy) {
      item.legacy.ack = item.legacy.needsHuman ? item.ack : null;
      item.legacy.lane = laneOf(item.legacy);
      item.legacy.badges = badgesOf(item.legacy, item.legacy.lane);
    }
  }

  const lanes = LANES.map(({ key, label }) => ({
    key,
    label,
    items: merged.filter((item) => item.lane === key).map(publicItem),
  }));
  const counts = {};
  for (const lane of lanes) counts[lane.key] = lane.items.length;

  const attention = [];
  for (const item of merged) {
    const flags = stageFlags(item);
    // 归档票的 blockedReason 只是历史备注（如 T-022 的关闭原因），不再提醒。
    if (flags.archived) continue;
    if (flags.blocked) {
      attention.push({ id: item.id, source: item.source, kind: 'blocked', summary: item.gap || item.summary || item.title });
    } else if (item.leaseExpired && flags.working) {
      attention.push({ id: item.id, source: item.source, kind: 'lease-expired', summary: '租约到期，没人接着做' });
    } else if (item.idleMinutes !== null && item.idleMinutes > STUCK_IDLE_MINUTES
      && (flags.working || flags.submitted)) {
      attention.push({ id: item.id, source: item.source, kind: 'stale', summary: `已经 ${Math.round(item.idleMinutes / 60)} 小时没动静` });
    }
  }

  // 「在干」= 工作树里跑着的进程或进行中泳道；归档票残留的 run 不算。
  const live = merged
    .filter((item) => item.lane !== 'landed' && item.lane !== 'queued')
    .filter((item) => item.lane === 'working' || (item.run && item.run.running))
    .map(liveOf);

  const seen = new Set();
  const uniqueLanes = lanes.map((lane) => ({
    ...lane,
    items: lane.items.filter((item) => {
      const key = `${item.source}:${item.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }),
  }));

  const charter = status && asObject(status.charter) ? status.charter : null;
  const repo = status && asObject(status.repo) ? status.repo : null;
  const hosts = buildHosts(status, asObject(input.hostConfig));
  const external = (Array.isArray(input.externalSessions) ? input.externalSessions : [])
    .map((item) => externalSessionOf(item, now))
    .filter(Boolean)
    // 按当前项目过滤必须在 slice(0, 12) 之前：否则别的项目会挤掉本项目的会话。
    .filter((item) => externalSessionInProject(item, input.projectRoot))
    .sort((a, b) => (Date.parse(b.lastActivityAt) || 0) - (Date.parse(a.lastActivityAt) || 0))
    .slice(0, 12);
  const name = oneLine((charter && (charter.title || charter.goal)) || (repo && repo.name)
    || (legacyBoard && legacyBoard.project) || (input.projectRoot ? path.basename(input.projectRoot) : ''), 120) || '项目';
  return {
    generatedAt: new Date(now).toISOString(),
    project: {
      name,
      goal: oneLine(charter && charter.goal, 200),
      charterConfirmed: !!(charter && charter.confirmed),
    },
    counts,
    live,
    lanes: uniqueLanes,
    hosts,
    external,
    worktrees: classifyWorktrees(worktrees, merged),
    attention,
    sources: {
      pm: status ? 'ok' : 'failed',
      legacy: legacyBoard ? 'ok' : 'missing',
      git: gitFacts && gitFacts.main ? (gitFacts.partial ? 'partial' : 'ok') : 'partial',
      claude: external.length ? 'ok' : 'missing',
    },
  };
}

function itemKey(item) {
  return `${item.source}:${item.id}`;
}

function eventTypeOf(fromLane, toLane) {
  if (toLane === 'review') return 'submitted';
  if (toLane === 'landed') return 'landed';
  if (toLane === 'blocked') return 'blocked';
  if (fromLane === 'blocked' && (toLane === 'working' || toLane === 'queued')) return 'recovered';
  return null;
}

/** 泳道计数下标，兼容空雷达。 */
function laneCount(radar, key) {
  const counts = radar && asObject(radar.counts);
  const value = counts ? Number(counts[key]) : 0;
  return Number.isFinite(value) ? value : 0;
}

/**
 * 状态跃迁事件。纯函数：只在传进来的 seen 集合里记去重键，不写事件账本。
 * confirm 泳道不逐条发，只在数量增加时聚合一条，避免 21 条一起轰炸。
 *
 * @param {object|null} prev 上一次雷达
 * @param {object} next 本次雷达
 * @param {{ seen?: Set<string>, scopeBySource?: boolean }} [options]
 */
function diffRadar(prev, next, options = {}) {
  const previous = asObject(prev);
  const current = asObject(next);
  if (!current || !Array.isArray(current.lanes)) return [];
  const seen = options.seen instanceof Set ? options.seen : new Set();
  const before = new Map();
  for (const lane of (previous && Array.isArray(previous.lanes) ? previous.lanes : [])) {
    for (const item of (Array.isArray(lane.items) ? lane.items : [])) {
      if (asObject(item)) before.set(itemKey(item), item);
    }
  }
  const at = oneLine(current.generatedAt, 40) || new Date().toISOString();
  const events = [];
  for (const lane of current.lanes) {
    for (const item of (Array.isArray(lane.items) ? lane.items : [])) {
      if (!asObject(item)) continue;
      const old = before.get(itemKey(item)) || null;
      const fromLane = old ? oneLine(old.lane, 20) : '';
      const toLane = oneLine(item.lane, 20);
      if (old && fromLane === toLane) continue;
      if (toLane === 'confirm') continue;
      const type = eventTypeOf(fromLane, toLane);
      if (!type) continue;
      const head = oneLine(item.head, 64);
      const dedupeKey = `${item.id}:${fromLane}->${toLane}:${head}`;
      const seenKey = options.scopeBySource ? JSON.stringify([item.source, dedupeKey]) : dedupeKey;
      if (seen.has(seenKey)) continue;
      seen.add(seenKey);
      events.push({
        type,
        id: item.id,
        source: item.source,
        title: oneLine(item.title, 80),
        fromLane,
        toLane,
        dedupeKey,
        at,
      });
    }
  }
  const confirmBefore = laneCount(previous, 'confirm');
  const confirmAfter = laneCount(current, 'confirm');
  if (confirmAfter > confirmBefore) {
    const dedupeKey = `confirm::confirm:n${confirmAfter}`;
    if (!seen.has(dedupeKey)) {
      seen.add(dedupeKey);
      events.push({
        type: 'confirm-needed',
        id: 'confirm',
        source: 'radar',
        title: `${confirmAfter} 项等你确认`,
        fromLane: '',
        toLane: 'confirm',
        dedupeKey,
        at,
      });
    }
  }
  return events;
}

/* ---------- 读取（只读，全部走 git 与 team CLI） ---------- */

async function git(cwd, args, timeout = 8000) {
  const { stdout } = await exec('git', [...GIT, ...args], {
    cwd, encoding: 'utf8', timeout, maxBuffer: 4 * 1024 * 1024, windowsHide: true,
  });
  return stdout;
}

/** true/false 是确定答案，null 是「问不到」（分支不存在或 git 失败）。 */
async function isAncestor(cwd, revision, main, timeout = 4000) {
  try {
    await git(cwd, ['merge-base', '--is-ancestor', revision, main], timeout);
    return true;
  } catch (error) {
    if (error && error.code === 1) return false;
    return null;
  }
}

/** git cherry 的输出判定：0 个未上游补丁且有上游补丁 = 内容已在 main。 */
function cherryVerdict(stdout) {
  const lines = String(stdout || '').split('\n').map((line) => line.trim()).filter(Boolean);
  const notUpstream = lines.filter((line) => line.charAt(0) === '+').length;
  const upstream = lines.filter((line) => line.charAt(0) === '-').length;
  return notUpstream === 0 && upstream > 0 ? 'content' : false;
}

/** 一次拿全部分支头；失败返回 null，调用方退回逐分支 rev-parse。 */
async function readBranchHeads(root) {
  try {
    const out = await git(root, ['for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads'], 6000);
    const heads = new Map();
    for (const line of String(out || '').split('\n')) {
      const text = line.trim();
      if (!text) continue;
      const space = text.lastIndexOf(' ');
      if (space <= 0) continue;
      heads.set(text.slice(0, space).trim(), text.slice(space + 1).trim());
    }
    return heads;
  } catch { return null; }
}

/** 一次问出所有已并入 main 的本地分支；失败返回 null，调用方退回逐分支 merge-base。 */
async function readMergedBranches(root) {
  try {
    const out = await git(root, ['for-each-ref', '--merged=main', '--format=%(refname:short)', 'refs/heads'], 6000);
    return new Set(String(out || '').split('\n').map((line) => line.trim()).filter(Boolean));
  } catch { return null; }
}

/**
 * @param {{ heads?: Map<string,string>|null, merged?: Set<string>|null }} [known]
 *   heads/merged 是批量查询结果；缺失（null/undefined）时逐分支退回 rev-parse / merge-base。
 */
async function readBranch(root, branch, main, mainSha = '', known = {}) {
  let head;
  if (known.heads instanceof Map) head = known.heads.get(branch) || '';
  else {
    head = '';
    try { head = (await git(root, ['rev-parse', '--verify', branch], 4000)).trim(); } catch { head = ''; }
  }
  // 分支不存在（或还是空分支）：与以前 rev-parse 失败后的结论一致。
  if (!head) return { landed: 'unknown', changedFiles: null, head: '' };
  // 与 main 同头 = 还没有自己的提交，不算落地（见 landedOf 的说明）。
  if (sameRevision(head, mainSha)) return { landed: false, changedFiles: 0, head };
  let ancestor;
  if (known.merged instanceof Set) ancestor = known.merged.has(branch) ? true : false;
  else ancestor = await isAncestor(root, branch, main);
  let landed = 'unknown';
  if (ancestor === true) landed = 'ancestor';
  else if (ancestor === false) {
    try {
      landed = cherryVerdict(await git(root, ['cherry', main, branch]));
    } catch { landed = 'unknown'; }
  }
  let changedFiles = null;
  if (landed === 'ancestor') {
    // 祖先分支的 main...branch 必为空，省掉一次 diff。
    changedFiles = 0;
  } else if (landed !== 'unknown') {
    try {
      const out = await git(root, ['diff', '--name-only', `${main}...${branch}`]);
      changedFiles = out.split('\n').map((line) => line.trim()).filter(Boolean).length;
    } catch { changedFiles = null; }
  }
  return { landed, changedFiles, head };
}

/** 单棵树的 head/status/log 三条事实；同一路径 5 分钟内复用，避免每轮刷新都 spawn。 */
async function readTreeFacts(treePath, now = Date.now()) {
  const key = String(treePath).toLowerCase();
  const cached = cacheRead(worktreeFactsCache, key, GIT_FACT_TTL_MS, now);
  if (cached) return cached;
  const opts = { timeout: 4000 };
  const [head, status, headAt] = await Promise.all([
    git(treePath, ['rev-parse', '--short', 'HEAD'], opts.timeout).then((out) => out.trim()).catch(() => ''),
    git(treePath, ['status', '--porcelain', '-z'], opts.timeout)
      .then((out) => out.split('\0').filter(Boolean).length).catch(() => -1),
    git(treePath, ['log', '-1', '--format=%cI'], opts.timeout).then((out) => out.trim()).catch(() => ''),
  ]);
  const facts = { head, dirty: status < 0 ? -1 : status, headAt };
  cacheWrite(worktreeFactsCache, key, facts, WORKTREE_FACT_MAX, now);
  return facts;
}

/**
 * 工作树列表。只跑一次 `git worktree list`；per-tree 的 head/status/log 只为
 * `options.wanted`（小写绝对路径 Set）补齐，其余树保持 head:''、dirty:-1、headAt:''。
 * `options.enrich === false` 时一条 per-tree git 都不跑；未给 wanted 的调试调用保留全量行为。
 */
async function readWorktrees(root, options = {}) {
  let stdout = '';
  try {
    stdout = await git(root, ['worktree', 'list', '--porcelain', '-z'], 4000);
  } catch { return []; }
  const trees = stdout.split('\0\0').filter(Boolean).map((record) => {
    const fields = record.split('\0').filter(Boolean);
    return {
      path: (fields.find((field) => field.startsWith('worktree ')) || '').slice(9),
      branch: (fields.find((field) => field.startsWith('branch ')) || '').slice(7).replace(/^refs\/heads\//, ''),
      detached: fields.includes('detached'),
      locked: fields.some((field) => field === 'locked' || field.startsWith('locked ')),
      head: '',
      headAt: '',
      dirty: -1,
    };
  }).filter((tree) => path.isAbsolute(tree.path));
  if (options.enrich === false) return trees;
  const wanted = options.wanted instanceof Set ? options.wanted : null;
  const now = Date.now();
  await Promise.all(trees.map(async (tree) => {
    if (wanted && !wanted.has(wantedKey(tree.path))) return;
    const facts = await readTreeFacts(tree.path, now);
    tree.head = facts.head;
    tree.dirty = facts.dirty;
    tree.headAt = facts.headAt;
  }));
  return trees;
}

async function readRunLogs(root) {
  const out = new Map();
  const dir = path.join(root, '.team', 'runs');
  let entries = [];
  try { entries = await fsp.readdir(dir); } catch { return out; }
  await Promise.all(entries.filter((name) => name.endsWith('.log')).map(async (name) => {
    const info = await fsp.stat(path.join(dir, name)).catch(() => null);
    if (!info || !info.isFile()) return;
    const base = name.slice(0, -4);
    const dot = base.lastIndexOf('.');
    const workerId = dot > 0 ? base.slice(0, dot) : base;
    const host = dot > 0 ? base.slice(dot + 1) : '';
    const previous = out.get(workerId);
    const at = info.mtime.toISOString();
    if (!previous || Date.parse(previous.at) < Date.parse(at)) out.set(workerId, { at, host });
  }));
  return out;
}

async function readJsonFile(file, max) {
  const info = await fsp.stat(file).catch(() => null);
  if (!info || !info.isFile() || info.size > max) return null;
  try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return null; }
}

async function readTickets(root) {
  const data = await readJsonFile(path.join(root, '.team', 'tickets.json'), 8 * 1024 * 1024);
  return data && Array.isArray(data.tickets) ? data.tickets : [];
}

async function readLegacyBoard(root) {
  const data = await readJsonFile(path.join(root, '.team', 'local', 'board.json'), 2 * 1024 * 1024);
  return asObject(data) && asObject(data.tasks) ? data : null;
}

/** 宿主配置只用来补角色/模型/免费标记；额度实况以 status.hosts 为准。 */
async function readHostConfig(root) {
  const data = await readJsonFile(path.join(root, '.team', 'hosts.json'), 1024 * 1024);
  return asObject(data) && asObject(data.hosts) ? data : null;
}

function lastKnownStatus(status) {
  // 保留离线时可查看的任务与项目资料，缓存中的心跳不能证明进程仍在执行。
  return { ...status, workers: (status.workers || []).map(worker => worker.run
    ? { ...worker, run: { ...worker.run, running: false, stale: true } } : worker) };
}
async function readStatus(root, runStatus) {
  const run = typeof runStatus === 'function' ? runStatus : runTeamStatus;
  const key = root.toLowerCase();
  const now = Date.now();
  // 默认 CLI 的确定性失败（例如旧版没有 status --json）10 分钟内直接复述，
  // 不再每分钟白等一次进程启动。注入的 runStatus 不进失败缓存，保持可测。
  if (run === runTeamStatus) {
    const failed = cacheRead(statusFailCache, key, STATUS_FAIL_TTL_MS, now);
    if (failed) {
      const lastOk = statusCache.get(key);
      if (lastOk) return lastKnownStatus(lastOk.value);
      throw failed;
    }
  }
  try {
    const status = await run(root);
    if (!asObject(status) || status.schemaVersion !== 1) throw new Error('bad status');
    statusCache.set(key, { at: now, value: status });
    statusFailCache.delete(key);
    return status;
  } catch (error) {
    const cached = statusCache.get(key);
    if (run === runTeamStatus) cacheWrite(statusFailCache, key, error, 0, now);
    if (cached) return lastKnownStatus(cached.value);
    throw error;
  }
}

async function runTeamStatus(root) {
  const cli = cliPath();
  if (!cli || !(await fsp.stat(cli).catch(() => null))) {
    throw new Error('未找到 Schlenk。请在设置的扩展页检查命令行路径。');
  }
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  delete env.NODE_OPTIONS;
  const { stdout } = await exec(process.execPath, [cli, 'status', '--json'], {
    cwd: root, env, encoding: 'utf8', timeout: 20000, maxBuffer: 8 * 1024 * 1024, windowsHide: true,
  });
  return JSON.parse(stdout);
}

function branchesOf(status, tickets, legacyBoard) {
  const branches = new Set();
  for (const mod of (status && Array.isArray(status.modules) ? status.modules : [])) {
    if (asObject(mod) && typeof mod.branch === 'string' && mod.branch) branches.add(mod.branch);
  }
  for (const ticket of tickets) {
    const assignment = asObject(ticket.assignment);
    if (assignment && typeof assignment.branch === 'string' && assignment.branch) branches.add(assignment.branch);
    if (typeof ticket.branch === 'string' && ticket.branch) branches.add(ticket.branch);
  }
  const tasks = legacyBoard && asObject(legacyBoard.tasks) ? Object.values(legacyBoard.tasks) : [];
  for (const task of tasks) {
    const dispatch = asObject(task) && asObject(task.dispatch);
    if (dispatch && typeof dispatch.branch === 'string' && dispatch.branch) branches.add(dispatch.branch);
  }
  return [...branches];
}

function mergedShasOf(legacyBoard) {
  const shas = new Set();
  const tasks = legacyBoard && asObject(legacyBoard.tasks) ? Object.values(legacyBoard.tasks) : [];
  for (const task of tasks) {
    const integration = asObject(task) && asObject(task.integration);
    if (integration && typeof integration.mergeSha === 'string' && integration.mergeSha) shas.add(integration.mergeSha);
  }
  return [...shas];
}

/** 每个分支的 git 事实 5 分钟内复用；key 带 main 头，main 一变自然失效。 */
async function readGitFacts(root, { branches = [], mergeShas = [] } = {}) {
  const facts = { main: '', branches: {}, merged: [], unknownShas: [], worktrees: [] };
  const now = Date.now();
  try {
    facts.main = (await git(root, ['rev-parse', 'main'], 4000)).trim();
  } catch { facts.main = ''; }
  if (!facts.main) return facts;
  const rootKey = root.toLowerCase();
  const list = branches.filter(Boolean);
  const pending = [];
  for (const branch of list) {
    const key = `${rootKey}\0${facts.main}\0${branch}`;
    const cached = cacheRead(branchFactsCache, key, GIT_FACT_TTL_MS, now);
    if (cached) facts.branches[branch] = cached;
    else pending.push(branch);
  }
  // 有未命中时才批量取 heads / 已并入 main 的分支：127 条分支共用的两条事实
  // 不再各自 spawn 一次 rev-parse + merge-base。
  if (pending.length) {
    const [heads, merged] = await Promise.all([readBranchHeads(root), readMergedBranches(root)]);
    await Promise.all(pending.map(async (branch) => {
      const fact = await readBranch(root, branch, 'main', facts.main, { heads, merged });
      facts.branches[branch] = fact;
      cacheWrite(branchFactsCache, `${rootKey}\0${facts.main}\0${branch}`, fact, BRANCH_FACT_MAX, now);
    }));
  }
  await Promise.all(mergeShas.filter(Boolean).map(async (sha) => {
    const key = `${rootKey}\0${facts.main}\0${sha}`;
    let verdict = cacheRead(mergeFactsCache, key, GIT_FACT_TTL_MS, now);
    if (verdict === null) {
      verdict = await isAncestor(root, sha, 'main');
      // null 是「问不到」，不缓存；下次还要再问。
      if (verdict !== null) cacheWrite(mergeFactsCache, key, verdict, MERGE_FACT_MAX, now);
    }
    if (verdict === true) facts.merged.push(sha);
    else if (verdict === null) facts.unknownShas.push(sha);
  }));
  facts.partial = facts.unknownShas.length > 0
    || Object.values(facts.branches).some((fact) => !fact || fact.landed === 'unknown');
  return facts;
}

/** 引用路径的缓存键：统一绝对路径/分隔符后再小写；git 与看板在 Windows 上的斜杠写法可能不同。 */
function wantedKey(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  return path.resolve(text).toLowerCase();
}

/** 被看板/票据引用的工作树绝对路径（小写）；只有这些树值得补 per-tree git 事实。 */
function wantedWorktrees(tickets, legacyBoard) {
  const wanted = new Set();
  const add = (value) => {
    if (typeof value !== 'string') return;
    const text = value.trim();
    if (text && path.isAbsolute(text)) wanted.add(wantedKey(text));
  };
  for (const ticket of tickets) {
    if (!asObject(ticket)) continue;
    const assignment = asObject(ticket.assignment);
    if (assignment) add(assignment.worktree);
    add(ticket.worktree);
    // pmItem 把 launch.cwd 当作 worktree 的兜底来源。
    const launch = asObject(ticket.launch);
    if (launch) add(launch.cwd);
  }
  const tasks = legacyBoard && asObject(legacyBoard.tasks) ? Object.values(legacyBoard.tasks) : [];
  for (const task of tasks) {
    if (!asObject(task)) continue;
    add(task.worktree);
    const dispatch = asObject(task.dispatch);
    if (dispatch) add(dispatch.worktree);
  }
  return wanted;
}

async function collectInputs(root, options) {
  // status/tickets/board 便宜，而且决定哪些工作树被引用：先并行读，再只给被引用的树补 git 事实。
  const [status, tickets, legacyBoard] = await Promise.all([
    readStatus(root, options.runStatus).catch(() => null),
    readTickets(root),
    readLegacyBoard(root),
  ]);
  const [worktrees, runLogs, hostConfig] = await Promise.all([
    readWorktrees(root, { wanted: wantedWorktrees(tickets, legacyBoard) }),
    readRunLogs(root),
    readHostConfig(root),
  ]);
  const gitFacts = await readGitFacts(root, {
    branches: branchesOf(status, tickets, legacyBoard),
    mergeShas: mergedShasOf(legacyBoard),
  });
  return { status, tickets, legacyBoard, worktrees, gitFacts, runLogs, hostConfig };
}

function clearRadarCache() {
  radarCache.clear();
  statusCache.clear();
  statusFailCache.clear();
  worktreeFactsCache.clear();
  branchFactsCache.clear();
  mergeFactsCache.clear();
  canonicalCache.clear();
}

/**
 * 读一次真实项目，生成雷达。整份输入缓存 60 秒；其中工作树事实、分支事实与
 * mergeSha 祖先结论各自缓存 5 分钟。每次调用都重新读验收台账并重算心跳，
 * 所以用户点完「通过/有问题」不用等缓存过期。
 * status --json 失败时回退上一份成功结果（失败结论缓存 10 分钟）；
 * 再失败就只靠旧板与 git 出模型。
 */
async function readRadar(options = {}) {
  const root = options.projectRoot;
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw new Error('请输入项目的完整目录路径。');
  const key = root.toLowerCase();
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const hit = radarCache.get(key);
  let inputs;
  if (!options.fresh && hit && now - hit.at < CACHE_MS) {
    inputs = hit.value;
  } else {
    inputs = await collectInputs(root, options);
    radarCache.set(key, { at: now, value: inputs });
  }
  // Claude Code 会话不在 PM 板里：每次都重新扫（模块内 15 秒缓存），不受项目雷达缓存影响。
  let externalSessions = [];
  if (Array.isArray(options.externalSessions)) externalSessions = options.externalSessions;
  else if (options.claudeDirs !== false) {
    try {
      externalSessions = claudeSessions.externalSessions({
        dirs: options.claudeDirs, home: options.home, now,
      }).sessions;
    } catch (_) { externalSessions = []; }
  }
  return buildRadar({
    projectRoot: root,
    userDataDir: options.userDataDir,
    ...inputs,
    externalSessions,
    acks: options.acks,
    now,
  });
}

module.exports = {
  buildRadar,
  buildHosts,
  diffRadar,
  readRadar,
  readAcks,
  readWorktrees,
  readGitFacts,
  cherryVerdict,
  clearRadarCache,
  LANES,
};
