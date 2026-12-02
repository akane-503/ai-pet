# T-064 本机更新：Harness/立绘与额度速度

## 结论

本机 `E:\06_Software\ai-pet` 已从 T-063 安装身份（`main 0112d03`）更新到 `main 0d5f184`，
只重启桌宠，并用干净环境启动：

- 主进程 PID `45856 → 25764`，`MainWindowHandle` `8262286 → 13571518`，5 个进程全部
  `Responding=True`，进程路径仍是 `E:\06_Software\ai-pet\AI桌宠.exe`；启动后 15 分钟内未退出。
  `app.log` 出现 `charrail ready` / `charrail load done`，无 koffi / 未捕获异常；Windows
  应用错误日志无新增 `AI桌宠` 1000 事件。
- 启动时删除了 `OPENAI_BASE_URL`、`ZCODE_BASE_URL`、`ANTHROPIC_BASE_URL`、
  `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY`（含小写形式），未改动系统/用户持久环境变量。
- 启动快捷方式 `AI 桌宠.lnk` 的 target / workdir 未变
  （`E:\06_Software\ai-pet\AI桌宠.exe` / `E:\06_Software\ai-pet`）。
- 回滚点：`before-t064-main0d5f184-20261203-063945`（见文末）。

本次一次带入：

- **T-058**：Harness / 观察模型 / 额度源分离；新增 `harness-model.js`，读取 DSH / Claude Code /
  Codex 本机会话记录里的真实模型；立绘不再依赖静态白名单，`hy` / `mimo` / `minimax` / `llama` /
  `mistral` 从包内 `assets/characters/<id>.png` 解析，HY 立绘可解码。
- **T-059**：额度速度只接受 ≥60 秒的有效样本；速率补 `windowMs` / `metricKey`；重复时间戳不清空
  已验证区间；气泡文案统一由纯函数生成，来源切换、过期、右键收起都会立即收起旧速率。

## 候选与安装身份

| 文件 | 更新前（T-063 / main 0112d03） | 本次候选 / 已装（main 0d5f184） |
| --- | --- | --- |
| `AI桌宠.exe` | `F53AA870…` / 246,116,864 字节 | `2834D0BA…` / 246,116,864 字节 |
| `resources/app.asar` | `7AED8AC3…` / 38,092,639 字节 | `B4C75E62…` / 38,122,246 字节 |
| `resources/component-catalog.json` | `1735F654…` / 1,715 字节 | `1735F654…` / 1,715 字节（未变） |
| `resources/koffi/win32_x64/koffi.node` | `DCB3048B…` / 1,044,992 字节 | `DCB3048B…` / 1,044,992 字节（未变） |

完整 SHA-256：

```text
AI桌宠.exe (candidate)      2834D0BAD065EEF0BDDF9B1A73FE42E058F24F52CF7104E6CD8AEA888445C477
resources/app.asar (候选)    B4C75E628A26F1554919C84E86497C571A1EC3162BABD998A11FADD715DBD987
resources/component-catalog.json 1735F65474617A40FC35E16D45FB8F983394FC438B165735C626DB8964D4F918
```

构建命令（工作树复用主仓 `node_modules`）：

```powershell
$env:NODE_PATH='D:/01_Projects/Active/ai-pet/node_modules'
node scripts/build-editions.js --dir
```

产物：`dist/installer/win-unpacked/`。候选 ASAR 共 187 个文件；`src/**`、`assets/**` 共 119 个
文件与工作树**逐字节一致**。相对更新前 ASAR 只变 10 个文件，与 `0112d03..0d5f184` 的源码差异
逐路径一致：

- 新增：`src/main/harness-model.js`
- 修改：`src/main/charrail.js`、`src/main/cursor-model.js`、`src/main/host-model.js`、
  `src/main/main.js`、`src/main/team-radar.js`、`src/main/usage-rate.js`、
  `src/renderer/charrail.js`、`src/renderer/module-tree-view.js`、`src/renderer/pet.js`

