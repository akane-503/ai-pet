'use strict';
/*
 * Agent 架构思维导图离屏截图（证据用，不进 npm test）
 *
 * 打开真实的 agentmap 窗口，把 #map-root 填成本仓库绝对路径后点「读取」，
 * 用真实 projectPanel.read + agentmap.js 渲染思维导图，输出节点数、两两相交对数、
 * .mm-graph 的 clientHeight/scrollHeight，并在默认窗口尺寸与 900×600 各截一张图。
 *
 * 用法（在已安装 electron 的工作树里，临时数据目录里先放最小 config.json）：
 *   AIPET_DEBUG_SCRIPT=<工作树绝对路径>/scripts/agentmap-shot.js \
 *   AIPET_DEBUG_SHOT_NAME=agentmap-before \
 *   AIPET_DEBUG_PROJECT=<主仓绝对路径> \
 *   npm start -- --data-dir=<临时目录>
 *
 * 输出（相对工作树根，out/ 已被 gitignore）：
 *   out/<AIPET_DEBUG_SHOT_NAME>.png           默认窗口尺寸（1180×800）
 *   out/<AIPET_DEBUG_SHOT_NAME>-900x600.png   900×600
 * 指标打到 stdout（console.log），键名固定：nodes / pairs / clientHeight / scrollHeight。
 */

