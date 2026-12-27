# 开发指南（工作流程）

本仓库是 DSH 插件的源码合集（monorepo）。日常只有两类操作：**新增插件**和**更新插件**；每次对外发版按第五节的标准发版流程执行。提交到插件市场索引是新增插件的最后一步，也是每次已发布版本更新的组成部分，但源码本身可以先从 GitHub 安装。

本文件是仓库唯一的开发指南，统一包含开发规则、工作流程、市场发布与验收、DSH 升级适配和标准发版流程；不再另建平行的开发指南或工作流文档。插件自身的使用说明与设计/验证记录保留在各插件的 `README.md` 和 `docs/DETAIL.md`。

## 零、硬性开发规则

以下规则对每一次新增或修改插件都必须执行；与后文冲突时以本节为准。

1. **版本要求只写最低支持版本（仅下限）**：`package.json` 的 `engines.dsh` 必须是形如 `>=0.4.0-rc.1` 的单一下限，数值取当前真实测试过的 DSH 版本并保留预发布后缀。不写上限、不用 `^`、`~`、`*`、`||`，也不写 `@deepseek-ai/dsh` / `@deepseek-ai/dsh-*` 的 `peerDependencies`（存在 `engines.dsh` 时 DSH 会忽略它们）。DSH 以 `includePrerelease: true` 匹配，只有下限的范围既能让用户看到版本要求，又不会在后续正式版/预发布版升级时被误拦；市场缓存里保留的旧声明对新宿主也仍然兼容。`npm run compat` 会拒绝不合规的声明。
2. **不用版本号判断运行时兼容性，用能力探测**：优先使用公开扩展点。必须依赖 DSH 内部接口（CSS 变量、DOM 属性、服务键、插槽、事件等）时，把依赖登记到 `scripts/lib/contracts.mjs` 与测试中，并在运行时探测；接口不可用时必须安全降级（撤下自身样式、禁用局部功能并给出诊断），不能让宿主页面或整个插件报错。外部服务能通过 `ctx.get` 按需读取的，不要放进顶层 `inject` 硬依赖。
3. **新增行为与兼容守卫必须有自动化测试**：在 `tests/` 使用 Node 内置测试运行器覆盖，先写失败测试再实现；不得只靠手工验证。内部接口契约变化时同步更新 `scripts/lib/contracts.mjs` 与对应测试。
4. **提交前必须通过三项验证**：`npm test`；在真实 DSH 上的 `npm run compat`；在 `plugin_manager` 中重新组合后的真实加载与核心功能验证（`list_bundles` 无 `incompatible-version`、对应插件行 `active`、停用后无残留）。三项全部通过才可提交。
5. **每次变更同步版本与记录**：提升插件 `package.json` 的 `version`，同步根 README 表格的版本与日期、插件 README/DETAIL 的兼容性说明与验证记录；真实 DSH 新版本验证后把 `.dsh-compat.json` 的 `verifiedDshVersion` 更新为该版本。插件 README 与 `docs/DETAIL.md` 必须明确写出 `DSH 版本要求：` 加与 `engines.dsh` 完全一致的范围（测试会检查）。
6. **发布后在市场里复核**：市场显示的版本要求来自 GitHub 上的 `package.json`，会有缓存延迟；本地 `link:` 安装也会被市场视为开发模式而隐藏部分信息。复核方式和限制见第三节「市场展示注意」。
7. **把“市场默认筛选下能被搜到”当作发布验收条件**：市场默认启用宿主兼容筛选，会把判定为不兼容的插件从搜索/发现结果里隐藏。插件必须对当前 DSH 和所有后续版本保持 `compatible`：`engines.dsh` 下限不得高于 `.dsh-compat.json` 的 `verifiedDshVersion`（`npm test` 会检查），否则先完成验证并同步提高 `verifiedDshVersion`。下限取仍然真实支持的最旧版本；只有确认不再支持旧宿主时才提高下限。每次发布后按第三节执行可发现性自检。

## 一、新增插件

1. **建插件目录**

   在 `plugins/` 下新建一个子目录，目录名即插件名（如 `plugins/<插件名>`）。所有文件都放进这个目录，不要散落到仓库根目录。

