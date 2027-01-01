# dsh-combo-kit 精简插件目录设计

- 日期：2026-12-29
- 目标插件：`plugins/dsh-combo-kit`（当前 1.0.2，本次计划升 1.1.0）
- 目标宿主：DSH `>=0.4.0-rc.1`（仅设下限）

## 1. 背景与目标

现有市场插件存在两类问题：

- `dshmarket`（1.89.1）：目录数据最全（官方 `plugins.json`，18,103 条含中英描述、分类、star、下载量、截图、安装命令），但客户端 1.55 MB、399 文件 / 6.4 MB，且塞入主题、收藏、备份同步、赞助、AI 搜索、遥测等外围功能；后台每 6 小时检查更新、自身版本频繁变动；中国区域优先读滞后的 npm 目录包，导致官网已有的插件搜不到，且界面缺少直观的“换源并立即重读”。
- `wojiao42` / `dsh-market-panel`（0.3.1）：117 KB、零依赖、安装/启停/卸载走宿主官方 `pluginManager`，但目录来自 `dsh-plugin.org`（8,020 条带描述 + 约 21,791 条无描述 sitemap 空壳），与 `awesome-dsh-plugin` 不互通；按旧版 DSH API 调用（`listBundles()` 缺参数），在当前宿主需本地补丁。

目标：**在 `dsh-combo-kit` 中融合两者优点，提供一个极简、可控、零新增依赖的「精简插件市场」**，不复制任一现有市场的源码，不接管也不停用它们。

## 2. 范围

### 2.1 主界面：侧栏「精简插件市场」

在 `client.js` 已使用的 `sidebar.panellist` 与 `main` 槽位上，以独立 key 注册入口与主面板：

1. 顶部第一行分左右两组、组间留 24px 间距：左组为标题「精简插件市场」与常驻的三个主操作「刷新目录 / 检查更新 / 一键更新」（12px 间距，不随页签隐藏；「刷新目录」同时刷新目录与已安装列表），不穿插进固定控件；右组为固定的「目录 / 已安装 (N)」页签与「全球 / 中国大陆」来源下拉（默认全球，切换即强制重读目录）。所有按钮、下拉、搜索框统一 28px 高、12px 字号、相同圆角与 8px 组内间距。
2. 「目录」标签：搜索（预计算小写搜索索引 + 独立缓存的排序结果，即时同步过滤、不延迟列表更新）、中文分类筛选（含「全部」）、升降序排序（Star / 下载量 / 名称 / 更新时间）、默认隐藏不兼容（可手动显示）；同名不同作者的条目使用 `name + owner + url` 作为唯一 key 避免卡片重复错位；卡片展示作者与主页、Star、下载量、更新时间、已安装标记。对当前可见前 30 条中的 npm 包自动读取 registry 元数据（4 路并发、结果持久化缓存）：取 `time[latest]` 作为「更新于」日期，并按 `engines.dsh` / `@deepseek-ai/*` peer 要求判定与当前 DSH 的兼容性；不兼容时显示红色边框、红色徽章与具体版本要求并禁用安装（例如搜索 `dsh-living` 可见 `dsh-living#core` 的红框）。
3. 「已安装」标签：只列出用户自行安装的插件（隐藏 `official: true`、`availability: 'installation'` 与 `@deepseek-ai/` 官方/内置组件），每行直接显示简介、作者与主页（主页优先目录 URL，缺失时由 `github:` 或 npm 包名推导，无「详情」按钮），含手动「检查更新」（带进行中提示）、「一键更新」、单卡更新、启用/停用与卸载；更新时展示「待更新 / 更新中 / 已更新 / 失败」逐项进度与单卡「更新中…」。**仅在检测到可更新时显示蓝色「可更新到 x」按钮**（已是最新版不显示占位按钮），可更新结果持久化到同源 `localStorage`（`dsh-combo-kit:update-state`），切换标签与刷新页面后仍保留，直到更新完成或重新检查；黑色「停用」表达已启用状态，红字「卸载」为卸载，透明按钮为启用；不显示「已启用」文字或底部状态徽章。已安装兼容性**只以宿主 `listBundles` 返回的 `error.incompatible` / `incompatible-version` 诊断为准**，不自行用 npm 元数据猜测；不兼容时红框并显示一行「不兼容当前 DSH · 要求 ...」。右侧按钮固定高度、顶部对齐；切换标签时清空筛选；不提供「强制更新」按钮。
4. 标题栏下第二行只放纯文本（统一 12px）：左侧始终是数量信息（目录「N 条目录 · 显示前 M 条」/ 已安装「已安装 K 个插件」，不重复输入框里的关键词、不另报匹配总数、不因切换页签被替换；目录按排序最多显示前 60 条，不设「加载更多」按钮），右侧是**唯一**反馈位，按优先级显示「操作错误 / 刷新失败提示 / 最近一次 YYYY/MM/DD HH:MM:SS 事件日志」（错误用红字），覆盖区域切换、目录加载、检查更新、逐项更新、启停与卸载；不再另起红色错误行，避免同一信息在多处重复。进入市场只读本地缓存、**不自动联网刷新**，只有显式点击「刷新目录」才拉取远端，不影响设置页与其他功能。

