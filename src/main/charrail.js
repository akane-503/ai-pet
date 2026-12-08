'use strict';

/*
 * 角色值守条（m-charrail）的纯逻辑层。
 *
 * 职责：
 *   - 把 radar.lanes / radar.hosts 折成「一个宿主 = 一个角色」的值守条模型
 *     （排序、3/6 收起展开、状态环四态、额度细环、工单 chip）。
 *   - 把雷达跃迁、额度变化、3 小时无动作、租约过期变成每个角色自己的小气泡，
 *     只给可见角色显示一条重要事件。同批其他事件只更新状态，避免补弹。
 *   - 读写事件台账 `%APPDATA%/AI 桌宠/team-radar-events.json`（去重与冷却）。
 *
 * 不创建窗口、不读 Electron、不发网络请求；窗口与轮询在 main.js，渲染在 charrail.html。
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const { diffRadar } = require('./team-radar');
const harnessRegistry = require('../shared/harness-kind');
const { antigravityQuotaSummary, quotaWindows, remainingPercent, windowUnavailable } = require('../shared/usage');
const { fmtMoney } = require('./providers/util');

const COLLAPSED = 3;
const EXPANDED = 6;
const TEXT_MAX = 24;
const BUBBLE_MS = 6000;
const BUBBLE_DEDUPE_MS = 5 * 60 * 1000;
const MAX_GLOBAL = 1;
const LEDGER_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const STUCK_IDLE_MINUTES = 180;
const HOST_ACTIVE_MS = 15 * 60 * 1000;
const EVENT_FILE = 'team-radar-events.json';

const ACTIVE_LANES = new Set(['working', 'confirm', 'review', 'blocked']);
const LANE_ORDER = { working: 0, blocked: 1, confirm: 2, review: 3, landed: 4, queued: 5 };
const EVENT_PRIORITY = {
  blocked: 0, 'lease-expired': 0, quota: 1, submitted: 2, stale: 3,
};
const QUOTA_RANK = { ok: 0, low: 1, exhausted: 2, unknown: 3 };

function oneLine(value, max) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : text;
}

/** 气泡一行不超过 24 个字符（汉字按 1 个算，emoji 也不会被劈开）。 */
function bubbleLine(value) {
  return oneLine(value, TEXT_MAX);
}

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

/** providerId → TYPE_META.family（harness/api/relay）→ 徽标种类（official/api/relay）。 */
function sourceKindOf(sourceKinds, providerId) {
  if (!providerId) return null;
  const raw = sourceKinds instanceof Map ? sourceKinds.get(providerId)
    : (sourceKinds && typeof sourceKinds === 'object' ? sourceKinds[providerId] : null);
  const badge = harnessRegistry.sourceBadge(raw);
  return badge ? badge.kind : null;
}

function badgeKind(value) {
  const badge = harnessRegistry.sourceBadge(value);
  return badge ? badge.kind : null;
}

function sameHost(a, b) {
  return String(a || '').toLowerCase() === String(b || '').toLowerCase();
}

/** 前台 label 是「Harness · 模型」，悬停卡的模型行只放模型名。 */
function modelOnly(label) {
  const text = oneLine(label, 80);
  if (!text) return '';
  const cut = text.indexOf(' · ');
  return cut > 0 ? text.slice(cut + 3).trim() : text;
}

/**
 * 当前宿主的实时额度摘要。与 pet/panel 同口径：matched 源优先用它的余额/窗口，
 * 不能再用 PM radar 的旧 provider（否则模型是 Kimi K3、额度源却还是 zhipu）。
 */
function liveQuota(live) {
  const snapshot = asObject(live.snapshot);
  const unknown = { state: 'unknown', percent: null, amountLabel: '', availability: '' };
  if (!snapshot?.ok || snapshot.stale || snapshot.error) return unknown;
  const type = live.providerType || snapshot.type;
  if (type === 'antigravity') return antigravityQuotaSummary(snapshot, live.warnPercent);
  if (Number.isFinite(snapshot.balance)) {
    const balance = snapshot.balance;
    return {
      state: balance <= 0 ? 'exhausted' : Number.isFinite(live.lowBalance) && balance < live.lowBalance ? 'low' : 'ok',
      percent: null, amountLabel: fmtMoney(balance, snapshot.currency), availability: '',
    };
  }
  const windows = quotaWindows({ id: live.providerId, type }, snapshot)
    .filter((w) => remainingPercent(w) !== null || windowUnavailable(w));
  if (!windows.length) return unknown;
  const left = Math.min(...windows.map((window) => remainingPercent(window) ?? 0));
  return {
    state: windows.some(windowUnavailable) ? 'exhausted' : 100 - left >= (live.warnPercent || 90) ? 'low' : 'ok',
    percent: Math.round(left), amountLabel: '', availability: '',
  };
}