2. **写 `package.json`**

   1. `name` 与目录名一致，`version` 从 `1.0.0` 起；`description` 用一句话写清功能，不写营销词。
   2. `type` 填 `"module"`，`license` 填 `"MIT"`。
   3. `exports` 暴露入口：`"."`、`"./client"`、`"./locale/*.json"`、`"./icon"`（按实际存在的文件调整）。
   4. `files` 列出打包内容：`index.js`、`client.js`、`cordis.patch.yml`、`locale/*.json`、`docs`、`icon.svg`、`README.md`、`LICENSE`。
   5. **`engines.dsh` 只写最低支持版本（仅下限）**：例如 `"engines": { "dsh": ">=0.4.0-rc.1" }`。不要用 `^`、`~`、上限、通配符或 `||`，也不要再写 `@deepseek-ai/dsh` / `@deepseek-ai/dsh-*` 的 `peerDependencies`。DSH 用 `includePrerelease: true` 匹配，仅下限的范围会接受所有后续正式版与预发布版；caret 或上限范围会在版本升级时阻止加载。版本兼容性由运行时能力探测与仓库兼容巡检负责。
   6. **必须声明 `dsh.bundle.patch`**，指向同目录的 `cordis.patch.yml`。只写 `dsh.client` 无法安装，会被市场校验拒绝。
   7. 带前端 UI 时才加 `dsh.client`（`platform`、`inject`）。
   8. `repository.url` 指向本仓库，`repository.directory` 填 `plugins/<插件名>`；`homepage`、`bugs` 同理。

3. **写 `cordis.patch.yml`**

   内容是把插件插入宿主的主入口，至少包含 `id` 和 `name`，两者都用插件名：

   ```yaml
   - insert:
       - id: <插件名>
         name: '<插件名>'
   ```

4. **实现代码**

   1. `index.js`：宿主侧入口（如有）。
   2. `client.js`：前端入口，在 `ctx.effect` 内注入样式或脚本，并返回清理函数，确保停用和热重载时能完全移除。
   3. `locale/zh.json`、`locale/en.json`：中英文案，保持键一致。
   4. `icon.svg`：仓库内图标。注意市场卡片的 `icon` 字段只接受 GitHub 托管的位图（png/jpg/jpeg/webp），SVG 会被拒绝；不填则回退到作者头像。

5. **写文档**

   1. 插件目录的 `README.md`：功能、安装命令、实现要点、兼容性、仓库地址。安装命令指向本仓库子目录：

      ```sh
      dsh plugin --profile web add github:zongmanqiu/dsh-plugins#path:/plugins/<插件名>
      ```

   2. `docs/DETAIL.md`：设计说明、关键实现、验证记录。
   3. 许可证文件 `LICENSE`（MIT，与本仓库根目录一致）。

6. **本地验证**

   1. 用插件管理器从本地目录安装并启用，确认功能生效。
   2. 停用插件，确认宿主默认状态、把手、用户原有设置完整恢复。
   3. 检查无网络请求、无凭据读取、无安装目录/ profile 写入。
   4. 运行 `npm test` 与 `npm run compat`（在真实 DSH 安装上；桌面版按第四节第 2 条运行），确认全部通过。
   5. 在 `plugin_manager` 中重新组合后，确认 `list_bundles` 无 `incompatible-version`、对应插件行 `active`，再验证核心功能和停用清理。

7. **提交推送**

   提交全部新增文件并推送到 GitHub `main`。

8. **更新根目录 `README.md`**

   在插件表格里新增一行，填写插件名、功能、版本、最后更新日期。版本取插件 `package.json` 的 `version`。

