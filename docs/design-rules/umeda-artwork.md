# Umeda E3 品牌与伙伴图标

2026-12-06 主人确认以清爽紫色全侧面稿开始替换。仅作用于个人 Umeda 分支，不改普通
Cindy 的运行时、协议、存储身份或侧边栏功能图标。

## Direction contract

THESIS：梅田作为工作的中心，主标以折叠 M/U 和中央留白表达；伙伴靠剪影特征而非装饰区分。
OWN-WORLD：梅紫／藤紫，少量宽折面，全部向右；猫的两根胡须为根部接入脸颊、逐渐收尖的填充曲线。
STORY：人在原有品牌界面识别 Umeda，在伙伴选择器挑选自己的头像；不新增身份规则或状态含义。
FIRST VIEWPORT：沿用原有品牌、登录和圆形头像槽位；新增选择器保留上传入口，共主标加八个伙伴。
FORM：seed: none (pinned)，主人「使用这版开始替换」；以已确认向量稿直接接入，不重新设计页面。
FINISH：unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance。

## 真相源与生成

- 原始向量：`apps/desktop/resources/umeda-artwork/{light,dark}/`。E3 与所有动物轮廓不描边。
- 派生资源：`node scripts/generate-umeda-artwork.mjs`；生成双模式品牌图、圆形头像、4×2
  伙伴选择图、手机 JPEG 选择数据、内置伙伴包头像及桌面 PNG／ICO／ICNS／Dock PNG。
  macOS 的 `icon.icns` 和开发版运行时 `icon-dock.png` 同源导出，遵循 1024 画布内
  824 内容、185.4 圆角及四周 100 透明边距的原有 Apple 图标网格；不改用户外观偏好。
- Chrome Web Clipper 的工具栏与扩展管理页也使用同一个 E3 应用标记，保留内置浅紫底，
  不依赖浏览器主题来区分标记与背景。单独重建：`node scripts/generate-umeda-artwork.mjs --web-clipper`。
- 图片色彩属于品牌资产本身，不是 UI 色板；页面、控件、选择边界继续用已有语义 token。
- 内置包只变头像字节与对应完整性哈希，其他文件和伙伴身份不变。
- 内置十个伙伴各有独立轮廓：搜索广告复盘使用刺猬，游戏美术使用鹿，不再复用投放监控的虎
  或原型开发的兔子。两组补充源为 `supplemental-{hedgehog,deer}.svg`，均提供 Light／Dark。
  常用头像选择器保持原有主标加八个头像，不改变已保存头像或图库坐标合同。
- 内置包的 WebP 保留简单不透明 VP8／SDR 合同，不嵌入 ICC／EXIF；其来源由本文件、生成器
  与向量源记录。其他派生 PNG／JPEG（含桌面图标容器内的 PNG）在标准 PNG tEXt／JPEG COM
  与 EXIF ImageDescription 中记录来源；来源标记由生成器复现，不依赖本机设计工具。

## 范围与兼容

- 品牌、登录图、预设头像渲染和选择器支持 Light／Dark；落盘的自选头像始终是 Light 图片
  字节，不因切换主题重写资料。已上传头像是用户内容，不强制变色。
- 保留 `cindy://avatar/preset/{cindy,dash,lizi}` 的存储词汇，显示为主标／兔子／狐狸；未知
  sentinel、emoji、首字和受控媒体地址沿用原兜底，不改协议或数据库。
- 已保存的旧头像副本不批量覆盖；可由主人在新版选择器换图。旧原生通知头像的迁移输入保留。
- 本批不修改侧边栏功能图标、用户上传头像、应用壁纸、伙伴运行时、权限或更新器。
- Mobile 桌面图标、系统启动屏和通知扩展仍为旧原生资源；更新需要单独的冷更包与合并前确认。
- 远控隐私画面、浏览器回调和 Agent Island 的动画角色不在本批替换范围。

## 验证入口

`pnpm ui:check --page umeda-artwork --case all --theme all` 和
`pnpm ui:check --page appearance-brand --case all --theme all` 检查真实品牌／选择组件和
小尺寸预设；定向测试覆盖图库坐标、图片解码、选择与上传竞态、旧头像兜底和内置包完整性。
模拟器与真实原生安装包的验证须单独记录，不能以派生图片目检代替。

## 本批验收记录（2026-12-06）

