'use strict';
// 项目进度该读哪个项目：按「最近一次真实用户输入」选，而不是按窗口切换/后台刷新选。
// 前台工具窗口仍是强信号，但它的会话必须先过「近期输入」这道门，闲置工具的旧会话不能抢占。
const fs = require('fs');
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

module.exports = { MAX_AGE_MS, hasTeam, resolveProject };
