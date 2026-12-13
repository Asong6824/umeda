# Umeda 原生工作台

2026-12-05 主人确认：移植 kos-framework 的十卡看板体验，接入现在的 Umeda 数据体系。
这是独立工作台，不恢复 Source → Extract → Summary 流水线，不改写旧 Vault。
产品正本仍为[Umeda 产品方向](product-rules/umeda-product-direction.md)。

## 自动布局（2026-12-11）

看板只保留一个滚动区域。按内容区宽度自动单列、两列或宽版分组，卡片随摘要自然定高；
不再提供拖动或缩放。旧布局偏好保留原值，不读取、覆盖或迁移。待办、目标、项目只预览
首批结果中的少数记录，更多走工作管理；最近资料走收件箱，工作脉动保留近 12 周趋势和
一条停滞提醒。资料更新按实际日历周排列，保留近 365 天的逐日数据；窄卡从最近几周开始，
可以横滑查看更早的日期。悬停、方向键或选日期可查看文档数。青瓷蓝仅用于表示数量，
0 为中性点，四档非零色阶为 1／2–3／4–7／8+，深浅模式分别适配背景。
下方涉及手动排版、保存与撤销的描述和验收记录是旧实现的历史。

## 数据映射与边界

| 原卡片 | 当前事实源 |
| --- | --- |
| 任务时刻 | 本机时间与工作管理的进行中／受阻待办；当前业务模型没有排期，明确显示未提供 |
| 目标概览 | 工作管理的目标与有依据的报告进度；没有周期字段，不假装按半年过滤 |
| 年度进度 | 本机日历的年／月／周／日时间比例，不表示工作完成度 |
| 热点图 | 当前资料快照的最近修改日期分布，不表示完整工作历史或旧 M5 分数 |
| 工作脉动 | 工作记录事件流（`umeda_work_records`）的近 12 周状态事件计数与最久未更新的进行中工作；是真实进展记录，不是 modifiedAt 快照 |
| 今日、行动 | 工作管理的待办、项目、目标，列表有界分页；页面不持有第二套业务状态 |
| 输入、知识 | 当前资料、资料笔记、笔记卡与白板；排除旧 Goal／Project／Task 文档 |
| 审阅与复盘 | 索引中的 AI 待认可提示、冲突和工作管理入口；正文认可仍由原阅读器判定 |
| 系统 | 两个宿主服务各自的保存／同步状态，不将本机保存称为全部设备已收到 |

点击对象进入现有详情或阅读器；原工作管理与资料库入口保持可用。布局仅是本机偏好，
通过现有 LibraryService 保存，并使用新 key，不覆盖旧看板或白板布局。
桌面直接导入 React，手机使用同包生成的 WebView 内容。新增手机内部只读工作查询桥，
只接受有界列表与同步状态，不开放任意业务命令、SQL、文件或远程 IPC；不改变 wire protocol、
数据库 schema、原生依赖、Agent 工具或 system prompt。

## Direction contract

THESIS: An everyday workbench connects work and knowledge through the original ten-card
KOS dashboard, while each existing Umeda service remains the sole data authority.

OWN-WORLD: Preserve the KOS Bento geometry, quiet dense rows, dotted clock and segmented
time bars. Read all colors and ordinary fonts from Umeda's current semantic theme.
The source dashboard's rounded card outline is a pinned content treatment, not a
change to general Umeda controls. No new shadows, theme settings or decorative assets.

STORY: Scan active work, open its existing detail, review real knowledge, and return
to the same workbench. Unknown or partial data stays distinguishable from facts.

FIRST VIEWPORT: A compact workbench header leads into the original 12-column grid;
the large task clock is first, followed by goals, time progress, the update map and
six business cards. Layout editing is explicit. Mobile is one continuous column.

FORM: seed: none (pinned). The owner asked to “把这个看板原生移植到umeda” and confirmed
“接入现在的umeda数据体系”. The signature interaction is integer-grid drag/resize with
collision displacement, undo/redo and persisted layout. Direct manipulation has no
easing; respect reduced motion and support keyboard layout operations.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

The existing DESIGN.md remains authoritative; this extension does not replace it.
Verification and any unverified native-platform behavior are reported separately.

## 原版视觉精修（2026-12-05）