function iso(now) {
  return new Date(now).toISOString();
}

function itemKey(item) {
  return `${item.source}:${item.id}`;
}

function worktreeLabel(worktree) {
  const text = String(worktree || '').replace(/[\\/]+$/, '');
  return text ? path.basename(text) : '';
}

function agoText(minutes) {
  if (!Number.isFinite(minutes)) return '';
  if (minutes < 60) return `${Math.max(1, Math.round(minutes))} 分钟前`;
  const hours = Math.round(minutes / 60);
  return `${hours} 小时前`;
}

/** 雷达里出现的所有条目，按 source:id 去重。lanes 比 live 全，live 只作兜底。 */
function radarItems(radar) {
  const map = new Map();
  for (const lane of (radar && Array.isArray(radar.lanes) ? radar.lanes : [])) {
    for (const item of (Array.isArray(lane.items) ? lane.items : [])) {
      if (!asObject(item)) continue;
      map.set(itemKey(item), { ...item, lane: item.lane || lane.key });
    }
  }
  for (const item of (radar && Array.isArray(radar.live) ? radar.live : [])) {
    if (!asObject(item) || map.has(itemKey(item))) continue;
    map.set(itemKey(item), { ...item, lane: 'working' });
  }
  return [...map.values()];
}

/** radar.hosts 之外的宿主也要有自己的头像：从条目里补一条未知额度。 */
function hostFacts(radar) {
  const map = new Map();
  for (const host of (radar && Array.isArray(radar.hosts) ? radar.hosts : [])) {
    if (!asObject(host) || !host.host) continue;
    const label = oneLine(host.label, 40) || host.host;
    const observedModel = oneLine(host.observedModel, 60);
    map.set(host.host, {
      host: host.host,
      harness: oneLine(host.harness, 24) || host.host,
      label,
      harnessLabel: oneLine(host.harnessLabel, 40) || label,
      // 观察到了模型但映射不到角色时留空（显示首字母），不要借 Harness 默认立绘；
      // 完全没有观察证据时才用宿主自己的兜底头像。
      character: oneLine(host.character, 24) || (observedModel ? '' : host.host),
      provider: oneLine(host.provider, 40),
      quotaSource: oneLine(host.quotaSource, 40) || oneLine(host.provider, 40),
      state: ['ok', 'low', 'exhausted'].includes(host.state) ? host.state : 'unknown',
      headroom: Number.isFinite(host.headroom) ? Math.max(0, Math.min(1, host.headroom)) : null,
      percent: Number.isFinite(host.headroom) ? Math.round(Math.max(0, Math.min(1, host.headroom)) * 100) : null,
      note: oneLine(host.note, 120),
      quotaReason: oneLine(host.quotaReason, 40) || (host.provider ? '额度暂不可用' : '未匹配额度源'),
      free: !!host.free,
      model: oneLine(host.model, 60),
      harnessModel: oneLine(host.harnessModel, 60),
      observedModel: oneLine(host.observedModel, 60),
      observedModelLabel: oneLine(host.observedModelLabel, 60) || '未知',
      observedModelSource: oneLine(host.observedModelSource, 40),
      observedAt: oneLine(host.observedAt, 40),
      observedCharacter: oneLine(host.observedCharacter, 24),
      costCny: Number.isFinite(host.costCny) ? host.costCny : null,
      amountLabel: oneLine(host.amountLabel, 12),
    });
  }
  return map;
}

function compareTickets(a, b) {
  const lane = (LANE_ORDER[a.lane] ?? 9) - (LANE_ORDER[b.lane] ?? 9);
  if (lane) return lane;
  if (!!b.needsHuman !== !!a.needsHuman) return b.needsHuman ? 1 : -1;
  return String(a.id).localeCompare(String(b.id), 'zh-CN');
}

/**
 * 花名册按角色去重：同一模型可以被多个 Harness 使用（DSH、ZCode 都跑 DeepSeek），
 * 合并成一张头像但保留 harnesses[]，悬停卡里逐个列出 Harness / 观察模型 / 额度源，
 * 既不会把同一模型画成好几张脸，也不会把两个工具的信息串成一个。
 */