- 独立收尾审阅保留批准稿的折面、全侧面轮廓、无描边与猫胡须。发现的手机分享页脚混用
  Cindy 字标已修正，两条分享路径均引用 Umeda 的 Light／Dark 字标；复核判定该项 resolved。
- Desktop 品牌／头像／登录四场景及外观品牌八场景均有 Light／Dark 截图通过并完成目检。
  最后一轮 Electron 重拍遇到浏览器提前关闭；随后用 Chromium 重跑四场景通过并目检。
  Chromium 证据只验证实际 renderer 组件，不代表原生壳或已安装应用验收。
- 品牌、头像选择／上传、图库解码、预设兜底与伙伴包定向回归通过；资源重新导出后，图库
  和伙伴包 57 项复跑通过。手机分享导出 44 项及 Mobile 类型检查通过。
- 位图来源扫描 73 项均有记录；桌面 ICO／ICNS 可解码。文档检查与测试卫生检查通过。
- Desktop 全量类型检查未通过：未在本次修改的 `providersSectionDeepLink.test.tsx`
  第 244／245 行分别缺少 `RoutingDescriptor.authStrategy` 和
  `CatalogModel.efforts/defaultEffort`。未扩展范围修改这些供应商测试。
- 脏工作区的 `ui:check --changed` 后续因构建耗时中止，未生成截图；不能声称整仓验证通过。
  Mobile 模拟器、原生分享成图和已安装应用图标仍未目检。

## 重复轮廓修正（2026-12-06）

- 主人实机截图指出原型开发和游戏美术重复兔子；同屏投放监控和搜索广告复盘也重复虎。
  保留原型开发的兔子与投放监控的虎，游戏美术改为鹿，搜索广告复盘改为刺猬。
- 补充轮廓 Light／Dark 位图已目检。运行中的真实数据 Desktop 开发版重新打开「发现伙伴」
  后，Light 列表实际显示十个不同轮廓；本轮未在实机切换 Dark，不能等同双模式实机验收。
  未重启、邀请或保存头像，既有伙伴资料保持不变。
- 伙伴包生产入口定向回归 52／52 通过，单文件总耗时 1.89 秒；断言真实目录的头像不重复。
  文档检查通过，补充资源扫描 22 项来源记录完整，`git diff --check` 通过。
- 独立复核对照主人截图和批准稿，检查十个内置头像的 56px／72px 圆形显示及补充双模式
  位图，判定本次重复轮廓修正为 ship；该结论不扩展为整仓或原生发布验收。

## 开发版程序坞补齐（2026-12-06）

- 主人截图指出程序坞仍显示 Cindy 角色。实际运行入口 `applyDockIcon()` 的默认选项读取
  `resources/icon-dock.png`，不是上一批已更新的 `icon.png`；现已补入同源导出。
- 在既有 Dock 资源测试中，对实际默认 Dock PNG 与 ICNS 的 512px 图片做解码像素比较：
  修复前失败，重新导出后 9／9 通过，单文件总耗时 1.27 秒。不改变运行时或已保存图标选择。
- 默认图片来源扫描通过（1 项、0 缺失）。共享真实数据、Global、passive 开发版通过安全
  包装入口重启并返回 ready；程序坞截图读取超时，本轮未完成系统程序坞的直接目检。
- 独立复核通过：16～128px 缩小预览与深浅背景可辨认，透明边距符合原网格，Dock／ICNS
  像素一致；判定本次默认 macOS 图标素材修正为 ship，不代表已安装包或程序坞实机验收。

## 界面品牌名称统一（2026-12-06）

- 个人客户端 UI 使用共享 `APP_DISPLAY_NAME = Umeda`。`{{appName}}`、旧语言包中的
  品牌文案、主窗口／辅助窗口／菜单／通知、截图按钮、主题显示名和手机启动／分享文字同源。
  旧语言包在装载时转换，先转换再插值，不处理用户输入、消息正文或调用方传入的名称。
- 默认伙伴保留 `cindy-default`／`templateId: cindy`，只在列表、远程资源、头像首字与
  原生提醒的显示投影里将未改过的 Cindy 名称展示为 Umeda；自定义名称保留，读取不回写资料。
- `Cindy AI` 是既有外部模型服务，付款／发票中的 Cindy 是真实服务应用身份，不改成
  个人客户端名称。URL、支持邮箱、代码、磁盘目录、协议、系统注册和历史数据均保持原值。
  Agent 的既有 `BRAND_NAME` 与 system 身份未随 UI 改名，不触及更新器或数据库迁移。
