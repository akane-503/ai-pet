'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { trayPulse, writeAck, readAckLedger, buildCockpit } = require('../src/main/cockpit');
const { buildModuleTree } = require('../src/main/module-tree');
const { readModuleProgress, buildTeamboard } = require('../src/main/module-status');
const { projectTickets } = require('../src/main/project-status');
const { buildRadar, diffRadar, readAcks, readWorktrees, cherryVerdict } = require('../src/main/team-radar');

test('module tree is the project goal, then modules, with one gap line', () => {
  const long = '缺口'.repeat(90);
  const tree = buildModuleTree({
    charter: { goal: '做出桌宠' },
    modules: [
      { id: 'a', title: '气泡', status: 'pending', deliverable: 'src/renderer/pet.html', gap: long, log: 'do not copy' },
      { id: 'b', title: '安装', status: 'review', parentGoal: '做出桌宠', deliverable: 'E:/06_Software/ai-pet' },
      { id: 'c', title: '图', status: 'gap', parentGoal: '看清进度', gap: '还在画日志\n第二行' },
    ],
    org: [{ summary: 'worker wrote a long report' }],
  });
  assert.equal(tree.root.title, '做出桌宠');
  assert.equal(tree.root.children.filter((item) => item.kind === 'module').length, 2);
  assert.equal(tree.root.children[0].label, '未开始');
  assert.equal(tree.root.children[0].gap.length, 160);
  assert.equal(tree.root.children.at(-1).title, '看清进度');
  assert.equal(tree.root.children.at(-1).children[0].gap, '还在画日志 第二行');
  const text = JSON.stringify(tree);
  assert.ok(!text.includes('do not copy'));
  assert.ok(!text.includes('long report'));
});

test('module tree reads team status words as pending, doing, review, gap, and done', () => {
  const tree = buildModuleTree({
    charter: { goal: '看见模块' },
    modules: [
      { id: 'q', title: '排队', status: 'queued', deliverable: 'docs/a.md' },
      { id: 'w', title: '在做', status: 'in-progress', deliverable: 'src/w.js' },
      { id: 'g', title: '缺口', status: 'in-progress', deliverable: 'src/g.js', gap: '差一行' },
      { id: 'r', title: '待看', status: 'for-review', deliverable: 'src/r.js' },
      { id: 'd', title: '好了', status: 'done', deliverable: 'src/d.js' },
      { id: 'x', title: '取消', status: 'canceled', deliverable: 'src/x.js' },
    ],
  });
  assert.equal(tree.root.title, '看见模块');
  assert.deepEqual(tree.root.children.map((item) => item.status), ['pending', 'doing', 'gap', 'review', 'done']);
  assert.deepEqual(tree.root.children.map((item) => item.label), ['未开始', '进行中', '有缺口', '待验收', '完成']);
  assert.equal(tree.root.children[2].gap, '差一行');
  assert.equal(tree.root.children[2].deliverable, 'src/g.js');
  assert.equal(JSON.stringify(tree).includes('取消'), false);
});

test('module progress keeps modules and drops worker reports', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-modtree-'));
  const root = path.join(folder, 'pet');
  fs.mkdirSync(path.join(root, '.team'), { recursive: true });
  const view = await readModuleProgress(root, {
    run: async (cwd) => ({
      schemaVersion: 1,
      repo: { name: 'pet', root: cwd },
      charter: { goal: '看见进度' },
      modules: [{ id: 'handoff', title: '转接', status: 'doing', deliverable: 'src/main/handoff.js', gap: '缺验收' }],
      workers: [{
        ticketId: 'T-001', title: '转接', stage: 'in-progress', host: 'codex', character: 'codex',
        hostHistory: ['codex'], conclusion: '正在补验收', gap: '',
        run: { running: true, idleSec: 10, changedFiles: 1, log: 'C:/logs/t.log', cwd: 'C:/wt' },
      }],
      hosts: [{ host: 'codex', label: 'Codex', character: 'codex', state: 'ok', headroom: 0.6, note: '余额 10 USD', free: false, model: 'gpt-5-codex' }],
      org: [{ id: 'worker-1', summary: 'Implement the whole panel and paste the log' }],
      personQueue: [{ summary: 'Confirm a plan in a long note' }],
    }),
  });
  assert.equal(view.goal, '看见进度');
  assert.equal(view.modules[0].label, '进行中');
  assert.equal(view.moduleTree.children[0].deliverable, 'src/main/handoff.js');
  assert.equal(view.teamboard.workers[0].title, '转接');
  assert.equal(view.teamboard.workers[0].heartbeat.tone, 'active');
  assert.equal(view.teamboard.hosts[0].stateLabel, '额度充足');
  assert.ok(!JSON.stringify(view.teamboard).includes('T-001'));
  const text = JSON.stringify(view);
  assert.ok(!text.includes('worker-1'));
  assert.ok(!text.includes('Implement'));
  assert.ok(!text.includes('Confirm'));
  fs.rmSync(folder, { recursive: true, force: true });
  await assert.rejects(readModuleProgress('relative', { run() { return {}; } }), /完整目录路径/);
});

