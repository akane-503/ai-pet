你是 Worker（不是 Router），负责工单 T-073：小气泡显示时主气泡让位。
代码工作树：D:/01_Projects/Active/ai-pet.wt/w-小气泡显示时主气泡让位（分支 team/w-小气泡显示时主气泡让位）。只在这里改；不要 push/merge/切分支。
用户规则：ziagent 小气泡/悬停卡显示期间，主气泡不出现（让位）；卡片收起后主气泡恢复或补显；事件气泡不能丢，排队到卡片收起后显示；极端同显时再兜底避让。压缩悬停卡信息层级但保留关键字段。
现象截图：D:/01_Projects/Active/ai-pet/.team/local/evidence/T-070-user-screenshot.png。
覆盖 hover/pin、气泡超时、长文本、多宿主、100/125/150% DPI；出前后对比离屏截图；npm test 全绿（工作树无 node_modules 时 NODE_PATH=D:/01_Projects/Active/ai-pet/node_modules）。
完成后回写：node D:/01_Projects/Active/project-team-pm/bin/team.mjs ticket report --id T-073 --kind ready --conclusion "一行结论" --gap "未完成项或空" --deliverable "team/w-小气泡显示时主气泡让位@<sha>"
只做本工单范围，不改 .team/ 控制面。