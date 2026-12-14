# 工作管理时间轴：状态色与图元

适用入口：Desktop `/work` →「时间轴」（`WorkTimeline`）。依据：2026-12-13 所有者裁决
「用各种低饱和度彩色来设计」，以及 `DESIGN.md` §1（彩色只表达已登记的语义）、§2
（新增语义色先在此登记）、§5（数据标记登记）。语义色与图元成员的登记在 `DESIGN.md`
§2 / §5 / §10，本文件是这一组决定的专题正本。

## 裁决状态

- **已裁决（2026-12-13，所有者）**：时间轴不再只用黑白灰，状态用多种低饱和度彩色表达。
- **提案，尚未目检**：具体色值、形态与登记范围按该方向给出，没有经过所有者实机
  Light / Dark 目检。未经目检不得当作已批准值实施；实施与证据要求见文末。
- **被取代**：此前「配色保持灰阶、状态只靠形状与填充」的做法，见
  [Umeda 路线图](../umeda-optimization-roadmap.md)的「视觉」条。
- **v2 提案（2026-12-14）**：取值改用[共享色板](./umeda-shared-palette.md)的既有档位，
  不再新造色值；v1 数值保留在下方「状态色（v1 提案值，已被 v2 取代）」一节备查。
- **已裁决（2026-12-14，所有者）**：看真实数据后确认时间轴改为**项目色系自动稳定分配**（不同项目用共享色板 §3.4 的不同色相，项目内待办沿用同色系，未关联待办保持中性石灰），状态改由形态与填充区分（含同日完成项的菱形标记）；布局采用**方案 B**（左侧可收起常驻迷你月历 + 项目色系图例即筛选 + 状态/参与者筛选，顶部缩放刻度解耦为 `日 / 周 / 月`，工作日＝周一至周五、周末＝周六/周日，悬停条/圆点显示只读预览）。
- **已落地（2026-12-14，待实机目检）**：六个项目色系角色 `--work-project-1`..`-5` 与 `--work-project-neutral` 已写入 `packages/design-tokens`（reference / semantic / desktop bindings，Light / Dark 成对）并接入 `WorkTimeline`、`WorkTimelineSidebar`、`WorkTimelineHoverCard`；原有五个 `--work-status-*` 角色保留在注册表内不破坏已有 ID。色值与形态仍须所有者实机 Light / Dark 目检。

## 项目色系（2026-12-14 现行裁决：共享色板 §3.4 自动稳定分配）

色相不再按状态分配，而是按项目不可变创建顺序（`created_at, id`）确定性映射到共享色板的 5 个色觉障碍校验槽位（前 5 个项目零撞色，筛选与缩放不串色；独立目标按 FNV-1a 确定性哈希回退），项目内待办通过 `color-mix(in srgb, var(--work-project-N) 78%, var(--surface))` 保持同色系并略浅一档；未关联项目的待办与已取消细线使用中性石灰色 `--work-project-neutral`。

| 槽位 | Token | Light | Dark | 来源档位 | 说明 |
| --- | --- | --- | --- | --- | --- |
| 1 | `--work-project-1` | `#4A6586` | `#9AB2D0` | blue-700 / blue-400 | 项目色系 1 |
| 2 | `--work-project-2` | `#693D2D` | `#E2C5BA` | orange-800 / orange-300 | 项目色系 2 |
| 3 | `--work-project-3` | `#5C6947` | `#A9B597` | lime-700 / lime-400 | 项目色系 3 |
| 4 | `--work-project-4` | `#33514D` | `#BFD1CE` | teal-800 / teal-300 | 项目色系 4 |
| 5 | `--work-project-5` | `#7F536C` | `#CAA2B8` | pink-700 / pink-400 | 项目色系 5 |
| 中性 | `--work-project-neutral` | `#423C31` | `#ABA495` | stone-700 / stone-400 | 未关联项目待办与已取消细线 |

