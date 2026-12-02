# T-062 修复 T-053 后桌宠进程崩溃

## 结论

主进程不是被 charrail 的 DOM/动画直接打崩的。实机崩溃落在 `koffi.node` 的 `abort()`
（`0xc0000409`，fastfail `7`），触发链是：

1. 系统提交内存接近上限时，koffi 的一次错误日志路径（最可能是内存分配失败）走 `K_CRITICAL`；
2. `K_CRITICAL` 先往 stderr 打错误日志，但打包版 stderr 已失效（父进程退出/无控制台），
   `_write(2, ...)` 返回 `EINVAL`；
3. koffi 的 `StreamWriter::Write` 在持有同一把非递归 mutex 时再调 `LogError` 写 stderr，
   `std::mutex::lock` 抛 `std::system_error`（异常消息 `Failed to write to '<stderr>': Invalid argument`）；
4. 异常未被捕获 → `std::terminate` → `abort()`，主进程退出，所有子进程一起消失。

修复落在主进程与 koffi 的交互上，不改 T-053 的 charrail 白底锚定/白框跟随：

- `src/main/winsnap.js`
  - `GetWindowTextW` / `GetClassNameW` / `QueryFullProcessImageNameW` 改用**一次分配、反复复用**的
    `Buffer`。原来的 32 KiB 进程路径缓冲每次调用都临时分配，超过一页会触发 koffi 调用期额外分配，
    正是内存吃紧时最容易失败的一笔。
  - `EnumWindows` 回调只记录 HWND 地址；窗口属性全部在枚举返回后查，回调里不再重入 koffi。
  - 回调只注册一次，不再每次 `koffi.register`/`unregister`。

> 为什么不顺手重定向 stderr：Windows 上 Node 的 `fs` fd 与 CRT fd 不是同一套编号，
> `fs.closeSync(2)` 后 `openSync` 拿到的是 fd 3，`_dup2(fd, 2)` 也返回 -1；
> 强行替换会把 stderr 留在关闭状态。故应用侧只去掉触发 `K_CRITICAL` 的那笔分配，
> stderr 重入仍是 koffi 自身的 bug。

## 实机证据

### Windows 事件日志

```powershell
Get-WinEvent -FilterHashtable @{LogName='Application'; Id=1000; StartTime=(Get-Date).AddDays(-3)} |
  Where-Object { $_.Message -match 'AI桌宠' } | Format-List TimeCreated,Message
```

2026-12-03 03:05:21（本机 +08:00）：

```text
出错应用程序名称： AI桌宠.exe，版本： 1.4.0.0
出错模块名称： koffi.node
异常代码： 0xc0000409
错误偏移： 0x00000000000828c1
```

WER 1001：`BEX64`，`P4=koffi.node`，`P7=00000000000828c1`，`P8=c0000409`，`P9=0000000000000007`。
`P9=7` 是 `FAST_FAIL_FATAL_APP_EXIT`，即 `abort()`。

转储：`C:\Users\31557\AppData\Local\CrashDumps\AI桌宠.exe.43816.dmp`
（WER 队列：`C:\ProgramData\Microsoft\Windows\WER\ReportQueue\AppCrash_AI桌宠.exe_58a5f33...`）

### 转储内定位

- 模块基址 `0x7ffab3db0000`，崩溃地址 `0x7ffab3e328c1` = `koffi+0x828c1`；
  该地址落在 `0x8288c-0x828e2` 函数内，指令为 `cd 29`（`int 0x29`，`__fastfail`）。
- 用 `.pdata`  unwind 走栈：
  `abort (koffi+0x828c1)` ← `std::terminate` ← `koffi+0x7cbd0` ← `koffi+0x32490` ← CRT 异常分派。
- 栈上 C++ 异常记录 `0xE06D7363`：`ThrowInfo = koffi+0xccf78`，类型为
  `std::system_error`（`_System_error`/`runtime_error`/`exception`）。
- 异常对象指向的字符串：
  `Error: Failed to write to '<stderr>': Invalid argument`
- 崩溃时 WER 性能字段：`CommittedPages = 11,616,872`、`CommitLimit = 12,434,782`
  （约 44.3 GiB / 47.4 GiB），系统提交内存已接近上限。

### 交互时序

`%APPDATA%\AI 桌宠\app.log`（UTC）：

```text
19:05:04 activity -> zcode
19:05:12 charrail shown: summon:pet
19:05:52 activity -> zcode        # 新实例
19:06:00 charrail ready / load done
```

崩溃发生在 19:05:21 前后，`charrail shown` 后 9 秒（召唤超时）。WER 记录到
PID 43816 在 19:05:21.547 新建了一个子进程（随后主进程崩溃），与点击 T-053 工单卡
打开项目面板、启动 panel renderer 的时序一致。面板 renderer 启动带来的提交内存峰值
叠加主进程每秒一次窗口枚举里的 32 KiB 临时分配，很可能触发了上面的 koffi 内存分配失败。

> 说明：这是“具体交互 + 崩溃链”的证据链；系统级提交内存峰值不是应用能完全控制的。
> 本次去掉了应用侧最大的一笔临时分配，触发 `K_CRITICAL` 的概率大幅下降；stderr 重入
> 仍是 koffi 自身的缺陷，应用侧无法安全兜底。

## 验证

```powershell
# 工作树无 node_modules 时
$env:NODE_PATH='D:/01_Projects/Active/ai-pet/node_modules'
npm test
# 345 pass / 0 fail

# charrail 12 + 9 场景（保留 T-053 行为）
node_modules/electron/dist/electron.exe scripts/charrail-shot.js
# 12 Electron scenes and 9 list DPI scenes passed

# 真实 Electron 主进程：checkWindows + 打开/关闭项目面板
# 见本次 T-062 的临时 harness；退出码 0，stderr 为空
```

额外跑了 20 分钟 `winsnap` 压力（1 Hz `foregroundWindow`/`titledWindows`，
周期 `taskbars`/`listWindows`/`menuWindows`/`windowRect`/`findWindow`），
RSS 稳定在 ~55 MiB，无异常。

## 可回滚

- 代码：`git revert <本提交>`（分支 `team/w-修复-T-053-后桌宠进程崩溃`，未 push）。
- 本机运行版本：恢复 `E:\06_Software\ai-pet\resources\app.asar.before-t055-charrail-20261203-025115`
  为 `app.asar`，以及对应的 `component-catalog.json.before-t055-charrail-20261203-025115`；
  这是装 T-055 之前的稳定包（main `6c710f2`，含 T-054，不含 T-053）。

## 剩余风险

- koffi 的 `K_CRITICAL`/`K_BAD_ALLOC` 仍会 `abort()`，应用层无法捕获；如果系统提交内存
  真的耗尽，任何进程都可能失败。本次修复消除了本机崩溃链上应用侧那笔 32 KiB 临时分配，
  让常规窗口枚举不再在 koffi 调用期做额外分配。
- stderr 写失败后 koffi 重入 mutex 抛 `std::system_error` 是 koffi 自身缺陷；应用侧不能安全
  替换 Node 的 fd 2（见上），因此这个放大器仍在，只是本次去掉了触发它的分配失败。
- 本机已装版本仍是旧包；需要管理员按发布流程构建/安装本次提交后再做 15 分钟以上实机观察。
