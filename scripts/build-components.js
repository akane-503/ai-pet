'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const COMPONENT_IDS = ['model-api', 'handoff'];
const SHARED_FILES = new Set(['src/renderer/tokens.css', 'src/renderer/tooltip.css', 'src/renderer/tooltip.js']);
// koffi 3.x 的原生模块在可选的平台包里，主包不带它；asar 里的 koffi 找不到 .node 会让
// winsnap 整体退化为不可用：前台窗口识别不了（Cursor 等所有工具），一键交接也取不到来源。
// 发布时把平台原生模块放进 resources/koffi/<triplet>，koffi 自己会从 resourcesPath 找到它。
const KOFFI_NATIVE = Object.freeze({ from: path.join('node_modules', '@koromix', 'koffi-win32-x64', 'win32_x64'), to: path.join('koffi', 'win32_x64') });
// Schlenk 运行于项目工作目录，包内始终保留旧调用方使用的 bin/team.mjs。
const PM_CLI_DIRS = Object.freeze(['bin', 'skill', 'src', 'adapters', 'templates', 'scripts', 'services', 'docs']);
const PM_CLI_REQUIRED = Object.freeze(['src/board.mjs', 'bin/team.mjs', 'bin/schlenk.mjs', 'skill/scripts/team.mjs', 'skill/pm-rules.json']);

function pmSourceDir(root) {
  if (process.env.TEAM_PM_SRC) return path.resolve(process.env.TEAM_PM_SRC);
  // 同级 schlenk → Active/schlenk（flasks 工作树）→ 本机全局 npm 包。
  const candidates = [
    path.resolve(root, '..', 'schlenk'),
    path.resolve(root, '..', '..', '..', 'Active', 'schlenk'),
    path.resolve(root, '..', '..', 'Active', 'schlenk'),
  ];
  if (process.env.APPDATA) candidates.push(path.join(process.env.APPDATA, 'npm', 'node_modules', 'schlenk'));
  return candidates.find(dir => fs.existsSync(path.join(dir, 'bin', 'schlenk.mjs'))) || candidates[0];
}

function sha256(file) {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const descriptor = fs.openSync(file, 'r');
  try {
    let count;
    while ((count = fs.readSync(descriptor, buffer)) !== 0) {
      hash.update(buffer.subarray(0, count));
    }
    return hash.digest('hex');
  } finally {
    fs.closeSync(descriptor);
  }
}

function componentCatalog(root, appVersion, componentFiles) {
  if (!/^\d+\.\d+\.\d+$/.test(appVersion)) throw new Error('Invalid release version');
  const components = {};
  for (const id of COMPONENT_IDS) {
    const names = componentFiles[id];
    if (!Array.isArray(names) || !names.length) throw new Error('Missing files for component ' + id);
    const files = {};
    for (const name of [...names].sort()) {
      if (!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*(\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)+$/.test(name) ||
        /\.(?:\/|$)/.test(name) || Object.hasOwn(files, name)) {
        throw new Error('Invalid or duplicate component file: ' + name);
      }
      const source = path.join(root, name);
      if (!fs.lstatSync(source).isFile() || fs.realpathSync(source) !== path.join(fs.realpathSync(root), name)) {
        throw new Error('Component payload must be a regular in-tree file: ' + name);
      }
      files[name] = sha256(source);
    }
    components[id] = { files };
  }
  return { schema: 1, appVersion, components };
}

function extensionOnlyFiles(catalog) {
  return [...new Set(COMPONENT_IDS.flatMap(id => Object.keys(catalog.components[id].files)))]
    .filter(name => !SHARED_FILES.has(name)).sort();
}

function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

function installationName(pkg) {
  return pkg.build.nsis.artifactName.replace('${version}', pkg.version).replace('${ext}', 'exe');
}

function installerConfig(pkg, catalog, catalogFile, workspace) {
  // 内置扩展的 payload 不进 asar，仍走 resources：基础包安装后 resources/component-payloads/<id>
  // 就是「装完即配好」的部署来源。workspace 未传入（纯配置单测）时不追加，保持既有断言口径。
  const extraResources = [{ from: catalogFile, to: 'component-catalog.json' }, { ...KOFFI_NATIVE }];
  if (workspace) {
    for (const id of COMPONENT_IDS) {
      extraResources.push({ from: path.join(workspace, id, 'payload'), to: path.join('component-payloads', id) });
    }
    extraResources.push({ from: path.join(workspace, 'pm-cli'), to: 'pm-cli' });
  }
  return {
    ...pkg.build,
    files: [...pkg.build.files, ...extensionOnlyFiles(catalog).map(name => '!' + name)],
    extraResources
  };
}

