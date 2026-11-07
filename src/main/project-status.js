'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const exec = promisify(execFile);

function cliPath() {
  const configured = process.env.TEAM_PM_CLI;
  if (configured && path.isAbsolute(configured)) return configured;
  if (process.platform === 'win32' && process.env.APPDATA) {
    return path.join(process.env.APPDATA, 'npm', 'node_modules', 'project-team-pm', 'bin', 'team.mjs');
  }
  return '';
}

async function readProjectStatus(directory) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) {
    throw new Error('请输入项目的完整目录路径。');
  }
  let root;
  try {
    root = await fs.realpath(directory);
    if (!(await fs.stat(path.join(root, '.team'))).isDirectory()) throw new Error();
  } catch {
    throw new Error('此目录没有可读取的 .team，请确认项目目录。');
  }
  const cli = cliPath();
  if (!cli || !(await fs.stat(cli).catch(() => null))?.isFile()) {
    throw new Error('未找到 team CLI。请检查 project-team-pm 的 npm link 或 TEAM_PM_CLI。');
  }
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  delete env.NODE_OPTIONS;
  async function read(args) {
    const { stdout } = await exec(process.execPath, [cli, ...args], {
      cwd: root, env, encoding: 'utf8', timeout: 8000, maxBuffer: 2 * 1024 * 1024, windowsHide: true,
    });
    return JSON.parse(stdout);
  }
  let status;
  let list;
  try {
    status = await read(['status', '--json']);
    if (status.schemaVersion !== 1 || typeof status.repo?.root !== 'string'
      || await fs.realpath(status.repo.root) !== root
      || !Array.isArray(status.personQueue) || !Array.isArray(status.engagements)) throw new Error();
    list = await read(['ticket', 'list']);
    if (!Array.isArray(list.tickets)) throw new Error();
  } catch {
    throw new Error('无法读取项目状态，请确认目录使用新版 team 控制面后重试。');
  }
  return {
    name: status.charter?.title || status.repo.name || path.basename(root),
    tickets: list.tickets.map(({ id, title, status }) => ({ id, title, status })),
    attention: status.personQueue.map(({ id, kind, summary, waitingOn }) => ({ id, kind, summary, waitingOn })),
    engagements: status.engagements
      .filter(({ state }) => ['out', 'in_progress', 'delivered'].includes(state))
      .map(({ id, title, host, state, returnedAt }) => ({ id, title, host, state, returnedAt })),
  };
}

module.exports = { readProjectStatus };
