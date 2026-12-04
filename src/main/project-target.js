'use strict';
// 项目进度该读哪个项目：按「最近一次真实用户输入」选，而不是按窗口切换/后台刷新选。
// 前台工具窗口仍是强信号，但它的会话必须先过「近期输入」这道门，闲置工具的旧会话不能抢占。
// ZCode 另有一条更即时的信号：setting.json 的 lastActiveWorkspace 在切标签/切工作区时就会更新，
// 不要求用户先在新项目里发消息；它由 main.js 优先采用，这里只负责读取与解析。
const fs = require('fs');
const os = require('os');
const path = require('path');

// 一天内没有真人输入的工具，不再代表「当前项目」：面板打开时不该被闲置工具的旧会话抢占。
// 24 小时覆盖正常的一天工作节奏；更久的只剩历史会话，宁可保留上次有效目录。
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

function hasTeam(dir) {
  try { return fs.statSync(path.join(String(dir || ''), '.team')).isDirectory(); } catch (_) { return false; }
}

function isFresh(c, now, maxAgeMs) {
  const at = Number(c && c.at);
  // 允许 5 分钟的时钟偏差；未来太远的时间视为脏数据，不参与排序。
  return Number.isFinite(at) && at > 0 && now - at <= maxAgeMs && at <= now + 5 * 60e3;
}

// candidates: [{ kind, project, at, title, hasTeam? }]
// 返回 { project, skipped, fresh, stale }：
// - project：最新的、目录里真有 .team 的候选；没有就是 null（调用方保留上次有效目录）
// - skipped：最新但缺 .team 的候选（用来提示「当前工具工作区不是 PM 项目」）
// - stale：过期但最新的候选（用来提示「该工具工作区很久没有新输入」）
function resolveProject(candidates, { now = Date.now(), maxAgeMs = MAX_AGE_MS, teamCheck = hasTeam } = {}) {
  const list = (candidates || [])
    .filter((c) => c && typeof c.project === 'string' && c.project.trim())
    .map((c) => ({
      ...c,
      at: Number(c.at) || 0,
      hasTeam: typeof c.hasTeam === 'boolean' ? c.hasTeam : !!teamCheck(c.project),
    }))
    .sort((a, b) => b.at - a.at);
  const fresh = list.filter((c) => isFresh(c, now, maxAgeMs));
  const usable = fresh.filter((c) => c.hasTeam);
  return { project: usable[0] || null, skipped: usable.length ? null : fresh[0] || null, fresh, stale: list[0] || null };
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

module.exports = { MAX_AGE_MS, ACTIVE_WORKSPACE_CACHE_MS, hasTeam, resolveProject, activeWorkspaceFile, activeWorkspaceFromSetting, activeWorkspace };
