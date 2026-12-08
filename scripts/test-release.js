'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { defaultConfig } = require('../src/main/config');
const { filesForRelease, scanRelease } = require('./release-files');
test('fresh installs require explicit provider and paid quip opt-in', () => {
  const config = defaultConfig();
  // Qoder 是本地只读日志源：不需要 Key/令牌、不联网，默认启用不涉及代用户开通付费服务。
  assert.ok(config.providers.every(p => !p.apiKey && !p.accessToken && (!p.enabled || p.type === 'qoder')));
  assert.equal(config.quips.enabled, false);
  assert.equal(config.quips.apiKey, '');
});
test('release allowlist has assets and launcher but excludes history and private state', () => {
  const root = path.resolve(__dirname, '..');
  const files = filesForRelease(root);
  assert.ok(files.includes('assets/characters/zcode.png'));
  assert.ok(files.includes('scripts/start.ps1'));
  assert.ok(files.includes('src/main/smoke-test.js'));
  for (const script of require('../package.json').scripts.test.split(/\s+/).filter(arg => arg.startsWith('scripts/'))) {
    assert.ok(files.includes(script), 'source package must contain the npm test entry ' + script);
  }
  // 交接用的两个技能要跟着源码包一起发，否则新机器上「用 takeover 技能接手」会落空
  assert.ok(files.includes('skills/handoff/SKILL.md'));
  assert.ok(files.includes('skills/takeover/SKILL.md'));
  assert.equal(scanRelease(root, files).credentialsFound, false);
});
test('installer keeps no feature questionnaire; the app owns setup and skill deployment', () => {
  const root = path.resolve(__dirname, '..');
  const nsh = fs.readFileSync(path.join(root, 'build/installer.nsh'), 'utf8');
  assert.doesNotMatch(nsh, /nsDialogs|customPageAfterChangeDir/i);
  assert.doesNotMatch(nsh, /skills/i);
  assert.match(nsh, /\/NOHANDOFF/);
  assert.doesNotMatch(nsh, /\/KEY=|install-key\.txt/i);
  assert.equal(fs.existsSync(path.join(root, 'build/quota-installer.nsh')), false);
  assert.equal(fs.existsSync(path.join(root, 'build/keytest.ps1')), false);
  const files = filesForRelease(root);
  assert.equal(files.some((f) => /quota-installer|keytest/.test(f)), false);
});
test('release scan blocks real-looking tokens and local paths without echoing their values', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-pet-release-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const token = 'sk-' + 'a'.repeat(40);
  for (const value of [token, 'C:' + '\\Users\\' + 'fixture-user\\auth.json']) {
    fs.writeFileSync(path.join(dir, 'example.txt'), value);
    assert.throws(() => scanRelease(dir, ['example.txt']), e => !e.message.includes(value));
  }
});


test('base build preserves the Windows identity and excludes component files', () => {
  const pkg = require('../package.json');
  const { installerConfig, installationName, KOFFI_NATIVE } = require('./build-components');
  const model = { 'src/main/quips.js': 'hash' };
  const handoff = { 'src/main/handoff.js': 'hash', 'src/renderer/tokens.css': 'hash', 'skills/handoff/SKILL.md': 'hash' };
  const catalog = { components: { 'model-api': { files: model }, handoff: { files: handoff } } };
  const config = installerConfig(pkg, catalog, 'catalog.json');

  assert.equal(config.appId, 'com.akane503.aipet');
  assert.equal(config.executableName, 'Spectretta');
  assert.equal(config.nsis.guid, '4e8f21a6-32eb-5d8a-a88a-d78b212439d6');
  assert.equal(config.nsis.deleteAppDataOnUninstall, false);
  assert.equal(installationName(pkg), 'Spectretta-Base-' + pkg.version + '.exe');
  assert.deepEqual(config.extraResources, [
    { from: 'catalog.json', to: 'component-catalog.json' },
    { from: KOFFI_NATIVE.from, to: KOFFI_NATIVE.to },
  ]);
  // 少了 koffi 原生模块，winsnap 会整体失效：Cursor 等前台窗口识别不到，一键交接也取不到来源。
  assert.ok(fs.existsSync(path.join(__dirname, '..', KOFFI_NATIVE.from, 'koffi.node')), 'koffi platform package must be installed');
  assert.ok(config.files.includes('!src/main/quips.js'));
  assert.ok(config.files.includes('!src/main/handoff.js'));
  assert.ok(config.files.includes('!skills/handoff/SKILL.md'));
  assert.ok(!config.files.includes('!src/renderer/tokens.css'));
});

