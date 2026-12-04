'use strict';
// 打开当前角色对应的 agent 工具：桌面应用（已开则不重复开，只置前）、CLI（每次开新终端）、网页
const { spawn, execFile } = require('child_process');
const { shell } = require('electron');
const fs = require('fs');
const path = require('path');
const winsnap = require('./winsnap');
const { toWslPath } = require('../shared/launch');

const HOME = process.env.USERPROFILE || '';
const exists = (p) => { try { return !!p && fs.existsSync(p); } catch (_) { return false; } };

// 内置角色的桌面版：本机搜得到 exe 就开应用，否则开网页
const LOCAL = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local');
const APPS = {
  deepseek: { name: 'DSH Desktop', process: 'DSH Desktop.exe', title: 'DeepSeek Harness|DSH Desktop', url: 'https://chat.deepseek.com', web: 'DeepSeek' },
  zcode: { name: 'ZCode', process: 'ZCode.exe', title: '^ZCode', url: 'https://chat.z.ai', web: 'Z.ai' },
  gemini: { name: 'Gemini 桌面版', process: 'Gemini.exe', title: '^(Google\\s+)?Gemini(\\b|$)', paths: [path.join(LOCAL, 'Google', 'Gemini', 'Gemini.exe')], url: 'https://gemini.google.com', web: 'Gemini' },
  qwen: { name: '千问 PC 端', process: 'qianwen.exe', label: '^(千问|通义千问|通义)$', url: 'https://www.qianwen.com', web: '千问' },
  kimi: { name: 'Kimi', label: '^Kimi(智能助手)?$', url: 'https://www.kimi.com', web: 'Kimi' },
  grok: { name: 'Grok Bot', process: 'Grok Bot.exe', title: '^Grok Bot', url: 'https://grok.com', web: 'Grok' },
  seed: { name: '豆包', process: 'Doubao.exe', label: '^豆包$', url: 'https://www.doubao.com', web: '豆包' },
};

const CLAUDE_APP = { name: 'Claude 桌面版', process: 'Claude.exe', title: '^Claude$', url: 'https://claude.ai', web: 'Claude' };

// Claude：Claude Code 数据在 WSL 里 → WSL 终端；Windows 装了 CLI → 本机终端；否则桌面版 / 网页
function claudeSpec(dirs) {
  const wslDir = dirs.find((d) => /^\\\\wsl(\.localhost|\$)\\/i.test(d) && exists(d));
  if (wslDir) return { kind: 'wsl-cli', label: claudeCliLabel('wsl-cli', !!claudeWinSpec()), distro: wslDir.split('\\')[3] || '', command: 'claude', cwd: '~' };
  return claudeWinSpec() || agentSpec(CLAUDE_APP);
}
// CLI 装在哪都能被认出：npm 全局 / ~/.local/bin / PATH（含 scoop、choco 等装法），不只认固定目录
const cliDirs = () => [path.join(process.env.APPDATA || '', 'npm'), path.join(HOME, '.local', 'bin'), ...(process.env.PATH || '').split(path.delimiter)].map((d) => d.replace(/^"|"$/g, '')).filter(Boolean);
function findCommand(command) {
  if (!/^[\w.-]+$/.test(command)) return null;
  const exts = path.extname(command) ? [''] : ['.exe', '.cmd', '.bat', '.com', ''];
  for (const dir of cliDirs()) for (const ext of exts) { const p = path.join(dir, command + ext); if (exists(p)) return p; }
  return null;
}
// Windows 本机装的 Claude Code CLI（和 WSL 版可以并存）
function claudeCliLabel(kind, dual) {
  return dual ? (kind === 'wsl-cli' ? 'Claude Code (WSL)' : 'Claude Code (Windows)') : 'Claude Code';
}

function claudeWinSpec(dual = false) {
  return findCommand('claude') ? { kind: 'cli', label: claudeCliLabel('cli', dual), command: 'claude' } : null;
}
// VS Code 系编辑器：把文件夹当参数就能打开工作区（已开着也会转给现有实例）
// DSH / ZCode 使用显式开关；WorkBuddy 与编辑器接受目录参数。
const FOLDER_APPS = /^(code|cursor|windsurf|kiro|trae( cn)?|qoder( ide)?|codebuddy|workbuddy|zcode|dsh (?:desktop|next))\.exe$/i;

