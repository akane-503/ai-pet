'use strict';
/*
 * T-076 Agent 架构页：git 提交图谱与在途智能体（纯 node，不起 Electron）
 *
 * 覆盖：
 *   1. buildGraph 纯函数：线性 / 单 merge / 多分支并行 / merge 汇合 / 空集合 / 单提交，
 *      逐条断言泳道分配与连线；并用通用校验器证明连线不穿过无关节点。
 *   2. 分支有界：超过 12 个分支时截断并带 truncated: true。
 *   3. 60 秒缓存：同一 key 两次读取只 spawn 一次（可注入 exec 计数 spy）。
 *   4. git 不可用：gitGraph 为 null，且 readProjectStatus 不抛。
 *   5. 面板「大图」按钮存在且发送 open-agent-map（源码契约 + mock 点击）。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const projectStatus = require('../src/main/project-status');
const { buildGraph } = require('../src/renderer/agentmap.js');

const {
  readGitGraph, selectGraphBranches, collectInFlight, setGitGraphDeps,
  GRAPH_BRANCH_LIMIT, GRAPH_COMMIT_LIMIT, GRAPH_CACHE_MS,
} = projectStatus;

const repoRoot = path.join(__dirname, '..');
const panelJs = fs.readFileSync(path.join(repoRoot, 'src', 'renderer', 'panel.js'), 'utf8');
const agentJs = fs.readFileSync(path.join(repoRoot, 'src', 'renderer', 'agentmap.js'), 'utf8');

const commit = (hash, parents, extra) => ({
  hash, parents, subject: 'subject ' + hash, date: '2026-12-04T10:00:00+08:00',
  refs: [], taskIds: [], head: false, ...(extra || {}),
});
const lanesOf = (graph) => graph.nodes.map((node) => [node.hash, node.lane, node.row]);
const edgesOf = (graph) => graph.edges.map((edge) => [edge.from, edge.to, edge.kind, edge.fromLane, edge.toLane, edge.channel]);

/*
 * 通用校验器：把每条连线经过的 (行, x 槽位) 还原出来，
 * 断言这些格子上没有任何节点 —— 即「父子连线不穿过无关节点」。
 */
function crossings(graph) {
  const byHash = new Map(graph.nodes.map((node) => [node.hash, node]));
  const nodeAt = new Map(graph.nodes.map((node) => [node.row + ':' + node.lane, node]));
  const hits = [];
  for (const edge of graph.edges) {
    const a = byHash.get(edge.from);
    const b = byHash.get(edge.to);
    assert.ok(a.row < b.row, `父提交必须排在子提交之后：${edge.from} → ${edge.to}`);
    const cells = [];
    if (a.lane === b.lane) {
      // 同泳道竖线：中间行不能有节点。
      for (let row = a.row + 1; row < b.row; row++) cells.push([row, a.lane]);
    } else if (b.row > a.row + 1) {
      // 跨泳道：竖直段只走独立通道，横向段落在行边界上。
      assert.ok(edge.channel >= 0, `跨多行的连线必须分配通道：${edge.from} → ${edge.to}`);
      for (let row = a.row + 1; row < b.row; row++) cells.push([row, edge.channel]);
    }
    for (const [row, slot] of cells) {
      const node = nodeAt.get(row + ':' + slot);
      if (node && node !== a && node !== b) hits.push(`${edge.from}→${edge.to} 穿过 ${node.hash}（行 ${row} 槽 ${slot}）`);
    }
  }
  return hits;
}

