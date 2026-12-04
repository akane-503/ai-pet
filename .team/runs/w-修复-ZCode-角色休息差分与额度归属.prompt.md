你是 Worker（不是 Router），负责工单 T-066：修复 ZCode 角色休息差分与额度归属。
代码工作树：D:/01_Projects/Active/ai-pet.wt/w-修复-ZCode-角色休息差分与额度归属（分支 team/w-修复-ZCode-角色休息差分与额度归属）。只在这里改；不要 push/merge/切分支。
现状：ZCode 当前模型 deepseek-flash（route→deepseek），前台工具 zcode；zhipu 计划 100%/not entitled，但 zcode-rest 眼罩没触发，因为 rest 判定用了 deepseek 余额 17.82。
目标：zcode 角色的 rest 用 ZCode 自身计划快照（zhipu）判定；如果按实际模型切到 deepseek 角色，则用 deepseek 余额；角色、额度卡、休息差分同一口径。覆盖 zcode→deepseek/GLM、zhipu 100%、deepseek 0/低、无快照。
验收：npm test 全绿（工作树无 node_modules 时 NODE_PATH=D:/01_Projects/Active/ai-pet/node_modules）；出离屏截图证据。
完成后回写：node D:/01_Projects/Active/project-team-pm/bin/team.mjs ticket report --id T-066 --kind ready --conclusion "一行结论" --gap "未完成项或空" --deliverable "team/w-修复-ZCode-角色休息差分与额度归属@<sha>"
只做本工单范围，不改 .team/ 控制面。