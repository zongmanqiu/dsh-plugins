# DSH Upgrade Resilience Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
>
> **2026-12-27 revision:** 对比 `dsh-restart-now` 后，实施结果由“删除 engines.dsh”改为“`engines.dsh` 只写最低版本下限 `>=0.4.0-rc.1`，不设上限”；插件版本相应为 `1.1.1` / `4.1.1`。

**Goal:** 让两个插件不再因 DSH 版本号升级被拒绝加载，并在 DSH 内部接口未变时持续可用；内部接口变化时能够安全降级并被自动发现。

**Architecture:** `engines.dsh` 仅声明最低版本下限（无上限）；`dsh-git-sync` 只硬依赖 `tools` 服务，其余能力按需探测，延迟启动改用原生定时器；`dsh-chat-auto-width` 保留内部 CSS 依赖但增加运行时能力守卫；根目录新增零依赖的兼容检查脚本、Node 测试与每日上游巡检工作流。

**Tech Stack:** Node.js ESM、Node 内置测试运行器、DSH Cordis 插件接口、npm registry、GitHub Actions。

## Global Constraints

- `engines.dsh` 仅写最低版本下限（如 `>=0.4.0-rc.1`），不设上限、不用 caret/tilde，不写 DSH peerDependencies。
- 不引入运行时第三方依赖；测试与脚本使用 Node 内置能力。
- 插件版本：`dsh-chat-auto-width@1.1.1`、`dsh-git-sync@4.1.1`；日期 2026-12-27。
- GitHub 推送经 `http://127.0.0.1:7897` 代理；推送目标 `origin main`。

---

### Task 1: 兼容性契约函数与测试夹具

**Files:**
- Create: `scripts/lib/contracts.mjs`
- Test: `tests/contracts.test.mjs`

**Interfaces:**
- Produces: `CONTRACT_FILES`、`checkHostContracts(dirs)`（返回 `{ ok, checks }`）、`checkVersionGate(packageJson)`（返回问题数组）。

- [ ] 写失败测试：构造临时 DSH 包目录，包含 `src/client/skeleton/ConversationRoot.module.css` 等文件；完整夹具断言通过，删去任一变量或 DOM 属性断言失败；缺少 `engines.dsh`、使用上限/caret 范围或带 DSH peerDependency 时断言失败；仅下限范围对未来版本断言通过。
- [ ] 运行 `npm test` 观察失败（模块尚未存在）。
- [ ] 实现 `scripts/lib/contracts.mjs`，读取指定文件并做标记检查。
- [ ] 再次运行测试确认通过。
- [ ] 提交。

### Task 2: 根工具、当前安装兼容检查脚本、上游巡检脚本

**Files:**
- Create: `package.json`、`scripts/dsh-compat.mjs`、`scripts/check-upstream.mjs`、`.dsh-compat.json`、`.github/workflows/dsh-compat.yml`
- Test: `tests/semver.test.mjs`、`tests/upstream.test.mjs`

**Interfaces:**
- `scripts/check-upstream.mjs` 导出 `selectHighestVersion(versions)`、`compareSemver(a,b)` 供测试使用，并在直接运行时执行巡检。
- `scripts/dsh-compat.mjs` 运行时由 `DSH_INSTALL_DIR`（或 `--dsh`）定位安装；在 app.asar 内时用 DSH 的 Electron 可执行文件加 `ELECTRON_RUN_AS_NODE=1` 运行。

- [ ] 写 semver 测试：`0.4.0-rc.1 > 0.4.0-alpha.3 > 0.3.0-rc.5`；`0.4.0 > 0.4.0-rc.1`；预发布低于同号正式版；选择最高版本不依赖 dist-tag 顺序。
- [ ] 写上游巡检测试：用假的 fetch 响应提供版本列表、打包地址；断言只在新版本出现且契约失败时调用 issue API。
- [ ] 运行测试观察失败。
- [ ] 实现根 `package.json`、semver/上游脚本与工作流文件、`.dsh-compat.json`。
- [ ] 实现 `scripts/dsh-compat.mjs`：先用契约函数检查本机插件声明与当前 DSH 宿主源码，再动态 import 两个 host 入口验证 `inject`。
- [ ] 运行测试通过；对真实 DSH 安装运行检查并记录输出。
- [ ] 提交。