9. **提交到插件市场索引**

    1. 向索引仓 `awesome-dsh-plugin/awesome-dsh-plugin` 提一个 PR，**只新增一个 YAML 文件**，路径 `data/plugins/<owner>__<repo>--plugins-<插件名>.yml`。
    2. 字段按以下规则填写：

       ```yaml
       url: https://github.com/zongmanqiu/dsh-plugins/tree/main/plugins/<插件名>
       name: zongmanqiu/dsh-plugins#<插件名>
       category: ui
       tarball: https://github.com/zongmanqiu/dsh-plugins/releases/download/<插件名>-v<version>/<插件名>-<version>.tgz
       description:
         en: 'One-line description ending with a period.'
         zh: '一句话描述，以句号结尾。'
       ```

       - monorepo 子包：`url` 指向子目录，`name` 用 `owner/repo#<插件名>`，文件名的 slug 带子目录路径。
       - `category` 从官方列表选择，`ui` 适用于界面增强类。
       - `description.en` 必填、单行、句号结尾；`description.zh` 可省略，维护者会补。
       - 描述必须与代码一致，不夸大。
       - 不要写注释；描述中含 `: ` 时必须加引号。
       - `tarball` 可选但推荐：先按第五节为新插件建 Release 并上传 `.tgz`，再把该附件的 GitHub Release URL 写入；它同时提供市场卡片的插件版本号与预构建安装。已发布 npm 且有映射的插件可省略，改为走 npm。

    3. 没有上游写权限时，先 fork 索引仓到自己账号，在 fork 上建分支并推送。fork 只是投稿工作副本，PR 合并后可删除，不影响本仓库和市场条目。
    4. 本地预检（在索引仓克隆目录执行；Windows 下用 `npm.cmd`）：

       ```sh
       npm ci && node scripts/generate-readme.mjs
       ```

       退出码为 0 再提 PR。索引仓的 README 由 YAML 生成，不要手工编辑。
    5. 一个 PR 最多 3 条条目。
    6. PR 合并后网站自动重建；按第五节第 5 步与第三节「发布后可发现性自检」确认市场能搜到、版本号与 DSH 要求显示正确。
    7. 若维护者打上 `held: author`：把修改推到同一分支，再留一条评论说明改了什么；标签不会自动消失，需要维护者重新评审。

## 二、更新插件

1. **修改内容**

   改动仍在 `plugins/<插件名>/` 内进行，不改其他插件的条目。

2. **更新版本与日期**

   1. 提升 `package.json` 的 `version`。
   2. 同步更新根目录 `README.md` 表格里的版本号和最后更新日期。

3. **本地验证**

   1. 重新安装或热重载，确认新版本生效。
   2. 停用后能恢复宿主默认状态，确认没有残留。
   3. 如改动了宽度/布局等关键机制，补充 `docs/DETAIL.md` 的验证记录。
   4. 运行 `npm test` 与 `npm run compat`；若本次是针对 DSH 新版本的适配，按「DSH 升级适配」执行。

4. **提交推送**

   提交并推送到 GitHub `main`。

5. **判断市场条目是否需要改**

   1. 只要插件版本有对外变化（包括只提升 `package.json` 的 `version`、修改 `engines.dsh`/兼容性说明、修复功能或改描述/分类），都必须按第五节执行：打新 `.tgz`、建新 tag/Release，并把索引 YAML 的 `tarball` 更新为新 Release URL 后提 PR。只推源码到 GitHub `main` 不会更新市场卡片显示的版本号，也不会让市场安装改用新包。
   2. 功能、描述、分类发生变化时，同步修改索引 YAML 对应字段；只改自己那一两个条目，不要碰别人的条目。
   3. 纯文档修改且不提升插件版本时，不必重建 Release；但如果希望市场详情页立即显示文档更新，仍需提升版本并按第五节重新发布（否则市场仍读取旧 Release）。
   4. 市场对 GitHub 清单事实（`engines.dsh` 等）有 24 小时缓存（见第三节）；新 Release 合并并重建目录后，若卡片仍未刷新要求文字，需等缓存过期或清对应事实缓存后复核。

6. **处理评审反馈**

   同上：推同分支 + 一条评论，等待重新评审，不反复催促。

## 三、仓库与市场的关系

- `zongmanqiu/dsh-plugins`：插件源码仓，用户安装插件的地址。发布插件本身只需要这个仓库。
- `awesome-dsh-plugin/awesome-dsh-plugin`：市场索引仓，只保存一行 YAML 说明插件在哪、属于哪个分类、怎么描述。
- `zongmanqiu/awesome-dsh-plugin`：投稿时创建的 fork 工作副本，非必需，合并后可删除；以后若要改索引条目需重新 fork 或取得写权限。

### 市场展示注意

**兼容性就是可见性。** 市场不只看条目是否在线：`dshmarket` 默认开启「宿主版本」兼容筛选，会把对当前宿主判定为 `incompatible` 的条目从发现和搜索结果里直接隐藏（要求未知的条目仍显示）。一次不兼容的声明，就等于插件在默认筛选下搜不到。

以 2026-12 的第三方市场 `dshmarket` 1.89.1 为例：

