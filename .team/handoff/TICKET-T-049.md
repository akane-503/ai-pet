# HANDOFF — Worker 本机更新 ToolPerch：悬停/面板/PM 气泡/DSH 识别
<!-- ai-pet-project:{"root":"D:\\01_Projects\\Active\\ai-pet"} -->
<!-- ai-pet-handoff:{"host":"dsh","kind":"ticket-dispatch","ticketId":"T-049","workerId":"w-本机更新-ToolPerch：悬停-面板-PM-气泡-DSH-识别","sessionLabel":"本机更新 ToolPerch：悬停/面板/PM 气泡/DSH 识别","promptPath":"D:/01_Projects/Active/ai-pet/.team/dsh-open/w-本机更新-ToolPerch：悬停-面板-PM-气泡-DSH-识别.md","takeover":"/takeover 本机更新 ToolPerch：悬停_面板_PM 气泡_DSH 识别"} -->

> project-team-pm ticket dispatch · host=dsh · ticket=T-049

## Takeover

```
/takeover 本机更新 ToolPerch：悬停_面板_PM 气泡_DSH 识别
```

## 请新开 Worker 会话粘贴

在宿主里**新开**名为「本机更新 ToolPerch：悬停/面板/PM 气泡/DSH 识别」的 Worker 会话（不要在 Router/$pm 会话里继续实现），
打开并粘贴：`D:/01_Projects/Active/ai-pet/.team/dsh-open/w-本机更新-ToolPerch：悬停-面板-PM-气泡-DSH-识别.md`

Ticket：T-049 — 本机更新 ToolPerch：悬停/面板/PM 气泡/DSH 识别
Goal：基于 main 7845952 构建本机候选，覆盖 E:/06_Software/ai-pet；包含 T-038 悬停、T-041 DSH NEXT、T-042 面板动效、T-043 PM 气泡、T-044 Cursor 模型、T-045 koffi；核对 EXE/ASAR、koffi/winsnap、离屏 UI；备份后仅重启桌宠并验证 PID；失败恢复，不推远端；实机观感留人工。

Router 只盯 status / ask-sponsor；实现由本 Worker 完成。
