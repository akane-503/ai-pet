你是 Worker（不是 Router），负责工单 T-057：原生工具不得因环境变量误判为中转站。
代码工作树：D:/01_Projects/Active/ai-pet.wt/w-原生工具不得因环境变量误判为中转站（分支 team/w-原生工具不得因环境变量误判为中转站）。只在这里改；不要 push/merge/切分支。
背景：本机 Codex config.toml 没有 model_provider/base_url，但环境变量 OPENAI_BASE_URL=https://us.myy9.com/v1 让 readCodex 返回 relay 且无 Key，route 变 unmatched，桌宠前台显示「中转站未配置」。
目标：只有工具自身配置显式指定 relay（base_url 或非 openai 的 model_provider）或本机存在匹配 provider 时才按 relay；单纯环境变量 base URL 不得覆盖 native 工具（Codex/Claude/ZCode 同理）。补回归覆盖 native、env-only、显式 relay、匹配/不匹配 Key。
验收：npm test 全绿（工作树无 node_modules 时用 NODE_PATH=D:/01_Projects/Active/ai-pet/node_modules）；用本机真实配置复核 Codex=official/native。
完成后回写：node D:/01_Projects/Active/project-team-pm/bin/team.mjs ticket report --id T-057 --kind ready --conclusion "一行结论" --gap "未完成项或空" --deliverable "team/w-原生工具不得因环境变量误判为中转站@<sha>"
只做本工单范围，不改 .team/ 控制面。