'use strict';
// Qoder 桌面版：只读 %APPDATA%\com.qodercn.app.stable\logs\<run>\main.log 的尾部，
// 取时间最新的一条 [AccountUsage] 用量响应摘要（Qoder 自己请求 /sash/api/v2/me/usage
// 后写下的脱敏摘要）。不读 .auth / auth.v1.dat / sdk-credentials，不联网。
// 快照只在 Qoder 自己打开额度界面或登录态变化时更新，属于按需日志源：
// 行内时间戳超过 6 小时才标 stale（30 分钟会把正常的按需快照误判成刷新失败），
// 但保留旧值，避免额度卡闪没。没有日志时返回 ok:false，不抛错。
const fs = require('fs');
const path = require('path');
const { base, num, toEpochSec } = require('./util');

const STALE_MS = 6 * 60 * 60 * 1000;
const TAIL_BYTES = 256 * 1024;
// 日志可能在高频请求后堆出多 MB 的新行；从 256 KB 起逐步放大到 16 MB，
// 找到最后一条摘要就停，避免为了几行额度去读整个 main.log。
const SCAN_LIMITS = [TAIL_BYTES, 1024 * 1024, 4 * 1024 * 1024, 16 * 1024 * 1024];
const MARKER = '[AccountUsage]';
const SUMMARY = '用量响应摘要';
const DEFAULT_LOG_ROOT = path.join(
  process.env.APPDATA || path.join(process.env.USERPROFILE || '', 'AppData', 'Roaming'),
  'com.qodercn.app.stable', 'logs',
);

// 只读文件尾部：单行 1–3 KB，256 KB 足够覆盖最近几十条额度摘要。
function readTail(file, limit = TAIL_BYTES) {
  const stat = fs.statSync(file);
  const start = Math.max(0, stat.size - limit);
  const size = stat.size - start;
  if (!size) return '';
  const buf = Buffer.alloc(size);
  const fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, buf, 0, size, start); } finally { fs.closeSync(fd); }
  const text = buf.toString('utf8');
  // 从字节中间开始读会截断第一行；丢掉它，免得把半个 UTF-8 字符/半个 JSON 当候选。
  if (start > 0) {
    const nl = text.indexOf('\n');
    return nl < 0 ? '' : text.slice(nl + 1);
  }
  return text;
}

// 最近的若干个 run：按 main.log 的 mtime 倒序（相同按目录名），最新在前。
// Qoder 每次启动新建一个 run；没打开过额度面板的 run 里一条 [AccountUsage] 都没有，
// 只看最新 run 会把「上次开过面板的会话」当成不存在。
// shortcut: 最多回看 4 个 run；连续 4 次启动都没开面板就按未配置处理
const RUN_LOOKBACK = 4;
function recentRuns(root, limit = RUN_LOOKBACK) {
  const runs = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = path.join(root, entry.name, 'main.log');
    let stat;
    try { stat = fs.statSync(file); } catch (_) { continue; }
    if (!stat.isFile()) continue;
    runs.push({ file, name: entry.name, mtimeMs: stat.mtimeMs });
  }
  return runs.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.name < b.name ? 1 : -1)).slice(0, limit);
}

// 摘要里 cap/available/orgResourcePackage 可能是字符串哨兵 "missing"：按无值处理。
function quotaPart(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const total = num(value.total, null);
  const used = num(value.used, null);
  let remaining = num(value.remaining, null);
  if (remaining === null && total !== null && used !== null) remaining = total - used;
  if (used === null && total !== null && remaining !== null) used = total - remaining;
  let pct = num(value.percentage, null);
  if (pct !== null) pct = pct <= 1 ? pct * 100 : pct;
  if (pct === null && total !== null && total > 0 && remaining !== null) pct = ((total - remaining) / total) * 100;
  if (pct === null && total !== null && total > 0 && used !== null) pct = (used / total) * 100;
  if (pct === null && total === null && used === null && remaining === null) return null;
  return {
    total, used, remaining,
    usedPercent: pct === null ? null : Math.max(0, Math.min(100, Math.round(pct * 10) / 10)),
    unit: typeof value.unit === 'string' && value.unit ? value.unit : null,
    available: value.available === true,
  };
}