function verifyKoffiNative(resources) {
  const native = path.join(resources, KOFFI_NATIVE.to, 'koffi.node');
  let size = 0;
  try { size = fs.statSync(native).size; } catch (_) { /* 缺文件时给出下面的明确错误 */ }
  if (size < 100 * 1024) throw new Error('koffi native module did not enter the base package: ' + native);
}

function yamlVersion(text) {
  const match = /^version:\s*['"]?([^'"\s]+)['"]?\s*$/m.exec(String(text));
  return match ? match[1] : '';
}

function verifyPackagedUpdater(resources) {
  const temporary = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'toolperch-updater-'));
  try {
    const isolated = path.join(temporary, 'resources');
    fs.mkdirSync(isolated);
    for (const name of ['app.asar', 'app.asar.unpacked', 'node_modules']) {
      const source = path.join(resources, name);
      if (name === 'app.asar' || fs.existsSync(source)) {
        fs.cpSync(source, path.join(isolated, name), { recursive: true });
      }
    }
    const entry = path.join(temporary, 'probe.js');
    fs.copyFileSync(path.join(__dirname, 'build-editions.js'), entry);
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_PATH;
    delete env.NODE_OPTIONS;
    try {
      execFileSync(require('electron'), ['--no-proxy-server', '--user-data-dir=' + path.join(temporary, 'profile'), entry],
        { cwd: temporary, env, timeout: 45000, windowsHide: true, stdio: 'pipe' });
    } catch (error) {
      const diagnostic = path.join(temporary, 'probe-error');
      if (fs.existsSync(diagnostic)) throw new Error(fs.readFileSync(diagnostic, 'utf8'));
      throw error;
    }
    const version = fs.readFileSync(path.join(temporary, 'probe-ok'), 'utf8');
    console.log('Packaged electron-updater passed loopback check for ' + version);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

// npm list reports incomplete dependency paths when node_modules is a junction.
// Give electron-builder a physical production tree with the lockfile's layout.
// Flask worktrees often keep node_modules as a real directory of per-package junctions;
// those also break electron-builder resolution, so stage whenever any top-level link exists.
function nodeModulesNeedsStaging(modules) {
  try {
    if (fs.lstatSync(modules).isSymbolicLink()) return true;
  } catch (_) {
    return false;
  }
  try {
    return fs.readdirSync(modules).some((name) => {
      try { return fs.lstatSync(path.join(modules, name)).isSymbolicLink(); }
      catch (_) { return false; }
    });
  } catch (_) {
    return false;
  }
}

function stageLinkedApp(root, workspace, config) {
  const modules = path.join(root, 'node_modules');
  if (!nodeModulesNeedsStaging(modules)) return;
  const app = path.join(workspace, 'app');
  fs.mkdirSync(app);
  for (const folder of ['src', 'assets']) {
    fs.cpSync(path.join(root, folder), path.join(app, folder), { recursive: true });
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  delete manifest.devDependencies;
  delete manifest.build;
  writeJson(path.join(app, 'package.json'), manifest);
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  for (const [name, metadata] of Object.entries(lock.packages)) {
    if (!name || metadata.dev) continue;
    const source = path.join(root, name);
    if (metadata.optional && !fs.existsSync(source)) continue;
    // Windows junctions must be dereferenced; otherwise cpSync recreates the reparse
    // point and nested lockfile entries resolve src===dest under the shared target.
    const realSource = fs.realpathSync(source);
    const installed = JSON.parse(fs.readFileSync(path.join(realSource, 'package.json'), 'utf8'));
    if (installed.version !== metadata.version) throw new Error('Installed version differs from lockfile for ' + name);
    const dest = path.join(app, name);
    fs.cpSync(realSource, dest, { recursive: true,
      filter: file => file === realSource || path.basename(file) !== 'node_modules' });
  }
  config.directories = { ...config.directories, app };
}


function verifyBase(output, catalog, { directoryOnly = false } = {}) {
  const resources = path.join(output, 'win-unpacked', 'resources');
  const catalogPath = path.join(resources, 'component-catalog.json');
  if (JSON.stringify(JSON.parse(fs.readFileSync(catalogPath, 'utf8'))) !== JSON.stringify(catalog)) {
    throw new Error('Packaged component catalog does not match the release');
  }
  verifyKoffiNative(resources);
  verifyPackagedUpdater(resources);
  // 在线更新元数据：latest.yml 是 electron-builder 输出在安装包同级（output）的产物，
  // 不属于 resources；app-update.yml 由 publish 配置生成并打进 resources，供 electron-updater 使用。
  // --dir 构建不产出 latest.yml，跳过这项；打包构建缺文件或版本不符则直接失败。
  if (!directoryOnly) {
    const latestPath = path.join(output, 'latest.yml');
    let latest = '';
    try { latest = fs.readFileSync(latestPath, 'utf8'); } catch (_) { /* 下面统一报错 */ }
    if (!latest) throw new Error('Update metadata is missing: ' + latestPath);
    if (yamlVersion(latest) !== catalog.appVersion) throw new Error('Update metadata version does not match the release: ' + latestPath);
  }
  if (fs.existsSync(path.join(resources, 'latest.yml'))) throw new Error('Update metadata must not be packaged into resources');
  let appUpdate = '';
  try { appUpdate = fs.readFileSync(path.join(resources, 'app-update.yml'), 'utf8'); } catch (_) { /* 下面统一报错 */ }
  if (!appUpdate) throw new Error('Packaged app-update.yml is missing');
  for (const expected of ['provider: github', 'owner: akane-503', 'repo: ai-pet']) {
    if (!appUpdate.includes(expected)) throw new Error('Packaged app-update.yml is missing ' + expected);
  }
  for (const id of COMPONENT_IDS) {
    const payloadDir = path.join(resources, 'component-payloads', id);
    for (const name of Object.keys(catalog.components[id].files)) {
      const file = path.join(payloadDir, name);
      if (!fs.existsSync(file) || sha256(file) !== catalog.components[id].files[name]) {
        throw new Error('Bundled component payload is missing or corrupt: ' + id + '/' + name);
      }
    }
  }
  // 内置 PM 命令行：payload 必须在 resources/pm-cli，且版本与本次构建一致。
  const pmCli = path.join(resources, 'pm-cli');
  for (const name of PM_CLI_REQUIRED) {
    if (!fs.existsSync(path.join(pmCli, name))) {
      throw new Error('Bundled PM CLI payload is missing: ' + path.join(pmCli, name));
    }
  }
  let pmCliMeta = null;
  try { pmCliMeta = JSON.parse(fs.readFileSync(path.join(pmCli, 'pm-cli.json'), 'utf8')); } catch (_) { /* 下面统一报错 */ }
  if (!pmCliMeta || pmCliMeta.appVersion !== catalog.appVersion) {
    throw new Error('Bundled PM CLI version does not match the release');
  }
  // Exercise the executable from the installed payload with no source checkout or live board as cwd.
  const project = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'spectretta-schlenk-'));
  try {
    const cli = path.join(pmCli, 'bin', 'schlenk.mjs');
    const env = { ...process.env, USERPROFILE: project, APPDATA: project, LOCALAPPDATA: project };
    delete env.NODE_PATH;
    delete env.NODE_OPTIONS;
    const opts = { cwd: project, env, encoding: 'utf8', timeout: 20000, windowsHide: true, stdio: 'pipe' };
    execFileSync(process.execPath, [cli, 'init'], opts);
    const board = JSON.parse(execFileSync(process.execPath, [cli, 'status', '--json'], opts));
    if (!Array.isArray(board.workers) || !Array.isArray(board.hosts)) throw new Error('Invalid bundled Schlenk board');
    console.log('Bundled Schlenk ' + pmCliMeta.version + ' returned a project board');
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
  }
  const { listPackage } = require('@electron/asar');
  const appArchive = path.join(resources, 'app.asar');
  const asarFiles = new Set(listPackage(appArchive).map(name => name.replace(/\\/g, '/').replace(/^\//, '')));
  for (const name of extensionOnlyFiles(catalog)) {
    if (asarFiles.has(name) || fs.existsSync(path.join(resources, name))) {
      throw new Error('Extension file entered the base package: ' + name);
    }
  }
  if (fs.existsSync(path.join(resources, 'skills')) ||
      [...asarFiles].some(name => /^(?:\.team|skills)(?:\/|$)/.test(name))) {
    throw new Error('Private state or skills entered the base package');
  }
}

function archiveDirectory(stage, output) {
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    'Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory($env:TOOLPERCH_COMPONENT_STAGE, $env:TOOLPERCH_COMPONENT_ARCHIVE, [System.IO.Compression.CompressionLevel]::Optimal, $false)'], {
    windowsHide: true,
    stdio: 'inherit',
    env: { ...process.env, TOOLPERCH_COMPONENT_STAGE: stage, TOOLPERCH_COMPONENT_ARCHIVE: output }
  });
}

function commandFor(mode) {
  return [
    '@echo off',
    'powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0component-setup.ps1" -Mode ' + mode,
    'set "TOOLPERCH_EXIT=%errorlevel%"',
    'pause',
    'exit /b %TOOLPERCH_EXIT%',
    ''
  ].join('\r\n');
}

// 把单个组件的 payload 落到 workspace/<id>/payload：这是基础包 extraResources 的打包来源，
// 也是扩展 ZIP 的内容来源。写完后逐文件核对哈希，构建期文件变动立即失败。
function writeComponentPayload(root, workspace, catalog, id) {
  const stage = path.join(workspace, id);
  const payload = path.join(stage, 'payload');
  fs.mkdirSync(payload, { recursive: true });
  for (const name of Object.keys(catalog.components[id].files)) {
    const target = path.join(payload, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(root, name), target);
    if (sha256(target) !== catalog.components[id].files[name]) throw new Error('Extension file changed during build: ' + name);
  }
  return payload;
}

// 把 Schlenk 的 CLI payload 落到 workspace/pm-cli：这是基础包 extraResources 的打包来源。
// 源缺关键文件就构建失败（不静默跳过），否则打出的包 PM 不可用。
function writePmCliPayload(root, workspace, appVersion) {
  const source = pmSourceDir(root);
  for (const name of PM_CLI_REQUIRED) {
    const file = path.join(source, name);
    let ok = false;
    try { ok = fs.lstatSync(file).isFile(); } catch (_) { ok = false; }
    if (!ok) throw new Error('Schlenk CLI source missing ' + name + ' (set TEAM_PM_SRC to its checkout): ' + file);
  }
  const pkgFile = path.join(source, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
  // T-249：打包接受已落地的 Schlenk 0.4/0.5（0.5 含 Codex GPT 工单元数据）。
  if (pkg.name !== 'schlenk' || !/^0\.[45]\.\d+(?:[-+].*)?$/.test(pkg.version)) {
    throw new Error('Expected Schlenk 0.4.x or 0.5.x in ' + source);
  }
  const version = pkg.version;
  const target = path.join(workspace, 'pm-cli');
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(target, { recursive: true });
  for (const name of PM_CLI_DIRS) {
    if (fs.existsSync(path.join(source, name))) fs.cpSync(path.join(source, name), path.join(target, name), { recursive: true });
  }
  fs.copyFileSync(pkgFile, path.join(target, 'package.json'));
  sanitizeBundledPmCli(target);
  writeJson(path.join(target, 'pm-cli.json'), { schema: 1, appVersion, source: 'schlenk', version });
  return version;
}

// T-249：发行包内的 Schlenk payload 不得夹带本机绝对路径或说明文档中的机器路径。
function sanitizeBundledPmCli(target) {
  const localPath = /[A-Z]:[\\/](?:Users|01_Projects)[\\/][^\s"'<>`]*/gi;
  for (const drop of ['docs', 'scripts']) {
    fs.rmSync(path.join(target, drop), { recursive: true, force: true });
  }
  function hasLocalPath(text) {
    localPath.lastIndex = 0;
    return localPath.test(text);
  }
  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === '.team' || ent.name === 'node_modules') {
          fs.rmSync(file, { recursive: true, force: true });
          continue;
        }
        walk(file);
        continue;
      }
      if (!ent.isFile()) continue;
      if (/\.(?:md|txt)$/i.test(ent.name) || /(?:^|[/\\])(?:team-auto|_gen-|install-dsh|smoke-)/i.test(file)) {
        fs.rmSync(file, { force: true });
        continue;
      }
      if (!/\.(?:mjs|js|ps1|json|yml|yaml|cmd)$/i.test(ent.name)) continue;
      const original = fs.readFileSync(file, 'utf8');
      if (!hasLocalPath(original)) continue;
      localPath.lastIndex = 0;
      const cleaned = original.replace(localPath, '<local-projects>/…');
      fs.writeFileSync(file, cleaned);
      if (hasLocalPath(cleaned)) throw new Error('Bundled Schlenk still has machine paths: ' + path.relative(target, file));
    }
  }
  walk(target);
}

