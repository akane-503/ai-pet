'use strict';
/*
 * 协作看板离屏截图（证据用，不进 npm test）
 *
 * 用裸 BrowserWindow 加载真实的 moduletree.html + module-tree-view.js，
 * 只 mock window.pet 的数据回包，不启动主进程、不读写真实 AppData 配置。
 *
 * 用法（在主仓已安装 electron 的环境里）：
 *   node_modules/electron/dist/electron.exe scripts/teamboard-shot.js
 * 输出：
 *   out/teamboard/board-active.png   正在干活 / 改派接力 / 额度与花费
 *   out/teamboard/board-idle.png     空闲与卡住的心跳
 *   out/teamboard/board-empty.png    没有数据时的空状态
 */
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'out', 'teamboard');
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-teamboard-shot-'));
const PRELOAD = path.join(PROFILE, 'mock-preload.js');

const NOW = new Date().toISOString();
const GOAL = '优化 AI 桌宠消息气泡文字排版与操作小气泡的整体观感';

const TREE = (completed, total) => ({
  kind: 'goal', id: 'project', title: GOAL, label: '项目目标', statusLabel: '进行中',
  completed, total,
  children: [
    { kind: 'module', id: 'm1', title: '跨工具转接与交回可靠性', status: 'done', label: '完成', deliverable: 'src/main/handoff.js', gap: '' },
    { kind: 'module', id: 'm2', title: '项目进度面板与模块树', status: 'done', label: '完成', deliverable: 'src/renderer/panel.js', gap: '' },
    { kind: 'module', id: 'm3', title: '额度状态一致性', status: 'done', label: '完成', deliverable: 'src/main/quota-route.js', gap: '' },
    { kind: 'module', id: 'm4', title: '桌宠窗口与气泡交互', status: 'doing', label: '进行中', deliverable: 'src/renderer/pet-bubble.js', gap: '' },
    { kind: 'module', id: 'm5', title: 'Windows 构建与发布验证', status: 'review', label: '待验收', deliverable: 'scripts/pack.js', gap: '' },
    { kind: 'module', id: 'm6', title: '协作进度看板（给用户看的可视化）', status: 'doing', label: '进行中', deliverable: 'src/renderer/moduletree.html', gap: '' },
  ],
});

const WORKER = (over) => ({
  title: '未命名工单', stage: 'in-progress', stageLabel: '进行中', stageClass: 'doing',
  host: 'zcode', hostLabel: 'Zcode（智谱 GLM）', character: 'zcode',
  history: [{ host: 'zcode', character: 'zcode', label: 'Zcode（智谱 GLM）' }],
  rerouted: false, progress: '刚刚开始，还没有新的进展回写。', gap: '',
  heartbeat: { tone: 'active', text: '活跃 · 刚刚有进展' },
  run: {
    log: 'D:/ai-pet/.team/runs/w-teamboard.zcode.log', cwd: 'D:/ai-pet.wt/w-teamboard',
    running: true, idleSec: 12, stale: false, changedFiles: 5, lastLine: '改到看板卡片', tokensUsed: 120000,
  },
  ...over,
});

const HOST = (over) => ({
  host: 'zcode', label: 'Zcode（智谱 GLM）', character: 'zcode', state: 'ok', stateLabel: '额度充足',
  headroom: 0.82, percent: 82, note: '免费体验套餐约 3.0 亿 token', free: true, model: 'glm-5', costCny: 0,
  ...over,
});

