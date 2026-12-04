你是 Worker（不是 Router），负责工单 T-055：本机更新 ToolPerch 到 main 3751f38。
代码工作树：D:/01_Projects/Active/ai-pet.wt/w-本机更新：ziagent-工单卡白框修复（分支 team/w-本机更新：ziagent-工单卡白框修复）。只在这里改；不要 push/merge/切分支。
目标：基于 main 3751f38 构建本机候选并覆盖 E:/06_Software/ai-pet；包含 T-053 ziagent 工单卡白底锚定/白框跟随；核对 EXE/ASAR、koffi/winsnap、charrail 离屏场景；备份后仅重启桌宠并验证 PID；失败恢复；不推远端；实机观感留人工。
工作树没有 node_modules：构建用 NODE_PATH=D:/01_Projects/Active/ai-pet/node_modules，Electron 用主仓 dist。保留 E 盘可回滚备份。
完成后回写：node D:/01_Projects/Active/project-team-pm/bin/team.mjs ticket report --id T-055 --kind ready --conclusion "一行结论" --gap "未完成项或空" --deliverable "E:/06_Software/ai-pet @<sha>"
只做本工单范围，不改 .team/ 控制面。