- 发现/搜索卡片会显示插件在 `engines.dsh`（或 DSH peerDependencies）中声明的最低版本要求；但 GitHub 清单事实缓存 **24 小时**，推送新清单后不会立即刷新，需等缓存过期后重新打开市场。
- 发现/搜索卡片上的**插件自身版本号**（`vX.Y.Z`）取自市场目录的 `version` 字段，而不是插件 `package.json` 的版本事实：有 npm 映射的条目取 npm 最新版本；无 npm 的 GitHub 条目只有在索引 YAML 声明了 `tarball`（GitHub Release 预构建 `.tgz`）且包内 `package.json` 有版本时才会显示版本号和下载统计。纯 GitHub 源码条目（既无 npm 发布也无 Release 包）即使 `package.json` 和发现事实里有版本，卡片也只显示星标和 DSH 要求，不显示插件版本。需要卡片显示版本号时，发布到 npm（并确保 `repository` 指向对应子目录，等待目录 CI 建立 npm 映射）或提供 Release 预构建包并在索引条目补 `tarball`；索引 YAML 不接受手写 `version` 字段。
- 本次实际教训：DSH Desktop 在 2026-12-27 00:14 升到 `0.4.0-rc.1`，而市场 01:50 仍缓存着修复前从 GitHub 读到的 `^0.3.x` 声明；宿主升级使旧缓存瞬间变成“不兼容”，两个插件在默认筛选的搜索里消失。若声明从一开始就是只含下限的 `>=0.3.x`，同一份旧缓存对新宿主仍然兼容，就不会出现这个窗口。因此“仅下限声明”同时是防升级拦截和防市场屏蔽的规则。
- 只写下限不等于永不提高下限：一旦提高下限，市场缓存刷新后，低于该下限的旧宿主会把插件判为不兼容并隐藏。下限应取“仍然真实支持的最旧版本”；如果还要被旧宿主搜到，就必须保留对旧接口的兼容，而不是用更高的下限把旧宿主排除。修改下限时同步更新 `README`/`DETAIL` 的 `DSH 版本要求` 与 `.dsh-compat.json`。
- 已安装列表里用 `link:` 或本地目录安装的插件会被标记为本地开发，并隐藏宿主版本要求；这是市场的有意行为。要查看 GitHub 发布版本的要求，应看发现/搜索卡片，或把插件改用 GitHub 来源安装。
- 市场详情页加载插件自己的 README/DETAIL 文档；因此插件文档顶部必须固定写明 `DSH 版本要求：` 与 `engines.dsh` 完全一致的范围，保证详情页能直接看到。
- 官方内置插件页当前只在版本不兼容时展示 `要求 {range}`；兼容时只展示版本与日期，不展示下限，这属于宿主界面行为。
- **界面展示图**：要让市场卡片和详情展示截图，在插件目录提交 `screenshots.json`（非空字符串数组，例如 `["assets/auto-width-wide.png"]`，最多 8 张；相对路径相对于插件目录，也可使用 GitHub 托管的 https 图片 URL），并提交对应图片文件；README 可用相对路径引用同一张图。`awesome-dsh-plugin` 的 `probe-screenshots` 会在下一次站点构建时从仓库 HEAD 读取并校验，不需要改索引 YAML，也不需要重新发版。图片文件要随插件 `files` 一起打包；不要把令牌、凭据、私密会话或需要隐藏的仓库地址留在公开截图中（必要时先打码）。空数组 `[]` 会被视为无效声明。

**发布后可发现性自检：**

1. `npm test` 与真实 DSH 上的 `npm run compat` 均通过；
2. 市场索引仓中对应 YAML 条目有效，线上 `https://awesome-dsh-plugin.com/plugins.json` 含该条目（索引 PR 合并后需等站点重建）；
3. 等市场清单事实缓存刷新（或清除该条缓存并重新发现）后，在默认「宿主版本」筛选下搜索 owner 或插件名能够出现；
4. 卡片显示声明的 `>=...` 要求、插件自身版本号与 `package.json` 一致（按第五节发布后由 Release tag 的清单提供；纯 GitHub 源码且没有 npm 映射或 Release `tarball` 时不会显示版本号），详情页 README/DETAIL 顶部包含 `DSH 版本要求`。缓存未刷新时“暂时搜不到”不等于被下架，但发布验收必须最终完成这一步。

## 四、DSH 升级适配

