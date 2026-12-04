你是 Worker（不是 Router），负责工单 T-056：子 Agent 确认入口与主宠立绘归属。
代码工作树：D:/01_Projects/Active/ai-pet.wt/w-子-Agent-确认入口与主宠立绘归属（分支 team/w-子-Agent-确认入口与主宠立绘归属）。只在这里改；不要 push/merge/切分支。
目标：1) 子 Agent 处于等你确认时，点击值守条工单卡/气泡打开项目管理驾驶舱的「等你确认」泳道并选中该事项，直接可见通过/有问题操作；2) 多工具多项目并行时主宠立绘与子 Agent 不对应：悬停/点击值守条某宿主时主宠临时切到该宿主角色，离开恢复前台工具角色；卡片带宿主/项目标识；不破坏前台识别与 260ms 缓冲。
验收：覆盖多项目多宿主、等待确认/进行中、100/125/150% DPI；出离屏截图证据；npm test 全绿（工作树无 node_modules 时用 NODE_PATH=D:/01_Projects/Active/ai-pet/node_modules）。
完成后回写：node D:/01_Projects/Active/project-team-pm/bin/team.mjs ticket report --id T-056 --kind ready --conclusion "一行结论" --gap "未完成项或空" --deliverable "team/w-子-Agent-确认入口与主宠立绘归属@<sha>"
只做本工单范围，不改 .team/ 控制面。