- 定向 Desktop 品牌／伙伴／通知／回调回归 139 项通过；授权回调与侧栏入口另有 81 项通过。
  手机文案／分享／授权说明回归 84 项通过，伙伴列表／云端行回归 49 项通过。
  Mobile 类型检查、共享包类型检查、术语门、测试卫生及文档检查通过。
  通知测试沿用既有重复模块加载，完整文件本轮约 14 秒；未新增等待或放宽性能门禁。
- 补充原生通知投影／窗口引用兼容／回调回归 99 项、本机连接回执集成回归 29 项与手机
  账号显示映射 5 项通过；最新 Mobile 类型检查和测试卫生检查通过。窗口引用入口同时
  排除 Umeda 与旧 Cindy 自身窗口，不改变权限范围。Android 通知渠道只改显示名称，
  渠道 ID、通知权限、原生配置与指纹输入不变。
- 全量 Desktop 类型检查未通过，仍为供应商测试第 244／245 行的既有字段缺失。
  脏工作区 `ui:check --changed` 构建约 348 秒后中止，0 个场景完成；改用定向
  `login-skin/default` 的 Chromium Light／Dark 检查，2／2 通过并目检。这只覆盖登录控件，
  不覆盖品牌画布、原生窗口、整仓页面或 Mobile。
- 首次重启在冷编译阶段报告 `STARTUP_TIMEOUT`；编译稳定后重新通过仓库安全包装入口
  启动，共享真实数据目录、Global、passive，明确返回 `DESKTOP_DEV_VERDICT=ready`。
  实机 Light 首页已逐一确认主窗口标题、默认伙伴、输入框问候、反馈建议和左下角显示
  Umeda；设置／关于页应用文案也已目检。未发送消息、保存资料或改主题，Dark 主界面和
  Mobile 本轮未实机目检。

## 海獭侧影 S2-C1 全端主标统一（2026-12-17）

- 主人确认将 Umeda 全端主图标与品牌图形统一为 **S2-C1 暖棉纸压凹陶土红海獭侧影**
  （浅色母版：暖白棉纸底配压凹窑烧陶土红海獭侧影与纸白负空间单眼；深色母版：暖炭黑
  棉纸底配陶土红海獭侧影与深纸负空间单眼），在 macOS Dock、应用内浅/深色头像、
  横版锁标、Chrome Web Clipper 与 macOS 顶部状态栏之间实现 **100% 同一侧影轮廓**。
- 真相源更新：`apps/desktop/resources/umeda-artwork/otter-master-{light,dark}.png`
  （1024px 双模式 S2-C1 棉纸压凹母版）、`{light,dark}/mark.svg`（纯矢量陶土红 S2
  侧影）、`{light,dark}/wordmark.svg`（炭墨 `#1B1A17`／暖纸白 `#F1EEE9` 并修正
  `A` 字对称），以及 `companions/{light,dark}/` 下的 10 位伙伴 S2-C1 暖棉纸压凹
  陶土红母版（河狸、猫头鹰、狐狸、兔子、猫、雀鸟、螃蟹、虎、刺猬、鹿——全部去除旧紫色
  折面，统一为平滑剪影与单负空间高光眼，并同步更新 `portrait-gallery-{light,dark}.png`、
  `teammate-portrait-gallery.png`、Mobile 预设 JSON 与全部 10 个 `bot-packages` 的
  简单不透明 VP8 SDR `avatar.webp` 及其 `manifest.json` 完整性哈希；伙伴身份与其余文件
  保持不变）。
- 同步归档 **S2-C2（炭墨点睛眼变体）** 完整源图与派生资产包至
  `apps/desktop/resources/umeda-artwork/variants/s2-c2/`（含 `master-{light,dark}.png`、
  `icon-1024.png`、`icon-dock-512.png`、`icon.icns`、`icon.ico`、
  `mark-avatar-{light,dark}.png` 与 `web-clipper-{16,32,48,128}.png`），便于随时切换复用。
