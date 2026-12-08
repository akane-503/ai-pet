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
    done: 1, total: 3, remaining: 2, activeWorkers: 1, awaitingReview: 0, percent: 33,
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
  assert.equal(unknown.hosts[0].model, '');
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
  assert.equal(empty.progress.awaitingReview, 0);
  assert.equal('estimatedMinutes' in empty.progress, false);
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
      project: 'D:/ai-pet', projectName: '具身智能',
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
  assert.equal(trayPulse({ counts: { confirm: 0, blocked: 0 } }).tooltip, 'Spectretta');
  assert.equal(trayPulse({ counts: { confirm: 0, blocked: 2 } }).tooltip, 'Spectretta · 2 项卡住');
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

/* ---------- T-072 模块树轮询：状态保持与头像分档（追加，不改动上面任何断言） ---------- */
const t072vm = require('node:vm');
const T072_RENDERER = path.join(__dirname, '..', 'src', 'renderer');
const t072Read = (file) => fs.readFileSync(path.join(T072_RENDERER, file), 'utf8');
const t072TierSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'shared', 'portrait-tier.js'), 'utf8');
const t072ViewSource = t072Read('module-tree-view.js');
const t072PageSource = t072Read('moduletree.js');

function t072Style() {
  const props = {};
  return {
    props,
    get cssText() { return Object.entries(props).map(([key, value]) => key + ':' + value).join(';'); },
    set cssText(value) {
      for (const key of Object.keys(props)) delete props[key];
      for (const part of String(value || '').split(';')) {
        const at = part.indexOf(':');
        if (at > 0) props[part.slice(0, at).trim()] = part.slice(at + 1).trim();
      }
    },
    setProperty(key, value) { props[key] = String(value); },
  };
}

function t072Sibling(node) {
  const kids = node.parentNode ? node.parentNode.childNodes : [];
  const at = kids.indexOf(node);
  return at >= 0 ? (kids[at + 1] || null) : null;
}

function t072Text(value) {
  return {
    nodeType: 3, nodeValue: String(value), parentNode: null,
    get nextSibling() { return t072Sibling(this); },
  };
}

// 浏览器里 src / hidden / open / tabindex 都是反射属性，这里照同样的方式建模，
// 增量补丁才能靠属性比对判断「未变化就不重设」。
const T072_REFLECT = [['src', 'src'], ['alt', 'alt'], ['decoding', 'decoding'], ['title', 'title'],
  ['type', 'type'], ['tabIndex', 'tabindex'], ['hidden', 'hidden'], ['open', 'open']];

function t072Element(tag) {
  const attrs = {};
  const node = {
    nodeType: 1,
    tagName: String(tag).toUpperCase(),
    className: '',
    value: '',
    childNodes: [],
    parentNode: null,
    listeners: {},
    style: t072Style(),
    srcWrites: 0,
    replaceCount: 0,
    get attributes() { return Object.entries(attrs).map(([name, value]) => ({ name, value })); },
    get firstChild() { return this.childNodes[0] || null; },
    get nextSibling() { return t072Sibling(this); },
    get textContent() { return this.childNodes.map((kid) => (kid.nodeType === 3 ? kid.nodeValue : kid.textContent)).join(''); },
    set textContent(value) {
      for (const kid of this.childNodes) kid.parentNode = null;
      this.childNodes = [];
      this.append(t072Text(value));
    },
    setAttribute(name, value) { attrs[name] = String(value); },
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null; },
    removeAttribute(name) { delete attrs[name]; },
    append(...nodes) { for (const item of nodes) { item.parentNode = this; this.childNodes.push(item); } },
    insertBefore(item, ref) {
      if (item.parentNode) item.parentNode.removeChild(item);
      const at = ref ? this.childNodes.indexOf(ref) : -1;
      item.parentNode = this;
      if (at < 0) this.childNodes.push(item); else this.childNodes.splice(at, 0, item);
      return item;
    },
    removeChild(item) {
      const at = this.childNodes.indexOf(item);
      if (at >= 0) { this.childNodes.splice(at, 1); item.parentNode = null; }
      return item;
    },
    replaceChildren(...nodes) {
      this.replaceCount += 1;
      for (const kid of this.childNodes) kid.parentNode = null;
      this.childNodes = [];
      this.append(...nodes);
    },
    addEventListener(name, handler) { (this.listeners[name] = this.listeners[name] || []).push(handler); },
    classList: {
      contains(name) { return String(node.className).split(/\s+/).includes(name); },
      toggle(name, force) {
        const list = String(node.className).split(/\s+/).filter(Boolean);
        const on = force === undefined ? !list.includes(name) : !!force;
        node.className = (on ? [...new Set([...list, name])] : list.filter((item) => item !== name)).join(' ');
        return on;
      },
    },
  };
  for (const [prop, attr] of T072_REFLECT) {
    Object.defineProperty(node, prop, {
      configurable: true,
      get() {
        const value = attrs[attr];
        if (prop === 'hidden' || prop === 'open') return value !== undefined;
        return value === undefined ? '' : value;
      },
      set(value) {
        if (prop === 'hidden' || prop === 'open') {
          if (value) attrs[attr] = ''; else delete attrs[attr];
          return;
        }
        if (prop === 'src') node.srcWrites += 1;
        attrs[attr] = String(value);
      },
    });
  }
  return node;
}

function t072Walk(node, out = []) {
  for (const kid of node.childNodes || []) {
    out.push(kid);
    if (kid.nodeType === 1) t072Walk(kid, out);
  }
  return out;
}
const t072HasClass = (node, name) => String(node.className).split(/\s+/).includes(name);
const t072Find = (root, pred) => t072Walk(root).find((node) => node.nodeType === 1 && pred(node));
const t072FindAll = (root, pred) => t072Walk(root).filter((node) => node.nodeType === 1 && pred(node));

