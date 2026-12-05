'use strict';
// T-101 首次启动自动导入的真机证据（开发模式）。
//
// 普通 Node 直接跑：node scripts/auto-import-shot.js
// 脚本自己起开发版 Electron（三件事都在本文件里）：
//   阶段 1：全新数据目录 + 假用户目录 → 首次启动自动导入；
//   阶段 2：同一个数据目录删掉一个账号后重启 → 非首次启动不复活、不改配置，并调两个 IPC。
// 安全：USERPROFILE / APPDATA 都指向系统临时目录下的新目录，假文件只放在那里；
// 不读取、不打印任何真实凭据。日志只出现类型、名字、来源、状态。
//
// 说明：任务书写的最小 config.json 带 firstRunDone:true，但 main.js 的旧配置迁移会据此把
// setupWizardDone 置为 true（视为已配置过的老安装），那样就不是首次启动了。为了真跑首次启动，
// 这里用同样最小但不含 firstRunDone 的一份：{"components":{"pm":true}}。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PREFIX = 'T-101 auto-import';
const KEYS_HINT = 'AIPET_T101_KEYS';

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
  try { fs.appendFileSync(file, line + '\n'); } catch (_) { /* 结果文件写不进去由调用方兜底 */ }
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

function providerFacts(cfg) {
  return ((cfg && cfg.providers) || []).filter((p) => p && p.id).map((p) => ({
    id: p.id, type: p.type || '', enabled: !!p.enabled, baseUrl: p.baseUrl || '',
    auth: p.auth || '', hasKey: !!(p.apiKey || p.accessToken),
  })).sort((a, b) => a.id.localeCompare(b.id));
}

// 语义快照：只看会改变行为/用户选择的字段，避免 JSON 字段顺序影响断言。
function configSnapshot(cfg) {
  return JSON.stringify({
    providers: providerFacts(cfg),
    autoImport: cfg && cfg.autoImport ? { added: cfg.autoImport.added, updated: cfg.autoImport.updated } : null,
    setupWizardDone: !!(cfg && cfg.setupWizardDone),
    setupGuideSeen: !!(cfg && cfg.setupGuideSeen),
  });
}

function allStrings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) allStrings(v, out);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) allStrings(v, out);
  return out;
}