test('base main process never requires a file excluded from the base package', () => {
  const { COMPONENT_FILES } = require('../src/main/components');
  const excluded = new Set(Object.values(COMPONENT_FILES).flat());
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  const leaked = [];
  for (const match of source.matchAll(/require\(['"](\.\.?\/[^'"]+)['"]\)/g)) {
    let required = path.posix.normalize(path.posix.join('src/main', match[1]));
    if (!required.endsWith('.js')) required += '.js';
    if (excluded.has(required)) leaked.push(required);
  }
  // 交接组件按需安装，基础包主进程不能静态 require 它的文件。
  assert.deepEqual(leaked, [], 'main.js must load component files from componentRoots: ' + leaked.join(', '));
});

test('base can read a takeover prompt emitted by a separately installed Relay', t => {
  const { COMPONENT_FILES } = require('../src/main/components');
  const { componentCatalog, extensionOnlyFiles } = require('./build-components');
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spectretta-base-relay-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const excluded = new Set(extensionOnlyFiles(componentCatalog(root, require('../package.json').version, COMPONENT_FILES)));
  const base = path.join(dir, 'base');
  fs.cpSync(path.join(root, 'src'), path.join(base, 'src'), {
    recursive: true, filter: src => !excluded.has(path.relative(root, src).split(path.sep).join('/'))
  });
  const relay = path.join(dir, 'relay');
  for (const file of COMPONENT_FILES.handoff) {
    const target = path.join(relay, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(root, file), target);
  }
  assert.ok(!fs.existsSync(path.join(base, 'src/main/handoff.js')));
  const { sessionName } = require(path.join(base, 'src/main/handoff-api.js'));
  const { takeoverPrompt } = require(path.join(relay, 'src/main/handoff.js'));
  const prompt = takeoverPrompt(null, { from: 'fixture.jsonl', reader: 'session-reader.js' });
  assert.equal(sessionName(prompt), '');
  assert.equal(sessionName('修复设置页'), '修复设置页');
});

test('handoff component ships every local module its files require', () => {
  const { COMPONENT_FILES } = require('../src/main/components');
  const shipped = new Set(COMPONENT_FILES.handoff);
  for (const name of COMPONENT_FILES.handoff.filter((file) => file.startsWith('src/main/') && file.endsWith('.js'))) {
    const source = fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
    for (const match of source.matchAll(/require\(['"]\.\/([^'"]+)['"]\)/g)) {
      const required = 'src/main/' + match[1] + '.js';
      assert.ok(shipped.has(required), name + ' requires ' + required + ', but the handoff component does not ship it');
    }
  }
});

test('base verification rejects a package that dropped the koffi native module', t => {
  const { KOFFI_NATIVE, verifyKoffiNative } = require('./build-components');
  const resources = fs.mkdtempSync(path.join(os.tmpdir(), 'toolperch-native-'));
  t.after(() => fs.rmSync(resources, { recursive: true, force: true }));
  assert.throws(() => verifyKoffiNative(resources), /koffi native module/);
  const native = path.join(resources, KOFFI_NATIVE.to, 'koffi.node');
  fs.mkdirSync(path.dirname(native), { recursive: true });
  fs.writeFileSync(native, Buffer.alloc(110 * 1024));
  assert.doesNotThrow(() => verifyKoffiNative(resources));
});