function t072View(progress) {
  return {
    teamboard: {
      goal: '做出桌宠',
      progress: { done: 1, total: 3, remaining: 2, activeWorkers: 1, awaitingReview: 0, percent: 33 },
      workers: [{
        title: '协作进度看板', working: true, stage: 'in-progress', stageLabel: '进行中', stageClass: 'doing',
        host: 'zcode', hostLabel: 'Zcode', character: 'zcode',
        history: [{ host: 'codex', character: 'codex', label: 'Codex' }, { host: 'zcode', character: 'zcode', label: 'Zcode' }],
        rerouted: true, progress, gap: '',
        heartbeat: { tone: 'active', text: '活跃 · 刚刚有进展' },
        run: { log: 'C:/logs/a.log', cwd: 'C:/wt/a', running: true, idleSec: 5, changedFiles: 2 },
      }],
      hosts: [{
        host: 'zcode', label: 'Zcode', character: 'zcode', state: 'ok', stateLabel: '额度充足',
        percent: 80, note: '免费体验套餐', free: true, model: 'glm-5', costCny: 0,
      }],
    },
    moduleTree: {
      kind: 'goal', title: '做出桌宠', statusLabel: '进行中', completed: 1, total: 3,
      children: [
        { kind: 'module', id: 'm1', title: '气泡', status: 'doing', label: '进行中', deliverable: 'src/a.js', gap: '' },
        { kind: 'module', id: 'm2', title: '安装', status: 'review', label: '待验收', deliverable: 'scripts/pack.js', gap: '差验收' },
      ],
    },
  };
}

function t072Harness(views) {
  const nodes = new Map();
  const document = {
    hidden: false,
    activeElement: null,
    createElement: (tag) => t072Element(tag),
    createTextNode: (value) => t072Text(value),
    querySelector(selector) {
      if (!nodes.has(selector)) nodes.set(selector, t072Element('div'));
      return nodes.get(selector);
    },
  };
  const store = new Map();
  let poll = null;
  let reads = 0;
  const context = {
    document,
    devicePixelRatio: 1,
    localStorage: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => { store.set(key, String(value)); },
    },
    setInterval: (handler) => { poll = handler; return 1; },
    clearInterval: () => {},
    addEventListener: () => {},
    pet: {
      assetsDir: 'D:/app/assets',
      invoke: async (channel) => {
        if (channel === 'project:workspace') return { project: 'D:/proj' };
        if (channel === 'module-tree:read') {
          const view = views[Math.min(reads, views.length - 1)];
          reads += 1;
          return view;
        }
        return null;
      },
    },
  };
  context.window = context;
  t072vm.createContext(context);
  t072vm.runInContext(t072TierSource, context);
  t072vm.runInContext(t072ViewSource, context);
  t072vm.runInContext(t072PageSource, context);
  return {
    context, document, host: document.querySelector('#view'),
    get poll() { return poll; },
    get reads() { return reads; },
  };
}