状态继续保持非颜色通道：未开始＝同色系 1px 实线描边 + 轻底色，进行中＝同色系实心填充，已完成＝项目主色实心填充（同日创建并完成项绘制 10px 实心菱形防止被圆点遮盖），受阻＝同色系 1px 虚线描边 + 轻底色，已取消＝1px 中性细线。

## 状态色 v2（2026-12-14 历史方案，已被上方项目色系裁决取代；token 保留注册）

共享色板提案见 [umeda-shared-palette.md](./umeda-shared-palette.md)。v2 的取值全部来自
个人网站色板的既有档位，角色与作用范围不变。

| 状态 | Token | Light | Dark | 来源档位 | 色度 Light / Dark | 最严表面对比 Light / Dark |
| --- | --- | --- | --- | --- | --- | --- |
| 未开始 | `--work-status-todo` | `#423C31` | `#ABA495` | stone-700 / stone-400 | 0.020 / 0.023 | 7.94 / 4.27 |
| 进行中 | `--work-status-doing` | `#4A6586` | `#9AB2D0` | blue-700 / blue-400 | 0.062 / 0.051 | 4.36 / 4.87 |
| 已完成 | `--work-status-done` | `#3D503D` | `#C4D0C4` | green-800 / green-300 | 0.039 / 0.021 | 6.32 / 6.64 |
| 受阻 | `--work-status-blocked` | `#7E5B34` | `#C9A988` | amber-700 / amber-400 | 0.071 / 0.059 | 4.44 / 4.80 |
| 已取消 | `--work-status-cancelled` | `#895059` | `#D4A0A6` | rose-700 / rose-400 | 0.077 / 0.062 | 4.55 / 4.73 |

相对 v1 的变化：未开始由灰紫改为中性 stone-700（品牌紫不做数据色，「未开始」即无色）；
已完成改取 green-800，使「已完成」在两种模式下都比「进行中」对比更强（6.32 > 4.36；
6.64 > 4.87）；其余三色换成同色相的站点档位。色度全部 ≤ 0.08，最低对比 4.27（v1 为
3.57）。最弱一对仍是受阻／已取消（tritan 0.027 / 0.022），虚线与细线的形态区分必须保留。
对比度算法、色觉障碍模拟与「间隔」定义见[共享色板](./umeda-shared-palette.md) §7。

## 原则

1. **彩色只编码状态。** 一个色相对应一个状态；行文字、坐标轴、网格线、今天线、行底色、
   选中与悬停保持中性。这是 `DESIGN.md` §1「灰度构成安静的底色，彩色只表达已登记的语义」
   在时间轴上的落法：底色仍然安静，彩色只落在状态条与图例色块上。
2. **低饱和度是规则，不是一次取色。** 所有状态色的 OKLCH 色度 ≤ 0.08（本组 0.03–0.08）。
   对照应用既有语义色的色度：完成绿 `#2AAE5B` 0.164、警告 `#F3A115` 0.161、焦点蓝
   `#417CDD` 0.160、思考橙 `#EA6B17` 0.178、进程蓝 `#2563EB` 0.215。以后新增或改值
   都要满足这条上限。
3. **颜色不是唯一通道。** 每种状态在形状或填充上同时可区分，行内状态文字与图例文字照常
   显示；单色显示或色觉障碍下仍能读出状态。
4. **Light / Dark 成对、同色相、明度反转。** 浅色模式比表面深，深色模式比表面亮；「已完成」
   在两种模式下都比「进行中」对比更强。
5. **不借用既有高饱和语义色。** 不复用 `--card-status-done`、`--warning-fg`、
   `--focus-ring`、`--error-fg`；本组是独立角色，只与它们语义同向。

## 状态色（v1 提案值，已被 v2 取代）

