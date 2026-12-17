# 聊天区自动最大宽度（dsh-chat-auto-width）

DeepSeek Harness 会话页插件：让**主会话**的消息列自动使用当前最大可用宽度，并在窗口缩放、侧栏开合、会话面板停靠与隐藏时实时重算。它是旧 `dsh-wide-chat` 的全新替代实现，不修改旧插件。

## 效果

- 消息正文列、用户气泡、代码块与底部输入框同步变宽，自动填满中心栏（左右各留 16px 安全边距）。
- 随窗口缩放、侧边栏开合自动调整，不需要拖动宽度把手，也没有固定最大像素值。
- 会话面板需要停靠时，自动为它让出空间；面板隐藏时自动收回全部宽度。
- 仅作用于主会话（`data-conversation-variant="main"`），不影响嵌入会话。
- 纯前端 CSS 注入：无构建步骤、无网络请求、不注册服务、不添加工具、不修改 DSH 安装目录。
- 在「插件」中停用后立即恢复 DSH 默认宽度、宽度把手和原有的自定义宽度设置。

![聊天区自动最大宽度：桌面窗口内主会话填满中心栏](assets/screenshot-auto-width.png)

![会话面板停靠时聊天区自动让出空间](assets/screenshot-docked-panel.png)

## 安装与停用

从 GitHub 安装（把 `web` 换成你使用的 DSH profile 名；桌面端通常是 `desktop`）：

```sh
dsh plugin --profile web add github:zongmanqiu/dsh-plugins#path:/plugins/dsh-chat-auto-width
```

本目录本身也是一个完整的 DSH bundle，可由 DSH 插件管理器按本地目录安装并启用。

- 启用：在「插件」中启用「聊天区自动最大宽度」。
- 恢复默认：在「插件」中停用本插件即可，无需刷新或重启。

## 实现

本插件不覆写旧的百分比别名，而是直接设置当前 DSH 的宽度轴
`--dsh-chat-content-width-resolved`，保证消息列、输入框、用户气泡以及会话面板预留量使用同一份宽度计算。

```css
[data-conversation-content][data-conversation-variant='main'] {
  --dsh-chat-content-width-resolved: max(
    640px,
    min(
      calc(var(--dsh-conversation-column-width, 0px) - 32px),
      calc(var(--dsh-conversation-viewport-width, 0px) - 32px - var(--dsh-chat-end-reserve, 0px))
    )
  ) !important;
}
```

- `--dsh-conversation-viewport-width - 32px - --dsh-chat-end-reserve` 是自动宽度：可用视口宽度扣除左右各 16px 会话面板预留量。
- `--dsh-conversation-column-width - 32px` 是不可超过的中心栏上限。
- `max(640px, …)` 使用宿主手动宽度偏好的下限 `CONTENT_MIN`（640px）；宿主默认自适应的下限是 680px，这里采用更低的 640px，以便在更窄的窗口里仍能满足会话面板的停靠探测。
- 隐藏 `[data-width-handle]`，避免出现拖不动却仍显示的把手；同时接管会话面板探测，使面板关闭后仍可正常停靠。

详细说明、旧插件的问题与验证记录见 [docs/DETAIL.md](docs/DETAIL.md)。

## 兼容性

目标环境：DSH `0.3.0-rc.2`（Electron 44.11.5，Web 客户端），`package.json` 通过 `engines.dsh: "^0.3.0-rc.2"` 声明。本插件依赖 DSH 内部 CSS 变量名与布局约定；DSH 升级后若宽度机制变化，请先停用本插件并检查 DETAIL 中的兼容性说明。

## 仓库与发布规则

- 仓库地址：<https://github.com/zongmanqiu/dsh-plugins>
- 发布规则：[Awesome DSH Plugin contributing.md](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/contributing.md)
- 许可证：MIT（跟随 DSH 官方项目）
- 当前只准备源码，不创建 GitHub Release、不发布 npm，也不提交社区目录收录。

## License

MIT