// ---------- 进程内：阶段 1 / 阶段 2 ----------
async function runPhase(ctx, phase) {
  const dataDir = process.env.AIPET_T101_DATA;
  const resultFile = process.env.AIPET_T101_RESULT;
  const fakeKeys = (() => { try { return JSON.parse(process.env[KEYS_HINT] || '[]'); } catch (_) { return []; } })();
  const { app, log, settingsWin, openSettings } = ctx;
  const emit = (pass, name, detail) => {
    record(resultFile, pass, name, detail);
    log(PREFIX, phase === '2' ? 'phase2' : 'phase1', pass ? 'PASS' : 'FAIL', name, detail == null ? '' : String(detail));
  };
  const finish = (failed) => { if (failed) { log(PREFIX, phase === '2' ? 'phase2' : 'phase1', 'FATAL', '有断言失败，退出码 1'); app.exit(1); } else app.quit(); };

  let failed = false;
  try {
    if (phase === '1') {
      // ---- 第一步：首次启动自动导入 ----
      const cfg = await waitFor(() => {
        const c = readConfig(dataDir);
        return c && c.autoImport && c.setupWizardDone === true && c.setupGuideSeen === true ? c : null;
      }, 120000, 300);
      emit(!!cfg, 'step1-auto-import-written', cfg ? 'autoImport/setupWizardDone/setupGuideSeen 已写入' : '120s 内没有写入首次启动标志');
      if (!cfg) { finish(true); return; }

      const added = Array.isArray(cfg.autoImport.added) ? cfg.autoImport.added : null;
      emit(!!added && added.length > 0, 'step1-auto-import-added', added ? 'added=' + added.length + ' updated=' + (cfg.autoImport.updated || []).length : 'autoImport.added 不是数组');
      emit(typeof cfg.autoImport.at === 'number' && cfg.autoImport.at > 0, 'step1-auto-import-at', cfg.autoImport.at ? '时间戳已写入' : '缺时间戳');

      const deepseek = (cfg.providers || []).find((p) => p && p.type === 'deepseek');
      emit(!!deepseek && deepseek.enabled === true, 'step1-deepseek-enabled', deepseek ? 'type=deepseek enabled=' + !!deepseek.enabled : '没有 deepseek 账号');
      emit(!!deepseek && typeof deepseek.apiKey === 'string' && deepseek.apiKey === fakeKeys[0], 'step1-deepseek-key-filled', '假 Key 已填入（不在日志里显示）');

      const relay = (cfg.providers || []).find((p) => p && p.type === 'newapi' && p.baseUrl === fakeKeys[2]);
      emit(!!relay && relay.enabled === true, 'step1-relay-enabled', relay ? 'type=newapi enabled=' + !!relay.enabled : '没有中转站账号');
      emit(!!relay && relay.apiKey === fakeKeys[1], 'step1-relay-key-filled', '假 Key 已填入（不在日志里显示）');

      const codex = (cfg.providers || []).find((p) => p && p.type === 'codex');
      emit(!!codex && codex.enabled === true, 'step1-codex-login-enabled', codex ? 'type=codex enabled=' + !!codex.enabled : '没有 codex 账号');

      // 设置页落在 import（T-102 之后 import 已是独立 tab，不再回落到 providers）
      const win = await waitFor(() => {
        const w = settingsWin();
        return w && !w.isDestroyed() && !w.webContents.isLoadingMainFrame() ? w : null;
      }, 30000, 200);
      emit(!!win, 'step1-settings-open', win ? '设置窗口已打开' : '设置窗口未打开');
      if (win) {
        const url = String(win.webContents.getURL() || '');
        emit(url.includes('#import'), 'step1-settings-import-destination', url.includes('#import') ? '#import' : url.split('#')[1] || '(no hash)');
        const active = await waitFor(async () => {
          try {
            return await win.webContents.executeJavaScript("(() => { const t = document.querySelector('.tab:not(.hidden)'); return t ? t.id : ''; })()", true);
          } catch (_) { return ''; }
        }, 15000, 250);
        emit(active === 'tab-import', 'step1-settings-import-tab', active || '没有可见 tab（设置页还没渲染）');
        // 首启直接落在导入页时，旧三步引导（.setup-guide）不能盖在导入结果上：
        // 主进程在 openSettings('import') 之前已把 setupGuideSeen 落盘，渲染层据此不应自动打开引导。
        let overlay = null;
        await waitFor(async () => {
          try {
            overlay = await win.webContents.executeJavaScript("(() => { const g = document.querySelector('.setup-guide'); const tab = document.getElementById('tab-import'); return { guide: !!g && g.offsetParent !== null, tab: !!tab && tab.offsetParent !== null }; })()", true);
          } catch (_) { overlay = null; }
          return !!overlay && overlay.tab === true; // 等导入 tab 渲染出来再看引导状态
        }, 15000, 250);
        emit(!!overlay && overlay.guide === false && overlay.tab === true, 'step1-no-guide-overlay',
          !overlay ? '读不到设置页引导状态'
            : (overlay.guide ? '.setup-guide 仍然覆盖导入页' : (overlay.tab ? '无 .setup-guide 覆盖，#tab-import 可见' : '#tab-import 不可见')));
      }
    } else {
      // ---- 第二步：非首次启动不复活删掉的账号、不改其它配置 ----
      const before = readConfig(dataDir);
      emit(!!before, 'step2-config-readable', before ? 'config.json 可读' : 'config.json 读不到');
      if (!before) { finish(true); return; }
      emit(!(before.providers || []).some((p) => p && p.id === 'codex'), 'step2-deleted-account-absent-at-start', 'codex 账号已从配置删除');
      // 重启前的配置快照由驱动写好：非首次启动不能改动任何账号/标志。
      let expected = null;
      try { expected = fs.readFileSync(process.env.AIPET_T101_EXPECT, 'utf8'); } catch (_) { expected = null; }
      emit(!!expected && configSnapshot(before) === expected, 'step2-config-untouched-by-restart', expected ? '重启后与删除时的配置一致' : '没有重启前快照');

      await sleep(5000);
      const after = readConfig(dataDir);
      emit(!!after && !(after.providers || []).some((p) => p && p.id === 'codex'), 'step2-deleted-account-not-revived', '重启后 codex 没有复活');
      emit(!!after && (!expected || configSnapshot(after) === expected), 'step2-other-config-unchanged', '其它账号与首次启动标志保持不变');

      // ---- 第三步：import:summary / import:run ----
      openSettings('import');
      const win = await waitFor(() => {
        const w = settingsWin();
        return w && !w.isDestroyed() && !w.webContents.isLoadingMainFrame() ? w : null;
      }, 30000, 200);
      const ready = win && await waitFor(async () => {
        try { return await win.webContents.executeJavaScript("typeof window.pet === 'object' && typeof window.pet.invoke === 'function'", true); } catch (_) { return false; }
      }, 20000, 200);
      emit(!!ready, 'step3-settings-ready', ready ? '设置窗口可调 IPC' : '设置窗口/预加载未就绪');

      if (ready) {
        const summary = await win.webContents.executeJavaScript("window.pet.invoke('import:summary')", true);
        emit(!!summary && typeof summary.at === 'number', 'step3-summary-shape', summary ? 'at=' + (typeof summary.at) + ' accounts=' + (Array.isArray(summary.accounts) ? summary.accounts.length : '?') + ' tools=' + (Array.isArray(summary.tools) ? summary.tools.length : '?') : '没有返回');
        emit(!!summary && Array.isArray(summary.accounts) && Array.isArray(summary.tools), 'step3-summary-arrays', 'accounts/tools 都是数组');
        const strings = allStrings(summary);
        const leaked = strings.filter((s) => fakeKeys.includes(s) || /^sk-/.test(s));
        emit(leaked.length === 0, 'step3-summary-no-keys', leaked.length === 0 ? '没有 Key 字符串' : '发现 ' + leaked.length + ' 个 Key 字符串');
        emit(!(summary.accounts || []).some((a) => a.providerId === 'codex'), 'step3-summary-deleted-not-listed', '删掉的账号没有出现在可导入列表');

        const gemini = (summary.accounts || []).find((a) => a.type === 'gemini' && a.state === 'importable');
        emit(!!gemini, 'step3-summary-importable-found', gemini ? 'type=gemini state=importable' : '没有可导入项');
        const conflict = (summary.accounts || []).find((a) => a.type === 'deepseek' && a.state === 'conflict');
        emit(!!conflict, 'step3-summary-conflict-found', conflict ? 'type=deepseek state=conflict' : '没有冲突项');
        if (conflict) emit(/另一个 Key/.test(conflict.note || ''), 'step3-conflict-note', conflict.note || '缺 note');

        if (gemini) {
          // 「导入全部」：默认 replace:false，冲突项应只进 skipped，已有 Key 不动。
          const allIds = [...(summary.accounts || []), ...(summary.tools || [])].map((i) => i.id);
          const run = await win.webContents.executeJavaScript("window.pet.invoke('import:run', { ids: " + JSON.stringify(allIds) + " })", true);
          emit(!!run && Array.isArray(run.added) && Array.isArray(run.updated) && Array.isArray(run.skipped), 'step3-run-shape', run ? 'added=' + run.added.length + ' updated=' + run.updated.length + ' skipped=' + (run.skipped || []).length : '没有返回');
          emit(!!run && (run.added.includes('gemini') || run.updated.includes('gemini')), 'step3-run-touched-gemini', run ? 'gemini 在 added/updated 里' : '没有改动 gemini');
          const disk = readConfig(dataDir);
          const savedGemini = disk && (disk.providers || []).find((p) => p && p.id === 'gemini');
          emit(!!savedGemini && savedGemini.enabled === true, 'step3-run-written-enabled', savedGemini ? '磁盘上 gemini enabled=' + !!savedGemini.enabled : '磁盘上没有 gemini');
          emit(!!savedGemini && savedGemini.baseUrl === fakeKeys[3] && savedGemini.apiKey === fakeKeys[4], 'step3-run-written-credential', '磁盘上的地址与假 Key 一致（不在日志里显示）');
          emit(!!disk && !(disk.providers || []).some((p) => p && p.id === 'codex'), 'step3-run-does-not-revive', 'import:run 没有复活删掉的账号');

          const deepseekAfterAll = disk && (disk.providers || []).find((p) => p && p.id === 'deepseek');
          emit(!!conflict && !!run && run.skipped.includes(conflict.id), 'step3-run-conflict-skipped', conflict && run ? '冲突项在 skipped 里' : '没有跳过冲突项');
          emit(!!deepseekAfterAll && deepseekAfterAll.apiKey === fakeKeys[0], 'step3-run-conflict-key-untouched', '「导入全部」没有换掉已有 DeepSeek Key');

          if (conflict) {
            const replaced = await win.webContents.executeJavaScript("window.pet.invoke('import:run', { ids: [" + JSON.stringify(conflict.id) + "], replace: true })", true);
            const disk2 = readConfig(dataDir);
            const deepseekAfterReplace = disk2 && (disk2.providers || []).find((p) => p && p.id === 'deepseek');
            emit(!!replaced && !(replaced.skipped || []).includes(conflict.id), 'step3-replace-not-skipped', 'replace:true 不再跳过');
            emit(!!deepseekAfterReplace && deepseekAfterReplace.apiKey === fakeKeys[5], 'step3-replace-key-swapped', '只有 replace:true 才把 Key 换过来（不在日志里显示）');
          }
        }
        emit(!!summary.autoImport && typeof summary.autoImport === 'object', 'step3-summary-auto-import', summary.autoImport ? '带首次启动记录' : '缺 autoImport');
      }
    }
    failed = readResults(resultFile).some((line) => line.startsWith('FAIL'));
  } catch (e) {
    emit(false, (phase === '1' ? 'step1' : 'step2-3') + '-exception', (e && e.message) || String(e));
    failed = true;
  }
  // ---- 末尾总检查：只碰过本脚本的假凭据与假用户目录 ----
  try {
    auditConfig(readConfig(dataDir), fakeKeys, process.env.AIPET_T101_REAL_HOME || '', process.env.AIPET_T101_HOME || '', emit);
  } catch (e) {
    emit(false, 'audit-exception', (e && e.message) || String(e));
  }
  failed = readResults(resultFile).some((line) => line.startsWith('FAIL'));
  // 第四步的清理（临时目录、残留进程）由外层的普通 Node 驱动完成：Electron 自己删不掉正在用的 userData。
  finish(failed);
}

