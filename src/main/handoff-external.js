'use strict';
/**
 * Detect handoff files written outside the pet's own runHandoff job
 * (e.g. project-team-pm adapters/aipet/handoff.mjs --live → ~/.handoff/latest.txt).
 *
 * Boundary: announce + copy takeover + write return receipt (HANDOFF-RETURN / RETURNED.md).
 * Do NOT write engagements.json / board / ticket state — pm consumes the receipt.
 * Progress truth stays in project-team-pm (`team status --json`).
 *
 * Announce only sponsor moments, from the ai-pet-handoff marker kind:
 *   sponsor-gate — confirm a plan, or answer ask-sponsor
 *   deliverable-ready — a module deliverable can be accepted
 *   returned — the outsource slice came back (legacy kind "return" counts)
 * Heartbeats with no kind, and any other kind, stay quiet.
 * The same engage + kind is announced once.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('node:crypto');
const pmPrompts = require('./pm-prompts');

const LATEST = path.join(os.homedir(), '.handoff', 'latest.txt');
const CACHE = path.join(os.homedir(), '.handoff', 'cache');

/**
 * @param {{ file?: string, at?: number } | null} latest
 * @param {{ lastAt: number, busy: boolean, selfWriteUntil?: number, now?: number }} state
 */
function shouldAnnounce(latest, state) {
  if (!latest || !latest.file || !latest.at) return false;
  if (state.busy) return false;
  if (latest.at <= (state.lastAt || 0)) return false;
  const now = state.now != null ? state.now : Date.now();
  if (state.selfWriteUntil && now < state.selfWriteUntil) return false;
  return true;
}

function sanitize(name) {
  return String(name || 'engage')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .slice(0, 60);
}

// Accept only the explicitly bound manager host and identity, never the worker's host.
function managerTargetOf(value) {
  if (value?.host !== 'codex' || typeof value.sessionId !== 'string'
    || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value.sessionId)) return null;
  return { host: 'codex', sessionId: value.sessionId.toLowerCase() };
}

/** Guess sponsor repo from briefPath (`…/.team/engagements/E-xxx/BRIEF.md`). */
function repoRootFromBrief(briefPath) {
  if (!briefPath) return '';
  const abs = path.resolve(String(briefPath).replace(/\//g, path.sep));
  const parts = abs.split(path.sep);
  const idx = parts.lastIndexOf('.team');
  if (idx > 0) return parts.slice(0, idx).join(path.sep);
  return '';
}

/**
 * Read host / engageId / takeover from HANDOFF meta written by project-team-pm.
 * Falls back to blockquote `host=` then 'cursor' for legacy files.
 */
function metaFromHandoff(file) {
  const empty = { host: '', engageId: '', briefPath: '', takeover: '', kind: '', returned: false, module: '', gate: '', ask: '', gap: '', ticketId: '', repo: '' };
  if (!file) return empty;
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(24576);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      const head = buf.toString('utf8', 0, n);
      const m = /<!--\s*ai-pet-handoff:(.+?)\s*-->/.exec(head);
      if (m) {
        const j = JSON.parse(m[1]);
        return {
          host: String(j.host || '').trim(),
          engageId: String(j.engageId || '').trim(),
          briefPath: String(j.briefPath || '').trim(),
          takeover: String(j.takeover || '').trim(),
          kind: String(j.kind || '').trim(),
          returned: !!j.returned,
          module: String(j.module || j.moduleName || '').trim(),
          gate: String(j.gate || '').trim(),
          ask: String(j.ask || j.action || '').trim(),
          gap: String(j.gap || '').trim(),
          ticketId: String(j.ticketId || '').trim(),
          repo: String(j.repo || j.repoRoot || '').trim(),
          managerTarget: managerTargetOf(j.managerTarget),
        };
      }
      const hq = />.*\bhost=([^\s·]+)/i.exec(head);
      if (hq) return { ...empty, host: hq[1].trim() };
    } finally {
      fs.closeSync(fd);
    }
  } catch (_) {
    /* legacy / unreadable */
  }
  return empty;
}