明确排除：自定义安装输入框、独立设置页、备份/恢复、同步、主题、收藏、赞助、AI 搜索、遥测、日志页。

### 2.2 设置页

不设目录来源设置区；只在「其它」保留一行「精简插件市场 · 已启用」。无后台轮询、自动检查、自动安装开关。

### 2.3 非目标

- 中国大陆区域读取 `dsh-plugin-catalog` 的国内镜像目录，可能滞后于官网；默认始终为全球。
- 不停用、卸载或修改 `dshmarket` 与 `dsh-market-panel`。
- 不自建包管理器、不 spawn `dsh` CLI、不直接运行 pnpm。
- 不声明 `engines.dsh` 上限。

## 3. 架构

### 3.1 宿主端：`plugin-catalog.js`（静态挂载）

在 `index.js` 中**静态挂载**（与 Git 同步路由同一原则：避免客户端先打开页面而路由尚未注册导致 404）。模块职责：

- 目录区域配置读取与校验：`global` → `https://awesome-dsh-plugin.com/plugins.json`，`china` → `https://unpkg.com/dsh-plugin-catalog@latest/plugins.json`；不接受自定义 URL。
- 目录拉取、字段裁剪、单文件 JSON 缓存（无 `refresh=1` 时只读缓存，不因 TTL 过期自动联网；`refresh=1` 强制重读）。
- Host 端请求探测系统代理（环境变量或 Windows WinINET），通过宿主自带 `undici.ProxyAgent` 发请求；代理缺席或失败时安全降级直连，零新增依赖。
- 只提供一条同源路由 `GET /dsh-combo-kit/api/catalog/list?refresh=1`：返回裁剪后的目录与区域/缓存状态；区域由配置 `catalogRegion` 决定，不接受 source 参数；只有 `refresh=1` 才联网；失败时返回上次成功缓存并附 `stale: true` 与错误原因。
- 不设任何变更类 Host 路由：安装/更新/启停/卸载与更新检查由客户端直连 DSH 官方 `ctx.remote.pluginManager`（实机验证的子作用域中 Host `ctx.get('pluginManager')` 不可用，而 Client Remote 可用，这也进一步缩小了本地 HTTP 暴露面）。

### 3.2 目录裁剪与缓存

目录数组转为精简结构，仅保留：`name`、`owner`、`url`、`description`（中英）、`category`、`version`、`install`、`stars`、`downloads`、`screenshot`、`engines.dsh`。缓存写入 `$DSH_HOME` 下的插件私有目录，单文件、原子写，按实际 URL 区分缓存（切换区域自动失效）；不保留 24 MB 原始 JSON。

失败策略：有旧缓存时展示旧数据并在第二行右侧唯一提示位标注「刷新失败，显示上次缓存：请求已中断」；无旧缓存时在同一提示位展示错误，可点「刷新目录」重试，不使用无关来源静默兜底。

