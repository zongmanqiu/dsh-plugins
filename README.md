# dsh-plugins

DeepSeek Harness（DSH）社区插件合集，维护者：[@zongmanqiu](https://github.com/zongmanqiu)。

- **仓库地址**：<https://github.com/zongmanqiu/dsh-plugins>
- **发布规则**：[Awesome DSH Plugin contributing.md](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/contributing.md)
- **许可证**：[MIT](LICENSE)（跟随官方）

> 当前状态：只准备源码，不创建 GitHub Release、不发布 npm，也不提交社区目录收录。

| 插件 | 作用 | 版本 | 日期 |
|---|---|---|---|
| [dsh-chat-auto-width](plugins/dsh-chat-auto-width/) | 聊天区自动最大宽度：主会话消息列自动使用最大可用宽度，随窗口、侧栏与会话面板实时适配 | 1.0.0 | 2026-12-18 |

> 版本取各插件 `package.json` 的 `version`；日期为当前版本的最后更新日期。

## 安装

```sh
dsh plugin --profile web add github:zongmanqiu/dsh-plugins#path:/plugins/dsh-chat-auto-width
```

> `web` 是 profile 名；桌面端使用自己的 desktop profile。子目录插件使用 `#path:/plugins/<名>` 语法安装（与社区目录里的安装命令一致）。

## 约定

- 每个插件是独立子目录，自带 `package.json`（声明 `dsh.bundle.patch`）、`cordis.patch.yml`、`locale/`、`docs/`、`screenshots.json` 与 `assets/`。
- 纯本地/最小依赖：不读凭据、不改 app.asar、不写 profile、可随时停用卸载。
- 当前插件的目标版本：DSH `0.3.0-rc.2`（`engines.dsh: "^0.3.0-rc.2"`）。
- MIT License（完整文本见 [LICENSE](LICENSE)）。

## 发布与收录

本仓库按 [Awesome DSH Plugin 收录规则](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/contributing.md) 准备：子包的 `package.json` 声明 `dsh.bundle` manifest，仓库添加 `dsh-plugin` topic，并附 `screenshots.json` 声明预览图。规则文档：<https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/contributing.md>。

当前暂不需要发版，因此不创建 GitHub Release、不发布 npm，也不提交收录 PR。GitHub 仓库创建满 1 天后，如需要可向社区目录提交一个 YAML 文件 `data/plugins/zongmanqiu__dsh-plugins--plugins-dsh-chat-auto-width.yml`：

```yaml
url: https://github.com/zongmanqiu/dsh-plugins/tree/main/plugins/dsh-chat-auto-width
name: zongmanqiu/dsh-plugins#dsh-chat-auto-width
category: ui
description:
  en: Automatically expands the main conversation column to the largest available width and adapts to window resizing, sidebar toggling, and the docked session panel.
  zh: 主会话消息列自动使用最大可用宽度，随窗口缩放、侧边栏开合和会话面板停靠实时适配。
```

## License

MIT