function writeExtension(root, workspace, output, catalog, id) {
  const stage = path.join(workspace, id);
  writeComponentPayload(root, workspace, catalog, id);
  writeJson(path.join(stage, 'component.json'), { schema: 1, id, appVersion: catalog.appVersion });
  fs.copyFileSync(path.join(root, 'build/component-setup.ps1'), path.join(stage, 'component-setup.ps1'));
  fs.writeFileSync(path.join(stage, 'Install.cmd'), commandFor('Install'));
  fs.writeFileSync(path.join(stage, 'Uninstall.cmd'), commandFor('Uninstall'));
  fs.writeFileSync(path.join(stage, 'README.txt'),
    (id === 'handoff' ? 'Spectretta Relay ' : 'Spectretta Model API ') + catalog.appVersion + '\r\n\r\n' +
    'Install the matching Spectretta base first. Extract the entire ZIP, open Install.cmd,\r\n' +
    'then restart Spectretta and enable the component in Settings.\r\n' +
    'To remove it, open Uninstall.cmd and restart Spectretta. Your settings are kept.\r\n');
  const label = id === 'model-api' ? 'Model-API' : 'Relay';
  const name = 'Spectretta-' + label + '-' + catalog.appVersion + '.zip';
  archiveDirectory(stage, path.join(output, name));
  return name;
}

