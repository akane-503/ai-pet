# T-068 修复接手/转接卡住

日期：2026-12-03
工作树：`D:/01_Projects/Active/ai-pet.wt/w-修复接手-转接卡住`
基线：`main 90e17d6`

## 现象

本机 main 90e17d6 点击「接手 / 转接」后动作无响应。主进程在任务管理器里仍显示
Responding，但 `%APPDATA%\AI 桌宠\app.log` 没有后续 `handoff` 日志。

Electron 的 Chromium UI 线程和 Node 主线程是分开的：Node 线程卡在同步原生调用
（koffi/EnumWindows）或同步 sqlite 读取里时，任务管理器仍可能显示 Responding，
但主进程日志、IPC、气泡全部停摆。

## 根因

1. **Cursor 来源扫描在主线程同步读 771 MB 的 `state.vscdb`。**
   `cursorSessions` / `cursorHeaders` / `cursorBubbles` 使用 `LIKE '前缀%'`
   扫描 `cursorDiskKV`，每次交接都要扫全表。本机实测：

   | 操作 | 修复前 | 修复后 |
   |---|---|---|
   | `sessionPointer('cursor')` 冷启动 | 8334 ms | 190 ms |
   | `newestTranscript('cursor')` | 1855 ms | 21 ms |
   | `handoff 0` 之前的整段来源定位 | 2.4~8.3 s 主线程阻塞 | 175~190 ms |

   打开转接菜单时 `transfer:workspace` 正好走这条路，主线程被同步卡住，所以
   菜单/日志都没有后续。

2. **交接相关窗口枚举和等待全部同步、无单次超时。**
   `launcher.isRunning`、CLI 目标窗口等待、DSH 窗口等待、粘贴前的焦点检查都直接
   调用 `winsnap.titledWindows/findWindow/foregroundWindow`；`waitFor` 本身有总
   时长，但单次枚举卡住时永远轮不到总超时。

3. **目标启动没有超时。**
   `runHandoff` 直接 `await launchFor(...)`；spawn 的 `spawn`/`error` 回调只要
   丢一次，交接 job 就永远停在「正在打开工具」。

4. **打开转接菜单前先同步复核来源窗口。**
   旧流程在创建窗口前等待一次窗口枚举；冷启动 utilityProcess 在部分机器上要
   4 秒左右，菜单出现前就已经像卡住。

## 修复

- `src/main/winsnap.js` 未改枚举语义；Cursor 查询改为主键范围：
  `src/main/handoff-api.js` 的 `cursorKvRange()` 用
  `key >= 前缀 AND key < 前缀+U+FFFF` 代替 `LIKE`，只影响读取性能。
- 新增 `src/main/window-scan.js` + `src/main/window-scan-worker.js`：
  交接相关窗口枚举放进 utilityProcess，单次请求默认 6 s；超时/退出返回
  `[]` / `null`，用 `process.kill(pid)` 异步回收卡住的 worker（`utilityProcess.kill()`
  实测会同步阻塞主线程约 3 s）。启动后预热 worker。
- 新增 `src/main/session-scan.js`，扩展 `src/main/session-worker.js`：
  `recent` / `pointer` / `prepare` 三种会话读取进 utilityProcess，单次默认 8 s；
  超时返回 `{timedOut:true}`，调用方出错误气泡或降级为「由接手 AI 自动定位」。
- `src/main/handoff-api.js` 抽出 `prepareSource()`；`run({prepared})` 可跳过主线程
  的「找记录 → 读记录 → 解析」，由 worker 先做。
- `src/main/launcher.js`：`isRunning` 支持注入带超时的异步窗口查询
  (`setWindowLookup`)；`launch` 在注入时异步查询，未注入时保留原同步语义。
  启动失败消息带目标名：`打不开 Cursor：spawn UNKNOWN`。