test('buildGraph lays out a linear history in one lane', () => {
  const graph = buildGraph([commit('a1', ['b1']), commit('b1', ['c1']), commit('c1', [])]);
  assert.deepEqual(lanesOf(graph), [['a1', 0, 0], ['b1', 0, 1], ['c1', 0, 2]]);
  assert.deepEqual(edgesOf(graph), [
    ['a1', 'b1', 'parent', 0, 0, -1],
    ['b1', 'c1', 'parent', 0, 0, -1],
  ]);
  assert.equal(graph.lanes, 1);
  assert.equal(graph.slots, 1);
  assert.equal(graph.rows, 3);
  assert.deepEqual(crossings(graph), []);
  // 几何：泳道 0 的 x 固定，行距固定，宽高随行数增长。
  assert.equal(new Set(graph.nodes.map((node) => node.x)).size, 1);
  assert.equal(graph.nodes[1].y - graph.nodes[0].y, 26);
  assert.equal(graph.height, 16 * 2 + 3 * 26);
  assert.equal(graph.width, graph.labelX + 330 + 18);
});

test('buildGraph gives a merge commit a second lane and a merge edge', () => {
  const graph = buildGraph([
    commit('m1', ['p1', 'q1']), commit('p1', ['base']), commit('q1', ['base']), commit('base', []),
  ]);
  assert.deepEqual(lanesOf(graph), [['m1', 0, 0], ['p1', 0, 1], ['q1', 1, 2], ['base', 0, 3]]);
  assert.deepEqual(edgesOf(graph), [
    ['m1', 'p1', 'parent', 0, 0, -1],
    ['m1', 'q1', 'merge', 0, 1, 1],
    ['p1', 'base', 'parent', 0, 0, -1],
    ['q1', 'base', 'parent', 1, 0, -1],
  ]);
  assert.equal(graph.nodes[0].merge, true);
  assert.equal(graph.nodes[1].merge, false);
  assert.equal(graph.lanes, 2);
  assert.deepEqual(crossings(graph), []);
});

test('buildGraph keeps two parallel branches on separate lanes', () => {
  const graph = buildGraph([commit('x1', ['base']), commit('y1', ['base']), commit('base', [])]);
  assert.deepEqual(lanesOf(graph), [['x1', 0, 0], ['y1', 1, 1], ['base', 0, 2]]);
  assert.deepEqual(edgesOf(graph), [
    ['x1', 'base', 'parent', 0, 0, -1],
    ['y1', 'base', 'parent', 1, 0, -1],
  ]);
  assert.equal(graph.lanes, 2);
  assert.deepEqual(crossings(graph), []);
});

test('buildGraph converges both branches of a merge back onto one lane', () => {
  const graph = buildGraph([
    commit('m2', ['a2', 'b2']), commit('a2', ['a1']), commit('b2', ['b1']),
    commit('a1', ['root']), commit('b1', ['root']), commit('root', []),
  ]);
  assert.deepEqual(lanesOf(graph), [
    ['m2', 0, 0], ['a2', 0, 1], ['b2', 1, 2], ['a1', 0, 3], ['b1', 1, 4], ['root', 0, 5],
  ]);
  assert.deepEqual(edgesOf(graph), [
    ['m2', 'a2', 'parent', 0, 0, -1],
    ['m2', 'b2', 'merge', 0, 1, 1],
    ['a2', 'a1', 'parent', 0, 0, -1],
    ['b2', 'b1', 'parent', 1, 1, -1],
    ['a1', 'root', 'parent', 0, 0, -1],
    ['b1', 'root', 'parent', 1, 0, -1],
  ]);
  assert.equal(graph.lanes, 2);
  assert.equal(graph.slots, 2);
  assert.deepEqual(crossings(graph), []);
});

test('buildGraph handles an empty commit set and a single commit', () => {
  const empty = buildGraph([]);
  assert.deepEqual(empty.nodes, []);
  assert.deepEqual(empty.edges, []);
  assert.equal(empty.lanes, 0);
  assert.equal(empty.slots, 0);
  assert.equal(empty.rows, 0);
  assert.ok(empty.width > 0 && empty.height > 0, '空图也要有可渲染的画布尺寸');

  const single = buildGraph([commit('only', [])]);
  assert.deepEqual(lanesOf(single), [['only', 0, 0]]);
  assert.deepEqual(single.edges, []);
  assert.equal(single.lanes, 1);
  assert.equal(single.height, 16 * 2 + 26);

  // 非法输入不抛，脏提交被丢掉。
  const mixed = buildGraph([null, { hash: 42 }, commit('ok', [])]);
  assert.deepEqual(lanesOf(mixed), [['ok', 0, 0]]);
  assert.deepEqual(buildGraph(undefined).nodes, []);
});

