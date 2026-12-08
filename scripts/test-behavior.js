'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const activity = require('../src/main/activity');
const alertPolicy = require('../src/main/alert-policy');
const { diffSnapshots } = require('../src/main/notify');
const gifts = require('../src/main/gifts');
const { breathMode, LOAD_LIMIT } = require('../src/shared/breath-mode');

test('breath mode turns off while hidden, busy or motion is reduced', () => {
  const base = { hidden: false, idle: true, swapping: false, reducedMotion: false, onBattery: false, loadPercent: 12 };
  assert.equal(breathMode(base), 'smooth');
  assert.equal(breathMode({ ...base, hidden: true }), 'off');
  assert.equal(breathMode({ ...base, idle: false }), 'off');
  assert.equal(breathMode({ ...base, swapping: true }), 'off');
  assert.equal(breathMode({ ...base, reducedMotion: true }), 'off');
  assert.equal(breathMode(), 'off', '缺少 idle 证据时不呼吸');
});

test('breath mode follows battery and local load with null-safe boundaries', () => {
  const idle = { hidden: false, idle: true, swapping: false, reducedMotion: false };
  // T-060：60 → 75，只有明显高负载才退回省电脉冲。
  assert.equal(LOAD_LIMIT, 75);
  assert.equal(breathMode({ ...idle, onBattery: false, loadPercent: 0 }), 'smooth');
  assert.equal(breathMode({ ...idle, onBattery: false, loadPercent: 74 }), 'smooth');
  assert.equal(breathMode({ ...idle, onBattery: false, loadPercent: 75 }), 'eco', '负载 75 是省电边界');
  assert.equal(breathMode({ ...idle, onBattery: true, loadPercent: 0 }), 'eco');
  assert.equal(breathMode({ ...idle, onBattery: true, loadPercent: null }), 'eco');
  assert.equal(breathMode({ ...idle, onBattery: false, loadPercent: null }), 'smooth');
  assert.equal(breathMode({ ...idle, onBattery: null, loadPercent: null }), 'smooth', '取不到供电状态按交流电');
  assert.equal(breathMode({ ...idle, onBattery: null, loadPercent: 75 }), 'eco');
  assert.equal(breathMode({ ...idle, onBattery: false, loadPercent: Number.NaN }), 'smooth');
});

test('breath mode module is usable from both require and the pet renderer global', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'shared', 'breath-mode.js'), 'utf8');
  const sandbox = { module: { exports: {} } };
  vm.runInNewContext(source, sandbox);
  assert.equal(typeof sandbox.module.exports.breathMode, 'function');
  assert.equal(typeof sandbox.BreathMode.breathMode, 'function');
  assert.equal(sandbox.BreathMode.breathMode({ hidden: false, idle: true, onBattery: true }), 'eco');
});

test('foreground and recent user choices beat background session writes; manual mode remains available', () => {
  const now = Date.now();
  const options = { appearance: { character: 'auto', favorite: 'deepseek' }, now, activity: { active: 'claude', details: { claude: now } } };
  assert.equal(activity.selectCharacter({ ...options, foreground: { character: 'codex', at: now } }).character, 'codex');
  assert.equal(activity.selectCharacter({ ...options, recent: { character: 'zcode', at: now, reason: 'launch' } }).character, 'zcode');
  assert.equal(activity.selectCharacter({ ...options, appearance: { character: 'gemini' }, foreground: { character: 'codex', at: now } }).character, 'gemini');
  const latest = activity.selectCharacter({ ...options, activity: { details: { claude: now - 2000, codex: now - 500 } } });
  assert.equal(latest.character, 'codex');
  assert.match(latest.why, /codex/);
  assert.equal(activity.selectCharacter({ ...options, activity: {} }).character, 'deepseek');
});

test('an unrecognized browser page does not yield to background Codex activity', () => {
  const now = Date.now();
  const options = { appearance: { character: 'auto', favorite: 'deepseek' }, now, activity: { active: 'codex', details: { codex: now } } };
  const held = activity.selectCharacter({ ...options, foreground: { character: null, at: now, browsing: true }, recent: { character: 'gemini', at: now - 30000 } });
  assert.equal(held.character, 'gemini');
  const idle = activity.selectCharacter({ ...options, foreground: { character: null, at: now, browsing: true }, recent: { character: 'codex', at: now - 5 * 60000 } });
  assert.equal(idle.character, 'deepseek');
  assert.match(idle.why, /不跟后台/);
});