EXE 内嵌的 ASAR 头校验资源与候选 ASAR 配对：`resources\app.asar` 的
`alg=SHA256` / `value=ce31cd3a…`，按 Electron 的 asar header 哈希复核一致。
`app.asar.unpacked` 的 `dsh-draft.ps1`、`session-reader.js` 与更新前逐字节一致，未替换；
组件 catalog 未变，因此本次不重装 `components/handoff` / `model-api`。

## 验证

- `npm test`：**354/354 通过**（工作树复用主仓 `node_modules`）。
- `scripts/charrail-shot.js`（离屏 Electron，真实 `charrail.html/js` + 真实 assets）：
  **12 个常规场景 + 9 个列表 DPI 场景通过**，含 T-058 的 HY 立绘断言
  （`.host[data-character="hy"]` 的 `.face` 已解码、`naturalWidth > 0`、不再显示首字母）。
  安装版 ASAR 内 `assets/characters/hy.png` 为 1,254 × 1,254、1,813,920 字节。
- T-058 打包态探针（`ELECTRON_RUN_AS_NODE` 跑安装版 EXE，读取安装版 ASAR）：
  - DSH：`deepseek-flash`（`deepseek-official`，来源 `dsh-session`）
  - Claude Code：`claude-opus-5`（来源 `claude-transcript`）
  - Codex：`gpt-6.2-sol`（来源 `codex-rollout`）
- T-059 回放（`scripts/proof-usage-rate.js`，真实 `usage-rate.js` + `pet.html/pet.js`）：
  **11/11 通过**（有效样本、共享源、切源收起、窗口单位、无样本、网络失败、空闲过期、
  过期速率对象、切回、右键收起）。
- 候选 EXE 打包态加载：`winsnap.available()=true`、26 个带标题窗口；前台窗口识别到真实
  `WindowsTerminal.exe` / `✳ Claude Code`；koffi 原生模块 1,044,992 字节（哈希未变）。
- 20 分钟 `winsnap` 压力（1 Hz `foregroundWindow`/`titledWindows`，每 10 秒
  `taskbars`/`listWindows`/`menuWindows`/`windowRect`/`findWindow`）：
  **1200 秒 / 1201 tick，0 错误，退出码 0**。`foregroundWindow`、`titledWindows` 各 1201 次，
  `taskbars`、`listWindows`、`menuWindows`、`windowRect`、`findWindow` 各 121 次；
  RSS 最低 45.9 MiB、峰值 54.3 MiB、结束 52.7 MiB，`available()` 全程为 true。
- 安装后 15 分钟观察：**903 秒持续存活**（31 次采样，每 30 秒一次）。主进程 `25764`
  始终存在、`MainWindowHandle=13571518` 不变、`Responding=True`；5 个进程全部响应，路径均为
  `E:\06_Software\ai-pet\AI桌宠.exe`；每次采样 `state.json` 的 5 个启用源快照全部 `ok=true`。
  观察窗口内 Windows 应用错误日志无新增 `AI桌宠` 1000 事件（基线 1 条，新增 0 条）；
  `app.log` 本次新增 99 字节，只有启动四行（`activity` / `charrail ready` / `charrail resize`
  / `charrail load done`），无 koffi / 未捕获异常关键字。主进程 RSS 135.2–144.4 MiB。

## 回滚

备份在安装目录：

- `E:\06_Software\ai-pet\AI桌宠.exe.before-t064-main0d5f184-20261203-063945`
- `E:\06_Software\ai-pet\resources\app.asar.before-t064-main0d5f184-20261203-063945`
- `E:\06_Software\ai-pet\resources\component-catalog.json.before-t064-main0d5f184-20261203-063945`

回滚：停桌宠 → EXE 与 `app.asar` 覆盖回原位（catalog 与当前相同，可选）→ 重新启动桌宠。

## 剩余

- Harness/模型/额度源三行悬停卡、HY 立绘、额度速度气泡的真实桌面观感留人工确认；
  自动化只核到离屏渲染、打包态探针与安装后进程存活。
- koffi 的 stderr 写失败重入 mutex 仍是上游缺陷；极端提交内存耗尽时任何进程都可能失败。
- 本次未重启 DSH 等其它进程，仅桌宠 PID 变化；启动时的干净环境只作用于桌宠进程，
  未改写用户/系统环境变量。
