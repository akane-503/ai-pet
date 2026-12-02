# T-058 证据：Harness 模型区分与 HY 立绘加载

日期：2026-12-03 · 分支 `team/w-m-subagent-model-portraits-r4`

## 1. 已装版对照（E:/06_Software/ai-pet，main 0112d03）

已装版 `resources/app.asar` **确实包含** `assets/characters/hy.png`，Electron 能直接解码：

```text
file   E:/06_Software/ai-pet/resources/app.asar/assets/characters/hy.png
exists true
empty  false
size   1254 x 1254
```

但已装版 `src/renderer/charrail.js` 的头像白名单只有 codex/claude/deepseek/dsh/zcode/grok/gemini/kimi/qwen/seed：

```js
const FACE_FILE = {
  codex: 'codex', claude: 'claude', deepseek: 'deepseek-classic', dsh: 'deepseek-classic',
  zcode: 'zcode', grok: 'grok', gemini: 'gemini', kimi: 'kimi', qwen: 'qwen', seed: 'seed',
};
```

`hy` / `mimo` / `minimax` / `llama` / `mistral` 因此永远解析不到 URL，头像框退回首字母——不是包内缺图，是渲染层登记漏项。`src/renderer/module-tree-view.js` 的 `CHARS` 同样漏了这些角色。

## 2. 修复后的加载过程

1. 主进程 `characterImages()` 在运行时列出 `assets/characters`（asar 包内同样适用），并把完整路径随 `charrail:data` 下发为 `model.characterImages`。
2. `src/renderer/charrail.js` 的 `faceUrl()` 优先用 `model.characterImages[character]`；没有映射时只保留 `deepseek → deepseek-classic`、`dsh → deepseek-classic` 这两个「文件名 ≠ 角色 id」特例，其余按角色 id 解析 `assets/characters/<id>.png`。
3. 图片解码前显示首字母（`data-mono="1"`），`load` 后移除；`error` 时保持首字母，不露破图。`warmFaces()` 对当前渲染的头像做一次异步预解码，展开/重绘时不重新等 1.8 MB PNG。
4. `module-tree-view.js` 用同一套「特例 + id」规则，不再维护第二份白名单。

离屏验证（`scripts/charrail-shot.js`，真实 `charrail.html/js` + 真实 assets）：

```text
electron.exe scripts/charrail-shot.js
12 Electron scenes and 9 list DPI scenes passed, including hover cards and exact task and provider destinations.
HY 立绘必须能从 assets/characters/hy.png 解码：{"shown":true,"loaded":true,"naturalWidth":1254,"mono":""}
```

截图：[charrail-roster-hy.png](charrail-roster-hy.png)（展开花名册，HY 头像已解码）、
[charrail-hover-deepseek.png](charrail-hover-deepseek.png)（悬停卡分别显示 Harness / 模型 / 额度源）。

## 3. Harness / 观察模型 / 额度源分离

新增 `src/main/harness-model.js`，只读本机会话记录：

| Harness | 证据来源 | 本机实际读到 |
|---|---|---|
| DSH | `~/.dsh/sessions/<cwd>/session-*/session.v4.jsonl.zstd`，逐帧解压后取最后一条 `assistant/message.source` / `request/context` | `deepseek-flash`（provider `deepseek-official`） |
| Claude Code | `~/.claude/projects/<cwd>/*.jsonl` 最后一条 `attachment.model` / `api-request.params.model` | `claude-opus-5` |
| Codex | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` 最后一条 `turn_context.model` | `gpt-6.2-sol` |

字段：`harness` / `harnessLabel`、`harnessModel`（宿主或 hosts.json 的配置默认，只作兼容字段）、
`observedModel` / `observedModelLabel` / `observedModelSource` / `observedAt`、`quotaSource` / `quotaSourceLabel`、
`session` / `sessionLabel` / `project`。读不到时 `observedModel=''`、`observedModelLabel='未知'`，绝不拿
`harnessModel` 或额度源顶替。

- **同工具切模型**：同一 Harness 最新一轮换模型 → `character` 跟着换。回归
  `harness model reads the latest DSH session model without inventing one`（`deepseek-flash → hunyuan-turbo`，
  角色 `deepseek → hy`）。
- **同模型多 Harness**：DSH 与 ZCode 都跑 `deepseek-flash` 时，值守条条目仍按 Harness 分开；召唤花名册按
  角色合并成一张头像，但 `harnesses[]` 保留两家的 Harness / 观察模型 / 额度源 / 会话。回归
  `watch rail keeps harness, observed model and quota source separate for the same model`。
- 悬停卡文案从单一 model 改为三行：`Harness · …`、`模型 · …`、`额度源 · …`；合并卡逐 Harness 列出。
  观察时间超过 15 分钟会标「N 分钟/小时前观察」。

## 4. 回归

```text
NODE_PATH=D:/01_Projects/Active/ai-pet/node_modules npm test
tests 352 / pass 352 / fail 0
```

新增回归：`harness model reads the latest DSH session model without inventing one`、
`harness model parses Claude and Codex transcript model switches`、
`watch rail keeps harness, observed model and quota source separate for the same model`、
`portrait resolver covers HY and other approved portraits without a static whitelist`。
