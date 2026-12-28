# 聊天区自动最大宽度：设计与验证

> **DSH 版本要求**：`>=0.4.0-rc.1`（仅下限，不设上限）。

## 目标

旧 `dsh-wide-chat` 用一条全局 CSS 把 `--dsh-chat-content-width` 覆写成 `calc(100% - 32px) !important`。当前 DSH 的宽度轴已经改为：

- `--dsh-chat-content-width-resolved` 是唯一的宽度真源；
- `--dsh-chat-content-width` 只是它的别名；
- 输入框最大宽度、拖拽把手、会话面板 end reserve 都从 resolved 宽度派生。

因此旧插件覆写别名后，resolved 宽度仍按默认的 `clamp(680px, column × 0.64, 880px)` 计算，造成两套宽度互相错配。新插件直接设置 resolved 宽度，并且只在主会话上生效。

## 宽度公式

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

- `column - 160px`：中心栏减去左右各 80px。
- `viewport - 160px - reserve`：滚动视口减去左右各 80px，并让出会话面板的 348px 预留量。
- 每侧 80px 的留白让 DSH 左侧的 TurnNavigator（可点击的会话目录轨道）保持显示：其 `.slot` 宽度是 `(100% - --dsh-chat-content-width) / 2`，主会话在容器宽度小于 74px 时通过 `@container` 隐藏轨道。160px 扣除后无面板时的单侧留白为 80px，且面板停靠时仍保持至少 80px（见下节）。
- 取 min 后与 640px 取 max：640px 是宿主手动宽度偏好的下限（`CONTENT_MIN`），不是默认自适应的 680px 下限；采用更低的 640px 是为了在较窄窗口里仍能满足会话面板的停靠探测。
- 窗口缩放、左栏开合由宿主写入的 `--dsh-conversation-column-width` 与 `--dsh-conversation-viewport-width` 自动驱动；不需要 ResizeObserver。
- 会话面板停靠时，宿主给 Conversation body 设置 `--dsh-chat-end-reserve: 348px`。此时 `--dsh-chat-end-reserve-max` 和 `--dsh-chat-end-inset` 由宿主自己的公式推导，最终滚动条与内容之间恰好留出面板空间。

## 会话面板停靠

在自动最大宽度下，宿主的原会话面板探测（dock probe）会按当前内容宽度计算，认为没有空间停靠面板，于是关闭面板后只能以 overlay 打开。新插件在主会话的 dock probe 上覆盖 `--dsh-session-panel-reserve-room`：

```css
[data-conversation-content][data-conversation-variant='main'] [data-session-panel-probe] {
  --dsh-session-panel-reserve-room: clamp(
    0px,
     calc((round(nearest, 100cqw, 1px) - 640px - clearance - 16px - 48px - panelClear - panelEdge - panelMin) * 10000000 + 1px),
    1px
  ) !important;
}
```

实际代码使用 `--dsh-composer-side-clearance`、`--panel-clear`、`--panel-edge`、`--panel-min-width` 变量，当前值分别为 16px、40px、8px、300px。在原有探测阈值 1020px 的基础上额外扣除 48px，使停靠阈值变为 **1068px**：否则在 1020–1067px 宽度下，面板停靠后左侧轨道会被压缩到 80px 以下（最低到 32px）而隐藏。也就是说：

- 视口至少 1068px 时，探测报告“可以停靠”。点击会话面板按钮会切换为停靠；停靠后宽度公式自动收窄内容、让出 348px，并保持左侧目录轨道至少 80px 可见。
- 视口不足 1068px 时，探测为 0，宿主沿用自己原来的 overlay 行为；左侧目录轨道也不会因为停靠被挤掉。
- 面板隐藏时（`pinned` 偏好关闭），宽度公式没有 reserve，重新拿回全部可用宽度。

会话面板入场/退场时宿主会给滚动区加 160ms 的 padding 过渡。插件在宿主放置 `data-session-panel-moving` 标记的同一时段，对 `--dsh-chat-content-width-resolved` 使用相同时间与曲线的过渡，避免宽度突变造成短暂横向溢出。

## 宽度把手

自动宽度下不需要手动拖拽；插件隐藏 `[data-width-handle]`，避免显示可拖动但没有效果的把手。停用插件后把手会恢复，宿主自己的 `localStorage['dsh.conversation.contentWidth']` 偏好从未被修改，所以原有的手动宽度设置也会完整恢复。

## 范围和限制