test('Codex history.jsonl mtime alone is not using Codex', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-codex-idle-'));
  try {
    fs.mkdirSync(path.join(dir, 'sessions', '2020', '01', '01'), { recursive: true });
    const old = path.join(dir, 'sessions', '2020', '01', '01', 'a.jsonl');
    fs.writeFileSync(old, '{}\n');
    const oldTime = new Date('2020-01-01');
    fs.utimesSync(old, oldTime, oldTime);
    fs.writeFileSync(path.join(dir, 'history.jsonl'), '{}\n');
    const r = activity.detect({
      codexDir: dir, windowMin: 15,
      claudeDir: path.join(dir, 'no-claude'),
      geminiDir: path.join(dir, 'no-gemini'),
      qwenDir: path.join(dir, 'no-qwen'),
      zcodeDir: path.join(dir, 'no-zcode'),
      kimiDir: path.join(dir, 'no-kimi'),
    }, [{ type: 'codex', enabled: true, codexHome: dir }]);
    assert.ok((r.details.codex || 0) < Date.now() - 24 * 3600 * 1000);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('native process identity survives task titles; spinner detection is restricted to terminals', () => {
  assert.equal(activity.characterForWindow({ title: '桌宠需求 · 项目', processName: 'ChatGPT.exe' }), 'codex');
  assert.equal(activity.characterForWindow({ title: '工作区', processName: 'ZCode.exe' }), 'zcode');
  assert.equal(activity.characterForWindow({ title: '◑ 修复桌宠', processName: 'WindowsTerminal.exe' }), 'claude');
  assert.equal(activity.characterForWindow({ title: '◑ 无关下载', processName: 'explorer.exe' }), null);
  // DSH NEXT 的标题会跟着会话变；进程名必须能独立认出来，否则前台识别只在特定标题下可用。
  assert.equal(activity.characterForWindow({ title: '整理', processName: 'DSH NEXT.exe' }), 'deepseek');
  assert.equal(activity.characterForWindow({ title: 'DSH NEXT - 工作区', processName: 'unknown.exe' }), 'deepseek');
  assert.equal(activity.characterForWindow({ title: '整理 — DeepSeek Harness', processName: 'unknown.exe' }), 'deepseek');
  assert.equal(activity.characterForWindow({ title: 'Gemini - Google Chrome', processName: 'chrome.exe' }), 'gemini');
  assert.equal(activity.characterForWindow({ title: 'Google Gemini - Google Chrome', processName: 'chrome.exe' }), 'gemini');
  assert.equal(activity.characterForWindow({ title: 'NoteLLM - Google Chrome', processName: 'chrome.exe' }), 'gemini');
  assert.equal(activity.characterForWindow({ title: 'NotebookLM and 2 more pages - Microsoft Edge', processName: 'msedge.exe' }), 'gemini');
  assert.equal(activity.characterForWindow({ title: '帮我改设置 - Gemini - Google Chrome', processName: 'chrome.exe' }), 'gemini');
  assert.equal(activity.characterForWindow({ title: '新的对话', processName: 'Gemini.exe' }), 'gemini');
  assert.equal(activity.characterForWindow({ title: 'Gemini', processName: 'unknown.exe' }), 'gemini');
  assert.equal(activity.characterForWindow({ title: 'Google Gemini', processName: 'unknown.exe' }), 'gemini');
  assert.equal(activity.characterForWindow({ title: 'Google Gemini 和另外 2 个标签页 - 个人 - Microsoft Edge', processName: 'msedge.exe' }), 'gemini');
  assert.equal(activity.characterForWindow({ title: '我的笔记本 - NoteLLM - 个人 - Microsoft Edge', processName: 'msedge.exe' }), 'gemini');
  assert.equal(activity.characterForWindow({ title: '如何安装 Gemini Desktop - 个人 - Google Chrome', processName: 'chrome.exe' }), null);
  assert.equal(activity.characterForWindow({ title: '如何安装 Gemini Desktop - Google Chrome', processName: 'chrome.exe' }), null);
  assert.equal(activity.characterForWindow({ title: '如何安装 Claude Code - Google Chrome', processName: 'chrome.exe' }), null);
});

test('CLI routing and native windows use the same model, while websites retain their service', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-route-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'big-fish-pet'));
  fs.writeFileSync(path.join(dir, 'big-fish-pet', 'conversation-mode.txt'), 'deepseek');
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic' } }));
  const cfg = { codexDir: dir, claudeDir: dir };
  assert.equal(activity.routeForWindow({ processName: 'ChatGPT.exe' }, cfg), 'deepseek');
  assert.equal(activity.routeForWindow({ title: '◑ 任务', processName: 'WindowsTerminal.exe' }, cfg), 'zcode');
  assert.equal(activity.routeForWindow({ title: 'Claude - Google Chrome', processName: 'chrome.exe' }, cfg), 'claude');
});

const provider = { id: 'test', name: '测试工具', warnPercent: 90, lowBalance: 5 };
const config = { resets: true, gifts: true, lowBalance: true };
const now = Math.floor(Date.now() / 1000);
const snapshot = (usedPercent, resetsAt, extra = {}) => ({ ok: true, at: Date.now(), windows: [{ key: 'primary', label: '5小时', usedPercent, resetsAt, ...extra }] });

test('real cycle resets notify even below 15%; gradual rolling-window recovery stays quiet', () => {
  assert.equal(diffSnapshots(snapshot(2, now - 30), snapshot(0, now + 18000), provider, config)[0].kind, 'reset');
  assert.equal(diffSnapshots(snapshot(20, now - 30), snapshot(25, now + 18000), provider, config)[0].kind, 'reset');
  assert.equal(diffSnapshots(snapshot(65, now + 3000), snapshot(40, now + 3000), provider, config).length, 0);
  assert.equal(diffSnapshots(snapshot(0, now - 30), snapshot(0, now - 30), provider, config).length, 0);
});

test('early resets obey gifts setting independently of normal resets', () => {
  const prev = snapshot(5, now + 3000), next = snapshot(0, now + 18000);
  assert.equal(diffSnapshots(prev, next, provider, { ...config, resets: false })[0].kind, 'gift');
  assert.equal(diffSnapshots(prev, next, provider, { ...config, gifts: false }).length, 0);
});

test('card event classification covers gifts only; low and reset stay silent classes', () => {
  assert.equal(alertPolicy.isCardEvent('gift'), true);
  assert.equal(alertPolicy.isCardEvent('low'), false);
  assert.equal(alertPolicy.isCardEvent('reset'), false);
  assert.equal(alertPolicy.isCardEvent('announcement'), false);
  assert.equal(alertPolicy.isCardEvent(''), false);
  assert.equal(alertPolicy.isCardEvent(undefined), false);
});

test('early reset keeps the ZCode card hint but leaves MiniMax as a clean fact', () => {
  const prev = snapshot(5, now + 3000), next = snapshot(0, now + 18000);
  const zhipu = diffSnapshots(prev, next, { ...provider, type: 'zhipu', name: 'Z.ai' }, config)[0];
  assert.equal(zhipu.kind, 'gift');
  assert.match(zhipu.body, /刚在 ZCode 里用了重置卡/);
  const minimax = diffSnapshots(prev, next, { ...provider, type: 'minimax', name: 'MiniMax' }, config)[0];
  assert.equal(minimax.kind, 'gift');
  assert.match(minimax.title, /提前重置了/);
  assert.match(minimax.body, /已用 5% → 0%/);
  assert.match(minimax.body, /新额度可用了/);
  // MiniMax 不猜卡片：不带任何重置卡提示（既不说发了卡，也不做条件推理）。
  assert.doesNotMatch(minimax.body, /重置卡/);
  assert.doesNotMatch(minimax.body, /发了/);
  // 非提前的周期重置不点破卡片。
  const normal = diffSnapshots(snapshot(5, now - 30), snapshot(0, now + 18000), { ...provider, type: 'minimax', name: 'MiniMax' }, config)[0];
  assert.equal(normal.kind, 'reset');
  assert.doesNotMatch(normal.body, /重置卡/);
});

