'use strict';

const fs = require('node:fs');
const path = require('node:path');

// This entry also runs as a stand-alone Electron main process in an isolated
// temporary directory. Only the copied release can provide updater modules.
async function probe() {
  const { app } = require('electron');
  const http = require('node:http');
  const directory = __dirname;
  const archive = path.join(directory, 'resources', 'app.asar');
  const fromArchive = require('node:module').createRequire(path.join(archive, 'package.json'));
  const version = fromArchive('./package.json').version;
  // This eager dependency of the main entry must load from the base archive alone.
  // Optional Relay files live outside the archive and may not be installed.
  fromArchive('./src/main/handoff-api.js');
  app.setVersion(version);
  await app.whenReady();
  const { autoUpdater } = fromArchive('electron-updater');
  autoUpdater.forceDevUpdateConfig = true;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  let requested = false;
  const server = http.createServer((request, response) => {
    if (new URL(request.url, 'http://localhost').pathname !== '/latest.yml') {
      response.writeHead(404).end();
      return;
    }
    requested = true;
    response.end(JSON.stringify({ version, files: [{ url: 'probe.exe', sha512: 'probe' }],
      path: 'probe.exe', sha512: 'probe' }));
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  try {
    autoUpdater.setFeedURL({ provider: 'generic', url: 'http://127.0.0.1:' + server.address().port });
    const result = await autoUpdater.checkForUpdates();
    if (!requested || result?.updateInfo?.version !== version || result.isUpdateAvailable !== false) {
      throw new Error('Packaged updater failed the loopback update check');
    }
    fs.writeFileSync(path.join(directory, 'probe-ok'), version);
  } finally {
    server.close();
  }
}

if (process.versions.electron) {
  const { app } = require('electron');
  probe().then(() => app.exit(0), error => {
    fs.writeFileSync(path.join(__dirname, 'probe-error'), String(error.stack || error));
    app.exit(1);
  });
} else {
  const pkg = require('../package.json');
  const { COMPONENT_FILES } = require('../src/main/components');
  const { stageRelease } = require('./build-components');
  try {
    const result = stageRelease(path.resolve(__dirname, '..'), pkg, COMPONENT_FILES, {
      directoryOnly: process.argv.includes('--dir')
    });
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
