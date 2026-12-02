# T-059 核对并优化会话额度速度监控

## 结论

已用本机已装 1.4.0（`main 0112d03`）核对额度速度链路，并用两轮真实 `state.json`
样本回放真实 `usage-rate.js` + 真实 `pet.html/pet.js`。有效样本的「值 / 单位 / 来源 /
观察窗口」全部可见；共享额度、无样本、网络失败、空闲过期、来源切换、右键收起均有
可复现回归。本轮收紧了三处：

1. **有效样本门槛**：不足 60 秒的样本对不再发布速度，手动连点/时钟毛刺不会造出
   `¥36/h · 近 1 秒` 这类尖峰；速率对象补 `windowMs` 与 `metricKey`，方便核对观察窗口。
2. **重复时间戳不再闪没速率**：本地日志/缓存源（如 Codex session-log）重复返回同一
   `at` 时保留已验证区间，不再把速度清空重等。
3. **气泡文案统一由纯函数生成**：只接受 `money`/`window` 且未过期的速率；货币符号
   缺失时保留币种或 `/h` 单位；relay 来源在说明行补域名（如 `chat.ekti.cc`）；
   切换额度源、过期、右键收起都会立即收起旧速率。

## 本机核对基线

| 项 | 值 |
| --- | --- |
| 已装版本 | ToolPerch 1.4.0（`E:/06_Software/ai-pet`，2026-12-03 04:18 安装） |
| EXE SHA256 前缀 | `F53AA8706BD883C4` |
| ASAR SHA256 前缀 | `7AED8AC3042DB28C` |
| asar 内 `src/main/usage-rate.js` | `C0597C26F5D1919A…`，与本分支基线字节相同 |
| asar 内 `src/renderer/pet.js` | `2E7AA5337FFD8302…`，与本分支基线字节相同 |

所以下面的回放不是另写一个近似实现，而是已装版本的同一份额度速度代码。

本机实际额度路由（`detectQuotaRoutes` + `host-model.latest`）：

- ZCode 本地模型 `deepseek-flash` → 额度源 `deepseek`（与 DeepSeek 角色**共享**同一份余额）；
- Claude Code → `claude-ekti`（newapi 中转）→ 按累计用量 `usedTotal` 计速；
- Codex → `official`，非工作状态由 `main.js` 明确收起；
- Cursor → 共享周额度，100% 时无增量，不显示速率。

## 真实样本

`replay-samples.json` 取自已装应用的两轮 5 分钟刷新（2026-12-03 04:53→04:58，
UTC `20:53:32→20:58:32`），只保留额度数值、窗口、来源和时间，账户/密钥/baseUrl
未写入（relay 域名除外）。真实变化：

| 来源 | 指标 | 第一轮 | 第二轮 | 5 分钟增量 | 回放速率 |
| --- | --- | --- | --- | --- | --- |
| deepseek | 余额 CNY | 21.18 | 20.56 | −0.62 | `¥7.44/h` |
| claude-ekti | 累计已用 USD | 1672.48224 | 1684.284566 | +11.802326 | `$142/h` |
| cursor | 共享周额度 | 100% | 100% | 0 | 不显示 |
| zhipu / codex | 窗口 | 无增量 | 无增量 | 0 | 不显示 |

## 回放证据

命令（Electron 44.4.5，同仓 devDependency）：

```powershell
node_modules/electron/dist/electron.exe scripts/proof-usage-rate.js
```

脚本把真实样本平移成“最后一轮 = 1 分钟前”（回放不依赖墙钟），再喂给真实
`createUsageRateTracker`，通过 mock preload 送进真实 `pet.html/pet.js`，读回气泡
三行文案并截图。结果 `replay-result.json`：**11/11 通过**。

| 场景 | 断言 |
| --- | --- |
| `valid-deepseek` | `DeepSeek 消耗速度` / `¥7.44/h` / `近 5 分钟的平均速度`；截图 |
| `shared-zcode-deepseek` | ZCode 命中同一 `deepseek` 源，文案相同，不按角色叠加 |
| `switch-to-cursor-no-rate` | 切到无速率源，气泡收起，不残留旧速率 |
| `switch-to-claude-rate` | 换源后立即变成 `Claude 中转 ch… 消耗速度` / `$142/h` / `chat.ekti.cc · 近 5 分钟的平均速度`；截图 |
| `window-unit` | 窗口速率单位 `12%/h`，来源 `Cursor`、窗口 `近 5 分钟`；截图 |
| `no-sample` | 只有一轮样本，不出气泡 |
| `network-failure` | 正常样本对后一次 `ok:false`，历史清空，不出气泡 |
| `idle-expired` | 超过 15 分钟观察窗，`rates()` 为空，不出气泡 |
| `stale-rate-object` | 已过期的旧速率对象即使误下发也不显示 |
| `switch-back-deepseek` | 切回共享源恢复显示，不是旧文案缓存 |
| `dismiss-right-click` | 右键收起后同一速率再推送不复弹 |

截图在 `bubble-*.png`（`valid-deepseek`、`shared-zcode-deepseek`、
`switch-to-claude-rate`、`window-unit`、`switch-back-deepseek`），读回文案与截图一致。

## 回归

`npm test`：**350/350 通过**（新增 2 条：有效样本/共享源/窗口字段；气泡文案/过期）。

```powershell
$env:NODE_PATH='D:/01_Projects/Active/ai-pet/node_modules'; npm test
node_modules/electron/dist/electron.exe scripts/proof-usage-rate.js
```

## 剩余 / 未覆盖

- 未在真实桌面上盯着气泡看完整 15 分钟过期，只做了真实渲染器的离屏回放；实机观感
  留人工验收。
- 共享额度只覆盖“同一 provider 被两个角色/宿主使用”的本机实际形状；不同 provider
  指向同一上游账户时仍各算一份速率（现有数据模型没有账户级去重）。
- Cursor 真实两轮都是 100%，窗口增量用合成样本验证单位，已在 fixture 中标注。
