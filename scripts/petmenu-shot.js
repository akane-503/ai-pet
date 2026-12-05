'use strict';
// T-105 桌宠右键自绘菜单证据（开发模式，直接 electron 运行，不进 npm test、不打包）。
//
// 用法：node_modules/electron/dist/electron.exe scripts/petmenu-shot.js
// 产出（三张都把菜单和桌宠拍进同一张图）：
//   out/petmenu-1-normal.png  普通状态：桌宠在屏内，菜单贴在桌宠右缘
//   out/petmenu-2-flip.png    桌宠贴右缘，菜单翻到左侧
//   out/petmenu-3-submenu.png 打开「项目与架构」子菜单
// 用真实 petmenu.js / petmenu.css / tokens.css 渲染菜单，用真实 petMenuPlace 算位置，
// 用 deepseek 立绘当桌宠；离线合成，不读真实配置、不打印任何 Key。

const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'out');
const ASSETS = path.join(ROOT, 'assets');
const geometry = require('../src/main/geometry');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PET = { w: 143, h: 153 };
const STAGE = { width: 560, height: 480 };
const CHARACTER = path.join(ASSETS, 'characters', 'deepseek-classic.png').replace(/\\/g, '/');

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

function sceneGeometry(kind) {
  const workArea = { x: 0, y: 0, width: STAGE.width, height: STAGE.height };
  const margin = 56;
  const petX = kind === 'flip' ? STAGE.width - margin - PET.w : margin;
  const petY = STAGE.height - margin - PET.h;
  const pet = { x: petX, y: petY, width: PET.w, height: PET.h };
  const anchor = { x: petX + PET.w, left: petX, y: petY + Math.round(PET.h / 4) };
  const size = { width: 200, height: kind === 'submenu' ? 380 : 222 };
  const place = geometry.petMenuPlace({ anchor, size, workArea, pet });
  return { petX, petY, menuX: place.x, menuY: place.y, side: place.side };
}

async function capture(kind, file) {
  const scene = sceneGeometry(kind);
  const tokensCss = path.join(ROOT, 'src', 'renderer', 'tokens.css').replace(/\\/g, '/');
  const menuCss = path.join(ROOT, 'src', 'renderer', 'petmenu.css').replace(/\\/g, '/');
  const petmenuJs = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'petmenu.js'), 'utf8');
  const html = `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="file:///${tokensCss}">
<link rel="stylesheet" href="file:///${menuCss}">
<style>
html,body{margin:0;background:#e7edf7;font-family:var(--font-sans)}
#pet{position:absolute;left:${scene.petX}px;top:${scene.petY}px;width:${PET.w}px;height:${PET.h}px}
#pet img{width:100%;height:100%;object-fit:contain;display:block}
#menu{position:absolute;left:${scene.menuX}px;top:${scene.menuY}px}
</style></head><body>
<div id="pet"><img src="file:///${CHARACTER}"></div>
<div id="menu" role="menu" aria-label="桌宠快捷菜单"></div>
<script>window.petMenu={onModel:(fn)=>{window.__renderModel=fn;},run:()=>{},close:()=>{},resize:()=>{}};</script>
<script>${petmenuJs}</script>
</body></html>`;
  const tmp = path.join(os.tmpdir(), 'aipet-t105-' + kind + '-' + Date.now() + '.html');
  fs.writeFileSync(tmp, html);

  const win = new BrowserWindow({
    width: STAGE.width, height: STAGE.height, show: false, frame: false,
    transparent: false, skipTaskbar: true, backgroundColor: '#e7edf7',
    webPreferences: { contextIsolation: false, nodeIntegration: false, sandbox: false, backgroundThrottling: false, spellcheck: false },
  });
  win.setMenu(null);
  await win.loadFile(tmp);
  await win.webContents.executeJavaScript(`window.__renderModel(${JSON.stringify(MODEL)}); true`, true);
  if (kind === 'submenu') {
    await win.webContents.executeJavaScript(`document.querySelector('button[data-id="project-menu"]').click(); true`, true);
  }
  await sleep(250);
  win.showInactive();
  await sleep(250);
  const image = await win.webContents.capturePage();
  fs.writeFileSync(path.join(OUT, file), image.toPNG());
  win.destroy();
  try { fs.rmSync(tmp); } catch (_) {}
  console.log('saved', file, 'side=' + scene.side, 'menu=' + JSON.stringify({ x: scene.menuX, y: scene.menuY }));
}

app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  try {
    fs.mkdirSync(OUT, { recursive: true });
    await capture('normal', 'petmenu-1-normal.png');
    await capture('flip', 'petmenu-2-flip.png');
    await capture('submenu', 'petmenu-3-submenu.png');
    console.log('done');
    app.exit(0);
  } catch (e) {
    console.error('petmenu-shot failed:', (e && e.stack) || e);
    app.exit(1);
  }
});
