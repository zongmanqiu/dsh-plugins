# DSH 本体升级韧性与自动巡检设计

日期：2026-12-27
状态：已确认（2026-12-27 修订：仅下限声明）

> 修订说明：最初方案选择彻底删除 `engines.dsh`。对比本机 `dsh-restart-now` 后发现，它用 `>=0.2.0-0` 这种仅下限范围，既保留版本要求，又不会被后续版本拦截；DSH 源码 `dsh-app-boot/src/plugin-compatibility.ts` 用 `semver.satisfies(runtimeVersion, range, { includePrerelease: true })` 匹配。因此最终改为 `engines.dsh: ">=0.4.0-rc.1"`，插件版本相应为 `1.1.1` / `4.1.1`。

## 背景

当前运行的 DSH 为 `0.4.0-rc.1`。两个插件都把开发时的版本范围写进了 `engines.dsh`：

- `dsh-chat-auto-width` 1.0.0：`^0.3.0-rc.2`
- `dsh-git-sync` 4.0.0：`^0.3.0-rc.5`

DSH 会把不满足 `engines.dsh` 的插件直接拒绝加载（`incompatible-version`）。因此，即使内部接口没有变化，只要 DSH 版本号跨过 minor，用户也会看到插件“不能用”。此外 `dsh-git-sync` 还硬注入了 0.4 已改名的 `timer` 服务，即使放宽版本声明也无法激活。

## 目标

用户在 DSH 升级后，只要插件依赖的内部 API 没有变化，插件就能继续加载并使用；版本号变化本身不能再成为插件被拒的理由。内部 API 真的变化时，允许功能降级或失效，但应尽快被发现并有明确的适配入口。

## 非目标

- 不承诺 DSH 内部 API 变更后零维护继续工作；这类插件依赖的是 DSH 的内部 CSS 变量、DOM 属性和服务接口，源码可查但不属于稳定公共协议。
- 不新增 UI 功能，不改变两个插件已有的用户可见行为（除必要的兼容性保护）。
- 不处理本仓库之外的第三方插件。

## 方案

### 1. 版本声明：仅下限、无上限

两个插件在 `package.json` 的 `engines.dsh` 中只声明最低支持版本 `>=0.4.0-rc.1`，不设上限、不使用 caret/tilde，也不再声明 `@deepseek-ai/dsh` / `@deepseek-ai/dsh-*` 的 `peerDependencies`。DSH 用 `includePrerelease: true` 匹配该范围，因此会接受 0.4.0-rc.1 及之后所有正式版与预发布版，同时插件页/市场仍能看到版本要求。版本兼容性由运行时能力探测和巡检脚本负责。

### 2. 运行时兼容层

**dsh-git-sync（Host）**

- 顶层 `inject` 只保留核心且必须的 `['tools']`。
- 启动后 5 秒的延迟同步不再使用 `ctx.timeout`（依赖 `timer` / `std:timer` 服务键），改用原生 `setTimeout`，并在 `ctx.effect` 的清理函数里 `clearTimeout`。
- `credentials` 与 `webServer` 继续通过 `ctx.get(...)` 按需获取，保留缺失时的既有降级路径（本地令牌功能不可用、设置页 API 不注册），不再作为整插件激活的前置条件。
- 插件对外工具、配置、设置页行为保持不变。

**dsh-chat-auto-width（Client）**

- 保留现有 CSS 方案，因为它直接依赖 DSH 内部宽度轴才能实现“自动最大宽度”，没有等价的公开扩展点。
- 注入样式后监听主会话容器出现；当宿主同时提供 `--dsh-conversation-column-width` 与 `--dsh-conversation-viewport-width` 的非零计算值时维持样式。如果等待若干帧后仍缺失（内部接口发生变更），则撤下自身样式并输出一次带插件名的 `console.warn`，不把宿主布局改坏。
- 插件卸载或热重载时移除样式、观察器和帧回调。

### 3. 兼容性验证与升级巡检

- 新增根 `package.json`，提供 `npm test`（Node 内置测试运行器）与 `npm run compat`。
- 新增 `scripts/dsh-compat.mjs`：针对当前安装的 DSH 检查
  1. 两个插件的 `engines.dsh` 是仅下限范围，且当前运行版本满足下限；
  2. `dsh-chat-auto-width` 依赖的内部 CSS 变量与 DOM 属性仍存在于 DSH 的 `ui-conversation` / `ui-session-panel` 包中；
  3. `dsh-git-sync` 的 `inject` 仍是最小集合 `['tools']`，且 DSH `dsh-tools` 包仍提供 `tools` 服务及 `register(tool)` 方法。
- 新增 `scripts/check-upstream.mjs` 与 `.github/workflows/dsh-compat.yml`：每天检查 npm 上 `@deepseek-ai/dsh` 的最高已发布版本（包含预发布版）。若高于 `.dsh-compat.json` 记录的已验证版本，则下载对应版本的 `dsh-client-ui-conversation`、`dsh-client-ui-session-panel`、`dsh-tools` 包并运行契约检查；契约缺失时创建/更新 GitHub issue 提醒适配，契约仍满足时不打扰。
- `WORKFLOW.md` 中移除“写死 `engines.dsh` 目标范围”的要求，新增“DSH 升级适配”流程：检查上游、运行 `npm test` 与 `npm run compat`、更新已验证版本并验证插件。

### 4. 版本与文档

- `dsh-chat-auto-width`：`1.0.0` → `1.1.0` → `1.1.1`
- `dsh-git-sync`：`4.0.0` → `4.1.0` → `4.1.1`
- 同步根 `README.md` 表格、两个插件 README 的兼容性说明及 `docs/DETAIL.md`，更新日期为 2026-12-27。
- `WORKFLOW.md` 纳入版本控制。

## 验证

1. `npm test` 全部通过（测试先行：先看到失败再实现）。
2. 用本地 DSH 0.4.0-rc.1 运行 `npm run compat`（通过 `ELECTRON_RUN_AS_NODE=1` 运行，因为安装位于 `app.asar`）。
3. 在 profile 中重新组合/启用两个插件，`plugin_manager` 的 `list_bundles` 不再出现 `incompatible-version`，插件行激活。
   已用 DSH 自带的 `evaluatePluginCompatibility` 验证：`engines.dsh: ">=0.4.0-rc.1"` 对 `0.3.9` 拒绝，对 `0.4.0-rc.1`、`0.4.0-rc.2`、`0.4.0`、`0.4.1-rc.1`、`0.5.0-alpha.1`、`1.0.0` 均接受。
4. 验证 `dsh-git-sync` 的注册工具/设置页插槽与状态 API 可用；验证 `dsh-chat-auto-width` 的客户端样式实际生效。
5. 提交并证明 `git push origin main` 成功。

## 风险与缓解

- **内部接口变更**：`dsh-chat-auto-width` 仍依赖内部 CSS 变量；守卫只能保证失效时不破坏布局，CI 巡检与 `WORKFLOW.md` 流程负责尽早发现。
- **上游 npm 不可用或版本缺失**：定时巡检可能失败；本地 `npm run compat` 与 `npm test` 仍可独立运行。
- **可选服务缺失**：`dsh-git-sync` 会在没有 `credentials` / `webServer` 时局部降级，其核心工具仍注册并返回明确错误。
