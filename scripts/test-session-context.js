'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { routerTakeoverPrompt, takeoverPrompt } = require('../src/main/handoff');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toolperch context '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'repo');
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  const reader = path.join(dir, 'session-reader.js');
  fs.copyFileSync(require.resolve('../src/main/session-reader'), reader);
  const from = path.join(dir, "source ' $(test) log.jsonl");
  fs.writeFileSync(from, [
    { type: 'session_meta', payload: { cwd: root } },
    { type: 'user', message: { role: 'user', content: '继续 Widget 功能' } }
  ].map(row => JSON.stringify(row)).join('\n'));
  const run = (...args) => spawnSync(process.execPath, [reader, '--from', from, ...args], { encoding: 'utf8' });
  const git = (cwd, ...args) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r;
  };
  return { dir, root, from, run, git };
}

test('独立分发的读取器按指定会话和 scoped 当前源码接手', t => {
  const { dir, root, run, git } = fixture(t);
  git(root, 'init', '-q');
  const doc = path.join(root, 'HANDOFF.md');
  fs.writeFileSync(doc, '保留旧文档');
  fs.writeFileSync(path.join(root, '.gitignore'), 'src/private.js\n');
  fs.writeFileSync(path.join(root, 'src', 'feature [draft].js'), 'const Widget = 1;\n');
  fs.writeFileSync(path.join(root, 'src', 'private.js'), 'const Widget = 2;\n');
  const other = path.join(dir, 'other');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'other.js'), 'const Widget = 3;\n');
  fs.symlinkSync(other, path.join(root, 'src', 'linked'), process.platform === 'win32' ? 'junction' : 'dir');

  const read = run();
  assert.equal(read.status, 0, read.stderr);
  assert.match(JSON.stringify(JSON.parse(read.stdout).messages), /继续 Widget 功能/);
  const searched = run('--workspace', root, '--scope', 'src', '--find', 'Widget');
  assert.equal(searched.status, 0, searched.stderr);
  const found = JSON.parse(searched.stdout);
  assert.deepEqual(found.results, [{ path: 'src/feature [draft].js', line: 1, text: 'const Widget = 1;' }]);
  assert.equal('messages' in found, false);
  assert.equal(run('--scope', 'src/linked/other.js').status, 1);
  assert.equal(run('--scope', 'src/../HANDOFF.md').status, 1);
  assert.equal(run('--scope', '.').status, 1);
  assert.equal(fs.readFileSync(doc, 'utf8'), '保留旧文档');
});

test('相同 Git 项目的另一棵工作树也不能成为此次导航的目标', t => {
  const { dir, root, run, git } = fixture(t);
  git(root, 'init', '-q');
  git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
    '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-qm', 'fixture');
  const linked = path.join(dir, 'linked tree');
  git(root, 'worktree', 'add', '--detach', linked);
  fs.mkdirSync(path.join(linked, 'src'), { recursive: true });
  const result = run('--workspace', linked, '--scope', 'src');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /不同工作树/);
});

test('非 Git 目录允许明确文件并报告输出截断', t => {
  const { root, run } = fixture(t);
  const name = 'src/plain.txt';
  fs.writeFileSync(path.join(root, name), 'abc\n'.repeat(9000));
  const result = run('--scope', name, '--find', 'abc');
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.git, false);
  assert.equal(report.limited, true);
  assert.equal(report.results.length, 30);
  assert.equal(run('--scope', 'src').status, 1);
});

function promptArgs(text) {
  assert.doesNotMatch(text, /[\r\n\u2028\u2029]/);
  const split = text.indexOf('：[');
  assert.ok(split > 0 && split < 120, '单行指令前言不超过 120 字');
  return JSON.parse(text.slice(split + 1));
}

test('无技能时以完整 Node 参数传递指定来源和目录', () => {
  const reader = '/opt/Spectretta/session-reader.js';
  const workspace = "/mnt/d/repo with 'quotes' $(test)";
  for (const from of ['/mnt/d/with"quote\\.jsonl', 'cursor:C:\\cache\\db#A_#B\\id',
    'zcode:/some db#A\nB\u2028C\u2029', '\\\\server\\share\\source log.jsonl']) {
    const prompt = takeoverPrompt(null, { from, reader, workspace, tool: 'custom' });
    assert.deepEqual(promptArgs(prompt), [reader, '--from', from, '--overview', '--workspace', workspace]);
    assert.match(prompt, /只读指定来源.*已完成只报告.*未经授权不提交/);
  }
  const unlocated = takeoverPrompt(null, { reader, from: '/a/log', locateWorkspace: true });
  assert.deepEqual(promptArgs(unlocated), [reader, '--from', '/a/log', '--overview']);
  assert.match(unlocated, /据会话自动定位项目/);
});

test('同版本升级后，旧版和新版技能都使用同一条内置接手指令，旧入口不受影响', t => {
  const { dir, from, root, run } = fixture(t);
  const definition = { home: dir, tool: 'codex', from, reader: path.join(dir, 'session-reader.js'), workspace: root };
  const initial = takeoverPrompt(null, definition);
  const skill = path.join(dir, '.codex', 'skills', 'takeover');
  fs.mkdirSync(skill, { recursive: true });
  const file = path.join(skill, 'SKILL.md');
  const stale = '# takeover\n使用外部索引读取代码\n';
  fs.writeFileSync(file, stale);
  const upgrade = takeoverPrompt(null, definition);
  assert.equal(upgrade, initial);
  assert.deepEqual(promptArgs(upgrade), [definition.reader, '--from', from, '--overview', '--workspace', root]);
  assert.doesNotMatch(upgrade, /(?:[$/]takeover|takeover 技能)/i);
  assert.equal(fs.readFileSync(file, 'utf8'), stale);
  fs.writeFileSync(file, fs.readFileSync(path.join(__dirname, '../skills/takeover/SKILL.md'), 'utf8'));
  assert.equal(takeoverPrompt(null, definition), initial);
  assert.equal(run().status, 0, '原生读取器可单独恢复来源会话');

  const oldDoc = path.join(dir, 'HANDOFF-示例.md');
  assert.equal(takeoverPrompt(oldDoc, { home: dir, tool: 'codex' }), '$takeover 示例');
  assert.equal(takeoverPrompt(oldDoc, { home: dir, tool: 'codex', incremental: true }), '$takeover --incremental 示例');
  assert.match(takeoverPrompt(null, { home: dir, tool: 'codex', from }), /^\$takeover --from /);
  assert.equal(routerTakeoverPrompt(oldDoc, definition), '$takeover 示例');
});