test('project tickets join the worker lease and the module worktree', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-owners-'));
  const soon = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const past = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  fs.mkdirSync(path.join(folder, '.team'), { recursive: true });
  fs.writeFileSync(path.join(folder, '.team', 'tickets.json'), JSON.stringify({
    tickets: [
      { id: 'T-001', assignment: { workerId: 'w-a', sessionLabel: '甲会话' } },
      { id: 'T-002', assignment: { workerId: 'w-b' } },
      { id: 'T-003', assignment: { workerId: 'w-c' } },
    ],
  }));
  const worktrees = [
    { path: path.join(folder, 'wt-a'), branch: 'team/a' },
    { path: path.join(folder, 'wt-b'), branch: 'team/b' },
  ];
  const status = {
    modules: [{ ticketId: 'T-001', branch: 'team/a' }, { ticketId: 'T-002', branch: 'team/b' }],
    leases: [
      // 控制面按 `<workerId>:<ticketId>` 记租约；只写 workerId 的旧格式也要认。
      { ownerId: 'w-a:T-001', expiresAt: soon, paths: ['src/a.js'] },
      { ownerId: 'w-b', expiresAt: past, paths: ['src/b.js'] },
      // 同一 worker 另一张工单的租约不能挂到 T-003 上。
      { ownerId: 'w-c:T-999', expiresAt: soon, paths: ['src/c.js'] },
    ],
  };
  const view = await projectTickets(folder, [
    { id: 'T-001', title: '甲工单', status: 'working' },
    { id: 'T-002', title: '乙工单', status: 'working' },
    { id: 'T-003', title: '丙工单', status: 'working' },
  ], status, worktrees);

  const first = view.find((ticket) => ticket.id === 'T-001');
  assert.equal(first.nodeId, 'w-a');
  assert.equal(first.assignment.workerId, 'w-a');
  assert.equal(first.assignment.sessionLabel, '甲会话');
  assert.equal(first.assignment.worktree, worktrees[0].path, '模块分支对应的工作树要挂到工单上');
  assert.equal(first.assignment.worktreeRegistered, true);
  assert.equal(first.lease.active, true, 'T-090 复核：<workerId>:<ticketId> 租约必须能显示');
  assert.equal(first.lease.expiresAt, soon);

  const second = view.find((ticket) => ticket.id === 'T-002');
  assert.equal(second.lease.active, false, '旧式 workerId 租约也要读，过期就是过期');
  assert.equal(second.assignment.worktree, worktrees[1].path);

  const third = view.find((ticket) => ticket.id === 'T-003');
  assert.equal(third.lease, null, '别把同一 worker 其它工单的租约算过来');
  fs.rmSync(folder, { recursive: true, force: true });
});

test('teamboard turns workers and hosts into human progress', () => {
  const board = buildTeamboard({
    charter: { goal: '做出桌宠' },
    modules: [
      { id: 'a', title: '气泡', status: 'done' },
      { id: 'b', title: '安装', status: 'in-progress' },
      { id: 'c', title: '看板', status: 'queued' },
    ],
    workers: [
      {
        ticketId: 'T-016', title: '协作进度看板', stage: 'in-progress', host: 'zcode', character: 'zcode',
        hostHistory: ['codex', 'zcode'], rerouted: true, reason: '选 Zcode（智谱 GLM）',
        conclusion: '正在把模块树改成协作看板', gap: '',
        run: {
          running: true, idleSec: 900, stale: true, changedFiles: 3, lastLine: '改到看板卡片',
          tokensUsed: 120000, log: 'C:/logs/t16.log', cwd: 'C:/wt/t16',
        },
      },
      {
        ticketId: 'T-015', title: '旧任务', stage: 'done', host: 'codex', character: 'codex',
        hostHistory: ['codex'], conclusion: '已完成', gap: '',
        run: { running: false, idleSec: 9999, changedFiles: 0, lastLine: '', tokensUsed: 50000, log: 'C:/logs/t15.log', cwd: 'C:/wt/t15' },
      },
    ],
    hosts: [
      { host: 'zcode', label: 'Zcode（智谱 GLM）', character: 'zcode', state: 'ok', headroom: 0.8, note: '免费体验套餐', free: true, model: 'glm-5' },
      { host: 'codex', label: 'Codex', character: 'codex', state: 'exhausted', headroom: 0, note: '5小时已用 99%', free: false, model: 'gpt-5-codex' },
    ],
  }, {
    hostConfig: {
      hosts: {
        zcode: { model: { id: 'glm-5', outPrice: 0, currency: 'CNY' } },
        codex: { model: { id: 'gpt-5-codex', outPrice: 10, currency: 'USD' } },
      },
      fx: { CNY: 1, USD: 7.2 },
    },
  });
  assert.equal(board.goal, '做出桌宠');
  assert.deepEqual(board.progress, {
    done: 1, total: 3, remaining: 2, activeWorkers: 1, estimatedMinutes: 30, percent: 33,
  });
  assert.equal(board.workers.length, 1);
  assert.equal(board.workers[0].title, '协作进度看板');
  assert.equal(board.workers[0].stageLabel, '进行中');
  assert.equal(board.workers[0].heartbeat.tone, 'stuck');
  assert.match(board.workers[0].heartbeat.text, /可能卡住/);
  assert.equal(board.workers[0].progress, '正在把模块树改成协作看板');
  assert.equal(board.workers[0].hostLabel, 'Zcode（智谱 GLM）');
  assert.deepEqual(board.workers[0].history.map((item) => item.character), ['codex', 'zcode']);
  assert.equal(board.hosts[0].stateLabel, '额度充足');
  assert.equal(board.hosts[0].costCny, 0);
  assert.equal(board.hosts[1].stateLabel, '额度用尽');
  assert.equal(board.hosts[1].costCny, 3.6);
  // 只检查展示给用户的文字；log / cwd 是点击打开用的路径，不显示
  const text = JSON.stringify(board, (key, value) => (key === 'log' || key === 'cwd' ? undefined : value));
  assert.ok(!text.includes('T-016'));
  assert.ok(!text.includes('t16.log'));
});