const FIXTURES = {
  active: {
    name: 'ai-pet', goal: GOAL, modules: [], moduleTree: TREE(3, 6),
    teamboard: {
      goal: GOAL,
      progress: { done: 3, total: 6, remaining: 3, activeWorkers: 2, estimatedMinutes: 25, percent: 50 },
      workers: [
        WORKER({
          title: '协作进度看板（给用户看的可视化）',
          hostHistory: ['codex', 'zcode'], rerouted: true,
          history: [
            { host: 'codex', character: 'codex', label: 'Codex' },
            { host: 'zcode', character: 'zcode', label: 'Zcode（智谱 GLM）' },
          ],
          progress: '正在把模块树改成一眼能看懂的协作看板',
        }),
        WORKER({
          title: '桌宠消息气泡文字排版优化', host: 'claude', hostLabel: 'Claude Code', character: 'claude',
          history: [{ host: 'claude', character: 'claude', label: 'Claude Code' }],
          progress: '短提示已经自然居中，正在校对长通知换行',
          heartbeat: { tone: 'idle', text: '空闲 4 分钟' },
          run: { ...WORKER({}).run, running: true, idleSec: 240, stale: false, changedFiles: 3, tokensUsed: 80000 },
        }),
        WORKER({
          title: '桌宠窗口与气泡交互', host: 'cursor', hostLabel: 'Cursor', character: 'grok',
          history: [{ host: 'cursor', character: 'grok', label: 'Cursor' }],
          progress: '正在核对 150% 缩放下的按钮命中',
          heartbeat: { tone: 'stuck', text: '可能卡住 · 18 分钟没动静' },
          run: { ...WORKER({}).run, running: true, idleSec: 1080, stale: true, changedFiles: 2, tokensUsed: 45000 },
        }),
        WORKER({
          title: 'Windows 构建与发布验证', stage: 'for-review', stageLabel: '待验收', stageClass: 'review',
          host: 'codex', hostLabel: 'Codex', character: 'codex',
          history: [{ host: 'codex', character: 'codex', label: 'Codex' }],
          progress: '构建产物已经自检通过，等待人工验收',
          heartbeat: { tone: 'review', text: '等待验收' },
          run: { ...WORKER({}).run, running: false, idleSec: 7200, stale: false, changedFiles: 0, tokensUsed: 60000 },
        }),
      ],
      hosts: [
        HOST({}),
        HOST({ host: 'claude', label: 'Claude Code（中转站）', character: 'claude', state: 'low', stateLabel: '额度偏低', headroom: 0.28, percent: 28, note: '余额 42.32 USD', free: false, model: 'claude-opus', costCny: 1.24 }),
        HOST({ host: 'codex', label: 'Codex', character: 'codex', state: 'exhausted', stateLabel: '额度用尽', headroom: 0, percent: 0, note: '5小时已用 99%，重置前恢复', free: false, model: 'gpt-5-codex', costCny: 3.6 }),
        HOST({ host: 'cursor', label: 'Cursor', character: 'grok', state: 'ok', headroom: 0.89, percent: 89, note: '共享周额度已用 11%', free: false, model: 'cursor-auto', costCny: 0 }),
      ],
      generatedAt: NOW,
    },
  },
  idle: {
    name: 'ai-pet', goal: GOAL, modules: [], moduleTree: TREE(4, 6),
    teamboard: {
      goal: GOAL,
      progress: { done: 4, total: 6, remaining: 2, activeWorkers: 1, estimatedMinutes: 30, percent: 67 },
      workers: [
        WORKER({
          title: '协作进度看板（给用户看的可视化）',
          progress: '看板结构已经完成，等下一轮文案调整',
          heartbeat: { tone: 'idle', text: '空闲 12 分钟' },
          run: { ...WORKER({}).run, running: true, idleSec: 720, stale: false, changedFiles: 4, tokensUsed: 150000 },
        }),
        WORKER({
          title: 'Windows 构建与发布验证', stage: 'for-review', stageLabel: '待验收', stageClass: 'review',
          host: 'codex', hostLabel: 'Codex', character: 'codex',
          history: [{ host: 'codex', character: 'codex', label: 'Codex' }],
          progress: '安装包已生成，等待人工验收',
          heartbeat: { tone: 'review', text: '等待验收' },
          run: { ...WORKER({}).run, running: false, idleSec: 7200, stale: false, changedFiles: 0, tokensUsed: 60000 },
        }),
      ],
      hosts: [
        HOST({ host: 'claude', label: 'Claude Code（中转站）', character: 'claude', state: 'low', stateLabel: '额度偏低', headroom: 0.22, percent: 22, note: '余额 33.10 USD', free: false, model: 'claude-opus', costCny: 1.24 }),
        HOST({ host: 'codex', label: 'Codex', character: 'codex', state: 'exhausted', stateLabel: '额度用尽', headroom: 0, percent: 0, note: '5小时已用 99%，重置前恢复', free: false, model: 'gpt-5-codex', costCny: 3.6 }),
      ],
      generatedAt: NOW,
    },
  },
  empty: {
    name: 'ai-pet', goal: GOAL, modules: [], moduleTree: { ...TREE(0, 0), children: [] },
    teamboard: {
      goal: GOAL,
      progress: { done: 0, total: 0, remaining: 0, activeWorkers: 0, estimatedMinutes: null, percent: 0 },
      workers: [],
      hosts: [],
      generatedAt: NOW,
    },
  },
};

const PRELOAD_SOURCE = `'use strict';
const fixtures = ${JSON.stringify(FIXTURES)};
let current = 'active';
window.__setFixture = (name) => { current = name; };
window.pet = {
  assetsDir: ${JSON.stringify(path.join(ROOT, 'assets').replace(/\\/g, '/'))},
  send: () => {},
  invoke: async (ch) => {
    if (ch === 'project:workspace') return { project: 'D:/fixture/ai-pet' };
    if (ch === 'module-tree:read') return fixtures[current];
    if (ch === 'module-tree:open') return true;
    if (ch === 'pick-directory') return null;
    return null;
  },
  on: () => () => {},
};
`;
fs.writeFileSync(PRELOAD, PRELOAD_SOURCE);

app.setPath('userData', path.join(PROFILE, 'user'));
app.setPath('sessionData', path.join(PROFILE, 'session'));
app.disableHardwareAcceleration();

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const win = new BrowserWindow({
    width: 760, height: 640, show: false, frame: false, skipTaskbar: true,
    webPreferences: {
      preload: PRELOAD, contextIsolation: false, nodeIntegration: false, sandbox: false,
      backgroundThrottling: false, spellcheck: false,
    },
  });
  win.setMenu(null);
  await win.loadFile(path.join(ROOT, 'src', 'renderer', 'moduletree.html'));
  await wait(300);
  win.setOpacity(0);
  win.showInactive();
  const dbg = win.webContents.debugger;
  if (!dbg.isAttached()) dbg.attach('1.3');
  await dbg.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  for (const name of Object.keys(FIXTURES)) {
    await win.webContents.executeJavaScript(`window.__setFixture(${JSON.stringify(name)}); document.querySelector('#read').click(); true`);
    await wait(450);
    await win.webContents.executeJavaScript('document.fonts.ready.then(() => true)');
    win.webContents.invalidate();
    await wait(120);
    const image = await win.webContents.capturePage();
    fs.writeFileSync(path.join(OUT, 'board-' + name + '.png'), image.toPNG());
  }
  dbg.detach();
  win.destroy();
  app.quit();
}

app.whenReady().then(main).catch((error) => {
  console.error(error);
  app.exit(1);
});
