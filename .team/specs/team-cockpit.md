# 规格：团队进度驾驶舱（Team Cockpit）

> 管理员写于 2026-12-01。执行者只读本规格；实现范围以工单为准。
> 项目根：`D:/01_Projects/Active/ai-pet`。控制面：`D:/01_Projects/Active/ai-pet/.team`。

## 0. 要解决的问题

桌宠现有的「项目进度」读的是 PM 板，但 `.team` 里同时存在两套状态：

- PM 板：`.team/board.json`、`.team/tickets.json`、`.team/modules.json`（新版 `project-team-pm` CLI 写的）。
- 旧任务板：`.team/local/board.json`（旧版 `team.mjs` 写的，21 项视觉待验收全在这里）。

结果是：已完成票被显示成「等待验收」、真正等用户确认的 21 项完全不在视图里、工作树没有阶段分类。
驾驶舱要做的是**把两套状态和 git 事实合成一个诚实的阶段模型**，并让用户一眼看懂、能被主动提醒。

## 1. 两条泳道原则（最重要）

1. **git 事实优先于板面状态**：分支是否已合入 main、内容是否已通过 cherry-pick 进入 main，以 git 为准。
2. **needsHuman 单独成列**：「等你确认」只放需要用户亲眼看屏幕的项；不要和「待管理员验收」混在一起。
3. **不猜、不写**：radar 只读；不调用 accept/integrate/merge/reject，不改 `.team/**`，不删除工作树。
4. **状态可以重叠，泳道必须唯一**：按下面的优先级归入唯一泳道，其余事实作为徽标展示。

## 2. 数据源（全部只读）

### 2.1 PM 状态

- 调用：`node <pmCli> status --json`，cwd = 项目根。
- `pmCli` 解析顺序：环境变量 `TEAM_PM_CLI`（绝对路径）→ `%APPDATA%/npm/node_modules/project-team-pm/bin/team.mjs`。
- Electron 主进程内调用时 env 加 `ELECTRON_RUN_AS_NODE=1` 并 `delete env.NODE_OPTIONS`（沿用 `project-status.js` 的做法）。
- 关键字段：`schemaVersion`（必须 1）、`repo.root`、`charter{goal,acceptance,confirmed}`、`ticketSummary{total,counts,ids,labels}`、`modules[]`、`workers[]`、`hosts[]`、`personQueue[]`、`writebacks[]`、`engagements[]`、`git`。
- **注意**：`workers[].stage` 已知会滞后（已完成票仍写 `for-review`）。阶段不要直接信它；以 `.team/tickets.json` 的 `tickets[].status` 和 `reports[]` 为主，`workers[]` 只用于宿主/心跳/运行日志。

### 2.2 PM 票

- 文件：`.team/tickets.json`，结构 `{tickets:[{id,title,goal,status,assignment:{workerId,sessionLabel,worktree,branch,sessionId},reports:[{kind,stage,conclusion,gap,deliverable,at}],nodeId}]}`。
- `status` 取值：`open|assigned|working|waiting|ready|blocked|failed|done|ended|canceled`。
- 取最近一条 `reports[]` 作为 `summary`、`gap`、`at`、`deliverable`。

### 2.3 旧任务板

- 文件：`.team/local/board.json`，结构 `{tasks:{"T-033":{id,title,status,module,needsHuman,blockedReason,rework,dispatch:{worktree,branch,baseSha},claim:{owner,expiresAt},sessionName,sessionId,evidence:[{head,exit,files,command,at,needsHuman}],integration:{mergeSha,gateExit},acceptedAt}}}`。
- `status` 取值：`待认领|进行中|待验收|已集成|已完成|关闭|阻塞|等人|待仲裁|驳回`。
- **legacy 的 `needsHuman` 与最近证据的 `needsHuman` 任一为 true，即视为需要人工确认。**

### 2.4 Git 事实

- 主仓 main 的 tip：`git -C <root> rev-parse main`。
- 分支落地判定（按顺序，全部用 `--no-optional-locks --no-pager -c core.fsmonitor=false -c core.hooksPath=`）：
  1. `git merge-base --is-ancestor <branch> main` → `landed: 'ancestor'`。
  2. 否则 `git cherry main <branch>`：`+` 前缀 = main 没有的补丁，`-` 前缀 = 已在 main。
     - `notUpstream === 0 && upstream > 0` → `landed: 'content'`（内容已通过 cherry-pick/重做进入 main，但提交号不同）。
     - 否则 `landed: false`。
  3. 分支不存在或 git 失败 → `landed: 'unknown'`，不要抛错。
