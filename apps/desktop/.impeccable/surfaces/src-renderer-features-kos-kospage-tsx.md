---
version: 1
slug: "src-renderer-features-kos-kospage-tsx"
primary_target: "src/renderer/features/kos/KosPage.tsx"
related_targets: ["../../packages/kos-workbench/src/ui/DashboardApp.tsx", "../../apps/mobile/src/vault/WorkbenchScreen.tsx"]
---

# Umeda 原生工作台

2026-12-05 主人确认：移植 kos-framework 的十卡看板体验，接入现在的 Umeda 数据体系。
这是独立工作台，不恢复 Source → Extract → Summary 流水线，不改写旧 Vault。
产品正本仍为[Umeda 产品方向](../../../../docs/product-rules/umeda-product-direction.md)。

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