test('gift quota events bubble through the alert gate while low/reset stay silent', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const start = source.indexOf('function pushNotification(ev, providerId)');
  const end = source.indexOf('// ---------- 送额度待领取 ----------');
  assert.ok(start > 0 && end > start, 'pushNotification 应可定位');
  const fn = source.slice(start, end);
  // 卡片分支：gift + 非 toast 模式 + 气泡开启 + 非免打扰，才走 bubble gate。
  assert.match(fn, /alertPolicy\.isCardEvent\(ev\.kind\) && alertMode !== 'toast' && nc\.bubble && !quiet/);
  assert.match(fn, /alertPolicy\.gate\(\{ mode: 'bubble', host, quiet, now, policy: alertPolicyState\(\) \}\)/);
  assert.match(fn, /if \(verdict\.allow\) \{/);
  // 带 claim 的 gift 保持未读；气泡走 sendPet 或 pendingNotices。
  assert.match(fn, /if \(!ev\.claim\) n\.read = true;/);
  assert.match(fn, /pendingNotices\.push\(n\)/);
  // low / reset 不被卡片分支认领，仍走静默/系统通知路径。
  assert.doesNotMatch(fn, /isCardEvent\('low'\)|isCardEvent\('reset'\)/);
  assert.match(fn, /alertMode === 'toast'/);
  const policySource = fs.readFileSync(path.join(__dirname, '../src/main/alert-policy.js'), 'utf8');
  assert.match(policySource, /function isCardEvent\(kind\) \{\s*\n\s*return kind === 'gift';/);
});

test('different quota cycles have different notification identities', () => {
  const first = diffSnapshots(snapshot(2, now - 3600), snapshot(0, now - 1800), provider, config)[0];
  const second = diffSnapshots(snapshot(2, now - 1800), snapshot(0, now + 18000), provider, config)[0];
  assert.notEqual(first.eventKey, second.eventKey);
});

test('gift balances are detected despite simultaneous spending and credits work without quota windows', () => {
  const prev = { ok: true, balance: 20, granted: 2, currency: 'CNY' };
  const next = { ok: true, balance: 19, granted: 3, currency: 'CNY' };
  assert.equal(diffSnapshots(prev, next, provider, config)[0].kind, 'gift');
  assert.equal(diffSnapshots({ ok: true, credits: { balance: 2 } }, { ok: true, credits: { balance: 3 } }, provider, config)[0].kind, 'gift');
  assert.equal(diffSnapshots({ ok: true }, { ok: true, credits: { balance: 3 } }, provider, config).length, 0);
  assert.equal(diffSnapshots({ ok: false }, { ok: true, credits: { balance: 3 } }, provider, config).length, 0);
});

test('token limit increases notify and disabled low-balance alerts remain disabled', () => {
  const ev = diffSnapshots(snapshot(40, now + 1000, { total: 2000 }), snapshot(30, now + 1000, { total: 3000 }), provider, config);
  assert.equal(ev[0].kind, 'gift');
  assert.match(ev[0].body, /1000/);
  assert.equal(diffSnapshots(null, { ok: true, balance: 0, extra: { isAvailable: false } }, provider, { ...config, lowBalance: false }).length, 0);
});

test('gift window increase carries claim info with remaining value and expiry', () => {
  const ev = diffSnapshots(snapshot(40, now + 1000, { total: 2000, remaining: 1200 }), snapshot(30, now + 1000, { total: 3000, remaining: 2100 }), provider, config);
  assert.equal(ev[0].kind, 'gift');
  assert.equal(ev[0].claim.key, `gift:test:primary:${now + 1000}`);
  assert.equal(ev[0].claim.granted, 1000);
  assert.equal(ev[0].claim.remaining, 2100);
  assert.equal(ev[0].claim.resetsAt, now + 1000);
  assert.match(ev[0].body, /剩 2100/);
  assert.match(ev[0].body, /后过期/);
});

test('a brand-new quota window counts as a claimable gift and honors the gifts setting', () => {
  const prev = snapshot(30, now + 1000);
  const next = { ok: true, at: Date.now(), windows: [prev.windows[0], { key: 'w9', label: '每日 积分', usedPercent: 0, total: 5000, remaining: 5000, resetsAt: now + 86400 }] };
  const ev = diffSnapshots(prev, next, provider, config);
  const gift = ev.find((e) => e.claim && e.claim.windowKey === 'w9');
  assert.ok(gift, 'new window should emit a claimable gift');
  assert.equal(gift.claim.granted, 5000);
  assert.equal(gift.claim.unit, '积分');
  assert.match(gift.body, /总量 5000/);
  assert.equal(diffSnapshots(prev, next, provider, { ...config, gifts: false }).length, 0);
});

// ---------- 送额度待领取 ----------
const T = Date.now();
const giftClaimOf = (over = {}) => ({ key: 'gift:zhipu:primary:100', windowKey: 'primary', label: '5小时 积分', granted: 1000, remaining: 800, resetsAt: Math.floor(T / 1000) + 7200, usedPercent: 40, unit: '积分', providerId: 'zhipu', providerName: 'Z.ai', at: T - 3600e3, lastRemind: T - 3600e3, reminders: 0, claimed: false, notifId: 'n1', ...over });
const giftWindow = (over = {}) => ({ key: 'primary', label: '5小时 积分', usedPercent: 40, remaining: 800, resetsAt: Math.floor(T / 1000) + 7200, ...over });
const giftCtx = (over = {}) => ({ snapshots: { zhipu: { ok: true, windows: [giftWindow()] } }, providerById: (id) => ({ id, name: 'Z.ai', enabled: true }), notify: { gifts: true, giftRemindMin: 30 }, quiet: false, now: T, ...over });

test('gift claims remind on the configured cadence until claimed, then stay quiet', () => {
  const list = [giftClaimOf()];
  let r = gifts.collectGiftReminders(list, giftCtx());
  assert.equal(r.notices.length, 1);
  assert.equal(list[0].reminders, 1);
  assert.match(r.notices[0].body, /剩 800/);
  assert.match(r.notices[0].body, /后过期/);
  assert.equal(gifts.collectGiftReminders(list, giftCtx({ now: T + 60000 })).notices.length, 0, 'interval not yet elapsed');
  assert.equal(gifts.collectGiftReminders(list, giftCtx({ now: T + 31 * 60000 })).notices.length, 1, 'reminds again after the interval');
  assert.equal(gifts.claimGift(list, 'gift:zhipu:primary:100').claimed, true);
  assert.equal(gifts.collectGiftReminders(list, giftCtx({ now: T + 62 * 60000 })).notices.length, 0, 'claimed claims never remind again');
});

test('gift claims resolve themselves when the source vanishes, expiry passes or the cycle restarts', () => {
  const gone = [giftClaimOf()];
  gifts.collectGiftReminders(gone, giftCtx({ snapshots: {} }));
  assert.equal(gone[0].resolved, true);

  const expired = [giftClaimOf({ resetsAt: Math.floor(T / 1000) - 7 * 3600 })];
  const r = gifts.collectGiftReminders(expired, giftCtx());
  assert.equal(expired[0].resolved, true);
  assert.deepEqual(r.readIds, ['n1'], 'resolved claims clear their unread badge');

  const restarted = [giftClaimOf()];
  gifts.collectGiftReminders(restarted, giftCtx({ snapshots: { zhipu: { ok: true, windows: [giftWindow({ usedPercent: 5, remaining: 1900, resetsAt: Math.floor(T / 1000) + 14400 })] } } }));
  assert.equal(restarted[0].resolved, true, 'deadline moved forward with usage dropped = cycle restarted');

  const rolling = [giftClaimOf()];
  gifts.collectGiftReminders(rolling, giftCtx({ snapshots: { zhipu: { ok: true, windows: [giftWindow({ usedPercent: 55, remaining: 700, resetsAt: Math.floor(T / 1000) + 9000 })] } } }));
  assert.equal(rolling[0].resolved, undefined, 'rolling-window deadline drift with rising usage is not a reset');
});

test('quiet hours, disabled gifts and interval 0 silence repeats without resolving claims', () => {
  const base = () => [giftClaimOf({ lastRemind: T - 3600e3 })];
  assert.equal(gifts.collectGiftReminders(base(), giftCtx({ quiet: true })).notices.length, 0);
  assert.equal(gifts.collectGiftReminders(base(), giftCtx({ notify: { gifts: false, giftRemindMin: 30 } })).notices.length, 0);
  assert.equal(gifts.collectGiftReminders(base(), giftCtx({ notify: { gifts: true, giftRemindMin: 0 } })).notices.length, 0);
  const list = base();
  gifts.collectGiftReminders(list, giftCtx({ quiet: true }));
  assert.equal(list[0].resolved, undefined);
});

test('repeat gifts on the same window merge into one pending claim', () => {
  const list = [];
  const p = { id: 'zhipu', name: 'Z.ai' };
  assert.equal(gifts.upsertGiftClaim(list, p, { key: 'g1', granted: 500, remaining: 1500, resetsAt: 1, usedPercent: 30 }, 'a1'), 'new');
  assert.equal(gifts.upsertGiftClaim(list, p, { key: 'g1', granted: 300, remaining: 1800, resetsAt: 1, usedPercent: 25 }, 'a2'), 'exists');
  assert.equal(list.length, 1);
  assert.equal(list[0].granted, 800);
  assert.equal(list[0].remaining, 1800);
  assert.equal(list[0].notifId, 'a1', 'original notification stays the single source');
  const pruned = gifts.pruneGiftClaims([{ claimed: true, claimedAt: T - 40 * 86400e3, at: T - 41 * 86400e3 }, { resolved: true, at: T - 1000 }].map((c) => ({ key: 'k', ...c })));
  assert.equal(pruned.length, 1, 'settled claims are pruned after 30 days');
});

test('stuck quota hints fire for the binding window with the right way out', () => {
  const list = [];
  const provs = [
    { id: 'zhipu', type: 'zhipu', name: 'Z.ai Coding Plan', enabled: true },
    { id: 'codex', type: 'codex', name: 'Codex / ChatGPT', enabled: true },
  ];
  const snaps = {
    zhipu: { ok: true, windows: [{ key: 'primary', label: '5小时 积分', usedPercent: 100, windowMinutes: 300, resetsAt: Math.floor(T / 1000) + 3600 }] },
    codex: { ok: true, credits: { has_credits: true, balance: '8.50', overage_limit_reached: false }, windows: [{ key: 'primary', label: '5小时', usedPercent: 100, windowMinutes: 300, resetsAt: Math.floor(T / 1000) + 3600 }] },
  };
  let out = gifts.scanStuckClaims(list, { snapshots: snaps, providers: provs, now: T });
  assert.equal(out.length, 2);
  const z = out.find((e) => e.claim.providerId === 'zhipu');
  assert.equal(z.claim.key, `stuck:zhipu:primary:${Math.floor(T / 1000) + 3600}`);
  assert.match(z.body, /重置机会/);
  assert.match(z.body, /输入框右下角/);
  const c = out.find((e) => e.claim.providerId === 'codex');
  assert.match(c.body, /8\.50 credits/);
  assert.match(c.title, /用完了/);
  // 没用完不提示；同周期再扫不重复发
  snaps.zhipu.windows[0].usedPercent = 40;
  assert.equal(gifts.scanStuckClaims(list, { snapshots: snaps, providers: provs, now: T + 1000 }).length, 0);
  snaps.zhipu.windows[0].usedPercent = 100;
  assert.equal(gifts.scanStuckClaims(list, { snapshots: snaps, providers: provs, now: T + 2000 }).length, 0, 'already tracked, stays silent');
});

test('stuck hints mention waiting when credits are absent and skip non-binding windows', () => {
  const list = [];
  const provs = [{ id: 'codex', type: 'codex', name: 'Codex / ChatGPT', enabled: true }];
  const snaps = { codex: { ok: true, credits: { has_credits: false, balance: '0' }, windows: [{ key: 'primary', label: '5小时', usedPercent: 100, windowMinutes: 300, resetsAt: Math.floor(T / 1000) + 3600 }, { key: 'secondary', label: '7天', usedPercent: 100, windowMinutes: 10080, resetsAt: Math.floor(T / 1000) + 86400 }] } };
  const out = gifts.scanStuckClaims(list, { snapshots: snaps, providers: provs, now: T });
  assert.equal(out.length, 1, 'only the binding window triggers');
  assert.match(out[0].body, /7天用完了/);
  assert.match(out[0].body, /后自动重置/);
  assert.doesNotMatch(out[0].body, /credits/);
  // 短窗口有余量也无法绕过周限额。
  const list2 = [];
  snaps.codex.windows[0].usedPercent = 30;
  assert.equal(gifts.scanStuckClaims(list2, { snapshots: snaps, providers: provs, now: T })[0].claim.windowKey, 'secondary');
});

test('stuck hints resolve the moment quota recovers and re-arm if it runs out again', () => {
  const list = [];
  const provs = [{ id: 'zhipu', type: 'zhipu', name: 'Z.ai Coding Plan', enabled: true }];
  const w = { key: 'primary', label: '5小时 积分', usedPercent: 100, windowMinutes: 300, resetsAt: Math.floor(T / 1000) + 3600 };
  const snaps = { zhipu: { ok: true, windows: [w] } };
  gifts.scanStuckClaims(list, { snapshots: snaps, providers: provs, now: T });
  list[0].notifId = 'n9'; // 主进程落通知时会回填；测试里手工对齐
  // 额度恢复（重置或用了重置卡）→ 出路提示自动了结并清未读
  w.usedPercent = 20;
  let r = gifts.collectGiftReminders(list, giftCtx({ snapshots: snaps, now: T + 60000 }));
  assert.equal(list[0].resolved, true);
  assert.deepEqual(r.readIds, ['n9']);
  // 同一周期又跑光了 → 重新武装并再次提示
  w.usedPercent = 100;
  const again = gifts.scanStuckClaims(list, { snapshots: snaps, providers: provs, now: T + 120000 });
  assert.equal(again.length, 1);
  assert.match(again[0].title, /又用完了/);
  assert.equal(list[0].resolved, false);
  r = gifts.collectGiftReminders(list, giftCtx({ snapshots: snaps, now: T + 33 * 60000 }));
  assert.equal(r.notices.length, 1, 're-armed hint repeats on the normal cadence');
  assert.equal(r.notices[0].kind, 'stuck');
  assert.match(r.notices[0].title, /还没额度/);
});

test('zhipu uses ZCode period codes and never infers free trials from reset dates', () => {
  const zhipu = require('../src/main/providers/zhipu');
  const now = Math.floor(Date.now() / 1000);
  for (const seconds of [3 * 3600, 5.45 * 86400, 30 * 86400]) {
    assert.equal(zhipu.zhipuLabel({ type: 'CREDIT_LIMIT', unit: 6, number: 1, nextResetTime: (now + seconds) * 1000 }, now), '每周 积分');
  }
  assert.equal(zhipu.zhipuLabel({ type: 'TOKENS_LIMIT', unit: 6, number: 1 }), '每周 Token');
  assert.equal(zhipu.zhipuLabel({ type: 'TIME_LIMIT', unit: 5, number: 1 }), '每月 MCP');
  assert.equal(zhipu.zhipuLabel({ type: 'CREDIT_LIMIT', unit: 3, number: 5 }), '5小时 积分');
});

test('a relabeled known window is not mistaken for a brand-new gift window', () => {
  const resetsAt = now + 5 * 86400;
  const prev = { ok: true, at: Date.now(), windows: [{ key: 'primary', label: '5小时 积分', usedPercent: 9, resetsAt: now + 7200, unit: 3 }, { key: 'secondary:1440:每日 积分', label: '每日 积分', usedPercent: 60, total: 10000, remaining: 3918, resetsAt, unit: 6 }] };
  const next = { ok: true, at: Date.now(), windows: [{ key: 'primary', label: '5小时 积分', usedPercent: 10, resetsAt: now + 7200, unit: 3 }, { key: 'secondary:1440:免费体验 积分', label: '免费体验 积分', usedPercent: 61, total: 10000, remaining: 3917, resetsAt, unit: 6 }] };
  const ev = diffSnapshots(prev, next, provider, config);
  assert.equal(ev.filter((e) => e.claim).length, 0, 'relabel must not fire a claimable new-window gift');
  assert.equal(ev.length, 0);
});


test('return routes keep one entry per source and target so a later transfer cannot drop an earlier route', (t) => {
  const h = require('../src/main/handoff-return');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-return-routes-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const id = '01234567-89ab-cdef-0123-456789abcdef';
  const file = path.join(dir, 'session.jsonl');
  fs.writeFileSync(file, JSON.stringify({ type: 'session_meta', payload: { id, cwd: dir } }) + '\n');
  const spec = { kind: 'store', target: 'OpenAI.Codex_fixture!App', label: 'Codex' };
  const source = h.sessionOf('codex', file, spec);
  assert.ok(source);

  let rows = h.remember([], dir, source, 'deepseek');
  rows = h.remember(rows, dir, source, 'cursor');
  assert.equal(rows.length, 2, '同一来源转给不同目标要各留一条返回路由');
  assert.equal(h.find(rows, dir, 'codex', 'deepseek', spec).id, id, '第二次转接不能顶掉第一次的回原会话路由');
  assert.equal(h.find(rows, dir, 'codex', 'cursor', spec).id, id);

  rows = h.remember(rows, dir, source, 'cursor');
  assert.equal(rows.length, 2, '同一来源 + 同一目标只更新自己那条，不重复堆积');
  assert.equal(rows[0].to, 'cursor');
});

test('model chat drops the thinking flag when the endpoint rejects it and does not retry hard failures', async () => {
  const model = require('../src/main/handoff-model');
  const api = { apiKey: 'sk-test', baseUrl: 'https://example.test/' };
  const calls = [];
  const request = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, body });
    if (calls.length === 1) return { status: 400, ok: false, text: 'invalid parameter: thinking', data: null };
    return { status: 200, ok: true, data: { choices: [{ message: { content: ' 摘要 ' } }] } };
  };
  assert.equal(await model.chat({ api, request, system: 's', user: 'u' }), '摘要');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].body.thinking.type, 'disabled');
  assert.equal('thinking' in calls[1].body, false, '400 提到 thinking 时去掉该参数重试一次');
  assert.equal(calls[1].url, 'https://example.test/chat/completions');

  let failures = 0;
  await assert.rejects(
    () => model.chat({ api, request: async () => { failures += 1; return { status: 500, ok: false, text: 'boom', data: null }; }, system: 's', user: 'u' }),
    /DeepSeek 500 boom/,
  );
  assert.equal(failures, 1, '5xx 不静默重试，交给上层退回原流程');
  let requests = 0;
  await assert.rejects(
    () => model.chat({ api: { apiKey: 'sk-乱码', baseUrl: '' }, request: async () => { requests += 1; }, system: 's', user: 'u' }),
    /非 ASCII/,
  );
  assert.equal(requests, 0, 'Key 含乱码时不发请求');
});