test('edition promotion keeps the prior batch on failure and replaces it on success', t => {
  const { promoteEditions } = require('./build-components');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'toolperch-editions-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const editions = path.join(root, 'editions');
  const staged = path.join(root, 'staged');
  const previous = path.join(root, 'previous');
  fs.mkdirSync(editions);
  fs.writeFileSync(path.join(editions, 'old.exe'), 'old release');

  assert.throws(() => promoteEditions(staged, editions, previous), { code: 'ENOENT' });
  assert.deepEqual(fs.readdirSync(editions), ['old.exe']);
  assert.equal(fs.existsSync(previous), false);

  fs.mkdirSync(staged);
  fs.writeFileSync(path.join(staged, 'new.exe'), 'new release');
  promoteEditions(staged, editions, previous);
  assert.deepEqual(fs.readdirSync(editions), ['new.exe']);
  assert.deepEqual(fs.readdirSync(previous), ['old.exe']);
});

test('catalog hashes the exact approved bytes and rejects traversing paths', t => {
  const { componentCatalog, sha256 } = require('./build-components');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'toolperch-catalog-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const files = { 'model-api': ['src/model.js'], handoff: ['src/handoff.js'] };
  fs.mkdirSync(path.join(root, 'src'));
  for (const file of Object.values(files).flat()) {
    fs.writeFileSync(path.join(root, file), file);
  }

  const catalog = componentCatalog(root, '1.4.0', files);
  assert.equal(catalog.appVersion, '1.4.0');
  assert.equal(catalog.components.handoff.files['src/handoff.js'], sha256(path.join(root, 'src/handoff.js')));
  assert.throws(() => componentCatalog(root, '1.4.0', { ...files, handoff: ['src/../outside.js'] }), /file/);
  assert.throws(() => componentCatalog(root, '1.4.0', { ...files, handoff: ['src/handoff.js', 'src/handoff.js'] }), /duplicate/);
});

test('Windows components install independently, reject wrong payloads, and retain profile data', { skip: process.platform !== 'win32' }, t => {
  const { spawnSync } = require('node:child_process');
  const { sha256 } = require('./build-components');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'toolperch-fixture-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = path.join(root, 'Installed Base');
  const resources = path.join(app, 'resources');
  const roaming = path.join(root, 'roaming');
  const profile = path.join(roaming, 'AI 桌宠');
  const components = path.join(profile, 'components');
  const catalog = { schema: 1, appVersion: '1.4.0', components: {} };
  fs.mkdirSync(resources, { recursive: true });
  fs.writeFileSync(path.join(resources, 'app.asar'), 'base fixture');
  fs.mkdirSync(profile, { recursive: true });
  const profileData = path.join(profile, 'config.json');
  fs.writeFileSync(profileData, '{"fixture":true}');

  function stage(id, filename) {
    const bundle = path.join(root, id);
    const name = 'src/main/' + filename;
    const payloadFile = path.join(bundle, 'payload', name);
    fs.mkdirSync(path.dirname(payloadFile), { recursive: true });
    fs.writeFileSync(payloadFile, 'approved ' + id);
    fs.copyFileSync(path.join(__dirname, '../build/component-setup.ps1'), path.join(bundle, 'component-setup.ps1'));
    const manifest = path.join(bundle, 'component.json');
    const writeVersion = appVersion => fs.writeFileSync(manifest, JSON.stringify({ schema: 1, id, appVersion }));
    writeVersion('1.4.0');
    catalog.components[id] = { files: { [name]: sha256(payloadFile) } };
    const installed = path.join(components, id, name);
    const run = mode => spawnSync('powershell.exe', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', path.join(bundle, 'component-setup.ps1'), '-Mode', mode, '-InstallRoot', app
    ], { encoding: 'utf8', windowsHide: true, env: { ...process.env, APPDATA: roaming }, timeout: 30000 });
    return { payloadFile, installed, writeVersion, run };
  }

  const model = stage('model-api', 'model.js');
  const handoff = stage('handoff', 'handoff.js');
  fs.writeFileSync(path.join(resources, 'component-catalog.json'), JSON.stringify(catalog));

  function execute(component, mode, expected = 0) {
    const result = component.run(mode);
    assert.ifError(result.error);
    assert.equal(result.status, expected, result.stderr || result.stdout);
  }

  execute(model, 'Install');
  assert.ok(fs.existsSync(model.installed));
  assert.ok(!fs.existsSync(handoff.installed));
  execute(handoff, 'Install');
  assert.ok(fs.existsSync(handoff.installed));
  handoff.writeVersion('1.3.8');
  execute(handoff, 'Install', 1);
  handoff.writeVersion('1.4.0');
  fs.writeFileSync(handoff.payloadFile, 'changed');
  execute(handoff, 'Install', 1);
  assert.equal(fs.readFileSync(handoff.installed, 'utf8'), 'approved handoff');
  fs.writeFileSync(handoff.payloadFile, 'approved handoff');
  const extra = path.join(path.dirname(handoff.payloadFile), 'unexpected.js');
  fs.writeFileSync(extra, 'unexpected');
  execute(handoff, 'Install', 1);
  fs.unlinkSync(extra);
  const link = path.join(path.dirname(handoff.payloadFile), 'unexpected');
  fs.symlinkSync(resources, link, 'junction');
  try {
    execute(handoff, 'Install', 1);
  } finally {
    fs.rmdirSync(link);
  }
  execute(handoff, 'Install');
  execute(model, 'Uninstall');
  assert.ok(!fs.existsSync(model.installed));
  assert.ok(fs.existsSync(handoff.installed));
  execute(handoff, 'Uninstall');
  assert.ok(!fs.existsSync(handoff.installed));
  assert.equal(fs.readFileSync(profileData, 'utf8'), '{"fixture":true}');
});