主人反馈移植版不如原 KOS 精致。本轮以 kos-framework 的实际样式、时钟／进度组件与
原版截图为依据，补回淡点阵纸面、时钟秒数、48 个半小时刻度、50 段时间进度条和
编辑态内轮廓；细化状态标签、资料行、知识数字及卡内留白。正文限制说明完整保留，
不以虚构排期、目标周期或完成度填充页面。默认十卡坐标和布局偏好 key 不变。

所有颜色沿已有语义变量，未新增阴影、全局主题或位图；数字使用既有内嵌 KOS Dots，
普通标题和正文仍跟随 Umeda 字体。真实开发实例保留运行，Light 实机观察了时钟、
进度、更新图、待办、知识与资料行；没有改动业务记录或保存真实布局。
Dark 与 390px 窄屏通过共享界面回归观察，不冒称为真实手机或 Desktop Dark 验收。

共享包构建、类型检查与 38 项回归通过（文件运行 3.33 秒）；桌面定向默认／空／错误
在 1280×800、800×600 两种主题共 12 项通过；既有共享界面 smoke 覆盖拖动、缩放、
键盘、撤销、保存重开、失败重试、分页及 390px 排序。初次把 Desktop 默认夹具压到
390px 时，两种主题均失败于原有「方向键移动卡片」断言：该宽度使用手机排序按钮，
桌面拖动柄已隐藏。本轮没有删除或弱化断言，改用既有窄屏排序回归核对；其余 16 项
通过。完整广域扫描与其它未验证项仍沿下节记录，不称作全仓通过。

## 验证记录（2026-12-05）

| 检查 | 结果与范围 |
| --- | --- |
| 共享包 | 构建、类型检查与 38 项回归通过；启动内容约 726 KiB，阅读器仍延迟加载 |
| Desktop 工作详情 | 10 项测试通过，包括从工作台直达原有详情；最后一次用例执行 1.74 秒 |
| Desktop 真实持久化与服务 | 既有 Library 宿主、工作管理服务、SQLite 持久化与工作 UI 集成 4 个文件、22 项测试通过；总运行 5.66 秒，使用隔离测试数据库，不接触个人数据 |
| Desktop 真实资料验收 | 主库与 checkout 均为 schema 151，生产兼容判据的只读核对通过（SQL 与 companion 指纹一致）；以共享资料、passive、Global 启动，未使用 mock；真实十卡、目标详情、原白板与审阅列表入口走通；Light 实机观察，Dark 本轮未实机验证 |
| 运行时策略清理 | 已获 owner 明确确认，仅移除 `peekNeedsDownload` 的不可达旧代码，保留原接口与返回 false 的行为；既有策略回归 3 项通过，文件运行 1.76 秒；不改变运行期下载政策，可撤回本次补丁 |
| Desktop 全量类型 | 清理后全量类型检查通过（退出码 0），未使用类型抑制、检查排除或编译配置放宽 |
| Mobile 桥接与术语 | 13 项测试通过；严格只读查询、来源与生命周期隔离沿现有宿主规则 |
| Mobile 类型与国际化 | Mobile 全量类型检查、全语言 key 一致性、术语与测试卫生检查通过；国际化检查的存量警告未作全仓清理 |
| Desktop 定向界面 | 真实 WorkbenchPage、LibraryClient 与 WorkRoute，默认／空／错误 × Light／Dark 共 6 项通过；不接触生产资料 |
| 共享界面交互 | 拖动、边缘缩放、键盘、撤销、保存重开、失败重试、恢复默认、有界分页与窄屏排序通过 |
| 可访问性 | 更新图同时暴露本地化日期／数量与明确的空状态；真实界面回归验证有／无修改两个分支 |
| 视觉复核 | 检查 1280 与 390 宽的双主题；独立复核先指出更新图读屏缺口，修复后该项判定 ship；不是原生手机验收 |
| 颜色门禁 | 当前工作树审查无阻断项；生成的既有阅读器颜色与现有侧栏引用只有报告项，未修改颜色豁免 |
| 设计台账 | 当前生产清单登记 63 个 surface；`/login`、`/add-account` 按实际代码登记为兼容 redirect，原人工决策完整移入历史归档，未删除保留源码、未弱化检查；规范命令、8 项定向回归和完整 52 项回归通过，完整文件运行 109.34 秒 |
| 收尾门禁 | 文档合同 10 项、测试卫生与 diff 空白检查通过；未提交或推送 |
| Desktop 广域 UI 扫描 | `pnpm ui:check --changed --theme all` 未完成，本次任务在长时间扫描后主动停止；已运行 779 个变体中 765 通过，13 在未修改的群聊／IM／邮件夹具报错，1 因停止中断，不将此结果称为全量通过 |

