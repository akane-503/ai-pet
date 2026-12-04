# HANDOFF — Worker 修复主气泡与 ziagent 悬停卡重叠
<!-- ai-pet-project:{"root":"D:\\01_Projects\\Active\\ai-pet"} -->
<!-- ai-pet-handoff:{"host":"dsh","kind":"ticket-dispatch","ticketId":"T-072","workerId":"w-修复主气泡与-ziagent-悬停卡重叠","sessionLabel":"修复主气泡与 ziagent 悬停卡重叠","promptPath":"D:/01_Projects/Active/ai-pet/.team/dsh-open/w-修复主气泡与-ziagent-悬停卡重叠.md","takeover":"/takeover 修复主气泡与 ziagent 悬停卡重叠"} -->

> project-team-pm ticket dispatch · host=dsh · ticket=T-072

## Takeover

```
/takeover 修复主气泡与 ziagent 悬停卡重叠
```

## 请新开 Worker 会话粘贴

在宿主里**新开**名为「修复主气泡与 ziagent 悬停卡重叠」的 Worker 会话（不要在 Router/$pm 会话里继续实现），
打开并粘贴：`D:/01_Projects/Active/ai-pet/.team/dsh-open/w-修复主气泡与-ziagent-悬停卡重叠.md`

Ticket：T-072 — 修复主气泡与 ziagent 悬停卡重叠
Goal：主气泡与 ziagent 悬停卡同显时重叠：截图 .team/local/evidence/T-070-user-screenshot.png 显示消耗速度气泡压住 ZCode 悬停卡；T-058 加的 Harness/模型/额度源字段让卡片更高。要求碰撞避让（卡片下移/横向错开或主泡上移），不遮挡文字；卡片信息层级压缩；覆盖多宿主、长文本、100/125/150% DPI、气泡超时收起；前后截图与回归；npm test 全绿。

Router 只盯 status / ask-sponsor；实现由本 Worker 完成。