test('DSH NEXT resolves registered workspaces by full path and refuses ambiguous UI titles', (t) => {
  const draft = require('../src/main/desktop-draft');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-dsh-workspace-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, 'storages'));
  const project = path.join(home, 'actual-project');
  const save = rows => fs.writeFileSync(path.join(home, 'storages', 'workspace.json'), JSON.stringify({ tables: { workspaces: rows } }));
  const spec = { kind: 'app', target: path.join(home, 'DSH NEXT.exe') };
  assert.equal(draft.isDsh(spec), true);
  assert.equal(draft.isDsh({ ...spec, target: path.join(home, 'DSH Desktop.exe') }), true);
  assert.equal(draft.isDsh({ ...spec, target: path.join(home, 'other.exe') }), false);
  save({ one: { path: project, title: 'Renamed project' } });
  assert.deepEqual(draft.registeredWorkspace(project, home), { title: 'Renamed project' });
  assert.equal(draft.registeredWorkspace(path.join(home, 'elsewhere'), home), null);
  save({ one: { path: project, title: 'Same' }, two: { path: path.join(home, 'other'), title: 'Same' } });
  assert.equal(draft.registeredWorkspace(project, home), null);
  save({ one: { path: project, title: 'First' }, two: { path: project, title: 'Second' } });
  assert.equal(draft.registeredWorkspace(project, home), null);
  fs.writeFileSync(path.join(home, 'storages', 'workspace.json'), '{broken');
  assert.equal(draft.registeredWorkspace(project, home), null);
});