// 扫尾部所有 [AccountUsage] 摘要行：跳过截断/半个 JSON，校验 status 200 与个人额度模式，
// 取时间戳最大的有效响应。企业模式没有 qoderUsage，不能拿个人值替代。
function scanSummaries(text) {
  const out = { best: null, enterprise: false, enterpriseAt: 0, sawMarker: false, badStatus: false, parseFailures: 0 };
  for (const line of text.split(/\r?\n/)) {
    if (!line.includes(MARKER) || !line.includes(SUMMARY)) continue;
    out.sawMarker = true;
    const close = line.indexOf(']');
    const at = close > 0 ? Date.parse(line.slice(1, close)) : NaN;
    const brace = line.indexOf('{', line.indexOf(MARKER));
    if (!Number.isFinite(at) || brace < 0) { out.parseFailures++; continue; }
    let data;
    try { data = JSON.parse(line.slice(brace).trim()); } catch (_) { out.parseFailures++; continue; }
    if (!data || typeof data !== 'object' || Array.isArray(data)) { out.parseFailures++; continue; }
    if (num(data.status, null) !== 200) { out.badStatus = true; continue; }
    if (data.displayMode === 'enterprise') { out.enterprise = true; out.enterpriseAt = Math.max(out.enterpriseAt, at); continue; }
    if (data.displayMode && data.displayMode !== 'qoder') continue;
    const usage = data.qoderUsage;
    if (!usage || typeof usage !== 'object' || Array.isArray(usage)) continue;
    if (!out.best || at > out.best.at) out.best = { at, usage };
  }
  // 最新的响应是企业模式时不能回退到更早的个人额度。
  if (out.best && out.enterpriseAt > out.best.at) out.best = null;
  return out;
}

// 按 stat 缓存扫描结果：日志没变就不重复读盘；只缓存解析结果，stale 每次按当前时间重算。
const scanCache = new Map();
function scanLog(file) {
  const stat = fs.statSync(file);
  const cached = scanCache.get(file);
  if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) return cached.scan;
  let scan = null;
  for (const limit of SCAN_LIMITS) {
    scan = scanSummaries(readTail(file, limit));
    if (scan.best || scan.enterprise) break;
    if (stat.size <= limit) break;
  }
  scanCache.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, scan });
  if (scanCache.size > 8) scanCache.delete(scanCache.keys().next().value);
  return scan;
}

