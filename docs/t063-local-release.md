# T-063 本机更新：崩溃修复 + 确认入口 + 立绘归属

## 结论

本机 `E:\06_Software\ai-pet` 已从更新前 T-054 安装身份更新到 `main 0112d03`，只重启桌宠：

- 主进程 PID `45528 → 45856`，`MainWindowHandle` `8262286`，全部 5 个进程
  `Responding=True`，进程路径仍是 `E:\06_Software\ai-pet\AI桌宠.exe`；启动后 15 分钟内未退出，
  `app.log` 无 koffi / 未捕获异常，Windows 应用错误日志无新增 `AI桌宠` 1000 事件。
- 启动快捷方式 `AI 桌宠.lnk` 的 target / workdir 未改
  （`E:\06_Software\ai-pet\AI桌宠.exe` / `E:\06_Software\ai-pet`）。
- 回滚点：`before-t063-main0112d03-20261203-041821`（见文末）。

本次一次带入：

- **T-053**：值守条工单卡改为白底即内容盒，钉在被点头像上方，主泡分层且不改变卡片位置；
- **T-056**：值守条「等你确认」入口落到驾驶舱并选中目标卡；悬停宿主时主宠预览该角色，离开后恢复；
- **T-057**：只设置 env base URL 时，Codex / Claude / ZCode 保持原生路由，不被误判成中转；
- **T-062**：窗口枚举去掉每次 32 KiB 临时分配和回调内重入 koffi，避免提交内存吃紧时 koffi abort。

## 候选与安装身份

| 文件 | 更新前（T-054） | 本次候选 / 已装（main 0112d03） |
| --- | --- | --- |
| `AI桌宠.exe` | `18670ebf…` | `f53aa870…` |
| `resources/app.asar` | `065797c8…` | `7aed8ac3…` |
| `resources/component-catalog.json` | `1735f654…` | `1735f654…`（未变） |
| `resources/koffi/win32_x64/koffi.node` | `dcb3048b…` / 1,044,992 字节 | `dcb3048b…` / 1,044,992 字节（未变） |

完整 SHA-256：

```text
AI桌宠.exe (candidate)      F53AA8706BD883C4E82A3DA67AB448F2D1B41992764DF82C122A948D394BEE39
resources/app.asar (候选)   7AED8AC3042DB28C5EAE88212505101D3288AABB3D0497C6883D97A336E7CEAF
```

构建命令（工作树无独立依赖安装，复用主仓 `node_modules`）：

```powershell
$env:NODE_PATH='D:/01_Projects/Active/ai-pet/node_modules'
node scripts/build-editions.js --dir
```

产物：`dist/installer/win-unpacked/`。候选 ASAR 共 186 个文件；`src/**`、`assets/**` 共 118 个
文件与工作树逐字节一致（`package.json` 由 electron-builder 重写，属预期）。相对更新前 ASAR
只变 10 个文件，全部落在本次范围：

- T-053 / T-056：`src/main/charrail.js`、`src/main/main.js`、`src/main/preload.js`、
  `src/renderer/charrail.html`、`src/renderer/charrail.js`、`src/renderer/panel.html`、
  `src/renderer/panel.js`、`src/renderer/pet.js`
- T-057：`src/main/quota-route.js`、`src/main/main.js`
- T-062：`src/main/winsnap.js`

`app.asar.unpacked` 的 `dsh-draft.ps1`、`session-reader.js` 与安装版逐字节一致，未替换；
组件 catalog 未变，因此本次不重装 `components/handoff` / `model-api`。

## 验证

- `npm test`：**348/348 通过**（工作树复用主仓 `node_modules`）。
- `scripts/charrail-shot.js`（离屏 Electron，工作树 renderer）：**12 个常规场景 + 9 个列表 DPI 场景通过**；
  T-053 的白底宽度=内容宽+padding、卡片在头像上方、尾巴对准头像、主泡在卡片上方、刷新/相邻头像/
  260ms 缓冲/展开收起前后几何不变等断言全部通过。
- 同一脚本改为加载候选 ASAR 解包后的 renderer 再跑：**12 + 9 场景同样通过**（含 hover 卡与
  工单/额度源精确落点）。列表截图为 `312×128 / 390×160 / 468×192`，短卡 `231×192`；
  `charrail-list-bubble-150.png` 为 `468×374`，比 T-053 证据的 `468×353` 高 21px，对应 T-056
  给主泡新增的宿主/项目行，脚本几何断言仍通过。
- `scripts/t056-shot.js`：**通过**。100/125/150% 三档值守条悬停预览均为
  `deepseek-classic.png`，离开后恢复 `codex.png`；确认工单 `lane=confirm`，驾驶舱目标卡
  `T-201` 在「等你确认」泳道选中；卡片头为 `Zcode（智谱 GLM） · ai-pet · 确认入口 · 2 张工单`。
- 打包候选实载（`ELECTRON_RUN_AS_NODE` 跑候选 EXE，Electron 44.4.5 / Node 24.21.0）：
  `winsnap.available()=true`、30 个带标题窗口、koffi 原生模块 1,044,992 字节；前台窗口识别到真实
  `chrome.exe`。
- 20 分钟 `winsnap` 压力（1 Hz `foregroundWindow`/`titledWindows`，周期
  `taskbars`/`listWindows`/`menuWindows`/`windowRect`/`findWindow`）：**1200 秒 / 1190 tick，
  0 错误，退出码 0**。`foregroundWindow`、`titledWindows` 各 1190 次，`taskbars`、`listWindows`
  各 238 次，`menuWindows`、`windowRect`、`findWindow` 各 119 次；RSS 最低 40.1 MiB、峰值
  52.5 MiB、结束 50.7 MiB，全程稳定。
- 安装后 15 分钟观察：**917 秒持续存活**。主进程 `45856` 始终存在、`MainWindowHandle=8262286`、
  `Responding=True`；5 个进程全部响应，路径均为 `E:\06_Software\ai-pet\AI桌宠.exe`；
  观察窗口内 Windows 应用错误日志无新增 `AI桌宠` 1000 事件，`app.log` 无 koffi / 未捕获异常；
  `state.json` 的 5 个启用源快照全部 `ok=true`。启动日志出现 `charrail ready` / `charrail load done`。

## 回滚

备份在安装目录：

- `E:\06_Software\ai-pet\AI桌宠.exe.before-t063-main0112d03-20261203-041821`
- `E:\06_Software\ai-pet\resources\app.asar.before-t063-main0112d03-20261203-041821`
- `E:\06_Software\ai-pet\resources\component-catalog.json.before-t063-main0112d03-20261203-041821`

回滚：停桌宠 → 前两个文件覆盖回原位（catalog 与当前相同，可选）→ 重新启动桌宠。

## 剩余

- 白底锚定、确认入口跳转、立绘预览的真实桌面观感留人工确认；自动化只核到离屏渲染与打包态。
- koffi 的 stderr 写失败重入 mutex 仍是上游缺陷；极端提交内存耗尽时任何进程都可能失败。
- 本次未重启 DSH 等其它进程，仅桌宠 PID 变化。
