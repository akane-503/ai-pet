'use strict';
// T-079：工作树枚举收敛（有界 + 缓存）的回归门禁。
// 纯 node：不启动 Electron、不读真实仓库，全部用注入的 exec spy 与假路径。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const status = require('../src/main/project-status');
const projectTarget = require('../src/main/project-target');
const handoffApi = require('../src/main/handoff-api');
const {
  describeWorktrees, wantedWorktreeKeys, wantedKey, clearProjectStatusCache, setProjectStatusDeps,
  TREE_FACT_TTL_MS, TREE_FACT_MAX, TREE_GIT_CONCURRENCY, samePath,
} = status;

const BASE = ['--no-optional-locks', '--no-pager', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath='];

/** 改动前的 describeWorktrees（逐字复刻自 aaaec5e），用来做输出契约的对照基准。 */
async function legacyDescribeWorktrees(location, tickets, execFn) {
  await Promise.all(location.worktrees.map(async (tree) => {
    const opts = { cwd: tree.path, encoding: 'utf8', timeout: 4000, maxBuffer: 1024 * 1024, windowsHide: true };
    const [head, dirtyStatus] = await Promise.all([
      execFn('git', [...BASE, 'rev-parse', '--short', 'HEAD'], opts).then((r) => r.stdout.trim()).catch(() => ''),
      execFn('git', [...BASE, 'status', '--porcelain', '-z'], opts)
        .then((r) => r.stdout.split('\0').filter(Boolean).length).catch(() => -1),
    ]);
    tree.head = head;
    tree.dirty = Math.max(dirtyStatus, 0);
    tree.dirtyUnknown = dirtyStatus < 0;
    const task = tickets.find((ticket) => samePath(ticket.assignment?.worktree, tree.path));
    tree.task = task ? { id: task.id, title: task.title, status: task.status } : null;
  }));
  return location.worktrees;
}

function tree(p, extra = {}) {
  return { path: p, branch: '', detached: false, locked: false, current: false, ...extra };
}

function location(trees) {
  return { root: path.dirname(trees[0].path), currentRoot: trees[0].path, worktrees: trees };
}

/** 计数 spy：记录每次 git 调用（子命令 + cwd），并按给定表回包。 */
function spyExec(plan = {}) {
  const calls = [];
  const run = async (file, args, opts) => {
    const sub = args.find((item) => !item.startsWith('-') && !/^core\./.test(item));
    calls.push({ file, sub, cwd: opts && opts.cwd, timeout: opts && opts.timeout });
    const key = plan[opts && opts.cwd];
    if (key === 'fail') throw new Error('git 不可用');
    if (sub === 'rev-parse') return { stdout: (key && key.head) || 'aaa1111\n' };
    if (sub === 'status') return { stdout: (key && key.status) ?? 'a\0b\0' };
    return { stdout: '' };
  };
  return { run, calls, subs: () => calls.map((call) => call.sub), countFor: (cwd) => calls.filter((call) => call.cwd === cwd).length };
}

/** 每个 test 结束都把依赖与缓存复位，避免互相串味。 */
function useDeps(t, deps) {
  setProjectStatusDeps({ reset: true, ...deps });
  t.after(() => setProjectStatusDeps());
}

test('wanted 之外的工作树一条 git 都不跑', async (t) => {
  const wantedPath = 'D:/fixture/wt/wanted';
  const otherPath = 'D:/fixture/wt/other';
  const spy = spyExec({ [wantedPath]: { head: 'abc1234', status: 'x\0' }, [otherPath]: { head: 'def5678', status: '' } });
  useDeps(t, { exec: spy.run, now: () => 1000 });

  const trees = [tree(wantedPath), tree(otherPath)];
  const out = await describeWorktrees(location(trees), [], { wanted: new Set([wantedKey(wantedPath)]) });

  assert.equal(spy.calls.length, 2, '只有 wanted 里的树跑 git');
  assert.deepEqual(spy.calls.map((call) => call.cwd), [wantedPath, wantedPath]);
  assert.deepEqual(spy.subs().sort(), ['rev-parse', 'status']);
  // wanted 之外：与「git 拿不到」完全一致的取值，不引入新语义。
  assert.deepEqual(out[1], { ...tree(otherPath), head: '', dirty: 0, dirtyUnknown: true, task: null });
  assert.equal(out[0].head, 'abc1234');
  assert.equal(out[0].dirty, 1);
  assert.equal(out[0].dirtyUnknown, false);
});

test('wanted 之内的树各跑且只跑必要的两条 git', async (t) => {
  const a = 'D:/fixture/wt/a';
  const b = 'D:/fixture/wt/b';
  const spy = spyExec({ [a]: { head: 'aaa1111', status: 'x\0y\0' }, [b]: { head: 'bbb2222', status: '' } });
  useDeps(t, { exec: spy.run, now: () => 1000 });

  const out = await describeWorktrees(location([tree(a), tree(b)]), [], { wanted: new Set([wantedKey(a), wantedKey(b)]) });

  assert.deepEqual(spy.subs().sort(), ['rev-parse', 'rev-parse', 'status', 'status']);
  assert.equal(spy.countFor(a), 2);
  assert.equal(spy.countFor(b), 2);
  assert.deepEqual(out.map((item) => [item.head, item.dirty, item.dirtyUnknown]), [['aaa1111', 2, false], ['bbb2222', 0, false]]);
  // exec 的 timeout 不放宽。
  assert.ok(spy.calls.every((call) => call.timeout === 4000));
});

test('enrich === false 时一条 per-tree git 都不跑', async (t) => {
  const spy = spyExec();
  useDeps(t, { exec: spy.run, now: () => 1000 });

  const out = await describeWorktrees(location([tree('D:/fixture/wt/a'), tree('D:/fixture/wt/b')]), [], { enrich: false });

  assert.equal(spy.calls.length, 0);
  assert.ok(out.every((item) => item.head === '' && item.dirty === 0 && item.dirtyUnknown === true && item.task === null));
});

test('缓存命中不重复 spawn，TTL 过期后重跑', async (t) => {
  const p = 'D:/fixture/wt/a';
  const spy = spyExec({ [p]: { head: 'aaa1111', status: 'x\0' } });
  let now = 1000;
  useDeps(t, { exec: spy.run, now: () => now });

  const first = await describeWorktrees(location([tree(p)]), [], { wanted: new Set([wantedKey(p)]) });
  assert.equal(spy.calls.length, 2);

  now = 1000 + TREE_FACT_TTL_MS - 1;
  const hit = await describeWorktrees(location([tree(p)]), [], { wanted: new Set([wantedKey(p)]) });
  assert.equal(spy.calls.length, 2, 'TTL 内命中不再 spawn');
  assert.deepEqual(hit, first);

  now = 1000 + TREE_FACT_TTL_MS;
  await describeWorktrees(location([tree(p)]), [], { wanted: new Set([wantedKey(p)]) });
  assert.equal(spy.calls.length, 4, 'TTL 过期后重新 spawn');
});

test('head 变化使 dirty 缓存失效，不会拿到旧分支的脏状态', async (t) => {
  const p = 'D:/fixture/wt/a';
  const plan = { [p]: { head: 'aaa1111', status: 'x\0y\0' } };
  const spy = spyExec(plan);
  let now = 1000;
  useDeps(t, { exec: spy.run, now: () => now });

  const before = await describeWorktrees(location([tree(p)]), [], { wanted: new Set([wantedKey(p)]) });
  assert.deepEqual([before[0].head, before[0].dirty], ['aaa1111', 2]);

  // TTL 内：head 与 dirty 一起复用（stale 但成对，且有明确 TTL）。
  now = 1000 + 1;
  plan[p] = { head: 'bbb2222', status: '' };
  const cached = await describeWorktrees(location([tree(p)]), [], { wanted: new Set([wantedKey(p)]) });
  assert.equal(spy.calls.length, 2);
  assert.deepEqual([cached[0].head, cached[0].dirty], ['aaa1111', 2]);

  // head 条目过期重读：拿到新 head，dirty 键随 head 变化 → status 必须重跑。
  now = 1000 + TREE_FACT_TTL_MS;
  const fresh = await describeWorktrees(location([tree(p)]), [], { wanted: new Set([wantedKey(p)]) });
  assert.deepEqual([fresh[0].head, fresh[0].dirty], ['bbb2222', 0]);
  assert.deepEqual(spy.subs().slice(2).sort(), ['rev-parse', 'status']);

  // 换回旧 head：旧 head 的 dirty 条目已过期，不会被复活成旧值。
  now = 1000 + TREE_FACT_TTL_MS * 2;
  plan[p] = { head: 'aaa1111', status: 'x\0y\0z\0' };
  const back = await describeWorktrees(location([tree(p)]), [], { wanted: new Set([wantedKey(p)]) });
  assert.deepEqual([back[0].head, back[0].dirty], ['aaa1111', 3]);
});

test('失败不会被永久钉死：过一个 TTL 就会重试', async (t) => {
  const p = 'D:/fixture/wt/a';
  const plan = { [p]: 'fail' };
  const spy = spyExec(plan);
  let now = 1000;
  useDeps(t, { exec: spy.run, now: () => now });

  const failed = await describeWorktrees(location([tree(p)]), [], { wanted: new Set([wantedKey(p)]) });
  assert.deepEqual([failed[0].head, failed[0].dirty, failed[0].dirtyUnknown], ['', 0, true]);

  now = 1000 + TREE_FACT_TTL_MS;
  plan[p] = { head: 'ccc3333', status: 'x\0' };
  const recovered = await describeWorktrees(location([tree(p)]), [], { wanted: new Set([wantedKey(p)]) });
  assert.deepEqual([recovered[0].head, recovered[0].dirty, recovered[0].dirtyUnknown], ['ccc3333', 1, false]);
});

test('clearProjectStatusCache 强制重读', async (t) => {
  const p = 'D:/fixture/wt/a';
  const spy = spyExec({ [p]: { head: 'aaa1111', status: '' } });
  useDeps(t, { exec: spy.run, now: () => 1000 });

  await describeWorktrees(location([tree(p)]), [], { wanted: new Set([wantedKey(p)]) });
  await describeWorktrees(location([tree(p)]), [], { wanted: new Set([wantedKey(p)]) });
  assert.equal(spy.calls.length, 2);

  clearProjectStatusCache();
  await describeWorktrees(location([tree(p)]), [], { wanted: new Set([wantedKey(p)]) });
  assert.equal(spy.calls.length, 4);
});

test('tree.task 的路径匹配结果与改动前一致（含大小写与分隔符差异）', async (t) => {
  const tickets = [
    { id: 'T-1', title: '首个', status: 'working', assignment: { worktree: 'D:\\FIXTURE\\WT\\A' } },
    { id: 'T-2', title: '重复', status: 'ready', assignment: { worktree: 'D:/fixture/wt/a' } },
    { id: 'T-3', title: '无关联', status: 'done', assignment: null },
    { id: 'T-4', title: '别的树', status: 'done', assignment: { worktree: 'D:/fixture/wt/zzz' } },
  ];
  const spy = spyExec();
  useDeps(t, { exec: spy.run, now: () => 1000 });

  const trees = [tree('D:/fixture/wt/a'), tree('D:/fixture/wt/b'), tree('D:/fixture/wt/zzz')];
  const actual = await describeWorktrees(location(trees), tickets, { enrich: false });
  const expected = await legacyDescribeWorktrees(location([tree('D:/fixture/wt/a'), tree('D:/fixture/wt/b'), tree('D:/fixture/wt/zzz')]), tickets, spyExec().run);

  assert.deepEqual(actual.map((item) => item.task), expected.map((item) => item.task));
  // 大小写 + 反斜杠都能匹配；同路径多工单时保留第一个（与 find 一致）。
  assert.deepEqual(actual[0].task, { id: 'T-1', title: '首个', status: 'working' });
  assert.equal(actual[1].task, null);
  assert.deepEqual(actual[2].task, { id: 'T-4', title: '别的树', status: 'done' });
});

test('输出契约不变：全量 enrich 与「拿不到」态都和改动前逐字段一致', async (t) => {
  const paths = ['D:/fixture/wt/a', 'D:/fixture/wt/b', 'D:/fixture/wt/c'];
  const plan = {
    'D:/fixture/wt/a': { head: 'aaa1111', status: 'x\0y\0' },
    'D:/fixture/wt/b': { head: 'bbb2222', status: '' },
    'D:/fixture/wt/c': 'fail',
  };
  const tickets = [{ id: 'T-9', title: '挂载', status: 'working', assignment: { worktree: 'D:/fixture/wt/b' } }];
  const makeTrees = () => paths.map((p) => tree(p, { branch: 'task/' + path.basename(p), locked: p.endsWith('b') }));
  const makeTickets = () => tickets.map((ticket) => ({ ...ticket, assignment: { ...ticket.assignment } }));

  useDeps(t, { exec: spyExec(plan).run, now: () => 1000 });
  const actual = await describeWorktrees(location(makeTrees()), makeTickets(), {});
  const expected = await legacyDescribeWorktrees(location(makeTrees()), makeTickets(), spyExec(plan).run);
  assert.deepEqual(actual, expected);

  // wanted 之外的树 == 改动前「git 拿不到」时的取值，逐字段比对。
  useDeps(t, { exec: spyExec(plan).run, now: () => 1000 });
  const filtered = await describeWorktrees(location(makeTrees()), makeTickets(), { wanted: new Set([wantedKey('D:/fixture/wt/a')]) });
  const alwaysFails = async () => { throw new Error('git 不可用'); };
  const allFailed = await legacyDescribeWorktrees(location(makeTrees()), makeTickets(), alwaysFails);
  for (const p of ['D:/fixture/wt/b', 'D:/fixture/wt/c']) {
    const got = filtered.find((item) => item.path === p);
    const want = allFailed.find((item) => item.path === p);
    assert.deepEqual(got, want, p + ' 应与「拿不到」态一致');
    assert.deepEqual([got.head, got.dirty, got.dirtyUnknown], ['', 0, true]);
  }
  // 字段集合不变。
  assert.deepEqual(Object.keys(filtered[0]).sort(), ['branch', 'current', 'detached', 'dirty', 'dirtyUnknown', 'head', 'locked', 'path', 'task']);
});

test('per-tree git 并发不超过上限', async (t) => {
  const paths = Array.from({ length: 20 }, (_, i) => 'D:/fixture/wt/tree-' + i);
  let active = 0;
  let maxActive = 0;
  const run = async () => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
    return { stdout: 'aaa1111' };
  };
  useDeps(t, { exec: run, now: () => 1000 });

  const wanted = new Set(paths.map(wantedKey));
  await describeWorktrees(location(paths.map((p) => tree(p))), [], { wanted });

  assert.equal(maxActive, TREE_GIT_CONCURRENCY, '并发打满到上限但不超过');
  assert.ok(maxActive <= TREE_GIT_CONCURRENCY);
});

