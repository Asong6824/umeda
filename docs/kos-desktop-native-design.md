# KOS Desktop 原生接入：实现与迁移约束

> 状态：原生页面与 App 资料宿主已实施；2026-12-05 旧 KOS 插件源码与打包链退役。
> 当前入口为 [KosPage](../apps/desktop/src/renderer/features/kos/KosPage.tsx) 与
> [kos-library](../apps/desktop/src/main/kos-library/host.ts)，共享界面与服务保留在
> [kos-workbench](../packages/kos-workbench/README.md)。下文保留 2026-11-27 的分阶段方案与历史核对；
> 不表示后续阶段已全部完成。旧插件资料只读复制兼容保留，用户资料不随源码清理删除。
> 范围只限个人 Umeda 分支的 Desktop；手机已由 App 内嵌，
> 普通 Cindy 契约不变。Umeda 只有主人一人使用、不发布，中转由开发维护，本方案不做账号隔离和运行时中转切换，
> 依据见[使用者、账号与中转](product-rules/umeda-product-direction.md#使用者账号与中转主人确认2026-11-27)。涉及用户数据迁移与新增 IPC，实施前按本文第 7 节逐项确认。

## 1. 目标与不做的事

目标：Desktop 不再依赖 KOS 插件，由 App 自己持有资料服务并在主界面打开卡片库与白板，
结构与手机一致（App 持有服务，`KnowledgeApp` 只是视图）。

- 资料服务直接用 App 已配置的中转地址，不再在插件包的 `host-config.json` 里另存一份。
- 服务不依赖页面打开：关掉页面后待同步队列继续投递。
- 已装插件里的待同步编辑、草稿、阅读记录、移动操作和书籍索引必须完整接过来，
  用户什么都不用重新配置。插件数据只读不删。
- 白板 AI 动作直接用 App 的普通任务入口，不再申请插件任务权限。

不做：不改插件基座（运行时、批准状态、library 槽、manifest）；不改 wire protocol 和
云端；不改 Agent `knowledge` 工具；不合并到主进程 localDb 的 drizzle 迁移历史；
本期不让页面直接写本机托管目录（见第 5 节第三阶段）。

## 2. 原生接入前的现状（2026-11-27 历史核对）

| 部分 | 现在 |
| --- | --- |
| 界面 | `packages/kos-workbench` 构建成插件页面，在 `cindy-ghost:` 沙箱里运行 |
| 资料服务 | 插件常驻进程里的 `LibraryService`，经 `cindy.fetch` 访问中转 `/api/vaults/*` |
| 本机存储 | 插件 Library：`owners/<固定目录>/libraries/_ns__local__kos-workbench/umeda-library.sqlite`（去掉登录后仍沿用 Cindy 留下的一个固定 owner 目录） 与 `content/<哈希>`，作用域为 `relay:<地址>`；更早的草稿可能只在插件分区的 IndexedDB |
| 中转地址 | 打包时写入 `host-config.json` 与网络白名单 |
| 主进程同步 | `vault-sync` 独立把托管目录与云端同步，Agent 的 `knowledge` 工具读写该目录 |
| 手机 | App 根部持有 `LibraryService` 与 Expo SQLite，WebView 只发领域命令 |

`LibraryService`、`dispatchLibrary`、`LibraryClient` 与存储 schema 不依赖 DOM，Node 可直接运行；
当时 `library/plugin.ts` 和 `localStorage.ts` 是插件专用适配，现已随插件退役删除。Desktop 已有同类原生页面
先例：工作管理（`main/work-management/ipc.ts`、`renderer/features/work-management/`、`/work` 路由）。

## 3. 目标结构

```
Renderer  /kos 路由 → KnowledgeApp（同一份 React 代码）
            │  LibraryClient：只发领域命令、收状态投影
            ▼  window.electronAPI.kosLibrary.call / onState（preload 白名单）
Main      kos-library/ 模块：持有唯一一个 LibraryService
            │  dispatchLibrary（已有的命令校验边界）
            ├─ 存储：better-sqlite3（复用 Library 的 SQL worker）+ content/<哈希>
            ├─ 网络：主进程 fetch 当前中转 /api/vaults/*
            └─ 唤醒：vault-sync 的变更通知、App 恢复前台、30 秒对账
```

要点：

- **服务放在主进程，页面只是视图。** 与手机 `apps/mobile/src/vault/runtime.ts` 同构，
  `LibraryService` 不改，只写一个 Desktop 宿主适配（`get/set/commit/http/info/contentSearch/storageReport`）。
- **单一存储，不做运行时切换。** 存储放在 `userData/kos-library/`，与 vault-sync 的
  `userData/umeda-library/` 同级。主人不会自行切换中转，换中转只在 Cloudflare 不可用、由开发
  重新打包时发生，因此不实现运行时停服与重建。库里记录它所属的中转地址；启动时若与 App 配置
  不一致，服务不启动并提示，不把两个后端的缓存和待同步编辑混在一起，由开发在换中转时处理。
  网络请求只发往
  `activeSelfHostedRelay()` 当前地址，路径限定 `^/api/vaults`，沿用插件版同样的校验。
- **存储复用现有 SQLite 执行体。** schema 直接用 `LIBRARY_SCHEMA_2/3`，经
  `librarySqlService.ts` 的 worker 执行（已有语句门与 dispose 收口），不新增 drizzle migration，
  也不进主业务库。内容对象写 `content/<哈希>`，先校验哈希再提交引用，与插件版一致。
- **主进程只静态 import。** 新模块在 `registerIpcHandlers` 同层注册，不依赖登录前的 Maker 初始化。

## 4. IPC 与界面接入

| 项 | 设计 |
| --- | --- |
| invoke | 当前为 `kos:library`（参数即现有 `LibraryRequest`，主进程再交 `dispatchLibrary` 校验）与 `kos:available`；原方案的 `kos:card-ai` 未采用，AI 动作在 Renderer 填普通任务草稿 |
| push | `kos:state`（快照投影，合并为每帧至多一次），只发给可信 App 窗口 |
| 校验 | 复用 `assertTrustedAppRendererEvent`，只接受 App 自己的窗口。不做 owner 代次核对，也不做中转代次 |
| device-link | 本期不登记手机／远程白名单：手机自己持有服务，不需要远程调电脑的 KOS |
| 路由 | 新增 `/kos`，左侧导航像 `WorkNavEntry` 一样加一个入口；不改主界面布局树 |
| 启动参数 | Renderer 设置 `window.__UMEDA_BOOT__ = { platform: 'desktop', hostLibrary: true, … }` 并直接组合 `KnowledgeApp`；`main.tsx` 只供 Mobile 和 QA 使用。原方案保留的插件入口已于 2026-12-05 退役 |
| 样式隔离 | `theme.css` 的全局规则由原生页面收进 `.kos-native` 作用域，避免污染 Desktop 其他页面；Mobile 与 QA 继续使用独立内嵌页面样式，插件包不再构建 |
| 主题 | `--surface`、`--text-primary` 等变量在 Desktop 由插件主题桥注入，原生页面要改为映射 Desktop 的语义 Token，Light 与 Dark 都需目检 |
| 阅读器 | `reader.js` 与 PDF worker 作为 Renderer 静态资源按需加载；生产 CSP 已允许 `script-src 'self'` 与 `worker-src 'self' blob:`，无需放宽 |
| 外链 | `openExternal` 改走 Desktop 现有的外链打开入口，仍只允许 https |

## 5. 分阶段

**第一阶段：原生页面 + 主进程服务（替代插件）**
1. 新建 `main/kos-library/`：宿主适配、作用域、启停与唤醒；`kos:*` IPC；preload 暴露。
2. Renderer `/kos` 路由与导航入口；`theme.css` 作用域化；Token 映射。
3. 插件数据迁移（第 6 节）。
4. AI 动作已改为打开普通新建任务页并填草稿，由主人选择设备、模型和发送，与手机行为一致；
   原方案的自动创建与发送不再采用，不自建执行权限或 Agent 运行时。

**第二阶段：减少绕路**
- vault-sync 一轮完成且有变化时直接唤醒 KOS 服务，不必等 30 秒对账或 watch 长轮询。
- 原方案考虑在插件入口显示「已由 App 内置，可停用插件」；2026-12-05 主人选择永久退役旧插件，不再维护该入口。

**第三阶段（另行评估）：直接读本机托管目录**
- 让 Desktop 版资料服务读 vault-sync 的托管目录而不是经中转下载，Mac 断网时可看全部资料。
- 这要求把 vault-sync 的修订号／文档 ID 与 `LibraryService` 的条件保存语义对齐，牵涉两套同步
  机制的写入仲裁，风险高于前两阶段，单独出方案，不并入本期。

## 5a. 与工作管理的分工（2026-11-27 核对）

旧 KOS 的目标、项目、任务已移到 Umeda 工作管理（`/work`，Profile SQLite 的 `umeda_work_*`，
云端 `UmedaWork`）。原生 KOS 页面只承载卡片库、白板、阅读与资料，不再展示或写入这些业务对象。

- **入口。** 原生页只挂 `KnowledgeApp`；旧六区工作台（`App.tsx`：今日、行动、目标进展等）
  不进原生页面，其业务视图以 `/work` 为准。卡片库已过滤 `goal`／`project`／`task`／`dashboard`，
  保持不变；`daily_plan` 旧日计划也不进卡片库（2026-11-28），资料库里仍可查看原文件。
- **旧文档只读保留。** 资料库中的旧目标／项目／任务 Markdown 不删除、不改写、不回写状态；
  工作管理导入的条目在描述末尾记录「KOS 导入来源」，以工作管理里的状态为准。
- **迁移覆盖情况（只读核对，2026-11-27）。** 资料库中带类型的旧工作文档：目标 3、项目 6、
  任务 9、日计划 7、工作台 2。工作管理已导入目标 2、项目 5，均来自 `30_目标`／`31_项目`；
  `90_系统/` 下的同类文档是模板，不需导入。`32_任务/` 的 8 份任务已于 2026-11-27 按主人要求
  补导入（见下）；工作管理里另有 1 个任务是新建的。
- **任务补导入（2026-11-27）。** 沿用第一批的格式：正文、原始 YAML 与「KOS 导入来源」保留在说明末尾，
  `projects` 链接按已导入项目的来源路径对应到项目 ID（7 份有项目，1 份无项目），`done` 的 3 份在
  同一条状态变更里标为完成，其余为待办。每份使用由来源路径派生的固定 request_id，重放不产生副本。
  写入走工作管理同一个事务入口（`runWorkManagementTransaction`），先在库的副本上试跑并重放验证，
  再在 Umeda 未运行时备份正式库后写入；原 Markdown 哈希不变，`quick_check` 正常，9 条变更经
  本机 Umeda（本地构建版，同一正式 profile）上传，云端工作提交已确认，游标 18。备份留在 profile 目录，不入仓。
- **后续关联。** 卡片和白板将来通过稳定引用关联工作管理的目标／项目，而不是读取旧 Markdown
  的 `projects:` 字段；本期不做。

## 5b. 用真实资料开发（主人决定，2026-11-27）

主人边用 Umeda 边驱动开发，原生接入直接接真实 `kos` 资料库（`umeda.asong.one`，当前 298 个文件），
不再只用合成资料。为不损坏日常使用的数据：

- **开发版与日常版分开 profile（2026-12-20 已由主人更新为单一正式 profile）。** 早期迁移期
  曾要求开发版默认 `--isolated=dev` 在沙箱中拉取 `userData/kos-library/`；2026-12-20 主人已
  清理旧沙箱并裁决个人 Umeda 开发版统一复用唯一的正式 profile（`pnpm restart:desktop:remote --region=global --shared`），
  不再长期维护独立 `dev` 沙箱。验证破坏性迁移时仍先备份正式库或按需在临时隔离沙箱中验证。
- **写入只在主人操作时发生。** 自动化测试与端到端检查继续用合成资料和隔离的 CloudVault，
  不向真实资料库写测试文件。真实资料上的新建、编辑、移动只由主人在界面里操作，或在主人
  明确要求时由 Agent 执行。
- **两端同时写的风险。** 开发版与日常版（插件或 App）同时编辑同一张卡时，后保存的一方会生成
  冲突副本，不会覆盖。开发期间尽量只在一个入口改同一份内容。
- **只读核对随时可做。** 索引、哈希比对、待同步队列计数可以直接读取，不需确认；结果中的
  个人内容不写进仓库或日志。

## 6. 插件数据迁移（硬门槛）

2026-11-27 只读核对：插件库登记 298 个文档，待上传编辑与移动均为 0；本机托管目录与云端
逐个哈希一致。当前迁移没有需要抢救的未同步数据，但以下流程仍需实现，迁移当时可能已有新编辑。

插件 Library 里可能有尚未上传的编辑（`pending`）、移动队列（`moves`）、草稿、阅读记录、
离线保留清单和书籍全文索引。原生服务接管前必须保证这些一项不丢。

- **方式：复制，不搬移。** 原生服务首次启动时，若本机存在插件库
  `libraries/_ns__local__kos-workbench/umeda-library.sqlite`（或用户迁移过的 binding 位置），
  以只读方式打开，按插件当时的作用域 `relay:<同一中转地址>` 读出全部行与引用的内容对象，
  校验哈希后在一个事务里写入原生库，并记录 `migratedFrom: { path, schemaVersion, rowCount, at }`。
  插件库和内容文件原样保留，回退到插件或旧版 App 仍可用。
- **地址核对。** 插件包的 `storageBaseUrl` 应与 App 配置的中转一致（本机均为同一地址），
  只作为前置检查；不一致时不迁移并提示，不做多后端合并。
- **避免双写。** 迁移完成后若插件仍启用，原生服务启动时检查插件库的 `pending`／`moves`：
  有新增内容就只读提示，不自动二次合并；界面给出「停用插件并接管」按钮，由主人确认后
  调用现有 `ghosts:set-enabled` 停用插件（不卸载、不删库），停用后再补一次增量复制。
  原生页面打开期间，若插件也在运行，原生页面顶部常驻提示，避免同一张卡在两处编辑。
- **迟到与重入。** 迁移持有跨进程锁（复用 `withCrossProcessLock`），中断后下次启动从头重做；
  已写入的原生库在迁移完成标记写入前不对页面发布，避免半份数据。
- **IndexedDB 旧草稿。** 插件 0.1 时期的草稿在插件分区 IndexedDB，插件 SQLite 已懒复制过的
  不再处理；未复制的由插件在停用前自行读出不在本期范围，迁移报告里如实标注「未检查」。
  本机当前未发现该分区数据，仍需在实现时按 `ghostId` 的分区核对。

## 7. 风险与需要确认的事项

| 事项 | 规则依据 | 需要的决定 |
| --- | --- | --- |
| 读取插件 Library 的数据 | 插件兼容红线、插件 Library 规则（卸载不删、删除需独立确认） | 只读复制、不停用不删除，是否可接受 |
| 停用插件的入口 | 插件基座白名单 | 只调用已有的停用 IPC，不改基座；是否由主人手动点 |
| 新增 IPC 与推送 | 远程与手机适配、协议兼容 | 本期不进 device-link 白名单，确认手机不需要远程调用 |
| 新的本机存储位置 | 凭证与本地存储规则 | `userData/kos-library/`，需登记到存储台账 |
| 服务器请求频率 | 服务器通道审查 | 沿用插件现有的 30 秒对账与 20 秒 watch；原生与插件同时运行会让请求翻倍，迁移后应停用插件 |
| 全局 CSS | 设计规范、双模式 | 作用域化后 Light／Dark 都要目检 |
| 插件包是否继续发布 | 产品取舍 | 建议保留给旧版 App，功能冻结在只修 bug |

## 8. 验证计划

- 单元：Desktop 宿主适配走真实 `LibraryService` + better-sqlite3，覆盖离线编辑重开、关闭页面后队列继续投递、
  库所属中转与配置不一致时拒绝启动；插件库迁移覆盖未上传编辑、移动队列、草稿、阅读记录、哈希不符拒绝、
  中断重做和地址不同不合并。并入现有测试文件，单文件 5 秒内。
- 端到端：沿用 `whiteboard-smoke.mjs` 的合成资料，额外跑一次 Desktop 内的 `/kos` 页面，
  检查双主题截图、阅读器 PDF 加载与 CSP 无报错。
- 手动：在本机已装 0.4.0 插件的真实资料上验证迁移后草稿与待同步项都在，插件库文件未被改动。

## 9. 工作量估计

第一阶段约 1 个迭代：主进程模块与迁移是主要工作，界面基本复用。第二阶段几天。第三阶段
需单独评估，暂不排期。