test('provider add-source dropdown groups official harness, model APIs and relays', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/renderer/settings.js'), 'utf8');
  const ctx = vm.createContext({
    meta: { types: require('../src/main/providers').TYPE_META },
    esc: (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
  });
  vm.runInContext(source.slice(source.indexOf('  const FAMILY_GROUPS'), source.indexOf('  function providerCard(')), ctx);
  const html = vm.runInContext('providerTypeOptions()', ctx);
  const groups = ['官方 harness', '模型 API', '中转与自定义'];
  for (const label of groups) assert.match(html, new RegExp('<optgroup label="' + label + '">'));
  assert.ok(html.indexOf(groups[0]) < html.indexOf(groups[1]) && html.indexOf(groups[1]) < html.indexOf(groups[2]),
    '分组按官方 → API → 中转排列');
  assert.match(html, /<option value="kimi">Kimi 桌面版/);
  assert.match(html, /<option value="moonshot">Kimi API/);
  assert.match(html, /<option value="deepseek">DeepSeek/);
  assert.match(html, /<option value="newapi">中转站/);
  assert.equal((html.match(/<option /g) || []).length, Object.keys(ctx.meta.types).length, '每个类型只出现一次');
});

test('harness registry separates exclusive official harnesses from open API-capable hosts', () => {
  const hk = require('../src/shared/harness-kind');
  for (const id of ['codex', 'kimi', 'cursor']) {
    const info = hk.harnessKind(id);
    assert.equal(info.kind, 'exclusive', id);
    assert.equal(hk.isExclusive(id), true, id);
    assert.ok(info.officialType, id);
    assert.ok(info.note, id);
  }
  for (const id of ['zcode', 'claude', 'gemini', 'dsh', 'workbuddy', 'pi', 'opencode', 'qwen']) {
    assert.equal(hk.harnessKind(id).kind, 'open', id);
    assert.equal(hk.isExclusive(id), false, id);
  }
  assert.deepEqual(hk.harnessKind('mystery-agent'), { kind: 'open', label: 'mystery-agent', note: '' });
  assert.equal(hk.harnessKind('').kind, 'open');

  const providers = [
    { id: 'kimi-local', type: 'kimi' }, { id: 'kimi-api', type: 'moonshot' },
    { id: 'codex-app', type: 'codex' }, { id: 'deepseek-app', type: 'deepseek' },
    { id: 'cursor', type: 'cursor' }, { id: 'relay', type: 'newapi' },
  ];
  assert.deepEqual(hk.officialProviderIds({ host: 'kimi', providers }), ['kimi-local']);
  assert.deepEqual(hk.officialProviderIds({ host: 'codex', providers }), ['codex-app']);
  assert.deepEqual(hk.officialProviderIds({ host: 'cursor', providers }), ['cursor']);
  assert.equal(hk.officialProviderIds({ host: 'zcode', providers }), null, '通用宿主沿用现有路由规则');
  assert.equal(hk.officialProviderIds({ host: 'mystery-agent', providers }), null);
  // 显式配置的中转不在官方清单里；主进程按 matched route 另留，展示层标「中转」。
  assert.deepEqual(hk.officialProviderIds({ host: 'codex', providers, route: { mode: 'matched', id: 'relay' } }), ['codex-app']);

  assert.deepEqual(hk.sourceBadge('harness'), { kind: 'official', label: '官方' });
  assert.deepEqual(hk.sourceBadge('api'), { kind: 'api', label: 'API' });
  assert.deepEqual(hk.sourceBadge('relay'), { kind: 'relay', label: '中转' });
  assert.deepEqual(hk.sourceBadge('official'), { kind: 'official', label: '官方' });
  assert.equal(hk.sourceBadge('unknown'), null);
  assert.equal(hk.sourceBadge(null), null);
  assert.equal(hk.all().kimi.kind, 'exclusive');
});

