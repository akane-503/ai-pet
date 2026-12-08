'use strict';
/*
 * T-008 快捷面板 / 模块树 / Agent 架构视觉回归（纯 node，无 Electron）
 *
 * 只断言表现层不变量：
 *   零裸色值、令牌只增不改、状态→标签映射快照、
 *   窗口与容器关键尺寸不变、动效全部受减动效媒体查询约束、
 *   面板/树页/架构页仍加载 tokens.css 且脚本顺序不变。
 * 真实离屏测量见 scripts/measure-panel-visual.js（不进 npm test）。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const charrail = require('../src/main/charrail');
const alertPolicy = require('../src/main/alert-policy');
const hostModel = require('../src/main/host-model');
const cursorModel = require('../src/main/cursor-model');
const teamRadar = require('../src/main/team-radar');
const cockpit = require('../src/main/cockpit');
const quotaRoute = require('../src/main/quota-route');
const { defaultConfig, JsonStore } = require('../src/main/config');

const dir = path.join(__dirname, '..', 'src', 'renderer');
const read = (name) => fs.readFileSync(path.join(dir, name), 'utf8');
const mainSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');

const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const styleOf = (html) => {
  const open = html.indexOf('<style>');
  const close = html.indexOf('</style>');
  assert.ok(open >= 0 && close > open, 'style block missing');
  return strip(html.slice(open + 7, close));
};

const tokensRaw = read('tokens.css');
const tokens = strip(tokensRaw);
const panelHtml = read('panel.html');
const panelCss = styleOf(panelHtml);
const panelJs = read('panel.js');
const moduleHtml = read('moduletree.html');
const moduleCss = styleOf(moduleHtml);
const moduleJs = read('moduletree.js');
const moduleView = read('module-tree-view.js');
const agentHtml = read('agentmap.html');
const agentCss = styleOf(agentHtml);
const agentJs = read('agentmap.js');
const charRailHtml = read('charrail.html');
const charRailCss = styleOf(charRailHtml);
const charRailJs = read('charrail.js');
const settingsHtml = read('settings.html');
const preloadSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'preload.js'), 'utf8');

const pages = [
  ['panel', panelCss],
  ['moduletree', moduleCss],
  ['agentmap', agentCss],
  ['charrail', charRailCss],
];

function mediaRanges(css, condition) {
  const ranges = [];
  let from = 0;
  for (;;) {
    const start = css.indexOf('@media ' + condition, from);
    if (start < 0) return ranges;
    const open = css.indexOf('{', start);
    let depth = 0;
    let end = -1;
    for (let i = open; i < css.length; i++) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}' && --depth === 0) { end = i; break; }
    }
    assert.ok(end > 0, 'unbalanced @media ' + condition);
    ranges.push([start, end]);
    from = end + 1;
  }
}

function literal(source, name) {
  const marker = 'const ' + name + ' = {';
  const start = source.indexOf(marker);
  assert.ok(start >= 0, name + ' literal missing');
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return Function('return (' + source.slice(open, i + 1) + ')')();
  }
  throw new Error(name + ' literal unbalanced');
}

const REDUCE = '(prefers-reduced-motion: reduce)';

test('renderer styling uses design tokens with no raw colors left', () => {
  const files = [
    ['panel.html', panelHtml], ['panel.js', panelJs],
    ['moduletree.html', moduleHtml], ['moduletree.js', moduleJs], ['module-tree-view.js', moduleView],
    ['agentmap.html', agentHtml], ['agentmap.js', agentJs],
    ['charrail.html', charRailHtml], ['charrail.js', charRailJs],
  ];
  for (const [name, text] of files) {
    assert.doesNotMatch(text, /#[0-9a-fA-F]{3,8}\b/, name + ' contains a raw hex color');
    assert.doesNotMatch(text, /\b(?:rgba?|hsla?)\(/, name + ' contains a raw rgb/hsl color');
    assert.doesNotMatch(text, /style\.(?:color|background|fill|stroke)\b/, name + ' sets a raw color through style');
  }
  for (const [name, css] of pages) {
    assert.doesNotMatch(css, /(?:^|[\s;{])(?:color|background(?:-color)?|border(?:-[a-z]+)?-color|fill|stroke)\s*:\s*(?:white|black|red|green|blue|gray|grey|orange|purple|pink|yellow)\b/i,
      name + ' uses a named color instead of a token');
  }
});

test('panel and tree tokens are additive and existing token values are unchanged', () => {
  for (const line of [
    '--color-primary: #203170;', '--color-primary-soft: #4f7bd9;', '--color-text: #536ba9;',
    '--color-hint: #9fb0d9;', '--color-ink: #24304a;', '--color-muted: #6c7482;',
    '--color-idle: #b7c0d4;', '--color-border: #dce1ea;', '--color-surface: #ffffff;',
    '--color-page: #f2f5fa;', '--color-ok: #1f8a4c;', '--color-warn: #c5922a;',
    '--color-danger: #c0392b;', '--color-danger-strong: #d93d3a;',
    '--space-4: 16px;', '--radius-lg: 10px;', '--dur-base: .2s;',
    '--ease-out-soft: cubic-bezier(.22, 1, .36, 1);',
  ]) {
    assert.ok(tokens.includes(line), 'existing token value changed: ' + line);
  }
  for (const token of ['--panel-surface', '--panel-field', '--panel-tint', '--panel-line', '--panel-rail',
    '--panel-grad-to', '--panel-sheen', '--panel-track', '--panel-fill',
    '--panel-ink', '--panel-ink-strong', '--panel-ink-soft', '--panel-ink-faint', '--panel-accent-ink',
    '--panel-ok-soft', '--panel-ok-ink', '--panel-warn-soft', '--panel-warn-ink',
    '--panel-danger-soft', '--panel-danger-ink', '--panel-idle-soft', '--panel-idle-ink',
    '--panel-claim-soft', '--panel-claim-ink', '--panel-hot-ink', '--panel-shadow-lift',
    '--panel-focus', '--dur-panel', '--dur-panel-in']) {
    assert.match(tokens, new RegExp(token.replace(/-/g, '\\-') + '\\s*:'), token + ' missing');
  }
  const block = tokensRaw.slice(tokensRaw.indexOf('快捷面板 / 模块树 / Agent 架构层次令牌'), tokensRaw.indexOf('全局基座'));
  assert.ok(block.length > 0, 'panel token block missing');
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b/, 'panel token block reintroduces raw hex');
  assert.doesNotMatch(block, /\b(?:rgba?|hsla?)\(/, 'panel token block reintroduces raw rgb/hsl');
});

test('status to label maps are unchanged snapshots', () => {
  assert.deepEqual(literal(panelJs, 'labels'), {
    open: '待办', assigned: '已分派', working: '进行中', ready: '待验收',
    blocked: '阻塞', waiting: '等待处理', failed: '失败', done: '已完成', ended: '已结束',
  });
  assert.deepEqual(literal(panelJs, 'statusLabels'), {
    open: '未开始', assigned: '已分派', working: '工作中', ready: '待验收',
    blocked: '卡住了', waiting: '等人', failed: '失败了', done: '已完成', ended: '已结束',
  });
  assert.deepEqual(literal(panelJs, 'ROLE'), { L1_pm: '项目管理', L2_workstream: '工作线', L3_executor: '执行' });
  assert.deepEqual(literal(agentJs, 'agentStatusLabels'), {
    open: '待办', assigned: '已分派', working: '进行中', ready: '待验收',
    blocked: '阻塞', waiting: '等待处理', failed: '失败', done: '已完成', ended: '已结束',
  });
  assert.deepEqual(literal(agentJs, 'agentRoleLabels'), { L1_pm: '决策', L2_workstream: '工作线', L3_executor: '执行' });
  assert.deepEqual(literal(moduleView, 'TONES'), {
    pending: 'pending', doing: 'doing', review: 'review', gap: 'gap', done: 'done',
  });
});

test('quota error kinds keep the five-state copy', () => {
  const usage = require('../src/shared/usage');
  const cases = [
    ['401 未授权', 'auth', '凭证失效', '去设置里重新填 Key 或重新登录'],
    ['HTTP 429 rate limit', 'rate', '限流', '被限流，稍后自动重试'],
    ['无额度字段', 'missing', '数据不可用', '这个额度源连不上，去设置里核对地址和 Key'],
    ['fetch failed: ERR_NETWORK timeout', 'network', '网络失败', '检查网络/代理后点刷新'],
    ['unexpected', 'unknown', '获取失败', '这个额度源连不上，去设置里核对地址和 Key'],
  ];
  for (const [error, kind, label, advice] of cases) {
    assert.deepEqual(usage.errorKind(error), { kind, label, advice });
  }
  assert.match(panelJs, /if \(!s\.unconfigured\) rows\.push\(infoRow\(rowKey, 'row q-' \+ error\.kind/);
  for (const state of ['q-ok', 'q-stale', 'q-hot', 'q-missing', 'q-auth', 'q-rate', 'q-network', 'q-unknown', 'q-loading', 'q-empty']) {
    assert.match(panelCss, new RegExp('\\.info \\.row\\.' + state), state + ' presentation class missing');
  }
});

test('panel window, tree window and graph node sizes are unchanged', () => {
  assert.match(mainSource, /const W = 296, H = 400;/);
  assert.match(mainSource, /width: 760, height: 640, minWidth: 480, minHeight: 360/);
  assert.match(mainSource, /width: 1180, height: 800, minWidth: 780, minHeight: 560/);
  assert.match(panelJs, /const PANEL_MAX_H = 720;/);
  assert.match(panelJs, /h: Math\.min\(PANEL_MAX_H, Math\.ceil\(document\.querySelector\('\.panel'\)\.scrollHeight\) \+ 16\),[\s\S]*?w: projectWide \? 560 : 296,/);
  assert.match(mainSource, /h = Math\.max\(80, Math\.min\(h, wa\.height - 12\)\);/);
  assert.match(mainSource, /width = Math\.max\(296, Math\.min\(Number\(w\) \|\| b\.width, wa\.width - 12\)\);/);
  assert.match(panelCss, /\.panel \{[^}]*left: 6px;[^}]*right: 6px;[^}]*top: 6px;[^}]*max-height: calc\(100vh - 12px\);[^}]*overflow-y: auto;/);
  assert.match(moduleCss, /\.mod-tree \{[^}]*max-width: 720px;/);
  assert.match(agentCss, /\.mm-node \{[^}]*width: 280px;/);
  assert.match(agentCss, /\.mm-graph \{[^}]*max-width: 100%;/);
  assert.match(agentJs, /NODE_W = 280, COL_GAP = 76, SIB_GAP = 18/);
  for (const [name, css] of pages) {
    assert.doesNotMatch(css, /width\s*:\s*100vw/, name + ' stretches past its fixed window');
    assert.doesNotMatch(css, /position\s*:\s*fixed/, name + ' introduces a viewport-fixed layer');
    for (const match of css.matchAll(/scale\(([^)]*)\)/g)) {
      const value = Number(match[1]);
      // 值守条头像悬停允许 1.06 的轻微放大；其余窗口只许向内收。
      const limit = name === 'charrail' ? 1.1 : 1;
      assert.ok(!Number.isFinite(value) || value <= limit, name + ' scales outward: ' + match[0]);
    }
  }
});

test('animations and transitions are all switched off by reduced motion', () => {
  for (const [name, css] of pages) {
    const ranges = mediaRanges(css, REDUCE);
    assert.ok(ranges.length > 0, name + ' is missing a prefer-reduced-motion block');
    const body = ranges.map(([start, end]) => css.slice(start, end)).join('\n');
    assert.match(body, /animation: none !important;/, name + ' does not stop animations');
    assert.match(body, /transition: none !important;/, name + ' does not stop transitions');
    const scope = name === 'panel' ? /\.panel, \.panel \*/ : /body, body \*/;
    assert.match(body, scope, name + ' reduced-motion scope is not universal');
    const keyframes = [...css.matchAll(/@keyframes\s+([\w-]+)/g)].map((match) => match[1]);
    assert.ok(keyframes.length > 0, name + ' lost its keyframes');
    for (const keyframe of keyframes) {
      assert.match(css, new RegExp('animation:\\s*(?:[^;]*\\s)?' + keyframe.replace(/-/g, '\\-') + '\\b'), name + ' has an unused keyframe ' + keyframe);
    }
  }
});

