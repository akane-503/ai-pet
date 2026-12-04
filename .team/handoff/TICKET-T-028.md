# HANDOFF — Worker 五张定稿立绘角色接入
<!-- ai-pet-project:{"root":"D:\\01_Projects\\Active\\ai-pet"} -->
<!-- ai-pet-handoff:{"host":"codex","kind":"ticket-dispatch","ticketId":"T-028","workerId":"w-approved-portrait-registration","sessionLabel":"五张定稿立绘角色接入","promptPath":"D:/01_Projects/Active/ai-pet/.team/dsh-open/w-approved-portrait-registration.md","takeover":"$takeover 五张定稿立绘角色接入"} -->

> project-team-pm ticket dispatch · host=codex · ticket=T-028

## Takeover

```
$takeover 五张定稿立绘角色接入
```

## 请新开 Worker 会话粘贴

在宿主里**新开**名为「五张定稿立绘角色接入」的 Worker 会话（不要在 Router/$pm 会话里继续实现），
打开并粘贴：`D:/01_Projects/Active/ai-pet/.team/dsh-open/w-approved-portrait-registration.md`

Ticket：T-028 — 登记并验证五张定稿立绘
Goal：CR-032 第二段：把已定稿 Llama 与 Mistral 登记成可选桌宠角色，验证这两张及 MiMo、混元 HY、MiniMax 的常态资源加载与切换。沿用现有角色下拉/托盘选择、portraitOnly 与额度识别，不扩大到 BigModel、Composer 或改模型识别策略。src/main/main.js 在 T-025 租约释放前禁止写，先做只读核对；须待素材 T-026 合入，并从最新 main 整理自己的隔离分支。仅两条精确写集，先拿租约；运行相关回归、提交后短回写。

Router 只盯 status / ask-sponsor；实现由本 Worker 完成。