- 只匹配 `data-conversation-content[data-conversation-variant='main']`，嵌入会话（`embedded`）使用宿主原宽度。
- 依赖 DSH 的内部 CSS 变量与属性名（`--dsh-chat-content-width-resolved`、`--dsh-conversation-column-width`、`--dsh-conversation-viewport-width`、`--dsh-chat-end-reserve`、`--dsh-session-panel-reserve-room`、`data-session-panel-probe`），以及 `TurnNavigator.module.css` 中计算单侧轨道留白的 `--dsh-chat-content-width` 公式与 `@container (width < 74px)` 可见阈值。已在 0.4.0-rc.1 上核对；`engines.dsh` 为 `>=0.4.0-rc.1`（仅下限、无上限），后续 DSH 版本号升级仍会被接受。若未来宿主移除或改名这些接口，需要适配。
- 运行时守卫：`client.js` 在注入样式后监听主会话容器（`data-conversation-content[data-conversation-variant='main']`），读取宿主发布的 `--dsh-conversation-column-width` 与 `--dsh-conversation-viewport-width`。二者都能算出非零长度时保持自动宽度；等待 3 帧仍不可用则移除自身样式并输出一次带插件名的警告，不把宿主布局改坏。宿主接口未变时守卫自动结束，不持续监听。
- 仓库的 `scripts/lib/contracts.mjs`（含 `turn-navigator` 契约）、`scripts/dsh-compat.mjs` 与 `tests/chat-auto-width.test.mjs` 维护上述插件契约、80px 边距要求与守卫行为；升级适配流程见仓库根目录 `WORKFLOW.md`。
- 插件不修改 DSH 安装目录、不写 profile 文件、不占用网络端口。Client 入口在 `ctx.effect` 内注入单个 `<style data-plugin="dsh-chat-auto-width">`，停用或热重载时由清理函数移除样式、观察器与未执行的帧回调。
- 当前工作区配套的旧 `dsh-wide-chat` 继续保持禁用，两者不叠加。

## 验证记录

### 1.0.0 历史验证（DSH 0.3.0-rc.2，旧 16px 边距）

验证环境：Windows 桌面窗口 1920×1032，DSH 0.3.0-rc.2（Electron 44.11.5）。插件由插件管理器从本地目录安装；安装返回 `stage: enable`、`application: applied`、`warnings: []`。以下数值来自启用后的实时窗口。用户气泡宽度与 `0.702 × 内容列宽` 的公式基本吻合；两者相差的 1–7px 来自气泡边框和像素取整（例如窄窗 640px → 气泡 450px）。

| 场景 | 结果 |
| --- | --- |
| 默认，左侧栏展开 | 内容列宽 1592px（1624−32），原先的 880px 上限已解除。 |
| 折叠左侧栏 | 内容列宽 1888px（1920−32），自动铺满；展开后恢复 1592px。 |
| 打开会话面板 | 自动让出 348px，列宽变为 1244px；消息和底部输入框都不与面板重叠。关闭面板后恢复 1592px，再次打开仍可正常停靠。 |
| 打开右侧栏 | 聊天区随可用视口自动缩窄，不保留旧宽度；关闭右侧栏后恢复。 |
| 窄窗 1118×738 | 列宽取插件采用的 640px 下限（用户气泡宽 450px）；会话面板自动改为宽 280px 的浮层，不挤压正文。 |
| 窄窗最大化 | 面板由浮层自动转为停靠，列宽 1244px；无需刷新或手动调整。 |
| 停用插件 | 列宽立即回到宿主默认 880px（用户气泡宽 618px），插件注入的样式一并移除；重新启用后恢复 1592px（用户气泡宽 1124px）。 |

0.4.0-rc.1 复验（2026-12-27，插件 1.1.1）：在 DSH 0.4.0-rc.1 上以本地目录链接安装。`engines.dsh` 为 `>=0.4.0-rc.1`，`list_bundles` 不再报告 `incompatible-version`，`list_plugins` 中 `include:dsh-chat-auto-width` 的 `fiberPhase` 为 `active`；用 DSH 自带的 `evaluatePluginCompatibility` 实测 `0.4.0-rc.2`、`0.4.0`、`0.4.1-rc.1`、`0.5.0-alpha.1`、`1.0.0` 均被接受，`0.3.9` 被拒。Windows 桌面窗口 1282×821、左侧栏展开时，可访问性树中聊天正文文本的最大边界宽度为 944px，超过宿主默认内容列上限 880px，确认自动最大宽度样式在 0.4.0-rc.1 上生效。运行时守卫与清理路径由 `tests/chat-auto-width.test.mjs` 覆盖。

1.2.0 目录轨道修复复验（2026-12-28，DSH 0.4.0-rc.1，Windows 桌面窗口 1920×1032）：在本地以 link 安装 1.2.0 并启用；左侧栏展开、约 291 轮的长会话中，`TurnNavigator` 的跳转按钮（如“跳转到第 290 轮”）可见且带有 Invoke 动作（bound 宽度 28px），聊天正文文本最大边界宽度 1011px，仍超过宿主默认内容列上限 880px。`npm test`（含新增的 80px 单侧留白与 `turn-navigator` 契约测试）和真实 DSH 上的 `npm run compat` 全部通过。
