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

const pages = [
  ['panel', panelCss],
  ['moduletree', moduleCss],
  ['agentmap', agentCss],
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
    ['401 未授权', 'auth', '凭证失效'],
    ['HTTP 429 rate limit', 'rate', '限流'],
    ['无额度字段', 'missing', '数据不可用'],
    ['fetch failed: ERR_NETWORK timeout', 'network', '网络失败'],
    ['unexpected', 'unknown', '获取失败'],
  ];
  for (const [error, kind, label] of cases) {
    assert.deepEqual(usage.errorKind(error), { kind, label });
  }
  assert.match(panelJs, /stateClass = s\.unconfigured \? 'q-missing' : 'q-' \+ ek\.kind/);
  for (const state of ['q-ok', 'q-stale', 'q-hot', 'q-missing', 'q-auth', 'q-rate', 'q-network', 'q-unknown', 'q-loading']) {
    assert.match(panelCss, new RegExp('\\.info \\.row\\.' + state), state + ' presentation class missing');
  }
});

test('panel window, tree window and graph node sizes are unchanged', () => {
  assert.match(mainSource, /const W = 296, H = 400;/);
  assert.match(mainSource, /width: 760, height: 640, minWidth: 480, minHeight: 360/);
  assert.match(mainSource, /width: 1180, height: 800, minWidth: 780, minHeight: 560/);
  assert.match(panelJs, /h: Math\.ceil\(document\.querySelector\('\.panel'\)\.scrollHeight\) \+ 16,[\s\S]*?w: projectWide \? 560 : 296,/);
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
      assert.ok(!Number.isFinite(value) || value <= 1, name + ' scales outward: ' + match[0]);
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
