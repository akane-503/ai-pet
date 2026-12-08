'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { EventEmitter } = require('node:events');
const { JsonStore, deepMerge } = require('../src/main/config');
const { num, toEpochSec } = require('../src/main/providers/util');
const { dueCharacters } = require('../src/main/quips');
const activity = require('../src/main/activity');
const capabilityStubs = (enabled) => ({
  canUseHandoff: () => enabled,
  canUsePm: () => enabled,
  canUseModelApi: () => enabled,
  liveCapabilities: () => ({ handoff: enabled, pm: enabled, modelApi: enabled }),
});
const { isRelay, relayMetric, quotaWindows, windowUnavailable, walletIdentity } = require('../src/shared/usage');
const harnessKind = require('../src/shared/harness-kind');

// T-141：activity.detect 收不到 qoder agent 时会兜底扫真实 ~/.qoder-cn/projects，
// 宿主正在用的 Qoder 会话会混进 det，测试结果随本机状态漂移。
// 凡是在测试里调 detect 的地方都传入一个临时空 projects 目录覆盖预置目录。
const isolatedQoder = (projects) => {
  fs.mkdirSync(projects, { recursive: true });
  return { id: 'qoder', dir: projects };
};

test('project panel reads a selected workspace through the trusted CLI', async (t) => {
  const { readProjectStatus } = require('../src/main/project-status');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-project-'));
  const root = path.join(folder, 'sample project');
  const cli = path.join(folder, 'team.cjs');
  const previous = process.env.TEAM_PM_CLI;
  t.after(() => {
    if (previous === undefined) delete process.env.TEAM_PM_CLI;
    else process.env.TEAM_PM_CLI = previous;
    fs.rmSync(folder, { recursive: true, force: true });
  });
  fs.mkdirSync(path.join(root, '.team'), { recursive: true });
  fs.writeFileSync(cli, `
    const [command, flag] = process.argv.slice(2);
    if (command === 'status' && flag === '--json') {
      console.log(JSON.stringify({ schemaVersion: 1,
        repo: { name: 'sample project', root: process.cwd() },
        org: [{ id: 'pm', title: 'PM', role: 'L1_pm', parentId: null }],
        personQueue: [{ id: 'T-1', kind: 'ask-sponsor', summary: 'Confirm' }],
        engagements: [
          { id: 'E-1', title: 'Active', host: 'codex', state: 'in_progress' },
          { id: 'E-2', title: 'Closed', state: 'accepted' },
        ],
      }));
    } else if (command === 'ticket' && flag === 'list') {
      console.log(JSON.stringify({ tickets: [{ id: 'T-1', title: 'Task', status: 'assigned', nodeId: 'pm',
        assignment: { workerId: 'worker-1', sessionLabel: 'Implement', token: 'private-token' }, private: 'omitted' }] }));
    } else process.exit(2);
  `);
  process.env.TEAM_PM_CLI = cli;
  const status = await readProjectStatus(root);
  assert.equal(status.name, 'sample project');
  assert.equal(status.tickets[0].assignment.workerId, 'worker-1');
  assert.equal(status.tickets[0].assignment.sessionLabel, 'Implement');
  assert.equal(status.tickets[0].nodeId, 'pm');
  assert.equal(status.org[0].role, 'L1_pm');
  assert.ok(!JSON.stringify(status).includes('private-token'));
  assert.ok(!JSON.stringify(status).includes('omitted'));
  assert.equal(status.attention[0].summary, 'Confirm');
  assert.deepEqual(status.engagements.map(({ id }) => id), ['E-1']);
  await assert.rejects(readProjectStatus('relative'), /完整目录路径/);
  await assert.rejects(readProjectStatus(folder), /没有可读取的 .team/);
  fs.writeFileSync(cli, `console.log(JSON.stringify({ schemaVersion: 1, repo: { root: process.cwd() + '/.team' } }));`);
  await assert.rejects(readProjectStatus(root), /无法读取项目状态/);
});

test('project panel resolves worktrees to their PM control checkout and identifies legacy state', async (t) => {
  const { execFileSync } = require('node:child_process');
  const { readProjectStatus, clearProjectStatusCache } = require('../src/main/project-status');
  try { execFileSync('git', ['--version'], { stdio: 'ignore', windowsHide: true }); }
  catch { t.skip('Git is unavailable'); return; }
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-worktrees-'));
  const root = path.join(folder, 'control');
  const tree = path.join(folder, 'task branch');
  const cli = path.join(folder, 'team.cjs');
  const previous = process.env.TEAM_PM_CLI;
  t.after(() => {
    if (previous === undefined) delete process.env.TEAM_PM_CLI;
    else process.env.TEAM_PM_CLI = previous;
    fs.rmSync(folder, { recursive: true, force: true });
  });
  function git(...args) {
    return execFileSync('git', args, { encoding: 'utf8', stdio: 'pipe', windowsHide: true });
  }
  git('init', '-q', root);
  git('-C', root, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'fixture');
  git('-C', root, 'worktree', 'add', '-q', '-b', 'feature', tree);
  fs.mkdirSync(path.join(root, '.team'));
  fs.writeFileSync(cli, `
    console.log(JSON.stringify(process.argv[2] === 'status'
      ? { schemaVersion: 1, repo: { name: 'control', root: process.cwd() }, personQueue: [], engagements: [] }
      : { tickets: [{ id: 'T-1', title: 'Task', status: 'done' }] }));
  `);
  process.env.TEAM_PM_CLI = cli;
  const status = await readProjectStatus(tree);
  // GitHub 的临时目录会给出 8.3 短名，realpath 的两种实现不一定返回同一串。
  assert.equal(fs.realpathSync.native(status.root), fs.realpathSync.native(root));
  assert.equal(fs.realpathSync.native(status.currentRoot), fs.realpathSync.native(tree));
  assert.equal(status.worktrees.length, 2);
  assert.equal(status.worktrees.find((item) => item.current).branch, 'feature');
  assert.equal(status.tickets[0].status, 'done');

  fs.mkdirSync(path.join(root, '.team', 'local'));
  fs.writeFileSync(path.join(root, '.team', 'local', 'board.json'), JSON.stringify({ tasks: { 'T-1': {
    title: 'Legacy Task', module: 'renderer', status: '进行中', dispatched: true,
    sessionName: 'Legacy session', sessionId: '/root/legacy',
    dispatch: { worktree: tree, branch: 'feature' },
    claim: { owner: 'private-owner', expiresAt: Date.now() + 60000 },
    evidence: [{ head: '12345678', exit: 0, at: '2026-11-07T00:00:00Z' }],
    tokenHash: 'private-hash', token: 'private-token',
  } } }));
  fs.writeFileSync(cli, 'throw new Error("Legacy data must not be read by the modern CLI")');
  fs.writeFileSync(path.join(tree, 'leftover.txt'), 'uncommitted');
  // T-079：per-tree 事实有 5 分钟缓存；上一轮 readProjectStatus 已经缓存过这两棵树，
  // 这里要看刚写进去的未提交改动，按新契约先清缓存（断言本身不变）。
  clearProjectStatusCache();
  const legacy = await readProjectStatus(tree);
  assert.equal(legacy.compatibility, 'legacy');
  assert.equal(legacy.worktrees.length, 2);
  assert.equal(legacy.tickets[0].id, 'T-1');
  assert.equal(legacy.tickets[0].status, 'working');
  assert.equal(legacy.tickets[0].assignment.sessionLabel, 'Legacy session');
  assert.equal(legacy.tickets[0].assignment.sessionId, '/root/legacy');
  assert.equal(legacy.tickets[0].assignment.worktreeRegistered, true);
  assert.equal(legacy.tickets[0].assignment.workerId, '');
  assert.equal(legacy.tickets[0].lease.active, true);
  assert.equal(legacy.tickets[0].evidence.exit, 0);
  assert.ok(!JSON.stringify(legacy).includes('private-'));
  // 工作树可视化数据：HEAD、未提交改动数、任务挂载
  assert.ok(legacy.worktrees.every((item) => /^[0-9a-f]{7,12}$/.test(item.head) && typeof item.dirty === 'number' && !item.dirtyUnknown));
  const mounted = legacy.worktrees.find((item) => item.task);
  assert.ok(mounted.dirty >= 1);
  assert.equal(mounted.task.id, 'T-1');
  assert.equal(mounted.task.title, 'Legacy Task');
  assert.equal(mounted.task.status, 'working');
  assert.ok(legacy.worktrees.filter((item) => !item.task).every((item) => item.task === null));
});

test('project panel follows the current workspace while preserving a manual edit during detection', async () => {
  const nodes = new Map();
  function element() {
    return { value: '', disabled: false, open: false, textContent: '', scrollHeight: 300, children: [], listeners: {},
      addEventListener(name, callback) { this.listeners[name] = callback; },
      append(child) { this.children.push(child); },
      replaceChildren() { this.children = []; },
      setAttribute() {},
    };
  }
  const query = (selector) => {
    if (!nodes.has(selector)) nodes.set(selector, element());
    return nodes.get(selector);
  };
  let detected;
  const pending = new Promise((resolve) => { detected = resolve; });
  let probe = () => pending;
  const reads = [];
  const sends = [];
  const ctx = vm.createContext({
    document: { querySelector: query, createElement: element, createElementNS: (_ns, _tag) => element(), addEventListener() {} },
    localStorage: { getItem: () => '', setItem() {} },
    requestAnimationFrame: (callback) => callback(),
    window: {
      pet: { invoke: () => probe(), on() {}, send: (ch, p) => sends.push({ ch, p }) }, addEventListener() {},
      projectPanel: { read: async (root) => {
        reads.push(root);
        return { name: 'Fixture', org: [{ id: 'pm', title: 'Project manager', role: 'L1_pm', parentId: null }],
          tickets: [
            { id: 'T-1', title: 'Finished Task', status: 'done', nodeId: 'pm', assignment: null },
            { id: 'T-2', title: 'Assigned Task', status: 'assigned', nodeId: 'pm',
              assignment: { workerId: 'worker-1', sessionLabel: 'Build UI', worktree: 'fixture-tree', worktreeRegistered: true } },
          ], attention: [], engagements: [] };
      } },
    },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/renderer/panel.js'), 'utf8'), ctx);
  const view = query('#project-view'), input = query('#project-root');
  view.open = true;
  view.listeners.toggle();
  input.value = 'manual-project';
  input.listeners.input();
  detected({ project: 'old-current-project' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(input.value, 'manual-project');
  assert.deepEqual(reads, []);

  probe = async () => ({ project: 'current-project' });
  view.open = true;
  view.listeners.toggle();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(input.value, 'current-project');
  assert.deepEqual(reads, ['current-project']);
  // 打开项目管理 = 拉开模式：向主进程报扩宽后的面板尺寸
  assert.ok(sends.some((s) => s.ch === 'panel:size' && s.p.w === 560), '拉开模式应报 560 宽');
  assert.match(query('#project-source').textContent, /跟随最近输入\ncurrent-project/);
  const text = (node) => node.textContent + '\n' + node.children.map(text).join('\n');
  assert.match(query('#project-message').textContent, /未检测到 Git 工作树/);
  assert.match(text(query('#project-results')), /PM 任务树/);
  // 图形树：标题与状态分属不同节点，各要素都在即可
  assert.match(text(query('#project-results')), /Finished Task/);
  assert.match(text(query('#project-results')), /已完成/);
  assert.match(text(query('#project-results')), /Agent · 未分派/);
  assert.match(text(query('#project-results')), /会话 · 未分派/);
  assert.match(text(query('#project-results')), /Assigned Task/);
  assert.match(text(query('#project-results')), /已分派/);
  assert.match(text(query('#project-results')), /Agent · worker-1/);
  assert.match(text(query('#project-results')), /会话 · Build UI/);
  assert.match(text(query('#project-results')), /工作树 · fixture-tree（Git 已登记）/);

  // 视图切换：切到「架构图」渲染组织思维导图，任务挂到对应节点
  assert.match(text(query('#project-results')), /架构图/);
  const find = (node, id) => node.id === id ? node : (node.children || []).map((c) => find(c, id)).find(Boolean);
  const mapTab = find(query('#project-results'), 'project-mode-map');
  assert.ok(mapTab, '架构图切换按钮存在');
  mapTab.listeners.click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(text(query('#project-results')), /Project manager/);
  assert.match(text(query('#project-results')), /T-1 · Finished Task · 已完成/);
  assert.match(text(query('#project-results')), /Assigned Task/);
  assert.doesNotMatch(text(query('#project-results')), /PM 任务树/);

  input.value = 'chosen-project';
  probe = async () => ({ project: '' });
  view.listeners.toggle();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(input.value, 'chosen-project');
  assert.equal(reads.at(-1), 'chosen-project');
  assert.match(query('#project-source').textContent, /未识别到当前项目，保留原目录\nchosen-project/);

  probe = async () => { throw new Error('IPC unavailable'); };
  view.listeners.toggle();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(input.value, 'chosen-project');
  assert.match(query('#project-source').textContent, /自动识别暂不可用，保留原目录\nchosen-project/);
});

test('handoff desktop launch failure stays a failure and never requests automatic paste', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const sent = [], copied = [], calls = [];
  const ctx = vm.createContext({ ...capabilityStubs(true),
    path, setTimeout, Date, console, AbortController, state: {data: {}, saveSoon:()=>{}}, handoffEstimate: require('../src/main/handoff-estimate'), handoffReturn: require('../src/main/handoff-return'), handoffJob: null, lastAgentWin: null, lastHandoffJob: null, handoffSerial:0, updateTrayMenu: () => {}, desktopDraft:{isDsh:()=>false}, quipsKey: () => null, handoffApi: { KINDS: {} }, charOf: (k) => k,
    MODEL_ID_RE: /^[\w][\w.\/:@+-]{0,120}$/,
    launcher: { supportsWorkspace: s => s.kind === 'app', launch: async (...args) => { calls.push(args); return { ok:false, message:'fixture launch failed' }; } },
    launchCfg: () => ({}), recent: {}, mascotOf: (id) => id, portraitOnly: () => false, pushData: () => {}, log: () => {},
    sendPet: (_ch, p) => sent.push(p), clipboard: { writeText: s => copied.push(s) },
    handoff: { latest: () => ({file:'D:\\fixture\\HANDOFF.md',at:1}), takeoverPrompt: p => `接手 ${p}`, goalOf: () => '' },
    winsnap: { pasteKeys: () => { throw Error('desktop must not paste'); } },
  });
  vm.runInContext(source.slice(source.indexOf('async function launchFor('), source.indexOf('function launchCurrent()')), ctx);
  await vm.runInContext("runHandoff('fixture', {kind:'app',label:'Fixture'}, null)", ctx);
  assert.equal(calls.length, 1); assert.equal(calls[0][2].cwd, 'D:\\fixture');
  assert.equal(copied.length, 1);
  assert.ok(sent.every(p => p.target === 'Fixture'));
  assert.equal(sent.at(-1).heading, '还差一步');
  assert.equal(sent.at(-1).detail, 'fixture launch failed');
  assert.equal(sent.at(-1).failed, true);
  ctx.launcher.launch = async () => ({ok:true});
  await vm.runInContext("runHandoff('fixture', {kind:'app',label:'Fixture'}, null)", ctx);
  assert.equal(sent.at(-1).heading, '到新对话粘贴');
  assert.match(sent.at(-1).detail, /工作区：fixture/);
  // 没有来源窗口时用的是「上一次交接」，必须说清是哪个项目，别让人以为是自己这个
  assert.match(sent.at(-1).detail, /用的是最近一次交接：fixture/);
  await vm.runInContext("runHandoff('fixture', {kind:'url',label:'Fixture'}, null)", ctx);
  assert.equal(sent.at(-1).heading, '到新对话粘贴');
  assert.doesNotMatch(sent.at(-1).detail, /工作区/);
  let resolveLaunch;
  ctx.launcher.launch = () => new Promise(r => {resolveLaunch=r;});
  const previous = vm.runInContext("runHandoff('fixture', {kind:'app',label:'Old'}, null)", ctx);
  await new Promise(setImmediate);
  const oldId = sent.at(-1).id;
  vm.runInContext(`handoffAction({action:'cancel',id:${oldId}})`, ctx);
  assert.equal(sent.at(-1).cancelled, true);
  ctx.launcher.launch = async () => ({ok:true});
  await vm.runInContext("runHandoff('fixture', {kind:'app',label:'New'}, null)", ctx);
  const count=sent.length, latestId=sent.at(-1).id;
  resolveLaunch({ok:false,message:'late old failure'}); await previous;
  assert.equal(sent.length,count); assert.equal(sent.at(-1).id,latestId);
  vm.runInContext(`handoffAction({action:'copy',id:${oldId}})`, ctx);
  const beforeCopy=copied.length;
  vm.runInContext(`handoffAction({action:'copy',id:${latestId}})`, ctx);
  assert.equal(copied.length,beforeCopy+1);
  ctx.handoff.writePrompt = () => 'write fixture handoff';
  let reads=0;
  ctx.handoff.latest = () => ({file:'D:\\fixture\\HANDOFF.md',at:++reads>=3?2:1});
  ctx.winsnap.bringToFront = () => false;
  ctx.waitFor = async fn => fn();
  await vm.runInContext("runHandoff('fixture', {kind:'app',label:'Manual source'}, {hwnd:'owned-fixture'})",ctx);
  assert.ok(sent.some(p=>p.manualSource));
  assert.equal(sent.at(-1).failed,false); assert.equal(sent.at(-1).manualSource,false);
  assert.equal(sent.at(-1).heading,'到新对话粘贴');
  ctx.launcher.launch=async()=>{throw Error('fixture unexpected exception')};
  await vm.runInContext("runHandoff('fixture', {kind:'app',label:'Error'}, null)",ctx);
  assert.equal(sent.at(-1).failed,true); assert.match(sent.at(-1).detail,/unexpected exception/);
  ctx.launcher.launch=async()=>({ok:true});
  ctx.desktopDraft={isDsh:()=>true,prefillDsh:async()=>({code:'prefilled',prefilled:true,workspaceVerified:true})};
  ctx.winsnap.findWindow=()=>({hwnd:'dsh-fixture'});ctx.winsnap.bringToFront=()=>true;
  await vm.runInContext("runHandoff('deepseek', {kind:'app',label:'DSH Desktop'}, null)",ctx);
  assert.equal(sent.at(-1).heading,'在 DSH 确认发送');
  ctx.desktopDraft.prefillDsh=async()=>({code:'draft-present',prefilled:false,workspaceVerified:true});
  await vm.runInContext("runHandoff('deepseek', {kind:'app',label:'DSH Desktop'}, null)",ctx);
  assert.equal(sent.at(-1).heading,'到新对话粘贴');assert.match(sent.at(-1).detail,/保留原草稿/);
  let draftAborted=false;
  ctx.desktopDraft.prefillDsh=({signal})=>new Promise(resolve=>signal.addEventListener('abort',()=>{draftAborted=true;resolve({code:'cancelled',prefilled:false});},{once:true}));
  const filling=vm.runInContext("runHandoff('deepseek', {kind:'app',label:'DSH Desktop'}, null)",ctx);
  await new Promise(setImmediate);
  const fillingId=sent.at(-1).id;
  vm.runInContext(`handoffAction({action:'cancel',id:${fillingId}})`,ctx);await filling;
  assert.equal(draftAborted,true);assert.equal(sent.at(-1).cancelled,true);
});

test('handoff marker must point to an existing absolute file, not a stale missing path or directory', () => {
  const {latest}=require('../src/main/handoff');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pet-handoff-'));
  try {
    const marker=path.join(dir,'latest.txt'), file=path.join(dir,'HANDOFF.md');
    fs.writeFileSync(marker,path.join(dir,'missing.md')); assert.equal(latest(marker),null);
    fs.writeFileSync(marker,dir); assert.equal(latest(marker),null);
    fs.writeFileSync(marker,'HANDOFF.md'); assert.equal(latest(marker),null);
    fs.writeFileSync(file,'fixture'); fs.writeFileSync(marker,`old line\n"${file}"\n`);
    assert.equal(latest(marker).file,file);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

test('pet right-click exposes copy, cancel and hide without squeezing controls into the bubble', () => {
  const source=fs.readFileSync(path.join(__dirname,'../src/main/main.js'),'utf8'),actions=[],commands=[];
  const ctx=vm.createContext({ ...capabilityStubs(true),buildMenuTemplate:()=>Array.from({length:9},(_,i)=>({label:'ordinary '+i})),handoffJob:{id:9,text:'fixture'},lastHandoffJob:null,petWin:null,handoffAction:a=>actions.push(a),sendPet:(ch,p)=>commands.push({ch,p})});
  vm.runInContext(source.slice(source.indexOf('function petMenuTemplate()'),source.indexOf('function updateTrayMenu()')),ctx);
  const menu=vm.runInContext('petMenuTemplate()',ctx);
  menu.find(x=>x.label?.includes('复制交接指令')).click();assert.equal(actions[0].action,'copy');assert.equal(actions[0].id,9);
  menu.find(x=>x.label?.includes('取消交接')).click();assert.equal(actions[1].action,'cancel');
  menu.find(x=>x.label==='收起交接提示').click();assert.equal(actions[2].action,'close');
  assert.equal(menu.some(x=>x.label?.includes('已交回')),false);
  ctx.lastHandoffJob=ctx.handoffJob;ctx.handoffJob=null;
  const completed=vm.runInContext('petMenuTemplate()',ctx);
  assert.equal(completed.some(x=>x.label?.includes('复制交接指令')),false);assert.equal(completed.some(x=>x.label?.includes('取消交接')),false);
  ctx.lastHandoffJob={id:11,text:'engage',canMarkReturned:true,engageId:'E-1'};
  const retMenu=vm.runInContext('petMenuTemplate()',ctx);
  assert.ok(retMenu.some(x=>x.label?.includes('已交回')));
  retMenu.find(x=>x.label?.includes('已交回')).click();
  assert.equal(actions.at(-1).action,'mark-returned');assert.equal(actions.at(-1).id,11);
});

test('handoff checks focus again before delayed Enter and reports whether it was sent', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/winsnap.js'), 'utf8');
  let focused = '1', stealFocus = false;
  const keys = [];
  const api = { GetForegroundWindow: () => focused, keybd_event: (...args) => keys.push(args) };
  const ctx = vm.createContext({ ...capabilityStubs(true), init: () => api, koffi: {address:p=>p}, setTimeout: cb => { if (stealFocus) focused='2'; cb(); } });
  vm.runInContext(source.slice(source.indexOf('async function pasteKeys('), source.indexOf('function available()')), ctx);
  assert.equal(await vm.runInContext("pasteKeys(true, '1')", ctx), true);
  assert.equal(keys.filter(k=>k[0]===0x0D).length, 2);
  keys.length=0; stealFocus=true;
  assert.equal(await vm.runInContext("pasteKeys(true, '1')", ctx), false);
  assert.equal(keys.filter(k=>k[0]===0x0D).length, 0);
  keys.length=0;
  assert.equal(await vm.runInContext("pasteKeys(true, '1')", ctx), false);
  assert.equal(keys.length, 0);
  focused='1'; keys.length=0; ctx.cancelled=false;
  ctx.setTimeout=cb=>{ctx.cancelled=true;cb();};
  assert.equal(await vm.runInContext("pasteKeys(true, '1', () => cancelled)",ctx),false);
  assert.equal(keys.filter(k=>k[0]===0x0D).length,0);
});

test('relay displays balance first, including real zero, and never substitutes lifetime spend', () => {
  assert.equal(isRelay({ type: 'newapi' }), true);
  assert.equal(isRelay({ type: 'openai' }), true);
  assert.equal(isRelay({ type: 'codex' }), false);
  assert.equal(isRelay({ type: 'gemini' }), false);
  assert.equal(isRelay({ type: 'gemini', baseUrl: 'https://relay.invalid' }), true);
  assert.equal(isRelay({ type: 'gemini', auth: 'relay' }), true);
  assert.equal(isRelay({ type: 'gemini' }, { relay: true }), true);
  const metric = relayMetric({ balance: 0, currency: 'USD', extra: { unlimited: true, used: 999 } }, null);
  assert.equal(metric.label, '余额'); assert.equal(metric.value, 0);
  assert.equal(relayMetric({ balance: null, extra: { used: 999 }, todayUsage: 999 }, null).value, null);
  const unlimited = relayMetric({ balance: null, currency: 'USD', usedTotal: 1766.16, extra: { unlimited: true, used: 1766.16 } }, null);
  assert.deepEqual([unlimited.kind, unlimited.label, unlimited.value, unlimited.hint],
    ['used', '累计已用', 1766.16, '该站不提供剩余余额']);
});

test('relay never presents partial local observations as whole-day spend', () => {
  const now = new Date(2026, 9, 20, 12);
  const ledger = { date: '2026-10-20', todayUsage: 1.25, lastCurrency: 'USD#used' };
  const s = { balance: null, currency: 'USD', extra: { unlimited: true, used: 999 } };
  assert.equal(relayMetric(s, ledger, now).value, null);
  assert.equal(relayMetric(s, { ...ledger, todayUsage: 0 }, now).value, null);
  assert.equal(relayMetric(s, { ...ledger, date: '2026-10-19' }, now).value, null);
  assert.equal(relayMetric(s, { ...ledger, lastCurrency: 'CNY' }, now).value, null);
  assert.equal(relayMetric(s, ledger, now).label, '账户余额');
  assert.match(relayMetric(s, ledger, now).hint, /需配置系统访问令牌/);
  assert.equal(relayMetric({ ...s, balance: 3.25 }, ledger, now).value, 3.25);
});

function mockedModule(relative, mocks) {
  const file = path.resolve(__dirname, '..', relative);
  const native = createRequire(file), module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { module, exports: module.exports, __dirname:path.dirname(file), __filename:file, require: (id) => mocks[id] || native(id), process, Buffer, console, setTimeout, clearTimeout }, { filename: file });
  return module.exports;
}
const response = (data, ok = true, status = 200) => ({ data, ok, status, text: ok ? '' : 'fixture failure' });
const httpMock = (fn) => ({ request: fn, requestRetry: fn });

test('HTTP read retries use Node after Chromium network failure, without replaying POST through another stack', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/http.js'), 'utf8');
  for (const method of ['GET', 'POST']) {
    let electronCalls = 0, nodeCalls = 0;
    const module = { exports: {} };
    const nativeFetch = async () => { nodeCalls++; return { ok: true, status: 200, text: async () => '{"value":1}' }; };
    vm.runInNewContext(source, {
      module, exports: module.exports, AbortController,
      setTimeout: (fn, ms) => setTimeout(fn, ms === 600 ? 0 : ms), clearTimeout,
      fetch: nativeFetch, require: () => ({ net: { fetch: async () => { electronCalls++; throw new Error('net::ERR_TIMED_OUT'); } } }),
    });
    if (method === 'GET') {
      const r = await module.exports.requestRetry('https://fixture.invalid', { method });
      assert.equal(r.data.value, 1); assert.equal(nodeCalls, 1); assert.equal(electronCalls, 1);
    } else {
      await assert.rejects(module.exports.requestRetry('https://fixture.invalid', { method }), /ERR_TIMED_OUT/);
      assert.equal(nodeCalls, 0); assert.equal(electronCalls, 2);
    }
  }
});

test('B edition hides handoff and tool launch menus, and blocks handoff execution', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const ctx = vm.createContext({ ...capabilityStubs(false), config: { data: { appearance: {} } },
    state: { data: { notifications: [] } }, allCharacters: () => [], winsnap: { available: () => false }, petWin: null,
    CHARACTERS: [], agents: () => [], launchCfg: () => ({}), launcher: { resolve: () => null, menuAvailable: () => false },
  });
  vm.runInContext(source.slice(source.indexOf('function buildMenuTemplate('), source.indexOf('function updateTrayMenu(')), ctx);
  const labels = vm.runInContext('petMenuTemplate().map(m => m.label || "").join("|")', ctx);
  assert.doesNotMatch(labels, /交接|打开其他|打开对应/);
  assert.match(labels, /刷新额度|设置/);
  vm.runInContext(source.slice(source.indexOf('async function runHandoff('), source.indexOf('function launchCurrent(')), ctx);
  await vm.runInContext('runHandoff()', ctx); // 没有任何交接依赖也应直接返回。
});

test('project progress panel and module progress menu stay side by side', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const ctx = vm.createContext({
    ...capabilityStubs(true),
    config: { data: { appearance: { character: 'auto', scale: 1, sound: 'off', peakMode: 'default', bubbleOn: true, quipsOn: true, alwaysOnTop: true, snapScreen: true, snapWindows: false }, autostart: false } },
    state: { data: { notifications: [] } },
    allCharacters: () => [],
    setAppearance: () => {},
    launcher: { resolve: () => ({ label: 'Codex' }), menuAvailable: () => true },
    CHARACTERS: [], agents: () => [],
    currentCharacter: null,
    resolveCharacter: () => 'codex',
    launchCharacterFor: (id) => id,
    launchCfg: () => ({}),
    launchCurrent: () => {},
    launchTargets: () => [],
    openHandoffPicker: () => {},
    refreshAll: () => {},
    sendPet: () => {},
    openSettings: () => {},
    winsnap: { available: () => false },
    setAutostart: () => {},
    petWin: { isVisible: () => true },
    setPetVisible: () => {},
    openProjectPanel: () => {},
    openModuleTree: () => {},
    app: { quit: () => {} },
    handoffJob: null,
    lastHandoffJob: null,
    handoffAction: () => {},
  });
  vm.runInContext(source.slice(source.indexOf('function buildMenuTemplate('), source.indexOf('function updateTrayMenu(')), ctx);
  for (const menu of ['buildMenuTemplate()', 'petMenuTemplate()']) {
    const items = vm.runInContext(menu, ctx);
    const project = items.find((m) => m.id === 'project-menu');
    assert.ok(project, menu + ' 有项目与架构子菜单');
    assert.equal(project.label, '项目与架构', menu + ' 子菜单标题');
    const labels = (project.submenu || []).map((m) => m.label || '');
    assert.ok(labels.includes('项目进度…'), menu);
    assert.ok(labels.includes('模块进度…'), menu);
    assert.ok(labels.indexOf('项目进度…') < labels.indexOf('模块进度…'), menu);
  }
  const panel = fs.readFileSync(path.join(__dirname, '../src/renderer/panel.html'), 'utf8');
  const panelJs = fs.readFileSync(path.join(__dirname, '../src/renderer/panel.js'), 'utf8');
  assert.match(panel, /<summary>项目进度<\/summary>/);
  assert.match(panelJs, /project-mode-map/);
  assert.match(panelJs, /架构图/);
  assert.equal(typeof require('../src/main/module-tree').buildModuleTree, 'function');
  assert.equal(typeof require('../src/main/handoff-external').sponsorKind, 'function');
});

test('B onboarding only enables actual quota results and uses account credentials for relays', () => {
  const g = require('../src/renderer/onboarding');
  assert.equal(g.usable({ ok: true, balance: 0 }), true);
  assert.equal(g.usable({ ok: true, windows: [{ usedPercent: 0 }] }), true);
  assert.equal(g.usable({ ok: true, usedTotal: 900, balance: null }), false);
  assert.equal(g.usable({ ok: false, balance: 5 }), false);
  assert.deepEqual(g.fieldsFor({ type: 'newapi' }), ['baseUrl', 'accessToken', 'userId']);
  assert.deepEqual(g.fieldsFor({ type: 'gemini', auth: 'oauth' }), ['credentialsPath']);
});

test('missing numbers stay unknown and real zero remains zero', () => {
  for (const x of [null, undefined, '', false, true, 'bad']) assert.equal(num(x), null);
  assert.equal(num('0'), 0);
  assert.equal(num(0), 0);
  assert.equal(toEpochSec('1800000000000'), 1800000000);
});

test('DeepSeek requires real total balance and does not fabricate a gift amount', async () => {
  let info = { currency: 'CNY' };
  const impl = mockedModule('src/main/providers/deepseek.js', { '../http': httpMock(async () => response({ balance_infos: [info] })) });
  assert.equal((await impl.fetchSnapshot({ apiKey: 'fixture' })).ok, false);
  info = { currency: 'CNY', total_balance: '0' };
  const r = await impl.fetchSnapshot({ apiKey: 'fixture' });
  assert.equal(r.ok, true); assert.equal(r.balance, 0); assert.equal(r.granted, null);
});

test('relay cannot subtract a failed usage query from the entire quota', async () => {
  const impl = mockedModule('src/main/providers/newapi.js', { '../http': httpMock(async (url) => url.includes('/subscription') ? response({ hard_limit_usd: 20 }) : response(null, false, 503)) });
  const r = await impl.fetchSnapshot({ baseUrl: 'https://fixture.invalid', apiKey: 'fixture', announcements: false });
  assert.equal(r.ok, false); assert.equal(r.balance, null); assert.match(r.error, /用量获取失败/);
});

test('unlimited relay tokens expose cumulative usage and leave account balance unknown', async () => {
  const impl = mockedModule('src/main/providers/newapi.js', { '../http': httpMock(async (url) => response(url.includes('/subscription') ? { hard_limit_usd: 1e8 } : { total_usage: 500 })) });
  const r = await impl.fetchSnapshot({ baseUrl: 'https://fixture.invalid', apiKey: 'fixture', announcements: false });
  assert.equal(r.ok, true); assert.equal(r.balance, null); assert.equal(r.extra.unlimited, true); assert.equal(r.extra.used, 5);
  assert.ok(r.lines.every(line => !line.includes('累计')));
});

test('Claude 0.5 utilization means 0.5 percent and optional Sonnet window is preserved', async () => {
  const impl = mockedModule('src/main/providers/claude-oauth.js', { '../http': httpMock(async () => response({ five_hour: { utilization: 0.5 }, seven_day_sonnet: { utilization: 0 } })), './util': { ...require('../src/main/providers/util'), readJson: () => ({ claudeAiOauth: { accessToken: 'fixture' } }) } });
  const r = await impl.fetchSnapshot({});
  assert.equal(r.windows[0].usedPercent, 0.5); assert.equal(r.windows[1].key, 'sonnet'); assert.equal(r.windows[1].usedPercent, 0);
});

test('Claude OAuth requests login only for a verified expired token or its own 401', async () => {
  let status = 401, calls = 0;
  let oauth = { accessToken: 'fixture' };
  const impl = mockedModule('src/main/providers/claude-oauth.js', {
    '../http': httpMock(async () => { calls++; return { ok: false, status }; }),
    './util': { ...require('../src/main/providers/util'), readJson: () => ({ claudeAiOauth: oauth }) },
  });
  assert.equal((await impl.fetchSnapshot({})).signinRequired, true);
  for (status of [403, 429, 503, 0]) assert.equal((await impl.fetchSnapshot({})).signinRequired, undefined);
  oauth = { accessToken: 'fixture', expiresAt: Date.now() - 1000 };
  assert.equal((await impl.fetchSnapshot({})).signinRequired, true);
  assert.equal(calls, 5, 'locally expired credentials do not leave the machine');
  oauth = null;
  assert.equal((await impl.fetchSnapshot({})).signinRequired, undefined, 'missing configuration does not imply an expired login');
});

test('ZCode returns failure for empty quota data, while real zero percent is valid', async () => {
  let limits = [{ percentage: null }];
  const impl = mockedModule('src/main/providers/zhipu.js', { '../http': httpMock(async () => response({ code: 200, data: { limits } })) });
  assert.equal((await impl.fetchSnapshot({ apiKey: 'fixture' })).ok, false);
  limits = [{ percentage: 0, type: 'TOKENS_LIMIT', number: 5, unit: 3 }];
  const r = await impl.fetchSnapshot({ apiKey: 'fixture' });
  assert.equal(r.ok, true); assert.equal(r.windows[0].usedPercent, 0);
});

test('ZCode weekly credits match the client instead of appearing as a free trial', async () => {
  const limits = [
    { type: 'CREDIT_LIMIT', unit: 3, number: 5, usage: 2000, currentValue: 3, remaining: 1996, percentage: 1, nextResetTime: Date.now() + 5 * 3600e3 },
    { type: 'CREDIT_LIMIT', unit: 6, number: 1, usage: 10000, currentValue: 3819, remaining: 6180, percentage: 38, nextResetTime: Date.now() + 5 * 86400e3 },
    { type: 'TIME_LIMIT', unit: 5, number: 1, percentage: 0 },
  ];
  const impl = mockedModule('src/main/providers/zhipu.js', { '../http': httpMock(async () => response({ code: 200, data: { limits } })) });
  const r = await impl.fetchSnapshot({ apiKey: 'fixture' });
  assert.deepEqual(r.windows.map(w => [w.label, w.windowMinutes]), [['5小时 积分', 300], ['每周 积分', 10080], ['每月 MCP', 43200]]);
  assert.equal(r.windows[0].key, 'primary');
  assert.equal(r.windows[1].remaining, 6180);
  assert.equal(r.fraction, 0.62);
  assert.doesNotMatch(r.lines.join(' '), /免费体验/);
});

test('Gemini CLI on a relay reports relay usage instead of a fabricated balance', async () => {
  const normBase = require('../src/main/providers/newapi').normBase;
  const impl = mockedModule('src/main/providers/gemini.js', { './newapi': { normBase, fetchSnapshot: async () => ({ ok: true, currency: 'USD', balance: null, usedTotal: 0.0801, extra: { unlimited: true, used: 0.0801 } }) } });
  const r = await impl.fetchSnapshot({ baseUrl: 'https://relay.invalid', apiKey: 'fixture' });
  assert.equal(r.ok, true); assert.equal(r.relay, true); assert.equal(r.balance, null); assert.equal(r.usedTotal, 0.0801);
  assert.match(r.lines.join(' '), /中转站/);
  assert.match(r.lines.join(' '), /今日用量未知/);
  assert.doesNotMatch(r.lines.join(' '), /累计已用/);
});

test('Gemini relay failure is reported as a relay error, not as missing credentials', async () => {
  const normBase = require('../src/main/providers/newapi').normBase;
  const impl = mockedModule('src/main/providers/gemini.js', { './newapi': { normBase, fetchSnapshot: async () => ({ ok: false, error: 'billing HTTP 401' }) } });
  const r = await impl.fetchSnapshot({ baseUrl: 'https://relay.invalid', apiKey: 'fixture' });
  assert.equal(r.ok, false); assert.match(r.error, /中转站/); assert.match(r.error, /401/);
});

test('Gemini OAuth maps remaining fraction to per-group usage and keeps the lowest', async () => {
  const http = { request: async (url) => url.includes('loadCodeAssist')
    ? response({ currentTier: { id: 'standard-tier' }, cloudaicompanionProject: 'proj-1' })
    : response({ buckets: [
      { modelId: 'gemini-3-pro', remainingFraction: 0.25, resetTime: '2026-10-22T00:00:00Z' },
      { modelId: 'gemini-3-flash', remainingFraction: 0.9, resetTime: '2026-10-22T00:00:00Z' },
      { modelId: 'gemini-3-pro-preview', remainingFraction: 0.5 },
      { modelId: 'gemini-unknown', remainingFraction: null },
    ] }) };
  const impl = mockedModule('src/main/providers/gemini.js', { '../http': http, './util': { ...require('../src/main/providers/util'), readJson: () => ({ access_token: 'fixture', expiry_date: Date.now() + 3600e3 }) } });
  const r = await impl.fetchSnapshot({ auth: 'oauth' });
  assert.equal(r.ok, true); assert.equal(r.plan, 'Pro');
  assert.deepEqual(r.windows.map((w) => [w.key, Math.round(w.usedPercent)]), [['pro', 75], ['flash', 10]]);
  assert.equal(r.windows[0].resetsAt, Date.parse('2026-10-22T00:00:00Z') / 1000);
  assert.equal(r.fraction, 0.25);
  assert.match(r.lines[0], /Gemini Pro/);
  assert.deepEqual(Array.from(r.geminiModelWindows, (w) => [w.label, w.group, Math.round(w.usedPercent)]), [
    ['gemini-3-pro', 'pro', 75],
    ['gemini-3-flash', 'flash', 10],
    ['gemini-3-pro-preview', 'pro', 50],
  ]);
});

test('Gemini local OAuth selection takes precedence over an old relay in .env', async () => {
  const calls = [];
  const { normBase } = require('../src/main/providers/newapi');
  const impl = mockedModule('src/main/providers/gemini.js', {
    fs: { readFileSync: () => 'GOOGLE_GEMINI_BASE_URL=https://old-relay.example' },
    './util': { ...require('../src/main/providers/util'), readJson: (file) => file.endsWith('settings.json')
      ? { security: { auth: { selectedType: 'oauth-personal' } } } : { access_token: 'fixture' } },
    './newapi': { normBase, fetchSnapshot: () => assert.fail('the old relay must be ignored') },
    '../http': { request: async (url) => {
      calls.push(url);
      return response({ buckets: [{ modelId: 'gemini-3-flash', remainingFraction: 0.8 }] });
    } },
  });
  const snapshot = await impl.fetchSnapshot({ auth: 'auto' });
  assert.equal(snapshot.source, 'oauth');
  assert.equal(snapshot.ok, true);
  assert.ok(calls.some((url) => url.endsWith(':retrieveUserQuota')));
});

test('Gemini expired OAuth token asks for a CLI login instead of guessing quota', async () => {
  const impl = mockedModule('src/main/providers/gemini.js', { '../http': httpMock(async () => response({})), './util': { ...require('../src/main/providers/util'), readJson: () => ({ access_token: 'fixture', expiry_date: Date.now() - 3600e3 }) } });
  const r = await impl.fetchSnapshot({ auth: 'oauth' });
  assert.equal(r.ok, false); assert.match(r.error, /过期/);
});

test('Gemini without any credentials explains where to point the CLI', async () => {
  const impl = mockedModule('src/main/providers/gemini.js', { '../http': httpMock(async () => response({})), './util': { ...require('../src/main/providers/util'), readJson: () => null } });
  const r = await impl.fetchSnapshot({ auth: 'oauth' });
  assert.equal(r.ok, false); assert.match(r.error, /oauth_creds\.json/);
  assert.equal(r.relay, false); assert.equal(r.source, 'oauth');
});

test('Gemini with nothing configured admits that instead of claiming an API key', async () => {
  const impl = mockedModule('src/main/providers/gemini.js', { '../http': httpMock(async () => response({})), './util': { ...require('../src/main/providers/util'), readJson: () => null } });
  const r = await impl.fetchSnapshot({ geminiDir: path.join(os.tmpdir(), 'aipet-test-missing-gemini') });
  assert.equal(r.ok, false);
  assert.match(r.error, /没找到 Gemini 配置/);
  assert.doesNotMatch(r.error, /API Key 直连/);
  assert.equal(r.unconfigured, true, '启用但什么都没配是未配置，不是失败');
});

test('Gemini API-key direct states its own limitation, not a false setup claim', async () => {
  const impl = mockedModule('src/main/providers/gemini.js', { '../http': httpMock(async () => response({})), './util': { ...require('../src/main/providers/util'), readJson: () => null } });
  const r = await impl.fetchSnapshot({ apiKey: 'fixture', geminiDir: path.join(os.tmpdir(), 'aipet-test-missing-gemini') });
  assert.equal(r.ok, false);
  assert.equal(r.source, 'api-key');
  assert.match(r.error, /API Key 直连/);
  assert.match(r.error, /查不到剩余额度/);
  assert.notEqual(r.unconfigured, true, '填了 Key 但查不到额度是真实限制，不该标成未配置');
});

test('Gemini refresh does not keep relay amounts after switching to official auth', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const old = { ok: true, relay: true, source: 'relay', balance: 2, at: 1 };
  let result = { ok: false, relay: false, source: 'oauth', error: 'missing OAuth' };
  const state = { data: { snapshots: { gemini: old } }, saveSoon: () => {} };
  const ctx = vm.createContext({ ...capabilityStubs(true),
    refreshing: false, lastModelsCheck: Date.now(), pushData: () => {}, Date,
    syncQuotaRoutes: () => false, quotaRouteRevision: 0, quotaProviderRevisions: new Map(),
    portraitQuotaChecks: new Map(), portraitRetrySources: new Set(), claudeCredentialRevision: () => null, errorKind: require('../src/shared/usage').errorKind,
    failRetryTimer: null, clearTimeout() {}, setTimeout: () => null, news: { feedsFor: () => [] },
    config: { data: { refresh: {}, notify: {} } }, state,
    usageRate: require('../src/main/usage-rate').createUsageRateTracker(),
    enabledProviders: () => [{ id: 'gemini', type: 'gemini' }],
    providers: { fetchSnapshot: async () => result }, log: () => {},
  });
  Object.assign(ctx, { quotaWindows, windowUnavailable, walletIdentity });
  vm.runInContext(source.slice(source.indexOf('function observeWallets('), source.indexOf('function scheduleRefresh(')), ctx);
  await vm.runInContext('refreshAll()', ctx);
  assert.equal(state.data.snapshots.gemini.ok, false);
  assert.equal(state.data.snapshots.gemini.balance, undefined);
  state.data.snapshots.gemini = old;
  result = { ok: false, relay: true, source: 'relay', error: 'temporary network failure' };
  await vm.runInContext('refreshAll()', ctx);
  assert.equal(state.data.snapshots.gemini.stale, true);
  assert.equal(state.data.snapshots.gemini.balance, 2, '同一来源暂时失败仍保留旧数据并标过期');
});

test('config persistence recovers last valid backup without losing corrupt original', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-store-'));
  t.after(() => { assert.ok(dir.startsWith(path.join(os.tmpdir(), 'aipet-store-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  const file = path.join(dir, 'config.json'), defaults = () => ({ appearance: { scale: 1, character: 'auto' }, secretFixture: '' });
  const store = new JsonStore(file, defaults);
  store.load(); store.data.secretFixture = 'keep-local'; assert.equal(store.save(), true);
  store.data.appearance.scale = 1.5; assert.equal(store.save(), true);
  fs.writeFileSync(file, '{broken');
  const recovered = new JsonStore(file, defaults).load();
  assert.equal(recovered.secretFixture, 'keep-local');
  assert.ok(fs.readdirSync(dir).some((x) => x.startsWith('config.json.broken-')));
  assert.equal(deepMerge({ appearance: { scale: 1.5, character: 'zcode' } }, { appearance: { scale: 1.2 } }).appearance.character, 'zcode');
});

test('new built-in providers reach old configs once; deleted defaults never resurrect', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-providers-'));
  t.after(() => { assert.ok(dir.startsWith(path.join(os.tmpdir(), 'aipet-providers-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  const file = path.join(dir, 'config.json');
  const defaults = () => ({ providers: [{ id: 'cursor', type: 'cursor', enabled: false }, { id: 'deepseek', type: 'deepseek', enabled: false }], providersSeen: [] });
  fs.writeFileSync(file, JSON.stringify({ providers: [{ id: 'deepseek', enabled: true }] }));
  const store = new JsonStore(file, defaults); store.load();
  assert.deepEqual(store.data.providers.map((p) => [p.id, p.enabled]), [['deepseek', true], ['cursor', false]]);
  assert.deepEqual(store.data.providersSeen, ['cursor', 'deepseek']);
  store.data.providers = store.data.providers.filter((p) => p.id !== 'deepseek');
  assert.equal(store.save(), true);
  const reloaded = new JsonStore(file, defaults).load();
  assert.deepEqual(reloaded.providers.map((p) => p.id), ['cursor'], '用户删除过的内置服务商不再复活');
});

test('old config no longer gets an enabled qoder source by default', (t) => {
  const { JsonStore, defaultConfig } = require('../src/main/config');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-qoder-default-'));
  t.after(() => { assert.ok(dir.startsWith(path.join(os.tmpdir(), 'aipet-qoder-default-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  const file = path.join(dir, 'config.json');
  // 老配置里没有 qoder 条目：补默认项时不再默认启用
  fs.writeFileSync(file, JSON.stringify({ providers: [{ id: 'deepseek', type: 'deepseek', enabled: false }] }));
  const data = new JsonStore(file, defaultConfig).load();
  const qoder = data.providers.find((p) => p.id === 'qoder');
  assert.ok(qoder, 'qoder 条目仍在');
  assert.equal(qoder.enabled, false, 'qoder 额度源默认停用');

  // 用户自己开过的照旧保留（不做自动启用，也不自动关停用户的选择）
  fs.writeFileSync(file, JSON.stringify({ providers: [{ id: 'qoder', type: 'qoder', enabled: true }] }));
  const kept = new JsonStore(file, defaultConfig).load();
  assert.equal(kept.providers.find((p) => p.id === 'qoder').enabled, true, '用户显式启用的 qoder 源不受默认改动影响');
});
test('failed quip roles retry after backoff; successful roles wait their normal interval', () => {
  const now = 2000000000000, state = { updatedAt: now - 60000, characterAt: { codex: now - 60000 }, failed: ['claude'], retryAfter: now + 60000 };
  assert.deepEqual(dueCharacters({ intervalHours: 24 }, state, ['codex', 'claude'], now), []);
  assert.deepEqual(dueCharacters({ intervalHours: 24 }, state, ['codex', 'claude'], now + 60001), ['claude']);
});

test('new background work takes over once the short launch grace expires', () => {
  const now = Date.now();
  const r = activity.selectCharacter({ appearance: { character: 'auto' }, now, recent: { character: 'zcode', reason: 'launch', at: now - 20000 }, activity: { details: { claude: now - 500 } } });
  assert.equal(r.character, 'claude');
});

test('launch menu labels stay tool-style: old character-name labels fall back to entry names', async () => {
  const impl = mockedModule('src/main/launcher.js', {
    electron: { shell: {} }, './winsnap': {}, './handoff': { toWslPath: (p) => p },
    fs: { existsSync: (p) => /Grok Bot\.exe$/i.test(String(p)) },
    child_process: { spawn: () => { throw Error('must not spawn'); } },
  });
  const grok = impl.resolve('grok', { grok: { kind: 'app', label: 'Grok 娘 · xAI', target: 'E:\\06_Software\\GrokBot\\Grok Bot\\Grok Bot.exe' } });
  assert.equal(grok.label, 'Grok Bot');
  const kimi = impl.resolve('kimi', { kimi: { kind: 'app', label: 'Kimi 娘 · 月之暗面', target: 'E:\\06_Software\\Kimi\\Kimi.exe' } });
  assert.equal(kimi.label, 'Kimi');
  const gemini = impl.resolve('gemini', { gemini: { kind: 'url', label: '哈基米 · Gemini', target: 'https://gemini.google.com' } });
  assert.equal(gemini.label, 'Gemini 网页');
  const custom = impl.resolve('grok', { grok: { kind: 'app', label: '我的 Grok', target: 'E:\\x\\Grok Bot.exe' } });
  assert.equal(custom.label, '我的 Grok');
  const codex = impl.resolve('codex', {});
  assert.equal(codex.label, 'Codex');
  for (const label of ['GPT / Codex 桌面版', 'Codex 桌面版', '龙娘 · GPT / Codex']) {
    assert.deepEqual(impl.resolve('codex', { codex: { kind: 'store', label } }), codex);
  }
  assert.equal(impl.resolve('codex', { codex: { kind: 'store', label: '我的 Codex 桌面版' } }).label, '我的 Codex 桌面版');
});

test('WorkBuddy session model maps to the vendor character; tier names stay honest and fall back', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-wb-'));
  t.after(() => { assert.ok(dir.startsWith(path.join(os.tmpdir(), 'aipet-wb-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  const { DatabaseSync } = require('node:sqlite');
  const mk = (name, rows) => {
    const dbPath = path.join(dir, name);
    const db = new DatabaseSync(dbPath);
    db.exec('create table sessions (id text primary key, model text, deleted_at integer, updated_at integer)');
    const ins = db.prepare('insert into sessions (id, model, deleted_at, updated_at) values (?, ?, ?, ?)');
    for (const r of rows) ins.run(...r);
    db.close();
    return dbPath;
  };
  const am = require('../src/main/agent-model');
  const mixed = mk('wb1.db', [['s1', 'fast-model', null, 1000], ['s2', 'deepseek-v3.2', null, 2000], ['s3', 'kimi-k2', 3000, 3000]]);
  const r = am.readWorkbuddy(mixed);
  assert.equal(r.ok, true); assert.equal(r.model, 'deepseek-v3.2'); assert.equal(r.character, 'deepseek'); assert.equal(r.auto, false);
  const tier = am.readWorkbuddy(mk('wb2.db', [['s1', 'fast-model', null, 1000]]));
  assert.equal(tier.ok, true); assert.equal(tier.character, null); assert.equal(tier.auto, true); assert.equal(tier.label, 'fast-model');
  assert.equal(am.readWorkbuddy(path.join(dir, 'nope.db')).ok, false);
  assert.equal(am.info('yuanbao'), null, '没有读取器的 agent 返回 null');
});

test('CLI defaults recognize commands anywhere on PATH, not only npm global dirs', () => {
  const customDir = path.join(os.tmpdir(), 'aipet-cli-path-x');
  let onPath = false;
  const impl = mockedModule('src/main/launcher.js', {
    electron: { shell: {} }, './winsnap': {},
    fs: { existsSync: (p) => onPath && String(p).toLowerCase().startsWith(customDir.toLowerCase()) },
    child_process: { spawn: () => { throw Error('must not spawn'); } },
  });
  const prev = process.env.PATH;
  process.env.PATH = customDir + path.delimiter + prev;
  try {
    assert.equal(impl.menuAvailable({ kind: 'cli', command: 'claude' }), false, 'PATH 里没有时不显示');
    onPath = true;
    assert.equal(impl.claudeWinSpec()?.label, 'Claude Code', '装在自定义 PATH 目录的 Claude 应被认出，单环境省略后缀');
    assert.equal(impl.claudeWinSpec(true)?.label, 'Claude Code (Windows)');
    assert.equal(impl.menuAvailable({ kind: 'cli', command: 'claude' }), true);
  } finally { process.env.PATH = prev; }
});

test('launch kind is judged from the filled value, never forcing a manual pick', () => {
  const { judgeKind, parseWslList } = require('../src/shared/launch');
  assert.equal(judgeKind('https://gemini.google.com'), 'url');
  assert.equal(judgeKind('E:\\06_Software\\Trae CN\\Trae CN.exe'), 'app');
  assert.equal(judgeKind('C:/Program Files/Tool/tool'), 'app');
  assert.equal(judgeKind('OpenAI.Codex_2p2nqsd0c76g0!App'), 'store');
  assert.equal(judgeKind('claude'), 'cli');
  assert.equal(judgeKind('claude -c --resume'), 'cli');
  assert.equal(judgeKind('wt.exe'), 'cli', '裸 exe 名按 PATH 解析，归 CLI 而不是要求完整路径');
  assert.equal(judgeKind(''), null);
  assert.equal(judgeKind('   '), null);
  assert.deepEqual(parseWslList('u\x00b\x00u\x00n\x00t\x00u\x00-\x002\x004\x00.\x000\x004\x00\r\n\x00D\x00e\x00b\x00i\x00a\x00n\x00\r\n'), ['ubuntu-24.04', 'Debian']);
  assert.deepEqual(parseWslList(''), []);
});

test('direct handoff: pointer resolves the newest transcript; takeover prompt carries --from', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-pointer-'));
  t.after(() => { assert.ok(dir.startsWith(path.join(os.tmpdir(), 'aipet-pointer-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  const proj = path.join(dir, 'projects', 'p1');
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, 's1.jsonl'), JSON.stringify({ type: 'user', cwd: dir, message: { role: 'user', content: '当前任务：修好它' } }) + '\n');
  const h = require('../src/main/handoff-api');
  const p = h.sessionPointer('claude', [dir], '');
  assert.ok(p && p.ref.endsWith('s1.jsonl'), '指针指向最近的会话记录');
  assert.equal(typeof p.project, 'string');
  assert.equal(h.sessionPointer('claude', [path.join(dir, 'nope')], ''), null);
  const { takeoverPrompt } = require('../src/main/handoff');
  const home = path.join(dir, 'home');
  for (const tool of ['.claude', '.zcode']) { fs.mkdirSync(path.join(home, tool, 'skills', 'takeover'), { recursive: true }); fs.writeFileSync(path.join(home, tool, 'skills', 'takeover', 'SKILL.md'), '# takeover'); }
  assert.equal(takeoverPrompt(null, { tool: 'claude', home, from: 'C:\\x\\s1.jsonl' }), '/takeover --from "C:/x/s1.jsonl"（以 --from 的会话为准，不要读仓库里的 HANDOFF 文件）');
  assert.equal(takeoverPrompt(null, { tool: 'zcode', home, from: 'C:\\x\\s1.jsonl' }), '$takeover --from "C:/x/s1.jsonl"（以 --from 的会话为准，不要读仓库里的 HANDOFF 文件）');
  assert.ok(takeoverPrompt(null, { tool: "cursor", home, from: "cursor:C:/db#id1" }).includes('"cursor:C:/db#id1"'));
  assert.equal(takeoverPrompt(null, { tool: 'claude', home: path.join(dir, 'nohome'), from: 'C:\\x\\s1.jsonl' }), '接手来源会话 "C:/x/s1.jsonl"。只读该会话尾部。按最后的用户请求续做，已完成只报告，未经授权不提交。');
  assert.match(takeoverPrompt(null, { tool: 'claude', home: path.join(dir, 'nohome'), from: 'C:\\x\\s1.jsonl', locateWorkspace: true }), /只读该会话尾部.*据会话自动定位项目.*按最后的用户请求续做/);
});

test('switching launch kind does not inherit a different entry and empty CLI commands never launch', async () => {
  let spawns = 0;
  const impl = mockedModule('src/main/launcher.js', {
    electron: { shell: {} }, './winsnap': {},
    child_process: { spawn: () => { spawns++; throw Error('must not spawn'); } },
  });
  const spec = impl.resolve('codex', { codex: { kind: 'cli', command: 'codex' } });
  assert.equal(spec.command, 'codex'); assert.equal(spec.target, undefined); assert.equal(spec.process, undefined); assert.equal(spec.script, undefined);
  for (const kind of ['cli', 'wsl-cli']) {
    const result = await impl.launch('codex', { codex: { kind, command: '   ' } });
    assert.equal(result.ok, false); assert.match(result.message, /填写启动命令/);
  }
  assert.equal(spawns, 0);
});

test('launcher reports asynchronous spawn failures and constrains running detection to the executable', async () => {
  let processFilter;
  const impl = mockedModule('src/main/launcher.js', { electron: { shell: { openExternal: async () => { throw new Error('fixture browser failure'); } } }, './winsnap': { findWindow: (_, exe) => { processFilter = exe; return null; } }, child_process: { execFileSync: () => '', spawn: () => { const c = new EventEmitter(); c.unref = () => {}; process.nextTick(() => c.emit('error', new Error('fixture spawn failure'))); return c; } } });
  const r = await impl.launch('zcode', { zcode: { kind: 'app', target: __filename, label: 'fixture' } });
  assert.equal(processFilter, path.basename(__filename)); assert.equal(r.ok, false); assert.match(r.message, /spawn failure/);
  const url = await impl.launch('gemini', { gemini: { kind: 'url', target: 'https://fixture.invalid' } });
  assert.equal(url.ok, false); assert.match(url.message, /browser failure/);
});

test('Gemini desktop uses a stable installed entry, focuses its process and falls back to web when absent', async () => {
  let installed = true, running = false, spawns = 0, focused = 0, opened = 0, cli = false;
  const impl = mockedModule('src/main/launcher.js', {
    fs: { existsSync: p => (cli && /[\\/]npm[\\/]gemini\.cmd$/.test(p)) || (installed && /[\\/]Google[\\/]Gemini[\\/]Gemini\.exe$/.test(p)) },
    electron: { shell: { openExternal: async () => { opened++; } } },
    './winsnap': { findWindow: (_, exe) => running && exe === 'Gemini.exe' ? { hwnd: 'fixture' } : null, activateWindow: async () => { focused++; return true; } },
    child_process: { execFileSync: () => '', spawn: () => { spawns++; const child = new EventEmitter(); child.unref = () => {}; process.nextTick(() => child.emit('spawn')); return child; } },
  });
  const spec = impl.resolve('gemini', {});
  assert.equal(spec.kind, 'app'); assert.equal(spec.process, 'Gemini.exe'); assert.doesNotMatch(spec.target, /app-\d/);
  assert.equal((await impl.launch('gemini', {})).ok, true); assert.equal(spawns, 1); assert.equal(opened, 0);
  running = true;
  assert.equal((await impl.launch('gemini', {})).already, true); assert.equal(focused, 1); assert.equal(spawns, 1);
  installed = false; running = false;
  assert.equal(impl.resolve('gemini', {}).kind, 'url');
  assert.equal((await impl.launch('gemini', {})).ok, true); assert.equal(opened, 1);
  // 装了 Gemini CLI 时默认开 CLI
  cli = true;
  const g = impl.resolve('gemini', {}); assert.equal(g.kind, 'cli'); assert.equal(g.label, 'Gemini CLI'); assert.equal(g.command, 'gemini');
  for (const [kind, label] of [['cli', 'Gemini CLI'], ['app', 'Gemini 桌面版'], ['url', 'Gemini 网页']]) {
    assert.equal(impl.resolve('gemini', { gemini: { kind, label: '哈基米 · Gemini' } }).label, label);
  }
  assert.equal(impl.resolve('gemini', { gemini: { kind: 'cli', label: '我的 Gemini' } }).label, '我的 Gemini');
});

test('Qianwen PC follows its executable and uses the installed launcher before the web fallback', async () => {
  const activity = require('../src/main/activity');
  const native = { title: '对话历史', processName: 'Qianwen.exe' };
  const browser = { title: '千问 - Google Chrome', processName: 'chrome.exe' };
  assert.equal(activity.routeForWindow(native, {}), 'qwen');
  assert.equal(activity.routeForWindow(browser, {}), 'qwen');
  assert.equal(activity.isBrowserWindow(native), false);
  assert.equal(activity.isBrowserWindow(browser), true);
  assert.equal(activity.characterForWindow({ ...native, processName: 'unrelated.exe' }), null);

  let installed = true, running = false;
  const launched = [], opened = [];
  let windowLookups = 0, focusAttempts = 0;
  const impl = mockedModule('src/main/launcher.js', {
    fs: { existsSync: p => installed && /[\\/]qianwen[\\/]qianwen\.exe$/i.test(p) },
    electron: { shell: { openExternal: async url => opened.push(url) } },
    './winsnap': {
      findWindow: (_, exe) => { windowLookups++; return running && exe === 'qianwen.exe' ? { hwnd: 'qianwen-window' } : null; },
      activateWindow: async () => { focusAttempts++; return true; },
    },
    child_process: {
      spawn: (command, args) => {
        launched.push([command, ...args]);
        const child = new EventEmitter();
        child.unref = () => {};
        process.nextTick(() => child.emit('spawn'));
        return child;
      },
    },
  });
  const spec = impl.resolve('qwen', {});
  assert.equal(spec.kind, 'app');
  assert.equal(spec.label, '千问 PC 端');
  assert.equal(impl.menuAvailable(spec), true);
  assert.equal((await impl.launch('qwen', {})).route, 'app-activation');
  running = true;
  assert.equal((await impl.launch('qwen', {})).route, 'app-activation');
  assert.deepEqual(launched, [[spec.target, '--launch-from=startmenu'], [spec.target, '--launch-from=startmenu']]);
  assert.equal((await impl.launch('qwen', { qwen: { kind: 'app', args: ['--launch-from=custom'] } })).route, 'app-activation');
  assert.deepEqual(launched.at(-1), [spec.target, '--launch-from=custom']);
  assert.equal(windowLookups, 0);
  assert.equal(focusAttempts, 0);
  assert.deepEqual(opened, []);
  installed = false;
  assert.equal(impl.menuAvailable(impl.resolve('qwen', {})), false);
  assert.equal((await impl.launch('qwen', {})).ok, true);
  assert.deepEqual(opened, ['https://www.qianwen.com']);
});

test('menus hide absent local tools and automatic web fallbacks, and detect later CLI installation', () => {
  let installed = false;
  const impl = mockedModule('src/main/launcher.js', {
    electron: { shell: {} }, './winsnap': {},
    fs: { existsSync: p => installed && /[\\/]fixture-cli-only\.cmd$/i.test(p) },
  });
  const cli = { kind: 'cli', command: 'fixture-cli-only' };
  assert.equal(impl.menuAvailable(cli), false);
  installed = true;
  assert.equal(impl.menuAvailable(cli), true, '不重启也可在下一次菜单检测发现新安装');
  assert.equal(impl.menuAvailable({ kind: 'app', target: 'D:\\missing.exe' }), false);
  assert.equal(impl.menuAvailable({ kind: 'url', target: 'https://fixture.invalid', webFallback: true }), false);
  assert.equal(impl.menuAvailable({ kind: 'url', target: 'https://fixture.invalid' }), true, '主动配置的网页保留');
  assert.equal(impl.menuAvailable({ kind: 'wsl-cli', command: 'claude' }), true);
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const ctx = vm.createContext({ ...capabilityStubs(true),
    allCharacters: () => [{ id: 'gemini' }, { id: 'codex' }], launchCfg: () => ({}),
    launcher: { resolve: id => ({ id }), menuAvailable: spec => spec.id !== 'gemini', claudeWinSpec: () => null },
  });
  vm.runInContext(source.slice(source.indexOf('function launchTargets('), source.indexOf('async function launchFor(')), ctx);
  assert.equal(vm.runInContext('launchTargets().map(t => t.id).join() ', ctx), 'codex');
});

test('GPT uses registered Windows activation without a personal repair script or blocking process scan', async () => {
  let processScans = 0;
  const calls = [];
  const impl = mockedModule('src/main/launcher.js', {
    fs: { existsSync: () => true },
    electron: { shell: {} },
    './winsnap': { findWindow: () => null },
    child_process: {
      execFileSync: () => { processScans++; return '"ChatGPT.exe","fixture"'; },
      spawn: (command, args) => { calls.push({ command, args }); const child = new EventEmitter(); child.unref = () => {}; process.nextTick(() => child.emit('spawn')); return child; },
    },
  });
  assert.equal(impl.defaults().codex.script, undefined);
  const result = await impl.launch('codex', {});
  assert.equal(result.ok, true); assert.equal(result.already, undefined);
  assert.equal(processScans, 0);
  assert.equal(calls[0].command, 'explorer.exe');
  assert.equal(calls[0].args[0], 'shell:AppsFolder\\OpenAI.Codex_2p2nqsd0c76g0!App');
});

test('Codex desktop workspace uses app PATH and waits for command failure without shell interpolation', async () => {
  let call, fail=false, entryExists=true, opened;
  const impl=mockedModule('src/main/launcher.js',{
    fs:{existsSync:p=>entryExists||!String(p).endsWith('codex.js'),statSync:()=>({isDirectory:()=>true})},
    electron:{shell:{openExternal:async url=>{opened=url;}}}, './winsnap':{findWindow:()=>({hwnd:'existing-codex'})},
    child_process:{execFile:(exe,args,opts,cb)=>{call={exe,args,opts};cb(fail?new Error('fixture'):null)},spawn:()=>{throw Error('must use workspace command, not foreground existing window')}},
  });
  const spec={kind:'store',target:'OpenAI.Codex_fixture!App',label:'Codex',process:'ChatGPT.exe'};
  assert.equal(impl.supportsWorkspace(spec),true);
  const cwd='D:\\Workspace with spaces & punctuation\\pet';
  const result=await impl.launch('codex',{codex:spec},{cwd});
  assert.equal(result.ok,true);assert.equal(call.args[1],'app');assert.equal(call.args[2],cwd);
  assert.equal(call.opts.env.ELECTRON_RUN_AS_NODE,'1');assert.equal(call.opts.shell,undefined);
  fail=true;assert.equal((await impl.launch('codex',{codex:spec},{cwd})).ok,false);
  entryExists=false;assert.equal(impl.supportsWorkspace(spec),true);
  const prompt='接手 D:\\项目\\HANDOFF.md；先核对，再继续 & + #';
  const draft=await impl.launch('codex',{codex:spec},{cwd,prompt});
  assert.equal(draft.draftPrepared,true);
  const url=new URL(opened);assert.equal(url.protocol,'codex:');assert.equal(url.hostname,'threads');assert.equal(url.pathname,'/new');
  assert.equal(url.searchParams.get('path'),cwd);assert.equal(url.searchParams.get('prompt'),prompt);
  assert.equal(url.searchParams.has('autoSubmit'),false);
});

test('DSH workspace uses its explicit attached flag; normal launches honor configured cwd and handoff overrides it', async () => {
  const calls=[];
  const impl=mockedModule('src/main/launcher.js',{
    fs:{existsSync:()=>true,statSync:p=>{if(p.startsWith('/'))throw Error('WSL paths must not be checked on Windows');return {isDirectory:()=>p!=='D:\\not-a-directory'};}},
    electron:{shell:{}},'./winsnap':{findWindow:()=>null},
    child_process:{spawn:(cmd,args)=>{calls.push({cmd,args});const child=new EventEmitter();child.unref=()=>{};process.nextTick(()=>child.emit('spawn'));return child;}},
  });
  const spec={kind:'app',label:'DSH Desktop',target:'D:\\Programs\\DSH Desktop.exe',cwd:'D:\\Default project'};
  assert.equal((await impl.launch('deepseek',{deepseek:spec})).ok,true);
  assert.equal(calls.at(-1).args[0],'--dsh-desktop-workspace=D:\\Default project');
  assert.equal((await impl.launch('deepseek',{deepseek:spec},{cwd:'D:\\Handoff & workspace'})).ok,true);
  assert.equal(calls.at(-1).args[0],'--dsh-desktop-workspace=D:\\Handoff & workspace');
  const before=calls.length;
  assert.equal((await impl.launch('deepseek',{deepseek:spec},{cwd:'D:\\not-a-directory'})).ok,false);
  assert.equal(calls.length,before);
  assert.equal((await impl.launch('claude',{claude:{kind:'wsl-cli',command:'claude',distro:'Ubuntu',cwd:'/home/fixture'}})).ok,true);
  assert.ok(calls.at(-1).args.includes('/home/fixture'));
});

test('workspace tools reopen an existing app with the correct directory argument; chat apps only focus', async () => {
  const calls=[]; let focused=0;
  const impl=mockedModule('src/main/launcher.js',{
    fs:{existsSync:()=>true,statSync:p=>({isDirectory:()=>p!=='D:\\missing'})},
    electron:{shell:{}},'./winsnap':{findWindow:()=>({hwnd:'existing'}),activateWindow:async()=>{focused++;return true;}},
    child_process:{spawn:(cmd,args,opts)=>{calls.push({cmd,args,opts});const child=new EventEmitter();child.unref=()=>{};process.nextTick(()=>child.emit('spawn'));return child;}},
  });
  const cwd='D:\\项目 with spaces & punctuation\\交接';
  // ZCode 与官方右键命令一致：--open-workspace 和路径分两段传；其余编辑器直接收路径
  for(const [exe,arg] of [['ZCode.exe',null],['WorkBuddy.exe',cwd],['Cursor.exe',cwd],['Qoder IDE.exe',cwd],['DSH Desktop.exe','--dsh-desktop-workspace='+cwd]]) {
    const expected=arg===null?['--fixture','--open-workspace',cwd]:['--fixture',arg];
    const spec={kind:'app',target:'D:\\Programs\\'+exe,process:exe,label:exe,args:['--fixture']};
    assert.equal(impl.supportsWorkspace(spec),true);
    const r=await impl.launch('fixture',{fixture:spec},{cwd});
    assert.equal(r.ok,true);assert.equal(r.workspaceRequested,true);assert.equal(r.already,undefined);
    assert.equal(JSON.stringify(calls.at(-1).args),JSON.stringify(expected));assert.equal(calls.at(-1).opts.shell,undefined);
    const count=calls.length;
    assert.equal((await impl.launch('fixture',{fixture:spec},{cwd:'D:\\missing'})).ok,false);assert.equal(calls.length,count);
  }
  for(const exe of ['Gemini.exe','Doubao.exe','yuanbao.exe']) {
    const spec={kind:'app',target:'D:\\Programs\\'+exe,process:exe,label:exe};const count=calls.length;
    assert.equal(impl.supportsWorkspace(spec),false);
    assert.equal((await impl.launch('fixture',{fixture:spec},{cwd})).already,true);assert.equal(calls.length,count);
  }
  assert.equal(focused,3);
});

test('Cursor opens the requested project without targeting an unverified chat, and prefills an activated window without a project', async () => {
  const calls = []; let opened = '', focusSucceeds = true;
  const impl = mockedModule('src/main/launcher.js', {
    fs: { existsSync: () => true, statSync: () => ({ isDirectory: () => true }) },
    electron: { shell: { openExternal: async (url) => { opened = url; } } },
    './winsnap': { findWindow: () => ({ hwnd: 'cursor' }), activateWindow: async () => focusSucceeds },
    child_process: { spawn: (cmd, args, opts) => { calls.push({ cmd, args, opts }); const child = new EventEmitter(); child.unref = () => {}; process.nextTick(() => child.emit('spawn')); return child; } },
  });
  const prompt = '用 takeover 技能 演示任务';
  const cwd = 'D:\\01_Projects\\Active\\ai-pet';
  const spec = { kind: 'app', target: 'D:\\Programs\\Cursor.exe', process: 'Cursor.exe', label: 'Cursor' };
  assert.equal(impl.cursorPromptUrl(''), '');
  assert.equal(impl.cursorPromptUrl('keep & literal'), '');
  const url = impl.cursorPromptUrl(prompt);
  assert.equal(new URL(url).protocol, 'cursor:');
  assert.equal(new URL(url).searchParams.get('text'), prompt);
  assert.equal(url.includes('autoSubmit'), false);
  const result = await impl.launch('cursor', { cursor: spec }, { cwd, prompt });
  assert.equal(result.draftPrepared, undefined);
  assert.equal(result.workspaceRequested, true);
  assert.equal(calls[0].args[0], cwd);
  assert.equal(opened, '');
  const plain = await impl.launch('cursor', { cursor: spec }, { prompt: '只预填' });
  assert.equal(plain.draftPrepared, true);
  assert.equal(plain.workspaceRequested, false);
  assert.equal(calls.length, 1);
  assert.equal(new URL(opened).searchParams.get('text'), '只预填');
  opened = '';
  focusSucceeds = false;
  const unfocused = await impl.launch('cursor', { cursor: spec }, { prompt });
  assert.equal(unfocused.ok, false);
  assert.equal(opened, '');
  const fallback = await impl.launch('cursor', { cursor: spec }, { cwd, prompt: 'keep & literal' });
  assert.equal(fallback.draftPrepared, undefined);
  assert.equal(opened, '');
  assert.equal(calls.at(-1).args[0], cwd);
});

test('DSH prefill sends prompt through stdin and only accepts a verified structured response', async () => {
  let launched,received,cb;
  const child={stdin:{on:()=>{},end:s=>{received=JSON.parse(s);cb(null,JSON.stringify({code:'prefilled',prefilled:true,workspaceVerified:true}));}}};
  const impl=mockedModule('src/main/desktop-draft.js',{child_process:{execFile:(command,args,opts,done)=>{launched={command,args,opts};cb=done;return child;}}});
  const result=await impl.prefillDsh({hwnd:'123',workspace:'D:\\Workspace with spaces',prompt:'private fixture text'});
  assert.equal(result.prefilled,true);assert.equal(result.workspaceVerified,true);
  assert.equal(received.prompt,'private fixture text');assert.equal(launched.args.some(x=>String(x).includes('private fixture text')),false);
  child.stdin.end=()=>cb(null,JSON.stringify({code:'prefilled',prefilled:true,workspaceVerified:false}));
  assert.equal((await impl.prefillDsh({hwnd:'123',workspace:'D:\\Workspace',prompt:'fixture'})).prefilled,false);
  const controller=new AbortController();controller.abort();
  assert.equal((await impl.prefillDsh({hwnd:'123',workspace:'D:\\Workspace',prompt:'fixture',signal:controller.signal})).prefilled,false);
});

test('custom agents match by process or title before built-in rules and survive bad regex', () => {
  const agents = [{ id: 'trae', process: 'Trae.exe|Trae CN.exe' }, { id: 'yb', title: '^腾讯元宝' }, { id: 'bad', title: '(' }];
  assert.equal(activity.characterForWindow({ title: 'x', processName: 'Trae CN.exe' }, agents), 'trae');
  assert.equal(activity.routeForWindow({ title: '腾讯元宝 - Google Chrome', processName: 'chrome.exe' }, {}, [], agents), 'yb');
  assert.equal(activity.characterForWindow({ title: 'Codex', processName: 'ChatGPT.exe' }, agents), 'codex');
});

test('Cursor is recognized from its process even when the window shows the Agents workspace title', () => {
  const preset = require('../src/main/config').AGENT_PRESETS.find((agent) => agent.id === 'cursor');
  // Cursor 2.x 的 Agents 主窗口标题是工作区/任务名（这里是 Grok Build Agents），不能靠标题规则认；
  // 识别必须仍然走预设里的进程名，否则前台切到 Cursor 时角色和交接来源都会丢失。
  const win = { title: 'Grok Build Agents', processName: 'Cursor.exe' };
  assert.equal(activity.characterForWindow(win, [preset]), 'cursor');
  assert.equal(activity.routeForWindow(win, {}, [], [preset]), 'cursor');
  assert.equal(activity.characterForTitle(win.title), null);
  assert.equal(require('../src/main/handoff-api').KINDS.cursor, 'cursor');
});

test('cursor usage prefers reported percent, falls back to overall ratio, builds cookie from JWT sub', () => {
  const { parseUsage, cookieFor } = require('../src/main/providers/cursor');
  const a = parseUsage({ membershipType: 'pro', billingCycleEnd: '2026-11-01T00:00:00Z', individualUsage: { plan: { used: 0, limit: 0, totalPercentUsed: 30.8, autoPercentUsed: 28.6 }, onDemand: { enabled: true, used: 50, limit: 200 } } });
  assert.equal(a.windows[0].usedPercent, 30.8); assert.equal(a.windows[1].usedPercent, 25); assert.equal(a.plan, 'pro');
  assert.equal(parseUsage({ individualUsage: { overall: { used: 4500, limit: 45000 } } }).windows[0].usedPercent, 10);
  assert.equal(parseUsage({ individualUsage: { overall: { used: 1, limit: null } } }).windows.length, 0);
  const jwt = 'h.' + Buffer.from(JSON.stringify({ sub: 'auth0|user_42' })).toString('base64url') + '.s';
  assert.equal(cookieFor(jwt), 'WorkosCursorSessionToken=user_42%3A%3A' + jwt);
});

test('cursor-safe-storage decrypts v1 AES-GCM envelopes before cookieFor / Bearer', () => {
  const ss = require('../src/main/cursor-safe-storage');
  const { cookieFor } = require('../src/main/providers/cursor');
  const jwt = ['eyJhbGciOiJub25lIn0', Buffer.from(JSON.stringify({ sub: 'auth0|user_safe' })).toString('base64url'), 'sig'].join('.');
  assert.equal(ss.resolveAccessToken(jwt).token, jwt);
  assert.match(ss.resolveAccessToken('not-a-token').error, /格式不认识/);
  assert.match(ss.resolveAccessToken('cursor-safe-storage:v9:abc').error, /版本不支持/);
  assert.throws(() => cookieFor('cursor-safe-storage:v1:abc'), /未解密/);

  const key = Buffer.alloc(32, 7);
  const sealed = ss.encodeCursorSafeStorageV1(jwt, key);
  assert.ok(ss.isEncrypted(sealed));
  assert.equal(ss.windowsAesGcmDecrypt(Buffer.from(sealed.slice(ss.PREFIX_V1.length), 'base64'), key), jwt);
  const resolved = ss.resolveAccessToken(sealed, { key });
  assert.equal(resolved.ok, true);
  assert.equal(resolved.encrypted, true);
  assert.equal(resolved.token, jwt);
  assert.equal(cookieFor(resolved.token), 'WorkosCursorSessionToken=user_safe%3A%3A' + jwt);

  const wrong = ss.resolveAccessToken(sealed, { key: Buffer.alloc(32, 9) });
  assert.equal(wrong.ok, false);
  assert.match(wrong.error, /解密 Cursor 登录 token 失败|AES-GCM/);
});

test('cursor fetchSnapshot decrypts sealed accessToken then calls Dashboard with Bearer JWT', async () => {
  const { DatabaseSync } = require('node:sqlite');
  const ss = require('../src/main/cursor-safe-storage');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-cursor-safe-'));
  try {
    const jwt = ['eyJhbGciOiJub25lIn0', Buffer.from(JSON.stringify({ sub: 'auth0|user_live' })).toString('base64url'), 'sig'].join('.');
    const key = Buffer.alloc(32, 3);
    const sealed = ss.encodeCursorSafeStorageV1(jwt, key);
    const file = path.join(dir, 'state.vscdb');
    const db = new DatabaseSync(file);
    db.exec('create table ItemTable(key text, value text)');
    db.prepare('insert into ItemTable values(?,?)').run('cursorAuth/accessToken', sealed);
    db.close();

    const auths = [];
    const impl = mockedModule('src/main/providers/cursor.js', {
      '../cursor-safe-storage': {
        ...ss,
        resolveAccessToken(raw, opts) {
          return ss.resolveAccessToken(raw, { ...opts, key });
        },
      },
      '../http': {
        request: async (url, opts) => {
          if (url.endsWith('GetCurrentPeriodUsage')) {
            auths.push(opts.headers.Authorization);
            return { ok: true, data: { billingCycleEnd: '1794041660437', planUsage: { totalPercentUsed: 12.5, autoPercentUsed: 1, apiPercentUsed: 2 } } };
          }
          if (url.endsWith('GetPlanInfo')) {
            return { ok: true, data: { planInfo: { planName: 'Pro', includedUsagePeriod: 'INCLUDED_USAGE_PERIOD_MONTHLY' } } };
          }
          throw new Error('unexpected ' + url);
        },
      },
    });
    const s = await impl.fetchSnapshot({ id: 'cursor', type: 'cursor', name: 'sealed', dbPath: file });
    assert.equal(s.ok, true);
    assert.equal(s.windows[0].usedPercent, 12.5);
    assert.deepEqual(auths, ['Bearer ' + jwt]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('custom json provider reads dotted paths', () => {
  const { parse } = require('../src/main/providers/custom');
  const d = { data: { q: { used: 30, total: 120 }, wallet: [{ left: '8.5' }] } };
  assert.equal(parse({ usedPath: 'data.q.used', limitPath: 'data.q.total' }, d).windows[0].usedPercent, 25);
  assert.equal(parse({ balancePath: 'data.wallet.0.left' }, d).balance, 8.5);
  assert.equal(parse({ usedPath: 'nope' }, d).windows.length, 0);
});

test('WSL distro names parse from reg query output', () => {
  const out = '\r\nHKEY_CURRENT_USER\\...\\Lxss\\{a}\r\n    DistributionName    REG_SZ    Ubuntu-24.04\r\n\r\nHKEY_CURRENT_USER\\...\\Lxss\\{b}\r\n    DistributionName    REG_SZ    docker-desktop\r\n\r\n搜索结束: 找到 2 匹配。\r\n';
  assert.deepEqual(activity.wslDistros(out), ['Ubuntu-24.04', 'docker-desktop']);
});

test('handoff paths convert for WSL tools', () => {
  const { toWslPath } = require('../src/main/handoff');
  assert.equal(toWslPath('\\\\wsl.localhost\\Ubuntu-24.04\\home\\a\\HANDOFF.md'), '/home/a/HANDOFF.md');
  assert.equal(toWslPath('\\\\wsl$\\Ubuntu\\x'), '/x');
  assert.equal(toWslPath('D:\\01_Projects\\p\\HANDOFF.md'), '/mnt/d/01_Projects/p/HANDOFF.md');
  assert.equal(toWslPath('/home/a/HANDOFF.md'), '/home/a/HANDOFF.md');
});

test('workspace goes to CLIs, editors and DSH, not store apps', () => {
  const impl = mockedModule('src/main/launcher.js', { './winsnap': {}, electron: { shell: {} } });
  const dsh = { kind: 'app', target: 'E:\\x\\DSH Desktop.exe' }, code = { kind: 'app', target: 'C:\\VS\\Code.exe' };
  assert.equal(impl.supportsWorkspace(dsh), true); assert.equal(impl.supportsWorkspace(code), true);
  assert.equal(impl.supportsWorkspace({ kind: 'store', target: 'OpenAI.Codex' }), false);
  assert.equal(impl.supportsWorkspace({ kind: 'wsl-cli' }), true);
});

test('API handoff parses Claude transcripts: verbatim user words, no injected noise, paths to the repo', () => {
  const h = require('../src/main/handoff-api');
  const rows = [
    { type: 'user', message: { role: 'user', content: '把交接做进桌宠\n第二行' } },
    { type: 'user', message: { role: 'user', content: '<command-name>/x</command-name>' } },
    { type: 'user', isMeta: true, message: { role: 'user', content: 'meta' } },
    { type: 'user', message: { role: 'user', content: '我要把当前任务交接给另一个 AI。请用 handoff 技能' } },
    { type: 'user', isCompactSummary: true, message: { role: 'user', content: '早先摘要' } },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: '好的' }, { type: 'tool_use', name: 'Bash', input: { command: 'cd /mnt/d/p/ai-pet && npm test' } }] } },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'ok' }] } },
  ];
  const { user, items } = h.parseTranscript(rows.map((r) => JSON.stringify(r)).join('\n') + '\nnot json', 'claude');
  assert.equal(JSON.stringify(user), JSON.stringify(['把交接做进桌宠\n第二行']));
  assert.equal(JSON.stringify(items.map((x) => x.role)), JSON.stringify(['user', 'summary', 'ai', 'tool']));
  assert.equal(JSON.stringify(h.pathsIn('see https://a.b D:\\x\\y.js and /mnt/c/u/z /home/a/b', 'Ubuntu-24.04')), JSON.stringify(['D:\\x\\y.js', 'C:\\u\\z', '\\\\wsl.localhost\\Ubuntu-24.04\\home\\a\\b']));
});

test('API handoff digest keeps the summary and the newest turns within budget', () => {
  const h = require('../src/main/handoff-api');
  const items = [{ role: 'summary', t: 'S' }, ...Array.from({ length: 50 }, (_, i) => ({ role: 'ai', t: 'x'.repeat(100) + i }))];
  const d = h.buildDigest(items, 1000);
  assert.ok(d.startsWith('【早先对话摘要】S')); assert.ok(d.endsWith('49')); assert.ok(d.length <= 1000); assert.ok(!d.includes('x0\n'));
});

test('API handoff keeps context pointers without copying historical user messages', () => {
  const h = require('../src/main/handoff-api');
  const md = h.compose({ body: '# HANDOFF — 测试\n## 1. 目标与验收标准\nA\n## 3. 关键决策\nB', user: ['原话一\n续', '原话一\n续', '原话二'], kind: 'claude', transcript: 'T.jsonl', root: 'D:\\p', gitInfo: { head: 'abc', status: ' M a.js', stat: '' } });
  assert.ok(md.startsWith('# HANDOFF — 测试\n生成时间：'));
  assert.ok(md.includes('未核对代码') && md.includes('原始对话：T.jsonl') && md.includes('代码锚点：abc'));
  assert.ok(md.includes('默认只读当前摘要') && md.includes('按任务关键词检索'));
  assert.equal(md.includes('原话一'), false);
  assert.equal(md.includes('原话二'), false);
  const huge = h.compose({ body: '# HANDOFF — short', user: Array(1000).fill('history'.repeat(1000)), kind: 'codex', transcript: 'T.jsonl', root: 'D:\\p' });
  assert.ok(huge.length < 1500, 'historical quotes must not inflate the receiving context');
  assert.ok(md.includes('## 附：git 实测') && md.includes(' M a.js'));
});

test('API handoff reads Codex rollouts and finds the thread through state_5.sqlite', () => {
  const h = require('../src/main/handoff-api');
  const rows = [
    { type: 'session_meta', payload: { cwd: '\\\\?\\D:\\fixture\\proj' } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '# AGENTS.md instructions' }] } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '改一下气泡' }] } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '好' }] } },
    { type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', input: 'Get-Content D:\\fixture\\proj\\a.js' } },
  ];
  const r = h.parseTranscript(rows.map((x) => JSON.stringify(x)).join('\n'), 'codex');
  assert.equal(r.cwd, 'D:\\fixture\\proj');
  assert.equal(JSON.stringify(r.user), JSON.stringify(['改一下气泡']));
  assert.equal(r.items.map((i) => i.role).join(), 'user,ai,tool');
  let DatabaseSync; try { ({ DatabaseSync } = require('node:sqlite')); } catch (_) { return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-')), roll = path.join(dir, 'new.jsonl');
  fs.writeFileSync(roll, ''); fs.writeFileSync(path.join(dir, 'old.jsonl'), '');
  const db = new DatabaseSync(path.join(dir, 'state_5.sqlite'));
  db.exec('create table threads (rollout_path text, name text, title text, archived int, updated_at_ms int)');
  const ins = db.prepare('insert into threads values (?,?,?,?,?)');
  ins.run('\\\\?\\' + roll, 'new', 'new', 0, 2); ins.run(path.join(dir, 'old.jsonl'), 'old', 'old', 0, 1); ins.run(path.join(dir, 'x.jsonl'), 'arch', 'arch', 1, 3);
  db.close();
  assert.equal(h.newestTranscript('codex', [dir]), roll);
});

test('API handoff reads multi-frame zstd DSH sessions', () => {
  const h = require('../src/main/handoff-api');
  if (!zlibHasZstd()) return;
  const zlib = require('node:zlib');
  const rows = [
    { type: 'session', version: 4, cwd: 'D:\\fixture\\dsh' },
    { type: 'system/message', data: { message: { role: 'system', content: [{ type: 'text', text: 'You are' }] } } },
    { type: 'user/message', data: { content: [{ type: 'text', text: '接手这个' }], role: 'user' } },
    { type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'reasoning', text: '想想' }, { type: 'text', text: '好的' }] } } },
    { type: 'tool/call', data: { name: 'shell', arguments: '{"cmd":"git -C D:\\\\fixture\\\\dsh status"}' } },
  ];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-')), ses = path.join(dir, 'sessions', '--D-fixture-dsh--', 'session-1');
  fs.mkdirSync(ses, { recursive: true });
  const file = path.join(ses, 'session.v4.jsonl.zstd');
  fs.writeFileSync(file, Buffer.concat(rows.map((r) => zlib.zstdCompressSync(Buffer.from(JSON.stringify(r) + '\n')))));
  assert.equal(h.newestTranscript('dsh', [dir]), file);
  const r = h.parseTranscript(h.readTranscript(file), 'dsh');
  assert.equal(r.cwd, 'D:\\fixture\\dsh');
  assert.equal(JSON.stringify(r.user), JSON.stringify(['接手这个']));
  assert.equal(r.items.map((i) => `${i.role}:${i.t}`).join('|').replace(/:shell.*/, ''), 'user:接手这个|ai:好的|tool');
});
test('API handoff ignores DSH host injections: only source.kind user counts as verbatim words', () => {
  const h = require('../src/main/handoff-api');
  if (!zlibHasZstd()) return;
  const zlib = require('node:zlib');
  const rows = [
    { type: 'session', version: 4, cwd: 'D:\\fixture\\dsh2' },
    { type: 'user/message', data: { content: [{ type: 'text', text: '真正的话' }], role: 'user', source: { kind: 'user', rpcId: 'r1' } } },
    { type: 'user/message', data: { content: [{ type: 'text', text: 'Current runtime context. 这行是宿主注入' }], role: 'user', source: { kind: 'runtime-context' } } },
    { type: 'user/message', data: { content: [{ type: 'text', text: 'Time sampled while preparing turn 2' }], role: 'user', source: { kind: 'time-context' } } },
    { type: 'user/message', data: { content: [{ type: 'text', text: '- `takeover`: 技能清单不是用户说的' }], role: 'user', source: { kind: 'skill-catalog' } } },
    { type: 'user/message', data: { content: [{ type: 'text', text: 'Current runtime context. 没有 source 也要挡' }], role: 'user' } },
  ];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-noise-')), ses = path.join(dir, 'sessions', '--D-fixture-dsh2--', 'session-1');
  fs.mkdirSync(ses, { recursive: true });
  const file = path.join(ses, 'session.v4.jsonl.zstd');
  fs.writeFileSync(file, Buffer.concat(rows.map((r) => zlib.zstdCompressSync(Buffer.from(JSON.stringify(r) + '\n')))));
  const r = h.parseTranscript(h.readTranscript(file), 'dsh');
  assert.equal(JSON.stringify(r.user), JSON.stringify(['真正的话']));
  assert.equal(r.items.filter((i) => i.role === 'user').length, 1);
    const empty = path.join(dir, 'sessions', '--D-fixture-dsh2--', 'new-empty');
    fs.mkdirSync(empty, { recursive: true });
    const emptyFile = path.join(empty, 'session.v4.jsonl.zstd');
    fs.writeFileSync(emptyFile, zlib.zstdCompressSync(Buffer.from(JSON.stringify(rows[2]) + '\n')));
    fs.utimesSync(emptyFile, new Date(), new Date(Date.now() + 2000));
    assert.equal(h.newestTranscript('dsh', [dir], 'DSH Desktop'), file, '只有宿主注入的空会话不能成为默认来源');
});
function zlibHasZstd() { return typeof require('node:zlib').zstdCompressSync === 'function'; }

test('API handoff notices the takeover prompt only in newly appended transcript text', () => {
  const h = require('../src/main/handoff-api');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-')), proj = path.join(dir, 'projects', 'p');
  fs.mkdirSync(proj, { recursive: true });
  const needle = JSON.stringify('D:\\fixture\\HANDOFF.md').slice(1, -1);
  const old = path.join(proj, 'old.jsonl');
  fs.writeFileSync(old, JSON.stringify({ text: '早先提过 D:\\fixture\\HANDOFF.md' }) + '\n');
  const check = h.watchSent('claude', [dir], needle, { listMs: 0 });
  assert.equal(check(), false);
  fs.appendFileSync(old, JSON.stringify({ text: '别的话' }) + '\n');
  assert.equal(check(), false);
  fs.writeFileSync(path.join(proj, 'new.jsonl'), JSON.stringify({ text: '用 takeover 技能接手这个交接文件：D:\\fixture\\HANDOFF.md 。' }) + '\n');
  assert.equal(check(), true);
});

test('直转接手只识别所选会话的新指令，指令不作为会话标题', t => {
  const { takeoverPrompt } = require('../src/main/handoff');
  const { watchSent, sessionName } = require('../src/main/handoff-api');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spectretta-received-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const proj = path.join(dir, 'projects', 'fixture');
  fs.mkdirSync(proj, { recursive: true });
  const file = path.join(proj, 'chat.jsonl');
  const make = id => takeoverPrompt(null, { from: 'cursor:C:\\some db#' + id, reader: 'C:\\Apps\\session-reader.js' });
  const needle = make('A_b\\C');
  const row = text => JSON.stringify({ type: 'user', message: { role: 'user', content: text } }) + '\n';
  fs.writeFileSync(file, row(needle));
  const check = watchSent('claude', [dir], needle);
  assert.equal(check(), false);
  fs.appendFileSync(file, JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: needle }] } }) + '\n');
  assert.equal(check(), false);
  fs.appendFileSync(file, row(make('a-b\\C')));
  assert.equal(check(), false);
  fs.appendFileSync(file, row(needle));
  assert.equal(check(), true);
  fs.appendFileSync(file, row('继续'));
  assert.equal(check(), false);
  assert.equal(sessionName(needle), '');
  assert.equal(sessionName('接手本机会话。参数 --from "old" --reader "reader"'), '');
  assert.equal(sessionName('Take over changes: HANDOFF.md'), '');
  assert.equal(sessionName('接手文件中的新增进展：HANDOFF.md'), '');
  assert.equal(sessionName('接手本机会话之后的问题'), '接手本机会话之后的问题');
});

test('API handoff still recognizes the sent prompt when the target rewrites the path or splits it', () => {
  const h = require('../src/main/handoff-api');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watch2-')), proj = path.join(dir, 'projects', 'p');
  try {
    fs.mkdirSync(proj, { recursive: true });
    const f = path.join(proj, 's.jsonl');
    fs.writeFileSync(f, JSON.stringify({ text: '旧对话' }) + '\n');
    const check = h.watchSent('claude', [dir], 'D:\\01_Projects\\Active\\ai-pet\\HANDOFF.md');
    assert.equal(check(), false);
    // 目标把 Windows 路径写成 WSL 路径
    const line = JSON.stringify({ text: '用 takeover 技能接手 /mnt/d/01_Projects/Active/ai-pet/HANDOFF.md 。' }) + '\n';
    fs.appendFileSync(f, line.slice(0, 58));
    assert.equal(check(), false);
    // 同一条记录被两次追加切开（路径跨块），靠尾巴缓冲也要能拼回来
    fs.appendFileSync(f, line.slice(58));
    assert.equal(check(), true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('API handoff labels the conversation it read so a wrong pick is visible before it settles', () => {
  const h = require('../src/main/handoff-api');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'label-'));
  try {
    const proj = path.join(dir, 'projects', 'p'); fs.mkdirSync(proj, { recursive: true });
    const f = path.join(proj, 's.jsonl');
    fs.writeFileSync(f, JSON.stringify({ type: 'ai-title', aiTitle: '修复桌宠工具切换' }) + '\n');
    const l = h.threadLabel('claude', f, dir);
    assert.equal(l.name, '修复桌宠工具切换');
    assert.equal(l.age, '今天开始');
    // Codex 旧会话：重新打开后 mtime 变今天，但文件名里的开始日期要能透出来
    const old = path.join(proj, 'rollout-2026-10-14T18-14-43-abc.jsonl');
    fs.writeFileSync(old, JSON.stringify({ type: 'session_meta', payload: { cwd: 'D:\\x' } }) + '\n');
    assert.equal(h.threadLabel('codex', old, dir).age, '10/14 开始');
    // 十分钟没动过就该被标出来（Codex 的 mtime / threads.updated_at_ms 都算「最近动过」）
    assert.equal(l.minutes, 0); assert.equal(l.fresh, '刚刚动过');
    assert.equal(h.freshText(0), '刚刚动过');
    assert.equal(h.freshText(5), '5 分钟前动过');
    assert.equal(h.freshText(300), '5 小时前动过');
    assert.equal(h.freshText(3000), '2 天前动过');
    assert.equal(h.freshText(null), '');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('API handoff keeps a second project in the same folder from overwriting the first one', () => {
  const h = require('../src/main/handoff-api');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pick-'));
  try {
    const main = path.join(dir, 'HANDOFF.md');
    assert.equal(h.pickFile({ dir, transcript: 'A.jsonl', root: dir }), main);
    fs.writeFileSync(main, '原始对话：A.jsonl\n\n## 1. 目标\n');
    // 同一个会话接着写：仍然覆盖 HANDOFF.md
    assert.equal(h.pickFile({ dir, transcript: 'A.jsonl', root: dir }), main);
    // 同目录换了会话：另存，别顶掉拼图那份
    const other = h.pickFile({ dir, transcript: 'B.jsonl', root: dir, label: { name: '检查正点原子串口屏新版本' } });
    assert.equal(path.basename(other), 'HANDOFF-检查正点原子串口屏新版本.md');
    // 没有项目根（认不出目录）时维持老行为
    assert.equal(h.pickFile({ dir, transcript: 'B.jsonl', root: null }), main);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('API handoff document says how much history it replaced and where the backup is', () => {
  const h = require('../src/main/handoff-api');
  const md = h.compose({ body: '# HANDOFF — x\n\n## 3. 关键决策\n', user: ['原话'], kind: 'claude', transcript: 'p.jsonl', root: 'R',
    gitInfo: { head: 'abc' }, previous: { lines: 319, backup: 'C:\\bk\\HANDOFF.md' } });
  assert.match(md, /历史：覆盖前 319 行/);
  assert.match(md, /C:\\bk\\HANDOFF\.md/);
  assert.match(md, /原始对话：p\.jsonl/);
});

test('API handoff failure is shown in the bubble instead of silently falling back to the source AI', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const sent = [];
  const ctx = vm.createContext({ ...capabilityStubs(true),
    path, setTimeout, clearTimeout, setInterval, clearInterval, Date, console, AbortController, handoffJob: null, lastAgentWin: null, lastHandoffJob: null, handoffSerial: 0, updateTrayMenu: () => {},
    desktopDraft: { isDsh: () => false }, handoffModel: { chat: () => {} }, quipsKey: () => 'fixture-key', handoffEstimate: require('../src/main/handoff-estimate'), handoffReturn: require('../src/main/handoff-return'), state: {data: {}, saveSoon:()=>{}}, launchTargets:()=>[],
    handoffApi: { KINDS: { claude: 'claude' }, run: async () => { throw new Error('DeepSeek 401 余额不足'); } },
    charOf: (k) => k,
    config: { data: { quips: {}, activity: {} } }, activity: { detectClaudeDirs: () => ['D:\\fixture\\projects'] }, app: { getPath: () => 'C:\\Users\\fixture' }, http: { request: async () => ({}) },
    launcher: { supportsWorkspace: () => true, launch: async () => ({ ok: true }) },
    launchCfg: () => ({}), recent: {}, mascotOf: (id) => id, portraitOnly: () => false, pushData: () => {}, log: () => {},
    sendPet: (_ch, p) => sent.push(p), clipboard: { writeText: () => {} },
    handoff: { latest: () => ({ file: 'D:\\fixture\\HANDOFF.md', at: 1 }), takeoverPrompt: p => `接手 ${p}`, goalOf: () => '', writePrompt: () => '写交接' },
    winsnap: { pasteKeys: () => true, bringToFront: () => true, titledWindows: () => [] },
    shell: { openPath: () => {} },
  });
  vm.runInContext(source.slice(source.indexOf('async function launchFor('), source.indexOf('function launchCurrent()')), ctx);
  const running = vm.runInContext("runHandoff('fixture', {kind:'app',label:'Fixture'}, {character:'claude',hwnd:'h',title:'Claude'})", ctx);
  await new Promise(setImmediate);
  const fb = sent.find((v) => v.heading === '退回原流程');
  assert.ok(fb, 'expected a visible fallback bubble');
  assert.match(fb.detail, /余额不足/);
  assert.match(fb.detail, /会耗来源额度/);
  vm.runInContext('handoffAction({action:"cancel",id:handoffJob&&handoffJob.id})', ctx);
  await running;
  sent.length = 0;
  let sourceSends = 0;
  ctx.pasteTo = async () => { sourceSends++; return true; };
  await vm.runInContext("runHandoff('fixture', {kind:'app',label:'Fixture'}, {character:'claude',hwnd:'h',title:'Claude'}, null, {summaryOnly:true})",ctx);
  assert.equal(sourceSends,0,'选择 DS 后失败时不再向来源 AI 发送另一种交接指令');
  assert.ok(sent.some(v=>v.note?.includes('DS 总结失败') || v.detail?.includes('DS 总结失败') || JSON.stringify(v).includes('DS 总结失败')));
});

test('API handoff shows the conversation it read and the history it replaced in the bubble', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const sent = [];
  const ctx = vm.createContext({ ...capabilityStubs(true),
    path, setTimeout, clearTimeout, setInterval, clearInterval, Date, console, AbortController, handoffJob: null, lastAgentWin: null, lastHandoffJob: null, handoffSerial: 0, updateTrayMenu: () => {},
    desktopDraft: { isDsh: () => false }, handoffModel: { chat: () => {} }, quipsKey: () => 'fixture-key', handoffEstimate: require('../src/main/handoff-estimate'), handoffReturn: require('../src/main/handoff-return'), state: {data: {}, saveSoon:()=>{}}, launchTargets:()=>[],
    handoffApi: { KINDS: { claude: 'claude' }, run: async (o) => { o.onRead('D:\\fixture', { label: { name: '查找记录', age: '9 天前', minutes: 300, fresh: '5 小时前动过' } }); o.onWrite({ file: 'D:\\fixture\\HANDOFF.md', backup: 'C:\\bk.md', prevLines: 319 }); return 'D:\\fixture\\HANDOFF.md'; } },
    charOf: (k) => k,
    config: { data: { quips: {}, activity: {} } }, activity: { detectClaudeDirs: () => ['D:\\fixture\\projects'] }, app: { getPath: () => 'C:\\Users\\fixture' }, http: { request: async () => ({}) },
    launcher: { supportsWorkspace: () => true, launch: async () => ({ ok: true }) },
    launchCfg: () => ({}), recent: {}, mascotOf: (id) => id, portraitOnly: () => false, pushData: () => {}, log: () => {},
    sendPet: (_ch, p) => sent.push(p), clipboard: { writeText: () => {} },
    handoff: { latest: () => ({ file: 'D:\\fixture\\HANDOFF.md', at: 1 }), takeoverPrompt: p => `接手 ${p}`, goalOf: () => '', writePrompt: () => '写交接' },
    winsnap: { pasteKeys: () => true, bringToFront: () => true, titledWindows: () => [] },
    shell: { openPath: () => {} },
  });
  vm.runInContext(source.slice(source.indexOf('async function launchFor('), source.indexOf('function launchCurrent()')), ctx);
  await vm.runInContext("runHandoff('fixture', {kind:'app',label:'Fixture'}, {character:'claude',hwnd:'h',title:'Claude'})", ctx);
  assert.ok(sent.some((v) => /查找记录.*9 天前.*5 小时前动过/.test(v.detail || '')), 'bubble should name the conversation, its start date and how long ago it moved');
  assert.ok(sent.some((v) => /可能不是你正开着的对话/.test(v.detail || '')), 'stale source must be called out');
  assert.match(sent.at(-1).detail, /旧版 319 行已备份/);
  const session={tool:'codex',id:'01234567-89ab-cdef-0123-456789abcdef'};
  ctx.handoffReturn={...require('../src/main/handoff-return'),find:()=>session, prompt:()=>'$takeover --incremental fixture'};
  const requests=[];
  ctx.launcher.launch=async (...args)=>{requests.push(args);return {ok:true,sessionRestored:true,draftPrepared:true};};
  await vm.runInContext("runHandoff('codex', {kind:'store',label:'Codex'}, {character:'claude',hwnd:'h',title:'Claude'})",ctx);
  assert.equal(requests[0][2].session.id,session.id);assert.match(requests[0][2].prompt,/takeover --incremental/);
  assert.equal(sent.at(-1).heading,'在 Codex 确认发送');assert.match(sent.at(-1).detail,/增量指令已预填/);
  requests.length=0;
  ctx.launcher.launch=async (...args)=>{requests.push(args);return {ok:requests.length>1};};
  await vm.runInContext("runHandoff('codex', {kind:'store',label:'Codex'}, {character:'claude',hwnd:'h',title:'Claude'})",ctx);
  assert.equal(requests.length,2);assert.equal(requests[1][2].session,undefined);assert.doesNotMatch(requests[1][2].prompt,/--incremental/);
  assert.equal(sent.at(-1).heading,'到新对话粘贴');
});

test('return routes persist per project, revalidate original session and refuse missing or mismatched references', () => {
  const h=require('../src/main/handoff-return');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pet-return-'));
  try {
    const file=path.join(dir,'session.jsonl'),id='01234567-89ab-cdef-0123-456789abcdef';
    const spec={kind:'store',target:'OpenAI.Codex_fixture!App',label:'Codex'};
    fs.writeFileSync(file,JSON.stringify({type:'session_meta',payload:{id,cwd:dir}})+'\n');
    const source=h.sessionOf('codex',file,spec);assert.equal(source.id,id);
    assert.equal(h.sessionOf('codex',file,{kind:'cli',command:'codex'}).id,id);
    assert.equal(h.sessionOf('codex',file,{kind:'cli',command:'codex && other'}),null);
    assert.equal(h.cliResume('gemini',{kind:'cli',command:'gemini'},{tool:'gemini',id}), '');
    const rows=JSON.parse(JSON.stringify(h.remember([],dir,source,'deepseek')));
    assert.equal(h.find(rows,dir,'codex','deepseek',spec).id,id);
    assert.equal(h.find(rows,dir,'codex','workbuddy',spec),null);
    assert.equal(h.find(rows,dir,'codex',null,spec),null);
    assert.equal(h.find(rows,path.join(dir,'different-project'),'codex','deepseek',spec),null);
    assert.equal(h.remember([],path.join(dir,'different-project'),source,'deepseek').length,0);
    const bound=h.remember([],path.join(dir,'different-project'),{...source,projectRoot:path.join(dir,'different-project')},'deepseek');
    assert.equal(h.find(bound,path.join(dir,'different-project'),'codex','deepseek',spec).id,id);
    fs.writeFileSync(file,JSON.stringify({type:'session_meta',payload:{id:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',cwd:dir}}));
    assert.equal(h.find(rows,dir,'codex','deepseek',spec),null);
    fs.unlinkSync(file);assert.equal(h.find(rows,dir,'codex','deepseek',spec),null);
    fs.writeFileSync(file,JSON.stringify({sessionId:id,cwd:dir}));
    assert.equal(h.sessionOf('claude',file,{kind:'cli',command:'claude'}).id,id);
    assert.equal(h.sessionOf('claude',file,{kind:'wsl-cli',command:'claude',distro:'Ubuntu'}),null);
    assert.equal(h.sessionOf('claude',file,{kind:'cli',command:'claude && other'}),null);
    assert.equal(h.prompt('HANDOFF.md'),'接手文件中的新增进展：HANDOFF.md');assert.equal(h.prompt('HANDOFF.md').includes('\n'),false);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

test('return launch uses exact Codex thread or Claude resume UUID without automatically submitting a desktop prompt', async () => {
  const calls=[];let url;
  const impl=mockedModule('src/main/launcher.js',{
    fs:{existsSync:()=>true,statSync:()=>({isDirectory:()=>true})},electron:{shell:{openExternal:async u=>{url=u;}}},
    './winsnap':{findWindow:()=>({hwnd:'already-open'}),bringToFront:()=>{throw Error('must restore thread, not focus app');}},
    child_process:{spawn:(cmd,args)=>{calls.push({cmd,args});const c=new EventEmitter();c.unref=()=>{};process.nextTick(()=>c.emit('spawn'));return c;}},
  });
  const id='01234567-89ab-cdef-0123-456789abcdef',cwd='D:\\Fixture project';
  const r=await impl.launch('codex',{}, {cwd,prompt:'incremental handoff',session:{tool:'codex',id}});
  assert.equal(r.sessionRestored,true);assert.equal(r.draftPrepared,true);assert.equal(new URL(url).pathname,'/'+id);assert.equal(new URL(url).searchParams.get('prompt'),'incremental handoff');
  const complex='补充 D:\\项目 with spaces\\HANDOFF.md & # ? + 中文';
  await impl.launch('codex',{}, {cwd,prompt:complex,session:{tool:'codex',id}});
  assert.equal(new URL(url).searchParams.get('prompt'),complex);assert.equal(new URL(url).searchParams.has('autoSubmit'),false);
  await impl.launch('claude',{claude:{kind:'wsl-cli',command:'claude',distro:'Ubuntu'}},{cwd,session:{tool:'claude',id}});
  assert.ok(calls.at(-1).args.some(a=>a==='claude --resume '+id+'; exec bash'));
  await impl.launch('claude',{claude:{kind:'cli',command:'claude'}},{cwd,session:{tool:'claude',id}});
  assert.equal(calls.at(-1).args.at(-1),'claude --resume '+id);
  await impl.launch('codex',{codex:{kind:'cli',command:'codex'}},{cwd,session:{tool:'codex',id}});
  assert.equal(calls.at(-1).args.at(-1),'codex resume '+id);
  await impl.launch('codex',{codex:{kind:'wsl-cli',command:'codex',distro:'Ubuntu'}},{cwd,session:{tool:'codex',id}});
  assert.ok(calls.at(-1).args.some(a=>a==='codex resume '+id+'; exec bash'));
  await impl.launch('claude',{claude:{kind:'cli',command:'claude'}},{cwd,session:{tool:'claude',id:'bad & command'}});
  assert.equal(calls.at(-1).args.at(-1),'claude');
});

test('takeover prompt is just the skill call plus a task label, never a path', () => {
  const { takeoverPrompt, shortPath } = require('../src/main/handoff');
  // 装了技能的机器：指令只有技能命令和任务名
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-takeover-'));
  for (const d of ['.claude', '.codex', '.zcode', '.workbuddy', '.dsh']) { fs.mkdirSync(path.join(home, d, 'skills', 'takeover'), { recursive: true }); fs.writeFileSync(path.join(home, d, 'skills', 'takeover', 'SKILL.md'), 'x'); }
  const p = takeoverPrompt('D:\\01_Projects\\Active\\ai-pet\\HANDOFF-修复桌宠工具切换与提醒.md', { tool: 'claude', project: 'ai-pet', home });
  assert.equal(p, '/takeover 修复桌宠工具切换与提醒');
  assert.equal(p.includes('\n'), false, 'Windows Terminal 粘贴多行会弹确认框，必须单行');
  // 泛名 HANDOFF.md：退回交接标题（去项目名前缀、括号说明）
  assert.equal(takeoverPrompt('D:\\p\\HANDOFF.md', { tool: 'claude', project: 'ai-pet', goal: 'ai-pet 桌宠交接功能联调（NSIS）', home }), '/takeover 桌宠交接功能联调');
  // 再退回来源会话名；什么线索都没有就只发技能命令
  assert.equal(takeoverPrompt('D:\\p\\HANDOFF.md', { tool: 'claude', session: '串口屏调试', home }), '/takeover 串口屏调试');
  assert.equal(takeoverPrompt('D:\\p\\HANDOFF.md', { tool: 'claude', home }), '/takeover');
  // 各工具调技能的写法不同
  assert.equal(takeoverPrompt('D:\\p\\HANDOFF-修复工具切换.md', { tool: 'codex', project: 'ai-pet', home }), '$takeover 修复工具切换');
  assert.equal(takeoverPrompt('D:\\p\\HANDOFF.md', { tool: 'zcode', home }), '$takeover');
  assert.equal(takeoverPrompt('D:\\p\\HANDOFF.md', { tool: 'workbuddy', home }), '/takeover');
  // 没装技能的工具拿不到「按任务名找文件」的技能，退回带路径的短句
  assert.equal(takeoverPrompt('D:\\p\\HANDOFF-修复工具切换.md', { tool: 'gemini', home }), '接手交接文件：D:\\p\\HANDOFF-修复工具切换.md');
  assert.equal(takeoverPrompt('D:\\p\\HANDOFF.md', { tool: 'custom-agent', home }), '接手交接文件：D:\\p\\HANDOFF.md');
  // 任务名里的括号/换行/标点不能破坏格式，太长的截短
  assert.equal(takeoverPrompt('D:\\p\\HANDOFF.md', { tool: 'claude', goal: 'a\n[b]：后面的说明', home }), '/takeover a b');
  assert.equal(takeoverPrompt('D:\\p\\HANDOFF-abcdefghijklmnopqrstuvwxyz0123456789.md', { tool: 'claude', home }), '/takeover abcdefghijklmnopqrstuvwx');
  const returning = require('../src/main/handoff-return');
  assert.equal(returning.prompt('D:\\p\\HANDOFF-修复工具切换.md', { tool: 'codex', home }), '$takeover --incremental 修复工具切换');
  assert.equal(returning.prompt('D:\\p\\HANDOFF-修复工具切换.md', { tool: 'claude', home }), '/takeover --incremental 修复工具切换');
  assert.equal(returning.prompt('D:\\p\\HANDOFF-修复工具切换.md', { tool: 'zcode', home }), '$takeover --incremental 修复工具切换');
  assert.equal(returning.prompt('D:\\p\\HANDOFF.md', { tool: 'custom-agent', home }), '接手文件中的新增进展：D:\\p\\HANDOFF.md');
  assert.equal(require('../src/main/handoff-api').sessionName('$takeover --incremental 修复工具切换'), '修复工具切换');
  const skill = fs.readFileSync(path.join(__dirname, '../skills/takeover/SKILL.md'), 'utf8');
  assert.match(skill, /只吸收.*新增/);
  assert.match(skill, /去重/);
  assert.match(skill, /不要改走 `--from`/);
  assert.match(skill, /40–80 行摘要只在换工具/);
  const handoffSkill = fs.readFileSync(path.join(__dirname, '../skills/handoff/SKILL.md'), 'utf8');
  assert.match(handoffSkill, /这份摘要只用于换工具/);
  assert.match(handoffSkill, /不要写成 `--from`/);
  // 旧路径形式和无技能兜底仍然支持相对路径。
  assert.equal(shortPath('D:\\01_Projects\\Active\\ai-pet\\HANDOFF.md', 'D:\\01_Projects\\Active\\ai-pet'), 'HANDOFF.md');
  assert.equal(shortPath('D:\\p\\doc\\HANDOFF.md', 'D:\\p'), 'doc\\HANDOFF.md');
  assert.equal(shortPath('C:\\elsewhere\\HANDOFF.md', 'D:\\p'), 'C:\\elsewhere\\HANDOFF.md');
  assert.equal(shortPath('HANDOFF.md', 'D:\\p'), 'HANDOFF.md');
  assert.equal(shortPath('D:\\p\\HANDOFF.md', ''), 'D:\\p\\HANDOFF.md');
});

test('router handoff stays a one-line takeover and does not send --from', () => {
  const { routerTakeoverPrompt } = require('../src/main/handoff');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-router-home-'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-router-handoff-'));
  try {
    fs.mkdirSync(path.join(home, '.zcode', 'skills', 'takeover'), { recursive: true });
    fs.writeFileSync(path.join(home, '.zcode', 'skills', 'takeover', 'SKILL.md'), '# takeover');
    const file = path.join(dir, 'HANDOFF-淘宝选型.md');
    fs.writeFileSync(file, [
      '# HANDOFF — 淘宝选型',
      '<!-- ai-pet-handoff:' + JSON.stringify({ host: 'zcode', engageId: 'T-1', takeover: '$takeover 淘宝选型' }) + ' -->',
      '',
      '## 当前任务',
      '一行卡，不是会话尾部。',
    ].join('\n'));
    assert.equal(routerTakeoverPrompt(file, { tool: 'zcode', home, from: 'zcode:C:/db.sqlite#sess', reader: 'C:/reader.js' }), '$takeover 淘宝选型');
    const bad = path.join(dir, 'HANDOFF-坏指针.md');
    fs.writeFileSync(bad, '# HANDOFF — 坏指针\n<!-- ai-pet-handoff:' + JSON.stringify({ takeover: '$takeover --from "zcode:C:/db.sqlite#sess"' }) + ' -->\n');
    const line = routerTakeoverPrompt(bad, { tool: 'zcode', home, from: 'zcode:C:/db.sqlite#sess', reader: 'C:/session-reader.js', locateWorkspace: true });
    assert.equal(line, '$takeover 坏指针');
    assert.equal(line.includes('--from'), false);
    assert.equal(line.includes('\n'), false);
    const digest = path.join(dir, 'HANDOFF-换工具.md');
    fs.writeFileSync(digest, '# HANDOFF — 换工具\n<!-- ai-pet-handoff:' + JSON.stringify({ takeover: '$takeover 换工具\n' + '摘要行\n'.repeat(40) }) + ' -->\n');
    assert.equal(routerTakeoverPrompt(digest, { tool: 'zcode', home }), '$takeover 换工具');
    const plain = path.join(dir, 'HANDOFF-没有标记.md');
    fs.writeFileSync(plain, '# HANDOFF — 没有标记\n');
    assert.equal(routerTakeoverPrompt(plain, { tool: 'zcode', home, from: 'zcode:C:/db.sqlite#sess' }), '$takeover 没有标记');
    const main = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
    assert.match(main, /routerTakeoverPrompt\(latest\.file/);
    assert.match(main, /routerTakeoverPrompt\(job\.file/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('write prompt is just the skill command when the source tool has the handoff skill', () => {
  const { writePrompt } = require('../src/main/handoff');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-skill-'));
  for (const d of ['.claude', '.codex', '.zcode', '.workbuddy']) { fs.mkdirSync(path.join(home, d, 'skills', 'handoff'), { recursive: true }); fs.writeFileSync(path.join(home, d, 'skills', 'handoff', 'SKILL.md'), 'x'); }
  assert.equal(writePrompt('claude', home), '/handoff');
  assert.equal(writePrompt('codex', home), '$handoff');
  // 没装技能（DSH 这里没建）或不认识的工具：发完整说明
  const fallback = writePrompt('deepseek', home);
  assert.match(fallback, /~\/\.handoff\/cache\/.*Windows 绝对路径.*latest\.txt.*wslpath -w.*latest\.txt/);
  assert.doesNotMatch(fallback, /[\r\n]/);
  assert.equal(writePrompt('zcode', home), '$handoff');
  assert.equal(writePrompt('workbuddy', home), '/handoff');
  assert.equal(writePrompt('gemini', home), fallback);
  assert.equal(writePrompt('kimi', home), fallback);
});

test('handoff distinguishes a scratch session directory from repeated explicit command workdirs', () => {
  const h=require('../src/main/handoff-api'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'pet-workspace-'));
  try {
    const cwd=path.join(dir,'chat'),actual=path.join(dir,'actual project'),other=path.join(dir,'reference');
    for(const p of [cwd,actual,other])fs.mkdirSync(path.join(p,'.git'),{recursive:true});
    const item={role:'tool',t:'exec',full:JSON.stringify({cmd:'git status',workdir:actual})};
    assert.equal(h.projectRoot([item,item],'Ubuntu',cwd),actual);
    // Reading references from another project must not override the session directory.
    assert.equal(h.projectRoot([{role:'tool',t:'read '+other+'\\file.js'}],'Ubuntu',cwd),cwd);
    const js={role:'tool',t:'exec',full:'await tools.exec_command({cmd:"git status",workdir:'+JSON.stringify(actual)+'});'};
    assert.equal(h.projectRoot([js,js],'Ubuntu',cwd),actual);
    const file=path.join(cwd,'HANDOFF.md');
    fs.writeFileSync(file,h.compose({body:'# HANDOFF — QA',user:[],kind:'codex',transcript:'fixture',root:actual,sessionCwd:cwd}));
    assert.equal(require('../src/main/handoff').workspaceOf(file),actual);
    fs.writeFileSync(file,'<!-- ai-pet-project:{"root":"not-absolute"} -->');
    assert.equal(require('../src/main/handoff').workspaceOf(file),cwd);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

test('handoff time estimate scales with content and compaction, calibrates per model and admits overruns', () => {
  const h=require('../src/main/handoff-estimate');
  const small=h.estimate({records:5,digestChars:1000},[],'model-a');
  const large=h.estimate({records:400,digestChars:60000,compactChars:120000},[],'model-a');
  assert.equal(small.requests,1);assert.equal(large.requests,2);assert.ok(large.seconds>small.seconds);
  const slow=h.estimate({records:5,digestChars:1000},[{model:'model-a',work:small.work,seconds:small.seconds*2}],'model-a');
  assert.equal(slow.calibrated,true);assert.ok(slow.seconds>small.seconds);
  assert.equal(h.estimate({records:5,digestChars:1000},[{model:'other',work:1,seconds:100}],'model-a').calibrated,false);
  assert.match(h.status(small,0),/预计共/);assert.match(h.status(small,small.maxSec+1),/超过预估/);
});

test('handoff API emits a content estimate and separate workspace metadata using only a local fixture response', async () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pet-plan-'));
  try {
    const actual=path.join(dir,'actual project'),chat=path.join(dir,'chat'),transcript=path.join(dir,'source.jsonl'),marker=path.join(dir,'marker.txt');
    fs.mkdirSync(actual);fs.mkdirSync(chat);
    const rows=[{type:'session_meta',payload:{cwd:chat}},...Array.from({length:2},()=>({type:'response_item',payload:{type:'function_call',name:'exec_command',arguments:JSON.stringify({cmd:'git status',workdir:actual})}})),{type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:'修复项目路径'}]}}];
    fs.writeFileSync(transcript,rows.map(r=>JSON.stringify(r)).join('\n'));
    const api=require('../src/main/handoff-api');
    let plan,timing,requests=0;const phases=[];
    const file=await api.run({kind:'codex',dirs:[dir],session:transcript,latestFile:marker,api:{apiKey:'fixture',model:'fixture-model'},
      request:async()=>{requests++;return {ok:true,status:200,data:{choices:[{message:{content:'# HANDOFF — QA\n## 1. 目标\n## 3. 决策'}}]}};},
      onRead:(root,meta)=>{assert.equal(root,actual);assert.equal(meta.cwd,chat);plan=meta.estimate;},onPhase:p=>phases.push(p),onTiming:t=>{timing=t;}});
    assert.equal(requests,1);assert.equal(plan.requests,1);assert.ok(plan.maxSec>plan.minSec);assert.ok(timing.seconds>0);assert.equal(timing.model,'fixture-model');
    assert.deepEqual(phases,['整理交接']);assert.equal(require('../src/main/handoff').workspaceOf(file),actual);
    assert.ok(fs.readFileSync(file,'utf8').includes('会话启动目录：'+chat));assert.equal(fs.readFileSync(marker,'utf8').trim(),file);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

test('Codex defaults to automatic transfer with multiple sessions, while an explicitly missing selection still stops', async () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pet-source-'));
  try {
    const h=mockedModule('src/main/handoff-api.js',{'./handoff':{LATEST:path.join(dir,'latest.txt')}});
    const sessions=path.join(dir,'sessions','2026','10','23');fs.mkdirSync(sessions,{recursive:true});
    for(const n of ['a','b'])fs.writeFileSync(path.join(sessions,n+'.jsonl'),[
      JSON.stringify({type:'session_meta',payload:{cwd:dir}}),
      JSON.stringify({type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:n}]}}),
    ].join('\n'));
    fs.utimesSync(path.join(sessions,'a.jsonl'),1,1);fs.utimesSync(path.join(sessions,'b.jsonl'),2,2);
    let calls=0,selected;const request=async()=>{calls++;return {ok:true,status:200,data:{choices:[{message:{content:'# HANDOFF — fixture'}}]}};};
    await h.run({kind:'codex',dirs:[dir],api:{apiKey:'fixture'},request,onRead:(_root,meta)=>{selected=meta.transcript;}});
    assert.equal(selected,path.join(sessions,'b.jsonl'));assert.equal(calls,1);
    await assert.rejects(h.run({kind:'codex',dirs:[dir],api:{apiKey:'fixture'},request,session:path.join(dir,'missing.jsonl')}),e=>e.code==='SOURCE_SELECTION_REQUIRED');
    assert.equal(calls,1);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

test('API handoff does not mistake tool-internal git repos for the project root', () => {
  const h = require('../src/main/handoff-api');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'root-'));
  try {
    const cwd = path.join(tmp, 'pintu'); fs.mkdirSync(cwd);
    const toolRepo = path.join(tmp, 'memories'); fs.mkdirSync(path.join(toolRepo, '.git'), { recursive: true });
    const nested = path.join(cwd, 'Host'); fs.mkdirSync(path.join(nested, '.git'), { recursive: true });
    const items = [{ role: 'tool', full: `read ${toolRepo}\\MEMORY.md` }, { role: 'tool', full: `write ${toolRepo}\\raw.md` }];
    // 提到的仓库跟 cwd 无关 → 用 cwd，绝不能落到 Codex 自己的 memories 仓库
    assert.equal(h.projectRoot(items, 'Ubuntu', cwd), cwd);
    // cwd 里的嵌套仓库仍然算项目
    assert.equal(h.projectRoot([{ role: 'tool', full: `edit ${nested}\\x.cs` }], 'Ubuntu', cwd), nested);
    // 会话从家目录启动时，仍然认提到的仓库
    assert.equal(h.projectRoot(items, 'Ubuntu', os.homedir()), toolRepo);
    // ~/.codex 下的仓库即使有 .git 也不算项目
    const internal = path.join(os.homedir(), '.codex', 'memories-fake');
    assert.equal(h.projectRoot([{ role: 'tool', full: `read ${internal}\\x.md` }], 'Ubuntu', cwd), cwd);
    // 上级伞仓库只盖住 cwd（cwd 自己不是仓库）：交接跟着会话工作区走，不升到伞仓库根
    const day = path.join(tmp, 'docs', '2026-10-10', 'kk');
    fs.mkdirSync(path.join(tmp, 'docs', '.git'), { recursive: true }); fs.mkdirSync(day, { recursive: true });
    const dayItems = [{ role: 'tool', full: `read ${day}\\HANDOFF.md` }, { role: 'tool', full: `edit ${day}\\a.js` }, { role: 'tool', full: `edit ${day}\\b.js` }];
    assert.equal(h.projectRoot(dayItems, 'Ubuntu', day), day);
    // 2026/10/23 21:11 用户实测：会话开在 kk 草稿目录（非 git）、活全在 D 盘的 ai-pet 仓库——
    // 提及 ≥5 次时按真实仓库走，交接文件和工作区都落 ai-pet，别停在 kk
    const scratch = path.join(tmp, 'kk'), repo = path.join(tmp, 'ai-pet');
    fs.mkdirSync(scratch, { recursive: true }); fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
    const repoItems = [1, 2, 3, 4, 5, 6].map((i) => ({ role: 'tool', full: `edit ${path.join(repo, 'f' + i + '.js')}` }));
    assert.equal(h.projectRoot(repoItems, 'Ubuntu', scratch), repo, '草稿目录里集中改另一个仓库 → 按仓库');
    assert.equal(h.projectRoot(repoItems.slice(0, 2), 'Ubuntu', scratch), scratch, '只提两次不算，零星引用不动摇会话目录');
    fs.mkdirSync(path.join(scratch, '.git'), { recursive: true });
    assert.equal(h.projectRoot(repoItems, 'Ubuntu', scratch), scratch, 'cwd 自己是仓库时仍然优先 cwd');
    fs.rmSync(path.join(scratch, '.git'), { recursive: true, force: true });
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('handoff files parked in the global .handoff cache expose no workspace', () => {
  const handoff = require('../src/main/handoff');
  const cache = path.dirname(handoff.LATEST);
  const existed = fs.existsSync(cache);
  fs.mkdirSync(cache, { recursive: true });
  const file = path.join(cache, `HANDOFF-test-${process.pid}.md`);
  fs.writeFileSync(file, '# HANDOFF — 没识别出项目时先停在这里\n\n正文\n');
  try {
    // 没有项目标记又躺在全局缓存里 → 不当工作区，主进程会弹目录选择并搬走文件
    assert.equal(handoff.workspaceOf(file), null);
    assert.throws(() => handoff.placeInWorkspace(file, cache), /实际项目文件夹/);
  } finally { fs.rmSync(file, { force: true }); if (!existed) fs.rmdirSync(cache); }
});

test('handoff marker falls back to the last existing file when the newest entry is gone', () => {
  const { latest } = require('../src/main/handoff');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-marker-'));
  try {
    const a = path.join(dir, 'A.md'), b = path.join(dir, 'B.md'), marker = path.join(dir, 'latest.txt');
    fs.writeFileSync(a, 'a'); fs.writeFileSync(b, 'b');
    fs.writeFileSync(marker, [a, b, path.join(dir, 'gone.md')].join('\n') + '\n');
    const l = latest(marker);
    assert.equal(l.file, b);
    assert.equal(l.line, 2); assert.equal(l.total, 3);
    // 全都不在时仍然是 null，而不是抛错
    fs.writeFileSync(marker, path.join(dir, 'gone1.md') + '\n' + path.join(dir, 'gone2.md') + '\n');
    assert.equal(latest(marker), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('API handoff lists recent sessions with names and freshness for the picker', () => {
  const h = require('../src/main/handoff-api');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sess-'));
  try {
    const proj = path.join(dir, 'projects', 'p'); fs.mkdirSync(proj, { recursive: true });
    fs.writeFileSync(path.join(proj, 'a.jsonl'), JSON.stringify({ type: 'ai-title', aiTitle: '甲会话' }) + '\n');
    fs.writeFileSync(path.join(proj, 'b.jsonl'), JSON.stringify({ type: 'ai-title', aiTitle: '乙会话' }) + '\n');
    const list = h.recentSessions('claude', [dir], 5);
    assert.equal(list.length, 2);
    assert.deepEqual(list.map((x) => x.name).sort(), ['乙会话', '甲会话']);
    assert.ok(list.every((x) => x.fresh && typeof x.file === 'string'), '每个候选都要带新鲜度');
    // 标题按文件大小缓存、只读新增：追加改名行要读到，追加普通行要保留旧名
    fs.appendFileSync(path.join(proj, 'a.jsonl'), 'x'.repeat(9000) + '\n' + JSON.stringify({ type: 'ai-title', aiTitle: '甲改名' }) + '\n');
    assert.ok(h.recentSessions('claude', [dir], 5).some((x) => x.name === '甲改名'));
    fs.appendFileSync(path.join(proj, 'a.jsonl'), 'y'.repeat(9000) + '\n');
    assert.ok(h.recentSessions('claude', [dir], 5).some((x) => x.name === '甲改名'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('API handoff compacts a very long session instead of silently dropping the oldest turns', async () => {
  const h = require('../src/main/handoff-api');
  const big = Array.from({ length: 60 }, (_, i) => ({ role: 'user', t: '很长的历史 ' + 'x'.repeat(4000) + ' #' + i }));
  const calls = [];
  const request = async (url, opts) => { calls.push(JSON.parse(opts.body)); return { ok: true, status: 200, data: { choices: [{ message: { content: '压缩后的历史要点' } }] } }; };
  const api = { apiKey: 'k', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' };
  const d = await h.digestFor(big, { api, request });
  assert.equal(calls.length, 1, '超长会话要多花一次压缩调用');
  assert.match(d.digest, /【更早的 \d+ 条已压缩】/);
  assert.match(d.digest, /压缩后的历史要点/);
  assert.ok(d.compacted > 0);
  // 短会话不压缩、一次调用都不花
  let n = 0;
  const d2 = await h.digestFor([{ role: 'user', t: '一句话' }], { api, request: async () => { n++; return { ok: true, status: 200, data: { choices: [{ message: { content: 'x' } }] } }; } });
  assert.equal(n, 0); assert.equal(d2.compacted, 0);
  // 压缩失败时退回普通 digest，不把整个交接搞挂
  const d3 = await h.digestFor(big, { api, request: async () => { throw new Error('boom'); } });
  assert.equal(d3.compacted, 0); assert.ok(d3.digest.length > 0);
});

test('API handoff archives the oldest per-session handoffs instead of deleting anything', () => {
  const h = require('../src/main/handoff-api');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prune-'));
  try {
    const head = '# HANDOFF — x\n（由 AI 桌宠用 DeepSeek 按对话记录整理）\n';
    for (let i = 0; i < 12; i++) {
      const f = path.join(dir, `HANDOFF-会话${i}.md`);
      fs.writeFileSync(f, head); fs.utimesSync(f, new Date(2026, 9, 1, 0, i), new Date(2026, 9, 1, 0, i));
    }
    fs.writeFileSync(path.join(dir, 'HANDOFF-我自己写的.md'), '用户手写，不含桌宠标记');
    fs.writeFileSync(path.join(dir, 'HANDOFF.md'), head);
    const moved = h.pruneOldHandoffs(dir, 10);
    assert.equal(moved.length, 2);
    assert.equal(fs.readdirSync(dir).filter((n) => /^HANDOFF-会话/.test(n)).length, 10);
    assert.ok(fs.existsSync(path.join(dir, 'HANDOFF-我自己写的.md')), '用户自己的文件不能动');
    assert.ok(fs.existsSync(path.join(dir, 'HANDOFF.md')), '主交接文件不能动');
    // 少于阈值时什么都不做
    assert.deepEqual(h.pruneOldHandoffs(dir, 50), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('API handoff reads WorkBuddy sessions and keeps the real prompt out of the system reminder', () => {
  const h = require('../src/main/handoff-api');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-'));
  try {
    const proj = path.join(dir, 'projects', 'c-Users-x-WorkBuddy'); fs.mkdirSync(proj, { recursive: true });
    const file = path.join(proj, 'abc.jsonl');
    const rows = [
      { type: 'ai-title', aiTitle: '获取会议纪要', cwd: 'C:\\Users\\x\\WorkBuddy\\2026-10-20' },
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<system-reminder data-role="user-context"><user_info>OS</user_info></system-reminder>\n<user_query>帮我整理会议纪要</user_query>' }] },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '好的' }, { type: 'function_call', name: 'shell', arguments: '{"cmd":"ls D:/proj"}' }] },
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<system-reminder>x</system-reminder>' }] },
    ];
    fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    assert.equal(h.newestTranscript('workbuddy', [dir]), file);
    const r = h.parseTranscript(h.readTranscript(file), 'workbuddy');
    assert.deepEqual(r.user, ['帮我整理会议纪要']);
    assert.equal(r.cwd, 'C:\\Users\\x\\WorkBuddy\\2026-10-20');
    assert.ok(r.items.some((i) => i.role === 'tool' && i.full.includes('D:/proj')), '工具调用要保留完整参数供路径扫描');
    assert.equal(h.threadLabel('workbuddy', file, dir).name, '获取会议纪要');
    // 没有用户发言的会话不能被选中
    fs.writeFileSync(path.join(proj, 'empty.jsonl'), JSON.stringify({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'hi' }] }) + '\n');
    assert.equal(h.newestTranscript('workbuddy', [dir]), file);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('T-105 右键自绘菜单走窗口路径：发模型、按锚点放 bounds、贴右沿翻左、prepare 预建复用、光标兜底', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const start = source.indexOf('// ---------- 自绘右键菜单（T-105）');
  const end = source.indexOf('registerTransferIpc()', start);
  assert.ok(start >= 0 && end > start, '找到自绘菜单源码段');
  const block = source.slice(start, end);

  const handlers = {};
  let modelCalls = 0, created = 0, shown = 0, visible = false, bounds = null, popped = null;
  const sent = [];
  const wcListeners = {};
  let winWebContents = null;
  function makeWin() {
    const webContents = { on: (ev, fn) => { wcListeners[ev] = fn; }, send: (ch, p) => sent.push({ ch, p }) };
    winWebContents = webContents;
    return {
      webContents, isDestroyed: () => false, isVisible: () => visible,
      setBounds: (b) => { bounds = { ...b }; }, show: () => { visible = true; shown++; }, focus: () => {},
      destroy: () => {}, setMenu: () => {}, setAlwaysOnTop: () => {}, setVisibleOnAllWorkspaces: () => {}, loadFile: () => {}, on: () => {},
    };
  }
  class FakeBrowserWindow { constructor() { created++; return makeWin(); } }

  const geometry = require('../src/main/geometry');
  const ctx = vm.createContext({
    ipcMain: { on: (ch, fn) => { handlers[ch] = fn; } },
    petMenuModel: () => { modelCalls++; return { groups: [{ items: [{ id: 'headpat', label: '摸摸头', icon: '✋', enabled: true }] }], clicks: new Map([['headpat', () => {}]]) }; },
    petMenuTemplate: () => [],
    Menu: { buildFromTemplate: () => ({ popup: (o) => { popped = o; } }) },
    BrowserWindow: FakeBrowserWindow, geometry,
    path: require('path'), __dirname: path.join(__dirname, '..', 'src', 'main'), ROOT: path.join(__dirname, '..'),
    log: () => {}, setTimeout: () => 0, clearTimeout: () => {},
    petWin: { getBounds: () => ({ x: 1500, y: 700, width: 300, height: 360 }) },
    screen: { getCursorScreenPoint: () => ({ x: 1620, y: 850 }), getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1032 } }) },
    petRect: () => ({ x: 1520, y: 750, width: 180, height: 260 }),
    displayFor: () => ({ id: 1 }),
    areaFor: () => ({ x: 0, y: 0, width: 1920, height: 1032 }),
  });
  vm.runInContext(block, ctx);

  // 右键按下：预建模型 + 建出隐藏窗口
  handlers['menu:prepare']();
  assert.equal(modelCalls, 1, 'prepare 预建一次模型');
  assert.equal(created, 1, 'prepare 建出隐藏窗口');
  wcListeners['did-finish-load'](); // 模拟渲染端加载完成

  // 右键松开：复用预建模型、给菜单窗口发模型、不重复建窗
  handlers['context-menu'](null, { x: 200, y: 50, left: 20 });
  assert.equal(modelCalls, 1, 'context-menu 复用预建模型，不再重建');
  assert.equal(created, 1, 'context-menu 不重复建窗');
  assert.equal(sent.filter((s) => s.ch === 'petmenu:model').length, 1, '给菜单窗口发一次模型');

  // 渲染端回报尺寸：右侧放得下 → 贴桌宠右缘 + 6，纵向夹进工作区下沿留 8px
  handlers['petmenu:resize']({ sender: winWebContents }, { width: 200, height: 300 });
  assert.equal(shown, 1, '首次 resize 显示并聚焦');
  assert.equal(bounds.x, 1706, '菜单贴桌宠右缘 + 6');
  assert.equal(bounds.y, 724, '菜单顶部夹到工作区下沿留 8px');
  assert.equal(bounds.width, 200); assert.equal(bounds.height, 300);

  // 光标兜底：回落到原生菜单时无锚点，用光标屏幕点相对桌宠窗口定位
  vm.runInContext('fallbackPetMenuPopup()', ctx);
  assert.equal(popped.x, 120, '1620-1500'); assert.equal(popped.y, 150, '850-700');

  // 贴右沿：工作区变窄 → 菜单翻到桌宠左侧（贴可见左缘 - 6 - 宽）
  ctx.areaFor = () => ({ x: 0, y: 0, width: 1800, height: 1032 });
  ctx.petWin = { getBounds: () => ({ x: 1600, y: 700, width: 300, height: 360 }) };
  ctx.petRect = () => ({ x: 1620, y: 750, width: 180, height: 260 });
  handlers['context-menu'](null, { x: 200, y: 50, left: 20 });
  handlers['petmenu:resize']({ sender: winWebContents }, { width: 200, height: 300 });
  assert.equal(bounds.x, 1414, '右侧放不下翻到左侧');
  assert.equal(bounds.y, 724);
});

test('handoff Esc arbitration: pet focused cancels at once; otherwise first Esc goes back to the app and a quick second one cancels', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const log = []; let focused = null, registered = false, timers = [], clock = 1000;
  const ctx = vm.createContext({
    Date: { now: () => clock }, setTimeout: (fn) => timers.push(fn),
    BrowserWindow: { getFocusedWindow: () => focused },
    winsnap: { available: () => true, tapKey: (vk) => log.push('tap ' + vk) },
    globalShortcut: { isRegistered: () => registered, register: () => { registered = true; log.push('reg'); }, unregister: () => { registered = false; log.push('unreg'); } },
    handoffAction: (x) => { log.push(x.action); ctx.handoffJob = null; },
    handoffJob: { id: 1 },
  });
  vm.runInContext(source.slice(source.indexOf('let escAt = 0;'), source.indexOf('function handoffAction(')), ctx);
  vm.runInContext('escToCancel(true)', ctx);
  vm.runInContext('onHandoffEsc()', ctx);
  assert.deepEqual(log, ['reg', 'unreg', 'tap 27'], '别的应用在前台：第一下 Esc 原样还回去');
  timers.shift()(); assert.equal(registered, true, '还完键重新占住 Esc');
  clock += 2000; log.length = 0;
  vm.runInContext('onHandoffEsc()', ctx);
  assert.deepEqual(log, ['unreg', 'tap 27'], '隔太久的第二下仍算新的第一下');
  timers.shift()(); clock += 400; log.length = 0;
  vm.runInContext('onHandoffEsc()', ctx);
  assert.deepEqual(log, ['cancel'], '1 秒内连按两下取消交接，不再还键');
  ctx.handoffJob = { id: 2 }; focused = {}; log.length = 0; clock += 5000;
  vm.runInContext('onHandoffEsc()', ctx);
  assert.deepEqual(log, ['cancel'], '桌宠自己在前台：一下就取消');
  ctx.winsnap.available = () => false; registered = false; log.length = 0;
  vm.runInContext('escToCancel(true)', ctx);
  assert.deepEqual(log, [], '还不了键时不占用全局 Esc');
});

test('flat transfer selection returns from a chosen session to tools and retains the pin across back navigation', () => {
  const flow=require('../src/shared/transfer-flow');
  let state=flow.initial();state=flow.change(state,{type:'target',target:1});assert.equal(state.view,'modes');
  state=flow.change(state,{type:'sessions'});const selected={file:'source-b',name:'B'};
  state=flow.change(state,{type:'session',session:selected});assert.equal(state.view,'targets');assert.equal(state.target,null);assert.equal(state.session,selected);
  state=flow.change(state,{type:'target',target:2});state=flow.change(state,{type:'back'});assert.equal(state.view,'targets');assert.equal(state.session,selected);
  state=flow.change(state,{type:'session',session:null});assert.equal(state.session,null);
});

test('flat transfer opens from the pet menu without nesting tools in native submenus', () => {
  const source=fs.readFileSync(path.join(__dirname,'../src/main/main.js'),'utf8');
  assert.match(source,/label: '转接到其他工具…', click: \(\) => openHandoffPicker\(\)/);
  assert.ok(!source.includes('function handoffMenu('));assert.ok(!source.includes('function sessionMenu('));
  const html=fs.readFileSync(path.join(__dirname,'../src/renderer/transfer.html'),'utf8');
  assert.match(html,/<details id="more">[\s\S]*DS 总结后接手/);
});

test('source probe pops a menu with readable tools, in the same style as the session picker', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const popped = [];
  const ctx = vm.createContext({ ...capabilityStubs(true),
    path, console, log: () => {}, transcriptDirs: () => ['D:\\x'],
    petWin: { id: 1, getBounds: () => ({ x: 1500, y: 900, width: 220, height: 220 }) },
    screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) },
    Menu: { buildFromTemplate: (t) => ({ popup: (o) => popped.push({ t, o }) }) },
    handoffApi: {
      recentSessions: (k) => (k === 'codex' ? [] : [{ name: `${k} 会话`, project: k === 'zcode' ? '默认工作区' : '', fresh: '3 分钟前动过' }]),
    },
  });
  vm.runInContext(source.slice(source.indexOf('function probeSources('), source.indexOf('let transferDialog =')), ctx);
  const rows = vm.runInContext('probeSources()', ctx);
  assert.equal(rows.length, 6);
  assert.equal(rows.filter((r) => r.ok).length, 5);
  assert.equal(popped.length, 1);
  const t = popped[0].t;
  assert.equal(t[0].label, '可读来源 5/6');
  assert.equal(t[0].enabled, false);
  const items = t.filter((x) => x.type !== 'separator');
  assert.equal(items.length, 7);
  assert.equal(items[1].label, '✓ Claude：claude 会话 · 3 分钟前动过');
  assert.match(items.find((x) => x.label.includes('ZCode')).label, /（默认工作区）/);
  assert.equal(items.find((x) => x.label.includes('Codex')).label, '✗ Codex：没找到记录');
  assert.ok(items.every((x) => x.enabled === false), '只是展示，点了不该有动作');
  assert.equal(popped[0].o.window.id, 1, '菜单要挂在桌宠窗口上弹出');
  assert.equal(typeof popped[0].o.x, 'number'); assert.equal(typeof popped[0].o.y, 'number');
  // popup 用「相对窗口」的偏移：桌宠在 (1500,900)，菜单要落在它左边、稍微靠下
  assert.equal(popped[0].o.x, -340, 'x 是相对窗口的偏移，不是屏幕坐标');
  // 桌宠贴着屏幕下沿时会往上让：900+60 被 1080-280 夹住 → 相对偏移 -100
  assert.equal(popped[0].o.y, -100);
});

test('API handoff reads ZCode sessions straight from its sqlite store', () => {
  const h = require('../src/main/handoff-api');
  const { DatabaseSync } = require('node:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-'));
  try {
    const dbPath = path.join(dir, 'cli', 'db', 'db.sqlite'); fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const db = new DatabaseSync(dbPath);
    db.exec('create table session (id text, title text, directory text, time_created integer, time_updated integer, task_type text, time_deleted integer)');
    db.exec('create table message (id text, session_id text, time_created integer, data text)');
    db.exec('create table part (id text, message_id text, session_id text, time_created integer, sequence integer, data text)');
    const now = Date.now();
    db.prepare('insert into session values (?,?,?,?,?,?,?)').run('sess_1', '配字幕，翻译', 'D:\\proj', now - 3600000, now - 60000, 'interactive', null);
    db.prepare('insert into message values (?,?,?,?)').run('m1', 'sess_1', now - 3000000, JSON.stringify({ role: 'user' }));
    db.prepare('insert into message values (?,?,?,?)').run('m2', 'sess_1', now - 2900000, JSON.stringify({ role: 'assistant' }));
    db.prepare('insert into part values (?,?,?,?,?,?)').run('p1', 'm1', 'sess_1', now - 3000000, 0, JSON.stringify({ type: 'text', text: '配字幕，翻译' }));
    db.prepare('insert into part values (?,?,?,?,?,?)').run('p2', 'm2', 'sess_1', now - 2900000, 0, JSON.stringify({ type: 'text', text: '好的' }));
    db.prepare('insert into part values (?,?,?,?,?,?)').run('p3', 'm2', 'sess_1', now - 2890000, 1, JSON.stringify({ type: 'tool', tool: 'shell', state: { input: { cmd: 'ls D:/proj' } } }));
    db.close();
    const file = h.newestTranscript('zcode', [dir]);
    assert.ok(file.startsWith('zcode:'), 'ZCode 的会话用合成路径表示');
    const r = h.parseTranscript(h.readTranscript(file), 'zcode');
    assert.deepEqual(r.user, ['配字幕，翻译']);
    assert.equal(r.cwd, 'D:\\proj');
    assert.ok(r.items.some((i) => i.role === 'tool' && i.full.includes('D:/proj')), '工具参数要保留供路径扫描');
    const l = h.threadLabel('zcode', file, dir);
    assert.equal(l.name, '配字幕，翻译');
    assert.ok(l.minutes <= 2, '新鲜度按 session.time_updated 算');
    assert.equal(h.recentSessions('zcode', [dir], 3)[0].name, '配字幕，翻译');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('ZCode digest drops UI-hidden reminders so they do not fill the 60000-character budget', () => {
  const h = require('../src/main/handoff-api');
  const { DatabaseSync } = require('node:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhide-'));
  try {
    const dbPath = path.join(dir, 'cli', 'db', 'db.sqlite');
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const db = new DatabaseSync(dbPath);
    db.exec('create table session (id text, title text, directory text, time_created integer, time_updated integer, task_type text, time_deleted integer)');
    db.exec('create table message (id text, session_id text, time_created integer, data text)');
    db.exec('create table part (id text, message_id text, session_id text, time_created integer, sequence integer, data text)');
    const now = 1700000000000;
    db.prepare('insert into session values (?,?,?,?,?,?,?)').run('sess_1', '修字幕', 'D:\\proj', now, now, 'interactive', null);
    const msg = db.prepare('insert into message values (?,?,?,?)');
    const part = db.prepare('insert into part values (?,?,?,?,?,?)');
    const add = (id, t, data, text, extra) => {
      msg.run(id, 'sess_1', t, JSON.stringify(data));
      part.run('p-' + id, id, 'sess_1', t, 0, JSON.stringify({ type: 'text', text }));
      if (extra) part.run('t-' + id, id, 'sess_1', t, 1, JSON.stringify(extra));
    };
    add('early', now, { role: 'user', semantics: { uiVisibility: 'visible', kind: 'user_prompt' } }, 'EARLY_VISIBLE_CONSTRAINT 不要改配色');
    add('ai', now + 1, { role: 'assistant', semantics: { uiVisibility: 'visible', kind: 'assistant_response' } }, 'ASSISTANT_KEEP 按这个做', { type: 'tool', tool: 'shell', state: { input: { cmd: 'git status D:/proj' } } });
    add('wording', now + 2, { role: 'user', semantics: { uiVisibility: 'visible', kind: 'user_prompt' } }, 'KEEP_WORDING 正文里出现 system_reminder 这个词也要留着');
    add('hidden-user', now + 3, { role: 'user', semantics: { uiVisibility: 'hidden', kind: 'user_prompt' } }, 'DROP_HIDDEN_USER 这条虽然 kind 是 user_prompt 但界面隐藏');
    add('todo-visible', now + 4, { role: 'user', semantics: { uiVisibility: 'visible', kind: 'todo_reminder' } }, 'DROP_TODO_REMINDER 可见性写成 visible 也丢掉');
    add('sys-visible', now + 5, { role: 'user', semantics: { uiVisibility: 'visible', kind: 'system_reminder' } }, 'DROP_SYSTEM_REMINDER 界面标了 visible 也丢掉');
    add('bg-visible', now + 6, { role: 'user', semantics: { kind: 'background_notification' } }, 'DROP_BACKGROUND_NOTIFICATION 没写 uiVisibility 也丢掉');
    add('hidden-ai', now + 7, { role: 'assistant', semantics: { uiVisibility: 'hidden', kind: 'assistant_response' } }, 'DROP_HIDDEN_ASSISTANT', { type: 'tool', tool: 'shell', state: { input: { cmd: 'DROP_HIDDEN_TOOL echo secret' } } });
    const kinds = ['system_reminder', 'background_notification', 'todo_reminder'];
    for (let i = 0; i < 24; i++) {
      const kind = kinds[i % 3];
      add('pad' + i, now + 10 + i, { role: 'user', semantics: { uiVisibility: 'hidden', kind } }, 'DROP_PAD_' + kind + ' ' + '隐'.repeat(4000));
    }
    add('fork', now + 50, { role: 'user', semantics: { uiVisibility: 'hidden', kind: 'fork_notice' } }, 'DROP_UI_HIDDEN fork notice');
    add('late', now + 60, { role: 'user', semantics: { uiVisibility: 'visible', kind: 'user_prompt' } }, 'LATE_VISIBLE_PROMPT 继续修字幕');
    add('legacy', now + 61, { role: 'user' }, 'LEGACY_VISIBLE 没有 semantics 的旧用户消息');
    db.close();
    const raw = h.readTranscript('zcode:' + dbPath + '#sess_1');
    const parsed = h.parseTranscript(raw, 'zcode');
    assert.deepEqual(parsed.user, [
      'EARLY_VISIBLE_CONSTRAINT 不要改配色',
      'KEEP_WORDING 正文里出现 system_reminder 这个词也要留着',
      'LATE_VISIBLE_PROMPT 继续修字幕',
      'LEGACY_VISIBLE 没有 semantics 的旧用户消息',
    ]);
    const digest = h.buildDigest(parsed.items);
    assert.match(digest, /EARLY_VISIBLE_CONSTRAINT/);
    assert.match(digest, /KEEP_WORDING/);
    assert.match(digest, /LATE_VISIBLE_PROMPT/);
    assert.match(digest, /LEGACY_VISIBLE/);
    assert.match(digest, /ASSISTANT_KEEP/);
    assert.match(digest, /git status D:\/proj/);
    for (const marker of ['DROP_HIDDEN_USER', 'DROP_TODO_REMINDER', 'DROP_SYSTEM_REMINDER', 'DROP_BACKGROUND_NOTIFICATION', 'DROP_HIDDEN_ASSISTANT', 'DROP_HIDDEN_TOOL', 'DROP_PAD_system_reminder', 'DROP_PAD_background_notification', 'DROP_PAD_todo_reminder', 'DROP_UI_HIDDEN']) {
      assert.equal(digest.includes(marker), false, marker);
      assert.equal(raw.includes(marker), false, marker + ' leaked into transcript');
    }
    assert.ok(digest.length < 20000, 'hidden reminders must not consume the 60000-character digest');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('API handoff falls back to the most mentioned folder when the session runs inside a tool workspace', () => {
  const h = require('../src/main/handoff-api');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwd-'));
  try {
    const work = path.join(dir, 'VideoCaptioner', 'work-dir'); fs.mkdirSync(work, { recursive: true });
    const items = [1, 2, 3, 4].map((i) => ({ role: 'tool', full: JSON.stringify({ cmd: `cat ${path.join(work, 'f' + i + '.py')}` }) }));
    assert.equal(h.commonDir(items, 'Ubuntu'), work);
    // 只提过一次的目录不算（避免临时文件把项目根带偏）
    assert.equal(h.commonDir([items[0]], 'Ubuntu'), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('non-git projects in a home-directory session resolve to the dominant folder, not the global cache', () => {
  const h = require('../src/main/handoff-api');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dom-'));
  try {
    // 复刻 2026/10/23 20:04 的翻车现场：WSL 家目录里的 Claude 改文档，项目不是 git 仓库，
    // 提到的路径多在 tmp/output 子目录里——以前 projectRoot 返回 null，交接文件掉进全局 .handoff
    // 夹具用 /mnt/<drive>/...（pathsIn 会转成盘符路径）；避免 JSON 里 Windows 反斜杠在 GHA 上抽径失败
    const proj = path.join(dir, 'School', 'micro-major');
    const tmp = path.join(proj, 'tmp'), out = path.join(proj, 'output');
    fs.mkdirSync(tmp, { recursive: true }); fs.mkdirSync(out, { recursive: true });
    const toMnt = (winPath) => {
      const m = /^([A-Za-z]):[\\/](.*)$/.exec(path.resolve(winPath));
      assert.ok(m, `expected absolute windows path: ${winPath}`);
      return `/mnt/${m[1].toLowerCase()}/${m[2].replace(/\\/g, '/')}`;
    };
    const tool = (p) => ({ role: 'tool', full: JSON.stringify({ cmd: `cat ${toMnt(p)}` }) });
    const items = [];
    for (let i = 0; i < 4; i++) items.push(tool(path.join(tmp, `t${i}.html`)));
    for (let i = 0; i < 2; i++) items.push(tool(path.join(out, `o${i}.pdf`)));
    // dominantDir 取「盖住七成路径的最深目录」：tmp 只有三分之二，项目根全盖住
    assert.equal(h.dominantDir(items, 'Ubuntu'), proj);
    assert.equal(h.commonDir(items, 'Ubuntu'), tmp, 'commonDir 会偏深到子目录，dominantDir 才是项目根');
    // 家目录 cwd（broad）不再直接放弃：兜到 dominantDir，交接文件落回项目根
    // （无 WSL 时 \\wsl.localhost\... 不存在，仍应 dominantDir，见 projectRoot linuxHome 分支）
    assert.equal(h.projectRoot(items, 'Ubuntu-24.04', '/home/akane503'), proj);
    // 会话跑在 ~/.handoff 里（全局交接文件被转接时的目录）也一样能找回项目
    assert.equal(h.projectRoot(items, 'Ubuntu', path.join(os.homedir(), '.handoff')), proj);
    // 路径太少（不足 3 条）不猜，仍交给上层弹目录选择
    assert.equal(h.dominantDir(items.slice(0, 2), 'Ubuntu'), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('watchSent recognizes a pasted takeover command in ZCode sqlite sessions', () => {
  const h = require('../src/main/handoff-api');
  const { DatabaseSync } = require('node:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zwatch-'));
  try {
    const dbPath = path.join(dir, 'cli', 'db', 'db.sqlite'); fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const db = new DatabaseSync(dbPath);
    db.exec('create table session (id text, title text, directory text, time_created integer, time_updated integer, task_type text, time_deleted integer)');
    db.exec('create table message (id text, session_id text, time_created integer, data text)');
    db.exec('create table part (id text, message_id text, session_id text, time_created integer, sequence integer, data text)');
    const now = Date.now();
    db.prepare('insert into session values (?,?,?,?,?,?,?)').run('sess_old', '旧会话', 'D:\\proj', now - 900000, now - 800000, 'interactive', null);
    db.prepare('insert into message values (?,?,?,?)').run('m1', 'sess_old', now - 800000, JSON.stringify({ role: 'user' }));
    db.prepare('insert into part values (?,?,?,?,?,?)').run('p1', 'm1', 'sess_old', now - 800000, 0, JSON.stringify({ type: 'text', text: '$takeover 旧任务' }));
    db.close();
    const check = h.watchSent('zcode', [dir], '$takeover 继续桌宠');
    assert.equal(check(), false, '建立基线时不把旧消息当发送');
    assert.equal(check(), false, '没有新消息时保持未发送');
    // 用户在新会话里粘贴并发送了接手指令：正文与指令吻合才算发出
    const db2 = new DatabaseSync(dbPath);
    db2.prepare('insert into session values (?,?,?,?,?,?,?)').run('sess_new', '$takeover 继续桌宠', 'D:\\proj', now, now, 'interactive', null);
    db2.prepare('insert into message values (?,?,?,?)').run('m2', 'sess_new', now, JSON.stringify({ role: 'user' }));
    db2.prepare('insert into part values (?,?,?,?,?,?)').run('p2', 'm2', 'sess_new', now, 0, JSON.stringify({ type: 'text', text: '$takeover 继续桌宠' }));
    db2.close();
    assert.equal(check(), true);
    // 用户没粘剪贴板、手敲了自己的任务名：以接手指令开头也算发出（2026/10/23 21:13 实测场景）
    const check2 = h.watchSent('zcode', [dir], '$takeover 继续桌宠');
    assert.equal(check2(), false);
    const db5 = new DatabaseSync(dbPath);
    db5.prepare('insert into message values (?,?,?,?)').run('m4', 'sess_new', now + 2000, JSON.stringify({ role: 'user' }));
    db5.prepare('insert into part values (?,?,?,?,?,?)').run('p4', 'm4', 'sess_new', now + 2000, 0, JSON.stringify({ type: 'text', text: '$takeover AI 桌宠' }));
    db5.close();
    assert.equal(check2(), true, '手敲任意 $takeover 开头的任务名也算发出');
    // 聊天里提到 $takeover 但不是以指令开头，不算发送
    const check3 = h.watchSent('zcode', [dir], '$takeover 继续桌宠');
    assert.equal(check3(), false);
    const db6 = new DatabaseSync(dbPath);
    db6.prepare('insert into message values (?,?,?,?)').run('m5', 'sess_new', now + 3000, JSON.stringify({ role: 'user' }));
    db6.prepare('insert into part values (?,?,?,?,?,?)').run('p5', 'm5', 'sess_new', now + 3000, 0, JSON.stringify({ type: 'text', text: '为什么我粘贴 $takeover 它不识别啊' }));
    db6.close();
    assert.equal(check3(), false, '聊天提到不算，必须以指令开头');
    // 已删除会话里的旧消息不参与
    const db3 = new DatabaseSync(dbPath);
    db3.prepare('update session set time_deleted = ? where id = ?').run(now, 'sess_new');
    db3.close();
    const check4 = h.watchSent('zcode', [dir], '$takeover 另一个任务');
    assert.equal(check4(), false);
    const db7 = new DatabaseSync(dbPath);
    db7.prepare('update session set time_deleted = null where id = ?').run('sess_new');
    db7.prepare('insert into message values (?,?,?,?)').run('m6', 'sess_new', now + 4000, JSON.stringify({ role: 'user' }));
    db7.prepare('insert into part values (?,?,?,?,?,?)').run('p6', 'm6', 'sess_new', now + 4000, 0, JSON.stringify({ type: 'text', text: 'use takeover skill 另一个任务' }));
    db7.close();
    assert.equal(check4(), true, 'Use takeover skill 形式也算');
    const db8 = new DatabaseSync(dbPath);
    db8.prepare('insert into message values (?,?,?,?)').run('m3', 'sess_new', now + 5000, JSON.stringify({ role: 'assistant' }));
    db8.prepare('insert into part values (?,?,?,?,?,?)').run('p3', 'm3', 'sess_new', now + 5000, 0, JSON.stringify({ type: 'text', text: 'AI 的回复不算用户发送' }));
    db8.close();
    assert.equal(check4(), false, 'assistant 消息即便更新了基线也不触发');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('session picker tells apart several sessions of the same project', () => {
  const h = require('../src/main/handoff-api');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'picker-'));
  try {
    const proj = path.join(dir, 'projects', 'p'); fs.mkdirSync(proj, { recursive: true });
    // 两个同标题的 Claude 会话 + 一个不同标题的：同标题的要补短 id，否则菜单里一模一样
    for (const [name, title] of [['a', '接管 ai-pet'], ['b', '接管 ai-pet'], ['c', '另一个会话']]) {
      fs.writeFileSync(path.join(proj, `${name}.jsonl`), JSON.stringify({ type: 'ai-title', aiTitle: title }) + '\n');
    }
    const list = h.recentSessions('claude', [dir], 5);
    assert.equal(list.length, 3);
    const dup = list.filter((s) => s.name.startsWith('接管 ai-pet'));
    assert.equal(dup.length, 2);
    assert.ok(dup.every((s) => /· #[a-z0-9]{4}$/.test(s.name)), '重名会话要带短 id');
    assert.notEqual(dup[0].name, dup[1].name);
    assert.equal(list.find((s) => s.name === '另一个会话') !== undefined, true, '不重名的保持原样');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('ZCode sessions inside the default workspace show the folder they actually worked in', () => {
  const h = require('../src/main/handoff-api');
  const { DatabaseSync } = require('node:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zmet-'));
  try {
    const dbPath = path.join(dir, 'cli', 'db', 'db.sqlite'); fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const db = new DatabaseSync(dbPath);
    db.exec('create table session (id text, title text, directory text, time_created integer, time_updated integer, task_type text, time_deleted integer)');
    db.exec('create table message (id text, session_id text, time_created integer, data text)');
    db.exec('create table part (id text, message_id text, session_id text, time_created integer, sequence integer, data text)');
    const now = Date.now();
    db.prepare('insert into session values (?,?,?,?,?,?,?)').run('sess_1', '配字幕，翻译', path.join(os.homedir(), '.zcode', 'workspace', 'default'), now - 3600000, now - 60000, 'interactive', null);
    db.prepare('insert into message values (?,?,?,?)').run('m1', 'sess_1', now - 3000000, JSON.stringify({ role: 'user' }));
    db.prepare('insert into message values (?,?,?,?)').run('m2', 'sess_1', now - 2900000, JSON.stringify({ role: 'assistant' }));
    db.prepare('insert into part values (?,?,?,?,?,?)').run('p1', 'm1', 'sess_1', now - 3000000, 0, JSON.stringify({ type: 'text', text: '配字幕' }));
    const work = path.join(dir, 'VideoCaptioner', 'work-dir'); fs.mkdirSync(work, { recursive: true });
    for (let i = 0; i < 3; i++) db.prepare('insert into part values (?,?,?,?,?,?)').run(`t${i}`, 'm2', 'sess_1', now - 3000000, i + 1, JSON.stringify({ type: 'tool', tool: 'shell', state: { input: { cmd: `cat ${path.join(work, 'f' + i + '.py')}` } } }));
    db.close();
    const s = h.recentSessions('zcode', [dir], 3)[0];
    assert.equal(s.name, '配字幕，翻译');
    assert.match(s.project, /VideoCaptioner\\work-dir$/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('ZCode defaults to the session you last typed in, and marks it in the picker', () => {
  const h = require('../src/main/handoff-api');
  const { DatabaseSync } = require('node:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zact-'));
  try {
    const dbPath = path.join(dir, 'cli', 'db', 'db.sqlite'); fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const db = new DatabaseSync(dbPath);
    db.exec('create table session (id text, title text, directory text, time_created integer, time_updated integer, task_type text, time_deleted integer)');
    db.exec('create table message (id text, session_id text, time_created integer, data text)');
    db.exec('create table part (id text, message_id text, session_id text, time_created integer, sequence integer, data text)');
    db.exec('create table input_history (id text, project_id text, session_id text, text text, kind text, time_created integer, attachments text)');
    const now = Date.now();
    // newer 是按 time_updated 最新的（后台压缩会刷新它），active 才是用户最后敲字的那个
    db.prepare('insert into session values (?,?,?,?,?,?,?)').run('sess_newer', '后台压缩过的新会话', 'D:\\proj', now - 7200000, now - 60000, 'interactive', null);
    db.prepare('insert into session values (?,?,?,?,?,?,?)').run('sess_active', '正在用的会话', 'D:\\proj', now - 9000000, now - 300000, 'interactive', null);
    db.prepare('insert into message values (?,?,?,?)').run('m1', 'sess_active', now - 9000000, JSON.stringify({ role: 'user' }));
    db.prepare('insert into part values (?,?,?,?,?,?)').run('p1', 'm1', 'sess_active', now - 9000000, 0, JSON.stringify({ type: 'text', text: '继续做这个' }));
    db.prepare('insert into input_history values (?,?,?,?,?,?,?)').run('i1', 'proj', 'sess_active', '继续做这个', 'user', now - 120000, null);
    db.prepare('insert into input_history values (?,?,?,?,?,?,?)').run('i2', 'proj', 'sess_newer', '早先的话', 'user', now - 5000000, null);
    db.close();
    const picked = h.newestTranscript('zcode', [dir]);
    assert.match(picked, /#sess_active$/, '默认要取最后敲过字的会话，而不是 time_updated 最新的');
    const list = h.recentSessions('zcode', [dir], 5);
    assert.equal(list.find((s) => s.current).name, '正在用的会话');
    assert.equal(list.filter((s) => s.current).length, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('ZCode uses the live task index, and ignores archived chats and hidden user rows', () => {
  const h = require('../src/main/handoff-api');
  const { DatabaseSync } = require('node:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zlive-'));
  try {
    const dbPath = path.join(dir, 'cli', 'db', 'db.sqlite'); fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const taskPath = path.join(dir, 'v2', 'tasks-index.sqlite'); fs.mkdirSync(path.dirname(taskPath), { recursive: true });
    const db = new DatabaseSync(dbPath);
    db.exec('create table session (id text, title text, directory text, time_created integer, time_updated integer, task_type text, time_deleted integer)');
    db.exec('create table message (id text, session_id text, time_created integer, data text)');
    db.exec('create table part (id text, message_id text, session_id text, time_created integer, sequence integer, data text)');
    db.exec('create table input_history (id text, project_id text, session_id text, text text, kind text, time_created integer, attachments text)');
    db.exec('create table session_input (id text, session_id text, kind text, status text, time_updated integer)');
    db.exec('create table session_runtime_presence (session_id text, owner_id text, process_id integer)');
    const now = Date.now();
    const add = (id, title, updated) => db.prepare('insert into session values (?,?,?,?,?,?,?)').run(id, title, 'D:\\proj', updated, updated, 'interactive', null);
    add('sess_archived', '已归档', now);
    add('sess_typed', '最后敲过字', now - 60000);
    add('sess_open', '眼前这个', now - 300000);
    db.prepare('insert into input_history values (?,?,?,?,?,?,?)').run('i1', 'proj', 'sess_archived', '归档里的字', 'prompt', now, null);
    db.prepare('insert into input_history values (?,?,?,?,?,?,?)').run('i2', 'proj', 'sess_typed', '另一处的字', 'prompt', now - 60000, null);
    db.prepare('insert into session_input values (?,?,?,?,?)').run('s1', 'sess_typed', 'sendText', 'promoted', now - 50000);
    db.prepare('insert into session_runtime_presence values (?,?,?)').run('sess_open', `${process.pid}:test`, process.pid);
    db.prepare('insert into message values (?,?,?,?)').run('m0', 'sess_open', now - 400000, JSON.stringify({ role: 'user' }));
    db.prepare('insert into part values (?,?,?,?,?,?)').run('p0', 'm0', 'sess_open', now - 400000, 0, JSON.stringify({ type: 'text', text: '原来的话' }));
    db.close();
    const tasks = new DatabaseSync(taskPath);
    tasks.exec('create table tasks (task_id text, title text, workspace_path text, root_path text, updated_at integer, archived integer, deleted integer)');
    const task = tasks.prepare('insert into tasks values (?,?,?,?,?,?,?)');
    task.run('sess_archived', '已归档', 'D:\\old', 'D:\\old', now, 1, 0);
    task.run('sess_typed', '最后敲过字', 'D:\\other', 'D:\\other', now - 60000, 0, 0);
    task.run('sess_open', '眼前这个', 'D:\\proj', 'D:\\proj', now - 300000, 0, 0);
    tasks.close();
    const picked = h.newestTranscript('zcode', [dir]);
    assert.match(picked, /#sess_open$/, '活着的宿主进程握着的会话才是当前对话');
    const list = h.recentSessions('zcode', [dir], 5);
    assert.equal(list.some((s) => s.name === '已归档'), false, '归档对话不进列表');
    assert.equal(list.find((s) => s.current).name, '眼前这个');
    const poll = h.watchSent('zcode', [dir], '$takeover 打开模块树');
    const live = new DatabaseSync(dbPath);
    live.prepare('insert into message values (?,?,?,?)').run('m-hidden', 'sess_open', now + 1000, JSON.stringify({ role: 'user', synthetic: 1, semantics: { uiVisibility: 'hidden', kind: 'background_notification' } }));
    live.prepare('insert into part values (?,?,?,?,?,?)').run('p-hidden', 'm-hidden', 'sess_open', now + 1000, 0, JSON.stringify({ type: 'text', text: '$takeover 打开模块树' }));
    assert.equal(poll(), false, '隐藏的背景通知不是用户发出去的');
    live.prepare('insert into message values (?,?,?,?)').run('m-user', 'sess_open', now + 2000, JSON.stringify({ role: 'user', semantics: { uiVisibility: 'visible', kind: 'user_prompt' } }));
    live.prepare('insert into part values (?,?,?,?,?,?)').run('p-user', 'm-user', 'sess_open', now + 2000, 0, JSON.stringify({ type: 'text', text: '$takeover 打开模块树' }));
    assert.equal(poll(), true);
    live.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('pet right-click keeps only the current tool entry: 打开其他 stays in the tray', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const ctx = vm.createContext({ ...capabilityStubs(true),
    buildMenuTemplate: () => [{ id: 'launch-current', label: '🚀 打开 Codex' }, { id: 'launch-others', label: '🚀 打开其他…' }, { id: 'handoff', label: '🔁 转接到其他工具…' }, { id: 'headpat', label: '✋ 摸摸头' }, { id: 'notifications', label: '📨 消息记录' }, { id: 'project-menu', label: '📊 项目', submenu: [] }, { id: 'settings', label: '⚙️ 设置…' }],
    handoffJob: null, lastHandoffJob: null, petWin: null,
    handoffAction: () => {}, sendPet: () => {}, launchCurrent: () => {},
  });
  vm.runInContext(source.slice(source.indexOf('function petMenuTemplate()'), source.indexOf('function updateTrayMenu()')), ctx);
  const menu = vm.runInContext('petMenuTemplate()', ctx);
  // T-105：右键改走自绘窗口菜单，只保留「打开当前工具」；「打开其他…」留在托盘（双击/托盘多选）
  assert.ok(menu.some((m) => m.id === 'launch-current'), '「打开当前工具」留在右键菜单里');
  assert.equal(menu.some((m) => m.id === 'launch-others'), false, '「打开其他…」只在托盘出现，右键不再重复');
  assert.equal(menu.some((m) => m.id === 'handoff'), false, '没有正在用的工具时，不把转接一直挂在右键里');
  assert.ok(menu.some((m) => m.label === '✋ 摸摸头') && menu.some((m) => m.label === '📨 消息记录'), '快捷动作要按 id 挑，不随托盘行数增减漂移');
  assert.ok(menu.some((m) => m.label === '⚙️ 设置…'), '右键要能直接进设置');
  ctx.currentHandoffSource = () => ({ title: 'live' });
  const withSource = vm.runInContext('petMenuTemplate()', ctx);
  assert.ok(withSource.some((m) => m.id === 'handoff'), '认得出前台工具时才挂转接');
});

test('tray and right-click menus only list tools that exist locally, three dead rows disappear when none installed', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const launches = [], cmds = [], pickers = [], opened = [];
  let currentAvailable = true;
  const targets = [{ id: 'codex', spec: { label: 'Codex' } }, { id: 'claude', spec: { label: 'Claude Code' } }];
  const mk = () => vm.createContext({
    ...capabilityStubs(true),
    config: { data: { appearance: { character: 'auto', scale: 1, sound: 'off', peakMode: 'default', bubbleOn: true, quipsOn: true, alwaysOnTop: true, snapScreen: true, snapWindows: false }, autostart: false } },
    state: { data: { notifications: [] } },
    allCharacters: () => [],
    setAppearance: () => {},
    launcher: { resolve: () => ({ label: 'Codex' }), menuAvailable: () => currentAvailable },
    CHARACTERS: [], agents: () => [],
    currentCharacter: null,
    resolveCharacter: () => 'codex',
    launchCharacterFor: (id) => id,
    launchCfg: () => ({}),
    launchCurrent: () => launches.push('current'),
    launchFor: (id, spec) => launches.push(id),
    launchTargets: () => (currentAvailable ? targets : []),
    openHandoffPicker: () => pickers.push(1),
    refreshAll: () => {},
    sendPet: (ch, p) => cmds.push(p && p.name),
    openSettings: (tab) => opened.push(tab || ''),
    winsnap: { available: () => false },
    setAutostart: () => {},
    petWin: { isVisible: () => true },
    setPetVisible: () => {},
    openProjectPanel: () => {},
    openModuleTree: () => {},
    app: { quit: () => {} },
    handoffJob: null,
    lastHandoffJob: null,
    handoffAction: () => {},
    currentHandoffSource: () => null,
  });
  const ctx = mk();
  currentAvailable = false;
  vm.runInContext(source.slice(source.indexOf('function buildMenuTemplate('), source.indexOf('function updateTrayMenu(')), ctx);
  const trayAbsent = vm.runInContext('buildMenuTemplate()', ctx);
  const petAbsent = vm.runInContext('petMenuTemplate()', ctx);
  const rows = (m) => m.filter((x) => x.type !== 'separator').length;
  assert.equal(trayAbsent.some((m) => String(m.label || '').startsWith('🚀 打开')), false, '当前工具未安装时不挂「打开」入口');
  assert.equal(trayAbsent.some((m) => m.label === '🚀 打开其他…'), false, '没有可确认入口时不留空的「打开其他」子菜单');
  assert.equal(trayAbsent.some((m) => m.label === '🔁 转接到其他工具…'), false, '没有可转接的工具时不挂「转接」入口');
  assert.equal(petAbsent.some((m) => String(m.label || '').startsWith('🚀') || m.label === '🔁 转接到其他工具…'), false, '右键同样不出现死入口');
  // 最早三个入口无条件占行，托盘顶层 26 行（22 功能项 + 4 分隔线）；入口按存在性挂载后 23 行（19 功能项）；外观与开关收进子菜单后 12 行（10 功能项）。
  assert.equal(trayAbsent.length, 12, '工具全缺失时托盘顶层行数（改前同场景为 26；外观与开关收进子菜单前为 23）');
  assert.equal(rows(trayAbsent), 10, '工具全缺失时托盘功能项数（改前同场景为 22；外观与开关收进子菜单前为 19，收进去的 10 行见外观子菜单）');
  // 工具缺失时右键自绘菜单：快捷组「摸摸头/说句话/消息记录」3 行 + 项目 1 行 + 「设置…/隐藏桌宠」2 行，组间 2 条分隔线 = 8 行。
  // （T-105 前右键直接复用 buildMenuTemplate 的整段，工具组为空时 6 行含 1 条分隔线）
  assert.equal(petAbsent.length, 8, '工具全缺失时右键 8 行（3 快捷 + 1 项目 + 2 设置 + 2 分隔线）');

  currentAvailable = true;
  const trayPresent = vm.runInContext('buildMenuTemplate()', ctx);
  assert.equal(trayPresent.length - trayAbsent.length, 4, '装了工具后托盘多出 打开当前/打开其他/转接 三行，外加工具组与前一组之间的 1 条分隔线（工具缺失时该组为空、不占位）');
  const current = trayPresent.find((m) => m.label === '打开 Codex');
  assert.ok(current, '当前角色的入口带工具名');
  current.click(); assert.deepEqual(launches, ['current'], '「打开当前工具」点击仍走 launchCurrent');
  const others = trayPresent.find((m) => m.label === '打开其他…');
  assert.deepEqual(others.submenu.map((m) => m.label), ['Codex', 'Claude Code'], '「打开其他」子菜单逐个列出本机存在的工具');
  others.submenu[1].click(); assert.deepEqual(launches, ['current', 'claude'], '子菜单点击启动对应工具');
  const handoff = trayPresent.find((m) => m.label === '转接到其他工具…');
  handoff.click(); assert.equal(pickers.length, 1, '「转接」点击仍打开转接面板');
  const trayHeadpat = trayPresent.find((m) => m.id === 'headpat');
  trayHeadpat.click(); assert.deepEqual(cmds, ['headpat'], '保留入口点击行为在册：摸摸头');
  const trayMsg = trayPresent.find((m) => m.id === 'notifications');
  assert.match(trayMsg.label, /消息记录/);
  trayMsg.click(); assert.deepEqual(opened, ['notifications'], '保留入口点击行为在册：消息记录进设置的通知页');
  assert.equal(rows(trayPresent), 13, '工具齐全时托盘功能项数（外观与开关收进子菜单前为 22；少掉的 9 行是外观 10 行并成 1 行）');

  const petPresent = vm.runInContext('petMenuTemplate()', ctx);
  // 工具齐全时右键 9 行：快捷组「摸摸头/说句话/打开当前工具/消息记录」4 行 + 项目 1 行 + 「设置…/隐藏桌宠」2 行 + 2 条分隔线；
  // 「打开其他…」不再进右键（只在托盘），「转接」仍要前台有工具才出现。
  assert.equal(petPresent.length, 9, '工具齐全时右键 9 行（4 快捷 + 1 项目 + 2 设置 + 2 分隔线）');
  assert.ok(petPresent.some((m) => m.id === 'launch-current'), '右键保留「打开当前工具」');
  assert.equal(petPresent.some((m) => m.id === 'launch-others'), false, '右键不重复「打开其他…」');
  assert.equal(petPresent.some((m) => m.id === 'handoff'), false, '右键的「转接」仍要前台有工具才出现');
});

test('character submenu follows tool availability: absent characters vanish, auto stays, hidden selection falls back safely', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const saves = [], pushes = [], picks = [];
  const mk = (character) => vm.createContext({
    ...capabilityStubs(true),
    // 角色清单现在按「预设 + 配置条目」双信号判定（见 availableCharacters），这两个是它要的输入。
    AGENT_PRESETS: [],
    config: { data: { appearance: { character, scale: 1, sound: 'off', peakMode: 'default', bubbleOn: true, quipsOn: true, alwaysOnTop: true, snapScreen: true, snapWindows: false }, agents: [], autostart: false }, saveSoon: () => saves.push(character) },
    state: { data: { notifications: [] } },
    allCharacters: () => [],
    setAppearance: (patch) => picks.push(patch.character),
    // kimi/seed 的启动目标已卸载（menuAvailable false），grok 还在；动态角色不参与存在性过滤
    CHARACTERS: [
      { id: 'kimi', name: 'Kimi 娘 · 月之暗面' }, { id: 'seed', name: '豆包（经典）' }, { id: 'grok', name: 'Grok 娘 · xAI' },
      { id: 'mimo', name: 'MiMo 娘', portraitOnly: true }, { id: 'hy', name: 'HY 娘', portraitOnly: true },
      { id: 'minimax', name: 'MiniMax 娘', portraitOnly: true },
    ],
    agents: () => [{ id: 'trae', name: 'Trae' }],
    launcher: { resolve: (id) => ({ id }), menuAvailable: (spec) => !['kimi', 'seed', 'minimax'].includes(spec.id) },
    launchCfg: () => ({}),
    pushData: () => pushes.push(1),
    currentCharacter: null,
    resolveCharacter: () => 'grok',
    launchCharacterFor: (id) => id,
    portraitOnly: (id) => ['mimo', 'hy', 'minimax'].includes(id),
    launchCurrent: () => {},
    launchTargets: () => [],
    openHandoffPicker: () => {},
    refreshAll: () => {},
    sendPet: () => {},
    openSettings: () => {},
    winsnap: { available: () => false },
    setAutostart: () => {},
    petWin: { isVisible: () => true },
    setPetVisible: () => {},
    openProjectPanel: () => {},
    openModuleTree: () => {},
    app: { quit: () => {} },
    handoffJob: null,
    lastHandoffJob: null,
    handoffAction: () => {},
  });
  const slice = source.slice(source.indexOf('function buildMenuTemplate('), source.indexOf('function updateTrayMenu('));
  const charMenu = (ctx) => Array.from(vm.runInContext('buildMenuTemplate().find(m => m.id === "appearance").submenu.find(m => m.id === "character").submenu.map(m => ({ label: m.label, checked: m.checked }))', ctx)); // Array.from 拷出宿主数组，跨 realm 的 deepStrictEqual 才成立
  // 选中角色被隐藏：菜单不再出现 Kimi 娘/豆包，自动与存在角色保留，动态角色保持现状
  const ctx = mk('kimi');
  vm.runInContext(slice, ctx);
  const rows = charMenu(ctx);
  assert.deepEqual(rows.map((r) => r.label), ['自动（跟随当前 agent）', 'Grok 娘 · xAI', 'MiMo 娘', 'HY 娘', 'MiniMax 娘', 'Trae'], '角色子菜单按存在性过滤，auto 永远在列，动态角色不参与过滤');
  // 隐藏选中安全回退：勾选和配置一起回到 auto，只改 character 一个字段，不丢其他配置
  assert.equal(rows[0].checked, true, '回退后勾选落在「自动」上');
  assert.equal(ctx.config.data.appearance.character, 'auto', '配置里的隐藏选中回退为 auto');
  assert.deepEqual(ctx.config.data.appearance, { character: 'auto', scale: 1, sound: 'off', peakMode: 'default', bubbleOn: true, quipsOn: true, alwaysOnTop: true, snapScreen: true, snapWindows: false }, '其他外观字段原样保留');
  assert.deepEqual(saves, ['kimi'], '回退只发生一次且保存');
  assert.equal(pushes.length, 1, '回退后推送一次数据让角色立即生效');
  // 选中的角色还在：不回退，勾选落在该角色上，点击仍走 setAppearance
  const miniMax = mk('minimax');
  vm.runInContext(slice, miniMax);
  assert.equal(charMenu(miniMax).find((item) => item.label === 'MiniMax 娘').checked, true);
  assert.equal(miniMax.config.data.appearance.character, 'minimax');
  const ctx2 = mk('grok');
  vm.runInContext(slice, ctx2);
  const rows2 = charMenu(ctx2);
  assert.equal(rows2[0].checked, false);
  assert.equal(rows2.find((r) => r.label === 'Grok 娘 · xAI').checked, true, '存在角色保留且正常勾选');
  assert.equal(ctx2.config.data.appearance.character, 'grok', '选中的角色存在时不改配置');
  assert.deepEqual(saves, ['kimi'], '存在选中不触发保存');
  vm.runInContext('buildMenuTemplate().find(m => m.id === "appearance").submenu.find(m => m.id === "character").submenu.find(m => m.label === "Grok 娘 · xAI").click()', ctx2);
  assert.deepEqual(picks, ['grok'], '存在角色点击行为在册');
});

test('portrait-only character with a preset hides when its tool entry is deleted; pure portraits stay', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const slice = source.slice(source.indexOf('function availableCharacters('), source.indexOf('function menuCharacters('));
  const mk = ({ agents, presets, spec, dirExists }) => vm.createContext({
    config: { data: { agents } },
    AGENT_PRESETS: presets,
    CHARACTERS: [
      { id: 'qoder', name: 'Qoder 娘 · Qoder', portraitOnly: true },
      { id: 'mimo', name: 'MiMo 娘', portraitOnly: true },
      { id: 'grok', name: 'Grok 娘 · xAI' },
    ],
    launcher: { resolve: (id) => ({ id }), menuAvailable: () => true, agentSpec: () => spec },
    launchCfg: () => ({}),
    agents: () => [],
    portraitOnly: (id) => id === 'qoder' || id === 'mimo',
    fs: { existsSync: () => dirExists },
  });
  const run = (ctx) => Array.from(vm.runInContext('availableCharacters()', ctx)).map((c) => c.id);
  const preset = { id: 'qoder', name: 'Qoder', dir: 'C:\\qoder-projects' };

  // 用户删了这个工具条目 → 有预设也不占菜单（本机 ~/.qoder-cn/projects 恒存在，不能用目录判断「已删除」）
  const deleted = mk({ agents: [], presets: [preset], spec: { kind: 'app' }, dirExists: true });
  vm.runInContext(slice, deleted);
  assert.deepEqual(run(deleted), ['mimo', 'grok'], '有预设但配置里没有条目 → 隐藏；纯立绘与普通角色照旧');

  // 条目在 + 本机装了 → 照旧可选
  const installed = mk({ agents: [{ id: 'qoder' }], presets: [preset], spec: { kind: 'app' }, dirExists: true });
  vm.runInContext(slice, installed);
  assert.deepEqual(run(installed), ['qoder', 'mimo', 'grok'], '条目在且本机装了 → 角色可选');

  // 条目在但本机没装 → 不占菜单（与首启播种同口径）
  const notInstalled = mk({ agents: [{ id: 'qoder' }], presets: [preset], spec: { kind: 'url' }, dirExists: false });
  vm.runInContext(slice, notInstalled);
  assert.deepEqual(run(notInstalled), ['mimo', 'grok'], '条目在但本机没装 → 不占菜单');
});

test('kimi quota source reseeding follows tool availability: deleted source stays deleted, present tool seeds, explicit entries untouched', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const slice = source.slice(source.indexOf('// Kimi 桌面版接入'), source.indexOf('// 安装器把填的 DeepSeek Key'));
  const DATA_DIR = 'D:\\fixture\\kimi-agent';
  const saves = [];
  const mk = ({ providers = [], available = false, dataDirExists = false }) => vm.createContext({
    config: { data: { providers, launch: {} }, save: () => saves.push(1) },
    defaultConfig: () => ({ providers: [{ type: 'kimi', enabled: false, agentDir: '' }] }),
    fs: { existsSync: (p) => !!dataDirExists && p === DATA_DIR },
    require: (p) => (String(p).includes('kimi') ? { AGENT_DIR: DATA_DIR } : {}),
    // 存在性判定与托盘角色菜单同一口径：menuAvailable 说没装就是没装
    launcher: { resolve: (id) => ({ id }), menuAvailable: (spec) => !!available && spec.id === 'kimi' },
  });
  // 工具未安装（如已卸载 Kimi 桌面版）：缺源不补种，删掉的源重启不复活，也不写盘
  let ctx = mk({ available: false });
  vm.runInContext(slice, ctx);
  assert.deepEqual(ctx.config.data.providers, [], '工具不存在时不补种 kimi 数据源（删源重启不复活）');
  assert.deepEqual(saves, [], '不补种就不写配置');
  // 工具存在 + 本机有 Kimi Work 数据：正常补种并启用
  ctx = mk({ available: true, dataDirExists: true });
  vm.runInContext(slice, ctx);
  assert.deepEqual(ctx.config.data.providers, [{ type: 'kimi', enabled: true, agentDir: '' }], '工具存在且本机有数据时补种并启用');
  assert.deepEqual(saves, [1], '补种后保存一次配置');
  // 工具存在但还没有本机数据：补种为停用（面板额度列表只渲染 enabled 源，不出现该行）
  ctx = mk({ available: true, dataDirExists: false });
  vm.runInContext(slice, ctx);
  assert.deepEqual(ctx.config.data.providers, [{ type: 'kimi', enabled: false, agentDir: '' }], '工具存在但无本机数据时补种为停用');
  // 显式配置不受影响：已有 kimi 条目（含手动停用）原样保留，不做存在性改动
  ctx = mk({ providers: [{ type: 'kimi', enabled: false, apiKey: 'keep' }], available: false });
  vm.runInContext(slice, ctx);
  assert.deepEqual(ctx.config.data.providers, [{ type: 'kimi', enabled: false, apiKey: 'keep' }], '显式配置的条目不被补种逻辑改动');
});

test('Codex activity requires a recent rollout with an unfinished turn', (t) => {
  const { codexTurnActive } = require('../src/main/usage-rate');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-codex-turn-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dir = path.join(home, 'sessions', '2026', '11', '29');
  fs.mkdirSync(dir, { recursive: true });
  const first = path.join(dir, 'rollout-first.jsonl');
  const second = path.join(dir, 'rollout-second.jsonl');
  const append = (file, type) => fs.appendFileSync(file, JSON.stringify({ type: 'event_msg', payload: { type } }) + '\n');
  append(first, 'token_count');
  assert.equal(codexTurnActive(home), false);
  append(first, 'task_started');
  append(first, 'token_count');
  assert.equal(codexTurnActive(home), true);
  append(first, 'task_complete');
  append(first, 'token_count');
  assert.equal(codexTurnActive(home), false);
  append(first, 'task_started');
  append(second, 'task_started');
  append(second, 'turn_aborted');
  assert.equal(codexTurnActive(home), true);
  fs.appendFileSync(first, '{"partial":');
  assert.equal(codexTurnActive(home), true);
  assert.equal(codexTurnActive(home, Date.now() + 16 * 60000), false);
});

test('quota routes attribute the current tool without hiding other enabled providers', (t) => {
  const { detectQuotaRoutes, effectiveQuotaProviders } = require('../src/main/quota-route');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-quota-route-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const write = (file, value) => {
    const abs = path.join(home, file);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, typeof value === 'string' ? value : JSON.stringify(value));
  };
  const providers = [
    { id: 'legacy', type: 'newapi', character: 'claude', baseUrl: 'https://relay.example/v1', apiKey: 'fixture', enabled: true },
    { id: 'alt-account', type: 'newapi', character: 'claude', baseUrl: 'https://relay.example', apiKey: 'other', enabled: false },
    { id: '0011', type: 'custom', adapter: 'codeswitch0011', character: 'claude', enabled: false },
    { id: 'official', type: 'claude-oauth', enabled: true },
    { id: 'codex', type: 'codex', enabled: true },
    { id: 'zcode', type: 'zhipu', enabled: true },
    { id: 'standalone', type: 'newapi', character: 'deepseek', enabled: true, baseUrl: 'https://other.example' },
  ];
  const config = { providers, agents: [{ id: 'another', quotaRoute: { file: path.join(home, 'other.json'), baseUrlPath: 'current.url', apiKeyPath: 'current.key' } }] };
  const get = (env = {}) => detectQuotaRoutes(config, { home, env });
  const ids = (env) => effectiveQuotaProviders(providers, get(env)).map((p) => p.id);
  const notion = (url, key = 'fixture') => write('.claude/settings.json', { env: { ANTHROPIC_BASE_URL: url, ANTHROPIC_AUTH_TOKEN: key } });
  const proxy = 'http://127.0.0.1:18100';
  assert.deepEqual(ids(), ['legacy', 'official', 'codex', 'zcode', 'standalone']);
  notion('https://relay.example');
  assert.deepEqual(get().claude, { mode: 'matched', id: 'legacy' });
  notion('https://relay.example', 'other');
  assert.deepEqual(get().claude, { mode: 'matched', id: 'alt-account' });
  notion('https://relay.example', 'wrong');
  assert.deepEqual(get().claude, { mode: 'unmatched' });
  // 路由只决定 Claude 当前用哪个源；其它启用源照常刷新/显示，不被裁掉。
  assert.deepEqual(ids(), ['legacy', 'official', 'codex', 'zcode', 'standalone']);
  notion('https://unknown.example');
  assert.deepEqual(get().claude, { mode: 'unmatched' });

  const single = { providers: [providers[0]] };
  write('.claude/settings.json', { env: { ANTHROPIC_BASE_URL: 'https://relay.example' } });
  const withoutKey = detectQuotaRoutes(single, { home, env: { ZCODE_BASE_URL: 'https://relay.example' } });
  assert.deepEqual(withoutKey.claude, { mode: 'unmatched' });
  // ZCode 只有环境变量地址、没有 Key/模型证据：不判成中转站未匹配，交回手动。
  assert.deepEqual(withoutKey.zcode, { mode: 'unmatched' });
  assert.deepEqual(detectQuotaRoutes(single, { home, env: {
    ZCODE_BASE_URL: 'https://relay.example', ZCODE_API_KEY: 'fixture',
  } }).zcode, { mode: 'matched', id: 'legacy' });

  notion(proxy);
  write('.claude/cc-studio.proxy.marker.json', { hosting_state: 'active_proxy', transaction_state: 'committed', relay_base_url: proxy });
  assert.deepEqual(get().claude, { mode: 'unmatched' });
  write('.code-switch/claude-code.json', { providers: [{ enabled: true, apiUrl: 'https://aicoding.2233.ai' }] });
  assert.deepEqual(get().claude, { mode: 'matched', id: '0011' });
  write('.codex/config.toml', [
    'model_provider = "selected"',
    '[model_providers.inactive]',
    'base_url = "https://wrong.example"',
    '[model_providers.selected]',
    'base_url = "https://aicoding.2233.ai/v1"',
  ].join('\n'));
  assert.deepEqual(get().codex, { mode: 'unmatched' });
  // 停用数据源即使被 route 选中也不参与刷新（T-018：Gemini 旧中转站快照不再复活）；
  // 其余启用源仍全部保留。
  assert.deepEqual(ids(), ['legacy', 'official', 'codex', 'zcode', 'standalone']);
  assert.equal(providers[2].enabled, false);

  write('.gemini/.env', 'GOOGLE_GEMINI_BASE_URL=https://relay.example\nGEMINI_API_KEY=fixture');
  write('.config/opencode/opencode.json', { model: 'active/model', provider: { active: { options: { baseURL: 'https://relay.example', apiKey: 'fixture' } } } });
  write('.pi/agent/settings.json', { defaultProvider: 'other' });
  write('.pi/agent/sessions/project/session.jsonl', '{"type":"session","cwd":"/project"}\n{"type":"model_change","provider":"active"}');
  write('.pi/agent/models.json', { providers: { active: { baseUrl: 'https://relay.example', apiKey: 'fixture' } } });
  write('other.json', { current: { url: 'https://relay.example', key: 'fixture' } });
  const detected = get({ ZCODE_BASE_URL: 'https://relay.example', ZCODE_API_KEY: 'fixture' });
  for (const tool of ['gemini', 'pi', 'zcode', 'another']) {
    assert.deepEqual(detected[tool], { mode: 'matched', id: 'legacy' });
  }
  assert.deepEqual(detected.opencode, { mode: 'unmatched' }, '默认模型没有会话归属证据');
  notion('https://api.anthropic.com');
  assert.equal(get().claude.mode, 'official');
  assert.deepEqual(ids(), ['legacy', 'official', 'codex', 'zcode', 'standalone']);

  write('.gemini/settings.json', { security: { auth: { selectedType: 'gemini-api-key' } } });
  assert.deepEqual(get().gemini, { mode: 'matched', id: 'legacy' });
  write('.gemini/.env', 'GOOGLE_GEMINI_BASE_URL=https://generativelanguage.googleapis.com\nGEMINI_API_KEY=fixture');
  assert.deepEqual(get().gemini, { mode: 'direct' });
  write('.gemini/settings.json', { security: { auth: { selectedType: 'oauth-personal' } } });
  assert.deepEqual(get().gemini, { mode: 'official' });
  assert.deepEqual(get().pi, { mode: 'matched', id: 'legacy' });
});

test('environment-only base URLs only identify accounts with matching credentials', (t) => {
  const { detectQuotaRoutes } = require('../src/main/quota-route');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-native-route-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const write = (file, value) => {
    const abs = path.join(home, file);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, typeof value === 'string' ? value : JSON.stringify(value));
  };
  const codexRelay = 'https://env.relay.example/v1';
  const claudeRelay = 'https://claude.relay.example';
  const zcodeRelay = 'https://zcode.relay.example';
  const providers = [
    { id: 'codex-relay', type: 'openai', character: 'codex', baseUrl: codexRelay, apiKey: 'codex-key', enabled: true },
    { id: 'claude-relay', type: 'newapi', character: 'claude', baseUrl: claudeRelay, apiKey: 'claude-key', enabled: true },
    { id: 'zcode-relay', type: 'newapi', character: 'zcode', baseUrl: zcodeRelay, apiKey: 'zcode-key', enabled: true },
    { id: 'zhipu-app', type: 'zhipu', character: 'zcode', baseUrl: 'https://api.z.ai', apiKey: 'plan-key', enabled: true },
    { id: 'deepseek-app', type: 'deepseek', character: 'deepseek', apiKey: 'sk-app', enabled: true },
  ];
  const config = { providers };
  const detect = (env, zcodeModel = null) => detectQuotaRoutes(config, { home, env, zcodeModel });

  // Codex：config.toml 没有 model_provider/base_url，OPENAI_BASE_URL 只是候选。
  write('.codex/config.toml', 'model = "gpt-5"\n');
  assert.deepEqual(detect({ OPENAI_BASE_URL: codexRelay, OPENAI_API_KEY: 'codex-key' }).codex,
    { mode: 'matched', id: 'codex-relay' }, '环境变量地址+Key 命中本机源时仍按中转');
  assert.deepEqual(detect({ OPENAI_BASE_URL: codexRelay, OPENAI_API_KEY: 'wrong' }).codex,
    { mode: 'unmatched' }, 'Key 对不上时不借用官方额度');
  assert.deepEqual(detect({ OPENAI_BASE_URL: codexRelay }).codex, { mode: 'unmatched' });
  // 显式写进 config.toml 的 base_url 仍是中转站：没有匹配源就如实报未匹配。
  write('.codex/config.toml', 'model_provider = "selected"\n'
    + '[model_providers.selected]\nbase_url = "https://explicit.relay.example/v1"\nenv_key = "CODEX_KEY"\n');
  assert.deepEqual(detect({ CODEX_KEY: 'nope', OPENAI_BASE_URL: codexRelay, OPENAI_API_KEY: 'codex-key' }).codex,
    { mode: 'unmatched' });
  providers.push({ id: 'explicit-relay', type: 'newapi', baseUrl: 'https://explicit.relay.example/v1', apiKey: 'explicit-key', enabled: true });
  assert.deepEqual(detect({ CODEX_KEY: 'explicit-key' }).codex, { mode: 'matched', id: 'explicit-relay' });

  // Claude：settings.json 没写地址时，ANTHROPIC_BASE_URL 也只是候选。
  write('.claude/settings.json', {});
  assert.deepEqual(detect({ ANTHROPIC_BASE_URL: claudeRelay, ANTHROPIC_AUTH_TOKEN: 'claude-key' }).claude,
    { mode: 'matched', id: 'claude-relay' });
  assert.deepEqual(detect({ ANTHROPIC_BASE_URL: claudeRelay, ANTHROPIC_AUTH_TOKEN: 'wrong' }).claude,
    { mode: 'unmatched' }, 'Key 对不上时不借用官方额度');
  assert.deepEqual(detect({ ANTHROPIC_BASE_URL: claudeRelay }).claude, { mode: 'unmatched' });
  write('.claude/settings.json', { env: { ANTHROPIC_BASE_URL: claudeRelay, ANTHROPIC_AUTH_TOKEN: 'wrong' } });
  assert.deepEqual(detect({}).claude, { mode: 'unmatched' }, '显式写在 settings.json 的地址仍按中转站处理');

  const zhipu = { provider: 'zhipu', modelId: 'GLM-5.3-Flash' };
  assert.deepEqual(detect({ ZCODE_BASE_URL: zcodeRelay, ZCODE_API_KEY: 'zcode-key' }, zhipu).zcode, { mode: 'unmatched' });
  assert.deepEqual(detect({ ZCODE_BASE_URL: zcodeRelay }).zcode, { mode: 'unmatched' });
});

test('matched, unmatched and manual routes all keep every enabled quota source', () => {
  const { effectiveQuotaProviders } = require('../src/main/quota-route');
  const providers = [
    { id: 'deepseek', type: 'deepseek', enabled: true },
    { id: 'codex', type: 'codex', enabled: true },
    { id: 'zhipu', type: 'zhipu', enabled: true },
    { id: 'cursor', type: 'cursor', enabled: true },
    { id: 'claude-relay', type: 'newapi', character: 'claude', enabled: true },
    { id: 'off', type: 'newapi', character: 'claude', enabled: false },
  ];
  const expected = ['deepseek', 'codex', 'zhipu', 'cursor', 'claude-relay'];
  for (const routes of [
    { claude: { mode: 'matched', id: 'claude-relay' }, codex: { mode: 'unmatched' }, zcode: { mode: 'matched', id: 'deepseek' } },
    { claude: { mode: 'unmatched' }, codex: { mode: 'unmatched' }, zcode: { mode: 'unmatched' } },
    { claude: { mode: 'manual' }, codex: { mode: 'manual' }, zcode: { mode: 'manual' } },
  ]) {
    assert.deepEqual(effectiveQuotaProviders(providers, routes).map((p) => p.id), expected);
  }
});

test('zcode quota route follows model switches recorded in the local ZCode DB', (t) => {
  let DatabaseSync;
  try { ({ DatabaseSync } = require('node:sqlite')); } catch (_) { t.skip('node:sqlite unavailable'); return; }
  const hostModel = require('../src/main/host-model');
  const { detectQuotaRoutes } = require('../src/main/quota-route');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-zcode-db-'));
  const file = path.join(home, '.zcode', 'cli', 'db', 'db.sqlite');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let db = null;
  t.after(() => {
    if (db) { try { db.close(); } catch (_) { /* 已关闭 */ } }
    hostModel.clearCache();
    fs.rmSync(home, { recursive: true, force: true });
  });
  db = new DatabaseSync(file);
  db.exec('create table session (id text primary key, time_updated integer)');
  db.exec('create table message (session_id text, time_created integer, data text)');
  db.prepare('insert into session (id, time_updated) values (?, ?)').run('s1', 10);
  const append = (at, modelId, providerId) => db.prepare('insert into message (session_id, time_created, data) values (?, ?, ?)')
    .run('s1', at, JSON.stringify({ role: 'assistant', modelId, providerId }));
  append(1000, 'deepseek-flash', 'deepseek');
  const providers = [
    { id: 'deepseek-app', type: 'deepseek', enabled: true, apiKey: 'sk-app', character: 'deepseek' },
    { id: 'zhipu-app', type: 'zhipu', enabled: true, baseUrl: 'https://api.z.ai', apiKey: 'plan', character: 'zcode' },
  ];
  const rulesFile = path.join(home, '.zcode', 'v2', 'provider_config.json');
  fs.mkdirSync(path.dirname(rulesFile), { recursive: true });
  fs.writeFileSync(rulesFile, JSON.stringify({ config: { providerConfigRules: { providerRules: [
    { providerId: 'deepseek', config: { access: { apiKey: 'sk-app' } } },
    { providerId: 'account:zai-individual-coding-plan', config: { access: { apiKey: 'plan' } } },
  ] } } }));
  const env = { ZCODE_BASE_URL: 'https://zcode.z.ai' };
  hostModel.clearCache();
  assert.equal(hostModel.latest({ home }).provider, 'deepseek');
  assert.deepEqual(detectQuotaRoutes({ providers }, { home, env }).zcode, { mode: 'matched', id: 'deepseek-app' });
  append(2000, 'GLM-5.3-Flash', 'account:zai-individual-coding-plan');
  hostModel.clearCache();
  assert.equal(hostModel.latest({ home }).provider, 'zhipu');
  assert.deepEqual(detectQuotaRoutes({ providers }, { home, env }).zcode, { mode: 'matched', id: 'zhipu-app' });
  // 同一 DB 切到 Kimi K3：立绘映射跟着模型走，额度归源仍只认 providerId。
  append(3000, 'kimi-k3', 'moonshot-kimi');
  hostModel.clearCache();
  const kimi = hostModel.latest({ home });
  assert.equal(kimi.character, 'kimi');
  assert.equal(kimi.label, 'ZCode · Kimi K3');
});

test('zcode quota attribution follows the actual providerId instead of the model name', (t) => {
  const { detectQuotaRoutes, zcodeVendor } = require('../src/main/quota-route');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-kimi-route-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));

  // providerId → 厂商：只有能确认的第一方 providerId 才算厂商。
  assert.equal(zcodeVendor('moonshot-kimi'), 'kimi');
  assert.equal(zcodeVendor('kimi-code-cn'), 'kimi');
  assert.equal(zcodeVendor('moonshot-kimi'), 'kimi');
  assert.equal(zcodeVendor('account:zai-individual-coding-plan'), 'zhipu');
  assert.equal(zcodeVendor('builtin:bigmodel-standard-api'), 'zhipu');
  assert.equal(zcodeVendor('deepseek'), 'deepseek');
  assert.equal(zcodeVendor('deepseek:chat'), 'deepseek');
  for (const id of ['superahhilai', 'new-provider', '3f1a6c1e-2f6e-4f0e-9d2b-8d4a6f0c1b77', 'openai', 'anthropic', '']) {
    assert.equal(zcodeVendor(id), null, id || '(empty)');
  }

  const providers = [
    // 桌面版排前面：ZCode 用 Kimi 时不能因为角色相同就落到桌面版。
    { id: 'kimi-local', type: 'kimi', enabled: true, character: 'kimi' },
    { id: 'kimi-api', type: 'moonshot', enabled: true, character: 'kimi', baseUrl: 'https://api.moonshot.cn', apiKey: 'sk-test' },
    { id: 'relay-kimi', type: 'newapi', enabled: true, character: 'zcode', baseUrl: 'https://superahhilai.top', apiKey: 'relay-key' },
  ];
  for (const provider of ['moonshot-kimi', 'superahhilai', 'new-provider']) {
    assert.deepEqual(detectQuotaRoutes({ providers }, { home, env: {}, zcodeModel: { provider, modelId: 'kimi-k3' } }).zcode,
      { mode: 'unmatched' }, '模型名和厂商都不能证明账户');
  }
});

test('zcode model mapping keeps the character by model but the vendor only by providerId', (t) => {
  const hostModel = require('../src/main/host-model');
  const kimi = hostModel.mapModel('kimi-k3', 'moonshot-kimi');
  assert.equal(kimi.character, 'kimi');
  assert.equal(kimi.vendor, 'kimi');
  assert.equal(kimi.provider, 'kimi');
  assert.equal(kimi.label, 'ZCode · Kimi K3');
  assert.equal(hostModel.mapModel('k3', 'moonshot-kimi').character, 'kimi');
  assert.equal(hostModel.mapModel('kimi-k3', 'kimi-code-cn').vendor, 'kimi');

  // 中转站下模型名仍决定立绘，但 vendor 为空：额度不能记到第一方厂商。
  for (const [model, character] of [['GLM-5.3-Flash', 'zcode'], ['kimi-k3', 'kimi'], ['deepseek-flash', 'deepseek']]) {
    const relay = hostModel.mapModel(model, 'superahhilai');
    assert.equal(relay.character, character, model);
    assert.equal(relay.vendor, null, model);
    assert.equal(relay.provider, 'superahhilai', model);
  }
  // 只有 providerId 缺失（旧 DB/旧配置）时才按模型名推断厂商。
  const noProvider = hostModel.mapModel('GLM-5.3-Flash', '');
  assert.equal(noProvider.vendor, 'zhipu');
  assert.equal(hostModel.mapModel('claude-sonnet-4', '').vendor, null);
  const { detectQuotaRoutes } = require('../src/main/quota-route');
  const zhipuOnly = [{ id: 'zhipu-app', type: 'zhipu', enabled: true, character: 'zcode', baseUrl: 'https://api.z.ai', apiKey: 'plan' }];
  assert.deepEqual(detectQuotaRoutes({ providers: zhipuOnly }, {
    home: path.join(os.tmpdir(), 'aipet-kimi-no-provider-' + Date.now()), env: { ZCODE_BASE_URL: 'https://zcode.z.ai' }, zcodeModel: noProvider,
  }).zcode, { mode: 'unmatched' });

  let DatabaseSync;
  try { ({ DatabaseSync } = require('node:sqlite')); } catch (_) { t.skip('node:sqlite unavailable'); return; }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-kimi-db-'));
  const file = path.join(home, '.zcode', 'cli', 'db', 'db.sqlite');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let db = null;
  t.after(() => {
    if (db) { try { db.close(); } catch (_) { /* 已关闭 */ } }
    hostModel.clearCache();
    fs.rmSync(home, { recursive: true, force: true });
  });
  db = new DatabaseSync(file);
  db.exec('create table session (id text primary key, time_updated integer)');
  db.exec('create table message (session_id text, time_created integer, data text)');
  db.prepare('insert into session (id, time_updated) values (?, ?)').run('s1', 10);
  const append = (at, modelId, providerId) => db.prepare('insert into message (session_id, time_created, data) values (?, ?, ?)')
    .run('s1', at, JSON.stringify({ role: 'assistant', modelId, providerId }));

  append(1000, 'kimi-k3', 'moonshot-kimi');
  hostModel.clearCache();
  const latest = hostModel.latest({ home });
  assert.equal(latest.character, 'kimi');
  assert.equal(latest.vendor, 'kimi');
  assert.equal(latest.provider, 'kimi');

  append(2000, 'GLM-5.3-Flash', 'superahhilai');
  hostModel.clearCache();
  const relay = hostModel.latest({ home });
  assert.equal(relay.character, 'zcode');
  assert.equal(relay.vendor, null);
  assert.equal(relay.provider, 'superahhilai');
});

test('Kimi API balance parsing accepts the real response and never fabricates amounts', async () => {
  const moonshot = require('../src/main/providers/moonshot');
  assert.equal(moonshot.normBase('https://api.moonshot.cn/v1/'), 'https://api.moonshot.cn');
  assert.equal(moonshot.normBase('https://api.moonshot.cn/anthropic'), 'https://api.moonshot.cn');
  assert.equal(moonshot.normBase('https://api.kimi.com/coding/v1'), 'https://api.kimi.com');
  assert.equal(moonshot.normBase('api.kimi.ai/v1'), 'https://api.kimi.ai');
  assert.equal(moonshot.normBase(''), 'https://api.moonshot.cn');
  assert.equal(moonshot.normBase(undefined), 'https://api.moonshot.cn');

  assert.deepEqual(moonshot.parseBalance({
    code: 0,
    data: { available_balance: 61.238308, voucher_balance: 13.11916, cash_balance: 48.11915 },
    status: true,
  }), { balance: 61.238308, granted: 13.11916, toppedUp: 48.11915, currency: 'CNY' });
  assert.equal(moonshot.parseBalance({ code: 0, data: { voucher_balance: 1 }, status: true }), null);
  assert.equal(moonshot.parseBalance({ code: 0, data: null, status: false }), null);
  assert.equal(moonshot.parseBalance(null), null);

  const impl = mockedModule('src/main/providers/moonshot.js', { '../http': httpMock(async (url) => url.includes('/v1/models')
    ? response({ data: [{ id: 'kimi-k3' }, { id: 'kimi-k2' }] })
    : response({ code: 0, data: { available_balance: 61.238308, voucher_balance: 13.11916, cash_balance: 48.11915 }, status: true })) });
  const ok = await impl.fetchSnapshot({ apiKey: 'sk-test', baseUrl: 'https://api.moonshot.cn/anthropic/' }, { wantModels: true });
  assert.equal(ok.ok, true);
  assert.equal(ok.kind, 'balance');
  assert.equal(ok.currency, 'CNY');
  assert.equal(ok.balance, 61.238308);
  assert.equal(ok.granted, 13.11916);
  assert.equal(ok.toppedUp, 48.11915);
  assert.equal(ok.lines[0], 'Kimi API 余额 ¥61.24');
  assert.match(ok.lines[1], /其中赠送 ¥13\.12/);
  assert.deepEqual(ok.models, ['kimi-k2', 'kimi-k3']);
  assert.equal((await impl.fetchSnapshot({})).error, '未配置 API Key');

  const denied = mockedModule('src/main/providers/moonshot.js', {
    '../http': httpMock(async () => response({ error: { message: 'Invalid Authentication' } }, false, 401)),
  });
  const bad = await denied.fetchSnapshot({ apiKey: 'sk-test' });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /余额接口 HTTP 401/);
  assert.match(bad.error, /Invalid Authentication/);

  const kimiCode = mockedModule('src/main/providers/moonshot.js', {
    '../http': httpMock(async () => response({ error: { message: 'not found' } }, false, 404)),
  });
  const missing = await kimiCode.fetchSnapshot({ apiKey: 'sk-test', baseUrl: 'https://api.kimi.com/coding/v1' });
  assert.match(missing.error, /余额接口 HTTP 404/);
  assert.match(missing.error, /Kimi Code 订阅未提供余额接口/);
});

test('ZCode Kimi API key detection and provider seeding are idempotent', (t) => {
  const moonshot = require('../src/main/providers/moonshot');
  assert.equal(moonshot.detectFromZcode({ home: path.join(os.tmpdir(), 'aipet-missing-home-' + Date.now()) }), null);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-kimi-seed-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const writeRules = (rules) => {
    const file = path.join(home, '.zcode', 'v2', 'provider_config.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ config: { providerConfigRules: { providerRules: rules } } }));
  };
  const rule = (templateId, apiKey = 'test-key', baseUrl) => ({
    providerId: templateId, templateId, config: { access: { type: 'api', apiKey }, ...(baseUrl ? { api: { type: 'api', baseUrl } } : {}) },
  });

  // 三种模板 → 各自的余额端点；中间的其它 provider 不能被误认成 Kimi。
  writeRules([{ providerId: 'superahhilai', config: { access: { apiKey: 'relay-test-key' } } }, rule('moonshot-kimi')]);
  const cn = moonshot.detectFromZcode({ home });
  assert.equal(cn.baseUrl, 'https://api.moonshot.cn');
  assert.equal(cn.apiKey, 'test-key');
  assert.equal(cn.templateId, 'moonshot-kimi');
  assert.equal(cn.from, 'ZCode Kimi API');
  writeRules([rule('kimi-code-cn')]);
  assert.equal(moonshot.detectFromZcode({ home }).baseUrl, 'https://api.kimi.com');
  writeRules([rule('kimi-code-intl')]);
  assert.equal(moonshot.detectFromZcode({ home }).baseUrl, 'https://api.kimi.ai');
  // rule 自带 baseUrl 时归一化后优先。
  writeRules([rule('moonshot-kimi', 'test-key', 'https://api.moonshot.cn/anthropic/')]);
  assert.equal(moonshot.detectFromZcode({ home }).baseUrl, 'https://api.moonshot.cn');
  // 没 Key 或文件缺失 → null（不补种）。
  writeRules([rule('moonshot-kimi', '')]);
  assert.equal(moonshot.detectFromZcode({ home }), null);
  fs.rmSync(path.join(home, '.zcode'), { recursive: true, force: true });
  assert.equal(moonshot.detectFromZcode({ home }), null);

  const detected = { baseUrl: 'https://api.moonshot.cn', apiKey: 'test-key' };
  const list = [];
  assert.equal(moonshot.seedProvider(list, detected), true);
  assert.deepEqual(list, [{
    id: 'kimi-api', type: 'moonshot', name: 'Kimi API', enabled: true, character: 'kimi',
    baseUrl: 'https://api.moonshot.cn', apiKey: 'test-key', lowBalance: 5, warnPercent: 90,
  }]);
  assert.equal(moonshot.seedProvider(list, detected), false, '幂等：已有带 Key 的源不再改动');
  assert.equal(list.length, 1);

  // 已带 Key 的源完全不动（含手动停用、自定义名称和地址）。
  const configured = [{ id: 'my-kimi', type: 'moonshot', name: '我的 Kimi', enabled: false, baseUrl: 'https://api.kimi.ai', apiKey: 'keep-test-key' }];
  assert.equal(moonshot.seedProvider(configured, detected), false);
  assert.deepEqual(configured, [{ id: 'my-kimi', type: 'moonshot', name: '我的 Kimi', enabled: false, baseUrl: 'https://api.kimi.ai', apiKey: 'keep-test-key' }]);

  // 缺 Key 的默认模板补 Key 并启用；不覆盖已有 baseUrl。
  const template = [{ id: 'kimi-api', type: 'moonshot', name: 'Kimi API', enabled: false, baseUrl: 'https://api.moonshot.cn', apiKey: '' }];
  assert.equal(moonshot.seedProvider(template, detected), true);
  assert.equal(template[0].apiKey, 'test-key');
  assert.equal(template[0].enabled, true);
  assert.equal(template[0].baseUrl, 'https://api.moonshot.cn');
  assert.equal(moonshot.seedProvider([], null), false);
  assert.equal(moonshot.seedProvider([], { baseUrl: 'https://api.moonshot.cn', apiKey: '' }), false);
});

test('provider families separate harness subscriptions from model API balances', () => {
  const { TYPE_META } = require('../src/main/providers');
  const families = Object.fromEntries(Object.entries(TYPE_META).map(([key, meta]) => [key, meta.family]));
  assert.deepEqual(
    Object.fromEntries(['codex', 'claude-oauth', 'cursor', 'gemini', 'kimi', 'zhipu'].map((key) => [key, families[key]])),
    { codex: 'harness', 'claude-oauth': 'harness', cursor: 'harness', gemini: 'harness', kimi: 'harness', zhipu: 'harness' });
  assert.equal(families.deepseek, 'api');
  assert.equal(families.moonshot, 'api');
  assert.equal(families.newapi, 'relay');
  assert.equal(families.custom, 'relay');
  assert.deepEqual(TYPE_META.moonshot, {
    label: 'Kimi API（Moonshot 开放平台）', fields: ['baseUrl', 'apiKey', 'lowBalance'],
    kind: 'balance', defaultCharacter: 'kimi', family: 'api',
  });
  const seeded = require('../src/main/config').defaultConfig().providers.find((p) => p.type === 'moonshot');
  assert.ok(seeded, '全新安装也能在设置里选到 Kimi API');
  assert.equal(seeded.id, 'kimi-api');
  assert.equal(seeded.enabled, false);
  assert.equal(seeded.baseUrl, 'https://api.moonshot.cn');
  assert.equal(seeded.character, 'kimi');
  assert.equal(seeded.lowBalance, 5);
});

test('kimi role picks the desktop source while a matched ZCode route brings the Kimi API source', () => {
  const main = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const providers = [
    // 桌面版和 API 源都挂 kimi 角色；类型兜底只能选桌面版。
    { id: 'kimi-api', type: 'moonshot', name: 'Kimi API', character: 'kimi', enabled: true, baseUrl: 'https://api.moonshot.cn' },
    { id: 'kimi-local', type: 'kimi', name: 'Kimi', character: 'kimi', enabled: true },
  ];
  const ctx = vm.createContext({
    enabledProviders: () => providers, mascotOf: (id) => id,
    quotaRoutes: {}, focusedQuotaRoute: () => null,
    foreground: {}, currentCharacter: 'kimi',
    lastActivity: { details: {} }, harnessKind,
  });
  vm.runInContext(main.slice(main.indexOf('function activeProviderIds('), main.indexOf('// ---------- 台词生成')), ctx);
  assert.deepEqual(Array.from(vm.runInContext('activeProviderIds()', ctx)), ['kimi-local'],
    'Kimi 角色默认只配 Kimi 桌面版，不把 Kimi API 余额算成桌面版');
  ctx.foreground = { tool: 'zcode' };
  ctx.quotaRoutes = { zcode: { mode: 'matched', id: 'kimi-api' } };
  ctx.focusedQuotaRoute = () => ({ tool: 'zcode', mode: 'matched', id: 'kimi-api' });
  assert.deepEqual(Array.from(vm.runInContext('activeProviderIds()', ctx)), ['kimi-api'],
    'ZCode 用 Kimi 时靠 matched route 带入 Kimi API 源');
});

test('ZCode card and portrait follow the verified account across mascot changes', () => {
  const main = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const portraitState = require('../src/shared/portrait-state');
  const { providerTool } = require('../src/main/quota-route');
  const { errorKind } = require('../src/shared/usage');
  const now = Date.parse('2026-12-03T00:00:00.000Z');
  const deepseek = { id: 'deepseek', type: 'deepseek', name: 'DeepSeek', character: 'deepseek', enabled: true };
  const zhipu = { id: 'zhipu', type: 'zhipu', name: 'Z.ai Coding Plan', character: 'zcode', enabled: true };
  const providers = [deepseek, zhipu];
  // 真实快照：ZCode 计划的 5 小时窗口还剩，但每周窗口已经 100%。
  const exhaustedWeek = { ok: true, windows: [
    { key: 'primary', label: '5小时 积分', usedPercent: 0, resetsAt: null },
    { key: 'weekly', label: '每周 积分', usedPercent: 100, resetsAt: now / 1000 + 30 },
  ] };
  const healthyWeek = { ok: true, windows: [{ key: 'weekly', usedPercent: 0, resetsAt: null }] };
  const zero = { ok: true, balance: 0, currency: 'CNY' };
  const low = { ok: true, balance: 17.82, currency: 'CNY' };
  const deepseekRoute = { mode: 'matched', id: 'deepseek' };
  const zhipuRoute = { mode: 'matched', id: 'zhipu' };

  const context = ({ character = 'zcode', tool = 'zcode', route = deepseekRoute, snapshots = {}, checks = true } = {}) => {
    const ctx = vm.createContext({
      Date: { now: () => now },
      foreground: { character, tool, quotaTool: tool, at: now },
      recent: {},
      quotaRoutes: route ? { [tool]: route } : {},
      portraitOnly: () => false,
      enabledProviders: () => providers,
      portraitState, providerTool, errorKind, harnessKind,
      portraitQuotaChecks: new Map(),
      portraitRetrySources: new Set(),
      config: { data: { appearance: {}, refresh: { intervalSec: 300 }, notify: {} } },
      state: { data: { snapshots, ledgers: {}, models: {}, maxBalanceSeen: {} }, saveSoon() {} },
      lastActivity: { details: { zcode: now } },
      currentCharacter: character, mascotOf: (id) => id, modelMascotOf: (id) => id,
    });
    if (checks) for (const provider of providers) {
      if (!snapshots[provider.id]) continue;
      ctx.portraitQuotaChecks.set(provider.id, { snapshot: snapshots[provider.id], source: JSON.stringify(provider), at: now });
    }
    vm.runInContext(main.slice(main.indexOf('function characterFocus('), main.indexOf('function providerById(')), ctx);
    vm.runInContext(main.slice(main.indexOf('function focusedQuotaRoute('), main.indexOf('function characterFocus(')), ctx);
    vm.runInContext(main.slice(main.indexOf('function activeProviderIds('), main.indexOf('// ---------- 台词生成')), ctx);
    return ctx;
  };
  const portrait = (ctx, character) => {
    ctx.character = character; ctx.sources = providers;
    const value = vm.runInContext('currentPortraitState(character, sources)', ctx);
    return value && { ...value };
  };
  const card = (ctx, character) => ({ ...vm.runInContext(`focusedQuotaRoute(${JSON.stringify(character)})`, ctx) });

  const routedDeepseek = context({ snapshots: { zhipu: exhaustedWeek, deepseek: low } });
  assert.deepEqual(card(routedDeepseek, 'zcode'), { tool: 'zcode', mode: 'matched', id: 'deepseek' });
  assert.equal(portrait(routedDeepseek, 'zcode'), null);
  assert.deepEqual(Array.from(vm.runInContext('activeProviderIds()', routedDeepseek)), ['deepseek']);

  // zcode→GLM：同一口径，仍然是 Zhipu 计划；100% 时出 rest。
  const routedGlm = context({ route: zhipuRoute, snapshots: { zhipu: exhaustedWeek, deepseek: low } });
  assert.deepEqual(card(routedGlm, 'zcode'), { tool: 'zcode', mode: 'matched', id: 'zhipu' });
  assert.deepEqual(portrait(routedGlm, 'zcode'), { variant: 'rest', providerId: 'zhipu', expiresAt: now + 30000 });

  // 按实际模型切成 deepseek 角色：同一条 zcode→deepseek 路由改用 DeepSeek 余额。
  const switchedZero = context({ character: 'deepseek', snapshots: { zhipu: exhaustedWeek, deepseek: zero } });
  assert.deepEqual(card(switchedZero, 'deepseek'), { tool: 'zcode', mode: 'matched', id: 'deepseek' });
  assert.deepEqual(portrait(switchedZero, 'deepseek'), { variant: 'rest', providerId: 'deepseek', expiresAt: now + 600000 });
  const switchedLow = context({ character: 'deepseek', snapshots: { zhipu: exhaustedWeek, deepseek: low } });
  assert.equal(portrait(switchedLow, 'deepseek'), null, 'deepseek 还有 17.82 时，zhipu 100% 不能串到 deepseek 角色');

  // DSH 原生 deepseek 角色：没有 zcode 路由，走唯一的 DeepSeek 源。
  const nativeDeepseek = context({ character: 'deepseek', tool: 'deepseek', route: null, snapshots: { deepseek: zero } });
  assert.deepEqual(portrait(nativeDeepseek, 'deepseek'), { variant: 'rest', providerId: 'deepseek', expiresAt: now + 600000 });

  // 没有经过本轮核验的 zhipu 快照（或根本没有快照）时，zcode 角色不出 rest。
  const unverified = context({ snapshots: { zhipu: exhaustedWeek, deepseek: low }, checks: false });
  assert.equal(portrait(unverified, 'zcode'), null);
  assert.equal(portrait(context({ snapshots: { deepseek: low } }), 'zcode'), null);
});

test('char rail caches the project root for 20 seconds and force re-detects on summon', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  let now = 1_000_000;
  let workspace = 'C:/projects/alpha';
  const logs = [];
  const ctx = vm.createContext({
    Date: { now: () => now },
    canUsePm: () => true,
    currentProjectWorkspace: () => ({ project: workspace }),
    log: (...args) => logs.push(args),
  });
  vm.runInContext('let charRailRoot = "", charRailRootAt = 0;', ctx);
  const start = source.indexOf('const CHARRAIL_PROJECT_TTL');
  const end = source.indexOf('function createCharRailWindow');
  assert.ok(start >= 0 && end > start, 'charRailProject block missing');
  vm.runInContext(source.slice(start, end), ctx);
  const project = () => vm.runInContext('charRailProject()', ctx);
  const forced = () => vm.runInContext('charRailProject(true)', ctx);

  assert.equal(project(), 'C:/projects/alpha');
  workspace = 'C:/projects/beta';
  now += 19_990;
  assert.equal(project(), 'C:/projects/alpha', '20 秒内沿用缓存');
  now += 11; // 20 001ms：缓存过期，自动重算
  assert.equal(project(), 'C:/projects/beta');
  assert.deepEqual(logs.map((entry) => entry[1]), ['C:/projects/alpha', 'C:/projects/beta'], '根变化时打 project -> 日志');

  workspace = 'C:/projects/gamma';
  now += 1;
  assert.equal(project(), 'C:/projects/beta', '刚重算过仍走缓存');
  assert.equal(forced(), 'C:/projects/gamma', 'force 跳过缓存，悬停展开立即拿当前项目');
  assert.deepEqual(logs.map((entry) => entry[1]), ['C:/projects/alpha', 'C:/projects/beta', 'C:/projects/gamma']);
  // 召唤入口确实传了 force：悬停展开看到的必须是当前项目。
  assert.match(source, /if \(opening\) charRailProject\(true\);/);
});

test('panel follows the current project every 30 seconds unless the user picked a folder', () => {
  const panelJs = fs.readFileSync(path.join(__dirname, '../src/renderer/panel.js'), 'utf8');
  // 自动来源（自动识别/识别中/非 PM 工作区/未识别）30 秒重读；手选与外部会话来源不匹配，自动刷新自然停止。
  assert.match(panelJs, /const autoProjectOrigin = \(\) => projectOrigin\.startsWith\('自动识别'\)/);
  assert.match(panelJs, /projectOrigin\.startsWith\('正在识别当前项目'\)/);
  assert.match(panelJs, /projectOrigin\.startsWith\('当前工具工作区'\)/);
  assert.match(panelJs, /projectOrigin\.startsWith\('未识别到当前项目'\)/);
  assert.match(panelJs, /window\.setInterval\(\(\) => \{\s*\n\s*if \(!projectView\.open \|\| document\.hidden \|\| !autoProjectOrigin\(\)\) return;\s*\n\s*void readCurrentProject\(\{ quiet: true \}\);\s*\n\s*\}, 30000\);/);
  // 同一 root 静默：不重读、不闪。
  assert.match(panelJs, /if \(quiet && nextRoot === projectRoot\.value\.trim\(\) && projectDataRoot === nextRoot\) return;/);
  assert.match(panelJs, /projectDataRoot = root;/);
});

test('project target picks the newer of two fresh projects', (t) => {
  const { resolveProject } = require('../src/main/project-target');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-project-fresh-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const older = path.join(root, 'older');
  const newer = path.join(root, 'newer');
  fs.mkdirSync(path.join(older, '.team'), { recursive: true });
  fs.mkdirSync(path.join(newer, '.team'), { recursive: true });
  const now = Date.now();
  const options = { now };
  const candidates = [
    { kind: 'claude', project: older, at: now - 5 * 60e3 },
    { kind: 'zcode', project: newer, at: now - 60e3 },
  ];
  const picked = resolveProject(candidates, options);
  assert.equal(picked.project.project, newer, '两个项目都新鲜时选 at 更新的');
  assert.equal(picked.project.kind, 'zcode');
  assert.equal(picked.fresh.length, 2);
  // 候选顺序不影响结论：排序只看最近真实输入时间。
  const reversed = resolveProject([...candidates].reverse(), options);
  assert.equal(reversed.project.project, newer);
});

test('every portrait variant declared in portrait-state ships a PNG', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/shared/portrait-state.js'), 'utf8');
  const start = source.indexOf('const variants = {');
  assert.ok(start >= 0, 'variants table missing');
  const end = source.indexOf('};', start);
  assert.ok(end > start, 'variants table end missing');
  // 把声明表本身当真相源执行，新增 variant 忘了补图会在这里失败。
  const sandbox = {};
  vm.runInNewContext(source.slice(start, end + 2).replace('const variants', 'variants'), sandbox);
  const declared = sandbox.variants;
  assert.ok(declared && typeof declared === 'object', 'variants table not readable');
  const assets = path.join(__dirname, '..', 'assets', 'characters');
  const expected = [];
  const missing = [];
  for (const [skin, list] of Object.entries(declared)) {
    for (const variant of list) {
      const file = skin + '-' + variant + '.png';
      expected.push(file);
      if (!fs.existsSync(path.join(assets, file))) missing.push(file);
    }
  }
  assert.deepEqual(missing, [], 'declared variants without a shipped PNG');
  // 用户实机反馈缺图的五张休息差分 + 既有状态差分必须在册且真实存在。
  for (const file of [
    'kimi-rest.png', 'mimo-rest.png', 'hy-rest.png', 'qwen-rest.png', 'grok-rest.png',
    'zcode-rest.png', 'deepseek-classic-rest.png', 'codex-complete.png', 'claude-signin.png', 'gemini-working.png',
  ]) {
    assert.ok(expected.includes(file), file + ' must stay a declared variant');
    assert.ok(fs.existsSync(path.join(assets, file)), file + ' missing from assets/characters');
  }
});

test('kimi rest portrait resolves to kimi-rest.png', () => {
  const portraitState = require('../src/shared/portrait-state');
  const assets = path.join(__dirname, '..', 'assets', 'characters');
  const images = {};
  for (const file of fs.readdirSync(assets)) {
    const match = /^([a-z0-9_-]+)\.(png|webp|gif)$/i.exec(file);
    if (match) images[match[1]] = path.join(assets, file).replace(/\\/g, '/');
  }
  const now = Date.parse('2026-12-04T00:00:00.000Z');
  const picked = portraitState.selectImage({
    character: 'kimi', appearance: {}, images,
    portrait: { variant: 'rest', expiresAt: now + 60000 }, now,
  });
  assert.equal(path.basename(picked.src), 'kimi-rest.png');
  assert.equal(path.basename(picked.base), 'kimi.png');
  // 普通状态仍回到常态立绘，rest 只在画像有效期命中。
  assert.equal(path.basename(portraitState.selectImage({ character: 'kimi', appearance: {}, images, portrait: null, now }).src), 'kimi.png');
});

test('kimi API zero balance yields the rest variant and the rest portrait', () => {
  const portraitState = require('../src/shared/portrait-state');
  const assets = path.join(__dirname, '..', 'assets', 'characters');
  const images = {};
  for (const file of fs.readdirSync(assets)) {
    const match = /^([a-z0-9_-]+)\.(png|webp|gif)$/i.exec(file);
    if (match) images[match[1]] = path.join(assets, file).replace(/\\/g, '/');
  }
  const now = Date.parse('2026-12-04T00:00:00.000Z');
  const kimiApi = { id: 'kimi-api', type: 'moonshot', name: 'Kimi API', character: 'kimi', enabled: true };
  const snapshot = { ok: true, balance: 0, currency: 'CNY' };
  assert.equal(portraitState.supportsQuotaRest(kimiApi.character), true);
  const variant = portraitState.quotaVariant({ character: kimiApi.character, snapshot, now, freshUntil: now + 120000 });
  assert.deepEqual({ ...variant }, { variant: 'rest', expiresAt: now + 120000 });
  const picked = portraitState.selectImage({ character: kimiApi.character, appearance: {}, images, portrait: variant, now });
  assert.equal(path.basename(picked.src), 'kimi-rest.png');
});

test('a quota route change keeps every enabled source and its in-flight result', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const { effectiveQuotaProviders } = require('../src/main/quota-route');
  const saved = [
    { id: 'old', type: 'newapi', character: 'claude', enabled: true },
    { id: 'new', type: 'custom', character: 'claude', enabled: true },
    { id: 'other', type: 'zhipu', enabled: true },
  ];
  const state = { data: { snapshots: { old: { ok: true, balance: 101 } }, ledgers: {}, maxBalanceSeen: {} }, saveSoon() {} };
  let selected = 'old';
  let resolveOld;
  const fetched = [];
  const ctx = vm.createContext({
    quotaRoutes: {}, quotaRouteRevision: 0,
    portraitQuotaChecks: new Map(), portraitRetrySources: new Set(), claudeCredentialRevision: () => null, errorKind: require('../src/shared/usage').errorKind,
    refreshing: false, lastModelsCheck: Date.now(), lastRssCheck: Date.now(), failRetryTimer: null,
    effectiveQuotaProviders, homeDir: () => os.tmpdir(), lockedProjectRoot: () => '', activeZcodeWorkspace: () => null, detectQuotaRoutes: () => ({ claude: { mode: 'matched', id: selected } }),
    pruneDisabledState: require('../src/main/quota-route').pruneDisabledState,
    config: { data: { providers: saved, refresh: {}, notify: {} } }, state,
    usageRate: require('../src/main/usage-rate').createUsageRateTracker(),
    notifyEngine: { updateLedger: () => ({}), diffSnapshots: () => [], diffModels: () => [], diffAnnouncements: () => ({ events: [], ids: [] }) },
    providers: { fetchSnapshot: (p) => {
      fetched.push(p.id);
      return p.id === 'old'
        ? new Promise((resolve) => { resolveOld = resolve; })
        : Promise.resolve({ ok: true, balance: 1 });
    } },
    pushData: () => {},
    news: { feedsFor: () => [] },
    clearTimeout() {},
    log: () => {},
  });
  vm.runInContext(source.slice(source.indexOf('function enabledProviders('), source.indexOf('function focusedQuotaRoute(')), ctx);
  Object.assign(ctx, { quotaWindows, windowUnavailable, walletIdentity });
  vm.runInContext(source.slice(source.indexOf('function observeWallets('), source.indexOf('function scheduleRefresh(')), ctx);
  const first = vm.runInContext('refreshAll()', ctx);
  // 切换当前归属（Claude 从 old 换到 new）只更新 route，不删其它源的快照、不裁刷新集。
  selected = 'new';
  assert.equal(vm.runInContext('syncQuotaRoutes()', ctx), true);
  assert.deepEqual(state.data.snapshots.old, { ok: true, balance: 101 }, '切路由不能删掉其它启用源的旧快照');
  resolveOld({ ok: true, balance: 102 });
  await first;
  assert.deepEqual(fetched.slice(0, 3), ['old', 'new', 'other'], '启用源全集只刷新一轮');
  assert.equal(state.data.snapshots.old.balance, 102, '在途结果仍归它的源，不因路由变化丢弃');
  assert.deepEqual(Object.keys(state.data.snapshots).sort(), ['new', 'old', 'other']);
});

test('replacing a quota account under the same ID discards old balances and refreshes the new account', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const quotaRoute = require('../src/main/quota-route');
  const before = { id: 'relay', type: 'newapi', enabled: true, apiKey: 'fixture-old' };
  const after = { ...before, apiKey: 'fixture-new' };
  const unchanged = { id: 'other', type: 'custom', enabled: true };
  const saved = { ok: true, balance: 101 };
  const oldLedger = { todayUsage: 17 };
  const state = {
    data: { snapshots: { relay: saved }, ledgers: { relay: oldLedger }, maxBalanceSeen: { relay: 110 } },
    saveSoon() {},
  };
  const requests = [];
  const quotaDiffs = [];
  let finishOld;
  let applyConfig;
  const ctx = vm.createContext({
    ...quotaRoute, homeDir: () => os.tmpdir(), lockedProjectRoot: () => '', activeZcodeWorkspace: () => null, detectQuotaRoutes: () => ({}), quotaRoutes: {}, quotaRouteRevision: 0,
    portraitQuotaChecks: new Map(), portraitRetrySources: new Set(), claudeCredentialRevision: () => null,
    refreshing: false, lastModelsCheck: Date.now(), lastRssCheck: Date.now(), failRetryTimer: null,
    config: {
      data: { providers: [before, unchanged], refresh: {}, notify: {}, features: {}, components: {} },
      save: () => true,
    },
    state, deepMerge,
    components: { componentSettings: () => ({}) },
    usageRate: require('../src/main/usage-rate').createUsageRateTracker(),
    notifyEngine: {
      updateLedger: (previous) => previous || {},
      diffSnapshots: (previous, next, provider) => {
        quotaDiffs.push({ previous, balance: next.balance, key: provider.apiKey });
        return [];
      },
    },
    providers: { fetchSnapshot: (p) => {
      requests.push(p.apiKey || p.id);
      if (p.apiKey === before.apiKey) return new Promise((resolve) => { finishOld = resolve; });
      return Promise.resolve({ ok: true, balance: 1, currency: 'USD' });
    } },
    ipcMain: { handle: (_channel, callback) => { applyConfig = callback; } },
    applyProviderEnabled() {},
    news: { feedsFor: () => [] }, pushData() {}, clearTimeout() {}, log() {},
    updateComponentServices() {}, updateTrayMenu() {}, pruneDisabledNotifications() {},
  });
  vm.runInContext(source.slice(source.indexOf('function enabledProviders('), source.indexOf('function focusedQuotaRoute(')), ctx);
  Object.assign(ctx, { quotaWindows, windowUnavailable, walletIdentity });
  vm.runInContext(source.slice(source.indexOf('function observeWallets('), source.indexOf('function scheduleRefresh(')), ctx);
  vm.runInContext(source.slice(source.indexOf("ipcMain.handle('config:set'"), source.indexOf("ipcMain.handle('provider:test'")), ctx);
  const first = vm.runInContext('refreshAll()', ctx);
  applyConfig(null, { providers: [after, unchanged] });
  const stateAfterConfig = { ...state.data.snapshots };
  finishOld({ ok: true, balance: 102, currency: 'USD' });
  await first;
  await new Promise(setImmediate);

  assert.equal(stateAfterConfig.relay, undefined, 'the previous account is cleared immediately after saving');
  assert.equal(requests.filter((key) => key === after.apiKey).length, 1, 'the replacement is fetched');
  assert.deepEqual(quotaDiffs.filter(({ key }) => key), [{ previous: undefined, balance: 1, key: after.apiKey }]);
  assert.equal(state.data.snapshots.relay.balance, 1);
  assert.equal(state.data.ledgers.relay.todayUsage, undefined);
  assert.equal(state.data.maxBalanceSeen.relay, 1);
  assert.equal(state.data.snapshots.other.balance, 1);
});

test('Claude quota comes before concurrent ZCode, and the open bubble follows its source when the order changes', () => {
  const main = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const pet = fs.readFileSync(path.join(__dirname, '../src/renderer/pet.js'), 'utf8');
  const providers = [
    { id: 'cursor', type: 'cursor', character: 'claude', enabled: true },
    { id: 'zhipu', name: 'ZCode', type: 'zhipu', enabled: true },
    { id: 'claude-0011', name: '0011 Claude', type: 'custom', character: 'claude', enabled: true },
  ];
  const ctx = vm.createContext({
    enabledProviders: () => providers, mascotOf: (id) => id, modelMascotOf: (id) => id,
    quotaRoutes: {}, focusedQuotaRoute: () => null,
    foreground: { tool: 'claude' }, currentCharacter: 'claude', character: 'claude',
    lastActivity: { details: { zcode: Date.now() } },
    harnessKind,
    data: { config: { providers }, ledgers: {}, snapshots: {
      'claude-0011': { ok: true, balance: 27, currency: 'USD' },
      zhipu: { ok: true, windows: [{ label: '5h', usedPercent: 40 }] },
    } },
    window: { PetUsage: require('../src/shared/usage') },
    fmtMoney: (v) => '$' + v.toFixed(2), fmtLeft: () => '',
    renderPage: () => {}, pages: [], pageIdx: 0,
  });
  vm.runInContext(main.slice(main.indexOf('function activeProviderIds('), main.indexOf('// ---------- 台词生成')), ctx);
  vm.runInContext(pet.slice(pet.indexOf('  function quotaProviders('), pet.indexOf('  function updatePortrait(')), ctx);
  vm.runInContext(pet.slice(pet.indexOf('  function amountStyle('), pet.indexOf('  function randomLines(')), ctx);
  vm.runInContext(pet.slice(pet.indexOf('  function refreshInfoPages('), pet.indexOf('  function showBubble(')), ctx);
  ctx.data.activeProviders = vm.runInContext('activeProviderIds()', ctx);
  assert.deepEqual(Array.from(ctx.data.activeProviders), ['claude-0011', 'zhipu']);
  vm.runInContext('refreshInfoPages()', ctx);
  assert.equal(ctx.pages[0].lines[1].t, '$27.00');
  assert.equal(ctx.pages[1].lines[1].t, '已用 40%');
  ctx.pageIdx = 1;
  vm.runInContext('refreshInfoPages()', ctx);
  assert.equal(ctx.pageIdx, 1);
  ctx.data.activeProviders = ['zhipu', 'claude-0011'];
  vm.runInContext('refreshInfoPages()', ctx);
  assert.equal(ctx.pageIdx, 0);
  ctx.foreground.tool = 'cursor';
  // Cursor 是排他 harness：只认自己的官方订阅源，不因为立绘是同角色 Claude 就挂 Claude 中转。
  assert.deepEqual(Array.from(vm.runInContext('activeProviderIds()', ctx)), ['cursor', 'zhipu']);
  ctx.data.quotaRoute = { mode: 'unmatched' };
  ctx.data.quotaProviderIds = ['zhipu'];
  vm.runInContext('refreshInfoPages()', ctx);
  assert.equal(ctx.pages.length, 1);
  assert.equal(ctx.pages[0].pid, 'zhipu');
  assert.deepEqual(Array.from(ctx.pages[0].lines, (line) => line.t), ['ZCode 5h', '已用 40%', '']);
});

test('foreground model label changes publish data even when the mascot stays the same', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const sent = [];
  let model = 'model-v2';
  let tool = 'claude';
  let mascot = 'claude';
  const ctx = vm.createContext({
    foreground: { tool: 'claude', label: 'Claude Code · model-v1', quotaTool: 'claude' }, currentCharacter: 'claude',
    winsnap: { foregroundWindow: () => ({ hwnd: 'claude' }), titledWindows: () => [] },
    updatePetFullscreenVisibility: () => {}, ownHwnd: () => 'pet',
    activity: { routeForWindow: () => mascot, characterForWindow: () => tool, isBrowserWindow: () => false }, mascotOf: () => mascot,
    quotaRoutes: { claude: { mode: 'matched', id: 'relay' }, codex: { mode: 'matched', id: '0011' } },
    agents: () => [{ id: 'claude', name: 'Claude Code' }], config: { data: {} },
    agentModel: { info: () => ({ ok: true, model }) },
    lastAgentWin: null, recent: {}, knownAgentWins: null,
    currentLaunchTarget: 'claude', launchCharacterFor: (id) => id,
    observeCodexCompletion: () => 0, displayedClaudeSignin: false,
    currentPortraitState: () => null, enabledProviders: () => [],
    resolveCharacter: () => 'claude', pushData: () => sent.push(1),
    log: (_tag, error) => { throw new Error(error); },
  });
  vm.runInContext(source.slice(source.indexOf('function checkWindows('), source.indexOf('// ---------- 渲染进程通信')), ctx);
  vm.runInContext('checkWindows(); checkWindows()', ctx);
  assert.equal(ctx.foreground.label, 'Claude Code · model-v2');
  assert.equal(sent.length, 1);
  model = 'model-v3';
  vm.runInContext('checkWindows()', ctx);
  assert.equal(ctx.foreground.label, 'Claude Code · model-v3');
  assert.equal(sent.length, 2);
  vm.runInContext(source.slice(source.indexOf('function focusedQuotaRoute('), source.indexOf('function providerById(')), ctx);
  mascot = 'deepseek';
  vm.runInContext('checkWindows()', ctx);
  assert.equal(ctx.foreground.tool, 'deepseek');
  assert.equal(vm.runInContext('focusedQuotaRoute("deepseek").id', ctx), 'relay');
  tool = 'codex';
  vm.runInContext('checkWindows()', ctx);
  assert.equal(vm.runInContext('focusedQuotaRoute("deepseek").id', ctx), '0011');
});

test('Gemini desktop, browser and CLI retain separate quota displays when the mascot stays the same', () => {
  const main = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const pet = fs.readFileSync(path.join(__dirname, '../src/renderer/pet.js'), 'utf8');
  const providers = [
    { id: 'route', type: 'newapi', name: 'Account alias', baseUrl: 'https://relay.example/v1?test=hidden', enabled: true },
    { id: 'gemini', type: 'gemini', name: 'Google OAuth', enabled: true },
  ];
  const cli = { hwnd: 'terminal', pid: 7, processName: 'WindowsTerminal.exe', title: '◇  Ready (fixture)' };
  const browser = { hwnd: 'browse', processName: 'chrome.exe', title: 'Dialog - Gemini - Google Chrome' };
  let win = cli;
  const updates = [];
  const ctx = vm.createContext({
    URL, foreground: {}, recent: {}, currentCharacter: 'gemini', character: 'gemini',
    knownAgentWins: null, lastAgentWin: null, lastActivity: { details: { gemini: Date.now() } },
    winsnap: { foregroundWindow: () => win, titledWindows: () => [cli, browser] },
    updatePetFullscreenVisibility: () => {}, ownHwnd: () => 'pet',
    activity: require('../src/main/activity'), mascotOf: () => 'gemini', modelMascotOf: () => 'gemini', agentModel: { info: () => null },
    agents: () => [], config: { data: { activity: {}, providers } },
    enabledProviders: () => providers,
    providerTool: require('../src/main/quota-route').providerTool, harnessKind,
    quotaRoutes: { gemini: { mode: 'matched', id: 'route' }, pi: { mode: 'matched', id: 'route' } },
    currentLaunchTarget: 'gemini', portraitOnly: () => false,
    observeCodexCompletion: () => 0, displayedClaudeSignin: false,
    resolveCharacter: () => 'gemini', pushData: () => updates.push(true),
    log: (_tag, error) => { throw new Error(error); },
    data: { config: { providers }, snapshots: { route: { ok: true, balance: 12.3, currency: 'USD' } }, ledgers: {} },
    window: { PetUsage: require('../src/shared/usage') }, fmtMoney: (n) => '$' + n.toFixed(2),
  });
  vm.runInContext(main.slice(main.indexOf('function focusedQuotaRoute('), main.indexOf('function providerById(')), ctx);
  vm.runInContext(main.slice(main.indexOf('function activeProviderIds('), main.indexOf('// ---------- 台词生成')), ctx);
  vm.runInContext(main.slice(main.indexOf('function checkWindows('), main.indexOf('// ---------- 渲染进程通信')), ctx);
  vm.runInContext(pet.slice(pet.indexOf('  function quotaProviders('), pet.indexOf('  function updatePortrait(')), ctx);
  vm.runInContext(pet.slice(pet.indexOf('  function amountStyle('), pet.indexOf('  function randomLines(')), ctx);
  const visible = () => JSON.parse(vm.runInContext(`JSON.stringify((() => {
    data.quotaRoute = focusedQuotaRoute(character);
    data.activeProviders = activeProviderIds();
    return buildPages().map((p) => p.lines.map((l) => l.t));
  })())`, ctx));

  vm.runInContext('checkWindows()', ctx);
  assert.equal(ctx.foreground.label, 'Gemini CLI');
  assert.deepEqual(visible(), [['Gemini CLI', '$12.30', '账户余额 · relay.example']]);
  ctx.data.snapshots.route.balance = null;
  ctx.data.snapshots.route.usedTotal = 7;
  assert.deepEqual(visible(), [['Gemini CLI', '$7.00', '累计已用 · relay.example']]);
  assert.equal(vm.runInContext("displayRouteForWindow({ processName: 'NOTEPAD.EXE', title: '◇  Ready (fixture)' })", ctx), null);
  assert.equal(vm.runInContext("displayRouteForWindow({ processName: 'WindowsTerminal.exe', title: '✦  Untracked (fixture)' })", ctx), null);
  win = { ...cli, title: '✦  Working on the test (fixture)' };
  vm.runInContext('checkWindows()', ctx);
  assert.equal(ctx.foreground.label, 'Gemini CLI');
  assert.equal(ctx.foreground.geminiTitle.working, true);
  assert.equal(updates.length, 2);

  win = cli;
  vm.runInContext('checkWindows()', ctx);
  assert.equal(ctx.foreground.geminiTitle.working, false);
  assert.equal(updates.length, 3);
  win = { ...cli, title: '⏲  Working… (fixture)' };
  vm.runInContext('checkWindows()', ctx);
  assert.equal(ctx.foreground.geminiTitle.working, true);
  assert.equal(updates.length, 4);

  win = browser;
  vm.runInContext('checkWindows()', ctx);
  assert.equal(updates.length, 5);
  assert.deepEqual(visible(), [['Gemini 网页']]);
  assert.equal(vm.runInContext('providerForCharacter(character)', ctx), null);
  win = { hwnd: 'app', processName: 'Gemini.exe', title: 'Gemini' };
  vm.runInContext('checkWindows()', ctx);
  assert.deepEqual(visible(), [['Gemini 桌面版']]);
  win = cli;
  vm.runInContext('checkWindows()', ctx);
  assert.equal(updates.length, 7);

  ctx.quotaRoutes.gemini = { mode: 'official' };
  ctx.data.snapshots.gemini = { ok: true, windows: [{ key: 'pro', usedPercent: 75 }, { key: 'flash', usedPercent: 10 }], geminiModelWindows: [
    { group: 'pro', usedPercent: 75 }, { group: 'pro', usedPercent: 50 }, { group: 'flash', usedPercent: 10 },
  ] };
  assert.deepEqual(visible(), [['Gemini CLI', '剩余 Pro 25–50% · Flash 90%', '模型明细与重置时间见面板']]);
  ctx.quotaRoutes.gemini = { mode: 'direct' };
  assert.deepEqual(visible(), [['还没有额度记录']]);
});

test('pushData carries the tray-caliber character list and falls back before resolving the current character', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const order = [];
  const sent = [];
  const ctx = vm.createContext({
    menuCharacters: () => { order.push('menuCharacters'); return [{ id: 'grok', name: 'Grok 娘 · xAI' }]; },
    resolveCharacter: () => { order.push('resolveCharacter'); return 'grok'; },
    currentCharacter: null, currentLaunchTarget: null,
    launchCharacterFor: () => 'cursor', currentPortraitState: () => null,
    updateTrayMenu: () => {},
    state: { data: { snapshots: {}, ledgers: {}, notifications: [], maxBalanceSeen: {}, giftClaims: [] } },
    publicConfig: () => ({ appearance: {} }),
    config: { data: { refresh: {} } },
    enabledProviders: () => [{ id: 'codex', type: 'codex' }, { id: 'relay', type: 'newapi' }],
    usageRate: { rates: (sources) => Object.fromEntries(sources.map(({ id }) => [id, { perHour: 2 }])) },
    quotaRoutes: {}, quotaWindows, windowUnavailable,
    codexWorking: false,
    lastActivity: null,
    ...capabilityStubs(true),
    allCharacters: () => [{ id: 'kimi', name: 'Kimi 娘 · 月之暗面' }, { id: 'grok', name: 'Grok 娘 · xAI' }],
    characterImages: () => ({}),
    sendPet: (ch, p) => sent.push(['pet', ch, p]),
    sendSettings: () => {},
    sendPanel: () => {},
    winsnap: { available: () => false },
    refreshing: false,
    launcher: { resolve: () => ({ label: 'Codex' }) },
    launchCfg: () => ({}),
    whyCharacter: () => '',
    activeProviderIds: () => [], focusedQuotaRoute: () => null,
    providers: require('../src/main/providers'), harnessKind,
    AGENT_PRESETS: require('../src/main/config').AGENT_PRESETS,
    providerTool: require('../src/main/quota-route').providerTool,
  });
  vm.runInContext(source.slice(source.indexOf('function toolBoundProviderAlive('), source.indexOf('\n}', source.indexOf('function idleProvider(')) + 2)
    + source.slice(source.indexOf('function pushData('), source.indexOf('function panelPlace(')), ctx);
  vm.runInContext('pushData()', ctx);
  assert.deepEqual(order, ['menuCharacters', 'resolveCharacter'], '先做同口径回退再解析当前角色，托盘/面板/实际角色一致');
  const payload = sent.find(([w, ch]) => w === 'pet' && ch === 'data')[2];
  assert.deepEqual(payload.availableCharacters, [{ id: 'grok', name: 'Grok 娘 · xAI' }], 'payload 携带托盘同口径清单供面板下拉使用');
  assert.deepEqual(payload.characters, [{ id: 'kimi', name: 'Kimi 娘 · 月之暗面' }, { id: 'grok', name: 'Grok 娘 · xAI' }], '全量清单照旧携带，设置页等其他消费者不受影响');
  assert.deepEqual(payload.usageRates, { relay: { perHour: 2 } });
  // T-058：数据源 family 与当前宿主类型随 payload 下发，渲染层不再各自维护表。
  assert.equal(payload.providerFamilies.codex, 'harness');
  assert.equal(payload.providerFamilies.moonshot, 'api');
  assert.equal(payload.providerFamilies.newapi, 'relay');
  assert.equal(payload.currentHarness, null, '没有前台/额度卡宿主时不编造 harness');
  ctx.focusedQuotaRoute = () => ({ tool: 'codex', mode: 'matched', id: 'relay' });
  vm.runInContext('pushData()', ctx);
  assert.equal(sent.at(-1)[2].currentHarness.kind, 'exclusive');
  assert.equal(sent.at(-1)[2].currentHarness.host, 'codex');
  assert.deepEqual({ ...sent.at(-1)[2].harnessKinds.codex }, { kind: 'exclusive', label: 'Codex' });
  assert.deepEqual(sent.at(-1)[2].usageRates, {});
  ctx.codexWorking = true;
  vm.runInContext('pushData()', ctx);
  assert.deepEqual(sent.at(-1)[2].usageRates, { codex: { perHour: 2 }, relay: { perHour: 2 } });
  // T-081：套餐源按 provider id 下发 null，渲染层不再从 TYPE_META 给它挂 API 徽标。
  ctx.enabledProviders = () => [
    { id: 'minimax-plan', type: 'minimax', auth: 'plan', name: 'MiniMax' },
    { id: 'minimax-api', type: 'minimax', auth: 'api', name: 'MiniMax API' },
    { id: 'codex', type: 'codex' },
    { id: 'relay', type: 'newapi' },
  ];
  ctx.foreground = { label: 'ZCode · MiniMax M4' };
  vm.runInContext('pushData()', ctx);
  const t081 = sent.at(-1)[2];
  assert.equal(t081.providerFamilyById['minimax-plan'], null, 'MiniMax 套餐不挂来源徽标');
  assert.equal(t081.providerFamilyById['minimax-api'], 'api', 'MiniMax 按量 API 仍标 API');
  assert.equal(t081.providerFamilyById.codex, 'harness');
  assert.equal(t081.providerFamilyById.relay, 'relay');
  assert.equal(t081.currentModelLabel, 'ZCode · MiniMax M4', '当前模型标签供 M4 周额度判断');
  ctx.foreground = {};
  ctx.recent = { label: 'ZCode · MiniMax M2' };
  vm.runInContext('pushData()', ctx);
  assert.equal(sent.at(-1)[2].currentModelLabel, 'ZCode · MiniMax M2', '前台无标签时回退最近输入');
});

test('quota rows drop providers whose tool was deleted (quotaProviderIds) while config.providers keeps the entry', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const helperStart = source.indexOf('function toolBoundProviderAlive(');
  const helperEnd = source.indexOf('\n}', source.indexOf('function idleProvider(')) + 2;
  const helper = source.slice(helperStart, helperEnd);
  const push = source.slice(source.indexOf('function pushData('), source.indexOf('function panelPlace('));
  const sent = [];
  const cfg = { data: { refresh: {}, agents: [], providers: [{ id: 'qoder', type: 'qoder', enabled: true }] } };
  const ctx = vm.createContext({
    menuCharacters: () => [],
    resolveCharacter: () => 'grok',
    currentCharacter: null, currentLaunchTarget: null,
    launchCharacterFor: () => 'cursor', currentPortraitState: () => null,
    updateTrayMenu: () => {},
    state: { data: { snapshots: {}, ledgers: {}, notifications: [], maxBalanceSeen: {}, giftClaims: [] } },
    publicConfig: () => cfg.data,
    config: cfg,
    enabledProviders: () => [{ id: 'qoder', type: 'qoder', enabled: true }],
    usageRate: { rates: () => ({}) },
    quotaRoutes: {}, quotaWindows, windowUnavailable,
    codexWorking: false,
    lastActivity: null,
    ...capabilityStubs(true),
    allCharacters: () => [{ id: 'grok', name: 'Grok 娘 · xAI' }],
    characterImages: () => ({}),
    sendPet: (ch, p) => sent.push(p),
    sendSettings: () => {},
    sendPanel: () => {},
    winsnap: { available: () => false },
    refreshing: false,
    launcher: { resolve: () => ({ label: 'Codex' }) },
    launchCfg: () => ({}),
    whyCharacter: () => '',
    activeProviderIds: () => [], focusedQuotaRoute: () => null,
    providers: require('../src/main/providers'), harnessKind,
    AGENT_PRESETS: require('../src/main/config').AGENT_PRESETS,
    providerTool: require('../src/main/quota-route').providerTool,
  });
  vm.runInContext(helper + '\n' + push, ctx);
  vm.runInContext('pushData()', ctx);
  const payload = sent.at(-1);
  assert.deepEqual(payload.quotaProviderIds, [], '工具被删掉的额度源不占额度行');
  assert.deepEqual(payload.config.providers.map((p) => p.id), ['qoder'], 'config.providers 保留原条目，设置页仍可管理');

  // 赠送提示跟着同一口径：没有额度行的源，面板上也不该留下悬空的提示行
  ctx.state.data.giftClaims = [{ key: 'c1', providerId: 'qoder', claimed: false, resolved: false }];
  vm.runInContext('pushData()', ctx);
  assert.deepEqual(sent.at(-1).giftClaims, [], '额度行没有的源，赠送提示也不下发');

  // 工具条目还在 → 额度源照旧占行
  ctx.config.data.agents = [{ id: 'qoder' }];
  vm.runInContext('pushData()', ctx);
  assert.deepEqual(sent.at(-1).quotaProviderIds, ['qoder'], '工具条目还在时额度源照旧渲染');
  assert.deepEqual(sent.at(-1).giftClaims.map((c) => c.key), ['c1'], '额度源还在时赠送提示照旧下发');
});

test('API-key sources without a local tool are never filtered out of quotaProviderIds', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const helperStart = source.indexOf('function toolBoundProviderAlive(');
  const helperEnd = source.indexOf('\n}', source.indexOf('function idleProvider(')) + 2;
  const helper = source.slice(helperStart, helperEnd);
  const push = source.slice(source.indexOf('function pushData('), source.indexOf('function panelPlace('));
  const sent = [];
  const cfg = { data: { refresh: {}, agents: [] } };
  const ctx = vm.createContext({
    menuCharacters: () => [],
    resolveCharacter: () => 'grok',
    currentCharacter: null, currentLaunchTarget: null,
    launchCharacterFor: () => 'cursor', currentPortraitState: () => null,
    updateTrayMenu: () => {},
    state: { data: { snapshots: {}, ledgers: {}, notifications: [], maxBalanceSeen: {}, giftClaims: [] } },
    publicConfig: () => cfg.data,
    config: cfg,
    enabledProviders: () => [
      { id: 'deepseek', type: 'deepseek', enabled: true },
      { id: 'kimi-api', type: 'moonshot', enabled: true },
      { id: 'custom', type: 'newapi', enabled: true },
    ],
    usageRate: { rates: () => ({}) },
    quotaRoutes: {}, quotaWindows, windowUnavailable,
    codexWorking: false,
    lastActivity: null,
    ...capabilityStubs(true),
    allCharacters: () => [{ id: 'grok', name: 'Grok 娘 · xAI' }],
    characterImages: () => ({}),
    sendPet: (ch, p) => sent.push(p),
    sendSettings: () => {},
    sendPanel: () => {},
    winsnap: { available: () => false },
    refreshing: false,
    launcher: { resolve: () => ({ label: 'Codex' }) },
    launchCfg: () => ({}),
    whyCharacter: () => '',
    activeProviderIds: () => [], focusedQuotaRoute: () => null,
    providers: require('../src/main/providers'), harnessKind,
    AGENT_PRESETS: require('../src/main/config').AGENT_PRESETS,
    providerTool: require('../src/main/quota-route').providerTool,
  });
  vm.runInContext(helper + '\n' + push, ctx);
  vm.runInContext('pushData()', ctx);
  assert.deepEqual(sent.at(-1).quotaProviderIds, ['deepseek', 'kimi-api', 'custom'], '纯 API/Key 源没有本机工具，永不隐藏');
});
test('panel character dropdown shares the tray caliber: absent characters vanish, auto stays, hidden selection falls back', () => {
  const nodes = new Map();
  function element() {
    return { value: '', innerHTML: '', textContent: '', hidden: false, checked: false, title: '', style: {}, scrollWidth: 0, clientWidth: 10, scrollHeight: 300, children: [], listeners: {}, classList: { toggle() {} },
      addEventListener(name, cb) { this.listeners[name] = cb; }, append(child) { this.children.push(child); }, replaceChildren() { this.children = []; }, setAttribute() {} };
  }
  const query = (selector) => { if (!nodes.has(selector)) nodes.set(selector, element()); return nodes.get(selector); };
  let dataHandler = null;
  const ctx = vm.createContext({
    document: {
      querySelector: query,
      documentElement: { style: { setProperty() {} } },
      createElement: element, createElementNS: (_ns, _tag) => element(),
      addEventListener() {},
    },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    localStorage: { getItem: () => '', setItem() {} },
    requestAnimationFrame: (cb) => cb(),
    window: {
      pet: { invoke: async () => ({}), on(ch, cb) { if (ch === 'data') dataHandler = cb; }, send() {} },
      PetUsage: require('../src/shared/usage'),
      addEventListener() {},
    },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/renderer/panel.js'), 'utf8'), ctx);
  assert.ok(dataHandler, 'panel.js registers a data handler');
  // 全量 characters 里还有 Kimi 娘，但同口径 availableCharacters 已把它过滤掉；disabled 的 kimi 数据源也不占额度行
  const payload = (apCharacter) => ({
    colors: ['#111111', '#222222', '#333333'],
    character: 'grok', why: '',
    giftClaims: [],
    config: { appearance: { character: apCharacter, scale: 1, sound: 'off', volume: 0.5, peakMode: 'default', bubbleOn: true, quipsOn: true, snapWindows: true, alwaysOnTop: true }, providers: [{ id: 'kimi-row', type: 'kimi', name: 'Kimi', enabled: false }] },
    snapshots: {}, ledgers: {},
    availableCharacters: [{ id: 'grok', name: 'Grok 娘 · xAI' }, { id: 'trae', name: 'Trae' }],
    characters: [{ id: 'kimi', name: 'Kimi 娘 · 月之暗面' }, { id: 'grok', name: 'Grok 娘 · xAI' }, { id: 'trae', name: 'Trae' }],
    quotaOnly: false,
  });
  dataHandler(payload('kimi'));
  const sel = query('[data-cfg=character]');
  assert.match(sel.innerHTML, /<option value="auto">自动（跟随工具）<\/option>/, 'auto 永远在列');
  assert.match(sel.innerHTML, /Grok 娘 · xAI/);
  assert.match(sel.innerHTML, /Trae/);
  assert.doesNotMatch(sel.innerHTML, /Kimi 娘/, '未安装工具的角色不进下拉（与托盘子菜单同口径）');
  assert.equal(sel.value, 'auto', '选中的角色被隐藏时下拉安全回落到「自动」');
  assert.doesNotMatch(query('#info').innerHTML, /Kimi/, '停用/未种的数据源不占面板额度行');
  dataHandler(payload('grok'));
  assert.equal(sel.value, 'grok', '还在的角色保持选中，不被回退');
  const gemini = payload('grok');
  gemini.config.providers.push({ id: 'gemini', type: 'gemini', name: 'Gemini CLI', enabled: true, auth: 'auto', baseUrl: 'https://old-relay.example' });
  gemini.snapshots.gemini = { ok: true, relay: false, windows: [{ key: 'pro', label: 'Pro 模型', usedPercent: 75 }], geminiModelWindows: [
    { label: 'gemini-3-pro', group: 'pro', usedPercent: 75 },
    { label: 'gemini-3-pro-preview', group: 'pro', usedPercent: 50, resetsAt: Date.now() / 1000 + 3600 },
  ] };
  dataHandler(gemini);
  const quotaHtml = query('#info').innerHTML;
  assert.match(quotaHtml, /gemini-3-pro<\/span>.*剩 25%/);
  assert.match(quotaHtml, /gemini-3-pro-preview<\/span>.*剩 50%.*后重置/);
  assert.doesNotMatch(quotaHtml, /Pro 模型/);
});

test('relay quota card falls back to cumulative usage with the source host, and keeps other states', () => {
  // 共享口径：balance 优先，其次 usedTotal（不限额中转站），最后才是不可查询。
  const usage = require('../src/shared/usage');
  assert.equal(usage.providerHostname({ baseUrl: 'https://chat.ekti.cc/v1?token=hidden' }), 'chat.ekti.cc');
  assert.equal(usage.providerHostname({ baseUrl: 'not a url' }), '');
  assert.deepEqual(usage.relayMetric({ balance: null, usedTotal: 0 }, null),
    { kind: 'used', label: '累计已用', value: 0, currency: 'USD', hint: '该站不提供剩余余额' });

  const nodes = new Map();
  function element() {
    return { value: '', innerHTML: '', textContent: '', hidden: false, checked: false, title: '', style: {}, scrollWidth: 0, clientWidth: 10, scrollHeight: 300, children: [], listeners: {}, classList: { toggle() {} },
      addEventListener(name, cb) { this.listeners[name] = cb; }, append(child) { this.children.push(child); }, replaceChildren() { this.children = []; }, setAttribute() {} };
  }
  const query = (selector) => { if (!nodes.has(selector)) nodes.set(selector, element()); return nodes.get(selector); };
  let dataHandler = null;
  const ctx = vm.createContext({
    document: {
      querySelector: query,
      documentElement: { style: { setProperty() {} } },
      createElement: element, createElementNS: (_ns, _tag) => element(),
      addEventListener() {},
    },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    localStorage: { getItem: () => '', setItem() {} },
    requestAnimationFrame: (cb) => cb(),
    window: {
      pet: { invoke: async () => ({}), on(ch, cb) { if (ch === 'data') dataHandler = cb; }, send() {} },
      PetUsage: usage,
      addEventListener() {},
    },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/renderer/panel.js'), 'utf8'), ctx);
  assert.ok(dataHandler, 'panel.js registers a data handler');
  const provider = { id: 'relay', type: 'newapi', name: 'Claude 中转', baseUrl: 'https://chat.ekti.cc/v1', enabled: true };
  const payload = (snapshot) => ({
    colors: ['#111111', '#222222', '#333333'], character: 'claude', why: '', giftClaims: [],
    config: {
      appearance: { character: 'claude', scale: 1, sound: 'off', volume: 0.5, peakMode: 'default', bubbleOn: true, quipsOn: true, snapWindows: true, alwaysOnTop: true },
      providers: [provider],
    },
    snapshots: { relay: snapshot }, ledgers: {}, quotaProviderIds: ['relay'],
    availableCharacters: [], characters: [], quotaOnly: false,
  });
  const card = (snapshot) => { dataHandler(payload(snapshot)); return query('#info').innerHTML; };

  // unlimited 中转站：显示累计已用 + 来源域名 + 该站不提供剩余余额，不能只剩空值。
  let html = card({ ok: true, currency: 'USD', balance: null, usedTotal: 1766.16, extra: { unlimited: true, used: 1766.16 } });
  assert.equal((html.match(/累计已用 \$1766/g) || []).length, 1);
  assert.doesNotMatch(html, /余额未知|aria-expanded/);
  assert.match(html, /chat\.ekti\.cc/);
  // 「该站不提供剩余余额」只在悬停提示里：主行不得出现该串
  assert.doesNotMatch(html.replace(/ title="[^"]*"/g, ''), /该站不提供剩余余额/, '主行不写余额口径');
  assert.match(html, /title="[^"]*该站不提供剩余余额/, '余额口径留在悬停提示上');
  assert.doesNotMatch(html, /余额不可查询|—/);

  // 有余额：仍然优先显示余额，不拿累计值冒充剩余。
  html = card({ ok: true, currency: 'USD', balance: 12.3, usedTotal: 1766.16 });
  assert.match(html, /余额 \$12\.30/);
  assert.doesNotMatch(html, /累计已用/);

  // 连累计消耗也读不到时，隐藏该站的空行。
  html = card({ ok: true, currency: 'USD', balance: null });
  assert.doesNotMatch(html, /账户余额|余额未知|需配置系统访问令牌|chat\.ekti\.cc/);

  // 网络失败：仍走 q-network，不把失败伪装成不可查询。
  html = card({ ok: false, currency: 'USD', balance: null, error: 'fetch failed: ERR_NETWORK timeout' });
  assert.match(html, /q-network/);
  assert.match(html, /网络失败/);
});

test('stuck claim merges into the quota row instead of adding a second line', () => {
  const usage = require('../src/shared/usage');
  const nodes = new Map();
  function element() {
    return { value: '', innerHTML: '', textContent: '', hidden: false, checked: false, title: '', style: {}, scrollWidth: 0, clientWidth: 10, scrollHeight: 300, children: [], listeners: {}, classList: { toggle() {} },
      addEventListener(name, cb) { this.listeners[name] = cb; }, append(child) { this.children.push(child); }, replaceChildren() { this.children = []; }, setAttribute() {} };
  }
  const query = (selector) => { if (!nodes.has(selector)) nodes.set(selector, element()); return nodes.get(selector); };
  let dataHandler = null;
  const ctx = vm.createContext({
    document: {
      querySelector: query,
      documentElement: { style: { setProperty() {} } },
      createElement: element, createElementNS: (_ns, _tag) => element(),
      addEventListener() {},
    },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    localStorage: { getItem: () => '', setItem() {} },
    requestAnimationFrame: (cb) => cb(),
    window: {
      pet: { invoke: async () => ({}), on(ch, cb) { if (ch === 'data') dataHandler = cb; }, send() {} },
      PetUsage: usage,
      addEventListener() {},
    },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/renderer/panel.js'), 'utf8'), ctx);
  const provider = { id: 'qoder', type: 'qoder', name: 'Qoder', enabled: true };
  const claim = { key: 'stuck:qoder:primary:1799337600', kind: 'stuck', windowKey: 'primary', label: '套餐额度', providerId: 'qoder', providerName: 'Qoder', resetsAt: 1799337600, resetsAtLabel: '到期', advice: '套餐额度用完了，2天后到期。' };
  const payload = (snapshots, claims = [claim], provs = [provider]) => ({
    colors: ['#111111', '#222222', '#333333'], character: 'claude', why: '', giftClaims: claims,
    config: {
      appearance: { character: 'claude', scale: 1, sound: 'off', volume: 0.5, peakMode: 'default', bubbleOn: true, quipsOn: true, snapWindows: true, alwaysOnTop: true },
      providers: provs,
    },
    snapshots, ledgers: {}, quotaProviderIds: provs.map((p) => p.id),
    availableCharacters: [], characters: [], quotaOnly: false,
  });
  const card = (snapshots, claims, provs) => { dataHandler(payload(snapshots, claims, provs)); return query('#info').innerHTML; };
  // 断言只看行本身（title / data-claim 都挂在行上），不靠整表里别处出现的同一串。
  const rowCount = (html) => (html.match(/<div class="row/g) || []).length;
  const claimRow = (html) => (html.match(/<div class="row[^"]*"[^>]*data-claim="[^"]*"[^>]*>[\s\S]*?<\/div>/) || [''])[0];
  const claimTitle = (html) => (claimRow(html).match(/title="([^"]*)"/) || ['', ''])[1];

  // (a) 有出路文案 + 有常规额度行 → 提示行合并进那一行，那一行自己就是已读入口。
  let html = card({ qoder: { ok: true, windows: [{ key: 'primary', label: '套餐额度', usedPercent: 100, resetsAt: 1799337600, resetsAtLabel: '到期' }] } });
  assert.doesNotMatch(html, /💡/, '同一个源不再出两行');
  assert.equal(rowCount(html), 1, '同一个源只渲染一行');
  assert.match(html, /已用 100%/);
  assert.match(html, /title="[^"]*套餐额度用完了/, '出路建议挂到常规行的悬停提示上');
  assert.match(html, /后到期/, '套餐到期不写成重置');
  assert.match(html, /data-claim="stuck:qoder:primary:1799337600"/, '合并行自己带已读入口（点一下标记已读）');
  const title = claimTitle(html);
  assert.match(title, /套餐额度用完了/, '那一行的悬停提示带出路文案');
  assert.match(title, /点一下标记已读，停止提醒/, '同一行的悬停提示写明怎么停提醒');
  assert.match(claimRow(html), /role="button"/, '合并行对屏幕阅读器是按钮');
  assert.match(claimRow(html), /tabindex="0"/, '合并行键盘可停靠');

  // (b) legacy（升级前落库、没有出路文案）：提示行照旧单起一行，且仍带已读入口。
  const legacy = { key: 'stuck:qoder:primary:1799337600', kind: 'stuck', windowKey: 'primary', label: '套餐额度', providerId: 'qoder', providerName: 'Qoder', resetsAt: 1799337600 };
  html = card({ qoder: { ok: true, windows: [{ key: 'primary', label: '套餐额度', usedPercent: 100, resetsAt: 1799337600, resetsAtLabel: '到期' }] } }, [legacy]);
  const tipRow = (html.match(/<div class="row claim claim-stuck"[^>]*>[\s\S]*?<\/div>/) || [''])[0];
  assert.ok(tipRow, '没有出路的旧登记仍单起提示行');
  assert.match(tipRow, /data-claim="stuck:qoder:primary:1799337600"/, '提示行仍带已读入口');
  assert.equal((html.match(/data-claim=/g) || []).length, 1, '旧登记只有一个已读入口');

  // (c) gemini 官方模型窗口：出路文案落到模型行，那一行同样带已读入口。
  const gprov = { id: 'gcli', type: 'gemini', name: 'Gemini CLI', enabled: true };
  const gclaim = { key: 'stuck:gcli:pro:1799337600', kind: 'stuck', windowKey: 'pro', label: 'Pro', providerId: 'gcli', providerName: 'Gemini CLI', resetsAt: 1799337600, resetsAtLabel: '重置', advice: 'Pro 用完了，2天后重置。' };
  html = card({ gcli: { ok: true, windows: [{ key: 'pro', label: 'Pro', usedPercent: 100, resetsAt: 1799337600 }], geminiModelWindows: [{ label: 'gemini-3-pro', group: 'pro', usedPercent: 100, resetsAt: 1799337600 }] } }, [gclaim], [gprov]);
  assert.match(html, /gemini-3-pro/, '官方模型行照旧渲染');
  assert.match(html, /data-claim="stuck:gcli:pro:1799337600"/, 'gemini 模型窗口那一行也带已读入口');
  assert.match(claimTitle(html), /Pro 用完了/, '模型行的悬停提示带出路文案');
  assert.match(claimTitle(html), /点一下标记已读，停止提醒/);

  // (e) 同组多模型（gemini 官方模型窗口）：已读入口只挂该组 usedPercent 最高的那一行，
  // 其余同组行保留出路文案，但不再挂入口（点了没用完的行也会停提醒，还多一个 Tab 停靠点）。
  const multi = { gcli: { ok: true,
    windows: [{ key: 'pro', label: 'Pro', usedPercent: 100, resetsAt: 1799337600 }, { key: 'flash', label: 'Flash', usedPercent: 10, resetsAt: 1799337600 }],
    geminiModelWindows: [
      { label: 'gemini-3-pro', group: 'pro', usedPercent: 100, resetsAt: 1799337600 },
      { label: 'gemini-3-pro-preview', group: 'pro', usedPercent: 35, resetsAt: 1799337600 },
      { label: 'gemini-3-flash', group: 'flash', usedPercent: 10, resetsAt: 1799337600 }] } };
  html = card(multi, [gclaim], [gprov]);
  const mrows = html.match(/<div class="row[\s\S]*?<\/div>/g) || [];
  const usedRow = mrows.find((r) => /gemini-3-pro<\/span>/.test(r)) || '';
  const spareRow = mrows.find((r) => /gemini-3-pro-preview<\/span>/.test(r)) || '';
  const flashRow = mrows.find((r) => /gemini-3-flash<\/span>/.test(r)) || '';
  assert.ok(usedRow && spareRow && flashRow, '同组两行加别的组一行都渲染');
  assert.equal((html.match(/data-claim="stuck:gcli:pro:1799337600"/g) || []).length, 1, '同组多行时已读入口只出现一次');
  assert.match(usedRow, /data-claim="stuck:gcli:pro:1799337600"/, '入口挂在该组用得最多的那行');
  assert.match(usedRow, /role="button"/, '入口行是按钮');
  assert.match(usedRow, /tabindex="0"/, '入口行键盘可停靠');
  assert.match(usedRow, /剩 0%/, '用完那行显示剩 0%');
  assert.match(usedRow, /title="[^"]*点一下标记已读，停止提醒/, '入口行的悬停提示写明怎么停提醒');
  assert.doesNotMatch(spareRow, /data-claim/, '同组没用完的那行不带已读入口');
  assert.doesNotMatch(spareRow, /role="button"/, '同组没用完的那行不当按钮播报');
  assert.doesNotMatch(spareRow, /tabindex=/, '同组没用完的那行不多一个 Tab 停靠点');
  assert.match(spareRow, /剩 65%/, '同组没用完的那行照旧显示剩余');
  assert.match(spareRow, /title="[^"]*Pro 用完了/, '同组没用完的那行仍带出路文案');
  assert.doesNotMatch(flashRow, /data-claim/, '别的组那行也不带已读入口');

  // (d) 快照变旧：合并行照旧带已读入口。
  html = card({ qoder: { ok: true, stale: true, at: Date.now(), windows: [{ key: 'primary', label: '套餐额度', usedPercent: 100, resetsAt: 1799337600, resetsAtLabel: '到期' }] } });
  assert.match(html, /data-claim="stuck:qoder:primary:1799337600"/, '快照变旧时合并行仍带已读入口');

  // 额度行没了（刷新失败）→ 提示行照旧保留，不丢信息。
  html = card({ qoder: { ok: false, error: 'fetch failed: ERR_NETWORK timeout' } });
  assert.match(html, /💡/);
});

test('stuck advice follows the window wording, and legacy claims get their advice backfilled', () => {
  const gifts = require('../src/main/gifts');
  const resetsAt = Math.floor(Date.now() / 1000) + 2 * 86400;
  const win = { key: 'primary', label: '套餐额度', usedPercent: 100, windowMinutes: 43200, resetsAt, resetsAtLabel: '到期' };
  const prov = { id: 'qoder', type: 'qoder', name: 'Qoder', enabled: true };
  const snaps = { qoder: { ok: true, windows: [win] } };

  // 新登记：出路文案按窗口自己的口径写（套餐到期 ≠ 重置）
  const list = [];
  const out = gifts.scanStuckClaims(list, { snapshots: snaps, providers: [prov] });
  assert.equal(out.length, 1);
  assert.match(out[0].body, /后到期/, '出路文案按窗口口径写到期');
  assert.doesNotMatch(out[0].body, /后自动重置|后重置/);
  assert.equal(list[0].advice, out[0].body);
  assert.equal(list[0].resetsAtLabel, '到期');

  // 升级前落库的旧登记没有 advice：再扫一次补写出路文案，但不重复提醒
  const legacy = {
    key: `stuck:qoder:primary:${resetsAt}`, kind: 'stuck', windowKey: 'primary', label: '套餐额度',
    providerId: 'qoder', providerName: 'Qoder', resetsAt, remaining: null, granted: 0, unit: '',
    usedPercent: 100, at: 0, lastRemind: 0, reminders: 0, claimed: false, notifId: null,
  };
  const list2 = [legacy];
  const again = gifts.scanStuckClaims(list2, { snapshots: snaps, providers: [prov] });
  assert.equal(again.length, 0, '补写出路文案不重复提醒');
  assert.match(legacy.advice, /后到期/, '旧登记补写出路文案');
  assert.equal(legacy.resetsAtLabel, '到期');
});

test('a stuck claim stored before the advice field existed still shows its way out on the panel', () => {
  const usage = require('../src/shared/usage');
  const nodes = new Map();
  function element() {
    return { value: '', innerHTML: '', textContent: '', hidden: false, checked: false, title: '', style: {}, scrollWidth: 0, clientWidth: 10, scrollHeight: 300, children: [], listeners: {}, classList: { toggle() {} },
      addEventListener(name, cb) { this.listeners[name] = cb; }, append(child) { this.children.push(child); }, replaceChildren() { this.children = []; }, setAttribute() {} };
  }
  const query = (selector) => { if (!nodes.has(selector)) nodes.set(selector, element()); return nodes.get(selector); };
  let dataHandler = null;
  const ctx = vm.createContext({
    document: {
      querySelector: query,
      documentElement: { style: { setProperty() {} } },
      createElement: element, createElementNS: (_ns, _tag) => element(),
      addEventListener() {},
    },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    localStorage: { getItem: () => '', setItem() {} },
    requestAnimationFrame: (cb) => cb(),
    window: {
      pet: { invoke: async () => ({}), on(ch, cb) { if (ch === 'data') dataHandler = cb; }, send() {} },
      PetUsage: usage,
      addEventListener() {},
    },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/renderer/panel.js'), 'utf8'), ctx);
  const provider = { id: 'qoder', type: 'qoder', name: 'Qoder', enabled: true };
  // 升级前落库的旧登记：既没有 advice，也没有 resetsAtLabel
  const legacy = {
    key: 'stuck:qoder:primary:1799337600', kind: 'stuck', windowKey: 'primary', label: '套餐额度',
    providerId: 'qoder', providerName: 'Qoder', resetsAt: 1799337600, remaining: null, granted: 0, unit: '',
    usedPercent: 100, at: 0, lastRemind: 0, reminders: 0, claimed: false, notifId: null,
  };
  const payload = (snapshot, claims = [legacy], provs = [provider]) => ({
    colors: ['#111111', '#222222', '#333333'], character: 'claude', why: '', giftClaims: claims,
    config: {
      appearance: { character: 'claude', scale: 1, sound: 'off', volume: 0.5, peakMode: 'default', bubbleOn: true, quipsOn: true, snapWindows: true, alwaysOnTop: true },
      providers: provs,
    },
    snapshots: { [provs[0].id]: snapshot }, ledgers: {}, quotaProviderIds: provs.map((p) => p.id),
    availableCharacters: [], characters: [], quotaOnly: false,
  });
  const card = (snapshot, claims, provs) => { dataHandler(payload(snapshot, claims, provs)); return query('#info').innerHTML; };
  const claimRow = (html) => (html.match(/<div class="row claim claim-stuck"[^>]*>[\s\S]*?<\/div>/) || [''])[0];

  // 常规额度行在，但旧登记没有出路文案：提示行必须留下（出路信息不许净丢失）
  let html = card({ ok: true, windows: [{ key: 'primary', label: '套餐额度', usedPercent: 100, resetsAt: 1799337600, resetsAtLabel: '到期' }] });
  let row = claimRow(html);
  assert.ok(row, '旧登记的出路提示行还在');
  assert.match(row, /后到期/, '提示行按窗口口径写到期');
  assert.doesNotMatch(row, /后重置/);
  assert.match(html, /已用 100%/, '常规额度行照旧在');

  // 直连 API Key 的 Gemini 源没有窗口行：出路提示不许被并进不存在的行
  const gprov = { id: 'gcli', type: 'gemini', name: 'Gemini CLI', enabled: true };
  const gclaim = { ...legacy, key: 'stuck:gcli:primary:1799337600', providerId: 'gcli', providerName: 'Gemini CLI', advice: '每日额度用完了，2天后到期。' };
  html = card({ ok: true, source: 'api-key', windows: [{ key: 'primary', label: '每日额度', usedPercent: 100, resetsAt: 1799337600, resetsAtLabel: '到期' }] }, [gclaim], [gprov]);
  assert.ok(claimRow(html), 'API Key 直连源的出路提示行还在');
  assert.doesNotMatch(html, /额度不可查询/);
});
test('sessions started by a takeover prompt are named by its task label, not the whole command', () => {
  const { sessionName } = require('../src/main/handoff-api');
  // 现在的指令只有「技能命令 + 任务名」，任务名就是会话名
  assert.equal(sessionName('$takeover 修复桌宠工具切换与提醒'), '修复桌宠工具切换与提醒');
  assert.equal(sessionName('/takeover 串口屏调试'), '串口屏调试');
  assert.equal(sessionName('用 takeover 技能 串口屏调试'), '串口屏调试');
  assert.equal(sessionName('$takeover Codex/Claude 兼容'), 'Codex/Claude 兼容');
  // 旧版带标签/带路径的写法照样认
  assert.equal(sessionName('Ai-pet · ai-pet】用 takeover 技能接手这个交接文件：D:'), 'Ai-pet · ai-pet');
  assert.equal(sessionName('【pintu · BOM】用 takeover 技能接手这个交接文件：D:\\x.md'), 'pintu · BOM');
  assert.equal(sessionName('/takeover [ai-pet_交接联调] D:\\x\\HANDOFF.md'), 'ai-pet_交接联调');
  assert.equal(sessionName('$takeover [pintu] /mnt/d/x.md'), 'pintu');
  // 只带路径的旧指令不拿路径当名字
  assert.equal(sessionName('/takeover D:\\x\\HANDOFF.md'), '');
  assert.equal(sessionName('/takeover /mnt/d/x/HANDOFF.md'), '');
  assert.equal(sessionName('检查正点原子串口屏新版本'), '检查正点原子串口屏新版本');
});

test('Cursor models map to their own model girl, not the tool default', () => {
  const cursor = require('../src/main/cursor-model');
  assert.equal(cursor.characterForModel('claude-opus-4-7'), 'claude');
  assert.equal(cursor.characterForModel('claude-sonnet-4-6'), 'claude');
  assert.equal(cursor.characterForModel('gpt-5.6-sol'), 'codex');
  assert.equal(cursor.characterForModel('gpt-5.3-codex'), 'codex');
  assert.equal(cursor.characterForModel('o3-mini'), 'codex');
  assert.equal(cursor.characterForModel('gemini-4-argon'), 'gemini');
  assert.equal(cursor.characterForModel('grok-4.7'), 'grok');
  assert.equal(cursor.characterForModel('kimi-k3'), 'kimi');
  assert.equal(cursor.characterForModel('glm-5.3'), 'zcode');
  assert.equal(cursor.characterForModel('qwen3-max'), 'qwen');
  assert.equal(cursor.characterForModel('deepseek-v4'), 'deepseek');
  assert.equal(cursor.characterForModel('doubao-seed-2-1'), 'seed');
  // 旧版会把参数写进模型名
  assert.equal(cursor.characterForModel('claude-4.6-sonnet[thinking=true]'), 'claude');
  assert.equal(cursor.prettyModel('claude-4.6-sonnet[thinking=true]'), 'Claude 4.6 Sonnet');
  // Auto / Cursor 自家模型没有对应立绘，交给调用方回落
  assert.equal(cursor.characterForModel('default'), null);
  assert.equal(cursor.characterForModel('composer-2.5'), null);
  assert.equal(cursor.characterForModel('muse-wonder-1.0', 'meta'), null);
  // 显示名：有 Cursor 的目录就用它，没有才自己拼
  assert.equal(cursor.prettyModel('claude-opus-4-7'), 'Claude Opus 4.7');
  assert.equal(cursor.prettyModel('gemini-4-argon'), 'Gemini 4 Argon');
});

test('Cursor local state exposes the active model and falls back to Auto', () => {
  const cursor = require('../src/main/cursor-model');
  const { DatabaseSync } = require('node:sqlite');
  const APP_USER_KEY = 'src.vs.platform.reactivestorage.browser.reactiveStorageServiceImpl.persistentStorage.applicationUser';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cursor-model-'));
  try {
    const dbPath = path.join(dir, 'state.vscdb');
    const appUser = {
      availableDefaultModels2: [
        { name: 'default', clientDisplayName: 'Auto', serverModelName: 'default', vendorName: 'cursor' },
        { name: 'gemini-4-argon', clientDisplayName: 'Gemini 4 Argon', serverModelName: 'gemini-4-argon', vendorName: 'google' },
        { name: 'claude-opus-4-7', clientDisplayName: 'Claude Opus 4.7', serverModelName: 'claude-opus-4-7', vendorName: 'anthropic' },
      ],
      aiSettings: { modelConfig: { composer: { modelName: 'default', selectedModels: [{ modelId: 'default' }] } } },
    };
    const make = (model) => {
      let db = new DatabaseSync(dbPath);
      db.exec('create table if not exists ItemTable (key text, value text)');
      db.exec('create table if not exists cursorDiskKV (key text, value text)');
      db.exec('create table if not exists composerHeaders (composerId text, recency integer, isArchived integer, isSubagent integer)');
      db.prepare('insert or replace into ItemTable values (?,?)').run(APP_USER_KEY, JSON.stringify(appUser));
      db.prepare('insert or replace into ItemTable values (?,?)').run('cursor/glass.selectedAgent', 'c1');
      db.prepare("delete from cursorDiskKV where key = 'composerData:c1'").run();
      db.prepare('insert into cursorDiskKV values (?,?)').run('composerData:c1', JSON.stringify({ createdAt: 1, modelConfig: { modelName: model, selectedModels: [{ modelId: model }] } }));
      db.prepare('delete from composerHeaders').run();
      db.prepare('insert into composerHeaders values (?,?,?,?)').run('c1', 1234, 0, 0);
      db.close();
    };
    make('gemini-4-argon');
    let info = cursor.read(dbPath);
    assert.equal(info.ok, true);
    assert.equal(info.model, 'gemini-4-argon');
    assert.equal(info.label, 'Gemini 4 Argon');
    assert.equal(info.character, 'gemini');
    assert.equal(info.auto, false);
    // 没被缓存的路径读到的是真实数据（同名缓存只影响 info()）
    make('default');
    info = cursor.read(dbPath);
    assert.equal(info.auto, true);
    assert.equal(info.label, 'Auto');
    assert.equal(info.character, null);
    assert.equal(cursor.character(dbPath), 'claude');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Cursor missing/unreadable state never breaks the pet character', () => {
  const cursor = require('../src/main/cursor-model');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cursor-none-'));
  try {
    const info = cursor.read(path.join(dir, 'missing.vscdb'));
    assert.equal(info.ok, false);
    assert.equal(info.character, null);
    assert.equal(cursor.character(path.join(dir, 'missing.vscdb')), 'claude');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Cursor host facts follow the real model and show unknown instead of borrowing', () => {
  const cursor = require('../src/main/cursor-model');
  const claude = { ok: true, auto: false, model: 'claude-opus-4-7', label: 'Claude Opus 4.7', character: 'claude' };
  const auto = { ok: true, auto: true, model: '', label: 'Auto', character: null };
  const broken = { ok: false, auto: true, model: '', label: '', character: null };
  const hosts = [
    { host: 'cursor', label: 'Cursor', character: 'grok', model: 'cursor-auto', provider: 'cursor', state: 'exhausted', percent: 0, note: '共享周额度' },
    { host: 'codex', label: 'Codex', character: 'codex', model: 'gpt-5-codex', provider: 'codex', state: 'ok' },
  ];
  const known = cursor.applyHostFields(hosts, claude);
  assert.equal(known[0].character, 'claude', 'Cursor 会话用 Claude 时显示 Claude');
  assert.equal(known[0].model, 'claude-opus-4-7');
  assert.equal(known[0].state, 'exhausted', '模型切换不改 Cursor 订阅额度');
  assert.equal(known[0].label, 'Cursor');
  assert.deepEqual(known[1], hosts[1], '只覆盖 Cursor 宿主');
  for (const unknown of [auto, broken, null]) {
    const fields = cursor.applyHostFields(hosts, unknown);
    assert.equal(fields[0].character, '', '模型未知时不借用 Grok/Claude 角色');
    assert.equal(fields[0].model, '未知');
    assert.equal(fields[0].state, 'exhausted');
  }
  assert.equal(cursor.displayLabel(claude), 'Claude Opus 4.7');
  assert.equal(cursor.displayLabel(auto), '未知');
  assert.equal(cursor.displayLabel(null), '未知');
  // Cursor 自家模型能确认名字但没有对应立绘：保留模型、角色留空。
  const composer = cursor.hostFields({ ok: true, auto: false, model: 'composer-2.5', label: 'Composer 2.5', character: null });
  assert.equal(composer.known, true);
  assert.equal(composer.model, 'composer-2.5');
  assert.equal(composer.character, '');
  assert.equal(cursor.isPinnedHost('cursor', 'cursor-auto'), true);
  assert.equal(cursor.isPinnedHost('cursor', 'claude-opus-4-7'), false);
  assert.equal(cursor.isPinnedHost('codex', 'cursor-auto'), false);
});

test('character selection reports the tool and model while keeping older reasons', () => {
  const now = Date.now();
  const r = activity.selectCharacter({ appearance: { character: 'auto' }, now, foreground: { character: 'gemini', at: now, label: 'Cursor · Gemini 4 Argon' } });
  assert.equal(r.character, 'gemini');
  assert.equal(r.why, '前台是 Cursor · Gemini 4 Argon');
  assert.equal(activity.selectCharacter({ appearance: { character: 'auto' }, now, foreground: { character: 'codex', at: now } }).why, '前台是 codex');
});

test('Cursor mascot follows the active model and never borrows another host when it is unknown', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const slice = source.slice(source.indexOf('function charOf('), source.indexOf('function characterImages('));
  const portraitGate = require('../src/shared/portrait-gate');
  const info = { value: { ok: true, character: 'gemini', label: 'Gemini 4 Argon' } };
  const agentInfo = { value: null };
  const ctx = vm.createContext({ ...capabilityStubs(true),
    cursorModel: { info: () => info.value },
    agentModel: { info: () => agentInfo.value },
    config: { data: { providers: [] } },
    enabledProviders: () => [],
    allCharacters: () => [
      { id: 'deepseek', keys: ['deepseek'] }, { id: 'codex', keys: ['codex'] },
      { id: 'claude', keys: ['claude'] }, { id: 'gemini', keys: ['gemini'] },
      { id: 'qwen', keys: ['qwen'] },
    ],
    portraitGate,
    lastActivity: { details: {} },
    quotaProjectRoot: () => '', hostModel: { latest: () => null },
    harnessModel: { read: () => null },
    charRailProject: () => '',
    homeDir: () => os.homedir(),
  });
  vm.runInContext(slice, ctx);
  assert.equal(vm.runInContext("mascotOf('cursor')", ctx), 'gemini', 'Cursor 用 Gemini 时应该显示哈基米');
  info.value = { ok: true, character: 'claude', label: 'Claude Opus 4.7' };
  assert.equal(vm.runInContext("mascotOf('cursor')", ctx), 'claude', 'Cursor 用 Claude 时显示 Claude');
  assert.equal(vm.runInContext("mascotOf('codex')", ctx), 'codex', '普通工具仍走原来的角色映射');
  agentInfo.value = { ok: true, character: 'kimi', model: 'kimi-k2.5' };
  assert.equal(vm.runInContext("mascotOf('workbuddy')", ctx), 'kimi', 'WorkBuddy 会话模型能映射就跟随');
  agentInfo.value = { ok: true, character: null, model: 'fast-model' };
  assert.equal(vm.runInContext("mascotOf('workbuddy')", ctx), 'workbuddy', '档位名映射不到时回落 agent 自己的 look');
  agentInfo.value = null;
  info.value = { ok: true, character: null, label: 'Auto' };
  assert.equal(vm.runInContext("mascotOf('cursor')", ctx), null, 'Auto 不回落到 Claude/Grok，角色保持原样');
  ctx.config.data.providers = [{ type: 'cursor', enabled: true, character: 'qwen' }];
  assert.equal(vm.runInContext("mascotOf('cursor')", ctx), null, '模型未知时也不拿配置角色冒充当前模型');
  ctx.config.data.providers = [{ type: 'cursor', enabled: true, character: 'cursor', dbPath: 'D:\\custom\\state.vscdb' }];
  assert.equal(vm.runInContext('cursorDbPath()', ctx), 'D:\\custom\\state.vscdb');
  info.value = { ok: false, character: null, label: '' };
  assert.equal(vm.runInContext("mascotOf('cursor')", ctx), null, '读不到本机模型时不借用宿主默认角色');

  // —— 立绘闸门（T-193）：在用模型 ≥ 3 个走 harness 立绘，≤ 2 个仍按模型立绘 ——
  // 每个场景用新上下文：闸门计数有 30 秒 TTL，同一个上下文里改不动。
  const now = Date.now();
  const gateCtx = (details, readers = {}, { activity = {}, clock = { t: Date.now() } } = {}) => {
    const c = vm.createContext({ ...capabilityStubs(true),
      cursorModel: { info: () => readers.cursor || null },
      agentModel: { info: (id) => readers[id] || null },
      quotaProjectRoot: () => '', hostModel: { latest: () => readers.zcode || null },
      harnessModel: { read: ({ harness }) => readers[harness] || null },
      charRailProject: () => 'D:\\demo',
      homeDir: () => os.homedir(),
      lastActivity: { details },
      portraitGate,
      Date: { now: () => clock.t },
      config: { data: { providers: [], agents: [], activity } },
      enabledProviders: () => [],
      allCharacters: () => [
        { id: 'deepseek', keys: ['deepseek'] }, { id: 'codex', keys: ['codex'] },
        { id: 'claude', keys: ['claude'] }, { id: 'gemini', keys: ['gemini'] },
        { id: 'qwen', keys: ['qwen'] },
      ],
    });
    vm.runInContext(slice, c);
    return c;
  };
  const kimi = (model) => ({ ok: true, model, character: 'kimi', auto: false });
  const claude = { ok: true, model: 'claude-opus-4-7', character: 'claude', auto: false };

  const three = gateCtx({ cursor: now, workbuddy: now, zcode: now },
    { cursor: claude, workbuddy: kimi('kimi-k2.5'), zcode: { modelId: 'glm-4.6', character: 'zcode' } });
  assert.equal(vm.runInContext("mascotOf('workbuddy')", three), 'workbuddy', '3 个在用模型时改用 harness 立绘');
  assert.equal(vm.runInContext("mascotOf('cursor')", three), 'cursor', '3 个在用模型时 Cursor 也不借模型娘');

  const two = gateCtx({ cursor: now, workbuddy: now }, { cursor: claude, workbuddy: kimi('kimi-k2.5') });
  assert.equal(vm.runInContext("mascotOf('workbuddy')", two), 'kimi', '2 个在用模型时仍按模型立绘');
  assert.equal(vm.runInContext("mascotOf('cursor')", two), 'claude', '2 个在用模型时 Cursor 仍跟模型');

  const unreadable = gateCtx({ cursor: now, workbuddy: now, qoder: now },
    { cursor: claude, workbuddy: kimi('kimi-k2.5') });
  assert.equal(vm.runInContext("mascotOf('workbuddy')", unreadable), 'kimi', '读不到模型的工具不计入模型数');

  const same = gateCtx({ cursor: now, workbuddy: now, zcode: now },
    { cursor: kimi('Kimi-K2.5'), workbuddy: kimi('kimi-k2.5'), zcode: { modelId: 'KIMI-K2.5', character: 'kimi' } });
  assert.equal(vm.runInContext("mascotOf('workbuddy')", same), 'kimi', '两个工具用同一个模型只算 1 个');

  const idle = gateCtx({}, { cursor: claude, workbuddy: kimi('kimi-k2.5') });
  assert.equal(vm.runInContext("mascotOf('workbuddy')", idle), 'kimi', '没有在用工具时退化为按模型立绘');
  assert.equal(portraitGate.useHarnessPortrait(null), false, '计数算不出来时退化为按模型立绘');

  // —— T-195：activity.detect 的 DSH Desktop 工具键是 deepseek，必须走 DSH 的模型读取器（harness-model 只认 dsh）——
  const dsh = { model: 'deepseek-v3.2' };
  const bridged = gateCtx({ deepseek: now, claude: now, codex: now },
    { dsh, claude: { model: 'claude-opus-4-7' }, codex: { model: 'gpt-5-codex' }, workbuddy: kimi('kimi-k2.5') });
  assert.deepEqual(Array.from(vm.runInContext('inUseModels()', bridged)),
    ['deepseek-v3.2', 'claude-opus-4-7', 'gpt-5-codex'], 'deepseek 键按 DSH 读取模型，不算成读不到');
  assert.equal(vm.runInContext("mascotOf('workbuddy')", bridged), 'workbuddy', 'deepseek 也在用时共 3 个模型，改用 harness 立绘');

  const dshOnly = gateCtx({ deepseek: now }, { dsh, workbuddy: kimi('kimi-k2.5') });
  assert.deepEqual(Array.from(vm.runInContext('inUseModels()', dshOnly)), ['deepseek-v3.2'], '只映射到 DSH 一个读取器，不凭空多算模型');
  assert.equal(vm.runInContext("mascotOf('workbuddy')", dshOnly), 'kimi', 'deepseek 单工具只算 1 个模型，仍按模型立绘');

  // —— T-195：TTL 内不重算，过期才重算 ——
  const clock = { t: now };
  const ttl = gateCtx({ cursor: now, workbuddy: now },
    { cursor: claude, workbuddy: kimi('kimi-k2.5'), zcode: { modelId: 'glm-4.6', character: 'zcode' } }, { clock });
  assert.equal(vm.runInContext("mascotOf('workbuddy')", ttl), 'kimi', '2 个在用模型时按模型立绘');
  ttl.lastActivity.details = { cursor: now, workbuddy: now, zcode: now };
  assert.equal(vm.runInContext("mascotOf('workbuddy')", ttl), 'kimi', 'TTL 内不重算，新活跃的工具还不算数');
  clock.t = now + 31000;
  assert.equal(vm.runInContext("mascotOf('workbuddy')", ttl), 'workbuddy', 'TTL 过期后重算，3 个模型改用 harness 立绘');

  // —— T-195：超出活跃窗口（config.activity.windowMin，默认 15 分钟）的工具不计入 ——
  const staleReaders = { cursor: claude, workbuddy: kimi('kimi-k2.5'), zcode: { modelId: 'glm-4.6', character: 'zcode' } };
  const stale = gateCtx({ cursor: now, workbuddy: now, zcode: now - 16 * 60000 }, staleReaders);
  assert.equal(vm.runInContext("mascotOf('workbuddy')", stale), 'kimi', '超出活跃窗口的工具不计入模型数');
  const wide = gateCtx({ cursor: now, workbuddy: now, zcode: now - 16 * 60000 }, staleReaders, { activity: { windowMin: 30 } });
  assert.equal(vm.runInContext("mascotOf('workbuddy')", wide), 'workbuddy', 'windowMin 放宽后同一批工具计入 3 个模型');

  // —— T-195：模型为 Auto 的工具不计入 ——
  const autoCursor = gateCtx({ cursor: now, workbuddy: now, zcode: now },
    { cursor: { ok: true, model: 'cursor-auto', character: null, auto: true }, workbuddy: kimi('kimi-k2.5'), zcode: { modelId: 'glm-4.6', character: 'zcode' } });
  assert.equal(vm.runInContext("mascotOf('workbuddy')", autoCursor), 'kimi', 'Cursor 是 Auto 时不计入模型数');
  const autoAgent = gateCtx({ cursor: now, workbuddy: now, zcode: now },
    { cursor: claude, workbuddy: { ok: true, model: 'fast-model', character: null, auto: true }, zcode: { modelId: 'glm-4.6', character: 'zcode' } });
  assert.equal(vm.runInContext("mascotOf('cursor')", autoAgent), 'claude', 'agent 读到 Auto/档位名时不计入模型数');
});

test('T-195 额度排序用模型角色，不跟着立绘闸门走成 harness 角色', () => {
  const main = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const now = Date.now();
  const providers = [
    { id: 'p-model', type: 'custom', character: 'MODEL', enabled: true },
    { id: 'p-harness', type: 'custom', character: 'HARNESS', enabled: true },
  ];
  const ctx = vm.createContext({
    Date: { now: () => now },
    enabledProviders: () => providers,
    mascotOf: () => 'HARNESS',
    modelMascotOf: () => 'MODEL',
    quotaRoutes: {}, focusedQuotaRoute: () => null,
    foreground: {}, currentCharacter: 'nobody',
    lastActivity: { details: { workbuddy: now } },
    harnessKind,
    providerTool: require('../src/main/quota-route').providerTool,
  });
  vm.runInContext(main.slice(main.indexOf('function activeProviderIds('), main.indexOf('// ---------- 台词生成')), ctx);
  assert.deepEqual(Array.from(vm.runInContext('activeProviderIds()', ctx)), ['p-model'],
    '额度排序按模型角色取源；调用点改回 mascotOf 会拿到 harness 角色的源');
});

test('Cursor receipt ignores old commands, message edits and session reorder, and waits for new message bodies', () => {
  const h = require('../src/main/handoff-api');
  const { DatabaseSync } = require('node:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cursor-receipt-'));
  const dbPath = path.join(dir, 'state.vscdb');
  let db;
  try {
    db = new DatabaseSync(dbPath);
    db.exec('create table cursorDiskKV(key text primary key, value text); create table ItemTable(key text, value text); create table composerHeaders(composerId text, recency integer, isArchived integer, isSubagent integer)');
    const put = (key, data) => db.prepare('insert or replace into cursorDiskKV values (?,?)').run(key, JSON.stringify(data));
    const headers = [{ type: 1, bubbleId: 'old' }, { type: 1, bubbleId: 'hydrated-old' }];
    put('composerData:demo', { fullConversationHeadersOnly: headers });
    put('bubbleId:demo:old', { text: '$takeover 演示任务' });
    db.prepare('insert into composerHeaders values (?,1,0,0)').run('demo');
    // 旧会话最初不在最近 20 条；重新排序后也不能认作本次交接。
    for (let i = 0; i < 21; i++) {
      db.prepare('insert into composerHeaders values (?,?,0,0)').run('other' + i, i + 2);
      put('composerData:other' + i, { fullConversationHeadersOnly: [] });
    }
    const check = h.watchSent('cursor', [dbPath], '$takeover 演示任务');
    let tick = Date.now();
    const changed = () => { fs.utimesSync(dbPath, new Date(), new Date(tick += 2000)); return check(); };
    assert.equal(check(), false);
    db.prepare('update composerHeaders set recency=100 where composerId=?').run('demo');
    assert.equal(changed(), false, '旧会话重排不能报接手');
    put('bubbleId:demo:hydrated-old', { text: '$takeover 演示任务' });
    put('bubbleId:demo:old', { text: '$takeover 演示任务 编辑旧消息' });
    assert.equal(changed(), false, '旧正文回填或编辑不能报接手');
    headers.push({ type: 1, bubbleId: 'unrelated' });
    put('composerData:demo', { fullConversationHeadersOnly: headers });
    put('bubbleId:demo:unrelated', { text: '完全无关的新消息' });
    assert.equal(changed(), false, '历史已有同名指令时，无关新消息也不能误报');
    headers.push({ type: 1, bubbleId: 'new' });
    put('composerData:demo', { fullConversationHeadersOnly: headers });
    assert.equal(changed(), false, '新 header 没有正文时等待');
    put('bubbleId:demo:new', { text: '$takeover 演示任务' });
    assert.equal(changed(), true, '同名指令真正再次发送才成功');
    assert.equal(check(), false, '同一条消息只消费一次');
  } finally {
    if (db) db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Cursor handoff reads the composer transcript, names the session and watches for the sent instruction', () => {
  const h = require('../src/main/handoff-api');
  const { DatabaseSync } = require('node:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cursor-handoff-'));
  try {
    const dbPath = path.join(dir, 'state.vscdb');
    const id = 'c1111111-1111-1111-1111-111111111111';
    const data = {
      name: '测试会话', createdAt: Date.now() - 3600e3, lastUpdatedAt: Date.now() - 60e3,
      workspaceIdentifier: { uri: { fsPath: 'D:\\proj\\demo' } },
      fullConversationHeadersOnly: [
        { bubbleId: 'b1', type: 1, grouping: { hasText: true } },
        { bubbleId: 'b2', type: 2, grouping: { hasText: true } },
        { bubbleId: 'b3', type: 1, grouping: { hasText: true } },
        { bubbleId: 'b4', type: 2, grouping: { hasText: false } },
      ],
    };
    let db = new DatabaseSync(dbPath);
    db.exec('create table ItemTable(key text, value text)');
    db.exec('create table cursorDiskKV(key text, value text)');
    db.exec('create table composerHeaders(composerId text, recency integer, isArchived integer, isSubagent integer)');
    db.prepare('insert into ItemTable values (?,?)').run('cursor/glass.selectedAgent', id);
    db.prepare('insert into composerHeaders values (?,?,?,?)').run(id, Date.now() - 60e3, 0, 0);
    db.prepare('insert into cursorDiskKV values (?,?)').run('composerData:' + id, JSON.stringify(data));
    const put = (bid, type, text) => db.prepare('insert into cursorDiskKV values (?,?)').run(`bubbleId:${id}:${bid}`, JSON.stringify({ type, text }));
    put('b1', 1, '帮我做一个演示项目');
    put('b2', 2, '好的，先看一下目录。');
    // Plan 模式会以 user 身份插话，这不是人打的字
    put('b3', 1, 'Implement the plan as specified, it is attached for your reference. Do NOT edit the plan file itself.');
    put('b4', 2, '计划已执行。');
    db.close();

    assert.equal(h.KINDS.cursor, 'cursor');
    const ref = h.newestTranscript('cursor', [dbPath], 'main.js - demo - Cursor');
    assert.match(ref, /^cursor:/);
    const parsed = h.parseTranscript(h.readTranscript(ref), 'cursor');
    assert.deepEqual(parsed.user, ['帮我做一个演示项目']);
    assert.equal(parsed.cwd, 'D:\\proj\\demo');
    assert.ok(parsed.items.some((x) => x.role === 'ai' && /好的/.test(x.t)));
    const label = h.threadLabel('cursor', ref);
    assert.equal(label.name, '测试会话');
    assert.ok(label.fresh);
    const list = h.recentSessions('cursor', [dbPath], 5);
    assert.equal(list[0].project, 'demo');
    assert.equal(list[0].current, true);

    // 同项目的后台会话更新更晚，也不能压过当前选中的聊天。
    db = new DatabaseSync(dbPath);
    db.prepare('insert into composerHeaders values (?,?,0,0)').run('background', Date.now() + 1000);
    db.prepare('insert into cursorDiskKV values (?,?)').run('composerData:background', JSON.stringify({ ...data, name: '后台会话' }));
    db.close();
    assert.equal(h.newestTranscript('cursor', [dbPath], 'main.js - demo - Cursor'), ref);

    const check = h.watchSent('cursor', [dbPath], '$takeover 继续做演示');
    assert.equal(check(), false);
    db = new DatabaseSync(dbPath);
    db.prepare('insert into cursorDiskKV values (?,?)').run(`bubbleId:${id}:b5`, JSON.stringify({ type: 1, text: '$takeover 继续做演示' }));
    data.fullConversationHeadersOnly.push({ bubbleId: 'b5', type: 1, grouping: { hasText: true } });
    db.prepare('update cursorDiskKV set value=? where key=?').run(JSON.stringify(data), 'composerData:' + id);
    db.prepare('update composerHeaders set recency=? where composerId=?').run(Date.now(), id);
    db.close();
    assert.equal(check(), true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Cursor handoff reads agent transcripts when the composer index is empty', () => {
  const h = require('../src/main/handoff-api');
  const { DatabaseSync } = require('node:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cursor-agent-headers-'));
  const dbPath = path.join(dir, 'state.vscdb');
  const id = 'a2222222-2222-2222-2222-222222222222';
  let db;
  try {
    db = new DatabaseSync(dbPath);
    db.exec('create table ItemTable(key text, value text); create table cursorDiskKV(key text, value text); create table composerHeaders(composerId text, recency integer, isArchived integer, isSubagent integer)');
    const put = (key, data) => db.prepare('insert or replace into cursorDiskKV values (?,?)').run(key, JSON.stringify(data));
    put('composerData:' + id, {
      name: '新版会话', createdAt: Date.now() - 1000, lastUpdatedAt: Date.now(),
      workspaceIdentifier: { uri: { fsPath: 'D:\\proj\\ai-pet' } },
      fullConversationHeadersOnly: [],
    });
    put('composerConvHeaders:' + id + ':000001', [
      { bubbleId: 'a1', type: 2 },
      { bubbleId: 'u2', type: 1 },
    ]);
    put('composerConvHeaders:' + id + ':000000', [
      { bubbleId: 'u1', type: 1 },
      { bubbleId: 'plan', type: 1 },
    ]);
    put('bubbleId:' + id + ':u1', { text: '先做来源读取' });
    put('bubbleId:' + id + ':plan', { text: 'Implement the plan as specified, it is attached for your reference.' });
    put('bubbleId:' + id + ':a1', { text: '索引已经补上。' });
    put('bubbleId:' + id + ':u2', { text: '再预填到新对话' });
    db.prepare('insert into ItemTable values (?,?)').run('cursor/glass.selectedAgent', id);
    db.prepare('insert into composerHeaders values (?,?,?,?)').run(id, Date.now(), 0, 0);
    db.close(); db = null;
    const ref = h.newestTranscript('cursor', [dbPath], 'ai-pet - Cursor');
    assert.match(ref, new RegExp('#' + id + '$'));
    const parsed = h.parseTranscript(h.readTranscript(ref), 'cursor');
    assert.deepEqual(parsed.user, ['先做来源读取', '再预填到新对话']);
    assert.equal(parsed.cwd, 'D:\\proj\\ai-pet');
    assert.ok(parsed.items.some((x) => x.role === 'ai' && x.t.includes('索引已经补上')));
    const check = h.watchSent('cursor', [dbPath], '用 takeover 技能');
    assert.equal(check(), false);
    db = new DatabaseSync(dbPath);
    const chunk = JSON.parse(db.prepare('select value from cursorDiskKV where key=?').get('composerConvHeaders:' + id + ':000001').value);
    chunk.push({ bubbleId: 'sent', type: 1 });
    db.prepare('update cursorDiskKV set value=? where key=?').run(JSON.stringify(chunk), 'composerConvHeaders:' + id + ':000001');
    db.prepare('insert into cursorDiskKV values (?,?)').run('bubbleId:' + id + ':sent', JSON.stringify({ text: '用 takeover 技能 演示' }));
    db.close(); db = null;
    fs.utimesSync(dbPath, new Date(), new Date(Date.now() + 2000));
    assert.equal(check(), true);
  } finally {
    if (db) db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('menuWindows enumerates only own-process Electron menu columns; null (no FFI) means "unknown", never an empty list', () => {
  const w = require('../src/main/winsnap');
  assert.equal(typeof w.menuWindows, 'function');
  if (!w.available()) { assert.equal(w.menuWindows(), null, 'koffi 不可用时返回 null（未知），调用方退化为单次弹'); return; }
  // node 进程自己没有 Electron 菜单窗口，但必须拿到数组（可探测）而不是 null
  const r = w.menuWindows();
  assert.ok(Array.isArray(r), '可探测时返回数组');
  assert.ok(r.every((x) => typeof x.left === 'number' && typeof x.top === 'number'), '每列带屏幕矩形');
});

// ---------- Kimi 桌面版（Kimi Work） ----------

const b64url = (o) => Buffer.from(JSON.stringify(o)).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const refreshJwt = (level, iat) => [b64url({ alg: 'HS512', typ: 'JWT' }), b64url({ iss: 'account', aud: ['kimi.com'], typ: 'refresh', iat, exp: iat + 864000, membership: { level }, code_membership: { level } }), 'sig'].join('.');

function kimiFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-kimi-'));
  const dir = path.join(root, 'kimi-desktop', 'kimi-agent');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(root, 'kimi-desktop', 'Local Storage', 'leveldb'), { recursive: true });
  const conv = 'agent:main:main:conversation:ce58b388';
  fs.writeFileSync(path.join(dir, 'conversation-context-usage.json'), JSON.stringify({ [conv]: { contextUsage: 0.14867782592773438, contextTokens: 38975, maxContextTokens: 262144, remainingContextTokens: 223169, model: 'k3d1-agent', updatedAt: '2026-10-25T17:52:53.311Z' } }));
  fs.writeFileSync(path.join(dir, 'conversation-kimi-work-models.json'), JSON.stringify({ [conv]: { modelKey: 'k3d1-agent', thinkingLevel: 'high' } }));
  fs.writeFileSync(path.join(dir, 'kimi-work-models-cache.json'), JSON.stringify({ 'latest:d4v8': { models: [
    { key: 'k3d1-agent', displayName: 'K3.1 Pro', reasoningEffortOptions: [{ effort: 'REASONING_EFFORT_LOW' }, { effort: 'REASONING_EFFORT_HIGH' }, { effort: 'REASONING_EFFORT_MAX' }] },
    { key: 'k2d8-preview', displayName: 'K2.8 Preview', switchableTo: ['k3d1-agent'] },
  ] } }));
  return { root, dir };
}

test('Kimi Work reports context usage, rate-limit wall, current model and membership level from local state', async () => {
  const { root, dir } = kimiFixture();
  try {
    const impl = require('../src/main/providers/kimi');
    const conv2 = 'agent:main:main:conversation:93f442f9';
    fs.writeFileSync(path.join(dir, 'conversation-errors.json'), JSON.stringify({ [conv2]: ['{"t":"reason","reason":3,"paywallTrigger":"work_rate_limit_exceeded"}'] }));
    fs.writeFileSync(path.join(dir, 'conversation-statuses.json'), JSON.stringify({ [conv2]: 'blocked' }));
    fs.writeFileSync(path.join(root, 'kimi-desktop', 'Local Storage', 'leveldb', '000003.log'), 'junk' + refreshJwt(10, 1792949866) + 'trailing');
    const r = await impl.fetchSnapshot({ id: 'kimi', type: 'kimi', name: 'Kimi', agentDir: dir });
    assert.equal(r.ok, true);
    assert.equal(r.source, 'local');
    assert.deepEqual(r.windows, []);
    assert.equal(r.extra.contextUsedPercent, 14.9);
    assert.equal(r.extra.pastLimit, true);
    assert.equal(r.extra.model, 'K3.1 Pro');
    assert.equal(r.extra.thinking, '高');
    assert.deepEqual(r.models, ['K3.1 Pro', 'K2.8 Preview']);
    assert.equal(r.plan, '会员 L10');
    assert.match(r.lines.join(' '), /K3\.1 Pro（推理高）/);
    assert.match(r.lines.join(' '), /曾报告限流/);
    assert.equal(r.fraction, null);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Kimi without a rate-limit hit shows a healthy wall line; never-used install stays ok and honest', async () => {
  const { root, dir } = kimiFixture();
  try {
    const impl = require('../src/main/providers/kimi');
    const r = await impl.fetchSnapshot({ id: 'kimi', type: 'kimi', name: 'Kimi', agentDir: dir });
    assert.equal(r.ok, true);
    assert.equal(r.windows.length, 0);
    assert.equal(r.extra.pastLimit, undefined);
    assert.doesNotMatch(r.lines.join(' '), /额度已用完|最近没撞额度墙/);
    const empty = path.join(root, 'empty-agent');
    fs.mkdirSync(empty);
    const r2 = await impl.fetchSnapshot({ id: 'kimi', type: 'kimi', name: 'Kimi', agentDir: empty });
    assert.equal(r2.ok, true);
    assert.match(r2.lines.join(' '), /还没开过 Kimi Work 会话/);
    const missing = await impl.fetchSnapshot({ id: 'kimi', type: 'kimi', name: 'Kimi', agentDir: path.join(root, 'nope') });
    assert.equal(missing.ok, false);
    assert.match(missing.error, /没找到 Kimi 桌面版数据/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Kimi desktop windows and kimi-agent writes both map to the kimi character', async () => {
  assert.equal(activity.characterForWindow({ title: 'Kimi', processName: 'Kimi.exe' }), 'kimi');
  assert.equal(activity.characterForWindow({ title: 'Kimi 智能助手', processName: 'unknown.exe' }), 'kimi');
  assert.equal(activity.characterForWindow({ title: 'Kimi - Google Chrome', processName: 'chrome.exe' }), 'kimi');
  assert.equal(activity.characterForWindow({ title: 'KimiAPI 文档', processName: 'explorer.exe' }), null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-kimi-act-'));
  try {
    fs.writeFileSync(path.join(dir, 'file-edit-journal.json'), '{"version":1,"turns":[]}');
    const a = activity.detect({ kimiDir: dir, codexDir: '', geminiDir: '', qwenDir: '' }, [], [isolatedQoder(path.join(dir, 'qoder-projects'))]);
    assert.equal(a.details.kimi > 0, true);
    assert.equal(a.active, 'kimi');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Public update/news polling is independent of actual account-quota events.
const news = require('../src/main/news');
const newsNow = Date.parse('2026-10-28T10:00:00Z');
const newsFeed = news.PRESETS.find(f => f.type === 'tibo');
const newsXml = (title, id = '123456', date = new Date(newsNow).toUTCString()) => `<rss><channel><item><guid>${id}</guid><title><![CDATA[${title}]]></title><link>https://x.noodl3.net/thsottiaux/status/${id}#m</link><pubDate>${date}</pubDate></item></channel></rss>`;

test('news parses RSS entities and Atom alternate links without unsafe schemes', () => {
  const a = news.parseFeed(`<feed><entry><id>x</id><title>Codex &amp; Tools</title><link rel='self' href='https://example.com/feed'/><link rel='alternate' href='https://example.com/release?a=1&amp;b=2'/><published>2026-10-28T09:00:00Z</published></entry></feed>`)[0];
  assert.equal(a.title, 'Codex & Tools'); assert.equal(a.link, 'https://example.com/release?a=1&b=2');
  assert.equal(news.parseFeed('<rss><item><title>x</title><link>javascript:alert(1)</link></item></rss>')[0].link, '');
});

test('Tibo announcements preserve original links and never become account reset events', () => {
  const item = news.parseFeed(newsXml('We will reset usage limits tomorrow'))[0];
  const event = news.eventFor(item, newsFeed, newsNow);
  assert.equal(event.kind, 'quota-news'); assert.match(event.title, /待账户确认/);
  assert.match(event.body, /不代表你的额度已重置/);
  assert.equal(event.link, 'https://x.com/thsottiaux/status/123456');
  assert.equal(news.eventFor({ ...item, title: 'Good morning' }, newsFeed, newsNow), null);
  assert.equal(news.eventFor({ ...item, link: 'https://x.com/someone/status/123456' }, newsFeed, newsNow), null);
});

test('Tibo posts are triaged: retweet noise skipped, bumps/resets/outages titled for what they are', () => {
  const mk = (title, id = '123456') => news.parseFeed(newsXml(title, id))[0];
  // 转推/回复（转录源收进来的玩梗与重复内容）不再推送
  assert.equal(news.eventFor(mk('R to @thsottiaux: Graduating from The Reset Company to The Token Company.'), newsFeed, newsNow), null);
  assert.equal(news.eventFor(mk('RT @someone: usage limits talk'), newsFeed, newsNow), null);
  // 加量/送额度：标题直说，附 codex 对照提示
  const bump = news.eventFor(mk('Day 25/ We are doubling all usage limits for all Pro 100/200/500 tiers, effective today.'), newsFeed, newsNow);
  assert.equal(bump.kind, 'quota-news');
  assert.match(bump.title, /加量|赠送/);
  assert.match(bump.body, /doubling all usage limits/);
  assert.equal(bump.accountHint, 'codex');
  // 重置预告
  const reset = news.eventFor(mk('Day 23/ Much requested iCloud plugins. Just kidding, today is a reset.'), newsFeed, newsNow);
  assert.match(reset.title, /预告重置/);
  assert.equal(reset.accountHint, 'codex');
  // 模型动态不冒充额度事件，也不附账号对照
  const model = news.eventFor(mk('Codex 6.2 launched today'), newsFeed, newsNow);
  assert.equal(model.kind, 'model-news');
  assert.equal(model.accountHint, null);
  // 与额度/模型都无关的帖子不推
  assert.equal(news.eventFor(mk('Beautiful weather in SF today'), newsFeed, newsNow), null);
});

test('Tibo quota posts get an honest line about your own account state', () => {
  const providers = [{ id: 'codex', type: 'codex', name: 'Codex / ChatGPT', enabled: true }];
  const snaps = { codex: { ok: true, windows: [{ key: 'primary', label: '5小时', usedPercent: 100, resetsAt: Math.floor(Date.now() / 1000) + 3480 }] } };
  const line = news.accountStatusLine(snaps, providers, 'codex');
  assert.match(line, /你的 Codex \/ ChatGPT/);
  assert.match(line, /已用 100%/);
  assert.match(line, /后重置/);
  assert.match(line, /以你的接口为准/);
  assert.equal(news.accountStatusLine(snaps, [{ id: 'codex', type: 'codex', name: 'Codex', enabled: false }], 'codex'), '', 'disabled source: no line');
  assert.match(news.accountStatusLine({}, providers, 'codex'), /读不到/);
});

test('news suppresses historical/future announcements and release prereleases', () => {
  const item = news.parseFeed(newsXml('Reset tomorrow'))[0];
  assert.equal(news.eventFor({ ...item, date: '2026-09-01T00:00:00Z' }, newsFeed, newsNow), null);
  assert.equal(news.eventFor({ ...item, date: '2026-11-01T00:00:00Z' }, newsFeed, newsNow), null);
  assert.equal(news.eventFor({ ...item, date: '' }, newsFeed, newsNow), null);
  for (const title of ['v0.166.0-alpha.4', 'v1.2.0-rc1', 'v2.0-beta', 'nightly']) assert.equal(news.eventFor({ ...item, title }, news.PRESETS[0], newsNow), null);
  assert.equal(news.eventFor({ ...item, title: 'v1.2.0' }, news.PRESETS[0], newsNow).kind, 'tool-update');
});

test('news establishes a silent baseline, deduplicates and preserves it across request failures', async () => {
  let xml = newsXml('Codex model launched', '100');
  const fetch = async () => ({ ok: true, text: xml });
  const first = await news.checkFeeds([newsFeed], {}, { toolNews: true }, { fetch, now: newsNow });
  assert.equal(first.events.length, 0); assert.equal(first.status[newsFeed.url].ok, true);
  xml = newsXml('Usage reset tomorrow', '200');
  const next = await news.checkFeeds([newsFeed], first.seen, { toolNews: true }, { fetch, now: newsNow });
  assert.equal(next.events.length, 1); assert.equal(next.events[0].kind, 'quota-news');
  const again = await news.checkFeeds([newsFeed], next.seen, { toolNews: true }, { fetch, now: newsNow });
  assert.equal(again.events.length, 0);
  const failed = await news.checkFeeds([newsFeed], next.seen, { toolNews: true }, { fetch: async () => ({ ok: false, status: 503 }), now: newsNow });
  assert.deepEqual(failed.seen, next.seen); assert.equal(failed.status[newsFeed.url].ok, false); assert.match(failed.status[newsFeed.url].error, /503/);
});

test('news preferences are opt-in and separate preset/tool updates from custom RSS', () => {
  const custom = { name: 'Custom', url: 'https://example.com/rss' };
  assert.deepEqual(news.feedsFor({ rssFeeds: [custom] }), []);
  assert.equal(news.feedsFor({ toolNews: true }).length, 5);
  assert.deepEqual(news.feedsFor({ rss: true, rssFeeds: [custom] }), [custom]);
  assert.equal(news.feedsFor({ toolNews: true, rss: true, rssFeeds: [newsFeed] }).length, 5);
});


test('session reader scopes SQLite tails to one session, preserves roles and never writes the source', () => {
  const { DatabaseSync } = require('node:sqlite');
  const { readSession } = require('../src/main/session-reader');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-reader-'));
  try {
    const file = path.join(dir, 'session data.sqlite');
    const db = new DatabaseSync(file);
    db.exec('create table session(id text, directory text, title text); create table message(id text,session_id text,time_created integer,data text); create table part(message_id text,session_id text,time_created integer,data text)');
    db.prepare('insert into session values(?,?,?)').run('s1',dir,'target');
    for(let i=0;i<24;i++) {
      db.prepare('insert into message values(?,?,?,?)').run('m'+i,'s1',i,JSON.stringify({role:i%2?'assistant':'user'}));
      db.prepare('insert into part values(?,?,?,?)').run('m'+i,'s1',i,JSON.stringify({type:'text',text:'text-'+i}));
    }
    db.prepare('insert into message values(?,?,?,?)').run('other','s2',99,JSON.stringify({role:'user'}));
    db.prepare('insert into part values(?,?,?,?)').run('other','s2',99,JSON.stringify({type:'text',text:'unrelated'}));
    db.close();
    const before=fs.readFileSync(file);
    const r=readSession('zcode:'+file+'#s1',{limit:4});
    assert.equal(r.title,'target'); assert.equal(r.project,dir); assert.equal(r.truncated,true);
    assert.deepEqual(r.messages.map(m=>m.text),['text-20','text-21','text-22','text-23']);
    assert.deepEqual(r.messages.map(m=>m.role),['user','assistant','user','assistant']);
    assert.deepEqual(fs.readFileSync(file),before);
    assert.throws(()=>readSession('zcode:'+file+'#missing'),/不存在/);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

test('session reader bounds JSONL input and follows Cursor bubble order', () => {
  const { DatabaseSync } = require('node:sqlite');
  const { readSession } = require('../src/main/session-reader');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aipet-reader2-'));
  try {
    const file=path.join(dir,'log.jsonl');
    fs.writeFileSync(file,'x'.repeat(160000)+'\n'+JSON.stringify({type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:'latest task'}]}})+'\n');
    const r=readSession(file); assert.equal(r.truncated,true); assert.equal(r.messages[0].text,'latest task');
    const dbFile=path.join(dir,'state.vscdb'),db=new DatabaseSync(dbFile);
    db.exec('create table cursorDiskKV(key text,value text)');
    const put=(k,v)=>db.prepare('insert into cursorDiskKV values(?,?)').run(k,JSON.stringify(v));
    put('composerData:c1',{name:'cursor task',workspaceIdentifier:{uri:{fsPath:dir}},fullConversationHeadersOnly:[{bubbleId:'b1',type:1},{bubbleId:'damaged',type:2},{bubbleId:'b2',type:2}]});
    db.prepare('insert into cursorDiskKV values(?,?)').run('bubbleId:c1:damaged','{"text":');
    put('bubbleId:c1:b2',{text:'done'}); put('bubbleId:c1:b1',{text:'do this'}); put('bubbleId:other:b1',{text:'private other session'});
    put('composerData:c2',{name:'agent',workspaceIdentifier:{uri:{fsPath:dir}},fullConversationHeadersOnly:[]});
    put('composerConvHeaders:c2:000001',[{bubbleId:'late',type:2}]);
    put('composerConvHeaders:c2:000000',[{bubbleId:'early',type:1}]);
    put('bubbleId:c2:late',{text:'second'}); put('bubbleId:c2:early',{text:'first'});
    const tailHeaders=[{bubbleId:'ask',type:1}];
    for (let i=0;i<24;i++) tailHeaders.push({bubbleId:'tool'+i,type:2});
    put('composerData:c3',{name:'tail',workspaceIdentifier:{uri:{fsPath:dir}},fullConversationHeadersOnly:tailHeaders});
    put('bubbleId:c3:ask',{text:'keep the request'});
    for (let i=0;i<24;i++) put('bubbleId:c3:tool'+i,{text:i<20?'':'note-'+i});
    db.close();
    const c=readSession('cursor:'+dbFile+'#c1'); assert.equal(c.project,dir); assert.deepEqual(c.messages.map(m=>m.text),['do this','done']);
    const agent=readSession('cursor:'+dbFile+'#c2');
    assert.deepEqual(agent.messages.map(m=>m.role),['user','assistant']);
    assert.deepEqual(agent.messages.map(m=>m.text),['first','second']);
    const tail=readSession('cursor:'+dbFile+'#c3',{limit:4});
    assert.equal(tail.messages[0].text,'keep the request');
    assert.equal(tail.messages.at(-1).text,'note-23');
    assert.equal(tail.truncated,true);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

test('tool registry includes custom tools, configured locations and model capabilities without credentials', () => {
  const {inspect}=require('../src/main/tool-registry');
  const cfg={activity:{zcodeDir:os.tmpdir()},providers:[{id:'x',type:'cursor',name:'shared',enabled:true,apiKey:'fixture-secret'}],agents:[{id:'local-ai',name:'Local AI',dir:os.tmpdir(),modelFile:'model.json'}],launch:{}};
  const result=inspect(cfg,{'local-ai':{kind:'app',target:'fixture.exe'}},{available:()=>true,modelInfo:()=>null});
  const custom=result.tools.find(t=>t.id==='local-ai'); assert.ok(custom.dataFound); assert.ok(custom.modelSupported); assert.ok(custom.installed);
  assert.equal(result.tools.find(t=>t.id==='zcode').dataPath,os.tmpdir());
  assert.ok(!JSON.stringify(result).includes('fixture-secret'));
});

test('custom model state changes do not reuse cached results from a different file', () => {
  const model=require('../src/main/agent-model'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'aipet-model-file-'));
  try {const a=path.join(dir,'a.json'),b=path.join(dir,'b.txt');fs.writeFileSync(a,JSON.stringify({chat:{model:'grok-4.7'}}));fs.writeFileSync(b,'claude-sonnet-4.6');
    assert.equal(model.info('custom',{modelFile:a,modelPath:'chat.model'}).character,'grok');
    assert.equal(model.info('custom',{modelFile:b}).character,'claude');
    assert.equal(model.info('custom',{modelFile:a,modelPath:'missing'}).ok,false);
  } finally {model.resetCache();fs.rmSync(dir,{recursive:true,force:true});}
});

test('pi preset follows its current model from settings.json', () => {
  const activity = require('../src/main/activity');
  assert.equal(activity.characterForTitle('pi --model claude-opus-5-5'), 'pi');
  assert.equal(activity.characterForTitle('pi'), 'pi');
  assert.equal(activity.characterForTitle('pip install something'), null);
  assert.equal(activity.characterForTitle('π - ai-pet'), 'pi');
  assert.equal(activity.characterForTitle('π - 电控培训'), 'pi');
  const model=require('../src/main/agent-model'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'aipet-pi-'));
  try {
    const settings=path.join(dir,'settings.json');
    fs.writeFileSync(settings,JSON.stringify({lastChangelogVersion:'1.5.0',defaultProvider:'ekti',defaultModel:'claude-opus-5-5'}));
    assert.equal(model.info('pi',{modelFile:settings,modelPath:'defaultModel'}).character,'claude');
    fs.writeFileSync(settings,JSON.stringify({defaultProvider:'deepseek',defaultModel:'deepseek-flash'}));
    model.resetCache();
    assert.equal(model.info('pi',{modelFile:settings,modelPath:'defaultModel'}).character,'deepseek');
    const preset=require('../src/main/config').AGENT_PRESETS.find((a)=>a.id==='pi');
    assert.ok(preset && preset.dir && preset.dir.endsWith('sessions') && preset.modelFile && preset.modelPath==='defaultModel' && preset.cli==='pi');
    assert.ok(Array.isArray(preset.modelCatalog) && preset.modelCatalog.every((f)=>f.endsWith('.json')));
  } finally {model.resetCache();fs.rmSync(dir,{recursive:true,force:true});}
});

test('transfer model catalog lists id/name/provider without leaking secrets, and ids sanitize', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const slice = source.slice(source.indexOf('function readCatalogFile'), source.indexOf('function openHandoffPicker'));
  const ctx = vm.createContext({ fs, path, agentModel: { info: () => ({ ok: true, model: 'claude-opus-5-5', label: 'Claude Opus 5.5' }) } });
  vm.runInContext(slice, ctx);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-pi-catalog-'));
  try {
    fs.writeFileSync(path.join(dir, 'models.json'), JSON.stringify({ providers: { ekti: { id: 'ekti', name: 'My Claude', apiKey: 'sk-fixture-secret', models: [{ id: 'claude-opus-5-5', name: 'Claude Opus 5.5' }] } } }));
    fs.writeFileSync(path.join(dir, 'models-store.json'), JSON.stringify({ deepseek: { models: [{ id: 'deepseek-flash', name: 'DeepSeek V4.1 Flash', apiKey: 'sk-fixture-2' }] } }));
    const cat = vm.runInContext(`modelCatalogFor({ id: 'pi', modelCatalog: [${JSON.stringify(path.join(dir, 'models.json'))},${JSON.stringify(path.join(dir, 'models-store.json'))}], modelFile: ${JSON.stringify(path.join(dir, 'models.json'))}, modelPath: 'defaultModel' })`, ctx);
    assert.equal(cat.ok, true);
    assert.deepEqual([...cat.models.map((m) => m.id)].sort(), ['claude-opus-5-5', 'deepseek-flash']);
    assert.equal(cat.current, 'claude-opus-5-5');
    assert.ok(!JSON.stringify(cat).includes('sk-fixture'));
    const re = vm.runInContext('MODEL_ID_RE', ctx);
    assert.ok(re.test('claude-opus-5-5') && re.test('ekti/deepseek-flash:high'));
    assert.ok(!re.test('x && calc') && !re.test('a "b"') && !re.test('-lead'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});


test('DSH pointer reader handles multiple zstd frames without writing or reading other sessions', () => {
  const z=require('node:zlib'); if(!z.zstdCompressSync)return;
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aipet-dsh-tail-'));
  try { const file=path.join(dir,'session.jsonl.zstd');
    const first=JSON.stringify({type:'session',cwd:dir})+'\n'+JSON.stringify({type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'real task'}]}})+'\n';
    const second=JSON.stringify({type:'user/message',data:{source:{kind:'system'},content:[{type:'text',text:'injected reminder'}]}})+'\n'+JSON.stringify({type:'assistant/message',data:{message:{content:[{type:'text',text:'finished'}]}}})+'\n';
    fs.writeFileSync(file,Buffer.concat([z.zstdCompressSync(Buffer.from(first)),z.zstdCompressSync(Buffer.from(second))]));
    const r=require('../src/main/session-reader').readSession(file);assert.equal(r.project,dir);assert.deepEqual(r.messages.map(m=>m.text),['real task','finished']);
    assert.equal(require('../src/main/handoff-api').sessionPointer('dsh',[],'',file).project,dir);
  }finally {fs.rmSync(dir,{recursive:true,force:true});}
});


test('shared subscription without a numerical usage field is reported honestly without the legacy monthly fallback', async () => {
  const {DatabaseSync}=require('node:sqlite');const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aipet-shared-empty-'));
  try {const file=path.join(dir,'state.vscdb'),db=new DatabaseSync(file);db.exec('create table ItemTable(key text,value text)');const token=['fixture',Buffer.from(JSON.stringify({sub:'user|fixture'})).toString('base64url'),'fixture'].join('.');db.prepare('insert into ItemTable values(?,?)').run('cursorAuth/accessToken',token);db.close();
    let legacyCalled=false;
    const impl=mockedModule('src/main/providers/cursor.js',{'../http':{request:async(url,opts)=>{
      if(url.includes('usage-summary')){legacyCalled=true;throw Error('legacy must not be called');}
      if(url.endsWith('GetCurrentPeriodUsage')){assert.equal(JSON.parse(opts.body).includePooledUsage,true);return {ok:true,data:{billingCycleEnd:'1794041660437'}};}
      return {ok:true,data:{isMerged:true,planInfo:{planName:'Premium',includedUsagePeriod:'INCLUDED_USAGE_PERIOD_WEEKLY'}}};
    }}});
    const s=await impl.fetchSnapshot({id:'cursor',type:'cursor',name:'shared',dbPath:file});assert.equal(s.ok,false);assert.equal(s.plan,'Premium');assert.equal(s.extra.shared,true);assert.match(s.error,/暂未返回周用量/);assert.equal(legacyCalled,false);assert.deepEqual(Array.from(s.windows),[]);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});


test('direct handoff infers the real workspace from bounded ZCode tool workdirs instead of its scratch cwd', () => {
  const {DatabaseSync}=require('node:sqlite');const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aipet-workspace-infer-'));
  try {const project=path.join(dir,'project'),scratch=path.join(dir,'scratch');fs.mkdirSync(project);fs.mkdirSync(path.join(project,'.git'));fs.mkdirSync(scratch);
    const file=path.join(dir,'state.sqlite'),db=new DatabaseSync(file);db.exec('create table session(id text,directory text,title text);create table message(id text,session_id text,time_created integer,data text);create table part(message_id text,session_id text,time_created integer,data text)');
    db.prepare('insert into session values(?,?,?)').run('chosen',scratch,'target');db.prepare('insert into message values(?,?,?,?)').run('m','chosen',1,JSON.stringify({role:'assistant'}));
    const put=(session,n,workdir)=>db.prepare('insert into part values(?,?,?,?)').run('m',session,n,JSON.stringify({type:'tool',tool:'exec_command',state:{input:{workdir,cmd:'fixture'},output:'ok',status:'completed'}}));
    put('chosen',1,project);put('chosen',2,project);put('other',99,dir);db.close();
    const h=require('../src/main/handoff-api');const p=h.sessionPointer('zcode',[],'','zcode:'+file+'#chosen');assert.equal(p.project,project);
    const r=require('../src/main/session-reader').readSession('zcode:'+file+'#chosen');assert.equal(r.cwd,scratch);assert.deepEqual(r.workspaceHints.map(h=>h.workdir),[project,project]);assert.ok(!JSON.stringify(r.workspaceHints).includes('fixture'));
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('direct handoff reads Codex orchestration workdirs from the tail without confusing another referenced repo', () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aipet-jsonl-workdir-'));
  try {const project=path.join(dir,'project'),scratch=path.join(dir,'scratch'),other=path.join(dir,'other');for(const p of [project,scratch,other])fs.mkdirSync(p);fs.mkdirSync(path.join(project,'.git'));fs.mkdirSync(path.join(other,'.git'));
    const file=path.join(dir,'source.jsonl');const lines=[{type:'session_meta',payload:{cwd:scratch}},{type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:'continue'}]}},...Array.from({length:2},()=>({type:'response_item',payload:{type:'function_call',arguments:JSON.stringify({code:'await tools.exec_command('+JSON.stringify({workdir:project,cmd:'fixture'})+')'})}})),{type:'response_item',payload:{type:'function_call',arguments:JSON.stringify({file_path:path.join(other,'reference.md')})}}];
    fs.writeFileSync(file,lines.map(d=>JSON.stringify(d)).join('\n'));
    assert.equal(require('../src/main/handoff-api').sessionPointer('codex',[],'',file).project,project);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});


test('direct transfer auto-detected and session-remembered workspaces never open a folder picker', async () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aipet-no-folder-picker-'));
  try {const project=path.join(dir,'project');fs.mkdirSync(project);const calls=[],promptMeta=[];let pickers=0;const pointer={ref:'source-1',project};
    const ctx=vm.createContext({path,fs,process,__dirname:path.join(__dirname,'../src/main'),...capabilityStubs(true),handoffJob:null,handoffSerial:0,petWin:{},
      MODEL_ID_RE:/^[\w][\w.\/:@+-]{0,120}$/,
      handoffSourceKey:s=>s.character,pushHandoff:()=>{},updateTrayMenu:()=>{},escToCancel:()=>{},launchTargets:()=>[],transcriptDirs:()=>[],
      handoffApi:{KINDS:{codex:'codex'},sessionPointer:()=>({...pointer})},handoffReturn:{find:()=>null},
      state:{data:{},saveSoon:()=>{}},launcher:{supportsWorkspace:()=>true},app:{isPackaged:false},
      dialog:{showOpenDialog:async()=>{pickers++;return {canceled:true};}},
      handoff:{takeoverPrompt:(_f,m)=>{promptMeta.push(m);return m.from;}},clipboard:{writeText:()=>{}},
      jobStep:(job,i,status,note)=>{if(i!==null&&status)job.steps[i].s=status;},
      launchFor:async(_id,_spec,opts)=>{calls.push(opts);return {ok:false,message:'fixture stops before real launch'};},
      finishJob:()=>{ctx.handoffJob=null;},log:()=>{},
    });
    const src=fs.readFileSync(path.join(__dirname,'../src/main/main.js'),'utf8');
    vm.runInContext(src.slice(src.indexOf('async function runHandoff('),src.indexOf('function launchCurrent()')),ctx);
    const run=()=>vm.runInContext("runHandoff('target',{kind:'app',label:'Target'},{character:'codex',title:'Source'},null,{direct:true})",ctx);
    await run();assert.equal(pickers,0);assert.equal(calls[0].cwd,project);
    pointer.project='';await run();assert.equal(pickers,0);assert.equal(calls[1].cwd,project,'same source reuses its confirmed workspace');
    pointer.ref='source-2';await run();assert.equal(pickers,0,'unknown workspace is delegated without a folder picker');assert.equal(calls.length,3);assert.equal(calls[2].cwd,null,'do not reuse another session or the target tool default project');assert.equal(promptMeta[2].locateWorkspace,true);assert.equal(promptMeta[0].locateWorkspace,false);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});


test('window enumeration and session scans time out into a documented fallback', async () => {
  const { createWindowScan } = require('../src/main/window-scan');
  const { createSessionScan } = require('../src/main/session-scan');
  const stuck = () => {
    const worker = new EventEmitter();
    let killed = 0, posted = 0;
    worker.postMessage = () => { posted++; };
    worker.kill = () => { killed++; };
    return { worker, count: () => ({ killed, posted }) };
  };

  const windowWorker = stuck();
  const windows = createWindowScan({ fork: () => windowWorker.worker, timeoutMs: 30 });
  const t0 = Date.now();
  assert.deepEqual(await windows.titledWindows(), []);
  assert.equal(await windows.findWindow('.', 'Cursor.exe'), null);
  assert.ok(Date.now() - t0 < 500, `窗口枚举超时没有及时降级：${Date.now() - t0}ms`);
  assert.deepEqual(windowWorker.count(), { killed: 2, posted: 2 });

  const sessionWorker = stuck();
  const sessions = createSessionScan({ fork: () => sessionWorker.worker, timeoutMs: 30 });
  const pointer = await sessions.pointer({ kind: 'cursor', dirs: [], title: 'Cursor' });
  assert.equal(pointer.timedOut, true); assert.equal(pointer.failed, true);
  const recent = await sessions.recent({ kind: 'cursor', dirs: [], title: 'Cursor' });
  assert.equal(recent.timedOut, true); assert.equal(recent.failed, true);
  assert.equal(sessionWorker.count().killed, 2);

  // 正常响应不能被超时逻辑误杀
  const okWorker = new EventEmitter();
  okWorker.kill = () => { throw Error('healthy worker must stay alive'); };
  okWorker.postMessage = (message) => queueMicrotask(() => okWorker.emit('message', { id: message.id, ok: true, value: [{ hwnd: '11', title: 'ZCode' }] }));
  const healthy = createWindowScan({ fork: () => okWorker, timeoutMs: 500 });
  assert.deepEqual(await healthy.titledWindows(), [{ hwnd: '11', title: 'ZCode' }]);
});

test('transfer model catalog only lists models from providers configured on this machine', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const slice = source.slice(source.indexOf('function readCatalogFile'), source.indexOf('function openHandoffPicker'));
  const ctx = vm.createContext({ fs, path, agentModel: { info: () => ({ ok: true, model: 'current-model', label: 'Current Model' }) } });
  vm.runInContext(slice, ctx);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-pi-configured-'));
  try {
    fs.writeFileSync(path.join(dir, 'models.json'), JSON.stringify({ providers: {
      provA: { id: 'provA', name: 'Provider A', apiKey: 'sk-fixture-a', models: [{ id: 'a-one', name: 'A One' }, { id: 'a-two' }] },
      provB: { id: 'provB', name: 'Provider B', apiKey: '', models: [{ id: 'b-only', name: 'B Only' }] },
    } }));
    fs.writeFileSync(path.join(dir, 'models-store.json'), JSON.stringify({
      provA: { models: [{ id: 'a-cached', name: 'A Cached' }], checkedAt: 'fixture', etag: 'fixture' },
      provC: { models: [{ id: 'c-one' }, { id: 'c-two' }], checkedAt: 'fixture' },
    }));
    const cat = vm.runInContext(`modelCatalogFor({ id: 'pi', modelCatalog: [${JSON.stringify(path.join(dir, 'models.json'))},${JSON.stringify(path.join(dir, 'models-store.json'))}], modelFile: ${JSON.stringify(path.join(dir, 'models.json'))}, modelPath: 'defaultModel' })`, ctx);
    assert.equal(cat.ok, true);
    assert.deepEqual([...cat.models.map((m) => m.id)].sort(), ['a-cached', 'a-one', 'a-two', 'current-model']);
    assert.equal(cat.models[0].id, 'current-model', 'current model stays first even when absent from the catalog');
    assert.ok(!cat.models.some((m) => ['b-only', 'c-one', 'c-two'].includes(m.id)), 'unconfigured providers stay out');
    assert.ok(!JSON.stringify(cat).includes('sk-fixture-a'));
    for (const m of cat.models) assert.deepEqual(Object.keys(m).sort(), ['id', 'name', 'provider']);
    assert.equal(cat.models.find((m) => m.id === 'a-one').provider, 'Provider A');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('transfer model catalog falls back to cached models when no provider is configured', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const slice = source.slice(source.indexOf('function readCatalogFile'), source.indexOf('function openHandoffPicker'));
  const ctx = vm.createContext({ fs, path, agentModel: { info: () => ({ ok: true, model: 'c-one', label: 'C One' }) } });
  vm.runInContext(slice, ctx);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-pi-cache-only-'));
  try {
    fs.writeFileSync(path.join(dir, 'models-store.json'), JSON.stringify({
      provC: { models: [{ id: 'c-one', name: 'C One' }, { id: 'c-two' }], checkedAt: 'fixture' },
      provD: { models: [{ id: 'd-one', name: 'D One' }], checkedAt: 'fixture' },
    }));
    const cat = vm.runInContext(`modelCatalogFor({ id: 'pi', modelCatalog: [${JSON.stringify(path.join(dir, 'models-store.json'))}], modelFile: ${JSON.stringify(path.join(dir, 'models-store.json'))}, modelPath: 'defaultModel' })`, ctx);
    assert.equal(cat.ok, true);
    assert.deepEqual([...cat.models.map((m) => m.id)].sort(), ['c-one', 'c-two', 'd-one']);
    assert.equal(cat.current, 'c-one');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('handoff start times out instead of hanging when the target launch never settles', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const sent = [];
  const ctx = vm.createContext({
    ...capabilityStubs(true), path, setTimeout, clearTimeout, Date, console, AbortController,
    config: { data: { providers: [{type:'cursor', dbPath:'fixture.db'}] } },
    state: { data: {}, saveSoon: () => {} }, handoffJob: null, lastHandoffJob: null, handoffSerial: 0,
    MODEL_ID_RE: /^[\w][\w.\/:@+-]{0,120}$/, updateTrayMenu: () => {}, escToCancel: () => {},
    handoffEstimate: require('../src/main/handoff-estimate'), handoffReturn: { find: () => null },
    launcher: { supportsWorkspace: () => true, isRunning: async () => null },
    launchFor: () => new Promise(() => {}),
    sendPet: (_ch, payload) => sent.push(payload), clipboard: { writeText: () => {} },
    handoff: { latest: () => ({ file: 'D:\\fixture\\HANDOFF.md', at: 1 }), workspaceOf: () => 'D:\\fixture', takeoverPrompt: () => 'fixture prompt', goalOf: () => '' },
    winsnap: { titledWindows: () => [], findWindow: () => null, foregroundWindow: () => null, bringToFront: () => true, pasteKeys: () => true },
    handoffApi: { KINDS: {} }, charOf: (k) => k, log: () => {},
  });
  vm.runInContext(source.slice(source.indexOf("let lastSaid = '';"), source.indexOf('function launchCurrent()')), ctx);
  await vm.runInContext("runHandoff('fixture',{kind:'app',label:'Fixture'},null,null,{launchTimeoutMs:30})", ctx);
  const view = sent.at(-1);
  assert.equal(view.failed, true, '启动超时必须进入失败气泡');
  assert.match(view.detail, /超过 0 秒|超过 1 秒/);
  assert.match(view.detail, /指令在剪贴板/);
});

test('handoff target wait reports a missing window bubble instead of holding the job', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const sent = [];
  const ctx = vm.createContext({
    ...capabilityStubs(true), path, setTimeout, clearTimeout, Date, console, AbortController,
    config: { data: { providers: [{type:'cursor', dbPath:'fixture.db'}] } },
    state: { data: {}, saveSoon: () => {} }, handoffJob: null, lastHandoffJob: null, handoffSerial: 0,
    MODEL_ID_RE: /^[\w][\w.\/:@+-]{0,120}$/, updateTrayMenu: () => {}, escToCancel: () => {},
    handoffEstimate: require('../src/main/handoff-estimate'), handoffReturn: { find: () => null },
    launcher: { supportsWorkspace: () => true, isRunning: async () => null },
    launchFor: async () => ({ ok: true }),
    sendPet: (_ch, payload) => sent.push(payload), clipboard: { writeText: () => {} },
    handoff: { latest: () => ({ file: 'D:\\fixture\\HANDOFF.md', at: 1 }), workspaceOf: () => 'D:\\fixture', takeoverPrompt: () => 'fixture prompt', goalOf: () => '' },
    winsnap: { titledWindows: () => [], findWindow: () => null, foregroundWindow: () => null, bringToFront: () => true, pasteKeys: () => true },
    handoffApi: { KINDS: {} }, charOf: (k) => k, log: () => {},
    activity: { routeForWindow: () => null }, agents: () => [], ownHwnd: () => 'own',
  });
  vm.runInContext(source.slice(source.indexOf("let lastSaid = '';"), source.indexOf('function launchCurrent()')), ctx);
  await vm.runInContext("runHandoff('fixture',{kind:'cli',label:'Fixture CLI',command:'fixture'},null,null,{targetWaitMs:120,launchTimeoutMs:200})", ctx);
  const view = sent.at(-1);
  assert.equal(view.failed, true, '没等到目标窗口必须进入失败气泡');
  assert.match(view.detail, /没等到目标窗口/);
  assert.match(view.detail, /指令在剪贴板/);
});

test('direct handoff surfaces a source-session timeout as a failure bubble', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const sent = [];
  const ctx = vm.createContext({
    ...capabilityStubs(true), path, setTimeout, clearTimeout, Date, console, AbortController,
    config: { data: { providers: [{type:'cursor', dbPath:'fixture.db'}] } },
    state: { data: {}, saveSoon: () => {} }, handoffJob: null, lastHandoffJob: null, handoffSerial: 0,
    MODEL_ID_RE: /^[\w][\w.\/:@+-]{0,120}$/, updateTrayMenu: () => {}, escToCancel: () => {},
    handoffEstimate: require('../src/main/handoff-estimate'), handoffReturn: { find: () => null },
    handoffSourceKey: (src) => src.character, transcriptDirs: () => [], cursorDbPath: () => 'D:\\fixture\\state.vscdb',
    sessionScan: { pointer: async () => ({ timedOut: true, failed: true }) },
    launcher: { supportsWorkspace: () => true, isRunning: async () => null },
    launchFor: async () => ({ ok: true }),
    sendPet: (_ch, payload) => sent.push(payload), clipboard: { writeText: () => {} },
    handoff: { latest: () => ({ file: 'D:\\fixture\\HANDOFF.md', at: 1 }), workspaceOf: () => 'D:\\fixture', takeoverPrompt: () => 'fixture prompt', goalOf: () => '' },
    winsnap: { titledWindows: () => [], findWindow: () => null, foregroundWindow: () => null, bringToFront: () => true, pasteKeys: () => true },
    handoffApi: { KINDS: { cursor: 'cursor' } }, charOf: (k) => k, log: () => {},
  });
  vm.runInContext(source.slice(source.indexOf("let lastSaid = '';"), source.indexOf('function launchCurrent()')), ctx);
  await vm.runInContext("runHandoff('fixture',{kind:'app',label:'Fixture'},{character:'cursor',title:'Cursor'},null,{direct:true,sourceTimeoutMs:30})", ctx);
  const view = sent.at(-1);
  assert.equal(view.failed, true);
  assert.match(view.detail, /读取来源会话超过/);
});

test('launcher treats a failed/timed-out window lookup as not running and starts the target', async () => {
  let spawned = 0, synced = 0;
  const impl = mockedModule('src/main/launcher.js', {
    fs: { existsSync: () => true },
    electron: { shell: {} },
    './winsnap': { findWindow: () => { synced++; return { hwnd: 'must-not-use' }; }, activateWindow: async () => false },
    child_process: {
      spawn: () => {
        spawned++;
        const child = new EventEmitter();
        child.unref = () => {};
        process.nextTick(() => child.emit('spawn'));
        return child;
      },
    },
  });
  impl.setWindowLookup(async () => null);
  const result = await impl.launch('fixture', { fixture: { kind: 'app', target: 'fixture.exe', label: 'Fixture', process: 'fixture.exe' } });
  assert.equal(result.ok, true);
  assert.equal(spawned, 1);
  assert.equal(synced, 0, '注入异步查询后不得再走同步枚举');
});

test('fullscreen display preference is monitor-scoped and ignores desktop and own windows', () => {
  const {shouldHideForFullscreen}=require('../src/main/visibility');const monitor={left:0,top:0,right:1920,bottom:1080},foreground={hwnd:'external',cls:'VideoWindow'};
  assert.equal(shouldHideForFullscreen({showOverFullscreen:false,foreground,rect:monitor,monitor}),true);
  assert.equal(shouldHideForFullscreen({showOverFullscreen:true,foreground,rect:monitor,monitor}),false);
  assert.equal(shouldHideForFullscreen({showOverFullscreen:false,foreground:{...foreground,cls:'Progman'},rect:monitor,monitor}),false);
  assert.equal(shouldHideForFullscreen({showOverFullscreen:false,foreground,rect:monitor,monitor,ownWindows:['external']}),false);
  assert.equal(shouldHideForFullscreen({showOverFullscreen:false,foreground,rect:{left:1920,top:0,right:3840,bottom:1080},monitor}),false);
  assert.equal(shouldHideForFullscreen({showOverFullscreen:false,foreground,rect:{...monitor,bottom:1040},monitor}),false);
});

test('leaving fullscreen restores only temporary hides, never a manually hidden pet', () => {
  const {petVisible}=require('../src/main/visibility');
  assert.equal(petVisible({manualHidden:false,fullscreenHidden:true}),false);
  assert.equal(petVisible({manualHidden:false,fullscreenHidden:false}),true);
  assert.equal(petVisible({manualHidden:true,fullscreenHidden:true}),false);
  assert.equal(petVisible({manualHidden:true,fullscreenHidden:false}),false);
});


test('compact transfer menu stays beside the pet and within each monitor work area', () => {
  const {beside}=require('../src/shared/transfer-flow');
  const area={x:0,y:0,width:1920,height:1040},pet={x:1720,y:860,width:150,height:180};
  const p=beside(pet,area,300,380);assert.equal(p.x,1412);assert.equal(p.y,652);assert.equal(p.x+300+8,pet.x);
  const left=beside({x:10,y:20,width:150,height:180},area,300,280);assert.equal(left.x,168);assert.equal(left.y,20);
  const neg=beside({x:-1250,y:850,width:150,height:180},{x:-1280,y:0,width:1280,height:1024},300,400);
  assert.ok(neg.x>=-1272&&neg.x+300<=-8);assert.ok(neg.y>=8&&neg.y+400<=1016);
  const src=fs.readFileSync(path.join(__dirname,'../src/main/main.js'),'utf8');assert.match(src,/width:300,height:380,frame:false,transparent:true,resizable:false,skipTaskbar:true/);
});


test('Codex giant metadata rows and custom tool events still resolve workspace from the exact thread index', () => {
  const {DatabaseSync}=require('node:sqlite'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'aipet-codex-current-format-'));
  try {const project=path.join(dir,'project with spaces');fs.mkdirSync(project);fs.mkdirSync(path.join(project,'.git'));const sessions=path.join(dir,'sessions','2026');fs.mkdirSync(sessions,{recursive:true});const file=path.join(sessions,'rollout.jsonl');
    fs.writeFileSync(file,[{type:'session_meta',payload:{large:'x'.repeat(180000),cwd:project}},{type:'response_item',payload:{type:'custom_tool_call',name:'functions.exec',input:'text(await tools.exec_command('+JSON.stringify({workdir:project,cmd:'fixture'})+'))'}},{type:'response_item',payload:{type:'custom_tool_call_output',output:'fixture result'}}].map(x=>JSON.stringify(x)).join('\n'));
    const db=new DatabaseSync(path.join(dir,'state_5.sqlite'));db.exec('create table threads(rollout_path text,cwd text,title text)');db.prepare('insert into threads values(?,?,?)').run(file,project,'current task');db.prepare('insert into threads values(?,?,?)').run('other-ref',os.tmpdir(),'other');db.close();
    const r=require('../src/main/session-reader').readSession(file);assert.equal(r.project,project);assert.equal(r.title,'current task');assert.ok(r.messages.some(m=>m.text.includes('fixture result')));assert.ok(r.workspaceHints.some(h=>h.workdir===project));assert.equal(require('../src/main/handoff-api').sessionPointer('codex',[],'',file).project,project);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('single explicit non-Git working directory and shell cd evidence resolve without asking for a folder', () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aipet-single-workdir-'));
  try {const project=path.join(dir,'plain project');fs.mkdirSync(project);const file=path.join(dir,'log.jsonl');fs.writeFileSync(file,JSON.stringify({type:'response_item',payload:{type:'custom_tool_call',name:'shell',input:'Set-Location -LiteralPath '+JSON.stringify(project)+'; echo fixture'}}));
    const p=require('../src/main/handoff-api').sessionPointer('codex',[],'',file);assert.equal(p.project,project);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('unresolved direct handoff explicitly asks the receiving AI to locate the workspace', () => {
  const h=require('../src/main/handoff');const text=h.takeoverPrompt(null,{from:'fixture-source',tool:'not-installed',locateWorkspace:true});assert.match(text,/自动定位项目/);assert.match(text,/未定位前不改文件/);
  const reader=require('../src/main/session-reader');assert.equal(reader.referenceKey('cursor:C:/tools/state.vscdb#AbC'),reader.referenceKey('cursor:C:\\tools\\state.vscdb#AbC'));
});

test('deferred workspace ignores a configured project for Windows and WSL terminals', async () => {
  const spawned=[];const impl=mockedModule('src/main/launcher.js',{
    electron:{shell:{}},'./winsnap':{},'./activity':{detectClaudeDirs:()=>[]},
    child_process:{spawn:(cmd,args)=>{spawned.push({cmd,args});const child=new EventEmitter();child.unref=()=>{};process.nextTick(()=>child.emit('spawn'));return child;}}
  });
  for(const kind of ['cli','wsl-cli']) {const result=await impl.launch('fixture',{'fixture':{kind,label:'Fixture',command:'fixture-command',cwd:'missing-fixture-project',distro:'Fixture'}},{cwd:null});assert.equal(result.ok,true);}
  assert.equal(spawned.length,2);assert.ok(!JSON.stringify(spawned).includes('missing-fixture-project'));
});


test('menu opens on the invocation side when space permits and points tool rows near the cursor', () => {
  const {beside}=require('../src/shared/transfer-flow');const area={x:0,y:0,width:1920,height:1040},pet={x:500,y:300,width:150,height:180};
  const left=beside(pet,area,300,330,8,{x:450,y:330});assert.equal(left.x,192);assert.equal(left.y,220);
  const right=beside(pet,area,300,330,8,{x:680,y:330});assert.equal(right.x,658);assert.equal(right.y,220);
  const constrained=beside({x:20,y:300,width:150,height:180},area,300,330,8,{x:10,y:330});assert.equal(constrained.x,178);
});


test('all tray app windows stay off the taskbar on creation, show and restore', () => {
  const {keepOffTaskbar}=require('../src/main/window-policy');const win=new EventEmitter(),values=[];let destroyed=false;
  win.isDestroyed=()=>destroyed;win.setSkipTaskbar=value=>values.push(value);keepOffTaskbar(win);win.emit('show');win.emit('restore');assert.deepEqual(values,[true,true,true]);destroyed=true;win.emit('show');assert.equal(values.length,3);
  const main=fs.readFileSync(path.join(__dirname,'../src/main/main.js'),'utf8');assert.match(main,/keepOffTaskbar/);assert.match(main,/Spectretta · 设置/);assert.match(main,/minHeight: 520, skipTaskbar: false/);
});


test('native taskbar policy preserves other styles and never changes another process window', {skip:process.platform!=='win32'}, () => {
  let ex=0x80000|0x40000|0x20|0x8,writes=0,frames=0,foreign=false;
  const api={};api.load=()=>({func:signature=>{
    if(signature.includes('IsWindow('))return ()=>true;
    if(signature.includes('GetWindowThreadProcessId'))return (_h,pid)=>{pid[0]=process.pid+(foreign?1:0);};
    if(signature.includes('GetWindowLongPtrW'))return ()=>ex;
    if(signature.includes('SetWindowLongPtrW'))return (_h,_index,value)=>{ex=value;writes++;};
    if(signature.includes('SetWindowPos'))return (...args)=>{assert.equal(args.at(-1),0x237);frames++;};
    throw Error(signature);
  }});api.as=value=>value;
  const impl=mockedModule('src/main/window-policy.js',{koffi:api}),win=new EventEmitter();win.isDestroyed=()=>false;win.setSkipTaskbar=()=>{};win.getNativeWindowHandle=()=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(123n);return b;};
  impl.keepOffTaskbar(win);assert.equal(ex,0x80000|0x20|0x8|0x80);assert.equal(writes,1);assert.equal(frames,1);win.emit('show');assert.equal(writes,1);foreign=true;ex=0x40000;win.emit('restore');assert.equal(writes,1);assert.equal(ex,0x40000);
});

test('opening an existing desktop app waits for focus and reports activation rejection without spawning again', async () => {
  let complete, spawned=0;
  const impl=mockedModule('src/main/launcher.js',{
    electron:{shell:{}}, './winsnap':{findWindow:()=>({hwnd:'123'}),activateWindow:()=>new Promise(resolve=>{complete=resolve;})},
    child_process:{spawn:()=>{spawned++;throw Error('must not reopen app');}},
  });
  const config={fixture:{kind:'app',target:'fixture.exe',label:'Fixture',process:'fixture.exe'}};
  const pending=impl.launch('fixture',config);let done=false;pending.then(()=>done=true);
  await Promise.resolve();assert.equal(done,false);
  complete(false);const failure=await pending;
  assert.equal(failure.ok,false);assert.equal(failure.route,'activate-existing');assert.match(failure.message,/未能激活/);assert.equal(spawned,0);
  const success=impl.launch('fixture',config);complete(true);assert.equal((await success).ok,true);
});

test('desktop activation restores asynchronously, retries delayed restore, and never injects keyboard input', async () => {
  const source=fs.readFileSync(path.join(__dirname,'../src/main/winsnap.js'),'utf8');
  let iconic=true,foreground='other',valid=true,allow=true;const calls=[];
  const a={IsWindow:()=>valid,IsIconic:()=>iconic,IsWindowVisible:()=>true,
    ShowWindowAsync:(_h,cmd)=>calls.push(['restore',cmd]),
    SetForegroundWindow:h=>{calls.push(['foreground',h]);if(!iconic&&allow)foreground=h;},GetForegroundWindow:()=>foreground};
  const ctx=vm.createContext({init:()=>a,koffi:{as:String,address:String},BigInt,String,
    setTimeout:fn=>{iconic=false;queueMicrotask(fn);}});
  vm.runInContext(source.slice(source.indexOf('async function activateWindow('),source.indexOf('// 切到窗口并确认')),ctx);
  assert.equal(await ctx.activateWindow('123'),true);assert.equal(calls[0][1],9);assert.equal(calls.filter(x=>x[0]==='foreground').length,2);
  valid=false;calls.length=0;assert.equal(await ctx.activateWindow('123'),false);assert.equal(calls.length,0);
  valid=true;allow=false;foreground='other';assert.equal(await ctx.activateWindow('123'),false);assert.equal(calls.length,4);
});

test('existing Codex windows use app lifecycle activation rather than manipulating a native HWND', async () => {
  let scans=0,failed=false;const calls=[];
  const impl=mockedModule('src/main/launcher.js',{
    fs:{existsSync:()=>true},electron:{shell:{}},
    './winsnap':{findWindow:()=>{scans++;return {hwnd:'stale-renderer-window'};},activateWindow:()=>{throw Error('must use app lifecycle');},bringToFront:()=>{throw Error('must not send Alt');}},
    child_process:{spawn:(command,args)=>{calls.push({command,args});const child=new EventEmitter();child.unref=()=>{};process.nextTick(()=>child.emit(failed?'error':'spawn',failed?new Error('activation failed'):undefined));return child;}},
  });
  const result=await impl.launch('codex',{});
  assert.equal(result.ok,true);assert.equal(result.route,'windows-app-activation');assert.equal(result.already,undefined);
  assert.equal(scans,0);assert.equal(calls[0].command,'explorer.exe');assert.deepEqual(Array.from(calls[0].args),['shell:AppsFolder\\OpenAI.Codex_2p2nqsd0c76g0!App']);
  failed=true;const failure=await impl.launch('codex',{});assert.equal(failure.ok,false);assert.match(failure.message,/activation failed/);
});

test('ZCode desktop launch delegates existing-window focus to its single-instance entry', async () => {
  const calls = [];
  let scans = 0, fail = false;
  const target = path.resolve('Program Files', 'ZCode', 'ZCode.exe');
  const impl = mockedModule('src/main/launcher.js', {
    fs: { existsSync: () => true },
    electron: { shell: {} },
    './winsnap': {
      findWindow: () => { scans++; return { hwnd: 'existing-zcode' }; },
      activateWindow: () => { throw Error('must use ZCode application lifecycle'); },
    },
    child_process: {
      spawn: (command, args, opts) => {
        calls.push({ command, args, opts });
        const child = new EventEmitter();
        child.unref = () => {};
        process.nextTick(() => child.emit(fail ? 'error' : 'spawn', fail ? new Error('activation failed') : undefined));
        return child;
      },
    },
  });
  const config = { zcode: { kind: 'app', label: 'ZCode', target, args: ['--fixture'] } };
  const result = await impl.launch('zcode', config);
  assert.equal(result.ok, true);
  assert.equal(result.route, 'app-activation');
  assert.equal(result.already, undefined);
  assert.equal(scans, 0);
  assert.equal(calls[0].command, target);
  assert.deepEqual(Array.from(calls[0].args), ['--fixture']);
  assert.equal(calls[0].opts.cwd, path.dirname(target));
  fail = true;
  const failure = await impl.launch('zcode', config);
  assert.equal(failure.ok, false);
  assert.match(failure.message, /activation failed/);
});

test('transfer menu reserves room for its tallest page so later pages are not clipped', () => {
  const { beside, fit, targets } = require('../src/shared/transfer-flow');
  const area = { x: 0, y: 0, width: 1920, height: 1032 }, pet = { x: 1700, y: 850, width: 150, height: 180 };
  const anchor = beside(pet, area, 300, 440);
  const short = fit(anchor, area, 300, 300), long = fit(anchor, area, 300, 440);
  assert.equal(short.y, long.y, '先短后长时左上角不动');
  assert.equal(short.height, 300); assert.equal(long.height, 440);
  assert.ok(long.y + long.height <= area.height - 8, '整页留在工作区内');
  // 旧行为按首次高度算锚点：桌宠在下半屏时，后面更长的页面只能被压扁
  assert.ok(fit(beside(pet, area, 300, 300), area, 300, 440).height < 440);
  assert.deepEqual(targets([{ id: 'codex' }, { id: 'zcode' }, { id: 'claude' }], 'zcode').map((t) => t.id), ['codex', 'claude']);
  assert.equal(targets([{ id: 'zcode' }], 'zcode').length, 0);
  assert.deepEqual(targets(null, 'zcode'), []);
});

test('transfer menu stays open right after showing, hides the source tool, and names the handoff file it will use', () => {
  const main = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  assert.match(main, /flow\.fit\(dialog\.anchor,area,width,requested\)/);
  assert.match(main, /beside\(pet,area,width,limit,8,dialog\.openPoint\)/);
  assert.match(main, /Date\.now\(\)-\(transferDialog\?\.shownAt\|\|0\)<600/);
  assert.match(main, /filter\(x=>x\.t\.id!==sourceKey\)/);
  assert.match(main, /目标工具就是来源工具/);
  assert.match(main, /file:fromLatest\?fromLatest\.file/);
  const ui = fs.readFileSync(path.join(__dirname, '../src/renderer/transfer.js'), 'utf8');
  assert.match(ui, /'#intro'\)\.hidden=!intro/);
  assert.match(ui, /data\.fileDir/);
  assert.match(ui, /t\.workspace\?'带目录':'仅指令'/);
  assert.match(fs.readFileSync(path.join(__dirname, '../src/renderer/transfer.html'), 'utf8'), /id="session-search"/);
});

test('DSH pointer reads the workspace from the session header and survives a tool-heavy tail', () => {
  const z = require('node:zlib'); if (!z.zstdCompressSync) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-dsh-head-'));
  try {
    const proj = path.join(dir, 'project'); fs.mkdirSync(proj);
    const file = path.join(dir, 'session.v4.jsonl.zstd');
    const frame = (rows) => z.zstdCompressSync(Buffer.from(rows.map((r) => JSON.stringify(r)).join('\n') + '\n'));
    const parts = [
      frame([{ type: 'session', version: 4, cwd: proj }]),
      frame([{ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'real task' }] } }]),
    ];
    // 工具输出占满 128 KiB 尾部，用户原文落在窗口外
    for (let i = 0; i < 60; i++) parts.push(frame([{ type: 'tool/result', data: { output: 'x'.repeat(4000) } }]));
    parts.push(frame([{ type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: 'thinking' }, { type: 'tool-call', name: 'pwsh', arguments: '{}' }] } } }]));
    fs.writeFileSync(file, Buffer.concat(parts));
    const r = require('../src/main/session-reader').readSession(file);
    assert.equal(r.project, proj, '工作区来自文件头的 session 事件');
    assert.ok(r.messages.some((m) => m.text === 'real task'), '放大窗口后要读到最后的用户原文');
    assert.ok(r.messages.some((m) => m.text === '[工具调用 pwsh]'), '没有正文的工具回合也要留一行');
    assert.equal(require('../src/main/handoff-api').sessionPointer('dsh', [], '', file).project, proj);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('DSH session picker hides empty sessions and jsonl rows carry their project', () => {
  const z = require('node:zlib'); if (!z.zstdCompressSync) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-dsh-list-'));
  try {
    const ses = (name) => { const d = path.join(dir, 'sessions', name); fs.mkdirSync(d, { recursive: true }); return path.join(d, 'session.v4.jsonl.zstd'); };
    const frame = (rows) => z.zstdCompressSync(Buffer.from(rows.map((r) => JSON.stringify(r)).join('\n') + '\n'));
    const empty = ses('--D-empty--');
    fs.writeFileSync(empty, frame([{ type: 'session', cwd: path.join(dir, 'empty') }, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'hi' }] } } }]));
    const used = ses('--D-used--');
    fs.writeFileSync(used, frame([{ type: 'session', cwd: dir }, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'real task' }] } }]));
    const dsh = require('../src/main/handoff-api').recentSessions('dsh', [dir], 8);
    assert.equal(dsh.length, 1, '没有用户消息的空会话不进列表');
    assert.equal(dsh[0].file, used);
    const proj = path.join(dir, 'proj'); fs.mkdirSync(proj);
    const cdir = path.join(dir, 'projects', 'p'); fs.mkdirSync(cdir, { recursive: true });
    fs.writeFileSync(path.join(cdir, 'a.jsonl'), JSON.stringify({ type: 'user', cwd: proj, message: { role: 'user', content: 'x' } }) + '\n');
    assert.equal(require('../src/main/handoff-api').recentSessions('claude', [dir], 5)[0].project, path.basename(proj));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Codex transfer follows the project open in the app, not the most recently written thread', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-codex-active-'));
  try {
    const { DatabaseSync } = require('node:sqlite');
    const projA = path.join(dir, 'proj-a'), projB = path.join(dir, 'proj-b');
    fs.mkdirSync(projA); fs.mkdirSync(projB);
    const ses = path.join(dir, 'sessions', '2026', '11'); fs.mkdirSync(ses, { recursive: true });
    const rollA = path.join(ses, 'rollout-a.jsonl'), rollB = path.join(ses, 'rollout-b.jsonl');
    const line = (cwd) => JSON.stringify({ type: 'session_meta', payload: { cwd } }) + '\n'
      + JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'do it' }] } }) + '\n';
    fs.writeFileSync(rollA, line(projA)); fs.writeFileSync(rollB, line(projB));
    const db = new DatabaseSync(path.join(dir, 'state_5.sqlite'));
    db.exec('create table threads(rollout_path text, name text, title text, cwd text, updated_at_ms integer, archived integer)');
    const ins = db.prepare('insert into threads values(?,?,?,?,?,0)'), unc = '\\\\?\\';
    ins.run(rollA, '旧项目对话', '旧项目对话', unc + projA, 1000);
    ins.run(rollB, '新项目对话', '新项目对话', unc + projB, 2000);
    db.close();
    const h = require('../src/main/handoff-api');
    assert.equal(h.newestTranscript('codex', [dir]), rollB, '没有 UI 状态时仍按最近更新取');
    fs.writeFileSync(path.join(dir, '.codex-global-state.json'), JSON.stringify({ 'active-workspace-roots': [projA] }));
    assert.equal(h.newestTranscript('codex', [dir]), rollA, '窗口开着 A 项目，别取 B 里刚写过的线程');
    assert.equal(h.sessionPointer('codex', [dir]).project, projA);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Codex transfer keeps the folder open in the tool instead of a nested repo it worked in', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-codex-nested-'));
  try {
    const { DatabaseSync } = require('node:sqlite');
    const proj = path.join(dir, 'proj'), sub = path.join(proj, 'Host', 'Sub');
    fs.mkdirSync(sub, { recursive: true }); fs.mkdirSync(path.join(sub, '.git'));
    const ses = path.join(dir, 'sessions', '2026', '11'); fs.mkdirSync(ses, { recursive: true });
    const roll = path.join(ses, 'rollout.jsonl');
    const rows = [
      { type: 'session_meta', payload: { cwd: proj } },
      { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'fix it' }] } },
      { type: 'response_item', payload: { type: 'function_call', arguments: JSON.stringify({ workdir: sub, cmd: 'git status' }) } },
    ];
    fs.writeFileSync(roll, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    const db = new DatabaseSync(path.join(dir, 'state_5.sqlite'));
    db.exec('create table threads(rollout_path text, name text, title text, cwd text, updated_at_ms integer, archived integer)');
    db.prepare('insert into threads values(?,?,?,?,?,0)').run(roll, 't', 't', '\\\\?\\' + proj, 1);
    db.close();
    const h = require('../src/main/handoff-api');
    assert.equal(h.sessionPointer('codex', [dir], '', roll).project, proj, '工具里开的项目是 proj，别被 sub 里的 .git 拽到子目录');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('external handoff announce gate and view', () => {
  const { shouldAnnounce, viewFromLatest, notificationFromLatest } = require('../src/main/handoff-external');
  assert.equal(shouldAnnounce(null, { lastAt: 0, busy: false }), false);
  assert.equal(shouldAnnounce({ file: 'D:\\a.md', at: 10 }, { lastAt: 10, busy: false }), false);
  assert.equal(shouldAnnounce({ file: 'D:\\a.md', at: 11 }, { lastAt: 10, busy: true }), false);
  assert.equal(shouldAnnounce({ file: 'D:\\a.md', at: 11 }, { lastAt: 10, busy: false, selfWriteUntil: 100, now: 50 }), false);
  assert.equal(shouldAnnounce({ file: 'D:\\a.md', at: 11 }, { lastAt: 10, busy: false, selfWriteUntil: 100, now: 200 }), true);
  const v = viewFromLatest({ file: 'D:\\cache\\HANDOFF-E-001.md', at: 42 }, () => 'E-001 slice');
  assert.equal(v.heading, '收到交接文件');
  assert.equal(v.detail, 'E-001 slice');
  assert.equal(v.external, true);
  assert.equal(v.canCopy, true);
  const n = notificationFromLatest({ file: 'D:\\cache\\HANDOFF-E-001.md', at: 42 }, () => 'E-001 slice');
  assert.equal(n.title, '收到 AI 交接');
  assert.equal(n.body, 'E-001 slice');
  const { isScratchHandoff } = require('../src/main/handoff-external');
  const scratch = path.join(os.tmpdir(), 'aipet-scratch-root');
  assert.equal(isScratchHandoff('D:\\x.md', () => scratch), true);
  assert.equal(isScratchHandoff('D:\\x.md', () => 'D:\\work\\ai-pet'), false);
  assert.equal(isScratchHandoff(path.join(os.tmpdir(), 'HANDOFF.md'), () => null), true);
  const handoffHome = fs.mkdtempSync(path.join(__dirname, '.aipet-handoff-home-'));
  const handoffCacheFile = path.join(handoffHome, 'cache', 'aipet-path-fixture-does-not-exist.md');
  try {
    fs.mkdirSync(path.dirname(handoffCacheFile), { recursive: true });
    assert.equal(isScratchHandoff(handoffCacheFile, () => null), false);
  } finally {
    fs.rmSync(handoffHome, { recursive: true, force: true });
  }
  const gone = path.join(__dirname, '.aipet-scratch-marker.md');
  fs.writeFileSync(gone, `<!-- ai-pet-project:${JSON.stringify({ root: scratch })} -->\n# HANDOFF — x\n`);
  try { assert.equal(isScratchHandoff(gone, () => null), true, '临时目录删掉之后也不该当成真交接'); }
  finally { fs.rmSync(gone, { force: true }); }
});

test('external handoff picks host from ai-pet-handoff meta (not hard-coded cursor)', () => {
  const { metaFromHandoff, toolForExternalHandoff, viewFromLatest } = require('../src/main/handoff-external');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-host-meta-'));
  const file = path.join(dir, 'HANDOFF-E-HOST.md');
  fs.writeFileSync(
    file,
    [
      '# HANDOFF — E-HOST',
      '<!-- ai-pet-handoff:{"host":"codex","engageId":"E-HOST","briefPath":"D:/x/.team/engagements/E-HOST/BRIEF.md","takeover":"$takeover E-HOST"} -->',
      '',
      '> project-team-pm engage handoff · host=codex · id=E-HOST',
      '',
    ].join('\n'),
    'utf8',
  );
  try {
    const meta = metaFromHandoff(file);
    assert.equal(meta.host, 'codex');
    assert.equal(meta.engageId, 'E-HOST');
    assert.equal(toolForExternalHandoff(file), 'codex');
    const v = viewFromLatest({ file, at: 99 }, () => 'E-HOST');
    assert.equal(v.host, 'codex');
    assert.equal(v.detail, 'E-HOST');
    assert.equal(v.canMarkReturned, true);
    assert.equal(v.returned, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writeReturnReceipt writes HANDOFF-RETURN + repo RETURNED.md only (no engagements.json)', () => {
  const { writeReturnReceipt, metaFromHandoff, viewFromLatest, notificationFromLatest } = require('../src/main/handoff-external');
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-return-repo-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-return-home-'));
  const teamEng = path.join(repo, '.team', 'engagements');
  fs.mkdirSync(teamEng, { recursive: true });
  const engJson = path.join(repo, '.team', 'engagements.json');
  fs.writeFileSync(engJson, JSON.stringify({ version: 1, items: [{ id: 'E-PET', state: 'out' }] }, null, 2));
  const before = fs.readFileSync(engJson, 'utf8');
  try {
    const r = writeReturnReceipt({ engageId: 'E-PET', repoRoot: repo, host: 'codex', home });
    assert.ok(fs.existsSync(r.handoffFile));
    assert.match(path.basename(r.handoffFile), /HANDOFF-RETURN-E-PET/);
    const body = fs.readFileSync(r.handoffFile, 'utf8');
    assert.match(body, /已交回/);
    assert.match(body, /"kind":"return"/);
    assert.match(body, /"source":"ai-pet"/);
    assert.ok(r.returnedMarker);
    assert.ok(fs.existsSync(r.returnedMarker));
    assert.match(fs.readFileSync(r.returnedMarker, 'utf8'), /source: ai-pet/);
    assert.equal(fs.readFileSync(engJson, 'utf8'), before, 'pet must not mutate engagements.json');
    const meta = metaFromHandoff(r.handoffFile);
    assert.equal(meta.returned, true);
    assert.equal(meta.engageId, 'E-PET');
    const v = viewFromLatest({ file: r.handoffFile, at: 1 }, () => 'E-PET');
    assert.equal(v.returned, true);
    assert.equal(v.canMarkReturned, false);
    assert.equal(v.heading, '外包已交回');
    assert.match(v.detail, /E-PET 已交回/);
    assert.match(v.detail, /PM 会话/);
    const n = notificationFromLatest({ file: r.handoffFile, at: 1 }, () => 'return E-PET → codex');
    assert.equal(n.title, '外包已交回');
    assert.match(n.body, /E-PET 已交回/);
    assert.equal(n.host, 'codex');
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('acceptance notices bind the originating project and registered manager', async () => {
  const { viewFromLatest, notificationFromLatest, decideAnnounce } = require('../src/main/handoff-external');
  const { openManagerSession } = require('../src/main/launcher');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-acceptance-target-'));
  const root = path.join(temp, 'project-a');
  const secondRoot = path.join(temp, 'project-b');
  const managerA = { host: 'codex', sessionId: 'b543b771-afaf-4b35-9b24-deadbeef0001' };
  const managerB = { host: 'codex', sessionId: 'b543b771-afaf-4b35-9b24-deadbeef0002' };
  const write = (name, props = {}) => {
    const file = path.join(temp, name);
    const meta = { host: 'cursor', kind: 'deliverable-ready', repo: root, ticketId: 'T-042', ...props };
    fs.writeFileSync(file, '# HANDOFF\n<!-- ai-pet-handoff:' + JSON.stringify(meta) + ' -->\n- m-review for-review 看结果\n');
    return { file, at: 123 };
  };
  try {
    const current = write('manager-a.md', { managerTarget: managerA });
    const view = viewFromLatest(current, null, { repoRoot: secondRoot });
    assert.deepEqual(view.acceptance, { root, managerTarget: managerA, ticketId: 'T-042' });
    assert.match(view.detail, /点「去验收」打开管理员会话/);
    assert.match(notificationFromLatest(current).body, /去管理员会话验收/);
    const sameNotice = write('manager-a-again.md', { managerTarget: managerA });
    const otherManager = write('manager-b.md', { managerTarget: managerB });
    const otherProject = write('project-b.md', { managerTarget: managerA, repo: secondRoot });
    assert.equal(decideAnnounce(current, {}).key, decideAnnounce(sameNotice, {}).key);
    assert.notEqual(decideAnnounce(current, {}).key, decideAnnounce(otherManager, {}).key);
    assert.notEqual(decideAnnounce(current, {}).key, decideAnnounce(otherProject, {}).key);
    assert.equal(viewFromLatest(otherProject).acceptance.root, secondRoot);

    const old = write('legacy.md');
    assert.deepEqual(viewFromLatest(old).acceptance, { root, managerTarget: null, ticketId: 'T-042' });
    const unsupported = write('unsupported.md', { managerTarget: { ...managerA, host: 'cursor' } });
    assert.equal(viewFromLatest(unsupported).acceptance.managerTarget, null);
    const invalid = write('invalid.md', { managerTarget: { ...managerA, sessionId: managerA.sessionId + '?prompt=unsafe' } });
    assert.equal(viewFromLatest(invalid).acceptance.managerTarget, null);
    const nonReview = write('plan.md', { kind: 'sponsor-gate', managerTarget: managerA });
    assert.equal(viewFromLatest(nonReview).acceptance, null);

    const urls = [];
    const send = async (url) => { urls.push(url); };
    assert.equal(await openManagerSession(viewFromLatest(otherManager).acceptance.managerTarget, send), true);
    assert.equal(await openManagerSession(view.acceptance.managerTarget, send), true);
    assert.equal(await openManagerSession(viewFromLatest(old).acceptance.managerTarget, send), false);
    assert.equal(await openManagerSession({ ...managerB, sessionId: '-new-argument' }, send), false);
    assert.deepEqual(urls, ['codex://threads/' + managerB.sessionId, 'codex://threads/' + managerA.sessionId]);
    assert.equal(await openManagerSession(managerA, async () => { throw new Error('No protocol handler'); }), false);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('external handoff notifies only sponsor moments and dedupes the same engage+kind', () => {
  const {
    decideAnnounce, rememberAnnounce, dedupeKey, phaseOf, metaFromHandoff, viewFromLatest, notificationFromLatest,
  } = require('../src/main/handoff-external');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-sponsor-'));
  const write = (name, extra, title) => {
    const file = path.join(dir, name);
    const meta = { host: 'codex', engageId: 'E-TH', ...extra };
    fs.writeFileSync(file, `# HANDOFF — ${title || 'E-TH'}\n<!-- ai-pet-handoff:${JSON.stringify(meta)} -->\n`, 'utf8');
    return file;
  };
  const beat = write('HANDOFF-E-TH.md', {}, '进度心跳');
  const beat2 = write('HANDOFF-E-TH-b.md', { kind: 'progress' }, '仍在写');
  const gate = write('HANDOFF-E-TH-gate.md', { kind: 'sponsor-gate', module: '转接', gate: 'plan', ask: '选 A 还是 B？' }, '确认计划');
  const gate2 = write('HANDOFF-E-TH-gate-2.md', { kind: 'sponsor-gate', module: '转接', gate: 'plan' }, '确认计划再写');
  const ask = write('HANDOFF-E-TH-ask.md', { kind: 'sponsor-gate', module: '转接', gate: 'ask-sponsor', ask: '额度用哪家？' }, '提问');
  const ready = write('HANDOFF-E-TH-ready.md', { kind: 'deliverable-ready', module: '转接' }, '可验收');
  const ready2 = write('HANDOFF-E-TH-ready-2.md', { kind: 'deliverable-ready', module: '转接' }, '可验收再写');
  const ret = write('HANDOFF-RETURN-E-TH.md', { kind: 'returned', module: '转接', returned: true }, 'return E-TH');
  const retLegacy = write('HANDOFF-RETURN-E-TH-legacy.md', { kind: 'return', returned: true }, 'return E-TH');
  try {
    assert.equal(phaseOf(metaFromHandoff(beat), beat), '');
    assert.equal(phaseOf(metaFromHandoff(ready), ready), 'deliverable-ready');
    assert.equal(phaseOf(metaFromHandoff(ret), ret), 'returned');
    assert.equal(dedupeKey(metaFromHandoff(beat), beat), 'engage:E-TH');
    assert.equal(dedupeKey(metaFromHandoff(gate), gate), 'engage:E-TH:sponsor-gate');
    assert.equal(dedupeKey(metaFromHandoff(ready), ready), 'engage:E-TH:deliverable-ready');
    let mem = {};
    const skipBeat = decideAnnounce({ file: beat, at: 1 }, mem);
    assert.equal(skipBeat.channel, 'skip');
    assert.equal(skipBeat.reason, 'no-kind');
    mem = rememberAnnounce(mem, skipBeat, { file: beat, at: 1 });
    const skipProgress = decideAnnounce({ file: beat2, at: 2 }, mem);
    assert.equal(skipProgress.channel, 'skip', 'progress kind is not a sponsor moment');
    const dGate = decideAnnounce({ file: gate, at: 3 }, mem);
    assert.equal(dGate.channel, 'inbox');
    assert.equal(dGate.reason, 'sponsor-gate');
    mem = rememberAnnounce(mem, dGate, { file: gate, at: 3 });
    const dGateAgain = decideAnnounce({ file: gate2, at: 4 }, mem);
    assert.equal(dGateAgain.channel, 'silent');
    assert.equal(dGateAgain.reason, 'deduped');
    const dAsk = decideAnnounce({ file: ask, at: 5 }, mem);
    assert.equal(dAsk.channel, 'silent', 'same engage + sponsor-gate stays quiet even when the question changes');
    const dReady = decideAnnounce({ file: ready, at: 6 }, mem);
    assert.equal(dReady.channel, 'inbox');
    assert.equal(dReady.reason, 'deliverable-ready');
    mem = rememberAnnounce(mem, dReady, { file: ready, at: 6 });
    assert.equal(decideAnnounce({ file: ready2, at: 7 }, mem).channel, 'silent');
    const dRet = decideAnnounce({ file: ret, at: 8 }, mem);
    assert.equal(dRet.channel, 'inbox');
    assert.equal(dRet.phase, 'returned');
    mem = rememberAnnounce(mem, dRet, { file: ret, at: 8 });
    assert.equal(decideAnnounce({ file: retLegacy, at: 9 }, mem).channel, 'silent', 'legacy kind return is the same returned moment');

    const gateView = viewFromLatest({ file: gate, at: 3 }, () => '确认计划');
    assert.equal(gateView.heading, '计划需要你确认');
    assert.match(gateView.detail, /选 A 还是 B？/);
    assert.match(gateView.detail, /回 PM 会话回复「可以」/);
    assert.doesNotMatch(gateView.heading + gateView.detail, /sponsor-gate|ask-sponsor|decision-escalation/);
    assert.equal(gateView.target, '转接');
    assert.equal(gateView.canCopy, false, 'sponsor-gate 是通知，不复制接手提示词');
    assert.equal(gateView.canMarkReturned, true);
    const gateNote = notificationFromLatest({ file: gate, at: 3 }, () => '确认计划');
    assert.equal(gateNote.title, '计划需要你确认');
    assert.match(gateNote.body, /选 A 还是 B？/);
    assert.match(gateNote.body, /回 PM 会话确认/);

    const askView = viewFromLatest({ file: ask, at: 5 }, () => '提问');
    assert.equal(askView.heading, '有件事需要你拍板');
    assert.match(askView.detail, /额度用哪家？/);
    assert.match(askView.detail, /批准/);
    assert.doesNotMatch(askView.heading + askView.detail, /ask-sponsor/);

    const readyView = viewFromLatest({ file: ready, at: 6 }, () => '可验收');
    assert.equal(readyView.heading, '交付物等你验收');
    assert.match(readyView.detail, /在「项目进度 → 等你确认」点「通过」/);
    assert.doesNotMatch(readyView.heading + readyView.detail, /deliverable-ready/);
    assert.equal(readyView.canCopy, false, 'deliverable-ready 是通知，不复制接手提示词');
    assert.equal(readyView.canMarkReturned, true);
    assert.equal(readyView.canOpenPanel, false, '没有项目目录就不给空的打开按钮');
    const readyNote = notificationFromLatest({ file: ready, at: 6 }, () => '可验收');
    assert.equal(readyNote.title, '交付物等你验收');
    assert.match(readyNote.body, /去项目进度验收/);

    const retView = viewFromLatest({ file: ret, at: 8 }, () => 'return E-TH');
    assert.equal(retView.heading, '外包已交回');
    assert.match(retView.detail, /转接 · E-TH 已交回/);
    assert.equal(retView.canCopy, false, 'returned 是通知，不复制接手提示词');
    assert.equal(retView.canMarkReturned, false);
    assert.match(notificationFromLatest({ file: ret, at: 8 }, () => 'return E-TH').body, /E-TH 已交回/);

    const plain = viewFromLatest({ file: gate, at: 3 }, () => '确认计划');
    const unspecified = write('HANDOFF-E-TH-open.md', { kind: 'sponsor-gate', module: '面板' }, '待定');
    const openView = viewFromLatest({ file: unspecified, at: 10 }, () => '待定');
    assert.equal(openView.heading, '需要你确认');
    assert.match(openView.detail, /回 PM 会话回复「可以」/);
    assert.doesNotMatch(openView.heading + openView.detail, /sponsor-gate|ask-sponsor/);
    assert.equal(plain.sponsorKind, 'sponsor-gate');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('PM sponsor prompts show the concrete item, where to act, and stay quiet for unknown kinds', () => {
  const {
    viewFromLatest, notificationFromLatest, phaseOf, decideAnnounce, rememberAnnounce, dedupeKey, metaFromHandoff,
  } = require('../src/main/handoff-external');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-pm-prompt-'));
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-pm-repo-'));
  const team = path.join(repo, '.team');
  fs.mkdirSync(team, { recursive: true });
  fs.writeFileSync(path.join(team, 'modules.json'), JSON.stringify({
    version: 1,
    modules: [{ id: 'm-release-aipet-github', title: '发布 ai-pet 源码与安装包', ticketId: 'T-900', deliverable: '验证干净基础、各扩展、组合和升级' }],
  }));
  fs.writeFileSync(path.join(team, 'tickets.json'), JSON.stringify({
    version: 1,
    tickets: [{ id: 'T-900', title: '发布 ai-pet 源码与安装包', status: 'ready', reports: [{ kind: 'ready', gap: '安装包签名未在本机验证', conclusion: '源码已备好' }] }],
  }));
  const write = (name, meta, lines) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, [
      '# HANDOFF — sponsor', `<!-- ai-pet-handoff:${JSON.stringify({ host: 'sponsor', ...meta })} -->`, '',
      ...lines, '',
    ].join('\n'), 'utf8');
    return file;
  };
  try {
    const planFile = write('HANDOFF-SPONSOR-sponsor-gate-1.md', { kind: 'sponsor-gate', repo }, ['- plan-confirm: 确认一次计划']);
    const plan = viewFromLatest({ file: planFile, at: 1 }, () => 'sponsor-gate', { repoRoot: repo });
    assert.equal(plan.heading, '计划需要你确认');
    assert.match(plan.detail, /确认一次计划/);
    assert.match(plan.detail, /回 PM 会话回复「可以」/);
    assert.doesNotMatch(plan.heading + plan.detail, /plan-confirm|sponsor-gate|ask-sponsor/);
    assert.equal(plan.target, '项目管理');

    const askFile = write('HANDOFF-SPONSOR-sponsor-gate-2.md', { kind: 'sponsor-gate', repo }, ['- decision-escalation: 合入 main 前要不要再跑一次全量回归']);
    const ask = notificationFromLatest({ file: askFile, at: 2 }, () => 'sponsor-gate');
    assert.equal(ask.title, '有件事需要你拍板');
    assert.match(ask.body, /合入 main 前要不要再跑一次全量回归/);
    assert.doesNotMatch(ask.body, /decision-escalation/);

    const readyFile = write('HANDOFF-SPONSOR-deliverable-ready-3.md', { kind: 'deliverable-ready', repo }, [
      '- m-release-aipet-github done 验证干净基础、各扩展、组合和升级',
    ]);
    const ready = viewFromLatest({ file: readyFile, at: 3 }, () => 'deliverable-ready', { repoRoot: repo });
    assert.equal(ready.heading, '验收有缺口', '最近一次报告有 gap 时先说缺口');
    assert.match(ready.detail, /安装包签名未在本机验证/);
    assert.equal(ready.target, '发布 ai-pet 源码与安装包', '标题保留模块名，正文先讲缺口');
    assert.match(ready.detail, /点「通过」/);
    assert.equal(ready.canOpenPanel, true);
    assert.doesNotMatch(ready.heading + ready.detail, /deliverable-ready|\bdone\b/);

    // 长中文不劈半句、不无限长；未知 kind 保持安静；老消息没有 meta 也能安全显示。
    const long = '这是一段很长的中文事项，用来验证气泡不会把半句话截断成看不懂的碎片，也不会把内部状态名和重复文字一起塞进同一行。'
      + '补充第二句，确保长度确实超过气泡一行能容纳的范围。';
    const longFile = write('HANDOFF-SPONSOR-sponsor-gate-4.md', { kind: 'sponsor-gate', repo }, [`- plan-confirm: ${long}`]);
    const longView = viewFromLatest({ file: longFile, at: 4 }, () => 'sponsor-gate', { repoRoot: repo });
    assert.ok(longView.detail.length <= 240, 'detail stays a readable bubble length');
    assert.match(longView.detail, /回 PM 会话回复/);
    assert.doesNotMatch(longView.detail, /…。|。。/);

    const unknown = write('HANDOFF-SPONSOR-unknown-5.md', { kind: 'ship-it', repo }, ['- 未知类型事项']);
    assert.equal(phaseOf(metaFromHandoff(unknown), unknown), '');
    assert.equal(decideAnnounce({ file: unknown, at: 5 }, {}).channel, 'skip');

    const legacy = path.join(dir, 'HANDOFF-legacy.md');
    fs.writeFileSync(legacy, '# HANDOFF — 旧格式交接\n\n> host=codex\n', 'utf8');
    const legacyView = viewFromLatest({ file: legacy, at: 6 }, () => '旧格式交接');
    assert.equal(legacyView.heading, '收到交接文件');
    assert.match(legacyView.detail, /旧格式交接/);

    // 同一个 PM 事项换了文件名再写一遍：内容相同就不再提醒；事项变了才提醒。
    const same = write('HANDOFF-SPONSOR-deliverable-ready-6.md', { kind: 'deliverable-ready', repo }, [
      '- m-release-aipet-github done 验证干净基础、各扩展、组合和升级',
    ]);
    const changed = write('HANDOFF-SPONSOR-deliverable-ready-7.md', { kind: 'deliverable-ready', repo }, [
      '- m-release-aipet-github done 验证干净基础、各扩展、组合和升级',
      '- m-project-review done 交改进清单',
    ]);
    assert.equal(dedupeKey(metaFromHandoff(readyFile), readyFile, 'deliverable-ready'),
      dedupeKey(metaFromHandoff(same), same, 'deliverable-ready'));
    assert.notEqual(dedupeKey(metaFromHandoff(readyFile), readyFile, 'deliverable-ready'),
      dedupeKey(metaFromHandoff(changed), changed, 'deliverable-ready'));
    const first = decideAnnounce({ file: readyFile, at: 3 }, {});
    const memory = rememberAnnounce({}, first, { file: readyFile, at: 3 });
    assert.equal(decideAnnounce({ file: same, at: 6 }, memory).channel, 'silent');
    assert.equal(decideAnnounce({ file: changed, at: 7 }, memory).channel, 'inbox');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('sponsor handoff bubbles: no copy instruction, side actions only for real buttons', () => {
  const { viewFromLatest, returnedView } = require('../src/main/handoff-external');
  const { actionsVisible } = require('../src/shared/handoff-view');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-sponsor-bubble-'));
  const write = (name, meta) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, `# HANDOFF — ${name}\n<!-- ai-pet-handoff:${JSON.stringify({ host: 'codex', ...meta })} -->\n`, 'utf8');
    return file;
  };
  try {
    const ready = write('HANDOFF-E-SB-ready.md', { kind: 'deliverable-ready', engageId: 'E-SB', module: '面板' });
    const gate = write('HANDOFF-E-SB-gate.md', { kind: 'sponsor-gate', engageId: 'E-SB', gate: 'plan', module: '面板' });
    const ret = write('HANDOFF-E-SB-return.md', { kind: 'returned', returned: true, engageId: 'E-SB', module: '面板' });
    const gateNoEngage = write('HANDOFF-E-SB-gate-open.md', { kind: 'sponsor-gate', engageId: '', module: '面板' });
    const plain = write('HANDOFF-E-SB-plain.md', { engageId: 'E-SB' });

    for (const [label, file] of [['deliverable-ready', ready], ['sponsor-gate', gate], ['returned', ret]]) {
      const v = viewFromLatest({ file, at: 1 }, () => 'E-SB');
      assert.equal(v.canCopy, false, `${label}: sponsor 时刻不提供复制接手提示词`);
    }
    assert.equal(actionsVisible(viewFromLatest({ file: ready, at: 1 }, () => 'E-SB')), true, '可「已交回」时侧边仍露');
    assert.equal(actionsVisible(viewFromLatest({ file: gate, at: 1 }, () => 'E-SB')), true, '可「已交回」时侧边仍露');
    assert.equal(actionsVisible(viewFromLatest({ file: ret, at: 1 }, () => 'E-SB')), false, 'returned 纯通知不露侧边');
    assert.equal(actionsVisible(viewFromLatest({ file: gateNoEngage, at: 1 }, () => 'E-SB')), false, '无可点动作的 sponsor 通知不露侧边');
    assert.equal(actionsVisible({ done: true, canCopy: false, canMarkReturned: false, canOpenPanel: true }), true, '有项目进度入口就露按钮');

    const plainView = viewFromLatest({ file: plain, at: 1 }, () => 'E-SB');
    assert.equal(plainView.sponsorKind, '');
    assert.equal(plainView.canCopy, true, '普通外部交接仍可复制提示词');
    assert.equal(actionsVisible(plainView), true);

    // 交回回执（main.js mark-returned 使用同一个视图）：不留复制按钮
    const receipt = returnedView({ job: { id: 'ext-9', engageId: 'E-SB', project: 'D:\\p' }, receipt: { handoffFile: 'D:\\ret.md', returnedMarker: 'D:\\RETURNED.md' }, repoRoot: 'D:\\p' });
    assert.equal(receipt.canCopy, false);
    assert.equal(receipt.canMarkReturned, false);
    assert.equal(receipt.returned, true);
    assert.equal(actionsVisible(receipt), false);

    // 进行中交接：即使还没有可复制的文字，也因为有取消/收起而要露侧边
    assert.equal(actionsVisible({ done: false, canCopy: false, canMarkReturned: false }), true);
    assert.equal(actionsVisible(null), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('upsert + prune handoff inbox collapses spam without touching other kinds', () => {
  const { upsertHandoffNotification, pruneHandoffInbox } = require('../src/main/handoff-external');
  let list = [
    { id: 'bal', kind: 'balance', title: '额度', body: '低', ts: 1, read: false },
    { id: 'h1', kind: 'handoff-external', title: '收到 AI 交接', body: 'E-A → codex', engageKey: 'engage:E-A', ts: 10, read: false },
    { id: 'h2', kind: 'handoff-external', title: '收到 AI 交接', body: 'E-A → codex', engageKey: 'engage:E-A', ts: 9, read: false },
    { id: 'h3', kind: 'handoff-external', title: '收到 AI 交接', body: 'E-B → cursor', engageId: 'E-B', file: 'D:\\x\\HANDOFF-E-B.md', ts: 8, read: false },
    { id: 'news', kind: 'news', title: '新闻', body: 'x', ts: 2, read: true },
  ];
  const up = upsertHandoffNotification(list, {
    title: '外包已交回',
    body: 'E-A → codex',
    engageKey: 'engage:E-A',
    engageId: 'E-A',
    phase: 'returned',
    file: 'D:\\ret.md',
  });
  assert.equal(up.merged, true);
  assert.equal(up.notification.title, '外包已交回');
  assert.equal(up.notification.id, 'h1', 'keep stable id when merging');
  assert.equal(up.list[0].title, '外包已交回');
  list = up.list;
  // inject another duplicate of E-B style without engageKey
  list.push({ id: 'h4', kind: 'handoff-external', title: '收到 AI 交接', body: 'E-B → cursor', engageId: 'E-B', file: 'D:\\x\\HANDOFF-E-B.md', ts: 7, read: false });
  const pruned = pruneHandoffInbox(list);
  assert.ok(pruned.removed >= 1);
  const handoffs = pruned.list.filter((n) => n.kind === 'handoff-external');
  assert.equal(handoffs.length, 2, 'one row per engage');
  assert.ok(pruned.list.some((n) => n.kind === 'balance'));
  assert.ok(pruned.list.some((n) => n.kind === 'news'));
  assert.equal(pruned.list.filter((n) => n.kind === 'balance' || n.kind === 'news').length, 2);
});

// ---------- 额度状态五态：失败不得伪装成「已用 0%」 ----------
const codexProvider = require('../src/main/providers/codex');
const petUsage = require('../src/shared/usage');

test('codex session-log fallback drops expired windows instead of showing 0% used', () => {
  const now = 2000000000;
  const fresh = { key: 'primary', label: '5小时', usedPercent: 42, resetsAt: now + 3600 };
  const expired = { key: 'secondary', label: '7天', usedPercent: 88, resetsAt: now - 10 };
  // 离线日志：过期窗口代表未知，直接丢弃，不能清零后当有效数据展示
  const logKept = codexProvider.applyWindowExpiry([fresh, expired], 'session-log', now);
  assert.deepEqual(logKept.map((w) => w.key), ['primary'], '未过期窗口保留');
  assert.deepEqual(codexProvider.applyWindowExpiry([expired], 'session-log', now), [], '全过期整组不可用');
  // 实时接口：过了重置点按额度翻篇归零展示，是事实而非误报
  const apiKept = codexProvider.applyWindowExpiry([fresh, expired], 'api', now);
  assert.equal(apiKept.length, 2);
  assert.equal(apiKept[1].usedPercent, 0);
  assert.equal(apiKept[1].expired, true);
});

test('quota error classification covers auth, rate, missing and network failures', () => {
  assert.equal(petUsage.errorKind('用量接口 HTTP 401').kind, 'auth');
  assert.equal(petUsage.errorKind('登录令牌已过期（等 Codex 自动刷新）').kind, 'auth');
  assert.equal(petUsage.errorKind('429 too many requests').kind, 'rate');
  assert.equal(petUsage.errorKind('接口返回无额度字段').kind, 'missing');
  assert.equal(petUsage.errorKind('本地会话日志已过期').kind, 'missing');
  assert.equal(petUsage.errorKind('net::ERR_CONNECTION_CLOSED').kind, 'network');
  assert.equal(petUsage.errorKind('用量接口 HTTP 0').kind, 'network');
  assert.equal(petUsage.errorKind('中转站：fetch failed').kind, 'network');
  assert.equal(petUsage.errorKind('别的什么问题').kind, 'unknown');
  for (const e of ['用量接口 HTTP 401', '429 too many requests', 'net::ERR_CONNECTION_CLOSED']) {
    assert.ok(petUsage.errorKind(e).label, '每种失败都有人话标签');
  }
});

// ---------- Codex 活跃会话识别：当前项目 > UI 打开过 > 全局最新 ----------
test('codex active thread prefers current project, then UI-opened, over newest automation noise', () => {
  const h = require('../src/main/handoff-api');
  let DatabaseSync; try { ({ DatabaseSync } = require('node:sqlite')); } catch (_) { return; }
  const B = String.fromCharCode(92); // 反斜杠不走字面量转义，防止补丁/脚本写回时被吃掉一层
  const longPath = (p) => B + B + '?' + B + p; // 模拟 state_5.sqlite 里的 \\?\ 前缀
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cxact-'));
  for (const n of ['auto', 'ui', 'proj']) fs.writeFileSync(path.join(dir, n + '.jsonl'), '');
  const rootOld = ['E:', 'school', '大挑'].join(B);            // 磁盘上已不存在（改名前）
  const rootNew = ['E:', 'school', '标准化大挑'].join(B);       // local-projects 里的现名
  const state = {
    'electron-renderer-content-owner': 'ow1',
    'electron-owner-value:active-workspace-roots:ow1': [rootOld],
    'electron-persisted-atom-state': { 'thread-tab-routes-v1:t-ui': { routes: [] } },
    'local-projects': { p1: { id: 'p1', rootPaths: [rootNew] } },
    'thread-project-assignments': { 't-proj': { projectId: 'p1' } },
  };
  const writeState = (mutate) => {
    mutate(state);
    fs.writeFileSync(path.join(dir, '.codex-global-state.json'), JSON.stringify(state));
    fs.utimesSync(path.join(dir, '.codex-global-state.json'), new Date(), new Date(Date.now() + Math.random()));
  };
  writeState(() => {});
  const db = new DatabaseSync(path.join(dir, 'state_5.sqlite'));
  db.exec('create table threads (id text, rollout_path text, name text, title text, archived int, updated_at_ms int, cwd text)');
  const ins = db.prepare('insert into threads values (?,?,?,?,?,?,?)');
  ins.run('t-auto', path.join(dir, 'auto.jsonl'), 'auto', 'auto', 0, 300, longPath(['D:', 'other'].join(B)));
  ins.run('t-ui', path.join(dir, 'ui.jsonl'), 'ui', 'ui', 0, 200, longPath(['D:', 'other2'].join(B)));
  ins.run('t-proj', path.join(dir, 'proj.jsonl'), 'proj', 'proj', 0, 100, longPath([rootNew, 'sub'].join(B)));
  db.close();
  // 项目根在磁盘上不存在（已改名），Codex 里仍开着——不能被 existsSync 拒掉
  assert.equal(h.codexActiveRoot(dir), rootOld);
  // 1) 当前项目（改名亲缘 rootPath + 归属表）压过更新的自动化线程和 UI 线程
  assert.equal(h.newestTranscript('codex', [dir]), path.join(dir, 'proj.jsonl'));
  // 2) 没有项目线程时，UI 打开过的压过更新的自动化噪音
  const db2 = new DatabaseSync(path.join(dir, 'state_5.sqlite'));
  db2.exec("delete from threads where id = 't-proj'");
  db2.close();
  writeState((s) => { s['thread-project-assignments'] = {}; });
  assert.equal(h.newestTranscript('codex', [dir]), path.join(dir, 'ui.jsonl'));
  // 3) 两者都无 → 全局最新兜底
  writeState((s) => { delete s['electron-persisted-atom-state']['thread-tab-routes-v1:t-ui']; });
  assert.equal(h.newestTranscript('codex', [dir]), path.join(dir, 'auto.jsonl'));
});

// ---------- 项目进度跟随真实在用工具（T-015） ----------
test('project progress follows the tool with the newest real user input', (t) => {
  const h = require('../src/main/handoff-api');
  const projectTarget = require('../src/main/project-target');
  const { DatabaseSync } = require('node:sqlite');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-project-live-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const now = Date.now();
  const oldProject = path.join(root, 'old-project'); fs.mkdirSync(oldProject, { recursive: true });
  const liveProject = path.join(root, 'ai-pet-live'); fs.mkdirSync(path.join(liveProject, '.team'), { recursive: true });
  // Codex：11-20 之后再没发过字，但窗口还开着——updated_at_ms 停在旧日期
  const codexHome = path.join(root, 'codex'); fs.mkdirSync(path.join(codexHome, 'sessions'), { recursive: true });
  const rollout = path.join(codexHome, 'sessions', 'rollout-2026-11-20T10-00-00-x.jsonl');
  fs.writeFileSync(rollout, [
    JSON.stringify({ type: 'session_meta', payload: { cwd: oldProject } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '旧任务' }] } }),
  ].join('\n') + '\n');
  const cdb = new DatabaseSync(path.join(codexHome, 'state_5.sqlite'));
  cdb.exec('create table threads (rollout_path text, name text, title text, archived int, updated_at_ms int, cwd text)');
  cdb.prepare('insert into threads values (?,?,?,?,?,?)').run(rollout, '旧会话', '旧会话', 0, now - 7 * 86400e3, oldProject);
  cdb.close();
  // ZCode：最后真的发过字的是 ai-pet
  const zcodeHome = path.join(root, 'zcode');
  const zcodeDbPath = path.join(zcodeHome, 'cli', 'db', 'db.sqlite'); fs.mkdirSync(path.dirname(zcodeDbPath), { recursive: true });
  const zdb = new DatabaseSync(zcodeDbPath);
  zdb.exec('create table session (id text, title text, directory text, time_created integer, time_updated integer, task_type text, time_deleted integer)');
  zdb.exec('create table session_input (id text, session_id text, kind text, status text, time_updated integer)');
  zdb.prepare('insert into session values (?,?,?,?,?,?,?)').run('sess_live', '做 ai-pet', liveProject, now - 6 * 3600e3, now - 2 * 60e3, 'interactive', null);
  zdb.prepare('insert into session_input values (?,?,?,?,?)').run('in1', 'sess_live', 'sendText', 'promoted', now - 60e3);
  zdb.close();
  const codexCandidates = h.projectSessions('codex', [codexHome], 3);
  const zcodeCandidates = h.projectSessions('zcode', [zcodeHome], 3);
  assert.equal(codexCandidates[0].project, oldProject, 'Codex 候选仍带着 11-20 的旧项目');
  assert.equal(zcodeCandidates[0].project, liveProject, 'ZCode 候选是最后真发过字的 ai-pet');
  const picked = projectTarget.resolveProject([...codexCandidates, ...zcodeCandidates], { now });
  assert.equal(picked.project.project, liveProject, '两个候选时选最近真实输入的 ZCode');
  assert.equal(picked.project.kind, 'zcode');
  // 只有陈旧会话：不能把旧项目当成当前项目（空 + stale 供面板提示）
  const staleOnly = projectTarget.resolveProject(codexCandidates, { now });
  assert.equal(staleOnly.project, null);
  assert.equal(staleOnly.skipped, null);
  assert.equal(staleOnly.stale.project, oldProject);
});

test('ZCode project progress trusts the send ledger over live presence and drops drafts', (t) => {
  const h = require('../src/main/handoff-api');
  const { DatabaseSync } = require('node:sqlite');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-zcode-ledger-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const now = Date.now();
  const realProject = path.join(root, 'ai-pet'); fs.mkdirSync(realProject, { recursive: true });
  const zcodeHome = path.join(root, 'zcode');
  const draft = path.join(zcodeHome, 'workspace', 'draft-abc'); fs.mkdirSync(draft, { recursive: true });
  const dbPath = path.join(zcodeHome, 'cli', 'db', 'db.sqlite'); fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('create table session (id text, title text, directory text, time_created integer, time_updated integer, task_type text, time_deleted integer)');
  db.exec('create table session_input (id text, session_id text, kind text, status text, time_updated integer)');
  db.exec('create table session_runtime_presence (session_id text, owner_id text, process_id integer)');
  const session = db.prepare('insert into session values (?,?,?,?,?,?,?)');
  session.run('sess_presence', '僵尸活着', realProject, now - 7200e3, now - 30e3, 'interactive', null);
  session.run('sess_ledger', '最后发送', realProject, now - 9000e3, now - 10 * 60e3, 'interactive', null);
  session.run('sess_draft', '草稿会话', draft, now - 60e3, now - 5e3, 'interactive', null);
  const input = db.prepare('insert into session_input values (?,?,?,?,?)');
  input.run('l1', 'sess_ledger', 'sendText', 'promoted', now - 4 * 60e3);
  input.run('l2', 'sess_draft', 'sendText', 'promoted', now - 10e3);
  db.prepare('insert into session_runtime_presence values (?,?,?)').run('sess_presence', `${process.pid}:test`, process.pid);
  db.close();
  const list = h.projectSessions('zcode', [zcodeHome], 3);
  assert.match(list[0].ref, /#sess_ledger$/, '有账本时选最后发送的会话，而不是 pid 还活着的僵尸会话');
  assert.equal(list[0].project, realProject);
  assert.equal(list.some((s) => s.project === draft), false, 'draft 工作区不能当项目');
  // 只剩 draft 账本：宁可返回空，也不能把草稿目录当项目
  const db2 = new DatabaseSync(dbPath);
  db2.prepare("delete from session_input where session_id = 'sess_ledger'").run();
  db2.prepare("delete from session_runtime_presence where session_id = 'sess_presence'").run();
  db2.close();
  const onlyDraft = h.projectSessions('zcode', [zcodeHome], 3);
  assert.deepEqual(onlyDraft, [], 'draft 目录被过滤后不再退回后台刷新时间');
});

test('ZCode active workspace prefers lastActiveWorkspace, falls back to the active tab and rejects unusable paths', (t) => {
  const { activeWorkspace, activeWorkspaceFile, activeWorkspaceFromSetting, ACTIVE_WORKSPACE_CACHE_MS } = require('../src/main/project-target');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-zcode-active-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const now = Date.now();
  const current = path.join(root, 'ai-pet'); fs.mkdirSync(current, { recursive: true });
  const other = path.join(root, 'other'); fs.mkdirSync(other, { recursive: true });
  const caseFile = (name, value) => {
    const file = path.join(root, 'cases', name + '.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
    return file;
  };
  const local = (workspacePath) => ({ kind: 'local', workspacePath });

  // 路径解析：默认 ~/.zcode/v2/setting.json；zcodeDir 可覆盖。
  assert.equal(activeWorkspaceFile({ home: root }), path.join(root, '.zcode', 'v2', 'setting.json'));
  assert.equal(activeWorkspaceFile({ zcodeDir: path.join(root, 'zcode') }), path.join(root, 'zcode', 'v2', 'setting.json'));

  // lastActiveWorkspace 优先于标签页里的其它会话。
  const activeFile = caseFile('active', {
    lastActiveWorkspace: local(current), lastActiveTabIndex: 1, lastWorkspaceSession: [local(other)],
  });
  const first = activeWorkspace(activeFile, { now });
  assert.equal(first.project, current);
  assert.equal(first.tabIndex, 1);
  assert.ok(Number.isFinite(first.at) && first.at > 0, 'at 取 setting.json mtime');

  // 缺 lastActiveWorkspace：用 lastWorkspaceSession[lastActiveTabIndex]。
  const tabFile = caseFile('tab', {
    lastActiveTabIndex: 2, lastWorkspaceSession: [local(other), local(other), local(current)],
  });
  assert.equal(activeWorkspace(tabFile, { now }).project, current);
  // index 越界 / null / 负数都不能用（Number(null)=0 会误取第 0 个会话）。
  assert.equal(activeWorkspace(caseFile('tab-oob', { lastActiveTabIndex: 5, lastWorkspaceSession: [local(current)] }), { now }), null);
  assert.equal(activeWorkspace(caseFile('tab-null', { lastActiveTabIndex: null, lastWorkspaceSession: [local(current)] }), { now }), null);
  assert.equal(activeWorkspace(caseFile('tab-neg', { lastActiveTabIndex: -1, lastWorkspaceSession: [local(current)] }), { now }), null);
  assert.equal(activeWorkspace(caseFile('last-null', { lastActiveWorkspace: null, lastActiveTabIndex: 0, lastWorkspaceSession: [local(current)] }), { now }).project, current);

  // 非法 JSON、非绝对路径、remote 工作区、文件不存在都返回 null（调用方走 fallback）。
  assert.equal(activeWorkspace(caseFile('broken', '{broken'), { now }), null);
  assert.equal(activeWorkspace(caseFile('relative', { lastActiveWorkspace: local('relative/project') }), { now }), null);
  assert.equal(activeWorkspace(caseFile('remote', { lastActiveWorkspace: { kind: 'remote', workspacePath: path.join(root, 'remote') } }), { now }), null);
  assert.equal(activeWorkspace(path.join(root, 'missing', 'setting.json'), { now }), null);
  // pure 解析：没有 lastActiveTabIndex 时 tabIndex 记 -1。
  assert.deepEqual(activeWorkspaceFromSetting({ lastActiveWorkspace: local(current) }), { project: current, tabIndex: -1 });

  // 缓存：mtime/size 不变时缓存期内不重复读盘，过期或 mtime 变化才重读。
  const cacheFile = caseFile('cache', { lastActiveWorkspace: local(current) });
  let reads = 0;
  const readFile = (file) => { reads++; return fs.readFileSync(file, 'utf8'); };
  const statFile = (file) => fs.statSync(file);
  const t0 = 1000;
  assert.equal(activeWorkspace(cacheFile, { now: t0, readFile, statFile }).project, current);
  assert.equal(reads, 1);
  assert.equal(activeWorkspace(cacheFile, { now: t0 + ACTIVE_WORKSPACE_CACHE_MS - 1, readFile, statFile }).project, current);
  assert.equal(reads, 1, '缓存期内不重复读盘');
  assert.equal(activeWorkspace(cacheFile, { now: t0 + ACTIVE_WORKSPACE_CACHE_MS, readFile, statFile }).project, current);
  assert.equal(reads, 2, '缓存过期后重读');
  fs.writeFileSync(cacheFile, JSON.stringify({ lastActiveWorkspace: local(other) }));
  fs.utimesSync(cacheFile, new Date(), new Date(Date.now() + 5000));
  assert.equal(activeWorkspace(cacheFile, { now: t0 + 1, readFile, statFile }).project, other);
  assert.equal(reads, 3, 'mtime 变化立即失效缓存');
});

test('project progress keeps the last valid .team project when the active workspace is not PM', (t) => {
  const { resolveProject, MAX_AGE_MS } = require('../src/main/project-target');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-project-team-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const valid = path.join(root, 'ai-pet'); fs.mkdirSync(path.join(valid, '.team'), { recursive: true });
  const plain = path.join(root, '微机'); fs.mkdirSync(plain, { recursive: true });
  const now = Date.now();
  // 最新的工作区没有 .team：退回稍旧但有效的 PM 项目，不把面板顶成报错
  const olderValid = resolveProject([
    { kind: 'zcode', project: plain, at: now },
    { kind: 'codex', project: valid, at: now - 3600e3 },
  ], { now });
  assert.equal(olderValid.project.project, valid);
  // 只有非 PM 工作区：不切换，带出 skipped 给面板提示
  const onlyPlain = resolveProject([{ kind: 'zcode', project: plain, at: now }], { now });
  assert.equal(onlyPlain.project, null);
  assert.equal(onlyPlain.skipped.project, plain);
  // 超过新鲜度阈值（24h）的旧项目不能抢占
  assert.equal(MAX_AGE_MS, 24 * 3600e3);
  const stale = resolveProject([{ kind: 'codex', project: valid, at: now - MAX_AGE_MS - 60e3 }], { now });
  assert.equal(stale.project, null);
  assert.equal(stale.stale.project, valid);
});

test('Claude Code transcripts feed project candidates by last real input, not file mtime', (t) => {
  const sessions = require('../src/main/claude-sessions');
  const { resolveProject } = require('../src/main/project-target');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-claude-projects-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const now = Date.now();
  const home = path.join(root, 'home');
  const base = path.join(home, '.claude');
  const encoded = path.join(base, 'projects', 'encoded');
  fs.mkdirSync(encoded, { recursive: true });
  const embodied = path.join(root, '具身智能');
  const plain = path.join(root, '源码');
  fs.mkdirSync(path.join(embodied, '.team'), { recursive: true });
  fs.mkdirSync(plain, { recursive: true });
  fs.writeFileSync(path.join(embodied, '.team', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T-061', title: '运动预检', status: 'assigned', assignment: { workerId: 'w-t061' } }],
  }));
  const line = (value) => JSON.stringify(value) + '\n';
  const user = (at, cwd, text, extra = {}) => ({
    type: 'user', cwd, sessionId: 's-' + path.basename(cwd), timestamp: new Date(at).toISOString(),
    message: { role: 'user', content: text }, ...extra,
  });
  const fileA = path.join(encoded, 'a-old-input.jsonl');
  fs.writeFileSync(fileA, [
    line(user(now - 40 * 60000, embodied, '旧的任务')),
    line({ type: 'ai-title', aiTitle: '旧标题' }),
    line({ type: 'assistant', cwd: embodied, timestamp: new Date(now - 30 * 60000).toISOString(), message: { role: 'assistant', content: '好的' } }),
    line(user(now - 60000, embodied, '', { message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: '工具输出' }] } })),
  ].join(''));
  const fileB = path.join(encoded, 'b-new-input.jsonl');
  fs.writeFileSync(fileB, [
    line(user(now - 5 * 60000, embodied, '继续干')),
    line({ type: 'assistant', cwd: embodied, timestamp: new Date(now - 4 * 60000).toISOString(), message: { role: 'assistant', content: '收到' } }),
  ].join(''));
  const fileC = path.join(encoded, 'c-plain.jsonl');
  fs.writeFileSync(fileC, [
    line(user(now - 2 * 60000, plain, '临时看一下')),
    line({ type: 'ai-title', aiTitle: '无 .team 的工作区' }),
  ].join(''));
  const fileD = path.join(encoded, 'd-large.jsonl');
  fs.writeFileSync(fileD, [
    line(user(now - 20 * 60000, embodied, '大会话也要能认出来')),
    line({ type: 'assistant', cwd: embodied, timestamp: new Date(now - 19 * 60000).toISOString(), message: { role: 'assistant', content: 'x'.repeat(2000) } }),
  ].join(''));
  // 文件 mtime 和真人输入时间故意相反：旧输入的 a 刚被工具输出刷新过。
  fs.utimesSync(fileA, new Date(now), new Date(now));
  fs.utimesSync(fileB, new Date(now - 10 * 60000), new Date(now - 10 * 60000));
  fs.utimesSync(fileC, new Date(now - 3 * 60000), new Date(now - 3 * 60000));
  fs.utimesSync(fileD, new Date(now - 25 * 60000), new Date(now - 25 * 60000));

  const got = sessions.scan({ dirs: [base], now, largeBytes: 1024 });
  const byId = Object.fromEntries(got.sessions.map((session) => [session.sessionId, session]));
  assert.equal(byId['a-old-input'].at, now - 40 * 60000, '工具结果不能顶替最近真人输入');
  assert.equal(byId['a-old-input'].title, '旧标题');
  assert.equal(byId['b-new-input'].title, '继续干', '没有 ai-title 时用最近真人输入兜底');
  assert.equal(byId['b-new-input'].active, true);
  assert.equal(byId['d-large'].degraded, 'large-transcript', '大 transcript 要标记降级但保留 cwd/输入时间');
  assert.equal(byId['d-large'].project, embodied);
  assert.equal(sessions.humanTextOf({ type: 'user', message: { role: 'user', content: '<command-name>/clear</command-name>' } }), '');
  assert.equal(sessions.humanTextOf({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'x' }] } }), '');

  // 项目候选按真人输入排序；无 .team 的最近工作区只作为 skipped，不抢 PM 项目。
  const candidates = sessions.projectCandidates({ dirs: [base], now }).candidates;
  assert.equal(candidates[0].project, plain);
  assert.equal(candidates[0].hasTeam, false);
  const chosen = resolveProject(candidates, { now });
  assert.equal(chosen.project.project, embodied, '最近但无 .team 的工作区不能顶掉 PM 项目');
  assert.equal(chosen.project.kind, 'claude');
  assert.equal(chosen.project.title, '继续干');

  // 外部会话带项目里真实存在的工单；不生成 lane/status 这类 ticket 字段。
  const external = sessions.externalSessions({ dirs: [base], now, largeBytes: 1024 }).sessions;
  const live = external.find((session) => session.sessionId === 'b-new-input');
  assert.equal(live.host, 'claude');
  assert.equal(live.hasTeam, true);
  assert.equal(live.projectTickets[0].id, 'T-061');
  assert.equal(live.projectTickets[0].status, 'assigned');
  assert.equal(Object.hasOwn(live, 'lane'), false);
});

test('project:workspace picks the freshest tool input instead of the last handoff window', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-project-wire-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const live = path.join(root, 'live'); fs.mkdirSync(path.join(live, '.team'), { recursive: true });
  const old = path.join(root, 'old'); fs.mkdirSync(old, { recursive: true });
  const now = Date.now();
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const start = source.indexOf('const PROJECT_SOURCE_KINDS');
  const end = source.indexOf('let transferDialog = null;');
  assert.ok(start > 0 && end > start, '项目进度解析器应独立于交接来源');
  const ctx = vm.createContext({
    lastAgentWin: { hwnd: 'codex-window', title: 'Codex', tool: 'codex', character: 'codex' },
    winsnap: { titledWindows: () => [{ hwnd: 'zcode-window', title: 'ZCode', processName: 'ZCode.exe' }] },
    activity: { routeForWindow: (w) => (w.title === 'ZCode' ? 'zcode' : 'codex') },
    config: { data: { activity: {}, providers: [] } },
    agents: () => [],
    handoffApi: {
      KINDS: { codex: 'codex', zcode: 'zcode' },
      projectSessions: (kind) => kind === 'zcode'
        ? [{ ref: 'z1', project: live, at: now - 60e3, title: 'live' }]
        : [{ ref: 'c1', project: old, at: now - 7 * 86400e3, title: 'old' }],
    },
    projectTarget: require('../src/main/project-target'),
    transcriptDirs: () => ['fixture'],
  });
  vm.runInContext(source.slice(start, end), ctx);
  const picked = vm.runInContext('currentProjectWorkspace()', ctx);
  assert.equal(picked.project, live, '最后前台的是 Codex，但最近真发过字的是 ZCode');
  assert.equal(picked.source, 'zcode');
  // 只有陈旧来源：返回空和 stale 提示，调用方保留上次有效目录
  ctx.winsnap.titledWindows = () => [];
  ctx.handoffApi.projectSessions = () => [{ ref: 'c1', project: old, at: now - 7 * 86400e3, title: 'old' }];
  const stale = vm.runInContext('currentProjectWorkspace()', ctx);
  assert.equal(stale.project, '');
  assert.equal(stale.stale.project, old);
});

test('project:workspace includes Claude Code transcripts even without a foreground Claude window', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-project-claude-wire-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const claudeProject = path.join(root, '具身智能');
  const oldProject = path.join(root, 'old');
  fs.mkdirSync(path.join(claudeProject, '.team'), { recursive: true });
  fs.mkdirSync(oldProject, { recursive: true });
  const now = Date.now();
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const start = source.indexOf('const PROJECT_SOURCE_KINDS');
  const end = source.indexOf('let transferDialog = null;');
  const ctx = vm.createContext({
    lastAgentWin: { hwnd: 'codex-window', title: 'Codex', tool: 'codex', character: 'codex' },
    winsnap: { titledWindows: () => [] },
    activity: { routeForWindow: () => 'codex' },
    config: { data: { activity: {}, providers: [] } },
    agents: () => [],
    handoffApi: {
      KINDS: { codex: 'codex', claude: 'claude' },
      projectSessions: (kind) => kind === 'claude'
        ? [{ ref: 'c1', project: claudeProject, at: now - 60e3, title: 'Claude Code 建会话方式疑问' }]
        : [{ ref: 'x1', project: oldProject, at: now - 7 * 86400e3, title: 'old' }],
    },
    projectTarget: require('../src/main/project-target'),
    transcriptDirs: () => ['fixture'],
  });
  vm.runInContext(source.slice(start, end), ctx);
  const picked = vm.runInContext('currentProjectWorkspace()', ctx);
  assert.equal(picked.project, claudeProject, '没有 Claude 前台窗口也要从 transcript 认出项目');
  assert.equal(picked.source, 'claude');
  assert.equal(picked.title, 'Claude Code 建会话方式疑问');
});

// ---------- Codex 活跃会话识别：当前项目 > UI 打开过 > 全局最新 ----------

test('usage rate prefers cumulative spend, follows actual sample time and expires after inactivity', () => {
  const { createUsageRateTracker } = require('../src/main/usage-rate');
  const tracker = createUsageRateTracker();
  const provider = { id: 'relay' };
  const minute = 60000;
  const start = 100 * minute;
  const sample = (minutes, usedTotal, balance) => {
    const at = start + minutes * minute;
    tracker.sample(provider, { ok: true, at, usedTotal, balance, currency: 'CNY' }, 300, at);
  };
  const read = (minutes) => tracker.rates([provider], 300, start + minutes * minute).relay;
  sample(0, 10, 20);
  assert.equal(read(0), undefined);
  sample(5, 12, 19);
  assert.equal(read(5).perHour, 24);
  sample(10, 12, 119);
  assert.equal(read(10).perHour, 12);
  assert.equal(read(10).elapsedMs, 10 * minute);
  assert.equal(read(19).expiresAt, start + 20 * minute);
  assert.equal(read(20), undefined);
  sample(21, 1, 130);
  assert.equal(read(21), undefined);
});

test('usage rate clears balance or window baselines after top-ups, errors, account changes and resets', () => {
  const { createUsageRateTracker } = require('../src/main/usage-rate');
  const tracker = createUsageRateTracker();
  const provider = { id: 'plan', account: 'original' };
  const start = 10_000_000;
  const read = (at, p = provider) => tracker.rates([p], 300, at).plan;
  const balance = (at, value) => tracker.sample(provider, { ok: true, at, balance: value, currency: 'USD' }, 300, at);
  balance(start, 5);
  balance(start + 60000, 4);
  assert.equal(read(start + 60000).perHour, 60);
  assert.equal(read(start + 60000, { ...provider, account: 'new' }), undefined);
  balance(start + 120000, 9);
  assert.equal(read(start + 120000), undefined);
  balance(start + 180000, 8);
  assert.equal(read(start + 180000).perHour, 60);
  tracker.sample(provider, { ok: false }, 300, start + 240000);
  assert.equal(read(start + 240000), undefined);
  balance(start + 300000, 5);
  assert.equal(read(start + 300000), undefined);

  const windows = (at, daily, weekly, dailyReset) => tracker.sample(provider, {
    ok: true, at, windows: [
      { key: 'secondary', label: 'Weekly', usedPercent: weekly, resetsAt: 30000 },
      { key: 'primary', label: 'Daily', usedPercent: daily, resetsAt: dailyReset },
    ],
  }, 300, at);
  windows(start + 360000, 20, 10, 15000);
  windows(start + 420000, 21, 11, 15002);
  assert.equal(read(start + 420000).label, 'Daily');
  assert.equal(read(start + 420000).perHour, 60);
  windows(start + 480000, 22, 12, 25000);
  assert.equal(read(start + 480000).label, 'Weekly');
});

test('usage rate publishes only releasable samples with an explicit window and shared-source identity', () => {
  const { createUsageRateTracker } = require('../src/main/usage-rate');
  const minute = 60000;
  const start = 1_000_000_000_000;
  const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

  // 本机实际路由形状：ZCode 与 DeepSeek 角色共用 deepseek 源；Cursor 走自己的共享周池。
  const deepseek = { id: 'deepseek', type: 'deepseek', name: 'DeepSeek', enabled: true };
  const cursor = { id: 'cursor', type: 'cursor', name: 'Cursor', enabled: true };
  const tracker = createUsageRateTracker();
  const sample = (provider, minutes, snapshot) => tracker.sample(provider,
    { ok: true, at: start + minutes * minute, ...snapshot }, 300, start + minutes * minute);
  sample(deepseek, 0, { balance: 21.18, currency: 'CNY' });
  sample(deepseek, 5, { balance: 21.14, currency: 'CNY' });
  sample(cursor, 0, { windows: [{ key: 'primary', label: '共享周额度', usedPercent: 40, resetsAt: 9_999_999_999 }] });
  sample(cursor, 5, { windows: [{ key: 'primary', label: '共享周额度', usedPercent: 41, resetsAt: 9_999_999_999 }] });
  const rates = tracker.rates([deepseek, cursor], 300, start + 5 * minute);
  assert.deepEqual(Object.keys(rates).sort(), ['cursor', 'deepseek']);
  close(rates.deepseek.perHour, 0.48);
  assert.equal(rates.deepseek.metricKey, 'balance');
  assert.equal(rates.deepseek.windowMs, 15 * minute, 'observation window is explicit');
  assert.equal(rates.deepseek.elapsedMs, 5 * minute);
  close(rates.cursor.perHour, 12);
  assert.equal(rates.cursor.kind, 'window');
  // 同一额度源只产生一份速率，不按消费该额度的角色/宿主叠加。
  assert.equal(tracker.rates([deepseek], 300, start + 5 * minute).deepseek.perHour, rates.deepseek.perHour);

  // 停用后历史清掉；重新启用要重新等到有效样本，不能沿用旧速率。
  tracker.rates([cursor], 300, start + 5 * minute);
  assert.equal(tracker.rates([deepseek], 300, start + 5 * minute).deepseek, undefined);

  // 不足一分钟的样本对不发布速度（手动连点/时钟毛刺）。
  const fast = createUsageRateTracker();
  const relay = { id: 'relay', type: 'newapi' };
  fast.sample(relay, { ok: true, at: start, balance: 10, currency: 'USD' }, 300, start);
  fast.sample(relay, { ok: true, at: start + 30000, balance: 9.5, currency: 'USD' }, 300, start + 30000);
  assert.equal(fast.rates([relay], 300, start + 30000).relay, undefined);
  fast.sample(relay, { ok: true, at: start + 60000, balance: 9, currency: 'USD' }, 300, start + 60000);
  close(fast.rates([relay], 300, start + 60000).relay.perHour, 60);

  // 本地日志源重复返回同一时间戳时保留已验证区间，速度不应闪没。
  const coarse = createUsageRateTracker();
  const codex = { id: 'codex', type: 'codex' };
  const window = (minutes, usedPercent) => coarse.sample(codex, {
    ok: true, at: start + minutes * minute, source: 'session-log',
    windows: [{ key: 'primary', label: '5小时', usedPercent, resetsAt: 9_999_999_999 }],
  }, 300, start + minutes * minute);
  window(0, 33);
  window(5, 35);
  close(coarse.rates([codex], 300, start + 5 * minute).codex.perHour, 24);
  window(5, 36);
  close(coarse.rates([codex], 300, start + 5 * minute).codex.perHour, 24);
});

test('usage-rate bubble text carries value, unit, source and observation window, and expires', () => {
  const pet = fs.readFileSync(path.join(__dirname, '../src/renderer/pet.js'), 'utf8');
  const from = pet.indexOf('// t059-format-rate:begin');
  const to = pet.indexOf('// t059-format-rate:end');
  assert.ok(from > 0 && to > from, 'formatUsageRate markers missing');
  const ctx = vm.createContext({});
  vm.runInContext(pet.slice(from, to), ctx);
  const format = (rate, source, now, detail = '') => vm.runInContext(
    `formatUsageRate(${JSON.stringify(rate)}, ${JSON.stringify(source)}, ${now}, ${JSON.stringify(detail)})`, ctx);
  const now = 2000 * 60000;
  const money = format({
    kind: 'money', currency: 'CNY', perHour: 0.48, elapsedMs: 5 * 60000,
    expiresAt: now + 60000, lastConsumptionAt: now,
  }, 'DeepSeek', now);
  assert.equal(money.title, 'DeepSeek 消耗速度');
  assert.equal(money.speed, '¥0.48/h');
  assert.equal(money.caption, '近 5 分钟的平均速度');
  assert.deepEqual(JSON.parse(money.text), ['DeepSeek 消耗速度', '¥0.48/h', '近 5 分钟的平均速度']);

  const plan = format({
    kind: 'window', currency: null, perHour: 2.1, label: '共享周额度',
    elapsedMs: 10 * 60000, expiresAt: now + 60000, lastConsumptionAt: now,
  }, 'Cursor', now);
  assert.equal(plan.title, 'Cursor 共享周额度 消耗速度');
  assert.equal(plan.speed, '2.1%/h');
  assert.equal(plan.caption, '近 10 分钟的平均速度');

  const euro = format({
    kind: 'money', currency: 'EUR', perHour: 1.2, elapsedMs: 3 * 60000,
    expiresAt: now + 60000, lastConsumptionAt: now,
  }, 'Relay', now);
  assert.equal(euro.speed, 'EUR 1.2/h', 'unknown currency still carries a unit');

  const relay = format({
    kind: 'money', currency: 'USD', perHour: 141.6, elapsedMs: 5 * 60000,
    expiresAt: now + 60000, lastConsumptionAt: now,
  }, 'Claude 中转 ch…', now, 'chat.ekti.cc');
  assert.equal(relay.caption, 'chat.ekti.cc · 近 5 分钟的平均速度', 'relay host identifies the source');

  // 空闲/过期、无有效样本、单位缺失的旧对象都不出气泡。
  assert.equal(format({ kind: 'money', currency: 'CNY', perHour: 0.48, elapsedMs: 5 * 60000, expiresAt: now, lastConsumptionAt: now }, 'DeepSeek', now), null);
  assert.equal(format({ kind: 'money', currency: 'CNY', perHour: 0, elapsedMs: 5 * 60000, expiresAt: now + 1, lastConsumptionAt: now }, 'DeepSeek', now), null);
  assert.equal(format({ kind: 'money', currency: 'CNY', perHour: NaN, elapsedMs: 5 * 60000, expiresAt: now + 1, lastConsumptionAt: now }, 'DeepSeek', now), null);
  assert.equal(format({ kind: 'money', currency: 'CNY', perHour: 0.48, elapsedMs: 30000, expiresAt: now + 1, lastConsumptionAt: now }, 'DeepSeek', now), null);
  assert.equal(format({ perHour: 0.48, elapsedMs: 5 * 60000, expiresAt: now + 1, lastConsumptionAt: now }, 'DeepSeek', now), null);
});

test('0011 quota reads the current desktop login and combines eligible dollar amounts', async (t) => {
  const { fetchSnapshot } = require('../src/main/providers/codeswitch0011');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-0011-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const config = path.join(home, '.code-switch');
  fs.mkdirSync(config);
  const authFile = path.join(config, 'auth.json');
  const provider = { id: 'claude-0011', type: 'custom', name: '0011', baseUrl: 'https://example.com' };

  const missing = await fetchSnapshot(provider, { home, fetch: () => assert.fail('unexpected request') });
  assert.match(missing.error, /请先登录/);

  const data = {
    total_amount: '35',
    total_used_amount: '10',
    total_daily_limit_amount: '20',
    today_used_amount: '8',
    recharge_available_amount: '3',
    total_available: 999999,
    subscription_expired_at: new Date(Date.now() + 60000).toISOString(),
  };
  let token;
  const fetch = async (url, options) => {
    assert.equal(url, 'https://api.wildai.net/aicoding0011/xapi/orders/total_tokens');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.accesstoken, token);
    assert.equal(options.headers.clienttype, '1');
    return { ok: true, json: async () => ({ code: 0, data }) };
  };
  token = 'first-fixture-login';
  fs.writeFileSync(authFile, JSON.stringify({ user_info: { token } }));
  const funded = await fetchSnapshot(provider, { home, fetch });
  assert.equal(funded.ok, true);
  assert.equal(funded.currency, 'USD');
  assert.equal(funded.balance, 15);

  token = 'updated-fixture-login';
  fs.writeFileSync(authFile, JSON.stringify({ user_info: { token } }));
  data.recharge_available_amount = '0';
  const subscription = await fetchSnapshot(provider, { home, fetch });
  assert.equal(subscription.balance, 12);
  assert.equal(subscription.usedTotal, 10);

  data.subscription_expired_at = '2000-01-01T00:00:00Z';
  data.recharge_available_amount = '3';
  const expired = await fetchSnapshot(provider, { home, fetch });
  assert.equal(expired.balance, 3);
  assert.equal(expired.usedTotal, undefined);

  const unauthenticated = await fetchSnapshot(provider, {
    home,
    fetch: async () => ({ ok: false, status: 401 }),
  });
  assert.equal(unauthenticated.ok, false);
  assert.match(unauthenticated.error, /登录已过期/);

  const failed = await fetchSnapshot(provider, {
    home,
    fetch: async () => { throw new Error(token); },
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.error, '0011 额度查询失败');
});

test('component catalog keeps base-only runtime without model or handoff roots', () => {
  const components = require('../src/main/components');
  const { defaultConfig } = require('../src/main/config');
  const roots = components.componentRoots({ packaged: false, sourceRoot: path.join(__dirname, '..'), userData: os.tmpdir(), resources: '', version: '0.0.0' });
  const status = components.describeComponents(roots, defaultConfig(), false);
  assert.equal(status.modelApi.installed, true, 'dev tree ships model extension sources');
  assert.equal(status.handoff.installed, true, 'dev tree ships handoff extension sources');
  assert.equal(status.modelApi.available, false);
  assert.equal(status.handoff.available, false);
  assert.equal(status.pm.available, false);
  assert.equal(components.modelKey(defaultConfig()), '');
});

test('acceptance deliverable bridge rejects traversal, streams and non-http protocols', async () => {
  const components = require('../src/main/components');
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-deliv-repo-'));
  const inside = path.join(repo, 'docs', 'note.md');
  const outside = path.join(os.tmpdir(), 'aipet-deliv-out', 'leak.md');
  fs.mkdirSync(path.dirname(inside), { recursive: true });
  fs.writeFileSync(inside, '# ok');
  fs.mkdirSync(path.dirname(outside), { recursive: true });
  fs.writeFileSync(outside, 'secret');
  try {
    assert.equal(await components.resolveDeliverable(repo, 'docs/note.md'), inside);
    assert.equal(await components.resolveDeliverable(repo, '../' + path.basename(outside)), '');
    assert.equal(await components.resolveDeliverable(repo, 'docs/note.md:alt'), '');
    assert.equal(components.resolveDeliverableUrl('file:///etc/passwd'), '');
    assert.equal(components.resolveDeliverableUrl('https://example.com/a.md'), 'https://example.com/a.md');
    const opened = [];
    assert.equal(await components.openDeliverable({
      project: repo, value: 'javascript:alert(1)',
      shell: { openExternal: (u) => { opened.push(u); }, openPath: () => '' },
    }), false);
    assert.deepEqual(opened, []);
    assert.equal(await components.openDeliverable({
      project: repo, value: 'docs/note.md',
      shell: { openExternal: () => {}, openPath: (p) => { opened.push(p); return ''; } },
    }), true);
    assert.deepEqual(opened, [inside]);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(path.dirname(outside), { recursive: true, force: true });
  }
});

test('launcher resume path stays optional without handoff-return on disk', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/launcher.js'), 'utf8');
  assert.match(source, /resumeSupport\s*\|\|\s*\(fs\.existsSync\(path\.join\(__dirname, 'handoff-return\.js'\)\)/);
  assert.match(source, /toWslPath/);
});

test('brand uses Spectretta display while preserving legacy userData folder', () => {
  const EDITION = require('../src/main/edition');
  assert.equal(EDITION.name, 'Spectretta');
  assert.equal(EDITION.oldName, 'AI 桌宠');
  assert.equal(EDITION.id, 'com.akane503.aipet');
  const main = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  assert.match(main, /EDITION\.oldName/);
  assert.match(main, /function canUseModelApi\(\)/);
  assert.match(main, /components\.acceptanceCard/);
  assert.match(main, /components\.openDeliverable/);
});

test('legacy config migration preserves handoff preference but not model without credentials', () => {
  const components = require('../src/main/components');
  const raw = { features: { handoff: true }, quips: { enabled: false } };
  const merged = components.applyComponentMigration({
    components: { modelApi: false, handoff: false, pm: false },
    features: { handoff: true },
  }, raw);
  assert.equal(merged.components.handoff, true);
  assert.equal(merged.components.modelApi, false);
  assert.equal(merged.features.handoff, true);
});

/* ---------- T-058：Harness 观察模型 / 同模型多 Harness / HY 立绘登记 ---------- */

test('harness model reads the latest DSH session model without inventing one', (t) => {
  const harnessModel = require('../src/main/harness-model');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-dsh-model-'));
  t.after(() => { harnessModel.clearCache(); fs.rmSync(home, { recursive: true, force: true }); });
  const root = path.join(home, 'project');
  const dir = path.join(home, '.dsh', 'sessions', harnessModel.sessionDirName(root), 'session-fixture');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'session.v4.jsonl');
  const write = (models) => fs.writeFileSync(file, [
    { type: 'session', data: { cwd: root } },
    ...models.map((model, i) => ({ type: 'assistant/message', data: { message: { source: { kind: 'model', model, provider: 'deepseek-official' } } }, time: 1000 + i })),
  ].map(JSON.stringify).join('\n') + '\n');
  write(['deepseek-chat', 'deepseek-flash']);
  harnessModel.clearCache();
  const first = harnessModel.read({ harness: 'dsh', projectRoot: root, home, now: Date.now() });
  assert.equal(first.model, 'deepseek-flash');
  assert.equal(first.character, 'deepseek');
  assert.equal(first.source, 'dsh-session');
  assert.equal(first.label, 'DeepSeek Flash');

  // 同一 Harness 切模型：最新一条 assistant 消息决定角色，不是宿主默认。
  write(['deepseek-flash', 'hunyuan-turbo']);
  harnessModel.clearCache();
  const switched = harnessModel.read({ harness: 'dsh', projectRoot: root, home, now: Date.now() });
  assert.equal(switched.model, 'hunyuan-turbo');
  assert.equal(switched.character, 'hy');
  assert.equal(switched.label, 'Hunyuan Turbo');

  // 读不到就是未知；applyHosts 显式写未知而不是拿 host.model 冒充观察模型。
  fs.rmSync(dir, { recursive: true, force: true });
  harnessModel.clearCache();
  assert.equal(harnessModel.read({ harness: 'dsh', projectRoot: root, home, now: Date.now() }), null);
  const [host] = harnessModel.applyHosts([{ host: 'dsh', label: 'DSH', character: 'deepseek', model: 'deepseek' }], []);
  assert.equal(host.harness, 'dsh');
  assert.equal(host.harnessModel, 'deepseek');
  assert.equal(host.observedModel, '');
  assert.equal(host.observedModelLabel, '未知');
  assert.equal(host.character, 'deepseek', '没有观察证据时保留 Harness 自己的兜底头像');
});

test('harness model parses Claude and Codex transcript model switches', () => {
  const harnessModel = require('../src/main/harness-model');
  assert.deepEqual(harnessModel.modelOfClaude([
    { type: 'attachment', attachment: { type: 'model', identity: { modelId: 'claude-opus-5' } } },
    { type: 'api-request', params: { model: 'claude-sonnet-4' } },
  ]), { model: 'claude-sonnet-4' });
  assert.deepEqual(harnessModel.modelOfCodex([
    { type: 'session_meta', payload: { cwd: 'D:/p' } },
    { type: 'turn_context', payload: { cwd: 'D:/p', model: 'gpt-6.2-sol' } },
    { type: 'turn_context', payload: { cwd: 'D:/p', model: 'glm-5' } },
  ]), { model: 'glm-5', cwd: 'D:/p' });
});

test('watch rail keeps harness, observed model and quota source separate for the same model', () => {
  const charrail = require('../src/main/charrail');
  const now = Date.parse('2026-12-02T10:00:00.000Z');
  const ticket = (id, host) => ({
    id, source: 'pm', host, character: 'deepseek', title: id, lane: 'working',
    hostLabel: host, lastActivityAt: new Date(now - 60000).toISOString(), run: { running: true, idleSec: 60 },
  });
  const radar = {
    generatedAt: new Date(now).toISOString(),
    project: { name: 'ai-pet' },
    lanes: [{ key: 'working', label: '进行中', items: [ticket('T-A', 'dsh'), ticket('T-B', 'zcode')] }],
    live: [],
    hosts: [
      { host: 'dsh', label: 'DSH', character: 'deepseek', provider: 'deepseek', state: 'ok', headroom: 0.8,
        model: 'deepseek-chat', harnessModel: 'deepseek-chat', observedModel: 'deepseek-flash',
        observedModelLabel: 'DeepSeek Flash', observedModelSource: 'dsh-session', observedAt: new Date(now - 60000).toISOString() },
      { host: 'zcode', label: 'ZCode', character: 'deepseek', provider: 'deepseek', state: 'ok', headroom: 0.5,
        model: 'GLM-5', harnessModel: 'GLM-5', observedModel: 'deepseek-flash', observedModelLabel: 'DeepSeek Flash',
        observedModelSource: 'zcode-db', observedAt: new Date(now - 60000).toISOString() },
    ],
  };
  const model = charrail.buildRail({ radar, now, currentHost: 'dsh', sourceLabels: { deepseek: 'DeepSeek 官方' } });
  assert.equal(model.entries.length, 2, '两个 Harness 各自一条');
  const dsh = model.entries.find((entry) => entry.host === 'dsh');
  const zcode = model.entries.find((entry) => entry.host === 'zcode');
  assert.equal(dsh.harnessLabel, 'DSH');
  assert.equal(dsh.observedModel, 'deepseek-flash');
  assert.equal(dsh.quota.model, 'deepseek-flash');
  assert.equal(dsh.quota.harnessModel, 'deepseek-chat');
  assert.equal(dsh.quota.sourceLabel, 'DeepSeek 官方');
  assert.equal(dsh.session, '');
  assert.equal(zcode.harnessLabel, 'ZCode');
  assert.equal(zcode.observedModel, 'deepseek-flash');
  assert.equal(zcode.quota.harnessModel, 'GLM-5');
  // 召唤花名册按角色合并成一张头像，但保留两家 Harness 的独立字段。
  const deepseek = model.roster.filter((entry) => entry.character === 'deepseek');
  assert.equal(deepseek.length, 1);
  assert.equal(deepseek[0].harnesses.length, 2);
  assert.deepEqual(deepseek[0].harnesses.map((item) => item.harnessLabel), ['DSH', 'ZCode']);
  assert.ok(deepseek[0].harnesses.every((item) => item.observedModel === 'deepseek-flash'));
  assert.ok(deepseek[0].harnesses.every((item) => item.quotaSourceLabel === 'DeepSeek 官方'));
});

test('portrait resolver covers HY and other approved portraits without a static whitelist', () => {
  const charrailSource = fs.readFileSync(path.join(__dirname, '../src/renderer/charrail.js'), 'utf8');
  const treeSource = fs.readFileSync(path.join(__dirname, '../src/renderer/module-tree-view.js'), 'utf8');
  for (const source of [charrailSource, treeSource]) {
    assert.match(source, /FACE_FILE|CHARS/);
    assert.match(source, /a-z0-9_-/i);
    assert.doesNotMatch(source, /hy:\s*'hy'/, '新立绘不再需要逐张登记');
  }
  assert.match(charrailSource, /model\.characterImages/);
  assert.match(charrailSource, /addEventListener\('load'[\s\S]*?delete node\.dataset\.mono/);
  assert.match(charrailSource, /addEventListener\('error'[\s\S]*?node\.dataset\.mono = '1'/);
});


test('exclusive harnesses keep only official sources while open hosts may use API routes', () => {
  const main = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const providers = [
    { id: 'kimi-local', type: 'kimi', enabled: true, character: 'kimi' },
    { id: 'kimi-api', type: 'moonshot', enabled: true, character: 'kimi' },
    { id: 'codex-app', type: 'codex', enabled: true, character: 'codex' },
    { id: 'deepseek-app', type: 'deepseek', enabled: true, character: 'deepseek' },
    { id: 'relay', type: 'newapi', enabled: true, character: 'codex' },
    { id: 'cursor', type: 'cursor', enabled: true, character: 'claude' },
    { id: 'zhipu-app', type: 'zhipu', enabled: true, character: 'zcode' },
  ];
  const active = (character, focused, foregroundTool) => {
    const ctx = vm.createContext({
      enabledProviders: () => providers, mascotOf: (id) => id,
      quotaRoutes: {}, focusedQuotaRoute: () => focused,
      foreground: { tool: foregroundTool }, currentCharacter: character,
      lastActivity: { details: {} }, harnessKind,
    });
    vm.runInContext(main.slice(main.indexOf('function activeProviderIds('), main.indexOf('// ---------- 台词生成')), ctx);
    return Array.from(vm.runInContext('activeProviderIds()', ctx));
  };
  assert.deepEqual(active('kimi', null, 'kimi'), ['kimi-local'], 'Kimi Work 不因角色相同挂 Kimi API');
  assert.deepEqual(active('codex', null, 'codex'), ['codex-app'], 'Codex 不因同角色挂 DeepSeek');
  assert.deepEqual(active('codex', { tool: 'codex', mode: 'matched', id: 'relay' }, 'codex'),
    ['relay'], '当前中转账号独占该工具的额度归属');
  assert.deepEqual(active('zcode', { tool: 'zcode', mode: 'matched', id: 'kimi-api' }, 'zcode'),
    ['kimi-api'], '通用 ZCode 可以接 Kimi API');
  assert.deepEqual(active('zcode', { tool: 'zcode', mode: 'manual' }, 'zcode'),
    ['zhipu-app'], '通用 ZCode 保留自己的官方计划');
  assert.deepEqual(active('claude', null, 'cursor'), ['cursor'],
    'Cursor 排他：不把同角色 Claude 源算成 Cursor 额度');
});

test('ZCode foreground uses the actual model portrait but keeps ZCode as the launch target', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const pushes = [];
  const ctx = vm.createContext({
    foreground: {}, recent: {}, currentCharacter: 'zcode', currentLaunchTarget: 'zcode',
    knownAgentWins: null, lastAgentWin: null,
    winsnap: {
      foregroundWindow: () => ({ hwnd: 'zcode-win', processName: 'ZCode.exe', title: 'ZCode' }),
      titledWindows: () => [],
    },
    updatePetFullscreenVisibility: () => {}, ownHwnd: () => 'pet',
    activity: { routeForWindow: () => 'zcode', characterForWindow: () => 'zcode', isBrowserWindow: () => false },
    agents: () => [{ id: 'zcode', name: 'ZCode' }],
    agentModel: { info: () => null },
    quotaProjectRoot: () => '', hostModel: { latest: () => ({ character: 'kimi', label: 'ZCode · Kimi K3', modelId: 'kimi-k3' }) },
    config: { data: {} }, quotaRoutes: {},
    observeCodexCompletion: () => 0, displayedClaudeSignin: false,
    currentPortraitState: () => null, portraitOnly: () => false,
    resolveCharacter: () => 'kimi',
    charRailEnabled: () => false, sendCharRailActive: () => {},
    pushData: () => pushes.push(1),
    lastActivity: { details: {} },
    log: (_tag, error) => { throw new Error(error); },
  });
  vm.runInContext(source.slice(source.indexOf('function characterFocus('), source.indexOf('function claudeCredentialRevision(')), ctx);
  vm.runInContext(source.slice(source.indexOf('function checkWindows('), source.indexOf('// ---------- 渲染进程通信')), ctx);
  vm.runInContext('checkWindows()', ctx);
  // 立绘/标题跟随实际模型，前台工具与额度归属仍是 ZCode。
  assert.equal(ctx.foreground.character, 'kimi');
  assert.equal(ctx.foreground.label, 'ZCode · Kimi K3');
  assert.equal(ctx.foreground.tool, 'zcode');
  assert.equal(ctx.foreground.quotaTool, 'zcode');
  assert.equal(ctx.recent.character, 'kimi');
  assert.equal(ctx.recent.label, 'ZCode · Kimi K3');
  assert.equal(ctx.recent.tool, 'zcode');
  assert.equal(vm.runInContext('launchCharacterFor("kimi")', ctx), 'zcode',
    '画的是 Kimi 娘，点击仍然启动 ZCode，不能变成 Kimi Work');
  assert.equal(vm.runInContext('launchCharacterFor("zcode")', ctx), 'zcode');
  assert.equal(ctx.currentLaunchTarget, 'zcode');
  assert.ok(pushes.length >= 1);
});

test('Kimi Work bubble shows official-only quota and never falls back to Kimi API', () => {
  const pet = fs.readFileSync(path.join(__dirname, '../src/renderer/pet.js'), 'utf8');
  const providers = [
    { id: 'kimi-api', type: 'moonshot', name: 'Kimi API', character: 'kimi', enabled: true },
    { id: 'kimi-local', type: 'kimi', name: 'Kimi', character: 'kimi', enabled: true },
  ];
  const pagesFor = (snapshots, activeProviders) => {
    const data = {
      config: { providers }, snapshots, ledgers: {},
      quotaProviderIds: providers.map((p) => p.id), activeProviders,
      currentHarness: { host: 'kimi', kind: 'exclusive', label: 'Kimi Work' },
      providerFamilies: { kimi: 'harness', moonshot: 'api' },
      quotaRoute: null,
    };
    const ctx = vm.createContext({
      data, character: 'kimi', fmtMoney: (v) => '¥' + v, fmtLeft: () => '',
      window: { PetUsage: require('../src/shared/usage') },
    });
    vm.runInContext(pet.slice(pet.indexOf('  function quotaProviders('), pet.indexOf('  function updatePortrait(')), ctx);
    vm.runInContext(pet.slice(pet.indexOf('  function amountStyle('), pet.indexOf('  function randomLines(')), ctx);
    return JSON.parse(vm.runInContext('JSON.stringify(buildPages().map((p) => p.lines.map((l) => l.t)))', ctx));
  };
  // 官方源读不到时写「官方额度不可读」，绝不拿同角色 Kimi API 余额冒充。
  const unreadable = pagesFor({
    'kimi-local': { ok: false, error: '无权读取会员额度' },
    'kimi-api': { ok: true, balance: 20, currency: 'CNY' },
  }, ['kimi-local']);
  assert.deepEqual(unreadable, [['官方额度不可读']]);
  assert.ok(!JSON.stringify(unreadable).includes('Kimi API'));

  // activeProviders 为空时也不能靠「同角色」兜底把 Kimi API 拉进来。
  const none = pagesFor({ 'kimi-api': { ok: true, balance: 20, currency: 'CNY' } }, []);
  assert.deepEqual(none, [['还没有额度记录']]);
  assert.ok(!JSON.stringify(none).includes('Kimi API'));
});

test('default config keeps an empty project lock and project targeting stays automatic', (t) => {
  const { defaultConfig } = require('../src/main/config');
  const { resolveProject, MAX_AGE_MS } = require('../src/main/project-target');
  const config = defaultConfig();
  assert.equal(Object.hasOwn(config, 'projectLock'), true);
  assert.equal(config.projectLock, '', '默认自动跟随，不能预置锁定');
  assert.equal(typeof config.projectLock, 'string');

  // resolveProject 行为不变：两个新鲜项目选更近输入，陈旧候选不抢。
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-project-default-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const older = path.join(root, 'older');
  const newer = path.join(root, 'newer');
  fs.mkdirSync(path.join(older, '.team'), { recursive: true });
  fs.mkdirSync(path.join(newer, '.team'), { recursive: true });
  const now = Date.now();
  const picked = resolveProject([
    { kind: 'claude', project: older, at: now - 5 * 60e3 },
    { kind: 'zcode', project: newer, at: now - 60e3 },
  ], { now });
  assert.equal(picked.project.project, newer);
  assert.equal(picked.project.kind, 'zcode');
  const stale = resolveProject([{ kind: 'zcode', project: newer, at: now - MAX_AGE_MS - 60e3 }], { now });
  assert.equal(stale.project, null);
  assert.equal(stale.stale.project, newer);
});

test('projectLock survives a config reload and an explicit unlock clears it', (t) => {
  const { JsonStore, defaultConfig } = require('../src/main/config');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-project-lock-store-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'config.json');
  const first = new JsonStore(file, defaultConfig);
  first.load();
  assert.equal(first.data.projectLock, '', '全新配置未锁定');
  first.data.projectLock = path.join(dir, 'fixture-project');
  assert.equal(first.save(), true);

  // 重启 = 新 JsonStore 再 load；锁定路径必须保留。
  const second = new JsonStore(file, defaultConfig);
  second.load();
  assert.equal(second.data.projectLock, path.join(dir, 'fixture-project'), '重启后锁定仍在');
  second.data.projectLock = '';
  assert.equal(second.save(), true);
  const third = new JsonStore(file, defaultConfig);
  third.load();
  assert.equal(third.data.projectLock, '', '解除锁定后重启保持自动');
});

test('MiniMax M Plan windows use remaining counts and surface base_resp errors', async () => {
  const minimax = require('../src/main/providers/minimax');
  const plan = minimax.parsePlan({
    base_resp: { status_code: 0, status_msg: '' },
    model_remains: [{
      model_name: 'MiniMax-M4',
      current_interval_total_count: 1000,
      // usage_count 是「剩余」而不是已用；percent 字段直接给剩余百分比。
      current_interval_usage_count: 400,
      current_interval_remaining_percent: 80,
      current_weekly_total_count: 5000,
      current_weekly_usage_count: 2000,
      current_weekly_remaining_percent: 40,
      start_time: 1759990000000,
      end_time: 1760000000000,
      remains_time: 3600,
    }],
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.plan, 'MiniMax-M4');
  assert.deepEqual(plan.windows.map((w) => ({ key: w.key, label: w.label, usedPercent: w.usedPercent, resetsAt: w.resetsAt })), [
    { key: '5h', label: '5小时', usedPercent: 20, resetsAt: 1760000000 },
    { key: 'weekly', label: '每周', usedPercent: 60, resetsAt: 1760000000 },
  ]);
  assert.equal(plan.fraction, 0.4, 'fraction 取最差窗口的剩余比例');

  // 没有 percent 时按 remaining 语义换算已用：total 1000、剩 250 → 已用 75%；没有 weekly 字段就不加窗口。
  const counts = minimax.parsePlan({ model_remains: [{ model_name: 'MiniMax-M3', current_interval_total_count: 1000, current_interval_usage_count: 250 }] });
  assert.equal(counts.ok, true);
  assert.equal(counts.windows.length, 1);
  assert.equal(counts.windows[0].usedPercent, 75);
  assert.equal(counts.windows[0].resetsAt, null);
  assert.equal(counts.fraction, 0.25);

  // T-081：total_count=0 时接口没有真实剩余量，remaining 必须是 null，不能显示「剩 0」。
  const zero = minimax.parsePlan({
    base_resp: { status_code: 0 },
    model_remains: [{
      model_name: 'MiniMax-M4',
      current_interval_total_count: 0,
      current_interval_usage_count: 0,
      current_interval_remaining_percent: 100,
      current_weekly_total_count: 0,
      current_weekly_usage_count: 0,
      current_weekly_remaining_percent: 93,
      end_time: 1760000000000,
    }],
  });
  assert.equal(zero.ok, true);
  assert.deepEqual(zero.windows.map((w) => ({ key: w.key, total: w.total, remaining: w.remaining, usedPercent: w.usedPercent })), [
    { key: '5h', total: 0, remaining: null, usedPercent: 0 },
    { key: 'weekly', total: 0, remaining: null, usedPercent: 7 },
  ]);
  assert.ok(Math.abs(zero.fraction - 0.93) < 1e-9, 'fraction 按每周剩余 93% 计算');

  assert.equal(minimax.parsePlan({ base_resp: { status_code: 2062, status_msg: 'no active token plan subscription' } }).error,
    '该 Key 没有活跃的 M Plan 订阅；积分余额需在 MiniMax 控制台查看');
  assert.equal(minimax.parsePlan({ base_resp: { status_code: 2049 } }).error, 'MiniMax API Key 无效');
  assert.match(minimax.parsePlan({ base_resp: { status_code: 1004, status_msg: 'unauthorized' } }).error, /MiniMax 额度接口：unauthorized/);
  assert.match(minimax.parsePlan({ base_resp: { status_code: 0 }, model_remains: [] }).error, /缺少 model_remains/);

  // HTTP 200 + 2062：无订阅时按手填积分兜底；没填则如实报错。
  const planImpl = mockedModule('src/main/providers/minimax.js', {
    '../http': httpMock(async () => response({ base_resp: { status_code: 2062, status_msg: 'no active token plan subscription' } })),
  });
  const manual = await planImpl.fetchSnapshot({ id: 'minimax-plan', type: 'minimax', name: 'MiniMax M Plan', auth: 'plan', apiKey: 'sk-cp-test', manualCredits: 1234 });
  assert.equal(manual.ok, true);
  assert.equal(manual.kind, 'window');
  assert.equal(manual.manual, true);
  assert.equal(manual.credits, 1234);
  assert.equal(manual.balance, 1234);
  assert.equal(manual.currency, '积分');
  assert.deepEqual(Array.from(manual.lines), ['积分余额（手填） 1234', 'M Plan 订阅不可查询（积分包/已到期）']);
  const missing = await planImpl.fetchSnapshot({ apiKey: 'sk-cp-test' });
  assert.equal(missing.ok, false);
  assert.equal(missing.error, '该 Key 没有活跃的 M Plan 订阅；积分余额需在 MiniMax 控制台查看');

  const okImpl = mockedModule('src/main/providers/minimax.js', {
    '../http': httpMock(async (url) => url.endsWith('/v1/token_plan/remains')
      ? response({
        base_resp: { status_code: 0 },
        model_remains: [{
          model_name: 'MiniMax-M4',
          current_interval_total_count: 100,
          current_interval_usage_count: 100,
          current_interval_remaining_percent: 100,
          current_weekly_total_count: 1000,
          current_weekly_usage_count: 750,
          current_weekly_remaining_percent: 75,
          end_time: 1760000000000,
        }],
      })
      : response({}, false, 404)),
  });
  const active = await okImpl.fetchSnapshot({ apiKey: 'sk-cp-test', baseUrl: 'https://www.minimax.cn/v1' });
  assert.equal(active.ok, true);
  assert.equal(active.plan, 'MiniMax-M4');
  assert.equal(active.windows.length, 2);
  assert.match(active.lines[0], /MiniMax M Plan · MiniMax-M4/);
  assert.match(active.lines[1], /5小时剩余 100%/);
  assert.match(active.lines[2], /每周剩余 75%/);
  assert.equal(active.fraction, 0.75);

  // T-081：真实套餐响应 total_count=0，lines 只能给百分比，不能出现「剩 0」。
  const zeroImpl = mockedModule('src/main/providers/minimax.js', {
    '../http': httpMock(async (url) => url.endsWith('/v1/token_plan/remains')
      ? response({
        base_resp: { status_code: 0 },
        model_remains: [{
          model_name: 'MiniMax-M4',
          current_interval_total_count: 0,
          current_interval_usage_count: 0,
          current_interval_remaining_percent: 100,
          current_weekly_total_count: 0,
          current_weekly_usage_count: 0,
          current_weekly_remaining_percent: 93,
          end_time: 1760000000000,
        }],
      })
      : response({}, false, 404)),
  });
  const zeroSnap = await zeroImpl.fetchSnapshot({ apiKey: 'sk-cp-test', baseUrl: 'https://www.minimax.cn' });
  assert.equal(zeroSnap.ok, true);
  assert.deepEqual(Array.from(zeroSnap.windows, (w) => w.remaining), [null, null]);
  assert.ok(zeroSnap.lines.every((line) => !line.includes('剩 0')), '百分比行不能出现「剩 0」：' + zeroSnap.lines.join(' / '));
  assert.match(zeroSnap.lines[1], /5小时剩余 100%/);
  assert.match(zeroSnap.lines[2], /每周剩余 93%/);
});

test('MiniMax API wallet parses available balance and respects base_resp errors', async () => {
  const minimax = require('../src/main/providers/minimax');
  assert.deepEqual(minimax.parseWallet({ available_amount: 61.5, cash_balance: 50, voucher_balance: 11.5, credit_balance: 0 }), {
    ok: true, currency: 'CNY', balance: 61.5, available: 61.5, cash: 50, voucher: 11.5, credit: 0,
  });
  assert.deepEqual(minimax.parseWallet({ data: { available_amount: '0.00', cash_balance: '0.00', voucher_balance: '0.00', credit_balance: '0.00' } }), {
    ok: true, currency: 'CNY', balance: 0, available: 0, cash: 0, voucher: 0, credit: 0,
  });
  assert.equal(minimax.parseWallet({ available_amount: null }).ok, false);
  assert.match(minimax.parseWallet({ base_resp: { status_code: 1004, status_msg: 'unauthorized' } }).error, /余额接口：unauthorized/);
  assert.equal(minimax.parseWallet({ base_resp: { status_code: 2049 } }).error, 'MiniMax API Key 无效');

  // 按量 Key 即使余额全是 0 也是有效结果，不能当成“无数据”。
  const walletImpl = mockedModule('src/main/providers/minimax.js', {
    '../http': httpMock(async (url) => {
      if (!url.endsWith('/account/query_balance')) return response({}, false, 404);
      return response({ base_resp: { status_code: 0 }, available_amount: 12.5, cash_balance: 10, voucher_balance: 2.5, credit_balance: 0 });
    }),
  });
  const snap = await walletImpl.fetchSnapshot({ id: 'minimax-api', type: 'minimax', name: 'MiniMax API', auth: 'api', apiKey: 'ak-test', baseUrl: 'https://api.minimax.cn' });
  assert.equal(snap.ok, true);
  assert.equal(snap.kind, 'balance');
  assert.equal(snap.currency, 'CNY');
  assert.equal(snap.balance, 12.5);
  assert.equal(snap.toppedUp, 10);
  assert.equal(snap.granted, 2.5);
  assert.equal(snap.lines[0], 'MiniMax 余额 ¥12.50');
  assert.match(snap.lines[1], /其中赠送 ¥2\.50/);

  // manager 实测的同一账户钱包：plan 与 api 两个 Key 都返回 available/voucher ¥11.31。
  const liveImpl = mockedModule('src/main/providers/minimax.js', {
    '../http': httpMock(async () => response({
      base_resp: { status_code: 0 }, available_amount: 11.31, cash_balance: 0, voucher_balance: 11.31, credit_balance: 0,
    })),
  });
  const live = await liveImpl.fetchSnapshot({ apiKey: 'sk-api-test', auth: 'api' });
  assert.equal(live.ok, true);
  assert.equal(live.balance, 11.31);
  assert.equal(live.granted, 11.31);
  assert.equal(live.lines[0], 'MiniMax 余额 ¥11.31');

  const zeroImpl = mockedModule('src/main/providers/minimax.js', {
    '../http': httpMock(async () => response({ base_resp: { status_code: 0 }, available_amount: '0.00', cash_balance: '0.00', voucher_balance: '0.00', credit_balance: '0.00' })),
  });
  const zero = await zeroImpl.fetchSnapshot({ apiKey: 'ak-test', auth: 'api' });
  assert.equal(zero.ok, true);
  assert.equal(zero.balance, 0);
  assert.equal(zero.lines[0], 'MiniMax 余额 ¥0.00');

  // 没有显式 auth 时：sk-cp- 是订阅，api.* 地址是按量，其余按订阅。
  assert.equal(minimax.resolveAuth({ apiKey: 'sk-cp-x' }), 'plan');
  assert.equal(minimax.resolveAuth({ apiKey: 'ak-x', baseUrl: 'https://api.minimax.cn' }), 'api');
  assert.equal(minimax.resolveAuth({}), 'plan');
});

test('ZCode MiniMax keys detect plan/api endpoints and seed providers idempotently', (t) => {
  const minimax = require('../src/main/providers/minimax');
  assert.deepEqual(minimax.detectFromZcode({ home: path.join(os.tmpdir(), 'aipet-missing-minimax-' + Date.now()) }), []);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-minimax-seed-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const writeRules = (rules) => {
    const file = path.join(home, '.zcode', 'v2', 'provider_config.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ config: { providerConfigRules: { providerRules: rules } } }));
  };
  const rule = (id, apiKey = 'test-key', providerName = id) => ({
    providerId: id, templateId: id, providerName, config: { access: { type: 'api', apiKey } },
  });

  // CN 订阅：-cn 或中文 providerName 都走 minimax.cn；中间的其它 provider 不能被误认。
  writeRules([{ providerId: 'superahhilai', config: { access: { apiKey: 'relay-test-key' } } },
    rule('minimax-m-plan-cn', 'sk-cp-cn', 'MiniMax M Plan（中国）')]);
  assert.deepEqual(minimax.detectFromZcode({ home }), [{
    auth: 'plan', baseUrl: 'https://www.minimax.cn', apiKey: 'sk-cp-cn',
    templateId: 'minimax-m-plan-cn', from: 'ZCode MiniMax',
  }]);
  writeRules([rule('minimax-m-plan', 'sk-cp-intl', 'MiniMax M Plan')]);
  assert.equal(minimax.detectFromZcode({ home })[0].baseUrl, 'https://www.minimax.io');
  writeRules([rule('minimax-m-plan-intl', 'sk-cp-intl', 'MiniMax M Plan (International)')]);
  assert.equal(minimax.detectFromZcode({ home })[0].baseUrl, 'https://www.minimax.io');
  // 普通 minimax 规则 → 按量钱包端点，auth api。
  writeRules([rule('minimax', 'sk-api-test', 'MiniMax')]);
  assert.deepEqual(minimax.detectFromZcode({ home }), [{
    auth: 'api', baseUrl: 'https://api.minimax.cn', apiKey: 'sk-api-test',
    templateId: 'minimax', from: 'ZCode MiniMax',
  }]);
  // 两条规则都返回；同一 auth+Key 的重复规则去重。
  writeRules([
    rule('minimax-m-plan-cn', 'sk-cp-cn', 'MiniMax M Plan（中国）'),
    rule('minimax', 'sk-api-test', 'MiniMax'),
    rule('minimax', 'sk-api-test', 'MiniMax duplicate'),
  ]);
  const both = minimax.detectFromZcode({ home });
  assert.equal(both.length, 2);
  assert.deepEqual(both.map((x) => x.auth), ['plan', 'api']);
  assert.deepEqual(both.map((x) => x.baseUrl), ['https://www.minimax.cn', 'https://api.minimax.cn']);
  // 没 Key 跳过；文件缺失返回空数组。
  writeRules([rule('minimax-m-plan-cn', '')]);
  assert.deepEqual(minimax.detectFromZcode({ home }), []);
  fs.rmSync(path.join(home, '.zcode'), { recursive: true, force: true });
  assert.deepEqual(minimax.detectFromZcode({ home }), []);

  const detected = { auth: 'plan', baseUrl: 'https://www.minimax.cn', apiKey: 'sk-cp-test' };
  const list = [];
  assert.equal(minimax.seedProvider(list, detected), true);
  assert.deepEqual(list, [{
    id: 'minimax-plan', type: 'minimax', name: 'MiniMax M Plan', enabled: true, character: 'minimax',
    auth: 'plan', baseUrl: 'https://www.minimax.cn', apiKey: 'sk-cp-test', warnPercent: 90, lowBalance: undefined,
  }]);
  assert.equal(minimax.seedProvider(list, detected), false, '幂等：已有带 Key 的源不再改动');
  assert.equal(list.length, 1);

  // 两条规则（plan + api）→ 两个源都补种并启用，用户可在设置里停用其中一个。
  const bothDetected = [
    { auth: 'plan', baseUrl: 'https://www.minimax.cn', apiKey: 'sk-cp-test' },
    { auth: 'api', baseUrl: 'https://api.minimax.cn', apiKey: 'sk-api-test' },
  ];
  const seededBoth = [];
  assert.equal(minimax.seedProvider(seededBoth, bothDetected), true);
  assert.deepEqual(seededBoth.map((p) => ({ id: p.id, enabled: p.enabled, auth: p.auth, apiKey: p.apiKey })), [
    { id: 'minimax-plan', enabled: true, auth: 'plan', apiKey: 'sk-cp-test' },
    { id: 'minimax-api', enabled: true, auth: 'api', apiKey: 'sk-api-test' },
  ]);
  assert.equal(minimax.seedProvider(seededBoth, bothDetected), false, '两个源都已有 Key 时完全不动');

  // 默认 plan 模板 + api 规则：模板补 Key 并启用，api 新建启用。
  const defaultBoth = [require('../src/main/config').defaultConfig().providers.find((p) => p.type === 'minimax')];
  assert.equal(minimax.seedProvider(defaultBoth, bothDetected), true);
  assert.equal(defaultBoth.length, 2);
  assert.equal(defaultBoth[0].id, 'minimax-plan');
  assert.equal(defaultBoth[0].apiKey, 'sk-cp-test');
  assert.equal(defaultBoth[0].enabled, true);
  assert.deepEqual(defaultBoth[1], {
    id: 'minimax-api', type: 'minimax', name: 'MiniMax API', enabled: true, character: 'minimax',
    auth: 'api', baseUrl: 'https://api.minimax.cn', apiKey: 'sk-api-test', warnPercent: 90, lowBalance: 5,
  });

  // 已带 Key 的源完全不动（含自定义名称、地址和手动停用）。
  const configured = [{ id: 'my-minimax', type: 'minimax', name: '我的 MiniMax', enabled: false, auth: 'plan', baseUrl: 'https://www.minimax.io', apiKey: 'keep-test-key' }];
  assert.equal(minimax.seedProvider(configured, detected), false);
  assert.deepEqual(configured, [{ id: 'my-minimax', type: 'minimax', name: '我的 MiniMax', enabled: false, auth: 'plan', baseUrl: 'https://www.minimax.io', apiKey: 'keep-test-key' }]);
  assert.equal(configured[0].enabled, false, '已有 Key 且被用户停用时保持停用');

  // 缺 Key 的默认模板补 Key 并启用（默认模板不等于用户主动停用），不覆盖 auth/base/name。
  const template = [{ id: 'minimax-plan', type: 'minimax', name: 'MiniMax M Plan', enabled: false, auth: 'plan', baseUrl: 'https://www.minimax.cn' }];
  assert.equal(minimax.seedProvider(template, detected), true);
  assert.equal(template[0].apiKey, 'sk-cp-test');
  assert.equal(template[0].enabled, true);
  assert.equal(template[0].name, 'MiniMax M Plan');
  assert.equal(template[0].baseUrl, 'https://www.minimax.cn');
  assert.equal(template[0].auth, 'plan');

  // 真正从默认配置拿到的 minimax-plan（无 Key、默认停用）补种后必须启用，用户才能在设置里看到。
  const defaults = [require('../src/main/config').defaultConfig().providers.find((p) => p.type === 'minimax')];
  assert.equal(defaults[0].id, 'minimax-plan');
  assert.equal(defaults[0].apiKey, undefined);
  assert.equal(minimax.seedProvider(defaults, detected), true);
  assert.equal(defaults[0].apiKey, 'sk-cp-test');
  assert.equal(defaults[0].enabled, true);

  // 没有同 auth 条目才新增：按量 Key 不会把手填/订阅模板改成钱包源。
  const mixed = [{ id: 'minimax-plan', type: 'minimax', name: 'MiniMax M Plan', enabled: false, auth: 'plan', baseUrl: 'https://www.minimax.cn' }];
  assert.equal(minimax.seedProvider(mixed, { auth: 'api', baseUrl: 'https://api.minimax.cn', apiKey: 'ak-test' }), true);
  assert.equal(mixed[0].apiKey, undefined);
  assert.equal(mixed[0].auth, 'plan');
  assert.deepEqual(mixed[1], {
    id: 'minimax-api', type: 'minimax', name: 'MiniMax API', enabled: true, character: 'minimax',
    auth: 'api', baseUrl: 'https://api.minimax.cn', apiKey: 'ak-test', warnPercent: 90, lowBalance: 5,
  });
  assert.equal(minimax.seedProvider([], null), false);
  assert.equal(minimax.seedProvider([], { auth: 'plan', apiKey: '' }), false);
});

test('ZCode MiniMax models route to the matching M Plan or API source', (t) => {
  const { detectQuotaRoutes, zcodeVendor } = require('../src/main/quota-route');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-minimax-route-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  assert.equal(zcodeVendor('minimax-m-plan-cn'), 'minimax');
  assert.equal(zcodeVendor('minimax'), 'minimax');
  assert.equal(zcodeVendor('superahhilai'), null);

  const providers = [
    { id: 'minimax-plan', type: 'minimax', enabled: true, character: 'minimax', auth: 'plan', baseUrl: 'https://www.minimax.cn', apiKey: 'sk-cp-plan' },
    { id: 'minimax-api', type: 'minimax', enabled: true, character: 'minimax', auth: 'api', baseUrl: 'https://api.minimax.cn', apiKey: 'ak-api' },
  ];
  // 两条 Key 都在 zcodeKeys 里：仅凭 key/origin 会二义，必须按实际模型规则消歧。
  const rulesFile = path.join(home, '.zcode', 'v2', 'provider_config.json');
  fs.mkdirSync(path.dirname(rulesFile), { recursive: true });
  fs.writeFileSync(rulesFile, JSON.stringify({ config: { providerConfigRules: { providerRules: [
    { providerId: 'minimax-m-plan-cn', config: { access: { apiKey: 'sk-cp-plan' } } },
    { providerId: 'minimax', config: { access: { apiKey: 'ak-api' } } },
  ] } } }));
  const zcodeEnv = (key) => ({ ZCODE_BASE_URL: 'https://zcode.z.ai', ...(key ? { ZCODE_API_KEY: key } : {}) });
  const planModel = { provider: 'minimax-m-plan-cn', modelId: 'MiniMax-M4' };
  const apiModel = { provider: 'minimax', modelId: 'MiniMax-M4' };
  // m-plan 规则 → 订阅源；普通 minimax 规则 → 按量钱包源。
  assert.deepEqual(detectQuotaRoutes({ providers }, { home, env: zcodeEnv(), zcodeModel: planModel }).zcode,
    { mode: 'matched', id: 'minimax-plan' });
  assert.deepEqual(detectQuotaRoutes({ providers }, { home, env: zcodeEnv(), zcodeModel: apiModel }).zcode,
    { mode: 'matched', id: 'minimax-api' });
  // 显式 ZCODE_API_KEY 与模型规则不一致时，仍以模型规则为准（避免二义 MANUAL）。
  assert.deepEqual(detectQuotaRoutes({ providers }, { home, env: zcodeEnv('ak-api'), zcodeModel: planModel }).zcode,
    { mode: 'matched', id: 'minimax-plan' });
  assert.deepEqual(detectQuotaRoutes({ providers }, { home, env: zcodeEnv('sk-cp-plan'), zcodeModel: apiModel }).zcode,
    { mode: 'matched', id: 'minimax-api' });
  // 中转站 providerId + MiniMax 模型：立绘按模型，但额度不挂第一方 MiniMax 源。
  assert.deepEqual(detectQuotaRoutes({ providers }, {
    home, env: zcodeEnv(), zcodeModel: { provider: 'superahhilai', modelId: 'MiniMax-M4' },
  }).zcode, { mode: 'unmatched' });
  // 没有模型时按 ZCode base 地址兜底到钱包源。
  assert.deepEqual(detectQuotaRoutes({ providers }, {
    home, env: { ZCODE_BASE_URL: 'https://api.minimax.cn/v1' }, zcodeModel: null,
  }).zcode, { mode: 'unmatched' });
});

test('ZCode MiniMax models map to the MiniMax character and vendor', () => {
  const hostModel = require('../src/main/host-model');
  const mapped = hostModel.mapModel('MiniMax-M4', 'minimax-m-plan-cn');
  assert.deepEqual(
    { character: mapped.character, vendor: mapped.vendor, provider: mapped.provider, label: mapped.label },
    { character: 'minimax', vendor: 'minimax', provider: 'minimax', label: 'ZCode · MiniMax M4' });
  assert.equal(hostModel.mapModel('MiniMax-M4', 'minimax').label, 'ZCode · MiniMax M4');
  // 中转站下立绘仍按模型走，但 vendor 为空：额度不能记到第一方 MiniMax。
  const relay = hostModel.mapModel('MiniMax-M4', 'superahhilai');
  assert.equal(relay.character, 'minimax');
  assert.equal(relay.vendor, null);
  assert.equal(relay.provider, 'superahhilai');
  // providerId 缺失（旧 DB/旧配置）时才按模型名推断厂商。
  assert.equal(hostModel.mapModel('minimax-m4', '').vendor, 'minimax');
});

test('MiniMax provider registers its type meta and default M Plan source', () => {
  const { TYPE_META } = require('../src/main/providers');
  assert.deepEqual(TYPE_META.minimax, {
    label: 'MiniMax（M Plan / API）',
    fields: ['auth', 'baseUrl', 'apiKey', 'manualCredits', 'warnPercent', 'lowBalance'],
    kind: 'window',
    defaultCharacter: 'minimax',
    family: 'api',
  });
  const seeded = require('../src/main/config').defaultConfig().providers.find((p) => p.type === 'minimax');
  assert.ok(seeded, '全新安装也能在设置里选到 MiniMax');
  assert.equal(seeded.id, 'minimax-plan');
  assert.equal(seeded.enabled, false);
  assert.equal(seeded.auth, 'plan');
  assert.equal(seeded.baseUrl, 'https://www.minimax.cn');
  assert.equal(seeded.character, 'minimax');
  assert.equal(seeded.warnPercent, 90);
});

// ---- T-093 追加：菜单收敛与风格一致性断言（只追加，不改写既有断言） ----

function t093MenuContext(overrides = {}) {
  const tools = overrides.tools !== undefined ? overrides.tools : ['codex', 'claude'];
  return vm.createContext({
    canUseHandoff: () => overrides.canHandoff !== false,
    canUsePm: () => overrides.canPm !== false,
    config: { data: { appearance: { character: 'auto', scale: 1, sound: 'off', peakMode: 'default', bubbleOn: true, quipsOn: true, alwaysOnTop: true, snapScreen: true, snapWindows: false }, autostart: false }, saveSoon: () => {} },
    state: { data: { notifications: [] } },
    teamPulse: overrides.pulse || { total: 0, label: '' },
    quotaReminderCount: () => (overrides.quotaUnread || 0),
    allCharacters: () => [],
    setAppearance: () => {},
    launcher: { resolve: () => ({ label: 'Codex' }), menuAvailable: () => tools.length > 0 },
    CHARACTERS: [], agents: () => [], portraitOnly: () => false,
    currentCharacter: null, resolveCharacter: () => 'codex', launchCharacterFor: (id) => id,
    launchCfg: () => ({}),
    launchCurrent: () => {}, launchFor: () => {},
    launchTargets: () => tools.map((id) => ({ id, spec: { label: id === 'codex' ? 'Codex' : 'Claude Code' } })),
    openHandoffPicker: () => {}, refreshAll: () => {}, sendPet: () => {}, openSettings: () => {},
    winsnap: { available: () => false }, setAutostart: () => {},
    petWin: { isVisible: () => true }, setPetVisible: () => {},
    openProjectPanel: () => {}, openModuleTree: () => {}, pushData: () => {},
    app: { quit: () => {} },
    handoffJob: overrides.handoffJob || null, lastHandoffJob: null, handoffAction: () => {},
    currentHandoffSource: () => null,
  });
}
const t093Slice = (src) => src.slice(src.indexOf('function buildMenuTemplate('), src.indexOf('function updateTrayMenu('));
const t093Emoji = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
function t093Leaves(items) {
  return items.reduce((acc, m) => {
    if (!m || m.type === 'separator') return acc;
    if (m.submenu) return acc.concat(t093Leaves(m.submenu));
    return acc.concat([m]);
  }, []);
}
function t093SeparatorIssues(items) {
  let leading = false, consecutive = false;
  for (let i = 0; i < items.length; i++) {
    const sep = items[i] && items[i].type === 'separator';
    if (sep && i === 0) leading = true;
    if (sep && i > 0 && items[i - 1] && items[i - 1].type === 'separator') consecutive = true;
  }
  return { leading, consecutive };
}

test('T-093 菜单无悬空分隔线：首元素非 separator 且无连续 separator', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const slice = t093Slice(src);
  const combos = [
    { name: '全关', canHandoff: false, canPm: false, tools: [] },
    { name: '能力开无工具', canHandoff: true, canPm: true, tools: [] },
    { name: '全开带工具带提醒', canHandoff: true, canPm: true, tools: ['codex', 'claude'], pulse: { total: 23, label: '21 项等你确认 · 2 项卡住' }, quotaUnread: 3 },
  ];
  for (const combo of combos) {
    const ctx = t093MenuContext(combo);
    vm.runInContext(slice, ctx);
    for (const expr of ['buildMenuTemplate()', 'petMenuTemplate()']) {
      const { leading, consecutive } = t093SeparatorIssues(vm.runInContext(expr, ctx));
      assert.equal(leading, false, combo.name + ' ' + expr + ' 首元素不得是分隔线');
      assert.equal(consecutive, false, combo.name + ' ' + expr + ' 不得有连续分隔线');
    }
  }
});

test('T-093 菜单收敛不丢条目：可点击叶子数与基线 buildMenuTemplate 一致', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const baseline = require('node:child_process').execFileSync('git', ['show', '36fdc41:src/main/main.js'], { cwd: path.join(__dirname, '..'), encoding: 'utf8' });
  const combos = [
    { name: '全关', canHandoff: false, canPm: false, tools: [] },
    { name: '能力开无工具', canHandoff: true, canPm: true, tools: [] },
    { name: '全开带工具', canHandoff: true, canPm: true, tools: ['codex', 'claude'] },
  ];
  for (const combo of combos) {
    const nowCtx = t093MenuContext(combo);
    vm.runInContext(t093Slice(src), nowCtx);
    const thenCtx = t093MenuContext(combo);
    vm.runInContext(t093Slice(baseline), thenCtx);
    const now = t093Leaves(vm.runInContext('buildMenuTemplate()', nowCtx));
    const then = t093Leaves(vm.runInContext('buildMenuTemplate()', thenCtx));
    // T-100 在「项目与架构」子菜单新增 Agent 架构图入口：PM 可用时叶子数恰好多 1，不可用时不变。
    const expected = combo.canPm ? then.length + 1 : then.length;
    assert.equal(now.length, expected, combo.name + ' 改动后叶子数 = 基线 ' + then.length + (combo.canPm ? ' + 1 个新增架构入口' : ''));
  }
});

test('T-093 既有 id 全在：按能力出现在托盘', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const ctx = t093MenuContext({ canHandoff: true, canPm: true, tools: ['codex', 'claude'], pulse: { total: 23, label: '21 项等你确认 · 2 项卡住' }, quotaUnread: 3 });
  vm.runInContext(t093Slice(src), ctx);
  const ids = vm.runInContext('buildMenuTemplate().map(m => m.id)', ctx);
  for (const id of ['launch-current', 'launch-others', 'handoff', 'headpat', 'notifications', 'team-confirm', 'quota-reminder']) {
    assert.ok(ids.includes(id), '托盘含既有 id ' + id);
  }
});

test('T-093 右键菜单按 id 挑设置/项目，不再按 label 字符串匹配', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const slice = t093Slice(src);
  const onCtx = t093MenuContext({ canHandoff: true, canPm: true, tools: ['codex', 'claude'] });
  vm.runInContext(slice, onCtx);
  const petOn = vm.runInContext('petMenuTemplate()', onCtx);
  assert.ok(petOn.some((m) => m.id === 'settings'), '能力开时右键含设置');
  assert.ok(petOn.some((m) => m.id === 'project-menu'), '能力开时右键含项目');
  const offCtx = t093MenuContext({ canHandoff: false, canPm: false, tools: [] });
  vm.runInContext(slice, offCtx);
  const petOff = vm.runInContext('petMenuTemplate()', offCtx);
  assert.ok(petOff.some((m) => m.id === 'settings'), '能力关时右键仍含设置');
  assert.equal(petOff.some((m) => m.id === 'project-menu'), false, '能力关时右键不含项目');
  const petSrc = src.slice(src.indexOf('function petMenuTemplate('), src.indexOf('function updateTrayMenu('));
  assert.doesNotMatch(petSrc, /m\.label\s*===\s*'📊 项目'/, '不再按 📊 项目 label 挑条目');
  assert.doesNotMatch(petSrc, /m\.label\s*===\s*'⚙️ 设置…'/, '不再按 ⚙️ 设置… label 挑条目');
});

test('T-093 常规菜单条目无装饰性 emoji（额度/待办提醒语义符号除外）', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const ctx = t093MenuContext({ canHandoff: true, canPm: true, tools: ['codex', 'claude'] });
  vm.runInContext(t093Slice(src), ctx);
  for (const expr of ['buildMenuTemplate()', 'petMenuTemplate()']) {
    const bad = t093Leaves(vm.runInContext(expr, ctx)).filter((m) => !['team-confirm', 'quota-reminder'].includes(m.id) && t093Emoji.test(m.label || ''));
    assert.deepEqual(bad.map((m) => m.label), [], expr + ' 常规条目不得带 emoji');
  }
});

test('T-093 外观子菜单与快捷动作点击仍触发原副作用', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const ctx = t093MenuContext({ canHandoff: true, canPm: true, tools: ['codex', 'claude'] });
  const appearances = [], autostarts = [], refreshes = [], cmds = [];
  ctx.setAppearance = (patch) => appearances.push(patch);
  ctx.setAutostart = (v) => autostarts.push(v);
  ctx.refreshAll = (o) => refreshes.push(o && o.reason);
  ctx.sendPet = (ch, p) => cmds.push(p && p.name);
  vm.runInContext(t093Slice(src), ctx);
  const app = vm.runInContext('buildMenuTemplate().find(m => m.id === "appearance")', ctx);
  assert.ok(app && app.submenu, '外观与开关子菜单存在');
  const byId = (id) => app.submenu.find((m) => m.id === id);
  byId('scale').submenu.find((m) => m.label === '150%').click();
  assert.deepEqual({ ...appearances.at(-1) }, { scale: 1.5 }, '大小点击走 setAppearance scale');
  byId('sound').submenu.find((m) => m.label === '小黄鸭').click();
  assert.deepEqual({ ...appearances.at(-1) }, { sound: 'duck' }, '音效点击走 setAppearance sound');
  byId('peak-mode').submenu.find((m) => m.label === '关闭').click();
  assert.deepEqual({ ...appearances.at(-1) }, { peakMode: 'off' }, '峰谷文案点击走 setAppearance peakMode');
  byId('bubble-on').click({ checked: true });
  assert.deepEqual({ ...appearances.at(-1) }, { bubbleOn: true }, '启用气泡点击走 setAppearance bubbleOn');
  byId('autostart').click({ checked: true });
  assert.deepEqual(autostarts.at(-1), true, '开机自启点击走 setAutostart');
  const tray = vm.runInContext('buildMenuTemplate()', ctx);
  tray.find((m) => m.label === '刷新额度').click();
  assert.deepEqual(refreshes, ['menu'], '刷新额度仍走 refreshAll(force,menu)');
  tray.find((m) => m.label === '显示气泡').click();
  assert.deepEqual(cmds.at(-1), 'bubble', '显示气泡仍走 sendPet bubble');
  tray.find((m) => m.label === '随便说句话').click();
  assert.deepEqual(cmds.at(-1), 'random', '随便说句话仍走 sendPet random');
});

test('T-095 project:read force clears the three caches; non-force keeps them', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const start = source.indexOf("ipcMain.handle('project:read'");
  const end = source.indexOf("ipcMain.handle('project:candidates'");
  assert.ok(start >= 0 && end > start, 'project:read handler found');
  const webContents = { id: 'panel' };
  let handler = null;
  const cleared = [];
  const ctx = vm.createContext({
    ipcMain: { handle: (ch, fn) => { if (ch === 'project:read') handler = fn; } },
    canUsePm: () => true,
    panelWin: { isDestroyed: () => false, webContents },
    agentMapWin: null,
    projectStatus: {
      clearProjectStatusCache: () => cleared.push('clearProjectStatusCache'),
      resetGitGraphCache: () => cleared.push('resetGitGraphCache'),
      readProjectStatus: (dir) => ({ dir }),
    },
    teamRadar: { clearRadarCache: () => cleared.push('clearRadarCache') },
  });
  vm.runInContext(source.slice(start, end), ctx);
  assert.ok(handler, 'handler registered');
  const e = { sender: webContents };
  assert.deepEqual(handler(e, 'D:/proj', { force: true }), { dir: 'D:/proj' });
  assert.deepEqual(cleared, ['clearProjectStatusCache', 'resetGitGraphCache', 'clearRadarCache'], 'force 清三类缓存');
  cleared.length = 0;
  handler(e, 'D:/proj');
  assert.deepEqual(cleared, [], '非 force 不清任何缓存');
  handler(e, 'D:/proj', {});
  assert.deepEqual(cleared, [], '空 options 不清任何缓存');
});

test('T-095 refresh entries pass force; polling and auto paths do not', () => {
  const panelJs = fs.readFileSync(path.join(__dirname, '../src/renderer/panel.js'), 'utf8');
  const agentJs = fs.readFileSync(path.join(__dirname, '../src/renderer/agentmap.js'), 'utf8');
  // 面板「刷新」是唯一传 force 的 readProject 调用点；轮询/切视图/切 tab/锁定等自动路径一律不传。
  assert.equal((panelJs.match(/readProject\(true\)/g) || []).length, 1, '面板只有刷新入口传 force');
  assert.match(panelJs, /void readProject\(true\)/);
  // Agent 架构页：读取按钮、目录回车、强制重读三处显式读都传 force；自动识别与首次自动出图不传。
  assert.equal((agentJs.match(/renderMap\(true\)/g) || []).length, 3, '架构页读取/回车/强制重读传 force');
  assert.ok(agentJs.includes("if (project) { $('#map-root').value = project; renderMap(); }"), '自动识别不传 force');
  assert.ok(agentJs.includes("if ($('#map-root').value.trim()) renderMap();"), '首次自动出图不传 force');
});

test('T-097 设置关窗：主进程拦 close，quitting / 放行标记才放行', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const start = source.indexOf("settingsWin.on('close', (e) => {");
  const end = source.indexOf("settingsWin.webContents.on('before-input-event'", start);
  assert.ok(start >= 0 && end > start, '找不到设置窗口 close 拦截处理');

  const sent = [];
  const closed = [];
  const ctx = vm.createContext({
    quitting: false,
    settingsWin: {
      __closeAllowed: false,
      webContents: { isLoading: () => false, send: (ch) => sent.push(ch) },
      close: () => closed.push('close'),
    },
  });
  let closeHandler = null;
  ctx.settingsWin.on = (ev, fn) => { if (ev === 'close') closeHandler = fn; };
  vm.runInContext(source.slice(start, end), ctx);
  assert.ok(closeHandler, 'close 拦截已注册');

  const evt = () => ({ prevented: false, preventDefault() { this.prevented = true; } });
  // 非放行且非退出：拦下并通知渲染进程
  const e1 = evt();
  closeHandler(e1);
  assert.equal(e1.prevented, true, '首次 close 必须拦下');
  assert.deepEqual(sent, ['settings:close-request'], '拦下后要通知渲染进程');
  assert.equal(closed.length, 0, '拦下时不得真正关闭');

  // 应用退出：quitting 置位直接放行，不弹窗不卡退出
  ctx.quitting = true;
  const e2 = evt();
  closeHandler(e2);
  assert.equal(e2.prevented, false, '应用退出必须放行');
  ctx.quitting = false;

  // 带放行标记：直接放行并复位标记
  ctx.settingsWin.__closeAllowed = true;
  const e3 = evt();
  closeHandler(e3);
  assert.equal(e3.prevented, false, '带放行标记必须放行');
  assert.equal(ctx.settingsWin.__closeAllowed, false, '放行后要复位标记');
});

test('T-097 设置关窗：settings:close-confirm 只接受设置窗口，放行后 close', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const start = source.indexOf("ipcMain.on('settings:close-confirm', (e) => {");
  const end = source.indexOf("ipcMain.on('open-agent-map'", start);
  assert.ok(start >= 0 && end > start, '找不到 settings:close-confirm 处理');

  const closed = [];
  const settingsWin = {
    __closeAllowed: false,
    isDestroyed: () => false,
    webContents: { id: 'settings' },
    close: () => closed.push('close'),
  };
  let handler = null;
  const ctx = vm.createContext({
    settingsWin,
    ipcMain: { on: (ch, fn) => { if (ch === 'settings:close-confirm') handler = fn; } },
  });
  vm.runInContext(source.slice(start, end), ctx);
  assert.ok(handler, 'handler 已注册');

  // 正确 sender：放行并 close
  handler({ sender: settingsWin.webContents });
  assert.equal(settingsWin.__closeAllowed, true, '正确 sender 要放行');
  assert.deepEqual(closed, ['close']);

  // 非设置窗口 sender：忽略
  settingsWin.__closeAllowed = false;
  handler({ sender: { id: 'other' } });
  assert.equal(settingsWin.__closeAllowed, false, '非设置窗口不得放行');
  assert.equal(closed.length, 1, '非设置窗口不得重复 close');

  // 窗口已销毁：忽略
  ctx.settingsWin = null;
  handler({ sender: { id: 'settings' } });
  assert.equal(closed.length, 1, '窗口已销毁不得 close');
});

test('T-100 托盘与右键菜单在「项目与架构」子菜单末尾提供 Agent 架构图入口', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const ctx = vm.createContext({
    ...capabilityStubs(true),
    config: { data: { appearance: { character: 'auto', scale: 1, sound: 'off', peakMode: 'default', bubbleOn: true, quipsOn: true, alwaysOnTop: true, snapScreen: true, snapWindows: false }, autostart: false } },
    state: { data: { notifications: [] } },
    menuCharacters: () => [],
    CHARACTERS: [],
    agents: () => [],
    allCharacters: () => [],
    setAppearance: () => {},
    launcher: { resolve: () => ({ label: 'Codex' }), menuAvailable: () => true },
    currentCharacter: null,
    resolveCharacter: () => 'codex',
    launchCharacterFor: (id) => id,
    launchCfg: () => ({}),
    launchCurrent: () => {},
    launchTargets: () => [],
    openHandoffPicker: () => {},
    refreshAll: () => {},
    sendPet: () => {},
    openSettings: () => {},
    winsnap: { available: () => false },
    setAutostart: () => {},
    petWin: { isVisible: () => true },
    setPetVisible: () => {},
    openProjectPanel: () => {},
    openModuleTree: () => {},
    openAgentMap: () => {},
    teamPulse: null,
    app: { quit: () => {} },
    handoffJob: null,
    lastHandoffJob: null,
    handoffAction: () => {},
  });
  vm.runInContext(source.slice(source.indexOf('function buildMenuTemplate('), source.indexOf('function updateTrayMenu(')), ctx);
  for (const menu of ['buildMenuTemplate()', 'petMenuTemplate()']) {
    const items = vm.runInContext(menu, ctx);
    const project = items.find((m) => m.id === 'project-menu');
    assert.ok(project, menu + ' 有项目与架构子菜单');
    assert.equal(project.label, '项目与架构', menu + ' 子菜单标题不再是「项目」');
    const submenu = project.submenu || [];
    const entry = submenu.find((m) => m.id === 'agent-map');
    assert.ok(entry, menu + ' 子菜单有 agent-map 项');
    assert.equal(entry.label, 'Agent 架构图…', menu + ' 入口名称直接写明架构图');
    assert.equal(typeof entry.click, 'function', menu + ' 入口必须可点击');
    const labels = submenu.map((m) => m.label || '');
    assert.equal(labels[labels.length - 1], 'Agent 架构图…', menu + ' 入口排在子菜单最后');
    assert.ok(labels.indexOf('模块进度…') < labels.indexOf('Agent 架构图…'), menu + ' 入口排在模块进度之后');
  }
  // 顶层行数不变：架构入口只进子菜单，不新增托盘顶层行。
  assert.equal(vm.runInContext('buildMenuTemplate().filter(m => m.id === "project-menu").length', ctx), 1);
});

test('T-100 PM 不可用时 openAgentMap / openModuleTree 转到设置页扩展组件 tab', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const calls = [];
  const ctx = vm.createContext({ canUsePm: () => false, openSettings: (tab) => calls.push(tab) });
  const functionText = (name, endMarker) => source.slice(source.indexOf('function ' + name + '('), source.indexOf(endMarker, source.indexOf('function ' + name + '(')));
  vm.runInContext(functionText('openAgentMap', 'function openModuleTree('), ctx);
  vm.runInContext(functionText('openModuleTree', '// ---------- 角色值守条'), ctx);
  vm.runInContext('openAgentMap()', ctx);
  vm.runInContext('openModuleTree()', ctx);
  assert.deepEqual(calls, ['components', 'components'], '两个入口都落到设置页扩展组件 tab，而不是静默返回');
});

/* ---------- T-101 首次启动自动导入 ---------- */
// vm 里创建的对象/数组和宿主 realm 原型不同，跨 realm 深比较先转成纯数据。
const t101Plain = (value) => JSON.parse(JSON.stringify(value));
// importers.js 在模块加载时读 USERPROFILE：用 vm 把 process.env.USERPROFILE 指向临时假用户目录，
// 并把会读真实用户目录的依赖换成桩，保证测试不碰真实凭据。
function t101ImportersFixture(t, overrides = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-t101-unit-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const codexDir = path.join(home, '.codex');
  const claudeDir = path.join(home, '.claude');
  fs.mkdirSync(path.join(codexDir, 'big-fish-pet'), { recursive: true });
  fs.mkdirSync(claudeDir, { recursive: true });
  const keys = {
    deepseek: 'sk-unit-ds',
    relay: 'unit-relay-token',
    relayUrl: 'https://relay.unit.invalid',
  };
  fs.writeFileSync(path.join(codexDir, 'big-fish-pet', 'deepseek-credentials.json'), JSON.stringify({ apiKey: keys.deepseek }));
  fs.writeFileSync(path.join(codexDir, 'auth.json'), '{}');
  fs.writeFileSync(path.join(claudeDir, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_BASE_URL: keys.relayUrl, ANTHROPIC_AUTH_TOKEN: keys.relay } }));
  const codexAuth = path.join(codexDir, 'auth.json');
  const baseProviders = [
    { id: 'deepseek', type: 'deepseek', name: 'DeepSeek', enabled: false, apiKey: '', lowBalance: 5, character: 'deepseek' },
    { id: 'codex', type: 'codex', name: 'Codex / ChatGPT', enabled: false, authPath: codexAuth, codexHome: codexDir, warnPercent: 90, character: 'codex' },
    { id: 'claude-oauth', type: 'claude-oauth', name: 'Claude 订阅', enabled: false, credentialsPath: path.join(claudeDir, '.credentials.json'), warnPercent: 90, character: 'claude' },
    { id: 'gemini', type: 'gemini', name: 'Gemini CLI', enabled: false, baseUrl: '', apiKey: '', auth: 'auto', credentialsPath: path.join(home, '.gemini', 'oauth_creds.json'), character: 'gemini' },
    { id: 'cursor', type: 'cursor', name: 'Cursor', enabled: false, character: 'grok' },
    { id: 'kimi', type: 'kimi', name: 'Kimi', enabled: false, agentDir: '', character: 'kimi' },
    { id: 'kimi-api', type: 'moonshot', name: 'Kimi API', enabled: false, baseUrl: 'https://api.moonshot.cn', apiKey: '', lowBalance: 5, character: 'kimi' },
    { id: 'minimax-plan', type: 'minimax', name: 'MiniMax M Plan', enabled: false, auth: 'plan', baseUrl: 'https://www.minimax.cn', character: 'minimax' },
    { id: 'zhipu', type: 'zhipu', name: '智谱 GLM', enabled: false, baseUrl: 'https://api.z.ai', apiKey: '', character: 'zcode' },
  ];
  const providers = baseProviders.map((p) => ({ ...p, ...((overrides.providers || {})[p.id] || {}) }));
  const configMock = {
    AGENT_PRESETS: overrides.presets || [],
    // 出厂模板保持未改过的形状：覆盖只作用于「当前配置」。
    defaultConfig: () => ({ providers: baseProviders.map((p) => ({ ...p })) }),
  };
  const file = path.resolve(__dirname, '../src/main/importers.js');
  const native = createRequire(file);
  const mod = { exports: {} };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    module: mod, exports: mod.exports, __dirname: path.dirname(file), __filename: file,
    require: (id) => {
      if (id === './config') return configMock;
      if (id === './activity') return { detectClaudeDirs: () => overrides.claudeDirs || [] };
      if (id === './providers/gemini') return { readEnvFile: () => ({}) };
      if (id === './providers/moonshot') return { detectFromZcode: () => null };
      if (id === './providers/minimax') return { detectFromZcode: () => overrides.minimax || [] };
      return native(id);
    },
    process: { env: { USERPROFILE: home, APPDATA: '' }, platform: process.platform },
    Buffer, console, setTimeout, clearTimeout,
  }, { filename: file });
  return { home, keys, providers, importers: mod.exports };
}

test('T-101 buildPlan 标出 imported/off/importable，计划项不含 Key，删过的账号不复活', (t) => {
  const fx = t101ImportersFixture(t, { providers: {
    deepseek: { enabled: true, apiKey: 'sk-unit-ds' },
    // 同一读取路径（authPath）但字段被改过：不是出厂模板，视为用户停用。
    codex: { codexHome: 'C:/modified/codex-home' },
  } });
  const cfg = { providers: fx.providers.map((p) => ({ ...p })), providersSeen: fx.providers.map((p) => p.id), agents: null };
  const plan = fx.importers.buildPlan(cfg, { isInstalled: () => false });

  const byType = (type, kind) => plan.find((i) => i.type === type && (!kind || i.kind === kind));
  assert.equal(byType('deepseek', 'key').state, 'imported', '同 Key 且启用 → imported');
  assert.equal(byType('codex', 'login').state, 'off', '有账号但被用户停用 → off');
  const relay = byType('newapi', 'key');
  assert.equal(relay.state, 'importable', '没有账号用这份凭据 → importable');
  assert.equal(relay.name, '中转站');
  for (const item of plan) {
    assert.deepEqual(Object.keys(item).sort(), ['id', 'kind', 'name', 'note', 'providerId', 'source', 'state', 'type'], '计划项只有元信息字段');
    assert.doesNotMatch(JSON.stringify(item), /sk-/, '计划项不得带 Key');
  }
  assert.equal(new Set(plan.map((i) => i.id)).size, plan.length, '计划项 id 唯一');

  // 删过不复活：id 在 providersSeen、providers 里没有 → DeepSeek 项直接不进计划。
  const seen = [...cfg.providersSeen];
  const withoutDeepseek = { providers: cfg.providers.filter((p) => p.id !== 'deepseek'), providersSeen: seen, agents: null };
  const plan2 = fx.importers.buildPlan(withoutDeepseek, { isInstalled: () => false });
  assert.equal(plan2.some((i) => i.type === 'deepseek' && i.kind === 'key'), false, '删过的账号不复活');
});

test('T-101 applyPlan 复用/新建/不覆盖，中转站带地址、GLM 去后缀、MiniMax 补 auth', (t) => {
  const fx = t101ImportersFixture(t);
  const scan = {
    deepseek: [{ key: fx.keys.deepseek, from: 'unit' }],
    relays: [
      { type: 'zhipu', baseUrl: 'https://api.z.ai/api/anthropic', apiKey: 'glm-unit-key', from: 'unit' },
      { type: 'minimax', baseUrl: 'https://api.minimaxi.com', apiKey: 'mm-unit-key', auth: 'api', from: 'unit' },
    ],
    codexAuth: false, claudeCreds: [], geminiCreds: false,
  };
  const cfg = { providers: fx.providers.map((p) => ({ ...p })), providersSeen: fx.providers.map((p) => p.id), agents: null };
  const plan = fx.importers.buildPlan(cfg, { scan, isInstalled: () => false });
  const ids = plan.filter((i) => i.state === 'importable').map((i) => i.id);
  const result = fx.importers.applyPlan(ids, { scan, config: cfg, overwrite: false, isInstalled: () => false });

  const deepseek = cfg.providers.find((p) => p.type === 'deepseek');
  assert.equal(deepseek.enabled, true, '复用默认 DeepSeek 槽位并启用');
  assert.equal(deepseek.apiKey, fx.keys.deepseek, '填入假 Key');
  assert.ok(result.updated.includes('deepseek'), '复用已有账号记 updated');

  const zhipu = cfg.providers.find((p) => p.type === 'zhipu' && p.apiKey === 'glm-unit-key');
  assert.ok(zhipu, 'GLM 新建账号');
  assert.equal(zhipu.baseUrl, 'https://api.z.ai', 'GLM 地址去掉 /api 后缀');
  assert.equal(zhipu.enabled, true);
  assert.equal(zhipu.lowBalance, 1, '新账号默认 lowBalance 1');
  assert.equal(zhipu.warnPercent, 90);

  const minimax = cfg.providers.find((p) => p.type === 'minimax' && p.apiKey === 'mm-unit-key');
  assert.ok(minimax, 'MiniMax 新建账号');
  assert.equal(minimax.auth, 'api', '按量 API 补 auth=api');
  assert.equal(minimax.lowBalance, 5, '按量时 lowBalance 用 5');
  assert.ok(/^minimax-[0-9a-z]+/.test(minimax.id), '新 id 形如 minimax-<36 进制时间戳>');

  // 不覆盖：账号已有别的 Key 时 overwrite:false 跳过。
  const cfg2 = { providers: fx.providers.map((p) => ({ ...p, apiKey: p.type === 'deepseek' ? 'sk-other-key' : p.apiKey })), providersSeen: fx.providers.map((p) => p.id), agents: null };
  const plan2 = fx.importers.buildPlan(cfg2, { isInstalled: () => false });
  const deepseekId = plan2.find((i) => i.type === 'deepseek').id;
  const skipped = fx.importers.applyPlan([deepseekId], { config: cfg2, overwrite: false, isInstalled: () => false });
  assert.deepEqual(t101Plain(skipped), { added: [], updated: [], skipped: [deepseekId] }, '不覆盖已有别的 Key，冲突项记进 skipped');
  assert.equal(cfg2.providers.find((p) => p.type === 'deepseek').apiKey, 'sk-other-key', '原 Key 保持不变');
  const replaced = fx.importers.applyPlan([deepseekId], { config: cfg2, overwrite: true, isInstalled: () => false });
  assert.ok(replaced.updated.includes('deepseek'), 'overwrite:true 才允许替换');
  assert.equal(cfg2.providers.find((p) => p.type === 'deepseek').apiKey, fx.keys.deepseek);
});

test('T-101 applyPlan 登录类：出厂模板启用、用户停用不动；工具预设加入 agents', (t) => {
  const fx = t101ImportersFixture(t, { presets: [{ id: 'pi', name: 'Pi' }] });
  const cfg = { providers: fx.providers.map((p) => ({ ...p })), providersSeen: fx.providers.map((p) => p.id), agents: null };
  const isInstalled = (preset) => preset.id === 'pi';
  const plan = fx.importers.buildPlan(cfg, { isInstalled });
  const codex = plan.find((i) => i.kind === 'login' && i.type === 'codex');
  assert.equal(codex.state, 'importable', '出厂模板（同路径、字段未改）可导入');
  const result = fx.importers.applyPlan(plan.filter((i) => i.state === 'importable').map((i) => i.id), { config: cfg, overwrite: false, isInstalled });
  assert.equal(cfg.providers.find((p) => p.type === 'codex').enabled, true, '启用原 codex 账号');
  assert.equal(cfg.providers.filter((p) => p.type === 'codex').length, 1, '不重复创建 codex 账号');
  assert.ok(result.updated.includes('codex'));
  assert.deepEqual(t101Plain(cfg.agents), [{ id: 'pi', name: 'Pi' }], '已装工具预设加入 agents');
  assert.ok(result.added.includes('pi'));

  const fx2 = t101ImportersFixture(t, { providers: { codex: { codexHome: 'C:/user-changed' } } });
  const cfg2 = { providers: fx2.providers.map((p) => ({ ...p })), providersSeen: fx2.providers.map((p) => p.id), agents: [] };
  const offPlan = fx2.importers.buildPlan(cfg2, { isInstalled: () => false });
  const offCodex = offPlan.find((i) => i.kind === 'login' && i.type === 'codex');
  assert.equal(offCodex.state, 'off');
  const offResult = fx2.importers.applyPlan([offCodex.id], { config: cfg2, overwrite: false, isInstalled: () => false });
  assert.deepEqual(t101Plain(offResult), { added: [], updated: [], skipped: [] }, '登录类被停用时不偷偷启用');
  assert.equal(cfg2.providers.find((p) => p.type === 'codex').enabled, false);
});

test('T-101 首次启动自动导入写标志，非首次启动不扫描不写配置', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const start = source.indexOf('function autoImportOnFirstRun(');
  const end = source.indexOf('// ---------- 生命周期 ----------', start);
  assert.ok(start >= 0 && end > start, 'autoImportOnFirstRun 函数存在');
  const saves = [], trays = [], pushes = [], plans = [], applies = [];
  const config = { data: { setupWizardDone: false }, save: () => saves.push(1) };
  const ctx = vm.createContext({
    config,
    importers: {
      buildPlan: (data, opts) => { plans.push(opts); return [{ id: 'a', state: 'importable' }, { id: 'b', state: 'imported' }]; },
      applyPlan: (ids, opts) => { applies.push({ ids, opts }); return { added: ['x'], updated: ['y'] }; },
    },
    importPlanOptions: () => ({ isInstalled: () => true }),
    updateTrayMenu: () => trays.push(1),
    pushData: () => pushes.push(1),
    importSummaryCache: 'stale',
  });
  vm.runInContext(source.slice(start, end), ctx);
  assert.equal(vm.runInContext('autoImportOnFirstRun(false)', ctx), false, '非首次启动直接返回');
  assert.deepEqual(plans, [], '非首次启动不扫描');
  assert.equal(saves.length, 0, '非首次启动不写盘');
  assert.equal(config.data.setupWizardDone, false, '非首次启动不改标志');

  assert.equal(vm.runInContext('autoImportOnFirstRun(true)', ctx), true);
  assert.deepEqual(t101Plain(applies[0].ids), ['a'], '只导入 importable 项');
  assert.equal(applies[0].opts.overwrite, false, '首次启动不覆盖已有 Key');
  assert.deepEqual(t101Plain(config.data.autoImport.added), ['x']);
  assert.deepEqual(t101Plain(config.data.autoImport.updated), ['y']);
  assert.equal(config.data.setupWizardDone, true);
  assert.equal(config.data.setupGuideSeen, true);
  assert.equal(saves.length, 1, '写一次盘');
  assert.equal(trays.length, 1);
  assert.equal(pushes.length, 1);
  assert.equal(ctx.importSummaryCache, null, '摘要缓存失效');

  const whenStart = source.indexOf('app.whenReady()');
  assert.ok(source.indexOf("if (firstRun) openSettings('import')", whenStart) >= 0, '首次启动落在导入 tab');
  const call = source.indexOf('autoImportOnFirstRun(firstRun)', whenStart);
  const seed = source.indexOf('if (config.data.agents)', whenStart);
  assert.ok(call >= 0 && seed > call, '自动导入在探测回调里、老配置补预设之前');
});

test('T-101 import:summary / import:run 只接受设置窗口的 sender', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const start = source.indexOf('// 导入计划与摘要：');
  const end = source.indexOf("ipcMain.handle('meta'", start);
  assert.ok(start >= 0 && end > start, '导入 IPC 段存在');
  const handlers = {};
  const saves = [], pushes = [], applies = [];
  const summaryCalls = [];
  const settingsWeb = { id: 'settings' };
  const ctx = vm.createContext({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    settingsWin: { isDestroyed: () => false, webContents: settingsWeb },
    launcher: { discover: async () => [] },
    AGENT_PRESETS: [],
    config: { data: { providers: [], autoImport: { at: 1, added: [], updated: [] } }, save: () => saves.push(1) },
    providersOff: () => [],
    pushData: () => pushes.push(1),
    importers: {
      summary: (data) => { summaryCalls.push(1); return { at: 7, autoImport: data.autoImport, accounts: [], tools: [] }; },
      applyPlan: (ids, opts) => { applies.push({ ids, opts }); return { added: ['gemini'], updated: [] }; },
    },
  });
  vm.runInContext(source.slice(start, end), ctx);
  assert.ok(handlers['import:summary'] && handlers['import:run'], '两个 handler 都注册了');

  const other = { sender: { id: 'other' } };
  await assert.rejects(() => handlers['import:summary'](other), /仅设置窗口/, 'summary 拒绝非设置窗口');
  await assert.rejects(() => handlers['import:run'](other, { ids: ['a'] }), /仅设置窗口/, 'run 拒绝非设置窗口');
  ctx.settingsWin = null;
  await assert.rejects(() => handlers['import:summary']({ sender: settingsWeb }), /仅设置窗口/, '窗口已销毁也拒绝');

  ctx.settingsWin = { isDestroyed: () => false, webContents: settingsWeb };
  const summary = await handlers['import:summary']({ sender: settingsWeb });
  assert.equal(summary.at, 7);
  assert.deepEqual(t101Plain(summary.tools), []);
  await handlers['import:summary']({ sender: settingsWeb });
  assert.equal(summaryCalls.length, 1, '会话内命中缓存，不再重算');

  const run = await handlers['import:run']({ sender: settingsWeb }, { ids: ['a', 7, null] });
  assert.deepEqual(t101Plain(applies[0].ids), ['a'], '只接受字符串 id');
  assert.equal(applies[0].opts.overwrite, false, '默认不覆盖：只有 replace:true 才替换');
  assert.equal(saves.length, 1, 'import:run 写盘');
  assert.equal(pushes.length, 1, 'import:run 推送数据');
  assert.deepEqual(t101Plain(run.added), ['gemini']);
  assert.equal(summaryCalls.length, 2, '导入后摘要失效并重算');
});

test('T-101 import:run 写盘后触发一次强制额度刷新，且不等待刷新完成', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const start = source.indexOf('// 导入计划与摘要：');
  const end = source.indexOf("ipcMain.handle('meta'", start);
  assert.ok(start >= 0 && end > start, '导入 IPC 段存在');
  const handlers = {};
  const refreshes = [];
  const settingsWeb = { id: 'settings' };
  const ctx = vm.createContext({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    settingsWin: { isDestroyed: () => false, webContents: settingsWeb },
    launcher: { discover: async () => [] },
    AGENT_PRESETS: [],
    config: { data: { providers: [], autoImport: null }, save: () => {} },
    providersOff: () => [],
    pushData: () => {},
    // 永不 resolve 的刷新：handler 若 await 它，这条用例会超时。
    refreshAll: (opts) => { refreshes.push(opts); return new Promise(() => {}); },
    importers: {
      summary: () => ({ at: 11, autoImport: null, accounts: [], tools: [] }),
      applyPlan: () => ({ added: ['gemini'], updated: [] }),
    },
  });
  vm.runInContext(source.slice(start, end), ctx);
  const run = await handlers['import:run']({ sender: settingsWeb }, { ids: ['a'] });
  assert.equal(refreshes.length, 1, 'import:run 触发一次额度刷新');
  assert.deepEqual(t101Plain(refreshes[0]), { force: true, reason: 'import' }, '强制刷新并标明来源 import');
  assert.equal(run.at, 11, 'IPC 立即返回摘要，不等刷新完成');
});

test('T-101 Key 冲突标为 conflict：默认导入跳过且不覆盖，replace 才替换，首启不导入', (t) => {
  const fx = t101ImportersFixture(t, { providers: { deepseek: { enabled: true, apiKey: 'sk-existing-other' } } });
  const cfg = { providers: fx.providers.map((p) => ({ ...p })), providersSeen: fx.providers.map((p) => p.id), agents: null };
  const plan = fx.importers.buildPlan(cfg, { isInstalled: () => false });
  const conflict = plan.find((i) => i.type === 'deepseek' && i.kind === 'key');
  assert.equal(conflict.state, 'conflict', '同槽位已有另一个非空 Key → conflict');
  assert.equal(conflict.providerId, 'deepseek', 'providerId 指向已有账号');
  assert.match(conflict.note, /另一个 Key/, 'note 说清没有改动');
  assert.equal(plan.filter((i) => i.state === 'importable').some((i) => i.id === conflict.id), false, '冲突项不会被首次启动自动导入带进去');

  const runDefault = fx.importers.applyPlan([conflict.id], { config: cfg, overwrite: false, isInstalled: () => false });
  assert.deepEqual(t101Plain(runDefault), { added: [], updated: [], skipped: [conflict.id] }, '默认导入跳过冲突项并记进 skipped');
  assert.equal(cfg.providers.find((p) => p.id === 'deepseek').apiKey, 'sk-existing-other', '已有 Key 原样保留');

  const cfg2 = { providers: fx.providers.map((p) => ({ ...p })), providersSeen: fx.providers.map((p) => p.id), agents: null };
  const runReplace = fx.importers.applyPlan([conflict.id], { config: cfg2, overwrite: true, isInstalled: () => false });
  assert.deepEqual(t101Plain(runReplace.skipped), [], 'replace 时不算跳过');
  assert.ok(runReplace.updated.includes('deepseek'), 'replace 才真正替换');
  assert.equal(cfg2.providers.find((p) => p.id === 'deepseek').apiKey, fx.keys.deepseek, 'Key 已替换');
});

test('T-101 import:run 默认 replace:false（冲突进 skipped），只有 replace:true 才覆盖', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const start = source.indexOf('// 导入计划与摘要：');
  const end = source.indexOf("ipcMain.handle('meta'", start);
  assert.ok(start >= 0 && end > start, '导入 IPC 段存在');
  const handlers = {};
  const applies = [];
  const settingsWeb = { id: 'settings' };
  const ctx = vm.createContext({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    settingsWin: { isDestroyed: () => false, webContents: settingsWeb },
    launcher: { discover: async () => [] },
    AGENT_PRESETS: [],
    config: { data: { providers: [], autoImport: null }, save: () => {} },
    pushData: () => {},
    refreshAll: () => Promise.resolve(),
    importers: {
      summary: () => ({ at: 1, autoImport: null, accounts: [], tools: [] }),
      applyPlan: (ids, opts) => { applies.push({ ids, opts }); return { added: [], updated: [], skipped: ['conflict-1'] }; },
    },
  });
  vm.runInContext(source.slice(start, end), ctx);

  const run = await handlers['import:run']({ sender: settingsWeb }, { ids: ['conflict-1'] });
  assert.equal(applies[0].opts.overwrite, false, '默认不覆盖');
  assert.deepEqual(t101Plain(run.skipped), ['conflict-1'], '返回值如实带出被跳过的冲突项');
  assert.deepEqual(t101Plain(run.added), []);
  assert.deepEqual(t101Plain(run.updated), []);

  await handlers['import:run']({ sender: settingsWeb }, { ids: ['conflict-1'], replace: true });
  assert.equal(applies[1].opts.overwrite, true, 'replace:true 才允许覆盖');
});

test('T-103 主目录助手：USERPROFILE 优先，无环境变量才回落 app.getPath(home)', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const helper = /function homeDir\(\) \{[^\n]*\}/.exec(source);
  assert.ok(helper, 'main.js 有唯一主目录助手 homeDir()');
  assert.match(helper[0], /process\.env\.USERPROFILE/, '助手优先读 USERPROFILE');
  assert.match(helper[0], /app\.getPath\('home'\)/, '助手回落到 app.getPath(home)');
  const rest = source.replace(/^\s*\/\/.*$/gm, '').replace(helper[0], '');
  assert.equal((rest.match(/app\.getPath\('home'\)/g) || []).length, 0, '助手之外不再直接调用 app.getPath(home)');
});

test('T-103 两处补种用 USERPROFILE，没有时才回落', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const helper = /function homeDir\(\) \{[^\n]*\}/.exec(source)[0];
  const start = source.indexOf('// Kimi API（Moonshot 开放平台）');
  const end = source.indexOf('// colors: [描边/主色, 正文, 提示]', start);
  assert.ok(start >= 0 && end > start, 'Kimi / MiniMax 补种段存在');
  const seeds = source.slice(start, end);

  const run = (env, fallback) => {
    const calls = { moonshot: [], minimax: [] };
    const provider = (name) => ({
      detectFromZcode: ({ home }) => { calls[name].push(home); return null; },
      seedProvider: () => false,
      setOffIds: () => {},
    });
    const ctx = vm.createContext({
      process: { env },
      path,
      app: { getPath: (name) => { if (name !== 'home') throw new Error('意外的 app.getPath: ' + name); return fallback; } },
      config: { data: { providers: [] }, save: () => {} },
      providersOff: () => [],
      require: (id) => (id === './providers/moonshot' ? provider('moonshot') : id === './providers/minimax' ? provider('minimax') : require(id)),
    });
    vm.runInContext(helper + '\n' + seeds, ctx);
    return calls;
  };

  assert.deepEqual(t101Plain(run({ USERPROFILE: 'C:\\fake-user' }, 'D:\\fallback')), { moonshot: ['C:\\fake-user'], minimax: ['C:\\fake-user'] },
    '两处补种都拿到 USERPROFILE');
  assert.deepEqual(t101Plain(run({}, 'D:\\fallback')), { moonshot: ['D:\\fallback'], minimax: ['D:\\fallback'] },
    '没有 USERPROFILE 时两处都回落到 app.getPath(home)');
});

test('T-103 codexHome() 用 USERPROFILE，没有时才回落', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const helper = /function homeDir\(\) \{[^\n]*\}/.exec(source)[0];
  const start = source.indexOf('function codexHome()');
  const end = source.indexOf('function quipsKey()', start);
  assert.ok(start >= 0 && end > start, 'codexHome() 存在');
  const codexHomeSource = source.slice(start, end);
  const run = (env, fallback) => {
    const ctx = vm.createContext({
      process: { env },
      path,
      app: { getPath: (name) => { if (name !== 'home') throw new Error('意外的 app.getPath: ' + name); return fallback; } },
      config: { data: { providers: [], activity: {} } },
    });
    vm.runInContext(helper + '\n' + codexHomeSource, ctx);
    return vm.runInContext('codexHome()', ctx);
  };
  assert.equal(run({ USERPROFILE: 'C:\\fake-user' }, 'D:\\fallback'), path.join('C:\\fake-user', '.codex'), '有环境变量时用 USERPROFILE');
  assert.equal(run({}, 'D:\\fallback'), path.join('D:\\fallback', '.codex'), '没有环境变量时回落到 app.getPath(home)');
});

/* ---------- T-104 一键导入两缺陷：摘要缓存与设置页旧快照 ---------- */
test('T-104 import:summary 支持 force 跳过会话缓存并刷新缓存', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const start = source.indexOf('// 导入计划与摘要：');
  const end = source.indexOf("ipcMain.handle('meta'", start);
  assert.ok(start >= 0 && end > start, '导入 IPC 段存在');
  const handlers = {};
  const settingsWeb = { id: 'settings' };
  let scans = 0;
  const ctx = vm.createContext({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    settingsWin: { isDestroyed: () => false, webContents: settingsWeb },
    launcher: { discover: async () => [] },
    AGENT_PRESETS: [],
    config: { data: { providers: [], autoImport: null }, save: () => {} },
    pushData: () => {},
    enabledProviders: () => [], importers: { importConfiguredUsage: () => ({ added: [], updated: [] }), summary: () => ({ at: ++scans, accounts: [], tools: [] }) },
  });
  vm.runInContext(source.slice(start, end), ctx);

  const call = (payload) => handlers['import:summary']({ sender: settingsWeb }, payload);
  assert.equal((await call()).at, 1, '首次读取扫描一次');
  assert.equal((await call()).at, 1, '不带参数命中会话缓存');
  assert.equal(scans, 1, '缓存命中时不重复扫描');
  assert.equal((await call({ force: true })).at, 2, 'force:true 重新扫描');
  assert.equal(scans, 2, 'force 时确实重扫了一次');
  assert.equal((await call()).at, 2, 'force 的新结果写回缓存');
  assert.equal(scans, 2, '强制刷新后的下一次读取回到缓存');
  assert.equal((await call({ force: 'yes' })).at, 2, '只有 force === true 才跳过缓存');
  assert.equal(scans, 2);
});

test('T-104 autoImportOnFirstRun 写盘后向设置页发 config:changed', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const start = source.indexOf('function autoImportOnFirstRun(');
  const end = source.indexOf('// ---------- 生命周期 ----------', start);
  assert.ok(start >= 0 && end > start, 'autoImportOnFirstRun 函数存在');
  const body = source.slice(start, end);
  const send = body.indexOf(".webContents.send('config:changed')");
  assert.ok(send >= 0, '函数体内发出 config:changed');
  const guard = body.indexOf('settingsWin && !settingsWin.isDestroyed()');
  assert.ok(guard >= 0 && guard < send, '发送前先判 settingsWin 存在且未销毁');
  const save = body.indexOf('config.save()');
  assert.ok(save >= 0 && save < send, '写完盘才通知渲染层');

  // 功能性核对：活的窗口收到一次事件，已销毁的窗口不再发。
  const sent = [];
  const run = (win) => {
    const ctx = vm.createContext({
      settingsWin: win,
      config: { data: { setupWizardDone: false }, save: () => {} },
      importers: {
        buildPlan: () => [{ id: 'a', state: 'importable' }],
        applyPlan: () => ({ added: ['a'], updated: [] }),
      },
      importPlanOptions: () => ({ isInstalled: () => true }),
      updateTrayMenu: () => {},
      pushData: () => {},
      importSummaryCache: null,
    });
    vm.runInContext(body, ctx);
    vm.runInContext('autoImportOnFirstRun(true)', ctx);
  };
  run({ isDestroyed: () => false, webContents: { send: (ch) => sent.push(ch) } });
  assert.deepEqual(sent, ['config:changed'], '设置窗口存在时收到一次 config:changed');
  run({ isDestroyed: () => true, webContents: { send: (ch) => sent.push(ch) } });
  assert.deepEqual(sent, ['config:changed'], '窗口已销毁时不再发送');
});

test('T-104 设置页重新扫描强制刷新，并订阅 config:changed 重读配置', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/renderer/settings.js'), 'utf8');

  const loadStart = source.indexOf('async function loadImportSummary(');
  const loadEnd = source.indexOf('function accountName(', loadStart);
  assert.ok(loadStart >= 0 && loadEnd > loadStart, 'loadImportSummary 存在');
  const load = source.slice(loadStart, loadEnd);
  assert.match(load, /window\.pet\.invoke\('import:summary', \{ force: true \}\)/, 'loadImportSummary 的强制分支传 force:true');
  assert.match(load, /: await window\.pet\.invoke\('import:summary'\)/, '默认分支不带参数，仍走会话缓存');

  const rescanStart = source.indexOf('async function rescanImport(');
  const rescanEnd = source.indexOf("$('#import-accounts')", rescanStart);
  assert.ok(rescanStart >= 0 && rescanEnd > rescanStart, 'rescanImport 存在');
  assert.match(source.slice(rescanStart, rescanEnd), /loadImportSummary\(true\)/, '重新扫描走强制刷新');

  const subStart = source.indexOf("window.pet.on('config:changed'");
  assert.ok(subStart >= 0, '存在 config:changed 订阅');
  const nextOn = source.indexOf('window.pet.on(', subStart + 10);
  const sub = source.slice(subStart, nextOn > subStart ? nextOn : subStart + 900);
  assert.match(sub, /if \(!cfg \|\| dirty\) return;/, '干净才处理，脏时不动 cfg');
  assert.match(sub, /config:get/, '重读配置');
  assert.match(sub, /baseline = clone\(cfg\)/, 'baseline 一起换新');
  assert.match(sub, /renderProviders\(\)/, '重渲染账号列表');
});

/* ---------- T-105 桌宠右键自绘菜单 ---------- */

test('T-105 右键菜单不再 popup 原生菜单，改为自绘窗口 + petmenu:model', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  // 按下时预建的是模型，不再 Menu.buildFromTemplate
  const prepare = source.slice(source.indexOf("ipcMain.on('menu:prepare'"), source.indexOf("ipcMain.on('context-menu'"));
  assert.doesNotMatch(prepare, /Menu\.buildFromTemplate/, 'menu:prepare 不再建原生菜单');
  assert.match(prepare, /petMenuModel\(\)/, 'menu:prepare 预建模型');
  // 松开时主路径走自绘窗口，不再 popup；回落只藏在 fallbackPetMenuPopup 里
  const ctxMenu = source.slice(source.indexOf("ipcMain.on('context-menu'"), source.indexOf("ipcMain.on('petmenu:resize'"));
  assert.doesNotMatch(ctxMenu, /\.popup\(/, 'context-menu 主路径不再 popup');
  assert.match(ctxMenu, /ensurePetMenuWindow\(\)/, 'context-menu 走自绘窗口');
  assert.match(ctxMenu, /petmenu:model/, 'context-menu 向渲染端发模型');
  assert.match(ctxMenu, /fallbackPetMenuPopup/, '超时/建窗失败才回落到原生菜单');
});

test('T-105 petmenu:* IPC 只认 petMenuWin.webContents 发送者', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  for (const ch of ['petmenu:run', 'petmenu:resize', 'petmenu:close']) {
    const start = source.indexOf("ipcMain.on('" + ch + "'");
    assert.ok(start >= 0, ch + ' 有处理器');
    const block = source.slice(start, source.indexOf('});', start) + 3);
    assert.match(block, /e\.sender !== petMenuWin\.webContents/, ch + ' 校验发送者是菜单窗口');
  }
});

test('T-105 菜单关闭路径销毁窗口：destroy 后 petMenuWin 置空，run 先关菜单再跑动作', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const destroy = source.slice(source.indexOf('function destroyPetMenu('), source.indexOf('function fallbackPetMenuPopup('));
  assert.match(destroy, /petMenuWin = null/, '销毁后 petMenuWin 置空');
  assert.match(destroy, /win\.destroy\(\)/, '销毁窗口本体，不留隐藏渲染进程');
  const run = source.slice(source.indexOf("ipcMain.on('petmenu:run'"), source.indexOf("ipcMain.on('petmenu:close'"));
  assert.match(run, /destroyPetMenu\(\)/, 'run 先隐藏菜单');
  assert.match(run, /typeof click === 'function'/, '再执行动作');
});

/* ---------- T-106 首启开设置页时不再叠旧三步引导 ---------- */

// 把 whenReady 里 openSettings('import') 之前的那段切片出来，便于 vm 里跑首启/非首启两条路径。
function t106WhenReadyPrelude(source) {
  const start = source.indexOf('app.whenReady()');
  assert.ok(start >= 0, 'whenReady 存在');
  const open = source.indexOf("if (firstRun) openSettings('import');", start);
  assert.ok(open > start, 'whenReady 里有首启开导入页');
  return source.slice(start, open + "if (firstRun) openSettings('import');".length);
}

test('T-106 首启先把 setupGuideSeen 落盘，再开导入页（源码顺序）', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const whenStart = source.indexOf('app.whenReady()');
  const openAt = source.indexOf("if (firstRun) openSettings('import')", whenStart);
  const guideAt = source.indexOf('config.data.setupGuideSeen = true', whenStart);
  assert.ok(openAt > whenStart && guideAt > whenStart, '两处都在 whenReady 内');
  assert.ok(guideAt < openAt, 'setupGuideSeen 赋值在 openSettings 之前');
  // 赋值与 save 同处 firstRun 条件内（同一行），升级老用户不会走这段。
  const lineStart = source.lastIndexOf('\n', guideAt) + 1;
  const line = source.slice(lineStart, source.indexOf('\n', guideAt));
  assert.match(line, /if \(firstRun\)/, 'setupGuideSeen 只在 firstRun 时置位');
  assert.match(line, /config\.save\(\)/, '置位后立即落盘');
  // autoImportOnFirstRun 里的幂等置位仍保留（语义不变）。
  const fnStart = source.indexOf('function autoImportOnFirstRun(');
  const fnBody = source.slice(fnStart, source.indexOf('// ---------- 生命周期 ----------', fnStart));
  assert.match(fnBody, /config\.data\.setupGuideSeen = true;/, 'autoImportOnFirstRun 依旧置 setupGuideSeen');
});

test('T-106 首启 whenReady 置 setupGuideSeen 并写盘；非首启两者都不发生', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const prelude = t106WhenReadyPrelude(source) + '\n});';
  const runWhenReady = (setupWizardDone) => {
    const saves = [], opens = [];
    const config = { data: { setupWizardDone }, save: () => saves.push(1) };
    const ctx = vm.createContext({
      app: { whenReady: () => ({ then: (fn) => { fn(); } }) },
      config,
      updateScreenAreas: () => {}, syncQuotaRoutes: () => {}, pruneDisabledNotifications: () => {},
      refreshComponentStatus: () => {}, createTray: () => {}, createPetWindow: () => {},
      syncCharRail: () => {}, updateComponentServices: () => {},
      openSettings: (where) => opens.push(where),
    });
    vm.runInContext(prelude, ctx);
    return { config, saves, opens };
  };

  const first = runWhenReady(false);
  assert.equal(first.config.data.setupGuideSeen, true, '首启置 setupGuideSeen');
  assert.ok(first.saves.length >= 1, '首启写盘');
  assert.deepEqual(t101Plain(first.opens), ['import'], '首启仍落在导入页');
  assert.equal(first.config.data.setupWizardDone, false, '不替 autoImportOnFirstRun 置 setupWizardDone');

  const upgrade = runWhenReady(true);
  assert.equal(upgrade.config.data.setupGuideSeen, undefined, '升级老用户不动 setupGuideSeen');
  assert.deepEqual(upgrade.saves, [], '升级老用户不写盘');
  assert.deepEqual(upgrade.opens, [], '升级老用户不强制开设置页');
});

/* ---------- T-108 MiniMax Code 预置 ---------- */

test('T-108 MiniMax Code preset is recognized by its exact executable and borrows the minimax portrait', () => {
  const { AGENT_PRESETS } = require('../src/main/config');
  const ids = AGENT_PRESETS.map((a) => a.id);
  const preset = AGENT_PRESETS.find((a) => a.id === 'minimax-code');
  assert.ok(preset, 'AGENT_PRESETS 应包含 minimax-code');
  assert.equal(preset.name, 'MiniMax Code');
  assert.equal(preset.process, 'MiniMax Code.exe', '进程名必须精确到含空格的 exe');
  assert.equal(preset.look, 'minimax', '借用内置 MiniMax 娘立绘');
  assert.equal(preset.url, 'https://www.minimax.io');
  assert.equal(preset.dir, undefined, '第一步不走目录扫描');
  assert.equal(preset.modelFile, undefined, '第一步不读模型状态');
  assert.equal(preset.portraitOnly, undefined, '不是 portraitOnly 角色');
  assert.ok(ids.indexOf('minimax-code') > ids.indexOf('pi'), '放在 pi 之后');
  assert.ok(ids.indexOf('minimax-code') < ids.indexOf('yuanbao'), '放在 yuanbao 之前');
});

test('T-108 MiniMax Code resolves through the existing charOf/look portrait path', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const slice = source.slice(source.indexOf('function agents()'), source.indexOf('function characterImages('));
  const minimax = { id: 'minimax', name: 'MiniMax 娘', keys: ['minimax'], colors: ['#733650', '#9c5775', '#ba849c'], portraitOnly: true };
  const preset = require('../src/main/config').AGENT_PRESETS.find((a) => a.id === 'minimax-code');
  const ctx = vm.createContext({
    CHARACTERS: [minimax],
    config: { data: { agents: [preset], providers: [] } },
    enabledProviders: () => [],
    agentModel: { info: () => null },
    portraitGate: require('../src/shared/portrait-gate'),
    lastActivity: { details: {} },
  });
  vm.runInContext(slice, ctx);
  // 自定义 agent 保留自己的 id，立绘由 look 借到 MiniMax 娘（characterImages 按 look 兜底）。
  assert.equal(vm.runInContext("mascotOf('minimax-code')", ctx), 'minimax-code');
  assert.equal(vm.runInContext("charOf('minimax-code')", ctx), 'minimax-code');
  const entry = vm.runInContext("allCharacters().find((c) => c.id === 'minimax-code')", ctx);
  assert.equal(entry.look, 'minimax', '立绘口径指向 MiniMax 娘');
  assert.deepEqual(Array.from(entry.colors), minimax.colors, '配色沿用 MiniMax 娘');
  assert.equal(vm.runInContext("charOf('minimax')", ctx), 'minimax', 'look 目标能被解析');
});

test('T-108 MiniMax Code foreground process matches its preset before any other rule', () => {
  const { AGENT_PRESETS } = require('../src/main/config');
  const win = { title: 'MiniMax Code', processName: 'MiniMax Code.exe' };
  assert.equal(activity.characterForWindow(win, AGENT_PRESETS), 'minimax-code');
  assert.equal(activity.routeForWindow(win, {}, [], AGENT_PRESETS), 'minimax-code');
  // 精确匹配：多一个字或少一个字都不命中
  assert.equal(activity.characterForWindow({ title: 'unrelated', processName: 'MiniMax Code Beta.exe' }, AGENT_PRESETS), null);
  assert.equal(activity.characterForWindow({ title: 'unrelated', processName: 'MiniMax.exe' }, AGENT_PRESETS), null);
  // 其他预置仍按自己的进程命中，不会被 minimax-code 抢走
  assert.equal(activity.characterForWindow({ title: 'unrelated', processName: 'Cursor.exe' }, AGENT_PRESETS), 'cursor');
});

test('T-109 老配置补新预设：无会话目录但本机找得到 exe 的预置也补进 agents', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const start = source.indexOf('if (config.data.agents) {');
  const end = source.indexOf('config.data.agents = AGENT_PRESETS.filter(', start);
  assert.ok(start >= 0 && end > start, '老配置补预设段存在');
  const slice = source.slice(start, end);

  const presets = () => ([
    { id: 'minimax-code', name: 'MiniMax Code', process: 'MiniMax Code.exe', url: 'https://www.minimax.io' },
    { id: 'pi', name: 'Pi', process: 'pi.exe', dir: path.join(os.tmpdir(), 't109-missing-pi'), url: 'https://pi.dev' },
  ]);
  const run = (agents, specs, { dirExists = false } = {}) => {
    const saves = [], trays = [], pushes = [];
    const config = { data: { agents }, save: () => saves.push(1) };
    const ctx = vm.createContext({
      config,
      AGENT_PRESETS: presets(),
      launcher: { agentSpec: (p) => specs[p.id] || null },
      fs: { existsSync: () => dirExists },
      updateTrayMenu: () => trays.push(1),
      pushData: () => pushes.push(1),
    });
    vm.runInContext(`function mergePresets() {\n${slice}\n}\nmergePresets();`, ctx);
    return { config, saves, trays, pushes };
  };

  // 1) 只补本机能确认装了 exe 的；有 process 但只解析成 url 的不补
  const first = run([], {
    'minimax-code': { kind: 'app', target: 'C:\\x\\MiniMax Code.exe' },
    pi: { kind: 'url' },
  });
  assert.deepEqual(t101Plain(first.config.data.agents.map((a) => a.id)), ['minimax-code'], '只补 app 型预置，url 型不补');
  assert.equal(first.config.data.agents[0].name, 'MiniMax Code');
  assert.equal(first.saves.length, 1, '有新增才写盘');
  assert.equal(first.trays.length, 1);
  assert.equal(first.pushes.length, 1);

  // 2) 已有同 id 条目（用户改过 name/target）不覆盖、不重复添加
  const second = run(
    [{ id: 'minimax-code', name: '我的 MiniMax', target: 'D:\\custom.exe' }],
    { 'minimax-code': { kind: 'app', target: 'C:\\x\\MiniMax Code.exe' } },
  );
  assert.equal(second.config.data.agents.length, 1, '不重复添加');
  assert.equal(second.config.data.agents[0].name, '我的 MiniMax', '保留用户改过的 name');
  assert.equal(second.config.data.agents[0].target, 'D:\\custom.exe', '保留用户改过的 target');
  assert.equal(second.saves.length, 0, '无变化不写盘');

  // 3) 幂等：连跑两次结果一致，第二次不再写盘
  const specs = { 'minimax-code': { kind: 'app', target: 'C:\\x\\MiniMax Code.exe' } };
  const once = run([], specs);
  const twice = run(once.config.data.agents, specs);
  assert.deepEqual(t101Plain(twice.config.data.agents), t101Plain(once.config.data.agents), '第二次启动不再改 agents');
  assert.equal(twice.saves.length, 0, '第二次启动不重复写盘');

  // 4) 原有 dir 型分支：目录存在且条目缺失就整条补进来
  const dirRun = run([], { 'minimax-code': { kind: 'url' } }, { dirExists: true });
  assert.deepEqual(t101Plain(dirRun.config.data.agents.map((a) => a.id)), ['pi'], 'dir 存在时补 dir 型预置');
  assert.deepEqual(t101Plain(dirRun.config.data.agents[0]), t101Plain(presets().find((p) => p.id === 'pi')), '整条补入 preset');
});




test('deleted agent preset does not resurrect on restart (agentsSeen tombstone); existing presets and model-field merge unaffected', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const start = source.indexOf('if (config.data.agents) {');
  const end = source.indexOf('config.data.agents = AGENT_PRESETS.filter(', start);
  assert.ok(start >= 0 && end > start, '老配置补预设段存在');
  const slice = source.slice(start, end);

  const presets = () => ([
    { id: 'minimax-code', name: 'MiniMax Code', process: 'MiniMax Code.exe', url: 'https://www.minimax.io' },
    { id: 'pi', name: 'Pi', process: 'pi.exe', dir: path.join(os.tmpdir(), 't157-missing-pi'), modelFile: 'C:/pi/settings.json', url: 'https://pi.dev' },
  ]);
  const run = (agents, agentsSeen, specs, { dirExists = false } = {}) => {
    const saves = [], trays = [], pushes = [];
    const config = { data: { agents, agentsSeen }, save: () => saves.push(1) };
    const ctx = vm.createContext({
      config,
      AGENT_PRESETS: presets(),
      launcher: { agentSpec: (p) => specs[p.id] || null },
      fs: { existsSync: () => dirExists },
      updateTrayMenu: () => trays.push(1),
      pushData: () => pushes.push(1),
    });
    vm.runInContext('function mergePresets() {\n' + slice + '\n}\nmergePresets();', ctx);
    return { config, saves, trays, pushes };
  };

  // 删掉的预置不复活：agentsSeen 有墓碑 → 不补回
  const deleted = run([], ['minimax-code', 'pi'], { 'minimax-code': { kind: 'app' } });
  assert.deepEqual(t101Plain(deleted.config.data.agents).map((a) => a.id), [], '删过的预置不再复活');
  assert.equal(deleted.saves.length, 0, '没有变化不写盘');

  // 没墓碑的照旧补（升级后首次启动：agentsSeen 为空 → 行为与今天一致）
  const fresh = run([], [], { 'minimax-code': { kind: 'app' } });
  assert.deepEqual(t101Plain(fresh.config.data.agents).map((a) => a.id), ['minimax-code'], '没墓碑的预置照旧补进来');
  assert.equal(fresh.saves.length, 1, '有新增才写盘');

  // 已合入过的预置记进 agentsSeen，下次删除才不再复活
  assert.deepEqual(t101Plain(fresh.config.data.agentsSeen), ['minimax-code'], '只记真合入过 agents 的预置 id（pi 没装，不打墓碑）');
  const again = run(fresh.config.data.agents, fresh.config.data.agentsSeen, { 'minimax-code': { kind: 'app' } });
  assert.equal(again.saves.length, 0, '第二次启动不再改 agents');
  assert.deepEqual(t101Plain(again.config.data.agentsSeen), ['minimax-code'], 'agentsSeen 不重复累积');

  // 首启没装的预置不该打墓碑：之后才装上的能补进来（性质②）
  const later = run([], ['minimax-code'], { 'minimax-code': { kind: 'app' } }, { dirExists: true });
  assert.deepEqual(t101Plain(later.config.data.agents.map((a) => a.id)), ['pi'], '之后才装的预置能补进来');
  assert.deepEqual(t101Plain(later.config.data.agentsSeen), ['minimax-code', 'pi'], 'agentsSeen 记下补进来的预置 id');

  // 没装过的预置不打墓碑（性质①）：dir 型同理
  const notInstalled = run([], ['pi'], {}, { dirExists: true });
  assert.deepEqual(t101Plain(notInstalled.config.data.agents.map((a) => a.id)), [], '没装的预置不补进来');

  // 已有条目 + 新增模型字段：照旧合并，不受墓碑影响
  const merged = run([{ id: 'pi', name: 'Pi' }], ['minimax-code', 'pi'], { 'minimax-code': { kind: 'app' } }, { dirExists: true });
  assert.equal(merged.config.data.agents.find((a) => a.id === 'pi').modelFile, 'C:/pi/settings.json', '已有条目补上模型字段');
  assert.equal(merged.saves.length, 1, '模型字段变了要写盘');
});

test('first-run agents seeding records agentsSeen so later deletions stick', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const start = source.indexOf('config.data.agents = AGENT_PRESETS.filter(');
  const end = source.indexOf('  });', start);
  assert.ok(start >= 0 && end > start, '首启播种段存在');
  const slice = source.slice(start, end);

  const saves = [];
  const config = { data: {}, save: () => saves.push(1) };
  const ctx = vm.createContext({
    config,
    AGENT_PRESETS: [{ id: 'cursor', name: 'Cursor' }, { id: 'pi', name: 'Pi' }],
    launcher: { agentSpec: (p) => (p.id === 'cursor' ? { kind: 'app' } : { kind: 'url' }) },
    fs: { existsSync: () => false },
    updateTrayMenu: () => {},
    pushData: () => {},
  });
  vm.runInContext(slice, ctx);
  assert.deepEqual(t101Plain(config.data.agents).map((a) => a.id), ['cursor'], '首启只播种本机装了的预置');
  assert.deepEqual(t101Plain(config.data.agentsSeen), ['cursor'], '首启只记真播种进去的预置 id');
  assert.equal(saves.length, 1, '首启播种要写盘');
});
test('T-111 cliPath 优先级：配置路径 > TEAM_PM_CLI > APPDATA 默认，相对路径忽略', (t) => {
  const projectStatus = require('../src/main/project-status');
  const previousEnv = process.env.TEAM_PM_CLI;
  const previousAppData = process.env.APPDATA;
  t.after(() => {
    projectStatus.setCliPath('');
    if (previousEnv === undefined) delete process.env.TEAM_PM_CLI;
    else process.env.TEAM_PM_CLI = previousEnv;
    if (previousAppData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = previousAppData;
  });

  process.env.APPDATA = 'C:\\Users\\tester\\AppData\\Roaming';
  delete process.env.TEAM_PM_CLI;
  const defaultPath = process.platform === 'win32' && process.env.APPDATA
    ? path.join(process.env.APPDATA, 'npm', 'node_modules', 'project-team-pm', 'bin', 'team.mjs')
    : '';

  projectStatus.setCliPath('C:\\tools\\team.mjs');
  assert.equal(projectStatus.cliPath(), 'C:\\tools\\team.mjs', '设置里的绝对路径优先');

  projectStatus.setCliPath('team.mjs');
  assert.equal(projectStatus.cliPath(), defaultPath, '相对路径被忽略，回落到默认查找位置');

  process.env.TEAM_PM_CLI = 'D:\\env\\team.mjs';
  assert.equal(projectStatus.cliPath(), 'D:\\env\\team.mjs', '没有配置路径时用环境变量');

  projectStatus.setCliPath('C:\\tools\\team.mjs');
  assert.equal(projectStatus.cliPath(), 'C:\\tools\\team.mjs', '配置路径优先于环境变量');

  projectStatus.setCliPath('   ');
  assert.equal(projectStatus.cliPath(), 'D:\\env\\team.mjs', '空白配置等于留空，继续回落');
});

test('T-246 cliPath：本机有 Schlenk 时优先于旧 project-team-pm，并迁移已保存旧路径', (t) => {
  const projectStatus = require('../src/main/project-status');
  const previousEnv = process.env.TEAM_PM_CLI;
  const previousAppData = process.env.APPDATA;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spectretta-pm-cli-'));
  t.after(() => {
    projectStatus.setCliPath('');
    if (previousEnv === undefined) delete process.env.TEAM_PM_CLI;
    else process.env.TEAM_PM_CLI = previousEnv;
    if (previousAppData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = previousAppData;
    fs.rmSync(root, { recursive: true, force: true });
  });

  process.env.APPDATA = path.join(root, 'Roaming');
  delete process.env.TEAM_PM_CLI;
  const schlenk = path.join(process.env.APPDATA, 'npm', 'node_modules', 'schlenk', 'bin', 'schlenk.mjs');
  const legacy = path.join(process.env.APPDATA, 'npm', 'node_modules', 'project-team-pm', 'bin', 'team.mjs');
  fs.mkdirSync(path.dirname(schlenk), { recursive: true });
  fs.mkdirSync(path.dirname(legacy), { recursive: true });
  fs.writeFileSync(schlenk, '// schlenk\n');
  fs.writeFileSync(legacy, '// legacy\n');

  projectStatus.setCliPath('');
  assert.equal(projectStatus.cliPath(), schlenk, '自动查找优先 Schlenk');

  projectStatus.setCliPath(legacy);
  assert.equal(projectStatus.cliPath(), schlenk, '已保存的旧全局路径迁移到 Schlenk');
  assert.equal(projectStatus.migrateLegacyPmCliPath(legacy), schlenk);
});

test('T-111 设置页提供 PM CLI 路径输入并说明安装方式', () => {
  const html = fs.readFileSync(path.join(__dirname, '../src/renderer/settings.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '../src/renderer/settings.js'), 'utf8');
  assert.match(html, /id="pm-cli-path"/, '设置页有 PM CLI 路径输入框');
  assert.match(html, /自定义 Schlenk 路径/);
  assert.match(html, /id="component-pm">获取 Schlenk/);
  assert.match(js, /cfg\.pmCliPath \|\| ''/, '渲染组件时把配置值回填输入框');
  assert.match(js, /cfg\.pmCliPath = e\.target\.value/, '输入写回配置并点亮保存');
  assert.match(js, /未找到 Schlenk。请检查自定义路径或安装 Schlenk/);
  assert.match(js, /SCHLENK_RELEASES_URL = 'https:\/\/github\.com\/akane-503\/project-team-pm\/releases'/, '获取 Schlenk 入口仍指向现发行仓');
});

test('T-111 defaultConfig 带空的 pmCliPath', () => {
  assert.equal(require('../src/main/config').defaultConfig().pmCliPath, '');
});

// ---------- T-112 内置扩展部署（装完即配好） ----------
// 全部用临时目录造假 resources/userData，不读真实安装。
function bundledFixture() {
  const { COMPONENT_FILES, installBundledComponents } = require('../src/main/components');
  const { createHash } = require('node:crypto');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toolperch-bundled-'));
  const resources = path.join(dir, 'resources');
  const userData = path.join(dir, 'userData');
  const catalog = { schema: 1, appVersion: '9.9.9', components: {} };
  for (const [id, files] of Object.entries(COMPONENT_FILES)) {
    const payloadDir = path.join(resources, 'component-payloads', id);
    const hashes = {};
    for (const name of files) {
      const content = 'bundled ' + id + ' :: ' + name;
      const file = path.join(payloadDir, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content);
      hashes[name] = createHash('sha256').update(content).digest('hex');
    }
    catalog.components[id] = { files: hashes };
  }
  fs.writeFileSync(path.join(resources, 'component-catalog.json'), JSON.stringify(catalog));
  const run = (version = '9.9.9') => installBundledComponents({ resources, userData, version });
  return { dir, resources, userData, catalog, run };
}

test('T-112 内置扩展部署：catalog+payload 齐全时装到 userData/components 且哈希一致', (t) => {
  const { dir, userData, catalog, run } = bundledFixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const result = run();
  assert.deepEqual([...result.installed].sort(), ['handoff', 'model-api'], '两个内置扩展都部署');
  const { createHash } = require('node:crypto');
  for (const [id, component] of Object.entries(catalog.components)) {
    for (const name of Object.keys(component.files)) {
      const deployed = path.join(userData, 'components', id, name);
      const hash = createHash('sha256').update(fs.readFileSync(deployed)).digest('hex');
      assert.equal(hash, component.files[name], id + '/' + name + ' 哈希一致');
    }
  }
});

test('T-112 内置扩展已安装且校验通过时跳过、不重写', (t) => {
  const { dir, userData, run } = bundledFixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.deepEqual([...run().installed].sort(), ['handoff', 'model-api']);
  const stamps = {
    'model-api': path.join(userData, 'components', 'model-api', 'src', 'main', 'quips.js'),
    handoff: path.join(userData, 'components', 'handoff', 'src', 'main', 'handoff.js'),
  };
  const stamp = new Date('2001-02-03T04:05:06.000Z');
  for (const file of Object.values(stamps)) fs.utimesSync(file, stamp, stamp);
  const second = run();
  assert.deepEqual(second.installed, [], '第二次全部跳过');
  assert.deepEqual(second.skipped.map((s) => s.id).sort(), ['handoff', 'model-api']);
  assert.ok(second.skipped.every((s) => s.reason === 'already-installed'));
  for (const file of Object.values(stamps)) assert.equal(fs.statSync(file).mtimeMs, stamp.getTime(), '已部署文件未被重写');
});

test('T-112 内置扩展文件被改坏时重新部署并恢复哈希', (t) => {
  const { dir, userData, catalog, run } = bundledFixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.deepEqual([...run().installed].sort(), ['handoff', 'model-api']);
  const corrupt = path.join(userData, 'components', 'handoff', 'src', 'main', 'handoff.js');
  fs.writeFileSync(corrupt, 'corrupted');
  const result = run();
  assert.ok(result.installed.includes('handoff'), '坏掉的文件重新部署');
  assert.ok(!result.installed.includes('model-api'), '完好的组件不重装');
  const { createHash } = require('node:crypto');
  const hash = createHash('sha256').update(fs.readFileSync(corrupt)).digest('hex');
  assert.equal(hash, catalog.components.handoff.files['src/main/handoff.js'], '重新部署后哈希恢复');
});

test('T-112 内置扩展：catalog 版本不符或 payload 缺失时返回空 installed 且不抛', (t) => {
  const { dir, resources, run } = bundledFixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.deepEqual(run('0.0.0').installed, [], 'catalog 版本不符不部署');
  fs.rmSync(path.join(resources, 'component-payloads'), { recursive: true, force: true });
  const result = run();
  assert.deepEqual(result.installed, [], 'payload 缺失不部署');
  assert.deepEqual(result.skipped.map((s) => s.id).sort(), ['handoff', 'model-api']);
});

test('T-112 内置扩展只写 userData/components 之下，不碰其它文件', (t) => {
  const { dir, resources, userData, run } = bundledFixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const keepConfig = path.join(userData, 'config.json');
  const keepOther = path.join(userData, 'other', 'keep.txt');
  const keepResource = path.join(resources, 'sentinel.txt');
  fs.mkdirSync(path.dirname(keepOther), { recursive: true });
  fs.writeFileSync(keepConfig, '{"fixture":true}');
  fs.writeFileSync(keepOther, 'keep me');
  fs.writeFileSync(keepResource, 'resource sentinel');
  const snapshot = () => ({
    config: fs.readFileSync(keepConfig, 'utf8'),
    other: fs.readFileSync(keepOther, 'utf8'),
    resource: fs.readFileSync(keepResource, 'utf8'),
  });
  const before = snapshot();
  run();
  assert.deepEqual(snapshot(), before, 'components 之外的文件原样保留');
  const entries = fs.readdirSync(path.join(userData, 'components')).sort();
  assert.deepEqual(entries, ['handoff', 'model-api'], 'components 下只有两个组件目录，无临时残留');
});

// ---------- T-113 内置 PM 命令行部署（装完即用） ----------
// 全部用临时目录造假 resources/userData，不读真实安装。
function pmFixture() {
  const { installBundledPm } = require('../src/main/components');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toolperch-pm-'));
  const resources = path.join(dir, 'resources');
  const userData = path.join(dir, 'userData');
  const payload = path.join(resources, 'pm-cli');
  fs.mkdirSync(path.join(payload, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(payload, 'skill', 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(payload, 'bin', 'team.mjs'), '#!/usr/bin/env node\nconsole.log("pm cli");\n');
  fs.writeFileSync(path.join(payload, 'skill', 'scripts', 'team.mjs'), '// skill scripts team\n');
  fs.writeFileSync(path.join(payload, 'pm-cli.json'), JSON.stringify({ schema: 1, appVersion: '9.9.9', source: 'project-team-pm', version: '0.3.1' }));
  const run = () => installBundledPm({ resources, userData });
  return { dir, resources, userData, payload, run };
}

test('T-113 内置 PM：payload 存在且目标不存在时部署并返回 cli 路径与版本', (t) => {
  const { dir, userData, payload, run } = pmFixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const result = run();
  assert.ok(result, '部署成功返回对象');
  const cli = path.join(userData, 'pm-cli', 'bin', 'team.mjs');
  assert.equal(result.cli, cli, '返回 userData/pm-cli/bin/team.mjs 绝对路径');
  assert.equal(result.version, '0.3.1', '返回 pm-cli.json 里的版本');
  assert.equal(fs.readFileSync(cli, 'utf8'), fs.readFileSync(path.join(payload, 'bin', 'team.mjs'), 'utf8'), '目标文件与源一致');
});

test('T-113 内置 PM：目标已存在则不重写（内容/mtime 不变）', (t) => {
  const { dir, userData, run } = pmFixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.ok(run(), '首次部署成功');
  const cli = path.join(userData, 'pm-cli', 'bin', 'team.mjs');
  fs.writeFileSync(cli, 'custom content that must be kept');
  const stamp = new Date('2001-02-03T04:05:06.000Z');
  fs.utimesSync(cli, stamp, stamp);
  const second = run();
  assert.equal(second.cli, cli, '仍返回已有 cli 路径');
  assert.equal(fs.readFileSync(cli, 'utf8'), 'custom content that must be kept', '已有文件内容不变');
  assert.equal(fs.statSync(cli).mtimeMs, stamp.getTime(), '已有文件 mtime 不变');
});

test('T-113 内置 PM：payload 缺失返回 null 且不抛', (t) => {
  const { dir, resources, userData, run } = pmFixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.rmSync(path.join(resources, 'pm-cli'), { recursive: true, force: true });
  assert.equal(run(), null, 'payload 缺失返回 null');
  assert.equal(fs.existsSync(path.join(userData, 'pm-cli')), false, '不产生目标目录');
});

test('T-113 内置 PM：只写 userData 之下，不碰其它文件', (t) => {
  const { dir, resources, userData, run } = pmFixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const keepConfig = path.join(userData, 'config.json');
  const keepOther = path.join(userData, 'other', 'keep.txt');
  const keepResource = path.join(resources, 'sentinel.txt');
  fs.mkdirSync(path.dirname(keepOther), { recursive: true });
  fs.writeFileSync(keepConfig, '{"fixture":true}');
  fs.writeFileSync(keepOther, 'keep me');
  fs.writeFileSync(keepResource, 'resource sentinel');
  const snapshot = () => ({
    config: fs.readFileSync(keepConfig, 'utf8'),
    other: fs.readFileSync(keepOther, 'utf8'),
    resource: fs.readFileSync(keepResource, 'utf8'),
  });
  const before = snapshot();
  assert.ok(run(), '部署成功');
  assert.deepEqual(snapshot(), before, 'pm-cli 之外的文件原样保留');
  assert.deepEqual(fs.readdirSync(userData).sort(), ['config.json', 'other', 'pm-cli'], 'userData 下无 pm-cli.tmp-* 临时残留');
});

test('T-113 main 侧顺序：先部署内置 PM 再接 cliPath，firstRun 才启用 PM', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const deployAt = source.indexOf('components.installBundledPm');
  assert.ok(deployAt >= 0, 'installBundledPm 调用存在');
  const startupSetCliAt = source.indexOf('projectStatus.setCliPath(config.data.pmCliPath)');
  assert.ok(startupSetCliAt >= 0, '启动期 setCliPath(config.data.pmCliPath) 存在');
  assert.ok(startupSetCliAt < deployAt, '先检查用户的 CLI 配置');
  assert.ok(source.indexOf('projectStatus.setCliPath(config.data.pmCliPath)', deployAt) > deployAt, '内置部署后重新读取有效入口');
  const whenReadyAt = source.indexOf('app.whenReady().then');
  assert.ok(whenReadyAt >= 0, 'whenReady 存在');
  const refreshAt = source.indexOf('refreshComponentStatus();', whenReadyAt);
  assert.ok(refreshAt >= 0, 'whenReady 里调用 refreshComponentStatus');
  assert.ok(deployAt < refreshAt, 'installBundledPm 调用在 refreshComponentStatus 之前');
  const pmEnableAt = source.indexOf('config.data.components.pm = true');
  assert.ok(pmEnableAt >= 0, '存在 components.pm 启用语句');
  assert.ok(pmEnableAt > whenReadyAt && pmEnableAt < refreshAt, '启用 PM 在 whenReady 里且先于 refreshComponentStatus');
  assert.match(source.slice(Math.max(0, pmEnableAt - 300), pmEnableAt + 80), /firstRun && projectStatus\.pmCliAvailable\(\)/, 'components.pm 启用受 firstRun 与 pmCliAvailable 门控');
});

test('T-113 构建侧：writePmCliPayload 复制 payload 并写 pm-cli.json，源缺关键文件时失败', (t) => {
  const { writePmCliPayload } = require('./build-components');
  const source = fs.mkdtempSync(path.join(os.tmpdir(), 'toolperch-pmsrc-'));
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'toolperch-pmws-'));
  const previous = process.env.TEAM_PM_SRC;
  t.after(() => {
    fs.rmSync(source, { recursive: true, force: true });
    fs.rmSync(workspace, { recursive: true, force: true });
    if (previous === undefined) delete process.env.TEAM_PM_SRC;
    else process.env.TEAM_PM_SRC = previous;
  });
  process.env.TEAM_PM_SRC = source;
  for (const dir of ['bin', 'skill/scripts', 'src', 'adapters', 'templates']) fs.mkdirSync(path.join(source, dir), { recursive: true });
  fs.writeFileSync(path.join(source, 'bin', 'team.mjs'), 'bin team');
  fs.writeFileSync(path.join(source, 'bin', 'schlenk.mjs'), 'bin schlenk');
  fs.writeFileSync(path.join(source, 'skill', 'pm-rules.json'), '{}');
  fs.writeFileSync(path.join(source, 'skill', 'scripts', 'team.mjs'), 'skill team');
  fs.writeFileSync(path.join(source, 'src', 'board.mjs'), 'src board');
  fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify({ name: 'schlenk', version: '0.4.0' }));
  const version = writePmCliPayload(source, workspace, '9.9.9');
  assert.equal(version, '0.4.0', '返回 package.json 版本');
  assert.equal(fs.readFileSync(path.join(workspace, 'pm-cli', 'bin', 'team.mjs'), 'utf8'), 'bin team');
  assert.equal(fs.readFileSync(path.join(workspace, 'pm-cli', 'skill', 'scripts', 'team.mjs'), 'utf8'), 'skill team');
  const meta = JSON.parse(fs.readFileSync(path.join(workspace, 'pm-cli', 'pm-cli.json'), 'utf8'));
  assert.deepEqual(meta, { schema: 1, appVersion: '9.9.9', source: 'schlenk', version: '0.4.0' });
  fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify({ name: 'schlenk', version: '0.5.1' }));
  assert.equal(writePmCliPayload(source, workspace, '9.9.9'), '0.5.1', 'T-252 接受 Schlenk 0.5.x');
  fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify({ name: 'schlenk', version: '0.3.1' }));
  assert.throws(() => writePmCliPayload(source, workspace, '9.9.9'), /Expected Schlenk 0\.4\.x or 0\.5\.x/, '拒绝过旧 Schlenk');
  fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify({ name: 'schlenk', version: '0.4.0' }));
  fs.rmSync(path.join(source, 'src', 'board.mjs'));
  assert.throws(() => writePmCliPayload(source, workspace, '9.9.9'), /missing src\/board\.mjs/, '源缺关键文件时构建失败');
});

test('T-246 内置 PM：source=schlenk 时部署 bin/schlenk.mjs 并校验关键文件', (t) => {
  const { installBundledPm } = require('../src/main/components');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spectretta-schlenk-pm-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const resources = path.join(dir, 'resources');
  const userData = path.join(dir, 'userData');
  const payload = path.join(resources, 'pm-cli');
  for (const name of ['bin', 'skill/scripts', 'src']) fs.mkdirSync(path.join(payload, name), { recursive: true });
  fs.writeFileSync(path.join(payload, 'bin', 'team.mjs'), 'team launcher\n');
  fs.writeFileSync(path.join(payload, 'bin', 'schlenk.mjs'), 'schlenk launcher\n');
  fs.writeFileSync(path.join(payload, 'skill', 'pm-rules.json'), '{}');
  fs.writeFileSync(path.join(payload, 'skill', 'scripts', 'team.mjs'), 'skill team\n');
  fs.writeFileSync(path.join(payload, 'src', 'board.mjs'), 'board\n');
  fs.writeFileSync(path.join(payload, 'pm-cli.json'), JSON.stringify({
    schema: 1, appVersion: '9.9.9', source: 'schlenk', version: '0.4.0'
  }));
  const result = installBundledPm({ resources, userData });
  assert.ok(result, 'Schlenk payload 部署成功');
  assert.equal(result.version, '0.4.0');
  assert.equal(result.cli, path.join(userData, 'pm-cli', 'bin', 'schlenk.mjs'));
  assert.equal(fs.readFileSync(result.cli, 'utf8'), 'schlenk launcher\n');
});

test('T-246 pmSourceDir：无 TEAM_PM_SRC 时可落到 Active/schlenk 候选', () => {
  const { pmSourceDir } = require('./build-components');
  const previous = process.env.TEAM_PM_SRC;
  try {
    delete process.env.TEAM_PM_SRC;
    const root = path.resolve(__dirname, '..');
    const resolved = pmSourceDir(root);
    assert.ok(fs.existsSync(path.join(resolved, 'bin', 'schlenk.mjs')), '能解析到带 schlenk.mjs 的源');
    assert.match(resolved.replace(/\\/g, '/'), /schlenk$/i);
  } finally {
    if (previous === undefined) delete process.env.TEAM_PM_SRC;
    else process.env.TEAM_PM_SRC = previous;
  }
});

test('T-246 控制面文档指向 Schlenk 而非旧 project-team-pm 路径', () => {
  const doc = fs.readFileSync(path.join(__dirname, '../docs/control-plane.md'), 'utf8');
  assert.match(doc, /D:\/01_Projects\/Active\/schlenk/);
  assert.match(doc, /bin\/schlenk\.mjs/);
  assert.doesNotMatch(doc, /D:\/01_Projects\/Active\/project-team-pm/);
  assert.doesNotMatch(doc, /D:\\01_Projects\\Active\\ai-pet/);
});

test('Gemini with no CLI foreground reports external web instead of falling back to the CLI relay', () => {
  const main = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const ctx = vm.createContext({
    ...capabilityStubs(true),
    foreground: {}, recent: {},
    quotaRoutes: { gemini: { mode: 'unmatched' } },
    enabledProviders: () => [{ id: 'gemini', type: 'gemini', auth: 'relay', baseUrl: 'https://chat.ekt.cc/v1' }],
    roleQuotaRoute: (_character, _tool, route) => route,
  });
  vm.runInContext(main.slice(main.indexOf('function focusedQuotaRoute('), main.indexOf('function characterFocus(')), ctx);
  const route = (character) => ({ ...vm.runInContext(`focusedQuotaRoute(${JSON.stringify(character)})`, ctx) });
  // 无 focus：不得回落到 quotaRoutes.gemini（CLI 中转站），而是中性 external 网页版。
  assert.deepEqual(route('gemini'), { tool: 'gemini', mode: 'external', label: 'Gemini 网页版' });
  // quotaTool 为 null（桌面版/网页版兜底）时同样 external，不读 CLI 路由。
  ctx.foreground = { character: 'gemini', quotaTool: null, at: Date.now() };
  assert.deepEqual(route('gemini'), { tool: 'gemini', mode: 'external', label: 'Gemini 网页版' });
  // 终端 Gemini CLI（quotaTool === 'gemini'）仍挂 CLI 路由、标签仍为 Gemini CLI。
  ctx.quotaRoutes.gemini = { mode: 'matched', id: 'route' };
  ctx.foreground = { character: 'gemini', quotaTool: 'gemini', at: Date.now() };
  assert.deepEqual(route('gemini'), { tool: 'gemini', mode: 'matched', id: 'route', label: 'Gemini CLI' });
  // 桌面版/网页版前台：quotaDisplay 优先，label 取现有显示名，不读 CLI 路由。
  ctx.foreground = { character: 'gemini', quotaTool: null, quotaDisplay: 'Gemini 桌面版', at: Date.now() };
  assert.deepEqual(route('gemini'), { tool: 'gemini', mode: 'external', label: 'Gemini 桌面版' });
});

test('news feedsFor filters preset sources by newsPresetOff and keeps custom RSS', () => {
  const file = path.resolve(__dirname, '../src/main/news.js');
  const native = createRequire(file); const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    module, exports: module.exports, __dirname: path.dirname(file), __filename: file,
    require: (id) => (id === './http' ? { request: () => {}, requestRetry: () => {} } : native(id)),
    process, Buffer, console, setTimeout, clearTimeout, URL,
  }, { filename: file });
  const news = module.exports;
  const presetNames = news.PRESETS.map((p) => p.name);
  assert.equal(presetNames.length, 5, '5 个预设源');
  const gemini = presetNames.find((n) => /Gemini CLI/.test(n));
  assert.ok(gemini, 'Gemini CLI 预设存在');

  // toolNews 开、无静音 => 5 个预设全返回
  assert.deepEqual(news.feedsFor({ toolNews: true }).map((f) => f.name), presetNames);

  // 静音 Gemini CLI：该源被过滤，其余 4 个仍在
  const filtered = news.feedsFor({ toolNews: true, newsPresetOff: [gemini] }).map((f) => f.name);
  assert.equal(filtered.length, 4);
  assert.ok(!filtered.includes(gemini));
  assert.deepEqual(filtered, presetNames.filter((n) => n !== gemini));

  // 未知名称忽略：不影响任何预设源
  assert.deepEqual(news.feedsFor({ toolNews: true, newsPresetOff: ['不存在的源'] }).map((f) => f.name), presetNames);

  // 与自定义 rss 共存：静音只作用于预设，自定义 rss 不受影响
  const mixed = news.feedsFor({ toolNews: true, newsPresetOff: [gemini], rss: true, rssFeeds: [{ name: '自定义源', url: 'https://example.com/feed.xml', enabled: true }] });
  assert.ok(mixed.some((f) => f.name === '自定义源'));
  assert.ok(!mixed.some((f) => f.name === gemini));

  // toolNews:false 时所有预设都不返回（保持现状）
  assert.equal(news.feedsFor({ toolNews: false, newsPresetOff: [gemini] }).length, 0);

  // 缺字段 / 非数组按空处理，不报错
  assert.equal(news.feedsFor({ toolNews: true }).length, 5);
  assert.equal(news.feedsFor({ toolNews: true, newsPresetOff: 'Gemini CLI' }).length, 5);
  assert.equal(news.feedsFor({ toolNews: true, newsPresetOff: null }).length, 5);
  assert.equal(news.feedsFor({}).length, 0);
});

// 官方 X 动态（RSSHub）替换失效的 Tibo 转录源，并只把额度/重置卡类帖子变成通知。
const xcardFeed = news.PRESETS.find((f) => f.type === 'xcard');
const xcardXml = (title, id = '9001', date = new Date(newsNow).toUTCString()) => `<rss><channel><item><guid>${id}</guid><title><![CDATA[${title}]]></title><link>https://x.com/MiniMax_AI/status/${id}</link><pubDate>${date}</pubDate></item></channel></rss>`;
const xcardItem = (title, id, date) => news.parseFeed(xcardXml(title, id, date))[0];

test('official X preset uses RSSHub and drops the dead Tibo endpoint', () => {
  const tibo = news.PRESETS.find((f) => f.type === 'tibo');
  assert.ok(tibo, 'Tibo 预设仍存在');
  assert.equal(tibo.url, 'https://rsshub.ktachibana.party/twitter/user/thsottiaux');
  assert.ok(!news.PRESETS.some((f) => String(f.url).includes('x.noodl3.net')), '预设不再引用失效的 x.noodl3.net');
  assert.ok(xcardFeed, 'MiniMax 官方动态预设存在');
  assert.equal(xcardFeed.name, 'MiniMax 官方动态');
  assert.equal(xcardFeed.url, 'https://rsshub.ktachibana.party/twitter/user/MiniMax_AI');
  // toolNews 打开时自动带进预设清单，也能单独静音
  const names = news.feedsFor({ toolNews: true }).map((f) => f.name);
  assert.ok(names.includes('MiniMax 官方动态'));
  assert.ok(!news.feedsFor({ toolNews: true, newsPresetOff: ['MiniMax 官方动态'] }).some((f) => f.type === 'xcard'));
});

test('MiniMax official X posts surface only quota / reset-card news', () => {
  const reset = news.eventFor(xcardItem('MiniMax 重置卡已到账，记得签到领取'), xcardFeed, newsNow);
  assert.equal(reset.kind, 'quota-news');
  assert.equal(reset.accountHint, 'minimax');
  assert.equal(reset.title, '📣 MiniMax 官方动态');
  assert.match(reset.body, /X 官方动态，具体以控制台为准/);
  assert.match(reset.body, /重置卡/);
  assert.equal(reset.eventKey, `news:${xcardFeed.url}:9001`);
  assert.equal(reset.link, 'https://x.com/MiniMax_AI/status/9001');

  // 英文关键词同样命中
  const english = news.eventFor(xcardItem('Quota reset plus bonus credits for everyone this week', '9002'), xcardFeed, newsNow);
  assert.equal(english.kind, 'quota-news');

  // 普通产品帖不推
  assert.equal(news.eventFor(xcardItem('MiniMax M4 is now available for all developers', '9003'), xcardFeed, newsNow), null);
  // 超过 48 小时 / 无日期 不推
  assert.equal(news.eventFor(xcardItem('重置卡已到账', '9004', new Date(newsNow - 49 * 3600e3).toUTCString()), xcardFeed, newsNow), null);
  assert.equal(news.eventFor({ ...xcardItem('赠送额度来了', '9005'), date: '' }, xcardFeed, newsNow), null);
});

// —— MiniMax Code 接入（T-136）：认作当前工具并读出会话 ——
// 会话在 ~/.minimax/v2/sqlite/runtime-state.sqlite（WAL），只读访问，不碰 auth/。

test('MiniMax activity reads the newest sqlite message time and stays silent when the db is missing', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-minimax-'));
  t.after(() => { assert.ok(dir.startsWith(path.join(os.tmpdir(), 'aipet-minimax-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  const { DatabaseSync } = require('node:sqlite');
  const dbPath = path.join(dir, 'runtime-state.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('create table local_runtime_message_rows (id integer primary key, session_id text, role text, created_at_ms integer, data_json text)');
  db.exec('create table local_runtime_sessions (session_id text primary key, updated_at_ms integer)');
  const at = Date.now() - 5000;
  db.prepare('insert into local_runtime_message_rows (id, session_id, role, created_at_ms, data_json) values (?, ?, ?, ?, ?)').run(1, 's1', 'user', at, '{"msg_content":"hi"}');
  // 后台 agent 的 assistant 消息比用户消息更新，也不能算「人在用它」（T-137）
  db.prepare('insert into local_runtime_message_rows (id, session_id, role, created_at_ms, data_json) values (?, ?, ?, ?, ?)').run(2, 's1', 'assistant', at + 4000, '{"msg_content":"done"}');
  db.close();
  // 用 agent 的 sessionDb 覆盖默认路径，读到最新消息时间
  const r = activity.detect({}, [], [{ id: 'minimax-code', sessionDb: dbPath }, isolatedQoder(path.join(dir, 'qoder-projects'))]);
  assert.equal(r.details['minimax-code'], at);
  // 库缺失：不出现在 det 且不抛错
  const r2 = activity.detect({}, [], [{ id: 'minimax-code', sessionDb: path.join(dir, 'nope.sqlite') }, isolatedQoder(path.join(dir, 'qoder-projects'))]);
  assert.equal('minimax-code' in r2.details, false);
});

test('MiniMax activity ignores assistant-only messages and does not fall back to session state (T-137)', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-minimax-user-'));
  t.after(() => { assert.ok(dir.startsWith(path.join(os.tmpdir(), 'aipet-minimax-user-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  const { DatabaseSync } = require('node:sqlite');
  const dbPath = path.join(dir, 'runtime-state.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('create table local_runtime_message_rows (id integer primary key, session_id text, role text, created_at_ms integer, data_json text)');
  db.exec('create table local_runtime_sessions (session_id text primary key, updated_at_ms integer)');
  // 只有后台 agent 写的 assistant 消息；会话状态机还很新（updated_at_ms 兜底已去掉）
  db.prepare('insert into local_runtime_message_rows (id, session_id, role, created_at_ms, data_json) values (?, ?, ?, ?, ?)').run(1, 's1', 'assistant', Date.now() - 2000, '{"msg_content":"background"}');
  db.prepare('insert into local_runtime_sessions (session_id, updated_at_ms) values (?, ?)').run('s1', Date.now() - 1000);
  db.close();
  const r = activity.detect({}, [], [{ id: 'minimax-code', sessionDb: dbPath }, isolatedQoder(path.join(dir, 'qoder-projects'))]);
  assert.equal('minimax-code' in r.details, false, '只有 assistant 消息不算人活跃');
});

test('MiniMax model reader maps effectiveModel to the minimax character and fails cleanly', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-minimax-am-'));
  t.after(() => { assert.ok(dir.startsWith(path.join(os.tmpdir(), 'aipet-minimax-am-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  const { DatabaseSync } = require('node:sqlite');
  const mk = (name, extra) => {
    const dbPath = path.join(dir, name);
    const db = new DatabaseSync(dbPath);
    db.exec('create table local_runtime_sessions (session_id text primary key, extra_data_json text, updated_at_ms integer, archived integer, visibility text)');
    if (extra) db.prepare('insert into local_runtime_sessions (session_id, extra_data_json, updated_at_ms, archived, visibility) values (?, ?, ?, ?, ?)').run(...extra);
    db.close();
    return dbPath;
  };
  const am = require('../src/main/agent-model');
  const good = am.readMinimax(mk('mm-good.sqlite', ['s1', '{"effectiveModel":"minimax/MiniMax-M4"}', 2000, 0, 'visible']));
  assert.equal(good.ok, true);
  assert.equal(good.character, 'minimax');
  assert.equal(good.model, 'minimax/MiniMax-M4');
  assert.equal(good.label, 'MiniMax M4');
  // 库缺失 → ok:false，不编造模型
  assert.equal(am.readMinimax(path.join(dir, 'nope.sqlite')).ok, false);
});

test('tool-registry lists MiniMax Code as a minimax transcript; handoffReadable follows the db path', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-minimax-tr-'));
  t.after(() => { assert.ok(dir.startsWith(path.join(os.tmpdir(), 'aipet-minimax-tr-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  const tr = require('../src/main/tool-registry');
  const def = tr.definitions({}).find((x) => x.id === 'minimax-code');
  assert.equal(def.transcript, 'minimax');
  const existing = path.join(dir, 'runtime-state.sqlite');
  fs.writeFileSync(existing, '');
  const inspect = (sessionDb) => tr.inspect({ agents: [{ id: 'minimax-code', sessionDb }], activity: {}, providers: [] }, {}, { modelInfo: () => null });
  assert.equal(inspect(existing).tools.find((x) => x.id === 'minimax-code').handoffReadable, true);
  assert.equal(inspect(path.join(dir, 'nope.sqlite')).tools.find((x) => x.id === 'minimax-code').handoffReadable, false);
});

test('MiniMax handoff lists visible sessions only and parses minimax refs', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-minimax-ho-'));
  t.after(() => { assert.ok(dir.startsWith(path.join(os.tmpdir(), 'aipet-minimax-ho-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  const { DatabaseSync } = require('node:sqlite');
  const dbPath = path.join(dir, 'runtime-state.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('create table local_runtime_sessions (session_id text primary key, title text, workspace_dir text, project_workspace_dir text, updated_at_ms integer, created_at_ms integer, archived integer, visibility text)');
  db.exec('create table local_runtime_message_rows (id integer primary key, session_id text, role text, created_at_ms integer, data_json text)');
  const now = Date.now();
  const insS = db.prepare('insert into local_runtime_sessions (session_id, title, workspace_dir, project_workspace_dir, updated_at_ms, created_at_ms, archived, visibility) values (?,?,?,?,?,?,?,?)');
  insS.run('s1', '可见会话', path.join(dir, 'proj', 'p1'), '', now - 1000, now - 2000, 0, 'visible');
  insS.run('s2', '归档会话', path.join(dir, 'proj', 'p2'), '', now - 500, now - 1500, 1, 'visible');
  insS.run('s3', '隐藏会话', path.join(dir, '.minimax', 'bunny'), '', now - 300, now - 1200, 0, 'hidden');
  const insM = db.prepare('insert into local_runtime_message_rows (id, session_id, role, created_at_ms, data_json) values (?,?,?,?,?)');
  insM.run(1, 's1', 'user', now - 900, '{"msg_content":"你好"}');
  insM.run(2, 's2', 'user', now - 400, '{"msg_content":"归档"}');
  insM.run(3, 's3', 'user', now - 200, '{"msg_content":"隐藏"}');
  db.close();

  const h = require('../src/main/handoff-api');
  assert.equal(h.KINDS.minimax, 'minimax');
  assert.equal(h.KINDS['minimax-code'], 'minimax');
  const list = h.recentSessions('minimax', [dbPath], 10);
  const ids = list.map((s) => String(s.file).slice(String(s.file).lastIndexOf('#') + 1));
  assert.deepEqual(ids, ['s1'], '归档与 hidden 会话都排除');
  assert.equal(list[0].name, '可见会话');
  assert.equal(list[0].project, 'p1');

  const sr = require('../src/main/session-reader');
  const p = sr.parseRef(`minimax:${dbPath}#s1`);
  assert.equal(p.kind, 'minimax');
  assert.equal(p.id, 's1');
  assert.equal(p.file, dbPath);
  const rs = sr.readSession(`minimax:${dbPath}#s1`);
  assert.equal(rs.title, '可见会话');
  assert.equal(rs.messages.length, 1);
  assert.equal(rs.messages[0].role, 'user');
  assert.equal(rs.messages[0].text, '你好');
});


// —— Qoder 接入（T-138）：认作当前工具并读出会话 ——
// 会话在 ~/.qoder-cn/projects/<路径编码>/<uuid>.jsonl，Claude Code 同构，只读访问。
const qoderFile = (projects, proj, name, lines) => {
  const dir = path.join(projects, proj);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, lines.map((line) => JSON.stringify(line)).join('\n') + '\n');
  return file;
};
const qoderUser = (at, text) => ({ type: 'user', uuid: 'u' + at, timestamp: new Date(at).toISOString(), message: { role: 'user', content: [{ type: 'text', text }] } });
const qoderAssistant = (at, model, text = 'ok') => ({ type: 'assistant', uuid: 'a' + at, timestamp: new Date(at).toISOString(), message: { role: 'assistant', model, content: [{ type: 'text', text }] } });

test('Qoder activity counts human user messages only and stays silent without the projects dir', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-qoder-'));
  t.after(() => { assert.ok(dir.startsWith(path.join(os.tmpdir(), 'aipet-qoder-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  const projects = path.join(dir, 'projects');
  const at = Date.now() - 5000;
  qoderFile(projects, 'D--Projects-Alpha', 'a.jsonl', [
    { type: 'workspace-directories', sessionId: 's1', directories: ['D:\\Projects\\Alpha'] },
    qoderUser(at, '帮我看下这个 bug'),
    // 工具结果也是 type:'user'，但不是人打的字：时间更新也不能算活动
    { type: 'user', uuid: 'tool', timestamp: new Date(at + 1000).toISOString(), toolUseResult: { ok: true }, message: { role: 'user', content: [{ type: 'tool_result', content: 'x' }] } },
    qoderAssistant(at + 2000, 'gfmodel'),
  ]);
  // 只有 assistant 的会话不产生活动
  qoderFile(projects, 'D--Projects-Beta', 'b.jsonl', [qoderAssistant(Date.now(), 'gfmodel')]);
  const r = activity.detect({}, [], [{ id: 'qoder', dir: projects }]);
  assert.equal(r.details.qoder, at);
  // 目录缺失：不出现在 det 且不抛错
  const r2 = activity.detect({}, [], [{ id: 'qoder', dir: path.join(dir, 'nope') }]);
  assert.equal('qoder' in r2.details, false);
});

test('Qoder model reader maps a real assistant model and rejects gfmodel / unknown roots', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-qoder-am-'));
  t.after(() => { assert.ok(dir.startsWith(path.join(os.tmpdir(), 'aipet-qoder-am-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  const am = require('../src/main/agent-model');
  const at = Date.now() - 5000;
  const goodRoot = path.join(dir, 'good');
  qoderFile(goodRoot, 'D--Projects-Alpha', 'a.jsonl', [qoderUser(at, 'hi'), qoderAssistant(at + 1000, 'claude-sonnet-4')]);
  const good = am.readQoder(goodRoot);
  assert.equal(good.ok, true);
  assert.equal(good.model, 'claude-sonnet-4');
  assert.equal(good.character, 'claude');
  const gfRoot = path.join(dir, 'gf');
  qoderFile(gfRoot, 'D--Projects-Alpha', 'a.jsonl', [qoderUser(at, 'hi'), qoderAssistant(at + 1000, 'gfmodel')]);
  assert.equal(am.readQoder(gfRoot).ok, false, 'gfmodel 不是真实模型名，必须 ok:false');
  assert.equal(am.readQoder(path.join(dir, 'nope')).ok, false);
});

test('Qoder is a qoder transcript in tool-registry and handoffReadable follows its dir', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-qoder-tr-'));
  t.after(() => { assert.ok(dir.startsWith(path.join(os.tmpdir(), 'aipet-qoder-tr-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  const tr = require('../src/main/tool-registry');
  assert.equal(tr.definitions({}).find((x) => x.id === 'qoder').transcript, 'qoder');
  const projects = path.join(dir, 'projects');
  fs.mkdirSync(projects, { recursive: true });
  const inspect = (agents) => tr.inspect({ agents, activity: {}, providers: [] }, {}, { modelInfo: () => null });
  assert.equal(inspect([{ id: 'qoder', dir: projects }]).tools.find((x) => x.id === 'qoder').handoffReadable, true);
  assert.equal(inspect([{ id: 'qoder', dir: path.join(dir, 'nope') }]).tools.find((x) => x.id === 'qoder').handoffReadable, false);
});

test('Qoder handoff lists sessions by human message time and reads qoder refs', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-qoder-ho-'));
  t.after(() => { assert.ok(dir.startsWith(path.join(os.tmpdir(), 'aipet-qoder-ho-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  const projects = path.join(dir, 'projects');
  const now = Date.now();
  const oldFile = qoderFile(projects, 'D--Projects-Alpha', 'old.jsonl', [
    { type: 'workspace-directories', sessionId: 's-old', directories: ['D:\\Projects\\Alpha'] },
    qoderUser(now - 60 * 60e3, '旧会话的问题'),
    qoderAssistant(now - 60 * 60e3 + 1000, 'claude-sonnet-4'),
  ]);
  const newFile = qoderFile(projects, 'D--Projects-Beta', 'new.jsonl', [
    { type: 'workspace-directories', sessionId: 's-new', directories: ['D:\\Projects\\Beta'] },
    qoderUser(now - 60e3, '新会话的问题'),
    qoderAssistant(now - 59e3, 'claude-sonnet-4'),
  ]);
  const h = require('../src/main/handoff-api');
  assert.equal(h.KINDS.qoder, 'qoder');
  const list = h.recentSessions('qoder', [projects], 10);
  assert.deepEqual(list.map((s) => s.file), [`qoder:${newFile}`, `qoder:${oldFile}`]);
  assert.equal(list[0].name, '新会话的问题');
  assert.equal(list[0].project, 'Beta');
  assert.equal(list[1].name, '旧会话的问题');
  assert.equal(list[1].project, 'Alpha');

  const sr = require('../src/main/session-reader');
  const p = sr.parseRef(`qoder:${oldFile}`);
  assert.equal(p.kind, 'qoder');
  assert.equal(p.id, '');
  assert.equal(p.file, oldFile);
  const rs = sr.readSession(`qoder:${oldFile}`);
  assert.equal(rs.kind, 'qoder');
  assert.equal(rs.project, 'D:\\Projects\\Alpha');
  assert.deepEqual(rs.messages.map((m) => [m.role, m.text]), [['user', '旧会话的问题'], ['assistant', 'ok']]);
});

/* ---------- T-139 Qoder 娘立绘接入 ---------- */

test('T-139 Qoder 娘登记为 portraitOnly 角色，qoder 预置借用其立绘', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const start = source.indexOf('const CHARACTERS = [');
  assert.ok(start >= 0, 'CHARACTERS 表缺失');
  const end = source.indexOf('function agentLaunch(', start);
  assert.ok(end > start, 'CHARACTERS 表末尾缺失');
  // 直接执行源码里的 CHARACTERS/agents/portraitOnly/allCharacters，登记表即真相源。
  const ctx = vm.createContext({ config: { data: { agents: [] } } });
  vm.runInContext(source.slice(start, end), ctx);

  const qoder = vm.runInContext("CHARACTERS.find((c) => c.id === 'qoder')", ctx);
  assert.ok(qoder, 'CHARACTERS 应包含 qoder');
  assert.equal(qoder.name, 'Qoder 娘 · Qoder');
  assert.equal(qoder.portraitOnly, true, 'qoder 是只有立绘的角色');
  assert.deepEqual(Array.from(qoder.keys), ['qoder']);
  assert.equal(vm.runInContext("portraitOnly('qoder')", ctx), true);

  const inAll = vm.runInContext("allCharacters().filter((c) => c.id === 'qoder')", ctx);
  assert.equal(inAll.length, 1, 'allCharacters() 里 qoder 只出现一次，不与 agent 重复');
  assert.equal(inAll[0].portraitOnly, true);

  const preset = require('../src/main/config').AGENT_PRESETS.find((a) => a.id === 'qoder');
  assert.ok(preset, '预置里仍有 qoder');
  assert.equal(preset.look, 'qoder', 'qoder 预置借用 Qoder 娘立绘，不再回落千问娘');
});

test('T-139 Qoder 立绘与 128/256/512 分档产物在册', () => {
  const assets = path.join(__dirname, '..', 'assets', 'characters');
  const tiersDir = path.join(assets, 'tiers');
  for (const name of ['qoder.png', 'qoder-rest.png']) {
    const file = path.join(assets, name);
    assert.ok(fs.existsSync(file), name + ' 入库');
    const buf = fs.readFileSync(file);
    assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', name + ' 是 PNG');
    assert.equal(buf.readUInt32BE(16), 1024, name + ' 宽 1024');
    assert.equal(buf.readUInt32BE(20), 1024, name + ' 高 1024');
    assert.equal(buf[25], 6, name + ' 带 alpha 通道（RGBA，白底已切）');
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(tiersDir, 'manifest.json'), 'utf8'));
  for (const name of ['qoder.png', 'qoder-rest.png']) {
    const entry = manifest[name];
    assert.ok(entry, name + ' 在 tiers manifest 里');
    assert.equal(entry.srcBytes, fs.statSync(path.join(assets, name)).size, name + ' 源字节数与 manifest 一致');
    for (const size of [128, 256, 512]) {
      const tier = entry.tiers[String(size)];
      assert.ok(tier, name + ' 缺 @' + size + ' 分档');
      assert.equal(tier.file, name.slice(0, -4) + '@' + size + '.webp');
      assert.equal(tier.w, size);
      assert.equal(tier.h, size);
      const file = path.join(tiersDir, tier.file);
      assert.ok(fs.existsSync(file), tier.file + ' 存在');
      assert.equal(fs.statSync(file).size, tier.bytes, tier.file + ' 字节数与 manifest 一致');
    }
  }

});

/* ---------- T-145 Qoder 额度接入（日志快照） ---------- */

// 只构造日志行，不读本机真实 Qoder 日志；每条 = 时间戳 + 模块 + [AccountUsage] 摘要 JSON。
const qoderLogLine = (at, summary, { status = 200, displayMode = 'qoder' } = {}) => {
  const payload = {
    operation: 'account.getQuotaUsage', method: 'GET', path: '/sash/api/v2/me/usage',
    region: 'cn', status, displayMode, hasQoderUsage: displayMode === 'qoder',
  };
  if (displayMode === 'qoder') payload.qoderUsage = summary;
  return `[${new Date(at).toISOString()}] [INFO] [main] [Auth] [AccountUsage] 用量响应摘要 ${JSON.stringify(payload)}`;
};
const qoderRun = (root, name, lines) => {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'main.log');
  fs.writeFileSync(file, lines.join('\n') + '\n');
  return file;
};

test('T-145 Qoder 额度快照读最新 run 的最后一条摘要并映射套餐窗口', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-qoder-quota-'));
  t.after(() => { assert.ok(dir.startsWith(path.join(os.tmpdir(), 'aipet-qoder-quota-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  const logs = path.join(dir, 'logs');
  const now = Date.now();
  const expiresAt = now + 20 * 86400e3;
  // 旧 run 是未登录/无套餐的 0/0 占位值：目录更旧，不能被当成当前额度。
  const oldFile = qoderRun(logs, '20261206-010000.000-1-aaaaaaaa', [
    qoderLogLine(now - 36 * 3600e3, { userQuota: { total: 0, used: 0, remaining: 0, percentage: 1 }, isQuotaExceeded: true }),
  ]);
  fs.utimesSync(oldFile, new Date(now - 36 * 3600e3), new Date(now - 36 * 3600e3));
  const at = now - 60e3;
  qoderRun(logs, '20261207-040009.651-23660-66caec38', [
    qoderLogLine(now - 120e3, { userQuota: { total: 2000, used: 1500, remaining: 500, percentage: 0.75 }, addOnQuota: 'missing', expiresAt }),
    qoderLogLine(at, {
      userType: 'invalid', usageType: 'credits', expiresAt, totalUsagePercentage: 0.67,
      isQuotaExceeded: false, isPlanQuotaProrated: false,
      userQuota: { total: 2000, used: 1983, remaining: 17, percentage: 0.99, cap: 'missing', available: 'missing', unit: 'credits' },
      addOnQuota: { total: 100, used: 100, remaining: 0, percentage: 1, cap: 'missing', available: 'missing', unit: 'credits' },
      orgResourcePackage: 'missing', dedicatedResourcePackageCount: 1,
      dedicatedResourcePackages: [{ total: 1000, used: 0, remaining: 1000, percentage: 0, cap: 'missing', available: true, unit: 'credits' }],
    }),
  ]);

  const qoder = require('../src/main/providers/qoder');
  const s = await qoder.fetchSnapshot({ id: 'qoder', type: 'qoder', name: 'Qoder', logDir: logs });
  assert.equal(s.ok, true, s.error);
  assert.equal(s.kind, 'window');
  assert.equal(s.source, 'local');
  assert.equal(s.at, at, 'at 用日志行内时间戳，不用文件 mtime');
  assert.equal(s.stale, false);
  assert.equal(s.windows.length, 1, '加量包/专属包不进 windows，避免被当成套餐额度用尽');
  const w = s.windows[0];
  assert.equal(w.key, 'primary');
  assert.equal(w.label, '套餐积分');
  assert.equal(w.usedPercent, 99);
  assert.equal(w.total, 2000);
  assert.equal(w.used, 1983);
  assert.equal(w.remaining, 17);
  assert.equal(w.unit, 'credits');
  assert.equal(w.resetsAt, Math.round(expiresAt / 1000), 'resetsAt 用 expiresAt/1000');
  assert.equal(w.resetsAtLabel, '到期', '套餐到期不是积分重置');
  assert.ok(Math.abs(s.fraction - 1017 / 3100) < 1e-9, 'fraction 按总池（套餐+加量+专属）计算');
  const text = s.lines.join('\n');
  assert.match(text, /套餐积分 1983\/2000 · 剩 17/);
  assert.match(text, /加量包 100\/100 · 剩 0/);
  assert.match(text, /专属包 1 个 · 剩 1000/);
  assert.match(text, /套餐到期 \d{4}-\d{2}-\d{2}（非重置）/);
  assert.equal(s.extra.isQuotaExceeded, false);
  assert.equal(s.extra.totalUsagePercentage, 0.67);
});

test('T-145 Qoder 快照缺字段时容错：字符串 missing 当无值，剩余比例可反推', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-qoder-quota-miss-'));
  t.after(() => { assert.ok(dir.startsWith(path.join(os.tmpdir(), 'aipet-qoder-quota-miss-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  const logs = path.join(dir, 'logs');
  qoderRun(logs, 'run-1', [qoderLogLine(Date.now() - 5 * 60e3, {
    userQuota: { total: 400, used: 100, remaining: 300, cap: 'missing', available: 'missing' },
    addOnQuota: 'missing', orgResourcePackage: 'missing',
  })]);
  const qoder = require('../src/main/providers/qoder');
  const s = await qoder.fetchSnapshot({ id: 'qoder', type: 'qoder', name: 'Qoder', logDir: logs });
  assert.equal(s.ok, true, s.error);
  const w = s.windows[0];
  assert.equal(w.usedPercent, 25, '没有 percentage 时用 used/total 反推');
  assert.equal(w.resetsAt, null, '缺 expiresAt 时不给假的到期时间');
  assert.equal(w.unit, 'credits');
  assert.equal(s.fraction, 0.75);
  const text = s.lines.join('\n');
  assert.doesNotMatch(text, /加量包/);
  assert.doesNotMatch(text, /套餐到期/);
});

test('T-146 Qoder 按需日志快照 6 小时内不算 stale，超过 6 小时才 stale，用尽时 100% 且 fraction=0', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-qoder-quota-stale-'));
  t.after(() => { assert.ok(dir.startsWith(path.join(os.tmpdir(), 'aipet-qoder-quota-stale-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  const qoder = require('../src/main/providers/qoder');
  const summaries = {
    fresh: qoderLogLine(Date.now() - 2 * 3600e3, {
      userQuota: { total: 2000, used: 2000, remaining: 0, percentage: 1 },
      isQuotaExceeded: true, expiresAt: Date.now() + 86400e3,
    }),
    old: qoderLogLine(Date.now() - 7 * 3600e3, {
      userQuota: { total: 2000, used: 500, remaining: 1500, percentage: 0.25 },
      expiresAt: Date.now() + 86400e3,
    }),
  };
  const fetchAt = async (name, line) => {
    const logs = path.join(dir, name, 'logs');
    qoderRun(logs, 'run-1', [line]);
    return qoder.fetchSnapshot({ id: 'qoder', type: 'qoder', name: 'Qoder', logDir: logs });
  };
  // 按需日志源 2 小时没更新仍可用；30 分钟阈值会把这种正常状态误报成刷新失败。
  const fresh = await fetchAt('fresh', summaries.fresh);
  assert.equal(fresh.ok, true, fresh.error);
  assert.equal(fresh.stale, false, '6 小时内不算陈旧');
  assert.equal(fresh.windows[0].usedPercent, 100);
  assert.equal(fresh.fraction, 0);
  assert.match(fresh.lines.join('\n'), /套餐积分已用尽/);
  // 超过 6 小时才标陈旧，旧值继续保留。
  const old = await fetchAt('old', summaries.old);
  assert.equal(old.ok, true, old.error);
  assert.equal(old.stale, true, '超过 6 小时标陈旧');
  assert.equal(old.windows[0].usedPercent, 25);
});

test('T-146 陈旧且 ok 的额度文案写快照时间，ok:false 或带错误才写刷新失败', () => {
  const { staleNote } = require('../src/shared/usage');
  const provider = { id: 'qoder', type: 'qoder', name: 'Qoder' };
  const at = new Date(2026, 11, 7, 13, 16, 0).getTime();

  const staleOk = staleNote({ ok: true, stale: true, at, error: null }, provider);
  assert.equal(staleOk, '额度快照截至 13:16，Qoder 下次取数后自动更新');
  assert.doesNotMatch(staleOk, /失败|沿用最近值/);

  assert.equal(staleNote({ ok: false, stale: true, at, error: 'HTTP 429 rate limit' }, provider),
    '刷新失败（限流），沿用最近值');
  assert.equal(staleNote({ ok: false, stale: true, at, error: null }, provider),
    '刷新失败（获取失败），沿用最近值');
  // 刷新失败后主进程会沿用上一份 ok 快照，但 error 仍在：这仍是失败，不能伪装成普通陈旧。
  assert.equal(staleNote({ ok: true, stale: true, at, error: 'fetch failed: timeout' }, provider),
    '刷新失败（网络失败），沿用最近值');
  assert.equal(staleNote({ ok: true, stale: false, at, error: null }, provider), null);

  // 面板、桌宠气泡、设置页共用同一份文案，避免三个入口各写一套。
  for (const file of ['panel.js', 'pet.js', 'settings.js']) {
    const src = fs.readFileSync(path.join(__dirname, '../src/renderer', file), 'utf8');
    assert.match(src, /PetUsage\.staleNote\(/, file + ' 未使用共享的陈旧文案');
  }
});

test('T-145 Qoder 摘要被后续日志挤出 256KB 尾部时仍能回看', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-qoder-quota-far-'));
  t.after(() => { assert.ok(dir.startsWith(path.join(os.tmpdir(), 'aipet-qoder-quota-far-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  const logs = path.join(dir, 'logs');
  const at = Date.now() - 10 * 60e3;
  const summaryLine = qoderLogLine(at, { userQuota: { total: 1000, used: 420, remaining: 580, percentage: 0.42 } });
  // 真实日志在额度摘要后还会写大量普通行；摘要不能因为不在最后 256KB 就读不到。
  const filler = Array.from({ length: 4000 }, (_, i) => `[${new Date(at + i).toISOString()}] [INFO] [main] [Misc] filler ${'x'.repeat(80)} ${i}`).join('\n');
  qoderRun(logs, 'run-1', [summaryLine, filler]);
  const qoder = require('../src/main/providers/qoder');
  const s = await qoder.fetchSnapshot({ id: 'qoder', type: 'qoder', name: 'Qoder', logDir: logs });
  assert.equal(s.ok, true, s.error);
  assert.equal(s.at, at);
  assert.equal(s.windows[0].usedPercent, 42);
});

test('T-145 Qoder 无日志/企业模式时 ok:false 且不抛错', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-qoder-quota-none-'));
  t.after(() => { assert.ok(dir.startsWith(path.join(os.tmpdir(), 'aipet-qoder-quota-none-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  const qoder = require('../src/main/providers/qoder');
  const emptyLogs = path.join(dir, 'empty-logs');
  fs.mkdirSync(emptyLogs, { recursive: true });
  const empty = await qoder.fetchSnapshot({ id: 'qoder', type: 'qoder', name: 'Qoder', logDir: emptyLogs });
  assert.equal(empty.ok, false);
  assert.equal(empty.windows.length, 0);
  assert.match(empty.error, /Qoder 日志/);
  const missing = await qoder.fetchSnapshot({ id: 'qoder', type: 'qoder', name: 'Qoder', logDir: path.join(dir, 'nope') });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /Qoder 日志/);

  // 企业模式更新后不能回退到更早的个人额度。
  const enterpriseLogs = path.join(dir, 'enterprise-logs');
  qoderRun(enterpriseLogs, 'run-1', [
    qoderLogLine(Date.now() - 120e3, { userQuota: { total: 2000, used: 1, remaining: 1999, percentage: 0.01 } }),
    qoderLogLine(Date.now() - 60e3, undefined, { displayMode: 'enterprise' }),
  ]);
  const enterprise = await qoder.fetchSnapshot({ id: 'qoder', type: 'qoder', name: 'Qoder', logDir: enterpriseLogs });
  assert.equal(enterprise.ok, false);
  assert.match(enterprise.error, /企业/);
});

test('qoder snapshot marks unconfigured when there is no local log evidence, so failedCount and retry timer do not fire', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-qoder-unconfigured-'));
  t.after(() => { assert.ok(dir.startsWith(path.join(os.tmpdir(), 'aipet-qoder-unconfigured-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  const qoder = require('../src/main/providers/qoder');

  // 没装 / 没打开过 Qoder：本地没有日志证据 → 未配置，不是查询失败
  const emptyLogs = path.join(dir, 'empty-logs');
  fs.mkdirSync(emptyLogs, { recursive: true });
  const empty = await qoder.fetchSnapshot({ id: 'qoder', type: 'qoder', name: 'Qoder', logDir: emptyLogs });
  assert.equal(empty.ok, false);
  assert.equal(empty.unconfigured, true, '没有本地日志证据时标未配置');

  // 日志在但没有额度摘要：同样未配置
  const noSummaryLogs = path.join(dir, 'no-summary-logs');
  qoderRun(noSummaryLogs, 'run-1', ['[2026-12-07T00:00:00.000Z] [INFO] [main] [Misc] 无关日志']);
  const noSummary = await qoder.fetchSnapshot({ id: 'qoder', type: 'qoder', name: 'Qoder', logDir: noSummaryLogs });
  assert.equal(noSummary.ok, false);
  assert.equal(noSummary.unconfigured, true, '日志里没有额度快照时标未配置');

  // 有可用快照 → 正常，不标未配置
  const okLogs = path.join(dir, 'ok-logs');
  qoderRun(okLogs, 'run-1', [qoderLogLine(Date.now() - 60e3, { userQuota: { total: 1000, used: 100, remaining: 900, percentage: 0.1 } })]);
  const ok = await qoder.fetchSnapshot({ id: 'qoder', type: 'qoder', name: 'Qoder', logDir: okLogs });
  assert.equal(ok.ok, true, ok.error);
  assert.notEqual(ok.unconfigured, true, '成功时不标未配置');

  // 主进程只在 !unconfigured 时计 failedCount → 未配置不触发失败补试定时器
  const mainSource = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  assert.match(mainSource, /if \(!s\.unconfigured\) \{\s*failedCount\+\+;/, 'failedCount 只统计真实失败，未配置不计入');
});
test('readQoder reads only file tails and reuses the stat cache (no full-file read for large sessions)', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-qoder-tail-'));
  t.after(() => { assert.ok(dir.startsWith(path.join(os.tmpdir(), 'aipet-qoder-tail-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  const projects = path.join(dir, 'projects');
  isolatedQoder(projects);
  const sessionDir = path.join(projects, 'encoded-project');
  fs.mkdirSync(sessionDir, { recursive: true });
  const sessionFile = path.join(sessionDir, 'session.jsonl');

  // 大文件：主体是早期历史，真人输入与 assistant 模型都在尾部。
  const filler = Array.from({ length: 6000 }, (_, i) => JSON.stringify({
    type: 'assistant', timestamp: new Date(Date.now() - 3600e3 + i).toISOString(),
    message: { role: 'assistant', model: 'gfmodel', content: [{ type: 'text', text: 'x'.repeat(300) }] },
  })).join('\n');
  const tail = [
    JSON.stringify({ type: 'user', timestamp: new Date(Date.now() - 60e3).toISOString(), message: { role: 'user', content: '真正的用户输入' } }),
    JSON.stringify({ type: 'assistant', timestamp: new Date(Date.now() - 30e3).toISOString(), message: { role: 'assistant', model: 'claude-sonnet-4-5', content: [{ type: 'text', text: '好' }] } }),
  ].join('\n');
  fs.writeFileSync(sessionFile, filler + '\n' + tail + '\n');
  const size = fs.statSync(sessionFile).size;
  assert.ok(size > 2 * 1024 * 1024, '夹具是大文件（' + size + ' 字节）');

  // 装一个计数版 fs：整读会被记下来。
  const realFs = require('fs');
  const reads = [];
  const spyFs = {
    ...realFs,
    readFileSync: (...a) => { reads.push({ full: a[0] }); return realFs.readFileSync(...a); },
    readSync: (...a) => { reads.push({ bytes: a[3] }); return realFs.readSync(...a); },
  };
  const agentModel = mockedModule('src/main/agent-model.js', { fs: spyFs });

  const syncReads = () => reads.filter((r) => r.bytes).length;
  const info = agentModel.readQoder(projects);
  assert.equal(info.ok, true, info.error);
  assert.equal(info.model, 'claude-sonnet-4-5', '取到尾部 assistant 的真实模型名');
  assert.equal(info.character, 'claude', '模型映射到对应角色');
  assert.ok(info.at > 0, '真人输入时间取到');
  assert.equal(reads.filter((r) => r.full === sessionFile).length, 0, '大文件不整读');
  const readBytes = reads.filter((r) => r.bytes).reduce((sum, r) => sum + r.bytes, 0);
  assert.ok(readBytes < size, '读到的字节数小于整文件（' + readBytes + ' < ' + size + '）');
  // 冷启动两次尾部读：真人输入扫描 + 模型尾部扫描（真人输入扫描被整个删掉时这条也会红）
  const cold = syncReads();
  assert.equal(cold, 2, '冷启动两次尾部读：真人输入扫描 + 模型尾部扫描');

  // stat 缓存：文件没变时不再重复读盘。
  reads.length = 0;
  const again = agentModel.readQoder(projects);
  assert.equal(again.model, info.model, '第二次读结果一致');
  assert.equal(reads.filter((r) => r.full === sessionFile).length, 0, '第二次也不整读');
  assert.ok(syncReads() < cold, '第二次读盘次数必须少于第一次（stat 缓存命中）');
  assert.equal(syncReads(), 1, '第二次只剩模型尾部那一次读盘，真人输入不再读盘');

  // 缓存按 size+mtime 失效：文件一变就重新读盘。
  fs.appendFileSync(sessionFile, JSON.stringify({
    type: 'assistant', timestamp: new Date(Date.now() - 10e3).toISOString(),
    message: { role: 'assistant', model: 'claude-sonnet-4-5', content: [{ type: 'text', text: '再补一句' }] },
  }) + '\n');
  reads.length = 0;
  const third = agentModel.readQoder(projects);
  assert.equal(third.model, 'claude-sonnet-4-5', '追加后读到的模型不变');
  assert.equal(syncReads(), 2, '文件变了缓存失效：真人输入扫描 + 模型扫描各读一次');
});

test('readQoder picks the session whose last human input is outside the 16MB tail window', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-qoder-big-'));
  t.after(() => { assert.ok(dir.startsWith(path.join(os.tmpdir(), 'aipet-qoder-big-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  const projects = path.join(dir, 'projects');
  fs.mkdirSync(projects, { recursive: true });

  // A：真人输入在文件开头，后面全是 assistant 输出（≈18MB）→ 16MB 尾部窗口看不到真人输入。
  const dirA = path.join(projects, 'project-a');
  fs.mkdirSync(dirA, { recursive: true });
  const fileA = path.join(dirA, 'session-a.jsonl');
  const head = JSON.stringify({
    type: 'user', timestamp: new Date(Date.now() - 60e3).toISOString(),
    message: { role: 'user', content: '开头的真人输入' },
  });
  const filler = [];
  for (let i = 0; i < 60000; i++) filler.push(JSON.stringify({
    type: 'assistant', timestamp: new Date(Date.now() - 3600e3 + i).toISOString(),
    message: { role: 'assistant', model: 'gfmodel', content: [{ type: 'text', text: 'x'.repeat(160) }] },
  }));
  filler.push(JSON.stringify({
    type: 'assistant', timestamp: new Date(Date.now() - 30e3).toISOString(),
    message: { role: 'assistant', model: 'claude-sonnet-4-5', content: [{ type: 'text', text: '好' }] },
  }));
  fs.writeFileSync(fileA, [head].concat(filler).join('\n') + '\n');
  const sizeA = fs.statSync(fileA).size;
  assert.ok(sizeA > 16 * 1024 * 1024, '夹具必须超过 16MB（' + sizeA + ' 字节），否则测不出「尾部窗口漏掉真人输入」');

  // B：小会话，真人输入更早（now-2h）→ 只能靠 A 的真人输入时间取胜。
  const dirB = path.join(projects, 'project-b');
  fs.mkdirSync(dirB, { recursive: true });
  fs.writeFileSync(path.join(dirB, 'session-b.jsonl'), [
    JSON.stringify({ type: 'user', timestamp: new Date(Date.now() - 2 * 3600e3).toISOString(), message: { role: 'user', content: '早先的真人输入' } }),
    JSON.stringify({ type: 'assistant', timestamp: new Date(Date.now() - 2 * 3600e3 + 1000).toISOString(), message: { role: 'assistant', model: 'gpt-5-codex', content: [{ type: 'text', text: 'ok' }] } }),
  ].join('\n') + '\n');

  const agentModel = require('../src/main/agent-model');
  const info = agentModel.readQoder(projects);
  assert.equal(info.ok, true, info.error);
  assert.equal(info.model, 'claude-sonnet-4-5', '选中真人输入落在文件开头的那个会话');
});
test('T-145 Qoder provider 注册与额度路由命中唯一启用源', (t) => {
  const providers = require('../src/main/providers');
  assert.equal(providers.TYPE_META.qoder.label, 'Qoder（本地额度快照）');
  assert.equal(providers.TYPE_META.qoder.kind, 'window');
  assert.equal(providers.TYPE_META.qoder.family, 'harness');
  assert.deepEqual(Array.from(providers.TYPE_META.qoder.fields), ['logDir', 'warnPercent']);
  assert.ok(providers.impls.qoder, 'impls.qoder 已注册');
  const def = require('../src/main/config').defaultConfig().providers.find((p) => p.id === 'qoder');
  assert.ok(def, '默认配置带 qoder 源');
  assert.equal(def.type, 'qoder');
  assert.equal(def.enabled, false, 'qoder 额度源默认停用（T-157）');
  assert.equal(def.character, 'qoder');

  const { detectQuotaRoutes, providerTool } = require('../src/main/quota-route');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-qoder-quota-route-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const route = (list) => detectQuotaRoutes({ providers: list }, { home, env: {} }).qoder;
  assert.deepEqual(route([{ id: 'qoder', type: 'qoder', enabled: true }]), { mode: 'matched', id: 'qoder' });
  assert.deepEqual(route([{ id: 'qoder', type: 'qoder', enabled: false }]), { mode: 'unmatched' });
  assert.deepEqual(route([{ id: 'a', type: 'qoder', enabled: true }, { id: 'b', type: 'qoder', enabled: true }]), { mode: 'manual' });
  assert.equal(providerTool({ type: 'qoder' }), 'qoder');
});

/* ---------- T-164 Qoder 额度快照回退到更旧的 run ---------- */

// Qoder 每次启动新建一个 run，没打开过额度面板的 run 里一条 [AccountUsage] 都没有。
// 用 mtime 排出新旧顺序，模拟「最新 run 是空的、上一个 run 才开过面板」。
const qoderRunAt = (root, name, lines, mtimeMs) => {
  const file = qoderRun(root, name, lines);
  fs.utimesSync(file, new Date(mtimeMs), new Date(mtimeMs));
  return file;
};
const qoderNoUsageLine = '[2026-12-07T00:00:00.000Z] [INFO] [main] [Misc] 无关日志';

test('T-164 最新 run 没有快照时回退到次新 run 的真实额度', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-qoder-fallback-'));
  t.after(() => { assert.ok(dir.startsWith(path.join(os.tmpdir(), 'aipet-qoder-fallback-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  const logs = path.join(dir, 'logs');
  const now = Date.now();
  const at = now - 2 * 3600e3;
  qoderRunAt(logs, 'run-new', [qoderNoUsageLine], now);
  qoderRunAt(logs, 'run-old', [qoderLogLine(at, {
    userQuota: { total: 2000, used: 1500, remaining: 500, percentage: 0.75 },
  })], at);

  const qoder = require('../src/main/providers/qoder');
  const s = await qoder.fetchSnapshot({ id: 'qoder', type: 'qoder', name: 'Qoder', logDir: logs });
  assert.equal(s.ok, true, s.error);
  assert.equal(s.at, at, 'at 用回退到的快照行内时间戳');
  assert.equal(s.stale, false, '2 小时前的快照不算陈旧');
  assert.equal(s.windows.length, 1);
  assert.equal(s.windows[0].usedPercent, 75);
  assert.equal(s.error, null, '回退到真实快照不算错误');
  assert.notEqual(s.unconfigured, true, '回退到快照不算未配置');
  assert.ok(s.extra.logFile.endsWith(path.join('run-old', 'main.log')), 'logFile 指向回退到的 run');
});

test('T-164 所有 run 都没有快照时仍是未配置', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-qoder-fallback-none-'));
  t.after(() => { assert.ok(dir.startsWith(path.join(os.tmpdir(), 'aipet-qoder-fallback-none-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  const logs = path.join(dir, 'logs');
  const now = Date.now();
  qoderRunAt(logs, 'run-1', [qoderNoUsageLine], now);
  qoderRunAt(logs, 'run-2', [qoderNoUsageLine], now - 60e3);

  const qoder = require('../src/main/providers/qoder');
  const s = await qoder.fetchSnapshot({ id: 'qoder', type: 'qoder', name: 'Qoder', logDir: logs });
  assert.equal(s.ok, false);
  assert.equal(s.unconfigured, true, '所有 run 都没有快照 = 未配置');
  assert.match(s.error, /还没有额度快照/);
  assert.equal(s.windows.length, 0);
});

test('T-164 回退上限为 4 个 run', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-qoder-fallback-limit-'));
  t.after(() => { assert.ok(dir.startsWith(path.join(os.tmpdir(), 'aipet-qoder-fallback-limit-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  const now = Date.now();
  const qoder = require('../src/main/providers/qoder');
  const usage = { userQuota: { total: 1000, used: 400, remaining: 600, percentage: 0.4 } };

  // 上限内：第 4 新的 run 才有快照 → 能回退到。
  const inLimit = path.join(dir, 'in-limit');
  for (let i = 1; i <= 3; i++) qoderRunAt(inLimit, 'run-' + i, [qoderNoUsageLine], now - i * 60e3);
  qoderRunAt(inLimit, 'run-4', [qoderLogLine(now - 4 * 60e3, usage)], now - 4 * 60e3);
  const a = await qoder.fetchSnapshot({ id: 'qoder', type: 'qoder', name: 'Qoder', logDir: inLimit });
  assert.equal(a.ok, true, a.error);
  assert.equal(a.windows[0].usedPercent, 40);

  // 超出上限：共 5 个 run，只有最旧的一个有快照 → 不再往回找，按未配置处理。
  const overLimit = path.join(dir, 'over-limit');
  for (let i = 1; i <= 4; i++) qoderRunAt(overLimit, 'run-' + i, [qoderNoUsageLine], now - i * 60e3);
  qoderRunAt(overLimit, 'run-5', [qoderLogLine(now - 5 * 60e3, usage)], now - 5 * 60e3);
  const b = await qoder.fetchSnapshot({ id: 'qoder', type: 'qoder', name: 'Qoder', logDir: overLimit });
  assert.equal(b.ok, false);
  assert.equal(b.unconfigured, true, '超出 4 个 run 的上限就不再往回找');
});

test('T-169 跨 run 累积 sawMarker：次新 run 有 marker 但快照无效时也报「没有可用的额度快照」', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-qoder-sawmarker-'));
  t.after(() => { assert.ok(dir.startsWith(path.join(os.tmpdir(), 'aipet-qoder-sawmarker-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  const logs = path.join(dir, 'logs');
  const now = Date.now();
  // 最新 run 完全没有 [AccountUsage]；次新 run 有 marker 但快照无效（status 500）。
  qoderRunAt(logs, 'run-new', [qoderNoUsageLine], now);
  qoderRunAt(logs, 'run-old', [qoderLogLine(now - 60e3, undefined, { status: 500 })], now - 60e3);

  const qoder = require('../src/main/providers/qoder');
  const s = await qoder.fetchSnapshot({ id: 'qoder', type: 'qoder', name: 'Qoder', logDir: logs });
  assert.equal(s.ok, false);
  assert.match(s.error, /没有可用的额度快照/, '次新 run 见过 marker 就不能回落成「还没有额度快照」');
  assert.doesNotMatch(s.error, /还没有额度快照/);
});

test('T-164 更新的 run 是企业模式时不回退到更旧 run 的个人额度', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-qoder-fallback-ent-'));
  t.after(() => { assert.ok(dir.startsWith(path.join(os.tmpdir(), 'aipet-qoder-fallback-ent-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  const logs = path.join(dir, 'logs');
  const now = Date.now();
  qoderRunAt(logs, 'run-new', [qoderLogLine(now - 60e3, undefined, { displayMode: 'enterprise' })], now);
  qoderRunAt(logs, 'run-old', [qoderLogLine(now - 2 * 3600e3, {
    userQuota: { total: 2000, used: 1, remaining: 1999, percentage: 0.01 },
  })], now - 2 * 3600e3);

  const qoder = require('../src/main/providers/qoder');
  const s = await qoder.fetchSnapshot({ id: 'qoder', type: 'qoder', name: 'Qoder', logDir: logs });
  assert.equal(s.ok, false);
  assert.match(s.error, /企业/, '更新的企业证据优先，不跨 run 回退个人额度');
});

test('T-164 回退到的旧快照超过 6 小时标 stale 且不写错误', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-qoder-fallback-stale-'));
  t.after(() => { assert.ok(dir.startsWith(path.join(os.tmpdir(), 'aipet-qoder-fallback-stale-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  const logs = path.join(dir, 'logs');
  const now = Date.now();
  const at = now - 7 * 3600e3;
  qoderRunAt(logs, 'run-new', [qoderNoUsageLine], now);
  qoderRunAt(logs, 'run-old', [qoderLogLine(at, {
    userQuota: { total: 2000, used: 500, remaining: 1500, percentage: 0.25 },
  })], at);

  const qoder = require('../src/main/providers/qoder');
  const s = await qoder.fetchSnapshot({ id: 'qoder', type: 'qoder', name: 'Qoder', logDir: logs });
  assert.equal(s.ok, true, s.error);
  assert.equal(s.stale, true, '超过 6 小时标陈旧');
  assert.equal(s.error, null, '陈旧但有真实快照不算失败');

  const { staleNote } = require('../src/shared/usage');
  const note = staleNote(s, { id: 'qoder', type: 'qoder', name: 'Qoder' });
  assert.match(note, /额度快照截至/);
  assert.doesNotMatch(note, /失败/);
});

// ---------- T-184：长期不活跃的额度源自动隐藏 ----------
// 额度源隐藏只发生在推送层：config.providers[].enabled 与快照都不动，数值一变就恢复显示。
function idleQuotaSandbox(providers, stateData) {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const helperStart = source.indexOf('function toolBoundProviderAlive(');
  const helperEnd = source.indexOf('\n}', source.indexOf('function idleProvider(')) + 2;
  const helper = source.slice(helperStart, helperEnd);
  const push = source.slice(source.indexOf('function pushData('), source.indexOf('function panelPlace('));
  const sent = [];
  const cfg = { data: { refresh: {}, agents: [], providers } };
  const ctx = vm.createContext({
    menuCharacters: () => [],
    resolveCharacter: () => 'grok',
    currentCharacter: null, currentLaunchTarget: null,
    launchCharacterFor: () => 'cursor', currentPortraitState: () => null,
    updateTrayMenu: () => {},
    state: { data: stateData, saveSoon() {} },
    publicConfig: () => cfg.data,
    config: cfg,
    enabledProviders: () => providers,
    usageRate: { rates: () => ({}) },
    quotaRoutes: {}, quotaWindows, windowUnavailable,
    codexWorking: false,
    lastActivity: null,
    ...capabilityStubs(true),
    allCharacters: () => [{ id: 'grok', name: 'Grok 娘 · xAI' }],
    characterImages: () => ({}),
    sendPet: (ch, payload) => sent.push(payload),
    sendSettings: () => {},
    sendPanel: () => {},
    winsnap: { available: () => false }, refreshing: false,
    launcher: { resolve: () => ({ label: 'Codex' }) }, launchCfg: () => ({}),
    whyCharacter: () => '', activeProviderIds: () => [], focusedQuotaRoute: () => null,
    providers: require('../src/main/providers'), harnessKind,
    AGENT_PRESETS: require('../src/main/config').AGENT_PRESETS,
    providerTool: require('../src/main/quota-route').providerTool,
  });
  vm.runInContext(helper + '\n' + push, ctx);
  return { ctx, sent, stateData };
}

test('T-184 长期不活跃的额度源不再占额度行，配置与快照都留着', () => {
  const now = Date.now();
  const old = now - 30 * 86400000;
  const providers = [{ id: 'relay-x', type: 'newapi', character: 'claude', enabled: true }];
  const stateData = {
    snapshots: { 'relay-x': { ok: true, at: old, balance: 12, currency: 'CNY', windows: [] } },
    ledgers: {}, notifications: [], maxBalanceSeen: {}, giftClaims: [],
    lastUsedAt: { 'relay-x': old },
  };
  const { ctx, sent } = idleQuotaSandbox(providers, stateData);
  vm.runInContext('pushData()', ctx);
  const payload = sent.at(-1);
  assert.deepEqual(payload.quotaProviderIds, [], '7 天没数据变化的源不再占额度行');
  assert.deepEqual(payload.hiddenProviderIds, ['relay-x'], '隐藏的源在 payload 里报数');
  assert.equal(payload.config.providers[0].enabled, true, 'enabled 不动，设置页仍可管理');
  assert.ok(stateData.snapshots['relay-x'], '快照仍在，隐藏期间照旧刷新');
});

test('T-184 报错/未配置/额度用尽的源永不隐藏', () => {
  const now = Date.now();
  const old = now - 30 * 86400000;
  const providers = [
    { id: 'err', type: 'newapi', character: 'claude', enabled: true },
    { id: 'uncfg', type: 'custom', enabled: true },
    { id: 'used', type: 'newapi', character: 'claude', enabled: true },
    { id: 'zero', type: 'custom', enabled: true },
  ];
  const stateData = {
    snapshots: {
      err: { ok: false, error: '接口 500', stale: false, at: old },
      uncfg: { ok: false, unconfigured: true, error: '没配置 Key', stale: false, at: old },
      used: { ok: true, at: old, balance: 5, windows: [{ key: 'primary', label: '周', usedPercent: 100, resetsAt: null }] },
      zero: { ok: true, at: old, balance: 0, windows: [] },
    },
    ledgers: {}, notifications: [], maxBalanceSeen: {}, giftClaims: [],
    lastUsedAt: { err: old, uncfg: old, used: old, zero: old },
  };
  const { ctx, sent } = idleQuotaSandbox(providers, stateData);
  vm.runInContext('pushData()', ctx);
  assert.deepEqual(sent.at(-1).quotaProviderIds, ['err', 'uncfg', 'used', 'zero'], '报错/未配置/额度用尽都照旧显示');
  assert.deepEqual(sent.at(-1).hiddenProviderIds, [], '这些源都不算隐藏');
});

test('T-184 工具型源：工具 7 天没活动就隐藏，工具刚用过就照旧显示', () => {
  const now = Date.now();
  const providers = [{ id: 'codex', type: 'codex', enabled: true }];
  const stateData = {
    snapshots: { codex: { ok: true, at: now, balance: null, windows: [{ key: 'primary', label: '5小时', usedPercent: 10, resetsAt: null }] } },
    ledgers: {}, notifications: [], maxBalanceSeen: {}, giftClaims: [],
    lastUsedAt: { codex: now },
  };
  const { ctx, sent } = idleQuotaSandbox(providers, stateData);
  vm.runInContext('pushData()', ctx);
  assert.deepEqual(sent.at(-1).quotaProviderIds, ['codex'], '没有工具活动记录时按活跃处理');
  stateData.toolLastActiveAt = { codex: now - 8 * 86400000 };
  vm.runInContext('pushData()', ctx);
  assert.deepEqual(sent.at(-1).quotaProviderIds, [], '工具 8 天没活动：隐藏');
  assert.deepEqual(sent.at(-1).hiddenProviderIds, ['codex']);
  stateData.toolLastActiveAt = { codex: now - 2 * 86400000 };
  vm.runInContext('pushData()', ctx);
  assert.deepEqual(sent.at(-1).quotaProviderIds, ['codex'], '工具 2 天前用过：照旧显示');
});

test('T-184 第一次见到按活跃处理，本地源数据旧就立刻隐藏', () => {
  const now = Date.now();
  const old = now - 43 * 86400000;
  const providers = [{ id: 'kimi', type: 'kimi', enabled: true }];
  const stateData = { snapshots: {}, ledgers: {}, notifications: [], maxBalanceSeen: {}, giftClaims: [] };
  const { ctx, sent } = idleQuotaSandbox(providers, stateData);
  vm.runInContext('pushData()', ctx);
  assert.deepEqual(sent.at(-1).quotaProviderIds, ['kimi'], '第一次见到按活跃处理');
  vm.runInContext(`noteQuotaActivity({ id: 'kimi' }, { ok: true, at: ${old}, balance: 3, windows: [] }, undefined, ${now})`, ctx);
  assert.equal(stateData.lastUsedAt.kimi, old, '播种用的是数据自己的时间');
  stateData.snapshots.kimi = { ok: true, at: old, balance: 3, windows: [] };
  vm.runInContext('pushData()', ctx);
  assert.deepEqual(sent.at(-1).quotaProviderIds, [], '数据本身 43 天没更新：立刻隐藏');
});

test('T-184 数值一变就恢复显示', () => {
  const now = Date.now();
  const old = now - 30 * 86400000;
  const providers = [{ id: 'relay-x', type: 'newapi', character: 'claude', enabled: true }];
  const prev = { ok: true, at: old, balance: 12, windows: [] };
  const stateData = {
    snapshots: { 'relay-x': prev },
    ledgers: {}, notifications: [], maxBalanceSeen: {}, giftClaims: [],
    lastUsedAt: { 'relay-x': old },
  };
  const { ctx, sent } = idleQuotaSandbox(providers, stateData);
  vm.runInContext('pushData()', ctx);
  assert.deepEqual(sent.at(-1).quotaProviderIds, [], '先隐藏');
  const next = { ok: true, at: now, balance: 10, windows: [] };
  vm.runInContext(`noteQuotaActivity({ id: 'relay-x' }, ${JSON.stringify(next)}, ${JSON.stringify(prev)}, ${now})`, ctx);
  assert.equal(stateData.lastUsedAt['relay-x'], now, '数值变了就刷新活跃时间');
  stateData.snapshots['relay-x'] = next;
  vm.runInContext('pushData()', ctx);
  assert.deepEqual(sent.at(-1).quotaProviderIds, ['relay-x'], '恢复显示');
});

test('T-184 活跃度记录会落盘，重启不丢', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-idle-state-'));
  t.after(() => { assert.ok(dir.startsWith(path.join(os.tmpdir(), 'aipet-idle-state-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  const file = path.join(dir, 'state.json');
  const { JsonStore, defaultState } = require('../src/main/config');
  const store = new JsonStore(file, defaultState);
  store.load();
  store.data.lastUsedAt = { 'relay-x': 123 };
  store.data.toolLastActiveAt = { codex: 456 };
  store.save();
  const again = new JsonStore(file, defaultState);
  again.load();
  assert.deepEqual(again.data.lastUsedAt, { 'relay-x': 123 }, 'lastUsedAt 落盘');
  assert.deepEqual(again.data.toolLastActiveAt, { codex: 456 }, 'toolLastActiveAt 落盘');
});

test('T-184 设置页提示已隐藏的额度源数量', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/renderer/settings.js'), 'utf8');
  const start = source.indexOf('function renderHiddenProviders(');
  const fn = source.slice(start, source.indexOf('\n  }', start) + 4);
  const created = [];
  function makeEl() {
    const e = { id: '', className: '', textContent: '', classes: [] };
    e.classList = { toggle(c, on) { e.classes = on ? [...new Set([...e.classes, c])] : e.classes.filter((x) => x !== c); } };
    return e;
  }
  const ctx = vm.createContext({
    data: null,
    document: {
      getElementById: (id) => created.find((e) => e.id === id) || null,
      createElement: () => { const e = makeEl(); created.push(e); return e; },
    },
    $: () => ({ before: () => {} }),
  });
  vm.runInContext(fn, ctx);
  ctx.data = { hiddenProviderIds: [] };
  vm.runInContext('renderHiddenProviders()', ctx);
  assert.equal(created[0].textContent, '', '没有隐藏的源时没有提示文字');
  assert.ok(created[0].classes.includes('hidden'), 'N=0 时提示不显示');
  ctx.data = { hiddenProviderIds: ['a', 'b'] };
  vm.runInContext('renderHiddenProviders()', ctx);
  assert.match(created[0].textContent, /已自动隐藏 2 个长期不活跃的额度源/);
  assert.ok(!created[0].classes.includes('hidden'), 'N>0 时提示显示');
});

test('T-184 隐藏期间不推该源的通知，数值一变就恢复', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const quotaRoute = require('../src/main/quota-route');
  const now = Date.now();
  const old = now - 30 * 86400000;
  const provider = { id: 'relay-x', type: 'newapi', character: 'claude', enabled: true };
  const state = {
    data: { snapshots: { 'relay-x': { ok: true, at: old, balance: 12, windows: [] } }, ledgers: {}, maxBalanceSeen: {}, notifications: [], giftClaims: [], lastUsedAt: { 'relay-x': old } },
    saveSoon() {},
  };
  const diffs = [];
  let next = { ok: true, at: old, balance: 12, currency: 'CNY', windows: [] };
  const ctx = vm.createContext({
    ...quotaRoute, homeDir: () => os.tmpdir(), lockedProjectRoot: () => '', activeZcodeWorkspace: () => null, detectQuotaRoutes: () => ({}), quotaRoutes: {}, quotaRouteRevision: 0,
    portraitQuotaChecks: new Map(), portraitRetrySources: new Set(), claudeCredentialRevision: () => null,
    errorKind: require('../src/shared/usage').errorKind,
    refreshing: false, lastModelsCheck: now, lastRssCheck: now, failRetryTimer: null,
    config: { data: { providers: [provider], refresh: {}, notify: {}, appearance: { fullAmountCNY: 100 } } },
    state,
    usageRate: require('../src/main/usage-rate').createUsageRateTracker(),
    notifyEngine: {
      updateLedger: (previous) => previous || {},
      diffSnapshots: (previous, snapshot, p) => { diffs.push(p.id); return []; },
      diffModels: () => [], diffAnnouncements: () => ({ events: [], ids: [] }),
    },
    providers: { fetchSnapshot: () => Promise.resolve(next) },
    pushData: () => {}, news: { feedsFor: () => [] }, clearTimeout() {}, log: () => {},
  });
  vm.runInContext(source.slice(source.indexOf('function enabledProviders('), source.indexOf('function focusedQuotaRoute(')), ctx);
  Object.assign(ctx, { quotaWindows, windowUnavailable, walletIdentity });
  vm.runInContext(source.slice(source.indexOf('function observeWallets('), source.indexOf('function scheduleRefresh(')), ctx);
  await vm.runInContext('refreshAll()', ctx);
  assert.deepEqual(diffs, [], '隐藏中的源不推通知');
  assert.equal(state.data.lastUsedAt['relay-x'], old, '数值没变就不刷新活跃时间');
  next = { ok: true, at: now, balance: 11, currency: 'CNY', windows: [] };
  await vm.runInContext('refreshAll()', ctx);
  assert.deepEqual(diffs, ['relay-x'], '数值一变就恢复通知');
  assert.ok(state.data.lastUsedAt['relay-x'] >= now, '数值变了就刷新活跃时间');
});

// ---------- T-185：T-184 独立验收的残留补修 ----------
// ① gemini 类型同时覆盖官方 OAuth 与中转/api-key：中转/api-key 的额度记在别处，不看工具信号。
test('T-185 gemini 中转/api-key 源不看工具信号，官方 OAuth 源才看', () => {
  const now = Date.now();
  const old = now - 30 * 86400000;
  const mk = (provider, snapshot) => {
    const stateData = {
      snapshots: { [provider.id]: snapshot },
      ledgers: {}, notifications: [], maxBalanceSeen: {}, giftClaims: [],
      lastUsedAt: { [provider.id]: now },
      toolLastActiveAt: { gemini: old },
    };
    const { ctx, sent } = idleQuotaSandbox([provider], stateData);
    vm.runInContext('pushData()', ctx);
    return sent.at(-1);
  };
  const base = { ok: true, at: now, balance: 5, currency: 'CNY', windows: [] };
  const relay = mk({ id: 'gem', type: 'gemini', auth: 'auto', enabled: true }, { ...base, source: 'relay' });
  assert.deepEqual(relay.quotaProviderIds, ['gem'], '中转站源不受本机 Gemini CLI 停用影响');
  assert.deepEqual(relay.hiddenProviderIds, [], '中转站源不算不活跃隐藏');
  const apiKey = mk({ id: 'gem', type: 'gemini', auth: 'auto', enabled: true }, { ...base, source: 'api-key' });
  assert.deepEqual(apiKey.quotaProviderIds, ['gem'], 'api-key 直连源不看工具信号');
  const oauth = mk({ id: 'gem', type: 'gemini', auth: 'oauth', enabled: true }, { ...base, source: 'oauth' });
  assert.deepEqual(oauth.quotaProviderIds, [], '官方 OAuth 源：本机 Gemini CLI 停用就隐藏');
  assert.deepEqual(oauth.hiddenProviderIds, ['gem']);
  const authOnly = mk({ id: 'gem', type: 'gemini', auth: 'oauth', enabled: true }, { ...base });
  assert.deepEqual(authOnly.quotaProviderIds, [], '快照读不出 source 时按配置的 auth 判定');
  const relayAuth = mk({ id: 'gem', type: 'gemini', auth: 'relay', enabled: true }, { ...base });
  assert.deepEqual(relayAuth.quotaProviderIds, ['gem'], '配置为中转时同样不看工具信号');
});

// ② 隐藏中的源不弹模型/公告提醒。
test('T-185 隐藏中的源不弹模型/公告提醒，数值一变就恢复', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const quotaRoute = require('../src/main/quota-route');
  const now = Date.now();
  const old = now - 30 * 86400000;
  const provider = { id: 'relay-x', type: 'newapi', character: 'claude', enabled: true };
  const state = {
    data: {
      snapshots: { 'relay-x': { ok: true, at: old, balance: 12, windows: [] } },
      ledgers: {}, maxBalanceSeen: {}, notifications: [], giftClaims: [],
      models: {}, announcements: {}, lastUsedAt: { 'relay-x': old },
    },
    saveSoon() {},
  };
  const pushed = [];
  let next = { ok: true, at: old, balance: 12, currency: 'CNY', windows: [], models: ['m1'], announcements: [{ id: 'a1', content: '公告' }] };
  const ctx = vm.createContext({
    ...quotaRoute, homeDir: () => os.tmpdir(), lockedProjectRoot: () => '', activeZcodeWorkspace: () => null, detectQuotaRoutes: () => ({}), quotaRoutes: {}, quotaRouteRevision: 0,
    portraitQuotaChecks: new Map(), portraitRetrySources: new Set(), claudeCredentialRevision: () => null,
    errorKind: require('../src/shared/usage').errorKind,
    refreshing: false, lastModelsCheck: now, lastRssCheck: now, failRetryTimer: null,
    config: { data: { providers: [provider], refresh: {}, notify: {}, appearance: { fullAmountCNY: 100 } } },
    state,
    usageRate: require('../src/main/usage-rate').createUsageRateTracker(),
    notifyEngine: {
      updateLedger: (previous) => previous || {},
      diffSnapshots: () => [],
      diffModels: () => [{ kind: 'model', title: '上新模型', body: 'm1' }],
      diffAnnouncements: () => ({ events: [{ kind: 'announcement', title: '公告', body: 'a1' }], ids: ['a1'] }),
    },
    providers: { fetchSnapshot: () => Promise.resolve(next) },
    pushData: () => {}, news: { feedsFor: () => [] }, clearTimeout() {}, log: () => {},
    pushNotification: (ev, id) => { pushed.push(ev.kind); return { id: 'n' + pushed.length }; },
  });
  vm.runInContext(source.slice(source.indexOf('function enabledProviders('), source.indexOf('function focusedQuotaRoute(')), ctx);
  Object.assign(ctx, { quotaWindows, windowUnavailable, walletIdentity });
  vm.runInContext(source.slice(source.indexOf('function observeWallets('), source.indexOf('function scheduleRefresh(')), ctx);
  await vm.runInContext('refreshAll()', ctx);
  assert.deepEqual(pushed, [], '隐藏中的源不弹模型/公告提醒');
  next = { ok: true, at: now, balance: 11, currency: 'CNY', windows: [], models: ['m2'], announcements: [{ id: 'a2', content: '公告2' }] };
  await vm.runInContext('refreshAll()', ctx);
  assert.deepEqual(pushed.sort(), ['announcement', 'model'], '数值一变就恢复模型/公告提醒');
});

// ② 赠送提醒：隐藏中的源不弹，登记留着，恢复后继续提醒。
test('T-185 隐藏中的源不弹赠送提醒，恢复后继续提醒', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const quotaRoute = require('../src/main/quota-route');
  const now = Date.now();
  const old = now - 30 * 86400000;
  const provider = { id: 'gem', type: 'gemini', name: 'Gemini', character: 'gemini', enabled: true };
  const state = {
    data: {
      snapshots: { gem: { ok: true, at: now, balance: 5, windows: [{ key: 'w', label: '周', usedPercent: 10, remaining: 5, resetsAt: null }] } },
      notifications: [], ledgers: {}, models: {}, announcements: {}, maxBalanceSeen: {},
      giftClaims: [{ key: 'k1', kind: 'gift', providerId: 'gem', providerName: 'Gemini', windowKey: 'w', label: '周', granted: 1, unit: '积分', remaining: 5, at: now - 7200000, lastRemind: now - 7200000, reminders: 0, claimed: false, resolved: false }],
      lastUsedAt: { gem: old },
    },
    saveSoon() {},
  };
  const notices = [];
  const ctx = vm.createContext({
    state, quotaWindows, windowUnavailable,
    config: { data: { providers: [provider], notify: { gifts: true, giftRemindMin: 1, quietHours: '' } } },
    effectiveQuotaProviders: (ps) => (ps || []).filter((p) => p.enabled),
    providerTool: quotaRoute.providerTool,
    AGENT_PRESETS: require('../src/main/config').AGENT_PRESETS,
    gifts: require('../src/main/gifts'),
    notifyEngine: { inQuietHours: () => false },
    providerById: (id) => (id === 'gem' ? provider : null),
    sendSettings: (ch, n) => notices.push(n),
    updateTrayMenu: () => {}, pushData: () => {},
  });
  vm.runInContext(source.slice(source.indexOf('function enabledProviders('), source.indexOf('function focusedQuotaRoute(')), ctx);
  vm.runInContext(source.slice(source.indexOf('function checkGiftReminders('), source.indexOf('// ---------- 刷新 ----------')), ctx);
  vm.runInContext('checkGiftReminders()', ctx);
  assert.deepEqual(notices, [], '隐藏中的源不弹赠送提醒');
  state.data.lastUsedAt.gem = now;
  vm.runInContext('checkGiftReminders()', ctx);
  assert.equal(notices.length, 1, '恢复后继续提醒');
  assert.equal(notices[0].providerId, 'gem');
});

// ③ 删源/改源时清掉活跃度记录。
test('T-185 删源/改源时清掉活跃度记录', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const quotaRoute = require('../src/main/quota-route');
  const mk = (providers, previous) => {
    const state = {
      data: {
        snapshots: {}, models: {}, announcements: {}, ledgers: {}, maxBalanceSeen: {},
        lastUsedAt: { codex: 111 }, toolLastActiveAt: { codex: 222 },
      },
      saveSoon() {},
    };
    const ctx = vm.createContext({
      state,
      enabledProviders: () => providers,
      quotaSourceIdentity: quotaRoute.quotaSourceIdentity,
      pruneDisabledState: quotaRoute.pruneDisabledState,
      portraitQuotaChecks: new Map(),
      usageRate: { sample: () => {} },
      quotaRouteRevision: 0,
    });
    vm.runInContext(source.slice(source.indexOf('// T-184：长期不活跃'), source.indexOf('function syncQuotaRoutes(')), ctx);
    vm.runInContext('resetChangedQuotaSources(' + JSON.stringify(previous) + ')', ctx);
    return state;
  };
  const removed = mk([], [{ id: 'codex', type: 'codex', enabled: true }]);
  assert.equal(removed.data.lastUsedAt.codex, undefined, '删源时清掉 lastUsedAt');
  assert.equal(removed.data.toolLastActiveAt.codex, undefined, '删源时清掉 toolLastActiveAt');
  const changed = mk([{ id: 'codex', type: 'codex', enabled: true, authPath: 'b' }], [{ id: 'codex', type: 'codex', enabled: true, authPath: 'a' }]);
  assert.equal(changed.data.lastUsedAt.codex, undefined, '改源时清掉该源 lastUsedAt');
  assert.equal(changed.data.toolLastActiveAt.codex, 222, '改源（源还在）时工具活动记录留着');
});

// ④ 已隐藏数量只算真正因不活跃而隐藏的源。
test('T-185 已隐藏数量只算真正因不活跃隐藏的源', () => {
  const now = Date.now();
  const old = now - 30 * 86400000;
  const providers = [{ id: 'qoder', type: 'qoder', character: 'qoder', enabled: true }];
  const stateData = {
    snapshots: { qoder: { ok: true, at: old, balance: 5, currency: 'CNY', windows: [] } },
    ledgers: {}, notifications: [], maxBalanceSeen: {}, giftClaims: [],
    lastUsedAt: { qoder: old },
  };
  const { ctx, sent } = idleQuotaSandbox(providers, stateData);
  vm.runInContext('pushData()', ctx);
  assert.deepEqual(sent.at(-1).quotaProviderIds, [], '本机工具没装的源本来就不占额度行');
  assert.deepEqual(sent.at(-1).hiddenProviderIds, [], '工具被删的源不重复算进不活跃隐藏数');
  ctx.config.data.agents = [{ id: 'qoder' }];
  vm.runInContext('pushData()', ctx);
  assert.deepEqual(sent.at(-1).hiddenProviderIds, ['qoder'], '工具在但长期不活跃：计入隐藏数');
});

// ⑤ 快照里的 windows 不是数组时按空数组处理。
test('T-185 快照里的 windows 不是数组也不崩', () => {
  const now = Date.now();
  const providers = [{ id: 'relay-x', type: 'newapi', character: 'claude', enabled: true }];
  const stateData = {
    snapshots: { 'relay-x': { ok: true, at: now, balance: 5, currency: 'CNY', windows: 'oops' } },
    ledgers: {}, notifications: [], maxBalanceSeen: {}, giftClaims: [],
    lastUsedAt: { 'relay-x': now },
  };
  const { ctx, sent } = idleQuotaSandbox(providers, stateData);
  vm.runInContext('pushData()', ctx);
  assert.deepEqual(sent.at(-1).quotaProviderIds, ['relay-x'], 'windows 不是数组时按没有窗口处理');
  assert.equal(vm.runInContext("quotaSignature({ balance: 5, usedTotal: 0, windows: 'oops' })", ctx), '5|0|', 'quotaSignature 对非数组 windows 按空数组算');
});

// ---------- T-188：自动启用额度源 + 显式停用墓碑 ----------
const t188Source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
const t188QuotaRoute = require('../src/main/quota-route');
const T188_BLOCK = t188Source.slice(t188Source.indexOf('// T-188：自动启用额度源'), t188Source.indexOf('function checkActivity('));

function t188Home(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }

// 自动启用的沙箱：只给 T-188 那段代码需要的依赖。
function t188Sandbox(opts) {
  const home = opts.home;
  const configData = {
    providers: opts.providers,
    providersOff: opts.providersOff || [],
    activity: { windowMin: opts.windowMin || 15 },
    refresh: {}, notify: {}, appearance: {},
  };
  const saved = [];
  const pushed = [];
  const state = { data: { snapshots: {} }, saveSoon() {} };
  const ctx = vm.createContext({
    config: { data: configData, save() { saved.push(true); return true; } },
    state,
    providers: { fetchSnapshot: opts.fetch },
    pushData: () => pushed.push(true),
    log: () => {},
    fs: require('node:fs'),
    path: require('node:path'),
    os: { homedir: () => home },
    process: { env: { USERPROFILE: home } },
    require: (id) => require(id),
    settingsWin: opts.settingsWin || null,
    providerTool: t188QuotaRoute.providerTool,
    urlFor: t188QuotaRoute.urlFor,
    NATIVE_TYPES: t188QuotaRoute.NATIVE_TYPES,
    RELAY_TYPES: t188QuotaRoute.RELAY_TYPES,
    readRoutes: opts.readRoutes || (() => ({})), quotaRoutes: opts.quotaRoutes || {},
    refreshAll: () => { opts.refreshCalls = (opts.refreshCalls || 0) + 1; },
    failRetryTimer: null,
    // 可控时钟：测闸门缓存 TTL 用。
    ...(opts.clock ? { Date: class extends Date { static now() { return opts.clock.now; } } } : {}),
  });
  vm.runInContext(T188_BLOCK, ctx);
  return { ctx, configData, saved, pushed, state, home };
}

test('T-188 工具型源：工具活跃才自动启用，试探失败不启用也不写墓碑', async () => {
  const home = t188Home('aipet-t188-tool-');
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(home, '.codex', 'auth.json'), '{}');
  const codexHome = path.join(home, '.codex');
  const provider = { id: 'cx', type: 'codex', name: 'Codex', enabled: false, codexHome };
  let calls = 0;
  const box = t188Sandbox({
    home, providers: [provider],
    fetch: async () => { calls++; return { providerId: 'cx', type: 'codex', name: 'Codex', ok: true, at: Date.now(), windows: [], lines: ['ok'], balance: 3 }; },
  });
  box.ctx.a = { details: { codex: Date.now() } };
  await vm.runInContext('autoEnableSources(a)', box.ctx);
  assert.equal(provider.enabled, true, '工具在活跃窗口内的原生源自动启用');
  assert.deepEqual(box.configData.providersOff, [], '自动启用不写墓碑');
  assert.ok(box.state.data.snapshots['cx'], '试探成功后写快照');
  assert.equal(box.state.data.snapshots['cx'].models, undefined, '快照不带模型列表');
  assert.equal(box.saved.length, 1, '启用后写盘一次');
  assert.equal(box.pushed.length, 1, '启用后推一次数据');

  // 工具没在活跃窗口内：不启用，也不试探。
  const idle = { id: 'ci', type: 'codex', name: 'Codex 2', enabled: false, codexHome };
  let idleCalls = 0;
  const idleBox = t188Sandbox({ home, providers: [idle], fetch: async () => { idleCalls++; return { ok: true, at: Date.now(), windows: [], lines: [] }; } });
  idleBox.ctx.a = { details: { codex: Date.now() - 60 * 60000 } };
  await vm.runInContext('autoEnableSources(a)', idleBox.ctx);
  assert.equal(idle.enabled, false, '窗口外的工具活动不启用');
  assert.equal(idleCalls, 0, '窗口外的工具活动不试探');

  // 试探失败：不启用、不写墓碑，且同一进程里不再试第二次。
  const failing = { id: 'cy', type: 'codex', name: 'Codex 3', enabled: false, codexHome };
  let failCalls = 0;
  const failBox = t188Sandbox({ home, providers: [failing], fetch: async () => { failCalls++; return { ok: false, error: '登录失效', at: Date.now(), windows: [], lines: [] }; } });
  failBox.ctx.a = { details: { codex: Date.now() } };
  await vm.runInContext('autoEnableSources(a)', failBox.ctx);
  await vm.runInContext('autoEnableSources(a)', failBox.ctx);
  assert.equal(failing.enabled, false, '试探失败不启用');
  assert.deepEqual(failBox.configData.providersOff, [], '试探失败不写墓碑');
  assert.equal(failCalls, 1, '同一进程里每个源只试一次');
});

test('T-188 墓碑里的源与没凭据的源都不自动启用', async () => {
  const home = t188Home('aipet-t188-off-');
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(home, '.codex', 'auth.json'), '{}');
  const codexHome = path.join(home, '.codex');
  const tomb = { id: 'cz', type: 'codex', name: 'Codex', enabled: false, codexHome };
  let calls = 0;
  const box = t188Sandbox({ home, providers: [tomb], providersOff: ['cz'], fetch: async () => { calls++; return { ok: true, at: Date.now(), windows: [], lines: [] }; } });
  box.ctx.a = { details: { codex: Date.now() } };
  await vm.runInContext('autoEnableSources(a)', box.ctx);
  assert.equal(tomb.enabled, false, '墓碑里的源不自动启用');
  assert.equal(calls, 0, '墓碑里的源不试探');

  const bare = { id: 'cw', type: 'codex', name: '没登录', enabled: false, codexHome: path.join(home, 'no-such-dir') };
  let bareCalls = 0;
  const bareBox = t188Sandbox({ home, providers: [bare], fetch: async () => { bareCalls++; return { ok: true, at: Date.now(), windows: [], lines: [] }; } });
  bareBox.ctx.a = { details: { codex: Date.now() } };
  await vm.runInContext('autoEnableSources(a)', bareBox.ctx);
  assert.equal(bare.enabled, false, '没凭据的源不自动启用');
  assert.equal(bareCalls, 0, '没凭据的源不试探');
});

test('只有账户匹配的中转站自动启用', async () => {
  const { DatabaseSync } = require('node:sqlite');
  const makeDb = (home, rows) => {
    fs.mkdirSync(path.join(home, '.cc-switch'), { recursive: true });
    const file = path.join(home, '.cc-switch', 'cc-switch.db');
    const db = new DatabaseSync(file);
    db.exec('create table providers (id text, app_type text, name text, is_current integer)');
    for (const row of rows) db.prepare('insert into providers (id, app_type, name, is_current) values (?,?,?,?)').run(row[0], row[1], row[2], row[3]);
    db.close();
    return file;
  };
  const routes = { claude: { baseUrl: 'https://relay.example' } };

  const home = t188Home('aipet-t188-relay-');
  const dbFile = makeDb(home, [['cc-1', 'claude', '当前中转', 1]]);
  const before = fs.readFileSync(dbFile);
  const provider = { id: 'relay1', type: 'newapi', name: '中转站', enabled: false, baseUrl: 'https://relay.example', apiKey: 'k' };
  let calls = 0;
  const box = t188Sandbox({ home, providers: [provider], quotaRoutes: { claude: { mode: 'matched', id: provider.id } }, readRoutes: () => routes, fetch: async () => { calls++; return { ok: true, at: Date.now(), windows: [], lines: [] }; } });
  box.ctx.a = { details: {} };
  await vm.runInContext('autoEnableSources(a)', box.ctx);
  assert.equal(provider.enabled, true, 'cc-switch 当前生效的中转站自动启用');
  assert.equal(calls, 1, '中转站只试探一次');
  assert.deepEqual(fs.readFileSync(dbFile), before, '闸门查询只读，不改 cc-switch 库');
  assert.equal(box.saved.length, 1, '启用后写盘一次');
  assert.equal(box.pushed.length, 1, '启用后推一次数据');

  // 同名主机 ≠ 同一账户：命中多个源时一律不猜。
  const dupHome = t188Home('aipet-t188-dup-');
  makeDb(dupHome, [['cc-1', 'claude', '当前中转', 1]]);
  const dup1 = { id: 'r1', type: 'newapi', name: '中转 1', enabled: false, baseUrl: 'https://relay.example', apiKey: 'k1' };
  const dup2 = { id: 'r2', type: 'newapi', name: '中转 2', enabled: false, baseUrl: 'https://relay.example', apiKey: 'k2' };
  let dupCalls = 0;
  const dupBox = t188Sandbox({ home: dupHome, providers: [dup1, dup2], readRoutes: () => routes, fetch: async () => { dupCalls++; return { ok: true, at: Date.now(), windows: [], lines: [] }; } });
  dupBox.ctx.a = { details: {} };
  await vm.runInContext('autoEnableSources(a)', dupBox.ctx);
  assert.equal(dup1.enabled, false, '同名主机命中多个源时不启用');
  assert.equal(dup2.enabled, false, '同名主机命中多个源时不启用');
  assert.equal(dupCalls, 0, '同名主机命中多个源时不试探');

  // cc-switch 没有当前生效的条目：闸门不通过。
  const offHome = t188Home('aipet-t188-nocurrent-');
  makeDb(offHome, [['cc-0', 'claude', '旧中转', 0]]);
  const offProvider = { id: 'r3', type: 'newapi', name: '中转 3', enabled: false, baseUrl: 'https://relay.example', apiKey: 'k3' };
  let offCalls = 0;
  const offBox = t188Sandbox({ home: offHome, providers: [offProvider], readRoutes: () => routes, fetch: async () => { offCalls++; return { ok: true, at: Date.now(), windows: [], lines: [] }; } });
  offBox.ctx.a = { details: {} };
  await vm.runInContext('autoEnableSources(a)', offBox.ctx);
  assert.equal(offProvider.enabled, false, 'cc-switch 没有当前生效条目时不启用');
  assert.equal(offCalls, 0, 'cc-switch 没有当前生效条目时不试探');
});

test('T-188 试探成功不触发整轮刷新', async () => {
  const home = t188Home('aipet-t188-refresh-');
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(home, '.codex', 'auth.json'), '{}');
  const provider = { id: 'cx', type: 'codex', name: 'Codex', enabled: false, codexHome: path.join(home, '.codex') };
  const opts = { home, providers: [provider], fetch: async () => ({ ok: true, at: Date.now(), windows: [], lines: [] }) };
  const box = t188Sandbox(opts);
  box.ctx.a = { details: { codex: Date.now() } };
  await vm.runInContext('autoEnableSources(a)', box.ctx);
  assert.equal(provider.enabled, true);
  assert.equal(opts.refreshCalls || 0, 0, '试探不触发整轮刷新');
  assert.equal(box.ctx.failRetryTimer, null, '试探不动失败重试计时器');
});

test('T-190 墓碑：整份回写不入墓碑也不关源，显式切换才入/出墓碑', async () => {
  const box = t190HandlerSandbox({
    providers: [
      { id: 'a', type: 'newapi', name: 'A', enabled: true },
      { id: 'b', type: 'newapi', name: 'B', enabled: true },
    ],
    providersOff: [],
  });
  const set = box.handlers['config:set'];
  const current = () => vm.runInContext('config.data', box.ctx);
  // 整份回写把 a 从 true 改成 false：不是用户的显式动作 → 不入墓碑，也不把它关掉。
  await set({ sender: box.win.webContents }, {
    providers: [
      { id: 'a', type: 'newapi', name: 'A', enabled: false },
      { id: 'b', type: 'newapi', name: 'B', enabled: true },
    ],
  });
  assert.deepEqual(Array.from(current().providersOff), [], '整份回写不入墓碑');
  assert.equal(current().providers.find((p) => p.id === 'a').enabled, true, '整份回写不能把主进程已启用的源关掉');
  // 显式停用：入墓碑。
  await box.handlers['providers:toggle']({ sender: box.win.webContents }, { id: 'a', enabled: false });
  assert.deepEqual(Array.from(current().providersOff), ['a'], '显式停用入墓碑');
  assert.equal(current().providers.find((p) => p.id === 'a').enabled, false, '显式停用当场关掉');
  // 显式重新勾选：出墓碑。
  await box.handlers['providers:toggle']({ sender: box.win.webContents }, { id: 'a', enabled: true });
  assert.deepEqual(Array.from(current().providersOff), [], '显式重新勾选出墓碑');
  assert.equal(current().providers.find((p) => p.id === 'a').enabled, true, '显式重新勾选当场启用');
});

test('T-188 显式导入的源从墓碑里移除', async () => {
  const handlers = {};
  const pushed = [];
  const configData = {
    providers: [{ id: 'x', type: 'newapi', name: 'X', enabled: false }, { id: 'y', type: 'newapi', name: 'Y', enabled: false }, { id: 'z', type: 'newapi', name: 'Z', enabled: false }],
    providersOff: ['x', 'y', 'z'], activity: { windowMin: 15 },
  };
  const win = { isDestroyed: () => false, webContents: { send: () => {} } };
  const ctx = vm.createContext({
    ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
    config: { data: configData, save: () => true },
    settingsWin: win,
    importers: { applyPlan: () => ({ added: ['x'], updated: ['y'], skipped: [] }) },
    importPlanOptions: () => ({}),
    pushData: () => pushed.push(true),
    refreshAll: () => Promise.resolve(),
    readImportSummary: async () => ({ items: [] }),
    importSummaryCache: null,
  });
  vm.runInContext(T188_BLOCK, ctx);
  vm.runInContext(t188Source.slice(t188Source.indexOf("ipcMain.handle('import:run'"), t188Source.indexOf("ipcMain.handle('meta'")), ctx);
  await handlers['import:run']({ sender: win.webContents }, { ids: ['plan-1'] });
  assert.deepEqual(Array.from(configData.providersOff), ['z'], '导入的源从墓碑里移除');
  assert.equal(pushed.length, 1, '导入后推一次数据');
});

test('T-188 恢复自动：墓碑移除并通知设置页', async () => {
  const handlers = {};
  const pushed = [];
  const sent = [];
  const configData = { providers: [], providersOff: ['x', 'y'], activity: { windowMin: 15 } };
  const ctx = vm.createContext({
    ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
    config: { data: configData, save: () => true },
    pushData: () => pushed.push(true),
    settingsWin: { isDestroyed: () => false, webContents: { send: (ch) => sent.push(ch) } },
  });
  vm.runInContext(T188_BLOCK, ctx);
  vm.runInContext(t188Source.slice(t188Source.indexOf("ipcMain.handle('providers:auto-restore'"), t188Source.indexOf("ipcMain.handle('importers:scan'")), ctx);
  await handlers['providers:auto-restore']({ sender: ctx.settingsWin.webContents }, 'x');
  assert.deepEqual(Array.from(configData.providersOff), ['y'], '恢复自动把源从墓碑里去掉');
  assert.equal(pushed.length, 1, '恢复自动推一次数据');
  assert.deepEqual(sent, ['config:changed'], '恢复自动通知设置页重读配置');
});

test('T-188 恢复自动按钮只出现在墓碑里的源上', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/renderer/settings.js'), 'utf8');
  const ctx = vm.createContext({
    meta: { types: { newapi: { label: '中转站', fields: [], family: 'relay' } }, characters: [] },
    esc: (v) => String(v == null ? '' : v),
    cfg: { providersOff: ['off-1'] },
  });
  vm.runInContext(src.slice(src.indexOf('const FAMILY_GROUPS ='), src.indexOf('function renderProviders(')), ctx);
  const html = vm.runInContext('providerCard({ id: \'off-1\', type: \'newapi\', name: \'中转\', enabled: false }, 0)', ctx);
  assert.match(html, /data-act="auto"/, '墓碑里的停用源有恢复自动按钮');
  assert.match(html, /恢复自动/);
  const html2 = vm.runInContext('providerCard({ id: \'other\', type: \'newapi\', name: \'中转2\', enabled: false }, 1)', ctx);
  assert.doesNotMatch(html2, /data-act="auto"/, '不在墓碑里的停用源不给恢复自动按钮');
});

test('T-188 抽出 readRoutes 后 detectQuotaRoutes 的结构与顺序不变', () => {
  const { detectQuotaRoutes, readRoutes } = require('../src/main/quota-route');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-t188-routes-'));
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://relay.example', ANTHROPIC_AUTH_TOKEN: 'k-relay' } }));
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(home, '.codex', 'config.toml'), 'model_provider = "relay"\n\n[model_providers.relay]\nbase_url = "https://codex-other.example/v1"\n');
  fs.mkdirSync(path.join(home, '.gemini'), { recursive: true });
  fs.writeFileSync(path.join(home, '.gemini', '.env'), 'GOOGLE_GEMINI_BASE_URL=https://gemini-other.example\nGEMINI_API_KEY=kg\n');
  fs.mkdirSync(path.join(home, '.pi', 'agent'), { recursive: true });
  fs.writeFileSync(path.join(home, '.pi', 'agent', 'settings.json'), JSON.stringify({ defaultProvider: 'p1' }));
  fs.writeFileSync(path.join(home, '.pi', 'agent', 'models.json'), JSON.stringify({ providers: { p1: { baseUrl: 'https://pi-other.example', apiKey: 'kpi' } } }));
  const agentFile = path.join(home, 'agent-route.json');
  fs.writeFileSync(agentFile, JSON.stringify({ baseUrl: 'https://agent-other.example', apiKey: 'kagent' }));
  const providers = [
    { id: 'claude-oauth', type: 'claude-oauth', name: 'Claude', enabled: false },
    { id: 'codex', type: 'codex', name: 'Codex', enabled: false, codexHome: path.join(home, '.codex') },
    { id: 'relay1', type: 'newapi', name: '中转站', enabled: false, baseUrl: 'https://relay.example', apiKey: 'k-relay' },
    { id: 'gem', type: 'gemini', name: 'Gemini', enabled: false },
  ];
  const config = { activity: {}, providers, agents: [{ id: 'custom-tool', quotaRoute: { file: agentFile, baseUrlPath: 'baseUrl', apiKeyPath: 'apiKey' } }] };
  const env = {};
  const expected = '{"claude":{"mode":"matched","id":"relay1"},"codex":{"mode":"unmatched"},"gemini":{"mode":"unmatched"},"zcode":{"mode":"unmatched"},"opencode":{"mode":"unmatched"},"pi":{"mode":"unmatched"},"qoder":{"mode":"unmatched"},"custom-tool":{"mode":"unmatched"}}';
  assert.equal(JSON.stringify(detectQuotaRoutes(config, { home, env })), expected, 'detectQuotaRoutes 的结构与顺序不变');
  assert.deepEqual(Object.keys(readRoutes(config, { home, env })), Object.keys(detectQuotaRoutes(config, { home, env })), 'readRoutes 与 detectQuotaRoutes 的工具键顺序一致');
});

test('T-188 活动检测触发自动启用', () => {
  assert.match(t188Source, /autoEnableSources\(a\)\.catch\(\(e\) => log\('auto-enable error', e\.message\)\)/, '活动检测里调用自动启用');
});

// ---------- T-190：墓碑只由显式动作产生 + 补种尊重墓碑 + sender 校验 + 闸门 TTL ----------
const t190Handlers = t188Source.slice(t188Source.indexOf("ipcMain.handle('config:set'"), t188Source.indexOf("ipcMain.handle('importers:scan'"));
const t190SeedBlock = t188Source.slice(t188Source.indexOf('// Kimi API（Moonshot 开放平台）'), t188Source.indexOf('// colors: [描边/主色'));

// 主进程处理器沙箱：config:set / providers:toggle / providers:auto-restore。
function t190HandlerSandbox(opts = {}) {
  const handlers = {};
  const pushed = [];
  const sent = [];
  const win = { isDestroyed: () => false, webContents: { send: (ch) => sent.push(ch) } };
  const configData = {
    providers: (opts.providers || []).map((p) => ({ ...p })),
    providersOff: (opts.providersOff || []).slice(),
    activity: { windowMin: 15 },
    components: {}, features: { handoff: false },
    refresh: {}, notify: {}, appearance: {}, quips: {},
  };
  const ctx = vm.createContext({
    ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
    config: { data: configData, save: () => true },
    deepMerge: require('../src/main/config').deepMerge,
    enabledProviders: () => (configData.providers || []).filter((p) => p.enabled),
    components: { componentSettings: () => ({ handoff: false }) },
    projectStatus: { setCliPath: () => {} },
    resetChangedQuotaSources: () => {},
    setAppearance: () => {},
    scheduleRefresh: () => {},
    updateComponentServices: () => {},
    updateTrayMenu: () => {},
    launcher: { discover: () => {} },
    agents: () => [],
    syncQuotaRoutes: () => false,
    pruneDisabledNotifications: () => {},
    refreshAll: () => {},
    refreshing: false,
    pushData: () => pushed.push(true),
    dataDirArg: null,
    providers: { fetchSnapshot: async () => ({ ok: true }) },
    settingsWin: win,
    state: { data: { snapshots: {} }, saveSoon() {} },
    fs: require('node:fs'), path: require('node:path'), os: { homedir: () => opts.home || 'C:/tmp' },
    process: { env: { USERPROFILE: opts.home || 'C:/tmp' } },
    require: (id) => require(id),
    providerTool: t188QuotaRoute.providerTool,
    urlFor: t188QuotaRoute.urlFor,
    NATIVE_TYPES: t188QuotaRoute.NATIVE_TYPES,
    RELAY_TYPES: t188QuotaRoute.RELAY_TYPES,
    readRoutes: () => ({}),
    failRetryTimer: null,
    log: () => {},
  });
  vm.runInContext(T188_BLOCK, ctx);
  vm.runInContext(t190Handlers, ctx);
  return { ctx, handlers, configData, pushed, sent, win };
}

// 设置页沙箱：只跑「显式切换启用开关」这一段（渲染端 input 监听）。
function t190RendererSandbox(opts) {
  const src = fs.readFileSync(path.join(__dirname, '../src/renderer/settings.js'), 'utf8');
  const handlers = {};
  const elements = {};
  const calls = [];
  const ctx = vm.createContext({
    $: (sel) => {
      if (!elements[sel]) elements[sel] = { addEventListener: (ev, fn) => { handlers[sel + ':' + ev] = fn; }, innerHTML: '', before() {} };
      return elements[sel];
    },
    cfg: opts.cfg, baseline: opts.baseline,
    clone: (v) => JSON.parse(JSON.stringify(v)),
    renderProviders: () => { opts.renders = (opts.renders || 0) + 1; },
    setSaveState: (state, text) => { opts.saveState = { state, text }; },
    markDirty: () => { opts.dirty = (opts.dirty || 0) + 1; },
    window: { pet: { invoke: async (name, payload) => { calls.push({ name, payload }); return opts.invoke ? opts.invoke(name, payload) : null; } } },
  });
  vm.runInContext(src.slice(src.indexOf('async function toggleProviderEnabled'), src.indexOf("  $('#providers').addEventListener('click'")), ctx);
  return { handlers, calls, cfg: opts.cfg, baseline: opts.baseline, opts };
}

// 渲染端真实的 configDiff：设置页点「保存」时算出的补丁。
function t190Diff(before, after) {
  const src = fs.readFileSync(path.join(__dirname, '../src/renderer/settings.js'), 'utf8');
  const ctx = vm.createContext({ before, after });
  vm.runInContext(src.slice(src.indexOf('function configDiff'), src.indexOf('// ---------- 保存模型')), ctx);
  return vm.runInContext('configDiff(before, after)', ctx);
}

test('T-190 设置页：显式翻转启用开关走 providers:toggle（墓碑由主进程当场写）', async () => {
  const cfg = { providers: [{ id: 'a', type: 'newapi', name: 'A', enabled: true }], providersOff: [] };
  const baseline = JSON.parse(JSON.stringify(cfg));
  const box = t190RendererSandbox({
    cfg, baseline,
    invoke: async (name, payload) => ({ providers: cfg.providers, providersOff: payload.enabled ? [] : ['a'] }),
  });
  const input = box.handlers['#providers:input'];
  assert.ok(input, '设置页有 providers 的 input 监听');
  await input({ target: { closest: () => ({ dataset: { i: '0' } }), dataset: { f: 'enabled' }, checked: false } });
  assert.equal(box.calls.length, 1, '翻转启用开关只发一次 IPC');
  assert.equal(box.calls[0].name, 'providers:toggle', '启用开关走显式 IPC，不靠整份回写猜意图');
  assert.equal(box.calls[0].payload.id, 'a', 'IPC 带源 id');
  assert.equal(box.calls[0].payload.enabled, false, 'IPC 带目标状态');
  assert.equal(cfg.providers[0].enabled, false, '渲染端同步成停用');
  assert.deepEqual(cfg.providersOff, ['a'], '渲染端同步主进程给的墓碑');
  assert.equal(box.opts.dirty || 0, 0, '显式切换当场生效，不进「未保存」脏态');
});

test('T-190 核心回归：设置页有未保存改动 + 主进程自动启用成功 + 用户随后保存 → 源保持启用、不入墓碑', async () => {
  // 主进程：y 刚被自动启用（停用 → 启用），墓碑为空。
  const box = t190HandlerSandbox({
    providers: [
      { id: 'x', type: 'newapi', name: 'X', enabled: true, apiKey: 'old' },
      { id: 'y', type: 'newapi', name: 'Y', enabled: true },
    ],
    providersOff: [],
  });
  // 设置页：还拿着自动启用之前的快照（y 仍是停用），并且有别的未保存改动（改了 x 的 Key）。
  const baseline = {
    providers: [
      { id: 'x', type: 'newapi', name: 'X', enabled: true, apiKey: 'old' },
      { id: 'y', type: 'newapi', name: 'Y', enabled: false },
    ],
    notify: { toast: false },
  };
  const stale = JSON.parse(JSON.stringify(baseline));
  stale.providers[0].apiKey = 'edited';
  const patch = t190Diff(baseline, stale);
  assert.ok(patch.providers, '脏设置页保存时整份回写 providers');
  assert.equal(patch.providers[1].enabled, false, '回写里带着自动启用前的旧状态');
  await box.handlers['config:set']({ sender: box.win.webContents }, patch);
  const after = vm.runInContext('config.data', box.ctx);
  assert.equal(after.providers.find((p) => p.id === 'y').enabled, true, '自动启用成功的源不被脏设置页整份回写关掉');
  assert.deepEqual(Array.from(after.providersOff), [], '整份回写不入墓碑');
  assert.equal(after.providers.find((p) => p.id === 'x').apiKey, 'edited', '用户真正的改动照旧写盘');
});

test('T-190 渲染端整份回写：不产生墓碑，也不覆盖主进程墓碑', async () => {
  const box = t190HandlerSandbox({
    providers: [
      { id: 'a', type: 'newapi', name: 'A', enabled: true },
      { id: 'b', type: 'newapi', name: 'B', enabled: false },
    ],
    providersOff: ['b'],
  });
  await box.handlers['config:set']({ sender: box.win.webContents }, {
    providers: [
      { id: 'a', type: 'newapi', name: 'A', enabled: true },
      { id: 'b', type: 'newapi', name: 'B', enabled: false },
    ],
    providersOff: ['a', 'zzz'],
  });
  const after = vm.runInContext('config.data', box.ctx);
  assert.deepEqual(Array.from(after.providersOff), ['b'], '渲染端整份回写不产生也不覆盖主进程墓碑');
  assert.equal(after.providers.find((p) => p.id === 'a').enabled, true, '未改动的源保持原状');
});

test('T-190 补种尊重墓碑：墓碑里的 moonshot / minimax 配上 Key 也不启用', () => {
  const moon = require('../src/main/providers/moonshot');
  const mini = require('../src/main/providers/minimax');
  const off = new Set(['kimi-api']);
  const p1 = [{ id: 'kimi-api', type: 'moonshot', name: 'Kimi API', enabled: false, apiKey: '' }];
  assert.equal(moon.seedProvider(p1, { baseUrl: 'https://api.moonshot.cn', apiKey: 'sk-x' }, off), true, '缺 Key 的条目补了 Key');
  assert.equal(p1[0].apiKey, 'sk-x', '补 Key 照常');
  assert.equal(p1[0].enabled, false, '墓碑里的 moonshot 源不启用');
  const p2 = [{ id: 'kimi-api', type: 'moonshot', name: 'Kimi API', enabled: false, apiKey: '' }];
  moon.seedProvider(p2, { baseUrl: 'https://api.moonshot.cn', apiKey: 'sk-x' }, []);
  assert.equal(p2[0].enabled, true, '不在墓碑里的 moonshot 源照旧启用');

  const m1 = [{ id: 'minimax-plan', type: 'minimax', name: 'MiniMax M Plan', enabled: false, apiKey: '', auth: 'plan' }];
  assert.equal(mini.seedProvider(m1, [{ auth: 'plan', baseUrl: 'https://www.minimax.cn', apiKey: 'mm-x' }], new Set(['minimax-plan'])), true, '缺 Key 的条目补了 Key');
  assert.equal(m1[0].apiKey, 'mm-x', '补 Key 照常');
  assert.equal(m1[0].enabled, false, '墓碑里的 minimax 源不启用');
  const m2 = [{ id: 'minimax-plan', type: 'minimax', name: 'MiniMax M Plan', enabled: false, apiKey: '', auth: 'plan' }];
  mini.seedProvider(m2, [{ auth: 'plan', baseUrl: 'https://www.minimax.cn', apiKey: 'mm-x' }], []);
  assert.equal(m2[0].enabled, true, '不在墓碑里的 minimax 源照旧启用');
});

test('T-190 启动补种：主进程把墓碑传给补种函数，墓碑里的源补种后仍不启用', () => {
  const moon = require('../src/main/providers/moonshot');
  const mini = require('../src/main/providers/minimax');
  const configData = {
    providers: [
      { id: 'kimi-api', type: 'moonshot', name: 'Kimi API', enabled: false, apiKey: '' },
      { id: 'minimax-plan', type: 'minimax', name: 'MiniMax M Plan', enabled: false, apiKey: '', auth: 'plan' },
    ],
    providersOff: ['kimi-api', 'minimax-plan'],
  };
  let saved = 0;
  const ctx = vm.createContext({
    config: { data: configData, save: () => { saved += 1; return true; } },
    homeDir: () => 'C:/tmp',
    providersOff: () => configData.providersOff,
    require: (id) => {
      if (id === './providers/moonshot') return { ...moon, detectFromZcode: () => ({ baseUrl: 'https://api.moonshot.cn', apiKey: 'sk-x' }) };
      if (id === './providers/minimax') return { ...mini, detectFromZcode: () => [{ auth: 'plan', baseUrl: 'https://www.minimax.cn', apiKey: 'mm-x' }] };
      return require(id);
    },
  });
  try {
    vm.runInContext(t190SeedBlock, ctx);
    assert.equal(configData.providers[0].apiKey, 'sk-x', '补种补上了 Key');
    assert.equal(configData.providers[0].enabled, false, '墓碑里的 moonshot 源补种后仍不启用');
    assert.equal(configData.providers[1].apiKey, 'mm-x', '补种补上了 Key');
    assert.equal(configData.providers[1].enabled, false, '墓碑里的 minimax 源补种后仍不启用');
    assert.equal(saved, 2, '补种有改动才写盘');
  } finally {
    // 补种函数带的是模块级默认墓碑：用完清掉，别影响别的用例。
    moon.setOffIds([]);
    mini.setOffIds([]);
  }
});

test('T-190 providers:auto-restore 与 providers:toggle 只认设置窗口', async () => {
  const box = t190HandlerSandbox({
    providers: [{ id: 'a', type: 'newapi', name: 'A', enabled: false }],
    providersOff: ['a'],
  });
  const grab = async (fn) => { try { await fn(); return null; } catch (e) { return e; } };
  const e1 = await grab(() => box.handlers['providers:auto-restore']({ sender: 'other-window' }, 'a'));
  assert.ok(e1 && /仅设置窗口/.test(String(e1.message)), '非设置窗口不能恢复自动');
  const e2 = await grab(() => box.handlers['providers:toggle']({ sender: 'other-window' }, { id: 'a', enabled: true }));
  assert.ok(e2 && /仅设置窗口/.test(String(e2.message)), '非设置窗口不能切换启用');
  assert.deepEqual(Array.from(box.configData.providersOff), ['a'], '被拒的调用不改墓碑');
});


// —— Antigravity 接入（T-192）：只做工具接入，活动信号来自 sqlite ——
// ~/.gemini/antigravity/conversation_summaries.db 的 last_user_input_time 是真人输入时间（UTC 文本）。

const antigravityConvDb = (dir, name, rows) => {
  const { DatabaseSync } = require('node:sqlite');
  const dbPath = path.join(dir, name);
  const db = new DatabaseSync(dbPath);
  db.exec('create table conversation_summaries (id integer primary key, last_user_input_time text)');
  rows.forEach((v, i) => db.prepare('insert into conversation_summaries (id, last_user_input_time) values (?, ?)').run(i + 1, v));
  db.close();
  return dbPath;
};
const utcText = (ms) => new Date(ms).toISOString().replace('T', ' ').replace('Z', '+00:00');

test('Antigravity activity takes the newest real user input and skips the 0001 sentinel', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-antigravity-'));
  t.after(() => { assert.ok(dir.startsWith(path.join(os.tmpdir(), 'aipet-antigravity-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  const at = Date.now() - 5000;
  const dbPath = antigravityConvDb(dir, 'conv.db', ['0001-01-01 00:00:00+00:00', utcText(at - 60000), utcText(at)]);
  assert.equal(activity.antigravityActivity(dbPath), at);
  // 库文件带只读属性仍能读出值：读写方式打开会失败，说明是按只读打开的。
  const readOnly = antigravityConvDb(dir, 'readonly.db', [utcText(at)]);
  fs.chmodSync(readOnly, 0o444);
  try { assert.equal(activity.antigravityActivity(readOnly), at, '只读属性的库文件仍能读出值'); }
  finally { fs.chmodSync(readOnly, 0o644); }
});

test('Antigravity activity stays 0 for sentinel-only, missing, unparsable and future input', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-antigravity-'));
  t.after(() => { assert.ok(dir.startsWith(path.join(os.tmpdir(), 'aipet-antigravity-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  // 整表都是「还没输入过」的哨兵
  const onlySentinel = antigravityConvDb(dir, 'sentinel.db', ['0001-01-01 00:00:00+00:00']);
  assert.equal(activity.antigravityActivity(onlySentinel), 0);
  // 库不存在
  assert.equal(activity.antigravityActivity(path.join(dir, 'nope.db')), 0);
  // 时间戳解析不了
  const bad = antigravityConvDb(dir, 'bad.db', ['not-a-time']);
  assert.equal(activity.antigravityActivity(bad), 0);
  // 时间在未来
  const future = antigravityConvDb(dir, 'future.db', [utcText(Date.now() + 3600 * 1000)]);
  assert.equal(activity.antigravityActivity(future), 0);
});

test('Antigravity reaches detect only through the sessionDb of an added agent', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-antigravity-'));
  t.after(() => { assert.ok(dir.startsWith(path.join(os.tmpdir(), 'aipet-antigravity-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  const at = Date.now() - 5000;
  const dbPath = antigravityConvDb(dir, 'conv.db', [utcText(at)]);
  const qoder = isolatedQoder(path.join(dir, 'qoder-projects'));
  const r = activity.detect({}, [], [{ id: 'antigravity', sessionDb: dbPath }, qoder]);
  assert.equal(r.details['antigravity'], at);
  const missing = activity.detect({}, [], [{ id: 'antigravity', sessionDb: path.join(dir, 'nope.db') }, qoder]);
  assert.equal('antigravity' in missing.details, false);
  // 工具列表不含 antigravity / 为空时都不回退预置默认路径。
  assert.equal('antigravity' in activity.detect({}, [], [qoder]).details, false, '不含 antigravity 时不回退预置默认路径');
  assert.equal('antigravity' in activity.detect({}, [], []).details, false, '工具列表为空时不回退预置默认路径');
});

test('Antigravity preset is a sessionDb tool without a session directory', () => {
  const preset = require('../src/main/config').AGENT_PRESETS.find((a) => a.id === 'antigravity');
  assert.ok(preset, 'AGENT_PRESETS 应包含 antigravity');
  assert.ok(preset.sessionDb && preset.sessionDb.includes('conversation_summaries.db'), '活动来源是 conversation_summaries.db');
  assert.equal(preset.dir, undefined, 'Antigravity 不填 dir');
  assert.equal(preset.process, 'Antigravity.exe');
});
