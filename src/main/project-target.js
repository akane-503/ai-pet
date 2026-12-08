'use strict';
// 项目进度该读哪个项目：按「最近一次真实用户输入」选，而不是按窗口切换/后台刷新选。
// 前台工具窗口仍是强信号，但它的会话必须先过「近期输入」这道门，闲置工具的旧会话不能抢占。
// ZCode 另有一条更即时的信号：setting.json 的 lastActiveWorkspace 在切标签/切工作区时就会更新，
// 不要求用户先在新项目里发消息；它由 main.js 优先采用，这里只负责读取与解析。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

// 一天内没有真人输入的工具，不再代表「当前项目」：面板打开时不该被闲置工具的旧会话抢占。
// 24 小时覆盖正常的一天工作节奏；更久的只剩历史会话，宁可保留上次有效目录。
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

function hasTeam(dir) {
  try { return fs.statSync(path.join(String(dir || ''), '.team')).isDirectory(); } catch (_) { return false; }
}

// ---------- ZCode 空工作区 ----------
// ZCode 会把自身数据目录（默认 ~/.zcode/workspace/<id>）写进 lastActiveWorkspace；
// 它打开过、但没打开任何用户项目时，这个路径也不能代表「当前项目」。
// 目录里没有 .team、也没有任何常见项目文件时，同样按空工作区处理。

/** child 是否等于 parent 或位于 parent 之内（按路径段判断，避免 .zcode 误中 .zcode2）。 */
function isInsideDir(child, parent) {
  if (typeof child !== 'string' || typeof parent !== 'string') return false;
  const c = child.trim(), p = parent.trim();
  if (!c || !p) return false;
  const caseFold = process.platform === 'win32' ? (value) => value.toLowerCase() : (value) => value;
  const absChild = caseFold(path.resolve(c));
  const absParent = caseFold(path.resolve(p));
  return absChild === absParent || absChild.startsWith(absParent.endsWith(path.sep) ? absParent : absParent + path.sep);
}

// 常见项目文件：有任意一个就认为这是用户目录，不是 ZCode 的空白草稿区。
// 只列清单/工程文件，不把 out/ 之类运行产物当项目。
const PROJECT_MARKER_FILES = new Set([
  '.git', '.hg', '.svn',
  'package.json', 'pnpm-workspace.yaml', 'yarn.lock', 'package-lock.json', 'bun.lockb', 'deno.json',
  'tsconfig.json', 'jsconfig.json', 'pyproject.toml', 'setup.py', 'setup.cfg', 'requirements.txt', 'pipfile',
  'cargo.toml', 'go.mod', 'composer.json', 'gemfile', 'pom.xml',
  'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts',
  'cmakelists.txt', 'makefile', 'dockerfile', 'docker-compose.yml', 'docker-compose.yaml',
]);
const PROJECT_MARKER_EXTS = new Set(['.sln', '.csproj', '.vcxproj', '.xcodeproj', '.pbxproj']);

function projectMarker(entry) {
  const name = String((entry && entry.name) || '').toLowerCase();
  if (PROJECT_MARKER_FILES.has(name)) return true;
  return PROJECT_MARKER_EXTS.has(path.extname(name));
}

// 空工作区：目录存在、有内容，但没有 .team、也没有常见项目文件。
// 完全空的目录不算：没有 ZCode 草稿痕迹（.v2c / .video_agent / out 等）时无法确认
// 它是 ZCode 的空工作区还是用户刚建的项目目录，保留旧的 skipped 短路更安全。
// 读不到目录内容时同样返回 false（宁可保留旧的 skipped，也不拿别的项目顶替）。
function looksLikeEmptyWorkspace(dir, { teamCheck = hasTeam } = {}) {
  const raw = typeof dir === 'string' ? dir.trim() : '';
  if (!raw) return false;
  let entries = null;
  try {
    if (!fs.statSync(raw).isDirectory()) return false;
    entries = fs.readdirSync(raw, { withFileTypes: true });
  } catch (_) { return false; }
  if (!entries.length) return false;
  if (teamCheck(raw)) return false;
  return !entries.some(projectMarker);
}

// ---------- 工作树 → 主仓根 ----------
// Qoder / MiniMax Code / Codex 的当前目录经常是 <repo>.wt/<worker> 或 ~/.codex/worktrees/*，
// 这类工作树自己没有 .team。git 的 --git-common-dir 指回主仓的 .git，主仓根才是 PM 项目根。
const GIT_TIMEOUT_MS = 3000;
const ROOT_CACHE_MS = 30 * 1000;
const ROOT_CACHE_MAX = 64;
const rootCache = new Map();
let gitRunner = (dir, args) => execFileSync('git', ['-C', dir, ...args], {
  encoding: 'utf8', timeout: GIT_TIMEOUT_MS, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
});
let rootClock = () => Date.now();

