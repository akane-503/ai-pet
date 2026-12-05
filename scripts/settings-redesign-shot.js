'use strict';
// T-102 设置页第二轮的真机证据（开发模式）。
//
// 普通 Node 直接跑：node scripts/settings-redesign-shot.js
// 脚本自己起开发版 Electron：把 USERPROFILE / APPDATA 指向系统临时目录下的假用户，
// 放几份假凭据文件（做法同 T-101 的 scripts/auto-import-shot.js），再按第七节六步打日志、
// 每个 tab 截一张图到 out/。不读取、不打印任何真实凭据。
//
// 第 6 步「关窗回归」原样 require T-097 的 scripts/settings-close-shot.js：它自带四步并 app.quit。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PREFIX = 'T-102 settings-redesign';
const KEYS_HINT = 'AIPET_T102_KEYS';
const DATA_ENV = 'AIPET_T102_DATA';
const RESULT_ENV = 'AIPET_T102_RESULT';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(predicate, timeoutMs, intervalMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await sleep(intervalMs || 250);
  }
  return null;
}

function record(file, pass, name, detail) {
  const line = [pass ? 'PASS' : 'FAIL', name, detail == null ? '' : String(detail)].join(' | ');
  try { fs.appendFileSync(file, line + '\n'); } catch (_) { /* 结果文件写不进去由驱动兜底 */ }
}
function readResults(file) {
  try { return fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).filter(Boolean); } catch (_) { return []; }
}
function readConfig(dataDir) {
  try { return JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8').replace(/^\uFEFF/, '')); } catch (_) { return null; }
}

// 末尾总检查：证明全程只碰过本脚本的假 Key 与假用户目录。只报类型/状态，不打印任何 Key 或路径。
function auditConfig(cfg, fakeKeys, realHome, fakeHome, emit) {
  const providers = (cfg && Array.isArray(cfg.providers)) ? cfg.providers.filter((p) => p && typeof p === 'object') : [];
  emit(!!cfg, 'audit-config-readable', cfg ? 'config.json 可读' : 'config.json 读不到');

  const foreignKeys = providers.filter((p) => p.apiKey && !fakeKeys.includes(String(p.apiKey)));
  emit(foreignKeys.length === 0, 'audit-keys-only-fake',
    foreignKeys.length === 0 ? '全部 apiKey 都属于本脚本假 Key 集合' : '有 ' + foreignKeys.length + ' 个账号的 apiKey 不在假 Key 集合里');

  // 出厂配置自带停用的 moonshot/minimax 模板；本脚本没有造过这两类的假文件，
  // 所以它们只能是空白停用模板，不能带凭据或被启用（带真实 Key 的补种会在这里暴露）。
  const seeded = providers.filter((p) => (p.type === 'moonshot' || p.type === 'minimax')
    && (p.enabled === true || !!p.apiKey || !!p.accessToken));
  emit(seeded.length === 0, 'audit-no-real-provider-types',
    seeded.length === 0 ? 'moonshot/minimax 只有出厂停用模板' : '出现带凭据或已启用的 ' + [...new Set(seeded.map((p) => p.type))].join(',') + ' 账号');

  const pathFields = ['credentialsPath', 'codexHome', 'dbPath', 'agentDir'];
  const real = String(realHome || '').toLowerCase();
  const fake = String(fakeHome || '').toLowerCase();
  const leaked = [];
  for (const p of providers) {
    for (const field of pathFields) {
      const value = p[field];
      const lower = typeof value === 'string' ? value.toLowerCase() : '';
      // 临时假目录本身就在真实用户目录的 Temp 下：先排除假目录，再看是否仍落在真实主目录。
      if (lower && real && lower.startsWith(real) && !(fake && lower.startsWith(fake))) {
        leaked.push(String(p.id || p.type || '?') + '.' + field);
      }
    }
  }
  emit(!!realHome && leaked.length === 0, 'audit-paths-not-real-home',
    !realHome ? '没有传入真实主目录，无法审计' : (leaked.length ? '落在真实主目录的字段：' + leaked.join(',') : '没有落在真实主目录的路径字段'));
}

// ---------- 进程内：六步 ----------
async function runPhase(ctx) {
  const dataDir = process.env[DATA_ENV];
  const resultFile = process.env[RESULT_ENV];
  const fakeKeys = (() => { try { return JSON.parse(process.env[KEYS_HINT] || '[]'); } catch (_) { return []; } })();
  const { app, log, settingsWin, openSettings } = ctx;
  const emit = (pass, name, detail) => {
    record(resultFile, pass, name, detail);
    log(PREFIX, pass ? 'PASS' : 'FAIL', name, detail == null ? '' : String(detail));
  };
  const win = () => settingsWin();
  const js = async (code) => {
    const w = win();
    if (!w || w.isDestroyed()) throw new Error('设置窗口不存在或已销毁');
    return w.webContents.executeJavaScript(code, true);
  };
  const shot = async (file) => {
    const w = win();
    if (w && !w.isDestroyed()) await ctx.capture(w, file);
  };

  try {
    openSettings('tools');
    const w = await waitFor(() => {
      const x = win();
      return x && !x.isDestroyed() && !x.webContents.isLoadingMainFrame() ? x : null;
    }, 30000, 200);
    if (!w) { emit(false, 'step1-window', '设置窗口未打开'); require('./settings-close-shot.js')(ctx); return; }
    await waitFor(async () => {
      try { return await js("typeof window.pet === 'object' && typeof window.pet.invoke === 'function'"); } catch (_) { return false; }
    }, 20000, 200);
    // 等首屏渲染（导航/分组都来自静态 HTML，但要等首启向导判定不弹）
    await sleep(1200);

    // ---- 第 1 步：导航 ----
    const nav = await js(`(() => ({
      labels: [...document.querySelectorAll('.nav-label')].map((e) => e.textContent),
      tabs: [...document.querySelectorAll('#nav a')].map((a) => a.dataset.tab),
      hasActivity: !!document.getElementById('tab-activity'),
      hasLaunch: !!document.getElementById('tab-launch'),
    }))()`);
    emit(JSON.stringify(nav.labels) === JSON.stringify(['桌宠', '连接', '提醒', '扩展']), 'step1-nav-groups', '分组=' + nav.labels.join('/'));
    const want = ['appearance', 'general', 'import', 'providers', 'tools', 'notify', 'notifications', 'components', 'about'];
    emit(want.every((id) => nav.tabs.includes(id)), 'step1-tabs-present', 'tabs=' + nav.tabs.join(','));
    emit(!nav.hasActivity && !nav.hasLaunch, 'step1-old-tabs-removed', 'tab-activity / tab-launch 不再是独立 tab');
    await shot('out/settings-redesign-1-nav.png');

    // ---- 第 2 步：旧地址 #activity / #launch ----
    openSettings('activity');
    await sleep(500);
    const act = await js(`(() => ({ active: (document.querySelector('.tab:not(.hidden)') || {}).id, fold: !!(document.getElementById('install-location') || {}).open }))()`);
    emit(act.active === 'tab-tools' && act.fold === true, 'step2-activity-alias', JSON.stringify(act));
    openSettings('launch');
    await sleep(500);
    const lau = await js(`(() => ({ active: (document.querySelector('.tab:not(.hidden)') || {}).id, fold: !!(document.getElementById('launch-way') || {}).open }))()`);
    emit(lau.active === 'tab-tools' && lau.fold === true, 'step2-launch-alias', JSON.stringify(lau));
    await shot('out/settings-redesign-2-tools.png');

    // ---- 第 3 步：一键导入 ----
    openSettings('import');
    const imp = await waitFor(async () => {
      try { return await js("(() => { const s = document.getElementById('import-status'); return s && s.textContent && s.textContent !== '正在读取本机配置…' ? s.textContent : ''; })()"); } catch (_) { return ''; }
    }, 30000, 300);
    emit(!!imp, 'step3-import-summary-loaded', imp || '没有读到 import 摘要');
    const before = await js(`(() => ({
      accounts: [...document.querySelectorAll('#import-accounts .import-row')].map((r) => ({
        name: (r.querySelector('.import-name') || {}).textContent || '',
        method: (r.querySelector('.import-method') || {}).textContent || '',
        action: (r.querySelector('.import-action') || {}).textContent || '',
      })),
      status: (document.getElementById('import-status') || {}).textContent || '',
      hasImportAll: !document.getElementById('import-all').classList.contains('hidden'),
    }))()`);
    // 按内容断言：本脚本用假文件造了 DeepSeek / Codex / Gemini 登录与 Claude 中转（newapi）。
    const requiredTypes = ['deepseek', 'codex', 'gemini', 'newapi'];
    const enabledFor = (config, type) => !!(config && Array.isArray(config.providers)
      && config.providers.some((p) => p && p.type === type && p.enabled === true));
    const allRequiredEnabled = (config) => requiredTypes.every((type) => enabledFor(config, type));
    emit(['DeepSeek', 'Codex', 'Gemini'].every((name) => before.accounts.some((a) => a.name.includes(name))),
      'step3-accounts-listed', before.accounts.map((a) => a.name).join('/'));
    emit(before.accounts.every((a) => a.method && a.method.length > 0), 'step3-each-has-import-method', '每项都有导入方式');
    emit(before.hasImportAll, 'step3-import-all-visible', '有可导入项时出现「导入全部并保存」');
    if (before.hasImportAll) {
      await js("document.getElementById('import-all').click()");
      await waitFor(() => allRequiredEnabled(readConfig(dataDir)), 20000, 300);
      const cfg = readConfig(dataDir);
      const enabledTypes = new Set((cfg && cfg.providers || []).filter((p) => p && p.enabled).map((p) => p.type));
      const facts = requiredTypes.map((type) => type + '=' + (enabledFor(cfg, type) ? 'on' : 'off')).join('/');
      emit(allRequiredEnabled(cfg), 'step3-config-written', '导入后的账号状态：' + facts);
      emit(['deepseek', 'codex', 'gemini', 'newapi'].every((t) => enabledTypes.has(t)), 'step3-states-connected', '导入的账号已启用：' + [...enabledTypes].join('/'));
      await waitFor(async () => {
        try { return await js("[...document.querySelectorAll('#import-accounts .import-action')].some((e) => e.textContent.includes('已连接'))"); } catch (_) { return false; }
      }, 20000, 300);
      const afterAction = await js("[...document.querySelectorAll('#import-accounts .import-action')].map((e) => e.textContent).join(' | ')");
      emit(/已连接/.test(afterAction), 'step3-states-shown-connected', afterAction);
    } else {
      emit(false, 'step3-config-written', '没有可导入项，无法验证写盘');
    }
    await shot('out/settings-redesign-3-import.png');

    // ---- 第 4 步：账号与额度 ----
    openSettings('providers');
    await sleep(500);
    const types = await js(`(() => [...document.querySelectorAll('#add-type option')].map((o) => o.value))()`);
    const methods = {};
    for (const t of types) {
      const m = await js(`(() => { const s = document.getElementById('add-type'); s.value = ${JSON.stringify(t)}; s.dispatchEvent(new Event('change', { bubbles: true })); return (document.getElementById('import-method') || {}).textContent || ''; })()`);
      methods[t] = m;
    }
    emit(types.length > 0 && Object.values(methods).every((m) => m && m.length > 0), 'step4-import-method-line', '类型数=' + types.length + ' 缺=' + types.filter((t) => !methods[t]).join(','));
    const hasScan = await js("document.body.textContent.includes('扫描本机凭据')");
    emit(!hasScan, 'step4-no-scan-button', hasScan ? '页面上仍有「扫描本机凭据」' : '已移除「扫描本机凭据」');
    await shot('out/settings-redesign-4-providers.png');

    // ---- 第 5 步：扩展组件 + 打开 Agent 架构图 ----
    openSettings('components');
    await sleep(500);
    const btnVisible = await js(`(() => { const b = document.getElementById('open-agent-map'); return !!(b && !b.classList.contains('hidden')); })()`);
    emit(btnVisible, 'step5-open-agent-map-visible', btnVisible ? 'PM 可用，出现「打开 Agent 架构图」' : '按钮被隐藏（PM 不可用）');
    if (btnVisible) {
      await js("document.getElementById('open-agent-map').click()");
      await sleep(1200);
      const { BrowserWindow } = require('electron');
      const wins = BrowserWindow.getAllWindows();
      const map = wins.find((x) => x && !x.isDestroyed() && String(x.webContents.getURL() || '').includes('agentmap.html'));
      emit(!!map, 'step5-agent-map-opened', map ? '架构窗口已打开' : '点击后没有架构窗口');
      wins.forEach((x) => { if (x && !x.isDestroyed() && String(x.webContents.getURL() || '').includes('agentmap.html')) x.close(); });
    }
    await shot('out/settings-redesign-5-components.png');
  } catch (e) {
    emit(false, 'steps-exception', (e && e.stack) || String(e));
  }

  // ---- 末尾总检查：只碰过本脚本的假凭据与假用户目录 ----
  try {
    auditConfig(readConfig(dataDir), fakeKeys, process.env.AIPET_T102_REAL_HOME || '', process.env.USERPROFILE || '', emit);
  } catch (e) {
    emit(false, 'audit-exception', (e && e.message) || String(e));
  }

  // ---- 第 6 步：关窗回归（原样再跑 T-097 脚本，它会自己 app.quit）----
  require('./settings-close-shot.js')(ctx);
}

// ---------- 普通 Node：驱动一次 Electron ----------
function electronBinary() {
  const resolved = require('electron');
  if (typeof resolved === 'string' && resolved) return resolved;
  throw new Error('找不到 Electron 可执行文件（请先在仓库根安装开发依赖）');
}

function residualElectron(dataDir) {
  try {
    const pattern = String(dataDir).replace(/'/g, "''");
    const out = execFileSync('powershell.exe', ['-NoProfile', '-Command',
      "Get-CimInstance Win32_Process -Filter \"Name='electron.exe'\" | Where-Object { $_.CommandLine -like '*" + pattern + "*' } | ForEach-Object { $_.ProcessId }",
    ], { encoding: 'utf8', timeout: 20000, windowsHide: true });
    return out.split(/\s+/).filter(Boolean);
  } catch (_) { return null; }
}

async function runDriver() {
  const started = Date.now();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-t102-'));
  const fakeHome = path.join(root, 'home');
  const roaming = path.join(fakeHome, 'AppData', 'Roaming');
  const dataDir = path.join(root, 'data');
  const fakeKeys = [
    'sk-t102-deepseek-0000000000000000',       // 0 假 DeepSeek Key
    'sk-t102-relay-token-000000000000000',     // 1 假中转站 token
    'https://relay.t102.invalid',              // 2 假中转站地址
  ];
  const log = (...a) => console.log(PREFIX, ...a);
  const resultFile = path.join(root, 'results.txt');
  const env = Object.assign({}, process.env, {
    USERPROFILE: fakeHome,
    APPDATA: roaming,
    [DATA_ENV]: dataDir,
    [RESULT_ENV]: resultFile,
    [KEYS_HINT]: JSON.stringify(fakeKeys),
    // 审计用：驱动进程的 USERPROFILE 还是真实主目录（子进程的已被改成假目录）。
    AIPET_T102_REAL_HOME: process.env.USERPROFILE || os.homedir(),
  });
  delete env.DEEPSEEK_API_KEY;
  delete env.GEMINI_API_KEY;
  delete env.GOOGLE_API_KEY;

  const cleanup = () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) { /* 目录被占用时下次清理 */ } };
  const fail = (message) => { log('FATAL', message); cleanup(); process.exitCode = 1; };

  try {
    fs.mkdirSync(path.join(fakeHome, '.codex', 'big-fish-pet'), { recursive: true });
    fs.mkdirSync(path.join(fakeHome, '.claude'), { recursive: true });
    fs.mkdirSync(path.join(fakeHome, '.gemini'), { recursive: true });
    fs.mkdirSync(path.join(roaming, 'npm', 'node_modules', 'project-team-pm', 'bin'), { recursive: true });
    fs.mkdirSync(path.join(ROOT, 'out'), { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(fakeHome, '.codex', 'big-fish-pet', 'deepseek-credentials.json'), JSON.stringify({ apiKey: fakeKeys[0] }));
    fs.writeFileSync(path.join(fakeHome, '.codex', 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'fixture-login-marker' }));
    fs.writeFileSync(path.join(fakeHome, '.claude', 'settings.json'), JSON.stringify({ env: { ANTHROPIC_BASE_URL: fakeKeys[2], ANTHROPIC_AUTH_TOKEN: fakeKeys[1] } }));
    fs.writeFileSync(path.join(fakeHome, '.gemini', 'oauth_creds.json'), '{}');
    fs.writeFileSync(path.join(roaming, 'npm', 'node_modules', 'project-team-pm', 'bin', 'team.mjs'), '// fixture pm cli\n');
    // 非首次启动：不让首次自动导入抢先吃掉假凭据（本脚本测的是设置页的一键导入）。
    fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({ components: { pm: true }, setupWizardDone: true, setupGuideSeen: true }));

    const child = spawn(electronBinary(), [ROOT, '--data-dir=' + dataDir], {
      env: Object.assign({}, env, { AIPET_DEBUG_SCRIPT: __filename }),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += String(chunk); });
    child.stderr.on('data', (chunk) => { output += String(chunk); });
    const code = await new Promise((resolve) => {
      const timer = setTimeout(() => { try { child.kill(); } catch (_) { /* 已退出 */ } resolve('timeout'); }, 240000);
      child.on('error', (e) => { clearTimeout(timer); log('SPAWN-ERROR', (e && e.stack) || String(e)); resolve('spawn-error'); });
      child.on('exit', (c) => { clearTimeout(timer); resolve(c); });
    });

    for (const line of readResults(resultFile)) log(line);
    const closeLines = output.split(/\r?\n/).filter((l) => l.includes('close-shot'));
    for (const line of closeLines.slice(-12)) log('close-shot', line);
    const myFail = readResults(resultFile).some((l) => l.startsWith('FAIL'));
    const closeFail = closeLines.some((l) => l.includes(' close-shot FAIL') || /close-shot FAIL/.test(l));
    const closeSteps = closeLines.filter((l) => /step[1-4]/.test(l) && /PASS/.test(l)).length;
    log('SUMMARY', code === 0 && !myFail && !closeFail && closeSteps >= 4 ? 'ALL PASS' : 'FAIL',
      'exit=' + code + ' myFail=' + myFail + ' closeFail=' + closeFail + ' closePass=' + closeSteps + ' 耗时 ' + Math.round((Date.now() - started) / 1000) + 's');

    const leftovers = residualElectron(dataDir);
    if (leftovers === null) log('step4-scan', 'WARN', '进程枚举不可用');
    else log('step4-scan', leftovers.length === 0 ? 'PASS' : 'FAIL', leftovers.length === 0 ? '没有残留 electron 进程' : '残留 PID ' + leftovers.join(','));

    cleanup();
    if (code !== 0 || myFail || closeFail || closeSteps < 4 || (leftovers && leftovers.length)) process.exitCode = 1;
  } catch (e) {
    cleanup();
    log('FATAL', (e && e.stack) || String(e));
    process.exitCode = 1;
  }
}

if (process.versions.electron) module.exports = (ctx) => runPhase(ctx);
else if (require.main === module) runDriver();
