'use strict';
// T-100 真机端到端验证（开发模式）：Agent 架构图入口在托盘 / 桌宠右键 / 快捷面板都找得到，
// PM 不可用时点击不会静默无反应，而是打开设置页的扩展组件 tab。
//
// 用法（父进程，PM 可用）：
//   set AIPET_DEBUG_SCRIPT=<本文件绝对路径>
//   npm start -- --data-dir=<临时目录>
// 临时目录里的最小 config.json 需带 components.pm:true：
//   {"components":{"pm":true},"firstRunDone":true,"setupWizardDone":true,"quotaOnboardingDone":true}
//
// 第 4 步由脚本自己起第二个 electron 实例（临时目录、不带 components.pm），
// 通过子进程结果文件把断言带回父进程。脚本结束 app.quit()；失败时 app.exit(1)。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const RESULT_PREFIX = 'T-100 agentmap-entry';
const PHASE = process.env.AIPET_T100_PHASE || '1';

// 子进程（phase 2）把结果写到父进程指定的文件，父进程不依赖 stdout 抓日志。
function recordToFile(file, name, pass, detail) {
  const line = [pass ? 'PASS' : 'FAIL', name, detail == null ? '' : String(detail)].join(' | ');
  try { fs.appendFileSync(file, line + '\n'); } catch (_) { /* 结果文件写不进去由调用方兜底 */ }
}

async function waitFor(predicate, timeoutMs, intervalMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await sleep(intervalMs || 200);
  }
  return null;
}