/** 测试注入点：fake git 回包 + 假时钟；reset 会清空工作树→主仓缓存。 */
function setProjectTargetDeps(deps) {
  if (!deps) {
    gitRunner = (dir, args) => execFileSync('git', ['-C', dir, ...args], {
      encoding: 'utf8', timeout: GIT_TIMEOUT_MS, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    });
    rootClock = () => Date.now();
    rootCache.clear();
    return;
  }
  if (typeof deps.git === 'function') gitRunner = deps.git;
  if (typeof deps.now === 'function') rootClock = deps.now;
  if (deps.reset) rootCache.clear();
}

function clearProjectTargetCache() { rootCache.clear(); }

function rootCacheRead(key, now) {
  const hit = rootCache.get(key);
  if (!hit) return null;
  if (now - hit.at >= ROOT_CACHE_MS) { rootCache.delete(key); return null; }
  return hit;
}

function rootCacheWrite(key, value, now) {
  rootCache.delete(key);
  rootCache.set(key, { at: now, value });
  while (rootCache.size > ROOT_CACHE_MAX) rootCache.delete(rootCache.keys().next().value);
}

// 只跑 git 两条命令：--git-common-dir 覆盖 worktree（返回主仓的 .git），
// --show-toplevel 覆盖普通子目录（返回所在仓的根）。拿不到就返回空，不猜目录结构。
function gitMainRoot(dir) {
  let common = '';
  try { common = String(gitRunner(dir, ['rev-parse', '--git-common-dir']) || '').trim(); } catch (_) { common = ''; }
  if (common) {
    const abs = path.isAbsolute(common) ? common : path.resolve(dir, common);
    const mainRoot = path.basename(abs).toLowerCase() === '.git' ? path.dirname(abs) : abs;
    if (hasTeam(mainRoot)) return path.resolve(mainRoot);
  }
  let top = '';
  try { top = String(gitRunner(dir, ['rev-parse', '--show-toplevel']) || '').trim(); } catch (_) { top = ''; }
  if (top && hasTeam(top)) return path.resolve(top);
  return '';
}

// 目录本身有 .team 就用它；否则沿 git 回到主仓根再查一次。
// 结果缓存 30 秒：值守条 20 秒轮询、候选最多十几个，不能每次都 spawn git。
function teamRoot(dir) {
  const raw = typeof dir === 'string' ? dir.trim() : '';
  if (!raw) return '';
  if (hasTeam(raw)) return raw;
  const key = path.resolve(raw);
  const now = rootClock();
  const hit = rootCacheRead(key, now);
  if (hit) return hit.value;
  const root = gitMainRoot(raw);
  rootCacheWrite(key, root, now);
  return root;
}

function isFresh(c, now, maxAgeMs) {
  const at = Number(c && c.at);
  // 允许 5 分钟的时钟偏差；未来太远的时间视为脏数据，不参与排序。
  return Number.isFinite(at) && at > 0 && now - at <= maxAgeMs && at <= now + 5 * 60e3;
}

// candidates: [{ kind, project, at, title, hasTeam? }]
// 返回 { project, skipped, skippedAll, fresh, stale }：
// - project：最新的、真能落到 PM 项目根的候选；工作树会先回溯主仓，没有就是 null（调用方保留上次有效目录）
// - candidate：候选原始目录。工作树回溯成功时 project 是主仓根、candidate 仍是工作树，便于日志说明。
// - skipped：最新但找不到 .team 的候选（用来提示「当前工具工作区不是 PM 项目」）
// - skippedAll：所有新鲜但找不到 .team 的候选，日志里能写清哪个工具、哪个目录被跳过
// - stale：过期但最新的候选（用来提示「该工具工作区很久没有新输入」）
function resolveProject(candidates, { now = Date.now(), maxAgeMs = MAX_AGE_MS, teamCheck = hasTeam } = {}) {
  const list = (candidates || [])
    .filter((c) => c && typeof c.project === 'string' && c.project.trim())
    .map((c) => {
      const candidate = c.project.trim();
      // hasTeam 是候选自带的旧结论（可能只查了工作树本身）；这里再走一次 teamRoot 才能回溯主仓。
      const root = teamCheck(candidate) ? candidate : teamRoot(candidate);
      return {
        ...c,
        candidate,
        project: root || candidate,
        at: Number(c.at) || 0,
        hasTeam: !!root,
      };
    })
    .sort((a, b) => b.at - a.at);
  const fresh = list.filter((c) => isFresh(c, now, maxAgeMs));
  const usable = fresh.filter((c) => c.hasTeam);
  const skippedAll = usable.length ? [] : fresh.filter((c) => !c.hasTeam);
  return {
    project: usable[0] || null,
    skipped: usable.length ? null : fresh[0] || null,
    skippedAll,
    fresh,
    stale: list[0] || null,
  };
}