Desktop 原有 `main/agent-binaries/index.ts` 三处类型错误来自已禁用下载路径后的死代码。
owner 已明确允许清理；保留接口及返回 false 的行为，移除死代码，没有使用类型抑制或
恢复下载。本次清理后的全量类型检查通过。

广域扫描报告保存在本机 `artifacts/ui-check/changed-1BgO6O/summary.json`：群聊与 IM
夹具缺少 AuthProvider，邮件夹具记录 sandbox 脚本阻断。未对上述无关页面做修复；
扫描专用 Electron 与临时目录由检查器正常清理，工作台预览继续运行。

owner 已明确要求使用真实资料验收。安全重启替换了当前 checkout 的旧开发实例，
使用既有共享资料目录并保持 passive，未绕过包装脚本、schema 兼容准入或凭证规则。
冷构建超过启动器 120 秒等待，首次返回 `STARTUP_TIMEOUT`；保留构建进程继续完成，
随后 `desktop:whoami` 核对当前 checkout、HEAD、窗口、身份与数据库共同就绪，返回 ready。
真实数据截图与正文没有写进仓库；未执行创建、修改、删除业务记录或模型调用。
验收后再次只读核对主库，schema 仍为 151，SQL 与 companion 指纹兼容无异常。
本次真实资料开发实例保持运行，没有切换回 mock 或清理用户资料。

本次真实资料验收发现：

- PDF 首次打开出现 `net::ERR_CONNECTION_CLOSED`；经原阅读器「重新读取」后已显示真实正文与 1 / 25 页，不把首次加载记成无故障通过。
- 「最近资料」混入 EPUB 解包的 HTML / 索引资源；既有 `cardsFromFiles` 把非 Markdown / TXT 文件归为 material，看板沿用该分类。资料库本身也显示这些条目，待按资料与衍生资源身份梳理，不用扩展名猜测后删除或改写真实资料。

未验证：真实数据写入与布局保存、Desktop Dark 本轮实机效果、实际 iOS／Android
手机和平板、跨设备同步交付。真实 SQLite 测试已通过，但使用合成数据；本次真实
资料验收只覆盖已列出的只读入口，浏览器窄屏与服务回归不代替剩余验收。
保留既有 DESIGN.md、主题与标准组件规则；没有新增需要来源记录的发布位图。

## 工作脉动卡（2026-12-11）

主人确认：趋势类图表缺少底层支持时可以改动底层设计。看板由此从十卡扩为十一卡，
新增「工作脉动 / Work pulse」——近 12 周（周一起始分桶）的新建／完成／更新状态
事件堆叠柱，加最久未更新的进行中／受阻清单（服务侧前 20、卡内显示前 5），点击
行进原有工作详情。原十卡全部保持原样。

底层改动收在共享层：`@cindy/maker-shared` 的 `runWorkStore` 新增只读
`activity` 操作，消费 `umeda_work_records` 事件流（叠加 confirmed 记录），按
`created_at` 窗口查询，条数（≤1000）与字节（48KB）双有界并显式 `truncated`；
停滞清单读当前 doing／blocked 项按 `updated_at` 升序前 20。桌面 IPC 与手机桥各自
暴露 `workActivity`（手机仍只在 dashboard 屏放行）；一次改动两端生效，不改
wire protocol、数据库 schema、原生依赖、Agent 工具或 system prompt。

口径如实写进卡片：计数是状态事件次数，同一对象反复完成会重复计数；窗口外记录
丢弃不折叠；截断必须明示；停滞按 `updated_at`，不等于活动历史。布局走
`migratePulseCardLayout` 迁移：旧十卡偏好保留用户位置，新卡追加到末尾并碰撞
下推；历史布局常量按惯例冻结。新术语「工作脉动 / Work pulse」已按 proposed 登记
`umeda-dashboard-work-pulse`。

