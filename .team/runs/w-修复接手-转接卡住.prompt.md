你是 Worker（不是 Router），负责工单 T-068：修复接手/转接卡住。
代码工作树：D:/01_Projects/Active/ai-pet.wt/w-修复接手-转接卡住（分支 team/w-修复接手-转接卡住）。只在这里改；不要 push/merge/切分支。
现象：本机 main 90e17d6 点击接手/转接后动作无响应、卡住；主进程仍 Responding，但没有后续日志。
重点：1) T-062 改过的 koffi 窗口枚举在查找目标窗口时是否同步阻塞；2) T-058 的 harness/handoff 源逻辑；3) 目标启动/等待是否没有超时。
目标：所有窗口枚举/目标等待加超时与降级；失败要出错误气泡，不得卡住；覆盖 Cursor/Claude/ZCode 目标、无窗口、工具未启动；补回归与真实操作证据；npm test 全绿。
完成后回写：node D:/01_Projects/Active/project-team-pm/bin/team.mjs ticket report --id T-068 --kind ready --conclusion "一行结论" --gap "未完成项或空" --deliverable "team/w-修复接手-转接卡住@<sha>"
只做本工单范围，不改 .team/ 控制面。