module.exports = async function agentMapShot(ctx) {
  const { app, emit, capture, ROOT } = ctx;
  const { BrowserWindow } = require('electron');
  const path = require('node:path');
  const fs = require('node:fs');

  const name = process.env.AIPET_DEBUG_SHOT_NAME || 'agentmap';
  const project = process.env.AIPET_DEBUG_PROJECT || path.resolve(ROOT, '..', '..', '..');
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  fs.mkdirSync(path.join(ROOT, 'out'), { recursive: true });

  const out = (tag) => console.log(`[agentmap-shot] ${tag}`);

  try {
    emit('open-agent-map');

    // 架构页窗口由 open-agent-map 创建，URL 含 agentmap；等它挂好页面。
    let win = null;
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline && !win) {
      win = BrowserWindow.getAllWindows().find((w) => (w.webContents.getURL() || '').includes('agentmap'));
      if (!win) await wait(120);
    }
    if (!win) throw new Error('找不到 agentmap 窗口');

    // 桌宠窗口常驻置顶，会挡住并节流架构页窗口，导致 capturePage 抛 UnknownVizError。
    // 截图证据期间把桌宠藏起来，架构页窗口置前并强制重绘。
    if (typeof ctx.setPetVisible === 'function') ctx.setPetVisible(false);
    await wait(600);

    const present = async () => {
      win.show();
      win.focus();
      win.webContents.invalidate();
      await wait(400);
    };
    await present();

    // 填项目根并读取；renderMap 是异步的，轮询等 .mm-node 出现（最多 20 秒）。
    // T-099：仓库变大后本机冷读主仓约 8.3 秒，原来的 8 秒上限会卡在边缘导致证据跑不出来；
    // 这里只放宽等待上限，不改读取、指标和截图步骤。
    await win.webContents.executeJavaScript(`(async () => {
      document.getElementById('map-root').value = ${JSON.stringify(project)};
      document.getElementById('map-read').click();
      return true;
    })()`);
    const rendered = await win.webContents.executeJavaScript(`new Promise((resolve) => {
      const started = Date.now();
      const timer = setInterval(() => {
        const ready = document.querySelectorAll('.mm-node').length > 0;
        if (ready || Date.now() - started > 20000) { clearInterval(timer); resolve(ready); }
      }, 120);
    })`);
    if (!rendered) throw new Error('渲染超时：没有读到 .mm-node');
    await wait(500);
    await win.webContents.executeJavaScript('document.fonts.ready.then(() => true)');
    await wait(200);

    const metrics = async (label) => {
      const m = await win.webContents.executeJavaScript(`(() => {
        const nodes = [...document.querySelectorAll('.mm-node')];
        const rect = (n) => n.getBoundingClientRect();
        let pairs = 0;
        for (let i = 0; i < nodes.length; i++) {
          for (let j = i + 1; j < nodes.length; j++) {
            const a = rect(nodes[i]); const b = rect(nodes[j]);
            const overlap = !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
            if (overlap) pairs++;
          }
        }
        const graph = document.querySelector('.mm-graph');
        return { nodes: nodes.length, pairs, clientHeight: graph.clientHeight, scrollHeight: graph.scrollHeight };
      })()`);
      console.log(`[agentmap-shot] ${label}=${JSON.stringify(m)}`);
      return m;
    };

    await metrics('default');
    await present();
    await capture(win, `out/${name}.png`);

    win.setContentSize(900, 600);
    await wait(600);
    await metrics('900x600');
    await present();
    await capture(win, `out/${name}-900x600.png`);

    // T-099 证据：根节点进度环必须作为 .mm-head 里的行内 flex 项排在头像右侧，
    // 不能被 `.mm-graph svg` 的后代选择器改成绝对定位贴到卡片左上角。
    const measureRoot = async (label) => {
      const m = await win.webContents.executeJavaScript(`(() => {
        const root = document.querySelector('.mm-node.root');
        if (!root) return { error: 'no .mm-node.root' };
        const rectOf = (sel) => {
          const el = root.querySelector(sel);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return [r.left, r.top, r.right, r.bottom];
        };
        const ringEl = root.querySelector('.mm-ring');
        const ring = rectOf('.mm-ring');
        const avatar = rectOf('.mm-avatar');
        const title = rectOf('.mm-title');
        const intersect = (a, b) => !(a[2] <= b[0] || b[2] <= a[0] || a[3] <= b[1] || b[3] <= a[1]);
        return {
          ring, avatar, title,
          ringPosition: ringEl ? getComputedStyle(ringEl).position : null,
          ringAvatarIntersect: ring && avatar ? intersect(ring, avatar) : null,
        };
      })()`);
      console.log(`[agentmap-shot] root-${label}=${JSON.stringify(m)}`);
      return m;
    };
    const assertRootRing = (m, label) => {
      if (!m || m.error) throw new Error(`根节点测量失败（${label}）：${m && m.error}`);
      if (m.ringAvatarIntersect) throw new Error(`[${label}] .mm-ring 与 .mm-avatar 相交：${JSON.stringify(m)}`);
      if (m.ringPosition === 'absolute') throw new Error(`[${label}] .mm-ring 的 position 仍是 absolute：${JSON.stringify(m)}`);
      if (!(m.avatar[2] <= m.ring[0])) throw new Error(`[${label}] .mm-avatar 未在 .mm-ring 左侧：${JSON.stringify(m)}`);
      if (!(m.ring[2] <= m.title[0])) throw new Error(`[${label}] .mm-ring 未在 .mm-title 左侧：${JSON.stringify(m)}`);
    };

    const rootInitial = await measureRoot('initial');
    assertRootRing(rootInitial, 'initial');

    // 不是只对首帧成立：点开一张非根卡片触发重排后再量一次。
    const clicked = await win.webContents.executeJavaScript(`(() => {
      const card = [...document.querySelectorAll('.mm-node.mm-toggle')].find((n) => !n.classList.contains('root'));
      if (!card) return false;
      card.click();
      return true;
    })()`);
    if (!clicked) throw new Error('找不到可点击的非根卡片，无法验证重排后仍成立');
    await wait(600);
    const rootAfterClick = await measureRoot('after-click');
    assertRootRing(rootAfterClick, 'after-click');

    out('done');
    app.quit();
    // 兜底：若有窗口否决 close（如桌宠常驻），确保进程仍会退出，避免单实例锁卡住下次运行。
    setTimeout(() => app.exit(0), 4000).unref?.();
  } catch (error) {
    console.error('[agentmap-shot] failed', error && error.message, error && error.stack);
    app.exit(1);
  }
};