| 状态 | Token | Light | Dark | OKLCH Light / Dark | 色度 | 形态 |
| --- | --- | --- | --- | --- | --- | --- |
| 未开始 | `--work-status-todo` | `#746e81` | `#a7a1b5` | 0.55 0.03 300 / 0.72 0.03 300 | 0.03 | 1px 实线描边，无填充 |
| 进行中 | `--work-status-doing` | `#4e7698` | `#7aa3c8` | 0.55 0.07 245 / 0.70 0.07 245 | 0.07 | 实心填充 |
| 已完成 | `--work-status-done` | `#3f6948` | `#92be9a` | 0.48 0.07 150 / 0.76 0.07 150 | 0.07 | 实心填充，比进行中更实 |
| 受阻 | `--work-status-blocked` | `#8d6b39` | `#c29e6b` | 0.55 0.08 75 / 0.72 0.08 75 | 0.08 | 1px 虚线描边，无填充 |
| 已取消 | `--work-status-cancelled` | `#8d6665` | `#c29998` | 0.55 0.05 20 / 0.72 0.05 20 | 0.05 | 1px 细线 |

色相分工：进行中＝蓝系、已完成＝绿系、受阻＝琥珀系，与应用既有「信息蓝 / 完成绿 /
警告橙」同向；未开始取最安静的灰紫（色度 0.03），已取消取灰玫瑰（色度 0.05），都不是
错误红。色相间隔最小的两对各 55°：未开始（300°）与进行中（245°）靠描边与实心填充区分，
受阻（75°）与已取消（20°）靠虚线与细线区分。

对比度（2026-12-13 实算；条是承载信息的图形，按 WCAG 非文字下限 3:1）：

| Token | Light 最低 | 最严表面 | Dark 最低 | 最严表面 |
| --- | --- | --- | --- | --- |
| `--work-status-todo` | 3.63 | CINDY Light 选中底 `#dededa` | 4.23 | Monokai `--surface-chip` `#403e41` |
| `--work-status-doing` | 3.57 | CINDY Light 选中底 `#dededa` | 4.00 | Monokai `--surface-chip` `#403e41` |
| `--work-status-done` | 4.69 | CINDY Light 选中底 `#dededa` | 5.07 | Monokai `--surface-chip` `#403e41` |
| `--work-status-blocked` | 3.64 | CINDY Light 选中底 `#dededa` | 4.23 | Monokai `--surface-chip` `#403e41` |
| `--work-status-cancelled` | 3.69 | CINDY Light 选中底 `#dededa` | 4.18 | Monokai `--surface-chip` `#403e41` |

计算方式：OKLCH → sRGB（CSS Color 4 矩阵）→ WCAG 2 相对亮度。表面清单是 2026-12-13 从
`packages/design-tokens` 读到的默认主题与各内置主题的 `--surface` / `--surface-elevated` /
`--surface-chip` / `--surface-hover`，加上 Umeda `paper` 方案的 `#F6F4EE` / `#FFFDF8` /
`#171613`。CINDY 皮肤族的悬停与选中底是叠在表面上的半透明墨水，没有可直接读取的终值，
`#dededa` 是按 8% 墨水叠在 `#f2f2ed` 上估算的，不是读到的值；实机数值以 Level 2 证据为准。

## 形状与图元

`DESIGN.md` §5 Step 1 登记的成员：

| 成员 ID | 覆盖的可见层 | 几何 |
| --- | --- | --- |
| `work-timeline-bar` | 状态条与图例色块：8px 高、最小宽 2px；描边、虚线、细线按状态 | 四角 0px |
| `work-timeline-dot` | 进展记录圆点：6px 正圆；本人记录为空心，Agent 记录为实心 | 不适用：正圆是标记自身几何，不是控制框圆角（与 §2「Umeda KOS Library Updates」的圆形标记同一口径） |

