'use strict';

/*
 * 团队驾驶舱界面层（m-team-cockpit）的纯逻辑。
 *
 * 职责：
 *   - 把只读雷达折成面板能直接渲染的六泳道视图模型（标题、宿主、最后动作、
 *     工作树短名、徽标、血统轨、工作树四组计数、顶部一句概括）。
 *   - 写本地验收台账 `%APPDATA%/AI 桌宠/team-acks.json`（通过/有问题）。
 *     只写这一份本地台账：不改旧板状态、不写 .team/**、不删除工作树。
 *   - 折出托盘角标要用的 confirm + blocked 总数。
 *
 * 不读 Electron、不联网、不调用任何 team 写状态命令；窗口与 IPC 在 main.js。
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const ACK_FILE = 'team-acks.json';
const ACK_MAX_BYTES = 2 * 1024 * 1024;
const NOTE_MAX = 160;
const ID_MAX = 64;

/** 面板里的六泳道：顺序即界面顺序，key 与雷达一致。 */
const COCKPIT_LANES = Object.freeze([
  { key: 'confirm', label: '等你确认' },
  { key: 'review', label: '待验收' },
  { key: 'working', label: '正在做' },
  { key: 'queued', label: '排队' },
  { key: 'landed', label: '已落地' },
  { key: 'blocked', label: '卡住' },
]);

/** 工作树四组：进行中 / 已落地可清理 / 构建临时 / 无主。 */
const WORKTREE_GROUPS = Object.freeze([
  { key: 'active', label: '进行中' },
  { key: 'landed', label: '已落地可清理' },
  { key: 'scratch', label: '构建临时' },
  { key: 'orphan', label: '无主' },
]);

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function oneLine(value, max) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : text;
}

function isoOf(value) {
  if (value === null || value === undefined || value === '') return '';
  const ms = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : '';
}

function countOf(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
}

function shortName(worktree) {
  const text = String(worktree || '').replace(/[\\/]+$/, '');
  return text ? path.basename(text) : '';
}

