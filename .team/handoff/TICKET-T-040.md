# HANDOFF — Worker 技能部署前先备份
<!-- ai-pet-project:{"root":"D:\\01_Projects\\Active\\ai-pet"} -->
<!-- ai-pet-handoff:{"host":"cursor","kind":"ticket-dispatch","ticketId":"T-040","workerId":"w-m-skill-backup","sessionLabel":"技能部署前先备份","promptPath":"D:/01_Projects/Active/ai-pet/.team/dsh-open/w-m-skill-backup.md","takeover":"用 takeover 技能 技能部署前先备份"} -->

> project-team-pm ticket dispatch · host=cursor · ticket=T-040

## Takeover

```
用 takeover 技能 技能部署前先备份
```

## 请新开 Worker 会话粘贴

在宿主里**新开**名为「技能部署前先备份」的 Worker 会话（不要在 Router/$pm 会话里继续实现），
打开并粘贴：`D:/01_Projects/Active/ai-pet/.team/dsh-open/w-m-skill-backup.md`

Ticket：T-040 — 技能部署前先备份用户同名技能
Goal：覆盖或删除前，目标目录存在且内容与随包版本不一致时，先整目录复制到 ~/.handoff/backups/skills 下并在结果里带回备份路径；内容一致不备份。部署和移除仍然成功。test-skills.js 覆盖：不同内容时备份等于原内容、移除同理、内容一致无备份。npm test 全绿。

Router 只盯 status / ask-sponsor；实现由本 Worker 完成。