function dedupeRoster(entries) {
  const groups = new Map();
  for (const entry of entries) {
    // 观察到了模型但映射不到角色（character 为空）时按 Harness 分开，不能把所有「未知」并成一张脸。
    const key = entry.character || 'host:' + entry.host;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }
  const out = [];
  for (const list of groups.values()) {
    // 同角色的主要宿主随稳定的 host ID 排列，不随前台或余额波动。
    const primary = { ...list[0], quota: { ...list[0].quota }, tickets: [] };
    const tickets = [];
    const seen = new Set();
    for (const entry of list) {
      for (const ticket of entry.tickets) {
        const key = itemKey(ticket);
        if (!seen.has(key)) tickets.push(ticket);
        seen.add(key);
      }
    }
    primary.tickets = tickets;
    primary.count = tickets.length;
    primary.extra = Math.max(0, tickets.length - 1);
    // 同模型多 Harness：头像可以共用，但每个 Harness 的观察模型/额度源/会话要各自保留。
    primary.harnesses = list.map((entry) => ({
      host: entry.host,
      harness: entry.harness || entry.host,
      harnessLabel: entry.harnessLabel || entry.label,
      harnessKind: entry.harnessKind || '',
      observedModel: entry.observedModel || '',
      observedModelLabel: entry.observedModelLabel || '未知',
      observedAt: entry.observedAt || '',
      quotaSource: entry.quotaSource || '',
      quotaSourceLabel: entry.quotaSourceLabel || entry.quotaSource || '',
      quotaSourceKind: entry.quotaSourceKind || null,
      session: entry.sessionLabel || entry.session || '',
      project: entry.project || '',
      state: entry.state,
      count: entry.count,
    }));
    primary.workingCount = tickets.length;
    out.push(primary);
  }
  return out;
}

/**
 * 值守条/面板只显示值得看的宿主：有活跃或待办工单、当前活动工具、最近 15 分钟有活动。
 * pm 默认宿主里永远带着 claude/中转站，这里靠过滤挡掉，不改 hosts.json。
 */
function activeHostSet(radar, now = Date.now(), extra = []) {
  const keep = new Set((Array.isArray(extra) ? extra : []).filter((host) => typeof host === 'string' && host));
  for (const item of radarItems(radar)) {
    if (!item.host) continue;
    if (ACTIVE_LANES.has(item.lane)) { keep.add(item.host); continue; }
    if (item.run && item.run.running) { keep.add(item.host); continue; }
    const at = Date.parse(item.lastActivityAt || '');
    if (Number.isFinite(at) && now - at >= 0 && now - at <= HOST_ACTIVE_MS) keep.add(item.host);
  }
  // 外部 Claude Code 会话本身就是「正在干活」的证据；只按最近真人输入放进来，不借用 ticket 泳道。
  for (const session of (radar && Array.isArray(radar.external) ? radar.external : [])) {
    if (!asObject(session) || !session.host) continue;
    const at = Date.parse(session.lastActivityAt || '');
    if (session.active || (Number.isFinite(at) && now - at >= 0 && now - at <= HOST_ACTIVE_MS)) keep.add(session.host);
  }
  return keep;
}

function filterHosts(radar, options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const keep = activeHostSet(radar, now, [options.currentHost, ...(Array.isArray(options.activeHosts) ? options.activeHosts : [])]);
  return (radar && Array.isArray(radar.hosts) ? radar.hosts : [])
    .filter((host) => asObject(host) && keep.has(host.host));
}

/** 只留已启用 provider 的宿主；provider 为空的条目也要挡掉 claude/中转站（旧板残留）。 */
function filterEnabledHosts(radar, enabledIds) {
  if (!radar || !Array.isArray(radar.hosts)) return radar;
  const ids = enabledIds instanceof Set ? enabledIds : new Set(Array.isArray(enabledIds) ? enabledIds : []);
  const relayEnabled = ids.has('relay') || ids.has('claude-oauth') || ids.has('claude');
  radar.hosts = radar.hosts.filter((host) => {
    if (host.provider) return ids.has(host.provider);
    if (host.host === 'zcode' && host.actualModel) return true;
    if (relayEnabled) return true;
    return !/claude|relay|中转站/i.test(`${host.host} ${host.character} ${host.label}`);
  });
  return radar;
}

function rateOf(rates, host) {
  const rate = rates && typeof rates === 'object' ? rates[host] : null;
  if (!rate || rate.kind !== 'window' || !(Number(rate.perHour) > 0)) return null;
  return Math.round(rate.perHour * 10) / 10;
}

/**
 * 值守条模型。entries 已按「在做 > 卡住 > 待验收 > 有额度的空闲 > 其他」排序；
 * collapsed 固定 3 个 + more.collapsed，expanded 最多 6 个 + more.expanded。
 */