1. **自动巡检**：`.github/workflows/dsh-compat.yml` 每日检查 npm 上 `@deepseek-ai/dsh` 的最高已发布版本（含预发布）。若高于 `.dsh-compat.json` 的 `verifiedDshVersion`，会下载对应版本的 `dsh-client-ui-conversation`、`dsh-client-ui-session-panel`、`dsh-tools` 包运行契约检查；内部接口变化时创建/更新 GitHub issue，接口未变则不打扰。
2. **本地复核**：安装新 DSH 后运行 `npm test` 与 `npm run compat`。桌面版 DSH 的包位于 `app.asar` 内，需要用 DSH 自带的 Electron 可执行文件运行（设置 `ELECTRON_RUN_AS_NODE=1` 并继承 `DSH_INSTALL_DIR`）；npm 安装版或源码检出可直接通过 `--dsh <路径>` 或 `DSH_INSTALL_DIR` 指定安装目录。不要因为出现新版本就先改 `engines.dsh` 上限：下限仍表示已真实支持的最低版本，只有确认不再支持旧版本时才提高下限。
3. **适配**：根据 `npm run compat` 的失败项（缺失的 CSS 变量、DOM 标记、服务方法）查看 DSH 安装目录的 `docs/upgrade-guide/`，修改插件。访问内部接口时必须保留运行时探测或失败降级：不可用时撤下自身样式或局部功能，不能让宿主页面或整个插件报错。
4. **真实验证**：在 `plugin_manager` 中重新组合/启用插件，确认 `list_bundles` 无 `incompatible-version`、对应插件行 `active`；手动验证核心功能；补充 `DETAIL.md` 验证记录并提升插件 `package.json` 的 `version` 与根 README 表格。若本次适配提高了最低支持版本，同步更新 `engines.dsh` 下限（仍不设上限）。
5. **记录与发布**：把 `.dsh-compat.json` 的 `verifiedDshVersion` 更新为本次验证的 DSH 版本，提交推送，并关闭对应的上游巡检 issue。
6. **可发现性复核**：按第三节的自检，在市场默认「宿主版本」筛选下确认插件可被搜到，并检查线上索引与详情页。若本次提高了最低支持版本，确认这是有意的旧宿主取舍，并同步更新文档中的最低版本说明。

## 五、标准发版流程（预构建 tarball 路线）

本仓库当前使用 GitHub Release 预构建 `.tgz` 作为市场发布的安装物与版本号来源（不要求 npm 账号）。每次发版、以及每个提升 `version` 的更新，都按以下顺序执行；第 2–4 步不可省，否则市场卡片不会更新版本号或安装包。

1. **前置检查与版本提升**
   1. 确认 `main` 干净且与远端同步，本次功能/兼容改动已有测试。
   2. 运行 `npm test` 与真实 DSH 上的 `npm run compat`（桌面版按第四节第 2 条以 `ELECTRON_RUN_AS_NODE=1` 运行）；全部通过。
   3. 提升插件 `package.json` 的 `version`，同步根 README 表格的版本与日期、插件 README/DETAIL 的 `DSH 版本要求` 与验证记录；DSH 新版本完成真实加载验证后更新 `.dsh-compat.json` 的 `verifiedDshVersion`。
   4. 提交并推送源码到 GitHub `main`；确认 tag 将指向这个包含匹配清单的 commit。

2. **生成并校验 `.tgz`**
   在插件目录内执行（不要在仓库根执行，根 `package.json` 不是插件包）：

   ```sh
   cd plugins/<插件名>
   npm pack --pack-destination <临时目录>
   ```

   得到 `<插件名>-<version>.tgz`。检查归档与清单：

   ```sh
   tar -tzf <临时目录>/<插件名>-<version>.tgz
   tar -xOzf <临时目录>/<插件名>-<version>.tgz package/package.json
   ```

   确认 `name`、`version`、`engines.dsh`、`dsh.bundle.patch` 正确，归档包含 `index.js`、`client.js`（若有）、`cordis.patch.yml`、`locale`、`docs`、`README.md` 与运行所需 `lib`。不要把 `.tgz` 提交进源码仓库。