### 3.3 宿主 `pluginManager` 映射

| 界面动作 | 客户端 `ctx.remote.pluginManager` 方法 |
|---|---|
| 已安装列表 | `listBundles({})`（显式传一个选项对象，适配 0.4.0-rc.1） |
| 安装前检查 | `inspect(spec, options)` |
| 安装 | `installBundle(spec, options)` |
| 更新检查 | `listVersions(name, options)` |
| 更新 | `updateBundle(name, version, options)` |
| 启用/停用 | `setBundleEnabled(name, enabled)` / `setPluginEnabled(id, enabled)` |
| 卸载 | `removeBundle(name)` |

安装目标从目录条目的 `install` 命令经 `normalizeInstallSpec` 解析出 host 可接受的 spec（npm 包名、`github:owner/repo`、tarball URL）；解析失败即拒绝并提示，不把命令行原样交给 shell。

启用/停用按 `listBundles({})` 返回行的 `rows` / `entryId` 与 `update` 字段选择 bundle 级或 plugin 级开关；`update !== 'registry'` 的安装行（含 git、link）不调用 `listVersions`，统一归为手动管理。

### 3.4 安全与隐私

- 无变更类本地 HTTP 接口；所有安装/卸载动作走 DSH 自带鉴权的 `ctx.remote.pluginManager`，`catalog-core` 的 `validateAction` / `normalizeInstallSpec` 负责 spec 与参数白名单；`/list` 做同源校验。
- 不接受用户提供的 URL；请求目标由插件内固定 HTTPS 映射决定，不附带凭据或本机路径。
- 无遥测、无备份、无联网同步、无赞助请求；缓存不含用户会话内容。
- 文档、README、截图与发布包不出现本机路径、私有仓库地址、令牌或测试会话内容。

### 3.5 更新策略

无后台轮询、无自动安装。点击「检查更新」时由客户端调用 `listBundles({})` 与 `listVersions` 比对已装版本；可逐个或一键更新。更新由宿主 `installBundle` / `updateBundle` 自身的排队与空闲门禁保护；失败保留原插件并展示原因。

`link:` 本地安装、固定 commit 的 git 安装与无版本条目统一标记“手动管理”，不参与自动更新判断。`engines.dsh` 仅作为目录展示提示，最终兼容性以宿主 `inspect` / `install` 结果为准。

## 4. 并存与命名

侧栏入口名称为**「精简插件市场」**，使用独立 slot key（`dsh-combo-kit-catalog`），`order: 2`，紧随「插件」(0) 与 `dshmarket` 的「插件市场」(1) 之后，位于侧栏市场区。设置页提供一行说明，提示出现多个市场入口时可自行停用不用的插件。

## 5. 测试计划

- 单元测试（插件内 `node --test`）：目录裁剪与缓存读写、源 URL 校验、install 命令解析、action 白名单、更新状态判定（含 link/git/无版本条目）、同源校验。
- 仓库根 `npm test` 与 `npm run compat`（桌面 Electron-as-Node）。
- 打包与隐私扫描：`npm pack --dry-run` 文件清单、零新增依赖、无本机路径/令牌残留。
- 真实 DSH 验证：侧栏入口与主面板、设置页区域二选一、「刷新目录」、搜索与下载量显示、「已安装」标签的检查更新/一键更新/单卡更新、启停与卸载、刷新页面不中断后台任务。

## 6. 发版与回滚

- 按 `WORKFLOW.md` 升 `1.1.0`（MINOR，新增功能），同步根 README 与插件 README 描述对齐，更新 `screenshots.json` / `screenshot.png`（如界面变化需要）。
- 测试通过后推送源码与 tag，创建 `dsh-combo-kit-v1.1.0` Release 与 `.tgz` 附件，更新市场索引 PR。
- 回滚：保留 `dsh-combo-kit` 1.0.2 的 Release 与 tag；本功能为增量模块，移除 `plugin-catalog.js` 挂载与客户端分区即可退回 1.0.2 行为，不影响现有市场。