test('wanted 集合覆盖主树、当前树、票据与在途任务引用的工作树', () => {
  const root = 'D:/fixture/repo';
  const trees = [
    tree('D:/fixture/repo', { branch: 'main' }),
    tree('D:/fixture/wt/current', { branch: 'task/T-1', current: true }),
    tree('D:/fixture/wt/ticket', { branch: 'task/T-2' }),
    tree('D:/fixture/wt/inflight', { branch: 'task/T-3' }),
    tree('D:/fixture/wt/orphan', { branch: 'wip' }),
  ];
  const tickets = [
    { id: 'T-2', assignment: { worktree: 'D:/fixture/wt/ticket' } },
    { id: 'T-4', worktree: 'archive/worktrees/T-4' },
    { id: 'T-5', dispatch: { worktree: 'D:/fixture/wt/dispatched' } },
    { id: 'T-6', assignment: null },
  ];
  const rows = [{ id: 'T-3', worktree: '', branch: 'task/T-3' }];

  const wanted = wantedWorktreeKeys({ root, worktrees: trees }, tickets, rows);

  for (const p of ['D:/fixture/repo', 'D:/fixture/wt/current', 'D:/fixture/wt/ticket', 'D:/fixture/wt/inflight', 'D:/fixture/wt/dispatched']) {
    assert.ok(wanted.has(wantedKey(p)), p + ' 应在 wanted 里');
  }
  // 票据里的相对写法按 location.root 解析。
  assert.ok(wanted.has(wantedKey(path.join(root, 'archive/worktrees/T-4'))));
  assert.ok(!wanted.has(wantedKey('D:/fixture/wt/orphan')), '没人引用的树不进 wanted');
  assert.ok(!wanted.has(''));
  assert.ok(TREE_FACT_MAX > 0 && TREE_FACT_TTL_MS === 5 * 60 * 1000);
});

