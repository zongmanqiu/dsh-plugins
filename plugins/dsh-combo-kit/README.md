# DSH 综合套件（dsh-combo-kit）

面向 DeepSeek Harness 的综合增强插件：把常用能力集中到一个插件、一个设置页。

> **DSH 版本要求**：`>=0.4.0-rc.1`

## 功能

- **自动最大宽度**：聊天内容列自动占满可用宽度，同时保留左侧会话目录。
- **Git 同步**：定时把 DSH 设置、插件清单与可选会话备份到私有 Git 仓库，支持手动推送与带快照的恢复。
- **标题栏重启**：Windows 标题栏“重启”按钮，两击确认；会避开运行中的任务与插件安装过程。
- **场景提示音**：任务完成、任务失败、需要你操作时播放内置合成音；每个场景可选“关闭”或具体音色，支持“试听”和 50%–200% 总音量（默认 100%）。
- **会话删除**：会话菜单支持单条“移入回收站”与“多选”批量移入，带 6 秒撤销；回收站按项目文件夹分组，可恢复、批量彻底删除或清空。

![设置页](screenshot.png)

## 设置

打开 **设置 → DSH 综合套件**：

- **提示音**：三个场景下拉框、逐行“试听”与总音量滑块
- **Git 同步**：私有仓库、令牌、自动同步周期、同步内容与快照恢复
- **其它**：自动最大宽度、标题栏重启、会话删除的启用说明

这些功能随插件启用自动生效；如需整体停用，在插件管理器中停用本插件即可。

## 安装

在 DSH 插件管理器中搜索并安装 `dsh-combo-kit`，或从本仓库安装：

```sh
dsh plugin --profile web add github:zongmanqiu/dsh-plugins#path:/plugins/dsh-combo-kit
```

源码仓库：<https://github.com/zongmanqiu/dsh-plugins/tree/main/plugins/dsh-combo-kit>

## 许可

MIT。包含的第三方代码保留各自许可，见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
