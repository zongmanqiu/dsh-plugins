# dsh-plugins

DeepSeek Harness（DSH）社区插件合集。

- **仓库地址**: [GitHub主仓](https://github.com/zongmanqiu/dsh-plugins) | [Gitee镜像](https://gitee.com/qiuzongman/dsh-plugins)
- **发布规则**: [Contributing](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/contributing.md)
- **许可证**：[MIT](LICENSE)

| 插件 | 作用 | 版本 | 日期 |
|---|---|---|---|
| [dsh-chat-auto-width](plugins/dsh-chat-auto-width/) | 聊天区自动最大宽度：主会话消息列自动使用最大可用宽度（保留左侧会话目录跳转），随窗口、侧栏与会话面板实时适配 | 1.2.0 | 2026-12-28 |
| [dsh-git-sync](plugins/dsh-git-sync/) | 每 X 天自动同步：程序运行期间每 X/3 天检查一次，到期把 DSH 设置、插件清单与可选会话推送到私有 Git 仓库，支持进度提示、仓库说明与同步历史、带快照的并集覆盖恢复 | 4.2.0 | 2026-12-27 |
| [dsh-combo-kit](plugins/dsh-combo-kit/) | 综合增强套件：自动最大宽度、Git 同步、标题栏重启菜单、场景提示音与会话删除（批量选择与回收站分组） | 1.0.2 | 2026-12-29 |

> 版本取各插件 `package.json` 的 `version`；日期为当前版本的最后更新日期。

## 兼容性策略

- 插件在 `engines.dsh` 中只声明最低支持版本（当前为 `>=0.4.0-rc.1`），不设上限、不用 `^`/`~`，也不再声明 DSH 的 `peerDependencies`。DSH 按 `includePrerelease: true` 匹配，因此后续正式版和预发布版都会被接受，不会仅因版本号变化被拒绝加载。
- 兼容性同时决定市场可见性：`dshmarket` 默认会隐藏与当前宿主不兼容的插件；只设下限的声明可保证旧缓存中的要求在新 DSH 上仍然兼容，避免宿主升级后插件从搜索中消失。市场默认筛选下可被搜到是发布验收条件。
- 插件按实际运行时接口能力工作：`dsh-chat-auto-width` 在内部宽度变量缺失时自动撤下样式，`dsh-git-sync` 对可选宿主服务按需探测并局部降级。
- 内部接口的真实变化由 `npm test`、`npm run compat` 与每日上游巡检发现；完整开发规范、升级适配与标准发版流程见 [开发指南（WORKFLOW.md）](WORKFLOW.md)。