/* ---------- T-117：驾驶舱外部 Claude 会话按项目过滤 ---------- */

const { buildRadar } = require('../src/main/team-radar');

const RADAR_NOW = Date.parse('2026-01-01T08:00:00.000Z');
const PROJECT_ROOT = path.resolve('fixture-radar', 'ai-pet');
const PROJECT_WORKTREE = path.join(PROJECT_ROOT, 'archive', 'worktrees', 'T-117');
const OTHER_PROJECT = path.resolve('fixture-radar', 'embodied-ai');

function radarSession(sessionId, extra = {}) {
  return {
    id: `claude:${sessionId}`,
    host: 'claude', hostLabel: 'Claude Code', character: 'claude',
    sessionId,
    title: `会话 ${sessionId}`,
    lastActivityAt: new Date(RADAR_NOW - 60000).toISOString(),
    ...extra,
  };
}

function externalIds(radar) {
  return radar.external.map((item) => item.sessionId).sort();
}

test('T-117 外部会话只保留本项目与子目录（worktree）的，其它项目剔除', () => {
  const radar = buildRadar({
    projectRoot: PROJECT_ROOT,
    externalSessions: [
      radarSession('same', { project: PROJECT_ROOT }),
      radarSession('child', { project: PROJECT_WORKTREE }),
      radarSession('other', { project: OTHER_PROJECT }),
    ],
    now: RADAR_NOW,
  });
  assert.deepEqual(externalIds(radar), ['child', 'same']);
});

