'use strict';
// T-105 / T-110 桌宠右键自绘菜单证据（开发模式，直接 electron 运行，不进 npm test、不打包）。
//
// 用法：node_modules/electron/dist/electron.exe scripts/petmenu-shot.js
// 产出（四张都把桌宠与菜单拍进同一张图）：
//   out/petmenu-1-normal.png    默认角色：桌宠在屏内，菜单贴在桌宠右缘
//   out/petmenu-2-flip.png      默认角色：桌宠贴屏幕右缘，菜单翻到左侧
//   out/petmenu-3-submenu.png   默认角色：展开「项目与架构」子菜单（菜单窗口按重报尺寸放大）
//   out/petmenu-4-minimax.png   MiniMax 角色：同 petmenu-1 位置，验证菜单面板颜色跟随角色变
// 截图区域 = 桌宠窗口 bounds ∪ 菜单窗口实际 bounds，四边各加 40px（都取 getBounds()，不写死宽高）；
// 菜单尺寸用真实 petmenu.js 回报的 resize 值，定位用真实 petMenuPlace；离线合成，不读真实配置、不打印任何 Key。

const { app, BrowserWindow, screen } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'out');
const ASSETS = path.join(ROOT, 'assets');
const geometry = require('../src/main/geometry');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PET = { w: 143, h: 153 };
const PAD = 40; // 桌宠 ∪ 菜单之外各留 40px，保证菜单圆角/底部不被切
const BG = '#e7edf7';
// T-110：两组角色调色板（与 main.js CHARACTERS 一致），证明菜单颜色跟着角色走。
const PORTRAITS = {
  deepseek: path.join(ASSETS, 'characters', 'deepseek-classic.png').replace(/\\/g, '/'),
  minimax: path.join(ASSETS, 'characters', 'minimax.png').replace(/\\/g, '/'),
};
const PALETTES = {
  deepseek: ['#203170', '#536ba9', '#7b8cb3'],
  minimax: ['#733650', '#9c5775', '#ba849c'],
};

const MODEL = {
  groups: [
    { items: [
      { id: 'headpat', label: '摸摸头', icon: '✋', enabled: true },
      { id: 'pet-say', label: '说句话', icon: '💬', enabled: true },
      { id: 'launch-current', label: '打开 DeepSeek', icon: '🚀', enabled: true },
      { id: 'handoff', label: '转接到其他工具…', icon: '🔁', enabled: true },
      { id: 'notifications', label: '消息记录（2 条未读）', icon: '📨', enabled: true },
    ] },
    { items: [
      { id: 'project-menu', label: '项目与架构', icon: '📊', enabled: true, children: [
        { id: 'project-progress', label: '项目进度…', icon: '', enabled: true },
        { id: 'project-modules', label: '模块进度…', icon: '', enabled: true },
        { id: 'agent-map', label: 'Agent 架构图…', icon: '', enabled: true },
      ] },
    ] },
    { items: [
      { id: 'settings', label: '设置…', icon: '⚙️', enabled: true },
      { id: 'pet-hide', label: '隐藏桌宠', icon: '🙈', enabled: true },
    ] },
  ],
};
// 每个角色一套菜单模型：colors 供 petmenu.js 写到 --line/--text/--hint。
const modelFor = (character) => ({ ...MODEL, colors: PALETTES[character] });

let seq = 0;
const tmpFile = (tag, ext) => path.join(os.tmpdir(), 'aipet-t105-' + tag + '-' + Date.now() + '-' + (seq++) + '.' + (ext || 'html'));
const toUrl = (p) => 'file:///' + p.replace(/\\/g, '/');
const bbox = (a, b) => ({
  x: Math.min(a.x, b.x), y: Math.min(a.y, b.y),
  width: Math.max(a.x + a.width, b.x + b.width) - Math.min(a.x, b.x),
  height: Math.max(a.y + a.height, b.y + b.height) - Math.min(a.y, b.y),
});

function petBoundsFor(kind, workArea) {
  const x = kind === 'flip'
    ? workArea.x + workArea.width - PET.w - 120 // 贴屏幕右沿，逼菜单翻边
    : workArea.x + 120;
  const y = workArea.y + workArea.height - PET.h - 160;
  return { x, y, width: PET.w, height: PET.h };
}

async function createPetWindow(bounds, character) {
  const win = new BrowserWindow({
    x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height,
    show: false, frame: false, transparent: false, backgroundColor: BG, hasShadow: false,
    resizable: false, skipTaskbar: true, title: 'ToolPerch · 证据桌宠',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false },
  });
  win.setMenu(null);
  const tmp = tmpFile('pet');
  fs.writeFileSync(tmp, `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;width:100%;height:100%;background:${BG};overflow:hidden}
img{display:block;width:100%;height:100%;object-fit:contain}
</style></head><body><img src="${toUrl(PORTRAITS[character])}"></body></html>`);
  await win.loadFile(tmp);
  return { win, tmp };
}

