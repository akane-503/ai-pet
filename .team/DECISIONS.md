# 决策记录与审批（DECISIONS）

> 项目：ai-pet · 更新：2026-11-04
> 本文件是**决策真相**。执行会话不能直接拿全局/不可逆操作去问用户，必须先在这里等裁决。

## 决策者

- **唯一决策者**：manager（当前是「接管 ai-pet 项目管理」会话；没有 manager 时由主会话代管）。
- 用户只在**范围/预算**或 manager 明确无法判断时升级；执行会话不得绕过 manager 直接弹用户选项。
- 决策必须落到本文件：背景、选项、建议、影响、决定、理由、决策者、时间。

## 必须先决策的动作

1. 安装 / 卸载 / 静默安装 / 改注册表 / 改系统设置。
2. `taskkill`、关闭或重启 AI 桌宠/DSH 进程，批量结束会话。
3. 删除/覆盖用户数据、配置、凭据、工作树、分支。
4. `git reset --hard`、`push --force`、改写已发布历史。
5. 跨产品契约/架构变更、保护文件（package.json、lockfile、schema、入口注册）。
6. 其他不可逆或会影响用户当前正在使用的实例的操作。

## 执行会话规则

1. **停手**：不要先做，也不要直接 `ask_user_question` 让用户选。
2. 在本文件「待裁决」写一条：任务、背景、选项、建议、影响、需要谁批。
3. 等 manager 写「决定」后再动；紧急阻塞标 `等人`。
4. 裁决后把决定引用到任务/公告栏；不得静默改选项。

## 决策记录

### D-001 安装包真装验收

- 请求：`verify:install` / `verify:install:features` 会先 `taskkill` 6 个 AI 桌宠进程（约 2 个正在运行的实例），再静默安装、写注册表、卸载。
- 选项：
  1. 做：结束实例，跑完整安装/卸载验收（3–5 分钟）。
  2. 先别动：只跑产物自检 + 解包版 smoke；不写注册表、不杀进程。
- 决定：**选项 2，先别动**。
- 理由：不打断用户当前桌宠实例；安装/注册表属于全局破坏性操作，留到用户确认的维护窗口。
- 决策者：manager/主会话；时间：2026-11-04 21:17。
- 执行结果（2026-11-04 21:37）：
  - 在 `product-install` 工作树构建 1.3.3 安装包：`dist/installer/AI-Pet-Setup-1.3.3.exe`（112.6 MB）。
  - `node scripts/verify-installer.js` **通过**：安装包/固定入口 sha256/latest.yml/koffi/解包版 smoke 共 5 步，11 项 smoke 检查全过，退出码 0。
  - 未 `taskkill`、未静默安装、未写注册表；运行中的桌宠实例未受影响。
  - 构建坑：工作树 `node_modules` 是链接，electron-builder 会漏收 koffi；临时复制真实 `node_modules` 构建后已恢复链接，工作树 `git status` 干净。
- 后续：完整静默安装另开 D-002，必须由用户确认维护窗口后再做。

### D-005 跨工具 PM 独立仓 + main WIP 归档（用户拍板落地）

- 背景：用户确认 P1=B、P2=AB、P3=通用适配（Codex/Claude Code/Zcode）、P4/P5 授权合理默认。
- 决定：
  1. 控制面独立仓 `D:/01_Projects/Active/project-team-pm`；ai-pet 仍是产品试验场，CHARTER 只写桌宠并显式非目标「不做通用 PM」。
  2. main 脏树归档到本地分支 `wip/main-20261105`（不 push）；产品继续认 `team/integration`。
  3. Manager 加深 DECISIONS + 可选 managerd 队列；不自动决策。
- 决策者：用户拍板 + worker 落地；时间：2026-11-05。
- 执行结果：独立仓骨架可跑；本仓 CHARTER/LAYERS 已更新；未改业务代码路径指向（后续细修）。

### D-006 控制面改指 project-team-pm + product-* 合法工作树（P6）