- 变更文件数：`git diff --name-only main...<branch>`（失败给 null）。
- 工作树：沿用 `project-status.js` 的 `git worktree list --porcelain -z` 解析；每棵树补 `head`（`rev-parse --short HEAD`）与 `dirty`（`status --porcelain -z` 计数，失败 -1）。
- 性能：每个分支的 git 调用可并行；结果在内存缓存 60 秒。`status --json` 调用超时 20 秒，失败时回退到缓存/legacy，不阻塞 UI。

### 2.5 活动心跳

按优先级取：

1. PM `workers[]` 对应 `run`：`{running,idleSec,stale,log,cwd,lastLine,tokensUsed,changedFiles}`。
2. `.team/runs/<workerId>.<host>.log` 的 mtime（目录不存在则跳过）。
3. 绑定工作树里 `git status --porcelain` 非空且 HEAD 提交时间较新。
4. 都没有 → `null`（显示「还没有运行记录」）。

`idleMinutes = (now - lastActivityAt) / 60000`。

### 2.6 本地验收台账（radar 只读）

- 路径：`%APPDATA%/AI 桌宠/team-acks.json`（Electron 的 `app.getPath('userData')` 就是该目录；radar 接收 `userDataDir` 参数，测试传临时目录）。
- 结构：`{version:1, acks:{"T-033":{decision:"ok"|"issue", at:"ISO", head:"...", note:"", by:"sponsor"}}}`。
- 作用：`ok` 让 needsHuman 项离开「等你确认」，归入「已落地」；`issue` 归入「卡住」并显示 note。
- **radar 不写台账**；写操作属于 cockpit 模块。

## 3. 阶段与泳道

输入统一的 item（PM 票 / legacy 任务各一条），按以下优先级归入**唯一**泳道：

```
archived  = pmStatus ∈ {done,ended,canceled} 或 legacyStatus ∈ {已完成,关闭}
blocked   = status ∈ {blocked,failed,待仲裁,阻塞} 或 blockedReason 非空
           或 (working 且 lease 过期) 或 (working 且 idleMinutes > 180)
needsHuman = legacy.needsHuman || lastEvidence.needsHuman
landed    = git.landed ∈ {ancestor,content} 或 integration.mergeSha 是 main 祖先
submitted = pmStatus ∈ {ready} 或 legacyStatus ∈ {待验收,已集成}
working   = pmStatus ∈ {assigned,working} 或 legacyStatus ∈ {进行中}
queued    = 其余（open/待认领）

泳道优先级（自上而下，命中即停）：
1. archived 且 !needsHuman                    → landed
2. blocked                                    → blocked
3. needsHuman && !acked.ok                    → confirm   （徽标：已合入 main / 未合入）
4. landed                                     → landed
5. working                                    → working
6. submitted                                  → review
7. queued                                     → queued
```

特殊情况：

- `needsHuman && acked.issue` → `blocked`（显示「你说有问题：<note>」）。
- `needsHuman && acked.ok` → `landed`（显示「你已确认 · 合入/未合入」）。
- 同一票在 PM 与旧板各有一条时，按 `id` 去重：优先 PM 记录，旧板作为 `legacy` 字段附上（当前两套 ID 空间会撞车，**必须在输出里带 `source: 'pm'|'legacy'`**，不要按 ID 合并不同来源）。

## 4. 输出模型（radar 对外 API）

```js
buildRadar({ projectRoot, userDataDir, status, tickets, legacyBoard, worktrees, gitFacts, now })
  -> {
    generatedAt,
    project: { name, goal, charterConfirmed },
    counts: { confirm, review, working, queued, landed, blocked },
    live: [ { id, source, title, host, hostLabel, character, stage, summary, lastActivityAt, idleMinutes, worktree, branch, needsHuman, landed, evidenceAt } ],
    lanes: [ { key:'confirm', label:'等你确认', items:[Item] }, ... ],
    worktrees: { active:[], landed:[], scratch:[], orphan:[], summary:{ total, cleanable } },
    attention: [ { id, kind:'stale'|'blocked'|'lease-expired', summary } ],
    sources: { pm: 'ok'|'failed', legacy: 'ok'|'missing', git: 'ok'|'partial' }
  }
```

