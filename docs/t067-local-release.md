# T-067 本机更新：ZCode 眼罩与中转余额

## 结论

本机 `E:\06_Software\ai-pet` 已从 T-064 安装身份（`main 0d5f184`）更新到 `main 90e17d6`，
只重启桌宠，并用干净环境启动：

- 主进程 PID `56408 → 19848`，`MainWindowHandle` `7537366 → 12916222`，5 个进程全部
  `Responding=True`，进程路径仍是 `E:\06_Software\ai-pet\AI桌宠.exe`；启动后 15 分钟内未退出。
- 启动时删除了 `OPENAI_BASE_URL`、`ZCODE_BASE_URL`、`ANTHROPIC_BASE_URL`、
  `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY`（含小写形式），未改动系统/用户持久环境变量。
- 启动快捷方式 target / workdir 未变（`E:\06_Software\ai-pet\AI桌宠.exe` /
  `E:\06_Software\ai-pet`）。
- 回滚点：`before-t067-main90e17d6-20261203-075002`（见文末）。

本次一次带入：

- **T-065**：中转站只返回累计消耗、没有剩余余额时，气泡与额度卡改显
  `累计已用`，并带数据源域名；余额不可查询时不再冒充「今日已用」。
- **T-066**：ZCode 角色代表 ZCode 自己的计划。实际模型路由到 DeepSeek 时，
  休息差分与额度卡仍归 Zhipu；只有角色按实际模型切成 `deepseek` 时才用
  DeepSeek 余额。

## 候选与安装身份

| 文件 | 更新前（T-064 / main 0d5f184） | 本次候选 / 已装（main 90e17d6） |
| --- | --- | --- |
| `AI桌宠.exe` | `2834D0BA…` / 246,116,864 字节 | `64C65A8E…` / 246,116,864 字节 |
| `resources/app.asar` | `B4C75E62…` / 38,122,246 字节 | `ECF48598…` / 38,124,456 字节 |
| `resources/component-catalog.json` | `1735F654…` / 1,715 字节 | `1735F654…` / 1,715 字节（未变） |
| `resources/koffi/win32_x64/koffi.node` | `DCB3048B…` / 1,044,992 字节 | `DCB3048B…` / 1,044,992 字节（未变） |

完整 SHA-256：

```text
AI桌宠.exe (candidate)      64C65A8E45210547E96D3167DE71728D49FB5519E87DBA7428D4753DF870B7F8
resources/app.asar (候选)    ECF4859868A20536AD33FB68EDA16D9D9A8F4866A85B5D9083E2D4EB0F44B5D8
resources/component-catalog.json 1735F65474617A40FC35E16D45FB8F983394FC438B165735C626DB8964D4F918
resources/koffi/win32_x64/koffi.node DCB3048BBA5CF115AA19172F091CF005F8BE9D39FD42DFB5EA25103318784A44
```

构建命令（工作树复用主仓 `node_modules`）：

```powershell
$env:NODE_PATH='D:/01_Projects/Active/ai-pet/node_modules'
node scripts/build-editions.js --dir
```

产物：`dist/installer/win-unpacked/`。候选 ASAR 共 187 个文件；`src/**`、`assets/**` 共 119 个
文件与工作树**逐字节一致**，0 个差异。相对更新前 ASAR 只变 5 个文件，与
`0d5f184..90e17d6` 的源码差异逐路径一致：

- `src/main/main.js`（T-066 额度归属）
- `src/renderer/panel.js`、`src/renderer/pet.js`、`src/renderer/settings.js`
  与 `src/shared/usage.js`（T-065 累计已用兜底）

EXE 内嵌的 ASAR 头校验资源与候选 ASAR 配对：`resources\app.asar` 的
`alg=SHA256` / `value=2610e785…`，按 Electron 的 asar header 哈希复核一致。
`app.asar.unpacked` 的 `dsh-draft.ps1`、`session-reader.js` 与更新前逐字节一致；
组件 catalog 未变，因此本次不重装 `components/handoff` / `model-api`。

