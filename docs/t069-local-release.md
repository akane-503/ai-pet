# T-069 本机更新：接手/转接卡住修复进安装包

## 结论

本机 `E:\06_Software\ai-pet` 已从 T-067 安装身份（`main 90e17d6`）更新到
`main 3f092b6`（含 T-068 的交接窗口枚举 / 会话扫描 worker 与超时降级），只重启桌宠；
干净环境启动后 15 分钟未退出。

这次更新先发现并修掉了一个**只会在安装包出现**的问题：基础包按设计不打包
`src/shared/transfer-flow.js`（它属于按需安装的交接组件），但 `main.js` 的
`placeTransferMenu()` 仍从基础包内 `require('../shared/transfer-flow')`。安装版打开
「转接」菜单会抛 `Cannot find module '../shared/transfer-flow'`，菜单不显示；开发树
因为文件在，测试不会暴露。修复为从 `componentRoots.handoff` 加载组件文件，并补了
一条基础包静态 require 的回归。

## 候选与安装身份

| 文件 | 更新前（T-067 / main 90e17d6） | 本次候选 / 已装（main 3f092b6） |
| --- | --- | --- |
| `AI桌宠.exe` | `64C65A8E…` / 246,116,864 字节 | `77E4F1EF…` / 246,116,864 字节 |
| `resources/app.asar` | `ECF48598…` / 38,124,456 字节 | `C88F026D…` / 38,146,069 字节 |
| `resources/component-catalog.json` | `1735F654…` / 1,715 字节 | `1735F654…` / 1,715 字节（未变） |
| `resources/koffi/win32_x64/koffi.node` | `DCB3048B…` / 1,044,992 字节 | `DCB3048B…` / 1,044,992 字节（未变） |

完整 SHA-256：

```text
AI桌宠.exe (candidate)      77E4F1EF45FF91FBA345D9A85EB9E8278CEB6637C68F6DDE85BE385E21D183DE
resources/app.asar (candidate) C88F026DB57FB389BA509565F495462BE37EC66E1964351BF0A0C2D1E1639B19
resources/component-catalog.json 1735F65474617A40FC35E16D45FB8F983394FC438B165735C626DB8964D4F918
resources/koffi/win32_x64/koffi.node DCB3048BBA5CF115AA19172F091CF005F8BE9D39FD42DFB5EA25103318784A44
EXE 内嵌 app.asar header 完整性 e50bdeb31ac6576c34a9b2f9f57548b5f6b9297e1c08a15f57f450563ec43a96（与候选 asar 头一致）
```

构建命令（工作树复用主仓 `node_modules`）：

```powershell
$env:NODE_PATH='D:/01_Projects/Active/ai-pet/node_modules'
node scripts/build-editions.js --dir
```

产物：`dist/installer/win-unpacked/`。候选 ASAR 共 190 个文件条目；`src/**`、`assets/**`
共 135 个文件，其中 123 个基础文件与工作树**逐字节一致**，12 个交接/模型组件文件按设计
不进入基础包，0 个非预期差异。相对更新前 ASAR，源码变化与
`90e17d6..3f092b6` 的路径一致，另加本次 `main.js` 的组件加载修复：

- `src/main/handoff-api.js`、`src/main/launcher.js`、`src/main/main.js`
- `src/main/session-scan.js`（新增）、`src/main/session-worker.js`
- `src/main/window-scan.js`（新增）、`src/main/window-scan-worker.js`（新增）

`app.asar.unpacked` 的 `dsh-draft.ps1`、`session-reader.js` 与更新前逐字节一致；
组件 catalog 未变，因此本次不重装 `components/handoff` / `model-api`。

## 修复

- `src/main/main.js`：`placeTransferMenu()` 改为从
  `componentRoots.handoff/src/shared/transfer-flow.js` 加载布局函数，不再从基础包
  静态 require 组件文件。
- `scripts/test-release.js`：新增
  `base main process never requires a file excluded from the base package`，
  扫描 `main.js` 的相对 require，命中 `COMPONENT_FILES` 即失败。

## 验证

- `npm test`：**362/362 通过**（工作树复用主仓 `node_modules`）。新增回归 1 条；
  T-068 的 5 条交接超时/降级用例仍在。