/**
 * Write return receipt only (IPC + optional repo RETURNED.md).
 * Never mutates engagements.json — project-team-pm consumes the marker.
 *
 * @param {{ engageId: string, repoRoot?: string, host?: string }} opts
 * @returns {{ handoffFile: string, latestPath: string, returnedMarker: string|null, engageId: string, nextSteps: string[] }}
 */
function writeReturnReceipt({ engageId, repoRoot = '', host = '', home = '' } = {}) {
  const id = String(engageId || '').trim();
  if (!id) throw new Error('writeReturnReceipt: engageId required');
  const base = home ? path.resolve(home) : os.homedir();
  const cache = path.join(base, '.handoff', 'cache');
  const latest = path.join(base, '.handoff', 'latest.txt');
  fs.mkdirSync(cache, { recursive: true });
  fs.mkdirSync(path.dirname(latest), { recursive: true });
  const sid = sanitize(id);
  const target = path.join(cache, `HANDOFF-RETURN-${sid}.md`);
  const next = [`team engage deliver --id ${id}`, `team engage in --id ${id}`];
  const root = repoRoot && path.isAbsolute(repoRoot) ? repoRoot : '';
  const meta = {
    host: host || '',
    engageId: id,
    kind: 'return',
    returned: true,
    source: 'ai-pet',
  };
  const body = [
    `# HANDOFF — return ${id}`,
    '',
    `<!-- ai-pet-handoff:${JSON.stringify(meta)} -->`,
    root ? `<!-- ai-pet-project:${JSON.stringify({ root })} -->` : '',
    '',
    `> ai-pet engage return · id=${id} · **已交回**`,
    '',
    '外包切片已交回（桌宠写回执）。发包方控制面将消费 `.team/engagements/<id>/RETURNED.md`，或执行：',
    '',
    '```',
    ...next,
    '```',
    '',
  ]
    .filter((line, i, arr) => !(line === '' && arr[i - 1] === ''))
    .join('\n');
  fs.writeFileSync(target, body, 'utf8');
  fs.appendFileSync(latest, `${target}${os.EOL}`, 'utf8');

  let returnedMarker = null;
  if (root) {
    const dir = path.join(root, '.team', 'engagements', sid);
    fs.mkdirSync(dir, { recursive: true });
    returnedMarker = path.join(dir, 'RETURNED.md');
    fs.writeFileSync(
      returnedMarker,
      [
        `# 已交回 · ${id}`,
        '',
        `at: ${new Date().toISOString()}`,
        'source: ai-pet',
        '',
        '下一步：',
        '',
        '```',
        ...next,
        '```',
        '',
      ].join('\n'),
      'utf8',
    );
  }
  return {
    handoffFile: target,
    latestPath: latest,
    returnedMarker,
    engageId: id,
    nextSteps: next,
  };
}

function shownHandoffText(goal, meta, isReturn) {
  const text = String(goal || '').replace(/\s*→\s*[A-Za-z][\w.-]*\s*$/u, '').replace(/^return\s+/i, '').trim();
  if (!isReturn) return text;
  const id = meta && String(meta.engageId || '').trim();
  return id ? `${id} 已交回` : (text ? `${text} 已交回` : '已交回');
}

/** sponsor-gate | deliverable-ready | returned, or '' when this file is not a sponsor moment. */
function sponsorKind(meta, file) {
  const kind = String(meta && meta.kind || '').trim();
  if (kind === 'returned' || kind === 'return' || (meta && meta.returned)) return 'returned';
  if (kind === 'sponsor-gate' || kind === 'deliverable-ready') return kind;
  if (!kind && /RETURN/i.test(path.basename(file || ''))) return 'returned';
  return '';
}

/**
 * Bubble / toast copy: one Chinese title, the concrete item, and where to act.
 * The actual parsing of PM bullets lives in pm-prompts.js so the same wording
 * serves the pet bubble, the toast, and the inbox row.
 */
