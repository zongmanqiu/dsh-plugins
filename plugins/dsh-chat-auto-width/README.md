# 聊天区自动最大宽度（dsh-chat-auto-width）

DeepSeek Harness 会话页插件：让**主会话**的消息列自动使用当前最大可用宽度，并在窗口缩放、侧栏开合、会话面板停靠与隐藏时实时重算。它是旧 `dsh-wide-chat` 的全新替代实现，不修改旧插件。

> **DSH 版本要求**：`>=0.4.0-rc.1`（只设最低支持版本，不设上限；DSH 后续正式版与预发布版都不会仅因版本号被拒绝加载）。

## 截图

![主会话自动最大宽度效果](assets/auto-width-wide.png)

## 效果

- 消息正文列、用户气泡、代码块与底部输入框同步变宽，自动使用中心栏的最大可用宽度；左右至少保留 80px，其中左侧用于始终显示可点击的会话目录轨道（TurnNavigator），长会话可直接跳转到任意轮次。
- 随窗口缩放、侧边栏开合自动调整，不需要拖动宽度把手，也没有固定最大像素值。
- 会话面板需要停靠时，自动为它让出空间；面板隐藏时自动收回全部宽度。
- 仅作用于主会话（`data-conversation-variant="main"`），不影响嵌入会话。
- 纯前端 CSS 注入：无构建步骤、无网络请求、不注册服务、不添加工具、不修改 DSH 安装目录。
- 在「插件」中停用后立即恢复 DSH 默认宽度、宽度把手和原有的自定义宽度设置。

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
      calc(var(--dsh-conversation-column-width, 0px) - 160px),
      calc(var(--dsh-conversation-viewport-width, 0px) - 160px - var(--dsh-chat-end-reserve, 0px))
    )
  ) !important;
}
```

- `--dsh-conversation-viewport-width - 160px - --dsh-chat-end-reserve` 是自动宽度：可用视口宽度扣除左右各 80px；左侧 80px 让 DSH 的会话目录轨道（TurnNavigator）保持可见（宿主在单侧留白低于 74px 时会隐藏它），右侧 80px 用于对称留白（面板停靠时另从右侧预留空间）。
- `--dsh-conversation-column-width - 160px` 是不可超过的中心栏上限。
- `max(640px, …)` 使用宿主手动宽度偏好的下限 `CONTENT_MIN`（640px）；宿主默认自适应的下限是 680px，这里采用更低的 640px，以便在更窄的窗口里仍能满足会话面板的停靠探测。
- 隐藏 `[data-width-handle]`，避免出现拖不动却仍显示的把手；同时接管会话面板探测，使面板关闭后仍可正常停靠，并为目录轨道额外保留停靠余量。
- 依赖 DSH 的目录轨道契约：`TurnNavigator.module.css` 中 `(100% - --dsh-chat-content-width) / 2` 决定单侧留白，低于 `74px` 时隐藏轨道；该公式与阈值已纳入 `scripts/lib/contracts.mjs`。

详细说明、旧插件的问题与验证记录见 [docs/DETAIL.md](docs/DETAIL.md)。

## 兼容性

已验证环境：DSH `0.4.0-rc.1`（Windows 桌面版）。`package.json` 通过 `engines.dsh: ">=0.4.0-rc.1"` 声明最低支持版本，不设上限、也不依赖 DSH `peerDependencies`；后续 DSH 正式版与预发布版都会被接受，不会仅因版本号变化被拒绝加载。

本插件依赖 DSH 内部 CSS 变量与布局约定（包括 TurnNavigator 的宽度公式与 74px 轨道可见阈值）；只要这些接口不变即可继续使用。运行时若检测到 `--dsh-conversation-column-width` / `--dsh-conversation-viewport-width` 不再可用，会自动撤下自身样式、保留宿主原布局并在控制台给出一次警告，此时需要适配。兼容性契约检查与升级适配流程见仓库 [WORKFLOW.md](../../WORKFLOW.md)。

## 仓库地址

- GitHub: <https://github.com/zongmanqiu/dsh-plugins>
- Gitee: <https://gitee.com/qiuzongman/dsh-plugins>