function promoteEditions(staged, editions, previous) {
  if (fs.existsSync(editions)) {
    if (!fs.lstatSync(editions).isDirectory()) throw new Error('Invalid editions directory: ' + editions);
    fs.renameSync(editions, previous);
  }
  try {
    fs.renameSync(staged, editions);
  } catch (error) {
    if (fs.existsSync(previous)) {
      try {
        fs.renameSync(previous, editions);
      } catch (restoreError) {
        throw new Error('Could not restore the previous release; it is preserved at ' + previous, {
          cause: new AggregateError([error, restoreError])
        });
      }
    }
    throw error;
  }
}

function stageRelease(root, pkg, componentFiles, { directoryOnly = false } = {}) {
  if (process.platform !== 'win32') throw new Error('Build the Windows installers on Windows.');
  const dist = path.join(root, 'dist');
  const output = path.join(root, pkg.build.directories.output);
  const editions = path.join(dist, 'editions');
  fs.mkdirSync(dist, { recursive: true });
  const canonicalDist = fs.realpathSync(dist);
  if (path.dirname(canonicalDist) !== fs.realpathSync(root)) throw new Error('Invalid release output directory.');
  const workspace = fs.mkdtempSync(path.join(dist, '.components-'));
  const staged = path.join(workspace, 'editions');
  const previous = path.join(workspace, 'previous-editions');
  let promoted = false;
  try {
    const koffiSource = path.join(root, KOFFI_NATIVE.from, 'koffi.node');
    let koffiSize = 0;
    try { koffiSize = fs.statSync(koffiSource).size; } catch (_) { /* 下面统一报错 */ }
    if (koffiSize < 100 * 1024) throw new Error('Missing koffi native module (run npm ci so @koromix/koffi-win32-x64 is installed): ' + koffiSource);
    const catalog = componentCatalog(root, pkg.version, componentFiles);
    const catalogFile = path.join(workspace, 'component-catalog.json');
    const configPath = path.join(workspace, 'electron-builder.json');
    writeJson(catalogFile, catalog);
    // 内置扩展的 payload 必须在 electron-builder 打包前就位，extraResources 才能把它们带进基础包。
    for (const id of COMPONENT_IDS) writeComponentPayload(root, workspace, catalog, id);
    writePmCliPayload(root, workspace, catalog.appVersion);
    const config = installerConfig(pkg, catalog, catalogFile, workspace);
    stageLinkedApp(root, workspace, config);
    writeJson(configPath, config);
    execFileSync(process.execPath, [require.resolve('electron-builder/out/cli/cli.js'), '--config', configPath,
      '--win', directoryOnly ? '--dir' : 'nsis', '--publish', 'never'], { cwd: root, stdio: 'inherit', windowsHide: true });
    verifyBase(output, catalog, { directoryOnly });
    if (directoryOnly) return { version: pkg.version, resources: path.join(output, 'win-unpacked', 'resources') };

    const baseName = installationName(pkg);
    const basePath = path.join(output, baseName);
    const fd = fs.openSync(basePath, 'r');
    try {
      const magic = Buffer.alloc(2);
      if (fs.readSync(fd, magic) !== 2 || magic.toString() !== 'MZ') throw new Error('Invalid Windows installer.');
    } finally {
      fs.closeSync(fd);
    }
    fs.mkdirSync(staged);
    const base = { bytes: fs.statSync(basePath).size, sha256: sha256(basePath) };
    fs.copyFileSync(basePath, path.join(staged, baseName));
    fs.copyFileSync(basePath, path.join(staged, 'setup.exe'));
    const extensions = COMPONENT_IDS.map(id => writeExtension(root, workspace, staged, catalog, id));
    // Older clients read latest.yml from the same release. Ship its named installer and differential map together.
    const latest = require('js-yaml').load(fs.readFileSync(path.join(output, 'latest.yml'), 'utf8'));
    if (latest.version !== pkg.version || latest.path !== baseName || !latest.files?.some(file => file.url === baseName && file.sha512 === latest.sha512)) {
      throw new Error('Update feed does not point to the versioned Spectretta installer');
    }
    const sha512 = createHash('sha512').update(fs.readFileSync(basePath)).digest('base64');
    if (latest.sha512 !== sha512) throw new Error('Update feed installer checksum mismatch');
    for (const name of ['latest.yml', baseName + '.blockmap']) {
      fs.copyFileSync(path.join(output, name), path.join(staged, name));
      extensions.push(name);
    }
    const extensionEntries = extensions.map(name => {
      const file = path.join(staged, name);
      return { name, bytes: fs.statSync(file).size, sha256: sha256(file) };
    });
    const manifest = {
      version: pkg.version,
      files: [{ name: baseName, ...base }, ...extensionEntries, { name: 'setup.exe', ...base }]
    };
    for (const { name, sha256: checksum } of manifest.files) {
      fs.writeFileSync(path.join(staged, name + '.sha256'), checksum + '  ' + name + '\n');
    }
    fs.writeFileSync(path.join(staged, 'SHA256SUMS.txt'),
      manifest.files.map(file => file.sha256 + '  ' + file.name).join('\n') + '\n');
    writeJson(path.join(staged, 'RELEASE_MANIFEST.json'), manifest);
    fs.copyFileSync(basePath, path.join(output, 'setup.exe'));
    fs.copyFileSync(path.join(staged, 'setup.exe.sha256'), path.join(output, 'setup.exe.sha256'));
    promoteEditions(staged, editions, previous);
    promoted = true;
    return manifest;
  } finally {
    if (path.dirname(fs.realpathSync(workspace)) !== canonicalDist || !path.basename(workspace).startsWith('.components-')) {
      throw new Error('Invalid temporary release directory');
    }
    // Preserve the old batch if both promotion and rollback failed.
    if (promoted || !fs.existsSync(previous)) fs.rmSync(workspace, { recursive: true, force: true });
  }
}

module.exports = { verifyPackagedUpdater, stageLinkedApp, componentCatalog, extensionOnlyFiles, installationName, installerConfig, promoteEditions, stageRelease, sha256, KOFFI_NATIVE, verifyKoffiNative, PM_CLI_DIRS, PM_CLI_REQUIRED, pmSourceDir, writePmCliPayload, sanitizeBundledPmCli };
