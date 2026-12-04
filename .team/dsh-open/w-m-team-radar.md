# 团队驾驶舱·数据层

> project-team 工作包 · id=w-m-team-radar · role=L3_executor

你是命名 Worker 会话「团队驾驶舱·数据层」（非 Router）。
已分派 Ticket T-017：团队驾驶舱·数据层
目标/验收：实现六泳道雷达与事件 diff：合并 PM 票/旧板/git 事实/活动心跳，按 .team/specs/team-cockpit.md 第 2-6 节输出统一模型；测试并入 scripts/test-module-tree.js，npm test 全绿；纯只读，不改 .team 与 package.json。

完整规格（必读，在主仓 .team 里，不在你的工作树）：
`D:/01_Projects/Active/ai-pet/.team/specs/team-cockpit.md`

数据真相（只读，全部用绝对路径）：
- PM 票据/模块/状态：`D:/01_Projects/Active/ai-pet/.team/tickets.json`、`modules.json`、`board.json`
- 旧任务板：`D:/01_Projects/Active/ai-pet/.team/local/board.json`（21 项 needsHuman 全在这里）
- 你的工作树 `D:/01_Projects/Active/ai-pet.wt/w-m-team-radar` 里只有被 git 跟踪的 .team 子集，不要当运行数据源。

约束：只读；不要改 `D:/01_Projects/Active/ai-pet/.team/**`，不要改 `package.json`，不要调用 accept/integrate/merge/reject，不要删除工作树。测试追加到 `scripts/test-module-tree.js`。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-017 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-017
- Worker: w-m-team-radar
- Host: dsh
- 派工时间: 2026-12-01T12:13:12.003Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。

## 返工修复清单（2026-12-01 21:30，上一次进程中断，WIP 保留）

工作树里已有 WIP：`src/main/team-radar.js`、`scripts/radar-preview.js`、`scripts/test-module-tree.js`。
先 `git status` / `git diff` 看清，在此基础上继续，不要推倒重来。预览已能跑，但分类有 4 个 bug：

1. **归档优先**：legacy `关闭/已完成` 或 PM `done/ended/canceled` 一律归 `landed`，不管 `needsHuman` / `blockedReason`。现在 T-022 进了「卡住」、T-023 进了「等你确认」，都是错的。
2. **working 优先于 landed/confirm**：T-017（PM `assigned`，分支 `team/m-team-radar` 仍等于 main、只有未提交改动）被误判 `landed`，导致「进行中 0」。`landedOf` 在 `branchHead === mainHead` 时应返回 false；`laneOf` 把 working 判断放在 landed 和 needsHuman 之前。
3. **工作树分类**：`active` 只算被 `working`/`queued` 引用的树；`confirm`/`review` 的树按 landed→landed、未合入→orphan。现在「进行中 24」把 21 棵待确认树全算进去了。
4. **confirm 只收「待验收/已集成/ready」且 needsHuman 的项**；关闭项不进 confirm。目标：confirm 正好 21 条（T-033..T-055 的待验收）。

修完必须跑：

```text
node scripts/radar-preview.js --project D:/01_Projects/Active/ai-pet
  # 期望：进行中 >=1（T-017）· 等你确认 21 · 工作树 active 只含真正在跑的
npm test
```

- 删除 `scratch/` 探针，不要提交它。
- 在 `team/m-team-radar` 分支 commit（信息以 `T-017:` 开头）。
- 回写：`team ticket report --id T-017 --kind ready --conclusion "..." --gap "" --deliverable "..."`。
