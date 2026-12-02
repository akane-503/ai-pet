# T-055 本机更新：ziagent 工单卡白框修复

## 结论

本机 `E:\06_Software\ai-pet` 已从 T-054（`main 6c710f2`）更新到 `main 3751f38`，只重启桌宠：

- 主进程 PID `43652 → 43816`，`MainWindowHandle` 非零，全部 5 个进程 `Responding=True`，进程路径仍是
  `E:\06_Software\ai-pet\AI桌宠.exe`；启动后 `app.log` 无 koffi / 未捕获异常。
- 启动快捷方式 `AI 桌宠.lnk` 的 target / workdir 未改（`E:\06_Software\ai-pet\AI桌宠.exe` / `E:\06_Software\ai-pet`）。
- 回滚点：`before-t055-charrail-20261203-025115`（见文末）。

本次带入 T-053：值守条选中的工单卡改为白底即内容盒、钉在头像上方并带尾巴；主泡/悬停卡/展开等
场景不再移动或重建卡片。安装版启动日志出现 `charrail ready` / `charrail load done`。

## 候选与安装身份

| 文件 | 更新前（T-054） | 本次候选/已装 |
| --- | --- | --- |
| `AI桌宠.exe` | `18670ebf…` | `132150f4…` |
| `resources/app.asar` | `065797c8…` | `ec64cd4d…` |
| `resources/component-catalog.json` | `1735f654…` | `1735f654…`（未变） |
| `resources/koffi/win32_x64/koffi.node` | `dcb3048b…` | `dcb3048b…`（未变，1,044,992 字节） |

构建命令（工作树无独立依赖安装，复用主仓 `node_modules`）：

```powershell
$env:NODE_PATH='D:/01_Projects/Active/ai-pet/node_modules'
node scripts/build-editions.js --dir
```

产物：`dist/installer/win-unpacked/`。候选 ASAR 共 186 个文件，相对更新前 ASAR 只变 2 个文件：
`src/renderer/charrail.html`、`src/renderer/charrail.js`，与工作树逐字节一致；`src/**`、`assets/**`
其余文件与工作树一致（`package.json` 由 electron-builder 重写，属预期）。
`app.asar.unpacked` 的 `dsh-draft.ps1`、`session-reader.js` 与安装版逐字节一致，未替换。
组件 catalog 未变，因此本次不重装 `components/handoff` / `model-api`。

## 验证

- `npm test`：344/344 通过。
- `scripts/charrail-shot.js`（离屏 Electron，工作树）：12 个常规场景 + 9 个列表 DPI 场景通过。
- 同一脚本改为加载候选 ASAR 解包后的 renderer 再跑：12 + 9 场景同样通过；截图尺寸与 T-053
  证据一致（如 `charrail-list-150.png` 468×192、`charrail-list-bubble-150.png` 468×353）。
- 打包候选实载（`ELECTRON_RUN_AS_NODE` 跑候选 EXE，Electron 44.4.5 / Node 24.21.0）：
  `winsnap.available()=true`、30 个带标题窗口、koffi 3.3.2 原生模块 1,044,992 字节；
  前台窗口识别到真实 `Weixin.exe`。
- 安装版同探针（跑 `E:\06_Software\ai-pet\AI桌宠.exe`）：同上，`resources` 指向 `E:\06_Software\ai-pet\resources`。
- 安装版启动后 `state.json` 5 个启用源（deepseek、codex、zhipu、cursor、claude-ekti）快照
  全部 `ok=true`，与 T-054 一致。

## 回滚

备份在安装目录：

- `E:\06_Software\ai-pet\AI桌宠.exe.before-t055-charrail-20261203-025115`
- `E:\06_Software\ai-pet\resources\app.asar.before-t055-charrail-20261203-025115`
- `E:\06_Software\ai-pet\resources\component-catalog.json.before-t055-charrail-20261203-025115`

回滚：停桌宠 → 前两个文件覆盖回原位（catalog 与当前相同，可选）→ 重新启动桌宠。

## 剩余

- ziagent 工单卡白底锚定/白框跟随、主泡分层的真实桌面观感留人工确认；自动化只核到离屏渲染与打包态。
- 本次未重启 DSH 等其它进程；仅桌宠 PID 变化。
