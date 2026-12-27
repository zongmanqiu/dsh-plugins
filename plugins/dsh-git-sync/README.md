# dsh-git-sync

在 **设置 → Git仓库同步** 中把 DSH 设置与插件清单备份到私有 Git 仓库。开启「每 X 天自动同步」后，DSH 运行期间每 **X/3 天**检查一次（例如每 1 天同步就每 8 小时检查一次），距上次同步已满 X 天或从未同步过时自动推送；DSH 启动约 5 秒后会先检查一次。关闭 DSH 期间不会后台推送，下次启动后补查。也可测试连接、手动推送或覆盖恢复。

**请只使用私有仓库**，公开仓库会暴露设置、插件与会话中的隐私信息。

> **DSH 版本要求**：`>=0.4.0-rc.1`（只设最低支持版本，不设上限；DSH 后续正式版与预发布版都不会仅因版本号被拒绝加载）。

## 界面截图

![Git 仓库同步设置页](assets/git-sync-config.png)

## 安装

```sh
dsh plugin --profile web add github:zongmanqiu/dsh-plugins#path:/plugins/dsh-git-sync
```

需本机已安装 `git`。

## 设置项

| 项 | 说明 |
|---|---|
| 私有仓库地址 | 任意 HTTPS Git 仓库 |
| Git 令牌 | 仅存本机凭据，不进配置或仓库 |
| 每 X 天自动同步 | 运行期间每 X/3 天检查一次，距上次同步满 X 天即自动推送；首次无记录即同步；失败不记为已同步，下次检查重试 |
| 同步内容 | DSH 设置、插件清单与配置、会话（默认关，均显示「项数 · 体积」） |
| 测试连接 | 校验仓库可达与私有性，不推送文件 |
| 快照恢复 | 覆盖前自动留本地快照，可在设置页一键回滚 |

GitHub / Gitee 会自动校验仓库为私有并拒绝公开仓库；其它托管方在首次保存时勾选一次「我确认该仓库为私有」。分支自动探测远端默认分支。

## 仓库布局

- `settings/settings.yaml`：来自 `<DSH_HOME>/settings.yaml` 或 `settings.yaml.imported`
- `profile/`：profile 的 `package.json`、`cordis.patch.yml` 与 pnpm 清单
- `plugin-configs/`：profile 根下的 `*.config.json`、`*.last.json`
- `sync-manifest.json`：插件名称、安装来源与版本清单，以及同步配置（不含令牌、不含插件源码）
- `sessions/<项目>/<会话>/`：会话日志（开启后，排除锁文件与冲突副本）
- `README.md`：仓库说明（工具、版本、同步方式与历史位置）
- `sync-history.json`：同步历史（每次时间、分类文件数与体积，最多保留 100 条）

推送时以本地为准覆盖远端；覆盖本地采用并集策略：只写入与本地不同的文件、只安装缺失或版本不同的插件，本地独有内容保留，令牌不从远端恢复。操作过程中设置页显示实时进度与结果提示。

## 兼容性

已验证环境：DSH `0.4.0-rc.1`（Windows 桌面版）。`package.json` 通过 `engines.dsh: ">=0.4.0-rc.1"` 声明最低支持版本，不设上限、也不依赖 DSH `peerDependencies`；后续 DSH 正式版与预发布版都会被接受，不会仅因版本号变化被拒绝加载。

Host 侧只硬依赖核心 `tools` 服务；Git 令牌、设置页 API 与配置编辑器所需的服务通过 `ctx.get` 按需获取，缺失时对应功能降级或给出明确错误，不影响插件其余工具注册。自动同步的周期检查使用标准 `setTimeout`，同一时刻只运行一个检查，修改间隔后下一次检查起生效，卸载时清理定时器，不依赖 DSH 的 timer 服务。若 DSH 的核心工具注册接口或可选服务接口发生变化，需要按仓库 [WORKFLOW.md](../../WORKFLOW.md) 的升级适配流程处理。

## 仓库地址

- GitHub：https://github.com/zongmanqiu/dsh-plugins/tree/main/plugins/dsh-git-sync
- Gitee：https://gitee.com/qiuzongman/dsh-plugins
