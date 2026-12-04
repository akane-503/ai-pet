# HANDOFF — Worker 子 Agent 确认入口与主宠立绘归属
<!-- ai-pet-project:{"root":"D:\\01_Projects\\Active\\ai-pet"} -->
<!-- ai-pet-handoff:{"host":"dsh","kind":"ticket-dispatch","ticketId":"T-056","workerId":"w-子-Agent-确认入口与主宠立绘归属","sessionLabel":"子 Agent 确认入口与主宠立绘归属","promptPath":"D:/01_Projects/Active/ai-pet/.team/dsh-open/w-子-Agent-确认入口与主宠立绘归属.md","takeover":"/takeover 子 Agent 确认入口与主宠立绘归属"} -->

> project-team-pm ticket dispatch · host=dsh · ticket=T-056

## Takeover

```
/takeover 子 Agent 确认入口与主宠立绘归属
```

## 请新开 Worker 会话粘贴

在宿主里**新开**名为「子 Agent 确认入口与主宠立绘归属」的 Worker 会话（不要在 Router/$pm 会话里继续实现），
打开并粘贴：`D:/01_Projects/Active/ai-pet/.team/dsh-open/w-子-Agent-确认入口与主宠立绘归属.md`

Ticket：T-056 — 子 Agent 确认入口与主宠立绘归属
Goal：按用户反馈改两处：1) 子 Agent 等你确认时，点击值守条工单卡/气泡打开项目管理驾驶舱「等你确认」泳道并选中该事项，直接可见通过/有问题操作；2) 多工具多项目并行时主宠立绘与子 Agent 不对应：悬停/点击值守条某宿主时主宠临时切到该宿主角色，离开恢复前台工具角色；卡片带宿主/项目标识；不破坏前台识别与 260ms 缓冲；覆盖多项目多宿主、等待确认/进行中、100/125/150% DPI；离屏截图与 npm test 全绿。

Router 只盯 status / ask-sponsor；实现由本 Worker 完成。
