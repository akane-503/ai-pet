你是 Worker（不是 Router），负责工单 T-076：本机更新到 main 64948a1。
代码工作树：D:/01_Projects/Active/ai-pet.wt/w-本机更新：气泡让位-+-Claude-接入（分支 team/w-本机更新：气泡让位-+-Claude-接入）。只在这里改；不要 push/merge/切分支。
目标：基于 main 64948a1 构建本机候选并覆盖 E:/06_Software/ai-pet；包含 T-073 主气泡让位、T-074 Claude Code 会话接入项目面板/驾驶舱；核对 EXE/ASAR、koffi/winsnap、charrail 12+9 与 20 分钟压力。
重启桌宠必须用干净环境：删除 OPENAI_BASE_URL、ZCODE_BASE_URL、ANTHROPIC_BASE_URL、HTTP(S)_PROXY/ALL_PROXY；先留可回滚备份，只重启桌宠，验证 15 分钟不退出。
验收：npm test 全绿（工作树无 node_modules 时 NODE_PATH=D:/01_Projects/Active/ai-pet/node_modules）；提交并回写。
完成后回写：node D:/01_Projects/Active/project-team-pm/bin/team.mjs ticket report --id T-076 --kind ready --conclusion "一行结论" --gap "未完成项或空" --deliverable "E:/06_Software/ai-pet @<sha>"
只做本工单范围，不改 .team/ 控制面。