# dsh-combo-kit 精简插件目录 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 `dsh-combo-kit` 中加入侧栏「精简插件市场」与设置页轻量信息源设置，复用宿主 `pluginManager` 完成搜索、安装、更新、启停与卸载，零新增依赖。

**Architecture:** 宿主端新增 `catalog-core.js`（纯逻辑）与 `plugin-catalog.js`（静态挂载的单条同源 `/list` 路由），客户端在现有 `client.js` 中注册独立侧栏入口/主面板与设置页轻量区，并直连官方 `ctx.remote.pluginManager` 完成所有管理操作；目录缓存裁剪、手动检查更新、spec 白名单。

**Tech Stack:** Node ESM、Cordis（`ctx.inject(['webServer'])`）、宿主 Remote `ctx.pluginManager`、Web Client `window.__ModuleLoader__` + React、node:test。

## Global Constraints

- 插件 `engines.dsh`: `>=0.4.0-rc.1`（只设下限）；零 `dependencies` / `peerDependencies` / `optionalDependencies`。
- 入口名「精简插件市场」，独立 slot key `dsh-combo-kit-catalog`；不停用/不修改 `dshmarket` 或 `dsh-market-panel`。
- 目录区域固定映射：`global` → `https://awesome-dsh-plugin.com/plugins.json`，`china` → `https://unpkg.com/dsh-plugin-catalog@latest/plugins.json`；设置页只做二选一，不提供自定义 URL 与「强制重读目录」。
- 无后台轮询、无自动安装；无变更类本地 HTTP 路由，安装 spec 经 `normalizeInstallSpec` 白名单校验后交 `ctx.remote.pluginManager`；`/list` 同源校验；缓存裁剪并支持过期回退显示。
- 发布包不含本机路径、私有仓库地址、令牌或测试会话内容；`tests/` 不打包。

---

### Task 1: 宿主端纯逻辑 `catalog-core.js`

**Files:**
- Create: `plugins/dsh-combo-kit/catalog-core.js`
- Test: `plugins/dsh-combo-kit/tests/catalog-core.test.mjs`

**Interfaces:**
- Produces: `DEFAULT_CATALOG_URL`, `CATALOG_TTL_MS`, `validateSourceUrl(url)`, `trimCatalog(rows)`, `normalizeInstallSpec(command)`, `validateAction(payload)`, `classifyUpdate(row)`, `cachePath(homeDir)`, `readCache(file)`, `writeCacheAtomic(file, record)`.

- [ ] **Step 1: 写失败测试** `tests/catalog-core.test.mjs`，覆盖：`validateSourceUrl` 拒绝非 HTTPS 与含凭据 URL；`trimCatalog` 仅保留白名单字段并过滤非对象行；`normalizeInstallSpec` 从 `dsh plugin --profile web add -w "https://...tgz"` 与 `dsh plugin add @scope/pkg@1.2.3` 提取 spec，拒绝含 `;` / `|` / `&&` 的命令；`validateAction` 仅允许 `install|update|enable|disable|uninstall` 与合法包名；`classifyUpdate` 对 `link:` / git / 无版本返回 `manual`。
- [ ] **Step 2: 运行 `node --test tests/catalog-core.test.mjs` 确认失败**。
- [ ] **Step 3: 实现 `catalog-core.js`**，导出上述函数；缓存记录结构 `{ at, source, stale, rows }`，原子写先写 `.tmp-<pid>` 再 `renameSync`。
- [ ] **Step 4: 运行 `node --test tests/catalog-core.test.mjs` 确认通过**。

### Task 2: 宿主端路由与静态挂载

**Files:**
- Create: `plugins/dsh-combo-kit/plugin-catalog.js`
- Modify: `plugins/dsh-combo-kit/index.js:1-4,312-320`
- Modify: `plugins/dsh-combo-kit/package.json:30-45`
- Test: `plugins/dsh-combo-kit/tests/catalog-routes.test.mjs`