- 背景：收口跨工具 PM；消除 doctor 对 product-* 的 ORPHAN 噪点；文档/技能路径改指独立仓。
- 决定：
  1. 真相源 = `D:/01_Projects/Active/project-team-pm`；本仓 `.team/tools/team.mjs` 从该仓 skill 复制刷新。
  2. doctor 将 `product-*`（及 `config.allowedWorktrees`）视为合法非任务树，不再报 ORPHAN_WORKTREE。
- 决策者：用户授权收口 + worker；时间：2026-11-05。
- 执行结果：status/doctor 可用；ORPHAN 六条消失；仅可能剩 INTEGRATION_DIRTY（既有）。

### D-021 旧任务板冻结，视觉验收改由驾驶舱台账记录

- 背景：旧板 `T-033..T-055` 共 21 项全部 `needsHuman`；其中 13 项代码已在 main（git 祖先核实），8 项未合或内容已在 main。旧板 `integrate` 依赖已废弃的 `team/integration`，继续走旧状态机只会持续产生「待验收」假象。
- 决定：
  1. 自 2026-12-01 起，旧板 `T-033..T-055` 冻结为历史视觉验收清单；不再对旧板执行 `integrate/accept`。
  2. 用户视觉验收结论改由驾驶舱写入本地台账 `%APPDATA%/AI 桌宠/team-acks.json`（通过/有问题 + 提交号 + 时间）；台账是验收结论记录，不冒充旧板状态。
  3. PM 板（`.team/tickets.json`、`.team/modules.json`）作为在途工作的唯一派工真源；旧板只作为「等你确认」历史队列显示。
  4. BULLETIN 的 21 行保留不删，另加公告说明冻结。
- 影响：桌宠首屏不再把 21 项算作「进行中」；用户可逐项确认；若工单需要返工，由经理另开模块。
- 复议：若用户要求恢复旧板状态机或迁移为 PM 票，需 CR 并保留回滚点。
- 决策者：manager；用户已在本会话确认「按方案开工」；时间：2026-12-01。


### D-022 前端/美术/UI-UX 优化批次（T-066..T-072）与并行覆盖授权

- 背景：用户 2026-12-04 要求「优化前端和美术、UI/UX 改顺畅一点，但不要太占内存 CPU」。manager 只读盘点后定位到七类具体问题：立绘 1254² 超规格（40 张 / 42 MB / 每张解码 6.3 MB，显示仅 44–240 px）、透明置顶窗里的 infinite box-shadow 动画（panel.html 的 gt-pulse/pm-pulse、pet.css 的 handoff-pulse、agentmap/moduletree 的 pulse）、桌宠每 mousemove 强制布局 + GPU 回读 + 常驻 1254² alphaCanvas、值守条/面板/模块树/转接菜单的整表重建冲掉 hover/焦点/滚动/展开态、设置页未接入 tokens.css（自成一套色值）、8–9px 字号低于令牌下限、点击目标 < 24px。
- 决定：
  1. 拆成 7 个任务：T-066 转接菜单、T-067 立绘分档与解析器、T-068 快捷面板、T-069 桌宠窗口、T-070 设置页、T-071 值守条、T-072 模块树与 Agent 架构。T-069..T-072 依赖 T-067 的 `src/shared/portrait-tier.js` 与 `assets/characters/tiers/`。
  2. **旧板 T-033..T-055 按 D-021 冻结，不做 integrate/accept**；它们仍被 CLI 的写集重叠判定算作活跃（判定是保守的目录级：任一方含通配符且字面前缀相容即判重叠），因此新任务一律 `dispatch --override-overlap`，机械记录见 ARB-036/037/038。
  3. 用户 2026-12-04 明确授权「全部授权我直接并行」。为把真实冲突压到最小：新任务**不碰** `src/renderer/pet-bubble.*`（T-033 未合入内容）、**不改** `assets/characters/` 既有立绘（分档产物只写入 `assets/characters/tiers/`）、**不碰** `src/main/**`（T-036/T-037/T-055 未合入内容）。
  4. **共享测试文件只允许最小追加式修改**：`scripts/test-data.js`、`test-behavior.js`、`test-panel-visual.js`、`test-pet-visual.js`、`test-module-tree.js` 允许多任务并行，但只准在末尾追加自己的断言块、不得重排或改写他人断言、既有断言失败必须先报告；合并由 manager 串行。每个任务另带独立新测试文件，`verify` 用 `npm test && node --test <新文件>`。
  5. `assets/**` 仍是保护目录：只有「只新增 tiers/ 产物」的 T-067 可带 `--allow-protected --reason` 提交。
  6. 不降门禁：`npm test` 必须全绿；`needsHuman` 的任务仍需用户 `--human-ok`，本决定不替代人工验收。
  7. 原图 42 MB 这轮**不动**（用户选择「这轮不动，只加分档」）：渲染层改用分档图，原图仍随包发布；安装包瘦身留作后续独立事项。
