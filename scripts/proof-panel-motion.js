'use strict';
/*
 * T-042 项目管理面板入场动画的离屏证据探针。
 *
 * 只会在开发态由主进程加载：AIPET_DEBUG_SCRIPT=scripts/proof-panel-motion.js。
 * 它读取真实主进程里的 buildMenuTemplate()，构建真实的 Electron Menu，并点击
 * 「📊 项目 → 项目进度…」这一项，走 openProjectPanel() 的同一条路径；不弹托盘、
 * 不显示桌宠（先把桌宠隐藏/透明），面板窗口本身也只在离屏 profile 里出现。
 *
 * 输出到 AIPET_PROOF_DIR：
 *   report.json       事件、窗口尺寸时间线、动画/焦点/关闭检查
 *   frames/*.png      每次运行按帧保存的窗口内容
 * 用 ffmpeg 可把 frames 编码成 mp4（见 scripts/run-panel-motion-proof.ps1）。
 */
const { app, BrowserWindow, Menu, ipcMain } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

module.exports = async function prove(ctx) {
  // 证据探针不往桌面弹窗：之后创建的窗口（含面板）一律透明；capturePage 仍能取到内容。
  app.on('browser-window-created', (event, win) => {
    try { win.setOpacity(0); } catch {}
  });
  // 面板一加载完就装动画监听，才能抓到第一次面板入场动画的 animationstart。
  app.on('web-contents-created', (event, contents) => {
    contents.on('dom-ready', () => {
      if (!String(contents.getURL() || '').includes('panel.html')) return;
      contents.executeJavaScript(`(() => {
        window.__proof = window.__proof || { animationStarts: [] };
        if (!window.__proof.bound) {
          document.addEventListener('animationstart', (event) => {
            window.__proof.animationStarts.push({ name: event.animationName, at: Math.round(performance.now()), cls: String(event.target && event.target.className || '') });
          }, true);
          window.__proof.bound = true;
        }
        return true;
      })()`).catch(() => {});
    });
  });
  const label = process.env.AIPET_PROOF_LABEL || 'run';
  const out = process.env.AIPET_PROOF_DIR || path.join(os.tmpdir(), 'aipet-proof-' + label);
  const frameDir = path.join(out, 'frames');
  fs.mkdirSync(frameDir, { recursive: true });
  const report = {
    label,
    version: ctx.app.getVersion(),
    startedAt: new Date().toISOString(),
    reducedMotionFlag: process.argv.includes('--force-prefers-reduced-motion'),
    events: [],
    frames: [],
    samples: [],
    runs: {},
    checks: {},
  };
  const t0 = Date.now();
  const at = () => Date.now() - t0;
  const mark = (kind, extra = {}) => report.events.push({ at: at(), kind, ...extra });
  const save = () => fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  const panel = () => ctx.panel();
  const sizeEvents = [];
  ipcMain.on('panel:size', (event, payload) => {
    sizeEvents.push({ at: at(), payload: payload && { h: payload.h, w: payload.w, reveal: payload.reveal, reduce: payload.reduce } });
  });

  const menuClick = () => {
    const menu = Menu.buildFromTemplate(ctx.buildMenuTemplate());
    const labels = menu.items.map((item) => item.label);
    const group = menu.items.find((item) => item.id === 'project-menu');
    if (!group || !group.submenu) throw new Error('项目菜单缺失: ' + JSON.stringify(labels));
    const item = group.submenu.items.find((entry) => entry.label === '项目进度…');
    if (!item) throw new Error('「项目进度…」菜单项缺失: ' + JSON.stringify(group.submenu.items.map((entry) => entry.label)));
    mark('menu-click');
    item.click();
  };

  const waitForPanel = async (timeout = 4000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const win = panel();
      if (win && !win.isDestroyed()) return win;
      await wait(5);
    }
    return null;
  };

  const panelState = async (win) => {
    if (!win || win.isDestroyed()) return { destroyed: true };
    const [panelClass, message, projectOpen, results, animations] = await Promise.all([
      win.webContents.executeJavaScript(`(document.querySelector('.panel') || {}).className || ''`),
      win.webContents.executeJavaScript(`(document.querySelector('#project-message') || {}).textContent || ''`),
      win.webContents.executeJavaScript(`!!document.querySelector('#project-view') && document.querySelector('#project-view').open`),
      win.webContents.executeJavaScript(`(document.querySelector('#project-results') || {}).childElementCount || 0`),
      win.webContents.executeJavaScript(`(() => {
        const el = document.querySelector('.panel');
        if (!el || !el.getAnimations) return [];
        return el.getAnimations().map((a) => ({ name: a.animationName || a.id || '', playState: a.playState, currentTime: Math.round(a.currentTime || 0) }));
      })()`),
    ]);
    return { visible: win.isVisible(), focused: win.isFocused(), bounds: win.getBounds(), panelClass, message, projectOpen, results, animations };
  };

  const readStarts = async (win) => {
    if (!win || win.isDestroyed()) return [];
    try { return await win.webContents.executeJavaScript(`((window.__proof || {}).animationStarts || [])`); } catch { return []; }
  };

  // 窗口事件 + 轮询 capturePage：透明/离屏窗口上 beginFrameSubscription 只会零星出帧，
  // capturePage 每 30ms 强制取一次当前表面，足够拼出 30fps 的逐帧证据。
  const capture = (win, tag) => {
    const run = { tag, startedAt: at(), frames: [], samples: [], animationStarts: [], errors: [] };
    const frameStart = sizeEvents.length;
    let index = 0;
    let busy = false;
    const onShow = () => mark(tag + '-show', { bounds: win.getBounds(), focused: win.isFocused() });
    const onFocus = () => mark(tag + '-focus', { bounds: win.getBounds() });
    const onBlur = () => mark(tag + '-blur', { bounds: win.getBounds() });
    win.on('show', onShow);
    win.on('focus', onFocus);
    win.on('blur', onBlur);
    const frameTimer = setInterval(async () => {
      if (busy || !win || win.isDestroyed() || !win.isVisible()) return;
      busy = true;
      try {
        const image = await win.webContents.capturePage();
        if (!image || image.isEmpty()) return;
        const file = `${tag}-${String(index).padStart(4, '0')}.png`;
        fs.writeFileSync(path.join(frameDir, file), image.toPNG());
        run.frames.push({ i: index, at: at() - run.startedAt, visible: true, focused: win.isFocused(), bounds: win.getBounds(), file: 'frames/' + file });
        index += 1;
      } catch (error) { run.errors.push('frame: ' + (error && error.message || error)); }
      finally { busy = false; }
    }, 30);
    const sampleTimer = setInterval(async () => {
      try {
        if (!win || win.isDestroyed()) return;
        const state = await panelState(win);
        run.samples.push({ at: at() - run.startedAt, width: state.bounds && state.bounds.width, height: state.bounds && state.bounds.height, visible: state.visible, focused: state.focused, panelClass: state.panelClass, message: state.message, projectOpen: state.projectOpen, results: state.results, animations: state.animations, starts: (await readStarts(win)).length });
      } catch (error) { run.errors.push('sample: ' + (error && error.message || error)); }
    }, 40);
    return {
      run,
      stop: () => {
        clearInterval(frameTimer);
        clearInterval(sampleTimer);
        win.removeListener('show', onShow);
        win.removeListener('focus', onFocus);
        win.removeListener('blur', onBlur);
        run.sizeEvents = sizeEvents.slice(frameStart);
        run.endedAt = at();
        return run;
      },
    };
  };

  const summarize = (run) => {
    const visible = run.frames.filter((frame) => frame.visible);
    const widths = [];
    for (const frame of visible) {
      const width = frame.bounds.width;
      if (!widths.length || widths[widths.length - 1] !== width) widths.push(width);
    }
    const heights = [];
    for (const frame of visible) {
      const height = frame.bounds.height;
      if (!heights.length || heights[heights.length - 1] !== height) heights.push(height);
    }
    const messages = [];
    for (const sample of run.samples) {
      if (!messages.length || messages[messages.length - 1] !== sample.message) messages.push(sample.message);
    }
    return {
      tag: run.tag,
      frames: run.frames.length,
      visibleFrames: visible.length,
      firstVisible: visible[0] || null,
      lastVisible: visible[visible.length - 1] || null,
      widths,
      heights,
      messages,
      sizeMessages: run.sizeEvents ? run.sizeEvents.length : 0,
      sizePayloads: run.sizeEvents || [],
      animationStartsSeen: run.samples.length ? run.samples[run.samples.length - 1].starts : 0,
      animationStarts: run.animationStarts,
      errors: run.errors,
    };
  };

  const injectAnimationObserver = async (win) => {
    try {
      await win.webContents.executeJavaScript(`(() => {
        window.__proof = window.__proof || { animationStarts: [], readCalls: [] };
        if (!window.__proof.bound) {
          document.addEventListener('animationstart', (event) => {
            window.__proof.animationStarts.push({ name: event.animationName, at: Math.round(performance.now()), cls: String(event.target && event.target.className || '') });
          }, true);
          window.__proof.bound = true;
        }
        return {
          frozenProjectPanel: Object.isFrozen(window.projectPanel || {}),
          frozenCockpit: Object.isFrozen(window.cockpit || {}),
        };
      })()`);
    } catch (error) { mark('observer-error', { error: String(error && error.message || error) }); }
    try {
      return await win.webContents.executeJavaScript(`({ starts: (window.__proof || {}).animationStarts || [], frozenProjectPanel: Object.isFrozen(window.projectPanel || {}), frozenCockpit: Object.isFrozen(window.cockpit || {}) })`);
    } catch { return { starts: [] }; }
  };

  const readObserver = async (win) => {
    if (!win || win.isDestroyed()) return null;
    try { return await win.webContents.executeJavaScript(`({ starts: (window.__proof || {}).animationStarts || [] })`); } catch { return null; }
  };

  try {
    await wait(1500); // 让 createPetWindow / updateTrayMenu 完成
    const pet = ctx.petWin();
    if (pet && !pet.isDestroyed()) { pet.setOpacity(0); pet.hide(); }
    const settings = ctx.settingsWin();
    if (settings && !settings.isDestroyed()) settings.hide();
    mark('isolated');

    mark('run-first-click');
    menuClick();
    const win = await waitForPanel();
    if (!win) throw new Error('面板窗口没有创建');
    mark('panel-created', { bounds: win.getBounds() });
    const firstCapture = capture(win, 'first');
    await wait(250);
    const observer = await injectAnimationObserver(win);
    // 等面板可见且项目内容已落地（最多 10 秒）。
    const deadline = Date.now() + 10000;
    let visibleState = null;
    while (Date.now() < deadline) {
      if (win.isDestroyed()) break;
      if (win.isVisible()) {
        const state = await panelState(win);
        if (state.projectOpen && state.results > 0) { visibleState = state; break; }
      }
      await wait(50);
    }
    mark('first-visible-project', { state: visibleState && { bounds: visibleState.bounds, message: visibleState.message, results: visibleState.results } });
    await wait(900);
    const first = firstCapture.stop();
    first.animationStarts = await readStarts(win);
    report.runs.first = summarize(first);
    report.runs.first.observer = observer;
    mark('run-first-done');

    // 重复点击：同一个菜单项连点三下，面板已经打开。
    const repeatBefore = await panelState(win);
    const observerBefore = await readObserver(win);
    const repeatCapture = capture(win, 'repeat');
    const repeatClickAt = at();
    mark('run-repeat-click');
    menuClick();
    await wait(90);
    menuClick();
    await wait(90);
    menuClick();
    await wait(900);
    const repeat = repeatCapture.stop();
    repeat.sizeMessagesWithin700 = repeat.sizeEvents.filter((event) => event.at >= repeatClickAt && event.at <= repeatClickAt + 700).length;
    const observerAfter = await readObserver(win);
    const repeatAfter = await panelState(win);
    report.runs.repeat = {
      ...summarize(repeat),
      sizeMessagesWithin700: repeat.sizeMessagesWithin700,
      before: { bounds: repeatBefore.bounds, message: repeatBefore.message, results: repeatBefore.results, starts: (observerBefore && observerBefore.starts || []).length },
      after: { bounds: repeatAfter.bounds, message: repeatAfter.message, results: repeatAfter.results, starts: (observerAfter && observerAfter.starts || []).length },
      animationStartsDelta: (observerAfter && observerAfter.starts || []).length - (observerBefore && observerBefore.starts || []).length,
    };
    mark('run-repeat-done');

    // 焦点 + Escape 关闭。
    report.checks.focusedWhileOpen = win.isFocused();
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await wait(450);
    report.checks.escapeClosed = !panel() || panel().isDestroyed();
    mark('escape-check', { closed: report.checks.escapeClosed });

    // 第二次从菜单打开（关闭后重开），看首次帧宽与动画是否重新播放。
    const secondCaptureStarted = sizeEvents.length;
    mark('run-second-click');
    menuClick();
    const win2 = await waitForPanel();
    if (!win2) throw new Error('第二次打开面板超时');
    const secondCapture = capture(win2, 'second');
    await wait(250);
    await injectAnimationObserver(win2);
    const secondDeadline = Date.now() + 10000;
    while (Date.now() < secondDeadline) {
      if (win2.isDestroyed()) break;
      if (win2.isVisible()) {
        const state = await panelState(win2);
        if (state.projectOpen && state.results > 0) break;
      }
      await wait(50);
    }
    await wait(900);
    const second = secondCapture.stop();
    second.animationStarts = await readStarts(win2);
    report.runs.second = summarize(second);
    report.runs.second.sizeMessagesBeforeCreate = secondCaptureStarted;
    mark('run-second-done');

    // 手动折叠/展开项目区：验证非菜单路径的宽度补间在减动效时也直接落位。
    await wait(500);
    const manualCapture = capture(win2, 'manual');
    mark('run-manual-toggle');
    await win2.webContents.executeJavaScript(`document.querySelector('#project-view > summary').click()`);
    await wait(800);
    const collapsed = await panelState(win2);
    await win2.webContents.executeJavaScript(`document.querySelector('#project-view > summary').click()`);
    const manualDeadline = Date.now() + 6000;
    while (Date.now() < manualDeadline) {
      if (win2.isDestroyed()) break;
      const state = await panelState(win2);
      if (state.projectOpen && state.results > 0 && state.bounds.width === 560) break;
      await wait(60);
    }
    await wait(350);
    const manual = manualCapture.stop();
    report.runs.manual = { ...summarize(manual), collapsedWidth: collapsed.bounds && collapsed.bounds.width };
    mark('run-manual-done');

    // 失焦关闭：仍走现有 blur 逻辑。焦点先交给设置了 opacity 0 的设置窗。
    if (!win2.isDestroyed()) {
      try {
        if (!ctx.settingsWin() || ctx.settingsWin().isDestroyed()) ctx.openSettings('providers');
        await wait(250);
        const settingsWin = ctx.settingsWin();
        if (settingsWin && !settingsWin.isDestroyed()) {
          settingsWin.setOpacity(0);
          settingsWin.showInactive();
          settingsWin.focus();
        }
      } catch (error) { mark('blur-focus-error', { error: String(error && error.message || error) }); }
      await wait(600);
      report.checks.blurClosed = !panel() || panel().isDestroyed();
      mark('blur-check', { closed: report.checks.blurClosed });
      const settingsWin = ctx.settingsWin();
      if (settingsWin && !settingsWin.isDestroyed()) settingsWin.close();
    }

    // 汇总关键结论。
    const firstVisible = report.runs.first.firstVisible;
    const secondVisible = report.runs.second.firstVisible;
    const showEvent = (kind) => report.events.find((event) => event.kind === kind) || null;
    report.summary = {
      firstVisibleWidth: firstVisible && firstVisible.bounds.width,
      firstVisibleHeight: firstVisible && firstVisible.bounds.height,
      firstVisibleAt: firstVisible && firstVisible.at,
      firstShow: showEvent('first-show'),
      firstWidthTimeline: report.runs.first.widths,
      secondVisibleWidth: secondVisible && secondVisible.bounds.width,
      secondWidthTimeline: report.runs.second.widths,
      secondShow: showEvent('second-show'),
      manualWidthTimeline: report.runs.manual && report.runs.manual.widths,
      manualCollapsedWidth: report.runs.manual && report.runs.manual.collapsedWidth,
      firstSizeMessages: report.runs.first.sizeMessages,
      secondSizeMessages: report.runs.second.sizeMessages,
      repeatSizeMessages: report.runs.repeat.sizeMessages,
      repeatSizeMessagesWithin700: report.runs.repeat.sizeMessagesWithin700,
      repeatAnimationStartsDelta: report.runs.repeat.animationStartsDelta,
      repeatMessages: report.runs.repeat.messages,
      focusedWhileOpen: report.checks.focusedWhileOpen,
      escapeClosed: report.checks.escapeClosed,
      blurClosed: report.checks.blurClosed,
      reducedMotionFlag: report.reducedMotionFlag,
      firstAnimations: report.runs.first.animationStarts,
      secondAnimations: report.runs.second.animationStarts,
    };
    save();
    ctx.log('T-042 proof saved', path.join(out, 'report.json'));
  } catch (error) {
    report.error = String(error && error.stack || error);
    save();
    ctx.log('T-042 proof failed', report.error);
  } finally {
    setTimeout(() => ctx.app.exit(report.error ? 1 : 0), 300);
  }
};