function amountText(v) { return Number.isFinite(v) ? String(v) : '—'; }
function dateText(sec) {
  const d = new Date(sec * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

async function fetchSnapshot(p) {
  const s = base(p);
  s.kind = 'window';
  const root = p.logDir || DEFAULT_LOG_ROOT;
  try {
    const runs = recentRuns(root);
    if (!runs.length) { s.error = '没找到 Qoder 日志（未安装，或还没打开过 Qoder）'; s.unconfigured = true; return s; }
    // 最新 run 没有快照就往更旧的 run 找；更新的企业模式证据优先，不再往回找个人额度。
    let run = null, scan = null, sawMarker = false, parseFailures = 0;
    for (const candidate of runs) {
      const c = scanLog(candidate.file);
      if (c.best || c.enterprise) { run = candidate; scan = c; break; }
      sawMarker = sawMarker || c.sawMarker;
      parseFailures += c.parseFailures;
    }
    if (!scan || !scan.best) {
      if (scan && scan.enterprise) s.error = 'Qoder 企业额度需在企业后台查看';
      else if (sawMarker) s.error = 'Qoder 日志里没有可用的额度快照（status/displayMode 不符）';
      else s.error = 'Qoder 日志里还没有额度快照（打开一次 Qoder 额度面板后更新）';
      if (parseFailures) s.error += `；${parseFailures} 行解析失败`;
      // 本地日志没有可用证据 = 还没配置/没打开过，不是失败：不进失败重试，也不算「查询出错」。
      s.unconfigured = true;
      return s;
    }

    const usage = scan.best.usage;
    const user = quotaPart(usage.userQuota);
    if (!user) { s.error = 'Qoder 额度摘要缺少套餐积分字段'; s.unconfigured = true; return s; }
    const addOn = quotaPart(usage.addOnQuota);
    const dedicated = (Array.isArray(usage.dedicatedResourcePackages) ? usage.dedicatedResourcePackages : [])
      .map(quotaPart).filter(Boolean);
    const expiresAt = toEpochSec(usage.expiresAt);
    const exceeded = usage.isQuotaExceeded === true
      || (user.remaining !== null && user.remaining <= 0);

    // 主窗口只放套餐积分：加量包/专属包装进 lines 与 extra，不抢 warnPercent，
    // 也不进 windows，避免它们用尽时被通用规则当成套餐额度用尽。
    const primary = {
      key: 'primary',
      label: '套餐积分',
      usedPercent: user.usedPercent === null ? (exceeded ? 100 : 0) : user.usedPercent,
      resetsAt: expiresAt,
      resetsAtLabel: '到期',
      total: user.total,
      used: user.used,
      remaining: user.remaining,
      unit: user.unit || 'credits',
    };
    if (exceeded) primary.usedPercent = 100;
    s.windows = [primary];

    const totalPool = (user.total || 0) + (addOn?.total || 0)
      + dedicated.reduce((sum, q) => sum + (q.total || 0), 0);
    const remainingPool = (user.remaining || 0) + (addOn?.remaining || 0)
      + dedicated.reduce((sum, q) => sum + (q.remaining || 0), 0);
    s.fraction = exceeded ? 0
      : totalPool > 0 ? Math.max(0, Math.min(1, remainingPool / totalPool)) : null;

    const dedicatedCount = num(usage.dedicatedResourcePackageCount, dedicated.length) ?? dedicated.length;
    s.lines = ['Qoder 本地额度快照'];
    s.lines.push(`套餐积分 ${amountText(user.used)}/${amountText(user.total)} · 剩 ${amountText(user.remaining)}`);
    if (addOn) s.lines.push(`加量包 ${amountText(addOn.used)}/${amountText(addOn.total)} · 剩 ${amountText(addOn.remaining)}`);
    if (dedicatedCount > 0) {
      const remain = dedicated.reduce((sum, q) => sum + (q.remaining || 0), 0);
      s.lines.push(`专属包 ${dedicatedCount} 个 · 剩 ${amountText(remain)}`);
    }
    if (expiresAt) s.lines.push(`套餐到期 ${dateText(expiresAt)}（非重置）`);
    if (exceeded) s.lines.push('套餐积分已用尽');

    s.extra = {
      totalUsagePercentage: num(usage.totalUsagePercentage, null),
      isQuotaExceeded: usage.isQuotaExceeded === true,
      expiresAt,
      addOn,
      dedicated,
      logFile: run.file,
    };
    s.ok = true;
    s.source = 'local';
    s.at = scan.best.at;
    s.stale = Date.now() - s.at > STALE_MS;
    return s;
  } catch (e) {
    s.error = e.code === 'ENOENT'
      ? '没找到 Qoder 日志（未安装，或还没打开过 Qoder）'
      : '读取 Qoder 日志失败：' + ((e && e.message) || e);
    s.unconfigured = true;
    return s;
  }
}

module.exports = { fetchSnapshot, scanSummaries, scanLog, recentRuns, quotaPart, DEFAULT_LOG_ROOT, STALE_MS, TAIL_BYTES };