- **圆点保持中性墨色**，颜色维度仍然只有状态一个。本人记录＝`--surface` 填充 + 1px
  `--text-primary` 描边；Agent 记录＝`--text-primary` 填充 + 1px `--surface` 描边。
  实心点的表面色描边是本次新增：没有它时，实心点压在状态条上的对比最低只有 2.40（Light）/
  1.41（Dark）；有描边后，描边与条的对比最低 4.52（Light）/ 6.21（Dark），点与描边 ≥ 11。
- **今天线、网格线、坐标轴**保持中性（`--text-tertiary` / `--border-default` /
  文字档位）。它们是参照，不是状态。
- **固定标题列的遮罩层**与行底色同色、齐平，不取圆角；焦点环是独立指示层，按 §5 单独处理。
  实施后关闭颜色审计对标题列 `rounded-lg` 的待分类报告。
- 圆点的正圆属于标记自身几何：实现用 `rounded-full`（§5 清单内的 pill 档）。颜色审计按
  `report/visible-layer-radius` 报告三处（行内圆点与两条图例圆点）待人工确认，不阻断；
  `work-timeline-dot` 已在 `DESIGN.md` §5 登记「正圆是标记自身几何，不是控制框圆角」。
  `design: intrinsic-geometry — <理由>` 注释只对清单外的半径生效，对 pill 不适用。

## 作用范围与禁止外溢

- 只用于 `/work` 时间轴的状态条与图例色块。
- 不用于行文字、行底色、选中与悬停、坐标轴、网格线、今天线、搜索高亮，也不用于其他页面的
  状态点、徽标或进度条。
- 任务标签十二色仍只表示用户分类，不表示状态；两组颜色不互相替代、不混用。
- 外部主题导入不覆盖本组（不在导入白名单）。内置主题与 Umeda `paper` 方案将来需要时可以
  覆盖；缺省时用注册表默认值，不得因为主题没有提供而退化成无色。
- Mobile：时间轴只有 Desktop，不登记 Mobile 角色。

## 实施状态（2026-12-14）

已完成：

1. `packages/design-tokens/src/reference/color.json` 增加
   `reference.defaults.work-status-*.light/dark`，`semantic/color.json` 增加同名角色，
   `desktop-bindings.json` 登记绑定，Light / Dark 成对；Desktop 冻结 fixture 与分类登记同步。
2. 已运行 `pnpm --filter @cindy/design-tokens generate` 与 `check:generated`；本包测试、
   Desktop 冻结测试与 `WorkPage` 页面测试通过（`cindyThemes` 有一条与本次无关的既有失败）。
3. `WorkTimeline` 消费 `var(--work-status-*)`，灰阶 `BAR_CLASS` 已删除；实心点加表面色描边；
   标题列遮罩层去掉圆角。

审计现状（`node scripts/hardcoded-color-audit.mjs --worktree`，含未提交与未跟踪文件）：
阻断项 `unexpected = 0`。报告项里属于本组的有三处 `report/visible-layer-radius`
（圆点 `rounded-full`，见上）与两个设计文档自身的色值（文档属 report 范围，写色值是文档
的用途）；门禁只覆盖新增／改动行，存量行不在其扫描范围内。

未完成：

4. 守卫：Light / Dark 成对、色度 ≤ 0.08、对登记表面的对比 ≥ 3:1。先作为包内或冻结测试；
   升级为阻断门禁按治理 §8 走报告 → 回放 → 管理员审核。
5. 证据：治理 §6 Level 1（静态守卫）与 Level 2（真实 Desktop 构建的 Light / Dark 截图）。
   `pnpm ui:check` 的浏览器截图只能作开发预览，不充当视觉证据。
6. 批准：色值与形态须所有者实机目检确认；AI 不得用自己产出的截图自我批准。

## 待裁决与开放项

- 色值与形态待所有者实机目检，重点是 `paper` 暖纸底与 CINDY 皮肤上的观感。
- 是否把同一组状态色推广到列表视图或其他 Umeda 页面：当前不外溢，另行裁决。
- 圆点是否需要第二个色相区分本人与 Agent：当前保持中性墨色加形状。