- 候选 ASAR 与工作树逐字节核对：123 个基础文件 0 差异；12 个组件文件按设计排除。
- 候选 EXE 打包态探针（`ELECTRON_RUN_AS_NODE` 跑候选 EXE，读取候选资源）：
  `winsnap.available()=true`、31 个带标题窗口、前台识别到真实 `WindowsTerminal.exe`；
  koffi 原生模块 1,044,992 字节（哈希未变）。
- 安装版 EXE 打包态探针：同上，`process.resourcesPath` 指向
  `E:\06_Software\ai-pet\resources`；`available()=true`、31 个带标题窗口。
- 窗口/会话扫描 worker（dev Electron + 候选 ASAR，真实 `utilityProcess`）：
  `titleWindows` 冷启动 132 ms / 30 个窗口；`sessionScan.recent('claude')` 92 ms
  正常返回；注入不响应的 worker 后，窗口扫描 206 ms 返回 `[]`、会话扫描 204 ms
  返回 `{timedOut:true,failed:true}`，`active` 均为 false，等待期间事件循环持续
  响应（非冻结）。
- 安装版转接菜单实测（真实 `E:\06_Software\ai-pet`，5 次开关）：
  - 首开 `openTransferPicker targets 12 59ms`，后续 1 / 1 / 2 / 2 ms；
  - 对话框可见 36 / 48 / 57 / 62 / 110 ms；`transfer data done` 0–4 ms；
  - 对话框每次都是 300×440、`visible=true`，无 `Error` 弹窗；
  - 打开期间桌宠页 CDP ping 1–2 ms，关闭 14–30 ms；主进程无冻结。
- 20 分钟 `winsnap` 压力（1 Hz `foregroundWindow`/`titledWindows`，每 10 秒
  `taskbars`/`listWindows`/`menuWindows`/`windowRect`/`findWindow`）：
  **1201 秒 / 1190 tick，0 错误，退出码 0**。`foregroundWindow`、`titledWindows`
  各 1190 次；`taskbars`、`listWindows`、`menuWindows`、`windowRect`、`findWindow`
  各 119 次；RSS 最低 44.1 MiB、峰值 52.3 MiB、结束 50.9 MiB；`available()`
  全程为 true；最大调度间隔 74 ms（启动首秒），`slowOps` 为空。
- 安装后干净环境 15 分钟观察：**901.8 秒 / 31 次采样（每 30 秒）**。主进程
  `43908`、`MainWindowHandle=12063374` 全程存在且不变，`Responding=true`；7 个
  AI桌宠进程稳定；5 个启用源快照每次采样均 `ok=true`；`app.log` 新增约 0.2 KB
  （charrail 启动 4 条 + `activity` 1 条），无 koffi / 未捕获异常关键字；Windows
  应用错误日志新增 `AI桌宠` 1000 事件 **0** 条。主进程 RSS 独立采样
  139.3–157.3 MiB。

## 回滚

备份在安装目录：

- `E:\06_Software\ai-pet\AI桌宠.exe.before-t069-main3f092b6-20261203-084919`
- `E:\06_Software\ai-pet\resources\app.asar.before-t069-main3f092b6-20261203-084919`
- `E:\06_Software\ai-pet\resources\component-catalog.json.before-t069-main3f092b6-20261203-084919`

回滚：停桌宠 → 将上述 EXE / `app.asar` 覆盖回原位（catalog 与当前相同，可选）→
重新启动桌宠。重启时删除 `OPENAI_BASE_URL`、`ZCODE_BASE_URL`、`ANTHROPIC_BASE_URL`、
`HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY`（含小写形式），不改系统/用户持久环境变量。

## 剩余

- 真实桌面上的转接菜单观感、各目标工具实际接手流程仍留人工验收；自动化只核到
  安装包启动、菜单显示/关闭时延、worker 枚举与超时降级、进程存活与压力。
- 首开 `targets 59ms` 略高于 T-068 记录的 23–46ms，后续热路径 1–2ms；冷启动首次
  仍低于 100ms，未出现冻结。
- 本次未重启 DSH 等其它进程，只重启桌宠；干净环境只作用于桌宠进程。