test('teamboard never borrows a host role for Cursor when the model is unknown', () => {
  const status = {
    charter: { goal: 'Cursor 会话按实际模型显示角色' },
    modules: [],
    workers: [{
      ticketId: 'T-044', title: 'Cursor 会话', stage: 'in-progress', host: 'cursor', character: 'grok',
      hostHistory: ['cursor'], conclusion: '正在核对模型', gap: '',
      run: { running: true, idleSec: 5, changedFiles: 1, lastLine: '核对模型' },
    }],
    hosts: [{
      host: 'cursor', label: 'Cursor', character: 'grok', model: 'cursor-auto', provider: 'cursor',
      state: 'exhausted', headroom: 0, note: '共享周额度已用 100%', free: false,
    }],
  };
  const unknown = buildTeamboard(status);
  assert.equal(unknown.workers[0].character, '', '模型未知时工作票不借用 Grok 角色');
  assert.deepEqual(unknown.workers[0].history.map((item) => item.character), ['']);
  assert.equal(unknown.hosts[0].character, '');
  assert.equal(unknown.hosts[0].model, '未知');
  assert.equal(unknown.hosts[0].stateLabel, '额度用尽', '模型未知不影响 Cursor 订阅额度');
  const claudeInfo = { ok: true, auto: false, model: 'claude-opus-4-7', label: 'Claude Opus 4.7', character: 'claude' };
  const known = buildTeamboard(status, { cursorInfo: claudeInfo });
  assert.equal(known.workers[0].character, 'claude', 'Cursor 用 Claude 时看板显示 Claude');
  assert.deepEqual(known.workers[0].history.map((item) => item.character), ['claude']);
  assert.equal(known.hosts[0].character, 'claude');
  assert.equal(known.hosts[0].model, 'claude-opus-4-7');
});

test('teamboard truncates long copy and handles empty data', () => {
  const long = '进度'.repeat(100);
  const board = buildTeamboard({
    charter: { goal: '长文案' },
    modules: [],
    workers: [{
      title: '任务'.repeat(60), stage: 'working', host: 'codex', conclusion: long, gap: long,
      run: { running: true, idleSec: 5, changedFiles: 2, lastLine: long },
    }],
    hosts: [],
  });
  assert.equal(board.workers[0].progress.length, 120);
  assert.ok(board.workers[0].progress.endsWith('…'));
  assert.equal(board.workers[0].title.length, 80);
  assert.equal(board.workers[0].gap.length, 120);
  assert.equal(board.workers[0].heartbeat.tone, 'active');
  const empty = buildTeamboard({});
  assert.deepEqual(empty.workers, []);
  assert.deepEqual(empty.hosts, []);
  assert.equal(empty.progress.total, 0);
  assert.equal(empty.progress.estimatedMinutes, null);
});

/* ---------- 团队驾驶舱数据层（m-team-radar） ---------- */

const RADAR_NOW = Date.parse('2026-12-01T12:00:00.000Z');

function radarLanes(radar) {
  const out = {};
  for (const lane of radar.lanes) out[lane.key] = lane;
  return out;
}

function legacyNeedsHuman(index, extra = {}) {
  const id = 'T-' + String(index).padStart(3, '0');
  return [id, {
    id,
    title: '旧任务 ' + index,
    module: 'm-ui',
    status: '待验收',
    needsHuman: true,
    dispatch: { branch: 'task/' + id, worktree: 'D:/ai-pet.wt/' + id },
    evidence: [{
      at: '2026-11-30T10:00:00.000Z', head: 'head' + index, command: 'npm test', exit: 0, needsHuman: true,
    }],
    ...extra,
  }];
}

