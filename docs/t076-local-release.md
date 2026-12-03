# T-076 本机更新：气泡让位 + Claude 接入

## 结论

本机 `E:\06_Software\ai-pet` 已从 T-071 安装身份（`main 631324a`）更新到
`main 64948a1`，一次带入 T-073 主气泡让位、T-074 Claude Code 会话接入项目面板/驾驶舱，
以及 T-075 的 rebase 结果。只重启桌宠，干净环境启动后 15 分钟未退出。

## 安装身份

| 文件 | 更新前（T-071 / main 631324a） | 本次候选 / 已装（main 64948a1） |
| --- | --- | --- |
| `AI桌宠.exe` | `C5A5DDEA…` / 246,116,864 字节 | `D372572F…` / 246,116,864 字节 |
| `resources/app.asar` | `6A98F98B…` / 38,146,248 字节 | `D7865707…` / 38,211,038 字节 |
| `resources/component-catalog.json` | `1735F654…` / 1,715 字节 | `1735F654…` / 1,715 字节（未变） |
| `resources/koffi/win32_x64/koffi.node` | `DCB3048B…` / 1,044,992 字节 | `DCB3048B…` / 1,044,992 字节（未变） |

完整 SHA-256：

```text
AI桌宠.exe (candidate)       D372572F75C9D3536CA68F9485BEB71E532776A2008276D36779273AC67A18B6
resources/app.asar (candidate) D7865707498E6C087269443EA75876EE11F546ED49F3F600631DC189CDD86082
resources/component-catalog.json 1735F65474617A40FC35E16D45FB8F983394FC438B165735C626DB8964D4F918
resources/koffi/win32_x64/koffi.node DCB3048BBA5CF115AA19172F091CF005F8BE9D39FD42DFB5EA25103318784A44
EXE 内嵌 app.asar header 完整性 5e404a881992e0978dd163cf7c181da8f099a0e8cc12c3093a98fec3de998dcf（与候选 asar 头一致）
```

更新前安装身份按 ASAR 内 `src/**`、`assets/**` 与各提交逐字节比对，122 个文件与
`fce5bb7` / `631324a` 完全一致，与 `3f092b6` 差 3 个 T-070 相关文件；因此记录为
T-071 / main 631324a。

构建命令（工作树复用主仓 `node_modules`）：

```powershell
$env:NODE_PATH='D:/01_Projects/Active/ai-pet/node_modules'
node scripts/build-editions.js --dir
```

产物：`dist/installer/win-unpacked/`。

## 包内容核对

候选 ASAR 共 192 个文件条目；工作树 `src/**`、`assets/**` 共 136 个文件，其中：

- 124 个基础文件全部进入候选 ASAR，且与工作树**逐字节一致**，0 差异；
- 12 个 `src/assets` 组件文件按设计不进入基础包（组件清单里的 `src/renderer/tokens.css`
  同时属于基础包，2 个 `skills/**` 不在基础包范围）；
- 0 个缺失、0 个非预期文件；
- 相对更新前 ASAR 新增 2 个文件、修改 13 个文件，共 15 个路径，与
  `631324a..64948a1` 的 `src/**` 差异逐路径一致：
  - 新增：`src/main/claude-sessions.js`、`src/shared/bubble-yield.js`
  - 修改：`src/main/charrail.js`、`src/main/cockpit.js`、`src/main/handoff-api.js`、
    `src/main/main.js`、`src/main/preload.js`、`src/main/team-radar.js`、
    `src/renderer/charrail.html`、`src/renderer/charrail.js`、`src/renderer/panel.html`、
    `src/renderer/panel.js`、`src/renderer/pet.css`、`src/renderer/pet.html`、`src/renderer/pet.js`

`app.asar.unpacked` 的 `dsh-draft.ps1`（8,163 字节）与 `session-reader.js`（16,547 字节）
与更新前逐字节一致；组件 catalog 未变，因此本次不重装 `components/handoff` / `model-api`。

## 功能范围

- **T-073 主气泡让位**：ziagent 值守条的悬停卡、pin 工单卡和值守条事件显示期间，主气泡让位；
  卡片期间到达的验收通知按队列保存，卡片收起后补显；卡片收起后恢复卡片前的额度/消耗速度气泡；
  极端同显由主进程二次让位和 `.bubble.yielding` CSS 兜底。
- **T-074 Claude Code 会话接入**：只读扫描 `~/.claude/projects` 下的 transcript，按最近一次真人输入
  排序，把 Claude Code 正在使用的项目纳入项目面板候选，并在驾驶舱/值守条显示为
  `host=claude` 的外部执行会话；工单只做真实关联，不伪造 ticket 状态。超过 8 MiB 的文件走尾部窗口，
  尾部无真人输入时降级跳过。
- **T-075**：把 T-073 rebase 到 T-074 之后的 main，两个功能同时保留。

## 验证

- `npm test`：**369/369 通过**，0 失败 / 0 跳过（21.7 秒）。其中 T-073 的状态机与主进程/预加载/渲染层
  接线用例、T-074 的 Claude 会话候选、项目面板外部会话卡、驾驶舱/值守条外部会话用例均通过。
