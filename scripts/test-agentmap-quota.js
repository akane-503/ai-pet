'use strict';
/*
 * T-077 Agent 架构页：额度用尽与转接、任务接收情况（纯 node，不起 Electron）
 *
 * 覆盖：
 *   1. exhausted 判定：usedPercent 为 null / 94 / 95 / 100 / 0 各一例。
 *   2. 控制面文件缺失 / 损坏 / 空文件时，quota / hosts / reroutes / reception 都返回空结构，
 *      且 readProjectStatus 不抛。
 *   3. 排序：待验收 / 阻塞 / 待仲裁排在已完成之前，其余按任务号。
 *   4. 缓存：同一 key 两次读取不重复读文件（可注入的读取计数 spy）。
 *   5. 只读性：实现里不出现写控制面的调用（源码契约）。
 *   6. 渲染层：两个新区的容器存在、空态有文案、不轮询、零裸色值。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const projectStatus = require('../src/main/project-status');
const {
  readControlExtras, buildQuota, buildHosts, buildReroutes, buildReception, sortReception,
  isQuotaExhausted, setControlExtrasDeps, resetControlExtrasCache,
  EXTRAS_CACHE_MS, QUOTA_EXHAUSTED_PERCENT, HUMAN_STATUSES,
} = projectStatus;

const repoRoot = path.join(__dirname, '..');
const statusSource = fs.readFileSync(path.join(repoRoot, 'src', 'main', 'project-status.js'), 'utf8');
const agentJs = fs.readFileSync(path.join(repoRoot, 'src', 'renderer', 'agentmap.js'), 'utf8');
const agentHtml = fs.readFileSync(path.join(repoRoot, 'src', 'renderer', 'agentmap.html'), 'utf8');

// 一个最小的 legacy 控制面：只有 .team/local/board.json，走 readLegacyProject 分支。
function fixture(t, files) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-quota-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const root = path.join(folder, 'proj');
  fs.mkdirSync(path.join(root, '.team', 'local'), { recursive: true });
  for (const [name, content] of Object.entries(files || {})) {
    const file = path.join(root, '.team', ...name.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  if (!('local/board.json' in (files || {}))) {
    fs.writeFileSync(path.join(root, '.team', 'local', 'board.json'), JSON.stringify({ tasks: {} }));
  }
  return root;
}

test('exhausted is decided by usedPercent >= 95 and never by a missing sample', () => {
  assert.equal(QUOTA_EXHAUSTED_PERCENT, 99);
  assert.equal(isQuotaExhausted(null), false, 'null 不算用尽');
  assert.equal(isQuotaExhausted(94), false, '94% 不算用尽');
  assert.equal(isQuotaExhausted(95), false);
  assert.equal(isQuotaExhausted(99), true, '剩余 1% 已不可用');
  assert.equal(isQuotaExhausted(100), true, '100% 算用尽');
  assert.equal(isQuotaExhausted(0), false, '0% 不算用尽');
  // 非数字一律不当成用尽，避免脏样本把源标红。
  assert.equal(isQuotaExhausted(undefined), false);
  assert.equal(isQuotaExhausted('100'), false);
  assert.equal(isQuotaExhausted(NaN), false);
});

test('quota keeps the newest sample per source and flags exhausted ones', () => {
  const quota = buildQuota({ samples: [
    { source: 'codex', at: 1000, usedPercent: 40, resetAt: 5000, balance: 0, currency: null },
    { source: 'codex', at: 3000, usedPercent: 100, resetAt: 9000, balance: 0, currency: null },
    { source: 'cursor', at: 2000, usedPercent: 95, resetAt: 7000, balance: 1.5, currency: 'USD' },
    { source: 'deepseek', at: 2500, usedPercent: null, resetAt: null, balance: 68.71, currency: 'CNY' },
    { source: '', at: 9999, usedPercent: 100 },
    null,
  ] });
  assert.equal(quota.sources.length, 3, '空 source 与脏样本都要丢掉');
  assert.deepEqual(quota.sources.map((item) => item.source), ['codex', 'cursor', 'deepseek'], '用尽的排前面，其余按名字');
  const codex = quota.sources.find((item) => item.source === 'codex');
  assert.equal(codex.usedPercent, 100, '同一源必须取 at 最新的那条');
  assert.equal(codex.resetAt, 9000);
  assert.equal(codex.exhausted, true);
  assert.equal(quota.sources[0].exhausted, true);
  assert.equal(quota.sources.find((item) => item.source === 'deepseek').exhausted, false);
  assert.equal(quota.sources.find((item) => item.source === 'deepseek').balance, 68.71);
  assert.equal(quota.at, 3000, 'at 取入选样本里最大的时间戳');
  // 形状：只这六个字段 + at。
  assert.deepEqual(Object.keys(codex).sort(), ['balance', 'currency', 'exhausted', 'resetAt', 'source', 'usedPercent']);
  // 没有样本时是空结构。
  assert.deepEqual(buildQuota(null), { sources: [], at: null });
  assert.deepEqual(buildQuota({}), { sources: [], at: null });
  assert.deepEqual(buildQuota({ samples: [] }), { sources: [], at: null });
  assert.deepEqual(buildQuota({ samples: 'oops' }), { sources: [], at: null });
});

test('hosts summary joins the quota verdict and keeps label, provider, parallel and price', () => {
  const quota = buildQuota({ samples: [
    { source: 'cursor', at: 1, usedPercent: 100 },
    { source: 'zhipu', at: 1, usedPercent: 12 },
  ] });
  const hosts = buildHosts({ hosts: {
    cursor: { label: 'Cursor', provider: 'cursor', parallel: 2, model: { id: 'cursor-auto', inPrice: 0, outPrice: 0, currency: 'USD', unit: '订阅' } },
    zcode: { label: 'Zcode（智谱 GLM）', provider: 'zhipu', parallel: 2 },
    broken: null,
  } }, quota);
  assert.deepEqual(hosts.map((host) => host.id), ['cursor', 'zcode'], '用尽的排前面，坏条目丢掉');
  assert.equal(hosts[0].label, 'Cursor');
  assert.equal(hosts[0].provider, 'cursor');
  assert.equal(hosts[0].parallel, 2);
  assert.equal(hosts[0].exhausted, true);
  assert.equal(hosts[0].quotaSource, 'cursor');
  assert.deepEqual(hosts[0].price, { model: 'cursor-auto', inPrice: 0, outPrice: 0, currency: 'USD', unit: '订阅' });
  assert.equal(hosts[1].exhausted, false, 'zcode 的额度源是 provider=zhipu');
  assert.equal(hosts[1].price, null, '没有 model 就没有单价');
  assert.deepEqual(buildHosts(null, quota), []);
  assert.deepEqual(buildHosts({ hosts: [] }, quota), []);
});

test('Antigravity 值守卡显示仍可用的模型池', () => {
  const { buildRail } = require('../src/main/charrail');
  const live = {
    host: 'antigravity', providerId: 'desktop-quota', providerType: 'antigravity', quotaMode: 'matched',
    snapshot: { ok: true, windows: [
      { pool: 'gemini', period: 'weekly', usedPercent: 99 },
      { pool: 'gemini', period: '5h', usedPercent: 10 },
      { pool: 'claude-gpt', period: 'weekly', usedPercent: 40 },
      { pool: 'claude-gpt', period: '5h', usedPercent: 5 },
    ] },
  };
  const [card] = buildRail({ runningHosts: [live.host], live }).entries;
  assert.equal(card.quota.state, 'ok');
  assert.match(card.quota.amountLabel, /Claude.*GPT/);
  assert.equal(card.quota.percent, null);
  assert.equal(card.quota.source, live.providerId);
});

test('reroutes expose task id, target host label, status and start / return times', () => {
  const hosts = { hosts: { codex: { label: 'Codex' }, dsh: { label: 'DSH（DeepSeek）' } } };
  const reroutes = buildReroutes(
    { items: [{ id: 'E-010', title: '新真相', taskId: 'T-100', status: 'in-progress', fromHost: 'cursor', toHost: 'codex',
      outbound: { at: '2026-12-04T01:00:00.000Z' } }] },
    { engagements: {
      'E-001': { id: 'E-001', title: '旧板记录', taskId: 'T-010', status: 'accepted', fromHost: 'cursor', toHost: 'codex',
        createdAt: '2026-11-05T01:49:24.177Z',
        history: [{ at: '2026-11-05T01:49:24.466Z', status: 'out' }, { at: '2026-11-05T01:49:42.379Z', status: 'delivered' }] },
      'E-003': { id: 'E-003', title: '没有交回', status: 'cancelled', fromHost: 'cursor', toHost: 'dsh' },
    } },
    hosts,
  );
  assert.deepEqual(reroutes.map((item) => item.id), ['E-001', 'E-003', 'E-010'], '按包号排序');
  const first = reroutes[0];
  assert.equal(first.taskId, 'T-010');
  assert.equal(first.toLabel, 'Codex', '目标宿主取 hosts.json 的 label');
  assert.equal(first.fromLabel, 'cursor', '未知宿主退回 id');
  assert.equal(first.status, 'accepted');
  assert.equal(first.startedAt, '2026-11-05T01:49:24.466Z', '开始时间取 history 的 out');
  assert.equal(first.returnedAt, '2026-11-05T01:49:42.379Z', '交回时间取 history 的 delivered');
  assert.equal(reroutes[1].returnedAt, '', '没交回就是空串');
  assert.equal(reroutes[2].toLabel, 'Codex');
  assert.deepEqual(buildReroutes(null, null, null), []);
  assert.deepEqual(buildReroutes({ items: 'oops' }, { engagements: 7 }, { hosts: 3 }), []);
});

test('reception exposes needsHuman, human acceptance, evidence, integration, blocker and arb', () => {
  const rows = buildReception({ tasks: {
    'T-1': { title: '要人验收', status: '待验收', needsHuman: true, evidence: [
      { at: '2026-12-01T00:00:00.000Z', head: 'abcdef1234567890', files: ['a.js', 'b.js'], exit: 0, command: 'npm test' },
    ], arb: 'ARB-001' },
    'T-2': { title: '已人工确认', status: '已完成', needsHuman: true, acceptedAt: '2026-12-02T00:00:00.000Z', acceptedBy: 'manager',
      integration: { mergeSha: '9876543210abcdef', gateExit: 0 } },
    'T-3': { title: '卡住了', status: '阻塞', blockedReason: '等裁决' },
  } });
  const byId = new Map(rows.map((row) => [row.id, row]));
  assert.equal(byId.get('T-1').needsHuman, true);
  assert.equal(byId.get('T-1').accepted, false);
  assert.equal(byId.get('T-1').waiting, true);
  assert.equal(byId.get('T-1').arb, 'ARB-001');
  assert.equal(byId.get('T-1').evidence.short, 'abcdef1', '提交号取短哈希');
  assert.equal(byId.get('T-1').evidence.files, 2, '改动文件数');
  assert.equal(byId.get('T-1').evidence.exit, 0);
  assert.equal(byId.get('T-2').accepted, true);
  assert.equal(byId.get('T-2').acceptedAt, '2026-12-02T00:00:00.000Z');
  assert.equal(byId.get('T-2').acceptedBy, 'manager');
  assert.equal(byId.get('T-2').waiting, false);
  assert.equal(byId.get('T-2').integration.short, '9876543');
  assert.equal(byId.get('T-2').integration.gateExit, 0);
  assert.equal(byId.get('T-3').blockedReason, '等裁决');
  assert.equal(byId.get('T-3').evidence, null, '没有 evidence[] 就是 null');
  assert.equal(byId.get('T-3').integration, null);
  // 数组形态的任务表也要能读。
  assert.equal(buildReception({ tasks: [{ id: 'T-9', title: '数组形态', status: '待认领' }] }).length, 1);
  assert.deepEqual(buildReception(null), []);
  assert.deepEqual(buildReception({}), []);
  assert.deepEqual(buildReception({ tasks: 'oops' }), []);
});

test('reception puts tasks that need a human first and the rest in task-id order', () => {
  assert.ok(HUMAN_STATUSES.has('待验收') && HUMAN_STATUSES.has('阻塞') && HUMAN_STATUSES.has('待仲裁'));
  const rows = buildReception({ tasks: {
    'T-10': { title: '做完了', status: '已完成' },
    'T-2': { title: '待验收', status: '待验收' },
    'T-30': { title: '也做完了', status: '已完成' },
    'T-3': { title: '待仲裁', status: '待仲裁' },
    'T-1': { title: '不用人管', status: '进行中' },
    'T-4': { title: '卡住', status: '阻塞' },
  } });
  assert.deepEqual(rows.map((row) => row.id), ['T-2', 'T-3', 'T-4', 'T-1', 'T-10', 'T-30']);
  assert.ok(rows.slice(0, 3).every((row) => row.attention));
  assert.ok(rows.slice(3).every((row) => !row.attention));
  // sortReception 是纯函数，不改入参顺序。
  const input = [{ id: 'T-9', attention: false }, { id: 'T-8', attention: true }];
  assert.deepEqual(sortReception(input).map((row) => row.id), ['T-8', 'T-9']);
  assert.deepEqual(input.map((row) => row.id), ['T-9', 'T-8']);
  // 关闭的任务即使 needsHuman 没被确认，也不再算「需要人处理」。
  const closed = buildReception({ tasks: { 'T-5': { title: '关了', status: '关闭', needsHuman: true } } });
  assert.equal(closed[0].waiting, true, '数据仍然如实反映没被人工确认');
  assert.equal(closed[0].attention, false, '但关闭的任务不再排到最前');
});

test('control-plane files that are missing, corrupt or empty degrade to empty structures', async (t) => {
  t.after(() => setControlExtrasDeps(null));
  resetControlExtrasCache();

  // 1) 完全缺失：只有 board.json。
  const bare = fixture(t, {});
  const bareExtras = await readControlExtras(bare);
  assert.deepEqual(bareExtras.quota, { sources: [], at: null });
  assert.deepEqual(bareExtras.hosts, []);
  assert.deepEqual(bareExtras.reroutes, []);
  assert.deepEqual(bareExtras.reception, []);
  const bareStatus = await projectStatus.readProjectStatus(bare);
  assert.equal(bareStatus.compatibility, 'legacy');
  assert.deepEqual(bareStatus.quota, { sources: [], at: null });
  assert.deepEqual(bareStatus.hosts, []);
  assert.deepEqual(bareStatus.reroutes, []);
  assert.deepEqual(bareStatus.reception, []);

  // 2) 损坏：三个文件都不是合法 json。
  resetControlExtrasCache();
  const corrupt = fixture(t, {
    'quota-history.json': '{ not json',
    'hosts.json': '<<',
    'engagements.json': '',
  });
  const corruptExtras = await readControlExtras(corrupt);
  assert.deepEqual(corruptExtras.quota, { sources: [], at: null });
  assert.deepEqual(corruptExtras.hosts, []);
  assert.deepEqual(corruptExtras.reroutes, []);
  assert.deepEqual(corruptExtras.reception, []);
  const corruptStatus = await projectStatus.readProjectStatus(corrupt);
  assert.deepEqual(corruptStatus.quota, { sources: [], at: null });
  assert.deepEqual(corruptStatus.reroutes, []);

  // 3) 空文件 / 空对象 / 类型不对。
  resetControlExtrasCache();
  const empty = fixture(t, {
    'quota-history.json': '',
    'hosts.json': '{}',
    'engagements.json': '{"items":[]}',
  });
  const emptyExtras = await readControlExtras(empty);
  assert.deepEqual(emptyExtras.quota, { sources: [], at: null });
  assert.deepEqual(emptyExtras.hosts, []);
  assert.deepEqual(emptyExtras.reroutes, []);

  // 4) 正常数据 + project:read 一起过一遍：既有字段一个都没动。
  resetControlExtrasCache();
  const good = fixture(t, {
    'quota-history.json': JSON.stringify({ samples: [{ source: 'cursor', at: 10, usedPercent: 100, resetAt: 20, balance: 0, currency: null }] }),
    'hosts.json': JSON.stringify({ hosts: { cursor: { label: 'Cursor', provider: 'cursor', parallel: 2 } } }),
    'local/board.json': JSON.stringify({ project: 'Fixture', tasks: {
      'T-1': { title: '在跑', status: '进行中', dispatched: true, dispatch: { branch: 'task/T-1', worktree: path.join(bare, 'wt') } },
      'T-2': { title: '等验收', status: '待验收', needsHuman: true, evidence: [{ head: 'aaaaaaabbbbbbb', files: ['x'], exit: 0 }] },
    } }),
  });
  const goodStatus = await projectStatus.readProjectStatus(good);
  assert.equal(goodStatus.quota.sources.length, 1);
  assert.equal(goodStatus.quota.sources[0].exhausted, true);
  assert.equal(goodStatus.hosts[0].exhausted, true);
  assert.deepEqual(goodStatus.reception.map((row) => row.id), ['T-2', 'T-1']);
  assert.equal(goodStatus.reception[0].waiting, true);
  // 只增不改：既有字段照旧。
  assert.equal(goodStatus.name, 'Fixture');
  assert.equal(goodStatus.tickets.length, 2);
  assert.equal(goodStatus.tickets[0].status, 'working');
  assert.ok(Array.isArray(goodStatus.inFlight));
  assert.ok('gitGraph' in goodStatus);
});

test('control extras cache serves the second read from memory and expires after 60 seconds', async (t) => {
  t.after(() => setControlExtrasDeps(null));
  const root = fixture(t, {
    'quota-history.json': JSON.stringify({ samples: [{ source: 'codex', at: 1, usedPercent: 99 }] }),
    'hosts.json': JSON.stringify({ hosts: { codex: { label: 'Codex', provider: 'codex' } } }),
    'engagements.json': JSON.stringify({ items: [] }),
  });
  let reads = 0;
  let clock = 1_000_000;
  const spy = async (file) => { reads++; return fs.promises.readFile(file, 'utf8'); };
  const now = () => clock;
  setControlExtrasDeps({ readFile: spy, now, reset: true });

  const first = await readControlExtras(root);
  assert.equal(first.quota.sources[0].exhausted, true);
  const afterFirst = reads;
  assert.equal(afterFirst, 4, '第一次必须真的读四个控制面文件：' + afterFirst);

  clock += 1000;
  const second = await readControlExtras(root);
  assert.equal(reads, afterFirst, '60 秒内同一 key 不得重复读文件');
  assert.equal(second.quota.sources[0].exhausted, true);

  clock += EXTRAS_CACHE_MS + 1;
  await readControlExtras(root);
  assert.ok(reads > afterFirst, '超过 60 秒缓存必须失效');

  // 不同 root 不共用缓存。
  const other = fixture(t, {});
  const before = reads;
  await readControlExtras(other);
  assert.ok(reads > before, '换了 root 必须重新读');
  assert.equal(EXTRAS_CACHE_MS, 60 * 1000);
});

test('project-status stays read-only: no control-plane writes anywhere in the module', () => {
  // 源码契约：整个模块不得出现任何写文件的调用。
  for (const pattern of [/\bwriteFile\b/, /\bappendFile\b/, /\bcreateWriteStream\b/, /\bcopyFile\b/,
    /\bmkdir\b/, /\brename\b/, /\bunlink\b/, /\brmSync\b/, /\brm\(/, /\btruncate\b/]) {
    assert.doesNotMatch(statusSource, pattern, 'project-status 不得写文件：' + pattern);
  }
  // 也不得触发任何 PM CLI 写子命令。
  assert.doesNotMatch(statusSource, /read\(\['(?:claim|submit|accept|integrate|reject|reopen|reroute|arbitrate|cr|dispatch|task)'\b/,
    'project-status 不得调用 PM CLI 写子命令');
  assert.match(statusSource, /read\(\['status', '--json'\]\)/, '只允许读 status');
  assert.match(statusSource, /read\(\['ticket', 'list'\]\)/, '只允许读 ticket list');
  // 新增读取只走 readFile，且失败一律降级。
  assert.match(statusSource, /async function readExtrasJson\(file\) \{/);
  assert.match(statusSource, /return JSON\.parse\(await extrasReadFile\(file\)\);/);
  assert.match(statusSource, /async function attachControlExtras\(root, view\) \{/);
  // 新字段只增不改：三个字段是追加赋值，没有覆盖既有字段。
  assert.match(statusSource, /view\.quota = extras\.quota;/);
  assert.match(statusSource, /view\.hosts = extras\.hosts;/);
  assert.match(statusSource, /view\.reroutes = extras\.reroutes;/);
  assert.match(statusSource, /view\.reception = extras\.reception;/);
  // 独立的缓存，不复用 T-079 的工作树缓存（两个缓存互不读写）。
  assert.match(statusSource, /const controlExtrasCache = new Map\(\);/);
  const extrasBody = (statusSource.match(/async function readControlExtras\(root\) \{[\s\S]*?\r?\n\}\r?\n/) || [''])[0];
  assert.ok(extrasBody, 'readControlExtras 没找到');
  assert.doesNotMatch(extrasBody, /treeHeadCache|treeDirtyCache|clearProjectStatusCache|describeWorktrees/,
    'T-077 的读取不得碰 T-079 的工作树缓存与函数');
  assert.match(extrasBody, /controlExtrasCache\.set\(key, \{ at: now, value \}\);/);
});

test('agent map page renders both new sections without polling', async () => {
  // 源码契约：容器、两个新区函数、随「刷新」更新、不新增定时器。
  assert.match(agentHtml, /<div id="quota-view"><\/div>/);
  assert.match(agentHtml, /<div id="reception-view"><\/div>/);
  assert.match(agentJs, /function quotaSection\(view\)/);
  assert.match(agentJs, /function receptionSection\(view\)/);
  assert.match(agentJs, /quotaHost\.replaceChildren\(quotaSection\(view\)\)/);
  assert.match(agentJs, /receptionHost\.replaceChildren\(receptionSection\(view\)\)/);
  assert.doesNotMatch(agentJs, /setInterval/);
  assert.doesNotMatch(agentJs, /setTimeout/);

  // 行为：在 mock DOM 里跑真实的 agentmap.js，两区都要出内容；空数据要有明确空态。
  const element = (tag) => ({
    tagName: tag, value: '', id: '', type: '', className: '', title: '', textContent: '', hidden: false,
    disabled: false, children: [], listeners: {}, attrs: {}, style: {}, offsetWidth: 280, offsetHeight: 60,
    addEventListener(name, callback) { (this.listeners[name] = this.listeners[name] || []).push(callback); },
    append(...kids) { for (const kid of kids) this.children.push(kid); },
    replaceChildren(...kids) { this.children = kids; },
    setAttribute(name, value) { this.attrs[name] = String(value); },
    getAttribute(name) { return this.attrs[name]; },
    remove() {}, select() {}, focus() {},
  });
  const holder = { view: null };
  const run = async (view) => {
    const nodes = new Map();
    const query = (selector) => {
      if (!nodes.has(selector)) { const node = element('div'); node.id = selector.replace('#', ''); nodes.set(selector, node); }
      return nodes.get(selector);
    };
    const ctx = vm.createContext({
      document: {
        querySelector: query, createElement: (tag) => element(tag), createElementNS: (_ns, tag) => element(tag),
        addEventListener() {}, body: { append() {} }, fonts: { ready: Promise.resolve() },
      },
      localStorage: { getItem: () => '', setItem() {} },
      navigator: {},
      console,
      window: {
        pet: { invoke: async () => ({ project: '' }), on() {}, send() {} },
        addEventListener() {},
        projectPanel: { read: async () => holder.view },
      },
    });
    vm.runInContext(agentJs, ctx);
    holder.view = view;
    query('#map-root').value = 'D:/fixture';
    await query('#map-read').listeners.click[0]();
    await new Promise((resolve) => setImmediate(resolve));
    const walk = (node, out = []) => { out.push(node); for (const child of node.children || []) walk(child, out); return out; };
    return { nodes, walk };
  };
  const base = { name: 'Fixture', org: [{ id: 'pm', title: 'PM', role: 'L1_pm', parentId: null }], tickets: [], attention: [], engagements: [], gitGraph: null, inFlight: [] };

  const full = await run({
    ...base,
    quota: { sources: [{ source: 'cursor', usedPercent: 100, resetAt: 1796460860000, balance: 0, currency: null, exhausted: true }], at: 1796321014502 },
    hosts: [{ id: 'cursor', label: 'Cursor', provider: 'cursor', parallel: 2, price: null, quotaSource: 'cursor', exhausted: true }],
    reroutes: [{ id: 'E-001', title: '转接记录', taskId: 'T-010', status: 'accepted', fromHost: 'cursor', fromLabel: 'Cursor', toHost: 'codex', toLabel: 'Codex', startedAt: '2026-11-05T01:49:24.466Z', returnedAt: '' }],
    reception: [{ id: 'T-2', title: '等验收', status: '待验收', needsHuman: true, accepted: false, acceptedAt: '', acceptedBy: '', waiting: true, attention: true,
      evidence: { head: 'abcdef1234', short: 'abcdef1', files: 2, exit: 0, at: '', command: 'npm test' }, integration: null, blockedReason: '', arb: 'ARB-001' }],
  });
  const quotaNodes = full.walk(full.nodes.get('#quota-view'));
  const receptionNodes = full.walk(full.nodes.get('#reception-view'));
  assert.ok(quotaNodes.some((node) => node.textContent === '额度与转接'), '额度与转接区标题缺失');
  assert.ok(receptionNodes.some((node) => node.textContent === '任务接收情况'), '任务接收情况区标题缺失');
  assert.ok(quotaNodes.some((node) => node.textContent === '上次不可用'), '额度历史必须按上次采样表述');
  assert.ok(quotaNodes.some((node) => /^重置 /.test(node.textContent)), '用尽的源必须带重置时间');
  assert.ok(quotaNodes.some((node) => String(node.className).includes('q-out')), '用尽的行要有醒目标记');
  assert.ok(quotaNodes.some((node) => node.textContent === 'Cursor → Codex' || /Cursor → Codex/.test(node.textContent)), '转接必须显示来源 → 目标宿主');
  assert.ok(receptionNodes.some((node) => node.textContent === '等人确认'), '等人确认必须显示出来');
  assert.ok(receptionNodes.some((node) => node.textContent === 'T-2'));
  assert.ok(receptionNodes.some((node) => /abcdef1/.test(node.textContent)), '证据提交号要显示');
  assert.ok(receptionNodes.some((node) => node.textContent === 'ARB-001'), '仲裁记录号要显示');
  assert.ok(receptionNodes.some((node) => String(node.className).includes('rc-attention')), '需要人处理的行要突出');

  // 空态：两个新区都要有明确文案，不留白。
  const empty = await run({ ...base, quota: { sources: [], at: null }, hosts: [], reroutes: [], reception: [] });
  const emptyQuota = empty.walk(empty.nodes.get('#quota-view')).map((node) => node.textContent).join('|');
  const emptyReception = empty.walk(empty.nodes.get('#reception-view')).map((node) => node.textContent).join('|');
  assert.match(emptyQuota, /暂无记录/);
  assert.match(emptyReception, /没有读到任务接收情况/);
});
