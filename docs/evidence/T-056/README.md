# T-056 子 Agent 确认入口与主宠立绘归属

## 改了什么

### 1. 值守条 → 驾驶舱「等你确认」

- 值守条工单卡和确认气泡的点击目标都补上 `lane`、`character`、`project`：
  - 工单卡：`kind=item, id, source, host, character, lane, project`
  - 确认气泡：`kind=item, id, source, host, character, lane=confirm, providerId`
- 主进程把 `lane` 透传到 `openProjectPanel` 与面板 URL query；面板 `project:open` 的目标也带 `lane`。
- 驾驶舱收到目标后：
  - 若目标卡不在泳道前 5 条，先把它挪进首屏；
  - 展开卡片本体，加 `.selected` 高亮与 `aria-current`；
  - 焦点放到卡片 summary；
  - 滚动到目标泳道标题（泳道能整条放下时）或卡片/操作区（卡片高于滚动区时），保证「通过 / 有问题」按钮完整可见。

### 2. 主宠立绘归属

- 值守条宿主悬停/点击时，渲染层通过 `charrail:preview` 把 `{host, character, label}` 发给主进程。
- 主进程用独立的 `charRailPreview` 状态和 `char-preview` 通道通知桌宠渲染层；**不写** `foreground` / `recent` / `currentCharacter`，前台识别与 260ms 悬停收起缓冲保持原样。
- 桌宠渲染层只在显示层使用 `previewCharacter || data.character`，连同角色配色一起切换；预览清空后自动回到前台工具角色。
- 预览跟随既有 160ms 出现 / 260ms 收起缓冲；值守条收起、隐藏、项目切换、窗口销毁时都会清理预览。
- 工单卡标题行显示「宿主 · 项目 · N 张工单」，每行 ticket 带 `data-host` / `data-project`；悬停卡和气泡也带宿主/项目标识。
- 气泡的宿主/项目行允许换行，不再因为 190px 宽度把项目名截成一个字。
- 驾驶舱从值守条打开时，生产流程是「296×400 隐藏窄窗 → 内容落地后由主进程拉到 560×720」。
  `selectCockpitCard` 在窗口尺寸变化时补一次定位，保证窄窗里选中、拉大重排后「通过 / 有问题」仍在滚动区内；
  用户自己滚动/点按后停止补定位。
- 同一个入口连点且目标卡已被折叠/面板停在别的视图时，不再按 `project:open` 签名直接忽略，
  而是回到驾驶舱并重新展开、高亮、滚到操作区。

## 离屏证据

由 `scripts/t056-shot.js` 生成，使用真实 `charrail.html` / `panel.html` / `pet.html` 渲染层和真实的 `charrail` / `team-radar` / `cockpit` 数据模型，只 mock 窗口桥；DPI 由 `Emulation.setDeviceMetricsOverride` 模拟，面板额外用 zoom 验证布局不横向溢出。

| 文件 | 场景 |
|---|---|
| `rail-hover-ai-pet-100.png` | 项目 A，悬停 Zcode；主宠预览 deepseek；卡片头带宿主+项目 |
| `rail-hover-ai-pet-125.png` | 同上，125% |
| `rail-hover-ai-pet-150.png` | 同上，150% |
| `rail-hover-toolperch-125.png` | 项目 B，悬停 Codex，证明项目标识跟随项目 |
| `rail-bubble-ai-pet-125.png` | 确认气泡：宿主 + 项目标识换行完整显示 |
| `rail-card-ai-pet-100.png` | 项目 A，工单卡展开；确认/进行中两张票 |
| `rail-card-ai-pet-125.png` | 同上，125% |
| `rail-card-ai-pet-150.png` | 同上，150% |
| `cockpit-confirm-100.png` | 驾驶舱「等你确认」泳道，卡片选中，通过/有问题完整可见 |
| `cockpit-confirm-125.png` | 同上，125% |
| `cockpit-confirm-150.png` | 同上，150%；泳道标题也完整进入视野 |
| `pet-foreground-codex-{100,125,150}.png` | 前台角色 Codex |
| `pet-preview-deepseek-{100,125,150}.png` | 悬停 Zcode 宿主时临时切成 DeepSeek |
| `pet-restored-codex-{100,125,150}.png` | 离开后恢复 Codex |

脚本同时断言：

- 悬停预览角色等于宿主映射角色（Zcode → deepseek），离开后 110ms 仍保留、260ms 后清空；
- 点击确认工单的 `lane` 为 `confirm`，目标带 host/project；确认气泡点开的 `id/lane/character` 正确；
- 工单卡标题、ticket `data-*`、悬停卡和确认气泡都带宿主/项目；
- 驾驶舱目标卡 `selected`、summary 聚焦、`aria-current`、所在泳道标题与「通过 / 有问题」都在滚动区内完整可见；
- 面板按生产顺序「窄窗选中 → 拉大到 560×720」重排后仍然完整可见；同一目标折叠后再次点击会重新展开并选中；
- 100/125/150% 下驾驶舱无横向溢出；
- 桌宠 `#char-img` 在预览时是 `deepseek-classic.png`、恢复后是 `codex.png`，角色配色同步切换。

复现：

```powershell
$env:QT_QPA_PLATFORM='offscreen'
.\node_modules\electron\dist\electron.exe scripts/t056-shot.js
```

## 门禁

- `npm test`：347/347。
- `scripts/t056-shot.js`：多项目多宿主、确认/进行中、100/125/150% DPI 全部通过。
- `scripts/charrail-shot.js`：12 个常规场景 + 9 个列表 DPI 场景通过。
- `scripts/cockpit-shot.js`：100/125/150% 布局无溢出通过。