function sponsorPresentation(meta, goal, kind, file = '', repoRoot = '') {
  const prompt = pmPrompts.sponsorPrompt({ file, meta, kind, repoRoot });
  return {
    module: prompt.module,
    title: prompt.title,
    heading: prompt.heading,
    detail: prompt.detail,
    target: kind === 'returned' ? '已交回' : prompt.target,
    action: prompt.action,
    where: prompt.where,
    reply: prompt.reply,
    canOpenPanel: prompt.canOpenPanel,
    items: prompt.items,
    gap: prompt.gap,
    managerTarget: kind === 'deliverable-ready' ? meta.managerTarget : null,
  };
}

function viewFromLatest(latest, goalOf, opts = {}) {
  const goal = (typeof goalOf === 'function' ? goalOf(latest.file) : '') || path.basename(latest.file, '.md');
  const meta = metaFromHandoff(latest.file);
  const kind = sponsorKind(meta, latest.file);
  const isReturn = kind === 'returned';
  const repoRoot = (kind === 'deliverable-ready' && meta.repo) || opts.repoRoot
    || repoRootFromBrief(meta.briefPath) || meta.repo || '';
  const presented = kind ? sponsorPresentation(meta, goal, kind, latest.file, repoRoot) : null;
  const sourceTicket = meta.ticketId || (presented?.items.length === 1 ? presented.items[0].ticketId : '');
  const acceptance = kind === 'deliverable-ready' ? {
    root: repoRoot,
    managerTarget: meta.managerTarget || null,
    ticketId: /^T-\d+$/i.test(sourceTicket || '') ? sourceTicket.toUpperCase() : '',
  } : null;
  return {
    id: `ext-${latest.at}`,
    target: presented ? presented.target : '外部交接',
    heading: presented ? presented.heading : '收到交接文件',
    detail: presented ? presented.detail : shownHandoffText(goal, meta, false),
    project: '',
    step: 4,
    steps: ['ok', 'ok', 'ok', 'ok'],
    done: true,
    cancelled: false,
    failed: false,
    manualSource: false,
    // sponsor 时刻只是通知，复制接手提示词对它没有意义；普通外部交接仍可复制
    canCopy: !kind,
    progress: undefined,
    autoCloseMs: 20000,
    external: true,
    file: latest.file,
    host: meta.host,
    engageId: meta.engageId || '',
    returned: isReturn,
    canMarkReturned: !isReturn && !!meta.engageId,
    repoRoot,
    sponsorKind: kind,
    acceptance,
    module: presented ? presented.module : '',
    action: presented ? presented.action : '',
    where: presented ? presented.where : '',
    reply: presented ? presented.reply : '',
    canOpenPanel: !!(presented && presented.canOpenPanel && repoRoot),
    items: presented ? presented.items : [],
    gap: presented ? presented.gap : '',
  };
}

/**
 * 交回回执视图：纯回执，不再提供复制接手提示词（canCopy=false），
 * 侧边因无可点动作而不露，点气泡即收起。
 *
 * @param {{ job?: object, receipt?: object, repoRoot?: string }} opts
 */
function returnedView({ job = {}, receipt = {}, repoRoot = '' } = {}) {
  return {
    id: job.id,
    target: '已交回',
    heading: '已写交回回执',
    detail: receipt.returnedMarker
      ? `${job.engageId} 已交回，PM 会收到交回回执。`
      : `${job.engageId} 已交回；没找到项目目录，请在 PM 会话补一条交回说明。`,
    project: job.project || '',
    step: 4,
    steps: ['ok', 'ok', 'ok', 'ok'],
    done: true,
    cancelled: false,
    failed: false,
    manualSource: false,
    canCopy: false,
    autoCloseMs: 12000,
    external: true,
    file: receipt.handoffFile,
    host: job.host || '',
    engageId: job.engageId,
    returned: true,
    canMarkReturned: false,
    repoRoot,
  };
}

