'use strict';

/*
 * 需要用户处理的项目管理 / 交接气泡口径（纯函数，m-main）。
 *
 * PM 生产端（project-team-pm）只写 kind + 一两行 bullet；桌宠消费端负责把
 * 它们翻成「一条中文标题 + 具体事项 + 去哪里操作 + 有效回复或按钮」。
 *
 * 约束：
 *   - 不把 sponsor-gate / deliverable-ready / ask-sponsor / decision-escalation
 *     等内部状态名写进用户能看到的文字。
 *   - 同一段文字不重复出现在标题和正文。
 *   - 老文件（没有 ai-pet-handoff meta）、未知 kind、长中文都退回安全文案。
 *   - 只读：不写 .team/**，不调用 team CLI。
 */

const fs = require('node:fs');
const path = require('node:path');

const MAX_ITEMS = 3;
const ITEM_MAX = 44;
const DETAIL_MAX = 128;

/** PM 的 interrupt / gate 键 → 用户能懂的动作。未知键直接丢掉，不露英文。 */
const INTERRUPT_LABELS = Object.freeze({
  'plan-confirm': '计划待确认',
  plan: '计划待确认',
  'decision-escalation': '需要你拍板',
  'ask-sponsor': '需要你拍板',
  'out-of-scope': '范围待拍板',
  'add-requirement': '新增需求待拍板',
  irreversible: '不可逆操作待确认',
  'goal-conflict': '目标冲突待拍板',
  'acceptance-gap': '验收有缺口',
});

const INTERNAL_KINDS = new Set([
  'sponsor-gate', 'deliverable-ready', 'returned', 'return',
  'progress', 'sponsor', 'handoff',
]);

const INTERNAL_STATUS = /\b(done|for-review|in-progress|working|ready|blocked|failed|ended|canceled|cancelled|pending|open|assigned)\b/i;