test('panel keeps the task tree, group menu and two view modes', () => {
  assert.match(panelJs, /make\('project-mode-tree', '任务树', 'tree'\)/);
  assert.match(panelJs, /make\('project-mode-map', '架构图', 'map'\)/);
  assert.match(panelJs, /'PM 任务树'/);
  assert.match(panelJs, /projectGroup\('待处理 · '/);
  assert.match(panelJs, /projectGroup\('外包 · '/);
  assert.match(panelJs, /pm-focus/);
  assert.match(panelCss, /\.panel\.pm-focus/);
});

test('module tree keeps its renderer contract and adds only a progress bar', () => {
  assert.match(moduleView, /renderModuleTree/);
  assert.match(moduleView, /交付物 · /);
  assert.match(moduleView, /缺口 · /);
  assert.match(moduleView, /mod-progress-fill/);
  assert.match(moduleView, /--mod-progress/);
  assert.match(moduleJs, /module-tree:read/);
  assert.match(moduleJs, /pick-directory/);
  assert.match(moduleJs, /project:workspace/);
  assert.match(moduleCss, /\.mod-card::details-content/);
  assert.match(moduleCss, /\.mod-list > li::before/);
});

test('collaboration board keeps its human-facing contract', () => {
  assert.match(moduleView, /renderTeamBoard/);
  assert.match(moduleView, /tb-heart-/);
  assert.match(moduleView, /tb-avatar/);
  assert.match(moduleView, /AI 额度与花费/);
  assert.match(moduleJs, /15000/);
  assert.match(moduleJs, /module-tree:open/);
  assert.match(moduleCss, /\.tb-card \{/);
  assert.match(moduleCss, /\.tb-qbar-fill \{/);
  assert.match(moduleHtml, /协作看板/);
});

test('agent map keeps state aggregation and link semantics', () => {
  assert.match(agentJs, /function nodeStateOf/);
  assert.match(agentJs, /return 'blocked'/);
  assert.match(agentJs, /return 'working'/);
  assert.match(agentJs, /return 'ready'/);
  assert.match(agentJs, /return 'done'/);
  assert.match(agentJs, /return 'idle'/);
  assert.match(agentJs, /lk-active/);
  assert.match(agentJs, /lk-blocked/);
  assert.match(agentJs, /lk-done/);
  assert.match(agentJs, /lk-idle/);
  assert.match(agentJs, /class', 'mm-ring-track'/);
  assert.match(agentJs, /class', 'mm-ring-fill'/);
  assert.match(agentJs, /class', 'mm-arrow-head'/);
});

test('all three pages load tokens.css first and keep their script order', () => {
  for (const [name, html] of [['panel.html', panelHtml], ['moduletree.html', moduleHtml], ['agentmap.html', agentHtml]]) {
    const tokensIndex = html.indexOf('tokens.css');
    assert.ok(tokensIndex > 0, name + ' does not link tokens.css');
    assert.ok(tokensIndex < html.indexOf('<style>'), name + ' loads tokens.css after its own style');
  }
  assert.ok(panelHtml.indexOf('../shared/usage.js') < panelHtml.indexOf('panel.js'), 'panel script order changed');
  assert.ok(moduleHtml.indexOf('module-tree-view.js') < moduleHtml.indexOf('moduletree.js'), 'module tree script order changed');
  assert.ok(agentHtml.indexOf('agentmap.js') > agentHtml.indexOf('<main>'), 'agent map script order changed');
});

test('detached mode keeps a single scroll container and no clipped key text', () => {
  assert.match(panelCss, /\.panel\.pm-focus #project-results \{ max-height: none; \}/);
  assert.match(panelCss, /\.panel\.pm-focus #project-view \{ margin-top: 0; border-top: 0; padding-top: 0; \}/);
  assert.match(moduleCss, /main \{[^}]*overflow: auto;/);
  assert.match(agentCss, /\.mm-graph \{[^}]*overflow: auto;/);
  assert.match(panelCss, /\.info \.k \{[^}]*text-overflow: ellipsis;/);
  assert.match(panelCss, /\.gt-title \{[^}]*text-overflow: ellipsis;/);
  assert.match(moduleCss, /\.mod-name \{[^}]*text-overflow: ellipsis;/);
});

/* ---------- 角色值守条（T-018） ---------- */

const NOW = Date.parse('2026-12-01T10:00:00.000Z');
const railItem = (over = {}) => ({
  source: 'pm', id: 'T-001', title: '角色值守条', host: 'codex', character: 'codex',
  lane: 'working', run: { running: true, idleSec: 60 }, needsHuman: false, worktree: 'D:/worktrees/w-codex',
  lastActivityAt: new Date(NOW - 60000).toISOString(), head: 'abc1234', badges: [],
  ...over,
});
const railRadar = (lanes, hosts = []) => ({
  generatedAt: new Date(NOW).toISOString(),
  project: { name: 'ai-pet', goal: '' },
  lanes: lanes.map(([key, items]) => ({ key, label: key, items })),
  live: [],
  hosts,
  counts: Object.fromEntries(lanes.map(([key, items]) => [key, items.length])),
});
const hostFact = (over = {}) => ({
  host: 'codex', label: 'Codex', character: 'codex', provider: 'codex',
  state: 'ok', headroom: 0.82, percent: 82, note: '7天已用 18%', free: false,
  model: 'gpt-5-codex', costCny: null, ...over,
});

test('char rail defaults to summon, keeps always as an option and off destroys it', () => {
  assert.equal(defaultConfig().appearance.charRailMode, 'summon');
  assert.match(settingsHtml, /data-a="charRailMode"/);
  assert.match(settingsHtml, /value="summon"[\s\S]*?value="always"[\s\S]*?value="off"/);
  assert.match(mainSource, /function charRailModeValue\(\) \{[\s\S]*?\['summon', 'always', 'off'\]/);
  // 值守条属于 PM 扩展：基础包没启用 PM 时整条不建。
  assert.match(mainSource, /function charRailEnabled\(\) \{ return canUsePm\(\) && charRailModeValue\(\) !== 'off'; \}/);
  // 关闭时销毁窗口并停掉轮询；召唤态默认隐藏。
  assert.match(mainSource, /if \(!charRailEnabled\(\)\) \{[\s\S]*?stopCharRailPolling\(\);[\s\S]*?charRailWin\.destroy\(\);[\s\S]*?return;/);
  assert.match(mainSource, /if \(patch\.charRailOn !== undefined \|\| patch\.charRailMode !== undefined\) syncCharRail\(\);/);
  assert.match(mainSource, /charRailModeValue\(\) === 'always'\) \{\s*\n\s*charRailSummoned = true;\s*\n\s*applyCharRailVisibility\('always'\);/);
  // 默认开启：启动时同步一次。
  assert.match(mainSource, /createPetWindow\(\);\s*\n\s*syncCharRail\(\);/);
});

test('summon mode shows only on pet hover/click and auto-hides after idle or leave', () => {
  assert.match(mainSource, /function summonCharRail\(reason = 'pet'\)/);
  assert.match(mainSource, /charRailSummoned = true;/);
  assert.match(mainSource, /setTimeout\(\(\) => dismissCharRail\('summon-timeout'\), ms\)/);
  assert.match(mainSource, /CHARRAIL_SUMMON_MS = 9000/);
  assert.match(mainSource, /function leaveCharRail\(reason = 'leave'\)/);
  assert.match(mainSource, /setTimeout\(\(\) => \{ if \(!charRailPinned\) dismissCharRail\(reason\); \}, 600\)/);
  assert.match(mainSource, /function pinCharRail\(\)/);
  assert.match(mainSource, /function unpinCharRail\(\)/);
  assert.match(mainSource, /ipcMain\.on\('charrail:summon'/);
  assert.match(mainSource, /ipcMain\.on\('charrail:leave'/);
  assert.match(mainSource, /ipcMain\.on\('charrail:pin'/);
  assert.match(mainSource, /\(mode === 'always' \|\| charRailSummoned\)/);
  const petJs = read('pet.js');
  assert.match(petJs, /window\.pet\.send\('charrail:' \+ \(hit \? 'summon' : 'leave'\)\)/);
  assert.match(petJs, /window\.pet\.send\('charrail:summon'\);/);
  // 召唤态只露头像：chip/额度/标题由 compact 样式隐藏。
  assert.match(charRailCss, /\.rail\.compact \.chip[\s\S]*?\.rail\.compact \.qtext[\s\S]*?\.rail\.compact \.free[\s\S]*?display: none;/);
  assert.match(charRailJs, /compact = !!\(payload && payload\.mode === 'summon'\);/);
  assert.match(charRailJs, /if \(api\.focus\) api\.focus\(\{ host: entry\.host, character: entry\.character \}\)/);
  assert.match(preloadSource, /focus: \(target\) => ipcRenderer\.send\('charrail:focus'/);
  assert.match(preloadSource, /pin: \(\) => ipcRenderer\.send\('charrail:pin'\)/);
  assert.match(preloadSource, /unpin: \(\) => ipcRenderer\.send\('charrail:unpin'\)/);
});

test('char rail window floats, follows the pet and never steals focus', () => {
  assert.match(mainSource, /transparent: true, frame: false, resizable: false, skipTaskbar: true, hasShadow: false,\s*\n\s*alwaysOnTop: true, show: false, focusable: false/);
  assert.match(mainSource, /charRailWin\.setIgnoreMouseEvents\(true, \{ forward: true \}\);/);
  assert.match(mainSource, /charRailWin\.showInactive\(\)/);
  assert.match(mainSource, /charRailWin\.setAlwaysOnTop\(true, 'screen-saver', 2\)/);
  assert.match(mainSource, /charRailWin\.moveTop\(\)/);
  assert.match(mainSource, /geometry\.charRailPlace\(pet, areaFor\(displayFor\(pet\)\), charRailSize, 2\)/);
  // 桌宠移动/隐藏都要带上值守条。
  assert.match(mainSource, /function movePet\(x, y\) \{[^\n]*updateCharRailPosition\(\);/);
  assert.match(mainSource, /if\(!visible&&petWin\.isVisible\(\)\)\{closePanel\(\);petWin\.hide\(\);\}\s*\n\s*applyCharRailVisibility\(\);/);
  assert.match(mainSource, /ipcMain\.on\('charrail:ignore'[\s\S]*?setIgnoreMouseEvents/);
  assert.match(mainSource, /ipcMain\.on\('charrail:resize'[\s\S]*?updateCharRailPosition\(true\)/);
  // 加载完成就显示（不等 resize），并记录 shown/hidden 原因。
  assert.match(mainSource, /webContents\.on\('did-finish-load'[\s\S]*?charRailLoadDone = true;[\s\S]*?applyCharRailVisibility\('load'\)/);
  assert.match(mainSource, /log\('charrail shown:', reason \|\| 'visible'\)/);
  assert.match(mainSource, /log\('charrail hidden:', reason \|\| 'not showable'\)/);
  assert.match(mainSource, /console-message'[\s\S]*?\[charrail\]/);
  assert.match(mainSource, /on\('render-process-gone', [^\n]+recover\(details.reason\)/);
  assert.match(mainSource, /const pet = petRect\(\);/);
});

test('charrail preload bridge is unconditional and the renderer never waits on rAF to report size', () => {
  assert.match(preloadSource, /contextBridge\.exposeInMainWorld\('charRail'/);
  assert.doesNotMatch(preloadSource, /isAppPage\('charrail\.html'\)/);
  assert.match(preloadSource, /\['data', 'shown', 'closing', 'active'\]\.includes\(ch\) \? charRailOn\('charrail:' \+ ch, fn\)/);
  assert.match(charRailJs, /charrail bridge missing/);
  assert.doesNotMatch(charRailJs, /requestAnimationFrame\(/);
  assert.match(charRailJs, /function resizeNow\(geo\)/);
  assert.match(charRailJs, /api\.ready\(\);[\s\S]*?render\(\);/);
});

test('char rail groups one host per character, sorts by doing and shows 3/6 + N', () => {
  const items = [];
  for (let i = 1; i <= 8; i++) {
    items.push(railItem({ id: 'T-' + String(100 + i), host: 'h' + i, character: 'codex', title: '工单 ' + i }));
  }
  const model = charrail.buildRail({ radar: railRadar([['working', items]]), now: NOW });
  assert.equal(model.entries.length, 8);
  assert.equal(model.collapsed.length, 3);
  assert.equal(model.more.collapsed, 5);
  assert.equal(model.expanded.length, 6);
  assert.equal(model.more.expanded, 2);
  // 同一宿主多张工单 = 一个角色 + 角标数量。
  const multi = charrail.buildRail({
    radar: railRadar([['working', [railItem({ id: 'T-201' }), railItem({ id: 'T-202' })]]]),
    now: NOW,
  });
  assert.equal(multi.entries.length, 1);
  assert.equal(multi.entries[0].count, 2);
  assert.equal(multi.entries[0].extra, 1);
  assert.equal(multi.entries[0].chip.id, 'T-201');
  assert.equal(multi.entries[0].worktree, 'w-codex');
});

test('char rail renders the four ring states and keeps quota unknown when missing', () => {
  const radar = railRadar([
    ['working', [railItem({ id: 'T-301', host: 'codex', character: 'codex' })]],
    ['blocked', [railItem({ id: 'T-302', host: 'claude', character: 'claude', lane: 'blocked', summary: '等你答复' })]],
    ['confirm', [railItem({ id: 'T-303', host: 'zcode', character: 'zcode', lane: 'confirm', needsHuman: true })]],
  ], [
    hostFact({ host: 'codex', state: 'ok', headroom: 0.82 }),
    hostFact({ host: 'claude', label: 'Claude Code', character: 'claude', provider: 'relay', state: 'exhausted', headroom: 0, percent: 0 }),
    hostFact({ host: 'zcode', label: 'Zcode', character: 'zcode', provider: 'zhipu', state: 'low', headroom: 0.12, percent: 12, free: true }),
    hostFact({ host: 'cursor', label: 'Cursor', character: 'grok', provider: 'cursor', state: 'unknown', headroom: null, percent: null }),
  ]);
  const model = charrail.buildRail({ radar, rates: { codex: { kind: 'window', perHour: 2.1 } }, now: NOW, activeHosts: ['cursor'] });
  const byHost = Object.fromEntries(model.entries.map((entry) => [entry.host, entry]));
  assert.equal(byHost.codex.state, 'working');
  assert.equal(byHost.codex.stateLabel, '执行中');
  assert.equal(byHost.codex.quota.rateLabel, '↓2.1%/h');
  assert.deepEqual(model.entries.map(entry => entry.host), ['codex']);
  assert.equal(model.totals.blocked, 1);
  assert.equal(model.totals.confirm, 1);
  const running = charrail.buildRail({ radar, now: NOW, runningHosts: ['cursor', 'claude', 'zcode'] });
  const quotas = Object.fromEntries(running.entries.map(entry => [entry.host, entry.quota]));
  assert.deepEqual([quotas.claude.state, quotas.zcode.state, quotas.cursor.state], ['exhausted', 'low', 'unknown']);
  assert.equal(quotas.cursor.percent, null);
});

test('char rail state classes and reduced motion are present in the renderer', () => {
  for (const state of ['working', 'confirm', 'blocked', 'idle']) {
    assert.match(charRailCss, new RegExp('\\.host\\[data-state="' + state + '"\\]'), state + ' ring state missing');
  }
  // 四态改为静态边框色 + 轻微光晕：值守条常驻窗口不再跑 infinite 动画。
  assert.match(charRailCss, /\.host\[data-state="working"\] \.ring \{[^}]*border-color: var\(--color-ok\);[^}]*box-shadow: 0 0 0 3px/);
  assert.match(charRailCss, /\.host\[data-state="blocked"\] \.face[^{]*\{[^}]*grayscale/);
  assert.match(charRailCss, /\.host\[data-placeholder="true"\] \.face[^{]*\{[^}]*grayscale/);
  assert.match(charRailCss, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*animation: none !important;[\s\S]*transition: none !important;/);
  assert.match(charRailHtml, /tokens\.css[\s\S]*<style>/);
  assert.match(charRailJs, /classList\.add\('in', 'entering'\)/);
  assert.match(charRailJs, /charRail\.open|api\.open/);
});

test('rail chooses one important visible event and discarded events never claim cooldown', () => {
  assert.equal(charrail.TEXT_MAX, 24);
  const long = charrail.bubbleLine('一'.repeat(40));
  assert.equal(Array.from(long).length, 24);
  assert.ok(long.endsWith('…'));
  const confirm = { type: 'submitted', id: 'T-401', host: 'codex', source: 'pm',
    title: '需要人工看的改动', character: 'codex', needsHuman: true, dedupeKey: 'T-401:->confirm:abc' };
  const ordinary = { ...confirm, needsHuman: false, dedupeKey: 'review' };
  const low = { ...confirm, type: 'quota', quotaState: 'low', dedupeKey: 'quota:low' };
  const hidden = { ...confirm, type: 'blocked', host: 'dsh', dedupeKey: 'hidden' };
  const lower = { ...confirm, type: 'stale', host: 'codex', dedupeKey: 'stale' };
  let policy = alertPolicy.emptyPolicy();
  const used = [];
  const deliver = (event) => {
    used.push(event.dedupeKey);
    const verdict = alertPolicy.gate({ mode: 'quiet', interacting: true, host: event.host, now: NOW, policy });
    policy = verdict.policy;
    return verdict.allow ? verdict.channel : null;
  };

  const options = { visibleHosts: new Set(['codex']), deliver, project: path.resolve('a'), now: NOW };
  const first = charrail.planBubbles({ ...options, events: [ordinary, low, hidden, lower, confirm] });
  assert.deepEqual(used, [confirm.dedupeKey]);
  assert.deepEqual(first.active, first.added);
  assert.equal(first.active.length, 1);
  assert.equal(first.active[0].itemId, 'T-401');
  assert.equal(first.active[0].text, 'T-401 完成，等你确认');
  assert.equal(first.active[0].title, confirm.title);
  assert.equal(first.active[0].expiresAt, NOW + charrail.BUBBLE_MS);
  assert.deepEqual(Object.keys(policy.lastPopupByHost), ['codex']);

  const duplicate = charrail.planBubbles({ ...options, events: [confirm, hidden], ledger: first.ledger,
    now: NOW + 1000, visibleHosts: new Set(['codex', 'dsh']) });
  assert.equal(duplicate.active.length, 0, '未弹的条目也不能在展开后补弹');
  assert.deepEqual(used, [confirm.dedupeKey]);
  const otherProject = charrail.planBubbles({ ...options, events: [confirm], project: path.resolve('b'),
    ledger: first.ledger, deliver: () => 'bubble' });
  assert.equal(otherProject.active.length, 1, '两个项目的同号任务独立去重');
});

test('rail drops live bubbles in quiet or when their anchor vanishes, without replaying queued events', () => {
  const confirm = { type: 'submitted', id: 'T-401', host: 'codex', source: 'pm', needsHuman: true, dedupeKey: 'confirm' };
  const blocked = { ...confirm, type: 'blocked', host: 'zcode', dedupeKey: 'blocked' };
  const quota = { ...confirm, type: 'quota', quotaState: 'exhausted', host: 'claude', source: 'quota',
    providerId: 'relay-primary', providerLabel: '团队中转', dedupeKey: 'quota:exhausted' };
  const first = charrail.planBubbles({ events: [confirm], now: NOW });
  const upgraded = charrail.planBubbles({ events: [quota, blocked], active: first.active, now: NOW + 1 });
  assert.deepEqual(upgraded.active.map((message) => message.host), ['zcode']);
  const expired = charrail.planBubbles({ active: upgraded.active, now: NOW + charrail.BUBBLE_MS + 1 });
  assert.equal(expired.active.length, 0);
  const hidden = charrail.planBubbles({ active: upgraded.active, visibleHosts: new Set(['codex']), now: NOW + 2 });
  assert.equal(hidden.active.length, 0);
  const quiet = charrail.planBubbles({ events: [quota], active: first.active, now: NOW + 2, quiet: true,
    deliver: () => assert.fail('quiet must not reach gate') });
  assert.equal(quiet.active.length, 0);
  assert.equal(Object.keys(quiet.ledger.seen).length, 1);
  assert.equal(Object.keys(quiet.ledger.bubbles).length, 0);
  assert.equal(charrail.planBubbles({ events: [quota], ledger: quiet.ledger, now: NOW + 3 }).active.length, 0);
  const exhausted = charrail.planBubbles({ events: [confirm, quota], now: NOW + 2 });
  assert.equal(exhausted.active[0].providerId, 'relay-primary');
  assert.equal(exhausted.active[0].title, '团队中转');
  assert.equal(exhausted.active[0].label, '额度已用完');
});

test('rail bubble names an acceptance gap and drops lease jargon', () => {
  const gapEvent = {
    type: 'submitted', id: 'T-043', host: 'codex', source: 'pm', needsHuman: true,
    title: '梳理需要用户处理的项目管理与交接气泡', gap: '安装包签名还没验', dedupeKey: 'gap',
  };
  const planned = charrail.planBubbles({ events: [gapEvent], now: NOW });
  assert.equal(planned.active[0].label, '验收有缺口');
  assert.match(planned.active[0].title, /安装包签名还没验/);
  assert.match(planned.active[0].hint, /点开项目进度/);
  assert.match(charrail.bubbleText({ type: 'submitted', id: 'T-043', gap: '安装包签名还没验' }), /验收有缺口/);
  assert.doesNotMatch(charrail.bubbleText({ type: 'lease-expired', id: 'T-043' }), /租约/);
  const lease = charrail.planBubbles({
    events: [{ ...gapEvent, type: 'lease-expired', dedupeKey: 'lease' }], now: NOW,
  });
  assert.equal(lease.active[0].label, '认领已过期');
  assert.match(lease.active[0].hint, /点开项目进度/);
});

test('radar exposes hosts and only badges lease expiry on working or queued items', () => {
  const now = Date.parse('2026-12-01T10:00:00.000Z');
  const radar = teamRadar.buildRadar({
    status: {
      workers: [], modules: [], leases: [],
      hosts: [
        { host: 'codex', label: 'Codex', state: 'low', headroom: 0.28, note: '7天已用 72%', free: false, model: 'gpt-5-codex', costCny: 1.5 },
        { host: 'zcode', label: 'Zcode', state: 'ok', headroom: 1, note: '免费体验', free: true },
      ],
    },
    hostConfig: { hosts: { codex: { label: 'Codex', provider: 'codex' }, claude: { label: 'Claude Code', provider: 'relay' }, zcode: { label: 'Zcode', provider: 'zhipu' } } },
    now,
  });
  const codex = radar.hosts.find((host) => host.host === 'codex');
  assert.deepEqual(codex, {
    host: 'codex', harness: 'codex', label: 'Codex', harnessLabel: 'Codex', character: 'codex', provider: 'codex',
    quotaSource: 'codex', state: 'low', headroom: 0.28, percent: 28, note: '7天已用 72%', free: false,
    model: 'gpt-5-codex', harnessModel: 'gpt-5-codex',
    observedModel: '', observedModelLabel: '未知', observedModelSource: '', observedAt: '', observedCharacter: '',
    costCny: 1.5,
  });
  const claude = radar.hosts.find((host) => host.host === 'claude');
  assert.equal(claude.state, 'unknown');
  assert.equal(claude.headroom, null);
  assert.equal(claude.character, 'claude');

  const legacyBoard = {
    tasks: {
      'T-601': { id: 'T-601', title: '待确认的票', status: '待验收', needsHuman: true, claim: { owner: 'w', expiresAt: now - 60000 } },
      'T-602': { id: 'T-602', title: '排队中的票', status: 'open', claim: { owner: 'w', expiresAt: now - 60000 } },
    },
  };
  const board = teamRadar.buildRadar({ legacyBoard, now });
  const confirm = board.lanes.find((lane) => lane.key === 'confirm').items[0];
  assert.equal(confirm.id, 'T-601');
  assert.ok(!confirm.badges.includes('租约过期'), '待确认项不该挂租约过期徽标');
  const queued = board.lanes.find((lane) => lane.key === 'queued').items[0];
  assert.equal(queued.id, 'T-602');
  assert.ok(queued.badges.includes('租约过期'));
});

test('char rail events attach the host and stay silent on the first radar snapshot', () => {
  const first = railRadar([
    ['working', [railItem({ id: 'T-701', host: 'codex', character: 'codex' })]],
    ['confirm', [railItem({ id: 'T-702', host: 'zcode', character: 'zcode', lane: 'confirm', needsHuman: true })]],
    ['landed', [railItem({ id: 'T-700', host: 'codex', character: 'codex', lane: 'landed' })]],
  ], [hostFact({ host: 'codex', state: 'ok', headroom: 0.9 }), hostFact({ host: 'zcode', character: 'zcode', provider: 'zhipu', state: 'low', headroom: 0.2 })]);
  const second = railRadar([
    ['working', [railItem({ id: 'T-701', host: 'codex', character: 'codex' })]],
    ['confirm', [
      railItem({ id: 'T-702', host: 'zcode', character: 'zcode', lane: 'confirm', needsHuman: true }),
      railItem({ id: 'T-704', host: 'zcode', character: 'zcode', lane: 'confirm', needsHuman: true }),
    ]],
    ['blocked', [railItem({ id: 'T-703', host: 'claude', character: 'claude', lane: 'blocked' })]],
  ], [hostFact({ host: 'codex', state: 'ok', headroom: 0.9, percent: 90 }), hostFact({ host: 'zcode', label: 'Zcode', character: 'zcode', provider: 'zhipu', state: 'exhausted', headroom: 0, percent: 0 })]);

  const initial = charrail.collectEvents({ prev: null, next: first, seen: new Set() });
  assert.equal(initial.filter((event) => event.type === 'submitted').length, 0, '首帧不能把历史 confirm 全弹一遍');
  assert.equal(initial.filter((event) => event.type === 'landed').length, 0, '首帧不能把历史已落地全弹一遍');
  assert.equal(initial.filter((event) => event.type === 'quota').length, 0, '没有上一帧就没有额度变化');
  const events = charrail.collectEvents({ prev: first, next: second, seen: new Set() });
  const confirmEvent = events.find((event) => event.type === 'submitted');
  assert.equal(confirmEvent.host, 'zcode');
  assert.equal(confirmEvent.character, 'zcode');
  const quotaEvent = events.find((event) => event.type === 'quota');
  assert.equal(quotaEvent.host, 'zcode');
  assert.equal(quotaEvent.text, 'Zcode · 额度剩 0%');
  assert.equal(quotaEvent.quotaState, 'exhausted');
  assert.equal(quotaEvent.providerId, 'zhipu');
  const blockedEvent = events.find((event) => event.type === 'blocked');
  assert.equal(blockedEvent.host, 'claude');
});

test('rail ignores first-frame stale tasks and quota changes after account switch', () => {
  const work = { id: 'T-703', host: 'codex', character: 'codex', lane: 'working' };
  const first = railRadar([['working', [railItem({ ...work, idleMinutes: 179, leaseExpired: false })]]],
    [hostFact({ provider: 'old', state: 'ok' })]);
  const later = railRadar([['working', [railItem({ ...work, idleMinutes: 181, leaseExpired: true })]]],
    [hostFact({ provider: 'new', state: 'exhausted' })]);
  assert.deepEqual(charrail.collectEvents({ prev: null, next: later }), []);
  const events = charrail.collectEvents({ prev: first, next: later });
  assert.deepEqual(events.map((event) => event.type), ['stale', 'lease-expired']);
  assert.deepEqual(charrail.collectEvents({ prev: later, next: later }), []);
});

test('rail resolves same ticket numbers from different boards independently before selection', () => {
  const as = (source, host, lane) => railItem({ id: 'T-701', source, host, lane, head: '' });
  const before = railRadar([['working', [as('legacy', 'claude', 'working'), as('pm', 'codex', 'working')]]]);
  const after = railRadar([['blocked', [as('legacy', 'claude', 'blocked'), as('pm', 'codex', 'blocked')]]]);
  const events = charrail.collectEvents({ prev: before, next: after }).filter((event) => event.type === 'blocked');
  assert.deepEqual(events.map((event) => event.source), ['legacy', 'pm']);
  const result = charrail.planBubbles({ events, visibleHosts: new Set(['codex']), now: NOW });
  assert.equal(result.active[0].source, 'pm');
  assert.equal(result.active[0].itemId, 'T-701');
});

test('char rail writes its dedupe ledger under the app data directory', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-charrail-'));
  const file = charrail.eventLedgerPath(dir);
  assert.equal(path.basename(file), 'team-radar-events.json');
  assert.equal(await charrail.writeEventLedger(dir, { seen: { k: new Date(NOW).toISOString() }, bubbles: { k: new Date(NOW).toISOString() } }), true);
  const back = await charrail.readEventLedger(dir);
  assert.ok(back.seen.k);
  assert.ok(back.bubbles.k);
  assert.equal(back.version, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

/* ---------- 六泳道驾驶舱（T-019） ---------- */

const CP_NOW = Date.parse('2026-12-02T09:00:00.000Z');

// 一套真实形状的雷达：PM 票 + 旧板 + git 事实 + 四类工作树。
function cockpitFixture() {
  const status = {
    schemaVersion: 1,
    workers: [
      { ticketId: 'T-101', workerId: 'w-cdp', host: 'codex', run: { running: true, idleSec: 20, log: 'D:/ai-pet/.team/runs/w-cdp.codex.log', cwd: 'D:/ai-pet.wt/w-cdp', changedFiles: 3 } },
      { ticketId: 'T-102', workerId: 'w-rail', host: 'zcode', run: { running: true, idleSec: 60 } },
    ],
    modules: [], leases: [], hosts: [],
  };
  const tickets = [
    { id: 'T-101', title: '六泳道驾驶舱', status: 'working', assignment: { workerId: 'w-cdp', worktree: 'D:/ai-pet.wt/w-cdp', branch: 'team/w-cdp' }, reports: [{ conclusion: '正在接面板', at: '2026-12-02T08:59:00Z' }] },
    { id: 'T-102', title: '角色值守条', status: 'working', assignment: { workerId: 'w-rail', worktree: 'D:/ai-pet.wt/w-rail', branch: 'team/w-rail' } },
    { id: 'T-103', title: '已完成票', status: 'done' },
    { id: 'T-104', title: '待验收票', status: 'ready', assignment: { worktree: 'D:/ai-pet.wt/w-review' } },
  ];
  const legacyBoard = { tasks: {
    'T-201': { id: 'T-201', title: '已合入待确认', status: '待验收', needsHuman: true, dispatch: { worktree: 'D:/ai-pet.wt/w-done', branch: 'team/w-done' }, evidence: [{ head: 'abc1234', exit: 0, at: '2026-12-02T08:00:00Z', command: 'npm test', needsHuman: true }] },
    'T-202': { id: 'T-202', title: '等接口', status: '阻塞', blockedReason: '接口没回' },
    'T-203': { id: 'T-203', title: '排队中的票', status: '待认领' },
    'T-204': { id: 'T-204', title: '未合入待确认', status: '待验收', needsHuman: true, dispatch: { worktree: 'D:/ai-pet.wt/w-cdp', branch: 'team/w-cdp' }, evidence: [{ head: 'def5678', exit: 0, at: '2026-12-02T08:30:00Z', needsHuman: true }] },
  } };
  const worktrees = [
    { path: 'D:/ai-pet.wt/w-cdp', branch: 'team/w-cdp', head: 'aaa1111', dirty: 2 },
    { path: 'D:/ai-pet.wt/w-rail', branch: 'team/w-rail', head: 'bbb2222', dirty: 0 },
    { path: 'D:/ai-pet.wt/w-done', branch: 'team/w-done', head: 'ccc3333', dirty: 0 },
    { path: 'D:/ai-pet.wt/product-build', branch: '', head: 'ddd4444', dirty: 0 },
    { path: 'D:/ai-pet.wt/orphan-tree', branch: '', head: 'eee5555', dirty: 0 },
  ];
  const gitFacts = {
    main: 'main0000',
    branches: {
      'team/w-cdp': { landed: false, changedFiles: 4, head: 'aaa1111' },
      'team/w-rail': { landed: 'ancestor', changedFiles: 2, head: 'bbb2222' },
      'team/w-done': { landed: 'ancestor', changedFiles: 3, head: 'ccc3333' },
    },
    merged: [], unknownShas: [], worktrees,
  };
  return teamRadar.buildRadar({ status, tickets, legacyBoard, worktrees, gitFacts, now: CP_NOW });
}

test('cockpit lists six lanes in spec order with counts and the one-line headline', () => {
  const model = cockpit.buildCockpit(cockpitFixture(), { now: CP_NOW });
  assert.deepEqual(model.lanes.map((lane) => lane.key), ['confirm', 'review', 'working', 'queued', 'landed', 'blocked']);
  assert.deepEqual(model.lanes.map((lane) => lane.label), ['等你确认', '待验收', '正在做', '排队', '已落地', '卡住']);
  assert.deepEqual(model.lanes.map((lane) => lane.count), [2, 1, 2, 1, 1, 1]);
  assert.deepEqual(model.counts, { confirm: 2, review: 1, working: 2, queued: 1, landed: 1, blocked: 1 });
  assert.equal(model.summary.headline, '现在 2 个 Agent 在干 · 2 项等你确认');
  const confirm = model.lanes[0].items;
  assert.deepEqual(confirm.map((card) => card.id), ['T-201', 'T-204']);
  assert.ok(confirm.every((card) => card.canAck), '等你确认的卡片必须能写台账');
  assert.ok(confirm[0].badges.includes('已合入 main'));
  assert.ok(confirm[1].badges.includes('未合入'));
  assert.equal(confirm[0].worktreeName, 'w-done');
  assert.equal(confirm[0].hostLabel, '旧任务板');
  assert.equal(confirm[0].lastActivityLabel, '1 小时前');
  const working = model.lanes.find((lane) => lane.key === 'working').items;
  assert.equal(working[0].run.log, 'D:/ai-pet/.team/runs/w-cdp.codex.log');
  assert.ok(working.every((card) => !card.canAck), '进行中的卡片不该出现验收按钮');
});

test('cockpit renderer wires six lanes, ack buttons, worktree groups and empty state', () => {
  assert.match(panelJs, /let projectMode = 'cockpit'/);
  assert.match(panelJs, /make\('project-mode-cockpit', '驾驶舱', 'cockpit'\)/);
  assert.match(panelJs, /make\('project-mode-tree', '任务树', 'tree'\)/);
  assert.match(panelJs, /make\('project-mode-map', '架构图', 'map'\)/);
  assert.match(panelJs, /projectView\.open = true/);
  assert.match(panelJs, /function cpCard/);
  assert.match(panelJs, /cp-lane-/);
  assert.match(panelJs, /dataset\.ack = 'ok'/);
  assert.match(panelJs, /dataset\.ack = 'issue'/);
  assert.match(panelJs, /'一行原因（必填）'/);
  assert.match(panelJs, /window\.cockpit\.ack/);
  assert.match(panelJs, /function cpWorktrees/);
  assert.match(panelJs, /只显示，不自动删除任何工作树。/);
  assert.match(panelJs, /cpEmpty\('现在没有任务在跑'/);
  for (const lane of ['confirm', 'review', 'working', 'queued', 'landed', 'blocked']) {
    assert.match(panelCss, new RegExp('\\.cp-lane-' + lane), 'lane style missing: ' + lane);
  }
  for (const group of ['active', 'landed', 'scratch', 'orphan']) {
    assert.match(panelCss, new RegExp('\\.cp-wt-' + group), 'worktree group style missing: ' + group);
  }
  assert.match(panelCss, /\.cp-headline/);
  assert.match(panelCss, /\.cp-ack-ok/);
  assert.match(panelCss, /\.cp-ack-issue/);
  assert.match(panelHtml, /六泳道驾驶舱/);
});

test('cockpit keeps its lane body in a capped scroll area with fixed headline and counts', () => {
  assert.match(panelCss, /\.cp-scroll \{[^}]*max-height: min\(420px, 60vh\);[^}]*overflow-y: auto;[^}]*overflow-x: hidden;/);
  assert.match(panelJs, /counts\.className = 'cp-counts';/);
  assert.match(panelJs, /top\.append\(counts\);/);
  assert.match(panelJs, /scroll\.className = 'cp-scroll';/);
  assert.match(panelJs, /projectResults\.append\(scroll\);/);
  const topIndex = panelJs.indexOf('projectResults.append(top);');
  const scrollIndex = panelJs.indexOf('projectResults.append(scroll);');
  assert.ok(topIndex > 0 && scrollIndex > topIndex, '顶部一句话和计数必须在滚动区之外、之前');
  assert.match(panelCss, /\.cp-count-confirm/);
  assert.match(panelCss, /\.cp-count-working/);
  assert.match(panelCss, /\.cp-count-landed/);
  assert.match(panelCss, /\.cp-count-blocked/);
});

test('cockpit lanes show five cards then a remaining-count expander for every lane', () => {
  assert.match(panelJs, /const limit = 5;/);
  assert.match(panelJs, /more\.textContent = '还有 ' \+ rest\.length \+ ' 条';/);
  assert.match(panelJs, /cockpitTarget\?\.id === card\.id && cockpitTarget\?\.source === card\.source/);
  assert.match(panelJs, /for \(const lane of model\.lanes\) lanes\.append\(cpLane\(lane\)\);/);
  // 展开器在通用泳道逻辑里，已落地/卡住同样只显示 5 条。
  assert.match(panelCss, /\.cp-more/);
});

test('worktree section is collapsed by default and keeps counts in its summary', () => {
  assert.match(panelJs, /function cpWorktrees\(worktrees\) \{[\s\S]*?const detail = document\.createElement\('details'\);/);
  assert.match(panelJs, /summary\.className = 'cp-wt-summary';/);
  assert.match(panelJs, /'共 ' \+ worktrees\.summary\.total \+ ' 个 · 可清理 ' \+ worktrees\.summary\.cleanable \+ ' 个'/);
  assert.match(panelJs, /body\.className = 'cp-wt-body';/);
  assert.doesNotMatch(panelJs, /cp-worktrees[^\n]*\.open = true/);
  assert.match(panelCss, /\.cp-wt-body \{[^}]*max-height: 180px;[^}]*overflow-y: auto;/);
});

test('acceptance cards put decisions and approved deliverables ahead of optional evidence', () => {
  const card = panelJs.slice(panelJs.indexOf('  function cpCard(card)'), panelJs.indexOf('  function cpEvidence(card)'));
  assert.match(card, /cpFact\(outcome, '结论', card\.summary\)/);
  assert.match(card, /cpFact\(outcome, '缺口', card\.gap\)/);
  assert.match(card, /card\.deliverablePath && window\.cockpit\?\.openAcceptanceDeliverable/);
  assert.match(card, /openAcceptanceDeliverable\(\{\s*root: cockpitRoot, id: card\.id, source: card\.source, head: card\.head,\s*\}\)/);
  assert.ok(card.indexOf('body.append(cpAckBox(card))') < card.indexOf('body.append(evidence)'));
  assert.match(card, /evidence\.className = 'cp-evidence'/);
  assert.doesNotMatch(card, /evidence\.open\s*=/);
  assert.match(panelJs, /card\.source === 'legacy'\) cpFact\(body, '涉及文件', card\.deliverable\)/);
});

test('cockpit stays inside the panel width at narrow and zoomed layouts', () => {
  assert.match(panelCss, /\.cp-lanes \{[^}]*grid-template-columns: repeat\(auto-fit, minmax\(200px, 1fr\)\);/);
  assert.match(panelCss, /\.cp-wt-groups \{[^}]*grid-template-columns: repeat\(auto-fit, minmax\(140px, 1fr\)\);/);
  assert.match(panelCss, /\.cp-card \{[^}]*min-width: 0;[^}]*max-width: 100%;/);
  assert.match(panelCss, /\.cp-title \{[^}]*min-width: 0;[^}]*text-overflow: ellipsis;/);
  assert.match(panelCss, /#project-results \{[^}]*overflow-x: hidden;/);
  assert.match(panelCss, /\.cp-meta-item \{[^}]*min-width: 0;/);
  assert.match(panelCss, /\.cp-rail-branch \{[^}]*max-width: 100%;/);
});

test('cockpit ack writes team-acks.json and moves the item across lanes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-cockpit-'));
  const head = 'abc1234';
  const legacyBoard = { tasks: { 'T-901': { id: 'T-901', title: '待确认的票', status: '待验收', needsHuman: true, evidence: [{ head }] } } };
  const radarInput = { projectRoot: dir, legacyBoard, userDataDir: dir, now: CP_NOW };
  const before = teamRadar.buildRadar(radarInput);
  assert.equal(before.lanes.find((lane) => lane.key === 'confirm').items.length, 1);

  const record = await cockpit.writeAck(dir, { projectRoot: dir, id: 'T-901', decision: 'ok', head });
  assert.equal(record.decision, 'ok');
  assert.equal(record.by, 'sponsor');
  assert.ok(Number.isFinite(Date.parse(record.at)));
  assert.equal(path.basename(cockpit.ackLedgerPath(dir)), 'team-acks.json');
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'team-acks.json'), 'utf8'));
  assert.equal(saved.version, 2);
  assert.equal(Object.values(saved.scopedAcks)[0].decision, 'ok');

  const okRadar = teamRadar.buildRadar(radarInput);
  assert.deepEqual(okRadar.lanes.find((lane) => lane.key === 'confirm').items, []);
  assert.deepEqual(okRadar.lanes.find((lane) => lane.key === 'landed').items.map((item) => item.id), ['T-901']);

  await assert.rejects(() => cockpit.writeAck(dir, { projectRoot: dir, id: 'T-901', head, decision: 'issue', note: '   ' }), /有问题必须填一行原因/);
  await cockpit.writeAck(dir, { projectRoot: dir, id: 'T-901', head, decision: 'issue', note: '按钮错位' });
  const issueRadar = teamRadar.buildRadar(radarInput);
  const blocked = issueRadar.lanes.find((lane) => lane.key === 'blocked').items;
  assert.deepEqual(blocked.map((item) => item.id), ['T-901']);
  assert.equal(blocked[0].ack.note, '按钮错位');
  const model = cockpit.buildCockpit(issueRadar, { now: CP_NOW });
  const card = model.lanes.find((lane) => lane.key === 'blocked').items[0];
  assert.equal(card.ack.decision, 'issue');
  assert.equal(card.ack.note, '按钮错位');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('cockpit groups worktrees into active, cleanable landed, scratch and orphan', () => {
  const model = cockpit.buildCockpit(cockpitFixture(), { now: CP_NOW });
  assert.deepEqual(model.worktrees.groups.map((group) => group.label), ['进行中', '已落地可清理', '构建临时', '无主']);
  assert.deepEqual(model.worktrees.groups.map((group) => group.count), [2, 1, 1, 1]);
  assert.deepEqual(model.worktrees.summary, { total: 5, cleanable: 1, active: 2, landed: 1, scratch: 1, orphan: 1 });
  assert.equal(model.worktrees.groups.find((group) => group.key === 'landed').cleanable, 1);
  assert.equal(model.worktrees.groups.find((group) => group.key === 'active').items[0].name, 'w-cdp');
});

test('cockpit tray badge shows confirm plus blocked and the menu item opens the panel', () => {
  const pulse = cockpit.trayPulse({ counts: { confirm: 21, blocked: 2 } });
  assert.deepEqual(pulse, {
    confirm: 21, blocked: 2, total: 23,
    label: '21 项等你确认 · 2 项卡住', tooltip: 'Spectretta · 21 项等你确认 · 2 项卡住',
  });
  const clean = cockpit.trayPulse({ counts: { confirm: 0, blocked: 0 } });
  assert.equal(clean.total, 0);
  assert.equal(clean.label, '');
  assert.equal(clean.tooltip, 'Spectretta');
  assert.equal(cockpit.trayPulse(null).total, 0);
  // 复用角色值守条的雷达轮询结果；不新增第二个定时器。
  assert.match(mainSource, /applyTeamPulse\(radar\)/);
  assert.match(mainSource, /const pulse = typeof teamPulse/);
  assert.match(mainSource, /pulse\.total/);
  assert.match(mainSource, /teamPulse\?\.tooltip/);
  assert.match(mainSource, /id: 'team-confirm', label: pulse\.label/);
  assert.doesNotMatch(mainSource, /'📊 ' \+ pulse\.label/);
  assert.match(mainSource, /ipcMain\.handle\('cockpit:read'/);
  assert.match(mainSource, /ipcMain\.handle\('cockpit:ack'/);
  assert.match(mainSource, /cockpit\.writeAck\(userData/);
  assert.match(mainSource, /ipcMain\.handle\('cockpit:open'/);
});

test('cockpit renders an empty six-lane model without throwing', () => {
  const emptyRadar = teamRadar.buildRadar({ now: CP_NOW });
  const model = cockpit.buildCockpit(emptyRadar, { now: CP_NOW });
  assert.equal(model.empty, true);
  assert.equal(model.summary.headline, '现在 0 个 Agent 在干 · 0 项等你确认');
  assert.deepEqual(model.lanes.map((lane) => lane.count), [0, 0, 0, 0, 0, 0]);
  assert.deepEqual(model.worktrees.groups.map((group) => group.count), [0, 0, 0, 0]);
  assert.equal(model.worktrees.summary.total, 0);
  assert.doesNotThrow(() => cockpit.buildCockpit(null, { now: CP_NOW }));
  assert.equal(cockpit.buildCockpit(null, { now: CP_NOW }).empty, true);
});

test('panel exposes Claude Code project candidates and external-session cards', () => {
  assert.match(panelHtml, /id="project-picks"/);
  assert.match(panelCss, /\.project-pick/);
  assert.match(panelJs, /function loadProjectPicks/);
  assert.match(panelJs, /window\.projectPanel\.candidates/);
  assert.match(panelJs, /projectOrigin = '来自 Claude 会话'/);
  assert.match(panelJs, /function cpExternal/);
  assert.match(panelJs, /外部执行会话/);
  assert.match(panelCss, /\.cp-external/);
  assert.match(preloadSource, /candidates: \(\) => ipcRenderer\.invoke\('project:candidates'\)/);
  assert.match(mainSource, /ipcMain\.handle\('project:candidates'/);
  assert.match(mainSource, /claudeSessions\.projectCandidates/);
  assert.match(mainSource, /claudeDirs: transcriptDirs\('claude'\)/);
});

test('a recent Claude Code conversation alone does not create an executor', () => {
  const now = Date.parse('2026-12-03T08:00:00.000Z');
  const radar = teamRadar.buildRadar({
    projectRoot: 'D:/ai-pet',
    now,
    externalSessions: [{
      id: 'claude:session-1', host: 'claude', hostLabel: 'Claude Code', character: 'claude',
      project: 'D:/ai-pet/archive/worktrees/T-061', projectName: '具身智能',
      title: 'Claude Code 建会话方式疑问', sessionId: 'session-1',
      lastActivityAt: new Date(now - 2 * 60000).toISOString(),
      active: true, hasTeam: true,
      projectTickets: [{ id: 'T-061', title: '运动预检', status: 'assigned', source: 'pm', scope: 'project' }],
    }],
  });
  const model = charrail.buildRail({ radar, now });
  assert.equal(model.entries.length, 0);
  const executing = charrail.buildRail({ radar, now, runningHosts: ['claude'] }).entries[0];
  assert.equal(executing.host, 'claude');
  assert.deepEqual(executing.tickets, []);
  assert.equal(executing.project, '');

  const staleRadar = teamRadar.buildRadar({
    projectRoot: 'D:/ai-pet',
    now,
    externalSessions: [{
      id: 'claude:session-2', host: 'claude', project: 'E:/old', projectName: 'old',
      title: '旧会话', sessionId: 'session-2',
      lastActivityAt: new Date(now - 2 * 3600e3).toISOString(),
      active: false, stale: true, hasTeam: true,
    }],
  });
  assert.equal(charrail.buildRail({ radar: staleRadar, now }).entries.some((item) => item.host === 'claude'), false,
    '超过活动窗口的 Claude 会话不能一直占着值守条');
});

/* ---------- 提醒门槛（T-018 用户反馈） ---------- */

const alertEmpty = () => alertPolicy.emptyPolicy();

test('alerts default to quiet: inactive hosts only update badges, active or interacting hosts may pop', () => {
  assert.equal(defaultConfig().notify.alertMode, 'quiet');
  assert.equal(alertPolicy.normalizeMode(undefined), 'quiet');
  assert.equal(alertPolicy.normalizeMode('nonsense'), 'quiet');
  assert.match(settingsHtml, /data-n="alertMode"/);
  const inactive = alertPolicy.gate({ mode: 'quiet', host: 'codex', hostActive: false, interacting: false, now: NOW, policy: alertEmpty() });
  assert.equal(inactive.allow, false);
  assert.equal(inactive.channel, null);
  assert.equal(inactive.reason, 'inactive');
  assert.equal(inactive.policy.lastPopupAt, '', '只更新角标时不能占用冷却');
  const active = alertPolicy.gate({ mode: 'quiet', host: 'codex', hostActive: true, interacting: false, now: NOW, policy: alertEmpty() });
  assert.equal(active.allow, true);
  assert.equal(active.channel, 'bubble');
  const interacting = alertPolicy.gate({ mode: 'quiet', host: 'codex', hostActive: false, interacting: true, now: NOW, policy: alertEmpty() });
  assert.equal(interacting.allow, true);
  assert.equal(interacting.channel, 'bubble');
  assert.equal(alertPolicy.gate({ mode: 'toast', host: 'codex', now: NOW, policy: alertEmpty() }).channel, 'toast');
  assert.equal(alertPolicy.gate({ mode: 'bubble', host: 'codex', now: NOW, policy: alertEmpty() }).channel, 'bubble');
  // 安静 + 不活跃：事件不进入气泡预算，但值守条仍有待确认角标。
  const radar = railRadar([
    ['confirm', [railItem({ id: 'T-801', host: 'zcode', character: 'zcode', lane: 'confirm', needsHuman: true })]],
  ], [hostFact({ host: 'zcode', label: 'Zcode', character: 'zcode', state: 'low', headroom: 0.2 })]);
  const model = charrail.buildRail({ radar, now: NOW });
  assert.equal(model.entries.length, 0);
  assert.equal(model.totals.confirm, 1);
  const planned = charrail.planBubbles({ events: [], ledger: charrail.emptyLedger(), now: NOW });
  assert.equal(planned.added.length, 0);
});

test('alert cooldowns: global 10 minutes, per host 30 minutes, confirm digest once a day', () => {
  const first = alertPolicy.gate({ mode: 'bubble', host: 'codex', now: NOW, policy: alertEmpty() });
  assert.equal(first.allow, true);
  const globalBlocked = alertPolicy.gate({ mode: 'bubble', host: 'zcode', now: NOW + 60000, policy: first.policy });
  assert.equal(globalBlocked.allow, false);
  assert.equal(globalBlocked.reason, 'global-cooldown');
  const afterGlobal = alertPolicy.gate({ mode: 'bubble', host: 'zcode', now: NOW + alertPolicy.GLOBAL_POPUP_MS + 1, policy: first.policy });
  assert.equal(afterGlobal.allow, true);
  const hostFirst = alertPolicy.gate({ mode: 'bubble', host: 'codex', now: NOW, policy: alertEmpty() });
  const hostBlocked = alertPolicy.gate({ mode: 'bubble', host: 'codex', now: NOW + 20 * 60000, policy: hostFirst.policy });
  assert.equal(hostBlocked.allow, false);
  assert.equal(hostBlocked.reason, 'host-cooldown');
  const hostAfter = alertPolicy.gate({ mode: 'bubble', host: 'codex', now: NOW + alertPolicy.HOST_POPUP_MS + 1, policy: hostFirst.policy });
  assert.equal(hostAfter.allow, true);
  const digest = alertPolicy.gate({ mode: 'bubble', digest: true, now: NOW, policy: alertEmpty() });
  assert.equal(digest.allow, true);
  const digestBlocked = alertPolicy.gate({ mode: 'bubble', digest: true, now: NOW + 60 * 60000, policy: digest.policy });
  assert.equal(digestBlocked.allow, false);
  assert.equal(digestBlocked.reason, 'digest-cooldown');
  const digestNextDay = alertPolicy.gate({ mode: 'bubble', digest: true, now: NOW + alertPolicy.DIGEST_POPUP_MS + 1, policy: digest.policy });
  assert.equal(digestNextDay.allow, true);
  // 免打扰时段一律不弹。
  assert.equal(alertPolicy.gate({ mode: 'bubble', host: 'codex', quiet: true, now: NOW, policy: alertEmpty() }).reason, 'quiet-hours');
});

test('host activity comes from the last 15 minutes and quota alerts carry their source', () => {
  const now = NOW;
  assert.equal(alertPolicy.hostActiveFromItems([{ host: 'codex', lastActivityAt: new Date(now - 5 * 60000).toISOString() }], 'codex', now), true);
  assert.equal(alertPolicy.hostActiveFromItems([{ host: 'codex', lastActivityAt: new Date(now - 20 * 60000).toISOString() }], 'codex', now), false);
  assert.equal(alertPolicy.hostActiveFromItems([{ host: 'codex', lastActivityAt: '', run: { running: true } }], 'codex', now), true);
  assert.equal(alertPolicy.hostForProvider({ type: 'relay' }), 'claude');
  assert.equal(alertPolicy.hostForProvider({ type: 'zhipu' }), 'zcode');
  assert.equal(alertPolicy.hostForTool('deepseek'), 'dsh');
  const before = railRadar([], [hostFact({ host: 'claude', label: 'Claude', character: 'claude', state: 'ok', headroom: 0.6, percent: 60 })]);
  const after = railRadar([], [hostFact({ host: 'claude', label: 'Claude · 中转站', character: 'claude', state: 'exhausted', headroom: 0, percent: 0 })]);
  const events = charrail.collectEvents({ prev: before, next: after, seen: new Set() });
  const quota = events.find((event) => event.type === 'quota');
  assert.ok(quota);
  assert.match(quota.text, /^Claude · 中转站 · 额度剩 0%$/);
  assert.equal(quota.hostLabel, 'Claude · 中转站');
});

test('pet quota popups share the alert gate and the tray badge resets with the rail', () => {
  assert.match(mainSource, /const QUOTA_POPUP_KINDS = new Set\(\['low', 'reset', 'gift'\]\)/);
  assert.match(mainSource, /alertPolicy\.gate\(\{[\s\S]{0,240}?hostActive: hostActiveOf\(host, now\)/);
  assert.match(mainSource, /if \(verdict\.channel === 'toast'\) notifyToast\(n\.title, n\.body\)/);
  assert.match(mainSource, /function notifyToast[\s\S]*?new Notification\(/);
  // 托盘 tooltip/菜单由 cockpit 的 applyTeamPulse 统一管理；值守条隐藏时清零。
  assert.match(mainSource, /applyTeamPulse\(null\)/);
  assert.match(mainSource, /prevConfirm !== null && model\.totals\.confirm > prevConfirm/);
  assert.match(mainSource, /digest: true/);
  assert.match(mainSource, /markUserInteract\(\)/);
});

/* ---------- ZCode 实际模型 + 活跃宿主过滤（T-018 用户反馈） ---------- */

const ZCODE_DB_MAPPING = hostModel.mapModel('deepseek-flash', 'deepseek');

test('zcode maps its real model from the DB instead of always claiming GLM', () => {
  assert.equal(hostModel.CACHE_MS, 30000);
  assert.ok(hostModel.SESSION_LIMIT <= 10, 'session 查询必须有界');
  assert.match(hostModel.MODEL_QUERY, /join \(/);
  assert.match(hostModel.MODEL_QUERY, /order by m\.time_created desc\s+limit 1/);
  assert.deepEqual(hostModel.mapModel('deepseek-flash', 'deepseek'), {
    modelId: 'deepseek-flash', providerId: 'deepseek', provider: 'deepseek', character: 'deepseek', label: 'ZCode · DeepSeek',
  });
  const glm = hostModel.mapModel('GLM-5.3-Flash', 'account:zai-individual-coding-plan');
  assert.equal(glm.character, 'zcode');
  assert.equal(glm.provider, 'zhipu');
  assert.match(glm.label, /GLM/);
  assert.equal(hostModel.mapModel('claude-sonnet-4', 'anthropic').character, 'claude');
  assert.equal(hostModel.mapModel('', ''), null);
  assert.equal(hostModel.mapModel('mystery-model', 'mystery-provider'), null);
});

test('zcode keeps its real character without borrowing quota by model family', () => {
  const hosts = [
    hostFact({ host: 'zcode', label: 'Zcode（智谱 GLM）', character: 'zcode', provider: 'zhipu', state: 'exhausted', headroom: 0, percent: 0, free: true }),
    hostFact({ host: 'dsh', label: 'DSH（DeepSeek）', character: 'deepseek', provider: 'deepseek', state: 'ok', headroom: 0.81, percent: 81, note: '余额 81.34 CNY', model: 'deepseek-chat' }),
    hostFact({ host: 'claude', label: 'Claude Code（中转站）', character: 'claude', provider: 'relay', state: 'exhausted', headroom: 0, percent: 0 }),
  ];
  const overridden = hostModel.applyHosts(hosts, ZCODE_DB_MAPPING);
  const zcode = overridden.find((host) => host.host === 'zcode');
  assert.equal(zcode.character, 'deepseek');
  assert.equal(zcode.label, 'ZCode · DeepSeek');
  assert.equal(zcode.provider, '', '未知账户没有额度来源或速率');
  assert.equal(zcode.model, 'deepseek-flash');
  assert.equal(zcode.state, 'unknown');
  assert.equal(zcode.percent, null);
  assert.equal(zcode.note, 'ZCode 当前模型 deepseek-flash');
  assert.equal(zcode.amountLabel, '');
  assert.deepEqual(overridden.slice(1), hosts.slice(1));
  assert.deepEqual(hostModel.applyHosts([hosts[1], { ...hosts[0], host: 'other' }], ZCODE_DB_MAPPING),
    [hosts[1], { ...hosts[0], host: 'other' }], '实际模型只归属于 ZCode 宿主');
  const model = charrail.buildRail({
    radar: railRadar([['working', [railItem({ id: 'T-018', host: 'zcode', character: 'zcode' })]]], overridden),
    currentHost: 'zcode', now: NOW,
  });
  const entry = model.entries.find((item) => item.host === 'zcode');
  assert.equal(entry.character, 'deepseek');
  assert.equal(entry.quota.percent, null);
  assert.equal(entry.quota.amountLabel, '');
  assert.equal(entry.label, 'ZCode · DeepSeek');
  const onClaude = hostModel.applyHosts(hosts, hostModel.mapModel('claude-sonnet-4', 'anthropic'));
  assert.deepEqual(charrail.filterEnabledHosts(railRadar([], onClaude), new Set()).hosts.map((host) => host.host), ['zcode'],
    '没有启用匹配额度时仍能显示 ZCode 的真实模型角色');
  // 映射为空时保持原样，不冒充 DeepSeek。
  assert.deepEqual(hostModel.applyHosts(hosts, null), hosts);
  assert.equal(hostModel.applyHosts(hosts, null).find((host) => host.host === 'zcode').character, 'zcode');
});

test('inactive exhausted relays stay out of the rail; active or ticketed hosts stay in', () => {
  const relay = hostFact({ host: 'claude', label: 'Claude Code（中转站）', character: 'claude', provider: 'relay', state: 'exhausted', headroom: 0, percent: 0 });
  const cursor = hostFact({ host: 'cursor', label: 'Cursor', character: 'grok', provider: 'cursor', state: 'exhausted', headroom: 0, percent: 0 });
  const idle = charrail.buildRail({ radar: railRadar([], [relay, cursor]), now: NOW });
  assert.equal(idle.entries.length, 0, '不活跃的耗尽源不显示');
  const withTicket = charrail.buildRail({
    radar: railRadar([['working', [railItem({ id: 'T-900', host: 'claude', character: 'claude' })]]], [relay, cursor]),
    now: NOW,
  });
  assert.deepEqual(withTicket.entries.map((entry) => entry.host), ['claude']);
  const active = charrail.buildRail({ radar: railRadar([], [relay, cursor]), activeHosts: ['cursor'], now: NOW });
  assert.deepEqual(active.entries, []);
  // 前台窗口只表明用户在看；执行事件可独立点亮该工具。
  const current = charrail.buildRail({ radar: railRadar([], [relay, cursor]), currentHost: 'claude', now: NOW });
  assert.deepEqual(current.entries, []);
  assert.deepEqual(charrail.buildRail({ radar: railRadar([], [relay]), now: NOW, runningHosts: ['claude'] }).entries.map(e => e.host), ['claude']);
  assert.equal(alertPolicy.gate({ mode: 'quiet', host: 'claude', hostActive: false, interacting: false, now: NOW, policy: alertPolicy.emptyPolicy() }).allow, false);
  assert.equal(alertPolicy.gate({ mode: 'quiet', host: 'claude', hostActive: true, interacting: false, now: NOW, policy: alertPolicy.emptyPolicy() }).allow, true);
  // 额度通知即使选了 toast/bubble，不活跃的中转站也不弹。
  assert.equal(alertPolicy.gate({ mode: 'toast', host: 'claude', hostActive: false, interacting: false, activeOnly: true, now: NOW, policy: alertPolicy.emptyPolicy() }).allow, false);
  assert.equal(alertPolicy.gate({ mode: 'toast', host: 'claude', hostActive: true, interacting: false, activeOnly: true, now: NOW, policy: alertPolicy.emptyPolicy() }).allow, true);
  assert.match(mainSource, /activeOnly: true,/);
});

test('main applies the actual model and active-host filter before rail and cockpit', () => {
  assert.match(mainSource, /const hostModel = require\('\.\/host-model'\)/);
  assert.match(mainSource, /async function applyActualHostModel/);
  assert.match(mainSource, /hostModel\.read\(\{ projectRoot \}\)/);
  assert.match(mainSource, /hostModel\.applyHosts\(radar\.hosts, mapping\)/);
  assert.match(mainSource, /function visibleRadarHosts/);
  assert.match(mainSource, /charrail\.filterHosts\(radar, \{ currentHost: currentHostName\(\), now, activeHosts \}\)/);
  assert.match(mainSource, /await applyActualHostModel\(radar, root\);\s*\n\s*filterDisabledHosts\(radar\);[\s\S]*?visibleRadarHosts\(radar/);
  // 面板的 cockpit:read / cockpit:ack 也走同一套 override。
  assert.match(mainSource, /ipcMain\.handle\('cockpit:read'[\s\S]*?applyActualHostModel\(radar, root\);[\s\S]*?visibleRadarHosts\(radar\)/);
  assert.match(mainSource, /ipcMain\.handle\('cockpit:ack'[\s\S]*?applyActualHostModel\(radar, root\);[\s\S]*?visibleRadarHosts\(radar\)/);
});

test('cursor hosts never inherit the PM grok mapping and follow the local composer model', () => {
  const status = {
    schemaVersion: 1,
    hosts: [{
      host: 'cursor', label: 'Cursor', character: 'grok', model: 'cursor-auto', provider: 'cursor',
      state: 'exhausted', headroom: 0, percent: 0, note: '共享周额度已用 100%',
    }],
  };
  const radar = teamRadar.buildRadar({ status, now: NOW });
  const fixed = radar.hosts.find((host) => host.host === 'cursor');
  assert.equal(fixed.character, '', 'PM status 固定映射的 grok 不是当前角色');
  assert.equal(fixed.model, '', 'PM status 固定映射的 cursor-auto 不是当前模型');
  const claude = { ok: true, auto: false, model: 'claude-opus-4-7', label: 'Claude Opus 4.7', character: 'claude' };
  const known = charrail.buildRail({
    radar: railRadar([], cursorModel.applyHostFields(radar.hosts, claude)),
    currentHost: 'cursor', runningHosts: ['cursor'], now: NOW,
  }).entries.find((entry) => entry.host === 'cursor');
  assert.equal(known.character, 'claude', 'Cursor 用 Claude 时值守条显示 Claude');
  assert.equal(known.quota.model, 'claude-opus-4-7');
  const unknown = charrail.buildRail({
    radar: railRadar([], cursorModel.applyHostFields(radar.hosts, { ok: false, auto: true, character: null })),
    currentHost: 'cursor', runningHosts: ['cursor'], now: NOW,
  }).entries.find((entry) => entry.host === 'cursor');
  assert.notEqual(unknown.character, 'grok');
  assert.notEqual(unknown.character, 'claude');
  assert.equal(unknown.quota.model, '未知');
  // 主进程在雷达后、值守条前应用本机 Cursor 模型；面板与主气泡共享同一份字段。
  assert.match(mainSource, /cursorModel\.applyHostFields\(radar\.hosts, cursorInfo\(\)\)/);
  assert.match(mainSource, /function applyActualHostModel[\s\S]*?cursorModel\.applyHostFields\(radar\.hosts, cursorInfo\(\)\)/);
  assert.match(mainSource, /cursorModel\.displayLabel\(info\)/);
  // 未知角色不借用 Claude 立绘。
  assert.doesNotMatch(moduleView, /const file = CHARS\[character\][^\n]*\|\| 'claude'/);
});

test('host model reads are bounded, cached and fail closed', async () => {
  const missing = await hostModel.read({ projectRoot: 'D:/worktrees/does-not-exist', dbPath: 'D:/worktrees/no-such.sqlite' });
  assert.equal(missing, null, '读不到 DB 就返回空，不编造模型');
  const empty = await hostModel.read({ projectRoot: '' });
  assert.equal(empty, null);
});

/* ---------- 花名册 / 禁用源 / 悬停小气泡 / 托盘提醒（T-018 收口） ---------- */

const KNOWN_CHARACTERS = ['deepseek', 'zcode', 'codex', 'grok', 'gemini', 'kimi', 'qwen', 'mimo', 'hy', 'minimax', 'seed']
  .map((id) => ({ character: id, label: id }));

test('summon roster starts empty and groups running tools using the same character', () => {
  const model = charrail.buildRail({ radar: railRadar([], []), knownCharacters: KNOWN_CHARACTERS, now: NOW });
  assert.deepEqual(model.roster, []);
  assert.equal(model.rosterMore, 0);
  // 同一角色多宿主只留一格，工单合并。
  const merged = charrail.buildRail({
    radar: railRadar([
      ['working', [railItem({ id: 'T-A', host: 'zcode', character: 'deepseek' })]],
      ['working', [railItem({ id: 'T-B', host: 'dsh', character: 'deepseek' })]],
    ], [
      hostFact({ host: 'zcode', character: 'deepseek', provider: '', state: 'unknown', headroom: null, percent: null }),
      hostFact({ host: 'dsh', character: 'deepseek', provider: 'other-account', amountLabel: '¥31' }),
    ]),
    currentHost: 'zcode',
    knownCharacters: KNOWN_CHARACTERS,
    now: NOW,
  });
  const deepseek = merged.roster.filter((entry) => entry.character === 'deepseek');
  assert.equal(deepseek.length, 1);
  assert.equal(deepseek[0].tickets.length, 2);
  assert.equal(deepseek[0].state, 'working');
  assert.equal(deepseek[0].host, 'dsh');
  const zcode = merged.entries.find(entry => entry.host === 'zcode');
  assert.equal(zcode.quota.state, 'unknown');
  assert.equal(zcode.quota.percent, null);
  assert.equal(zcode.quota.amountLabel, '');
});

test('disabled relay hosts disappear before rail and cockpit render', () => {
  const radar = railRadar([], [
    hostFact({ host: 'claude', label: 'Claude Code（中转站）', character: 'claude', provider: 'relay', state: 'exhausted', headroom: 0, percent: 0 }),
    hostFact({ host: 'zcode', label: 'ZCode · DeepSeek', character: 'deepseek', provider: 'deepseek', state: 'ok', headroom: 0.8, percent: 80 }),
  ]);
  charrail.filterEnabledHosts(radar, new Set(['deepseek', 'zhipu', 'codex', 'cursor', 'gemini', 'kimi']));
  assert.deepEqual(radar.hosts.map((host) => host.host), ['zcode']);
  // 旧板/status 里 provider 为空的 claude 也要挡掉，避免「中转站」文案漏进来。
  const legacy = railRadar([], [hostFact({ host: 'claude', provider: '', label: 'Claude Code（中转站）', character: 'claude' })]);
  charrail.filterEnabledHosts(legacy, new Set(['deepseek', 'zhipu']));
  assert.equal(legacy.hosts.length, 0);
  const model = charrail.buildRail({ radar, currentHost: 'zcode', knownCharacters: KNOWN_CHARACTERS, now: NOW });
  assert.ok(!JSON.stringify(model).includes('中转站'));
  assert.ok(!model.entries.some((entry) => entry.host === 'claude'));
  assert.ok(!model.roster.some((entry) => entry.character === 'claude'));
  assert.match(mainSource, /function filterDisabledHosts\(radar\)/);
  assert.match(mainSource, /charrail\.filterEnabledHosts\(radar, enabledProviderIdentity\(\)\)/);
  assert.match(mainSource, /filterDisabledHosts\(radar\);[\s\S]*?visibleRadarHosts\(radar/);
  assert.match(mainSource, /pruneDisabledNotifications\(\)/);
  assert.match(mainSource, /state\.data\.notifications\.filter\(\(n\) => !n\.providerId \|\| ids\.has\(n\.providerId\)\)/);
  assert.match(mainSource, /Object\.entries\(state\.data\.snapshots\)\.filter\(\(\[id\]\) => enabledIds\.has\(id\)\)/);
});

test('rail tooltips are hoverable, dwell before switching and never share the main bubble slot', () => {
  assert.match(charRailHtml, /id="tip" class="tip" role="group" aria-label="宿主详情" hidden/);
  // 卡片可悬停，指针从头像移到卡片上不会把卡片弄丢。
  assert.match(charRailCss, /\.tip \{[\s\S]*?pointer-events: auto;/);
  // 主泡 / 工单卡 / 悬停卡各占一层；层叠时只留最贴近头像那层的尾巴。
  assert.match(charRailHtml, /--tip-lane/);
  assert.match(charRailHtml, /--bubble-space/);
  assert.match(charRailHtml, /--list-space/);
  assert.match(charRailCss, /\.bubbles\[data-stacked="1"\] \.tip::after,\s*\.bubbles\[data-list="1"\] \.tip::after \{ display: none; \}/);
  assert.match(charRailCss, /\.bubbles\[data-list="1"\] \.bubble::after \{ display: none; \}/);
  // 选中头像的工单卡：白底就是内容盒（max-content），贴着头像定位，不再铺满整条。
  assert.match(charRailCss, /\.list \{[\s\S]*?position: absolute; bottom: 7px;[\s\S]*?width: max-content; max-width: min\(300px, 100%\)/);
  assert.match(charRailJs, /function positionList\(geo\)/);
  assert.match(charRailJs, /function reserveListWidth\(\)/);
  assert.match(charRailJs, /rail\.style\.minWidth = \(width \+ 12\) \+ 'px'/);
  assert.match(charRailJs, /wrap\.dataset\.list = '1'/);
  assert.match(charRailJs, /function renderList\(\)[\s\S]*?const changed = signature !== listSignature;[\s\S]*?listNaturalPending = true;/);
  // 驻留/离开缓冲，鼠标轻移和跨 4px 间隙不会来回闪。
  assert.match(charRailJs, /const TIP_SHOW_MS = 160;/);
  assert.match(charRailJs, /const TIP_HIDE_MS = 260;/);
  assert.match(charRailJs, /function holdTip\(\)/);
  assert.match(charRailJs, /target\.closest\('#tip'\)/);
  assert.doesNotMatch(charRailJs, /bubbleBox\.firstElementChild\)\s*\{\s*hideTipNow\(\)/,
    '主泡存在时不再把悬停卡藏起来');
  assert.match(charRailJs, /function resizeNow\(geo\)[\s\S]*?if \(key === lastSizeKey\) return;/);
  assert.doesNotMatch(charRailJs, /(?:node|button)\.title *=[^=]/);
  assert.match(charRailJs, /node\.setAttribute\('aria-describedby', 'tip'\)/);
  assert.match(charRailJs, /function tipQuota\(entry\)/);
  assert.doesNotMatch(charRailJs, /return quota\.availability \|\| '未匹配额度源';/);
  assert.match(preloadSource, /summon: \(\) => ipcRenderer\.send\('charrail:summon'\)/);
  // 悬停卡收放触发 resize 时只更新位置，不重新 show/重播入场。
  assert.doesNotMatch(mainSource, /ipcMain\.on\('charrail:resize'[\s\S]{0,600}applyCharRailVisibility\('resize'\)/);
});

test('recent ZCode activity stays distinct from the DeepSeek account and expires', () => {
  const title = '更新本机桌宠的五张常驻立绘并核对新包能保留现用模型';
  const radar = railRadar([['confirm', [railItem({ id: 'T-029', host: 'codex', title, lane: 'confirm' })]]],
    hostModel.applyHosts([
      hostFact({ host: 'codex', label: 'Codex' }),
      hostFact({ host: 'zcode', label: 'ZCode', character: 'zcode', provider: 'zhipu' }),
      hostFact({ host: 'dsh', character: 'deepseek', provider: 'deepseek', amountLabel: '¥31' }),
    ], ZCODE_DB_MAPPING));
  const active = charrail.buildRail({ radar, now: NOW, currentHost: 'codex',
    activityByHost: { zcode: NOW - 2 * 60000 } });
  assert.deepEqual(active.relevant, []);
  assert.equal(active.totals.confirm, 1);
  const running = charrail.buildRail({ radar, now: NOW, runningHosts: ['zcode'] });
  const fish = running.relevant[0];
  assert.equal(fish.character, 'deepseek');
  assert.equal(fish.quota.percent, null);
  assert.equal(fish.quota.amountLabel, '');
  assert.equal(fish.quotaSource, '');
  const expired = charrail.buildRail({ radar, now: NOW,
    activeHosts: ['zcode'], activityByHost: { zcode: NOW - 16 * 60000 } });
  assert.deepEqual(expired.roster, []);
});

test('background quota/task changes go to the tray menu, not the pet bubble', () => {
  assert.match(mainSource, /function quotaReminderCount\(\)/);
  assert.match(mainSource, /quota-reminder/);
  assert.match(mainSource, /额度提醒（\$\{quotaUnread\}）/);
  assert.match(mainSource, /tray\.setToolTip\(quotaReminderCount\(\) \? `\$\{base\} · 额度提醒` : base\)/);
  assert.match(mainSource, /后台额度变化不再走桌宠气泡/);
  assert.match(mainSource, /const visibleHosts = new Set\(\);[\s\S]*?\(railMode === 'always' \|\| charRailSummoned\)[\s\S]*?charrail\.planBubbles\(\{[\s\S]*?visibleHosts,/);
  assert.match(mainSource, /if \(providerId && !enabledProviderIdentity\(\)\.has\(providerId\)\) return null;/);
});

/* ---------- 相关性折叠 / 切工具 / 前后台联动 / 动画（T-018 新一轮） ---------- */

test('summon shows only relevant characters and folds the rest behind +N', () => {
  const radar = railRadar([
    ['working', [railItem({ id: 'T-018', host: 'zcode', character: 'zcode' })]],
  ], [hostFact({ host: 'zcode', label: 'ZCode · DeepSeek', character: 'deepseek', provider: 'deepseek', percent: 76 })]);
  const model = charrail.buildRail({ radar, currentHost: 'zcode', knownCharacters: KNOWN_CHARACTERS, now: NOW });
  assert.equal(model.relevant.length, 1, '只有 1 个相关角色时只出 1 个');
  assert.equal(model.relevant[0].character, 'deepseek');
  assert.equal(model.relevantMore, 0, '无工作时不补头像');
  assert.equal(model.roster.length, 1);
  const empty = charrail.buildRail({ radar: railRadar([], []), knownCharacters: KNOWN_CHARACTERS, now: NOW });
  assert.equal(empty.relevant.length, 0);
  assert.match(mainSource, /charRailRelevant > 0/);
  assert.match(charRailJs, /rosterOpen \? \(model\.roster \|\| \[\]\) : \(model\.relevant \|\| model\.roster \|\| \[\]\)/);
  assert.match(charRailJs, /rosterOpen = !rosterOpen/);
  assert.match(charRailJs, /pill\.textContent = isOpen \? '' : '\+' \+ more/);
  assert.match(charRailJs, /button\.setAttribute\('aria-expanded', String\(isOpen\)\)/);
  assert.match(charRailJs, /button\.setAttribute\('aria-label', isOpen \? '收起角色列表' : '展开其余 ' \+ more \+ ' 个角色'\)/);
});

test('clicking an avatar focuses its tool window and foreground changes highlight the rail', () => {
  assert.match(mainSource, /function toolForHost\(host, character\)/);
  assert.match(mainSource, /async function focusHostTool\(host, character\)/);
  assert.match(mainSource, /winsnap\.activateWindow\(match\.hwnd\)/);
  assert.match(mainSource, /openProjectPanel\(\);\s*\n\s*return \{ ok: false, tool, reason: match \? 'activate-failed' : 'no-window' \}/);
  assert.match(mainSource, /ipcMain\.on\('charrail:focus'/);
  assert.match(mainSource, /function sendCharRailActive\(character\)/);
  assert.match(mainSource, /if \(ch !== currentCharacter\) \{\s*\n\s*sendCharRailActive\(ch\);\s*\n\s*if \(charRailEnabled\(\)\) setTimeout\(\(\) => \{ refreshCharRail\(\{ force: true \}\); \}, 120\);/);
  assert.match(charRailJs, /currentActive && entry\.character === currentActive \? ' active' : ''/);
  assert.match(charRailJs, /api\.on\('active'/);
  // 桌宠立绘 200ms 交叉淡入。
  const petCss = read('pet.css');
  const petJs = read('pet.js');
  assert.match(petCss, /\.char-swap \.img\.prev \{ animation: char-prev 200ms/);
  assert.match(petCss, /\.char-swap #char-img \{ animation: char-in 200ms/);
  assert.match(petJs, /root\.classList\.add\('char-swap'\)/);
  assert.match(petJs, /charSwapTimer = setTimeout\(\(\) => \{/);
});

test('summon animations, stagger and state motion degrade to static under reduced motion', () => {
  assert.match(charRailCss, /\.rail\.entering \.host, \.rail\.entering \.more \{ animation: host-in 200ms[^}]*animation-delay: calc\(var\(--i, 0\) \* 30ms\)/);
  // 入场动画只在重新出现时挂 entering；数据轮询重建行不再重播，避免整排头像反复缩放。
  assert.doesNotMatch(charRailCss, /\.rail\.in \.host/);
  assert.match(charRailCss, /\.rail\.closing \.host[^}]*animation: host-out 140ms/);
  // 悬停只换底色，不改命中框几何（曾经 scale(1.06) 让相邻头像互相抢 hover）。
  assert.match(charRailCss, /\.host:hover \{[^}]*background: var\(--pet-halo\);[^}]*\}/);
  assert.doesNotMatch(charRailCss, /\.host:hover \{[^}]*scale\(/);
  // 四态环不再动画：rr-* keyframes 已删除，状态只用静态边框色 + 光晕表达。
  assert.doesNotMatch(charRailCss, /@keyframes rr-/);
  assert.doesNotMatch(charRailCss, /\.host\[data-state="[^"]+"\] \.ring \{[^}]*animation:/);
  assert.match(charRailCss, /\.host\[data-state="blocked"\] \.ring \{[^}]*border-color: var\(--color-danger\);[^}]*box-shadow: 0 0 0 3px/);
  assert.match(charRailCss, /\.host\[data-state="confirm"\] \.ring \{[^}]*border-color: var\(--color-warn\);[^}]*box-shadow: 0 0 0 3px/);
  assert.match(charRailCss, /\.host\.active \.ring \{ box-shadow:/);
  assert.match(charRailCss, /\.tip \{[^}]*animation: bubble-in/);
  assert.match(charRailCss, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*animation: none !important;[\s\S]*transition: none !important;/);
  assert.match(charRailJs, /rail\.classList\.add\('in', 'entering'\)/);
  assert.match(charRailJs, /rail\.classList\.add\('closing'\)/);
});

/* ---------- 移除内置中转站：默认配置 / 旧配置迁移 / 额度页折叠 ---------- */

test('relay is not a built-in provider and old configs never resurrect it', () => {
  const defaults = defaultConfig();
  assert.ok(!defaults.providers.some((p) => p.id === 'relay' || p.type === 'newapi'), '默认配置不再包含中继站');
  assert.ok(!JSON.stringify(defaults).includes('中转站'), '默认文案里没有中转站');
  assert.ok(!defaults.providersSeen.includes('relay'));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-relay-'));
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify({
    version: 1,
    providers: [
      { id: 'relay', type: 'newapi', name: '中转站', enabled: false },
      { id: 'deepseek', type: 'deepseek', name: 'DeepSeek', enabled: true, apiKey: 'sk-test' },
    ],
    providersSeen: ['relay', 'deepseek'],
  }));
  try {
    const store = new JsonStore(file, defaultConfig);
    const data = store.load();
    assert.ok(!data.providers.some((p) => p.id === 'relay'), '旧配置遗留的 relay 被移除');
    assert.ok(!data.providersSeen.includes('relay'), 'providersSeen 不再带 relay');
    assert.ok(data.providers.some((p) => p.id === 'deepseek' && p.enabled));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('settings lists enabled providers first and folds disabled sources by default', () => {
  const settingsJs = read('settings.js');
  const settingsCss = read('settings.css');
  assert.match(settingsJs, /const enabled = rows\.filter\(\(row\) => row\.p\.enabled\)/);
  assert.match(settingsJs, /const disabled = rows\.filter\(\(row\) => !row\.p\.enabled\)/);
  assert.match(settingsJs, /<details class="prov-disabled"><summary>已停用（\$\{disabled\.length\}）<\/summary>/);
  assert.match(settingsJs, /还没有账号/);
  assert.match(settingsCss, /\.prov-disabled > summary/);
  assert.match(settingsCss, /\.prov-empty/);
});

/* ---------- 停用源不刷新 / 旧快照清理 / 折叠卡不露旧文案 ---------- */

test('disabled providers are never fetched, even when a quota route selects them', () => {
  const gemini = { id: 'gemini', type: 'gemini', name: 'Gemini CLI', enabled: false, baseUrl: 'https://chat.ekti.cc', auth: 'relay' };
  const deepseek = { id: 'deepseek', type: 'deepseek', enabled: true };
  const routes = { gemini: { mode: 'matched', id: 'gemini' }, deepseek: { mode: 'matched', id: 'deepseek' } };
  assert.deepEqual(quotaRoute.effectiveQuotaProviders([gemini, deepseek], routes).map((p) => p.id), ['deepseek']);
  assert.deepEqual(quotaRoute.effectiveQuotaProviders([{ ...gemini, enabled: true }], routes).map((p) => p.id), ['gemini']);
  const quotaSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'quota-route.js'), 'utf8');
  assert.match(quotaSource, /filter\(\(provider\) => provider && provider\.enabled\)/);
  assert.match(mainSource, /const list = enabledProviders\(\);/);
});

test('disabled provider snapshots, models and ledgers are pruned from state', () => {
  const state = {
    snapshots: {
      gemini: { ok: true, lines: ['Gemini 走中转站 chat.ekti.cc'], source: 'relay' },
      deepseek: { ok: true, balance: 76 },
    },
    models: { gemini: ['gemini-3-flash'], deepseek: ['deepseek-chat'] },
    announcements: { gemini: [{ id: 'a' }], deepseek: [] },
    ledgers: { gemini: { todayUsage: 1 }, deepseek: { todayUsage: 2 } },
    maxBalanceSeen: { gemini: 100, deepseek: 80 },
  };
  assert.equal(quotaRoute.pruneDisabledState(state, new Set(['deepseek'])), true);
  assert.deepEqual(Object.keys(state.snapshots), ['deepseek']);
  assert.deepEqual(Object.keys(state.models), ['deepseek']);
  assert.deepEqual(Object.keys(state.announcements), ['deepseek']);
  assert.deepEqual(Object.keys(state.ledgers), ['deepseek']);
  assert.deepEqual(Object.keys(state.maxBalanceSeen), ['deepseek']);
  assert.ok(!JSON.stringify(state).includes('中转站'));
  assert.match(mainSource, /function pruneDisabledProviderState\(\)/);
  assert.match(mainSource, /pruneDisabledState\(state\.data, active\)/);
  assert.match(mainSource, /pruneDisabledProviderState\(\);\s*\n\s*return true;/);
  assert.match(mainSource, /pruneDisabledProviderState\(\);[\s\S]*?return false;/);
});

test('folded disabled provider cards show only name and enable toggle', () => {
  const settingsJs = read('settings.js');
  assert.match(settingsJs, /if \(!p\.enabled\) \{\s*\n\s*return `<div class="prov off prov-compact"/);
  assert.match(settingsJs, /prov-compact[\s\S]*?data-f="enabled"[\s\S]*?data-f="name"/);
  assert.match(settingsJs, /if \(!p \|\| !out\) return;/);
  // 折叠卡不生成旧快照状态/字段，不再出现 Gemini 的中转站说明。
  const compact = settingsJs.slice(settingsJs.indexOf('if (!p.enabled) {'), settingsJs.indexOf('const fields = m.fields'));
  assert.ok(!compact.includes('prov-status'));
  assert.ok(!compact.includes('baseUrl'));
  assert.match(mainSource, /function pruneDisabledProviderState/);
});

/* ---------- T-056：子 Agent 确认入口 / 主宠立绘归属 ---------- */

test('rail cards and confirmation bubbles carry host and project identity', () => {
  const radar = railRadar([
    ['working', [railItem({
      id: 'T-056', title: '子 Agent 确认入口', lane: 'working',
      host: 'zcode', hostLabel: 'Zcode（智谱 GLM）', character: 'deepseek',
    })]],
  ], [hostFact({ host: 'zcode', label: 'Zcode（智谱 GLM）', character: 'deepseek', provider: 'zhipu' })]);
  const model = charrail.buildRail({ radar, currentHost: 'zcode', now: NOW });
  const entry = model.relevant.find((item) => item.host === 'zcode');
  assert.equal(entry.project, 'ai-pet');
  assert.equal(entry.tickets[0].host, 'zcode');
  assert.equal(entry.tickets[0].hostLabel, 'Zcode（智谱 GLM）');
  assert.equal(entry.tickets[0].character, 'deepseek');
  assert.equal(entry.tickets[0].project, 'ai-pet');

  const bubble = charrail.planBubbles({
    events: [{
      type: 'submitted', id: 'T-056', source: 'pm', host: 'zcode',
      hostLabel: 'Zcode（智谱 GLM）', character: 'deepseek', needsHuman: true,
      toLane: 'confirm', title: '子 Agent 确认入口', dedupeKey: 'T-056:confirm',
    }],
    projectName: 'ai-pet', project: path.resolve('ai-pet'), now: NOW,
  }).added[0];
  assert.equal(bubble.hostLabel, 'Zcode（智谱 GLM）');
  assert.equal(bubble.projectName, 'ai-pet');
  assert.equal(bubble.lane, 'confirm', '气泡点开必须落到「等你确认」泳道');

  assert.match(charRailJs, /who\.textContent = \[entry\.label, projectName, entry\.tickets\.length \+ ' 张工单'\]/);
  assert.match(charRailJs, /button\.dataset\.host = entry\.host/);
  assert.match(charRailJs, /button\.dataset\.project = ticket\.project \|\| projectName/);
  assert.match(charRailJs, /lane: ticket\.lane/);
  assert.match(charRailJs, /message\.hostLabel \|\| message\.host/);
  assert.match(charRailJs, /lane: message\.lane/);
  assert.match(charRailCss, /\.bubble \.meta \{[^}]*overflow-wrap: anywhere/);
});

test('hovering or clicking a rail host previews that role and restores on leave', () => {
  assert.match(preloadSource, /preview: \(target\) => ipcRenderer\.send\('charrail:preview'/);
  assert.match(charRailJs, /function previewTarget\(key\)/);
  assert.match(charRailJs, /function syncPreview\(\)/);
  assert.match(charRailJs, /api\.preview\(next\)/);
  assert.match(charRailJs, /previewTarget\(shownTip \|\| selected\)/);
  // 预览跟随既有的 160ms 出现 / 260ms 收起缓冲，不能绕开悬停卡自己计时。
  assert.match(charRailJs, /showTip\(key\)[\s\S]*?syncPreview\(\)/);
  assert.match(charRailJs, /hideTipNow\(\)[\s\S]*?syncPreview\(\)/);
  assert.match(charRailJs, /TIP_HIDE_MS = 260/);

  assert.match(mainSource, /ipcMain\.on\('charrail:preview'/);
  assert.match(mainSource, /function setCharRailPreview\(target\)/);
  assert.match(mainSource, /sendPet\('char-preview', next\)/);
  assert.match(mainSource, /function clearCharRailPreview\(\)/);
  assert.match(mainSource, /clearCharRailPreview\(\);\s*\n\s*clearCharRailConversation\(\);/);
  // 预览只走单独的显示通道，不写前台识别状态。
  const previewBlock = mainSource.slice(mainSource.indexOf('function normalizePreview'), mainSource.indexOf('// 点头像切工具'));
  assert.doesNotMatch(previewBlock, /foreground\s*=|recent\s*=|currentCharacter\s*=|checkWindows/);
  assert.match(read('pet.js'), /window\.pet\.on\('char-preview'/);
  assert.match(read('pet.js'), /previewCharacter \|\| data\.character/);
  assert.match(read('pet.js'), /root\.dataset\.preview/);
});

test('clicking a rail confirm item opens the cockpit confirm lane with that card selected', () => {
  assert.match(mainSource, /openProjectPanel\(\{ root: charRailPrevRoot, id: target\.id, source: target\.source, lane: target\.lane \}\)/);
  assert.match(mainSource, /lane: target && target\.lane \? target\.lane : ''/);
  assert.match(panelJs, /const initialLane = \(launch && launch\.get\('lane'\)\) \|\| '';/);
  assert.match(panelJs, /\[initialRoot, initialId, initialSource, initialLane, initialKind, initialReason\]\.join\('\|'\)/);
  assert.match(panelJs, /cockpitTarget = \{ root: initialRoot, id: initialId, source: initialSource, lane: initialLane, reason: initialReason \}/);
  assert.match(panelJs, /\[target\.root, target\.id, target\.source, target\.lane, target\.kind, target\.reason\]\.join\('\|'\)/);
  assert.match(mainSource, /if \(target\.kind === 'acceptance'\) \{\s*openAcceptancePanel\(\{ root: target\.project, id: target\.id, source: target\.source \}\)/);
  assert.match(charRailJs, /message\.kind === 'submitted' \? 'acceptance' : 'item',\s*project: message\.project/);
  assert.match(panelJs, /target\?\.kind === 'acceptance' && !!target\.root/);
  assert.match(panelJs, /function selectCockpitCard\(card\)/);
  assert.match(panelJs, /card\.classList\.add\('selected'\)/);
  assert.match(panelJs, /card\.setAttribute\('aria-current', 'true'\)/);
  assert.match(panelJs, /summary\.focus\(\{ preventScroll: true \}\)/);
  assert.match(panelJs, /const ack = card\.querySelector\('\.cp-ack'\)/);
  assert.match(panelJs, /ackBox\.bottom - view\.bottom/);
  assert.match(panelJs, /if \(card\) selectCockpitCard\(card\);/);
  assert.match(panelCss, /\.cp-card\.selected \{[^}]*border-color: var\(--color-primary\)/);
  // 面板先窄后宽，选中后要跟 resize 补定位；用户自己滚动就停手。
  assert.match(panelJs, /function findCockpitCard\(target\)/);
  assert.match(panelJs, /window\.addEventListener\('resize', place\)/);
  assert.match(panelJs, /scroll\.addEventListener\('wheel', watch\.stop/);
  assert.match(panelJs, /watch\.timer = setTimeout\(watch\.stop, 2500\)/);
  // 同一个入口连点时不能因为签名相同就停在别的视图/折叠状态。
  assert.match(panelJs, /const sameRoot = !hasTarget \|\| cockpitRoot === target\.root;/);
  assert.match(panelJs, /const same = projectView\.open && signature === projectOpenSignature && !projectLoadFailed && sameRoot;/);
  assert.match(panelJs, /if \(projectMode === 'cockpit'\) \{/);
  assert.match(panelJs, /if \(card\) \{ selectCockpitCard\(card\); return; \}/);
});

test('ack success returns focus to the same ticket or the status line', () => {
  const ack = panelJs.slice(panelJs.indexOf('async function cpSubmitAck'), panelJs.indexOf('function cpCard(card)'));
  // 验收后卡片可能换泳道；焦点要回到同一张卡，不能跳到另一张待确认卡，
  // 也不能因为按钮被重渲染换掉而掉到 body。
  assert.match(ack, /if \(focus && document\.activeElement === document\.body\) \{/);
  assert.match(ack, /const acked = findCockpitCard\(\{ id: card\.id, source: card\.source \}\);/);
  assert.match(ack, /if \(summary\) summary\.focus\(\{ preventScroll: true \}\);/);
  assert.match(ack, /projectMessage\.tabIndex = -1;/);
  assert.match(ack, /projectMessage\.focus\(\)/);
  assert.doesNotMatch(ack, /projectResults\.querySelector\('\.cp-confirm > summary'\)/);
});

/* ---------- T-073：ziagent 小气泡/悬停卡显示时主气泡让位 ---------- */

test('bubble yield state machine queues events and restores after cards collapse', () => {
  const bubbleYield = require('../src/shared/bubble-yield');
  const empty = bubbleYield.overlayState(null);
  assert.deepEqual([empty.open, empty.cards, empty.event], [false, false, false]);

  const tip = bubbleYield.overlayState({ tip: true });
  assert.deepEqual([tip.open, tip.cards, tip.event, tip.kinds.join(',')], [true, true, false, 'tip']);
  const list = bubbleYield.overlayState({ list: true });
  assert.deepEqual([list.open, list.cards, list.event], [true, true, false]);
  const event = bubbleYield.overlayState({ event: true });
  assert.deepEqual([event.open, event.cards, event.event], [true, false, true]);
  assert.equal(bubbleYield.sameOverlay(tip, { tip: true }), true);
  assert.equal(bubbleYield.sameOverlay(tip, event), false);

  const queue = [];
  bubbleYield.enqueueNotice(queue, { id: 'a' });
  bubbleYield.enqueueNotice(queue, { id: 'b' });
  bubbleYield.enqueueNotice(queue, { id: 'a' }); // 同一条事件不重复排队
  assert.deepEqual(queue.map((item) => item.id), ['a', 'b']);
  bubbleYield.enqueueNotice(queue, { id: 'c' }, true); // 正在显示的通知插回队首
  assert.deepEqual(queue.map((item) => item.id), ['c', 'a', 'b']);

  assert.equal(bubbleYield.restorePlan({ overlay: { mode: 'info' }, queue: [{ id: 'n' }] }).kind, 'notice');
  assert.equal(bubbleYield.restorePlan({ overlay: { mode: 'info' }, queue: [] }).kind, 'info');
  assert.equal(bubbleYield.restorePlan({ overlay: { mode: 'usage-rate' }, queue: [], rateValid: false }).kind, 'none');
  assert.equal(bubbleYield.restorePlan({ overlay: { mode: 'usage-rate' }, queue: [], rateValid: true }).kind, 'usage-rate');
  assert.equal(bubbleYield.restorePlan({ overlay: { mode: 'handoff', handoff: { id: 'h' } }, queue: [] }).kind, 'handoff');
  assert.equal(bubbleYield.restorePlan({ overlay: { mode: 'info' }, queue: [], bubbleOn: false }).kind, 'none');
  assert.equal(bubbleYield.restorePlan({ overlay: null, queue: [] }).kind, 'none');
});

test('main, preload and renderers wire card visibility to main-bubble yielding', () => {
  // 渲染层上报 -> 主进程转发 -> 桌宠让位/恢复。
  assert.match(charRailJs, /function overlaySnapshot\(\)/);
  assert.match(charRailJs, /api\.overlay\(state\)/);
  assert.match(preloadSource, /overlay: \(state\) => ipcRenderer\.send\('charrail:overlay'/);
  assert.match(mainSource, /ipcMain\.on\('charrail:overlay'[\s\S]*?setCharRailOverlay\(state\)/);
  assert.match(mainSource, /function sendPetOverlay\(force = false\) \{[\s\S]*?sendPet\('charrail-overlay'/);
  assert.match(read('pet.js'), /window\.pet\.on\('charrail-overlay', applyOverlay\)/);
  assert.match(read('pet.js'), /window\.pet\.send\('pet:bubble'/);
  assert.match(mainSource, /ipcMain\.on\('pet:bubble'[\s\S]*?petBubbleState = next;[\s\S]*?armPetYieldFallback\(\)/);

  // 卡片期间事件气泡不渲染；主进程把事件气泡 deferred，卡片收起后按顺序补显。
  assert.match(charRailJs, /if \(!bubble \|\| cardVisible\(\)\) \{/);
  assert.match(charRailJs, /renderBubble\(\);\s*\n\s*reportOverlay\(\);/);
  assert.match(mainSource, /if \(charRailOverlay\.cards\) \{[\s\S]*?deferCharRailBubbles\(planned\.active\)/);
  assert.match(mainSource, /function showNextCharRailDeferredBubble\(delay = 0\)/);

  // 桌宠：通知排队、卡片收起后补显或恢复原模式；极端同显时 CSS 兜底不可见。
  assert.match(read('pet.js'), /function concealForOverlay\(\)/);
  assert.match(read('pet.js'), /function resumeFromOverlay\(\)/);
  assert.match(read('pet.js'), /if \(overlayOpen\) \{ queueNotice\(n, true\); return; \}/);
  assert.match(read('pet.js'), /if \(overlayOpen\) \{ shownRate = null; return; \}/);
  assert.match(read('pet.css'), /\.bubble\.yielding \{[^}]*visibility: hidden !important/);
  assert.match(mainSource, /charrail overlay fallback: hide main bubble/);

  // 悬停卡信息层级压缩：任务标题最多两行，Harness/模型/额度源合并为一行，关键字段仍在；
  // T-058：宿主与额度源各带一个小徽标，不能只写一个「额度源」。
  assert.match(charRailCss, /\.tip-task \{[^}]*overflow-wrap: anywhere/);
  assert.match(charRailCss, /\.tip-reason \{[^}]*-webkit-line-clamp: 2/);
  assert.match(charRailJs, /modelLine\(harness, entry\.harnessKind,[\s\S]*?source, entry\.quotaSourceKind\)/);
  assert.match(charRailJs, /badgeNode\(harnessKindValue === 'exclusive' \? 'official'/);
  assert.match(charRailJs, /badgeNode\(sourceKind\)/);
  // T-258：有票拼票号+标题；无票管理会话蓝行固定「打开管理会话」。
  assert.match(charRailJs, /tipPart\('div', 'tip-task', \[ticket\.id, ticket\.title\]/);
  assert.match(charRailJs, /tipPart\('div', 'tip-task', '打开管理会话'\)/);
});

test('rail entries carry harness kind and quota source badge kind', () => {
  const radar = railRadar([
    ['working', [railItem({ id: 'T-058', host: 'kimi', character: 'kimi' })]],
  ], [hostFact({ host: 'kimi', label: 'Kimi Work', character: 'kimi', provider: 'kimi-local', state: 'unknown', headroom: null, percent: null })]);
  const model = charrail.buildRail({
    radar, currentHost: 'kimi', now: NOW,
    sourceKinds: { 'kimi-local': 'harness', 'kimi-api': 'api', relay: 'relay' },
  });
  const kimi = model.entries.find((entry) => entry.host === 'kimi');
  assert.equal(kimi.harnessKind, 'exclusive');
  assert.equal(kimi.quotaSourceKind, 'official');
  assert.equal(kimi.quota.sourceKind, 'official');

  const zcodeRadar = railRadar([
    ['working', [railItem({ id: 'T-059', host: 'zcode', character: 'deepseek' })]],
  ], [hostFact({ host: 'zcode', label: 'ZCode', character: 'deepseek', provider: 'zhipu', state: 'ok', headroom: 0.7, percent: 70 })]);
  const zmodel = charrail.buildRail({
    radar: zcodeRadar, currentHost: 'zcode', now: NOW, sourceKinds: { zhipu: 'harness' },
  });
  const zcode = zmodel.entries.find((entry) => entry.host === 'zcode');
  assert.equal(zcode.harnessKind, 'open');
  assert.equal(zcode.quotaSourceKind, 'official');

  // 未知/缺失的源不编徽标；没有 sourceKinds 也不误判。
  radar.hosts[0].quotaSource = 'unknown-src';
  const unknown = charrail.buildRail({ radar, currentHost: 'kimi', now: NOW });
  assert.equal(unknown.entries.find((entry) => entry.host === 'kimi').quotaSourceKind, null);
});

test('quota source badges are static chips in the rail and panel', () => {
  for (const [name, css] of [['charrail', charRailCss], ['panel', panelCss]]) {
    for (const kind of ['official', 'api', 'relay']) {
      assert.match(css, new RegExp('\\.src-badge\\[data-kind="' + kind + '"\\]'), name + ' ' + kind + ' badge style missing');
    }
    assert.doesNotMatch(css, /@keyframes\s+src-badge/, name + ' badge must not animate');
    // 只约束新徽标：页面既有动画不受影响，但徽标规则里不能出现 animation/infinite。
    const badgeRules = css.match(/\.src-badge[^{]*\{[^}]*\}/g) || [];
    assert.ok(badgeRules.length >= 3, name + ' badge rules missing');
    for (const rule of badgeRules) assert.doesNotMatch(rule, /animation|\binfinite\b/, name + ' badge must stay static');
  }
  assert.match(charRailJs, /BADGE_LABEL = \{ official: '官方', api: 'API', relay: '中转', open: '通用' \}/);
  assert.doesNotMatch(charRailJs, /仅官方|可接 API/);
  assert.match(panelJs, /const familyKind = \(family\) =>/);
  assert.match(panelJs, /d\.providerFamilyById\[p\.id\] : families\[p\.type\]/);
  assert.match(read('pet.js'), /function sourceBadgeText\(family\)/);
  assert.match(read('pet.js'), /官方额度不可读/);
  assert.match(read('settings.js'), /data-harness-kind=/);
  assert.match(read('settings.js'), /class="type src-badge" data-kind="\$\{family\.kind\}"/);
});

test('current host live route overrides PM radar quota source and harness label', () => {
  const radar = railRadar([
    ['working', [railItem({ id: 'T-058', host: 'zcode', character: 'kimi' })]],
    ['working', [railItem({ id: 'T-058b', host: 'kimi', character: 'kimi' })]],
  ], [
    hostFact({
      host: 'zcode', label: 'Zcode（智谱 GLM）', harnessLabel: 'Zcode（智谱 GLM）', character: 'kimi',
      provider: 'zhipu', quotaSource: 'zhipu', state: 'unknown', headroom: null, percent: null,
      note: '', free: false, observedModel: 'deepseek-flash', observedModelLabel: 'DeepSeek',
    }),
    hostFact({
      host: 'kimi', label: 'Kimi', harnessLabel: 'Kimi', character: 'kimi',
      provider: 'kimi-local', quotaSource: 'kimi-local', state: 'unknown', headroom: null, percent: null,
      observedModel: 'kimi-k2', observedModelLabel: 'Kimi K2',
    }),
  ]);
  const model = charrail.buildRail({
    radar, currentHost: 'zcode', now: NOW,
    sourceKinds: { zhipu: 'harness', 'kimi-api': 'api', 'kimi-local': 'harness' },
    live: {
      host: 'zcode', harnessLabel: 'ZCode', modelLabel: 'ZCode · Kimi K3', modelId: 'kimi-k3',
      providerId: 'kimi-api', sourceLabel: 'Kimi API', sourceKind: 'api',
      snapshot: { ok: true, balance: 56, currency: 'CNY' }, lowBalance: 5, warnPercent: 90,
    },
  });
  const zcode = model.entries.find((entry) => entry.host === 'zcode');
  assert.equal(zcode.harnessLabel, 'ZCode', '当前宿主用 registry 身份，不带 PM 的旧模型说明');
  assert.equal(zcode.observedModelLabel, 'Kimi K3');
  // 实时模型 label 与 id 必须来自同一份记录：不能拼成「Kimi K3（deepseek-flash）」。
  assert.equal(zcode.observedModel, 'kimi-k3');
  assert.equal(zcode.quota.observedModel, 'kimi-k3');
  assert.doesNotMatch(`${zcode.observedModelLabel}（${zcode.observedModel}）`, /deepseek-flash|DeepSeek/);
  assert.equal(zcode.quotaSource, 'kimi-api');
  assert.equal(zcode.quotaSourceLabel, 'Kimi API');
  assert.equal(zcode.quotaSourceKind, 'api');
  assert.equal(zcode.quota.source, 'kimi-api');
  assert.equal(zcode.quota.sourceKind, 'api');
  assert.equal(zcode.quota.amountLabel, '¥56.00');
  assert.equal(zcode.quota.state, 'ok');
  assert.equal(zcode.quota.availability, '', 'matched 源不得再写「未绑定额度源」');
  assert.doesNotMatch(JSON.stringify(zcode.quota), /未绑定额度源/);
  assert.doesNotMatch(zcode.harnessLabel, /智谱 GLM/, 'Harness 行不再用 PM 的旧模型说明');

  // 非当前宿主保持 PM radar 的额度源不变。
  const kimi = model.entries.find((entry) => entry.host === 'kimi');
  assert.equal(kimi.harnessLabel, 'Kimi');
  assert.equal(kimi.quotaSource, 'kimi-local');
  assert.equal(kimi.quotaSourceKind, 'official');
  assert.equal(kimi.quota.state, 'unknown');
  assert.equal(kimi.observedModel, 'kimi-k2', '非当前宿主的观察模型不能被 live 覆盖');
  assert.equal(kimi.observedModelLabel, 'Kimi K2');

  // 稳定头像对应同一宿主，各个 Harness 继续保留自己的模型和额度源。
  const merged = model.roster.find((entry) => entry.character === 'kimi');
  assert.equal(merged.host, 'kimi');
  const liveHarness = merged.harnesses.find(item => item.host === 'zcode');
  assert.equal(liveHarness.harnessLabel, 'ZCode');
  assert.equal(liveHarness.quotaSourceKind, 'api');
  assert.equal(liveHarness.quotaSource, 'kimi-api');
});

test('live model label without a model id clears the stale radar id instead of mixing', () => {
  const radar = railRadar([
    ['working', [railItem({ id: 'T-059', host: 'zcode', character: 'kimi' })]],
  ], [
    hostFact({
      host: 'zcode', label: 'Zcode（智谱 GLM）', harnessLabel: 'Zcode（智谱 GLM）', character: 'kimi',
      provider: 'zhipu', quotaSource: 'zhipu', state: 'unknown', headroom: null, percent: null,
      note: '', free: false, observedModel: 'deepseek-flash', observedModelLabel: 'DeepSeek',
    }),
  ]);
  const model = charrail.buildRail({
    radar, currentHost: 'zcode', now: NOW,
    sourceKinds: { zhipu: 'harness', 'kimi-api': 'api' },
    live: {
      host: 'zcode', harnessLabel: 'ZCode', modelLabel: 'ZCode · Kimi K3',
      providerId: 'kimi-api', sourceLabel: 'Kimi API', sourceKind: 'api',
      snapshot: { ok: true, balance: 72.51, currency: 'CNY' }, lowBalance: 5, warnPercent: 90,
    },
  });
  const entry = model.entries.find((item) => item.host === 'zcode');
  assert.equal(entry.observedModelLabel, 'Kimi K3', 'live label 仍是实时模型名');
  assert.equal(entry.observedModel, '', '拿不到实时 id 时置空，不能回退雷达旧 id');
  assert.equal(entry.quota.model, '未知');
  assert.equal(entry.quota.observedModel, '');
  assert.doesNotMatch(`${entry.observedModelLabel}（${entry.observedModel}）`, /deepseek-flash/);
});

test('project lock control and rail source badge stay static and visible', () => {
  // 面板：来源行旁有锁定按钮，文案与样式使用既有令牌。
  assert.match(panelHtml, /id="project-lock"/);
  assert.match(panelHtml, /class="project-lock"/);
  assert.match(panelCss, /\.project-view \.project-lock/);
  assert.match(panelCss, /\.project-view \.project-lock\[data-locked="1"\]/);
  for (const text of ['已锁定当前项目', '跟随最近输入', '锁定当前项目', '解除锁定']) {
    assert.match(panelJs, new RegExp(text), 'panel source missing ' + text);
  }
  assert.match(panelJs, /window\.pet\.invoke\('project:lock'/);
  // 锁定来源参与 30 秒刷新；同 root 静默跳过，不覆盖锁定。
  assert.match(panelJs, /projectOrigin\.startsWith\('已锁定'\)/);
  assert.match(panelJs, /const locked = current\?\.locked === true;/);
  assert.match(panelJs, /projectOrigin = '已锁定当前项目';/);
  assert.match(panelJs, /projectSource\.textContent = '已锁定：' \+ nextRoot;/);

  // 值守条模型：缺省 auto，锁定模式写入 projectMode/projectLocked。
  const auto = charrail.buildRail({ radar: railRadar([], []), now: NOW });
  assert.equal(auto.projectMode, 'auto');
  assert.equal(auto.projectLocked, false);
  const locked = charrail.buildRail({ radar: railRadar([], []), now: NOW, projectMode: 'locked' });
  assert.equal(locked.projectMode, 'locked');
  assert.equal(locked.projectLocked, true, '锁定模式必须同时标记 projectLocked');
  assert.equal(charrail.buildRail({ radar: railRadar([], []), now: NOW, projectLocked: true }).projectLocked, true);

  // 悬停卡来源行：两态都有样式，且不引入动画/infinite。
  assert.match(charRailCss, /\.project-mode\[data-mode="locked"\]/);
  assert.match(charRailCss, /\.project-mode\[data-mode="auto"\]/);
  const modeRules = charRailCss.match(/\.project-mode[^{]*\{[^}]*\}/g) || [];
  assert.ok(modeRules.length >= 3, 'project-mode 基础与两态样式缺失');
  for (const rule of modeRules) assert.doesNotMatch(rule, /animation|\binfinite\b/, '项目模式徽标必须静态');
  assert.doesNotMatch(charRailCss, /@keyframes\s+project-mode/);
  assert.match(charRailJs, /mode\.className = 'project-mode'/);
  assert.match(charRailJs, /mode\.dataset\.mode = projectMode/);
  assert.match(charRailJs, /已锁定/);
  assert.match(charRailJs, /跟随最近输入/);
});

// —— T-068 快捷面板增量更新与动效卫生（追加块；上面的既有断言不得重排或改写） ——

test('T-068 panel runs no infinite animation and no animated box-shadow', () => {
  // 面板是透明 + 置顶窗：box-shadow 不走合成器，infinite 动画会让它开着就一直重绘。
  assert.doesNotMatch(panelHtml, /\binfinite\b/, 'panel.html 全文不允许出现 infinite 动画');
  assert.doesNotMatch(panelCss, /@keyframes\s+(?:gt-pulse|pm-pulse)/, '进行中/工作中的脉冲关键帧必须删掉');
  for (const match of panelCss.matchAll(/@keyframes\s+([\w-]+)\s*\{/g)) {
    const open = panelCss.indexOf('{', match.index);
    let depth = 0;
    let end = -1;
    for (let i = open; i < panelCss.length; i++) {
      if (panelCss[i] === '{') depth++;
      else if (panelCss[i] === '}' && --depth === 0) { end = i; break; }
    }
    assert.ok(end > open, 'unbalanced @keyframes ' + match[1]);
    assert.doesNotMatch(panelCss.slice(open, end), /box-shadow/, '关键帧 ' + match[1] + ' 不允许动画 box-shadow');
  }
  // 进行中 / 工作中改成静态双层 ring：颜色语义不变，但不再跑动画。
  for (const dot of ['.gt-dot.pulse', '.pm-dot.pulse']) {
    const rule = (panelCss.match(new RegExp('\\' + dot.replace('.', '.') + ' \\{[^}]*\\}')) || [''])[0];
    assert.ok(rule, dot + ' 静态规则缺失');
    assert.doesNotMatch(rule, /animation/, dot + ' 必须保持静态');
    assert.match(rule, /box-shadow: 0 0 0 3px/, dot + ' 仍需一层柔和静态 ring');
  }
});

test('T-068 panel key click targets are at least 24px tall', () => {
  // 源码契约：最小的小胶囊按钮自身约 16px 高，透明命中区上下各扩 5px → 26px；
  // summary / 标签自身约 16–22px，上下各扩 4px → ≥24px。都不改布局、不改视觉。
  assert.match(panelCss, /\.row input\[type=range\] \{[^}]*min-height: 24px;[^}]*margin: -3px 0;/,
    '滑块命中区应撑到 24px 并用负外边距还原行高');
  assert.match(panelCss, /\.project-view \.project-pick \{ min-height: 24px; \}/,
    '自带 overflow:hidden 的候选 chip 只能直接给最小高度');
  const hitRules = panelCss.match(/[^{}]*::after[^{}]*\{[^}]*inset:\s*-\d+px[^}]*\}/g) || [];
  assert.ok(hitRules.length >= 2, '透明命中区规则缺失');
  const hitText = hitRules.join('\n');
  for (const selector of [
    '.gt-task summary', '.pm-ag summary', '.cp-card summary', '.project-view > summary',
    '.gt-task > button', '.cp-actions button', '.cp-more', '.cp-external-open',
    '.cp-reason-send', '.cp-reason-cancel', '.cp-ack > button',
    '.project-view li button', '.project-view .project-lock',
    '.toggles label', '.cp-wt-summary',
  ]) {
    assert.ok(hitText.includes(selector + '::after'), selector + ' 缺少 ≥24px 的透明命中区');
  }
  for (const rule of hitRules) {
    const inset = /inset:\s*-(\d+)px/.exec(rule);
    assert.ok(Number(inset[1]) >= 4, '命中区每侧至少外扩 4px：' + rule);
  }
  // 面板其余可点击控件本身就已 ≥24px，不该被这个块改动。
  assert.match(panelCss, /\.row select \{[^}]*height: 28px;/);
  assert.match(panelCss, /\.btns button \{[^}]*height: 30px;/);
});

test('T-068 panel has no hard-coded font size below the 2xs token', () => {
  const floor = Number((tokens.match(/--font-size-2xs:\s*(\d+)px/) || [])[1]);
  assert.equal(floor, 10, '--font-size-2xs 应为 10px');
  for (const match of panelCss.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)) {
    assert.ok(Number(match[1]) >= floor, 'panel.html 写死了低于 --font-size-2xs 的字号：' + match[0]);
  }
  assert.match(panelCss, /\.src-badge \{[^}]*font-size: var\(--font-size-2xs\);/, '额度源徽标应改用令牌字号');
});

test('T-068 project path stays selectable while the rest of the panel does not', () => {
  assert.match(panelCss, /\.project-path, #project-source, #project-root \{ user-select: text; \}/);
  assert.match(panelJs, /control\.className = 'project-path';/);
  assert.match(panelJs, /control\.textContent = '控制仓 · ' \+ project\.root;/);
  // 面板其余部分保持不可选，避免误选。
  assert.match(panelCss, /^\* \{ box-sizing: border-box; user-select: none; \}$/m);
});

test('T-068 panel keeps one poll timer and pauses it while hidden', () => {
  assert.match(panelJs, /const stopProjectPoll = \(\) => \{/);
  assert.match(panelJs, /const startProjectPoll = \(\) => \{\s*\n\s*stopProjectPoll\(\);/);
  assert.match(panelJs, /document\.addEventListener\('visibilitychange', \(\) => \{/);
  assert.match(panelJs, /if \(document\.hidden\) \{ stopProjectPoll\(\); return; \}/);
  // 增量更新：数据没变不碰 DOM；角色下拉只在选项集合变化时重建。
  assert.match(panelJs, /if \(html === infoSync\.html\) return;/);
  assert.match(panelJs, /if \(charOptions !== charSync\.html\) \{ sel\.innerHTML = charOptions; charSync\.html = charOptions; \}/);
  assert.match(panelJs, /if \(sel\.value !== wantChar\) sel\.value = wantChar;/);
});

/* ------------------------------------------------------------------ *
 * T-070 设置页接入设计令牌：与面板 / 模块树 / 架构页共用同一套令牌，
 * 不再自带影子 :root。这里只追加设置页相关的样式契约断言（D-022：只增不改）。
 * ------------------------------------------------------------------ */
test('settings page consumes the shared token sheet instead of its own shadow :root', () => {
  const settingsCss = strip(read('settings.css'));

  // 顺序：tokens.css 必须先于 settings.css，否则本页的规则会盖掉令牌兜底。
  const links = [...settingsHtml.matchAll(/<link[^>]*rel="stylesheet"[^>]*href="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(links.includes('tokens.css'), 'settings.html 必须链接 tokens.css');
  assert.ok(links.indexOf('tokens.css') < links.indexOf('settings.css'), 'tokens.css 必须排在 settings.css 之前');

  // 不再自带一套与令牌不同值的变量。
  assert.doesNotMatch(settingsCss, /:root\s*\{/, 'settings.css 不应再声明影子 :root');
  assert.doesNotMatch(settingsCss, /#7b8cb3/i, '旧影子 --hint 值必须删除');

  // 每个 var(--x) 都要在 tokens.css 里有定义——缺变量会让颜色静默变黑/变透明。
  const defined = new Set([...tokens.matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)].map((m) => m[1]));
  const used = new Set([...settingsCss.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)/g)].map((m) => m[1]));
  assert.ok(used.size > 0, 'settings.css 应至少引用一个令牌');
  assert.deepEqual([...used].filter((name) => !defined.has(name)).sort(), [],
    'settings.css 引用了 tokens.css 里没有的变量');

  // 圆角与控件高度走既有令牌刻度，不自造 --r / --h。
  assert.doesNotMatch(settingsCss, /var\(--r\)|var\(--h\)|--r\s*:|--h\s*:/);
  assert.match(settingsCss, /var\(--radius-lg\)/);
  assert.match(settingsCss, /calc\(var\(--space-4\) \* 2\)/);

  // 减动效行为保留。
  assert.match(settingsCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(settingsCss, /transition:\s*none\s*!important/);
});

/* ---------- T-073：ziagent 小气泡/悬停卡显示时主气泡让位 ---------- */

test('bubble yield state machine queues events and restores after cards collapse', () => {
  const bubbleYield = require('../src/shared/bubble-yield');
  const empty = bubbleYield.overlayState(null);
  assert.deepEqual([empty.open, empty.cards, empty.event], [false, false, false]);

  const tip = bubbleYield.overlayState({ tip: true });
  assert.deepEqual([tip.open, tip.cards, tip.event, tip.kinds.join(',')], [true, true, false, 'tip']);
  const list = bubbleYield.overlayState({ list: true });
  assert.deepEqual([list.open, list.cards, list.event], [true, true, false]);
  const event = bubbleYield.overlayState({ event: true });
  assert.deepEqual([event.open, event.cards, event.event], [true, false, true]);
  assert.equal(bubbleYield.sameOverlay(tip, { tip: true }), true);
  assert.equal(bubbleYield.sameOverlay(tip, event), false);

  const queue = [];
  bubbleYield.enqueueNotice(queue, { id: 'a' });
  bubbleYield.enqueueNotice(queue, { id: 'b' });
  bubbleYield.enqueueNotice(queue, { id: 'a' }); // 同一条事件不重复排队
  assert.deepEqual(queue.map((item) => item.id), ['a', 'b']);
  bubbleYield.enqueueNotice(queue, { id: 'c' }, true); // 正在显示的通知插回队首
  assert.deepEqual(queue.map((item) => item.id), ['c', 'a', 'b']);

  assert.equal(bubbleYield.restorePlan({ overlay: { mode: 'info' }, queue: [{ id: 'n' }] }).kind, 'notice');
  assert.equal(bubbleYield.restorePlan({ overlay: { mode: 'info' }, queue: [] }).kind, 'info');
  assert.equal(bubbleYield.restorePlan({ overlay: { mode: 'usage-rate' }, queue: [], rateValid: false }).kind, 'none');
  assert.equal(bubbleYield.restorePlan({ overlay: { mode: 'usage-rate' }, queue: [], rateValid: true }).kind, 'usage-rate');
  assert.equal(bubbleYield.restorePlan({ overlay: { mode: 'handoff', handoff: { id: 'h' } }, queue: [] }).kind, 'handoff');
  assert.equal(bubbleYield.restorePlan({ overlay: { mode: 'info' }, queue: [], bubbleOn: false }).kind, 'none');
  assert.equal(bubbleYield.restorePlan({ overlay: null, queue: [] }).kind, 'none');
});

test('main, preload and renderers wire card visibility to main-bubble yielding', () => {
  // 渲染层上报 -> 主进程转发 -> 桌宠让位/恢复。
  assert.match(charRailJs, /function overlaySnapshot\(\)/);
  assert.match(charRailJs, /api\.overlay\(state\)/);
  assert.match(preloadSource, /overlay: \(state\) => ipcRenderer\.send\('charrail:overlay'/);
  assert.match(mainSource, /ipcMain\.on\('charrail:overlay'[\s\S]*?setCharRailOverlay\(state\)/);
  assert.match(mainSource, /function sendPetOverlay\(force = false\) \{[\s\S]*?sendPet\('charrail-overlay'/);
  assert.match(read('pet.js'), /window\.pet\.on\('charrail-overlay', applyOverlay\)/);
  assert.match(read('pet.js'), /window\.pet\.send\('pet:bubble'/);
  assert.match(mainSource, /ipcMain\.on\('pet:bubble'[\s\S]*?petBubbleState = next;[\s\S]*?armPetYieldFallback\(\)/);

  // 卡片期间事件气泡不渲染；主进程把事件气泡 deferred，卡片收起后按顺序补显。
  assert.match(charRailJs, /if \(!bubble \|\| cardVisible\(\)\) \{/);
  assert.match(charRailJs, /renderBubble\(\);\s*\n\s*reportOverlay\(\);/);
  assert.match(mainSource, /if \(charRailOverlay\.cards\) \{[\s\S]*?deferCharRailBubbles\(planned\.active\)/);
  assert.match(mainSource, /function showNextCharRailDeferredBubble\(delay = 0\)/);

  // 桌宠：通知排队、卡片收起后补显或恢复原模式；极端同显时 CSS 兜底不可见。
  assert.match(read('pet.js'), /function concealForOverlay\(\)/);
  assert.match(read('pet.js'), /function resumeFromOverlay\(\)/);
  assert.match(read('pet.js'), /if \(overlayOpen\) \{ queueNotice\(n, true\); return; \}/);
  assert.match(read('pet.js'), /if \(overlayOpen\) \{ shownRate = null; return; \}/);
  assert.match(read('pet.css'), /\.bubble\.yielding \{[^}]*visibility: hidden !important/);
  assert.match(mainSource, /charrail overlay fallback: hide main bubble/);

  // 悬停卡信息层级压缩：任务标题最多两行，Harness/模型/额度源合并为一行，关键字段仍在；
  // T-058：宿主与额度源各带一个小徽标，不能只写一个「额度源」。
  assert.match(charRailCss, /\.tip-task \{[^}]*overflow-wrap: anywhere/);
  assert.match(charRailCss, /\.tip-reason \{[^}]*-webkit-line-clamp: 2/);
  assert.match(charRailJs, /modelLine\(harness, entry\.harnessKind,[\s\S]*?source, entry\.quotaSourceKind\)/);
  assert.match(charRailJs, /badgeNode\(harnessKindValue === 'exclusive' \? 'official'/);
  assert.match(charRailJs, /badgeNode\(sourceKind\)/);
  // T-258：有票拼票号+标题；无票管理会话蓝行固定「打开管理会话」。
  assert.match(charRailJs, /tipPart\('div', 'tip-task', \[ticket\.id, ticket\.title\]/);
  assert.match(charRailJs, /tipPart\('div', 'tip-task', '打开管理会话'\)/);
});

test('rail entries carry harness kind and quota source badge kind', () => {
  const radar = railRadar([
    ['working', [railItem({ id: 'T-058', host: 'kimi', character: 'kimi' })]],
  ], [hostFact({ host: 'kimi', label: 'Kimi Work', character: 'kimi', provider: 'kimi-local', state: 'unknown', headroom: null, percent: null })]);
  const model = charrail.buildRail({
    radar, currentHost: 'kimi', now: NOW,
    sourceKinds: { 'kimi-local': 'harness', 'kimi-api': 'api', relay: 'relay' },
  });
  const kimi = model.entries.find((entry) => entry.host === 'kimi');
  assert.equal(kimi.harnessKind, 'exclusive');
  assert.equal(kimi.quotaSourceKind, 'official');
  assert.equal(kimi.quota.sourceKind, 'official');

  const zcodeRadar = railRadar([
    ['working', [railItem({ id: 'T-059', host: 'zcode', character: 'deepseek' })]],
  ], [hostFact({ host: 'zcode', label: 'ZCode', character: 'deepseek', provider: 'zhipu', state: 'ok', headroom: 0.7, percent: 70 })]);
  const zmodel = charrail.buildRail({
    radar: zcodeRadar, currentHost: 'zcode', now: NOW, sourceKinds: { zhipu: 'harness' },
  });
  const zcode = zmodel.entries.find((entry) => entry.host === 'zcode');
  assert.equal(zcode.harnessKind, 'open');
  assert.equal(zcode.quotaSourceKind, 'official');

  // 未知/缺失的源不编徽标；没有 sourceKinds 也不误判。
  radar.hosts[0].quotaSource = 'unknown-src';
  const unknown = charrail.buildRail({ radar, currentHost: 'kimi', now: NOW });
  assert.equal(unknown.entries.find((entry) => entry.host === 'kimi').quotaSourceKind, null);
});

test('quota source badges are static chips in the rail and panel', () => {
  for (const [name, css] of [['charrail', charRailCss], ['panel', panelCss]]) {
    for (const kind of ['official', 'api', 'relay']) {
      assert.match(css, new RegExp('\\.src-badge\\[data-kind="' + kind + '"\\]'), name + ' ' + kind + ' badge style missing');
    }
    assert.doesNotMatch(css, /@keyframes\s+src-badge/, name + ' badge must not animate');
    // 只约束新徽标：页面既有动画不受影响，但徽标规则里不能出现 animation/infinite。
    const badgeRules = css.match(/\.src-badge[^{]*\{[^}]*\}/g) || [];
    assert.ok(badgeRules.length >= 3, name + ' badge rules missing');
    for (const rule of badgeRules) assert.doesNotMatch(rule, /animation|\binfinite\b/, name + ' badge must stay static');
  }
  assert.match(charRailJs, /BADGE_LABEL = \{ official: '官方', api: 'API', relay: '中转', open: '通用' \}/);
  assert.doesNotMatch(charRailJs, /仅官方|可接 API/);
  assert.match(panelJs, /const familyKind = \(family\) =>/);
  assert.match(panelJs, /d\.providerFamilyById\[p\.id\] : families\[p\.type\]/);
  assert.match(read('pet.js'), /function sourceBadgeText\(family\)/);
  assert.match(read('pet.js'), /官方额度不可读/);
  assert.match(read('settings.js'), /data-harness-kind=/);
  assert.match(read('settings.js'), /class="type src-badge" data-kind="\$\{family\.kind\}"/);
});

test('current host live route overrides PM radar quota source and harness label', () => {
  const radar = railRadar([
    ['working', [railItem({ id: 'T-058', host: 'zcode', character: 'kimi' })]],
    ['working', [railItem({ id: 'T-058b', host: 'kimi', character: 'kimi' })]],
  ], [
    hostFact({
      host: 'zcode', label: 'Zcode（智谱 GLM）', harnessLabel: 'Zcode（智谱 GLM）', character: 'kimi',
      provider: 'zhipu', quotaSource: 'zhipu', state: 'unknown', headroom: null, percent: null,
      note: '', free: false, observedModel: 'deepseek-flash', observedModelLabel: 'DeepSeek',
    }),
    hostFact({
      host: 'kimi', label: 'Kimi', harnessLabel: 'Kimi', character: 'kimi',
      provider: 'kimi-local', quotaSource: 'kimi-local', state: 'unknown', headroom: null, percent: null,
      observedModel: 'kimi-k2', observedModelLabel: 'Kimi K2',
    }),
  ]);
  const model = charrail.buildRail({
    radar, currentHost: 'zcode', now: NOW,
    sourceKinds: { zhipu: 'harness', 'kimi-api': 'api', 'kimi-local': 'harness' },
    live: {
      host: 'zcode', harnessLabel: 'ZCode', modelLabel: 'ZCode · Kimi K3', modelId: 'kimi-k3',
      providerId: 'kimi-api', sourceLabel: 'Kimi API', sourceKind: 'api',
      snapshot: { ok: true, balance: 56, currency: 'CNY' }, lowBalance: 5, warnPercent: 90,
    },
  });
  const zcode = model.entries.find((entry) => entry.host === 'zcode');
  assert.equal(zcode.harnessLabel, 'ZCode', '当前宿主用 registry 身份，不带 PM 的旧模型说明');
  assert.equal(zcode.observedModelLabel, 'Kimi K3');
  // 实时模型 label 与 id 必须来自同一份记录：不能拼成「Kimi K3（deepseek-flash）」。
  assert.equal(zcode.observedModel, 'kimi-k3');
  assert.equal(zcode.quota.observedModel, 'kimi-k3');
  assert.doesNotMatch(`${zcode.observedModelLabel}（${zcode.observedModel}）`, /deepseek-flash|DeepSeek/);
  assert.equal(zcode.quotaSource, 'kimi-api');
  assert.equal(zcode.quotaSourceLabel, 'Kimi API');
  assert.equal(zcode.quotaSourceKind, 'api');
  assert.equal(zcode.quota.source, 'kimi-api');
  assert.equal(zcode.quota.sourceKind, 'api');
  assert.equal(zcode.quota.amountLabel, '¥56.00');
  assert.equal(zcode.quota.state, 'ok');
  assert.equal(zcode.quota.availability, '', 'matched 源不得再写「未绑定额度源」');
  assert.doesNotMatch(JSON.stringify(zcode.quota), /未绑定额度源/);
  assert.doesNotMatch(zcode.harnessLabel, /智谱 GLM/, 'Harness 行不再用 PM 的旧模型说明');

  // 非当前宿主保持 PM radar 的额度源不变。
  const kimi = model.entries.find((entry) => entry.host === 'kimi');
  assert.equal(kimi.harnessLabel, 'Kimi');
  assert.equal(kimi.quotaSource, 'kimi-local');
  assert.equal(kimi.quotaSourceKind, 'official');
  assert.equal(kimi.quota.state, 'unknown');
  assert.equal(kimi.observedModel, 'kimi-k2', '非当前宿主的观察模型不能被 live 覆盖');
  assert.equal(kimi.observedModelLabel, 'Kimi K2');

  // 稳定头像对应同一宿主，各个 Harness 继续保留自己的模型和额度源。
  const merged = model.roster.find((entry) => entry.character === 'kimi');
  assert.equal(merged.host, 'kimi');
  const liveHarness = merged.harnesses.find(item => item.host === 'zcode');
  assert.equal(liveHarness.harnessLabel, 'ZCode');
  assert.equal(liveHarness.quotaSourceKind, 'api');
  assert.equal(liveHarness.quotaSource, 'kimi-api');
});

test('live model label without a model id clears the stale radar id instead of mixing', () => {
  const radar = railRadar([
    ['working', [railItem({ id: 'T-059', host: 'zcode', character: 'kimi' })]],
  ], [
    hostFact({
      host: 'zcode', label: 'Zcode（智谱 GLM）', harnessLabel: 'Zcode（智谱 GLM）', character: 'kimi',
      provider: 'zhipu', quotaSource: 'zhipu', state: 'unknown', headroom: null, percent: null,
      note: '', free: false, observedModel: 'deepseek-flash', observedModelLabel: 'DeepSeek',
    }),
  ]);
  const model = charrail.buildRail({
    radar, currentHost: 'zcode', now: NOW,
    sourceKinds: { zhipu: 'harness', 'kimi-api': 'api' },
    live: {
      host: 'zcode', harnessLabel: 'ZCode', modelLabel: 'ZCode · Kimi K3',
      providerId: 'kimi-api', sourceLabel: 'Kimi API', sourceKind: 'api',
      snapshot: { ok: true, balance: 72.51, currency: 'CNY' }, lowBalance: 5, warnPercent: 90,
    },
  });
  const entry = model.entries.find((item) => item.host === 'zcode');
  assert.equal(entry.observedModelLabel, 'Kimi K3', 'live label 仍是实时模型名');
  assert.equal(entry.observedModel, '', '拿不到实时 id 时置空，不能回退雷达旧 id');
  assert.equal(entry.quota.model, '未知');
  assert.equal(entry.quota.observedModel, '');
  assert.doesNotMatch(`${entry.observedModelLabel}（${entry.observedModel}）`, /deepseek-flash/);
});

test('project lock control and rail source badge stay static and visible', () => {
  // 面板：来源行旁有锁定按钮，文案与样式使用既有令牌。
  assert.match(panelHtml, /id="project-lock"/);
  assert.match(panelHtml, /class="project-lock"/);
  assert.match(panelCss, /\.project-view \.project-lock/);
  assert.match(panelCss, /\.project-view \.project-lock\[data-locked="1"\]/);
  for (const text of ['已锁定当前项目', '跟随最近输入', '锁定当前项目', '解除锁定']) {
    assert.match(panelJs, new RegExp(text), 'panel source missing ' + text);
  }
  assert.match(panelJs, /window\.pet\.invoke\('project:lock'/);
  // 锁定来源参与 30 秒刷新；同 root 静默跳过，不覆盖锁定。
  assert.match(panelJs, /projectOrigin\.startsWith\('已锁定'\)/);
  assert.match(panelJs, /const locked = current\?\.locked === true;/);
  assert.match(panelJs, /projectOrigin = '已锁定当前项目';/);
  assert.match(panelJs, /projectSource\.textContent = '已锁定：' \+ nextRoot;/);

  // 值守条模型：缺省 auto，锁定模式写入 projectMode/projectLocked。
  const auto = charrail.buildRail({ radar: railRadar([], []), now: NOW });
  assert.equal(auto.projectMode, 'auto');
  assert.equal(auto.projectLocked, false);
  const locked = charrail.buildRail({ radar: railRadar([], []), now: NOW, projectMode: 'locked' });
  assert.equal(locked.projectMode, 'locked');
  assert.equal(locked.projectLocked, true, '锁定模式必须同时标记 projectLocked');
  assert.equal(charrail.buildRail({ radar: railRadar([], []), now: NOW, projectLocked: true }).projectLocked, true);

  // 悬停卡来源行：两态都有样式，且不引入动画/infinite。
  assert.match(charRailCss, /\.project-mode\[data-mode="locked"\]/);
  assert.match(charRailCss, /\.project-mode\[data-mode="auto"\]/);
  const modeRules = charRailCss.match(/\.project-mode[^{]*\{[^}]*\}/g) || [];
  assert.ok(modeRules.length >= 3, 'project-mode 基础与两态样式缺失');
  for (const rule of modeRules) assert.doesNotMatch(rule, /animation|\binfinite\b/, '项目模式徽标必须静态');
  assert.doesNotMatch(charRailCss, /@keyframes\s+project-mode/);
  assert.match(charRailJs, /mode\.className = 'project-mode'/);
  assert.match(charRailJs, /mode\.dataset\.mode = projectMode/);
  assert.match(charRailJs, /已锁定/);
  assert.match(charRailJs, /跟随最近输入/);
});

/* ================================================================== *
 * T-071 值守条节点复用 / 头像分档 / 命中测试降耗 / 字号下限
 *
 * 本节只追加（D-022）：不改、不重排上面任何既有断言。
 * 行为断言用 vm 载入真实的 src/renderer/charrail.js + 一套够用的 mock DOM；
 * 拿不到排版引擎的地方（字号、infinite 动画）退回源码契约断言。
 * ================================================================== */
const vm = require('node:vm');
const portraitTier = require('../src/shared/portrait-tier.js');

class RailText {
  constructor(data, doc) { this.data = String(data); this.ownerDocument = doc; this.parentNode = null; }
  get textContent() { return this.data; }
}

class RailNode {
  constructor(tag, doc) {
    this.tagName = String(tag).toUpperCase();
    this.ownerDocument = doc;
    this.parentNode = null;
    this.childNodes = [];
    this.attrs = {};
    this.dataset = {};
    this._class = '';
    this._src = '';
    this.hidden = false;
    this.listeners = {};
    this.srcWrites = [];
    this.replaceChildrenCalls = 0;
    this.offsetWidth = 100;
    this.offsetHeight = 20;
    this.offsetLeft = 0;
    this.style = {
      props: {},
      setProperty(key, value) { this.props[key] = value; },
      getPropertyValue(key) { return this.props[key] || ''; },
      removeProperty(key) { delete this.props[key]; },
    };
  }
  get className() { return this._class; }
  set className(value) { this._class = String(value); }
  get classList() {
    const self = this;
    const list = () => self._class.split(/\s+/).filter(Boolean);
    return {
      contains: (name) => list().includes(name),
      add(...names) { const next = list(); for (const n of names) if (!next.includes(n)) next.push(n); self._class = next.join(' '); },
      remove(...names) { self._class = list().filter((x) => !names.includes(x)).join(' '); },
      toggle(name, force) {
        const want = force === undefined ? !list().includes(name) : !!force;
        if (want) this.add(name); else this.remove(name);
        return want;
      },
    };
  }
  get src() { return this._src; }
  set src(value) { this._src = String(value); this.srcWrites.push(String(value)); }
  get textContent() {
    return this.childNodes.map((n) => (n instanceof RailNode ? n.textContent : n.data)).join('');
  }
  set textContent(value) {
    this.childNodes = [];
    if (value !== '' && value !== null && value !== undefined) this.childNodes.push(new RailText(value, this.ownerDocument));
  }
  get children() { return this.childNodes.filter((n) => n instanceof RailNode); }
  get firstElementChild() { return this.children[0] || null; }
  get nextElementSibling() {
    if (!this.parentNode) return null;
    const siblings = this.parentNode.children;
    return siblings[siblings.indexOf(this) + 1] || null;
  }
  get parentElement() { return this.parentNode instanceof RailNode ? this.parentNode : null; }
  append(...nodes) { for (const n of nodes) { n.parentNode = this; this.childNodes.push(n); } }
  appendChild(node) { node.parentNode = this; this.childNodes.push(node); return node; }
  insertBefore(node, ref) {
    if (node.parentNode) {
      const at = node.parentNode.childNodes.indexOf(node);
      if (at >= 0) node.parentNode.childNodes.splice(at, 1);
    }
    node.parentNode = this;
    if (!ref) { this.childNodes.push(node); return node; }
    const index = this.childNodes.indexOf(ref);
    this.childNodes.splice(index < 0 ? this.childNodes.length : index, 0, node);
    return node;
  }
  remove() {
    if (!this.parentNode) return;
    const at = this.parentNode.childNodes.indexOf(this);
    if (at >= 0) this.parentNode.childNodes.splice(at, 1);
    this.parentNode = null;
  }
  replaceChildren(...nodes) {
    this.replaceChildrenCalls += 1;
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
    this.append(...nodes);
  }
  contains(other) {
    let node = other;
    while (node) { if (node === this) return true; node = node.parentNode; }
    return false;
  }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null; }
  removeAttribute(name) { delete this.attrs[name]; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  emit(type, props = {}) {
    const event = { type, target: this, stopPropagation() {}, preventDefault() {}, ...props };
    for (const fn of this.listeners[type] || []) fn(event);
  }
  matches(selector) { return railMatches(this, selector); }
  closest(selector) {
    let node = this;
    while (node instanceof RailNode) { if (railMatches(node, selector)) return node; node = node.parentNode; }
    return null;
  }
  querySelectorAll(selector) {
    const out = [];
    const visit = (node) => { for (const child of node.children) { if (railMatches(child, selector)) out.push(child); visit(child); } };
    visit(this);
    return out;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  focus() { this.ownerDocument.activeElement = this; }
}

const railCamel = (name) => name.replace(/^data-/, '').replace(/-([a-z])/g, (_, c) => c.toUpperCase());

function railMatches(el, selector) {
  if (!(el instanceof RailNode)) return false;
  for (const part of String(selector).split(',')) {
    const sel = part.trim();
    if (!sel || sel.startsWith(':')) continue; // 伪类（:focus-visible）在 mock 里一律不匹配
    let rest = sel;
    let ok = true;
    const tag = /^[a-zA-Z][a-zA-Z0-9]*/.exec(rest);
    if (tag) {
      if (el.tagName !== tag[0].toUpperCase()) ok = false;
      rest = rest.slice(tag[0].length);
    }
    const re = /([.#])([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/g;
    let m;
    while (ok && (m = re.exec(rest))) {
      if (m[1] === '#') { if (el.attrs.id !== m[2]) ok = false; continue; }
      if (m[1] === '.') { if (!el.classList.contains(m[2])) ok = false; continue; }
      const camel = railCamel(m[3]);
      const inAttrs = Object.prototype.hasOwnProperty.call(el.attrs, m[3]);
      const inData = Object.prototype.hasOwnProperty.call(el.dataset, camel);
      if (!inAttrs && !inData) { ok = false; continue; }
      if (m[4] !== undefined && (inAttrs ? el.attrs[m[3]] : el.dataset[camel]) !== m[4]) ok = false;
    }
    if (ok) return true;
  }
  return false;
}

function railHarness({ dpr = 1 } = {}) {
  const sent = { resize: [], ignore: [], overlay: [], open: [], preview: [], summon: 0, leave: 0 };
  const handlers = {};
  const ids = {};
  const doc = {
    activeElement: null,
    listeners: {},
    body: null,
    createElement: (tag) => new RailNode(tag, doc),
    createTextNode: (text) => new RailText(text, doc),
    getElementById: (id) => ids[id] || null,
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
    emit(type, props = {}) {
      const event = { type, stopPropagation() {}, preventDefault() {}, ...props };
      for (const fn of this.listeners[type] || []) fn(event);
    },
    elementFromPoint: () => null,
  };
  const outer = new RailNode('div', doc);
  outer.className = 'bubbles';
  for (const [id, className, hidden] of [
    ['rail', 'rail', false], ['row', 'row', false], ['bubbles', '', false],
    ['host-list', 'list', true], ['tip', 'tip', true],
  ]) {
    ids[id] = new RailNode('div', doc);
    ids[id].className = className;
    ids[id].hidden = hidden;
    ids[id].setAttribute('id', id);
  }
  outer.append(ids['host-list'], ids.tip, ids.bubbles);
  ids.rail.append(outer, ids.row);
  doc.body = new RailNode('body', doc);

  const api = {
    on: (channel, fn) => { handlers[channel] = fn; return () => {}; },
    ready: () => {},
    resize: (size) => sent.resize.push(size),
    ignoreMouse: (value) => sent.ignore.push(value),
    open: (target) => sent.open.push(target),
    overlay: (state) => sent.overlay.push(state),
    preview: (target) => sent.preview.push(target),
    focus: () => {},
    unpin: () => {},
    summon: () => { sent.summon += 1; },
    leave: () => { sent.leave += 1; },
  };
  const sandbox = {
    window: {
      charRail: api,
      pet: { assetsDir: 'D:/app/assets' },
      devicePixelRatio: dpr,
      PortraitTier: portraitTier,
    },
    document: doc,
    console,
    setTimeout: () => 0,
    clearTimeout: () => {},
  };
  vm.runInContext(charRailJs, vm.createContext(sandbox), { filename: 'charrail.js' });
  return {
    doc, ids, sent, handlers, row: ids.row, rail: ids.rail, outer,
    push: (payload) => handlers.data(payload),
    hosts: () => ids.row.querySelectorAll('.host'),
  };
}

const railEntry = (host, over = {}) => ({
  host, label: host, character: host, state: 'working', stateLabel: '进行中',
  recentActivity: true, placeholder: false, pendingCount: 0, blockedCount: 0, extra: 0,
  chip: null, external: false, externalTitle: '', tickets: [],
  quota: { state: 'ok', percent: 40, free: false },
  ...over,
});

const railPayload = (over = {}) => {
  const entries = [railEntry('codex'), railEntry('zcode')];
  return {
    mode: 'always', side: 'right', currentCharacter: 'codex',
    entries,
    collapsed: entries.map((entry) => ({ ...entry })),
    expanded: entries.map((entry) => ({ ...entry })),
    roster: [], relevant: [], relevantMore: 0, rosterMore: 0,
    more: { collapsed: 0 },
    bubbles: [],
    project: { name: 'ai-pet' },
    projectMode: 'auto',
    characterImages: {
      codex: 'D:/app/assets/characters/codex.png',
      zcode: 'D:/app/assets/characters/zcode.png',
    },
    ...over,
  };
};

test('T-071 相同数据推送两次：host 节点与 <img> 身份不变，不整表重建，src 不重复赋值', () => {
  const h = railHarness();
  h.push(railPayload());
  const hosts = h.hosts();
  assert.equal(hosts.length, 2, '首次渲染建出两个 host');
  const imgs = hosts.map((node) => node.parts.img);
  assert.deepEqual(imgs.map((img) => img.srcWrites.length), [1, 1], '首次渲染每张头像只赋一次 src');
  const rebuildsAfterFirst = h.row.replaceChildrenCalls;

  // 30 秒轮询：主进程推来完全相同的数据。
  h.push(railPayload());
  const after = h.hosts();
  assert.equal(after.length, 2, '节点数量不变');
  for (let i = 0; i < hosts.length; i += 1) {
    assert.strictEqual(after[i], hosts[i], '第 ' + i + ' 个 host 节点身份不变');
    assert.strictEqual(after[i].parts.img, imgs[i], '第 ' + i + ' 个 <img> 元素身份不变');
  }
  assert.deepEqual(imgs.map((img) => img.srcWrites.length), [1, 1], 'src 未变时不再重新赋值');
  assert.equal(h.row.replaceChildrenCalls, rebuildsAfterFirst, '第二次推送没有 row.replaceChildren() 整表重建');
});

test('T-071 只补丁真正变化的字段：状态类名 / 角标 / 额度条就地更新，节点与 <img> 身份不变', () => {
  const h = railHarness();
  h.push(railPayload());
  const hosts = h.hosts();
  const img = hosts[0].parts.img;
  const srcWrites = img.srcWrites.length;

  const next = railPayload();
  const patched = { ...next.collapsed[0], state: 'blocked', stateLabel: '卡住', pendingCount: 3, quota: { state: 'low', percent: 10 } };
  next.entries[0] = patched;
  next.collapsed[0] = patched;
  next.expanded[0] = patched;
  h.push(next);

  const after = h.hosts();
  assert.strictEqual(after[0], hosts[0], 'host 节点身份不变');
  assert.strictEqual(after[0].parts.img, img, '<img> 元素身份不变');
  assert.equal(after[0].dataset.state, 'blocked', '状态类名就地更新');
  assert.equal(after[0].parts.badge.textContent, '3', '角标就地更新');
  assert.equal(after[0].parts.badge.hidden, false, '角标可见');
  assert.equal(after[0].parts.fill.style.width, '10%', '额度条就地更新');
  assert.equal(after[0].getAttribute('aria-label'), 'codex · 卡住', '无障碍标签跟着状态走');
  assert.equal(img.srcWrites.length, srcWrites, '头像 src 没变就不重新赋值');
  // 另一个没变的条目完全没被写。
  assert.equal(after[1].parts.badge.hidden, true);
});

test('T-071 条目真正增删时才增删节点，+N 控件同样复用', () => {
  const h = railHarness();
  const payload = railPayload();
  payload.more = { collapsed: 4 };
  h.push(payload);
  const hosts = h.hosts();
  const more = h.row.querySelector('.more');
  assert.ok(more, 'more 控件存在');
  assert.equal(more.getAttribute('aria-label'), '展开其余 4 个角色');

  // 多一个宿主：只新增一个节点，原有两个与 more 控件身份不变。
  const grown = railPayload();
  grown.more = { collapsed: 4 };
  grown.entries.push(railEntry('claude'));
  grown.collapsed.push(railEntry('claude'));
  grown.expanded.push(railEntry('claude'));
  h.push(grown);
  const after = h.hosts();
  assert.equal(after.length, 3, '新增一个 host');
  assert.strictEqual(after[0], hosts[0], '原有 host 身份不变');
  assert.strictEqual(after[1], hosts[1], '原有 host 身份不变');
  assert.strictEqual(h.row.querySelector('.more'), more, 'more 控件身份不变');

  // 少一个宿主：只摘掉一个节点。
  h.push(payload);
  const shrunk = h.hosts();
  assert.equal(shrunk.length, 2, '移除一个 host');
  assert.strictEqual(shrunk[0], hosts[0], '剩下的 host 身份不变');
  assert.strictEqual(h.row.querySelector('.more'), more, 'more 控件身份不变');
});

test('T-071 值守条头像走 128 档分档图，自定义用户图原样保留', () => {
  const h = railHarness({ dpr: 2 });
  h.push(railPayload());
  const hosts = h.hosts();
  assert.equal(hosts[0].parts.img.src, 'file:///D:/app/assets/characters/tiers/codex@128.webp');
  assert.equal(hosts[1].parts.img.src, 'file:///D:/app/assets/characters/tiers/zcode@128.webp');
  // 44px @2x = 88 → 128 档；分档图排前、原图留在队尾做解码失败回退。
  // 先展开成本 realm 的数组：vm 里建出来的数组原型不同，strict deepEqual 会挑这个。
  assert.deepEqual([...hosts[0].face.faces], [
    'file:///D:/app/assets/characters/tiers/codex@128.webp',
    'file:///D:/app/assets/characters/codex.png',
  ]);
  // 召唤态 40px @2x = 80 仍然是 128 档。
  const compact = railHarness({ dpr: 2 });
  compact.push(railPayload({ mode: 'summon', relevant: [railEntry('codex')], roster: [railEntry('codex')] }));
  assert.equal(compact.hosts()[0].parts.img.src, 'file:///D:/app/assets/characters/tiers/codex@128.webp');

  // 自定义用户头像：解析器对非内置路径原样返回。
  const custom = railPayload();
  custom.characterImages.codex = 'C:/custom/mine.png';
  const h2 = railHarness({ dpr: 2 });
  h2.push(custom);
  assert.equal(h2.hosts()[0].parts.img.src, 'file:///C:/custom/mine.png');
  // 解析器本身只对包内 .png 换档，档位目录里已存在的产物不再二次替换。
  assert.equal(portraitTier.pickTier(44 * 2), 128);
  assert.equal(
    portraitTier.portraitTierUrl({ file: 'D:/app/assets/characters/tiers/codex@128.webp', displayPx: 44, dpr: 2 }),
    'D:/app/assets/characters/tiers/codex@128.webp');
});

test('T-071 不再预解码原图，也不再有「先显示首字母、等 load 再换图」的闪动路径', () => {
  const h = railHarness();
  h.push(railPayload());
  const hosts = h.hosts();
  // 节点一建出来 <img> 就可见，没有 data-mono。
  assert.equal(hosts[0].dataset.mono, undefined, '不再预先设 data-mono=1');
  assert.equal(hosts[0].parts.img.hidden, false, '图片立即可见');
  // 预解码原图的新 Image() 预热已经拿掉。
  assert.doesNotMatch(charRailJs, /new Image\(\)/);
  // 解码失败仍然要能退回下一候选，全部失败才落回首字母。
  const img = hosts[0].parts.img;
  img.emit('error');
  assert.equal(img.src, 'file:///D:/app/assets/characters/codex.png', '第一候选失败后退回原图');
  img.emit('error');
  assert.equal(img.hidden, true, '全部候选失败后隐藏图片');
  assert.equal(hosts[0].dataset.mono, '1', '全部候选失败后显示首字母');
  assert.equal(hosts[0].parts.mono.textContent, 'c');
});

test('T-071 值守条没有低于 --font-size-2xs 的写死字号', () => {
  const floor = Number(/--font-size-2xs:\s*(\d+)px/.exec(tokens)[1]);
  assert.equal(floor, 10, '--font-size-2xs 令牌值');
  const sizes = [...charRailCss.matchAll(/font-size:\s*([^;]+);/g)].map((m) => m[1].trim());
  assert.ok(sizes.length > 0, 'charrail.html 里应当有 font-size 声明');
  for (const size of sizes) {
    const px = /^(\d+(?:\.\d+)?)px$/.exec(size);
    if (!px) {
      assert.match(size, /var\(--font-size-/, '字号必须走令牌：' + size);
      continue;
    }
    assert.ok(Number(px[1]) >= floor, '写死字号低于 --font-size-2xs：' + size);
  }
  // 提到 10px 之后 chip / title / qtext 仍然不换行、不溢出：靠 nowrap + ellipsis 收长文案。
  for (const selector of ['.chip', '.title', '.qtext']) {
    const rule = new RegExp('\\' + selector + ' \\{[^}]*\\}').exec(charRailCss);
    assert.ok(rule, selector + ' 规则缺失');
    assert.match(rule[0], /white-space: nowrap/, selector + ' 不得换行');
  }
  for (const selector of ['.chip', '.title']) {
    const rule = new RegExp('\\' + selector + ' \\{[^}]*\\}').exec(charRailCss);
    assert.match(rule[0], /overflow: hidden/, selector + ' 不得溢出容器');
    assert.match(rule[0], /text-overflow: ellipsis/, selector + ' 长文案用省略号收尾');
  }
  // host 宽度没被放宽：6 个头像 + 4px 间隙 + 「+N」48px + 12px padding 必须落在 rail 468px 上限里。
  const hostWidth = Number(/\.host \{[^}]*width:\s*(\d+)px/.exec(charRailCss)[1]);
  assert.ok(hostWidth * 6 + 4 * 5 + 48 + 12 <= 468, '加宽 host 会撑破 rail 的 max-width');
});

test('T-071 不回退 T-056：四态仍然静态，没有 infinite 动画，也没有新增常驻定时器', () => {
  assert.doesNotMatch(charRailCss, /\binfinite\b/, '不得把 infinite 动画加回来');
  assert.doesNotMatch(charRailJs, /\binfinite\b/, '渲染层不得出现 infinite');
  // 四态颜色语义与角标不变。
  assert.match(charRailCss, /\.host\[data-state="working"\] \.ring \{[^}]*border-color: var\(--color-ok\);/);
  assert.match(charRailCss, /\.host\[data-state="confirm"\] \.ring \{[^}]*border-color: var\(--color-warn\);/);
  assert.match(charRailCss, /\.host\[data-state="blocked"\] \.ring \{[^}]*border-color: var\(--color-danger\);/);
  assert.match(charRailCss, /\.host\[data-state="idle"\]\[data-recent="true"\] \.ring \{ border-color: var\(--color-ok\); \}/);
  assert.match(charRailCss, /\.badge \{[^}]*background: var\(--color-danger\)/);
  assert.match(charRailCss, /\.host\[data-state="confirm"\] \.badge \{ background: var\(--color-warn\); \}/);
  assert.match(charRailCss, /\.host\[data-state="blocked"\] \.face, \.host\[data-state="blocked"\] \.mono \{ filter: grayscale/);
  // 不新增常驻定时器、不引入 rAF（隐藏窗口里 rAF 不跑，值守条必须同步回报尺寸）。
  assert.doesNotMatch(charRailJs, /setInterval\(/);
  assert.doesNotMatch(charRailJs, /requestAnimationFrame\(/);
  // 值守条仍然链接 tokens.css，档位解析器排在 charrail.js 之前。
  assert.match(charRailHtml, /<script src="\.\.\/shared\/portrait-tier\.js"><\/script>\s*<script src="charrail\.js"><\/script>/);
});

test('T-071 命中测试降耗：mousemove 只认 event.target，结论与逐 move 的 elementFromPoint 判定一致', () => {
  const h = railHarness();
  h.push(railPayload());
  const hosts = h.hosts();
  const tip = h.ids.tip;
  const background = h.doc.body;
  // 一套固定布局：后写的盖在先写的上面（与真实浏览器一致）。
  const boxes = [
    [hosts[0], { x: 0, y: 60, w: 64, h: 74 }],
    [hosts[1], { x: 68, y: 60, w: 64, h: 74 }],
    [tip, { x: 0, y: 0, w: 180, h: 52 }],
  ];
  const at = (x, y) => {
    let best = null;
    for (const [node, r] of boxes) {
      if (x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h) best = node;
    }
    return best || background;
  };
  // 改动前的判定公式：每个 move 都先 elementFromPoint，再在结果上 closest。
  const legacy = (target) => ({
    overTip: !!(target && target.closest('#tip')),
    key: target?.closest('[data-tip-key]')?.dataset.tipKey || '',
    hit: !!(target && target.closest('.host, .bubble, .more, .list, .tip')),
  });
  const points = [
    [10, 70], [80, 70], [200, 70], [10, 10], [150, 5], [0, 59],
    [63, 133], [64, 70], [130, 100], [300, 300], [10, 70], [10, 10],
  ];
  const expected = [];
  let last = null;
  for (const [x, y] of points) {
    const { hit } = legacy(at(x, y));
    if (hit !== last) { expected.push(!hit); last = hit; }
  }
  assert.ok(expected.length >= 3, '坐标序列必须真的跨越命中边界');

  // 渲染端：elementFromPoint 换成会给出相反答案的诱饵，证明热路径不再调它。
  h.doc.elementFromPoint = () => hosts[1];
  h.sent.ignore.length = 0;
  for (const [x, y] of points) h.doc.emit('mousemove', { target: at(x, y), clientX: x, clientY: y });
  assert.deepEqual(h.sent.ignore, expected, 'ignoreMouse 序列与改动前逐点一致');
  // 诱饵若被采用，判定会一直是「命中」，序列只会有一条 false。
  const decoy = [];
  let decoyLast = null;
  for (let i = 0; i < points.length; i += 1) {
    const { hit } = legacy(hosts[1]);
    if (hit !== decoyLast) { decoy.push(!hit); decoyLast = hit; }
  }
  assert.notDeepEqual(h.sent.ignore, decoy, '判定不得再依赖 elementFromPoint');
  // ignoreMouse 只在结果变化时发：同一个坐标反复移动不再重复发。
  const settled = h.sent.ignore.length;
  for (let i = 0; i < 20; i += 1) h.doc.emit('mousemove', { target: at(10, 70), clientX: 10, clientY: 70 });
  assert.equal(h.sent.ignore.length, settled, '结果没变就不重复发 ignoreMouse');
  // event.target 不是 Element 时（脚本直接 document.dispatchEvent 的自造事件）仍然有兜底：
  // document 没有 closest，缺了这一层会抛错并把整条命中链静默吞掉。
  assert.match(charRailJs, /typeof event\.target\.closest === 'function'/);
  assert.match(charRailJs, /: document\.elementFromPoint\(event\.clientX, event\.clientY\);/);
  // 兜底真的生效：target 是 document（没有 closest）时退回 elementFromPoint。
  h.doc.elementFromPoint = () => background;
  const before = h.sent.ignore.length;
  h.doc.emit('mousemove', { target: h.doc, clientX: 10, clientY: 70 });
  assert.equal(h.sent.ignore.length, before + 1, 'target 不是 Element 时退回 elementFromPoint');
  assert.equal(h.sent.ignore.at(-1), true, '兜底按 elementFromPoint 的结果判定：空白处不命中');
});

/* ---------- T-072 模块树 / Agent 架构：动效收敛与定位回归（追加，不改动上面任何断言） ---------- */

function t072KeyframeBodies(css) {
  const out = [];
  const pattern = /@keyframes\s+([\w-]+)\s*\{/g;
  let match;
  while ((match = pattern.exec(css))) {
    let depth = 0;
    let end = -1;
    for (let i = match.index + match[0].length - 1; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}' && --depth === 0) { end = i; break; }
    }
    assert.ok(end > 0, 'unbalanced keyframes ' + match[1]);
    out.push([match[1], css.slice(match.index, end + 1)]);
  }
  return out;
}

test('project approval button reports the real IPC result for its project', async () => {
  const vm = require('node:vm');
  const source = read('moduletree.js');
  const begin = source.indexOf('  async function openTarget(');
  const end = source.indexOf('  function paint(', begin);
  const statuses = [];
  const target = 'D:/fixture';
  let outcome;
  const seen = [];
  const open = vm.runInNewContext(source.slice(begin, end) + '\nopenTarget', {
    setStatus: (text, error = false) => statuses.push([text, error]),
    window: { pet: { invoke: async (channel, request) => {
      seen.push([channel, request.kind, request.target]);
      if (outcome instanceof Error) throw outcome;
      return outcome;
    } } },
  });
  for (const [result, message, error] of [
    [true, '已打开验收入口。', false], [false, '未能打开验收入口。', true],
    [new Error('项目目录不存在'), '打不开：项目目录不存在', true],
  ]) {
    outcome = result;
    await open('manager', target);
    assert.deepEqual(seen.at(-1), ['module-tree:open', 'manager', target]);
    assert.deepEqual(statuses.at(-1), [message, error]);
  }
});

test('T-072 module tree and agent map pages run no infinite animation and no box-shadow animation', () => {
  for (const [name, css, html] of [['moduletree', moduleCss, moduleHtml], ['agentmap', agentCss, agentHtml]]) {
    assert.equal((css.match(/\binfinite\b/g) || []).length, 0, name + ' still has an infinite animation');
    assert.equal((html.match(/\binfinite\b/g) || []).length, 0, name + ' still mentions infinite');
    assert.equal((css.match(/\bbackdrop-filter\b/g) || []).length, 0, name + ' must not add backdrop-filter');
    assert.equal((css.match(/\bwill-change\b/g) || []).length, 0, name + ' must not add will-change');
    // box-shadow 不走合成器：关键帧里不许再动它，状态点只留静态柔环。
    for (const [keyframe, body] of t072KeyframeBodies(css)) {
      assert.doesNotMatch(body, /box-shadow/, name + ' keyframes ' + keyframe + ' animates box-shadow');
    }
    // 每个 animation 声明都必须是有限次数（跑完即停，不常驻重绘）；减动效块里的
    // `animation: none` 除外。
    for (const declaration of css.match(/animation:[^;}]*/g) || []) {
      if (/^\s*animation:\s*none\b/.test(declaration)) continue;
      assert.doesNotMatch(declaration, /\binfinite\b/, name + ' has a perpetual animation: ' + declaration);
      assert.match(declaration, /^\s*animation:\s*[\w-]+\s+[\d.]+m?s\s+\S+\s+\d+\s*$/, name + ' animation is not finite: ' + declaration);
    }
    assert.ok(t072KeyframeBodies(css).length > 0, name + ' lost its keyframes');
  }
  // 进行中状态仍然看得出来：静态柔环 + 伪元素，颜色语义不变。
  assert.match(moduleCss, /\.st-doing \.mod-dot \{[^}]*box-shadow: 0 0 0 3px/);
  assert.match(moduleCss, /\.st-doing \.mod-dot::after \{[^}]*animation: mod-pulse/);
  assert.match(moduleCss, /\.tb-heart-active \.tb-heart-dot \{[^}]*background: var\(--color-ok\);[^}]*box-shadow: 0 0 0 3px var\(--panel-ok-soft\);/);
  assert.match(agentCss, /\.mm-node\.s-working \.mm-avatar \{[^}]*border-color: var\(--color-text\);[^}]*box-shadow: 0 0 0 3px/);
  assert.match(agentCss, /\.mm-node\.s-working \.mm-avatar::after \{[^}]*animation: mm-breathe/);
  // 进行中连线保留虚线语义，只是不再位移。
  assert.match(agentCss, /\.lk-active \{[^}]*stroke-dasharray: 7 5;/);
  assert.doesNotMatch(agentCss, /mm-flow/);
});

test('T-072 module tree and agent map pages keep every hard-coded font size at or above the 2xs token', () => {
  const floor = Number((tokens.match(/--font-size-2xs:\s*(\d+)px/) || [])[1]);
  assert.ok(Number.isFinite(floor) && floor > 0, 'font-size-2xs token missing');
  for (const [name, css] of [['moduletree', moduleCss], ['agentmap', agentCss]]) {
    const sizes = [
      ...[...css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)].map((match) => Number(match[1])),
      ...[...css.matchAll(/font:\s*[^;}]*?(\d+(?:\.\d+)?)px/g)].map((match) => Number(match[1])),
    ];
    for (const size of sizes) {
      assert.ok(size >= floor, name + ' hard-codes a font size below --font-size-2xs: ' + size + 'px');
    }
  }
});

test('T-072 agent map positions nodes by measured width, not by the constant NODE_W', () => {
  assert.match(agentJs, /const NODE_W = 280, COL_GAP = 76, SIB_GAP = 18/);
  // 列宽取该层实测最大宽度；连线起点用父节点实测宽度。
  assert.match(agentJs, /const colW = new Map\(\)/);
  assert.match(agentJs, /colX\.set\(d, x\); x \+= colW\.get\(d\) \+ COL_GAP;/);
  assert.match(agentJs, /const px = colX\.get\(n\.parent\.depth\) \+ \(n\.parent\.w \|\| colW\.get\(n\.parent\.depth\)\)/);
  assert.doesNotMatch(agentJs, /colX\.get\(n\.parent\.depth\) \+ NODE_W/);
  assert.doesNotMatch(agentJs, /x \+= NODE_W \+ COL_GAP/);
  // 测量只在首次、展开/收起、字体就绪后发生，不是每次 layout 都强制 reflow。
  assert.match(agentJs, /let measured = false;/);
  assert.match(agentJs, /if \(!measured \|\| remeasure\) measure\(\);/);
  assert.match(agentJs, /n\.el = agentsNodeEl\(n, own, \(\) => layout\(true\)\);/);
  assert.match(agentJs, /lastLayout\(true\)/);
  // 横向滚动与画布宽度约束保留，窗口不得横向溢出。
  assert.match(agentCss, /\.mm-graph \{[^}]*max-width: 100%;/);
  assert.match(agentCss, /\.mm-graph \{[^}]*overflow: auto;/);
  assert.match(agentCss, /\.mm-node \{[^}]*width: 280px;/);
});

test('T-072 module tree polls through the in-place sync and tiers avatars', () => {
  assert.match(moduleJs, /window\.syncTeamBoard/);
  assert.doesNotMatch(moduleJs, /host\.replaceChildren\(window\.renderTeamBoard/);
  assert.match(moduleJs, /15000/);
  assert.match(moduleView, /portraitTierUrl/);
  assert.match(moduleView, /syncTeamBoard/);
  assert.match(moduleView, /open/);
  // 头像按显示尺寸挑档；分档解析器要先于看板脚本加载。
  assert.ok(moduleHtml.indexOf('../shared/portrait-tier.js') >= 0, 'moduletree.html does not load portrait-tier.js');
  assert.ok(moduleHtml.indexOf('../shared/portrait-tier.js') < moduleHtml.indexOf('module-tree-view.js'),
    'portrait-tier.js must load before module-tree-view.js');
  // 减动效下两页仍然全量关闭动画与过渡。
  for (const [name, css] of [['moduletree', moduleCss], ['agentmap', agentCss]]) {
    const ranges = mediaRanges(css, REDUCE);
    assert.ok(ranges.length > 0, name + ' lost its prefer-reduced-motion block');
    const body = ranges.map(([start, end]) => css.slice(start, end)).join('\n');
    assert.match(body, /animation: none !important;/, name + ' does not stop animations');
    assert.match(body, /transition: none !important;/, name + ' does not stop transitions');
    assert.match(body, /body, body \*/, name + ' reduced-motion scope is not universal');
  }
});

/* ------------------------------------------------------------------ *
 * T-076 Agent 架构页接 git 图谱与在途智能体动态（只追加，不改既有断言）
 * ------------------------------------------------------------------ */

test('T-076 panel big-map button exists with a 24px click target and no raw colors', () => {
  assert.match(panelJs, /big\.id = 'project-open-agentmap'/);
  assert.match(panelJs, /big\.textContent = '独立窗口'/);
  assert.match(panelJs, /big\.setAttribute\('aria-label', '[^']+'\)/);
  assert.match(panelJs, /window\.pet\.send\('open-agent-map'\)/);
  assert.match(panelJs, /tabs\.append\(big\)/);
  // 与既有视图切换控件同一套胶囊样式，可点高度 ≥ 24px。
  const rule = (panelCss.match(/\.pm-viewtabs button\.pm-bigmap \{[^}]*\}/) || [''])[0];
  assert.ok(rule, '大图按钮样式缺失');
  const min = /min-height:\s*(\d+)px/.exec(rule);
  assert.ok(min && Number(min[1]) >= 24, '大图按钮可点高度必须 ≥ 24px：' + rule);
  // 零裸色值：按钮规则只引用令牌。
  assert.doesNotMatch(rule, /#[0-9a-fA-F]{3,8}\b/, '大图按钮规则出现裸色值');
  assert.doesNotMatch(rule, /\b(?:rgba?|hsla?)\(/, '大图按钮规则出现裸色值');
  // 不新增无限动画，也不新增 backdrop-filter / will-change。
  assert.doesNotMatch(panelHtml, /\binfinite\b/);
  assert.doesNotMatch(panelCss, /\bbackdrop-filter\b/);
  assert.doesNotMatch(panelCss, /\bwill-change\b/);
});

test('T-076 agent map adds graph and live sections without polling or infinite animation', () => {
  assert.doesNotMatch(agentHtml, /\binfinite\b/, 'agentmap.html 不得出现 infinite 动画');
  assert.doesNotMatch(agentCss, /\binfinite\b/, 'agentmap 样式不得出现 infinite 动画');
  assert.doesNotMatch(agentCss, /\bbackdrop-filter\b/);
  assert.doesNotMatch(agentCss, /\bwill-change\b/);
  // 不轮询：架构页没有常驻定时器，只靠手动「刷新」。
  assert.doesNotMatch(agentJs, /setInterval/);
  assert.doesNotMatch(agentJs, /setTimeout/);
  // 图谱区与在途区与既有思维导图区并存，不替换它。
  assert.match(agentHtml, /<div id="live-view"><\/div>/);
  assert.match(agentHtml, /<div id="graph-view"><\/div>/);
  assert.match(agentJs, /host\.replaceChildren\(agentsGraph\(view\)\)/);
  assert.match(agentJs, /liveHost\.replaceChildren\(liveSection\(view\)\)/);
  assert.match(agentJs, /graphHost\.replaceChildren\(gitGraphSection\(view\)\)/);
  // T-087 A1（owner 授权的写集外一行同步修改，2026-12-04）：图谱区块头的重复「刷新」按钮
  // 已删（与标题栏「读取」调同一 renderMap，改为说明文字），不再断言按钮存在，改为断言不存在。
  assert.doesNotMatch(agentJs, /graph-refresh/);
  // 泳道布局是可单测的纯函数。
  assert.match(agentJs, /module\.exports = \{ buildGraph \}/);
  // 节点可聚焦、可复制短哈希。
  assert.match(agentJs, /g\.setAttribute\('tabindex', '0'\)/);
  assert.match(agentJs, /g\.setAttribute\('aria-label', label\)/);
  assert.match(agentJs, /navigator\.clipboard\.writeText\(node\.short\)/);
});

test('T-076 git graph container scrolls inside the window instead of overflowing it', () => {
  const rule = (agentCss.match(/\.graph-scroll \{[^}]*\}/) || [''])[0];
  assert.ok(rule, '图谱滚动容器样式缺失');
  assert.match(rule, /max-width: 100%;/, '图谱容器必须限制在窗口宽度内');
  assert.match(rule, /overflow: auto;/, '图谱容器必须可横向滚动');
  assert.match(rule, /max-height: \d+px;/, '图谱容器要有高度上限，否则会把页面撑到几千像素');
  const main = (agentCss.match(/^main \{[^}]*\}/m) || [''])[0];
  assert.ok(main, 'main 样式缺失');
  assert.match(main, /overflow-x: hidden;/, 'main 不得横向溢出');
  assert.match(agentCss, /#live-view, #graph-view \{[^}]*max-width: 100%;/);
  // 既有思维导图容器约束没有被改坏。
  assert.match(agentCss, /\.mm-graph \{[^}]*max-width: 100%;/);
  assert.match(agentCss, /\.mm-graph \{[^}]*overflow: auto;/);
  assert.match(agentCss, /\.mm-node \{[^}]*width: 280px;/);
});

/* ================================================================== *
 * T-078 值守条悬停卡：去重复 + 「在干什么」与进度 + 可点行
 *
 * 本节只追加（D-022）：不改、不重排上面任何既有断言。
 * 行为断言（去重 / 三态 / 进度 / 点击载荷 / 额度不动）在 scripts/test-charrail-tip.js
 * （vm 载入真实 charrail.js + mock DOM）；这里只锁排版引擎拿不到的源码契约：
 * 无 infinite 动画、无裸色值、无新增常驻定时器、可点行命中区 ≥24px、字号不低于 --font-size-2xs。
 * ================================================================== */
test('T-078 rail tip card adds no infinite animation, no raw colors and no new timers', () => {
  assert.doesNotMatch(charRailCss, /\binfinite\b/, 'charrail 样式不得出现 infinite 动画');
  assert.doesNotMatch(charRailJs, /\binfinite\b/, 'charrail 脚本不得出现 infinite 动画');
  assert.doesNotMatch(charRailJs, /setInterval/, '悬停卡不得新增常驻定时器');
  assert.doesNotMatch(charRailCss, /\bbackdrop-filter\b|\bwill-change\b/, '不得新增 backdrop-filter / will-change');
  assert.doesNotMatch(charRailJs, /\bbackdrop-filter\b|\bwill-change\b/);
  for (const rule of charRailCss.match(/\.tip-(?:work|where|progress)[^{]*\{[^}]*\}/g) || []) {
    assert.doesNotMatch(rule, /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(/, '新增规则不得带裸色值：' + rule);
  }
});

test('T-078 rail tip clickable rows keep a >= 24px hit area without growing the card', () => {
  // 透明命中区（与 T-068 面板同一做法）：不改布局、不把卡片撑高。
  assert.match(charRailCss, /\.tip-work, \.tip-where \{ position: relative; \}/);
  const whereLine = Number((charRailCss.match(/\.tip-meta, \.tip-model \{[^}]*line-height: (\d+)px/) || [])[1]);
  const taskLine = Number((charRailCss.match(/\.tip-task \{[^}]*line-height: (\d+)px/) || [])[1]);
  const whereUp = Number((charRailCss.match(/\.tip-where\.clickable::after \{[^}]*inset: -(\d+)px/) || [])[1]);
  const workDown = Number((charRailCss.match(/\.tip-work\.clickable::after \{[^}]*inset: 0 -2px -(\d+)px/) || [])[1]);
  assert.ok(whereLine > 0 && whereUp > 0, '位置与时间行的行高 / 命中区外扩没解析到');
  assert.ok(taskLine > 0 && workDown > 0, '在干什么行的行高 / 命中区外扩没解析到');
  // 两行上下相邻：各自只往「不可点的邻居」那一侧外扩，互不抢命中区。
  assert.ok(whereLine + whereUp >= 24, '位置与时间行命中区不足 24px：' + (whereLine + whereUp));
  assert.ok(taskLine + workDown >= 24, '在干什么行命中区不足 24px：' + (taskLine + workDown));
  // 新增文案不得写死低于 --font-size-2xs 的字号。
  const floor = Number((tokens.match(/--font-size-2xs:\s*(\d+)px/) || [])[1]);
  assert.equal(floor, 10);
  for (const rule of charRailCss.match(/\.tip-(?:work|where|progress)[^{]*\{[^}]*\}/g) || []) {
    for (const match of rule.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)) {
      assert.ok(Number(match[1]) >= floor, '新增规则写死了低于 --font-size-2xs 的字号：' + rule);
    }
  }
  assert.match(charRailCss, /\.tip-progress \{[^}]*font-size: var\(--font-size-2xs\);/);
});

test('T-078 rail tip rows only get pointer cursor and hover feedback when they are clickable', () => {
  const rules = charRailCss.match(/[^{}]+\{[^{}]*\}/g) || [];
  const rowRules = rules.filter((rule) => /\.tip-(?:work|where)/.test(rule.slice(0, rule.indexOf('{'))));
  assert.ok(rowRules.length >= 4, '新增的可点行规则缺失：' + rowRules.length);
  for (const rule of rowRules) {
    const selector = rule.slice(0, rule.indexOf('{'));
    if (/cursor:\s*pointer|:hover/.test(rule)) {
      assert.match(selector, /\.clickable/, '只有可点行才能有 pointer / hover：' + rule);
    }
  }
  assert.match(charRailCss, /\.tip-work\.clickable, \.tip-where\.clickable \{ cursor: pointer; \}/);
  // 可点行必须键盘可达：role=button + tabindex + Enter/Space。
  assert.match(charRailJs, /row\.setAttribute\('role', 'button'\)/);
  assert.match(charRailJs, /row\.setAttribute\('tabindex', '0'\)/);
  assert.match(charRailJs, /if \(event\.key !== 'Enter' && event\.key !== ' '\) return;/);
});

/* ================================================================== *
 * T-077 Agent 架构页：额度与转接、任务接收情况两个新区
 *
 * 本节只追加（D-022）：不改、不重排上面任何既有断言。
 * 行为断言（exhausted 判定 / 空结构降级 / 排序 / 60 秒缓存 / 只读契约 / 真实渲染）
 * 在 scripts/test-agentmap-quota.js；这里只锁排版引擎拿不到的源码契约：
 * 两个新区的容器存在、零裸色值、无 infinite 动画、不横向溢出、无新增常驻定时器。
 * ================================================================== */
test('T-077 agent map exposes the quota/reroute and reception containers without overflowing', () => {
  // 容器存在，且挂在 <main> 里（与思维导图区、在途区、图谱区并存）。
  assert.match(agentHtml, /<div id="quota-view"><\/div>/);
  assert.match(agentHtml, /<div id="reception-view"><\/div>/);
  assert.ok(agentHtml.indexOf('id="quota-view"') > agentHtml.indexOf('<main>'), '额度区必须在 main 之后');
  assert.ok(agentHtml.indexOf('id="reception-view"') > agentHtml.indexOf('id="quota-view"'), '接收情况区排在额度区之后');
  // 既有三个区一个都没被替换。
  assert.match(agentHtml, /<div id="live-view"><\/div>/);
  assert.match(agentHtml, /<div id="graph-view"><\/div>/);
  assert.match(agentHtml, /<div id="map-view">/);
  // 追加的容器规则与既有规则同形：不得参与 flex 伸缩、不得横向溢出。
  assert.match(agentCss, /#quota-view, #reception-view \{[^}]*flex: none;/);
  assert.match(agentCss, /#quota-view, #reception-view \{[^}]*min-width: 0;/);
  assert.match(agentCss, /#quota-view, #reception-view \{[^}]*max-width: 100%;/);
  const main = (agentCss.match(/^main \{[^}]*\}/m) || [''])[0];
  assert.match(main, /overflow-x: hidden;/, 'main 仍不得横向溢出');
  // 行内容再长也不撑破窗口：行本身不写死宽度，段落必须能折行。
  for (const rule of agentCss.match(/\.(?:q-row|rc-row)[^{]*\{[^}]*\}/g) || []) {
    assert.doesNotMatch(rule, /(?:^|[\s;{])width\s*:\s*\d/, '行不得写死宽度：' + rule);
  }
  assert.match(agentCss, /\.q-row p, \.rc-row p \{[^}]*overflow-wrap: anywhere;/);
  assert.match(agentCss, /\.q-name, \.rc-title \{[^}]*overflow-wrap: anywhere;/);
});

test('T-077 agent map new sections add no raw colors, no infinite animation and no timers', () => {
  // 零裸色值：两个新区的规则只用 tokens.css 变量。
  for (const rule of agentCss.match(/\.(?:q-list|q-row|q-top|q-dot|q-name|rc-list|rc-row|rc-top|rc-title|rc-sub)[^{]*\{[^}]*\}/g) || []) {
    assert.doesNotMatch(rule, /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(/, '新增规则不得带裸色值：' + rule);
  }
  // 用尽 / 需要人处理的状态点走既有语义色，不新造颜色。
  assert.match(agentCss, /\.q-dot \{[^}]*background: var\(--color-ok\);/);
  assert.match(agentCss, /\.q-dot\.q-dot-out \{[^}]*background: var\(--color-danger\);/);
  assert.match(agentCss, /\.q-row\.q-out \{[^}]*var\(--panel-danger-soft\)/);
  assert.match(agentCss, /\.rc-row\.rc-attention \{[^}]*var\(--panel-warn-soft\)/);
  // 整页仍无 infinite 动画 / backdrop-filter / will-change。
  assert.equal((agentCss.match(/\binfinite\b/g) || []).length, 0, 'agentmap 不得出现 infinite 动画');
  assert.equal((agentHtml.match(/\binfinite\b/g) || []).length, 0, 'agentmap 不得出现 infinite 动画');
  assert.equal((agentCss.match(/\bbackdrop-filter\b/g) || []).length, 0);
  assert.equal((agentCss.match(/\bwill-change\b/g) || []).length, 0);
  // 不轮询：两个新区不新增常驻定时器。
  assert.doesNotMatch(agentJs, /setInterval/);
  assert.doesNotMatch(agentJs, /setTimeout/);
  assert.match(agentJs, /quotaHost\.replaceChildren\(quotaSection\(view\)\)/);
  assert.match(agentJs, /receptionHost\.replaceChildren\(receptionSection\(view\)\)/);
  // 新增文案不得写死低于 --font-size-2xs 的字号。
  const floor = Number((tokens.match(/--font-size-2xs:\s*(\d+)px/) || [])[1]);
  for (const rule of agentCss.match(/\.(?:q-row|rc-row|q-sub|rc-sub)[^{]*\{[^}]*\}/g) || []) {
    for (const match of rule.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)) {
      assert.ok(Number(match[1]) >= floor, '新增规则写死了低于 --font-size-2xs 的字号：' + rule);
    }
  }
});

/* ------------------------------------------------------------------ *
 * T-129 快捷面板次要操作改图标按钮（只追加）
 *   第二行三个次要操作只剩图标 + 中文无障碍名称，窄面板下不再把「刷新额度」截成「刷…」。
 * ------------------------------------------------------------------ */
test('T-129 panel secondary actions are icon buttons with Chinese accessible names', () => {
  const btns = (panelHtml.match(/<div class="btns">[\s\S]*?<\/div>/) || [''])[0];
  assert.ok(btns, '找不到 .btns 主按钮组');
  const buttonOf = (act) => (btns.match(new RegExp('<button[^>]*data-act="' + act + '"[^>]*>[\\s\\S]*?</button>')) || [''])[0];
  for (const [act, label, idAttr] of [
    ['transfer', '转接到其他工具', 'id="transfer-btn"'],
    ['refresh', '刷新额度', 'id="quota-refresh-btn"'],
    ['settings', '设置', ''],
  ]) {
    const button = buttonOf(act);
    assert.ok(button, '缺少 data-act=' + act + ' 的按钮');
    if (idAttr) assert.ok(button.includes(idAttr), act + ' 的 id 变了：' + button);
    assert.match(button, /class="icon-btn"/, act + ' 应是图标按钮');
    assert.match(button, new RegExp('aria-label="' + label + '"'), act + ' 缺 aria-label');
    assert.match(button, new RegExp('title="' + label + '"'), act + ' 缺 title（悬停中文提示）');
    // 图标：内联 16×16 SVG，描边跟随文字色，对读屏隐藏；不引外部资源。
    assert.match(button, /<svg width="16" height="16" viewBox="0 0 16 16"[^>]*stroke="currentColor"[^>]*aria-hidden="true">/);
    assert.doesNotMatch(button, /<img|<use\b|href=/, act + ' 不得引外部图标资源');
    // 按钮里不再有文字节点：中文全称只走 aria-label / title。
    const text = button.replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]*>/g, '').trim();
    assert.equal(text, '', act + ' 按钮内不应再有文字：' + text);
    assert.doesNotMatch(button, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u, act + ' 不得用 emoji');
  }
  // 三个图标按钮等分第二行、图标居中，高度沿用 .btns button 的 30px；hidden 仍能把转接撤掉。
  assert.match(panelCss, /\.btns \.icon-btn \{[^}]*flex:\s*1\s+1\s+0;[^}]*display:\s*inline-flex;[^}]*align-items:\s*center;[^}]*justify-content:\s*center;/);
  assert.match(panelCss, /\.btns \.icon-btn\[hidden\] \{ display: none; \}/, '转接被 capabilities 关掉时不得占位');
  assert.match(panelCss, /\.btns \.icon-btn svg \{[^}]*width:\s*16px;[^}]*height:\s*16px;/);
  assert.match(panelCss, /\.btns button \{[^}]*height: 30px;/, '图标按钮沿用 30px 高度');
  assert.doesNotMatch(panelCss, /\.btns \.icon-btn \{[^}]*height:/, '图标按钮不改高度');
  // 新增规则只用令牌，不带裸色值。
  for (const rule of panelCss.match(/\.btns \.icon-btn[^{]*\{[^}]*\}/g) || []) {
    assert.doesNotMatch(rule, /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(/, '图标按钮规则出现裸色值：' + rule);
  }
  // 「打开工具」仍是整行文字主按钮。
  assert.match(btns, /<button data-act="launch" id="launch-btn">打开工具<\/button>/);
});

/* ------------------------------------------------------------------ *
 * T-130 全局自绘 tooltip（只追加，只读源码断言）
 *   运行时接管原生 title：调用点一个字不改，静态 HTML 与 JS 动态 `.title =` 都覆盖。
 *   真实悬停观感需人工验收（submit --needs-human）。
 * ------------------------------------------------------------------ */
const tipCssRaw = read('tooltip.css');
const tipCss = strip(tipCssRaw);
const tipJsRaw = read('tooltip.js');
// 源码契约一律对着「去掉注释后的代码」断言，避免把注释掉的实现当成实现。
const tipJs = tipJsRaw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/[^\n]*/g, '$1');
const settingsHtmlT130 = read('settings.html');
const transferHtmlT130 = read('transfer.html');
const petHtml = read('pet.html');
const petMenuHtml = read('petmenu.html');

test('T-130 只有 5 个正常文档窗口引入自绘 tooltip，且排在 tokens.css 之后、页面脚本之前', () => {
  for (const [name, html, ownScript] of [
    ['panel.html', panelHtml, 'panel.js'],
    ['settings.html', settingsHtmlT130, 'settings.js'],
    ['transfer.html', transferHtmlT130, 'transfer.js'],
    ['moduletree.html', moduleHtml, 'moduletree.js'],
    ['agentmap.html', agentHtml, 'agentmap.js'],
  ]) {
    const links = [...html.matchAll(/<link[^>]*rel="stylesheet"[^>]*href="([^"]+)"/g)].map((m) => m[1]);
    const scripts = [...html.matchAll(/<script[^>]*src="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(links.includes('tooltip.css'), name + ' 没有链接 tooltip.css');
    assert.ok(scripts.includes('tooltip.js'), name + ' 没有载入 tooltip.js');
    assert.ok(links.indexOf('tokens.css') >= 0, name + ' 没有链接 tokens.css');
    assert.ok(links.indexOf('tokens.css') < links.indexOf('tooltip.css'), name + '：tooltip.css 必须排在 tokens.css 之后');
    assert.ok(scripts.indexOf('tooltip.js') < scripts.indexOf(ownScript), name + '：tooltip.js 必须排在页面脚本之前');
  }
  // 桌宠气泡窗 / 桌宠菜单 / 值守条不引入：前两者按内容裁剪、值守条已有自绘悬停卡。
  for (const [name, html] of [['pet.html', petHtml], ['petmenu.html', petMenuHtml], ['charrail.html', charRailHtml]]) {
    assert.doesNotMatch(html, /tooltip\.(?:css|js)/, name + ' 不应引入自绘 tooltip');
  }
  // 面板三个图标按钮靠 title 自动接管，不手写 data-tip。
  assert.doesNotMatch(panelHtml, /data-tip/, '面板不应手写 data-tip（以 title 接管为准）');
});

test('T-130 运行时接管 title：命中即摘掉、交互收起不恢复、真正离开才恢复，且只留一个提示', () => {
  // 捕获阶段委托，命中最近的有 title 的祖先。
  assert.match(tipJs, /document\.addEventListener\('pointerover', onEnter, true\)/, 'pointerover 必须是捕获阶段');
  assert.match(tipJs, /document\.addEventListener\('focusin', onEnter, true\)/, '键盘聚焦也要接管');
  assert.match(tipJs, /document\.addEventListener\('pointerout', onLeave, true\)/);
  assert.match(tipJs, /document\.addEventListener\('focusout', onLeave, true\)/);
  assert.match(tipJs, /target\.closest\('\[title\]'\)/, '应向上找最近的有 title 的祖先');
  // 摘掉 title 抢在原生提示之前。
  assert.match(tipJs, /el\.removeAttribute\('title'\)/, '命中后必须立刻摘掉 title');
  // 交互收起（点击 / 滚动 / resize / Escape / 窗口失焦）只收提示，title 继续摘着，
  // 指针或焦点还在元素上时原生提示不得复现。
  const dismissSrc = (tipJs.match(/function dismiss\(\) \{[\s\S]*?\n  \}/) || [''])[0];
  assert.ok(dismissSrc, '缺少 dismiss（交互收起）');
  assert.match(dismissSrc, /hideTip\(\);/, '交互收起必须收起提示');
  assert.doesNotMatch(dismissSrc, /setAttribute\('title'|release\(/, '交互收起里不得写回 title');
  assert.match(tipJs, /document\.addEventListener\('click', dismiss, true\)/);
  assert.match(tipJs, /document\.addEventListener\('scroll', dismiss, \{ capture: true, passive: true \}\)/);
  assert.match(tipJs, /window\.addEventListener\('resize', dismiss\)/);
  assert.match(tipJs, /window\.addEventListener\('blur', dismiss\)/);
  assert.match(tipJs, /event\.key === 'Escape'\) dismiss\(\)/);
  // 真正离开（pointerout / focusout / 元素被移出文档）才恢复原 title；
  // 悬停期间脚本又写过 title 的元素不用旧值覆盖。
  const releaseSrc = (tipJs.match(/function release\(el\) \{[\s\S]*?\n  \}/) || [''])[0];
  assert.ok(releaseSrc, '缺少 release（离开并恢复）');
  assert.match(releaseSrc, /if \(!state\.el\.hasAttribute\('title'\)\) state\.el\.setAttribute\('title', state\.text\);/,
    '离开时必须恢复原 title，且不覆盖脚本新写的值');
  assert.match(releaseSrc, /state = null;/);
  assert.match(tipJs, /if \(next && state\.el\.contains\(next\)\) return;/, '元素内部移动不算离开');
  const onLeaveSrc = (tipJs.match(/function onLeave\(event\) \{[\s\S]*?\n  \}/) || [''])[0];
  assert.ok(onLeaveSrc, '缺少 onLeave');
  assert.match(onLeaveSrc, /release\(state\.el\);/, 'pointerout / focusout 必须走恢复路径');
  assert.doesNotMatch(onLeaveSrc, /dismiss\(\)/, '离开路径不得只收提示不还 title');
  assert.match(tipJs, /if \(!el\.isConnected\) \{ release\(el\); return; \}/, '元素被移出文档时要恢复 title');
  assert.match(tipJs, /function sweep\(\) \{\s*if \(state && !state\.el\.isConnected\) release\(state\.el\);/, '被移出文档的元素不得继续摘着 title');
  // 单例 + 换元素先还回上一个的 title（不叠影）+ 触屏跳过。
  assert.match(tipJs, /let tip = null;/, '提示节点应懒创建单例');
  assert.match(tipJs, /function arm\(el, text\) \{\s*release\(\);/, '换元素时必须先还回上一个的 title');
  assert.match(tipJs, /event\.pointerType === 'touch'\) return;/, '触屏不接管');
  assert.match(tipJs, /clearTimeout\(state\.timer\)/, '收起时必须清掉待触发的计时器');
  // 交互收起后 title 仍摘着：指针还在元素上移动时不得重新计时。
  assert.match(tipJs, /if \(!el\) return;/, 'title 已摘除的元素不得重新计时');
  // 无障碍：单例带 role=tooltip 且对读屏隐藏（title 已被摘掉，避免重复朗读）。
  assert.match(tipJs, /tip\.setAttribute\('role', 'tooltip'\)/);
  assert.match(tipJs, /tip\.setAttribute\('aria-hidden', 'true'\)/);
});

test('T-130 延迟 300ms，多行按行排版，位置夹在视口内且上方不足时翻到下方', () => {
  assert.match(tipJs, /const DELAY_MS = 300;/, '延迟常量必须是 300ms');
  assert.match(tipJs, /\}, DELAY_MS\);/, '显示必须由 DELAY_MS 计时器触发');
  assert.match(tipJs, /const GAP = 6;/, '与目标元素间距 6px');
  assert.match(tipJs, /const EDGE = 6;/, '视口边距 6px');
  // 多行：按 \n 拆行、丢空行；CSS 用 pre-line 保行。
  assert.match(tipJs, /\.split\('\\n'\)/, '多行 title 必须按 \\n 拆行');
  assert.match(tipJs, /\.filter\(\(line\) => line !== ''\)/, '空行必须忽略');
  assert.match(tipCss, /white-space:\s*pre-line;/, '多行必须按行渲染');
  // 位置：居中后水平夹进视口；上方放不下翻到下方；只读一次目标几何。
  assert.match(tipJs, /let left = target\.left \+ target\.width \/ 2 - width \/ 2;/);
  assert.match(tipJs, /left = Math\.max\(EDGE, Math\.min\(left, viewportWidth - width - EDGE\)\);/, '水平必须夹在视口内');
  assert.match(tipJs, /let top = target\.top - height - GAP;/, '默认放在目标上方');
  assert.match(tipJs, /if \(top < EDGE\) top = target\.bottom \+ GAP;/, '上方空间不足必须翻到下方');
  assert.match(tipJs, /top = Math\.max\(EDGE, Math\.min\(top, viewportHeight - height - EDGE\)\);/, '垂直也要夹在视口内');
  assert.equal((tipJs.match(/getBoundingClientRect\(\)/g) || []).length, 1, '目标几何只读一次，不做逐帧布局');
  assert.doesNotMatch(tipJs, /requestAnimationFrame|setInterval/, '不得引入逐帧或常驻定时器');
});

test('T-130 tooltip 样式只用令牌：深色小卡片、max-width、120ms 淡入、减动效分支、无无限动画', () => {
  assert.match(tipCss, /\.aipet-tip \{[^}]*position:\s*fixed;/);
  assert.match(tipCss, /\.aipet-tip \{[^}]*pointer-events:\s*none;/, '提示不得拦截命中');
  assert.match(tipCss, /\.aipet-tip \{[^}]*max-width:\s*260px;/, '长文本必须在 260px 处换行');
  assert.match(tipCss, /\.aipet-tip \{[^}]*background:\s*var\(--panel-ink\);/);
  assert.match(tipCss, /\.aipet-tip \{[^}]*color:\s*var\(--color-surface\);/);
  assert.match(tipCss, /\.aipet-tip \{[^}]*border-radius:\s*var\(--radius-sm\);/);
  assert.match(tipCss, /\.aipet-tip \{[^}]*box-shadow:\s*var\(--panel-shadow\);/);
  assert.match(tipCss, /\.aipet-tip \{[^}]*font-size:\s*var\(--font-size-xs\);/);
  assert.match(tipCss, /\.aipet-tip \{[^}]*line-height:\s*1\.45;/);
  assert.match(tipCss, /\.aipet-tip \{[^}]*padding:\s*6px 9px;/);
  assert.match(tipCss, /\.aipet-tip \{[^}]*overflow-wrap:\s*anywhere;/, '长串不得撑破 max-width');
  // 出现动画：只动 opacity / transform，时长走 --dur-fast（.12s）。
  assert.match(tipCss, /\.aipet-tip \{[^}]*opacity:\s*0;[^}]*transform:\s*translateY\(2px\);/);
  assert.match(tipCss, /\.aipet-tip \{[^}]*transition:\s*opacity var\(--dur-fast\) ease, transform var\(--dur-fast\) ease;/);
  assert.match(tipCss, /\.aipet-tip\[data-show="1"\] \{[^}]*opacity:\s*1;[^}]*transform:\s*none;/);
  // 减动效分支：不位移、不淡入。
  assert.match(tipCss, new RegExp('@media \\(prefers-reduced-motion: reduce\\) \\{[\\s\\S]*?\\.aipet-tip[^{]*\\{[^}]*transition:\\s*none;[^}]*transform:\\s*none;'));
  // 动效卫生：无无限动画、无 backdrop-filter、无 will-change。
  assert.equal((tipCss.match(/\binfinite\b/g) || []).length, 0, 'tooltip.css 不得出现 infinite 动画');
  assert.equal((tipCssRaw.match(/\binfinite\b/g) || []).length, 0, 'tooltip.css 注释里也不得出现 infinite');
  assert.equal((tipJs.match(/\binfinite\b/g) || []).length, 0, 'tooltip.js 不得出现 infinite 动画');
  assert.equal((tipJsRaw.match(/\binfinite\b/g) || []).length, 0, 'tooltip.js 注释里也不得出现 infinite');
  assert.equal((tipCss.match(/\bbackdrop-filter\b/g) || []).length, 0);
  assert.equal((tipCss.match(/\bwill-change\b/g) || []).length, 0);
  // 零裸色值。
  for (const [name, text] of [['tooltip.css', tipCss], ['tooltip.css（含注释）', tipCssRaw], ['tooltip.js', tipJs], ['tooltip.js（含注释）', tipJsRaw]]) {
    assert.doesNotMatch(text, /#[0-9a-fA-F]{3,8}\b/, name + ' 出现裸十六进制色值');
    assert.doesNotMatch(text, /\b(?:rgba?|hsla?)\(/, name + ' 出现裸 rgb/hsl 色值');
  }
  // 引用的每个 var(--x) 都在 tokens.css 里有定义（缺变量会静默失效）。
  const defined = new Set([...tokens.matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)].map((m) => m[1]));
  const used = [...new Set([...tipCss.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)/g)].map((m) => m[1]))];
  assert.ok(used.length > 0, 'tooltip.css 必须引用令牌');
  assert.deepEqual(used.filter((name) => !defined.has(name)).sort(), [], 'tooltip.css 引用了 tokens.css 里没有的变量');
  // 字号不得低于 --font-size-2xs 下限。
  const floor = Number((tokens.match(/--font-size-2xs:\s*(\d+)px/) || [])[1]);
  for (const match of tipCss.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)) {
    assert.ok(Number(match[1]) >= floor, 'tooltip.css 写死了低于 --font-size-2xs 的字号');
  }
});
