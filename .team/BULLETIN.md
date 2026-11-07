# 公告栏（BULLETIN）

> 项目：ai-pet · 唯一交接渠道 · 由 `team` CLI 维护，勿手改
> 协议见 [PROTOCOL.md](PROTOCOL.md)；状态真相在 `.team/local/board.json`；生成于 2026-11-07T22:09:08.218Z

## 已完成

| 任务 | 认领者（会话） | 状态 | 证据 | 阻塞 / 下一步 | 更新 |
|---|---|---|---|---|---|
| T-001 主进程与 Provider 可拆改进点盘点 | `b6371fc3` | 已完成 | `8531530` · 通过 · 1 文件 | — | 11-03 23:47 |
| T-002 渲染层与共享模块可拆改进点盘点 | `a52d7431` | 已完成 | `40d965e` · 通过 · 1 文件 | — | 11-03 23:47 |
| T-010 dogfood control-plane note | — | 已完成 | `69375df` · 通过 · 1 文件 | — | 11-05 09:49 |
| T-011 dogfood lineage finalize | — | 已完成 | `8f77544` · 通过 · 1 文件 | — | 11-05 09:56 |
| T-020 docs: Cursor session map for ai-pet | `【Exec·T-020】Cursor 会话地图` | 已完成 | `2f7502a` · 通过 · 1 文件 | — | 11-05 17:09 |
| T-021 docs: control-plane pointer | `【Exec·T-021】控制面指针` | 已完成 | `9a8dd8a` · 通过 · 1 文件 | — | 11-05 17:09 |

## 关闭

| 任务 | 认领者（会话） | 状态 | 证据 | 阻塞 / 下一步 | 更新 |
|---|---|---|---|---|---|
| T-022 气泡按内容适配并增加同风格高版轮廓 | `Exec·T-022·气泡自适应` | 关闭 | `9663816` · 通过 · 3 文件 | 由 T-027 实现设置样式，T-022 保留预览证据 | 11-07 17:25 |
| T-023 恢复 DSH NEXT 转接按项目切换工作区 | `Exec·T-023·DSH NEXT` | 关闭 | `21a250c` · 通过 · 5 文件 | 代码已以 0e73c93 落地 main（patch-id 与 21a250c 相同）；integration 对账转独立 CR。 | 11-07 17:48 |
| T-024 桌宠面板接入项目进度与外包交接 | — | 关闭 | — | 改用独立面板桥接，避开 T-023 正在写的 main.js。替代任务将沿用原验收目标。 | 11-07 02:46 |
| T-025 桌宠面板接入项目进度与外包交接 | `T-025 · 桌宠项目面板` | 关闭 | `d113615` · 通过 · 5 文件 | 任务树以 ec9dbff 落地 main（cherry-pick 自 d113615），面板回归 184/0；integration 分支对账转独立 CR。 | 11-07 17:43 |
| T-026 项目面板自动识别当前工作区 | — | 关闭 | `2fdc434` · 通过 · 1 文件 | 代码已以 cb6fd3e 落地 main（patch-id 与 2fdc434 相同）；面板检测后续由 T-025 任务树继续。 | 11-07 17:14 |
| T-027 气泡操作样式选择与设置预览 | `Exec·T-027·气泡样式设置` | 关闭 | `a8a9f73` · 通过 · 7 文件 | 以 7d59bdc merge 落地 main，npm test 184/0；三种样式 classic/orbit/edge 与设置卡片预览就绪，视觉微调走后续反馈。 | 11-07 17:39 |
| T-028 工作树可视化独立页面 | — | 关闭 | `9ae2c4d` · 通过 · 8 文件 | 以 9ae2c4d merge 落地 main：设置新增「项目工作树」图形页（主仓+分支节点、状态圆点、任务/租约/脏文件徽标），面板工作树列表瘦身为一行指引，npm test 184/0。 | 11-07 22:55 |
| T-029 Agent 架构思维导图页 | — | 关闭 | `1aa391b` · 通过 · 4 文件 | 以 1aa391b merge 落地 main：设置「Agent 架构」页改为思维导图（决策→工作线→执行节点，SVG 贝塞尔连线，节点挂任务状态徽标，点击展开执行者/工作树/租约/最近报告），org 数据补 blocker/sessionLabel，npm test 184/0。 | 11-08 04:13 |
| T-030 Agent 架构独立窗口与右键入口 | — | 关闭 | `78a3071` · 通过 · 8 文件 | 以 78a3071 merge 落地 main：独立 agentmap 窗口（1180×800，自动出图+图例+字体就绪重排），桌宠右键/托盘菜单新增「🧠 Agent 架构」入口，settings 页撤出，projectPanel 暴露面改为 panel+agentmap，npm test 184/0。 | 11-08 04:25 |
| T-031 架构图嵌入快捷面板视图切换 | — | 关闭 | `d052bff` · 通过 · 4 文件 | 三轮：以 d052bff merge 落地 main——架构图改面向用户呈现（根卡片带总进度条、工作中节点呼吸灯、最新报告直接铺开展示、PM 骨架节点自动折叠、状态按工作中→待验收→卡住排序），动画丝滑化（节点错峰入场、details 展开过渡、拉开/收起窗口尺寸补间），npm test 184/0。 | 11-08 05:21 |
| T-032 转接目标接入 Pi 并跟随其当前模型 | — | 关闭 | `930f998` · 通过 · 4 文件 | 以 930f998 merge 落地 main：AGENT_PRESETS 新增 pi（会话目录活跃检测、settings.json defaultModel 模型跟随选角色、cli 入口），agentSpec 支持 PATH CLI 预设，老配置自动补 dir 型新预设，npm test 185/0。 | 11-08 06:08 |