/** 卡片上的「最后动作」只给相对时间；没有心跳就说没有，不编数字。 */
function activityLabel(at, now) {
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) return '还没有运行记录';
  const minutes = Math.max(0, Math.round((now - ms) / 60000));
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.round(hours / 24)} 天前`;
}

function landedLabel(landed) {
  if (landed === 'ancestor') return '已合入 main';
  if (landed === 'content') return '内容已进 main';
  if (landed === false) return '未合入 main';
  return '合入状态未知';
}

function lineageOf(item) {
  const landed = item.landed;
  const merged = landed === 'ancestor' || landed === 'content';
  const note = landed === 'ancestor' ? '分支 tip 已是 main 的祖先'
    : landed === 'content' ? '提交号不同，但补丁内容已在 main'
      : landed === false ? '分支上还有没进 main 的提交'
        : '没读到分支或 git 失败';
  return {
    branch: oneLine(item.branch, 200),
    head: oneLine(item.head, 64),
    verdict: landed === undefined ? 'unknown' : landed,
    merged,
    label: landedLabel(landed),
    note,
  };
}

function cardOf(item, laneKey, now) {
  const source = asObject(item) || {};
  const run = asObject(source.run);
  // 旧板没有常驻心跳；最近一条证据就是它「最后动作」的可靠时间，别显示成没有记录。
  const lastActivityAt = oneLine(source.lastActivityAt, 40) || oneLine(source.evidenceAt, 40);
  return {
    id: oneLine(source.id, 40),
    source: source.source === 'pm' ? 'pm' : 'legacy',
    title: oneLine(source.title, 80) || '未命名工单',
    lane: laneKey,
    laneLabel: (COCKPIT_LANES.find((lane) => lane.key === laneKey) || {}).label || laneKey,
    stageLabel: oneLine(source.stageLabel, 40),
    host: oneLine(source.host, 24),
    hostLabel: oneLine(source.hostLabel, 40) || '未记录宿主',
    character: oneLine(source.character, 24),
    needsHuman: !!source.needsHuman,
    summary: oneLine(source.summary, 200),
    gap: oneLine(source.gap, 200),
    deliverable: oneLine(source.deliverable, 300),
    worktree: oneLine(source.worktree, 400),
    worktreeName: shortName(source.worktree),
    branch: oneLine(source.branch, 200),
    head: oneLine(source.head, 64),
    landed: source.landed === undefined ? 'unknown' : source.landed,
    landedLabel: landedLabel(source.landed),
    lineage: lineageOf(source),
    lastActivityAt,
    lastActivityLabel: activityLabel(lastActivityAt, now),
    evidenceAt: oneLine(source.evidenceAt, 40),
    badges: Array.isArray(source.badges) ? source.badges.map((badge) => oneLine(badge, 30)).filter(Boolean) : [],
    ack: asObject(source.ack)
      ? { decision: source.ack.decision, at: oneLine(source.ack.at, 40), note: oneLine(source.ack.note, NOTE_MAX) }
      : null,
    run: run ? {
      running: !!run.running,
      log: typeof run.log === 'string' ? run.log : '',
      cwd: typeof run.cwd === 'string' ? run.cwd : '',
      changedFiles: Number.isFinite(run.changedFiles) ? run.changedFiles : null,
    } : null,
    canAck: laneKey === 'confirm' && !!source.needsHuman,
  };
}

function laneItemsOf(radar, key) {
  const lanes = radar && Array.isArray(radar.lanes) ? radar.lanes : [];
  const lane = lanes.find((candidate) => asObject(candidate) && candidate.key === key);
  return lane && Array.isArray(lane.items) ? lane.items.filter((item) => asObject(item)) : [];
}

/**
 * 顶部一句：现在 N 个 Agent 在干 · M 项等你确认。
 * N 取「正在做」与 radar.live 里去重后的宿主数，再加活跃的外部 Claude Code 会话；
 * 没有宿主记录时退回条目数。
 */
function summaryOf(radar, laneCounts, external = []) {
  const working = laneItemsOf(radar, 'working');
  const live = radar && Array.isArray(radar.live) ? radar.live.filter((item) => asObject(item)) : [];
  const hosts = new Set();
  for (const item of working) if (item.host) hosts.add(item.host);
  for (const item of live) if (item.host) hosts.add(item.host);
  // 外部会话是独立的执行实例；同一 host 已经有 PM 条目时不重复算一个 Agent。
  const activeExternal = external.filter((item) => item.active).length;
  const duplicateHost = external.some((item) => item.active && hosts.has(item.host)) ? 1 : 0;
  const baseAgents = hosts.size || working.length;
  const agents = baseAgents + Math.max(0, activeExternal - duplicateHost);
  const confirm = laneCounts.confirm;
  const blocked = laneCounts.blocked;
  return {
    agents,
    working: working.length,
    confirm,
    blocked,
    external: activeExternal,
    externalTotal: external.length,
    items: Object.values(laneCounts).reduce((sum, value) => sum + value, 0),
    headline: `现在 ${agents} 个 Agent 在干 · ${confirm} 项等你确认`,
  };
}

function worktreeEntry(tree) {
  const source = asObject(tree) || {};
  const owners = Array.isArray(source.items) ? source.items.filter((item) => asObject(item)) : [];
  return {
    path: oneLine(source.path, 400),
    name: oneLine(source.name, 80) || shortName(source.path),
    branch: oneLine(source.branch, 200),
    head: oneLine(source.head, 64),
    dirty: Number.isFinite(source.dirty) ? source.dirty : -1,
    tasks: owners.map((item) => ({
      id: oneLine(item.id, 40),
      source: item.source === 'pm' ? 'pm' : 'legacy',
      title: oneLine(item.title, 80),
      lane: oneLine(item.lane, 20),
    })),
  };
}

function worktreesOf(radar) {
  const raw = radar && asObject(radar.worktrees) ? radar.worktrees : {};
  const summary = asObject(raw.summary) || {};
  const groups = WORKTREE_GROUPS.map(({ key, label }) => {
    const entries = Array.isArray(raw[key]) ? raw[key].filter((tree) => asObject(tree)).map(worktreeEntry) : [];
    return {
      key,
      label,
      count: entries.length,
      cleanable: key === 'landed' ? entries.filter((tree) => tree.dirty === 0).length : 0,
      items: entries,
    };
  });
  const total = Number.isFinite(summary.total) ? summary.total : groups.reduce((sum, group) => sum + group.count, 0);
  const cleanable = Number.isFinite(summary.cleanable)
    ? summary.cleanable
    : groups.find((group) => group.key === 'landed').cleanable;
  return {
    groups,
    summary: {
      total,
      cleanable,
      active: groups.find((group) => group.key === 'active').count,
      landed: groups.find((group) => group.key === 'landed').count,
      scratch: groups.find((group) => group.key === 'scratch').count,
      orphan: groups.find((group) => group.key === 'orphan').count,
    },
  };
}

function externalOf(item, now) {
  const source = asObject(item) || {};
  const at = oneLine(source.lastActivityAt, 40);
  return {
    id: oneLine(source.id, 80),
    kind: 'session',
    source: 'external',
    host: oneLine(source.host, 24) || 'claude',
    hostLabel: oneLine(source.hostLabel, 40) || 'Claude Code',
    character: oneLine(source.character, 24) || 'claude',
    project: oneLine(source.project, 400),
    projectName: oneLine(source.projectName, 80),
    title: oneLine(source.title, 120) || 'Claude Code 会话',
    sessionId: oneLine(source.sessionId, 80),
    lastActivityAt: at,
    lastActivityLabel: activityLabel(at, now),
    idleMinutes: Number.isFinite(source.idleMinutes) ? source.idleMinutes : (at ? Math.max(0, Math.round((now - Date.parse(at)) / 60000)) : null),
    active: !!source.active,
    stale: !!source.stale,
    hasTeam: !!source.hasTeam,
    large: !!source.large,
    degraded: oneLine(source.degraded, 40),
    userText: oneLine(source.userText, 200),
    ticketMatch: oneLine(source.ticketMatch, 20),
    tickets: (Array.isArray(source.tickets) ? source.tickets : []).filter((ticket) => asObject(ticket)).slice(0, 8).map((ticket) => ({
      id: oneLine(ticket.id, 40),
      title: oneLine(ticket.title, 80),
      status: oneLine(ticket.status, 24),
      source: ticket.source === 'legacy' ? 'legacy' : 'pm',
      scope: ticket.scope === 'worktree' ? 'worktree' : 'project',
    })),
  };
}

/**
 * 纯函数：雷达 → 驾驶舱视图模型。
 *
 * @param {object|null} radar team-radar 的输出
 * @param {{ now?: number }} [options]
 */
function buildCockpit(radar, options = {}) {
  const source = asObject(radar) || {};
  const now = Number.isFinite(options.now) ? options.now : Date.parse(source.generatedAt) || Date.now();
  const byLane = new Map();
  for (const lane of COCKPIT_LANES) byLane.set(lane.key, []);
  for (const lane of (Array.isArray(source.lanes) ? source.lanes : [])) {
    if (!asObject(lane) || !byLane.has(lane.key)) continue;
    const items = Array.isArray(lane.items) ? lane.items.filter((item) => asObject(item)) : [];
    byLane.set(lane.key, items.map((item) => cardOf({ ...item, lane: lane.key }, lane.key, now)));
  }
  const lanes = COCKPIT_LANES.map(({ key, label }) => ({
    key,
    label,
    count: byLane.get(key).length,
    items: byLane.get(key),
  }));
  const laneCounts = {};
  for (const lane of lanes) laneCounts[lane.key] = lane.count;
  const worktrees = worktreesOf(source);
  const external = (Array.isArray(source.external) ? source.external : [])
    .filter((item) => asObject(item))
    .map((item) => externalOf(item, now));
  return {
    generatedAt: oneLine(source.generatedAt, 40) || new Date(now).toISOString(),
    project: asObject(source.project) || { name: '', goal: '', charterConfirmed: false },
    sources: asObject(source.sources) || { pm: 'failed', legacy: 'missing', git: 'partial' },
    summary: summaryOf(source, laneCounts, external),
    counts: laneCounts,
    lanes,
    external,
    worktrees,
    empty: lanes.every((lane) => lane.count === 0) && worktrees.summary.total === 0 && external.length === 0,
  };
}

/** 托盘角标：confirm + blocked 的总数，以及菜单项文案。 */
function trayPulse(radar) {
  const counts = radar && asObject(radar.counts) ? radar.counts : {};
  const confirm = countOf(counts.confirm);
  const blocked = countOf(counts.blocked);
  const total = confirm + blocked;
  const label = [confirm ? confirm + ' 项等你确认' : '', blocked ? blocked + ' 项卡住' : ''].filter(Boolean).join(' · ');
  return {
    confirm,
    blocked,
    total,
    label,
    tooltip: label ? 'Spectretta · ' + label : 'Spectretta',
  };
}

/* ---------- 本地验收台账（唯一写操作） ---------- */

function ackLedgerPath(dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return '';
  return path.join(dir, ACK_FILE);
}

function ackProjectKey(root) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) return '';
  let resolved;
  try { resolved = fs.realpathSync.native(root); }
  catch { resolved = path.resolve(root); }
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function ackKey(projectKey, id, head) {
  return JSON.stringify([projectKey, id, head.toLowerCase()]);
}

function normalizeAck(record) {
  const source = asObject(record);
  if (!source || (source.decision !== 'ok' && source.decision !== 'issue')) return null;
  return {
    decision: source.decision,
    at: isoOf(source.at),
    head: oneLine(source.head, 64),
    note: oneLine(source.note, NOTE_MAX),
    by: oneLine(source.by, 40) || 'sponsor',
  };
}

/** 保留历史记录，即使原字段不足以确认它属于哪个项目。 */
function readAckLedger(dir) {
  const file = ackLedgerPath(dir);
  if (file) {
    try {
      const info = fs.statSync(file);
      if (info.isFile() && info.size <= ACK_MAX_BYTES) {
        const data = asObject(JSON.parse(fs.readFileSync(file, 'utf8')));
        if (data) return data;
      }
    } catch { /* 不可读时没有可用于显示的结论。 */ }
  }
  return { version: 2, acks: {}, scopedAcks: {} };
}

function ackForTicket(ledger, projectKey, { id, head }) {
  if (!projectKey || !head) return null;
  const scoped = asObject(ledger.scopedAcks);
  const exact = scoped && scoped[ackKey(projectKey, id, head)];
  if (exact) return normalizeAck(exact);

  // 原版仅存 ID 和提交号，跨项目复用同一提交时也不能推断归属。
  const legacy = asObject(ledger.acks);
  const record = legacy && asObject(legacy[id]);
  return record && ackProjectKey(record.projectRoot) === projectKey
    && oneLine(record.head, 64).toLowerCase() === head.toLowerCase() ? normalizeAck(record) : null;
}

const ackWrites = new Map();

/** 将一条结论绑定到项目和任务版本。等待同一台账的先前写入，避免并发覆盖。 */
async function writeAck(dir, input) {
  const file = ackLedgerPath(dir);
  if (!file) throw new Error('验收台账目录不可用。');
  const source = asObject(input) || {};
  const projectKey = ackProjectKey(source.projectRoot);
  const id = oneLine(source.id, ID_MAX);
  const head = oneLine(source.head, 64);
  if (!id) throw new Error('缺少工单编号。');
  if (!projectKey || !head) throw new Error('缺少项目或工单提交版本，请刷新后再验收。');
  if (source.decision !== 'ok' && source.decision !== 'issue') throw new Error('请选择「通过」或「有问题」。');
  const note = oneLine(source.note, NOTE_MAX);
  if (source.decision === 'issue' && !note) throw new Error('有问题必须填一行原因。');
  const record = {
    decision: source.decision,
    at: isoOf(source.at) || new Date().toISOString(),
    head,
    note,
    by: oneLine(source.by, 40) || 'sponsor',
  };

  const preceding = ackWrites.get(file) || Promise.resolve();
  const pending = preceding.catch(() => {}).then(async () => {
    const ledger = readAckLedger(dir);
    const scopedAcks = { ...asObject(ledger.scopedAcks), [ackKey(projectKey, id, head)]: record };
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    await fsp.writeFile(tmp, JSON.stringify({ ...ledger, version: 2, scopedAcks }, null, 2), 'utf8');
    await fsp.rename(tmp, file);
  });
  ackWrites.set(file, pending);
  try { await pending; }
  finally { if (ackWrites.get(file) === pending) ackWrites.delete(file); }
  return { id, ...record };
}

module.exports = {
  ACK_FILE,
  NOTE_MAX,
  COCKPIT_LANES,
  WORKTREE_GROUPS,
  buildCockpit,
  trayPulse,
  activityLabel,
  landedLabel,
  ackLedgerPath,
  ackProjectKey,
  ackForTicket,
  readAckLedger,
  writeAck,
  shortName,
};
