'use strict';
// T-097 真机端到端验证（开发模式）：主进程拦 close → 渲染端按脏态三选一 → 放行才真正关闭。
// 用法：AIPET_DEBUG_SCRIPT=<本文件绝对路径> npm start -- --data-dir=<临时目录>
// 证据通过 console/app.log 的 `close-shot PASS|FAIL <步骤>` 行输出；脚本结束用 app.quit() 自行退出。
const fs = require('fs');
const path = require('path');

module.exports = (ctx) => {
  const { app, settingsWin: getWin, openSettings, log } = ctx;
  const win = () => getWin();
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const results = [];
  const record = (name, pass, detail) => {
    results.push({ name, pass: !!pass });
    log('close-shot', pass ? 'PASS' : 'FAIL', name, detail == null ? '' : String(detail));
  };
  async function js(code) {
    const w = win();
    if (!w || w.isDestroyed()) throw new Error('设置窗口不存在或已销毁');
    return w.webContents.executeJavaScript(code, true);
  }
  const TOGGLE_BUBBLE = `(function(){ var el=document.querySelector('[data-a="bubbleOn"]'); if(!el) return 'no-el'; el.checked=!el.checked; el.dispatchEvent(new Event('input',{bubbles:true})); return el.checked; })()`;
  const SAVE_MSG = `document.querySelector('#save-msg').textContent`;
  const HAS_OVERLAY = `!!document.querySelector('.guard-overlay')`;
  const clickGuard = (choice) => `document.querySelector('[data-guard="${choice}"]').click()`;

  (async () => {
    // ---- Step 1：干净态直接关 ----
    try {
      openSettings('appearance');
      await sleep(1500);
      const msg = await js(SAVE_MSG);
      record('step1-clean-save-msg-empty', msg === '', JSON.stringify(msg));
      win().close();
      await sleep(700);
      record('step1-clean-close-destroyed', !win() || win().isDestroyed(), win() && !win().isDestroyed() ? '窗口仍存活' : '窗口已销毁');
    } catch (e) { record('step1', false, (e && e.stack) || String(e)); }

    // ---- Step 2：脏态三选一（取消留在页内 / 放弃更改关闭）----
    try {
      openSettings('appearance');
      await sleep(1500);
      await js(TOGGLE_BUBBLE);
      await sleep(200);
      const dirtyMsg = await js(SAVE_MSG);
      record('step2-dirty-msg', /未保存/.test(dirtyMsg), JSON.stringify(dirtyMsg));
      win().close();
      await sleep(700);
      record('step2-close-still-alive', !!win() && !win().isDestroyed(), win() && !win().isDestroyed() ? '窗口仍存活' : '窗口被提前销毁');
      record('step2-guard-overlay', !!(await js(HAS_OVERLAY)), '页内出现 .guard-overlay');
      await js(clickGuard('cancel'));
      await sleep(400);
      record('step2-cancel-still-alive', !!win() && !win().isDestroyed(), '取消后窗口仍存活');
      record('step2-cancel-overlay-gone', !(await js(HAS_OVERLAY)), '取消后遮罩消失');
      win().close();
      await sleep(700);
      await js(clickGuard('discard'));
      await sleep(700);
      record('step2-discard-destroyed', !win() || win().isDestroyed(), win() && !win().isDestroyed() ? '窗口仍存活' : '窗口已销毁');
    } catch (e) { record('step2', false, (e && e.stack) || String(e)); }

    // ---- Step 3：先保存并落盘 ----
    try {
      const cfgPath = path.join(app.getPath('userData'), 'config.json');
      openSettings('appearance');
      await sleep(1500);
      await js(TOGGLE_BUBBLE);
      await sleep(200);
      win().close();
      await sleep(700);
      await js(clickGuard('save'));
      await sleep(1400);
      record('step3-save-destroyed', !win() || win().isDestroyed(), win() && !win().isDestroyed() ? '窗口仍存活' : '窗口已销毁');
      let written = false;
      try {
        const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
        written = !!parsed && !!parsed.appearance && typeof parsed.appearance.bubbleOn === 'boolean';
      } catch (_) { /* 读不到也算失败 */ }
      record('step3-config-written', written, 'config.json 已写入 appearance.bubbleOn');
    } catch (e) { record('step3', false, (e && e.stack) || String(e)); }

    // ---- Step 4：应用退出不被拦（重新打开后不动，直接 app.quit）----
    try {
      openSettings('appearance');
      await sleep(1500);
      app.once('will-quit', () => { log('close-shot', 'PASS', 'step4-will-quit-fired', '应用正常走到 will-quit'); });
      app.quit();
    } catch (e) { record('step4', false, (e && e.stack) || String(e)); app.quit(); }
  })().catch((e) => { log('close-shot', 'FATAL', (e && e.stack) || String(e)); app.quit(); });
};