- `src/main/main.js`：
  - `openHandoffPicker` 立即用最近一次前台来源建菜单，不再等窗口复核；
    `transfer:workspace` 超时降级并写日志。
  - `runHandoff` 直接接手的来源指针、API 路径的 `prepare` 都有 8 s 超时；
    失败 `jobStep(...,'fail',...)`，气泡显示「读取来源会话超过 8 秒…」。
  - CLI / DSH 目标等待改为异步枚举，单次超时 + 总时长 60 s / 12 s，
    每 5 秒把「已等 N 秒」写进气泡；超时出「没等到目标窗口」气泡。
  - `launchFor` 用 `withTimeout` 包住（20 s），spawn 回调丢失也能失败收尾。
  - 粘贴前焦点检查走异步窗口查询；拿不到焦点就不注入按键，只留剪贴板并出气泡。
  - `transfer:data` / `transfer:workspace` 增加耗时日志（>300 ms 记录）。

## 回归

```text
npm test
# tests 361 / pass 361 / fail 0
```

新增用例（`scripts/test-data.js`）：

- `window enumeration and session scans time out into a documented fallback`
- `handoff start times out instead of hanging when the target launch never settles`
- `handoff target wait reports a missing window bubble instead of holding the job`
- `direct handoff surfaces a source-session timeout as a failure bubble`
- `launcher treats a failed/timed-out window lookup as not running and starts the target`

覆盖：Cursor / Claude / ZCode 目标（现有 launcher 用例 + 本工单真实操作）、
无来源窗口、目标启动失败、目标启动不返回、目标窗口等不到、来源会话读超时。

## 真实操作证据

用 dev Electron（`--data-dir` 指向从已装版复制的隔离配置，未碰已装版），
通过转接窗口真实点击目标与「直接接手」。完整日志见 `real-operations.log`。

1. ZCode 来源 → Cursor 目标：`handoff 0..3` 全 ok，`launch cursor ok`。
   截图 `real-zcode-to-cursor.png`（「交给 Cursor / 到新对话粘贴」）。
2. Claude Code 来源 → ZCode 目标：`handoff 0..3` 全 ok，`launch zcode ok`。
   截图 `real-claude-to-zcode.png`。
3. ZCode 来源 → Claude Code CLI 目标：`launch claude ok` → 等待目标窗口 →
   `handoff 3 ok 交接完成`（00:26:43、00:37:05、00:38:38 三次）。
   截图 `real-zcode-to-claude-cli.png`（「接手指令已发送」）。
4. 无来源窗口：转接菜单 23 ms 打开，显示「没识别到可读的来源工具」，
   直接接手按钮禁用，主进程无阻塞。截图 `real-no-source-dialog.png`。
5. 工具未启动：把隔离配置的 Cursor 目标临时指向坏 exe，点击直接接手后
   `handoff 2 fail 打不开 Cursor：spawn UNKNOWN`，气泡「还差一步」。
   截图 `real-tool-not-started.png`。跑完已恢复隔离配置，未改用户配置。
6. 打开转接菜单耗时：`openTransferPicker targets 11 3ms`、
   `open picker returned 41ms`、`dialog found after 23ms`、
   `transfer data done 12ms`（AIPET_DEBUG 日志）。

## 未完成 / 注意

- 只验证了 dev Electron，未重新构建/覆盖安装本机已装包；已装版仍是旧包。
  需要按发布流程构建后实机验收（本工单未改安装包）。
- 本机 Cursor 不在默认安装目录，真实 Cursor 目标验证在隔离配置里显式指向
  `E:\06_Software\cursor\Cursor.exe`；代码路径与正式配置一致。
- 60 秒「目标窗口等不到」只用回归用例验证（测试注入 120 ms），没有真机等 60 秒。
- `checkWindows()` 每秒的前台窗口轮询仍走同步 `winsnap`，不在本次点击/交接路径内，
  未改动；如果系统级 EnumWindows 本身卡死，前台识别仍会停。该路径属于另一张票。
