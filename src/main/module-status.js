'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { buildModuleTree } = require('./module-tree');

const exec = promisify(execFile);

const { locateProject, samePath, cliPath, readLegacyProject } = require('./project-status');

async function runStatus(root) {
  const cli = cliPath();
  if (!cli || !(await fs.stat(cli).catch(() => null))?.isFile()) {
    throw new Error('未找到 team CLI。请检查 project-team-pm 的 npm link 或 TEAM_PM_CLI。');
  }
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  delete env.NODE_OPTIONS;
  const { stdout } = await exec(process.execPath, [cli, 'status', '--json'], {
    cwd: root, env, encoding: 'utf8', timeout: 8000, maxBuffer: 2 * 1024 * 1024, windowsHide: true,
  });
  return JSON.parse(stdout);
}

/**
 * Reads `team status --json` and returns only the project goal and module tree.
 * Org nodes, tickets and worker reports are dropped.
 */
async function readModuleProgress(directory, options = {}) {
  const location = await locateProject(directory);
  const { root } = location;
  const teamDir = path.join(root, '.team');
  const legacy = await fs.stat(path.join(teamDir, 'local', 'board.json')).catch(() => null);
  const current = await fs.stat(path.join(teamDir, 'board.json')).catch(() => null);
  if (legacy?.isFile() && !current?.isFile()) {
    const project = await readLegacyProject(location);
    const stages = { open: 'pending', working: 'doing', ready: 'review', blocked: 'gap',
      waiting: 'gap', done: 'done', ended: 'canceled' };
    const modules = project.tickets.map((task) => ({
      id: task.id, title: task.title, status: stages[task.status] || task.status,
      parentGoal: task.nodeId.replace(/^module:/, ''), gap: task.summary,
    }));
    const tree = buildModuleTree({ name: project.name, modules });
    return { name: project.name, goal: tree.goal, modules: tree.modules, moduleTree: tree.root };
  }
  const status = await (options.run || runStatus)(root);
  if (!status || status.schemaVersion !== 1 || typeof status.repo?.root !== 'string'
    || !samePath(status.repo.root, root)) {
    throw new Error('无法读取项目状态，请确认目录使用 team 控制面后重试。');
  }
  const tree = buildModuleTree(status);
  return { name: status.repo.name || path.basename(root), goal: tree.goal, modules: tree.modules, moduleTree: tree.root };
}

module.exports = { readModuleProgress };