test('radar puts the 21 legacy needsHuman items in confirm with landing badges', () => {
  const tasks = {};
  const branches = {};
  for (let index = 1; index <= 21; index += 1) {
    const [id, task] = legacyNeedsHuman(index);
    tasks[id] = task;
    branches['task/' + id] = { landed: index <= 13 ? 'ancestor' : false, changedFiles: 2 };
  }
  const radar = buildRadar({
    projectRoot: 'D:/ai-pet',
    legacyBoard: { tasks },
    gitFacts: { main: 'abc1234', branches, merged: [] },
    now: RADAR_NOW,
  });
  const lanes = radarLanes(radar);
  assert.equal(radar.counts.confirm, 21);
  assert.equal(lanes.confirm.items.length, 21);
  assert.ok(lanes.confirm.items.every((item) => item.lane === 'confirm' && item.source === 'legacy'));
  assert.equal(lanes.confirm.items.filter((item) => item.badges.includes('已合入 main')).length, 13);
  assert.equal(lanes.confirm.items.filter((item) => item.badges.includes('未合入')).length, 8);
  // 等你确认只放需要人看屏幕的项，不和待管理员验收混在一起。
  assert.equal(radar.counts.review, 0);
  assert.equal(radar.counts.landed, 0);
});

test('radar never shows a finished PM ticket as review or working', () => {
  const radar = buildRadar({
    projectRoot: 'D:/ai-pet',
    status: {
      schemaVersion: 1,
      repo: { name: 'ai-pet', root: 'D:/ai-pet' },
      charter: { goal: '做出桌宠' },
      modules: [],
      workers: [],
      hosts: [],
    },
    tickets: [
      { id: 'T-003', title: '项目进度面板与模块树', status: 'done', reports: [{ conclusion: '做完了', at: '2026-11-22T00:00:00.000Z' }] },
      { id: 'T-017', title: '团队驾驶舱·数据层', status: 'working', reports: [] },
    ],
    gitFacts: { main: 'abc1234', branches: {}, merged: [] },
    now: RADAR_NOW,
  });
  const lanes = radarLanes(radar);
  assert.ok(!lanes.review.items.some((item) => item.id === 'T-003'));
  assert.ok(!lanes.working.items.some((item) => item.id === 'T-003'));
  assert.ok(lanes.landed.items.some((item) => item.id === 'T-003'));
  assert.ok(lanes.working.items.some((item) => item.id === 'T-017'));
  const done = lanes.landed.items.find((item) => item.id === 'T-003');
  assert.equal(done.source, 'pm');
  assert.equal(done.stageLabel, '完成');
});

test('radar shows Claude Code sessions as external work without inventing ticket lanes', () => {
  const radar = buildRadar({
    projectRoot: 'D:/ai-pet',
    externalSessions: [{
      id: 'claude:session-1', host: 'claude', hostLabel: 'Claude Code', character: 'claude',
      project: 'E:/07_Study/School/具身智能', projectName: '具身智能',
      title: 'Claude Code 建会话方式疑问', sessionId: 'session-1',
      lastActivityAt: new Date(RADAR_NOW - 2 * 60000).toISOString(),
      active: true, hasTeam: true,
      projectTickets: [
        { id: 'T-061', title: '运动预检', status: 'assigned', source: 'pm', scope: 'project' },
        { id: 'T-068', title: '全量核对', status: 'assigned', source: 'pm', scope: 'project' },
      ],
    }],
    now: RADAR_NOW,
  });
  assert.equal(radar.external.length, 1);
  const item = radar.external[0];
  assert.equal(item.host, 'claude');
  assert.equal(item.hostLabel, 'Claude Code');
  assert.equal(item.projectName, '具身智能');
  assert.equal(item.lastActivityAt, new Date(RADAR_NOW - 2 * 60000).toISOString());
  assert.equal(item.tickets.length, 2);
  assert.equal(item.tickets[0].status, 'assigned', '只透传真实工单状态');
  assert.equal(item.lane, undefined);
  assert.equal(item.status, undefined);
  // 外部会话不能进入六泳道计数，否则会把「Claude 在某项目里打字」伪装成 PM 票。
  assert.deepEqual(radar.counts, { confirm: 0, review: 0, working: 0, queued: 0, landed: 0, blocked: 0 });
  assert.ok(radar.lanes.every((lane) => lane.items.length === 0));
  const cockpit = buildCockpit(radar, { now: RADAR_NOW });
  assert.equal(cockpit.external.length, 1);
  assert.equal(cockpit.external[0].lastActivityLabel, '2 分钟前');
  assert.equal(cockpit.external[0].tickets[0].status, 'assigned');
  assert.equal(cockpit.summary.headline, '现在 1 个 Agent 在干 · 0 项等你确认');
  assert.equal(cockpit.empty, false);
});

