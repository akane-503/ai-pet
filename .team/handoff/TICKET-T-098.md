# HANDOFF — Worker 修复桌宠透明窗口拦截桌面点击
<!-- ai-pet-project:{"root":"D:\\01_Projects\\Active\\ai-pet"} -->
<!-- ai-pet-handoff:{"host":"codex","kind":"ticket-dispatch","ticketId":"T-098","workerId":"w-m-v200-desktop-hit-test","sessionLabel":"修复桌宠透明窗口拦截桌面点击","promptPath":"D:/01_Projects/Active/ai-pet/.team/dsh-open/w-m-v200-desktop-hit-test.md","takeover":"$takeover 修复桌宠透明窗口拦截桌面点击"} -->

> project-team-pm ticket dispatch · host=codex · ticket=T-098

## Takeover

```
$takeover 修复桌宠透明窗口拦截桌面点击
```

## 请新开 Worker 会话粘贴

在宿主里**新开**名为「修复桌宠透明窗口拦截桌面点击」的 Worker 会话（不要在 Router/$pm 会话里继续实现），
打开并粘贴：`D:/01_Projects/Active/ai-pet/.team/dsh-open/w-m-v200-desktop-hit-test.md`

Ticket：T-098 — 修复桌宠透明窗口拦截桌面点击
Goal：复现新版右下角透明窗口实机吞点击；修正默认穿透和真实交互区域，仅保留桌宠可见区域、气泡、有效按钮点击。测桌面/托盘原坐标、100/125/150% 及显示/隐藏/移动后命中，确认正常再做本机候选。

Router 只盯 status / ask-sponsor；实现由本 Worker 完成。