const t072Tick = async () => { for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

test('T-072 轮询不整树重建：展开的分区、焦点卡片与已解码头像都保住', async () => {
  const harness = t072Harness([t072View('第一版进展'), t072View('第二版进展')]);
  const { host } = harness;
  await t072Tick();
  assert.equal(harness.reads, 1, '开场读取一次');
  assert.equal(host.replaceCount, 1, '首次出图需要建一次树');

  const board = t072Find(host, (node) => t072HasClass(node, 'tb-board'));
  assert.ok(board, '看板已渲染');
  const modules = t072Find(host, (node) => t072HasClass(node, 'tb-modules'));
  const modCard = t072Find(host, (node) => t072HasClass(node, 'mod-card'));
  const card = t072Find(host, (node) => t072HasClass(node, 'tb-card'));
  const bubble = t072Find(host, (node) => t072HasClass(node, 'tb-bubble'));
  assert.ok(modules && modCard && card && bubble, '分区、模块卡、看板卡都在');
  assert.equal(bubble.textContent, '第一版进展');

  // 用户操作：展开「模块明细」和一个模块卡，并把键盘焦点放在看板上。
  modules.open = true;
  modCard.open = true;
  harness.document.activeElement = card;

  const imgs = t072FindAll(host, (node) => node.tagName === 'IMG');
  assert.ok(imgs.length >= 3, '头像 <img> 已生成');
  for (const img of imgs) {
    assert.match(img.getAttribute('src'), /\/assets\/characters\/tiers\/[a-z0-9_-]+@128\.webp$/i, '头像走 128 档');
  }
  const writesBefore = imgs.map((img) => img.srcWrites);

  // 第二次轮询：数据变了（进展文案），但结构没变。
  assert.ok(harness.poll, '轮询定时器已注册');
  harness.poll();
  await t072Tick();
  assert.equal(harness.reads, 2, '轮询确实又读了一次');

  assert.equal(host.replaceCount, 1, '轮询不得整树重建');
  assert.equal(t072Find(host, (node) => t072HasClass(node, 'tb-board')), board, '看板根节点原地保留');
  assert.equal(t072Find(host, (node) => t072HasClass(node, 'tb-modules')), modules, '「模块明细」节点原地保留');
  assert.equal(modules.open, true, '展开的分区在两次轮询之间不会被合上');
  assert.equal(modCard.open, true, '展开的模块卡在两次轮询之间不会被合上');
  assert.equal(t072Find(host, (node) => t072HasClass(node, 'tb-card')), card, '焦点卡片仍是同一节点');
  assert.equal(harness.document.activeElement, card, '键盘焦点没有丢');
  assert.ok(t072Walk(host).includes(card), '焦点卡片仍在树里');
  assert.equal(bubble.textContent, '第二版进展', '变化的字段确实被补丁了');
  assert.equal(card.getAttribute('aria-label'), '打开「协作进度看板」的日志或工作树', '未变的属性保持原样');

  const imgsAfter = t072FindAll(host, (node) => node.tagName === 'IMG');
  assert.deepEqual(imgsAfter, imgs, '未变化的头像 <img> 原地保留');
  assert.deepEqual(imgsAfter.map((img) => img.srcWrites), writesBefore, '未变化的 <img> 不重复赋同一个 src');

  // 结构真的变了（清空项目目录）才允许整块替换。
  harness.document.querySelector('#root').value = '';
  harness.poll();
  await t072Tick();
  assert.equal(host.replaceCount, 2, '空态这种结构变化才重建');
});

test('T-072 头像按显示尺寸走分档，未接分档解析器时回退原图', () => {
  const worker = (character) => ({
    teamboard: {
      goal: 'g', progress: { done: 0, total: 0 },
      workers: [{
        title: 't', working: true, stage: 'in-progress', stageLabel: '进行中', stageClass: 'doing', character,
        hostLabel: 'h', history: [], rerouted: false, progress: 'p', gap: '',
        heartbeat: { tone: 'active', text: 'a' }, run: null,
      }],
      hosts: [],
    },
  });
  const doc = { createElement: (tag) => t072Element(tag), createTextNode: (value) => t072Text(value) };
  const srcOf = (context, view) => {
    const box = context.renderTeamBoard(view, doc);
    const img = t072Find(box, (node) => node.tagName === 'IMG');
    return img ? img.getAttribute('src') : '';
  };

  // 44px 头像在 2x 屏上需要 88px → 仍落 128 档；dsh 特例同样走分档。
  const tiered = { devicePixelRatio: 2, pet: { assetsDir: 'D:/app/assets' } };
  tiered.window = tiered;
  t072vm.createContext(tiered);
  t072vm.runInContext(t072TierSource, tiered);
  t072vm.runInContext(t072ViewSource, tiered);
  assert.match(srcOf(tiered, worker('zcode')), /\/characters\/tiers\/zcode@128\.webp$/, '44px 头像 → 128 档');
  assert.match(srcOf(tiered, worker('dsh')), /\/characters\/tiers\/deepseek-classic@128\.webp$/, 'CHARS 特例同样走分档');

  // 没有 PortraitTier 时原样回退原图，不抛错。
  const bare = { devicePixelRatio: 1, pet: { assetsDir: 'D:/app/assets' } };
  bare.window = bare;
  t072vm.createContext(bare);
  t072vm.runInContext(t072ViewSource, bare);
  assert.equal(srcOf(bare, worker('zcode')), 'file:///D:/app/assets/characters/zcode.png', '没有分档解析器时用原图');
});

/* ---------- T-088 轮询零无用功、按钮降权与卡片语义（追加，不改动上面任何断言） ---------- */
function t088Connected(node, host) {
  let cur = node;
  while (cur) {
    if (cur === host) return true;
    cur = cur.parentNode;
  }
  return false;
}

// 在 T-072 的节点模型上再套一层计数：src 赋值（区分游离 / 已入文档）与文本、取值写入。
function t088Element(tag, counters, hostRef) {
  const node = t072Element(tag);
  // T-072 的节点模型没有 childElementCount（浏览器里数的是元素子节点）。workerCard 靠它
  // 判断要不要挂「打开日志 / 工作树」，缺了它按钮在测试里永远进不了树。只在 T-088 这层补。
  Object.defineProperty(node, 'childElementCount', {
    configurable: true,
    get() { return this.childNodes.filter((kid) => kid.nodeType === 1).length; },
  });
  const desc = Object.getOwnPropertyDescriptor(node, 'src');
  Object.defineProperty(node, 'src', {
    configurable: true,
    get() { return desc.get.call(this); },
    set(value) {
      counters.srcWrites += 1;
      if (t088Connected(node, hostRef())) counters.connectedSrc += 1;
      else counters.detachedSrc += 1;
      desc.set.call(this, value);
    },
  });
  return node;
}

function t088CountText(node, counters) {
  const desc = Object.getOwnPropertyDescriptor(node, 'textContent');
  Object.defineProperty(node, 'textContent', {
    configurable: true,
    get() { return desc.get.call(this); },
    set(value) { counters.sourceTextWrites += 1; desc.set.call(this, value); },
  });
}

function t088CountValue(node, counters) {
  let store = '';
  Object.defineProperty(node, 'value', {
    configurable: true,
    get() { return store; },
    set(value) { counters.rootValueWrites += 1; store = String(value); },
  });
}

function t088Harness(config) {
  const cfg = config || {};
  const counters = { elements: 0, texts: 0, srcWrites: 0, detachedSrc: 0, connectedSrc: 0, renders: 0, sourceTextWrites: 0, rootValueWrites: 0 };
  const nodes = new Map();
  const hostRef = { current: null };
  const document = {
    hidden: false,
    activeElement: null,
    createElement: (tag) => { counters.elements += 1; return t088Element(tag, counters, () => hostRef.current); },
    createTextNode: (value) => { counters.texts += 1; return t072Text(value); },
    querySelector(selector) {
      if (!nodes.has(selector)) {
        const node = t088Element('div', counters, () => hostRef.current);
        if (selector === '#source') t088CountText(node, counters);
        if (selector === '#root') t088CountValue(node, counters);
        if (selector === '#notice') node.hidden = true; // 页面里 <p id="notice" hidden>
        nodes.set(selector, node);
      }
      return nodes.get(selector);
    },
  };
  const store = new Map();
  const listeners = {};
  let poll = null;
  let reads = 0;
  const context = {
    document,
    devicePixelRatio: 1,
    localStorage: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => { store.set(key, String(value)); },
    },
    setInterval: (handler) => { poll = handler; return 1; },
    clearInterval: () => {},
    addEventListener: (name, handler) => { (listeners[name] = listeners[name] || []).push(handler); },
    pet: {
      assetsDir: 'D:/app/assets',
      invoke: async (channel, arg) => {
        if (channel === 'project:workspace') return cfg.workspace === undefined ? { project: 'D:/proj' } : cfg.workspace;
        if (channel === 'pick-directory') return cfg.pick === undefined ? null : cfg.pick;
        if (channel === 'module-tree:read') {
          reads += 1;
          if (typeof cfg.fail === 'function' && cfg.fail(reads, arg)) throw new Error('控制面读不到');
          return typeof cfg.view === 'function' ? cfg.view(reads, arg) : (cfg.view || t072View('稳定进展'));
        }
        return null;
      },
    },
  };
  context.window = context;
  t072vm.createContext(context);
  t072vm.runInContext(t072TierSource, context);
  t072vm.runInContext(t072ViewSource, context);
  const baseRender = context.renderTeamBoard;
  context.renderTeamBoard = function (project, doc, options) {
    counters.renders += 1;
    return baseRender(project, doc, options);
  };
  t072vm.runInContext(t072PageSource, context);
  const host = document.querySelector('#view');
  hostRef.current = host;
  return {
    context, document, host, counters,
    get poll() { return poll; },
    get reads() { return reads; },
    fire(name) { for (const handler of listeners[name] || []) handler(); },
  };
}