test('buildGraph topologically sorts so a parent never precedes its child', () => {
  // git log 默认按提交日期排，日期可能乱序；布局必须自己保证子在前。
  const graph = buildGraph([commit('c1', []), commit('a1', ['b1']), commit('b1', ['c1'])]);
  assert.deepEqual(lanesOf(graph), [['a1', 0, 0], ['b1', 0, 1], ['c1', 0, 2]]);
  assert.deepEqual(crossings(graph), []);
});

test('buildGraph carries task ids, refs and the HEAD flag onto nodes', () => {
  const graph = buildGraph([
    commit('tip', ['base'], { refs: ['HEAD -> main', 'task/T-076'], taskIds: ['T-076'], head: true }),
    commit('base', []),
  ]);
  assert.equal(graph.nodes[0].head, true);
  assert.equal(graph.nodes[0].taskIds[0], 'T-076');
  assert.deepEqual(graph.nodes[0].refs, ['HEAD -> main', 'task/T-076']);
  assert.equal(graph.nodes[1].head, false);
});

test('buildGraph never routes an edge through an unrelated node on a wide graph', () => {
  // 三条并行分支各自多次提交，再由两个 merge 汇合 —— 通道分配最容易出错的形状。
  const commits = [
    commit('m2', ['c3', 'b3']),
    commit('c3', ['c2']), commit('b3', ['b2']), commit('a3', ['a2']),
    commit('m1', ['c2', 'a2']),
    commit('c2', ['c1']), commit('b2', ['b1']), commit('a2', ['a1']),
    commit('c1', ['root']), commit('b1', ['root']), commit('a1', ['root']),
    commit('root', []),
  ];
  const graph = buildGraph(commits);
  assert.equal(graph.rows, 12);
  assert.ok(graph.lanes >= 3, '三条并行分支至少占三条泳道');
  assert.deepEqual(crossings(graph), []);
  // 通道不能与任何节点泳道重合到「同一行同一槽位」。
  const nodeCells = new Set(graph.nodes.map((node) => node.row + ':' + node.lane));
  for (const edge of graph.edges) {
    if (edge.channel < 0) continue;
    const from = graph.nodes.find((node) => node.hash === edge.from);
    const to = graph.nodes.find((node) => node.hash === edge.to);
    for (let row = from.row + 1; row < to.row; row++) {
      assert.ok(!nodeCells.has(row + ':' + edge.channel), `通道 ${edge.channel} 在行 ${row} 撞上节点`);
    }
  }
});

test('graph branch set is capped at 12 refs and reports truncation', () => {
  const rows = Array.from({ length: 20 }, (_, index) => ({
    id: 'T-' + (100 + index), branch: 'task/T-' + (100 + index), graphable: true, activity: index,
  }));
  const plan = selectGraphBranches(rows, 'main');
  assert.equal(GRAPH_BRANCH_LIMIT, 12);
  assert.equal(plan.branches.length, 12);
  assert.equal(plan.branches[0].name, 'main');
  assert.equal(plan.branches[0].taskId, '');
  assert.equal(plan.truncated, true);
  assert.equal(plan.totalBranches, 21);
  // 按最近活动取前 12（main 占一个名额 → 11 个任务分支）。
  assert.deepEqual(
    plan.branches.slice(1).map((branch) => branch.name),
    Array.from({ length: 11 }, (_, index) => 'task/T-' + (119 - index)),
  );
  assert.deepEqual(
    plan.branches.slice(1).map((branch) => branch.taskId),
    Array.from({ length: 11 }, (_, index) => 'T-' + (119 - index)),
  );

  // 正好 12 个不截断；main 自己不会被当成在途分支。
  const exact = selectGraphBranches(rows.slice(0, 11), 'main');
  assert.equal(exact.branches.length, 12);
  assert.equal(exact.truncated, false);
  const withMain = selectGraphBranches([{ id: 'T-1', branch: 'main', graphable: true, activity: 9 }], 'main');
  assert.deepEqual(withMain.branches.map((branch) => branch.name), ['main']);
  assert.equal(withMain.truncated, false);
});