function buildRail(options = {}) {
  const radar = asObject(options.radar) || {};
  const rates = asObject(options.rates) || {};
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  // 项目来源模式：locked = 用户锁定；auto = 跟随最近真实输入。缺省按 auto。
  const projectMode = options.projectMode === 'locked' ? 'locked' : 'auto';
  const projectLocked = projectMode === 'locked' || options.projectLocked === true;
  const hosts = hostFacts(radar);
  const items = radarItems(radar);
  const grouped = new Map();
  const takeTicket = (item) => {
    // 工单所在的泳道和最近写盘时间都不能证明进程正在执行。
    if (!item || !item.host || item.lane !== 'working' || !item.run?.running || item.run.stale) return;
    if (Number.isFinite(item.run.idleSec) && item.run.idleSec > 300) return;
    if (!grouped.has(item.host)) grouped.set(item.host, []);
    grouped.get(item.host).push(item);
  };
  for (const item of items) takeTicket(item);
  // Codex GPT 子会话等「有执行证据」的现场票：与 PM 票同一套芯片，不放宽其它宿主。
  for (const item of (Array.isArray(options.sessionTickets) ? options.sessionTickets : [])) takeTicket(item);
  for (const host of (options.runningHosts || [])) {
    if (typeof host === 'string' && host && !grouped.has(host)) grouped.set(host, []);
  }
  const projectName = oneLine(radar.project && radar.project.name, 80);
  const sourceLabels = asObject(options.sourceLabels) || {};
  const entries = [];
  for (const host of grouped.keys()) if (!hosts.has(host)) {
    hosts.set(host, {
      host, harness: host, label: host, harnessLabel: host, character: host, provider: '', quotaSource: '',
      state: 'unknown', headroom: null, percent: null, note: '', free: false, model: '', harnessModel: '',
      observedModel: '', observedModelLabel: '未知', observedModelSource: '', observedAt: '', observedCharacter: '',
      costCny: null, amountLabel: '',
    });
  }
  for (const [hostId, tickets] of grouped) {
    const host = hosts.get(hostId);
    tickets.sort(compareTickets);
    const first = tickets[0];
    const firstAt = Math.max(0, ...tickets.map((item) => Date.parse(item.lastActivityAt) || 0));
    const idleMinutes = firstAt ? Math.max(0, Math.round((now - firstAt) / 60000)) : null;

    const quotaSourceLabel = host.quotaSource
      ? (oneLine(sourceLabels[host.quotaSource], 40) || host.quotaSource) : '';
    const quotaSourceKind = sourceKindOf(options.sourceKinds, host.quotaSource);
    const hostKind = harnessRegistry.harnessKind(host.host);
    // 当前宿主的悬停卡必须与桌宠/面板的实时路由一致：PM radar 的 provider 只是配置默认，
    // 实际模型（如 ZCode · Kimi K3）matched 到 Kimi API 时，不能被旧的 zhipu 覆盖。
    const live = options.live && sameHost(options.live.host, host.host) ? options.live : null;
    const liveModel = live ? modelOnly(live.modelLabel) : '';
    const liveHasSource = !!(live?.providerId && !['unmatched', 'direct', 'external'].includes(live.quotaMode));
    const unbound = ['unmatched', 'direct', 'external'].includes(live?.quotaMode) || (live?.quotaMode === 'matched' && !liveHasSource);
    const effectiveSource = liveHasSource ? live.providerId : (unbound ? '' : host.quotaSource || '');
    const effectiveSourceLabel = liveHasSource
      ? (oneLine(live.sourceLabel, 40) || live.providerId)
      : (unbound ? '' : quotaSourceLabel);
    const effectiveSourceKind = liveHasSource
      ? (badgeKind(live.sourceKind) || sourceKindOf(options.sourceKinds, live.providerId))
      : (unbound ? null : quotaSourceKind);
    // 当前宿主的 Harness 行只写 registry 身份（ZCode），不再带 PM 的「（智谱 GLM）」旧模型。
    const effectiveHarnessLabel = live
      ? (oneLine(live.harnessLabel, 40) || hostKind.label || host.harnessLabel || host.label)
      : (host.harnessLabel || host.label || hostKind.label);
    const effectiveModelLabel = liveModel || host.observedModelLabel || '未知';
    // live 有模型标签时 id 必须来自同一份实时记录；拿不到 id 就留空，绝不再拼雷达旧 id。
    const effectiveObservedModel = live
      ? (liveModel ? (oneLine(live.modelId, 80) || '') : (host.observedModel || ''))
      : (host.observedModel || '');
    const missingQuota = unbound || !effectiveSource || (!liveHasSource && host.state === 'unknown' && !host.free);
    const liveQuotaFields = missingQuota ? { state: 'unknown', percent: null, amountLabel: '', availability: '' }
      : liveHasSource ? liveQuota(live) : null;
    const rate = effectiveSource && effectiveSource === host.quotaSource && liveQuotaFields?.state !== 'unknown'
      ? rateOf(rates, host.host) : null;
    const entry = {
      host: host.host,
      harness: host.harness || host.host,
      label: host.label,
      harnessLabel: effectiveHarnessLabel,
      // 排他/通用由共享注册表判定；渲染层只按这两个字段画徽标，不再自己维护宿主名单。
      harnessKind: hostKind.kind,
      character: host.character,
      project: first ? projectName : '',
      // 会话 / Harness / 观察模型 / 额度源分别取自己的证据。
      session: first ? oneLine(first.sessionLabel, 80) : '',
      sessionLabel: first ? oneLine(first.sessionLabel, 80) : '',
      sessionId: first ? oneLine(first.sessionId, 80) : '',
      parentSession: first ? oneLine(first.parentSession || first.parentSessionId || '', 80) : '',
      observedModel: effectiveObservedModel,
      observedModelLabel: effectiveModelLabel,
      observedModelSource: host.observedModelSource || '',
      observedAt: host.observedAt || '',
      harnessModel: host.harnessModel || host.model || '',
      quotaSource: effectiveSource,
      quotaSourceLabel: effectiveSourceLabel,
      quotaSourceKind: effectiveSourceKind,
      state: 'working',
      stateLabel: '执行中',
      recentActivity: true,
      recentActivityLabel: agoText(idleMinutes),
      count: tickets.length,
      extra: Math.max(0, tickets.length - 1),
      confirmCount: 0,
      pendingCount: 0,
      chip: first ? { id: first.id, source: first.source, title: oneLine(first.title, 100) } : null,
      worktree: first ? worktreeLabel(first.worktree) : '',
      lastActivityAt: firstAt ? iso(firstAt) : '',
      lastActivityLabel: agoText(idleMinutes),
      quota: {
        state: liveQuotaFields ? liveQuotaFields.state : (Number.isFinite(host.headroom) && host.headroom <= 0.01 ? 'exhausted' : host.state),
        percent: liveQuotaFields ? liveQuotaFields.percent : host.percent,
        headroom: liveQuotaFields
          ? (liveQuotaFields.percent === null ? null : liveQuotaFields.percent / 100)
          : host.headroom,
        free: liveQuotaFields ? false : host.free,
        note: liveQuotaFields ? '' : (host.quotaReason === '未绑定额度源' ? '' : host.note),
        availability: liveQuotaFields
          ? liveQuotaFields.availability
          : (host.state === 'unknown' && !host.free ? host.quotaReason || '未匹配额度源' : ''),
        model: effectiveObservedModel || '未知',
        modelLabel: effectiveModelLabel,
        observedModel: effectiveObservedModel,
        observedModelSource: host.observedModelSource || '',
        harnessModel: host.harnessModel || host.model || '',
        source: effectiveSource,
        sourceLabel: effectiveSourceLabel,
        sourceKind: effectiveSourceKind,
        ratePerHour: rate,
        rateLabel: rate === null ? '' : `↓${rate}%/h`,
        amountLabel: liveQuotaFields ? liveQuotaFields.amountLabel : (host.amountLabel || ''),
      },
      tickets: tickets.map((item) => ({
        id: item.id,
        source: item.source,
        title: oneLine(item.title, 40),
        lane: item.lane,
        laneLabel: laneLabel(item.lane),
        needsHuman: !!item.needsHuman,
        host: host.host,
        harness: host.host,
        hostLabel: host.label,
        harnessLabel: host.harnessLabel || host.label,
        character: host.character,
        project: projectName,
        session: oneLine(item.sessionLabel, 80),
        sessionLabel: oneLine(item.sessionLabel, 80),
        sessionId: oneLine(item.sessionId, 80),
        parentSession: oneLine(item.parentSession || item.parentSessionId || '', 80),
        observedModel: host.observedModel || '',
        observedModelLabel: host.observedModelLabel || '未知',
        quotaSource: host.quotaSource || '',
        quotaSourceLabel,
        worktree: worktreeLabel(item.worktree),
        lastActivityAt: item.lastActivityAt || '',
      })),
      workingCount: tickets.length,
      blockedCount: 0,
      reviewCount: 0,
    };
    entries.push(entry);
  }
  entries.sort((a, b) => a.host.localeCompare(b.host));
  const roster = dedupeRoster(entries);
  const relevantShown = roster.slice(0, COLLAPSED);
  return {
    generatedAt: radar.generatedAt || iso(now),
    project: asObject(radar.project) ? radar.project : { name: '', goal: '' },
    projectMode,
    projectLocked,
    entries,
    collapsed: entries.slice(0, COLLAPSED),
    expanded: entries.slice(0, EXPANDED),
    more: {
      collapsed: Math.max(0, entries.length - COLLAPSED),
      expanded: Math.max(0, entries.length - EXPANDED),
    },
    relevant: relevantShown,
    relevantMore: Math.max(0, roster.length - relevantShown.length),
    roster,
    rosterMore: 0,
    totals: {
      hosts: entries.length,
      working: entries.length,
      blocked: items.filter((item) => item.lane === 'blocked').length,
      confirm: items.filter((item) => item.lane === 'confirm').length,
      external: 0,
    },
  };
}

