# ToolPerch

在 Windows 10/11 x64 上看 AI 工具的余额、用量和额度提醒。桌宠可跟随当前活跃的工具与模型切换角色，也能把本地会话转接给另一个 AI 工具，并查看 Project Team 项目进度。

## 安装与更新

1. 从 [GitHub 最新发布](https://github.com/akane-503/ai-pet/releases/latest) 下载 `ToolPerch-Base-<版本>.exe` 并运行。
2. 打开 **设置 → 一键导入**，选择要接入的本机账号。也可在 **账号与额度** 手动添加账号，测试连接后保存。
3. 已安装时，到 **设置 → 关于** 检查、下载更新，再点 **重启并安装**。同一页面也能打开发布页获取手动安装包。

Windows 安装包随附 **模型 API**、**接手与转接** 和 **Project Team**，可在 **设置 → 扩展组件** 管理。覆盖升级沿用已有配置。

## 日常使用

- **额度** · 单击桌宠显示额度气泡，点气泡翻页。右键桌宠或系统托盘图标打开菜单，双击桌宠打开对应的工具。
- **接手与转接** · 从桌宠菜单选择来源会话和目标工具。在 **设置 → 接手与转接** 可检查来源、部署接手技能。
- **Project Team** · 在 **设置 → 扩展组件** 查看 CLI 状态并打开 Agent 架构图。可在项目面板查看工单、进度和验收。
- **模型台词** · 在 **设置 → 扩展组件 → 台词生成** 配置模型接口和 API Key。额度查询凭据在 **账号与额度** 管理。

## 从源码运行

在 Windows 上使用 Node.js 22.12 或更新版本。

```text
npm ci        # 安装依赖
npm start     # 运行开发版
npm test      # 运行回归测试
npm run dist  # 构建 Windows 发布产物到 dist/editions
npm run pack  # 生成源码包
```

`npm run dist` 需要同级目录下的 `project-team-pm` 源码仓，也可用 `TEAM_PM_SRC` 指定它的位置。

[仓库中的 Agent 源码索引](https://github.com/akane-503/ai-pet/blob/main/docs/agent-guide.json) · [Windows 发布契约](docs/components.md) · [更新记录](CHANGELOG.md) · [第三方素材说明](THIRD_PARTY_NOTICES.md)

## 许可

项目代码尚未选择开源许可证。角色、GIF 和音效的再分发授权尚未核实。