test('junction builds stage locked production packages including nested versions', t => {
  const { stageLinkedApp } = require('./build-components');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'toolperch-build-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const physical = path.join(root, 'shared');
  const workspace = path.join(root, 'stage');
  for (const name of ['src', 'assets', 'shared', 'stage']) fs.mkdirSync(path.join(root, name));
  fs.symlinkSync(physical, path.join(root, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  const packages = { '': {} };
  for (const [name, version, dev] of [['lib', '1.0.0', false], ['lib/node_modules/sub', '2.0.0', false],
    ['lib/node_modules/dev-only', '1.0.0', true]]) {
    const dir = path.join(physical, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version }));
    packages['node_modules/' + name] = { version, dev };
  }
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies: { lib: '1.0.0' } }));
  fs.writeFileSync(path.join(root, 'package-lock.json'), JSON.stringify({ packages }));
  const config = { directories: { output: 'dist' } };
  stageLinkedApp(root, workspace, config);
  const staged = path.join(config.directories.app, 'node_modules/lib/node_modules');
  assert.equal(JSON.parse(fs.readFileSync(path.join(staged, 'sub/package.json'))).version, '2.0.0');
  assert.equal(fs.existsSync(path.join(staged, 'dev-only')), false);
  assert.equal(config.directories.output, 'dist');
});
test('Windows upgrade migrates only owned shortcuts and preserves the startup choice', { skip: process.platform !== 'win32' }, t => {
  const { execFileSync } = require('node:child_process');
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'spectretta-links-'));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
  const helper = path.resolve(__dirname, 'install-shortcuts.ps1');
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$root = $env:SPECTRETTA_LINK_FIXTURE",
    "$app = Join-Path $root 'Installed app'",
    "$other = Join-Path $root 'Other app'",
    "$desktop = Join-Path $root 'Desktop'",
    "$programs = Join-Path $root 'Programs'",
    "$startup = Join-Path $root 'Startup'",
    "foreach ($dir in @($app, $other, $desktop, $programs, $startup)) { [void][IO.Directory]::CreateDirectory($dir) }",
    "$old = Join-Path $app 'AI桌宠.exe'",
    "$new = Join-Path $app 'Spectretta.exe'",
    "$foreign = Join-Path $other 'AI桌宠.exe'",
    "foreach ($exe in @($old, $new, $foreign)) { [IO.File]::WriteAllText($exe, 'fixture') }",
    "$ws = New-Object -ComObject WScript.Shell",
    "function Make-Link($dir,$name,$target,$argsText='') { $lnk=$ws.CreateShortcut((Join-Path $dir ($name+'.lnk'))); $lnk.TargetPath=$target; $lnk.Arguments=$argsText; $lnk.Save() }",
    "$params = @{ InstallRoot=$app; Desktop=$desktop; Programs=$programs; Startup=$startup }",
    "Make-Link $desktop 'ToolPerch' $old",
    "Make-Link $desktop 'AI 桌宠' $foreign",
    "Make-Link $desktop 'Spectretta' $new",
    "Make-Link $programs 'ToolPerch' $old",
    "Make-Link $programs 'AI 桌宠' $old",
    "Make-Link $programs 'Spectretta' $new",
    "Make-Link $startup 'AI 桌宠' $old '--startup'",
    "& $env:SPECTRETTA_LINK_HELPER -Mode Migrate @params",
    "& $env:SPECTRETTA_LINK_HELPER -Mode Migrate @params",
    "foreach ($dir in @($desktop,$programs,$startup)) { $p=Join-Path $dir 'Spectretta.lnk'; if(!(Test-Path $p) -or $ws.CreateShortcut($p).TargetPath -ine $new){throw 'Missing new shortcut'} }",
    "if ($ws.CreateShortcut((Join-Path $startup 'Spectretta.lnk')).Arguments -ne '--startup') { throw 'Lost startup arguments' }",
    "if ((Get-ChildItem $programs).Count -ne 1 -or (Get-ChildItem $startup).Count -ne 1) { throw 'Duplicate legacy links' }",
    "if ($ws.CreateShortcut((Join-Path $desktop 'AI 桌宠.lnk')).TargetPath -ine $foreign) { throw 'Foreign shortcut was modified' }",
    "& $env:SPECTRETTA_LINK_HELPER -Mode Uninstall @params",
    "& $env:SPECTRETTA_LINK_HELPER -Mode Migrate @params",
    "if ((Get-ChildItem $startup | Measure-Object).Count) { throw 'Startup should remain off' }",
  ].join('\n');
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand',
    Buffer.from(script, 'utf16le').toString('base64')], {
    windowsHide: true, timeout: 15000, stdio: 'pipe',
    env: { ...process.env, SPECTRETTA_LINK_FIXTURE: fixture, SPECTRETTA_LINK_HELPER: helper },
  });
});

