# 需要用户处理的项目管理与交接气泡（盘点 / T-043）

> 范围：桌宠消费端 `ai-pet`。PM 生产端 `project-team-pm` 不改；本工单没有跨仓写集。
> 证据：`docs/evidence/pm-prompts/*.png`、`out/pm-prompts/*.txt`；回归：`npm test`、`scripts/pm-prompt-shot.js`。

## 1. 边界

| 端 | 位置 | 做什么 |
|---|---|---|
| PM 生产端 | `project-team-pm/src/orchestrator.mjs` → `syncSponsorHandoff()` | 只在计划确认（`sponsor-gate`）、交付物可验收（`deliverable-ready`）、外包交回（`returned`）时写 `~/.handoff/cache/HANDOFF-SPONSOR-*.md`，并把路径追加到 `~/.handoff/latest.txt`。meta 只有 `host/kind/repo`，具体事项在正文 `-` 行。 |
| 桌宠消费端 | `src/main/handoff-external.js` + `src/main/pm-prompts.js` | 读 meta 与正文 bullet，翻成一条中文标题 + 具体事项 + 操作位置/按钮/有效回复；负责去重与收件箱合并。 |
| 桌宠渲染 | `src/renderer/pet.js` / `pet.html` | 交接气泡；`去验收` 按钮把项目根送进 `panel:project`，打开真实项目进度。 |
| PM 票气泡 | `src/main/charrail.js` / `src/renderer/charrail.js` | 角色值守条小气泡：验收缺口不再只说「完成，等你确认」，去掉「租约」等内部词；点气泡仍进入项目进度对应工单。 |

## 2. 盘点与处置

| 场景 | 改前（真实复现） | 改后 | 操作位置 / 按钮 / 有效回复 |
|---|---|---|---|
| 计划确认 | 头顶 `sponsor-gate`，正文 `sponsor-gate · 请确认计划，或回答 ask-sponsor`；无具体事项 | 标题 `计划需要你确认`；正文 `确认一次计划 回 PM 会话回复「可以」开始；要改就说明要改的地方。` | 回 PM 会话回复「可以」或说明要改的地方；无按钮（计划不在项目进度里）。 |
| 需要拍板 | `sponsor-gate · 请确认计划，或回答 ask-sponsor`，`ask-sponsor` 是内部命令名 | 标题 `有件事需要你拍板`；正文 `可行性过线：要删数据 回 PM 会话回复「批准」或「不批准」，并说明原因。` | 回 PM 会话回复「批准」/「不批准」并说明原因。 |
| 验收缺口 | `deliverable-ready · 请验收这份交付物`；没有模块、缺口、按钮 | 标题 `验收有缺口`；正文 `缺口：<最近一次报告的 gap>`；有真实入口时显示 `去验收` | 点 `去验收` 打开「项目进度 → 等你确认」；点「通过」，或「有问题」并填一行原因。 |
| 交付物可验收（无缺口） | 同上，标题和正文重复 | 标题 `交付物等你验收`；正文列具体模块/交付物 | 同上，`去验收` 按钮。 |
| 外包已交回 | `外包已交回 · E-xxx`；回执文案里有 `status` / `engage returned` | 标题 `外包已交回`；正文 `E-xxx 已交回，PM 会收到交回回执` | 回 PM 会话处理交回回执；点气泡收起。 |
| 老消息（无 meta） | 原逻辑直接按普通交接显示；有 meta 但 kind 为空则静默 | 仍按 `收到交接文件` + 目标名安全显示；没有内部 kind | 复制接手提示词（普通交接）或点气泡收起。 |
| 未知 kind | `phaseOf` 返回空，`decideAnnounce` 走 `skip`；不会弹泡 | 保持不变，并新增测试锁定：未知类型不生成气泡、不泄露 kind | 无。 |
| 长中文 | 旧文案在标题和正文重复，长句挤爆气泡 | 事项截断到可读长度，操作句永远保留在最后；不出现省略号后接句号 | 同场景。 |
| 值守条验收缺口 | `T-043 完成，等你确认`，缺口与内部「租约」混在气泡里 | 标签 `验收有缺口`，正文 `T-043 <报告里的 gap>`；`aria-label` 带「点开项目进度，在等你确认里通过或标有问题」 | 点小气泡进入项目进度并展开该工单；截图 `docs/evidence/pm-prompts/charrail-gap.png`。 |

## 3. 修的三个共性问题

1. **内部状态名**：`sponsor-gate`、`deliverable-ready`、`ask-sponsor`、`decision-escalation`、`plan-confirm`、`done`、`status`、`engage returned` 不再出现在用户文字里。未知键直接丢弃。
2. **重复文本**：标题只说「是什么事」，正文只说「哪一项 + 去哪里」；不再出现标题与正文同一句、或模块名与动作重复。
3. **同事件重复提醒**：
   - 有 `engageId` 的外包仍按 `engage + kind` 去重。
   - PM 的 `sponsor-gate` / `deliverable-ready` 没有 `engageId`，改为按 **kind + 正文内容指纹** 去重：同一事项换文件名重写不会重复弹；事项变了才提醒。
   - 收件箱仍按同一个 key 合并，不新增同事件行。

## 4. 验证

| 项 | 命令 / 证据 |
|---|---|
| 全量回归 | `npm test` → 330/330 通过 |
| 真实产物气泡 | `QT_QPA_PLATFORM=offscreen node_modules/electron/dist/electron.exe scripts/pm-prompt-shot.js` |
| 值守条缺口气泡 | `QT_QPA_PLATFORM=offscreen node_modules/electron/dist/electron.exe scripts/charrail-shot.js` |
| 截图 | `docs/evidence/pm-prompts/plan.png`、`decision.png`、`accept.png`、`returned.png`、`legacy.png`、`long.png`、`charrail-gap.png` |
| 文本证据 | 同目录 `*.txt` 记录源文件、标题、正文、按钮；`unknown.txt` 记录未知类型 `announce=skip` |
| 真实入口 | 截图脚本点击 `去验收`，断言发送 `panel:project { root }` 且气泡收起；`npm test` 覆盖 `actionsVisible`、去重、长中文、未知类型 |

## 5. 已知限制

- 计划确认 / 拍板类没有可直接点的按钮：PM 的答复发生在 PM/Router 会话里，桌宠只给有效的回复措辞，不伪造一个做不到的按钮。
- `去验收` 打开项目进度后仍需用户点「通过 / 有问题」，这是验收台账的既有入口，本次没有改验收写入口。
- 本机真实截图取自 `~/.handoff/cache` 的 PM 产物；换机器没有这些文件时脚本会退化为临时 fixture，断言仍覆盖同样的文案与按钮规则。
