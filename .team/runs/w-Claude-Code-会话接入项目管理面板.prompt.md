你是 Worker（不是 Router），负责工单 T-074：Claude Code 会话接入项目管理面板。
代码工作树：D:/01_Projects/Active/ai-pet.wt/w-Claude-Code-会话接入项目管理面板（分支 team/w-Claude-Code-会话接入项目管理面板）。只在这里改；不要 push/merge/切分支。
现状：Claude Code 的 transcript 只用于转接；项目面板/驾驶舱只显示 PM status 的工单，看不到 Claude Code 正在 E:/07_Study/School/具身智能（有 .team）的会话。
目标：1) 从 ~/.claude/projects/**/*.jsonl 读 cwd/标题/最近真实输入，纳入项目候选；项目有 .team 时面板可切到该项目并读其 PM status；2) 驾驶舱/值守条把活跃 Claude 会话显示为 host=claude 的外部执行会话（项目、标题、最近活动、可见工单关联）；不伪造 ticket 状态；3) 多项目/多会话按最近真实输入排序并可切换；无 .team/过期/大 transcript 降级。
验收：npm test 全绿（工作树无 node_modules 时 NODE_PATH=D:/01_Projects/Active/ai-pet/node_modules）；用真实具身智能会话与 ai-pet 对照出证据。
完成后回写：node D:/01_Projects/Active/project-team-pm/bin/team.mjs ticket report --id T-074 --kind ready --conclusion "一行结论" --gap "未完成项或空" --deliverable "team/w-Claude-Code-会话接入项目管理面板@<sha>"
只做本工单范围，不改 .team/ 控制面。