- 影响：本批次完成后，桌宠/值守条/面板/设置/模块树/架构页的常驻内存与空闲 CPU 应进一步下降（分档 + 去掉无限动画 + 去掉整表重建），UI 状态不再被轮询冲掉。基线参考：T-056 后空闲 26.7%→4.6%、760→307 MB。
- 风险与缓解：7 个任务共享 `src/renderer/`、`scripts/`、`assets/characters/` 目录，文件层面已尽量错开；集成时若出现真实语义冲突，按协议 §5.5「后到者改」串行化，并回本决定追加记录。
- 备注：派单时 CLI 用下一个 ARB 编号**覆盖**了 manager 手写的 ARB-036 决定正文（现 ARB-036/037/038 为机械覆盖记录），故决定正文改记于本条；手写版本仍在 git 历史 `828df76`。
- 决策者：用户授权 + manager；时间：2026-12-04。

### D-023 本批次集成路径：直接合入 main，不走 team/integration

- 背景：T-066 提交后执行 `integrate`，与 `team/integration` 产生 48 文件冲突（ARB-039）。冲突方是集成分支：它落后基线 320 提交且已分叉，D-021 早已判定该分支废弃。
- 决定：
  1. 本批次（T-066..T-073）**直接合入基线 `main`**：`git merge --no-ff task/T-0xx`，门禁 `npm test` 在 main 上跑，全绿才提交合入。这与 main 上已有的 `merge(task): T-063 / T-064` 做法一致。
  2. 不让执行者去 rebase 一个废弃分支（协议 §5.5「后到者改」的前提是集成分支是活的基线，这里不成立）。
  3. 旧板的 `integrate` 步骤对本批次跳过；任务在公告栏上停在「待验收」，等用户 `--human-ok`（这些任务都标了 needsHuman，管理层不代勾）。
  4. 新增的测试文件在合入时由集成者同步加进 `package.json` 的 `test` 脚本与 `scripts/release-files.js` 的白名单——`test-release.js` 断言「`npm test` 里列的每个脚本都必须进发布白名单」，漏加会让门禁变红（T-066 已踩过一次，已修）。
- 影响：合入节奏由 manager 串行控制；每个任务合入后 main 必须保持 `npm test` 全绿。
- 复议：若用户要求恢复 `team/integration` 作为集成分支，需先把它追平 main 并重跑门禁，再改回本决定。
- 决策者：manager；时间：2026-12-04。

### D-024 控制面补 host 写入端，让值守条卡片能显示工单