function laneLabel(lane) {
  return { working: '进行中', confirm: '等你确认', review: '待验收', blocked: '卡住', queued: '排队中', landed: '已落地' }[lane] || lane;
}

/* ---------- 事件与气泡 ---------- */

function itemMap(radar) {
  const map = new Map();
  for (const item of radarItems(radar)) map.set(itemKey(item), item);
  return map;
}

function hostOf(item) {
  return item && typeof item.host === 'string' ? item.host : '';
}

function quotaEvents(prev, next) {
  const events = [];
  const before = new Map();
  for (const host of (prev && Array.isArray(prev.hosts) ? prev.hosts : [])) {
    if (asObject(host) && host.host) before.set(host.host, host);
  }
  for (const host of (next && Array.isArray(next.hosts) ? next.hosts : [])) {
    if (!asObject(host) || !host.host) continue;
    const old = before.get(host.host);
    if (!old) continue;
    const from = QUOTA_RANK[old.state] ?? 3;
    const to = QUOTA_RANK[host.state] ?? 3;
    if (to === 3 || to === from || (to < from && from !== 3)) continue;
    const providerId = host.provider || '';
    if (!providerId || old.provider !== providerId) continue;
    const percent = Number.isFinite(host.percent) ? host.percent : null;
    const bucket = percent === null ? 'na' : Math.floor(percent / 10) * 10;
    const label = oneLine(host.label, 40) || host.host;
    events.push({
      type: 'quota',
      id: host.host,
      source: 'quota',
      providerId,
      quotaState: host.state,
      host: host.host,
      character: host.character || '',
      hostLabel: label,
      // 额度提醒必须带来源（「Claude · 中转站余额不足」），不能只写「没额度了」。
      text: percent === null ? `${label} · 额度状态变了` : `${label} · 额度剩 ${percent}%`,
      dedupeKey: `quota:${providerId}:${host.host}:${host.state}:${bucket}`,
      at: next.generatedAt || '',
    });
  }
  return events;
}