### 验证记录（2026-12-11）

| 检查 | 结果与范围 |
| --- | --- |
| 共享包 | 构建（启动 791 KiB）、类型检查与 64 项回归通过（文件运行 2.90 秒），含解析剥离、周一起始分桶与布局迁移 3 个新用例 |
| Desktop 事件流 | workManagement 12 项测试通过（新增聚合口径＋停滞、窗口／上限／非法输入 2 用例），文件运行 2.06 秒，隔离测试数据库 |
| Mobile 桥 | vaultWorkbench 12 项测试通过（新增 workActivity 桥用例：有界、剥离 changes、非法窗口与非 dashboard 屏拒绝），文件运行 2.14 秒；Mobile 全量类型检查（tsc 6.0.3）通过 |
| maker-shared | 全量类型检查通过（退出码 0） |
| 门禁 | 术语检查通过（新术语 proposed 登记、文档同步）；测试卫生 PASS（349 文件在基线内） |
| Desktop 全量类型 | 退出码 2：`providersSectionDeepLink.test.tsx` 2 处错误，文件与本卡改动无关，两处标识符均来自 f48e036899「Initial Umeda import」既有提交，本轮未新增类型错误 |
| 仓库级相关单测 | `test:unit:related` 退出码 1：3 处失败（路由台账多 `/bookshelf`、personal-build 夹具缺 packaging.json、worktree 锁夹具缺 node-memory-options.mjs），均来自既有提交与本工作区未提交脚本，本卡改动文件不在其引用链上 |
| 界面目检 | `scripts/preview.ts` 新增 `workActivity` 合成夹具（与生产解析同一校验函数）；合成数据下 Light／Dark × 窄屏／1440 宽屏目检通过：三色调堆叠柱、紧凑计数行、停滞清单与口径注记均走语义 token，双模式无硬编码色 |
| 未验证 | 真实手机／平板实机、真实数据下的脉动卡观感与加载耗时；合成数据与预览目检不代替真实资料验收 |

## 云端占用卡（2026-12-13）

主人确认：云端占用同步做一张卡放进数据看板，图表由 lieflat-charts 流程挑选。看板由十一卡
扩为十二卡，新增「云端占用 / Cloud storage」，追加在网格末尾。卡片不进旧拖拽布局：
`DashboardGridCardId` 只在本层加宽 id 联合，旧布局偏好原样保留，不需要迁移，原十一卡
全部保持原样。

图形锁定 F4 刻度环：100 格刻度，1 格 = 1%，12 点为 0、顺时针读，中心写总量，先回答
「云端存了多少」再回答「由什么组成」。两处刻意偏离该模板：颜色不取 Mono 配色，改为读
Umeda 语义 token（`--w-text`／`--w-text-2`／`--w-line-strong`／`--w-surface`），不新增
token、阴影或主题；卡片标题仍由网格持有。刻度不带引线标签——真实截图里会被 SVG
viewBox 裁切；精确字节与占比放在旁侧图例，低于 1% 的分段在图例里仍然可读。

口径只给两个数，不给剩余空间（中转没有字节配额）：

| 展示 | 事实源 |
| --- | --- |
| 云端实际占用 | 对象存储里真实存在的对象（含被覆盖的历史版本与已删文档的内容），以 R2 `list` 为准 |
| 有效内容 | 当前清单仍引用的对象，按内容摘要去重 |
| 文件数 | 当前文件数 / 每库 10000 个路径上限 |
| 历史版本与已删内容 | 两者之差，附已删文档数；为 0 时整行不渲染 |

删除文档不会减少云端占用，历史版本保留，这句话写进卡片注记。扫描未完成（`complete:false`）
时不画环，改在图例写明「实际占用不低于已显示的数值」，并且不显示占比——占比此时没有意义。
进入看板读一次，之后只在用户点刷新时再读，不轮询。卡片不提供任何清理入口：历史版本
是否可删是另一条尚未裁决的破坏性决定。

2026-12-13 裁决推翻：卡片提供**手动**「释放空间」入口（见下节），不做定时或自动回收。

