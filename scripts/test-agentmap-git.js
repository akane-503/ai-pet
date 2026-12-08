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
  assert.match(panelJs, /big\.textContent = '独立窗口'/);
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
  assert.equal(big.textContent, '独立窗口');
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
  // T-087 A1：图谱区块头与标题栏「读取」调同一个 renderMap，重复的「刷新」按钮已删，
  // 改为说明文字（此断言随 A1 的授权改动同步修改，不是静默放宽）。
  assert.doesNotMatch(agentJs, /graph-refresh/);
  assert.match(agentJs, /随上方「读取」一起更新/);
});

// ═══════════ T-087：按钮去重、键盘可达、读取防串与局部重排（按任务书只允许末尾追加）═══════════

const agentHtml = fs.readFileSync(path.join(repoRoot, 'src', 'renderer', 'agentmap.html'), 'utf8');

/*
 * T-087 的 mock DOM：与 test-agentmap-quota.js 同一套骨架，另外加两样：
 *   - classList：展开卡片要 toggle 'open'（quota 的卡片没有 detail，走不到这行）；
 *   - offsetWidth / offsetHeight 读取计数：局部重排断言要数 measure() 量了几个节点。
 * measure() 是全文件唯一读 offsetWidth / offsetHeight 的地方，计数即测量数。
 */
function makeAgentMapCounts() {
  return { widthReads: 0, heightReads: 0 };
}

function agentMapElement(counts, tag) {
  const el = {
    tagName: tag, value: '', id: '', type: '', className: '', title: '', textContent: '', hidden: false,
    disabled: false, children: [], listeners: {}, attrs: {}, style: {},
    addEventListener(name, callback) { (this.listeners[name] = this.listeners[name] || []).push(callback); },
    append(...kids) { for (const kid of kids) this.children.push(kid); },
    replaceChildren(...kids) { this.children = kids; },
    setAttribute(name, value) { this.attrs[name] = String(value); },
    getAttribute(name) { return this.attrs[name]; },
    remove() {}, select() {}, focus() {},
    classList: {
      add(...names) { for (const name of names) if (!el.className.split(/\s+/).includes(name)) el.className += ' ' + name; },
      remove(...names) { el.className = el.className.split(/\s+/).filter((name) => !names.includes(name)).join(' '); },
      toggle(name, force) {
        const has = el.className.split(/\s+/).includes(name);
        const want = force === undefined ? !has : !!force;
        if (want && !has) el.className += ' ' + name;
        if (!want && has) el.className = el.className.split(/\s+/).filter((part) => part !== name).join(' ');
      },
    },
  };
  Object.defineProperty(el, 'offsetWidth', { get() { counts.widthReads++; return 280; } });
  Object.defineProperty(el, 'offsetHeight', { get() { counts.heightReads++; return 60; } });
  return el;
}

// 跑真实的 agentmap.js：view 由调用方给定，read 可注入（请求序号守卫用）。
async function runAgentMap(view, options = {}) {
  const counts = options.counts || makeAgentMapCounts();
  const nodes = new Map();
  const query = (selector) => {
    if (!nodes.has(selector)) { const node = agentMapElement(counts, 'div'); node.id = selector.replace('#', ''); nodes.set(selector, node); }
    return nodes.get(selector);
  };
  const ctx = vm.createContext({
    document: {
      querySelector: query,
      createElement: (tag) => agentMapElement(counts, tag),
      createElementNS: (_ns, tag) => agentMapElement(counts, tag),
      addEventListener() {}, body: { append() {} }, fonts: { ready: Promise.resolve() },
    },
    localStorage: { getItem: () => '', setItem() {} },
    navigator: {},
    console,
    window: {
      pet: { invoke: async () => ({ project: '' }), on() {}, send() {} },
      addEventListener() {},
      projectPanel: { read: options.read || (async () => view) },
    },
  });
  vm.runInContext(agentJs, ctx);
  const walk = (node, out = []) => { out.push(node); for (const child of node.children || []) walk(child, out); return out; };
  return { nodes, walk, counts, ensure: query };
}

// 带一张可展开卡片的固定视图：root + 一个执行者，执行者名下两笔任务。
function t087View(extra) {
  return {
    name: 'Fixture',
    org: [
      { id: 'pm', title: 'Project manager', role: 'L1_pm', parentId: null },
      { id: 'ex1', title: 'Executor A', role: 'L3_executor', parentId: 'pm' },
    ],
    tickets: [
      { id: 'T-1', title: 'Task one', status: 'working', nodeId: 'ex1', assignment: { workerId: 'w1' } },
      { id: 'T-2', title: 'Task two', status: 'done', nodeId: 'ex1', assignment: null },
    ],
    attention: [], engagements: [], inFlight: [],
    quota: { sources: [], at: null }, hosts: [], reroutes: [], reception: [],
    ...(extra || {}),
  };
}