test('project lock wins over recent input, persists through config and clears when the PM project vanishes', (t) => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const start = source.indexOf('const PROJECT_SOURCE_KINDS');
  const end = source.indexOf('let transferDialog = null;');
  assert.ok(start > 0 && end > start, '项目解析器应独立于交接来源');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-project-lock-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const locked = path.join(root, 'locked');
  const other = path.join(root, 'other');
  const plain = path.join(root, 'plain');
  fs.mkdirSync(path.join(locked, '.team'), { recursive: true });
  fs.mkdirSync(path.join(other, '.team'), { recursive: true });
  fs.mkdirSync(plain, { recursive: true });
  const now = Date.now();
  let saves = 0;
  const config = { data: { projectLock: locked, activity: {}, providers: [] }, save() { saves++; } };
  const ctx = vm.createContext({
    fs, path, config,
    lastAgentWin: null,
    winsnap: { titledWindows: () => [] },
    activity: { routeForWindow: () => 'zcode' },
    agents: () => [],
    handoffApi: {
      KINDS: { claude: 'claude', zcode: 'zcode' },
      projectSessions: () => [{ ref: 'r1', project: other, at: now - 1000, title: 'other' }],
    },
    projectTarget: require('../src/main/project-target'),
    transcriptDirs: () => ['fixture'],
    log: () => {},
  });
  vm.runInContext(source.slice(start, end), ctx);
  const valid = (value) => vm.runInContext('validProjectRoot', ctx)(value);
  const pick = () => vm.runInContext('currentProjectWorkspace()', ctx);

  // 锁校验：绝对路径 + 目录里真有 .team。
  assert.equal(valid('relative-project'), '', '相对路径不能锁定');
  assert.equal(valid(path.join(root, 'missing')), '', '目录不存在不能锁定');
  assert.equal(valid(plain), '', '没有 .team 的目录不能锁定');
  assert.equal(valid(locked), locked);
  assert.equal(valid('  ' + locked + '  '), locked, '首尾空白应被忽略');

  // 锁定优先于更新鲜的自动候选；返回值带 locked/lockRoot 供面板与 IPC 使用。
  const picked = pick();
  assert.equal(picked.project, locked);
  assert.equal(picked.source, 'locked');
  assert.equal(picked.locked, true);
  assert.equal(picked.lockRoot, locked);
  assert.equal(saves, 0, '有效锁定不写配置');

  // 锁定目录失去 .team：自动清空并保存，回落到最近输入的自动候选。
  fs.rmSync(path.join(locked, '.team'), { recursive: true, force: true });
  const fallback = pick();
  assert.equal(fallback.project, other);
  assert.equal(fallback.locked, false);
  assert.equal(fallback.lockRoot, '');
  assert.equal(config.data.projectLock, '');
  assert.equal(saves, 1, '失效锁定只清空一次并持久化');

  // IPC 契约：存在 project:lock；空 root 解除；无效路径不改配置；有效路径写盘。
  assert.match(source, /ipcMain\.handle\('project:lock',/);
  assert.match(source, /if \(!root\) \{\s*\n\s*config\.data\.projectLock = '';\s*\n\s*config\.save\(\);/);
  assert.match(source, /const valid = validProjectRoot\(root\);/);
  assert.match(source, /if \(!valid\) return \{ ok: false, error: '目录不存在或不是 PM 项目' \};/);
  assert.match(source, /config\.data\.projectLock = valid;\s*\n\s*config\.save\(\);/);
  assert.match(source, /projectMode: lockRoot \? 'locked' : 'auto',/);
  assert.match(source, /projectLocked: !!lockRoot,/);
});

test('current project follows the ZCode active workspace, keeps non-PM skipped and falls back when ZCode is closed', (t) => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const start = source.indexOf('const PROJECT_SOURCE_KINDS');
  const end = source.indexOf('let transferDialog = null;');
  assert.ok(start > 0 && end > start, '项目解析器应独立于交接来源');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-zcode-workspace-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const locked = path.join(root, 'locked'); fs.mkdirSync(path.join(locked, '.team'), { recursive: true });
  const active = path.join(root, 'ai-pet'); fs.mkdirSync(path.join(active, '.team'), { recursive: true });
  const plain = path.join(root, 'plain'); fs.mkdirSync(plain, { recursive: true });
  const fallback = path.join(root, 'fallback'); fs.mkdirSync(path.join(fallback, '.team'), { recursive: true });
  const zcodeDir = path.join(root, 'zcode');
  const settingFile = path.join(zcodeDir, 'v2', 'setting.json');
  fs.mkdirSync(path.dirname(settingFile), { recursive: true });
  const now = Date.now();
  let zcodeWindow = { hwnd: 'zcode-window', title: 'ZCode' };
  let findCalls = 0;
  const config = { data: { projectLock: '', activity: {}, providers: [] }, save() {} };
  const ctx = vm.createContext({
    fs, path, config,
    lastAgentWin: { hwnd: 'codex-window', title: 'Codex', tool: 'codex', character: 'codex' },
    winsnap: {
      titledWindows: () => [],
      findWindow: () => { findCalls++; return zcodeWindow; },
    },
    activity: { routeForWindow: () => 'codex' },
    agents: () => [],
    handoffApi: {
      KINDS: { codex: 'codex', zcode: 'zcode' },
      projectSessions: (kind) => kind === 'codex'
        ? [{ ref: 'f1', project: fallback, at: now - 60e3, title: 'fallback' }]
        : [],
    },
    projectTarget: require('../src/main/project-target'),
    transcriptDirs: () => [zcodeDir],
    log: () => {},
  });
  vm.runInContext(source.slice(start, end), ctx);
  const pick = () => vm.runInContext('currentProjectWorkspace()', ctx);
  const writeSetting = (value) => fs.writeFileSync(settingFile, JSON.stringify(value));
  const local = (workspacePath) => ({ kind: 'local', workspacePath });

  // 未锁定：ZCode 当前工作区有 .team，直接作为项目，来源是新的「ZCode 当前工作区」。
  writeSetting({ lastActiveWorkspace: local(active), lastActiveTabIndex: 0, lastWorkspaceSession: [] });
  const picked = pick();
  assert.equal(picked.project, active);
  assert.equal(picked.source, 'ZCode 当前工作区');
  assert.equal(picked.active, true);
  assert.equal(picked.tabIndex, 0);
  assert.equal(picked.locked, false);

  // 显式锁定仍高于当前工作区。
  config.data.projectLock = locked;
  const lockPick = pick();
  assert.equal(lockPick.project, locked);
  assert.equal(lockPick.source, 'locked');
  config.data.projectLock = '';

  // 当前工作区不是 PM 项目：skipped/no-team，不拿另一个项目的最近输入顶上。
  writeSetting({ lastActiveWorkspace: local(plain) });
  const skipped = pick();
  assert.equal(skipped.project, '');
  assert.equal(skipped.reason, 'no-team');
  assert.equal(skipped.skipped.project, plain);
  assert.equal(skipped.skipped.source, 'ZCode 当前工作区');

  // 当前工作区目录不存在：当作没有信号，回退到最近真实输入。
  writeSetting({ lastActiveWorkspace: local(path.join(root, 'missing')) });
  const missing = pick();
  assert.equal(missing.project, fallback);
  assert.equal(missing.source, 'codex');

  // ZCode 没运行（窗口消失）：忽略 setting.json，回退到最近真实输入。
  zcodeWindow = null;
  vm.runInContext('zcodeRunning(Date.now() + 60000)', ctx); // 让运行缓存的未来时间失效，下一次重新检查
  const closed = pick();
  assert.equal(closed.project, fallback);
  assert.equal(closed.source, 'codex');

  // 运行检查缓存 10 秒：同一窗口状态重复查询不重复枚举窗口。
  zcodeWindow = { hwnd: 'zcode-window', title: 'ZCode' };
  const before = findCalls;
  assert.equal(vm.runInContext('zcodeRunning(1000)', ctx), true);
  assert.equal(vm.runInContext('zcodeRunning(9000)', ctx), true);
  assert.equal(findCalls, before + 1, '10 秒内沿用缓存');
  assert.equal(vm.runInContext('zcodeRunning(11000)', ctx), true);
  assert.equal(findCalls, before + 2, '缓存过期后重新检查');
});