test('in-flight rows need a dispatch or a lease and drop finished tasks', () => {
  const rows = collectInFlight(
    [
      { id: 'T-1', title: '在跑', status: '进行中', dispatch: { branch: 'task/T-1', worktree: '/wt/1', dispatchedAt: '2026-12-04T09:00:00Z' } },
      { id: 'T-2', title: '做完了', status: '已完成', dispatch: { branch: 'task/T-2' } },
      { id: 'T-3', title: '还没认领', status: '待认领' },
      { id: 'T-4', title: '有租约', status: '待验收', dispatch: { branch: 'task/T-4' }, updatedAt: '2026-12-04T08:00:00Z' },
    ],
    [{ taskId: 'T-4', paths: ['a', 'b', 'c'], expiresAt: Date.now() + 60000, createdAt: '2026-12-04T08:30:00Z' }],
    [{ path: '/wt/1', branch: 'task/T-1' }, { path: '/wt/4', branch: 'task/T-4' }],
  );
  assert.deepEqual(rows.map((row) => row.id), ['T-1', 'T-4']);
  const [first, second] = rows;
  assert.equal(first.branch, 'task/T-1');
  assert.equal(first.graphable, true);
  assert.equal(first.worktreeRegistered, true);
  assert.equal(first.active, true);
  assert.equal(first.lease, null);
  assert.equal(second.active, true);
  assert.equal(second.lease.paths, 3);
  assert.ok(second.lease.expiresAt > Date.now());
  // 只有登记在工作树上的分支才允许进 git ref 列表。
  const plan = selectGraphBranches([{ ...second, graphable: false }], 'main');
  assert.deepEqual(plan.branches.map((branch) => branch.name), ['main']);
});

test('git graph cache serves the second read from memory and expires after 60 seconds', async (t) => {
  t.after(() => setGitGraphDeps(null));
  let spawns = 0;
  const spy = async () => { spawns++; return { stdout: '' }; };
  let clock = 1_000_000;
  const now = () => clock;
  const plan = { base: 'main', totalBranches: 2, truncated: false, branches: [
    { name: 'main', taskId: '', activity: 0 }, { name: 'task/T-1', taskId: 'T-1', activity: 1 },
  ] };
  setGitGraphDeps({ exec: spy, now, reset: true });
  const root = fs.realpathSync.native(os.tmpdir());

  const first = await readGitGraph(root, plan, { now });
  assert.equal(spawns, 1, '第一次读取必须 spawn 一次 git');
  assert.equal(first.cached, false);
  assert.equal(first.branchCount, 2);
  assert.equal(first.commitCount, 0);
  assert.equal(first.maxCount, GRAPH_COMMIT_LIMIT);

  clock += 1000;
  const second = await readGitGraph(root, plan, { now });
  assert.equal(spawns, 1, '60 秒内同一 key 不得重复 spawn');
  assert.equal(second.cached, true);

  // 不同的分支集合签名不共用缓存。
  const other = { ...plan, branches: [plan.branches[0]] };
  await readGitGraph(root, other, { now });
  assert.equal(spawns, 2, '分支集合变了必须重新 spawn');

  clock += GRAPH_CACHE_MS + 1;
  const third = await readGitGraph(root, plan, { now });
  assert.equal(spawns, 3, '超过 60 秒缓存失效');
  assert.equal(third.cached, false);
});