- 背景：用户 2026-12-04 问「为啥现在 ziagent minimax 没有工单」。manager 查实：**不是没有工单，是工单没有归属到宿主**。链路：`src/main/charrail.js:405` 按 `item.host` 分组 → `src/main/team-radar.js:397` 的 host 来自 `(runLog && runLog.host) || task.host` → **看板 64 个任务里 `host` 字段是 0 个**，`dispatch.host` 也是 0 个。所以所有工单都归到空 host 名下，任何头像卡片都拿不到，只剩项目名与上次活动（用户截图里那张 ZCode · MiniMax M4 卡就是如此）。
- 排除的方案：**按 sessionId 前缀推断宿主**。实测 53 个有 sessionId 的任务有三种形态——`agent_*`（19 个）、`/root/*`（约 30 个，其中含 `/root/zcode`、`/root/gemini` 这类**名字里带别的宿主**的）、8 位十六进制（4 个）。靠前缀推会把 `/root/gemini` 判成 gemini 宿主，**挂错头像**，故排除。
- 决定：
  1. **只补写入端，读取端不动**：`team-radar.js` 已直接读 `task.host`，宿主 id 口径见 `HOST_LABELS`（`codex`/`cursor`/`zcode`/`dsh`/`deepseek`/`claude`/`gemini`/`kimi`）。
  2. **legacy 看板 CLI 只存在于本仓** `.team/tools/team.mjs`（`cmdIntegrate`/`cmdAccept` 等 6 处；控制面仓 `project-team-pm` 的 `bin/team.mjs` 与 `skill/scripts/team.mjs` 里是 **0 处**，属 PM 工单线，非同一套）→ **不需要改另一个仓**。
  3. **host 记在 `claim` / `link` 时，不在派工时快照**：换工具重派会覆盖，永远反映「现在谁在干」。用户担心「要求改模型会对不上」——host 是**宿主**（哪个工具），模型是另一条独立的实时探测链路（`radar.hosts` 的 `observedModel`），改模型不影响工单归属；真正会让它对不上的是换工具，而这由「claim/link 时覆盖」兜住。
  4. 新增 `--host` 给 `link` 与 `claim`（可选；不传则保持原行为，不写 host，向后兼容）。
  5. 存量任务用 `link --host zcode` 补写（本批 T-066..T-079 都是 ZCode subagent 干的）。
- 影响：补上后值守条卡片才能显示「在干什么活/进度」（T-078 的 B 节才有真实数据可显示）；在那之前 T-078 会落到「暂无关联工单」分支——那是真实数据缺口，不是实现缺陷。
- 风险与缓解：`.team/tools/team.mjs` 是本仓运行时 CLI，`CONTROL_PLANE.md` 记载它由技能 `scripts/team.mjs` 复制刷新——若将来从控制面 refresh，会**覆盖掉本次 host 改动**。因此本决定必须同步回控制面仓，或在 refresh 前核对。已在回报中提示用户。
- 决策者：用户（选择「控制面记 host」并要求「pm 也顺带着改」）+ manager；时间：2026-12-04。

### D-025 submit 基线改用分叉点，修掉 rebase 后的 WRITE_VIOLATION

- 背景：T-077（额度与转接、任务接收情况）按裁决 rebase 到前进后的 main（`9af18c4`）后，`submit` 报 `WRITE_VIOLATION`，列出 19 个 main 带入的文件（`.team/CHANGES/CR-049.md`、`assets/characters/mistral.png`、`package.json`、`src/main/main.js`、`scripts/test-project-status-trees.js` 等）。T-077 相对 main 实际只有 5 个写集文件。公告栏记载 T-056 / T-074 踩过同一类问题。
- 根因（读 CLI 源码 `allChangedFiles()` 确认）：基线用 `task.dispatch.baseSha`（T-077 是 `79abe7a`）。任务 rebase 到前进后的 main 之后，`baseSha` 已经落在**分叉点之前**，于是 `git diff baseSha..HEAD` 把 main 在此期间新增的文件全算成执行者的改动。原有的兜底只在「集成分支 tip 是 HEAD 祖先且不是 baseSha 祖先」时改用集成分支，而 `team/integration` = `61649f6`（D-021 已弃用）不是 HEAD 祖先，兜底不生效。
- 排除的方案：
  1. **把 `dispatch.baseSha` 改成 main 当前 tip** —— 只能救一个任务，且执行者没有合规途径改控制面字段；下一个 rebase 的任务会再踩。
  2. **`git branch -f team/integration main`** —— 该分支被 `archive/worktrees/integration` 检出，force 移动会被 git 拒绝；而且它并不稳：条件要求集成分支**不是** baseSha 的祖先，main 一旦前进就会把新文件算进别人的 diff。
