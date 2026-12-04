# HANDOFF — Worker 原生工具不得因环境变量误判为中转站
<!-- ai-pet-project:{"root":"D:\\01_Projects\\Active\\ai-pet"} -->
<!-- ai-pet-handoff:{"host":"dsh","kind":"ticket-dispatch","ticketId":"T-057","workerId":"w-原生工具不得因环境变量误判为中转站","sessionLabel":"原生工具不得因环境变量误判为中转站","promptPath":"D:/01_Projects/Active/ai-pet/.team/dsh-open/w-原生工具不得因环境变量误判为中转站.md","takeover":"/takeover 原生工具不得因环境变量误判为中转站"} -->

> project-team-pm ticket dispatch · host=dsh · ticket=T-057

## Takeover

```
/takeover 原生工具不得因环境变量误判为中转站
```

## 请新开 Worker 会话粘贴

在宿主里**新开**名为「原生工具不得因环境变量误判为中转站」的 Worker 会话（不要在 Router/$pm 会话里继续实现），
打开并粘贴：`D:/01_Projects/Active/ai-pet/.team/dsh-open/w-原生工具不得因环境变量误判为中转站.md`

Ticket：T-057 — 原生工具不得因环境变量误判为中转站
Goal：本机 Codex config 无 model_provider/base_url，但 OPENAI_BASE_URL 环境变量让 readCodex 返回 relay 且无 Key → unmatched，前台显示中转站未配置。规则：只有工具自身配置显式 relay（base_url/model_provider）或本机存在匹配 provider 时才按 relay；单纯 env base URL 不得覆盖 native；Claude/ZCode 同理；补回归（native、env-only、显式 relay、匹配/不匹配 Key）；npm test 全绿。

Router 只盯 status / ask-sponsor；实现由本 Worker 完成。
