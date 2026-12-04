# HANDOFF — Worker 只读排查无线鼠标卡顿
<!-- ai-pet-project:{"root":"D:\\01_Projects\\Active\\ai-pet"} -->
<!-- ai-pet-handoff:{"host":"codex","kind":"ticket-dispatch","ticketId":"T-097","workerId":"w-m-wireless-mouse-lag","sessionLabel":"只读排查无线鼠标卡顿","promptPath":"D:/01_Projects/Active/ai-pet/.team/dsh-open/w-m-wireless-mouse-lag.md","takeover":"$takeover 只读排查无线鼠标卡顿"} -->

> project-team-pm ticket dispatch · host=codex · ticket=T-097

## Takeover

```
$takeover 只读排查无线鼠标卡顿
```

## 请新开 Worker 会话粘贴

在宿主里**新开**名为「只读排查无线鼠标卡顿」的 Worker 会话（不要在 Router/$pm 会话里继续实现），
打开并粘贴：`D:/01_Projects/Active/ai-pet/.team/dsh-open/w-m-wireless-mouse-lag.md`

Ticket：T-097 — 只读排查无线鼠标卡顿
Goal：后台识别鼠标接收链路、设备异常、USB/蓝牙事件和 CPU DPC 中断迹象；结合安装前后资源，报告可证实结果和最短区分办法，禁止改驱动、设备和电源配置。

Router 只盯 status / ask-sponsor；实现由本 Worker 完成。
