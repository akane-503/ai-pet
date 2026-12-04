你是 Worker（不是 Router），负责工单 T-048：把 T-038 的值守悬停修复 rebase 到新 main。

工作树：D:/01_Projects/Active/ai-pet.pm-worktrees/m-release-charrail-stability
分支：team/m-release-charrail-stability（当前 59fdaba，基于旧 main 58398bb）

目标：rebase 到 main（1865fc6），解决与 T-042（面板动效）/T-044（Cursor 模型）等已合入改动在 main.js、charrail 相关文件的冲突。保留 T-038 的核心修复：悬停卡 160ms 驻留 / 260ms 离开缓冲、卡片可悬停、主泡与头像卡上下分层、卡片车道只涨不缩；不要回退 main 已有的新逻辑。

步骤：
1. git status 确认工作树干净；有未提交改动先看清楚。
2. git rebase main。逐个解决冲突，门禁以 main 的新实现为准，只补回 T-038 独有行为。
3. 跑测试：工作树没有 node_modules，使用 NODE_PATH=D:/01_Projects/Active/ai-pet/node_modules npm test。
4. 提交（信息以 "T-048:" 开头）；不要 push、不要 merge、不要切分支。
5. 回写：
   node D:/01_Projects/Active/project-team-pm/bin/team.mjs ticket report --id T-048 --kind ready --conclusion "一行结论（<200字）" --gap "未完成项或空" --deliverable "team/m-release-charrail-stability@<sha>"
   失败或卡住用 --kind blocked。

只做本工单范围。不要改 .team/ 控制面，不要提交 .team/ 文件。
