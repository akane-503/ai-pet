'use strict';
const fsSync = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const exec = promisify(execFile);

// ───────────────────────── T-076：git 图谱与在途智能体 ─────────────────────────
// 只读：一次 git spawn 取全部提交，60 秒缓存；git 或控制面不可用时整块降级为 null，
// 绝不让 project:read 抛错。现有返回字段一个都不动，只新增 gitGraph / inFlight。
const GRAPH_BRANCH_LIMIT = 12;      // 含 main 在内的 ref 总数上限
const GRAPH_COMMIT_LIMIT = 200;     // 一次取回的提交总数上限
const GRAPH_CACHE_MS = 60 * 1000;   // 连续点两次「刷新」不重复 spawn
const GRAPH_RECORD = '\x1e';
const GRAPH_FIELD = '\x1f';
const GRAPH_PRETTY = '--pretty=tformat:%H%x1f%P%x1f%s%x1f%cI%x1f%D%x1e';
const GRAPH_GIT_BASE = ['--no-optional-locks', '--no-pager', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath='];
// 已收尾的状态（英文来自新版控制面，中文来自旧板）不再算「在途」。
const FINISHED_STATUSES = new Set(['done', 'ended', '已完成', '已集成', '关闭', '已关闭', 'cancelled']);
// 真正「此刻在干活」：有租约，或状态是进行中 / 已分派。
const ACTIVE_STATUSES = new Set(['working', 'assigned', '进行中', '已分派']);

const gitGraphCache = new Map();
let gitGraphExec = exec;
let gitGraphClock = () => Date.now();

// 测试注入点：换成计数 spy 就能断言「同一 key 不重复 spawn」。
function setGitGraphDeps(deps) {
  if (!deps) { gitGraphExec = exec; gitGraphClock = () => Date.now(); gitGraphCache.clear(); return; }
  if (typeof deps.exec === 'function') gitGraphExec = deps.exec;
  if (typeof deps.now === 'function') gitGraphClock = deps.now;
  if (deps.reset) gitGraphCache.clear();
}
function resetGitGraphCache() { gitGraphCache.clear(); }

function canonical(p) {
  try { return fsSync.realpathSync.native(p); }
  catch { return path.resolve(p); }
}
function samePath(a, b) {
  return !!a && !!b && path.relative(canonical(a), canonical(b)) === '';
}
function insidePath(parent, child) {
  if (!parent || !child) return false;
  const relative = path.relative(canonical(parent), canonical(child));
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

// 设置页填的 PM CLI 路径（绝对路径；空 = 自动查找）。保存即生效，不需要重启。
let configuredCliPath = '';
function setCliPath(value) {
  configuredCliPath = typeof value === 'string' ? value.trim() : '';
}

function globalSchlenkCli() {
  if (process.platform !== 'win32' || !process.env.APPDATA) return '';
  return path.join(process.env.APPDATA, 'npm', 'node_modules', 'schlenk', 'bin', 'schlenk.mjs');
}

function globalLegacyPmCli() {
  if (process.platform !== 'win32' || !process.env.APPDATA) return '';
  return path.join(process.env.APPDATA, 'npm', 'node_modules', 'project-team-pm', 'bin', 'team.mjs');
}

function isLegacyGlobalPmCli(cli) {
  const legacy = globalLegacyPmCli();
  return !!(cli && legacy && samePath(cli, legacy));
}

// 旧版可能把全局 project-team-pm 写进设置；本机已有 Schlenk 时改走新入口，避免更新残留锁死旧 CLI。
function migrateLegacyPmCliPath(cli) {
  if (!isLegacyGlobalPmCli(cli)) return cli;
  const schlenk = globalSchlenkCli();
  try {
    if (schlenk && fsSync.statSync(schlenk).isFile()) return schlenk;
  } catch { /* 继续用原路径 */ }
  return cli;
}

function cliPath() {
  // 优先级：设置里填的路径 > 环境变量 TEAM_PM_CLI > npm 全局 Schlenk（兼容旧 project-team-pm）。
  // 相对路径一律忽略；这里不 stat 文件，可用性由 pmCliAvailable() 判断。
  if (configuredCliPath && path.isAbsolute(configuredCliPath)) {
    return migrateLegacyPmCliPath(configuredCliPath);
  }
  const configured = process.env.TEAM_PM_CLI;
  if (configured && path.isAbsolute(configured)) {
    return migrateLegacyPmCliPath(configured);
  }
  const schlenkCli = globalSchlenkCli();
  try {
    if (schlenkCli && fsSync.statSync(schlenkCli).isFile()) return schlenkCli;
  } catch { /* 回落到旧包名 */ }
  return globalLegacyPmCli();
}

function pmCliAvailable() {
  const cli = cliPath();
  if (!cli) return false;
  try {
    return fsSync.statSync(cli).isFile();
  } catch {
    return false;
  }
}

function pmCliInfo(userData) {
  const cli = cliPath();
  const root = path.dirname(path.dirname(cli));
  const bundled = samePath(root, path.join(userData, 'pm-cli'));
  const cliSource = bundled ? 'bundled' : configuredCliPath ? 'custom' : process.env.TEAM_PM_CLI === cli ? 'environment' : 'global';
  let cliVersion = '';
  for (const file of ['pm-cli.json', 'package.json']) {
    try { cliVersion = JSON.parse(fsSync.readFileSync(path.join(root, file), 'utf8')).version || ''; } catch {}
    if (cliVersion) break;
  }
  return { cliSource, cliVersion, cliPath: cli };
}

async function projectLocation(directory) {
  const selected = await fs.realpath(directory);
  if (!(await fs.stat(selected)).isDirectory()) throw new Error();
  let worktrees = [];
  try {
    const { stdout } = await exec('git', [
      '--no-optional-locks', '--no-pager', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=',
      'worktree', 'list', '--porcelain', '-z',
    ], { cwd: selected, encoding: 'utf8', timeout: 4000, maxBuffer: 1024 * 1024, windowsHide: true });
    worktrees = stdout.split('\0\0').filter(Boolean).map((record) => {
      const fields = record.split('\0');
      return {
        path: fields.find((field) => field.startsWith('worktree '))?.slice(9) || '',
        branch: fields.find((field) => field.startsWith('branch '))?.slice(7).replace(/^refs\/heads\//, '') || '',
        detached: fields.includes('detached'),
        locked: fields.some((field) => field === 'locked' || field.startsWith('locked ')),
      };
    }).filter((tree) => path.isAbsolute(tree.path));
  } catch { /* An unversioned PM workspace can still expose project status. */ }
  let current = '';
  for (const tree of worktrees) {
    tree.current = insidePath(tree.path, selected);
    if (tree.current) current = tree.path;
  }
  let root = worktrees.length && current ? worktrees[0].path : selected;
  if (!worktrees.length) {
    while (!(await fs.stat(path.join(root, '.team')).catch(() => null))?.isDirectory()) {
      const parent = path.dirname(root);
      if (parent === root) break;
      root = parent;
    }
  }
  root = await fs.realpath(root);
  if (!(await fs.stat(path.join(root, '.team')).catch(() => null))?.isDirectory()) throw new Error();
  return { root, currentRoot: current || selected, worktrees };
}

function taskAssignment(task, worktrees) {
  const assignment = task.assignment;
  const worktree = task.dispatch?.worktree || assignment?.worktree || '';
  const branch = task.dispatch?.branch || assignment?.branch || '';
  const registered = worktrees.find((tree) => samePath(tree.path, worktree));
  if (!assignment && !task.dispatched && !task.sessionId && !task.sessionName) return null;
  return {
    workerId: assignment?.workerId || '',
    sessionLabel: assignment?.sessionLabel || task.sessionName || '',
    sessionId: task.sessionId || '',
    worktree,
    branch: registered?.branch || branch,
    worktreeRegistered: !!registered,
  };
}

function taskEvidence(task) {
  const last = task.evidence?.at(-1);
  return last ? { head: last.head || '', exit: last.exit, at: last.at || '' } : null;
}

// 租约 ownerId 现为 `<workerId>:<ticketId>`（见 Schlenk 的 codex 适配说明），
// 旧数据也可能只写 workerId；先认本工单，再认只带 workerId 的写法。
function leaseOf(status, worker, id) {
  if (!worker) return null;
  const leases = Array.isArray(status.leases) ? status.leases : [];
  const exact = id ? worker + ':' + id : '';
  return leases.find((item) => item && (item.ownerId === exact || item.ownerId === worker)) || null;
}

// ───────────────────────── T-079：工作树枚举收敛（有界 + 缓存） ─────────────────────────
// 原来对全部工作树各跑 2 条 git（本仓 130+ 棵 = 260 次 spawn、7–9 秒）。现在只给
// 「真的会被显示」的树补事实：wanted（被票据/在途任务引用，或就是当前/主工作树），
// 其余保持与「git 拿不到」完全一致的取值，输出字段一个都不改。
const TREE_GIT_BASE = ['--no-optional-locks', '--no-pager', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath='];
const TREE_GIT_OPTS = { encoding: 'utf8', timeout: 4000, maxBuffer: 1024 * 1024, windowsHide: true };
const TREE_FACT_TTL_MS = 5 * 60 * 1000;   // per-tree head/dirty 事实 5 分钟内不重复 spawn
const TREE_FACT_MAX = 128;                 // 条目上限，超限丢最旧
const TREE_GIT_CONCURRENCY = 8;            // 同时在跑的 per-tree git 上限
// 「拿不到」态：与改动前 rev-parse / status 失败时的取值逐字一致（head ''、dirty 0、dirtyUnknown true）。
const TREE_FACTS_UNKNOWN = Object.freeze({ head: '', dirty: -1 });

// head 与 dirty 分开缓存：dirty 只有在 head 没变时才复用，head 一变旧脏状态立刻作废。
const treeHeadCache = new Map();
const treeDirtyCache = new Map();
let treeExec = exec;
let treeClock = () => Date.now();

/** 命中即返回值，未命中或已过期返回 null（过期顺手删掉）。 */
function treeCacheRead(map, key, now) {
  const hit = map.get(key);
  if (!hit) return null;
  if (now - hit.at >= TREE_FACT_TTL_MS) { map.delete(key); return null; }
  return hit.value;
}

/** 超过上限丢最旧（Map 插入序）；命中后重新写入会顺带续期顺序。 */
function treeCacheWrite(map, key, value, now) {
  map.delete(key);
  map.set(key, { at: now, value });
  while (map.size > TREE_FACT_MAX) map.delete(map.keys().next().value);
}

/** 测试注入点：换成计数 spy 就能断言「wanted 之外零 spawn」「缓存命中不重复 spawn」。 */
function setProjectStatusDeps(deps) {
  if (!deps) {
    treeExec = exec;
    treeClock = () => Date.now();
    treeHeadCache.clear();
    treeDirtyCache.clear();
    return;
  }
  if (typeof deps.exec === 'function') treeExec = deps.exec;
  if (typeof deps.now === 'function') treeClock = deps.now;
  if (deps.reset) { treeHeadCache.clear(); treeDirtyCache.clear(); }
}

/** 清空 per-tree 事实缓存（图谱缓存一并清），供测试与「强制重读」使用。 */
function clearProjectStatusCache() {
  treeHeadCache.clear();
  treeDirtyCache.clear();
  gitGraphCache.clear();
}

// 极简信号量：per-tree git 同时最多 TREE_GIT_CONCURRENCY 条，
// 避免一次 Promise.all 把进程表拉满（本仓 130+ 棵 × 2 条）。
let treeSlots = 0;
const treeSlotQueue = [];

function releaseTreeSlot() {
  treeSlots -= 1;
  const next = treeSlotQueue.shift();
  if (next) next();
}

function withTreeSlot(run) {
  return new Promise((resolve, reject) => {
    const start = () => {
      treeSlots += 1;
      Promise.resolve().then(run).then(resolve, reject).then(releaseTreeSlot, releaseTreeSlot);
    };
    if (treeSlots < TREE_GIT_CONCURRENCY) start();
    else treeSlotQueue.push(start);
  });
}

/** 引用路径的缓存键：与 samePath 同一套 canonical 归一化，再小写（Windows 上路径不分大小写）。 */
function wantedKey(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return '';
  return canonical(text).toLowerCase();
}

/**
 * 值得补 per-tree git 事实的工作树（小写绝对路径 Set）：
 * 当前工作树与主工作树（图谱基线要用它们的 HEAD）、票据引用的工作树、在途任务引用的工作树。
 * 票据里的路径常写成相对仓库根的写法，所以相对路径再按 location.root 解析一次。
 */
function wantedWorktreeKeys(location, tickets, rows) {
  const wanted = new Set();
  const trees = toArray(location?.worktrees);
  const root = typeof location?.root === 'string' ? location.root : '';
  const add = (value) => {
    const text = typeof value === 'string' ? value.trim() : '';
    if (!text) return;
    wanted.add(wantedKey(text));
    if (!path.isAbsolute(text) && root) wanted.add(wantedKey(path.resolve(root, text)));
  };
  if (trees[0]?.path) add(trees[0].path);
  for (const tree of trees) if (tree?.current) add(tree.path);
  for (const ticket of toArray(tickets)) {
    if (!ticket || typeof ticket !== 'object') continue;
    add(ticket.assignment?.worktree);
    add(ticket.worktree);
    add(ticket.dispatch?.worktree);
  }
  const byBranch = new Map();
  for (const tree of trees) if (tree?.branch && !byBranch.has(tree.branch)) byBranch.set(tree.branch, tree);
  for (const row of toArray(rows)) {
    if (!row || typeof row !== 'object') continue;
    add(row.worktree);
    const registered = byBranch.get(row.branch);
    if (registered?.path) add(registered.path);
  }
  wanted.delete('');
  return wanted;
}

/**
 * 单棵树的 head / dirty 两条事实；失败只降级成「拿不到」，不影响其他树。
 * head 与 dirty 各自 5 分钟缓存；dirty 命中前要核对 head，head 变了就重跑 status。
 * 失败结果同样只缓存一个 TTL，不会被永久钉死。
 */
async function readTreeFacts(treePath, now = treeClock()) {
  const key = wantedKey(treePath);
  const opts = { ...TREE_GIT_OPTS, cwd: treePath };
  const readHead = () => withTreeSlot(() => treeExec('git', [...TREE_GIT_BASE, 'rev-parse', '--short', 'HEAD'], opts))
    .then((r) => r.stdout.trim()).catch(() => '');
  const readDirty = () => withTreeSlot(() => treeExec('git', [...TREE_GIT_BASE, 'status', '--porcelain', '-z'], opts))
    .then((r) => r.stdout.split('\0').filter(Boolean).length).catch(() => -1);
  const headEntry = treeCacheRead(treeHeadCache, key, now);
  const dirtyEntry = treeCacheRead(treeDirtyCache, key, now);
  // 两条都没缓存：并行跑（与改动前一致），拿到后一起落缓存。
  if (!headEntry && !dirtyEntry) {
    const [head, dirty] = await Promise.all([readHead(), readDirty()]);
    treeCacheWrite(treeHeadCache, key, { head }, now);
    treeCacheWrite(treeDirtyCache, key, { head, dirty }, now);
    return { head, dirty };
  }
  let head = headEntry ? headEntry.head : await readHead();
  if (!headEntry) treeCacheWrite(treeHeadCache, key, { head }, now);
  if (dirtyEntry && dirtyEntry.head === head) return { head, dirty: dirtyEntry.dirty };
  const dirty = await readDirty();
  treeCacheWrite(treeDirtyCache, key, { head, dirty }, now);
  return { head, dirty };
}

/**
 * 工作树可视化需要每棵树的落点证据：HEAD、未提交改动数和挂载其上的任务；单个树读失败不影响整体。
 * options.wanted（Set<小写绝对路径>）之外的树一条 git 都不跑，取值与「拿不到」时一致；
 * options.enrich === false 时整块不跑；未给 wanted 的调试调用保留全量行为。
 */
async function describeWorktrees(location, tickets, options = {}) {
  const wanted = options.wanted instanceof Set ? options.wanted : null;
  const enrich = options.enrich !== false;
  const now = treeClock();
  // 任务匹配：先建一次 Map<小写路径, ticket>，消除 O(工作树 × 工单) 的 find。
  const taskByPath = new Map();
  for (const ticket of toArray(tickets)) {
    const key = wantedKey(ticket?.assignment?.worktree);
    if (key && !taskByPath.has(key)) taskByPath.set(key, ticket);
  }
  await Promise.all(location.worktrees.map(async (tree) => {
    const key = wantedKey(tree.path);
    const facts = enrich && (!wanted || wanted.has(key))
      ? await readTreeFacts(tree.path, now)
      : TREE_FACTS_UNKNOWN;
    tree.head = facts.head;
    tree.dirty = Math.max(facts.dirty, 0);
    tree.dirtyUnknown = facts.dirty < 0;
    const task = taskByPath.get(key);
    tree.task = task ? { id: task.id, title: task.title, status: task.status } : null;
  }));
  return location.worktrees;
}

async function readLegacyProject(location) {
  const file = path.join(location.root, '.team', 'local', 'board.json');
  if ((await fs.stat(file)).size > 2 * 1024 * 1024) throw new Error('旧版 PM 状态过大，无法显示。');
  let board;
  try { board = JSON.parse(await fs.readFile(file, 'utf8')); }
  catch { throw new Error('旧版 PM 状态无法读取。'); }
  if (!board.tasks || typeof board.tasks !== 'object' || Array.isArray(board.tasks)) throw new Error('旧版 PM 任务数据格式无效。');
  const states = { 待认领: 'open', 进行中: 'working', 待验收: 'ready', 已集成: 'ready',
    已完成: 'done', 关闭: 'ended', 阻塞: 'blocked', 等人: 'waiting', 待仲裁: 'blocked', 驳回: 'blocked' };
  const tasks = Object.entries(board.tasks).filter(([, task]) => task && typeof task === 'object')
    .map(([id, task]) => ({ ...task, id: task.id || id }));
  const modules = [...new Set(tasks.map((task) => task.module || '未归属模块'))];
  return {
    ...location,
    compatibility: 'legacy',
    name: board.project || path.basename(location.root),
    org: [
      { id: 'pm', title: board.project || '项目', role: 'L1_pm', parentId: null },
      ...modules.map((name) => ({ id: 'module:' + name, title: name, role: 'L2_workstream', parentId: 'pm' })),
    ],
    tickets: tasks.map((task) => ({
      id: task.id, title: task.title, status: states[task.status] || 'unknown', rawStatus: task.status || '',
      nodeId: 'module:' + (task.module || '未归属模块'),
      assignment: taskAssignment(task, location.worktrees),
      evidence: taskEvidence(task),
      summary: task.blockedReason || '',
      lease: task.claim ? { expiresAt: task.claim.expiresAt, active: Number(task.claim.expiresAt) > Date.now() } : null,
    })),
    attention: tasks.filter((task) => ['阻塞', '等人', '待仲裁'].includes(task.status))
      .map((task) => ({ id: task.id, kind: 'legacy-attention', summary: task.blockedReason || task.title })),
    engagements: [],
  };
}

async function locateProject(directory) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) {
    throw new Error('请输入项目的完整目录路径。');
  }
  try {
    return await projectLocation(directory);
  } catch {
    throw new Error('此目录没有可读取的 .team，请确认项目目录。');
  }
}

// Recent CLI versions return ticket summaries. Join their public fields with the
// assignment on disk and the module's registered Git branch.
async function projectTickets(root, tickets, status, worktrees) {
  const file = path.join(root, '.team', 'tickets.json');
  const info = await fs.stat(file).catch(() => null);
  let stored = [];
  if (info?.isFile() && info.size <= 8 * 1024 * 1024) {
    const data = JSON.parse(await fs.readFile(file, 'utf8'));
    if (Array.isArray(data.tickets)) stored = data.tickets;
  }
  const saved = new Map(stored.filter(Boolean).map((task) => [task.id, task]));
  const modules = new Map((status.modules || []).map((mod) => [mod.ticketId, mod]));
  return tickets.map((task) => {
    const record = saved.get(task.id);
    const combined = { ...record, ...task };
    const branch = modules.get(task.id)?.branch;
    const tree = branch && worktrees.find((item) => item.branch === branch);
    const assignment = taskAssignment(combined, worktrees);
    if (assignment && tree && !assignment.worktree) {
      Object.assign(assignment, { worktree: tree.path, branch, worktreeRegistered: true });
    }
    const worker = assignment?.workerId;
    const lease = leaseOf(status, worker, task.id);
    return {
      id: task.id, title: task.title, status: task.status,
      nodeId: combined.nodeId || worker || null,
      assignment, evidence: taskEvidence(combined),
      lease: lease ? { expiresAt: lease.expiresAt, active: Date.parse(lease.expiresAt) > Date.now() } : null,
      summary: task.writeback?.conclusion || combined.reports?.at(-1)?.summary || '',
    };
  });
}

function epochOf(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function leaseTaskId(lease) {
  if (!lease || typeof lease !== 'object') return '';
  if (lease.taskId) return String(lease.taskId);
  if (lease.ticketId) return String(lease.ticketId);
  // 新版租约 ownerId 形如 `<workerId>:<ticketId>`。
  const owner = typeof lease.ownerId === 'string' ? lease.ownerId : '';
  return owner.includes(':') ? owner.split(':').pop() : '';
}

function toArray(value) {
  if (Array.isArray(value)) return value.filter(Boolean);
  if (value && typeof value === 'object') return Object.values(value).filter(Boolean);
  return [];
}

// 控制面只读快照：旧板（.team/local/board.json）与工单库（.team/tickets.json）。
// 任一读不到都返回 null —— 调用方据此把 gitGraph 降级为 null。
async function readControlBoard(root) {
  const teamDir = path.join(root, '.team');
  const readJson = async (file, cap) => {
    const info = await fs.stat(file).catch(() => null);
    if (!info?.isFile() || info.size > cap) return null;
    try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return null; }
  };
  const board = await readJson(path.join(teamDir, 'local', 'board.json'), 2 * 1024 * 1024);
  const tickets = await readJson(path.join(teamDir, 'tickets.json'), 8 * 1024 * 1024);
  if (!board && !tickets) return null;
  const records = new Map();
  // 旧板是活真相，优先；工单库只补它没有的 id。
  // 任务表可能是对象（id 在键上）也可能是数组，两种都要能读。
  const addRecords = (source, overwrite) => {
    if (!source || typeof source !== 'object') return;
    const entries = Array.isArray(source) ? source.map((task) => [task?.id, task]) : Object.entries(source);
    for (const [key, task] of entries) {
      if (!task || typeof task !== 'object') continue;
      const id = String(task.id || key || '');
      if (!id || (!overwrite && records.has(id))) continue;
      records.set(id, { ...task, id });
    }
  };
  addRecords(board?.tasks, true);
  addRecords(tickets?.tickets ?? tickets, false);
  return { records: [...records.values()], leases: toArray(board?.leases) };
}

// 在途任务归一化：任务号 / 状态 / 分支 / 工作树 / 租约 / 最近活动时间。
// `graphable` 只在分支确实登记在某个工作树上时为真 —— 用来避免把已删除的 ref 丢给 git。
function collectInFlight(records, leases, worktrees) {
  const leaseByTask = new Map();
  for (const lease of toArray(leases)) {
    const id = leaseTaskId(lease);
    if (!id) continue;
    const expiresAt = epochOf(lease.expiresAt);
    const previous = leaseByTask.get(id);
    if (!previous || expiresAt > previous.expiresAt) {
      leaseByTask.set(id, {
        expiresAt,
        paths: Array.isArray(lease.paths) ? lease.paths.length : 0,
        createdAt: epochOf(lease.createdAt),
      });
    }
  }
  const treeByBranch = new Map();
  for (const tree of toArray(worktrees)) if (tree.branch && !treeByBranch.has(tree.branch)) treeByBranch.set(tree.branch, tree);
  const rows = [];
  for (const record of toArray(records)) {
    const id = String(record?.id || '');
    if (!id) continue;
    const status = String(record.status || '');
    if (FINISHED_STATUSES.has(status)) continue;
    const dispatch = record.dispatch && typeof record.dispatch === 'object' ? record.dispatch : {};
    const assignment = record.assignment && typeof record.assignment === 'object' ? record.assignment : {};
    const lease = leaseByTask.get(id) || null;
    const rawBranch = String(dispatch.branch || assignment.branch || '');
    const worktree = String(dispatch.worktree || assignment.worktree || '');
    // 没派工、没工作树、也没租约 = 不在途（例如还没认领的任务）。
    if (!rawBranch && !worktree && !lease) continue;
    const tree = treeByBranch.get(rawBranch);
    const activity = Math.max(
      epochOf(dispatch.dispatchedAt), epochOf(record.updatedAt), epochOf(record.createdAt),
      epochOf(record.claim?.createdAt), epochOf(record.evidence?.at?.(-1)?.at),
      epochOf(record.reports?.at?.(-1)?.at), lease?.createdAt || 0,
    );
    rows.push({
      id,
      title: String(record.title || ''),
      status,
      branch: tree?.branch || rawBranch,
      worktree: worktree || tree?.path || '',
      worktreeRegistered: !!tree || (!!worktree && toArray(worktrees).some((item) => samePath(item.path, worktree))),
      treeHead: String(tree?.head || ''),
      graphable: !!tree,
      active: !!lease || ACTIVE_STATUSES.has(status),
      activity,
      lease,
    });
  }
  rows.sort((a, b) => b.activity - a.activity || a.id.localeCompare(b.id));
  return rows;
}

// 图谱 ref 集合：main（主工作树所在分支）+ 在途任务分支，总数封顶 GRAPH_BRANCH_LIMIT。
function selectGraphBranches(rows, base, limit = GRAPH_BRANCH_LIMIT) {
  const candidates = toArray(rows)
    .filter((row) => row.graphable && row.branch && row.branch !== base)
    // 超出上限时按最近活动时间取前 N；这里再排一次，调用方不必保证顺序。
    .sort((a, b) => (b.activity || 0) - (a.activity || 0) || String(a.id).localeCompare(String(b.id)));
  const room = Math.max(0, limit - 1);
  const picked = candidates.slice(0, room);
  return {
    base,
    branches: [
      { name: base, taskId: '', activity: 0 },
      ...picked.map((row) => ({ name: row.branch, taskId: row.id, activity: row.activity })),
    ],
    truncated: candidates.length > picked.length,
    totalBranches: candidates.length + 1,
  };
}

function parseGitLog(stdout) {
  const commits = [];
  for (const chunk of String(stdout || '').split(GRAPH_RECORD)) {
    const record = chunk.replace(/^\n+|\n+$/g, '');
    if (!record) continue;
    const [hash, parents, subject, date, decoration] = record.split(GRAPH_FIELD);
    if (!/^[0-9a-f]{7,40}$/.test(hash || '')) continue;
    commits.push({
      hash,
      short: hash.slice(0, 7),
      parents: String(parents || '').split(' ').filter(Boolean),
      subject: String(subject || ''),
      date: String(date || ''),
      refs: String(decoration || '').split(',').map((item) => item.trim()).filter(Boolean),
      taskIds: [],
      head: false,
    });
  }
  return commits;
}

function decorationBranchNames(refs) {
  const names = [];
  for (const ref of toArray(refs)) {
    if (/^tag:/.test(ref)) continue;
    const name = ref.startsWith('HEAD ->') ? ref.slice('HEAD ->'.length).trim() : (ref === 'HEAD' ? '' : ref);
    if (name) names.push(name);
  }
  return names;
}

// 分支归属：某提交「属于任务 T-0xx」= 它在 task/T-0xx 上但不在 main 上。
function markOwnership(commits, branches) {
  const byHash = new Map(commits.map((commit) => [commit.hash, commit]));
  const tips = new Map();
  for (const commit of commits) {
    for (const name of decorationBranchNames(commit.refs)) if (!tips.has(name)) tips.set(name, commit);
  }
  const reach = (tip) => {
    const seen = new Set();
    const stack = [tip];
    while (stack.length) {
      const hash = stack.pop();
      if (seen.has(hash)) continue;
      seen.add(hash);
      const commit = byHash.get(hash);
      if (commit) for (const parent of commit.parents) stack.push(parent);
    }
    return seen;
  };
  const base = branches[0] ? tips.get(branches[0].name) : null;
  const baseReach = base ? reach(base.hash) : new Set();
  for (const branch of branches) {
    const tip = tips.get(branch.name);
    branch.tip = tip ? tip.hash : '';
    // 分支尖端落在 --max-count 窗口之外时拿不到标题，调用方据此降级到工作树 HEAD。
    branch.latest = tip ? { subject: tip.subject, date: tip.date, short: tip.short } : null;
    if (branch === branches[0] || !tip || !branch.taskId) continue;
    for (const hash of reach(tip.hash)) {
      if (baseReach.has(hash)) continue;
      byHash.get(hash)?.taskIds.push(branch.taskId);
    }
  }
}

async function readGitGraph(root, plan, options = {}) {
  const branches = toArray(plan?.branches);
  if (!root || !branches.length) return null;
  const maxCount = Number(options.maxCount) > 0 ? Number(options.maxCount) : GRAPH_COMMIT_LIMIT;
  const now = (options.now || gitGraphClock)();
  const key = [canonical(root), branches.map((branch) => branch.name).join(','), String(maxCount)].join('|');
  const hit = gitGraphCache.get(key);
  if (hit && now - hit.at < GRAPH_CACHE_MS) return { ...hit.value, cached: true };
  const run = options.exec || gitGraphExec;
  let stdout;
  try {
    const result = await run('git', [
      ...GRAPH_GIT_BASE, 'log', '--no-color', '--date=iso-strict', GRAPH_PRETTY,
      ...branches.map((branch) => branch.name), '--max-count=' + maxCount,
    ], { cwd: root, encoding: 'utf8', timeout: 8000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
    stdout = result && typeof result.stdout === 'string' ? result.stdout : '';
  } catch {
    return null;
  }
  const commits = parseGitLog(stdout);
  const head = String(options.head || '');
  if (head) for (const commit of commits) if (commit.hash.startsWith(head)) { commit.head = true; break; }
  markOwnership(commits, branches);
  const value = {
    branches: branches.map(({ name, taskId, activity, tip, latest }) => ({ name, taskId, activity, tip: tip || '', latest: latest || null })),
    branchCount: branches.length,
    totalBranches: Number(plan.totalBranches) || branches.length,
    truncated: !!plan.truncated,
    commitCount: commits.length,
    commitTruncated: commits.length >= maxCount,
    maxCount,
    head,
    commits,
    generatedAt: new Date(now).toISOString(),
    cached: false,
  };
  gitGraphCache.set(key, { at: now, value });
  for (const [cachedKey, entry] of gitGraphCache) {
    if (now - entry.at >= GRAPH_CACHE_MS) gitGraphCache.delete(cachedKey);
  }
  return value;
}

// 「此刻在干活」一行：任务号 / 标题 / 状态 / 执行者 / 工作树 / 在干什么 / 租约。
function decorateInFlight(rows, tickets, graph) {
  const ticketById = new Map(toArray(tickets).map((ticket) => [ticket.id, ticket]));
  const branchByName = new Map(toArray(graph?.branches).map((branch) => [branch.name, branch]));
  return toArray(rows).filter((row) => row.active).map((row) => {
    const ticket = ticketById.get(row.id);
    const assignment = ticket?.assignment || {};
    const graphed = branchByName.get(row.branch);
    // 图谱窗口里没有这个分支的尖端时，退回工作树 HEAD（只有短哈希，没有标题）。
    const latest = graphed?.latest
      || (row.treeHead ? { subject: '', date: '', short: row.treeHead } : null);
    return {
      id: row.id,
      title: row.title || ticket?.title || '',
      status: ticket?.status || row.status,
      workerId: assignment.workerId || '',
      sessionLabel: assignment.sessionLabel || '',
      worktree: row.worktree,
      branch: row.branch,
      worktreeRegistered: row.worktreeRegistered,
      graphed: !!graphed,
      latest,
      lease: row.lease
        ? { paths: row.lease.paths, expiresAt: row.lease.expiresAt, active: row.lease.expiresAt > Date.now() }
        : null,
    };
  });
}

// 整块降级：任何一步失败都只把 gitGraph 置 null，project:read 照常返回。
// prepared（{ control, rows }）由调用方先读好控制面时传入，省掉重复读盘。
async function attachGitGraph(root, location, view, prepared) {
  view.gitGraph = null;
  view.inFlight = [];
  try {
    const control = prepared ? prepared.control : await readControlBoard(root);
    if (!control) return;
    const rows = prepared?.rows || collectInFlight(control.records, control.leases, location.worktrees);
    const mainTree = location.worktrees.find((tree) => tree.current) || location.worktrees[0];
    const base = location.worktrees[0]?.branch || mainTree?.branch || 'main';
    const plan = selectGraphBranches(rows, base);
    let graph = null;
    try { graph = await readGitGraph(root, plan, { head: mainTree?.head || '' }); }
    catch { graph = null; }
    view.gitGraph = graph;
    view.inFlight = decorateInFlight(rows, view.tickets, graph);
  } catch { /* 图谱是加分项，读不到就整块留空。 */ }
}

/**
 * 控制面只读一次：在途任务决定哪些工作树值得补 git 事实，图谱随后复用同一份快照。
 * 读不到就返回 null —— 与 attachGitGraph 内部读不到时一样，整块降级。
 */
async function prepareControl(root, location) {
  try {
    const control = await readControlBoard(root);
    if (!control) return null;
    return { control, rows: collectInFlight(control.records, control.leases, location.worktrees) };
  } catch {
    return null;
  }
}

// ───────────────────────── T-077：额度、转接与任务接收情况 ─────────────────────────
// 只读：控制面 json 只用 readFile，任何缺失 / 损坏 / 空文件都降级成空结构，
// 绝不让 project:read 抛错。60 秒模块级缓存（与 gitGraph 同风格，但 Map 独立）。
const EXTRAS_CACHE_MS = 60 * 1000;
const EXTRAS_FILE_CAP = 2 * 1024 * 1024;
const QUOTA_EXHAUSTED_PERCENT = 99;
// 需要人处理的状态：待验收 / 阻塞 / 待仲裁（+ 等人），排序时排在最前。
const HUMAN_STATUSES = new Set([
  '待验收', '阻塞', '待仲裁', '等人', 'ready', 'blocked', 'waiting', 'arbitrating',
]);
// 已收尾且不再等人：关闭类的任务即使 needsHuman 也不再算「需要人处理」。
const CLOSED_STATUSES = new Set(['关闭', '已关闭', 'ended', 'cancelled', '已取消']);

const controlExtrasCache = new Map();
let extrasReadFile = (file) => fs.readFile(file, 'utf8');
let extrasClock = () => Date.now();

// 测试注入点：换成计数 spy 就能断言「同一 key 不重复读文件」。
function setControlExtrasDeps(deps) {
  if (!deps) {
    extrasReadFile = (file) => fs.readFile(file, 'utf8');
    extrasClock = () => Date.now();
    controlExtrasCache.clear();
    return;
  }
  if (typeof deps.readFile === 'function') extrasReadFile = deps.readFile;
  if (typeof deps.now === 'function') extrasClock = deps.now;
  if (deps.reset) controlExtrasCache.clear();
}
function resetControlExtrasCache() { controlExtrasCache.clear(); }

function numOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
function textOrEmpty(value) {
  return value === null || value === undefined ? '' : String(value);
}

// 前台显示的是额度状态。PM 调度另外保留自己的安全余量。
function isQuotaExhausted(usedPercent) {
  return Number.isFinite(usedPercent) && usedPercent >= QUOTA_EXHAUSTED_PERCENT;
}

// quota-history.json → { sources: [{ source, usedPercent, resetAt, balance, currency, exhausted }], at }
// 同一个源可能有多条样本，取 at 最新的一条；at 取所有入选样本里最大的时间戳。
function buildQuota(raw) {
  const samples = Array.isArray(raw?.samples) ? raw.samples : [];
  const latest = new Map();
  for (const sample of samples) {
    if (!sample || typeof sample !== 'object') continue;
    const source = textOrEmpty(sample.source);
    if (!source) continue;
    const at = epochOf(sample.at);
    const previous = latest.get(source);
    if (!previous || at >= previous.at) latest.set(source, { at, sample });
  }
  if (!latest.size) return { sources: [], at: null };
  const sources = [...latest.entries()].map(([source, entry]) => {
    const usedPercent = numOrNull(entry.sample.usedPercent);
    return {
      source,
      usedPercent,
      resetAt: numOrNull(entry.sample.resetAt),
      balance: numOrNull(entry.sample.balance),
      currency: entry.sample.currency === null || entry.sample.currency === undefined ? null : String(entry.sample.currency),
      exhausted: isQuotaExhausted(usedPercent),
    };
  }).sort((a, b) => (b.exhausted ? 1 : 0) - (a.exhausted ? 1 : 0) || a.source.localeCompare(b.source));
  const newest = Math.max(0, ...[...latest.values()].map((entry) => entry.at));
  return { sources, at: newest || null };
}

function hostTable(raw) {
  const hosts = raw?.hosts;
  if (!hosts || typeof hosts !== 'object' || Array.isArray(hosts)) return {};
  const table = {};
  for (const [id, host] of Object.entries(hosts)) {
    if (host && typeof host === 'object') table[id] = host;
  }
  return table;
}

// hosts.json → 每个宿主的展示摘要；exhausted 用 A 段的额度源结果关联（provider 或 id 命中即可）。
function buildHosts(raw, quota) {
  const exhaustedSources = new Set(toArray(quota?.sources).filter((item) => item && item.exhausted).map((item) => item.source));
  return Object.entries(hostTable(raw)).map(([id, host]) => {
    const provider = textOrEmpty(host.provider) || id;
    const model = host.model && typeof host.model === 'object' ? host.model : null;
    const parallel = numOrNull(host.parallel);
    return {
      id,
      label: textOrEmpty(host.label) || id,
      provider,
      parallel,
      price: model ? {
        model: textOrEmpty(model.id),
        inPrice: numOrNull(model.inPrice),
        outPrice: numOrNull(model.outPrice),
        currency: textOrEmpty(model.currency),
        unit: textOrEmpty(model.unit),
      } : null,
      quotaSource: exhaustedSources.has(provider) ? provider : (exhaustedSources.has(id) ? id : provider),
      exhausted: exhaustedSources.has(provider) || exhaustedSources.has(id),
    };
  }).sort((a, b) => (b.exhausted ? 1 : 0) - (a.exhausted ? 1 : 0) || a.id.localeCompare(b.id));
}

function historyAt(history, statuses) {
  for (const entry of toArray(history)) {
    if (entry && typeof entry === 'object' && statuses.includes(textOrEmpty(entry.status))) {
      const at = textOrEmpty(entry.at);
      if (at) return at;
    }
  }
  return '';
}

// engagements.json（新版真相）+ board.json 的 engagements（旧板）→ 展示友好的转接列表。
function buildReroutes(engagementsRaw, boardRaw, hostsRaw) {
  const hosts = hostTable(hostsRaw);
  const labelOf = (id) => {
    const key = textOrEmpty(id);
    if (!key) return '';
    const host = hosts[key];
    return host && host.label ? String(host.label) : key;
  };
  const records = new Map();
  const add = (source) => {
    for (const item of toArray(source)) {
      if (!item || typeof item !== 'object') continue;
      const id = textOrEmpty(item.id);
      if (!id || records.has(id)) continue;
      records.set(id, item);
    }
  };
  add(engagementsRaw?.items);
  add(engagementsRaw?.engagements);
  add(boardRaw?.engagements);
  return [...records.values()].map((item) => {
    const outbound = item.outbound && typeof item.outbound === 'object' ? item.outbound : null;
    const fromHost = textOrEmpty(item.fromHost);
    const toHost = textOrEmpty(item.toHost || item.host);
    const scope = item.scope && typeof item.scope === 'object' ? item.scope : null;
    return {
      id: textOrEmpty(item.id),
      title: textOrEmpty(item.title),
      taskId: textOrEmpty(item.taskId || scope?.taskId),
      status: textOrEmpty(item.status || item.state),
      fromHost,
      fromLabel: labelOf(fromHost),
      toHost,
      toLabel: labelOf(toHost),
      startedAt: textOrEmpty(outbound?.at) || historyAt(item.history, ['out', 'in-progress', 'in_progress']) || textOrEmpty(item.createdAt),
      returnedAt: textOrEmpty(item.returnedAt) || historyAt(item.history, ['returned', 'delivered']),
    };
  }).sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
}

function receptionEvidence(task) {
  const list = toArray(task.evidence);
  if (!list.length) return null;
  const picked = [...list].reverse().find((item) => item && typeof item === 'object' && item.head) || list[list.length - 1];
  if (!picked || typeof picked !== 'object') return null;
  const files = Array.isArray(picked.files) ? picked.files.length : 0;
  const head = textOrEmpty(picked.head);
  return {
    head,
    short: head ? head.slice(0, 7) : '',
    files,
    exit: numOrNull(picked.exit),
    at: textOrEmpty(picked.at),
    command: textOrEmpty(picked.command),
  };
}

function receptionIntegration(task) {
  const integration = task.integration;
  if (!integration || typeof integration !== 'object') return null;
  const mergeSha = textOrEmpty(integration.mergeSha);
  const gateExit = numOrNull(integration.gateExit);
  if (!mergeSha && gateExit === null) return null;
  return { mergeSha, short: mergeSha ? mergeSha.slice(0, 7) : '', gateExit, at: textOrEmpty(integration.at) };
}

// 任务接收情况：任务号 / 标题 / 状态 / 是否要人验收 / 是否已人工确认 / 证据 / 集成 / 阻塞 / 仲裁。
// 排序：需要人处理的（待验收 / 阻塞 / 待仲裁 / 仍在等人确认）排前面，其余按任务号。
function buildReception(boardRaw) {
  const source = boardRaw?.tasks;
  const entries = Array.isArray(source)
    ? source.filter((task) => task && typeof task === 'object').map((task) => [textOrEmpty(task.id), task])
    : (source && typeof source === 'object' ? Object.entries(source) : []);
  const rows = [];
  for (const [key, task] of entries) {
    if (!task || typeof task !== 'object') continue;
    const id = textOrEmpty(task.id) || key;
    if (!id) continue;
    const status = textOrEmpty(task.status);
    const needsHuman = task.needsHuman === true;
    const acceptedAt = textOrEmpty(task.acceptedAt);
    const accepted = !!acceptedAt;
    rows.push({
      id,
      title: textOrEmpty(task.title),
      status,
      needsHuman,
      accepted,
      acceptedAt,
      acceptedBy: textOrEmpty(task.acceptedBy),
      waiting: needsHuman && !accepted,
      attention: HUMAN_STATUSES.has(status) || (needsHuman && !accepted && !CLOSED_STATUSES.has(status)),
      evidence: receptionEvidence(task),
      integration: receptionIntegration(task),
      blockedReason: textOrEmpty(task.blockedReason),
      arb: textOrEmpty(task.arb),
    });
  }
  return sortReception(rows);
}

function sortReception(rows) {
  return toArray(rows).slice().sort((a, b) => {
    const left = a.attention ? 0 : 1;
    const right = b.attention ? 0 : 1;
    if (left !== right) return left - right;
    return textOrEmpty(a.id).localeCompare(textOrEmpty(b.id), undefined, { numeric: true });
  });
}

async function readExtrasJson(file) {
  try {
    const info = fsSync.statSync(file);
    if (!info.isFile() || info.size > EXTRAS_FILE_CAP) return null;
    return JSON.parse(await extrasReadFile(file));
  } catch {
    return null;
  }
}

// 一次读齐四个控制面文件；全部只读，缺失 / 损坏 / 空文件都返回 null，由各 build* 降级。
async function readControlExtras(root) {
  const empty = { quota: { sources: [], at: null }, hosts: [], reroutes: [], reception: [] };
  if (!root) return empty;
  const key = canonical(root);
  const now = extrasClock();
  const hit = controlExtrasCache.get(key);
  if (hit && now - hit.at < EXTRAS_CACHE_MS) return hit.value;
  const teamDir = path.join(root, '.team');
  let value = empty;
  try {
    const [quotaRaw, hostsRaw, engagementsRaw, boardRaw] = await Promise.all([
      readExtrasJson(path.join(teamDir, 'quota-history.json')),
      readExtrasJson(path.join(teamDir, 'hosts.json')),
      readExtrasJson(path.join(teamDir, 'engagements.json')),
      readExtrasJson(path.join(teamDir, 'local', 'board.json')),
    ]);
    const quota = buildQuota(quotaRaw);
    value = {
      quota,
      hosts: buildHosts(hostsRaw, quota),
      reroutes: buildReroutes(engagementsRaw, boardRaw, hostsRaw),
      reception: buildReception(boardRaw),
    };
  } catch { value = empty; }
  controlExtrasCache.set(key, { at: now, value });
  for (const [cachedKey, entry] of controlExtrasCache) {
    if (now - entry.at >= EXTRAS_CACHE_MS) controlExtrasCache.delete(cachedKey);
  }
  return value;
}

// 只增不改：给已有 view 追加 quota / hosts / reroutes / reception，任何失败都退化成空结构。
async function attachControlExtras(root, view) {
  const extras = await readControlExtras(root);
  view.quota = extras.quota;
  view.hosts = extras.hosts;
  view.reroutes = extras.reroutes;
  view.reception = extras.reception;
}

async function readProjectStatus(directory) {
  const location = await locateProject(directory);
  const { root } = location;
  const legacy = await fs.stat(path.join(root, '.team', 'local', 'board.json')).catch(() => null);
  const current = await fs.stat(path.join(root, '.team', 'board.json')).catch(() => null);
  if (legacy?.isFile() && !current?.isFile()) {
    const view = await readLegacyProject(location);
    // 旧板路径：view.tickets 已经带 assignment.worktree（taskAssignment 归一化过）。
    const prepared = await prepareControl(root, location);
    await describeWorktrees(view, view.tickets, { wanted: wantedWorktreeKeys(location, view.tickets, prepared?.rows) });
    await attachGitGraph(root, location, view, prepared);
    await attachControlExtras(root, view);
    return view;
  }
  const cli = cliPath();
  if (!cli || !(await fs.stat(cli).catch(() => null))?.isFile()) {
    throw new Error('未找到 Schlenk CLI。请检查自定义路径、全局 schlenk 安装或 TEAM_PM_CLI。');
  }
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  delete env.NODE_OPTIONS;
  async function read(args) {
    const { stdout } = await exec(process.execPath, [cli, ...args], {
      cwd: root, env, encoding: 'utf8', timeout: 8000, maxBuffer: 2 * 1024 * 1024, windowsHide: true,
    });
    return JSON.parse(stdout);
  }
  let status;
  let list;
  try {
    status = await read(['status', '--json']);
    if (status.schemaVersion !== 1 || typeof status.repo?.root !== 'string'
      || !samePath(status.repo.root, root)
      || !Array.isArray(status.personQueue) || !Array.isArray(status.engagements)) throw new Error();
    list = await read(['ticket', 'list']);
    if (!Array.isArray(list.tickets)) throw new Error();
  } catch {
    throw new Error('无法读取项目状态，请确认目录使用新版 team 控制面后重试。');
  }
  const view = {
    ...location,
    name: status.charter?.title || status.repo.name || path.basename(root),
    org: (status.org || []).map(({ id, title, role, parentId, state, blocker, sessionLabel }) => ({ id, title, role, parentId, state, blocker: blocker || null, sessionLabel: sessionLabel || '' })),
    tickets: await projectTickets(root, list.tickets, status, location.worktrees),
    moduleTree: Array.isArray(status.modules) ? require('./module-tree').buildModuleTree(status).root : null,
    attention: status.personQueue.map(({ id, kind, summary, waitingOn }) => ({ id, kind, summary, waitingOn })),
    engagements: status.engagements
      .filter(({ state }) => ['out', 'in_progress', 'delivered'].includes(state))
      .map(({ id, title, host, state, returnedAt }) => ({ id, title, host, state, returnedAt })),
  };
  // 新版路径：view.tickets 同样是 taskAssignment 归一化后的票据（assignment.worktree 已合并 dispatch.worktree）。
  const prepared = await prepareControl(root, location);
  await describeWorktrees(view, view.tickets, { wanted: wantedWorktreeKeys(location, view.tickets, prepared?.rows) });
  await attachGitGraph(root, location, view, prepared);
  await attachControlExtras(root, view);
  return view;
}

module.exports = {
  readProjectStatus, locateProject, samePath, cliPath, pmCliAvailable, setCliPath, migrateLegacyPmCliPath,
  isLegacyGlobalPmCli, globalSchlenkCli, globalLegacyPmCli, readLegacyProject, projectTickets,
  // T-076：图谱与在途智能体（只增不改，供渲染层与单测使用）
  readGitGraph, selectGraphBranches, collectInFlight, decorateInFlight, parseGitLog,
  setGitGraphDeps, resetGitGraphCache,
  GRAPH_BRANCH_LIMIT, GRAPH_COMMIT_LIMIT, GRAPH_CACHE_MS,
  // T-079：工作树枚举（只增不改，供单测使用）
  describeWorktrees, wantedWorktreeKeys, wantedKey,
  clearProjectStatusCache, setProjectStatusDeps,
  TREE_FACT_TTL_MS, TREE_FACT_MAX, TREE_GIT_CONCURRENCY,
  // T-077：额度、转接与任务接收情况（只读控制面，只增不改）
  readControlExtras, attachControlExtras,
  buildQuota, buildHosts, buildReroutes, buildReception, sortReception,
  pmCliInfo, isQuotaExhausted, setControlExtrasDeps, resetControlExtrasCache,
  EXTRAS_CACHE_MS, QUOTA_EXHAUSTED_PERCENT, HUMAN_STATUSES, CLOSED_STATUSES,
};