/**
 * 收集本轮该提醒的事件：雷达跃迁 + confirm 新增 + 3 小时无动作 + 租约过期 + 额度变差。
 * 每条事件都尽量带上 host/character，气泡才能挂在对应角色头上。
 */
function collectEvents({ prev, next } = {}) {
  const items = itemMap(next);
  const events = [];
  const keys = new Set();
  if (!asObject(prev)) return [];
  const push = (event) => {
    if (!event || !event.dedupeKey) return;
    const key = JSON.stringify([event.source, event.dedupeKey]);
    if (keys.has(key)) return;
    keys.add(key);
    events.push(event);
  };
  for (const event of diffRadar(prev, next, { scopeBySource: true })) {
    const item = items.get(`${event.source}:${event.id}`);
    push({
      ...event,
      host: hostOf(item),
      hostLabel: item ? oneLine(item.hostLabel, 40) : '',
      character: item ? item.character : '',
      needsHuman: !!(item && item.needsHuman),
      gap: oneLine(item && (item.gap || item.blockedReason), 120),
    });
  }
  // confirm 泳道在 diffRadar 里只做聚合；值守条要的是「哪个角色完成了」，逐条补。
  // 首帧没有对比基线，21 条历史待确认不能一次全弹，直接跳过。
  const before = new Set();
  for (const lane of (Array.isArray(prev.lanes) ? prev.lanes : [])) {
    if (!lane || lane.key !== 'confirm') continue;
    for (const item of (Array.isArray(lane.items) ? lane.items : [])) if (asObject(item)) before.add(itemKey(item));
  }
  for (const item of items.values()) {
    if (item.lane !== 'confirm' || before.has(itemKey(item))) continue;
    push({
      type: 'submitted',
      id: item.id,
      source: item.source,
      title: item.title,
      gap: oneLine(item.gap, 120),
      deliverable: oneLine(item.deliverable, 160),
      host: hostOf(item),
      hostLabel: oneLine(item.hostLabel, 40),
      character: item.character || '',
      needsHuman: true,
      fromLane: '',
      toLane: 'confirm',
      at: next && next.generatedAt || '',
      dedupeKey: `${item.id}:->confirm:${item.head || ''}:${oneLine(item.gap, 120)}`,
    });
  }
  const previousItems = itemMap(prev);
  for (const item of items.values()) {
    if (item.lane === 'landed') continue;
    const old = previousItems.get(itemKey(item));
    if (item.lane === 'working' && item.idleMinutes > STUCK_IDLE_MINUTES
      && old?.lane === 'working' && Number.isFinite(old.idleMinutes) && old.idleMinutes <= STUCK_IDLE_MINUTES) {
      push({
        type: 'stale',
        id: item.id,
        source: item.source,
        title: item.title,
        gap: oneLine(item.gap || item.blockedReason, 120),
        host: hostOf(item),
        hostLabel: oneLine(item.hostLabel, 40),
        character: item.character || '',
        at: next && next.generatedAt || '',
        dedupeKey: `${item.id}:stale:${item.lastActivityAt || item.head || ''}`,
      });
    }
    // 租约过期只对进行中/排队项有意义；待确认的历史票挂这个提醒是噪音。
    if ((item.lane === 'working' || item.lane === 'queued') && item.leaseExpired && old && !old.leaseExpired) {
      push({
        type: 'lease-expired',
        id: item.id,
        source: item.source,
        title: item.title,
        gap: oneLine(item.gap || item.blockedReason, 120),
        host: hostOf(item),
        hostLabel: oneLine(item.hostLabel, 40),
        character: item.character || '',
        at: next && next.generatedAt || '',
        dedupeKey: `${item.id}:lease:${item.head || ''}`,
      });
    }
  }
  for (const event of quotaEvents(prev, next)) push(event);
  return events;
}