function notificationFromLatest(latest, goalOf) {
  const goal = (typeof goalOf === 'function' ? goalOf(latest.file) : '') || path.basename(latest.file, '.md');
  const meta = metaFromHandoff(latest.file);
  const kind = sponsorKind(meta, latest.file);
  if (!kind) {
    return {
      title: '收到 AI 交接',
      body: shownHandoffText(goal, meta, false),
      file: latest.file,
      host: meta.host,
    };
  }
  const repoRoot = repoRootFromBrief(meta.briefPath) || meta.repo || '';
  const presented = sponsorPresentation(meta, goal, kind, latest.file, repoRoot);
  const copy = pmPrompts.notificationCopy({
    ...presented,
    kind,
  });
  return {
    title: copy.title,
    body: copy.body,
    file: latest.file,
    host: meta.host,
    module: presented.module,
    sponsorKind: kind,
  };
}

/** Sponsor moment for this file, or '' when it should stay quiet. */
function phaseOf(meta, file) {
  return sponsorKind(meta, file);
}

/** 内容指纹：PM 每次写新文件名，但同一事项重复写时不该再弹。 */
function contentFingerprint(file) {
  try {
    const body = fs.readFileSync(file, 'utf8')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    return crypto.createHash('sha1').update(body).digest('hex').slice(0, 16);
  } catch {
    return '';
  }
}

/**
 * Stable key: same engage + kind. Sponsor moments without an engage id
 * (PM sponsor-gate / deliverable-ready) key by kind + body content, so a new
 * file with the same item is silent, while a genuinely new item still announces.
 */
function dedupeKey(meta, file, kind) {
  const id = meta && String(meta.engageId || '').trim();
  const k = kind != null && String(kind) !== '' ? String(kind) : sponsorKind(meta, file);
  if (k === 'deliverable-ready' && file) {
    const fp = contentFingerprint(file);
    if (fp) {
      const root = meta?.repo || repoRootFromBrief(meta?.briefPath);
      if (id && !root && !meta?.managerTarget) return `engage:${id}:${k}`;
      const project = root ? path.normalize(root) : '';
      const scoped = process.platform === 'win32' ? project.toLowerCase() : project;
      return JSON.stringify(['acceptance', scoped, id, meta?.managerTarget?.sessionId || '', meta?.ticketId || '', id ? '' : fp]);
    }
  }
  if (id) return k ? `engage:${id}:${k}` : `engage:${id}`;
  if (k === 'sponsor-gate' && file) {
    const fp = contentFingerprint(file);
    if (fp) return `sponsor:${k}:${fp}`;
  }
  let base = '';
  if (file) {
    try {
      base = `file:${path.resolve(String(file)).toLowerCase()}`;
    } catch (_) {
      base = `file:${String(file).toLowerCase()}`;
    }
  }
  if (!base) return '';
  return k ? `${base}:${k}` : base;
}

/**
 * Decide how loud to announce a latest.txt bump.
 * inbox = toast + 收件箱 + 气泡，仅 sponsor-gate / deliverable-ready / returned 的第一次
 * silent = 同 engage+kind 已通知过
 * skip = 无 kind 的进度心跳，以及其它 kind
 *
 * @param {{ file?: string, at?: number } | null} latest
 * @param {Record<string, { phase: string, file: string, at?: number }>} memory
 */
function decideAnnounce(latest, memory = {}) {
  if (!latest || !latest.file) return { channel: 'skip', phase: '', key: '', reason: 'no-file' };
  const meta = metaFromHandoff(latest.file);
  const phase = sponsorKind(meta, latest.file);
  const key = dedupeKey(meta, latest.file, phase);
  if (!phase) return { channel: 'skip', phase: '', key, reason: 'no-kind' };
  const prev = key ? memory[key] : null;
  if (prev) return { channel: 'silent', phase, key, reason: 'deduped' };
  return { channel: 'inbox', phase, key, reason: phase };
}

function rememberAnnounce(memory, decision, latest) {
  const next = memory && typeof memory === 'object' ? { ...memory } : {};
  if (!decision || !decision.key || decision.channel === 'skip' || !latest || !latest.file) return next;
  next[decision.key] = { phase: decision.phase, file: latest.file, at: latest.at };
  return next;
}

/**
 * One inbox row per engageKey: merge in place (newest on top).
 * @returns {{ list: object[], notification: object, merged: boolean }}
 */
