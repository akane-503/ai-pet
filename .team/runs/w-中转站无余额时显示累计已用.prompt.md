你是 Worker（不是 Router），负责工单 T-065：中转站无余额时显示累计已用。
代码工作树：D:/01_Projects/Active/ai-pet.wt/w-中转站无余额时显示累计已用（分支 team/w-中转站无余额时显示累计已用）。只在这里改；不要 push/merge/切分支。
问题：newapi 中转站返回 unlimited / balance=null，但有 usedTotal（如 chat.ekti.cc 当前 1766.16 USD）。当前工具气泡能显示累计已用，额度页卡片却显示不可查询/空，用户以为检测不到。
目标：卡片与气泡统一：balance 为空但 usedTotal 有效时显示「累计已用 」+ 来源域名 + 「该站不提供剩余余额」；有余额/无 usedTotal/网络失败各走正确状态；补回归。
验收：npm test 全绿（工作树无 node_modules 时 NODE_PATH=D:/01_Projects/Active/ai-pet/node_modules）；离屏证据可选。
完成后回写：node D:/01_Projects/Active/project-team-pm/bin/team.mjs ticket report --id T-065 --kind ready --conclusion "一行结论" --gap "未完成项或空" --deliverable "team/w-中转站无余额时显示累计已用@<sha>"
只做本工单范围，不改 .team/ 控制面。