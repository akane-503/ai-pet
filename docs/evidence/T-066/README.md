# T-066 证据：ZCode 角色休息差分与额度归属

## 本机复现基线

- ZCode 当前模型 `deepseek-flash`（`providerId=deepseek`），额度路由 `zcode → matched deepseek`。
- Z.ai Coding Plan 快照：5 小时窗口 0%，每周窗口 **100%**，计划 `lite`。
- DeepSeek 快照：余额 **¥17.82**。
- 修复前：zcode 角色的 rest 直接用了路由匹配到的 DeepSeek 余额（17.82 ≠ 0），
  所以 `zcode-rest` 眼罩不触发；额度卡也把 DeepSeek 排在前面。

## 修复后的口径

`src/main/main.js` 新增 `roleQuotaRoute(character, tool, route, providers)`，
`currentPortraitState`（休息差分）与 `focusedQuotaRoute`（额度卡）共用：

- `character=zcode` 且 `tool=zcode`：
  - 路由若按实际模型落到 `deepseek` 源，改回 ZCode 自己的计划源 `zhipu`；
  - 显式中转站（route 匹配到非 deepseek 源）保持原归属；
  - zhipu 源不存在时返回 `manual`，不拿别家余额冒充。
- `character=deepseek`（按实际模型切成 DeepSeek 角色）：沿用 `zcode → deepseek` 路由，
  休息差分与额度卡都用 DeepSeek 余额。
- 没有经过本轮核验的快照、快照失败/过期，照旧不出 rest。

## 截图（真实 `main.js` 逻辑 + 真实 `pet.html`，Electron 离屏）

截图用与上面本机快照等价的夹具（`zhipu`：5 小时 0% / 每周 100%；`deepseek`：¥17.82），
角色、额度卡、休息差分都走真实主进程源码切片和真实渲染页，不是另写一套判断。

| 文件 | 场景 | 结果 |
|---|---|---|
| `zcode-rest-zhipu-100.png` | zcode 角色，路由 → deepseek，Zhipu 每周 100% | 眼罩 rest 触发；额度卡先列 `Z.ai Coding Plan 每周 积分 剩 0 / 已用 100%` |
| `zcode-healthy-plan-deepseek-zero.png` | zcode 角色，路由 → deepseek，Zhipu 健康，DeepSeek 余额 0 | 不出 rest；额度卡是 ZCode 计划（DeepSeek 的 0 不参与） |
| `deepseek-role-balance-17.82.png` | 按实际模型切成 deepseek 角色，同一路由 | 不出 rest；额度卡为 `DeepSeek 余额 ¥17.82` |

`summary.json` 记录了三组场景的 `portrait`、`quotaRoute`、`activeProviders` 以及渲染层实际读到的图片/三行文案。

## 回归

`npm test` 内新增（`scripts/test-data.js`）：

- `zcode→deepseek` 路由 + Zhipu 每周 100% → `{variant:'rest', providerId:'zhipu'}`；
- `zcode→deepseek` 路由 + Zhipu 健康 + DeepSeek 余额 0 → 不出 rest；
- `zcode→GLM` 路由 + Zhipu 每周 100% → 出 rest；
- 切成 deepseek 角色 + DeepSeek 余额 0 → 出 rest；余额 17.82 → 不出 rest；
- DSH 原生 deepseek 角色 → 走唯一 DeepSeek 源；
- 无本轮核验快照 / 无快照 → 不出 rest；
- 额度卡顺序：zcode 角色下 `activeProviders = ['zhipu', 'deepseek']`。

复跑截图：

```powershell
.\node_modules\electron\dist\electron.exe scripts\t066-shot.js
```