数据走既有 `kos:library` 窄通道新增的 `cloudUsage` 命令，桌面 IPC 与手机桥共用同一
service 实现，不新增 IPC，不改 wire protocol、数据库 schema、原生依赖、Agent 工具或
system prompt。「设置 → 关于 → 存储空间」的云端分区与本卡同一口径、同一解析函数
`parseVaultUsage`。降级分三档：中转没有 `vault-usage-v1`（404）显示「当前中转不支持
云端占用统计。」；请求失败显示错误态加刷新按钮；没有本机资料库宿主时设置分区整节不渲染。
卡片名用「云端占用」而不用「用量」——「用量」留给账号的 token 用量；新术语
`umeda-cloud-storage` 已按 proposed 登记。

### 验证记录（2026-12-13）

| 检查 | 结果与范围 |
| --- | --- |
| 自建中转 | `typecheck:cloudflare` 通过；`worker.test.ts` 19 项通过；真实 workerd／R2 的 `vault-smoke.ts` 通过；`run interop` 通过 |
| kos-workbench | 类型检查通过；71 项回归通过（文件运行 5.30 秒）；构建通过并重建 `generated/mobile.ts` |
| Desktop | `vault.test.ts` 7 项通过；全量类型检查退出码 2，仅 `providersSectionDeepLink.test.tsx` 两处既有错误，来自 f48e036899，与本卡改动无关 |
| i18n | `check:i18n` 通过（15670 个键一致）；`check:i18n-glossary` 通过，仅 18 条既有 proposed 警告；手机 `shadowCatalogGlossary` 4 项通过 |
| 界面目检 | `ui:check` 覆盖设置分区 20 项、看板卡 24 项（Light／Dark × zh-CN／en × 默认／不支持／部分／失败／不可用）；目检中发现并修掉三处：环外引线标签被 viewBox 裁切、部分扫描态占比超过 100%、设置页右侧总量数字没有自己的标签 |
| 部署 | 主人授权后 `wrangler deploy` 上线 Worker `umeda`（版本 `97719946-9700-4dd4-b40a-62fcd42215c8`），自定义域名 `umeda.asong.one` 指向该服务；`/health` 与 `/relay/info` 回报 `0.3.1-umeda.9` 且 features 含 `vault-usage-v1`。绑定与线上一致（R2 `umeda-vault`、两个 DO、`UMEDA_AUTH_MODE=none`），无新增 DO 迁移；本次随部署上线的只有用量能力这一处改动 |
| 真实数据 | `GET /api/vaults/kos/usage` 返回 `complete:true`：revision 359、288 个文件、284 个有效对象 35,321,443 字节、338 个对象 35,398,780 字节、16 个已删文档；首次扫描约 3.6 秒，之后按库缓存 5 分钟 |
| 开发版实机 | 看板「云端占用」卡显示真实数字：云端实际占用 33.8 MB、有效内容 33.7 MB（99.8%）、历史版本与已删内容 75.5 KB（0.22%，16 个已删文档）、文件数 288 / 10,000；设置 → 存储空间「云端」分区同口径显示 33.8 MB 与新加的「云端实际占用」标签（单位统一后重测，见下节） |
| 未验证 | 手机／平板实机；设置页与看板的实机截图在本机截图通道上不可用（返回陈旧画面），实机结论来自无障碍树里的真实文本与 `ui:check` 目检 |

### 单位统一（2026-12-13）

主人裁决：字节数统一成 MB 这种写法。原先两处口径不一致——设置页沿用全应用统一的
`formatBytes`（1024 进制标 MB／KB），看板卡用 KiB／MiB，同一数字显示成 33.8 MB 与
33.76 MiB。现在两处共用一个函数：`packages/kos-workbench/src/ui/formatBytes.ts`，通过
`@cindy/kos-workbench/ui/formatBytes` 导出，口径与 Desktop 渲染层全应用在用的
`formatBytes`（`apps/desktop/src/renderer/features/cc-agent/workdir-browse/lib/fileMeta.ts`）
逐字一致：1024 进制，标 B／KB／MB／GB，KB／MB 保留 1 位小数，GB 保留 2 位。
看板卡里原来那个按语言本地化、标 KiB／MiB 的 `formatCloudBytes` 已删除。

三处随之改变：看板「云端占用」卡、设置 → 存储空间的云端分区、资料库「存储空间」弹窗
（本机缓存四项，原来固定按 MiB 显示，0 字节会写成 0 MiB）。小数点不随语言本地化，沿用
全应用现状：中文与英文界面都读作 33.8 MB。