const t088Tick = async () => { for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

test('T-088 数据没变时轮询零工作：不调用 renderTeamBoard，也不创建任何节点', async () => {
  const harness = t088Harness({ view: () => t072View('稳定进展') });
  await t088Tick();
  assert.equal(harness.reads, 1, '开场读取一次');
  assert.equal(harness.counters.renders, 1, '首次出图建一次树');
  const before = { ...harness.counters };

  harness.poll();
  await t088Tick();
  assert.equal(harness.reads, 2, '轮询确实又读了一次');
  assert.equal(harness.counters.renders, before.renders, '数据没变不得再调 renderTeamBoard');
  assert.equal(harness.counters.elements, before.elements, '数据没变不得创建任何元素');
  assert.equal(harness.counters.texts, before.texts, '数据没变不得创建任何文本节点');
  assert.equal(harness.host.replaceCount, 1, '不得整板替换');
});

test('T-088 头像零重复加载：同 payload 连续轮询，img.src 赋值次数为 0', async () => {
  const harness = t088Harness({ view: () => t072View('稳定进展') });
  await t088Tick();
  const imgs = t072FindAll(harness.host, (node) => node.tagName === 'IMG');
  assert.ok(imgs.length >= 3, '头像 <img> 已生成');
  assert.equal(harness.counters.detachedSrc, 0, '游离 <img> 上一次 src 都不能赋');
  const before = harness.counters.srcWrites;
  assert.equal(before, imgs.length, '首屏只在节点进文档后各赋一次 src');

  for (let i = 0; i < 4; i += 1) {
    harness.poll();
    await t088Tick();
  }
  assert.equal(harness.counters.srcWrites, before, '轮询期间不得再赋 src');
  assert.equal(harness.counters.detachedSrc, 0, '游离 <img> 永远不赋 src');
  assert.deepEqual(t072FindAll(harness.host, (node) => node.tagName === 'IMG'), imgs, '头像节点原地保留');

  // 数据真的变了（进展文案）也只补丁：仍然不为游离节点触发拉取解码。
  const changing = t088Harness({ view: (n) => t072View('进展 ' + n) });
  await t088Tick();
  changing.poll();
  await t088Tick();
  assert.equal(changing.reads, 2);
  assert.ok(changing.counters.renders >= 2, '数据变了要重新生成目标树');
  assert.equal(changing.counters.detachedSrc, 0, '目标树里的头像一律不赋 src');
  assert.equal(changing.counters.srcWrites, changing.counters.connectedSrc, '只允许在文档里赋 src');
});

test('T-088 状态文本稳定：轮询与 focus 重复触发都不写 #source 与 #root', async () => {
  const harness = t088Harness({ view: () => t072View('稳定进展') });
  await t088Tick();
  const source = harness.document.querySelector('#source');
  const input = harness.document.querySelector('#root');
  const textNode = source.childNodes[0];
  assert.ok(textNode, '状态行有文本节点');
  const before = { text: harness.counters.sourceTextWrites, value: harness.counters.rootValueWrites };

  for (let i = 0; i < 3; i += 1) {
    harness.poll();
    await t088Tick();
    harness.fire('focus');
    await t088Tick();
  }
  assert.equal(harness.counters.sourceTextWrites, before.text, '状态文本没变就不写');
  assert.equal(harness.counters.rootValueWrites, before.value, '根目录没变就不写');
  assert.equal(source.childNodes[0], textNode, '文本节点没被换掉，用户选中的文字范围存活');
  assert.equal(input.value, 'D:/proj');
});

test('T-088 读失败不清板：保留上一次好渲染与展开态，错误提示可见', async () => {
  const harness = t088Harness({ view: () => t072View('稳定进展'), fail: (n) => n >= 2 });
  await t088Tick();
  assert.equal(harness.reads, 1);
  const board = t072Find(harness.host, (node) => t072HasClass(node, 'tb-board'));
  const modules = t072Find(harness.host, (node) => t072HasClass(node, 'tb-modules'));
  const modCard = t072Find(harness.host, (node) => t072HasClass(node, 'mod-card'));
  const card = t072Find(harness.host, (node) => t072HasClass(node, 'tb-card'));
  assert.ok(board && modules && modCard && card, '首次渲染完整');
  modules.open = true;
  modCard.open = true;
  harness.document.activeElement = card;
  const notice = harness.document.querySelector('#notice');
  assert.equal(notice.hidden, true, '成功渲染后没有错误提示');

  harness.poll();
  await t088Tick();
  assert.equal(harness.reads, 2, '失败的那次读确实发生了');
  assert.equal(harness.host.replaceCount, 1, '读失败不得整板替换');
  assert.equal(t072Find(harness.host, (node) => t072HasClass(node, 'tb-board')), board, '看板节点仍在');
  assert.equal(modules.open, true, '<details> 展开态仍在');
  assert.equal(modCard.open, true, '展开的模块卡仍在');
  assert.equal(harness.document.activeElement, card, '焦点仍在');
  assert.ok(t072Walk(harness.host).includes(card), '焦点卡片仍在树里');
  assert.equal(notice.hidden, false, '错误提示可见');
  assert.match(harness.document.querySelector('#notice-title').textContent, /暂时读不到协作进度/);
  assert.match(harness.document.querySelector('#notice-hint').textContent, /控制面读不到/);
  assert.match(harness.document.querySelector('#source').textContent, /读取失败/);
});

test('T-088 刷新不再强调：标题栏没有带强调样式的按钮', () => {
  const html = t072Read('moduletree.html');
  const open = html.indexOf('<style>');
  const close = html.indexOf('</style>');
  const css = html.slice(open + 7, close);
  assert.doesNotMatch(css, /#read\s*\{/, '不得再给「刷新」单独加强调样式');
  assert.doesNotMatch(css, /#[a-z-]*read[a-z-]*\s*\{[^}]*background/, '标题栏按钮不得带强调背景');
  const header = html.slice(html.indexOf('<header>'), html.indexOf('</header>'));
  assert.match(header, /<button id="read">刷新<\/button>/, '「刷新」文案不变');
  assert.doesNotMatch(header, /primary|emphasis/, '标题栏不得出现强调类');
  assert.equal((header.match(/<button/g) || []).length, 3, '选择目录 / 自动识别当前项目 / 刷新');
  assert.match(header, /aria-label="项目目录的完整路径"/, '#root 要有可访问的名字');
});

test('T-088 自动识别可恢复：手选后点「自动识别当前项目」回到跟随，文案说清模式', async () => {
  const harness = t088Harness({ view: () => t072View('稳定进展') });
  await t088Tick();
  const source = harness.document.querySelector('#source');
  const input = harness.document.querySelector('#root');
  assert.equal(input.value, 'D:/proj', '开场自动识别');
  assert.match(source.textContent, /已识别当前项目/);

  input.value = 'D:/manual';
  input.listeners.input[0]();
  assert.match(source.textContent, /已停止自动跟随/, '手选后文案要说明跟随停了');
  assert.match(source.textContent, /自动识别当前项目/, '文案要指明怎么恢复');

  const readsBefore = harness.reads;
  harness.fire('focus');
  await t088Tick();
  assert.equal(input.value, 'D:/manual', '手选后 focus 不得把目录改回自动识别值');
  assert.equal(harness.reads, readsBefore, '手选后 focus 不再触发跟随读取');

  const auto = harness.document.querySelector('#auto');
  assert.ok(auto.listeners.click && auto.listeners.click.length === 1, '「自动识别当前项目」按钮已接线');
  auto.listeners.click[0]();
  await t088Tick();
  assert.equal(input.value, 'D:/proj', '点按钮回到自动跟随');
  assert.match(source.textContent, /已识别当前项目/);
});

test('T-088 卡片语义：role="button" 里不再嵌 button，同一 cwd 打开动作只有一个入口', async () => {
  assert.doesNotMatch(t072ViewSource, /setAttribute\('role', 'button'\)/, '源码里不得再把卡片做成 role="button"');
  assert.doesNotMatch(t072ViewSource, /card\.addEventListener\('(click|keydown)'/, '卡片整块不再监听点击/键盘');

  const harness = t088Harness({ view: () => t072View('稳定进展') });
  await t088Tick();
  const card = t072Find(harness.host, (node) => t072HasClass(node, 'tb-card'));
  assert.ok(card, '卡片已渲染');
  assert.equal(card.getAttribute('role'), null, '卡片是普通容器');
  assert.equal(card.listeners.click, undefined, '卡片整块不可点');
  assert.equal(card.listeners.keydown, undefined, '卡片整块不接键盘');
  // 不存在 role="button" 的元素内部还含 <button>。
  for (const node of t072FindAll(harness.host, (item) => item.getAttribute('role') === 'button')) {
    assert.equal(t072FindAll(node, (kid) => kid.tagName === 'BUTTON').length, 0, 'role="button" 内不得嵌套 button');
  }
  const buttons = t072FindAll(card, (node) => node.tagName === 'BUTTON');
  assert.deepEqual(buttons.map((button) => button.textContent), ['打开日志', '工作树'], '打开动作只由卡内按钮提供');
  assert.equal(buttons.filter((button) => button.textContent === '工作树').length, 1, '打开 cwd 只有一个入口');
});

test('T-088 零回退：不得新增 infinite / backdrop-filter / will-change / 常驻定时器 / 裸色值', () => {
  for (const file of ['moduletree.html', 'moduletree.js', 'module-tree-view.js']) {
    const text = t072Read(file);
    assert.doesNotMatch(text, /\binfinite\b/, file + ' 出现了 infinite 动画');
    assert.doesNotMatch(text, /\bbackdrop-filter\b/, file + ' 出现了 backdrop-filter');
    assert.doesNotMatch(text, /\bwill-change\b/, file + ' 出现了 will-change');
    assert.doesNotMatch(text, /#[0-9a-fA-F]{3,8}\b/, file + ' 出现了裸色值');
    assert.doesNotMatch(text, /\b(?:rgba?|hsla?)\(/, file + ' 出现了裸 rgb/hsl 色值');
  }
  const page = t072Read('moduletree.js');
  assert.equal((page.match(/setInterval\(/g) || []).length, 1, '仍然只有 15 秒轮询这一个定时器');
  assert.equal((page.match(/setTimeout\(/g) || []).length, 0, '不得新增定时器');
  assert.equal((t072Read('module-tree-view.js').match(/setInterval\(|setTimeout\(/g) || []).length, 0, '渲染层不得新增定时器');
});

/* ---------- T-088 续：真实 payload 的易变字段、签名覆盖面、补丁细节与失败分支（仍然只追加） ---------- */

// 真实控制面的 payload 长这样：画面没变，但 teamboard.generatedAt 每次都是新的时间戳，
// worker.run.idleSec 按当前时间递增（实测两次读取，带 run 的 worker 的 idleSec 全部不同）。
function t088Volatile(seed) {
  const view = t072View('稳定进展');
  view.teamboard.generatedAt = new Date(Date.UTC(2026, 11, 4, 12, 0, 0) + seed * 15000).toISOString();
  view.teamboard.workers[0].run.idleSec += seed * 15;
  view.teamboard.workers[0].run.lastLine = '第 ' + seed + ' 次读到的日志尾行';
  return view;
}

test('T-088 真实 payload 的易变字段不算数据变化：generatedAt / idleSec 每轮都变也整块跳过', async () => {
  let tweak = null;
  const harness = t088Harness({ view: (n) => { const view = t088Volatile(n); if (tweak) tweak(view); return view; } });
  await t088Tick();
  assert.equal(harness.counters.renders, 1, '首次出图建一次树');
  const before = { ...harness.counters };
  for (let i = 0; i < 3; i += 1) {
    harness.poll();
    await t088Tick();
  }
  assert.equal(harness.reads, 4, '每轮都真的读了控制面');
  assert.equal(harness.counters.renders, before.renders, '原始 JSON 每轮都不同，但画面没变：不得再建树');
  assert.equal(harness.counters.elements, before.elements, '不创建任何元素');
  assert.equal(harness.counters.texts, before.texts, '不创建任何文本节点');
  assert.equal(harness.counters.srcWrites, before.srcWrites, '不赋 src');
  assert.equal(harness.host.replaceCount, 1, '不整板替换');

  // 易变字段不进签名，但画出来的字段一个都不能漏：这些一变就必须重新出图并补到屏上。
  const card = () => t072Find(harness.host, (node) => t072HasClass(node, 'tb-card'));
  const visible = [
    ['心跳文案', (view) => { view.teamboard.workers[0].heartbeat.text = '空闲 3 分钟'; },
      () => t072Find(harness.host, (node) => t072HasClass(node, 'tb-heart')).textContent],
    ['已改文件数', (view) => { view.teamboard.workers[0].run.changedFiles = 7; }, () => card().textContent],
    ['进度百分比', (view) => { view.teamboard.progress.percent = 50; },
      () => t072Find(harness.host, (node) => t072HasClass(node, 'tb-bar-fill')).style.cssText],
  ];
  for (const [label, mutate, shown] of visible) {
    const renders = harness.counters.renders;
    const was = shown();
    tweak = mutate;
    harness.poll();
    await t088Tick();
    assert.equal(harness.counters.renders, renders + 1, label + ' 变了要重新出目标树');
    assert.notEqual(shown(), was, label + ' 变了要补到屏上');
    tweak = null;
    harness.poll();
    await t088Tick();
    assert.equal(harness.counters.renders, renders + 2, label + ' 变回去也要重新出图');
    assert.equal(shown(), was, label + ' 恢复');
  }
  assert.equal(harness.host.replaceCount, 1, '数据变化只打补丁，不整板替换');
});

test('T-088 签名覆盖全部渲染输入：项目名回退、头像档位（DPR / 自定义头像）变了也重新出图', async () => {
  const harness = t088Harness({ view: () => t072View('稳定进展') });
  await t088Tick();
  const { context, host, document } = harness;
  const sync = (view, options) => context.syncTeamBoard(host, view, document, Object.assign({ onOpen() {} }, options));
  const goal = () => t072Find(host, (node) => t072HasClass(node, 'mod-goal')).textContent;
  // 模块树没有标题时，根卡标题回退到 project.goal / project.name。
  const named = (seed, name) => { const view = t088Volatile(seed); view.moduleTree.title = ''; view.name = name; return view; };

  assert.equal(sync(named(1, '项目甲')), 'patched');
  assert.equal(goal(), '项目甲');
  assert.equal(sync(named(2, '项目甲')), 'skipped', '只有易变字段不同：跳过');
  assert.equal(sync(named(3, '项目乙')), 'patched', 'project.name 变了不得因为跳过而留着旧标题');
  assert.equal(goal(), '项目乙');

  // 头像档位跟着 DPR 和自定义头像走：这两项变了，payload 没变也要重新出图。
  context.devicePixelRatio = 3;
  assert.equal(sync(named(3, '项目乙')), 'patched', 'DPR 变了要重新出图');
  context.devicePixelRatio = 1;
  const custom = { customImages: ['file:///D:/app/assets/characters/zcode.png'] };
  assert.equal(sync(named(3, '项目乙'), custom), 'patched', '自定义头像变了要重新出图');
  const avatar = t072Find(host, (node) => t072HasClass(node, 'tb-avatar-lg'));
  assert.equal(t072Find(avatar, (node) => node.tagName === 'IMG').getAttribute('src'), 'file:///D:/app/assets/characters/zcode.png', '自定义头像用原图');
  assert.equal(sync(named(4, '项目乙'), custom), 'skipped', '同样的输入第二次跳过');
});

test('T-088 头像地址变了：同一个 <img> 只在文档里补一次 src，游离节点不赋值', async () => {
  let swap = false;
  const harness = t088Harness({ view: () => {
    const view = t072View('稳定进展');
    if (swap) view.teamboard.workers[0].character = 'claude';
    return view;
  } });
  await t088Tick();
  const avatar = () => t072Find(harness.host, (node) => t072HasClass(node, 'tb-avatar-lg'));
  const img = t072Find(avatar(), (node) => node.tagName === 'IMG');
  assert.match(img.getAttribute('src'), /zcode@128\.webp$/, '首屏头像已赋 src');
  const before = { ...harness.counters };

  swap = true;
  harness.poll();
  await t088Tick();
  assert.equal(harness.counters.renders, before.renders + 1, '角色变了要重新出目标树');
  assert.equal(harness.counters.detachedSrc, 0, '目标树里的游离 <img> 不赋 src');
  assert.equal(harness.counters.srcWrites, before.srcWrites + 1, '只给变了的那一个头像补一次 src');
  assert.equal(harness.counters.connectedSrc, before.connectedSrc + 1, '补 src 发生在文档里');
  assert.equal(t072Find(avatar(), (node) => node.tagName === 'IMG'), img, '同一个 <img> 节点原地复用');
  assert.match(img.getAttribute('src'), /claude@128\.webp$/, '地址已更新');
  assert.equal(img.getAttribute('data-src'), null, '补完 src 后 data-src 清掉');
});

test('T-088 样式只补变化的属性：进度变了只写一个 --tb-fill，不整体替换 style.cssText', async () => {
  let percent = 33;
  const harness = t088Harness({ view: (n) => { const view = t088Volatile(n); view.teamboard.progress.percent = percent; return view; } });
  await t088Tick();
  const watch = (className) => {
    const node = t072Find(harness.host, (item) => t072HasClass(item, className));
    const style = node.style;
    const sets = [];
    let cssWrites = 0;
    const setProperty = style.setProperty;
    style.setProperty = (name, value) => { sets.push([name, value]); return setProperty.call(style, name, value); };
    const desc = Object.getOwnPropertyDescriptor(style, 'cssText');
    Object.defineProperty(style, 'cssText', {
      configurable: true, get: desc.get, set(value) { cssWrites += 1; desc.set.call(style, value); },
    });
    return { node, sets, cssWrites: () => cssWrites };
  };
  const hero = watch('tb-bar-fill');
  const quota = watch('tb-qbar-fill');
  assert.equal(hero.node.style.cssText, '--tb-fill:33%');

  percent = 67;
  harness.poll();
  await t088Tick();
  assert.equal(harness.counters.renders, 2, '进度变了要出目标树');
  assert.deepEqual(hero.sets, [['--tb-fill', '67%']], '只写变化的那个自定义属性');
  assert.deepEqual(quota.sets, [], '没变的额度条一个属性都不写');
  assert.equal(hero.cssWrites(), 0, '不得整体替换 style.cssText');
  assert.equal(quota.cssWrites(), 0, '不得整体替换 style.cssText');
  assert.equal(hero.node.style.cssText, '--tb-fill:67%', '值确实补上了');
});

test('T-088 从未成功渲染时读失败：显示空态；随后读成功，提示条收起、看板出现', async () => {
  const harness = t088Harness({ view: () => t072View('稳定进展'), fail: (n) => n === 1 });
  await t088Tick();
  assert.equal(harness.reads, 1);
  const notice = harness.document.querySelector('#notice');
  assert.equal(notice.hidden, true, '没有看板可保留时不弹提示条');
  const emptyTitle = () => t072Find(harness.host, (node) => t072HasClass(node, 'tb-empty-title'));
  assert.equal(emptyTitle().textContent, '暂时读不到协作进度', '退回空态');
  assert.match(harness.document.querySelector('#source').textContent, /读取失败/);

  harness.poll(); // 第二次读成功
  await t088Tick();
  assert.equal(harness.reads, 2);
  assert.ok(t072Find(harness.host, (node) => t072HasClass(node, 'tb-board')), '看板出现');
  assert.equal(emptyTitle(), undefined, '空态撤掉');
  assert.equal(notice.hidden, true, '提示条保持收起');
  assert.match(harness.document.querySelector('#source').textContent, /已识别当前项目/, '状态行回到模式说明');
});

test('T-088 读失败后的恢复：同一目录先失败再成功，看板节点不动、提示条收起', async () => {
  let broken = false;
  const harness = t088Harness({ view: () => t072View('稳定进展'), fail: () => broken });
  await t088Tick();
  const board = t072Find(harness.host, (node) => t072HasClass(node, 'tb-board'));
  const notice = harness.document.querySelector('#notice');

  broken = true;
  harness.poll();
  await t088Tick();
  assert.equal(notice.hidden, false, '失败时提示条可见');
  assert.equal(t072Find(harness.host, (node) => t072HasClass(node, 'tb-board')), board, '看板保留');

  broken = false;
  harness.poll();
  await t088Tick();
  assert.equal(notice.hidden, true, '读成功后提示条收起');
  assert.equal(t072Find(harness.host, (node) => t072HasClass(node, 'tb-board')), board, '看板节点原地不动');
  assert.equal(harness.host.replaceCount, 1, '全程不整板替换');
  assert.equal(harness.document.querySelector('#source').classList.contains('is-error'), false, '错误色去掉');
});

test('T-088 「选择目录」也进手动模式：文案说明跟随已停，并能回到自动跟随', async () => {
  const harness = t088Harness({ view: () => t072View('稳定进展'), pick: 'D:/picked' });
  await t088Tick();
  const source = harness.document.querySelector('#source');
  const input = harness.document.querySelector('#root');
  assert.match(source.textContent, /已识别当前项目/, '开场自动识别');

  harness.document.querySelector('#pick').listeners.click[0]();
  await t088Tick();
  assert.equal(input.value, 'D:/picked', '选中的目录填进输入框');
  assert.match(source.textContent, /已停止自动跟随/, '选目录后文案说明跟随停了');
  const reads = harness.reads;
  harness.fire('focus');
  await t088Tick();
  assert.equal(harness.reads, reads, '手选后 focus 不再跟随');
  assert.equal(input.value, 'D:/picked', '目录不被改写');

  harness.document.querySelector('#auto').listeners.click[0]();
  await t088Tick();
  assert.equal(input.value, 'D:/proj', '点「自动识别当前项目」回到跟随');
  assert.match(source.textContent, /已识别当前项目/);
});

test('T-088 没识别到项目时点「自动识别当前项目」：跟随已恢复，文案说清未识别', async () => {
  const cfg = { view: () => t072View('稳定进展'), workspace: { project: null } };
  const harness = t088Harness(cfg);
  await t088Tick();
  const source = harness.document.querySelector('#source');
  const input = harness.document.querySelector('#root');
  assert.equal(input.value, '', '没识别到项目时输入框保持空白');
  assert.match(source.textContent, /未识别到当前项目/);

  input.value = 'D:/manual';
  input.listeners.input[0]();
  assert.match(source.textContent, /已停止自动跟随/);

  harness.document.querySelector('#auto').listeners.click[0](); // 点了恢复，但此刻仍没识别到项目
  await t088Tick();
  assert.equal(input.value, 'D:/manual', '识别不到时不改写手选的目录');
  assert.match(source.textContent, /未识别到当前项目/, '文案说清现在是「没识别到」，而不是继续声称已停止跟随');

  cfg.workspace = { project: 'D:/other' }; // 之后识别到了项目
  harness.fire('focus');
  await t088Tick();
  assert.equal(input.value, 'D:/other', '跟随已恢复：focus 时自动切到识别到的项目');
  assert.match(source.textContent, /已识别当前项目/);
});

test('T-088 页面契约：没有 role="button" 容器、没有强调类按钮，自动识别入口与可访问名字在位', () => {
  const html = t072Read('moduletree.html');
  assert.doesNotMatch(html, /role="button"/, '页面里不得有 role="button" 容器');
  assert.doesNotMatch(html, /class="[^"]*(?:primary|emphasis)/, '不得靠强调类做主按钮');
  assert.doesNotMatch(t072ViewSource, /setAttribute\('role', 'button'\)/, '渲染层不得把容器做成 role="button"');
  assert.match(html, /<p id="notice" role="alert" hidden>/, '读失败提示条用 role="alert"，默认收起');
  assert.match(html, /<input id="root"[^>]*aria-label="项目目录的完整路径"/, '#root 有可访问的名字');
  assert.match(html, /<button id="auto">自动识别当前项目<\/button>/, '自动识别入口的文案');
});

test('Schlenk v0.4 面板对接：置顶审批屏障卡、防冲刷缓冲计数、Antigravity 角色与实时动作阶段心跳', async () => {
  const board = buildTeamboard({
    charter: { goal: 'Schlenk 实时面板联动' },
    modules: [
      { id: 'm-1', title: '控制核心', status: 'in-progress' },
    ],
    inbox: {
      barrier: {
        active: true,
        pinnedCount: 1,
        bufferedCount: 3,
        pinned: [
          {
            id: 'D-002',
            ticketId: 'T-008',
            interrupt: 'decision-escalation',
            title: 'T-008 控制核心架构变更',
            question: '[D-002] 是否允许引入增量式 PID 接口？',
          },
        ],
      },
    },
    workers: [
      {
        ticketId: 'T-008',
        title: '控制核心实现',
        stage: 'in-progress',
        host: 'antigravity',
        hostHistory: ['antigravity'],
        conclusion: '',
        gap: '',
        run: {
          running: true,
          phase: 'running_cmd',
          lastAction: '运行 node --test 单测套件',
          idleSec: 4,
          stale: false,
          changedFiles: 2,
          lastLine: 'npm test',
        },
      },
    ],
    hosts: [
      { host: 'antigravity', label: 'Antigravity', state: 'ok', headroom: 0.85, note: '配额充足', free: false, model: 'gemini-pro' },
    ],
  });

  assert.ok(board.barrier && board.barrier.active, '置顶审批屏障激活');
  assert.equal(board.barrier.bufferedCount, 3);
  assert.equal(board.barrier.headline, '有 1 项等你确认');
  assert.equal(board.barrier.items[0].kindLabel, '过线决策待批');
  assert.equal(board.workers[0].character, 'gemini', 'Antigravity 映射 Gemini 角色立绘');
  assert.equal(board.workers[0].heartbeat.text, '活跃 · 正在跑命令');
  assert.equal(board.workers[0].progress, '运行 node --test 单测套件', '实时动作优先进入进度气泡');

  const serialized = JSON.stringify(board);
  assert.ok(!serialized.includes('T-008') && !serialized.includes('D-002'), '面板数据严禁泄漏内部工单/决策 ID');

  // 验证 DOM 置顶渲染与增量同步（不变时 skipped，解除屏障时 patched 移除 .tb-barrier）
  const viewWithBarrier = { root: 'D:/demo', name: 'Demo', goal: board.goal, moduleTree: { title: board.goal, total: 1, completed: 0, children: [] }, teamboard: board };
  const viewCleared = {
    ...viewWithBarrier,
    teamboard: buildTeamboard({
      charter: { goal: 'Schlenk 实时面板联动' },
      modules: [{ id: 'm-1', title: '控制核心', status: 'in-progress' }],
      workers: [],
      hosts: [],
    }),
  };
  const harness = t072Harness([viewWithBarrier, viewWithBarrier, viewCleared]);
  await t072Tick();
  const barrierNode = t072Find(harness.host, (node) => t072HasClass(node, 'tb-barrier'));
  assert.ok(barrierNode, '首屏渲染置顶 .tb-barrier 区域');
  const badgeNode = t072Find(barrierNode, (node) => t072HasClass(node, 'tb-barrier-badge'));
  assert.equal(badgeNode.textContent, '后台更新 3 条');
  const adminButton = t072Find(barrierNode, node => node.textContent === '打开管理员会话' && node.tagName === 'BUTTON');
  assert.ok(adminButton);
  assert.equal(adminButton.getAttribute('data-k'), 'manager:D:/demo');
  let openRequest;
  harness.context.pet.invoke = async (channel, target) => { openRequest = { channel, ...target }; };
  adminButton.listeners.click[0]({ stopPropagation() {} });
  assert.deepEqual(openRequest, { channel: 'module-tree:open', kind: 'manager', target: 'D:/demo' });

  assert.equal(harness.context.syncTeamBoard(harness.host, viewWithBarrier, harness.document), 'skipped', '数据未变零重绘');
  assert.equal(harness.context.syncTeamBoard(harness.host, viewCleared, harness.document), 'patched', '审批解除原地增量移除屏障');
  assert.equal(Boolean(t072Find(harness.host, (node) => t072HasClass(node, 'tb-barrier'))), false, '屏障解除后卡片消失');
});

test('看板按在执行的运行计数，缺少额度数据时不会生成百分比', () => {
  const board = buildTeamboard({
    workers: [
      { title: '已停', stage: 'in-progress', run: { running: false } },
      { title: '待确认', stage: 'review', run: { running: true } },
      { title: '运行中', stage: 'working', run: { running: true } },
    ],
    hosts: [
      { host: 'codex', state: 'low', headroom: 0.01 },
      { host: 'claude', state: 'unknown', headroom: 0.5 },
      { host: 'zcode', state: 'low' },
    ],
  });
  assert.deepEqual(board.workers.filter(w => w.working).map(w => w.title), ['运行中']);
  assert.equal(board.progress.activeWorkers, 1);
  assert.equal(board.progress.awaitingReview, 1);
  assert.equal(board.hosts[0].state, 'exhausted');
  assert.equal(board.hosts[1].percent, null);
  assert.equal(board.hosts[2].percent, null);
});