test('git graph cache honours an injected exec and returns null when git is unavailable', async (t) => {
  t.after(() => setGitGraphDeps(null));
  const plan = { base: 'main', totalBranches: 1, truncated: false, branches: [{ name: 'main', taskId: '', activity: 0 }] };
  const root = fs.realpathSync.native(os.tmpdir());
  setGitGraphDeps({ exec: async () => { throw new Error('spawn git ENOENT'); }, reset: true });
  assert.equal(await readGitGraph(root, plan, {}), null);
  // 没有 ref 列表时直接给 null，不 spawn。
  let called = 0;
  setGitGraphDeps({ exec: async () => { called++; return { stdout: '' }; }, reset: true });
  assert.equal(await readGitGraph(root, { branches: [] }, {}), null);
  assert.equal(await readGitGraph('', plan, {}), null);
  assert.equal(called, 0);
});

test('project:read never throws when git or the control plane is unavailable', async (t) => {
  t.after(() => setGitGraphDeps(null));
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-graph-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const root = path.join(folder, 'proj');
  fs.mkdirSync(path.join(root, '.team', 'local'), { recursive: true });
  fs.writeFileSync(path.join(root, '.team', 'local', 'board.json'), JSON.stringify({
    tasks: {
      'T-1': { title: '在跑的任务', status: '进行中', dispatched: true, sessionName: 'S1',
        dispatch: { branch: 'task/T-1', worktree: path.join(folder, 'wt') } },
      'T-2': { title: '做完的任务', status: '已完成', dispatched: true, dispatch: { branch: 'task/T-2' } },
    },
  }));
  // git 彻底不可用：图谱整块降级为 null，project:read 照常返回。
  setGitGraphDeps({ exec: async () => { throw new Error('spawn git ENOENT'); }, reset: true });
  const status = await projectStatus.readProjectStatus(root);
  assert.equal(status.compatibility, 'legacy');
  assert.equal(status.gitGraph, null);
  assert.ok(Array.isArray(status.inFlight));
  assert.deepEqual(status.inFlight.map((row) => row.id), ['T-1']);
  assert.equal(status.inFlight[0].branch, 'task/T-1');
  assert.equal(status.inFlight[0].worktreeRegistered, false);
  assert.equal(status.inFlight[0].graphed, false);
  // 现有字段一个都没动。
  assert.equal(status.tickets.length, 2);
  assert.equal(status.tickets[0].status, 'working');
  assert.equal(status.tickets[0].assignment.branch, 'task/T-1');
  assert.ok(!JSON.stringify(status).includes('private-'));

  // 控制面也没有：gitGraph 仍然是 null，且不抛。
  const bare = path.join(folder, 'bare');
  fs.mkdirSync(path.join(bare, '.team', 'local'), { recursive: true });
  fs.writeFileSync(path.join(bare, '.team', 'local', 'board.json'), JSON.stringify({ tasks: {} }));
  const bareStatus = await projectStatus.readProjectStatus(bare);
  assert.equal(bareStatus.gitGraph, null);
  assert.deepEqual(bareStatus.inFlight, []);
});