3. **打 tag 并创建 GitHub Release**
   每个插件版本使用独立 tag，格式 `<插件名>-v<version>`（示例：`dsh-chat-auto-width-v1.1.1`）。tag 必须指向第 1 步中清单版本一致的 commit：

   ```sh
   git tag -a <插件名>-v<version> -m "<插件名> v<version>"
   git push origin <插件名>-v<version>
   ```

   创建 Release 并上传 `.tgz`（`gh` 需已登录且有仓库写权限）：

   ```sh
   gh release create <插件名>-v<version> <临时目录>/<插件名>-<version>.tgz \
     --repo zongmanqiu/dsh-plugins --verify-tag \
     --title "<插件名> v<version>" --notes-file <release-notes.md>
   ```

   Release note 写明兼容性、主要变更与附件。附件 URL 为：
   `https://github.com/zongmanqiu/dsh-plugins/releases/download/<插件名>-v<version>/<插件名>-<version>.tgz`

   为什么 tag 和附件都必需：`awesome-dsh-plugin` 的 `releaseManifestUrl` 会把 `tarball` 解析成 `https://raw.githubusercontent.com/zongmanqiu/dsh-plugins/<tag>/plugins/<插件名>/package.json` 来读取 `version`，所以 tag 必须指向版本匹配的 commit；市场安装则下载 Release 附件。旧 tag/Release 保留，不要删除或复用。

4. **更新市场索引并提 PR**
   在 `awesome-dsh-plugin` 的 fork 上基于上游 `main` 建分支，只修改 `data/plugins/zongmanqiu__dsh-plugins--plugins-<插件名>.yml`，把 `tarball` 更新为本次 Release URL：

   ```yaml
   tarball: https://github.com/zongmanqiu/dsh-plugins/releases/download/<插件名>-v<version>/<插件名>-<version>.tgz
   ```

   功能、描述或分类变化时同步修改对应字段；**不要写 `version` 字段**（索引不支持，版本来自 tag 下的清单或 npm 映射）。在索引仓克隆目录运行官方预检（Windows 下用 `npm.cmd`）：

   ```sh
   npm ci --ignore-scripts
   node scripts/generate-readme.mjs
   ```

   退出码为 0 且只有目标 YAML 改动后，commit、push 分支，并用 `gh pr create` 向上游 `awesome-dsh-plugin/awesome-dsh-plugin` 提 PR。一个 PR 最多 3 条条目，不要改别人的条目。只改了一个插件时，只重建并更新该插件的 tag/Release/YAML；另一个插件无需重新发布。

5. **合并后的可发现性验收**
   1. PR 合并后等待 `awesome-dsh-plugin` 的站点构建/发布探测（`build-site` / `probe-releases`）完成：它把 Release tag 下清单的 `version` 写入目录。日常计划构建为 02:23 UTC，另有 push 触发；可在 `https://awesome-dsh-plugin.com/plugins.json` 确认条目的 `version` 与 `tarball`。
   2. 重新打开/刷新 `dshmarket`，在默认「宿主版本」筛选下搜索 owner 或插件名：卡片应显示 `DSH >=...`、`v<version>`（与 `package.json` 一致）和安装按钮；详情页 README/DETAIL 顶部包含 `DSH 版本要求`。
   3. 搜不到时按顺序排查：索引 PR 是否合并、线上 `plugins.json` 是否更新、24 小时清单事实缓存是否过期、是否被当前宿主的兼容筛选隐藏；不要把缓存延迟误判为下架。能搜到但没有版本号时，检查 tag 是否指向正确 commit、Release 附件是否存在、索引 `tarball` 是否已改并合并/重建。
   4. 把本次 Release、tag 与索引 PR 链接记入 Release note 或发版记录。

**发版检查表（逐项确认）：**
- [ ] `npm test` 与真实 DSH 的 `npm run compat` 通过
- [ ] 插件 `version`、根 README 日期、插件 README/DETAIL 验证记录与 `DSH 版本要求` 已更新
- [ ] 从插件目录 `npm pack` 的 `.tgz` 已校验清单与内容
- [ ] tag 已推送，GitHub Release 与对应 `.tgz` 附件可下载
- [ ] `awesome-dsh-plugin` 索引 YAML 的 `tarball` 已更新为新 Release URL
- [ ] 索引仓 `npm ci --ignore-scripts && node scripts/generate-readme.mjs` 通过
- [ ] 索引 PR 已合并，线上 `plugins.json` 的 `version` 与 `package.json` 一致
- [ ] 市场默认兼容筛选下能搜到，卡片显示版本号与 DSH 版本要求
- [ ] `.dsh-compat.json` 的 `verifiedDshVersion` 已按真实验证版本更新

> 不要给 `engines.dsh` 加上限或改成 caret：只保留最低版本下限；真正的 API 兼容性由运行时能力探测和本流程负责，而不是让版本号阻止未来版本加载。