// 每个角色的默认启动方式；用户可在设置里覆盖（config.launch[characterId]）
function defaults() {
  return {
    ...Object.fromEntries(Object.entries(APPS).map(([id, a]) => [id, agentSpec(a)])),
    codex: { kind: 'store', label: 'Codex', target: 'OpenAI.Codex_2p2nqsd0c76g0!App', match: '^(Codex|ChatGPT)(\\b|$)', process: 'ChatGPT.exe', fallbackUrl: 'https://chatgpt.com/codex' },
    claude: claudeSpec(require('./activity').detectClaudeDirs({})),
    gemini: geminiSpec(),
  };
}
// Gemini：装了 Gemini CLI（任意位置）就开终端，否则桌面版 / 网页
function geminiSpec() {
  return findCommand('gemini') ? { kind: 'cli', label: 'Gemini CLI', command: 'gemini' } : agentSpec(APPS.gemini);
}

const exeNames = (a) => String(a.process || '').split('|').map((x) => x.trim()).filter(Boolean);
const labelKey = (a) => a.label ? '@' + a.label : '';
const found = {}; // exe 小写名 / '@显示名正则' -> 搜到的完整路径
const tried = new Set(); // 本次运行已搜过的名字，搜不到也不重复跑
let pending = Promise.resolve(found); // 正在跑的搜索，后来的调用等它结束

// 一次 PowerShell 找 exe：正在运行的进程 > 卸载注册表 > App Paths > 开始菜单/桌面快捷方式 > 常见安装目录
const FIND_PS = `[Console]::OutputEncoding=[Text.Encoding]::UTF8
$names=@(__NAMES__); $labels=@(__LABELS__); $hits=@{}
function Clean($p){ ($p -replace ',-?\\d+$','').Trim().Trim('"') }
function Add($p){ if(!$p){return}; $p=Clean $p; $n=[IO.Path]::GetFileName($p).ToLower()
  if($names -contains $n -and !$hits[$n] -and (Test-Path -LiteralPath $p)){ $hits[$n]=$p } }
function AddLabel($name,$p){ if(!$name -or !$p){return}; $p=Clean $p; if($p -notmatch '\\.exe$' -or !(Test-Path -LiteralPath $p)){return}
  foreach($l in $labels){ if(!$hits['@'+$l] -and $name -match $l){ $hits['@'+$l]=$p } } }
Get-Process -EA 0 | % { Add $_.Path }
$u='Software\\Microsoft\\Windows\\CurrentVersion'
Get-ItemProperty "HKCU:\\$u\\Uninstall\\*","HKLM:\\$u\\Uninstall\\*","HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*" -EA 0 | % {
  Add $_.DisplayIcon; AddLabel $_.DisplayName $_.DisplayIcon; $l=$_.InstallLocation; if($l){ foreach($n in $names){ Add (Join-Path $l.Trim('"') $n) } } }
Get-ItemProperty "HKCU:\\$u\\App Paths\\*","HKLM:\\$u\\App Paths\\*" -EA 0 | % { Add $_.'(default)' }
$sh=New-Object -ComObject WScript.Shell
Get-ChildItem "$env:APPDATA\\Microsoft\\Windows\\Start Menu","$env:ProgramData\\Microsoft\\Windows\\Start Menu","$env:USERPROFILE\\Desktop","$env:PUBLIC\\Desktop" -Recurse -Filter *.lnk -EA 0 | % { $t=$sh.CreateShortcut($_.FullName).TargetPath; Add $t; AddLabel $_.BaseName $t }
foreach($n in $names){ if(!$hits[$n]){ foreach($d in @("$env:LOCALAPPDATA\\Programs",$env:ProgramFiles,([Environment]::GetEnvironmentVariable('ProgramFiles(x86)')))){ if($d){ Resolve-Path "$d\\$n","$d\\*\\$n" -EA 0 | % { Add $_.Path } } } } }
$hits | ConvertTo-Json -Compress`;