test('panel big-map button exists, is labelled and sends open-agent-map', async () => {
  // 源码契约：按钮在视图切换旁，只发已存在的 IPC，不碰 main.js。
  assert.match(panelJs, /big\.id = 'project-open-agentmap'/);
  assert.match(panelJs, /big\.className = 'pm-bigmap'/);
  assert.match(panelJs, /big\.textContent = '大图'/);
  assert.match(panelJs, /big\.setAttribute\('aria-label', '[^']+'\)/);
  assert.match(panelJs, /window\.pet\.send\('open-agent-map'\)/);
  assert.match(panelJs, /tabs\.append\(big\)/);
  const panelHtml = fs.readFileSync(path.join(repoRoot, 'src', 'renderer', 'panel.html'), 'utf8');
  assert.match(panelHtml, /\.pm-viewtabs button\.pm-bigmap \{[^}]*min-height: 24px;/);

  // 行为：点一下真的发出 open-agent-map。
  const created = [];
  const nodes = new Map();
  function element(tag) {
    return {
      tagName: tag, value: '', id: '', type: '', className: '', title: '', textContent: '', hidden: false,
      disabled: false, open: false, scrollHeight: 300, children: [], listeners: {}, attrs: {},
      addEventListener(name, callback) { (this.listeners[name] = this.listeners[name] || []).push(callback); },
      append(child) { this.children.push(child); },
      replaceChildren(...kids) { this.children = kids; },
      setAttribute(name, value) { this.attrs[name] = String(value); },
      getAttribute(name) { return this.attrs[name]; },
      remove() {}, select() {}, focus() {},
    };
  }
  const query = (selector) => {
    if (!nodes.has(selector)) nodes.set(selector, element('div'));
    return nodes.get(selector);
  };
  const sends = [];
  const ctx = vm.createContext({
    document: {
      querySelector: query,
      createElement: (tag) => { const node = element(tag); created.push(node); return node; },
      createElementNS: (_ns, tag) => { const node = element(tag); created.push(node); return node; },
      addEventListener() {},
    },
    localStorage: { getItem: () => '', setItem() {} },
    requestAnimationFrame: (callback) => callback(),
    window: {
      pet: { invoke: async () => ({ project: 'fixture-project' }), on() {}, send: (ch, payload) => sends.push({ ch, payload }) },
      addEventListener() {},
      projectPanel: {
        read: async () => ({
          name: 'Fixture', org: [{ id: 'pm', title: 'Project manager', role: 'L1_pm', parentId: null }],
          tickets: [{ id: 'T-1', title: 'Task', status: 'working', nodeId: 'pm', assignment: null }],
          attention: [], engagements: [],
        }),
      },
    },
  });
  vm.runInContext(panelJs, ctx);
  const view = query('#project-view');
  view.open = true;
  for (const callback of view.listeners.toggle || []) await callback();
  await new Promise((resolve) => setImmediate(resolve));
  const find = (node, id) => (node.id === id ? node : (node.children || []).map((child) => find(child, id)).find(Boolean));
  const big = find(query('#project-results'), 'project-open-agentmap');
  assert.ok(big, '项目区视图切换旁应有「大图」按钮');
  assert.equal(big.textContent, '大图');
  assert.ok(big.title && big.title.length > 0, '按钮需要 title');
  assert.ok(big.attrs['aria-label'], '按钮需要 aria-label');
  assert.equal(big.className, 'pm-bigmap');
  for (const callback of big.listeners.click || []) callback();
  assert.ok(sends.some((item) => item.ch === 'open-agent-map'), '点击必须发送 open-agent-map');
});

test('agent map page exposes buildGraph to node and keeps the graph manual-only', () => {
  // 纯函数在 node 里可直接 require，不依赖 DOM。
  assert.equal(typeof buildGraph, 'function');
  assert.match(agentJs, /if \(typeof document === 'undefined'\) \{/);
  assert.match(agentJs, /module\.exports = \{ buildGraph \}/);
  // 不轮询：没有新增 setInterval / 常驻 setTimeout 链。
  assert.doesNotMatch(agentJs, /setInterval/);
  assert.doesNotMatch(agentJs, /setTimeout/);
  // 图谱区与在途区与既有思维导图区并存，不替换它。
  assert.match(agentJs, /host\.replaceChildren\(agentsGraph\(view\)\)/);
  assert.match(agentJs, /liveHost\.replaceChildren\(liveSection\(view\)\)/);
  assert.match(agentJs, /graphHost\.replaceChildren\(gitGraphSection\(view\)\)/);
  assert.match(agentJs, /refresh\.addEventListener\('click', \(\) => \{ renderMap\(\); \}\)/);
});