test('radar treats a cherry-picked branch as landed content', () => {
  // 用「待验收」而不是「进行中」：已明确在做的票按泳道优先级留在进行中，
  // 见下面「will not land a branch whose head is still main」那条测试。
  const radar = buildRadar({
    projectRoot: 'D:/ai-pet',
    legacyBoard: {
      tasks: {
        'T-040': {
          id: 'T-040', title: '重做进 main', status: '待验收',
          dispatch: { branch: 'task/T-040' }, evidence: [],
        },
      },
    },
    gitFacts: { main: 'abc1234', branches: { 'task/T-040': { landed: 'content', changedFiles: 1 } }, merged: [] },
    now: RADAR_NOW,
  });
  const lanes = radarLanes(radar);
  assert.equal(lanes.landed.items.length, 1);
  assert.equal(lanes.landed.items[0].landed, 'content');
  assert.ok(lanes.landed.items[0].badges.includes('已合入 main'));
});

test('radar reads git cherry output as landed content only with zero pending patches', () => {
  assert.equal(cherryVerdict('- 1111111 一\n- 2222222 二\n'), 'content');
  assert.equal(cherryVerdict('- 1111111 一\n+ 3333333 三\n'), false);
  assert.equal(cherryVerdict('+ 4444444 四\n'), false);
  assert.equal(cherryVerdict(''), false);
});

test('radar lands archived tickets even when they need a human look or carry a blocked reason', () => {
  const radar = buildRadar({
    projectRoot: 'D:/ai-pet',
    legacyBoard: {
      tasks: {
        'T-022': { id: 'T-022', title: '关闭但带原因', status: '关闭', needsHuman: true, blockedReason: '由 T-027 继续' },
        'T-023': { id: 'T-023', title: '关闭但等人看', status: '关闭', evidence: [{ needsHuman: true }] },
        'T-024': { id: 'T-024', title: '还在改', status: '进行中' },
      },
    },
    gitFacts: { main: 'abc1234', branches: {}, merged: [] },
    now: RADAR_NOW,
  });
  const lanes = radarLanes(radar);
  assert.deepEqual(lanes.landed.items.map((item) => item.id), ['T-022', 'T-023']);
  assert.equal(radar.counts.confirm, 0);
  assert.equal(radar.counts.blocked, 0);
  // 归档票的历史 blockedReason 不再进「需要留意」。
  assert.deepEqual(radar.attention, []);
});

test('radar will not land a branch whose head is still main', () => {
  const radar = buildRadar({
    projectRoot: 'D:/ai-pet',
    status: {
      schemaVersion: 1, repo: { root: 'D:/ai-pet' }, modules: [], workers: [], hosts: [],
    },
    tickets: [{
      id: 'T-017', title: '团队驾驶舱·数据层', status: 'assigned',
      assignment: { branch: 'team/m-team-radar' },
    }],
    gitFacts: {
      main: 'abc1234',
      branches: { 'team/m-team-radar': { landed: 'ancestor', head: 'abc1234', changedFiles: 0 } },
      merged: [],
    },
    now: RADAR_NOW,
  });
  const lanes = radarLanes(radar);
  const item = lanes.working.items.find((entry) => entry.id === 'T-017');
  assert.ok(item);
  assert.equal(item.landed, false);
  assert.equal(radar.counts.landed, 0);
  assert.equal(radar.live.length, 1);
});

test('radar reserves the confirm lane for acceptance-stage items that need a human', () => {
  const radar = buildRadar({
    projectRoot: 'D:/ai-pet',
    legacyBoard: {
      tasks: {
        'T-031': { id: 'T-031', title: '在改但要人看', status: '进行中', needsHuman: true },
        'T-032': { id: 'T-032', title: '排队等看', status: '待认领', needsHuman: true },
        'T-033': { id: 'T-033', title: '待验收要人看', status: '待验收', needsHuman: true },
        'T-034': { id: 'T-034', title: '待验收不用人看', status: '待验收' },
      },
    },
    gitFacts: { main: 'abc1234', branches: {}, merged: [] },
    now: RADAR_NOW,
  });
  const lanes = radarLanes(radar);
  assert.deepEqual(lanes.confirm.items.map((item) => item.id), ['T-033']);
  assert.deepEqual(lanes.working.items.map((item) => item.id), ['T-031']);
  assert.deepEqual(lanes.queued.items.map((item) => item.id), ['T-032']);
  assert.deepEqual(lanes.review.items.map((item) => item.id), ['T-034']);
});

