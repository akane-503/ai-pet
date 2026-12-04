# HANDOFF — Worker Claude Code 会话接入项目管理面板
<!-- ai-pet-project:{"root":"D:\\01_Projects\\Active\\ai-pet"} -->
<!-- ai-pet-handoff:{"host":"dsh","kind":"ticket-dispatch","ticketId":"T-074","workerId":"w-Claude-Code-会话接入项目管理面板","sessionLabel":"Claude Code 会话接入项目管理面板","promptPath":"D:/01_Projects/Active/ai-pet/.team/dsh-open/w-Claude-Code-会话接入项目管理面板.md","takeover":"/takeover Claude Code 会话接入项目管理面板"} -->

> project-team-pm ticket dispatch · host=dsh · ticket=T-074

## Takeover

```
/takeover Claude Code 会话接入项目管理面板
```

## 请新开 Worker 会话粘贴

在宿主里**新开**名为「Claude Code 会话接入项目管理面板」的 Worker 会话（不要在 Router/$pm 会话里继续实现），
打开并粘贴：`D:/01_Projects/Active/ai-pet/.team/dsh-open/w-Claude-Code-会话接入项目管理面板.md`

Ticket：T-074 — Claude Code 会话接入项目管理面板
Goal：本机 Claude Code 正在 E:/07_Study/School/具身智能（有 .team）工作，但桌宠项目面板/驾驶舱不显示该会话与项目。要求：从 Claude Code 本地 transcript 读 cwd/标题/最近输入，纳入项目候选；项目有 .team 时面板可切到该项目并读 PM status；驾驶舱/值守条把活跃 Claude 会话显示为 host=claude 的外部执行会话（项目、标题、最近活动、可见工单关联），不伪造 ticket 状态；多项目/多会话按最近真实输入排序并可切换；无 .team/过期/大 transcript 降级。证据：真实具身智能会话与 ai-pet 对照；npm test 全绿。

Router 只盯 status / ask-sponsor；实现由本 Worker 完成。
