# HANDOFF — Worker 修复主气泡消耗速度排版与值守卡白框错位
<!-- ai-pet-project:{"root":"D:\\01_Projects\\Active\\ai-pet"} -->
<!-- ai-pet-handoff:{"host":"dsh","kind":"ticket-dispatch","ticketId":"T-052","workerId":"w-修复主气泡消耗速度排版与值守卡白框错位","sessionLabel":"修复主气泡消耗速度排版与值守卡白框错位","promptPath":"D:/01_Projects/Active/ai-pet/.team/dsh-open/w-修复主气泡消耗速度排版与值守卡白框错位.md","takeover":"/takeover 修复主气泡消耗速度排版与值守卡白框错位"} -->

> project-team-pm ticket dispatch · host=dsh · ticket=T-052

## Takeover

```
/takeover 修复主气泡消耗速度排版与值守卡白框错位
```

## 请新开 Worker 会话粘贴

在宿主里**新开**名为「修复主气泡消耗速度排版与值守卡白框错位」的 Worker 会话（不要在 Router/$pm 会话里继续实现），
打开并粘贴：`D:/01_Projects/Active/ai-pet/.team/dsh-open/w-修复主气泡消耗速度排版与值守卡白框错位.md`

Ticket：T-052 — 修复主气泡消耗速度排版与值守卡白框错位
Goal：按用户截图修复：1) 主气泡消耗速度页在长来源名时标题截断/换行、金额与说明层级混乱；2) 值守条 hover 小卡白色底板与气泡不匹配，气泡弹出/移动时底板不跟随。要求长名称截断合理、标题/金额/说明不乱换行；卡片底板与内容同尺寸同位置并随展开收起同步；覆盖 100/125/150% DPI，离屏截图证据，npm test 全绿。截图 .team/local/evidence/T-052-user-screenshot.png。

Router 只盯 status / ask-sponsor；实现由本 Worker 完成。
