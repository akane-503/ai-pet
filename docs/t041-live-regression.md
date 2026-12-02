# v1.4.0 前台识别与角色小气泡回归（T-041）

> 整合说明（T-047）：本分支已 rebase 到 main。koffi 打包与构建校验以 main 上的 T-045 实现为准；
> T-041 原有的 `verifyNativeKoffi()` 实载校验没有保留，避免与 T-045 重复。本文保留 T-041 的现场
> 回归证据，修复条目按整合后的代码更新。

## 结论

v1.4.0 基础安装包漏带 koffi 原生模块（`@koromix/koffi-win32-x64/win32_x64/koffi.node`）。
`winsnap` 加载失败后所有 Win32 窗口枚举退化为空：

- 前台工具识别停摆，角色只按本地会话日志的写入时间在几个工具之间跳；
- `projectSourceCandidates()` 拿不到 `lastAgentWin` / `titledWindows()`，值守条无法定位带 `.team` 的项目，
  日志反复出现 `charrail hidden: 没有找到带 .team 的项目`，每角色小气泡因此不出现。

两个症状是同一个根因。复现证据：安装版 `E:\06_Software\ai-pet\resources\app.asar` 内只有 `node_modules/koffi`
的 JS 文件，没有任何 `.node`；`app.asar.unpacked` 也只有 `dsh-draft.ps1` 与 `session-reader.js`。
从该 asar 载入 koffi 报 `Cannot find the native Koffi module`。修复前本仓执行 `build-editions.js --dir`
可稳定复现同样的缺文件结果。

成因：koffi 的原生二进制在它的平台可选依赖里，而 `package.json` 只直接依赖 `koffi`；
electron-builder 只沿直接依赖收集 `node_modules`，于是平台包被漏掉，构建本身不报错。

## 修复

koffi 部分由 T-045 落在 main，T-041 整合时沿用，不重复实现：

- `scripts/build-components.js`：`KOFFI_NATIVE` 把 `node_modules/@koromix/koffi-win32-x64/win32_x64`
  作为 `extraResources` 复制到 `resources/koffi/win32_x64`，命中 koffi 自己的资源回退查找路径。
- `verifyKoffiNative()` 由 `verifyBase()` 调用，检查打包后的 `koffi.node` 存在且大小正常；
  `stageRelease()` 在构建前检查源文件，缺模块时构建直接失败，不再等到装完才由用户发现。
- 本分支保留的 T-041 独有改动：`src/main/activity.js` 补 `DSH NEXT.exe` 进程名与 `DSH NEXT` 标题规则。
  DSH NEXT 的标题会跟会话变，只靠标题会在标题不含 `DeepSeek Harness` 时漏识别。
- 回归：`scripts/test-behavior.js` 覆盖 DSH NEXT 的进程名/标题识别；koffi 的 `extraResources`
  与缺模块失败用例在 `scripts/test-release.js`，由 T-045 提供。

## 验证

- `npm test`：335/335 通过（rebase 到 main 后，含 T-044/T-045 的回归）。
- `node scripts/build-editions.js`：T-041 当时完整构建通过；整合后构建校验以 T-045 的
  `verifyKoffiNative()` 为准。产物 `dist/editions/ToolPerch-Base-1.4.0.exe`（SHA256 `ee4dcc49…c6c71`）。
- 实际窗口切换（打包候选的 asar，真实 Win32 前台）：

  | 切到 | 前台识别 | 角色路由 |
  | --- | --- | --- |
  | ZCode | `ZCode.exe` · ZCode | `zcode` |
  | DSH NEXT | `DSH NEXT.exe` · 整理 — DeepSeek Harness | `deepseek` |
  | WindowsTerminal | `WindowsTerminal.exe` · ◐ Claude Code | `claude` |
  | ChatGPT | `ChatGPT.exe` · ChatGPT | `codex` |

  同一轮里 `titledWindows()` 返回 24 个窗口，从 4 个工具窗口解析出真实项目会话（claude/codex/zcode/cursor），
  `resolveProject()` 得到带 `.team` 的项目。证据见 `dist/evidence-T-041/live-probe.txt`、`window-switch.txt`。
- 小气泡信号至渲染：用真实 PM 雷达（ai-pet）生成 5 个角色的值守条模型，规划一条 T-041 待确认气泡，
  交给打包候选里的真实 `charrail.html`/`charrail.js` 离屏渲染，DOM 读到
  `等你确认 恢复前台工具自动识别和 ziagent 小气泡`，截图 `dist/evidence-T-041/charrail-bubble.png`。

## 本机候选与回滚

未覆盖本机安装，安装/重启由管理员收口。工作树内已留可直接叠加或整包安装的候选：

- 整包：`dist/editions/ToolPerch-Base-1.4.0.exe`（与 `setup.exe` 同一文件，SHA256 见 `SHA256SUMS.txt`）。
- 只叠加本任务：`dist/local-candidate-T-041/app.asar` + `koffi/win32_x64/koffi.node`。
- 回滚点：`dist/rollback-before-T-041/app.asar` 是当前安装版的原始 asar；
  叠加式安装前另将 `E:\06_Software\ai-pet\resources\app.asar` 备份到同目录即可，
  回滚时恢复该文件并删除 `E:\06_Software\ai-pet\resources\koffi`，重启桌宠。

安装版现状（用于核对回滚身份）：`AI桌宠.exe` SHA256 `539d1dfc…b950`，`app.asar` SHA256 `29910110…8ff4`。

## 剩余

- 本机安装与桌面实际观感仍需管理员/人工确认；本工单只做到打包候选、真实窗口切换与离屏渲染证据。