function oneLine(value, max) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : text;
}

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function readJson(file) {
  try {
    const info = fs.statSync(file);
    if (!info.isFile() || info.size > 2 * 1024 * 1024) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function readText(file) {
  try {
    const info = fs.statSync(file);
    if (!info.isFile() || info.size > 128 * 1024) return '';
    return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  } catch {
    return '';
  }
}

/** 项目模块/工单目录：把 m-xxx 换成人看的标题，并取最近一次报告的缺口。 */
function projectCatalog(repoRoot) {
  const root = typeof repoRoot === 'string' && path.isAbsolute(repoRoot) ? repoRoot : '';
  const modules = new Map();
  const tickets = new Map();
  if (!root) return { modules, tickets };
  const team = path.join(root, '.team');
  const mods = asObject(readJson(path.join(team, 'modules.json')));
  for (const raw of (mods && Array.isArray(mods.modules) ? mods.modules : [])) {
    const m = asObject(raw);
    if (!m || !m.id) continue;
    modules.set(String(m.id), m);
  }
  const store = asObject(readJson(path.join(team, 'tickets.json')));
  for (const raw of (store && Array.isArray(store.tickets) ? store.tickets : [])) {
    const t = asObject(raw);
    if (!t || !t.id) continue;
    tickets.set(String(t.id), t);
  }
  return { modules, tickets };
}

function lastReportGap(ticket) {
  const reports = ticket && Array.isArray(ticket.reports) ? ticket.reports : [];
  for (let i = reports.length - 1; i >= 0; i -= 1) {
    const report = asObject(reports[i]);
    if (report && oneLine(report.gap, 200)) return oneLine(report.gap, 200);
  }
  return '';
}

function moduleFacts(id, catalog) {
  const key = String(id || '').trim();
  if (!key) return null;
  const mod = catalog.modules.get(key) || null;
  const ticket = mod && mod.ticketId ? catalog.tickets.get(String(mod.ticketId)) : null;
  return {
    id: key,
    title: oneLine((mod && (mod.title || mod.sessionLabel)) || (ticket && ticket.title), 80) || key,
    deliverable: oneLine((mod && mod.deliverable) || (ticket && ticket.goal), 160),
    gap: oneLine((mod && mod.gap) || lastReportGap(ticket), 160),
    ticketId: oneLine((mod && mod.ticketId) || (ticket && ticket.id), 40),
  };
}

/** 交接文件正文里的 bullet：`- key: 事项`、`- m-xxx done 交付物`、`- 事项`。 */
function bulletLines(file) {
  const body = readText(file);
  if (!body) return [];
  return body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^[-*]\s+/.test(line))
    .map((line) => line.replace(/^[-*]\s+/, '').trim())
    .filter(Boolean);
}

function parseBullet(line, kind, catalog) {
  const text = String(line || '').trim();
  if (!text) return null;
  if (kind === 'deliverable-ready') {
    // `m-release-aipet-github done 验证干净基础……`
    const m = /^([A-Za-z][\w.-]*)\s+(?:done|for-review|in-progress|working|ready|blocked|failed|ended|canceled|cancelled)?\s*(.*)$/.exec(text);
    if (m && /^[mM]-|^[A-Za-z]+-/.test(m[1])) {
      const facts = moduleFacts(m[1], catalog);
      const detail = oneLine(m[2], ITEM_MAX) || (facts && facts.deliverable) || '';
      return {
        id: facts ? facts.id : oneLine(m[1], 40),
        title: (facts && facts.title) || oneLine(m[1], 80),
        detail,
        gap: (facts && facts.gap) || '',
        ticketId: (facts && facts.ticketId) || '',
        known: !!(facts && catalog.modules.has(facts.id)),
      };
    }
    return { id: '', title: oneLine(text.replace(INTERNAL_STATUS, '').trim(), 80), detail: '', gap: '' };
  }
  // sponsor-gate 的 `plan-confirm: 确认一次计划` / `decision-escalation: ……`
  const keyed = /^([a-z][a-z0-9-]*)\s*:\s*(.+)$/i.exec(text);
  if (keyed) {
    const key = keyed[1].toLowerCase();
    const label = INTERRUPT_LABELS[key] || '';
    return { id: '', title: oneLine(keyed[2], ITEM_MAX), detail: '', label, gap: '' };
  }
  return { id: '', title: oneLine(text, ITEM_MAX), detail: '', label: '', gap: '' };
}

function sponsorItems(file, kind, catalog) {
  const items = [];
  const seen = new Set();
  for (const line of bulletLines(file)) {
    const item = parseBullet(line, kind, catalog);
    if (!item || !item.title) continue;
    const key = `${item.title}|${item.detail}`.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(item);
    if (items.length >= MAX_ITEMS) break;
  }
  return items;
}

function meaningfulName(value) {
  const text = oneLine(value, 80);
  if (!text) return '';
  if (INTERNAL_KINDS.has(text.toLowerCase())) return '';
  return text;
}

function moduleLabel(meta, items, kind) {
  const explicit = meaningfulName(meta && meta.module);
  if (explicit) return explicit;
  const engage = meaningfulName(meta && meta.engageId);
  if (engage) return engage;
  if (kind === 'deliverable-ready' && items.length && items[0].known) return items[0].title;
  return kind === 'deliverable-ready' ? '项目进度' : '项目管理';
}

function gapOf(meta, items) {
  const explicit = oneLine(meta && meta.gap, 160);
  if (explicit) return explicit;
  for (const item of items) if (item.gap) return item.gap;
  return '';
}

/** 用户能照着做的动作；不写 CLI 参数，也不写 ask-sponsor。 */
function actionOf(meta, kind) {
  if (kind === 'deliverable-ready') {
    if (meta.managerTarget) return '点「去验收」打开管理员会话。';
    return '在「项目进度 → 等你确认」点「通过」，或点「有问题」并填一行原因。';
  }
  if (kind === 'returned') return '外包已经交回，下一步在 PM 会话处理交回回执。';
  const gate = String((meta && meta.gate) || '').trim().toLowerCase();
  if (gate === 'plan' || gate === 'confirm-plan') {
    return '回 PM 会话回复「可以」开始；要改就说明要改的地方。';
  }
  if (gate === 'ask-sponsor' || gate === 'ask') {
    return '回 PM 会话回复「批准」或「不批准」，并说明原因。';
  }
  return '回 PM 会话回复「可以」，或说明要改的地方。';
}

function titleOf(meta, kind, gap) {
  if (kind === 'returned') return '外包已交回';
  if (kind === 'deliverable-ready') return gap ? '验收有缺口' : '交付物等你验收';
  const gate = String((meta && meta.gate) || '').trim().toLowerCase();
  if (gate === 'plan' || gate === 'confirm-plan') return '计划需要你确认';
  if (gate === 'ask-sponsor' || gate === 'ask') return '有件事需要你拍板';
  return '需要你确认';
}

function detailOf(items, gap, action) {
  const parts = [];
  if (gap) {
    // 验收缺口比模块名更该占版面：先让人看懂差什么，再重复模块标题。
    parts.push(`缺口：${oneLine(gap, 72)}`);
  } else if (items.length) {
    const more = items.length > 1 ? ` 等 ${items.length} 项` : '';
    const subject = items[0].known === false && items[0].detail ? items[0].detail : items[0].title;
    parts.push(oneLine(`${subject}${more}`, ITEM_MAX));
  }
  if (!parts.length) parts.push('具体事项见 PM 会话或项目进度');
  // 先保证「去哪里操作」完整，再用剩余长度放事项；气泡不滚动，长中文在事项里截断。
  const room = Math.max(24, DETAIL_MAX - Array.from(action).length - 2);
  return `${oneLine(parts.join('；'), room)} ${action}`;
}

/**
 * 一个交接时刻的用户口径。
 *
 * @param {{ file?: string, meta?: object, kind?: string, repoRoot?: string, ask?: string, goal?: string }} input
 */
function sponsorPrompt(input = {}) {
  const meta = asObject(input.meta) || {};
  const kind = String(input.kind || '').trim().toLowerCase();
  const catalog = projectCatalog(input.repoRoot || '');
  const items = sponsorItems(input.file, kind, catalog);
  if (kind === 'returned') {
    const id = oneLine(meta.engageId, 40);
    const own = meaningfulName(meta.module);
    const label = id ? (own ? `${own} · ${id} 已交回` : `${id} 已交回`) : '外包已交回';
    items.unshift({ id, title: label, detail: '', label: '', gap: '' });
  }
  const gap = gapOf(meta, items);
  const askText = oneLine(meta.ask, ITEM_MAX);
  if (askText && !items.some((item) => item.title === askText)) {
    items.unshift({ id: '', title: askText, detail: '', label: '', gap: '' });
  }
  const module = moduleLabel(meta, items, kind);
  // PM 的 sponsor-gate 文件 meta 里通常没有 gate，真实动作写在 bullet 的键上。
  const itemLabels = new Set(items.map((item) => item.label).filter(Boolean));
  const gate = String(meta.gate || '').trim().toLowerCase()
    || (itemLabels.has('计划待确认') ? 'plan' : itemLabels.has('需要你拍板') ? 'ask' : '');
  const actionMeta = { ...meta, gate };
  const action = actionOf(actionMeta, kind);
  const title = titleOf(actionMeta, kind, gap);
  const detail = detailOf(items, gap, action);
  return {
    kind,
    module,
    target: module,
    title,
    heading: title,
    detail,
    items,
    gap,
    action,
    where: action,
    canOpenPanel: kind === 'deliverable-ready' && !!input.repoRoot,
    reply: kind === 'sponsor-gate' ? '可以' : '',
  };
}

/** 通知中心/系统 toast 的一行：标题说清是什么事，正文给具体事项 + 去哪里。 */
function notificationCopy(prompt) {
  const subject = prompt.items.length ? prompt.items[0].title : prompt.module;
  const shortAction = prompt.kind === 'deliverable-ready'
    ? (prompt.managerTarget ? '去管理员会话验收' : '去项目进度验收')
    : prompt.kind === 'returned'
      ? '在 PM 会话处理交回'
      : '回 PM 会话确认';
  return {
    title: prompt.title,
    body: oneLine(`${prompt.gap ? `缺口：${prompt.gap}；` : ''}${subject} · ${shortAction}`, 120),
  };
}

module.exports = {
  MAX_ITEMS,
  ITEM_MAX,
  INTERRUPT_LABELS,
  oneLine,
  projectCatalog,
  moduleFacts,
  sponsorItems,
  sponsorPrompt,
  notificationCopy,
};