test('T-087 buttons: one read action first, no duplicate graph refresh, labelled root and status meta', () => {
  // E1 按钮去重：#graph-refresh 在源码与页面里都不存在；主操作两个按钮都在且「读取」在前。
  assert.doesNotMatch(agentJs, /graph-refresh/);
  assert.doesNotMatch(agentHtml, /graph-refresh/);
  assert.match(agentHtml, /<button id="map-read" type="button">读取<\/button>/);
  assert.match(agentHtml, /<button id="map-detect" type="button">自动识别当前项目<\/button>/);
  const readPos = agentHtml.indexOf('id="map-read"');
  const detectPos = agentHtml.indexOf('id="map-detect"');
  assert.ok(readPos >= 0 && detectPos > readPos, '主操作「读取」必须在「自动识别当前项目」之前（DOM 顺序）');
  // 删除后区块头放说明文字，不留第二个按钮。
  assert.match(agentJs, /sect-note/);
  assert.match(agentJs, /随上方「读取」一起更新/);
  // E2 主操作唯一：强调样式（实底主色）只出现在 #map-read 一处，#map-detect 没有专属规则。
  assert.match(agentHtml, /#map-read \{ background: var\(--line\); border-color: var\(--line\); color: var\(--color-surface\); font-weight: 700; \}/);
  assert.doesNotMatch(agentHtml, /#map-detect\s*\{/);
  assert.equal((agentHtml.match(/background: var\(--line\)/g) || []).length, 1, '强调背景全页只此一处');
  // E5 可访问名称：根目录输入框有 label，读取结果区是 live region。
  assert.match(agentHtml, /id="map-root"[^>]*aria-label="项目目录的完整路径"/);
  assert.match(agentHtml, /id="map-meta"[^>]*role="status"/);
});

test('T-087 cached graph is announced in meta and section head, with an inert force-reload affordance', async () => {
  // E3 缓存可见：cached: true 时 #map-meta 与图谱区块头都要写明「缓存、未重新读取 git」。
  const gitGraph = {
    branches: [{ name: 'main', taskId: null }, { name: 'task/T-087', taskId: 'T-087' }],
    branchCount: 2, truncated: false, totalBranches: 2,
    commits: [commit('g1', ['g2']), commit('g2', [])],
    commitCount: 2, commitTruncated: false, maxCount: 500,
    generatedAt: Date.now(), cached: true,
  };
  const cached = await runAgentMap(t087View({ gitGraph }));
  cached.nodes.get('#map-root').value = 'D:/fixture';
  await cached.nodes.get('#map-read').listeners.click[0]();
  assert.match(cached.nodes.get('#map-meta').textContent, /图谱为 60 秒内缓存，未重新读取 git/, '#map-meta 必须写明读到的是缓存');
  const graphNodes = cached.walk(cached.nodes.get('#graph-view'));
  assert.ok(graphNodes.some((node) => /图谱为 60 秒内缓存，未重新读取 git/.test(node.textContent)), '图谱区块头也必须写明缓存');
  const force = graphNodes.find((node) => node.id === 'graph-force');
  assert.ok(force, '缓存命中时要有「强制重读」的可见入口');
  assert.equal(force.disabled, false, '强制重读已接 force 通道，按钮不再是禁用态');
  assert.match(String(force.attrs['aria-label']), /强制重读/, '可访问名称表达强制重读');
  // 未命中缓存：不写缓存文案，也不出「强制重读」。
  const fresh = await runAgentMap(t087View({ gitGraph: { ...gitGraph, cached: false } }));
  fresh.nodes.get('#map-root').value = 'D:/fixture';
  await fresh.nodes.get('#map-read').listeners.click[0]();
  const freshText = fresh.walk(fresh.nodes.get('#graph-view')).map((node) => node.textContent).join('|');
  assert.doesNotMatch(freshText, /未重新读取 git/);
  assert.ok(!fresh.walk(fresh.nodes.get('#graph-view')).some((node) => node.id === 'graph-force'), '非缓存态不得出现强制重读入口');
  assert.doesNotMatch(fresh.nodes.get('#map-meta').textContent, /未重新读取 git/);
});

test('T-087 agent node cards are keyboard-reachable buttons with a name and Enter/Space parity', async () => {
  // E4 + B 节：.mm-node 补 role/tabindex/可访问名称，Enter、Space 与 click 行为一致。
  const run = await runAgentMap(t087View());
  run.nodes.get('#map-root').value = 'D:/fixture';
  await run.nodes.get('#map-read').listeners.click[0]();
  const cards = run.walk(run.nodes.get('#map-view')).filter((node) => String(node.className).split(/\s+/).includes('mm-node'));
  assert.ok(cards.length >= 2, 'root 与执行者两张卡片都要渲染');
  const toggleCards = cards.filter((node) => String(node.className).split(/\s+/).includes('mm-toggle'));
  assert.equal(toggleCards.length, 1, '只有带任务详情的卡片是可展开按钮，root 空卡片不抢键盘焦点');
  const card = toggleCards[0];
  assert.equal(card.attrs.role, 'button', '.mm-node 必须是按钮语义');
  assert.equal(card.attrs.tabindex, '0', '.mm-node 必须可被 Tab 走到');
  assert.match(String(card.attrs['aria-label']), /Executor A/, '可访问名称来自卡片标题');
  assert.match(String(card.attrs['aria-label']), /2 项任务/, '可访问名称带任务数');
  assert.match(String(card.attrs['aria-label']), /回车或空格/, '可访问名称说明键盘操作');
  assert.equal(card.attrs['aria-expanded'], 'false');
  const detail = card.children.find((node) => String(node.className).split(/\s+/).includes('mm-detail'));
  assert.ok(detail, '卡片里要有可展开的任务详情');
  assert.equal(detail.hidden, true);
  const click = () => { for (const callback of card.listeners.click || []) callback(); };
  const press = (key) => { for (const callback of card.listeners.keydown || []) callback({ key, preventDefault() {} }); };
  click();
  assert.equal(detail.hidden, false, 'click 展开');
  assert.equal(card.attrs['aria-expanded'], 'true');
  click();
  assert.equal(detail.hidden, true, 'click 收起');
  assert.equal(card.attrs['aria-expanded'], 'false');
  for (const key of ['Enter', ' ']) {
    press(key);
    assert.equal(detail.hidden, false, `${key === ' ' ? 'Space' : key} 与 click 一样展开`);
    assert.equal(card.attrs['aria-expanded'], 'true');
    press(key);
    assert.equal(detail.hidden, true, `${key === ' ' ? 'Space' : key} 与 click 一样收起`);
    assert.equal(card.attrs['aria-expanded'], 'false');
  }
  press('a');
  assert.equal(detail.hidden, true, '非 Enter/Space 的按键不触发展开');
});

test('T-087 rapid reads: stale response never overwrites the newer one and hosts stay non-blank mid-read', async () => {
  // E6 请求序号守卫 + E7 不清空闪烁：第一次读取挂起、第二次立即返回，旧响应落地时必须被丢弃。
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  let releaseFirst;
  const firstRead = new Promise((resolve) => { releaseFirst = () => resolve(t087View({ name: 'OLD' })); });
  let calls = 0;
  const read = async () => { calls++; return calls === 1 ? firstRead : t087View({ name: 'NEW' }); };
  const run = await runAgentMap(null, { read });
  const meta = run.ensure('#map-meta');
  run.nodes.get('#map-root').value = 'D:/fixture';
  for (const selector of ['#map-view', '#live-view', '#graph-view', '#quota-view', '#reception-view']) {
    const sentinel = agentMapElement(makeAgentMapCounts(), 'p');
    sentinel.textContent = 'sentinel';
    run.ensure(selector).append(sentinel);
  }
  const first = run.nodes.get('#map-read').listeners.click[0]();
  await flush();
  assert.match(meta.textContent, /正在读取控制面/, '读取进度写进 role=status 的 #map-meta');
  assert.equal(run.nodes.get('#map-view').attrs['aria-busy'], 'true', '读取期间容器要标 aria-busy');
  for (const selector of ['#map-view', '#live-view', '#graph-view', '#quota-view', '#reception-view']) {
    assert.ok(run.nodes.get(selector).children.length > 0, `读取挂起期间 ${selector} 不得被清空（不闪白）`);
  }
  await run.nodes.get('#map-read').listeners.click[0]();
  await flush();
  assert.match(meta.textContent, /NEW/, '第二次（新）请求的结果先落地');
  assert.equal(run.nodes.get('#map-view').attrs['aria-busy'], 'false', '最新请求完成后解除 aria-busy');
  releaseFirst();
  await firstRead;
  await flush();
  assert.match(meta.textContent, /NEW/, '先发后到的旧响应不得覆盖新结果');
  assert.doesNotMatch(meta.textContent, /OLD/);
  assert.ok(!run.walk(run.nodes.get('#map-view')).some((node) => node.textContent === 'OLD'), '旧视图不得被渲染进任何容器');
});

test('T-087 expanding one card remeasures only that card, links are updated in place', async () => {
  // E8 + C 节：展开只重测被标记的卡片（measure 读取节点数 < 全部节点数），连线不再整块重建。
  const counts = makeAgentMapCounts();
  const run = await runAgentMap(t087View(), { counts });
  run.nodes.get('#map-root').value = 'D:/fixture';
  await run.nodes.get('#map-read').listeners.click[0]();
  const totalNodes = 2; // root + ex1（无 stray）
  assert.equal(counts.widthReads, totalNodes, '首次渲染全量测量一遍（每节点一次 offsetWidth）');
  const card = run.walk(run.nodes.get('#map-view'))
    .find((node) => String(node.className).split(/\s+/).includes('mm-toggle'));
  assert.ok(card, '要有可展开卡片');
  const before = counts.widthReads;
  for (const callback of card.listeners.click || []) callback();
  const delta = counts.widthReads - before;
  assert.ok(delta >= 1, '展开后至少要重测被展开的那张卡片');
  assert.ok(delta < totalNodes, `局部重排：展开只重测被标记的卡片（实测 ${delta} < 全部 ${totalNodes}）`);
  assert.doesNotMatch(agentJs, /svg\.replaceChildren\(\)/, '连线不再整块 replaceChildren 重建');
  assert.match(agentJs, /function syncLinks/, '连线走增量同步');
});

test('T-087 scrolling collapses to at most two nested containers and never overflows horizontally', () => {
  // E9：整页滚动声明只有 4 处 —— main（第 1 层，y 滚 + x 隐藏）与 .mm-graph / .graph-scroll
  // （各是不同子树里的第 2 层）。mm-graph 在 #map-view、graph-scroll 在 #graph-view，互不嵌套，
  // 所以任何一条 DOM 路径上滚动容器最多两层。
  const decls = agentHtml.match(/overflow(?:-x|-y)?:\s*(?:auto|scroll)/g) || [];
  assert.equal(decls.length, 3, '会产生滚动的声明只有 main(y) / .mm-graph / .graph-scroll 三处');
  assert.match(agentHtml, /main \{[^}]*overflow-y: auto; overflow-x: hidden/);
  assert.match(agentHtml, /\.mm-graph \{[^}]*overflow: auto/);
  assert.match(agentHtml, /\.graph-scroll \{[^}]*overflow: auto/);
  assert.doesNotMatch(agentHtml, /#map-view \{[^}]*overflow/, '思维导图区不得再抢一层内嵌滚动');
  assert.doesNotMatch(agentHtml, /\.mm-wrap \{[^}]*overflow/, '思维导图包裹层不得再滚');
  // 横向不溢出：内层容器都限宽 100%，main 直接隐藏横向滚动（T-077 的断言也在守这条）。
  assert.match(agentHtml, /\.mm-graph \{[^}]*max-width: 100%/);
  assert.match(agentHtml, /\.graph-scroll \{[^}]*max-width: 100%/);
});

test('T-087 adds no infinite animations, no bare colors and no timers beyond the manual-read page', () => {
  // E10 零回退：常驻定时器由既有断言守住（agentJs 不含 setInterval / setTimeout）；这里守视觉与占用。
  assert.doesNotMatch(agentHtml, /infinite/);
  assert.doesNotMatch(agentJs, /infinite/);
  assert.doesNotMatch(agentHtml, /backdrop-filter|will-change/);
  // 零裸色值：全页无十六进制色值、无 rgba()/rgb() 字面量（全部走 tokens.css 令牌或 color-mix 令牌）。
  assert.doesNotMatch(agentHtml, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(agentHtml, /\brgba?\(/);
  // 本轮新增的键盘可达样式走令牌焦点环，不另起炉灶。
  assert.match(agentHtml, /\.mm-node:focus-visible \{ outline: 2px solid var\(--color-text\); outline-offset: 2px; \}/);
  assert.match(agentHtml, /\.mm-node\.mm-toggle \{ cursor: pointer; \}/);
  // 字号令牌：能走令牌的都走了（10px → --font-size-2xs）；14px / 15px 令牌缺失，
  // 按任务书「令牌缺失时先报告，不要新造令牌」保持字面量并已在回报中说明。
  assert.match(agentHtml, /\.mm-ring text \{ font: 700 var\(--font-size-2xs\) var\(--font-sans\);/);
});

test('T-095 agent map read and force-reload entries pass force: true', async () => {
  const reads = [];
  const gitGraph = {
    branches: [{ name: 'main', taskId: null }, { name: 'task/T-095', taskId: 'T-095' }],
    branchCount: 2, truncated: false, totalBranches: 2,
    commits: [commit('h1', ['h2']), commit('h2', [])],
    commitCount: 2, commitTruncated: false, maxCount: 500,
    generatedAt: Date.now(), cached: true,
  };
  const view = t087View({ gitGraph });
  const run = await runAgentMap(view, { read: async (root, options) => { reads.push({ root, options }); return view; } });
  run.nodes.get('#map-root').value = 'D:/fixture';
  // 「读取」是用户明确的刷新类入口：传 force。
  await run.nodes.get('#map-read').listeners.click[0]();
  let last = reads.at(-1);
  assert.equal(last.root, 'D:/fixture');
  assert.ok(last.options, '读取按钮要传 options');
  assert.equal(last.options.force, true, '读取按钮传 force: true');
  // 缓存命中时出现「强制重读」，点击同样传 force。
  const force = run.walk(run.nodes.get('#graph-view')).find((node) => node.id === 'graph-force');
  assert.ok(force, '缓存命中时要有强制重读入口');
  await force.listeners.click[0]();
  last = reads.at(-1);
  assert.equal(last.root, 'D:/fixture');
  assert.ok(last.options, '强制重读要传 options');
  assert.equal(last.options.force, true, '强制重读传 force: true');
});

// ═══════════ T-096：思维导图首帧在挂载前量尺寸 → 叶子节点重叠回归 ═══════════

/*
 * 回归桩：offsetWidth / offsetHeight 只在元素「已连入文档」（isConnected）时返回非零值，
 * 模拟真实浏览器里「挂载前 offsetHeight 恒为 0」的行为。挂载 = 祖先链最终被塞进 #map-view。
 * 用同一套真实 agentmap.js 渲染代码驱动，断言叶子节点的纵向间距 = 实测高度 + SIB_GAP（18px）。
 * 修复前的代码首帧量到 0 高，间距只剩 18px（节点两两重叠），此断言必红。
 */
function agentMapConnectedElement(tag, counts) {
  const el = {
    tagName: tag, value: '', id: '', type: '', className: '', title: '', textContent: '', hidden: false,
    disabled: false, isConnected: false, children: [], listeners: {}, attrs: {}, style: {},
    addEventListener(name, callback) { (this.listeners[name] = this.listeners[name] || []).push(callback); },
    append(...kids) { for (const kid of kids) this.children.push(kid); this.syncConnected(); },
    replaceChildren(...kids) { this.children = kids; this.syncConnected(); },
    setAttribute(name, value) { this.attrs[name] = String(value); },
    getAttribute(name) { return this.attrs[name]; },
    remove() {}, select() {}, focus() {},
    classList: {
      add(...names) { for (const name of names) if (!el.className.split(/\s+/).includes(name)) el.className += ' ' + name; },
      remove(...names) { el.className = el.className.split(/\s+/).filter((name) => !names.includes(name)).join(' '); },
      toggle(name, force) {
        const has = el.className.split(/\s+/).includes(name);
        const want = force === undefined ? !has : !!force;
        if (want && !has) el.className += ' ' + name;
        if (!want && has) el.className = el.className.split(/\s+/).filter((part) => part !== name).join(' ');
      },
    },
    syncConnected() {
      for (const kid of this.children || []) {
        if (!kid || typeof kid !== 'object') continue;   // 文本节点（如「图例 · 」）没有 isConnected
        kid.isConnected = this.isConnected;
        if (typeof kid.syncConnected === 'function') kid.syncConnected();
      }
    },
  };
  Object.defineProperty(el, 'offsetWidth', { get() { counts.widthReads++; return el.isConnected ? 280 : 0; } });
  Object.defineProperty(el, 'offsetHeight', { get() { counts.heightReads++; return el.isConnected ? 60 : 0; } });
  return el;
}

async function runAgentMapConnected(view) {
  const counts = { widthReads: 0, heightReads: 0 };
  const nodes = new Map();
  const query = (selector) => {
    if (!nodes.has(selector)) {
      const node = agentMapConnectedElement('div', counts);
      node.id = selector.replace('#', '');
      node.isConnected = true;   // 页面里已存在的容器元素，视为已连入文档
      nodes.set(selector, node);
    }
    return nodes.get(selector);
  };
  const ctx = vm.createContext({
    document: {
      querySelector: query,
      createElement: (tag) => agentMapConnectedElement(tag, counts),
      createElementNS: (_ns, tag) => agentMapConnectedElement(tag, counts),
      addEventListener() {}, body: { append() {} }, fonts: { ready: Promise.resolve() },
    },
    localStorage: { getItem: () => '', setItem() {} },
    navigator: {},
    console,
    window: {
      pet: { invoke: async () => ({ project: '' }), on() {}, send() {} },
      addEventListener() {},
      projectPanel: { read: async () => view },
    },
  });
  vm.runInContext(agentJs, ctx);
  const walk = (node, out = []) => { out.push(node); for (const child of node.children || []) walk(child, out); return out; };
  return { nodes, walk, counts };
}

test('T-096 first full measure happens after mount so leaf cards do not overlap', async () => {
  // root + 两个执行者叶子，都在同一列（depth 1），纵向依次摆放，能暴露「首帧 0 高 → 只隔 18px」的回归。
  const view = t087View({
    org: [
      { id: 'pm', title: 'Project manager', role: 'L1_pm', parentId: null },
      { id: 'ex1', title: 'Executor A', role: 'L3_executor', parentId: 'pm' },
      { id: 'ex2', title: 'Executor B', role: 'L3_executor', parentId: 'pm' },
    ],
    tickets: [
      { id: 'T-1', title: 'Task one', status: 'working', nodeId: 'ex1', assignment: { workerId: 'w1' } },
      { id: 'T-2', title: 'Task two', status: 'done', nodeId: 'ex2', assignment: null },
    ],
  });
  const run = await runAgentMapConnected(view);
  run.nodes.get('#map-root').value = 'D:/fixture';
  await run.nodes.get('#map-read').listeners.click[0]();
  const cards = run.walk(run.nodes.get('#map-view'))
    .filter((node) => String(node.className).split(/\s+/).includes('mm-node')
      && !String(node.className).split(/\s+/).includes('root'));
  const titleOf = (card) => {
    const head = (card.children || []).find((child) => String(child.className).split(/\s+/).includes('mm-head'));
    const title = (head?.children || []).find((child) => String(child.className).split(/\s+/).includes('mm-title'));
    return title ? title.textContent : '';
  };
  const a = cards.find((card) => titleOf(card) === 'Executor A');
  const b = cards.find((card) => titleOf(card) === 'Executor B');
  assert.ok(a && b, '两个执行者叶子卡片都要渲染');
  const topA = parseInt(a.style.top, 10);
  const topB = parseInt(b.style.top, 10);
  assert.ok(Number.isFinite(topA) && Number.isFinite(topB), '叶子卡片要有纵向位置');
  // 叶子间距 = 实测高度(60) + SIB_GAP(18)；修复前首帧量到 0 高，这里只会是 18。
  assert.equal(topB - topA, 60 + 18, '叶子节点间距必须是实测高度加兄弟间距，证明挂载后全量重测生效');
  // 首帧量 0 + 挂载后补测：每个节点至少量了两次高度，证明补测真的发生了。
  assert.ok(run.counts.heightReads >= 2 * 3, '首帧与挂载后补测都要读 offsetHeight（节点数 × 2）');
});

// ═══════════ T-099：连线层定位只命中 .mm-graph 的直接子 svg，不误伤卡片内进度环 ═══════════

test('T-099 link layer selector only targets the direct svg child so the root ring stays inline', () => {
  // 连线的 svg 由 agentsGraph() 直接 append 到 .mm-graph；写成后代选择器会连卡片里
  // rootRing() 的 <svg class="mm-ring"> 一起绝对定位到卡片左上角，压住头像。
  assert.match(
    agentHtml,
    /\.mm-graph > svg \{ position: absolute; top: 0; left: 0; pointer-events: none; \}/,
    '连线层定位必须收窄为直接子元素 .mm-graph > svg',
  );
  assert.doesNotMatch(
    agentHtml,
    /\.mm-graph svg \{/,
    '不得再保留 .mm-graph svg { 定位规则（会误伤卡片内的 .mm-ring）',
  );
});