- `scripts/charrail-shot.js`（离屏 Electron，真实 `charrail.html/js` + 真实 assets）：
  **12 个 Electron 场景 + 9 个列表 DPI 场景通过**，包含悬停卡与工单/provider 跳转断言。
- 候选 EXE 打包态探针（`ELECTRON_RUN_AS_NODE` 跑候选 EXE，读取候选资源）：
  Electron 44.4.5 / Node 24.21.0；`winsnap.available()=true`、25 个带标题窗口，
  前台识别到真实 `ZCode.exe`；koffi 原生模块 1,044,992 字节、哈希未变；
  `bubble-yield` 导出齐全；真实 Claude 会话扫描 32 个 transcript / 22 个会话 /
  9 个项目候选 / 22 个外部会话，595 ms，0 降级。
- 窗口/会话扫描 worker（dev Electron + 候选 ASAR，真实 `utilityProcess`）：
  `titledWindows` 235 ms / 25 个窗口，`foregroundWindow` 2 ms，前台为真实 `ZCode.exe`；
  Claude 扫描 109 ms / 32 transcript / 22 会话。
- 20 分钟 `winsnap` 压力（1 Hz `foregroundWindow`/`titledWindows`，每 10 秒
  `taskbars`/`listWindows`/`menuWindows`/`windowRect`/`findWindow`）：
  **1201 秒 / 1190 tick，0 错误，退出码 0**。`foregroundWindow`、`titledWindows`
  各 1190 次；`taskbars`、`listWindows`、`menuWindows`、`windowRect`、`findWindow`
  各 119 次；RSS 最低 44.7 MiB、峰值 52.5 MiB、结束 51.2 MiB；`available()`
  全程为 true；最大调度间隔 35 ms，`slowOps` 为空。
- 安装版 EXE 打包态探针：`process.resourcesPath` 指向
  `E:\06_Software\ai-pet\resources`；`available()=true`、27 个带标题窗口，前台
  `ChatGPT.exe`；koffi 哈希未变；Claude 扫描 149 ms / 32 transcript / 22 会话 /
  9 个候选 / 22 个外部会话，0 降级。
- 安装后干净环境 15 分钟观察：**902.1 秒 / 31 次采样（每 30 秒）**。主进程 `36432`、
  `MainWindowHandle=265976` 全程存在且不变，`Responding=True`；7 个 AI桌宠进程稳定；
  5 个启用源快照每次采样均 `ok=true`（约每 5 分钟刷新一次，最后一次在观察结束前 13.6 秒）；
  `app.log` 新增 477 字节 / 9 行（charrail 启动 5 条、`activity` 2 条、
  `external handoff deliverable-ready` 1 条、charrail 显示/隐藏 2 条），
  无 koffi / 未捕获异常关键字；Windows 应用错误日志新增 `AI桌宠` 1000 事件 **0** 条。
  观察结束时主进程 WorkingSet 79.5 MiB、Private 102.3 MiB。

## 重启过程

- 备份：`AI桌宠.exe.before-t076-main64948a1-20261203-162215`、
  `resources/app.asar.before-t076-main64948a1-20261203-162215`、
  `resources/component-catalog.json.before-t076-main64948a1-20261203-162215`。
- 停旧实例：先向主窗口发 `WM_CLOSE`，窗口关闭后进程仍在托盘；再按路径停止
  `E:\06_Software\ai-pet\AI桌宠.exe` 的旧进程，确认 0 个残留后覆盖 EXE / ASAR / catalog。
- 干净环境：启动前逐一删除 `OPENAI_BASE_URL`、`ZCODE_BASE_URL`、`ANTHROPIC_BASE_URL`、
  `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY`（含小写形式）；本次启动环境中这 9 个变量均不存在，
  没有需要剔除的值。未改系统/用户持久环境变量，未重启 DSH 等其它进程。
- 启动：`Start-Process` 指向 `E:\06_Software\ai-pet\AI桌宠.exe`，工作目录
  `E:\06_Software\ai-pet`；主进程 PID `45208 → 36432`，`MainWindowHandle`
  `3610534 → 265976`，7 个进程全部 `Responding=True`，路径仍为安装目录。

## 回滚

备份在安装目录：

- `E:\06_Software\ai-pet\AI桌宠.exe.before-t076-main64948a1-20261203-162215`
- `E:\06_Software\ai-pet\resources\app.asar.before-t076-main64948a1-20261203-162215`
- `E:\06_Software\ai-pet\resources\component-catalog.json.before-t076-main64948a1-20261203-162215`

回滚：停桌宠 → 将上述 EXE / `app.asar` 覆盖回原位（catalog 与当前相同，可选）→
重新启动桌宠；重启时同样清除上述代理/Base URL 变量，不改持久环境。

## 剩余

- 真实桌面上的主气泡让位观感（悬停卡、pin 卡、事件补显）与 Claude Code 会话在项目面板/驾驶舱的
  展示效果仍留人工验收；自动化只核到单元/渲染测试、真实 transcript 扫描、打包态探针、进程存活与压力。
- 超过 8 MiB 且尾部窗口无真人输入的 Claude 会话会降级跳过，不在候选中显示；这是 T-074 的既定取舍。
- 本次只重启桌宠，未重启 DSH 等其它进程；干净环境只作用于新启动的桌宠进程。
