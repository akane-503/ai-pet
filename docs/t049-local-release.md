# T-049 本机更新：悬停 / 面板动效 / PM 气泡 / DSH 识别

## 结论

本机 `E:\06_Software\ai-pet` 已从 T-046 基线（`9f05504`）更新到 `main 7845952`，并只重启桌宠：

- 主进程 PID `53676 → 57416`，两个渲染进程均响应，窗口句柄非零。
- 启动快捷方式 `AI 桌宠.lnk` 的 target / workdir 未变。
- 回滚点：`before-t049-hover-panel-20261202-223720`（见文末）。

除 main 外还带一处必要的组件打包修复（见「打包问题」），否则可选交接组件在安装版会被判为版本不匹配。

## 候选与安装身份

| 文件 | 基线（T-046） | 本次候选/已装 |
| --- | --- | --- |
| `AI桌宠.exe` | `56e4c989…` | `73daa1ee…` |
| `resources/app.asar` | `647ff388…` | `611b1f7b…` |
| `resources/component-catalog.json` | `3ed910b2…` | `1735f654…` |
| `components/handoff/src/main/handoff-external.js` | `d41c509f…` | `2806f19f…` |
| `components/handoff/src/main/pm-prompts.js` | 不存在 | `693ddf7a…` |
| `resources/koffi/win32_x64/koffi.node` | `dcb3048b…` | 未变 |

构建命令：`node scripts/build-editions.js --dir`（产物 `dist/installer/win-unpacked`）。
候选 ASAR 共 186 个文件，其中 `src/**`、`assets/**` 118 个文件与工作树逐字节一致；EXE 与 ASAR 的内嵌完整性资源配对，EXE 只在该 JSON 内变化（62 字节 / 3 段）。

相对基线 ASAR 变化 11 个文件：

- T-038 悬停：`src/main/charrail.js`、`src/main/main.js`、`src/renderer/charrail.html`、`src/renderer/charrail.js`
- T-041 DSH NEXT：`src/main/activity.js`
- T-042 面板动效：`src/renderer/panel.html`、`src/renderer/panel.js`
- T-043 PM 气泡：`src/renderer/pet.html`、`src/renderer/pet.js`、`src/shared/handoff-view.js`
- 组件打包修复：`src/main/components.js`

T-044 Cursor 模型（`src/main/cursor-model.js`）与 T-045 koffi 已在基线内，本次保持。

## 打包问题：交接组件漏带 `pm-prompts.js`

T-043 让 `handoff-external.js` 直接 `require('./pm-prompts')`，但 `pm-prompts.js` 没有进
`COMPONENT_FILES.handoff`。开发态从源码加载时同目录文件存在，测试通过；装成可选组件后从
`%APPDATA%\AI 桌宠\components\handoff` 加载，`require('./pm-prompts')` 必然 `MODULE_NOT_FOUND`。
`refreshComponentStatus()` 捕获异常后会把 handoff 从 `componentRoots` 删掉，界面表现为“版本不匹配或
文件校验失败”，整套交接与 PM 提示被关掉。

修复：

- `src/main/components.js`：把 `src/main/pm-prompts.js` 加进 handoff 组件清单（基础 ASAR 相应不再包含它）。
- `scripts/test-release.js`：新增回归，组件内每个 `require('./x')` 必须在组件清单里，防止再漏。
- 本机安装同步更新 `component-catalog.json`、组件内 `handoff-external.js` 与新增 `pm-prompts.js`，
  使安装后的组件仍能通过 catalog 逐文件校验。

## 验证

- `npm test`：341/341 通过（原 340 项 + 新增组件依赖回归）。
- 打包候选实载（`ELECTRON_RUN_AS_NODE` 直接跑候选 EXE）：
  `winsnap.available()=true`、23 个带标题窗口、koffi 原生模块 1,044,992 字节；
  真实窗口路由 `ZCode.exe → zcode`、`WindowsTerminal · Claude Code → claude`、`Cursor.exe → cursor`；
  Cursor 模型 `grok-4.7` / `Grok 4.7`；`DSH NEXT.exe → deepseek`。
- 安装后同探针：`componentRoots = [model-api, handoff]`，`handoff-external` 加载成功（21 个导出）；
  前景路由、窗口枚举与 koffi 同上。
- 离屏 UI（不弹桌面窗口）：
  - `scripts/charrail-shot.js`：12 个场景通过，含悬停卡、左右朝向、同一时刻多事件只出一条。
  - `scripts/pm-prompt-shot.js`：计划确认 / 拍板 / 验收缺口 / 交回 / 旧消息 / 未知类型 / 长中文截图通过。
  - `scripts/run-panel-motion-proof.ps1`：94 帧；首次可见即 560 宽（时间线 `560`，无窄宽度闪帧），
    再次打开 560，连续点击 0 次新增动画/0 次重复 sizing；焦点、Esc、失焦关闭与减动效开关均通过。

## 回滚

备份在 `E:\06_Software\ai-pet`：

- `AI桌宠.exe.before-t049-hover-panel-20261202-223720`
- `resources\app.asar.before-t049-hover-panel-20261202-223720`
- `resources\component-catalog.json.before-t049-hover-panel-20261202-223720`
- `handoff-external.js.before-t049-hover-panel-20261202-223720`

回滚：停桌宠 → 以上文件覆盖回原位 → 删除
`%APPDATA%\AI 桌宠\components\handoff\src\main\pm-prompts.js` → 重启桌宠。
（备份文件必须放在组件目录之外，否则组件逐文件校验会把它当成多出来的文件。）

## 剩余

- 悬停停留、PM 气泡、面板入场动画的真实桌面观感仍待人工确认；本工单只做离屏与打包态验证。
- 探针时 DSH NEXT 窗口未打开，DSH NEXT 用进程名/标题规则和真实窗口枚举交叉验证；实际切到 DSH NEXT 的前台识别留人工复看。