test('radar only keeps trees of running work active and parks confirm trees by landing state', () => {
  const radar = buildRadar({
    projectRoot: 'D:/ai-pet',
    legacyBoard: {
      tasks: {
        'T-110': { id: 'T-110', title: '在改', status: '进行中', dispatch: { worktree: 'D:/wt/T-110', branch: 'task/T-110' } },
        'T-111': {
          id: 'T-111', title: '待看且已合入', status: '待验收', needsHuman: true,
          dispatch: { worktree: 'D:/wt/T-111', branch: 'task/T-111' },
        },
        'T-112': {
          id: 'T-112', title: '待看还没合', status: '待验收', needsHuman: true,
          dispatch: { worktree: 'D:/wt/T-112', branch: 'task/T-112' },
        },
      },
    },
    worktrees: [
      { path: 'D:/wt/T-110', branch: 'task/T-110', dirty: 4, head: 'aaa1111' },
      { path: 'D:/wt/T-111', branch: 'task/T-111', dirty: 0, head: 'bbb2222' },
      { path: 'D:/wt/T-112', branch: 'task/T-112', dirty: 0, head: 'ccc3333' },
    ],
    gitFacts: {
      main: 'abc1234',
      branches: {
        'task/T-110': { landed: false },
        'task/T-111': { landed: 'ancestor' },
        'task/T-112': { landed: false },
      },
      merged: [],
    },
    now: RADAR_NOW,
  });
  assert.deepEqual(radar.worktrees.active.map((tree) => tree.name), ['T-110']);
  assert.deepEqual(radar.worktrees.landed.map((tree) => tree.name), ['T-111']);
  assert.deepEqual(radar.worktrees.orphan.map((tree) => tree.name), ['T-112']);
  assert.equal(radar.worktrees.summary.cleanable, 1);
});

test('radar takes the PM branch from modules.ticketId and the worktree from launch.cwd', () => {
  const radar = buildRadar({
    projectRoot: 'D:/ai-pet',
    status: {
      schemaVersion: 1,
      repo: { root: 'D:/ai-pet' },
      modules: [{ id: 'm-team-radar', ticketId: 'T-017', workerId: 'w-m-team-radar', branch: 'team/m-team-radar' }],
      workers: [],
      hosts: [],
    },
    tickets: [{
      id: 'T-017', title: '团队驾驶舱·数据层', status: 'working',
      launch: { cwd: 'D:/ai-pet.wt/w-m-team-radar' },
    }],
    worktrees: [{ path: 'D:/ai-pet.wt/w-m-team-radar', branch: 'team/m-team-radar', dirty: 2, head: 'abc9999' }],
    gitFacts: { main: 'abc1111', branches: { 'team/m-team-radar': { landed: false, changedFiles: 4 } }, merged: [] },
    now: RADAR_NOW,
  });
  const lanes = radarLanes(radar);
  const item = lanes.working.items.find((entry) => entry.id === 'T-017');
  assert.ok(item);
  assert.equal(item.branch, 'team/m-team-radar');
  assert.equal(item.worktreeRegistered, true);
  assert.equal(radar.worktrees.active.length, 1);
  assert.equal(radar.worktrees.active[0].name, 'w-m-team-radar');
  assert.equal(radar.live.length, 1);
});

function visualReviewBoard(head) {
  return {
    tasks: {
      'T-050': { id: 'T-050', title: '看好的样子', status: '待验收', needsHuman: true, evidence: [{ head }] },
      'T-051': { id: 'T-051', title: '有问题的样子', status: '待验收', needsHuman: true, evidence: [{ head }] },
    },
  };
}

test('radar scopes persisted acknowledgements to the project and task revision', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-scoped-acks-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const projectRoot = path.join(dir, 'alpha');
  const alternateProject = path.join(dir, 'beta');
  const alias = path.join(dir, 'alpha-link');
  fs.mkdirSync(projectRoot);
  fs.mkdirSync(alternateProject);
  fs.symlinkSync(projectRoot, alias, 'junction');
  const head = 'abc1234';
  const legacyBoard = visualReviewBoard(head);
  const legacyRecord = { decision: 'ok', head, note: '原始记录', by: 'sponsor' };
  fs.writeFileSync(path.join(dir, 'team-acks.json'), JSON.stringify({ version: 1, acks: { 'T-050': legacyRecord } }));
  const before = buildRadar({ projectRoot, legacyBoard, userDataDir: dir });
  assert.equal(before.counts.confirm, 2, '旧记录没有项目身份，无从安全归属');

  await Promise.all([
    writeAck(dir, { projectRoot: alias, id: 'T-050', decision: 'ok', head }),
    writeAck(dir, { projectRoot, id: 'T-051', decision: 'issue', note: '气泡挡住按钮', head }),
  ]);
  const lanes = radarLanes(buildRadar({
    projectRoot, legacyBoard, userDataDir: dir, gitFacts: { main: 'deadbea', branches: {}, merged: [] },
  }));
  assert.equal(lanes.confirm.items.length, 0);
  assert.ok(lanes.landed.items.some((item) => item.id === 'T-050'));
  const issue = lanes.blocked.items.find((item) => item.id === 'T-051');
  assert.equal(issue.ack.note, '气泡挡住按钮');
  assert.ok(issue.badges.includes('你说有问题'));

  const restarted = execFileSync(process.execPath, ['-e',
    'const { buildRadar } = require(process.argv[1]); console.log(JSON.stringify(buildRadar(JSON.parse(process.argv[2])).counts));',
    require.resolve('../src/main/team-radar'), JSON.stringify({ projectRoot: alias, legacyBoard, userDataDir: dir }),
  ], { encoding: 'utf8', windowsHide: true });
  assert.deepEqual(JSON.parse(restarted), { confirm: 0, review: 0, working: 0, queued: 0, landed: 1, blocked: 1 });

  const changed = buildRadar({ projectRoot, legacyBoard: visualReviewBoard('abc1235'), userDataDir: dir });
  assert.equal(changed.counts.confirm, 2);
  const unrelated = buildRadar({ projectRoot: alternateProject, legacyBoard, userDataDir: dir });
  assert.equal(unrelated.counts.confirm, 2);
  assert.deepEqual(readAckLedger(dir).acks['T-050'], legacyRecord);
});