- 2026-12-24 归档 **Christmas Santa Hat（圣诞帽节日变体）** 完整双模式源图与全端派生资产包至
  `apps/desktop/resources/umeda-artwork/variants/christmas-hat/`（支持
  `node scripts/generate-umeda-artwork.mjs --christmas-hat` 单独重建），保留 S2-C1 暖棉纸／暖炭黑棉纸压凹与陶土红海獭剪影，配深冬青红压凹帽身与雪白凹凸帽檐／绒球；含
  `master-{light,dark}.png`、`icon-1024.png`、`icon-dark-1024.png`、
  `icon-dock-512.png`、`icon-dock-dark-512.png`、`icon.icns`、`icon.ico`、
  `ios-icon-{light,dark}-1024.png`、`mark-avatar-{light,dark}.png` 与
  `web-clipper-{16,32,48,128}.png`。
- 2026-12-26 按主人要求将**全端应用图标**切换为 **Christmas Santa Hat** 版本：
  `scripts/generate-umeda-artwork.mjs` 通过 `ACTIVE_APP_ICON_VARIANT = 'christmas-hat'`
  （节后改回 `'default'` 并执行 `node scripts/generate-umeda-artwork.mjs --app-icons` 即可恢复常规 S2-C1 图标，基础母版 `otter-master-{light,dark}.png` 保持原样）同步导出：
  - Desktop macOS：`apps/desktop/resources/icon.icns`、`apps/desktop/resources/icon-dock.png`（与 `ic09` 512px 像素一致）
  - Desktop Windows / Linux：`apps/desktop/resources/icon.ico`、`apps/desktop/resources/icon.png`
  - Mobile iOS：`apps/mobile/assets/icon.png`（Light 不透明 1024）、`apps/mobile/assets/icon-dark.png`（Dark 不透明 1024），并同步更新本机 `apps/mobile/ios/Umeda/Images.xcassets/AppIcon.appiconset/`
  - Mobile Android：`apps/mobile/assets/android-icon-foreground.png`、`apps/mobile/assets/android-icon-monochrome.png`（圣诞帽海獭 66% 安全区矢量前景与单色剪影）、`apps/mobile/assets/update/app-icon.jpg`
  - Mobile Web：`apps/mobile/assets/favicon.png`
  - Chrome Web Clipper：`apps/desktop/extensions/umeda-web-clipper/icons/{16,32,48,128}.png`（16/32px 使用纯矢量圣诞帽光学稿，48/128px 使用棉纸压凹母版）
- `scripts/generate-umeda-artwork.mjs` 采用 Apple 连续曲率超椭圆（$n = 4.9$，256 点
  平滑轮廓）+ 顶部微高光与 1px 边缘收口；`icon.icns`（`ic09` 512px）与开发版运行时
  `icon-dock.png` 共用同一渲染缓冲，保证像素一致；Web Clipper `16/32px` 采用同源
  纯矢量 S2-C1 暖棉纸 + 陶土红海獭轮廓（配细边收口防浅色工具栏融底），`48/128px` 与
  Windows `icon.ico` 共用全幅棉纸压凹超椭圆母版。所有派生 PNG／JPEG 均保留标准
  `impeccable:prompt` 与 EXIF `ImageDescription` 来源标记。
- macOS 顶部状态栏图标（`apps/desktop/native/menubar/macos-menubar-helper.swift` 及
  `apps/desktop/resources/tools/menubar/xdt-macos-menubar-helper`）使用同源
  `18×18pt` **S2 海獭侧影单色纯矢量剪影**，以原生 CoreGraphics
  `NSImage(size:flipped:drawingHandler:)` 绘制（无 SVG `<mask>` 1x 糊化问题，保留
  远控态左上橙点与浅／深色栏适配），通过 `node apps/desktop/native/menubar/test.mjs`
  原生 AppKit Light／Dark 测试。
- 本轮已目检实际生成的 S2-C1 与 S2-C2 `icon-dock.png`、Light／Dark 圆形头像
  `mark-avatar-*.png`、Light／Dark 横版锁标 `lockup-*.png` 及 Web Clipper `16/32/48px`；
  2026-12-23 补齐 Mobile OS 主图标（`apps/mobile/assets/icon.png`、`icon-dark.png`、
  `android-icon-{foreground,monochrome}.png`、`favicon.png`、`update/app-icon.jpg`），
  接入 `scripts/generate-umeda-artwork.mjs`（支持 `--mobile-icons` 单独导出）与
  `apps/mobile/app.json` 的 `ios.icon.{light,dark}` 及双模式启动屏底色，并由
  `apps/mobile/src/__tests__/standalone.test.ts` 回归校验像素同源与无透明通道约束。