## 验证

- `npm test`：**356/356 通过**（工作树复用主仓 `node_modules`）。其中：
  - T-065：`unlimited relay tokens expose cumulative usage and leave account balance unknown`、
    `relay quota card falls back to cumulative usage with the source host, and keeps other states`；
  - T-066：`zcode role keeps its own Zhipu plan for rest and card while a deepseek role uses the model balance`。
- `scripts/charrail-shot.js`（离屏 Electron，真实 `charrail.html/js` + 真实 assets）：
  **12 个常规场景 + 9 个列表 DPI 场景通过**。
- 候选 EXE 打包态加载（`ELECTRON_RUN_AS_NODE` 跑候选 EXE，读取候选 ASAR）：
  `winsnap.available()=true`、27 个带标题窗口；前台窗口识别到真实 `ChatGPT.exe`；
  koffi 原生模块 1,044,992 字节（哈希未变）。
- 20 分钟 `winsnap` 压力（1 Hz `foregroundWindow`/`titledWindows`，每 10 秒
  `taskbars`/`listWindows`/`menuWindows`/`windowRect`/`findWindow`）：
  **1200 秒 / 1190 tick，0 错误，退出码 0**。`foregroundWindow`、`titledWindows` 各 1190 次，
  `taskbars`、`listWindows`、`menuWindows`、`windowRect`、`findWindow` 各 119 次；
  RSS 最低 41.2 MiB、峰值 52.7 MiB、结束 51.8 MiB，`available()` 全程为 true。
- 安装后 15 分钟观察：**902.1 秒持续存活**（30 次采样，每 30 秒一次）。主进程 `19848`
  始终存在、`MainWindowHandle=12916222` 不变、`Responding=True`；5 个进程全部响应，路径均为
  `E:\06_Software\ai-pet\AI桌宠.exe`；每次采样 `state.json` 的 5 个启用源快照全部 `ok=true`
  （deepseek / cursor / claude-ekti / codex / zhipu）。观察窗口内 Windows 应用错误日志无新增
  `AI桌宠` 1000 事件（基线 1 条，新增 0 条）；`app.log` 本次新增 11 行（启动 5 行：
  `activity` / `charrail ready` / `charrail resize` ×2 / `charrail load done`，其余为定期
  `external handoff skip` 与 `activity`），无 koffi / 未捕获异常关键字。主进程 RSS
  129.6–154.1 MiB（采样值）。
- 安装版 EXE 打包态探针：`winsnap.available()=true`、27 个带标题窗口；前台窗口识别到真实
  `ChatGPT.exe`；`process.resourcesPath` 指向 `E:\06_Software\ai-pet\resources`。
- 重启后的真实快照仍是 T-066 复现场景：ZCode 当前模型 `deepseek-flash`，Zhipu 每周窗口
  100%、DeepSeek 余额 ¥15.02；5 个启用源均刷新成功。

## 回滚

备份在安装目录：

- `E:\06_Software\ai-pet\AI桌宠.exe.before-t067-main90e17d6-20261203-075002`
- `E:\06_Software\ai-pet\resources\app.asar.before-t067-main90e17d6-20261203-075002`
- `E:\06_Software\ai-pet\resources\component-catalog.json.before-t067-main90e17d6-20261203-075002`

回滚：停桌宠 → EXE 与 `app.asar` 覆盖回原位（catalog 与当前相同，可选）→ 重新启动桌宠。

## 剩余

- ZCode 休息差分、额度卡顺序与中转 `累计已用` 的真实桌面观感留人工确认；自动化只核到
  单元/渲染测试、打包态探针与安装后进程存活。
- koffi 的 stderr 写失败重入 mutex 仍是上游缺陷；极端提交内存耗尽时任何进程都可能失败。
- 本次未重启 DSH 等其它进程，仅桌宠 PID 变化；启动时的干净环境只作用于桌宠进程，
  未改写用户/系统环境变量。