test('legacy acknowledgement with explicit matching project and task revision still applies', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-legacy-acks-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const head = 'abc1234';
  fs.writeFileSync(path.join(dir, 'team-acks.json'), JSON.stringify({
    version: 1,
    acks: { 'T-050': { projectRoot: dir, decision: 'ok', head }, 'T-051': { projectRoot: dir, decision: 'ok' } },
  }));
  const radar = buildRadar({ projectRoot: dir, legacyBoard: visualReviewBoard(head), userDataDir: dir });
  assert.equal(radar.counts.landed, 1);
  assert.equal(radar.counts.confirm, 1);
});

test('tray distinguishes confirmation and blocked counts', () => {
  assert.equal(trayPulse({ counts: { confirm: 0, blocked: 2 } }).tooltip, 'AI 桌宠 · 2 项卡住');
  assert.equal(trayPulse({ counts: { confirm: 2, blocked: 3 } }).label, '2 项等你确认 · 3 项卡住');
});

test('radar ranks a blocked ticket above confirm', () => {
  const radar = buildRadar({
    projectRoot: 'D:/ai-pet',
    legacyBoard: {
      tasks: {
        'T-060': { id: 'T-060', title: '既等你又卡住', status: '待验收', needsHuman: true, blockedReason: '等待 CR 裁决' },
        'T-061': { id: 'T-061', title: '仲裁中', status: '待仲裁', needsHuman: true },
      },
    },
    gitFacts: { main: 'abc1234', branches: {}, merged: [] },
    now: RADAR_NOW,
  });
  const lanes = radarLanes(radar);
  assert.equal(lanes.confirm.items.length, 0);
  assert.deepEqual(lanes.blocked.items.map((item) => item.id).sort(), ['T-060', 'T-061']);
  assert.equal(radar.counts.blocked, 2);
});

test('radar keeps PM and legacy items apart when only the id collides', () => {
  const radar = buildRadar({
    projectRoot: 'D:/ai-pet',
    status: { schemaVersion: 1, repo: { root: 'D:/ai-pet' }, modules: [], workers: [], hosts: [] },
    tickets: [{ id: 'T-010', title: 'PM 的十号票', status: 'open' }],
    legacyBoard: { tasks: { 'T-010': { id: 'T-010', title: '旧板的十号票', status: '待验收', needsHuman: true } } },
    now: RADAR_NOW,
  });
  const all = radar.lanes.flatMap((lane) => lane.items).filter((item) => item.id === 'T-010');
  assert.equal(all.length, 2);
  assert.deepEqual(all.map((item) => item.source).sort(), ['legacy', 'pm']);
});

test('radar diff emits a lane change once, then dedupes on its key', () => {
  const before = buildRadar({
    projectRoot: 'D:/ai-pet',
    legacyBoard: { tasks: { 'T-070': { id: 'T-070', title: '待验收的活', status: '进行中' } } },
    now: RADAR_NOW,
  });
  const after = buildRadar({
    projectRoot: 'D:/ai-pet',
    legacyBoard: { tasks: { 'T-070': { id: 'T-070', title: '待验收的活', status: '待验收' } } },
    now: RADAR_NOW + 60000,
  });
  const seen = new Set();
  const first = diffRadar(before, after, { seen });
  assert.equal(first.length, 1);
  assert.equal(first[0].type, 'submitted');
  assert.equal(first[0].fromLane, 'working');
  assert.equal(first[0].toLane, 'review');
  assert.match(first[0].dedupeKey, /^T-070:working->review:/);
  assert.deepEqual(diffRadar(before, after, { seen }), []);
});

