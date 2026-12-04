# HANDOFF — Worker 恢复额度页各源余额并修复 ZCode 匹配
<!-- ai-pet-project:{"root":"D:\\01_Projects\\Active\\ai-pet"} -->
<!-- ai-pet-handoff:{"host":"dsh","kind":"ticket-dispatch","ticketId":"T-051","workerId":"w-恢复额度页各源余额并修复-ZCode-匹配","sessionLabel":"恢复额度页各源余额并修复 ZCode 匹配","promptPath":"D:/01_Projects/Active/ai-pet/.team/dsh-open/w-恢复额度页各源余额并修复-ZCode-匹配.md","takeover":"/takeover 恢复额度页各源余额并修复 ZCode 匹配"} -->

> project-team-pm ticket dispatch · host=dsh · ticket=T-051

## Takeover

```
/takeover 恢复额度页各源余额并修复 ZCode 匹配
```

## 请新开 Worker 会话粘贴

在宿主里**新开**名为「恢复额度页各源余额并修复 ZCode 匹配」的 Worker 会话（不要在 Router/$pm 会话里继续实现），
打开并粘贴：`D:/01_Projects/Active/ai-pet/.team/dsh-open/w-恢复额度页各源余额并修复-ZCode-匹配.md`

Ticket：T-051 — 恢复额度页各源余额并修复 ZCode 匹配
Goal：复现：ZCode 前台显示当前中转站暂无额度；0a6cd15 后 route 不匹配的已启用源（Codex/Zhipu 等）被隐藏，余额页只剩 DeepSeek/Cursor。要求所有启用源照常显示自己的余额/窗口，route 只决定当前工具归属不隐藏其他源；ZCode 按实际模型（DeepSeek）或 ZCode 计划显示；禁用源不刷新不复活；覆盖 matched/unmatched/manual、切模型、无 Key；回归在册，npm test 全绿，提交可回滚候选。

Router 只盯 status / ask-sponsor；实现由本 Worker 完成。