test('T-117 其它项目即使 ticketMatch=worktree 也剔除：ticketMatch 是那个项目自己的工单关联', () => {
  const radar = buildRadar({
    projectRoot: PROJECT_ROOT,
    externalSessions: [
      radarSession('other-linked', { project: OTHER_PROJECT, ticketMatch: 'worktree' }),
    ],
    now: RADAR_NOW,
  });
  assert.deepEqual(externalIds(radar), []);
});

test('T-117 其它项目自带 projectTickets/ticketMatch 的会话同样剔除', () => {
  const radar = buildRadar({
    projectRoot: PROJECT_ROOT,
    externalSessions: [
      radarSession('other-tickets', {
        project: OTHER_PROJECT,
        projectTickets: [
          { id: 'T-901', title: '别的项目的票', status: 'assigned', source: 'pm', scope: 'project' },
          { id: 'T-902', title: '别的项目的工作树票', status: 'assigned', source: 'pm', scope: 'worktree' },
        ],
      }),
    ],
    now: RADAR_NOW,
  });
  // externalSessionOf 会从 projectTickets 推导 ticketMatch=worktree，但仍不得因此保留。
  assert.deepEqual(externalIds(radar), []);
});

test('T-117 没有 project 字段的会话保留（老数据/未知来源）', () => {
  const radar = buildRadar({
    projectRoot: PROJECT_ROOT,
    externalSessions: [radarSession('legacy')],
    now: RADAR_NOW,
  });
  assert.deepEqual(externalIds(radar), ['legacy']);
});