test('MiniMax settings fields explain plan/api modes and manual credits', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/renderer/settings.js'), 'utf8');
  // 字段标签走类型覆盖表，不重写页面；通用 auth 仍是 Gemini 的 auto/relay/oauth。
  assert.match(source, /manualCredits: \{ label: '积分余额（手动）', type: 'number'/);
  assert.match(source, /auth: \{ label: '读取方式', type: 'text', placeholder: 'plan \/ api', hint: 'plan = 订阅，api = 按量' \}/);
  assert.match(source, /https:\/\/www\.minimax\.io/);
  assert.match(source, /const d = fieldDef\(p\.type, f\)/);
  // 一键导入页：MiniMax 的账号名与导入方式都覆盖到。
  assert.match(source, /minimax: 'MiniMax'/);
  assert.match(source, /minimax: '自动：ZCode 配置里有 MiniMax Key 就能直接导入；否则填 Key，或手填积分余额。'/);
  const importers = fs.readFileSync(path.join(__dirname, '../src/main/importers.js'), 'utf8');
  assert.match(importers, /\.\.\.minimaxCandidates\(\)\.map\(\(r\) => \(\{ \.\.\.r, type: 'minimax' \}\)\)/);
  // 启动补种与 Kimi API 同一套幂等路径；失败静默。
  const main = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  assert.match(main, /const minimax = require\('\.\/providers\/minimax'\);/);
  assert.match(main, /if \(minimax\.seedProvider\(ps, detected\)\) config\.save\(\);/);
});

