你是 Worker（不是 Router），负责工单 T-069：本机更新到 main 3f092b6。
代码工作树：D:/01_Projects/Active/ai-pet.wt/w-本机更新：接手-转接卡住修复（分支 team/w-本机更新：接手-转接卡住修复）。只在这里改；不要 push/merge/切分支。
目标：基于 main 3f092b6 构建本机候选并覆盖 E:/06_Software/ai-pet；包含 T-068 交接枚举/会话扫描 worker + 超时降级；核对 EXE/ASAR、koffi/winsnap、接手菜单 23~46ms、无冻结、20 分钟压力。
重启桌宠必须用干净环境：删除 OPENAI_BASE_URL、ZCODE_BASE_URL、ANTHROPIC_BASE_URL、HTTP(S)_PROXY/ALL_PROXY；先留可回滚备份，只重启桌宠，验证 15 分钟不退出。
验收：npm test 全绿（工作树无 node_modules 时 NODE_PATH=D:/01_Projects/Active/ai-pet/node_modules）；提交并回写。
完成后回写：node D:/01_Projects/Active/project-team-pm/bin/team.mjs ticket report --id T-069 --kind ready --conclusion "一行结论" --gap "未完成项或空" --deliverable "E:/06_Software/ai-pet @<sha>"
只做本工单范围，不改 .team/ 控制面。