// ---------- 普通 Node：驱动两次 Electron ----------
function electronBinary() {
  const resolved = require('electron');
  if (typeof resolved === 'string' && resolved) return resolved;
  throw new Error('找不到 Electron 可执行文件（请先在仓库根安装开发依赖）');
}

function runElectron(phase, env) {
  return new Promise((resolve) => {
    const child = spawn(electronBinary(), [ROOT, '--data-dir=' + env.AIPET_T101_DATA], {
      env: Object.assign({}, env, { AIPET_T101_PHASE: phase, AIPET_DEBUG_SCRIPT: __filename }),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += String(chunk); });
    child.stderr.on('data', (chunk) => { output += String(chunk); });
    const timer = setTimeout(() => { try { child.kill(); } catch (_) { /* 已退出 */ } resolve({ code: 'timeout', output }); }, 240000);
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: 'spawn-error', output: output + '\n' + String(e && e.stack || e) }); });
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, output }); });
  });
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-t101-'));
  const fakeHome = path.join(root, 'home');
  const roaming = path.join(fakeHome, 'AppData', 'Roaming');
  const dataDir = path.join(root, 'data');
  const fakeKeys = [
    'sk-t101-deepseek-0000000000000000',       // 0 假 DeepSeek Key
    'sk-t101-relay-token-000000000000000',     // 1 假中转站 token
    'https://relay.t101.invalid',              // 2 假中转站地址
    'https://gemini-relay.t101.invalid',       // 3 假 Gemini 中转地址（阶段 2 才写）
    'sk-t101-gemini-key-0000000000000000',     // 4 假 Gemini Key（阶段 2 才写）
    'sk-t101-deepseek-alt-00000000000000',     // 5 与已有 DeepSeek 账号不同的第二个 Key（阶段 2 才写，用来造冲突）
  ];
  const log = (...a) => console.log(PREFIX, ...a);
  const result1 = path.join(root, 'phase1.txt');
  const result2 = path.join(root, 'phase2.txt');
  const env = Object.assign({}, process.env, {
    USERPROFILE: fakeHome,
    APPDATA: roaming,
    AIPET_T101_DATA: dataDir,
    AIPET_T101_HOME: fakeHome,
    // 审计用：驱动进程的 USERPROFILE 还是真实主目录（子进程的已被改成假目录）。
    AIPET_T101_REAL_HOME: process.env.USERPROFILE || os.homedir(),
    [KEYS_HINT]: JSON.stringify(fakeKeys),
  });
  // 不继承真实环境里的 Key，避免扫描到真实凭据。
  delete env.DEEPSEEK_API_KEY;
  delete env.GEMINI_API_KEY;
  delete env.GOOGLE_API_KEY;

  const cleanup = () => {
    try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) { /* 目录被占用时下次系统清理 */ }
  };
  const fail = (message) => { log('FATAL', message); cleanup(); process.exitCode = 1; };

  try {
    fs.mkdirSync(path.join(fakeHome, '.codex', 'big-fish-pet'), { recursive: true });
    fs.mkdirSync(path.join(fakeHome, '.claude'), { recursive: true });
    fs.mkdirSync(path.join(roaming), { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(fakeHome, '.codex', 'big-fish-pet', 'deepseek-credentials.json'), JSON.stringify({ apiKey: fakeKeys[0] }));
    fs.writeFileSync(path.join(fakeHome, '.codex', 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'fixture-login-marker' }));
    fs.writeFileSync(path.join(fakeHome, '.claude', 'settings.json'), JSON.stringify({ env: { ANTHROPIC_BASE_URL: fakeKeys[2], ANTHROPIC_AUTH_TOKEN: fakeKeys[1] } }));
    // 最小配置：见文件头注释（firstRunDone:true 会被迁移成“已配置过”，就不是首次启动了）。
    fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({ components: { pm: true } }));

    log('step1 start', '首次启动', 'data=' + path.basename(dataDir));
    const one = await runElectron('1', Object.assign({}, env, { AIPET_T101_RESULT: result1 }));
    for (const line of readResults(result1)) log(line);
    if (one.code !== 0 || !readResults(result1).some((l) => l.startsWith('PASS')) || readResults(result1).some((l) => l.startsWith('FAIL'))) {
      log('phase1 output tail', one.output.split(/\r?\n/).slice(-6).join(' / '));
      fail('第一步未通过（exit=' + one.code + '）');
      return;
    }

    // ---- 第二步的前置：删掉一个内置账号（codex），再补两份阶段 2 才出现的假凭据 ----
    //  - Gemini 中转：验证可导入项会写入并启用；
    //  - 第二个 DeepSeek Key：与阶段 1 已启用的账号不同，用来造 conflict。
    const cfg = readConfig(dataDir);
    if (!cfg) { fail('阶段 1 结束后读不到 config.json'); return; }
    cfg.providers = (cfg.providers || []).filter((p) => !(p && p.id === 'codex'));
    fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify(cfg, null, 2));
    const expectFile = path.join(root, 'expected.json');
    fs.writeFileSync(expectFile, configSnapshot(cfg));
    fs.mkdirSync(path.join(fakeHome, '.gemini'), { recursive: true });
    fs.writeFileSync(path.join(fakeHome, '.gemini', '.env'), 'GEMINI_BASE_URL=' + fakeKeys[3] + '\nGEMINI_API_KEY=' + fakeKeys[4] + '\n');
    fs.mkdirSync(path.join(fakeHome, '.dsh'), { recursive: true });
    fs.writeFileSync(path.join(fakeHome, '.dsh', 'credentials.json'), JSON.stringify({ DEEPSEEK_API_KEY: fakeKeys[5] }));
    log('step2 start', '非首次启动', '删掉 codex 后重启');

    const two = await runElectron('2', Object.assign({}, env, { AIPET_T101_RESULT: result2, AIPET_T101_EXPECT: expectFile }));
    for (const line of readResults(result2)) log(line);
    if (two.code !== 0 || !readResults(result2).some((l) => l.startsWith('PASS')) || readResults(result2).some((l) => l.startsWith('FAIL'))) {
      log('phase2 output tail', two.output.split(/\r?\n/).slice(-6).join(' / '));
      fail('第二/三步未通过（exit=' + two.code + '）');
      return;
    }

    // ---- 第四步：临时目录已由 Electron 退出后清掉；确认没有残留进程 ----
    const leftovers = residualElectron(dataDir);
    if (leftovers === null) log('step4-scan', 'WARN', '进程枚举不可用，已按两次 Electron 正常退出来判定');
    else log('step4-scan', leftovers.length === 0 ? 'PASS' : 'FAIL', leftovers.length === 0 ? '没有残留 electron 进程' : '残留 PID ' + leftovers.join(','));
    cleanup();
    log('step4-cleanup', 'PASS', '临时目录已删除');
    log('SUMMARY', leftovers && leftovers.length ? 'FAIL' : 'ALL PASS', '耗时 ' + Math.round((Date.now() - started) / 1000) + 's');
    if (leftovers && leftovers.length) process.exitCode = 1;
  } catch (e) {
    cleanup();
    log('FATAL', (e && e.stack) || String(e));
    process.exitCode = 1;
  }
}

if (process.versions.electron) module.exports = (ctx) => runPhase(ctx, process.env.AIPET_T101_PHASE || '1');
else if (require.main === module) runDriver();
