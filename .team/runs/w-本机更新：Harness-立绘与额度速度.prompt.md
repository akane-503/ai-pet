你是 Worker（不是 Router），负责工单 T-064：本机更新到 main 0d5f184。
代码工作树：D:/01_Projects/Active/ai-pet.wt/w-本机更新：Harness-立绘与额度速度（分支 team/w-本机更新：Harness-立绘与额度速度）。只在这里改；不要 push/merge/切分支。
目标：基于 main 0d5f184 构建本机候选并覆盖 E:/06_Software/ai-pet；包含 T-058 Harness/模型/HY 立绘与 T-059 额度速度；核对 EXE/ASAR、koffi/winsnap、charrail 12+9 与 20 分钟压力。
重启桌宠必须用干净环境：删除 OPENAI_BASE_URL、ZCODE_BASE_URL、ANTHROPIC_BASE_URL、HTTP(S)_PROXY/ALL_PROXY；先留可回滚备份，只重启桌宠，验证 15 分钟不退出。
验收：npm test 全绿（工作树无 node_modules 时 NODE_PATH=D:/01_Projects/Active/ai-pet/node_modules）；提交并回写。
完成后回写：node D:/01_Projects/Active/project-team-pm/bin/team.mjs ticket report --id T-064 --kind ready --conclusion "一行结论" --gap "未完成项或空" --deliverable "E:/06_Software/ai-pet @<sha>"
只做本工单范围，不改 .team/ 控制面。