module.exports = (ctx) => {
  const { app, log, ROOT, emit, buildMenuTemplate, openProjectPanel, panel, settingsWin, petWin } = ctx;

  // ---------- phase 2：不带 components.pm 的最小配置，PM 不可用 ----------
  if (PHASE === '2') {
    const resultFile = process.env.AIPET_T100_RESULT;
    const done = (code) => { log(RESULT_PREFIX, 'phase2 exit', code); if (code === 0) app.quit(); else app.exit(1); };
    (async () => {
      try {
        log(RESULT_PREFIX, 'phase2 start', 'userData=' + app.getPath('userData'));
        emit('open-agent-map');
        const win = await waitFor(() => {
          const w = settingsWin();
          if (!w || w.isDestroyed()) return null;
          const url = String(w.webContents.getURL() || '');
          return url.includes('#components') ? w : null;
        }, 8000, 100);
        const detail = win ? win.webContents.getURL() : '没有打开设置页扩展组件 tab';
        const pass = !!win;
        if (resultFile) recordToFile(resultFile, 'step4-settings-components', pass, detail);
        log(RESULT_PREFIX, pass ? 'PASS' : 'FAIL', 'step4-settings-components', detail);
        if (!pass) { done(1); return; }
        await sleep(500);
        done(0);
      } catch (e) {
        if (resultFile) recordToFile(resultFile, 'step4-settings-components', false, (e && e.stack) || String(e));
        log(RESULT_PREFIX, 'FAIL', 'step4-settings-components', (e && e.stack) || String(e));
        done(1);
      }
    })();
    return;
  }

  // ---------- phase 1：PM 可用 ----------
  const results = [];
  const record = (name, pass, detail) => {
    results.push({ name, pass: !!pass });
    log(RESULT_PREFIX, pass ? 'PASS' : 'FAIL', name, detail == null ? '' : String(detail));
  };
  const electron = require('electron');
  const byUrlPart = (part) => electron.BrowserWindow.getAllWindows()
    .find((w) => !w.isDestroyed() && String(w.webContents.getURL() || '').includes(part));

  (async () => {
    let failed = false;
    try {
      // ---- 第一步：托盘模板里的「项目与架构 → Agent 架构图…」能开窗 ----
      try {
        const menu = buildMenuTemplate();
        const project = menu.find((m) => m.id === 'project-menu');
        record('step1-project-menu-present', !!project, project ? project.label : '没有 project-menu');
        record('step1-menu-title', !!project && project.label === '项目与架构', project && project.label);
        const submenu = (project && project.submenu) || [];
        const labels = submenu.map((m) => m.label || '');
        const entry = submenu.find((m) => m.id === 'agent-map');
        record('step1-entry-present', !!entry, labels.join('|'));
        record('step1-entry-label', !!entry && entry.label === 'Agent 架构图…', entry && entry.label);
        record('step1-entry-after-module',
          labels.indexOf('模块进度…') >= 0 && labels.indexOf('模块进度…') < labels.indexOf('Agent 架构图…'),
          labels.join('|'));
        if (entry && typeof entry.click === 'function') entry.click();
        const win = await waitFor(() => byUrlPart('agentmap.html'), 8000, 100);
        record('step1-click-opens-window', !!win, win ? win.getTitle() + ' · ' + win.webContents.getURL() : '没有 Agent 架构窗口');
        record('step1-window-title', !!win && /Agent 架构/.test(win.getTitle() || ''), win && win.getTitle());
      } catch (e) { record('step1', false, (e && e.stack) || String(e)); }

      // ---- 第二步：桌宠右键菜单（调试上下文没暴露 petMenuTemplate，按源码契约断言）----
      try {
        const mainSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'main.js'), 'utf8');
        const start = mainSrc.indexOf('function petMenuTemplate(');
        const end = mainSrc.indexOf('function joinMenuGroups(', start);
        const petSrc = start >= 0 && end > start ? mainSrc.slice(start, end) : '';
        record('step2-pet-template-found', !!petSrc, 'main.js petMenuTemplate 源码段');
        record('step2-pet-picks-project-menu', /pick\('project-menu'\)/.test(petSrc), '按 id 从 buildMenuTemplate 挑项目子菜单');
        record('step2-pet-spreads-project-menu', /\.\.\.\[pick\('project-menu'\)[^\]]*\]\.filter\(Boolean\)/.test(petSrc), '右键模板展开选中的项目子菜单');
        log(RESULT_PREFIX, 'reason', '调试上下文未暴露 petMenuTemplate；右键按 id 复用第一步已验证的同一张模板，因此同一项必然存在');
      } catch (e) { record('step2', false, (e && e.stack) || String(e)); }

      // ---- 第三步：快捷面板按钮文字 / title / 点击开同一个窗口 ----
      const beforeUrl = (byUrlPart('agentmap.html') || { webContents: { getURL: () => '' } }).webContents.getURL();
      try {
        openProjectPanel();
        const win = await waitFor(() => { const w = panel(); return w && !w.isDestroyed() && !w.webContents.isLoadingMainFrame() ? w : null; }, 10000, 150);
        record('step3-panel-open', !!win, win ? 'panel ready' : '快捷面板未就绪');
        if (!win) throw new Error('快捷面板未打开');
        const js = (code) => win.webContents.executeJavaScript(code, true);
        const buttonReady = await waitFor(async () => js(`(() => {
          if (document.querySelector('#project-open-agentmap')) return true;
          const input = document.querySelector('#project-root');
          const form = document.querySelector('#project-form');
          if (input && form && !input.readOnly) {
            input.value = ${JSON.stringify(ROOT)};
            input.dispatchEvent(new Event('input', { bubbles: true }));
            form.requestSubmit();
          }
          return false;
        })()`), 20000, 500);
        record('step3-button-rendered', !!buttonReady, buttonReady ? 'project-open-agentmap 已渲染' : '20s 内未渲染');
        const info = await js(`(() => {
          const b = document.querySelector('#project-open-agentmap');
          return b ? { text: b.textContent, title: b.title, aria: b.getAttribute('aria-label') } : null;
        })()`);
        record('step3-button-text', !!info && info.text === '独立窗口', info && info.text);
        record('step3-button-title', !!info && info.title === '在独立窗口打开 Agent 架构图（含提交图谱）', info && info.title);
        record('step3-view-tab-unchanged', await js(`!!document.querySelector('#project-mode-map') && document.querySelector('#project-mode-map').textContent === '架构图'`), '视图切换胶囊仍是「架构图」');
        const old = byUrlPart('agentmap.html');
        if (old) { old.close(); await sleep(600); }
        await js(`document.querySelector('#project-open-agentmap').click()`);
        const reopened = await waitFor(() => byUrlPart('agentmap.html'), 8000, 100);
        record('step3-click-opens-window', !!reopened, reopened ? reopened.webContents.getURL() : '点击后没有 Agent 架构窗口');
        record('step3-same-window-target', !!reopened && String(reopened.webContents.getURL()).includes('agentmap.html'), (reopened && reopened.webContents.getURL()) || beforeUrl);
      } catch (e) { record('step3', false, (e && e.stack) || String(e)); }

      // ---- 第四步：不带 components.pm 再起一次，直接发 open-agent-map ----
      try {
        const childDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-t100-nopm-'));
        // 不带 components.pm：显式 pm:false，否则旧配置迁移会把「没有 components 节」当成历史全开。
        fs.writeFileSync(path.join(childDir, 'config.json'), JSON.stringify({ components: { pm: false }, firstRunDone: true, setupWizardDone: true, quotaOnboardingDone: true }));
        const resultFile = path.join(childDir, 'phase2-result.txt');
        const child = spawn(process.execPath, [ROOT, '--data-dir=' + childDir], {
          env: Object.assign({}, process.env, {
            AIPET_DEBUG_SCRIPT: __filename,
            AIPET_T100_PHASE: '2',
            AIPET_T100_RESULT: resultFile,
          }),
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        });
        let output = '';
        child.stdout.on('data', (chunk) => { output += String(chunk); });
        child.stderr.on('data', (chunk) => { output += String(chunk); });
        const code = await new Promise((resolve) => {
          let settled = false;
          const finish = (value) => { if (!settled) { settled = true; resolve(value); } };
          const timer = setTimeout(() => { try { child.kill(); } catch (_) { /* */ } finish('timeout'); }, 90000);
          child.on('exit', (exitCode) => { clearTimeout(timer); finish(exitCode); });
          child.on('error', (e) => { clearTimeout(timer); log(RESULT_PREFIX, 'child spawn error', (e && e.stack) || String(e)); finish('error'); });
        });
        let childLines = [];
        try { childLines = fs.readFileSync(resultFile, 'utf8').trim().split(/\r?\n/).filter(Boolean); } catch (_) { /* 没有结果文件按失败处理 */ }
        const childPass = childLines.some((line) => line.startsWith('PASS | step4-settings-components'));
        record('step4-child-exit', code === 0, 'exit=' + code + ' result=' + (childLines.join(' ; ') || '(none)'));
        record('step4-settings-not-silent', childPass, childLines.join(' ; ') || output.split(/\r?\n/).slice(-3).join(' / '));
        if (!childPass) log(RESULT_PREFIX, 'child output tail', output.split(/\r?\n/).slice(-8).join(' / '));
      } catch (e) { record('step4', false, (e && e.stack) || String(e)); }

      failed = results.some((r) => !r.pass);
      const passed = results.filter((r) => r.pass).length;
      log(RESULT_PREFIX, 'SUMMARY', `${passed}/${results.length} PASS`, failed ? 'FAILED' : 'ALL PASS');
      // 结束时清掉本脚本打开/留下的窗口，避免残留 electron 进程。
      try { const w = byUrlPart('agentmap.html'); if (w) w.close(); } catch (_) { /* */ }
      try { const p = panel(); if (p && !p.isDestroyed()) p.close(); } catch (_) { /* */ }
      if (failed) { log(RESULT_PREFIX, 'FATAL', '有断言失败，退出码 1'); app.exit(1); return; }
      await sleep(300);
      app.quit();
    } catch (e) {
      log(RESULT_PREFIX, 'FATAL', (e && e.stack) || String(e));
      app.exit(1);
    }
  })();
};
