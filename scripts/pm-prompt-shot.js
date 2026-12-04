'use strict';
/*
 * 需要用户处理的 PM / 交接气泡离屏截图（证据用，不进 npm test）。
 *
 * 用真实产物：优先读 %USERPROFILE%\.handoff\cache 里 PM 写出的
 * HANDOFF-SPONSOR-sponsor-gate / deliverable-ready / return 文件，再用
 * handoff-external 的同一套 viewFromLatest 生成气泡，加载真实的 pet.html 离屏截图。
 * 老消息 / 未知类型 / 长中文用临时 fixture 覆盖，不改真实缓存。
 *
 * 用法（离屏）：
 *   QT_QPA_PLATFORM=offscreen node_modules/electron/dist/electron.exe scripts/pm-prompt-shot.js
 * 输出：out/pm-prompts/<scene>.png
 */
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { viewFromLatest, metaFromHandoff, sponsorKind, decideAnnounce } = require('../src/main/handoff-external');
const geometry = require('../src/shared/geometry');

const ROOT = path.resolve(__dirname, '..');
const OUT = process.env.AIPET_PM_PROMPT_SHOT_DIR || path.join(ROOT, 'out', 'pm-prompts');
const CACHE = path.join(os.homedir(), '.handoff', 'cache');
const ASSETS = path.join(ROOT, 'assets').replace(/\\/g, '/');
// 任务工作树里的 .team 可能不是控制面；项目模块目录优先读主检出。
const SIBLING_REPO = path.resolve(path.dirname(ROOT), '..', 'ai-pet');
const REPO = fs.existsSync(path.join(SIBLING_REPO, '.team', 'modules.json')) ? SIBLING_REPO : ROOT;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-pm-prompt-shot-'));
const PRELOAD = path.join(TMP, 'mock-preload.js');
const SCALE = 1.5;

const SCENES = [];

function cacheFiles(prefix) {
  try {
    return fs.readdirSync(CACHE)
      .filter((name) => name.startsWith(prefix) && name.endsWith('.md'))
      .map((name) => path.join(CACHE, name))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  } catch {
    return [];
  }
}

function firstWith(prefix, test) {
  return cacheFiles(prefix).find((file) => {
    try { return test(fs.readFileSync(file, 'utf8')); } catch { return false; }
  }) || '';
}

function pushScene(name, file, extra = {}) {
  if (!file || !fs.existsSync(file)) return false;
  SCENES.push({ name, file, ...extra });
  return true;
}

function writeFixture(name, meta, lines, title = 'sponsor') {
  const file = path.join(TMP, name);
  fs.writeFileSync(file, [
    `# HANDOFF — ${title}`,
    `<!-- ai-pet-handoff:${JSON.stringify({ host: 'sponsor', ...meta })} -->`,
    '',
    ...lines,
    '',
  ].join('\n'), 'utf8');
  return file;
}

function isAiPetRepo(file) {
  try {
    const meta = /<!--\s*ai-pet-handoff:(.+?)\s*-->/.exec(fs.readFileSync(file, 'utf8'));
    if (!meta) return false;
    const repo = String(JSON.parse(meta[1]).repo || '');
    return /[\\/]ai-pet$/i.test(repo.replace(/[\\/]+$/, ''));
  } catch {
    return false;
  }
}