test('T-117 同一路径大小写不同视为同项目（Windows 路径口径）', () => {
  const radar = buildRadar({
    projectRoot: PROJECT_ROOT,
    externalSessions: [radarSession('upper', { project: PROJECT_ROOT.toUpperCase() })],
    now: RADAR_NOW,
  });
  assert.deepEqual(externalIds(radar), ['upper']);
});

/* ---------- T-148：工作树回溯主仓 + Qoder / MiniMax Code 项目来源 ---------- */

function useProjectTargetDeps(t, deps) {
  projectTarget.setProjectTargetDeps({ reset: true, ...deps });
  t.after(() => projectTarget.setProjectTargetDeps());
}

function tempProject(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-team-root-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const main = path.join(root, 'ai-pet');
  fs.mkdirSync(path.join(main, '.team'), { recursive: true });
  return { root, main };
}

test('T-148 工作树没有 .team 时按 git --git-common-dir 回到主仓根', (t) => {
  const { root, main } = tempProject(t);
  const worktree = path.join(root, 'ai-pet.wt', 'w-148');
  const codexWorktree = path.join(root, '.codex', 'worktrees', 'abc123');
  fs.mkdirSync(worktree, { recursive: true });
  fs.mkdirSync(codexWorktree, { recursive: true });
  const calls = [];
  useProjectTargetDeps(t, {
    git: (dir, args) => {
      calls.push({ dir, args });
      if (args.includes('--git-common-dir')) return path.join(main, '.git') + '\n';
      throw new Error('不应该跑第二条 git');
    },
  });

  assert.equal(projectTarget.teamRoot(worktree), main, '工作树要解析到主仓根');
  assert.equal(projectTarget.teamRoot(codexWorktree), main, '~/.codex/worktrees/* 同一条路径也要回溯');
  assert.deepEqual(calls, [
    { dir: worktree, args: ['rev-parse', '--git-common-dir'] },
    { dir: codexWorktree, args: ['rev-parse', '--git-common-dir'] },
  ]);

  const now = Date.now();
  const picked = projectTarget.resolveProject([{ kind: 'qoder', project: worktree, at: now - 60e3 }], { now });
  assert.equal(picked.project.project, main, '候选项目根是主仓，不是工作树');
  assert.equal(picked.project.candidate, worktree, '保留工作树原路径，日志能说清来源');
  assert.equal(picked.project.kind, 'qoder');
  assert.equal(picked.project.hasTeam, true);
});

