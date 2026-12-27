# dsh-git-sync 设计说明

> **DSH 版本要求**：`>=0.4.0-rc.1`（仅下限，不设上限）。

## 行为

开启「每 X 天自动同步」后，启动后延迟 5 秒检查 `lastRunAt` 距当前是否已超过设定天数，或从未同步过；满足则执行一次推送并更新 `lastRunAt`。也可在设置页测试连接、手动推送、覆盖恢复或回滚本地快照。全程直接执行本地 `git`，不调用模型。

## 模块

| 文件 | 职责 |
|---|---|
| `index.js` | 宿主入口：启动检查、5 个 Agent 工具 |
| `client.js` | `settings.section` 设置页「Git仓库同步」 |
| `lib/config.js` | 配置默认值与 HTTPS 校验 |
| `lib/profile.js` | profile / DSH_HOME 解析与插件发现 |
| `lib/collection.js` | 备份收集（设置/清单/会话）、扫描与覆盖恢复 |
| `lib/filter.js` | 敏感模式扫描 |
| `lib/credentials.js` | 本地凭据记录与临时 AskPass |
| `lib/providers.js` | GitHub/Gitee 私有仓库校验 |
| `lib/git.js` | 临时工作区、默认分支探测、commit/push |
| `lib/schedule.js` | 间隔天数判定、状态文件与启动延迟定时器 |
| `lib/snapshots.js` | 覆盖前本地快照 |
| `lib/service.js` | 业务服务、连接测试、体积统计与快照回滚 |
| `lib/api.js` | Host HTTP 路由 |

## 数据

备份内容包含 `settings/settings.yaml`（取自 `settings.yaml` 或 `settings.yaml.imported`）、`profile/`、`plugin-configs/`、`sessions/<项目>/<会话>/`（可选）与 `sync-manifest.json`（插件名称、安装来源、版本，不含插件源码与令牌）。有数据变更时生成仓库 `README.md`（工具、版本、同步方式、历史位置）并向 `sync-history.json` 追加一条分类统计（时间、版本、各类文件数与体积，最多 100 条）；无变更时不提交。会话文件跳过文本扫描。推送以本地为准替换远端；覆盖本地采用并集策略，相同文件与同版本插件跳过、本地独有内容保留，仅安装缺失或版本不同的插件；覆盖前创建本地快照，文本配置文件从 Git 对象取原始字节。操作期间 `GET /api/progress` 提供阶段进度，设置页轮询展示进度与结果提示。

## 验证

13 个 JS 文件通过 `node --check`；离线端到端测试覆盖配置校验、首次与间隔判定、私仓校验、设置与清单收集、会话排除、快照回滚、覆盖恢复与 Host API 路由。仓库根目录的 `npm test` 还覆盖启动定时器的触发与取消、Host `inject` 最小集合、可选 `credentials` / `webServer` 服务缺失时的降级；`npm run compat` 检查 DSH 核心 `tools` 服务契约。

## 兼容性

Host 入口只注入核心 `tools` 服务；`credentials`、`webServer`、`configEditor`、`pluginManager` 等通过 `ctx.get` 按需读取，缺失时局部降级。`engines.dsh` 为 `>=0.4.0-rc.1`（仅下限、无上限），所以 DSH 版本号变化本身不会阻止加载；内部接口变化由 `npm run compat` 与上游巡检发现。

0.4.0-rc.1 复验（2026-12-27，插件 4.1.1）：以本地目录链接安装，`engines.dsh` 为 `>=0.4.0-rc.1`；`list_bundles` 显示 4.1.1 且无 `incompatible-version`，`list_plugins` 中 `include:dsh-git-sync` 的 `fiberPhase` 为 `active`；运行中的工具列表包含 5 个 `plugin_sync_*` 工具，`plugin_sync_status` 实际返回配置、令牌已配置状态以及两个插件的 4.1.1 / 1.1.1 版本；设置页 `settings.section` 插槽的 `dsh-git-sync` 注册项为 `active`。DSH 自带匹配器实测 0.4.0-rc.2、0.4.0、0.4.1-rc.1、0.5.0-alpha.1、1.0.0 均被接受，0.3.9 被拒。