function upsertHandoffNotification(notifications, draft) {
  const list = Array.isArray(notifications) ? notifications.slice() : [];
  const key = draft && draft.engageKey ? String(draft.engageKey) : '';
  const idx = key
    ? list.findIndex((n) => n && n.kind === 'handoff-external' && n.engageKey === key)
    : -1;
  if (idx >= 0) {
    const prev = list[idx];
    const notification = {
      ...prev,
      ...draft,
      id: prev.id,
      kind: 'handoff-external',
      engageKey: key,
      ts: Date.now(),
      read: false,
    };
    list.splice(idx, 1);
    list.unshift(notification);
    return { list: list.slice(0, 300), notification, merged: true };
  }
  const notification = {
    ...draft,
    id: (draft && draft.id) || `ext-h-${Date.now()}`,
    kind: 'handoff-external',
    ts: Date.now(),
    read: false,
  };
  list.unshift(notification);
  return { list: list.slice(0, 300), notification, merged: false };
}

function inboxKeyOf(n) {
  if (!n || n.kind !== 'handoff-external') return '';
  if (n.engageKey) return String(n.engageKey);
  if (n.engageId) return `engage:${n.engageId}`;
  if (n.file) {
    try {
      return `file:${path.resolve(String(n.file)).toLowerCase()}`;
    } catch (_) {
      return `file:${String(n.file).toLowerCase()}`;
    }
  }
  return `legacy:${n.title || ''}|${n.body || ''}`;
}

/**
 * Collapse historical outsource spam; never touch non-handoff-external rows.
 * Keeps newest row per engage/file key (list is newest-first).
 * @returns {{ list: object[], removed: number, kept: number }}
 */
function pruneHandoffInbox(notifications) {
  const list = Array.isArray(notifications) ? notifications : [];
  const keep = [];
  const seen = new Set();
  let removed = 0;
  let kept = 0;
  for (const n of list) {
    if (!n || n.kind !== 'handoff-external') {
      keep.push(n);
      continue;
    }
    const key = inboxKeyOf(n);
    if (seen.has(key)) {
      removed += 1;
      continue;
    }
    seen.add(key);
    kept += 1;
    keep.push(n.engageKey ? n : { ...n, engageKey: key });
  }
  return { list: keep, removed, kept };
}

function markedProjectRoot(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const b = Buffer.alloc(16384);
    const n = fs.readSync(fd, b, 0, b.length, 0);
    const match = /<!-- ai-pet-project:(.+?) -->/.exec(b.toString('utf8', 0, n));
    const root = match && JSON.parse(match[1]).root;
    return typeof root === 'string' ? root : '';
  } catch (_) { return ''; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}
function underTmp(p) {
  if (!p) return false;
  const tmp = path.resolve(os.tmpdir()).toLowerCase();
  const abs = path.resolve(String(p)).toLowerCase();
  return abs === tmp || abs.startsWith(tmp + path.sep);
}
/** 测试写进系统临时目录的交接文件，不当成用户真的收到了某个工具。文件自己在临时目录里也算，不要求认得出工作区。 */
function isScratchHandoff(file, workspaceOf) {
  if (!file) return false;
  if (underTmp(file) || underTmp(markedProjectRoot(file))) return true;
  if (typeof workspaceOf !== 'function') return false;
  let root = '';
  try { root = workspaceOf(file) || ''; } catch (_) { return false; }
  return underTmp(root);
}

/** Tool id for takeoverPrompt — prefer HANDOFF meta host over hard-coded cursor. */
function toolForExternalHandoff(file, fallback = 'cursor') {
  const meta = metaFromHandoff(file);
  return meta.host || fallback;
}

module.exports = {
  shouldAnnounce,
  viewFromLatest,
  returnedView,
  notificationFromLatest,
  metaFromHandoff,
  toolForExternalHandoff,
  isScratchHandoff,
  writeReturnReceipt,
  repoRootFromBrief,
  phaseOf,
  sponsorKind,
  sponsorPresentation,
  contentFingerprint,
  dedupeKey,
  decideAnnounce,
  rememberAnnounce,
  upsertHandoffNotification,
  pruneHandoffInbox,
  inboxKeyOf,
  LATEST,
  CACHE,
};
