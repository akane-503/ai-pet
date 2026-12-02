'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const COMPONENT_IDS = ['model-api', 'handoff'];
const SHARED_FILES = new Set(['src/renderer/tokens.css']);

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

function installerConfig(pkg, catalog, catalogFile) {
  return {
    ...pkg.build,
    files: [...pkg.build.files, ...extensionOnlyFiles(catalog).map(name => '!' + name)],
    extraResources: [{ from: catalogFile, to: 'component-catalog.json' }]
  };
}

function verifyBase(output, catalog) {
  const resources = path.join(output, 'win-unpacked', 'resources');
  const catalogPath = path.join(resources, 'component-catalog.json');
  if (JSON.stringify(JSON.parse(fs.readFileSync(catalogPath, 'utf8'))) !== JSON.stringify(catalog)) {
    throw new Error('Packaged component catalog does not match the release');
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

function writeExtension(root, workspace, output, catalog, id) {
  const stage = path.join(workspace, id);
  const payload = path.join(stage, 'payload');
  fs.mkdirSync(payload, { recursive: true });
  for (const name of Object.keys(catalog.components[id].files)) {
    const target = path.join(payload, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(root, name), target);
    if (sha256(target) !== catalog.components[id].files[name]) throw new Error('Extension file changed during build: ' + name);
  }
  writeJson(path.join(stage, 'component.json'), { schema: 1, id, appVersion: catalog.appVersion });
  fs.copyFileSync(path.join(root, 'build/component-setup.ps1'), path.join(stage, 'component-setup.ps1'));
  fs.writeFileSync(path.join(stage, 'Install.cmd'), commandFor('Install'));
  fs.writeFileSync(path.join(stage, 'Uninstall.cmd'), commandFor('Uninstall'));
  fs.writeFileSync(path.join(stage, 'README.txt'),
    'ToolPerch ' + catalog.appVersion + ' / ' + id + '\r\n\r\n' +
    'Install the matching ToolPerch base first. Extract the entire ZIP, open Install.cmd,\r\n' +
    'then restart ToolPerch and enable the component in Settings.\r\n' +
    'To remove it, open Uninstall.cmd and restart ToolPerch. Your settings are kept.\r\n');
  const label = id === 'model-api' ? 'Model-API' : 'Handoff';
  const name = 'ToolPerch-' + label + '-' + catalog.appVersion + '.zip';
  const archive = path.join(workspace, name);
  archiveDirectory(stage, archive);
  fs.copyFileSync(archive, path.join(output, name));
  return name;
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
  try {
    const catalog = componentCatalog(root, pkg.version, componentFiles);
    const catalogFile = path.join(workspace, 'component-catalog.json');
    const configPath = path.join(workspace, 'electron-builder.json');
    writeJson(catalogFile, catalog);
    writeJson(configPath, installerConfig(pkg, catalog, catalogFile));
    execFileSync(process.execPath, [require.resolve('electron-builder/out/cli/cli.js'), '--config', configPath,
      '--win', directoryOnly ? '--dir' : 'nsis'], { cwd: root, stdio: 'inherit', windowsHide: true });
    verifyBase(output, catalog);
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
    fs.mkdirSync(editions, { recursive: true });
    fs.copyFileSync(basePath, path.join(editions, baseName));
    const files = [baseName, ...COMPONENT_IDS.map(id => writeExtension(root, workspace, editions, catalog, id))];
    execFileSync(process.execPath, [path.join(root, 'scripts', 'installer-latest.js')], { cwd: root, stdio: 'inherit', windowsHide: true });
    fs.copyFileSync(path.join(output, 'setup.exe'), path.join(editions, 'setup.exe'));
    files.push('setup.exe');
    const manifest = { version: pkg.version, files: files.map(name => {
      const file = path.join(editions, name);
      return { name, bytes: fs.statSync(file).size, sha256: sha256(file) };
    }) };
    for (const { name, sha256: checksum } of manifest.files) {
      fs.writeFileSync(path.join(editions, name + '.sha256'), checksum + '  ' + name + '\n');
    }
    fs.writeFileSync(path.join(editions, 'SHA256SUMS.txt'),
      manifest.files.map(file => file.sha256 + '  ' + file.name).join('\n') + '\n');
    writeJson(path.join(editions, 'RELEASE_MANIFEST.json'), manifest);
    return manifest;
  } finally {
    if (path.dirname(fs.realpathSync(workspace)) !== canonicalDist || !path.basename(workspace).startsWith('.components-')) {
      throw new Error('Invalid temporary release directory');
    }
    fs.rmSync(workspace, { recursive: true, force: true });
  }
}

module.exports = { componentCatalog, extensionOnlyFiles, installationName, installerConfig, stageRelease, sha256 };
