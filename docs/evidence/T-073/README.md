# T-073 小气泡显示时主气泡让位

## 结论

ziagent 值守条的小气泡/悬停卡/工单卡显示期间，桌宠主气泡让位：

- 悬停卡（hover）和点开的工单卡（pin）都会通知主进程，主进程立即让主气泡收起；
- 卡片期间到达的验收通知不丢，进入队列，卡片收起后补显；
- 卡片收起后，卡片出现前的额度/消耗速度主气泡恢复；
- 值守条自己的事件气泡也不和卡片抢位，卡片收起后按队列补显；
- 极端同显（状态晚到、渲染层还留着 `open`）由主进程二次让位 + `.bubble.yielding` CSS 兜底隐藏；
- 悬停卡信息层级压缩：项目/会话/工单/标题、Harness、模型、额度源、额度、最近活动保留，任务标题最多两行，模型与额度源合并为一行。

## 覆盖

- hover / pin 两种卡片
- 卡片期间事件气泡排队、卡片收起后补显
- 卡片前主气泡恢复
- 气泡超时：卡片期间排队的短暂状态提示在收起后显示，并按自己的秒数自动收起
- 长标题（T-073 长任务名）、多宿主（Codex / ZCode / DSH / Claude / Gemini）
- 100% / 125% / 150% DPI
- 极端同显 CSS 兜底

图片是真实 `pet.html` + `charrail.html` 两个离屏 BrowserWindow 的截图，按桌宠与值守条的相对位置拼到同一张桌面底图上；`before` 保留旧同显效果用于对比，`after` 为本次行为。

## 文件

| 文件 | 内容 |
|---|---|
| `t073-hover-before-100/125/150.png` | 旧行为：主气泡压住悬停卡 |
| `t073-hover-after-100/125/150.png` | 悬停卡显示时主气泡让位 |
| `t073-event-after-card-100/125/150.png` | 卡片期间到达的事件气泡，卡片收起后补显 |
| `t073-info-restored-100/125/150.png` | 卡片收起后恢复卡片前的额度主气泡 |
| `t073-pin-after-100/125/150.png` | pin 工单卡期间主气泡让位 |
| `t073-rail-event-125.png` | 值守条事件气泡出现，主气泡让位 |
| `t073-rail-event-deferred-125.png` | 悬停卡优先，事件气泡排队 |
| `t073-rail-event-restored-125.png` | 卡片收起，事件气泡补显 |
| `summary.json` | 每个场景的 DOM 状态断言与兜底计算结果 |

## 复现

```powershell
node_modules/electron/dist/electron.exe scripts/t073-shot.js
npm test
```

证据脚本末尾会断言：卡片出现时 `tip/list=true` 且主气泡 `open=false`；卡片期间事件通知不显示；卡片收起后通知/主气泡恢复；极端同显时 `.bubble` 计算样式为 `visibility:hidden; opacity:0; pointer-events:none`。