// 后台搜一次，结果进 found；agentSpec 同步读缓存
function discover(agents = [], { force = false } = {}) {
  if (force) { tried.clear(); for (const key of Object.keys(found)) delete found[key]; }
  const all = [...agents, ...Object.values(APPS), CLAUDE_APP, { process: 'Codex.exe|ChatGPT.exe', label: '^(Codex|ChatGPT)$' }];
  const fresh = (xs) => [...new Set(xs)].filter((n) => n && !tried.has(n));
  const names = fresh(all.flatMap(exeNames).map((x) => x.toLowerCase()));
  const labels = fresh(all.map((a) => a.label || ''));
  [...names, ...labels].forEach((n) => tried.add(n));
  if ((!names.length && !labels.length) || process.platform !== 'win32') return pending;
  const q = (xs) => xs.map((n) => `'${n.replace(/'/g, "''")}'`).join(',');
  const script = FIND_PS.replace('__NAMES__', () => q(names)).replace('__LABELS__', () => q(labels)); // 函数形式：正则里的 $' 不能被当替换模式
  return (pending = pending.then(() => new Promise((done) => {
    execFile('powershell.exe', ['-NoProfile', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, timeout: 60000 }, (_e, out) => {
      try { Object.assign(found, JSON.parse(String(out).trim() || '{}')); } catch (_) { /* 搜不到就保持网页回退 */ }
      done(found);
    });
  })));
}

// 自定义 agent 的默认启动：显式 target > 搜到的 exe > 常见安装目录里的同名 exe > PATH 里的 CLI > 网址
function agentSpec(a) {
  const exes = exeNames(a);
  const dirs = [path.join(HOME, 'AppData', 'Local', 'Programs'), process.env.ProgramFiles || 'C:\\Program Files'];
  const target = a.target || exes.map((exe) => found[exe.toLowerCase()]).find(exists) || [found[labelKey(a)]].find(exists) || (a.paths || []).find(exists)
    || exes.flatMap((exe) => dirs.map((d) => path.join(d, exe.replace(/\.exe$/i, ''), exe))).find(exists);
  if (target) return { kind: 'app', label: a.name, target, process: path.basename(target), match: a.title || '', fallbackUrl: a.url || null };
  if (a.cli && findCommand(a.cli)) return { kind: 'cli', label: a.name + ' CLI', command: a.cli };
  return a.url ? { kind: 'url', label: (a.web || a.name) + ' 网页', target: a.url, webFallback: true } : null;
}

// 菜单只列本机可确认的入口；不执行命令探测，避免弹终端或阻塞主进程。
function menuAvailable(spec) {
  if (!spec) return false;
  if (spec.kind === 'app') return exists(spec.target);
  if (spec.kind === 'url') return !!spec.target && !spec.webFallback;
  if (spec.kind !== 'cli') return true; // Store / WSL 使用各自已配置的入口。
  const command = String(spec.command || '').trim();
  if (!command) return false;
  if (path.isAbsolute(command)) return exists(command);
  // 自定义脚本/复合命令不能靠文件名判断，保留；普通 CLI 按 PATH 和常用安装目录检查。
  if (!/^[\w.-]+$/.test(command)) return true;
  return !!findCommand(command);
}

// 设置页只把有本机证据的入口标成已发现，网页回退不算安装成功。
function localAvailable(spec) {
  if (!spec) return false;
  if (spec.kind === 'store') return Object.entries(found).some(([key,value]) => /codex|chatgpt/i.test(key) && exists(value));
  if (spec.kind === 'url') return false;
  if (spec.kind === 'wsl-cli') return !!spec.distro && exists(`\\\\wsl.localhost\\${spec.distro}\\home`);
  return menuAvailable(spec);
}

// 旧设置曾用角色名填启动标签（如「Grok 娘 · xAI」「哈基米 · Gemini」）；工具菜单统一显示入口名。
// 「娘」结尾 / 哈基米 开头（可带「· 厂商」后缀）的一律视为角色名，回落到内置工具名；其他自定义名称保留。
const CHARACTER_LABEL_RE = /^(?:[^·・]*娘|哈基米)(?:\s*[·・].*)?$/;

function resolve(characterId, userLaunch) {
  const d = defaults()[characterId];
  const u = userLaunch && userLaunch[characterId];
  if (u && u.kind) {
    const spec = { ...(u.kind === d?.kind ? d : {}), ...u };
    if (u.kind === 'url' && u.target) spec.webFallback = false;
    if (characterId === 'claude' && ['cli', 'wsl-cli'].includes(spec.kind)
      && (!spec.label || /^Claude Code(?: \((?:Windows|WSL)\))?$/.test(spec.label))) {
      const hasWsl = d?.kind === 'wsl-cli' || (spec.kind === 'wsl-cli' && localAvailable(spec));
      spec.label = claudeCliLabel(spec.kind, hasWsl && !!claudeWinSpec());
    }
    // 角色名标签回落工具入口名：app 用目标 exe 名，其余按默认名去掉形态后缀后按方式重建
    if (d && d.label && CHARACTER_LABEL_RE.test(String(spec.label || ''))) {
      const exe = spec.kind === 'app' && spec.target ? path.basename(String(spec.target)).replace(/\.exe$/i, '') : '';
      const base = d.label.replace(/ (桌面版|网页|CLI)$/, '');
      spec.label = exe || (spec.kind === 'url' ? `${base} 网页` : /cli$/.test(spec.kind) ? `${base} CLI` : d.kind === spec.kind ? d.label : `${base} 桌面版`);
    }
    if (u.target && u.target !== (d || {}).target) {
      if (!u.process) spec.process = u.kind === 'app' ? path.basename(u.target) : null;
      if (!u.script) spec.script = null;
      if (!u.fallbackUrl) spec.fallbackUrl = null;
    }
    if (characterId === 'codex' && ['GPT / Codex 桌面版', 'Codex 桌面版'].includes(spec.label)) spec.label = d.label;
    return spec;
  }
  return d || null;
}

