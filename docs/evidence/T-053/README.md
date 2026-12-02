# T-053 值守条工单小气泡相对排版

截图：`.team/local/evidence/T-053-user-screenshot.png`（用户现场：白色工单卡与值守条/主泡的相对位置错位）。

## 修了什么

- 选中的头像展开的工单卡从「占满整条 100% 宽、固定在条顶」改为「白底即内容盒，`width: max-content`，最多 300px」；卡片中心对准被点头像，尾巴对准头像圆环。
- 工单卡移进 `--bubbles` 通道，钉在头像正上方；主泡再往上让一层（`--list-space` / `--bubble-space` / `--tip-lane` 三层相加）。主泡弹出/收起时只动上方车道，工单卡的位置不变。
- 数据轮询时按签名复用卡片 DOM，不重造白底；选中的头像被收起/过滤时卡片一起消失，不会悬空。
- 相邻头像的悬停卡、260ms 收起缓冲、主泡弹出/收起均不影响工单卡的位置和尺寸。

主气泡（pet-bubble）排版未改。

## 离屏证据

由 `scripts/charrail-shot.js` 生成，脚本用 `Emulation.setDeviceMetricsOverride` 模拟 DPI，并用 `Page.captureScreenshot` 按模拟 DPR 取图：

| 文件 | 场景 | 设备像素 |
|---|---|---|
| `charrail-list-100.png` | 长工单卡，100% | 312×128 |
| `charrail-list-125.png` | 长工单卡，125% | 390×160 |
| `charrail-list-150.png` | 长工单卡，150% | 468×192 |
| `charrail-list-short-150.png` | 短工单卡（白底收窄到内容），150% | 231×192 |
| `charrail-list-bubble-150.png` | 工单卡 + 主泡分层，150% | 468×353 |

复现：

```powershell
$env:AIPET_CHARRAIL_SHOT_DIR='out\teamboard'
$env:QT_QPA_PLATFORM='offscreen'
.\node_modules\electron\dist\electron.exe scripts\charrail-shot.js
```

脚本同时断言：卡片和工单行都在窗口内、工单行不被白底裁切、白底左右只剩内边距、白底宽度=内容宽+padding、卡片在头像上方、尾巴对准头像、主泡在卡片上方；以及刷新/相邻头像/260ms 缓冲/主泡弹出收起/值守条 3→6 展开前后卡片几何不变；收起后卡片和车道一起消失。

## 门禁

- `npm test`：343/343。
- `scripts/charrail-shot.js`：12 个常规场景 + 9 个列表 DPI 场景通过。