test('T-148 --git-common-dir 拿不到时用 --show-toplevel 兜底', (t) => {
  const { root, main } = tempProject(t);
  const sub = path.join(main, 'src');
  fs.mkdirSync(sub, { recursive: true });
  useProjectTargetDeps(t, {
    git: (dir, args) => {
      if (args.includes('--git-common-dir')) throw new Error('不是 worktree');
      if (args.includes('--show-toplevel')) return main + '\n';
      throw new Error('未知 git 参数');
    },
  });
  assert.equal(projectTarget.teamRoot(sub), main);
  const now = Date.now();
  const picked = projectTarget.resolveProject([{ kind: 'minimax', project: sub, at: now }], { now });
  assert.equal(picked.project.project, main);
  assert.equal(picked.project.kind, 'minimax');
});

test('T-148 git 也找不到主仓时保持 skipped，并在 skippedAll 里带出工具与候选', (t) => {
  const { root } = tempProject(t);
  const plain = path.join(root, 'ai-pet.wt', 'w-plain');
  fs.mkdirSync(plain, { recursive: true });
  useProjectTargetDeps(t, { git: () => { throw new Error('git 不可用'); } });
  const now = Date.now();
  assert.equal(projectTarget.teamRoot(plain), '');

  const picked = projectTarget.resolveProject([
    { kind: 'qoder', project: plain, at: now },
    { kind: 'minimax', project: path.join(root, 'missing'), at: now - 60e3 },
  ], { now });
  assert.equal(picked.project, null);
  assert.equal(picked.skipped.project, plain);
  assert.deepEqual(picked.skippedAll.map((hit) => hit.kind), ['qoder', 'minimax']);
});