开发版注意：这次给共享包新增了 `exports` 条目，运行中的 Vite 进程会缓存旧 `package.json`，
不重启时设置页模块会报 `Missing "./ui/formatBytes" specifier`。重启开发版后恢复；
同一实例的 HMR 在此之前也已失效，重启一并恢复。

验证：kos-workbench 类型检查、71 项回归与构建通过（重建 `generated/mobile.ts`）；
`ui:check` 看板卡 24 项、设置分区 20 项通过，卡片中心读作 67.7 MB（合成夹具）；
重启后的开发版实机两处都显示 33.8 MB／33.7 MB／75.5 KB。Desktop 全量类型检查仍只有
`providersSectionDeepLink.test.tsx` 两处既有错误。

### 手动释放云端空间（2026-12-13）

主人裁决：云端占用要能真的降下来，入口是手动的，不做定时删除。卡片操作区新增「释放空间」，
打开 `DashboardCloudPurge` 弹窗：勾选范围（已删文档的内容／历史版本的内容，当前版本永远
保留）、选择保留窗口（默认最近 30 天，可选「全部」），弹窗按当前选择**先预览**精确结果
（「将释放 X MB · N 个对象」），确认后才执行。预览为空时确认按钮不可用；刚上传的对象、
没有上传时间的对象、涉及的历史版本数都单独写明。执行成功后弹窗报「已释放 X」并让卡片
重新读一次占用。

服务端 `POST /api/vaults/:id/purge`（`vault-purge-v1`）只删除没有任何保留记录引用的对象，
记录、删除标记与历史元数据全部保留，被释放的版本在历史列表里标「内容已清理」并禁用
预览与恢复。引用扫描读不完时返回 409 且不删除任何内容；上传时间在 15 分钟宽限期内或缺失
的对象一律保留。回包只有计数，不含路径、正文、摘要或对象键。完整口径见
[协议兼容](dev-rules/protocol-compatibility.md#umeda-vault-手动释放云端内容2026-12-13加性写能力)。

验证：`typecheck:cloudflare` 通过；Worker 单测新增两项（释放范围＋宽限期＋标记、保留窗口
按版本与按删除时间）后 21 项通过；真实 workerd／R2 `vault-smoke.ts` 通过（并断言真实 R2
对每个对象都报告上传时间）；kos-workbench 新增一项经 `dispatchLibrary` 的释放回归后 72 项
通过、类型检查通过；Desktop `vault.test.ts` 7 项通过，全量类型检查只剩两处既有错误。

部署与实机验证（2026-12-13）：主人授权后 `wrangler deploy` 上线 Worker `umeda`（版本
`8c47481c-159b-4c6a-b8a4-16d32e40d409`）；`/health` 与 `/api/device-link/relay/info` 回报
`0.3.1-umeda.10`，features 含 `vault-purge-v1`。绑定与线上一致，无新增 DO 迁移。

线上预览（只读，两种保留窗口都对得上用量卡口径）：保留最近 30 天返回 `objects:0`——可释放
内容全部是近 30 天内写入或删除的；「全部清理」返回 `objects:54, bytes:77337, records:54,
undated:0, complete:true`，与 `usage` 的 338−284 个对象、35,398,780−35,321,443 字节逐字节
相等。

开发版实机：主进程不热重载，新命令 `purgeCloud` 要重启开发版才生效（重启前旧中转上显示
的是「清理未能完成」，因为主进程把未知命令拒了、回包不带 status）。重启后旧中转上弹窗显示
「当前中转不支持清理云端内容。」并禁用确认按钮；新中转上「最近 30 天」显示「当前选择下
没有可清理的内容。」，「全部清理」显示「将释放 75.5 KB · 54 个对象」与「54 个历史版本将
无法再恢复。」。目检中修掉一处：勾选行被全局 `label` 规则（`flex-direction: column`）压成
上下堆叠，已在 `.cloud-purge-dialog label` 显式改回横向并取正文色。

真实释放没有执行——历史版本一旦释放无法恢复，留给主人在弹窗里确认。

未验证：Dark 模式实机目检（本机不重启应用无法切换宿主主题；弹窗颜色全部走语义 token）；
手机／平板实机。