// 值守条兜底：找不到当前项目时，沿用最近一次成功识别且仍在 24 小时内的项目根。
// 只接受还能解析到 .team 的目录：项目被删或 .team 被移走后，兜底立即失效。
function fallbackProject(record, { now = Date.now(), maxAgeMs = MAX_AGE_MS, teamCheck = hasTeam } = {}) {
  if (!record || typeof record !== 'object') return null;
  const candidate = typeof record.root === 'string' ? record.root.trim() : '';
  const at = Number(record.at) || 0;
  if (!candidate || !at || now - at > maxAgeMs || at > now + 5 * 60e3) return null;
  const root = teamCheck(candidate) ? candidate : teamRoot(candidate);
  return root ? { root, at, candidate } : null;
}

// ---------- ZCode 当前工作区（setting.json） ----------
// setting.json ~10KB，面板 30s / 值守条 20s 之外的调用也可能撞在一起；
// 用 mtime+size 做 2 秒缓存，文件没变就不重复读盘。
const ACTIVE_WORKSPACE_CACHE_MS = 2000;

// ZCode 的工作区设置：<zcodeDir>/v2/setting.json，默认 ~/.zcode/v2/setting.json。
function activeWorkspaceFile({ home = os.homedir(), zcodeDir } = {}) {
  const dir = zcodeDir || path.join(home, '.zcode');
  return path.join(String(dir), 'v2', 'setting.json');
}

// 只认本机绝对路径；remote / workspace 草稿目录等一律不参与。
function localWorkspacePath(entry) {
  if (!entry || typeof entry !== 'object') return '';
  if (entry.kind && entry.kind !== 'local') return '';
  const value = typeof entry.workspacePath === 'string' ? entry.workspacePath.trim() : '';
  return value && path.isAbsolute(value) ? value : '';
}

// setting.json 对象 → { project, tabIndex }。
// lastActiveWorkspace 是当前打开的工作区；缺失或不可用时，退回 lastWorkspaceSession[lastActiveTabIndex]。
// lastActiveTabIndex 为 null/越界时不能用（Number(null)=0 会误取第 0 个会话）。
function activeWorkspaceFromSetting(setting) {
  if (!setting || typeof setting !== 'object') return null;
  const raw = setting.lastActiveTabIndex;
  const index = typeof raw === 'number' ? raw : (typeof raw === 'string' && raw.trim() ? Number(raw) : NaN);
  const tabIndex = Number.isInteger(index) && index >= 0 ? index : -1;
  let project = localWorkspacePath(setting.lastActiveWorkspace);
  if (!project && tabIndex >= 0) {
    const sessions = Array.isArray(setting.lastWorkspaceSession) ? setting.lastWorkspaceSession : [];
    if (tabIndex < sessions.length) project = localWorkspacePath(sessions[tabIndex]);
  }
  return project ? { project, tabIndex } : null;
}

const activeWorkspaceCache = new Map();

// 读 setting.json 的当前工作区；读不到/非法 JSON/没有可用路径 → null。
// 返回 { project, tabIndex, at }，at 是 setting.json 的 mtime（ZCode 切工作区时会刷新）。
function activeWorkspace(file, {
  now = Date.now(),
  cacheMs = ACTIVE_WORKSPACE_CACHE_MS,
  readFile = (f) => fs.readFileSync(f, 'utf8'),
  statFile = (f) => fs.statSync(f),
} = {}) {
  const key = String(file || '');
  if (!key) return null;
  let stat = null;
  try { stat = statFile(key); } catch (_) { activeWorkspaceCache.delete(key); return null; }
  const cached = activeWorkspaceCache.get(key);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size && now - cached.readAt < cacheMs) {
    return cached.value;
  }
  let value = null;
  try {
    const hit = activeWorkspaceFromSetting(JSON.parse(String(readFile(key)).replace(/^\uFEFF/, '')));
    if (hit) value = { ...hit, at: Number(stat.mtimeMs) || now };
  } catch (_) { value = null; }
  activeWorkspaceCache.set(key, { mtimeMs: stat.mtimeMs, size: stat.size, readAt: now, value });
  return value;
}

module.exports = {
  MAX_AGE_MS, ACTIVE_WORKSPACE_CACHE_MS, ROOT_CACHE_MS,
  hasTeam, teamRoot, gitMainRoot, resolveProject, fallbackProject,
  isInsideDir, looksLikeEmptyWorkspace,
  setProjectTargetDeps, clearProjectTargetCache,
  activeWorkspaceFile, activeWorkspaceFromSetting, activeWorkspace,
};
