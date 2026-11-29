'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { buildModuleTree } = require('../src/main/module-tree');
const { readModuleProgress, buildTeamboard } = require('../src/main/module-status');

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
