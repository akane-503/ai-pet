你是 Worker（不是 Router），负责工单 T-075：把 T-073 的“小气泡显示时主气泡让位”rebase 到新 main。
代码工作树：D:/01_Projects/Active/ai-pet.wt/w-小气泡显示时主气泡让位（分支 team/w-小气泡显示时主气泡让位，当前 372a2ee）。只在这里改；不要 push/merge/切分支。
目标：git rebase main（f10e33c），解决与 T-074（Claude Code 会话接入）在 main.js/charrail/preload 的冲突；两者行为都要保留：卡片显示时主气泡让位/事件排队，以及 Claude 会话接入项目候选。
验收：npm test 全绿（工作树无 node_modules 时 NODE_PATH=D:/01_Projects/Active/ai-pet/node_modules）；提交（信息以 "T-075:" 开头）。
完成后回写：node D:/01_Projects/Active/project-team-pm/bin/team.mjs ticket report --id T-075 --kind ready --conclusion "一行结论" --gap "未完成项或空" --deliverable "team/w-小气泡显示时主气泡让位@<sha>"
只做本工单范围，不改 .team/ 控制面。