test('MiniMax plan page drops the source badge and M4 keeps only the weekly window', () => {
  const pet = fs.readFileSync(path.join(__dirname, '../src/renderer/pet.js'), 'utf8');
  const providers = [
    { id: 'minimax-plan', type: 'minimax', auth: 'plan', name: 'MiniMax', enabled: true, warnPercent: 90 },
    { id: 'minimax-api', type: 'minimax', auth: 'api', name: 'MiniMax API', enabled: true, warnPercent: 90 },
  ];
  const nowSec = Math.floor(Date.now() / 1000);
  const ctx = vm.createContext({
    data: {
      config: { providers },
      quotaProviderIds: ['minimax-plan', 'minimax-api'],
      activeProviders: ['minimax-plan'],
      // 当前路由是 api 源时，套餐源作为后台页展示窗口；反过来也一样。
      quotaRoute: { tool: 'zcode', mode: 'matched', id: 'minimax-api', label: 'ZCode' },
      snapshots: {
        'minimax-plan': {
          ok: true, at: Date.now(), plan: 'Explore',
          windows: [
            { key: '5h', label: '5小时', usedPercent: 0, resetsAt: nowSec + 3600, total: 0, remaining: null },
            { key: 'weekly', label: '每周', usedPercent: 7, resetsAt: nowSec + 86400, total: 0, remaining: null },
          ],
        },
        'minimax-api': { ok: true, at: Date.now(), balance: 26.86, currency: 'CNY' },
      },
      ledgers: {},
      providerFamilyById: { 'minimax-plan': null, 'minimax-api': 'api' },
      providerFamilies: { minimax: 'api' },
      currentModelLabel: 'ZCode · MiniMax M4',
    },
    character: 'minimax',
    window: { PetUsage: require('../src/shared/usage') },
    fmtMoney: (v, cur) => (cur === 'USD' ? '$' : cur === 'CNY' ? '¥' : '') + Number(v).toFixed(2),
    fmtLeft: () => '1h',
  });
  vm.runInContext(pet.slice(pet.indexOf('  function quotaProviders('), pet.indexOf('  function updatePortrait(')), ctx);
  vm.runInContext(pet.slice(pet.indexOf('  function amountStyle('), pet.indexOf('  function randomLines(')), ctx);
  const pages = () => JSON.parse(vm.runInContext(
    'JSON.stringify(buildPages().map((p) => p.lines.map((l) => l.t)))', ctx));

  // 套餐源不挂任何来源徽标；按量 API 源仍保留 API 前缀。
  assert.equal(vm.runInContext('sourceFamily(data.config.providers[0])', ctx), null);
  assert.equal(vm.runInContext("sourceName(data.config.providers[0], 'MiniMax')", ctx), 'MiniMax');
  assert.equal(vm.runInContext('sourceFamily(data.config.providers[1])', ctx), 'api');
  assert.equal(vm.runInContext("sourceName(data.config.providers[1], 'MiniMax API')", ctx), 'API · MiniMax API');

  // M4 + 套餐：只剩每周窗口，百分比行不出现「剩 0」/「API ·」/「官方 ·」。
  const m4 = pages();
  assert.equal(m4.length, 1, JSON.stringify(m4));
  assert.ok(m4.every((lines) => lines.every((line) => !line.includes('5小时'))), 'M4 不显示 5 小时窗口：' + JSON.stringify(m4));
  assert.equal(m4[0][0], 'MiniMax 每周');
  assert.equal(m4[0][1], '已用 7%');
  const m4Text = JSON.stringify(m4);
  assert.ok(!m4Text.includes('剩 0'), m4Text);
  assert.ok(!m4Text.includes('API ·') && !m4Text.includes('官方 ·'), m4Text);

  // 非 M4 文本模型仍同时显示 5 小时 + 每周。
  ctx.data.currentModelLabel = 'ZCode · MiniMax M2';
  const m2 = pages();
  assert.deepEqual(m2.map((lines) => lines[0]), ['MiniMax 5小时', 'MiniMax 每周']);
  assert.equal(m2[0][1], '已用 0%', '5 小时 100% 剩余时显示已用 0%，不是剩 0');
  assert.equal(m2[1][1], '已用 7%');

  // 普通 MiniMax API 源照旧显示钱包余额，并保留 API 徽标。
  ctx.data.activeProviders = ['minimax-api'];
  ctx.data.quotaRoute = { tool: 'zcode', mode: 'matched', id: 'minimax-api', label: 'ZCode' };
  assert.deepEqual(pages(), [['API · ZCode', '¥26.86', '账户余额']]);
});