function bubbleText(event) {
  const type = event && event.type;
  const id = oneLine(event && event.id, 16);
  if (type === 'submitted') return bubbleLine(event && event.gap ? `${id} 验收有缺口` : `${id} 完成，等你确认`);
  if (type === 'landed') return bubbleLine(`${id} 已合入 main`);
  if (type === 'stale') return bubbleLine(`${id} 3 小时没更新，可能卡住`);
  if (type === 'lease-expired') return bubbleLine(`${id} 认领已过期，可能卡住`);
  if (type === 'blocked') return bubbleLine(event && event.gap ? `${id} ${oneLine(event.gap, 20)}` : `${id} 可能卡住`);
  if (type === 'quota') return bubbleLine(event.text || '额度状态变了');
  if (type === 'recovered') return bubbleLine(`${id} 又动起来了`);
  return bubbleLine(event && (event.text || event.title) || '有新进展');
}

function emptyLedger() {
  return { version: 1, seen: {}, bubbles: {} };
}

function normalizeLedger(raw) {
  const source = asObject(raw);
  const seen = asObject(source && source.seen) || {};
  const bubbles = asObject(source && source.bubbles) || {};
  return { version: 1, seen: { ...seen }, bubbles: { ...bubbles } };
}

function pruneLedger(ledger, now = Date.now(), keepMs = LEDGER_KEEP_MS) {
  const out = normalizeLedger(ledger);
  for (const [key, at] of Object.entries(out.seen)) {
    if (!(Date.parse(at) >= now - keepMs)) delete out.seen[key];
  }
  for (const [key, at] of Object.entries(out.bubbles)) {
    if (!(Date.parse(at) >= now - keepMs)) delete out.bubbles[key];
  }
  return out;
}

function bubblePriority(event) {
  if (event.type === 'submitted' && !event.needsHuman) return Infinity;
  if (event.type === 'quota' && event.quotaState !== 'exhausted') return Infinity;
  return EVENT_PRIORITY[event.type] ?? Infinity;
}

/**
 * 每轮最多出一条。所有候选先记账，再按优先级决定实际投递。
 * 没有可见头像、静默、其余并发项都不排队，也不占用提醒冷却。
 */