## 公告 / 通知

- 11-05 16:46 [manager] 命名会话：见 SESSION_MAP.md / .team/cursor-sessions/。窗口标题【Manager】【Exec·T-020】【Exec·T-021】【Integration】。
- 11-05 16:59 [manager] 布局：只开 ai-pet-team.code-workspace 一窗三根。现在 A=T-020，然后 B=T-021。其它窗关掉。
- 11-05 17:11 [manager] 全自动：scripts/team-auto.ps1。GUI 窗口可忽略。
- 11-05 17:16 [manager] 全自动：scripts/team-auto.ps1。GUI 窗口可忽略。
- 11-06 01:07 [manager] 工作区治理：task docs 全部回流 main（T-001/002/020/021，docs/ 4 份）；6 个 task worktree 已移除；本地杂物归档 archive/（HANDOFF×8、1.3.3 构建暂存）；product/* 差异盘点见 docs/product-branches-audit.md——product/quota 是最大汇合点，回流建议待批准。
- 11-06 18:54 [manager] T-022：执行提交 fd5fa0e，已择取到当前 main 为 bb84e5a，保留现有 1.3.3 工作区改动；当前工作区 npm test 180 项通过。Electron 离屏验证短对话、长通知、长金额、交接按钮与缩放/镜像；等待桌宠实机观感验收。team/integration 与 main 有既有历史冲突，合并预检发现 12 个冲突路径，独立分支同步待处理。
- 11-06 19:07 [manager] T-022 驳回：实机观感反馈：高版过方，气泡内滚动不可接受。改回圆润轮廓，正文免滚动，保留按钮。
- 11-06 19:11 [manager] T-022 返工：圆润云朵、取消气泡内部滚动，超长正文末行省略；执行提交 9b9b7aa 择取到当前 main 73f98d0。Electron 离屏 9 组与当前 npm test 180 项通过，待人工观感验收。
- 11-06 19:12 [manager] T-022 驳回：用户明确要求不改气泡形状，恢复全部原有轮廓，仅做文字适配且无内部滚动。
- 11-06 19:15 [manager] T-022 返工：恢复原 SVG，去掉高版轮廓；仅适配排版，保持无内部滚动。执行提交 730e59e 已择取到 main 9900c21，Electron 10 组、npm test 180 项通过，待人工验收。
- 11-06 19:16 [manager] T-022 驳回：截图复现额度气泡标题末字孤行、提示压到描边；在原 SVG 内按真实安全区域排版，并加入该截图场景验证。
- 11-06 19:24 [manager] T-022 返工：原 SVG 内逐行量测，自适应行距字号，无滚动。执行提交 2e59ec0 已择取到 main 4d5de4b，17 组 Electron 与 180 项 npm test 通过。截图额度首尾单行；长通知 200/280 字样例完整。待实机观感验收。
- 11-06 20:20 [manager] T-022 实机截图定位：运行的是 18:42 构建的已安装 1.3.3，app.asar 缺少排版模块。已构建 dist/bubble-layout-update/AI-Pet-Setup-1.3.3.exe；已装包与新包 src 逐文件核对仅气泡入口与 2 个排版模块不同。按 D-001 保留运行中的实例，待覆盖安装与实机验收。
- 11-07 02:11 [manager] T-022 驳回：文字排布观感过于方正；原轮廓内做自然层次和长文换行，保留完整显示、免滚动。
- 11-07 02:14 [manager] T-022 文字排版观感返工：标题与提示收口、正文中段展开、通知正文减轻字重；任务提交 3a15e34 择取到 main 063d16c。180 npm 与 17 Electron 场景通过。更新包 dist/bubble-text-refined/AI-Pet-Setup-1.3.3.exe 对比当前安装包的 src 仅 pet-bubble.css 改动，待实机观感验收。
- 11-07 02:20 [manager] T-022 驳回：交接操作从正文移到旁边，设计成独立的可点小气泡，保留正文轮廓与完整文字。
- 11-07 02:28 [manager] T-022：交接操作小气泡已提交 8e93dea，择取到 main fbe81c8；180 npm 测试、Electron 缩放/镜像/鼠标/Enter 通过，原 SVG 一致。更新包 dist/bubble-side-actions/AI-Pet-Setup-1.3.3.exe 已构建并校验内容，待实机验收。
- 11-07 02:39 [manager] T-022 驳回：用户确认操作小气泡改到大气泡右侧，随角色翻转，避开角色和窗口边缘。
- 11-07 02:42 [manager] T-022：按钮沿气泡右上缘向右下错落，翻面镜像。d64f550 已择取到 main 19a87e3，180 项测试通过，Electron 验证缩放、长标签、鼠标及 Enter。更新包 dist/bubble-upper-actions/AI-Pet-Setup-1.3.3.exe 已构建并确认打包 CSS，待实机验收。
- 11-07 02:45 [manager] T-022 驳回：右侧布局观感仍需调整。保留右侧位置，做低对比、紧凑的配套小气泡。
- 11-07 02:49 [manager] T-022 右侧按钮改为浅色底、细描边、统一高度，9663816 已择取到 main 5b768a7，Electron 镜像/最长文案/鼠标/Enter 通过。T-023 另行处理 DSH NEXT 工作区转接。
- 11-07 16:56 [manager] T-025 驳回：补齐完成、暂等、阻塞、失败和结束状态显示；实际项目已全部完成，当前面板缺少完成进度。
- 11-07 16:58 [manager] T-025 已接入 main 80ceb03；保留主仓既有未提交改动。主仓 npm test 181/181 通过；Electron 实测验证任务分组、外包交回刷新、目录错误、已完成 3 项统计与独立页面桥接隔离。体验包构建中，桌宠面板人工观感待验收。
- 11-07 16:59 [manager] T-025 体验包完成：dist/project-panel/win-unpacked/AI桌宠.exe。打包后的 asar 模块通过打包 exe 的 Node 模式读取 multi-agent（3 项 done），真实 Electron 面板加载 asar 验证刷新、交回、错误反馈和完成统计。该包由当前工作树构建，包含既有 WIP；保留当前安装实例，待用户实机观感。
- 11-07 17:00 [manager] T-023 提交 21a250c 已按补丁集成到 main 0e73c93，保留原 WIP。DSH NEXT 按完整路径匹配已注册项目，经项目新建入口及选中归属确认后预填，失败提示并保留剪贴板。当前 182 测试通过，实机只读验证入口，待真实切换验收。与 T-022 浅色小按钮合包 dist/bubble-dsh-next-fix/AI-Pet-Setup-1.3.3.exe，包内源码与 unpacked UIA 脚本已校验。
- 11-07 17:02 [manager] T-022 驳回：用户要求更圆并重新设计按钮布局，先看效果再打包，本轮只提供两种真实渲染预览。
- 11-07 17:06 [manager] T-025 驳回：用户要求自动识别当前项目并显示工作树；先实现项目状态和工作树部分，主进程识别适配待处理 T-023 写集。
- 11-07 17:07 [executor] T-022 等人：A/B Electron 候选已生成，仅 temp fixture；A圆泡两行短标签，B多瓣云朵+图标短字。等待用户选型，未改业务代码/提交/打包。预览 pet-bubble-candidate-A.png、pet-bubble-candidate-B.png。
- 11-07 17:07 [manager] T-022 本轮按用户要求仅预览，未合入和打包。A 独立圆泡两行标签，B 小云朵配图标短字。候选图 pet-bubble-candidate-A.png / pet-bubble-candidate-B.png 位于本次 visualizations 目录，2/3颗及镜像布局、命中已验证，等用户选方案。
- 11-07 17:08 [manager] T-022 用户否定圆泡/小云朵候选，要求更有想象力的整体设计。本轮继续仅探索真实渲染效果，主轮廓沿用原 SVG，待用户选定后再落地打包。
- 11-07 17:08 [manager] T-025 驳回：继续接入自动识别前端，按用户要求跟随当前项目。
- 11-07 17:12 [executor] T-022 等人：三种依附方式已 temp Electron 预览，主推打磨后的轻星轨（pet-bubble-concept-O-refined.png）；原纸签P/星轨O/工具带T保留。原主SVG与业务文件未变，待用户选型，未提交/打包。
- 11-07 17:12 [manager] T-022 重新构图探索：已做纸签、细弧操作、整体工具带三种真实 Electron 预览，细弧操作方案进一步打磨为 pet-bubble-concept-O-refined.png。只有 temp fixture，主 SVG与业务文件未修改，未打包，等待用户审美反馈。
- 11-07 17:15 [manager] 项目自动识别与工作树展示已纳入 main 7b19694 / cb6fd3e，主仓 184 项测试通过；独立体验包 dist/project-auto-worktrees/win-unpacked/AI桌宠.exe。识别 IPC 使用与转接一致的来源，旧版看板提示兼容状态。包由现有主工作树构建，含既有未提交改动。
- 11-07 17:17 [manager] T-025 驳回：实机反馈项目识别和无工作树状态不可见，需要明确展示识别结果。
- 11-07 17:23 [manager] T-025 驳回：用户要求同时展示 PM 任务、执行 Agent、进度与对应工作树，兼容旧版及新版 PM。
- 11-07 17:25 [manager] 应用变更 CR-001（additive）：无任务改动
- 11-07 17:25 [executor] T-022 等人：由 T-027 实现设置样式，T-022 保留预览证据
- 11-08 05:06 [manager] T-031 重开：追加面板拉开模式：打开项目进度折叠上方、向右扩宽，撤大图按钮
- 11-08 05:17 [manager] T-031 重开：面向用户重做架构图呈现 + 动画丝滑化（节点入场/呼吸灯/展开过渡/窗口尺寸补间）

## 外包 / 血缘（engagements）

| 包 | 方向 | 状态 | 范围 | 卡点 / 下一步 | 更新 |
|---|---|---|---|---|---|
| E-001 dogfood docs note | cursor→codex | accepted | T-010 | — | 11-05 09:49 |
| E-002 lineage finalize | cursor→claude-code | accepted | T-011 | — | 11-05 09:56 |
| E-003 dsh-smoke | cursor→dsh | cancelled | docs/** | — | 11-05 17:10 |

## 变更请求

| CR | 标题 | 级别 | 状态 | 受影响任务 |
|---|---|---|---|---|
| CR-001 | 气泡操作样式可在设置选择并提供视觉预览 | additive | 已应用 | T-022, T-027 |

---

> 规则：只由 CLI 写；证据必须可复核；一行一任务；不删行。