Item 至少包含：

```js
{ id, source:'pm'|'legacy', title, stage, lane, host, hostLabel, character,
  sessionLabel, worktree, worktreeRegistered, branch,
  lastActivityAt, idleMinutes, needsHuman, landed: 'ancestor'|'content'|false|'unknown',
  summary, gap, evidenceAt, ack: {decision,at,note}|null, badges: [] }
```

`badges` 用短词，例如 `['已合入 main','已部署','等你看样子','3 小时没动静']`。不要放路径。

## 5. 事件 diff（提醒）

`diffRadar(prev, next)` 输出事件列表：

```js
{ type:'submitted'|'landed'|'blocked'|'confirm-needed'|'recovered',
  id, source, title, fromLane, toLane, dedupeKey, at }
```

- `dedupeKey = ${id}:${fromLane}->${toLane}:${head || ''}`。
- 同 key 只在首次出现时发提醒；radar 维护 `%APPDATA%/AI 桌宠/team-radar-events.json`（radar 不写，事件模块写；见 cockpit 模块）。
- `confirm-needed` 只在「confirm 泳道数量增加」时产生，避免 21 条逐条轰炸。
- 静默时段复用 `src/main/notify.js` 的 `inQuietHours(spec)`。

## 6. 工作树分类

- `active`：被任意未归档 item 的 `worktree` 引用。
- `landed`：被 `landed` item 引用，且 `dirty === 0`。
- `scratch`：无 item 引用，且 basename 匹配 `product-|install-|local-|-local|before-`。
- `orphan`：其余无引用树。
- `cleanable` = landed 且 clean 且无活跃租约。**只是计数，不删除。**

## 7. 验收（数据层模块 m-team-radar）

1. `npm test` 全绿；新增测试写进 `scripts/test-module-tree.js`（不要改 `package.json`，它是保护文件）。
2. 测试必须覆盖：
   - legacy 21 项里「已合入但 needsHuman」→ confirm，徽标「已合入 main」；
   - 真没合入的 8 项 → confirm（未合入徽标）；
   - PM 已完成票不会出现在 review/working；
   - `landed: 'content'`（cherry 上游、0 个未上游）判定；
   - ack ok → landed；ack issue → blocked；
   - blocked 优先级高于 confirm；
   - `diffRadar` 去重：同一 key 第二次不产出；
   - 工作树四类分类与 cleanable 计数。
3. 提供 `node scripts/radar-preview.js --project D:/01_Projects/Active/ai-pet`：打印六泳道计数 + 每泳道前 5 条（id/标题/宿主/最后动作/落地状态），用于人工核对；只读。
4. 禁止：改 `.team/**`、改 `package.json`、调用任何写状态的 team 命令、删除工作树、联网。

## 8. 界面层模块 m-team-cockpit（依赖数据层）

- 面板「项目进度」首屏改为驾驶舱：顶部一句 `现在 N 个 Agent 在干 · M 项等你确认`；六泳道；卡片显示标题、宿主角色、最后动作、工作树短名、徽标；点开显示血统轨（main 上的合入点）、分支、日志入口与「通过 / 有问题」。
- 「通过 / 有问题」写本地台账 `team-acks.json`（通过主进程 IPC），**不改旧板状态**；有问题必须填一行原因。
- 工作树区按 进行中 / 已落地可清理 / 构建临时 分组；「可清理」需二次确认才执行 `git worktree remove`（保留分支）；v1 可只显示计数与入口，不做批量删除。
- 提醒：状态跃迁 → 桌宠气泡（聚合、去重、静默时段）或托盘角标数字（confirm+blocked）。点击气泡打开驾驶舱。
- 旧的「任务树 / 架构图」保留为「血统」次级视图，不再做默认首屏。
- 验收：`npm test` 全绿；`scripts/test-panel-visual.js` + 离屏截图（`out/teamboard/`）证明六泳道与卡片不越界；真实项目数据下首屏可读。