function planBubbles(options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const ledger = pruneLedger(options.ledger, now);
  const visible = options.visibleHosts;
  const valid = (host) => !visible || visible.has(host);
  const active = options.quiet ? [] : activeBubbles(options.active, now).filter((bubble) => valid(bubble.host)).slice(0, MAX_GLOBAL);
  const ttl = options.ttlMs ?? BUBBLE_MS;
  const root = options.project ? path.resolve(options.project) : '';
  const scope = process.platform === 'win32' ? root.toLowerCase() : root;
  const candidates = [];
  for (const event of options.events || []) {
    if (!event || !event.host || !event.dedupeKey) continue;
    const key = JSON.stringify([scope, event.source || '', event.dedupeKey]);
    const last = ledger.seen[key];
    ledger.seen[key] = iso(now);
    if (last && now - Date.parse(last) < BUBBLE_DEDUPE_MS) continue;
    const priority = bubblePriority(event);
    if (Number.isFinite(priority) && !options.quiet) candidates.push({ event, key, priority });
  }
  candidates.sort((a, b) => a.priority - b.priority
    || Number(b.event.host === options.currentHost) - Number(a.event.host === options.currentHost));
  for (const { event, key, priority } of candidates) {
    if (active.length && active[0].priority <= priority) continue;
    if (!options.toast && !valid(event.host)) continue;
    const channel = options.deliver ? options.deliver(event) : 'bubble';
    if (channel === 'toast') return { added: [], active, ledger, toast: event };
    if (channel !== 'bubble') continue;
    const gap = oneLine(event.gap, 120);
    const confirm = event.type === 'submitted';
    const bubble = {
      key,
      host: event.host,
      hostLabel: oneLine(event.hostLabel, 40),
      project: root,
      projectName: oneLine(options.projectName, 80),
      character: event.character || '',
      kind: event.type,
      priority,
      // 点气泡打开驾驶舱时直接落到对应泳道（确认类落在「等你确认」）。
      lane: event.type === 'submitted' ? 'confirm' : oneLine(event.toLane, 20),
      itemId: event.type === 'quota' ? '' : oneLine(event.id, 40),
      source: event.source || '',
      providerId: event.providerId || '',
      text: bubbleText(event),
      title: oneLine(event.type === 'quota' ? event.providerLabel
        : (gap && (event.type === 'submitted' || event.type === 'blocked') ? `${event.id} ${gap}` : event.title), 80),
      label: confirm ? (gap ? '验收有缺口' : '等你确认')
        : { blocked: '需要处理', 'lease-expired': '认领已过期', stale: '可能卡住',
          submitted: '等你确认', quota: '额度已用完' }[event.type],
      hint: event.type === 'quota' ? '点开额度设置' : confirm ? '点开项目进度，在「等你确认」里通过或标有问题' : '点开项目进度查看',
      createdAt: now,
      expiresAt: now + ttl,
    };
    ledger.bubbles[key] = iso(now);
    return { added: [bubble], active: [bubble], ledger };
  }
  return { added: [], active, ledger };
}

/** 把已经过期的气泡过滤掉（渲染端也做，但主进程要能算出活跃数量）。 */
function activeBubbles(list, now = Date.now()) {
  return (Array.isArray(list) ? list : []).filter((bubble) => asObject(bubble) && bubble.expiresAt > now);
}

/* ---------- 事件台账（去重 / 冷却） ---------- */

function eventLedgerPath(dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return '';
  return path.join(dir, EVENT_FILE);
}

async function readEventLedger(dir) {
  const file = eventLedgerPath(dir);
  if (!file) return emptyLedger();
  try {
    const info = await fsp.stat(file);
    if (!info.isFile() || info.size > 512 * 1024) return emptyLedger();
    return normalizeLedger(JSON.parse(await fsp.readFile(file, 'utf8')));
  } catch {
    return emptyLedger();
  }
}

async function writeEventLedger(dir, ledger) {
  const file = eventLedgerPath(dir);
  if (!file) return false;
  try {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    await fsp.writeFile(tmp, JSON.stringify(normalizeLedger(ledger), null, 2), 'utf8');
    await fsp.rename(tmp, file);
    return true;
  } catch {
    return false;
  }
}

function readEventLedgerSync(dir) {
  const file = eventLedgerPath(dir);
  if (!file) return emptyLedger();
  try {
    const info = fs.statSync(file);
    if (!info.isFile() || info.size > 512 * 1024) return emptyLedger();
    return normalizeLedger(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return emptyLedger();
  }
}

module.exports = {
  COLLAPSED,
  EXPANDED,
  TEXT_MAX,
  BUBBLE_MS,
  BUBBLE_DEDUPE_MS,
  MAX_GLOBAL,
  EVENT_FILE,
  buildRail,
  activeHostSet,
  filterHosts,
  filterEnabledHosts,
  collectEvents,
  bubbleText,
  bubbleLine,
  planBubbles,
  activeBubbles,
  pruneLedger,
  emptyLedger,
  normalizeLedger,
  eventLedgerPath,
  readEventLedger,
  writeEventLedger,
  readEventLedgerSync,
  radarItems,
};
