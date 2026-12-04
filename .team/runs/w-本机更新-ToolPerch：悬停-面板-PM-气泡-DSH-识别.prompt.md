你是 Worker（不是 Router），负责工单 T-049。先完整读工作包并严格按目标与验收执行：
  D:\01_Projects\Active\ai-pet\.team\dsh-open\w-本机更新-ToolPerch：悬停-面板-PM-气泡-DSH-识别.md

1. 代码目录是独立 git 工作树：D:/01_Projects/Active/ai-pet.wt/w-本机更新-ToolPerch：悬停-面板-PM-气泡-DSH-识别（分支 team/w-本机更新-ToolPerch：悬停-面板-PM-气泡-DSH-识别）。只在这里改；不要 push / merge / 切分支；完成后在本分支 commit（信息以 "T-049:" 开头），提交失败就把改动留在工作树。
2. 不要在用户桌面弹出窗口：GUI 代码与测试用离屏模式（如 QT_QPA_PLATFORM=offscreen）。
3. 完成或卡住时在 D:\01_Projects\Active\ai-pet 执行一行回写：
   node D:\01_Projects\Active\project-team-pm\bin\team.mjs ticket report --id T-049 --kind ready|blocked --conclusion "一行(<200字)" --gap "未完成项或空" --deliverable "主要文件"
   遇到额度/403 也照此回写（--kind blocked），系统会自动改派。
4. 只做本工单范围。
5. 如果工作树里已有未提交改动，那是你上一次的进度：先 git status / git diff 看清楚，在此基础上继续，不要推倒重来。