test('T-148 工作树→主仓结果按 TTL 缓存，不每个候选都 spawn git', (t) => {
  const { root, main } = tempProject(t);
  const worktree = path.join(root, 'ai-pet.wt', 'w-cache');
  fs.mkdirSync(worktree, { recursive: true });
  let now = 1000;
  let runs = 0;
  useProjectTargetDeps(t, {
    now: () => now,
    git: () => { runs++; return path.join(main, '.git'); },
  });

  assert.equal(projectTarget.teamRoot(worktree), main);
  assert.equal(projectTarget.teamRoot(worktree), main);
  assert.equal(runs, 1, 'TTL 内命中缓存');

  now += projectTarget.ROOT_CACHE_MS;
  assert.equal(projectTarget.teamRoot(worktree), main);
  assert.equal(runs, 2, 'TTL 过期后重跑一次 git');

  projectTarget.clearProjectTargetCache();
  assert.equal(projectTarget.teamRoot(worktree), main);
  assert.equal(runs, 3, '清缓存后强制重读');
});

test('T-148 Qoder 会话解析出工作区、真人输入时间与标题', (t) => {
  const { root } = tempProject(t);
  const workspace = path.join(root, 'ai-pet.wt', 'w-qoder');
  fs.mkdirSync(workspace, { recursive: true });
  const projects = path.join(root, 'qoder', 'projects');
  const encoded = path.join(projects, 'encoded');
  fs.mkdirSync(encoded, { recursive: true });
  const at = Date.now() - 30 * 60e3;
  const lines = [
    { type: 'workspace-directories', directories: [workspace] },
    { type: 'user', cwd: workspace, timestamp: new Date(at).toISOString(), message: { role: 'user', content: '继续做值守条' } },
    // Qoder 把工具结果/后台 agent 也写成 type:'user'：不能算真人输入时间。
    { type: 'user', cwd: workspace, timestamp: new Date(at + 5 * 60e3).toISOString(), isSidechain: true, message: { role: 'user', content: '后台代理' } },
    { type: 'assistant', cwd: workspace, timestamp: new Date(at + 6 * 60e3).toISOString(), message: { role: 'assistant', content: '收到' } },
  ];
  fs.writeFileSync(path.join(encoded, 'qoder-session.jsonl'), lines.map((line) => JSON.stringify(line)).join('\n'));

  const list = handoffApi.projectSessions('qoder', [projects], 3);
  assert.equal(list[0].project, workspace);
  assert.equal(list[0].kind, 'qoder');
  assert.equal(list[0].at, at, '排序只认真人输入，不被后台 agent 消息刷新');
  assert.equal(list[0].title, '继续做值守条');
});