- 决定：`allChangedFiles()` 的基线改用 **`git merge-base <cfg.baseBranch> HEAD`**（分支与 main 的分叉点），原有集成分支兜底保留。
  - 未 rebase 的任务：`merge-base` 恰好等于 `baseSha`，**行为完全不变**（已对 T-083/T-085/T-088/T-089/T-090/T-091 六个工作树逐一验证一致）。
  - 已 rebase 的任务：基线落在 rebase 点，diff 只含自己的改动（T-077 实测得到恰好 5 个写集文件）。
  - 两者无共同祖先时 `merge-base` 失败（`allowFail`），回退到 `baseSha`，不抛错。
- 影响：执行者 rebase 之后可以正常 `submit`，不再需要 manager 手工合入 + 裁决绕过。Wave 1 六个任务若需要 rebase 也不会再被这个缺陷挡住。
- 风险与缓解：这是 `.team/tools/team.mjs` 上的**第二处本地补丁**（第一处是 D-024 的 `--host` 写入端）。`CONTROL_PLANE.md` 记载该文件由控制面仓 `skill/scripts/team.mjs` 复制刷新，refresh 会覆盖两处；已在 `CONTROL_PLANE.md` 的刷新步骤前加了警告与验证命令。长期应把两处补丁同步回 `project-team-pm`，尚未做。
- 决策者：manager；时间：2026-12-04。

### D-026 执行者收在 manager 会话名下：用原生子智能体派工，不再开顶层会话

- 背景：12-04 为了给执行者显式选模型与思考档，manager 改用 `CreateSession`（带 `model` 字段）开根会话。结果 T-087 / T-088 / T-089 / T-091 / T-093 五个执行者成了会话列表里五个独立的顶层会话，完成也不会自动通知，只能靠看门狗轮询看板。用户原话：「现在全都散在会话里了，收编好」。
- 根因：ZCode 的子智能体档位（`~/.zcode/agents/*.md`）只在会话上下文启动时加载。档位刚建好的那一轮里调用报 `Agent type not found`，于是绕道开了顶层会话。上下文压缩续接后，`exec-glm` / `exec-flash` / `exec-visual` / `explore-glm` / `watch-tasks` 已能在 manager 会话内直接调用（探针实测 `explore-glm` 落在 `GLM-5.4`）。
- 决定：
  1. 派工一律用会话内子智能体（工程 `exec-glm`、轻量 `exec-flash`、视觉 `exec-visual`、只读 `explore-glm`）。它们挂在 manager 会话名下，完成自动回报。
  2. 不再用 `CreateSession` 开顶层会话。实在要开，开完立刻 `SetSessionArchived` 归档，并在看板 `link` 登记。
  3. 已开出的五个顶层执行会话**不打断**：进度都在各自分支上，重派要重读上下文、白烧额度。就地归档——归档不影响执行（T-087 归档后实测仍为 `running`），只是移出会话列表；状态与证据仍只认看板。它们各自跑完提交后，队列里的 T-083 / T-085 / T-090 改用会话内子智能体接续。
  4. 看门狗改用原生 `watch-tasks` 子智能体。临时脚本 `/tmp/pm-watch-tasks.cjs` 已删除，不再在仓库或临时目录留脚本。
- 口径（用户定）：子智能体相关的东西一律收在 ZCode **原生子智能体目录** `~/.zcode/agents/`，由「设置 → Subagents」统一管理；不在 PM 控制面仓另建部署机制。
- 决策者：manager；时间：2026-12-04。