async function createMenuWindow(kind, character) {
  const win = new BrowserWindow({
    width: 320, height: 420, x: 0, y: 0,
    show: false, frame: false, transparent: false, backgroundColor: BG, hasShadow: false,
    resizable: false, skipTaskbar: true, title: 'ToolPerch · 证据菜单',
    webPreferences: { contextIsolation: false, nodeIntegration: false, sandbox: false, backgroundThrottling: false },
  });
  win.setMenu(null);
  const tokensCss = path.join(ROOT, 'src', 'renderer', 'tokens.css');
  const menuCss = path.join(ROOT, 'src', 'renderer', 'petmenu.css');
  const petmenuJs = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'petmenu.js'), 'utf8');
  const tmp = tmpFile('menu');
  fs.writeFileSync(tmp, `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="${toUrl(tokensCss)}">
<link rel="stylesheet" href="${toUrl(menuCss)}">
<style>html,body{margin:0;background:${BG};overflow:hidden}#menu{position:absolute;left:0;top:0}</style>
</head><body>
<div id="menu" role="menu" aria-label="桌宠快捷菜单"></div>
<script>window.petMenu={onModel:(fn)=>{window.__renderModel=fn;},run:()=>{},close:()=>{},resize:(size)=>{window.__menuSize=size;}};</script>
<script>${petmenuJs}</script></body></html>`);
  await win.loadFile(tmp);
  await win.webContents.executeJavaScript(`window.__renderModel(${JSON.stringify(modelFor(character))}); true`, true);
  await sleep(150);
  if (kind === 'submenu') {
    await win.webContents.executeJavaScript(`document.querySelector('button[data-id="project-menu"]').click(); true`, true);
    await sleep(200); // 展开后渲染端重新回报尺寸
  }
  const size = await win.webContents.executeJavaScript('window.__menuSize || null', true);
  if (!size || !(size.width > 0) || !(size.height > 0)) throw new Error('菜单窗口没有回报尺寸');
  return { win, tmp, size };
}

async function capture(kind, file, character = 'deepseek') {
  const workArea = screen.getPrimaryDisplay().workArea;
  const { win: petWin, tmp: petTmp } = await createPetWindow(petBoundsFor(kind, workArea), character);
  let menuWin = null;
  let menuTmp = null;
  let stageWin = null;
  let stageTmp = null;
  try {
    const made = await createMenuWindow(kind, character);
    menuWin = made.win; menuTmp = made.tmp;
    const petBounds = petWin.getBounds(); // 桌宠窗口真实 bounds
    const anchor = { x: petBounds.x + petBounds.width, left: petBounds.x, y: petBounds.y + Math.round(petBounds.height / 4) };
    const place = geometry.petMenuPlace({ anchor, size: made.size, workArea, pet: petBounds });
    menuWin.setBounds({ x: place.x, y: place.y, width: made.size.width, height: made.size.height });
    await sleep(150);
    const menuBounds = menuWin.getBounds(); // 菜单窗口实际 bounds（渲染端回报尺寸定位后）
    const region = bbox(petBounds, menuBounds);
    region.x -= PAD; region.y -= PAD; region.width += PAD * 2; region.height += PAD * 2;

    petWin.showInactive();
    await sleep(150);
    const petPng = tmpFile('petpng', 'png');
    fs.writeFileSync(petPng, (await petWin.webContents.capturePage()).toPNG());
    menuWin.showInactive();
    await sleep(150);
    const menuPng = tmpFile('menupng', 'png');
    fs.writeFileSync(menuPng, (await menuWin.webContents.capturePage()).toPNG());

    stageWin = new BrowserWindow({
      x: workArea.x + 20, y: workArea.y + 20, width: region.width, height: region.height,
      show: false, frame: false, transparent: false, backgroundColor: BG, hasShadow: false,
      resizable: false, skipTaskbar: true, title: 'ToolPerch · 证据合成',
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false },
    });
    stageWin.setMenu(null);
    stageTmp = tmpFile('stage');
    fs.writeFileSync(stageTmp, `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;width:100%;height:100%;background:${BG};overflow:hidden}
img{position:absolute;display:block}
</style></head><body>
<img src="${toUrl(petPng)}" style="left:${petBounds.x - region.x}px;top:${petBounds.y - region.y}px;width:${petBounds.width}px;height:${petBounds.height}px">
<img src="${toUrl(menuPng)}" style="left:${menuBounds.x - region.x}px;top:${menuBounds.y - region.y}px;width:${menuBounds.width}px;height:${menuBounds.height}px">
</body></html>`);
    await stageWin.loadFile(stageTmp);
    stageWin.showInactive();
    await sleep(300);
    const image = await stageWin.webContents.capturePage();
    fs.writeFileSync(path.join(OUT, file), image.toPNG());
    console.log('saved', file, 'side=' + place.side,
      'pet=' + JSON.stringify(petBounds), 'menu=' + JSON.stringify(menuBounds), 'region=' + JSON.stringify(region));
    try { fs.rmSync(petPng); } catch (_) { /* 临时图 */ }
    try { fs.rmSync(menuPng); } catch (_) { /* 临时图 */ }
  } finally {
    for (const w of [stageWin, menuWin, petWin]) { try { if (w && !w.isDestroyed()) w.destroy(); } catch (_) { /* 已销毁 */ } }
    for (const f of [stageTmp, menuTmp, petTmp]) { try { if (f) fs.rmSync(f); } catch (_) { /* 已删 */ } }
  }
}

app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  try {
    fs.mkdirSync(OUT, { recursive: true });
    await capture('normal', 'petmenu-1-normal.png');
    await capture('flip', 'petmenu-2-flip.png');
    await capture('submenu', 'petmenu-3-submenu.png');
    await capture('normal', 'petmenu-4-minimax.png', 'minimax');
    console.log('done');
    app.exit(0);
  } catch (e) {
    console.error('petmenu-shot failed:', (e && e.stack) || e);
    app.exit(1);
  }
});