test('transfer component contains the shared scripts and styles referenced by its HTML', () => {
  const { COMPONENT_FILES } = require('../src/main/components');
  const html = fs.readFileSync(path.join(__dirname, '../src/renderer/transfer.html'), 'utf8');
  for (const [, relative] of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    const asset = path.posix.normalize(path.posix.join('src/renderer', relative));
    assert.ok(COMPONENT_FILES.handoff.includes(asset), asset);
  }
});


test('installer stops only legacy processes under its installation directory', { skip: process.platform !== 'win32' }, async t => {
  const { spawn, execFileSync } = require('node:child_process');
  const { once } = require('node:events');
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'spectretta-process-'));
  const children = [];
  t.after(async () => {
    await Promise.all(children.map(async child => {
      if (child.exitCode !== null || child.signalCode) return;
      const finished = once(child, 'exit');
      child.kill();
      await finished;
    }));
    fs.rmSync(fixture, { recursive: true, force: true });
  });
  for (const name of ['upgrade', 'unrelated']) {
    const dir = path.join(fixture, name);
    fs.mkdirSync(dir);
    const file = path.join(dir, 'AI桌宠.exe');
    fs.copyFileSync(path.join(process.env.SystemRoot, 'System32', 'ping.exe'), file);
    const child = spawn(file, ['-t', '127.0.0.1'], { windowsHide: true, stdio: 'ignore' });
    children.push(child);
    await once(child, 'spawn');
  }
  const stopped = once(children[0], 'exit');
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
    path.resolve(__dirname, 'install-shortcuts.ps1'), '-Mode', 'Stop', '-InstallRoot', path.join(fixture, 'upgrade')],
  { windowsHide: true, timeout: 15000, stdio: 'pipe' });
  // Resolves only when the matching process has actually exited.
  assert.throws(() => process.kill(children[0].pid, 0), { code: 'ESRCH' });
  await stopped;
  assert.doesNotThrow(() => process.kill(children[1].pid, 0));
});
