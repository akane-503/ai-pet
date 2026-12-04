# HANDOFF — Worker 修复 ZCode 角色休息差分与额度归属
<!-- ai-pet-project:{"root":"D:\\01_Projects\\Active\\ai-pet"} -->
<!-- ai-pet-handoff:{"host":"dsh","kind":"ticket-dispatch","ticketId":"T-066","workerId":"w-修复-ZCode-角色休息差分与额度归属","sessionLabel":"修复 ZCode 角色休息差分与额度归属","promptPath":"D:/01_Projects/Active/ai-pet/.team/dsh-open/w-修复-ZCode-角色休息差分与额度归属.md","takeover":"/takeover 修复 ZCode 角色休息差分与额度归属"} -->

> project-team-pm ticket dispatch · host=dsh · ticket=T-066

## Takeover

```
/takeover 修复 ZCode 角色休息差分与额度归属
```

## 请新开 Worker 会话粘贴

在宿主里**新开**名为「修复 ZCode 角色休息差分与额度归属」的 Worker 会话（不要在 Router/$pm 会话里继续实现），
打开并粘贴：`D:/01_Projects/Active/ai-pet/.team/dsh-open/w-修复-ZCode-角色休息差分与额度归属.md`

Ticket：T-066 — 修复 ZCode 角色休息差分与额度归属
Goal：本机 ZCode 当前模型 deepseek-flash、route→deepseek，前台工具为 zcode；zhipu 计划 100%/not entitled，但 zcode-rest 眼罩未触发（rest 判定走了 deepseek 余额 17.82）。要求 zcode 角色的 rest 用 ZCode 自身计划快照（zhipu）判定；按实际模型切到 deepseek 角色时用 deepseek 余额；角色、额度卡与休息差分同一口径；覆盖 zcode→deepseek/GLM、zhipu 100%、deepseek 0/低、无快照；回归与截图。

Router 只盯 status / ask-sponsor；实现由本 Worker 完成。
