# HANDOFF — Worker 本机五张定稿常驻立绘
<!-- ai-pet-project:{"root":"D:\\01_Projects\\Active\\ai-pet"} -->
<!-- ai-pet-handoff:{"host":"codex","kind":"ticket-dispatch","ticketId":"T-029","workerId":"w-approved-portraits-local","sessionLabel":"本机五张定稿常驻立绘","promptPath":"D:/01_Projects/Active/ai-pet/.team/dsh-open/w-approved-portraits-local.md","takeover":"$takeover 本机五张定稿常驻立绘"} -->

> project-team-pm ticket dispatch · host=codex · ticket=T-029

## Takeover

```
$takeover 本机五张定稿常驻立绘
```

## 请新开 Worker 会话粘贴

在宿主里**新开**名为「本机五张定稿常驻立绘」的 Worker 会话（不要在 Router/$pm 会话里继续实现），
打开并粘贴：`D:/01_Projects/Active/ai-pet/.team/dsh-open/w-approved-portraits-local.md`

Ticket：T-029 — 更新本机桌宠的五张常驻立绘
Goal：CR-032 本机接入：待 T-028 合入 main、T-027 本机气泡更新结束后，基于当时实际安装版 E:/06_Software/ai-pet 制作这五张定稿及菜单的最小候选。仅带本次两票改动（五 PNG、署名、新增 Llama 与 Mistral 的精确角色定义），不整文件覆盖已装 main.js 的无关逻辑。验证候选 ASAR 条目及定稿哈希、EXE 内嵌 ASAR hash、unpacked 内容一致、包内加载与实际菜单（支持时），然后留下可恢复备份并仅重启桌宠，验证新 PID 和实际安装内容，失败恢复。全程保留用户数据，无代码写集、不改其他部署、不推远端；短回写。

Router 只盯 status / ask-sponsor；实现由本 Worker 完成。