## 9. 角色值守条（m-charrail，依赖 m-team-radar；用户点名优先）

用户要的「一排模型立绘 / 小图标，分别弹出小气泡提醒」。这是提醒的主界面，不是面板里的装饰。

### 9.1 形态

- **默认开启**：桌宠旁边一条透明浮动条（`charrail` 窗口），横向一排 44–56px 高的角色头像，紧贴桌宠，跟随桌宠移动；桌宠隐藏时一并隐藏。
- 位置自动选边：桌宠在屏幕左半 → 条在右侧；右半 → 条在左侧；超出工作区时贴边并夹紧。多显示器按桌宠所在显示器的工作区计算。
- 窗口：无边框、透明、置顶、不占任务栏、不抢焦点（`focusable:false`、`showInactive`）；尺寸只覆盖角色条本身，不铺满屏幕；空白区域不响应点击。
- 收起态只显示 3 个角色 + `+N`；悬停或点击展开全部（最多 6 个 + `+N`）。设置项「角色值守条」可关闭，默认开。
- 没有立绘的宿主用同色首字圆片或小图标兜底，不阻塞。

### 9.2 每个角色的信息

一个宿主（host）= 一个角色；同一宿主多张工单用角标 `+N`。

- 头像：`assets/characters/<character>.png`（映射沿用 `src/main/module-status.js` 的 `HOST_CHARACTER`）。
- 状态环：在做（呼吸环，`prefers-reduced-motion` 时静态）/ 待验收或等你确认（剪贴板角标+数字）/ 卡住（警示角标+灰罩，悬停看原因）/ 空闲（降饱和）。
- 工单 chip：`T-017` + 一行短标题；悬停显示工作树短名、最后动作时间。
- 额度细环/侧条：按 `headroom` 填充，颜色分充足/偏低/用尽/未知；有速率显示 `↓2.1%/h`，没有显示百分比，免费额度标「免费」。
- 排序：在做 > 卡住 > 待验收 > 有额度的空闲 > 其他；最多 6 个 + `+N`。

### 9.3 角色小气泡（核心）

每个角色可以**独立弹一个自己的小气泡**，不共用桌宠的大气泡。

- 触发事件（来自 `radar-events` 的跃迁）：
  - `submitted` + needsHuman → 「T-017 完成，等你确认」
  - `landed` → 「T-038 已合入 main」
  - `blocked` / 3 小时无动作 / 租约过期 → 「3 小时没动静，可能卡住」
  - 额度状态变化（充足→低/用尽）→ 「额度剩 12%」
  - 同一角色最多同时 1 个气泡；全局最多 3 个；单个气泡停留 6 秒后收起。
  - 5 分钟内同一 `dedupeKey` 不重复；静默时段（沿用 `notify.js` 的 `inQuietHours`）只更新角标不弹气泡。
- 气泡内容一行，不超过 24 个汉字；不放大段日志、不放路径。
- 点击气泡 → 打开该条目的详情（工单卡片 / 额度页）；点击头像 → 展开该宿主的工单列表。
- 气泡出现/消失用 150ms 淡入淡出；不改变窗口大小导致桌宠抖动（气泡画在条内预留区域或独立小窗，二者选实现更稳的一种）。

### 9.4 数据

- 工单：`radar.live` 按 `host` 分组；`radar.hosts` 提供 `headroom/state/note/model/free/costCny`（数据层若未输出 `hosts`，本模块补上并加测试）。
- 事件：`diffRadar(prev, next)`；本模块负责写事件台账 `%APPDATA%/AI 桌宠/team-radar-events.json`（去重与冷却）。
- 消耗速率：优先复用 `src/main/usage-rate.js`；没有就只显示额度百分比，不发明数字。
- 不新增网络请求；不写 `.team`；不改现有桌宠角色选择逻辑。

### 9.5 验收

- `npm test` 全绿；新增渲染测试覆盖：默认开启、关闭开关、自动选边、3+`+N` 收起、四态环、气泡 24 字截断、同 key 去重、静默时段不弹。
- 离屏截图：在做 / 待验收 / 卡住 / 空闲四态各一张 + 气泡一张，存 `out/teamboard/charrail-*.png`。
- 真机检查：桌宠移动时值守条跟随、不抢焦点、空白区不挡点击；不弹命令行窗口。