**Interfaces:**
- Consumes: Task 1 全部导出。
- Produces: `apply(ctx, config)`（Cordis 插件）、`CATALOG_API_BASE = '/dsh-combo-kit/api/catalog'`、`createCatalogHandler({ core, fetchJson, homeDir, defaultSource })`、`isSameOrigin(request)`。

- [ ] **Step 1: 写失败测试**，用假 `fetchJson` 与临时 `homeDir` 验证：`GET /list` 返回裁剪行与缓存状态，`GET /list?refresh=1` 强制重读，网络失败时返回 `stale: true` 的旧缓存，切换区域不复用旧缓存；`isSameOrigin` 拒绝跨站请求。
- [ ] **Step 2: 运行 `node --test tests/catalog-routes.test.mjs` 确认失败**。
- [ ] **Step 3: 实现 `plugin-catalog.js`**：`ctx.inject(['webServer'])` 注册单条 exact `/list` 路由与同源校验；在 `index.js` 中 `import * as catalogFeature from './plugin-catalog.js'` 并静态 `ctx.plugin(catalogFeature)`；`package.json.files` 加入 `catalog-core.js` 与 `plugin-catalog.js`。
- [ ] **Step 4: 运行插件内全量测试 `node --test tests/*.test.mjs` 确认通过**。

### Task 3: 客户端「精简插件市场」与设置页轻量区

**Files:**
- Modify: `plugins/dsh-combo-kit/client.js`（在现有 `factory(require)` 内新增目录面板、侧栏与设置页轻量区注册）

**Interfaces:**
- Consumes: `GET /dsh-combo-kit/api/catalog/list` 的 JSON 契约；客户端 `ctx.remote.pluginManager`。
- Produces: `CatalogPanel`、`CatalogSourceSettings`、侧栏入口 `dsh-combo-kit-catalog`。

- [ ] **Step 1: 在 `client.js` 增加 `CATALOG_API_BASE`（复用 `CONFIG_URL` 的 baseURI 写法）、`catalogApi(path)`、`CatalogPanel`（「目录」与「已安装」双标签；目录卡片显示 Star/下载量且只提供安装；已安装标签含检查更新/一键更新/单卡更新/启停/卸载；管理动作直连 `ctx.remote.pluginManager`）与 `CatalogSourceSettings`（global/china 二选一与滞后提示）**。
- [ ] **Step 2: 在 `client.js` 的 `apply` 中注册** `sidebar.panellist`（`id: 'dsh-combo-kit-catalog'`, `label: '精简插件市场'`, `order: 950`）、`main`（`key: 'dsh-combo-kit-catalog'`, 传 `manager: ctx.remote?.pluginManager`）以及设置页 `createSettingsPage` 内的轻量「插件目录来源」区。
- [ ] **Step 3: 运行 `node --check client.js` 与插件内全量测试**。

### Task 4: 文档对齐与整体验证

**Files:**
- Modify: `plugins/dsh-combo-kit/package.json`（版本 `1.1.0`、描述、keywords）
- Modify: `plugins/dsh-combo-kit/README.md`、`README.md`（根表）、`plugins/dsh-combo-kit/locale/zh.json`、`locale/en.json`（若有对应文案）

**Interfaces:**
- Consumes: Task 1–3 的最终行为。

- [ ] **Step 1: 更新版本号与描述对齐**（`1.1.0`，新增「精简插件市场」与信息源切换说明，无隐私内容）。
- [ ] **Step 2: 运行全部门禁**：插件内 `node --test`、仓库根 `npm test`、`npm run compat`（`ELECTRON_RUN_AS_NODE=1` + `$env:DSH_NODE_EXECUTABLE scripts\dsh-compat.mjs`）、`npm pack --dry-run` 与隐私扫描。
- [ ] **Step 3: 真实 DSH 验证**：侧栏「精简插件市场」入口、目录加载/搜索、设置页源设置、手动检查更新、安装/启停/卸载、刷新页面不中断后台任务。
- [ ] **Step 4: 汇报验证结果与改动清单**，等用户确认后再提交/发版。
