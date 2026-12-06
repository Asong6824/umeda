# Umeda 原生工作台

2026-12-05 主人确认：移植 kos-framework 的十卡看板体验，接入现在的 Umeda 数据体系。
这是独立工作台，不恢复 Source → Extract → Summary 流水线，不改写旧 Vault。
产品正本仍为[Umeda 产品方向](product-rules/umeda-product-direction.md)。

## 数据映射与边界

| 原卡片 | 当前事实源 |
| --- | --- |
| 任务时刻 | 本机时间与工作管理的进行中／受阻待办；当前业务模型没有排期，明确显示未提供 |
| 目标概览 | 工作管理的目标与有依据的报告进度；没有周期字段，不假装按半年过滤 |
| 年度进度 | 本机日历的年／月／周／日时间比例，不表示工作完成度 |
| 热点图 | 当前资料快照的最近修改日期分布，不表示完整工作历史或旧 M5 分数 |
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