test('radar diff only fires confirm-needed when the confirm count grows', () => {
  const one = buildRadar({
    projectRoot: 'D:/ai-pet',
    legacyBoard: { tasks: { 'T-080': { id: 'T-080', title: '等看一', status: '待验收', needsHuman: true } } },
    now: RADAR_NOW,
  });
  const two = buildRadar({
    projectRoot: 'D:/ai-pet',
    legacyBoard: {
      tasks: {
        'T-080': { id: 'T-080', title: '等看一', status: '待验收', needsHuman: true },
        'T-081': { id: 'T-081', title: '等看二', status: '待验收', needsHuman: true },
      },
    },
    now: RADAR_NOW + 60000,
  });
  const events = diffRadar(one, two, { seen: new Set() });
  assert.deepEqual(events.map((event) => event.type), ['confirm-needed']);
  assert.equal(events[0].title, '2 项等你确认');
});

test('radar classifies worktrees into active, landed, scratch and orphan', () => {
  const radar = buildRadar({
    projectRoot: 'D:/ai-pet',
    legacyBoard: {
      tasks: {
        'T-101': { id: 'T-101', title: '在改', status: '进行中', dispatch: { worktree: 'D:/wt/T-101', branch: 'task/T-101' } },
        'T-102': {
          id: 'T-102', title: '已集成', status: '已完成',
          dispatch: { worktree: 'D:/wt/T-102', branch: 'task/T-102' }, integration: { mergeSha: 'ffff5555' },
        },
      },
    },
    worktrees: [
      { path: 'D:/wt/T-101', branch: 'task/T-101', dirty: 3, head: 'aaa1111' },
      { path: 'D:/wt/T-102', branch: 'task/T-102', dirty: 0, head: 'bbb2222' },
      { path: 'D:/wt/product-shot', branch: '', dirty: 0, head: 'ccc3333' },
      { path: 'D:/wt/random-tree', branch: '', dirty: 0, head: 'ddd4444' },
    ],
    gitFacts: { main: 'ffff5555', branches: {}, merged: ['ffff5555'] },
    now: RADAR_NOW,
  });
  assert.equal(radar.worktrees.active.length, 1);
  assert.equal(radar.worktrees.active[0].name, 'T-101');
  assert.equal(radar.worktrees.landed.length, 1);
  assert.equal(radar.worktrees.landed[0].name, 'T-102');
  assert.equal(radar.worktrees.scratch[0].name, 'product-shot');
  assert.equal(radar.worktrees.orphan[0].name, 'random-tree');
  assert.deepEqual(radar.worktrees.summary, {
    total: 4, active: 1, landed: 1, scratch: 1, orphan: 1, cleanable: 1,
  });
});

test('radar only enriches worktrees referenced by the board and can skip per-tree git', async (t) => {
  try { execFileSync('git', ['--version'], { stdio: 'ignore', windowsHide: true }); }
  catch { t.skip('Git is unavailable'); return; }
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-radar-wt-'));
  const root = path.join(folder, 'control');
  const one = path.join(folder, 'one');
  const two = path.join(folder, 'two');
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: 'pipe', windowsHide: true });
  git('init', '-q', root);
  git('-C', root, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid',
    'commit', '-q', '--allow-empty', '-m', 'fixture');
  git('-C', root, 'worktree', 'add', '-q', '-b', 'task/one', one);
  git('-C', root, 'worktree', 'add', '-q', '-b', 'task/two', two);
  fs.writeFileSync(path.join(two, 'dirty.txt'), 'x');

  // 只有被引用的 one 补 head/status/log；two 保持未知（-1 / 空）。
  const key = (value) => path.resolve(value).toLowerCase();
  const wanted = await readWorktrees(root, { wanted: new Set([key(one)]) });
  const byPath = new Map(wanted.map((tree) => [key(tree.path), tree]));
  assert.equal(wanted.length, 3, '主仓 + 两个工作树');
  assert.match(byPath.get(key(one)).head, /^[0-9a-f]{7,}$/);
  assert.equal(byPath.get(key(two)).head, '');
  assert.equal(byPath.get(key(two)).dirty, -1);
  assert.equal(byPath.get(key(two)).headAt, '');

  // enrich:false 时一条 per-tree git 都不跑。
  const bare = await readWorktrees(root, { enrich: false });
  assert.equal(bare.length, 3);
  for (const tree of bare) {
    assert.equal(tree.head, '');
    assert.equal(tree.dirty, -1);
    assert.equal(tree.headAt, '');
  }
});

test('radar reads the local ack ledger and ignores unknown decisions', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-acks-'));
  fs.writeFileSync(path.join(folder, 'team-acks.json'), JSON.stringify({
    version: 1,
    acks: {
      'T-090': { decision: 'ok', at: '2026-12-01T10:00:00.000Z', head: 'abc', note: '' },
      'T-091': { decision: 'maybe', at: '2026-12-01T10:00:00.000Z' },
    },
  }));
  const acks = readAcks(folder);
  assert.equal(acks['T-090'].decision, 'ok');
  assert.equal(acks['T-091'], undefined);
  assert.deepEqual(readAcks(path.join(folder, 'missing')), {});
  fs.rmSync(folder, { recursive: true, force: true });
});