test('T-148 MiniMax Code 会话从 sqlite 解析出工作区与最新消息时间', (t) => {
  const { root } = tempProject(t);
  const workspace = path.join(root, 'ai-pet');
  const dbFile = path.join(root, 'minimax', 'runtime-state.sqlite');
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const at = Date.now() - 10 * 60e3;
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(dbFile);
  try {
    db.exec('create table local_runtime_sessions (session_id text primary key, title text, workspace_dir text, project_workspace_dir text, archived integer, visibility text, updated_at_ms integer)');
    db.exec('create table local_runtime_message_rows (id integer primary key autoincrement, session_id text, created_at_ms integer, role text, data_json text)');
    db.prepare('insert into local_runtime_sessions values (?,?,?,?,?,?,?)')
      .run('s-1', 'MiniMax 值守条', workspace, '', 0, 'visible', at - 60e3);
    db.prepare('insert into local_runtime_message_rows (session_id, created_at_ms, role, data_json) values (?,?,?,?)')
      .run('s-1', at, 'user', JSON.stringify({ role: 'user', msg_content: '把值守条认出来' }));
  } finally { db.close(); }

  const list = handoffApi.projectSessions('minimax', [dbFile], 3);
  assert.equal(list[0].project, workspace);
  assert.equal(list[0].kind, 'minimax');
  assert.equal(list[0].at, at);
  assert.equal(list[0].title, 'MiniMax 值守条');
});

/* ---------- T-150：ZCode 空工作区不应挡住项目发现 ---------- */

test('T-150 zcodeDir 包含判定按路径段，不误中前缀相同的兄弟目录', () => {
  const zcodeDir = path.resolve('fixture-zcode', '.zcode');
  const workspace = path.join(zcodeDir, 'workspace', '1796273556037-593b958c');
  assert.equal(projectTarget.isInsideDir(workspace, zcodeDir), true, '默认 workspace/<id> 在 zcodeDir 内');
  assert.equal(projectTarget.isInsideDir(zcodeDir, zcodeDir), true, '目录本身也算在内');
  assert.equal(projectTarget.isInsideDir(path.resolve('fixture-zcode', '.zcode2', 'workspace', 'x'), zcodeDir), false, '.zcode2 不是 .zcode');
  assert.equal(projectTarget.isInsideDir(path.resolve('fixture-zcode', 'other'), zcodeDir), false, '兄弟目录不在内');
  assert.equal(projectTarget.isInsideDir('', zcodeDir), false);
  assert.equal(projectTarget.isInsideDir(workspace, ''), false);
});

test('T-150 空工作区判定：没有 .team 且没有常见项目文件才算空', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-zcode-empty-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  // ZCode 自己的草稿区：只有 .v2c / .video_agent / out，没有任何项目清单。
  const scratch = path.join(root, '.zcode', 'workspace', '1796273556037');
  for (const dir of ['.v2c', '.video_agent', 'out']) fs.mkdirSync(path.join(scratch, dir), { recursive: true });
  assert.equal(projectTarget.looksLikeEmptyWorkspace(scratch), true, '草稿区按空工作区处理');

  // 真实项目文件（哪怕不是 PM 项目）不能判空。
  const real = path.join(root, 'real-project');
  fs.mkdirSync(real, { recursive: true });
  fs.writeFileSync(path.join(real, 'package.json'), '{}');
  assert.equal(projectTarget.looksLikeEmptyWorkspace(real), false, '有 package.json 就不是空工作区');

  // 已有 .team 的 PM 项目更不能判空。
  const project = path.join(root, 'pm-project');
  fs.mkdirSync(path.join(project, '.team'), { recursive: true });
  assert.equal(projectTarget.looksLikeEmptyWorkspace(project), false, '有 .team 就不是空工作区');

  // 完全空目录没有 ZCode 草稿痕迹，保留旧的 skipped 语义（不拿别的项目顶替）。
  const blank = path.join(root, 'blank');
  fs.mkdirSync(blank, { recursive: true });
  assert.equal(projectTarget.looksLikeEmptyWorkspace(blank), false, '完全空目录无法确认是 ZCode 草稿区');

  // 目录不存在/不是目录：无法证明是空工作区，保留旧语义。
  assert.equal(projectTarget.looksLikeEmptyWorkspace(path.join(root, 'missing')), false);
  assert.equal(projectTarget.looksLikeEmptyWorkspace(''), false);
});
