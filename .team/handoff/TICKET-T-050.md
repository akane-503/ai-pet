# HANDOFF — Worker 修复 ZCode 当前工具的额度源匹配（改派）
<!-- ai-pet-project:{"root":"D:\\01_Projects\\Active\\ai-pet"} -->
<!-- ai-pet-handoff:{"host":"codex","kind":"ticket-dispatch","ticketId":"T-050","workerId":"w-修复-ZCode-当前工具的额度源匹配-r1","sessionLabel":"修复 ZCode 当前工具的额度源匹配（改派）","promptPath":"D:/01_Projects/Active/ai-pet/.team/dsh-open/w-修复-ZCode-当前工具的额度源匹配-r1.md","takeover":"$takeover 修复 ZCode 当前工具的额度源匹配（改派）"} -->

> project-team-pm ticket dispatch · host=codex · ticket=T-050

## Takeover

```
$takeover 修复 ZCode 当前工具的额度源匹配（改派）
```

## 请新开 Worker 会话粘贴

在宿主里**新开**名为「修复 ZCode 当前工具的额度源匹配（改派）」的 Worker 会话（不要在 Router/$pm 会话里继续实现），
打开并粘贴：`D:/01_Projects/Active/ai-pet/.team/dsh-open/w-修复-ZCode-当前工具的额度源匹配-r1.md`

Ticket：T-050 — 修复 ZCode 当前工具的额度源匹配
Goal：复现当前工具 ZCode 显示「当前中转站暂无额度」：ZCODE_BASE_URL=https://zcode.z.ai 与 zhipu 源 api.z.ai 不匹配；ZCode 实际模型为 DeepSeek。按实际模型/计划选择额度源并显示，至少不回退为暂无；覆盖 ZCode 切模型、无 Key、DeepSeek/Zhipu 两路；回归在册，提交可回滚候选。

Router 只盯 status / ask-sponsor；实现由本 Worker 完成。