test('日常转接入口为旧技能目标和剪贴板生成相同参数，能运行打包路径下的读取器', async t => {
  const { dir, from, root, git } = fixture(t);
  git(root, 'init', '-q');
  const reader = path.join(dir, 'app.asar.unpacked', 'src', 'main', 'session-reader.js');
  fs.mkdirSync(path.dirname(reader), { recursive: true });
  fs.copyFileSync(require.resolve('../src/main/session-reader'), reader);
  const vm = require('node:vm');
  const offlineSkill = path.join(dir, '.claude', 'skills', 'takeover', 'SKILL.md');
  fs.mkdirSync(path.dirname(offlineSkill), { recursive: true });
  fs.writeFileSync(offlineSkill, '# 旧技能：使用外部索引');
  const calls = [];
  const context = vm.createContext({
    path, fs, process: { resourcesPath: dir },
    __dirname: path.join(__dirname, '../src/main'),
    canUseHandoff: () => true, handoffJob: null, handoffSerial: 0,
    MODEL_ID_RE: /^[a-z]+$/, handoffSourceKey: source => source.character,
    pushHandoff() {}, updateTrayMenu() {}, escToCancel() {}, launchTargets: () => [],
    transcriptDirs: () => [], handoffApi: { KINDS: { codex: 'codex' }, sessionPointer: () => ({ project: root, ref: from }) },
    handoffReturn: { find: () => null }, state: { data: {}, saveSoon() {} },
    launcher: { supportsWorkspace: () => true }, app: { isPackaged: true },
    handoff: { takeoverPrompt: (file, meta) => takeoverPrompt(file, { ...meta, home: dir }) },
    clipboard: { writeText: prompt => calls.push(prompt) },
    launchFor: async (_id, _spec, opts) => { calls.push(opts.prompt); return { ok: false }; },
    jobStep: (job, index, status) => { if (index !== null && status) job.steps[index].s = status; },
    finishJob() {}, log() {}
  });
  const main = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  vm.runInContext(main.slice(main.indexOf('async function runHandoff('), main.indexOf('function launchCurrent()')), context);
  await vm.runInContext("runHandoff('claude', { kind: 'url', label: 'Claude' }, { character: 'codex' }, null, { direct: true })", context);
  assert.equal(calls.length, 2);
  assert.equal(calls[0], calls[1]);
  const args = promptArgs(calls[1]);
  assert.deepEqual(args, [reader, '--from', from, '--overview', '--workspace', root]);
  const result = spawnSync(process.execPath, args, { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const { messages, navigation } = JSON.parse(result.stdout);
  assert.match(JSON.stringify(messages), /继续 Widget 功能/);
  assert.ok(Array.isArray(navigation.scopes));
  assert.doesNotMatch(calls[1], /\/takeover|外部索引/);
  assert.equal(fs.readFileSync(offlineSkill, 'utf8'), '# 旧技能：使用外部索引');
});

test('默认首读概览提供真实 HEAD、分支及来自当前会话和暂存区的范围', t => {
  const { dir, from, root, run, git } = fixture(t);
  git(root, 'init', '-q', '-b', 'overview-fixture');
  git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
    '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-qm', 'fixture');
  const outside = path.join(dir, 'secret.txt');
  const selected = path.join(root, 'src', 'selected.js');
  fs.writeFileSync(outside, 'outside worktree');
  fs.writeFileSync(selected, 'current implementation');
  fs.writeFileSync(path.join(root, 'src', 'next.js'), 'staged implementation');
  git(root, 'add', 'src/next.js');
  for (const file_path of [outside, selected]) {
    fs.appendFileSync(from, '\n' + JSON.stringify({
      type: 'response_item', payload: { type: 'function_call', arguments: JSON.stringify({ file_path }) }
    }));
  }
  const result = run('--overview', '--workspace', root);
  assert.equal(result.status, 0, result.stderr);
  const { navigation } = JSON.parse(result.stdout);
  assert.equal(navigation.head, git(root, 'rev-parse', 'HEAD').stdout.trim());
  assert.equal(navigation.branch, 'overview-fixture');
  assert.deepEqual(navigation.scopes, [
    { scope: 'src/selected.js', evidence: ['session'] },
    { scope: 'src/next.js', evidence: ['staged'] }
  ]);
  assert.equal(navigation.limited, false);

  for (let index = 0; index < 13; index++) fs.writeFileSync(path.join(root, 'src', `extra-${index}.js`), '');
  git(root, 'add', 'src');
  const limited = JSON.parse(run('--overview').stdout).navigation;
  assert.equal(limited.scopes.length, 12);
  assert.equal(limited.limited, true);
});

test('无法确定 Git 工作树时首读仍返回会话正文', t => {
  const { run } = fixture(t);
  const result = run('--overview');
  assert.equal(result.status, 0, result.stderr);
  const data = JSON.parse(result.stdout);
  assert.equal(data.navigation, undefined);
  assert.equal(data.messages.length, 1);
});