### Task 3: dsh-git-sync 运行时加固

**Files:**
- Modify: `plugins/dsh-git-sync/index.js`、`plugins/dsh-git-sync/lib/schedule.js`
- Test: `tests/git-sync.test.mjs`

**Interfaces:**
- `lib/schedule.js` 新增 `scheduleBoot(run, delayMs = 5000)`，返回取消函数。
- `index.js` 导出 `inject = ['tools']`。

- [ ] 写失败测试：`scheduleBoot` 定时触发且取消后不触发；`getToken` 在没有 `credentials` 服务时返回空字符串；`setToken` 在没有服务时给出明确错误；`registerApi` 在没有 `webServer` 时不抛错；动态 import `index.js` 断言 `inject` 为 `['tools']`。
- [ ] 运行测试观察失败。
- [ ] 实现 `scheduleBoot`，把 `index.js` 的 `ctx.timeout` 换成 `ctx.effect` 内的可取消定时器，`inject` 改为 `['tools']`。
- [ ] 运行测试通过。
- [ ] 提交。

### Task 4: dsh-chat-auto-width 运行时守卫

**Files:**
- Modify: `plugins/dsh-chat-auto-width/client.js`
- Test: `tests/chat-auto-width.test.mjs`

**Interfaces:**
- 工厂导出 `{ inject, apply }` 不变；`apply(ctx)` 注入单个样式并在不兼容宿主上移除并 `console.warn`。

- [ ] 写失败测试：用 vm 与最小假 DOM 加载 `client.js`；宿主变量存在时样式保留、观察器在成功判定后断开；变量缺失并超过重试帧数时样式被移除且只警告一次；ctx 清理函数移除样式、取消观察器与帧回调。
- [ ] 运行测试观察失败。
- [ ] 在 `client.js` 内实现 `HOST_WIDTH_VARS`、监听主会话元素、`getComputedStyle` 探测、3 帧重试、失败撤下样式与清理。
- [ ] 运行测试通过。
- [ ] 提交。

### Task 5: 元数据、文档与流程

**Files:**
- Modify: 两个插件的 `package.json`（`engines.dsh` 改为仅下限并升版本）、两个插件 `README.md`、`docs/DETAIL.md`、根 `README.md`、`WORKFLOW.md`

- [ ] 给两个插件的 `engines.dsh` 写入仅下限范围 `>=0.4.0-rc.1`；版本改为 `1.1.1` / `4.1.1`。
- [ ] 更新根 README 表格的版本与日期。
- [ ] 更新插件 README/DETAIL 的兼容性说明：只设最低版本下限，说明内部接口依赖、运行时降级与升级巡检。
- [ ] 更新 `WORKFLOW.md`：删除版本范围声明要求，新增“DSH 升级适配”步骤；将文件纳入 git。
- [ ] 运行 `npm test` 全量通过。
- [ ] 提交。

### Task 6: 真实 DSH 验证与推送

- [ ] 将本地 `dsh-chat-auto-width` 安装源切到工作区（link），重新组合两个插件。
- [ ] `plugin_manager` `list_bundles` 不再报告 `incompatible-version`；`list_plugins` 中对应行 `fiberPhase` 为 `active`。
- [ ] 验证 git-sync：设置页 slot 注册成功，状态 API 或工具可用。
- [ ] 验证 chat-auto-width：实际页面样式生效（可用 CUA 截图/DOM 检查）。
- [ ] 用本地 DSH 0.4.0-rc.1 再次运行 `npm run compat` 通过。
- [ ] 提交全部变更；配置代理后推送到 `origin main`，核对远端提交哈希。
