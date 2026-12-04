# HANDOFF — Worker 项目进度跟随真实在用工具
<!-- ai-pet-project:{"root":"D:\\01_Projects\\Active\\ai-pet"} -->
<!-- ai-pet-handoff:{"host":"zcode","kind":"ticket-dispatch","ticketId":"T-015","workerId":"w-m-项目进度跟随真实在用工具","sessionLabel":"项目进度跟随真实在用工具","promptPath":"D:/01_Projects/Active/ai-pet/.team/dsh-open/w-m-项目进度跟随真实在用工具.md","takeover":"$takeover 项目进度跟随真实在用工具"} -->

> project-team-pm ticket dispatch · host=zcode · ticket=T-015

## Takeover

```
$takeover 项目进度跟随真实在用工具
```

## 请新开 Worker 会话粘贴

在宿主里**新开**名为「项目进度跟随真实在用工具」的 Worker 会话（不要在 Router/$pm 会话里继续实现），
打开并粘贴：`D:/01_Projects/Active/ai-pet/.team/dsh-open/w-m-项目进度跟随真实在用工具.md`

Ticket：T-015 — 项目进度跟随真实在用工具
Goal：项目进度自动识别改为按「最近真实用户输入」选取当前项目（闲置工具的旧会话不再抢占，如 Codex 11-20 的微机）；ZCode 多活跃会话按最后发送账本选取而非僵尸 presence；识别到的目录无 .team 时保留上次有效目录并给明确提示；回归在册；npm test 全绿

Router 只盯 status / ask-sponsor；实现由本 Worker 完成。
