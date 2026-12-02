# T-054 本机更新：恢复余额页与 ZCode 归属

## 结论

本机 `E:\06_Software\ai-pet` 已从 T-049 安装版更新到 `main 6c710f2`，只重启桌宠：

- 主进程 PID `16084 → 43652`，新进程已起来且主窗口句柄 `13178122` 非零，进程路径仍是
  `E:\06_Software\ai-pet\AI桌宠.exe`；启动后 `app.log` 无 koffi / 未捕获异常报错。
- 启动快捷方式 `AI 桌宠.lnk` 的 target / workdir 未改。
- 回滚点：`before-t054-balance-zcode-20261203-005839`（见文末）。

本次带入 T-050（ZCode 按实际模型选额度源）和 T-051（所有启用源继续刷新并留在余额页）。
安装后 5 个启用源快照齐全，ZCode 归属为 DeepSeek。

## 候选与安装身份

| 文件 | 更新前（T-049） | 本次候选/已装 |
| --- | --- | --- |
| `AI桌宠.exe` | `73daa1ee…` | `18670ebf…` |
| `resources/app.asar` | `611b1f7b…` | `065797c8…` |
| `resources/component-catalog.json` | `1735f654…` | `1735f654…`（未变） |
| `resources/koffi/win32_x64/koffi.node` | 1,044,992 字节 | 未变 |

构建命令：`node scripts/build-editions.js --dir`（产物 `dist/installer/win-unpacked`）。
候选 ASAR 共 186 个文件；其中 `src/**`、`assets/**` 共 118 个文件与工作树逐字节一致。
EXE 与 ASAR 的内嵌完整性资源由 electron-builder 同步更新，安装后应用能正常加载 ASAR。

相对更新前 ASAR 只变了 3 个文件，正是 T-050 / T-051 的范围：

- `src/main/host-model.js`（T-050：读 ZCode 最近一轮模型）
- `src/main/quota-route.js`（T-050 + T-051：ZCode 按厂商选源、各启用源不再被路由裁掉）
- `src/main/main.js`（T-051：余额页与刷新使用启用源全集）

`app.asar.unpacked` 的两个文件（`dsh-draft.ps1`、`session-reader.js`）与安装版逐字节一致，未替换。

## 验证

- `npm test`：344/344 通过（离屏；`QT_QPA_PLATFORM=offscreen`）。
- 打包候选实载（`ELECTRON_RUN_AS_NODE` 直接跑候选 EXE，Electron 44.4.5）：
  `winsnap.available()=true`、25 个带标题窗口、koffi 原生模块 1,044,992 字节；
  前台窗口识别到真实标题与进程名。
- ZCode 实际模型：本机 ZCode DB 最近一轮为 `deepseek-flash` / provider `deepseek`，
  路由结果 `zcode → matched(id=deepseek)`；安装版同探针结果一致。
- 5 个启用源全部刷新成功（候选态 `fetchSnapshot` 全 `ok=true`）：
  DeepSeek（官方余额）、Codex、Z.ai Coding Plan、Cursor、Claude 中转 `chat.ekti.cc`。
- 安装版重启后 `state.json` 的 `snapshots` 从更新前的
  `deepseek,cursor,claude-ekti`（Codex / Z.ai 缺失）变为
  `deepseek,cursor,claude-ekti,codex,zhipu`，5 条 `ok=true`，对应余额页恢复各启用源。

未做：余额页在真实桌面上的观感、悬浮/动效复核，留人工。

## 回滚

备份在安装目录：

- `E:\06_Software\ai-pet\AI桌宠.exe.before-t054-balance-zcode-20261203-005839`
- `E:\06_Software\ai-pet\resources\app.asar.before-t054-balance-zcode-20261203-005839`
- `E:\06_Software\ai-pet\resources\component-catalog.json.before-t054-balance-zcode-20261203-005839`

回滚：停桌宠 → 前两个文件覆盖回原位（catalog 与当前相同，可选）→ 重新启动桌宠。

## 剩余

- 余额页实机观感与 ZCode 归属文案需人工看一眼；自动化只核到快照、路由和打包态。