// 只把真正可唤起的主窗口视为已打开；残留后台进程不能阻止系统入口重新激活应用。
// 窗口枚举可能卡在 koffi 原生调用里：主进程通过 setWindowLookup 注入带超时的
// utilityProcess 查询；单测/旧调用没有注入时退回同步 winsnap（行为不变）。
let windowLookup = null;
function setWindowLookup(fn) { windowLookup = typeof fn === 'function' ? fn : null; }
// 没有注入超时查询时保持原同步语义：普通调用方/单测的启动顺序不变。
function isRunningSync(spec) {
  let win = null;
  if (spec.match || spec.process) { try { win = winsnap.findWindow(spec.match || '.', spec.process); } catch (_) { /* */ } }
  return win ? { window: win } : null;
}
async function isRunning(spec) {
  if (!windowLookup) return isRunningSync(spec);
  let win = null;
  if (spec.match || spec.process) {
    try { win = await windowLookup(spec.match || '.', spec.process); } catch (_) { /* 枚举超时/失败：当作没开着 */ }
  }
  return win ? { window: win } : null;
}

async function focus(hwnd) { try { return await winsnap.activateWindow(hwnd); } catch (_) { return false; } }

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true, ...opts });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

// 工作区 cwd（Windows 路径）能用就用：CLI 在该目录开终端，VS Code 系编辑器打开该文件夹，其他工具忽略
const CODEX_STORE_ID = /^OpenAI\.Codex_[^!]+!App$/i;
function codexDesktopEntry(spec) {
  if (!spec || spec.kind !== 'store' || !CODEX_STORE_ID.test(spec.target || '')) return '';
  const entry = path.join(process.env.APPDATA || '', 'npm', 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  return exists(entry) ? entry : '';
}
function codexThreadUrl(sessionId, prompt = '') {
  if (typeof sessionId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(sessionId)) return '';
  return 'codex://threads/' + encodeURIComponent(sessionId) + (prompt ? '?prompt=' + encodeURIComponent(prompt) : '');
}

async function openManagerSession(target, openExternal = (url) => shell.openExternal(url)) {
  const url = target?.host === 'codex' && codexThreadUrl(target.sessionId);
  if (!url) return false;
  try {
    await openExternal(url);
    return true;
  } catch {
    return false;
  }
}

function codexDraftUrl(spec, cwd, prompt = '') {
  if (!spec || spec.kind !== 'store' || !CODEX_STORE_ID.test(spec.target || '')) return '';
  if (!cwd || !path.isAbsolute(cwd)) return '';
  return 'codex://threads/new?path=' + encodeURIComponent(cwd) + (prompt ? '&prompt=' + encodeURIComponent(prompt) : '');
}
// Cursor 官方深链只预填、不发送。整条 URL 超过 10000 字符会被丢掉。
// 正文里的 & 即使用 %26，当前版本也会在解码后再按 & 截断，这种指令改走剪贴板。
const CURSOR_PROMPT_MAX = 10000;
function isCursorApp(spec) {
  return !!spec && spec.kind === 'app' && /^cursor\.exe$/i.test(path.basename(spec.target || ''));
}
function cursorPromptUrl(prompt) {
  const text = String(prompt || '');
  if (!text.trim() || text.includes('&')) return '';
  const href = 'cursor://anysphere.cursor-deeplink/prompt?text=' + encodeURIComponent(text);
  return href.length <= CURSOR_PROMPT_MAX ? href : '';
}
function supportsWorkspace(spec) {
  return !!spec && (spec.kind === 'cli' || spec.kind === 'wsl-cli' || !!codexDraftUrl(spec, HOME) || (spec.kind === 'app' && FOLDER_APPS.test(path.basename(spec.target || ''))));
}
function workspaceDirectory(value) {
  try { return path.isAbsolute(value) && fs.statSync(value).isDirectory(); } catch (_) { return false; }
}

// 返回 { ok, message }
async function launch(characterId, userLaunch, { cwd = '', prompt = '', session = null, model = '', resumeSupport = null } = {}) {
  const spec = resolve(characterId, userLaunch);
  if (!spec) return { ok: false, message: '这个角色还没配置启动方式' };
  const returnSupport = session && (resumeSupport || (fs.existsSync(path.join(__dirname, 'handoff-return.js')) ? require('./handoff-return') : null));
  const resume = returnSupport && returnSupport.UUID.test(session.id || '') && session.tool === characterId;
  if ((spec.kind === 'cli' || spec.kind === 'wsl-cli') && !String(spec.command || '').trim()) return { ok: false, message: '请在设置中填写启动命令' };
  // null 表示来源工作区待目标 AI 定位，不能误用另一个项目的启动覆盖目录。
  const configured = cwd === null ? '' : cwd || spec.cwd || '';
  const nativeDirectory = configured && !(spec.kind === 'wsl-cli' && !/^(?:[a-z]:[\\/]|\\\\)/i.test(configured));
  if (nativeDirectory && supportsWorkspace(spec) && !workspaceDirectory(configured)) return { ok: false, message: '工作目录不存在或不是文件夹，请在设置中重新选择' };
  const ws = nativeDirectory && supportsWorkspace(spec) ? configured : '';
  const exe = spec.kind === 'app' ? path.basename(spec.target || '').toLowerCase() : '';
  const qianwenActivation = exe === 'qianwen.exe';
  const appActivation = (exe === 'zcode.exe' && !ws) || qianwenActivation;
  // Codex 的系统入口和 ZCode、千问的单实例启动会由应用自己恢复、显示并聚焦窗口。
  // 直接 ShowWindow/SetForegroundWindow 会绕过它，即使 HWND 到了前台也可能无法交互。
  const managedActivation = appActivation || (spec.kind === 'store' && CODEX_STORE_ID.test(spec.target || ''));
  const running = managedActivation ? null : (windowLookup ? await isRunning(spec) : isRunningSync(spec));
  // Cursor 的全局深链不能指定项目，打开目录进程的 spawn 也不代表窗口已经切换。
  const cursorUrl = !ws && isCursorApp(spec) ? cursorPromptUrl(prompt) : '';
  if (running && !resume && !ws && !cursorUrl && (spec.kind === 'app' || spec.kind === 'store')) {
    if (running.window) {
      const focused = await focus(running.window.hwnd);
      return { ok: focused, message: focused ? `${spec.label} 已经开着啦` : `${spec.label} 已打开，但未能激活窗口，请点击它的任务栏图标`, already: true, route: 'activate-existing', hwnd: running.window.hwnd };
    }
  }
  try {
    switch (spec.kind) {
      case 'app':
        if (!exists(spec.target)) { if (spec.fallbackUrl) { await shell.openExternal(spec.fallbackUrl); return { ok: true, message: '本地没装，打开网页版' }; } return { ok: false, message: '找不到 ' + spec.target }; }
        // ZCode 注册的「在 ZCode 中打开」用的是 --open-workspace "路径" 两段式；跟官方形式保持一致，别用 = 拼接。
        const workspaceArgs = !ws || exe === 'dsh next.exe' ? [...(spec.args || [])]
          : exe === 'dsh desktop.exe' ? [...(spec.args || []), '--dsh-desktop-workspace=' + ws]
            : exe === 'zcode.exe' ? [...(spec.args || []), '--open-workspace', ws]
              : [...(spec.args || []), ws];
        // 遵循千问开始菜单快捷方式的启动参数，同时保留显式指定的启动来源。
        if (qianwenActivation && !workspaceArgs.some(arg => /^--launch-from(?:=|$)/i.test(arg))) {
          workspaceArgs.push('--launch-from=startmenu');
        }
        if (cursorUrl) {
          if (running && running.window && !await focus(running.window.hwnd)) {
            return { ok: false, message: '未能激活 Cursor 窗口，请打开目标窗口后粘贴接手指令' };
          }
          await shell.openExternal(cursorUrl);
          return { ok: true, message: '已请求 Cursor 预填接手指令', workspaceRequested: false, draftPrepared: true };
        }
        await run(spec.target, workspaceArgs, { cwd: path.dirname(spec.target) });
        if (appActivation) return { ok: true, message: '已请求应用打开 ' + spec.label, route: 'app-activation' };
        return { ok: true, message: '正在打开 ' + spec.label, workspaceRequested: !!ws && exe !== 'dsh next.exe' };
      case 'store':
        if (resume && characterId === 'codex' && CODEX_STORE_ID.test(spec.target || '')) {
          await shell.openExternal(codexThreadUrl(session.id, prompt));
          return { ok: true, message: prompt ? '已请求返回 Codex 原会话并预填补充指令' : '已请求返回 Codex 原会话', sessionRestored: true, draftPrepared: !!prompt };
        }
        if (ws && codexDraftUrl(spec, ws) && (prompt || !codexDesktopEntry(spec))) {
          await shell.openExternal(codexDraftUrl(spec, ws, prompt));
          return { ok: true, message: prompt ? '已请求 Codex 打开项目并预填接手指令' : '已请求 Codex 打开工作区', workspaceRequested: true, draftPrepared: !!prompt };
        }
        if (ws && codexDesktopEntry(spec)) {
          // 官方 CLI 的 app [PATH] 会打开桌面工作区；参数直接传递，不拼接 shell。
          await new Promise((resolve, reject) => execFile(process.execPath, [codexDesktopEntry(spec), 'app', ws], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, timeout: 20000, maxBuffer: 256 * 1024 }, (err) => err ? reject(new Error('Codex 工作区未能打开，请手动选择项目后粘贴指令')) : resolve()));
          return { ok: true, message: '已请求 Codex 打开工作区', workspaceRequested: true };
        }
        // 仅使用用户明确配置的脚本，默认走 Windows 注册的桌面入口。
        if (spec.script && exists(spec.script)) await run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', spec.script, '-NoKill'], { windowsHide: true });
        else await run('explorer.exe', ['shell:AppsFolder\\' + spec.target]);
        return { ok: true, message: '已请求应用打开 ' + spec.label, route: spec.script && exists(spec.script) ? 'configured-script' : 'windows-app-activation' };
      case 'wsl-cli': {
        const distro = spec.distro || '';
        const cmd = returnSupport?.cliResume(characterId, spec, session) || spec.command;
        const cwd = ws ? toWslPath(ws) : (configured || '~');
        const wt = path.join(HOME, 'AppData', 'Local', 'Microsoft', 'WindowsApps', 'wt.exe');
        // 登录 shell 里跑，保证 PATH（nvm/.local/bin）和 settings.json 生效
        const bash = [...(distro ? ['-d', distro] : []), '--cd', cwd, '--', 'bash', '-lic', `${cmd}; exec bash`];
        if (exists(wt)) await run(wt, ['-w', 'new', 'wsl.exe', ...bash]);
        else await run('cmd.exe', ['/c', 'start', '""', 'wsl.exe', ...bash]);
        return { ok: true, message: '正在打开 ' + spec.label };
      }
      case 'cli': {
        const wt = path.join(HOME, 'AppData', 'Local', 'Microsoft', 'WindowsApps', 'wt.exe');
        // 转接时可带启动模型（id 已在上游按白名单校验，这里再过一次正则防注入）
        const picked = /^[\w][\w.\/:@+-]{0,120}$/.test(String(model || '')) ? String(model) : '';
        const line = (returnSupport?.cliResume(characterId, spec, session) || spec.command || '') + (picked ? ' --model ' + picked : '');
        if (exists(wt)) await run(wt, ['-w', 'new', ...(ws ? ['-d', ws] : []), 'cmd.exe', '/k', line]);
        else await run('cmd.exe', ['/c', 'start', '""', ...(ws ? ['/d', ws] : []), 'cmd.exe', '/k', line]);
        return { ok: true, message: '正在打开 ' + spec.label };
      }
      case 'url':
        await shell.openExternal(spec.target);
        return { ok: true, message: '正在打开 ' + spec.label };
      default:
        return { ok: false, message: '未知启动类型 ' + spec.kind };
    }
  } catch (e) { return { ok: false, message: `打不开 ${spec.label || characterId}：${e.message}` }; }
}

module.exports = { launch, resolve, defaults, isRunning, setWindowLookup, agentSpec, discover, claudeSpec, claudeWinSpec, supportsWorkspace, codexDraftUrl, openManagerSession, cursorPromptUrl, menuAvailable, localAvailable, FIND_PS };
