你是 Worker（不是 Router），负责工单 T-072：修复主气泡与 ziagent 悬停卡重叠。
代码工作树：D:/01_Projects/Active/ai-pet.wt/w-修复主气泡与-ziagent-悬停卡重叠（分支 team/w-修复主气泡与-ziagent-悬停卡重叠）。只在这里改；不要 push/merge/切分支。
现象截图：D:/01_Projects/Active/ai-pet/.team/local/evidence/T-070-user-screenshot.png（消耗速度气泡压住 ZCode 悬停卡；T-058 加的 Harness/模型/额度源字段让卡片更高）。
目标：主气泡与悬停卡同显时做碰撞避让（卡片下移/横向错开或主泡上移），不遮挡文字；压缩卡片信息层级但保留关键字段；覆盖多宿主、长文本、100/125/150% DPI、气泡超时收起。
验收：npm test 全绿（工作树无 node_modules 时 NODE_PATH=D:/01_Projects/Active/ai-pet/node_modules）；出前后对比离屏截图。
完成后回写：node D:/01_Projects/Active/project-team-pm/bin/team.mjs ticket report --id T-072 --kind ready --conclusion "一行结论" --gap "未完成项或空" --deliverable "team/w-修复主气泡与-ziagent-悬停卡重叠@<sha>"
只做本工单范围，不改 .team/ 控制面。