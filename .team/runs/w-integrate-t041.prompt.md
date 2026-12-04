你是 Worker（不是 Router），负责工单 T-047：整合 T-041 的 DSH NEXT 识别到 main。

工作树：D:/01_Projects/Active/ai-pet.wt/w-m-v140-live-regression-r1-r2
分支：team/w-m-v140-live-regression-r1-r2（当前 593e15f，基于旧 main）

目标：把本分支 rebase 到 main（9f05504），解决与 T-045 koffi 修复的冲突；保留本分支的 DSH NEXT 前台识别（src/main/activity.js 等）和 docs/t041-live-regression.md。冲突处理原则：main 已有的 koffi 打包/校验实现为准，不要回退或重复实现；只保留 T-041 独有的 DSH NEXT 识别与必要文档。

步骤：
1. git status 确认工作树干净；若有未提交改动先看清楚，不要推倒。
2. git rebase main。预计冲突在 scripts/build-components.js、scripts/test-release.js、src/main/activity.js 等；逐个解决。
3. 跑门禁：工作树没有 node_modules，使用 NODE_PATH=D:/01_Projects/Active/ai-pet/node_modules npm test（在 worktree 根执行）。
4. 提交（信息以 "T-047:" 开头）；不要 push、不要 merge、不要切分支。
5. 回写：
   node D:/01_Projects/Active/project-team-pm/bin/team.mjs ticket report --id T-047 --kind ready --conclusion "一行结论（<200字）" --gap "未完成项或空" --deliverable "team/w-m-v140-live-regression-r1-r2@<sha>"
   失败或卡住用 --kind blocked。

只做本工单范围。不要改 .team/ 控制面，不要提交 .team/ 文件。