const plan = firstWith('HANDOFF-SPONSOR-sponsor-gate-', (body) => /plan-confirm|"gate":"plan"/i.test(body));
const decision = firstWith('HANDOFF-SPONSOR-sponsor-gate-', (body) => /decision-escalation|"gate":"ask/i.test(body));
const accept = cacheFiles('HANDOFF-SPONSOR-deliverable-ready-').find(isAiPetRepo) || '';
const returned = cacheFiles('HANDOFF-RETURN-')[0] || cacheFiles('HANDOFF-SPONSOR-returned-')[0] || '';

pushScene('plan', plan || writeFixture('plan.md', { kind: 'sponsor-gate', repo: REPO }, ['- plan-confirm: 确认一次计划']));
pushScene('decision', decision || writeFixture('decision.md', { kind: 'sponsor-gate', repo: REPO }, ['- decision-escalation: 合入 main 前要不要再跑一次全量回归']));
pushScene('accept', accept || writeFixture('accept.md', { kind: 'deliverable-ready', repo: REPO }, ['- m-release-aipet-github done 验证干净基础、各扩展、组合和升级']));
const managerTarget = { host: 'codex', sessionId: 'ac72b6c6-2315-4e59-88e7-72b11cce2d0a' };
pushScene('manager', writeFixture('manager.md', {
  kind: 'deliverable-ready', repo: REPO, ticketId: 'T-063', managerTarget,
}, ['- m-manager-review for-review 核对项目交付物']));
pushScene('returned', returned || writeFixture('returned.md', { kind: 'returned', engageId: 'E-047', module: transferName(), returned: true }, []));
pushScene('legacy', writeFixture('legacy.md', { host: 'codex' }, ['旧格式交接，没有 ai-pet-handoff 标记。'], '旧格式交接：窗口吸附补丁'), { legacy: true });
const unknownFile = writeFixture('unknown.md', { kind: 'ship-it', repo: REPO }, ['- 未知类型事项'], '未知类型事项');
pushScene('long', writeFixture('long.md', { kind: 'deliverable-ready', repo: REPO }, [
  '- 这是一段很长的中文交付说明，用来验证气泡不会把半句话截断成看不懂的碎片，也不会把内部状态名和重复文字塞进同一行。补充第二句确保确实超过一行。',
], '长中文交付物'));

function transferName() {
  return '外包切片';
}

fs.writeFileSync(PRELOAD, `'use strict';
const listeners = new Map();
const sent = [];
window.pet = {
  assetsDir: ${JSON.stringify(ASSETS)},
  send: (ch, payload) => { sent.push({ ch, payload }); },
  invoke: async (ch, payload) => {
    sent.push({ ch, payload });
    return ch === 'pm:open-acceptance' ? { ok: true } : null;
  },
  on: (ch, fn) => { if (!listeners.has(ch)) listeners.set(ch, []); listeners.get(ch).push(fn); return () => {}; },
};
window.__emit = (ch, payload) => { for (const fn of listeners.get(ch) || []) fn(payload); };
window.__sent = sent;
`);

app.setPath('userData', path.join(TMP, 'user'));
app.setPath('sessionData', path.join(TMP, 'session'));
app.disableHardwareAcceleration();

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const run = (win, script) => win.webContents.executeJavaScript(script, true);

function payload() {
  return {
    snapshots: {}, ledgers: {},
    config: {
      appearance: {
        bubbleOn: true, bubbleSeconds: 60, quipsOn: false, scale: SCALE,
        peakMode: 'off', deepseekSkin: 'classic', headpatStyle: 'rub', idleQuipMin: 0,
        sound: 'off', volume: 0, handoffActionStyle: 'classic', alwaysOnTop: false, opacity: 1,
      },
      providers: [],
    },
    activity: {}, character: 'deepseek', quotaOnly: false,
    characters: [{ id: 'deepseek', name: 'DeepSeek', keys: ['deepseek'], colors: ['#203170', '#536ba9', '#9fb0d9'] }],
    characterImages: { 'deepseek-classic': ASSETS + '/characters/deepseek-classic.png' },
    colors: ['#203170', '#536ba9', '#9fb0d9'],
    notifications: [], giftClaims: [], snapAvailable: true, refreshing: false, quips: {},
  };
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const { width, height } = geometry.windowSize(SCALE);
  const win = new BrowserWindow({
    width, height, show: false, frame: false, transparent: true, backgroundColor: '#00000000',
    skipTaskbar: true, name: 'pm-prompt-shot',
    webPreferences: {
      preload: PRELOAD, contextIsolation: false, nodeIntegration: false, sandbox: false,
      backgroundThrottling: false, spellcheck: false,
    },
  });
  win.setContentSize(width, height);
  await win.loadFile(path.join(ROOT, 'src', 'renderer', 'pet.html'));
  // 透明窗口离屏也要 showInactive 才会持续绘制；opacity 0 保证不在桌面闪一下。
  win.setOpacity(0);
  win.showInactive();
  await run(win, 'document.fonts.ready.then(() => true)');
  await run(win, `document.body.style.background = '#dbe3f0'; true`);
  await run(win, `window.__emit('data', ${JSON.stringify(payload())}); true`);
  await wait(300);

  const seen = [];
  for (const scene of SCENES) {
    const view = viewFromLatest({ file: scene.file, at: Date.now() }, (file) => {
      const title = /^#\s*HANDOFF\s*[—–-]+\s*(.+)$/m.exec(fs.readFileSync(file, 'utf8'));
      return title ? title[1].trim() : '';
    });
    view.canOpenPanel = !!view.canOpenPanel;
    const meta = metaFromHandoff(scene.file);
    const kind = sponsorKind(meta, scene.file);
    if (scene.legacy) assert.equal(kind, '', 'legacy file has no sponsor kind');
    if (scene.unknown) {
      assert.equal(kind, '', 'unknown kind stays quiet');
      assert.equal(decideAnnounce({ file: scene.file, at: 1 }, {}).channel, 'skip');
    }
    if (scene.name === 'accept' || scene.name === 'long') assert.equal(view.canOpenPanel, true, scene.name + ' keeps a real panel entry');
    if (kind) {
      assert.doesNotMatch(`${view.heading} ${view.detail}`, /sponsor-gate|deliverable-ready|ask-sponsor|decision-escalation|plan-confirm|\bdone\b/, scene.name);
      assert.match(view.detail, /回 PM 会话|项目进度|PM 会话|管理员会话|具体事项/, scene.name + ' tells the user where to act');
    }
    await run(win, `window.__emit('handoff', ${JSON.stringify(view)}); true`);
    await wait(500);
    const info = await run(win, `(() => {
      const bubble = document.getElementById('bubble');
      const detail = document.getElementById('handoff-detail');
      const open = document.getElementById('handoff-open');
      const actions = document.querySelector('.handoff-actions');
      return {
        open: bubble.classList.contains('open'),
        heading: document.getElementById('handoff-heading').textContent,
        detail: detail.textContent,
        detailOverflow: detail.scrollHeight > detail.clientHeight + 2,
        copyHidden: document.getElementById('handoff-copy').hidden,
        openButton: !!(open && !open.hidden),
        openLabel: open ? open.textContent : '',
        actionsVisible: !!(actions && getComputedStyle(actions).display !== 'none'),
        messageBottom: document.getElementById('handoff-message').getBoundingClientRect().bottom,
        bubbleBottom: bubble.getBoundingClientRect().bottom,
        rect: (() => { const r = bubble.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })(),
      };
    })()`);
    assert.equal(info.open, true, scene.name + ' bubble opens');
    assert.equal(info.detailOverflow, false, scene.name + ' detail is fully visible (no hidden scroll)');
    assert.ok(info.messageBottom <= info.bubbleBottom - 10, scene.name + ' message stays inside the bubble');
    if (kind) assert.equal(info.copyHidden, true, scene.name + ' does not offer a copy instruction');
    if (scene.name === 'accept' || scene.name === 'long') assert.equal(info.openButton, true, scene.name + ' shows 去验收');
    if (info.openButton) assert.equal(info.openLabel, '去验收');
    win.webContents.invalidate();
    await run(win, 'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))).then(() => true)');
    await wait(120);
    const image = await win.webContents.capturePage();
    fs.writeFileSync(path.join(OUT, `${scene.name}.png`), image.toPNG());
    fs.writeFileSync(path.join(OUT, `${scene.name}.txt`), [
      `file: ${scene.file}`,
      `target: ${view.target}`,
      `heading: ${view.heading}`,
      `detail: ${view.detail}`,
      `button: ${info.openButton ? info.openLabel : '(none)'}`,
      '',
    ].join('\n'), 'utf8');
    seen.push({ scene: scene.name, heading: info.heading, detail: info.detail, button: info.openButton });
  }

  // 真实入口：按钮把同一个项目根送进主进程的 panel:project。
  const acceptScene = SCENES.find((scene) => scene.name === 'accept' || scene.name === 'long');
  if (acceptScene) {
    const view = viewFromLatest({ file: acceptScene.file, at: Date.now() }, () => '');
    view.canOpenPanel = true;
    const root = view.repoRoot;
    await run(win, `window.__emit('handoff', ${JSON.stringify(view)}); true`);
    await wait(300);
    const sent = await run(win, `(() => { document.getElementById('handoff-open').click(); return window.__sent.slice(-3); })()`);
    assert.ok(sent.some((item) => item.ch === 'panel:project' && item.payload && item.payload.root === root),
      'open button sends panel:project with the real repo root');
    assert.equal(await run(win, `!!document.querySelector('.bubble.open')`), false, 'open button closes the bubble');
  }

  const managed = SCENES.find((scene) => scene.name === 'manager');
  const managedView = viewFromLatest({ file: managed.file, at: Date.now() }, () => '');
  assert.deepEqual(managedView.acceptance, { root: REPO, managerTarget, ticketId: 'T-063' });
  delete managedView.acceptance;
  managedView.acceptanceId = 'notice-fixture-manager';
  await run(win, `window.__emit('handoff', ${JSON.stringify(managedView)}); true`);
  const managerButton = await run(win, `(() => {
    const rect = document.getElementById('handoff-open').getBoundingClientRect();
    return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
  })()`);
  win.webContents.sendInputEvent({ type: 'mouseMove', ...managerButton });
  win.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...managerButton });
  win.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...managerButton });
  await wait(300);
  const routed = await run(win, `window.__sent.filter(({ ch }) => ch === 'pm:open-acceptance')`);
  assert.deepEqual(routed, [{ ch: 'pm:open-acceptance', payload: managedView.acceptanceId }]);
  assert.equal(await run(win, `!!document.querySelector('.bubble.open')`), false, 'successful navigation closes the bubble');

  fs.writeFileSync(path.join(OUT, 'unknown.txt'), [
    `file: ${unknownFile}`,
    `kind: ${metaFromHandoff(unknownFile).kind}`,
    `phase: ${sponsorKind(metaFromHandoff(unknownFile), unknownFile) || '(empty)'}`,
    `announce: ${decideAnnounce({ file: unknownFile, at: 1 }, {}).channel}`,
    '结论：未知类型保持安静，不生成气泡，也不把内部 kind 写进用户文字。',
    '',
  ].join('\n'), 'utf8');
  assert.equal(sponsorKind(metaFromHandoff(unknownFile), unknownFile), '');
  assert.equal(decideAnnounce({ file: unknownFile, at: 1 }, {}).channel, 'skip');

  console.log(JSON.stringify({ out: OUT, scenes: seen }, null, 2));
  win.destroy();
  app.quit();
}

app.whenReady().then(main).catch((error) => {
  console.error(error);
  app.exit(1);
});
