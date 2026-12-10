# Umeda 书架

2026-12-06 主人要求侧边栏提供书架，确认以现有资料库内容为来源。
书架是资料库的阅读视图，不另建书籍存储、同步队列或 Agent 运行时。

## 范围

- 汇总已接入资料库中的 PDF／EPUB，排除回收站；标题、作者取现有索引，标题缺失时使用
  文件名，作者缺失时明确显示「作者未记录」。
- 搜索书名／作者、按内容分类及资料库筛选；分批展示，阅读记录沿现有稳定身份与旧路径兼容读取。
  分类 Tab 可新建、改名和移除；同一本书可放进多个 Tab，固定保留「全部」「未分类」。
  归类编辑先多选，再显式保存，仅提交改变的关系；书籍原件与阅读记录不改写。
- 点开进入完整阅读页，沿原阅读器保存位置、划线与批注；书籍原件不改写。
- 标记可显式加入同一本书的 KOS 资料笔记，重试不重复追加；资料笔记可拆卡与返回原文。
- 原文选区、单条标记或明确选中的资料笔记段落可交给 Agent。仅填普通任务草稿，主人选择
  引擎、模型与执行位置后发送；不自动读整书或启动执行。结果沿现有知识工具保存为待认可的卡片。
- 封面按可见书籍读取本机已有的阅读缓存，Desktop 还可读取当前中转对应的托管资料副本；
  不要求先标为离线收藏，不为浏览书架下载整库。PDF 用首页，EPUB 用内置封面。
  无封面时显示书名和格式，不使用网络补图或虚构作者。书架不提供新的导入渠道。

## 边界与验证

Desktop 与 Mobile 共用 React 内容面和 LibraryService。手机原生入口只选择内嵌屏幕，
不扩展 WebView 的文件、网络、工作管理权限或 wire protocol。Light／Dark 使用现有语义色。
书架百分比仅代表当前内容哈希的阅读记录，不把未知进度当成未读或已完成。
合成资料的自动检查与真实设备、同步、模型执行验收分别报告。

### 移动宿主触控与滚动修复（2026-12-06）

工作台与书架通过内嵌入口的 Mobile 身份适配触控，不仅依赖窄屏断点或主指针类型。
保留现有布局、圆角和语义色，工具栏、搜索、分类编辑及布局操作达到
[iOS 触控要求](design-rules/ios-native-design.md#5-搜索与触控)；两页明确使用 WebView
视口高度，让内部滚动容器不再依赖只有 Desktop 才提供的确定父高度。
共享源码已构建并重新生成 Mobile 内嵌页，无原生配置、依赖或协议改动。

- `mobile-targets` 回归通过两页 × Light／Dark × 6 个视口（320×640、390×844、580×820、
  768×1024、1024×768、852×393），包含细指针 iPad 尺寸对照、分类行空白点击、分类新建
  输入、Chromium 合成触摸拖动与滚动；桌面紧凑尺寸保持不变。
- 共享包类型检查、构建与 44 项测试通过（测试墙钟 2.96 秒）；Mobile 类型检查、资料桥接
  10 项测试通过（1.61 秒）。既有工作台 smoke 的拖动／缩放、撤销、保存重开、失败重试、
  分页和窄屏排序通过；测试卫生与 diff 空白检查通过。
- 已目检共享内容面的 Light／Dark 宽窄截图。模拟器身份检查报告无启动设备、无可确认的
  已装 App、无 Metro，未进行原生模拟器或物理 iPhone／iPad 验收；也未验证软键盘、
  WebKit 手势、真实资料写入或跨设备同步。运行方式见[共享包说明](../packages/kos-workbench/README.md#构建与验证)。

### 本地封面读取（2026-12-06）

资料库内部追加 `readLocalBinaryPart` 只读查询，保留原 `readBinaryPart` 行为。每次仍最多
256 KiB，完整内容核对大小与 SHA-256 后才渲染封面。缺失、损坏、版本变化或不安全路径
保留占位，不下载、不清除已有缓存。旧宿主不认识新命令时直接失败，不回退成联网读取。

Desktop 只接受当前中转、已配置托管库的相对路径，复用 `VaultFolder` 的安全文件句柄；
不读取外部目录、跨库路径或内部符号链接。原件只读，封面仅为临时 canvas／Blob URL。
Mobile 使用本机资料缓存，不调用电脑文件系统。没有 schema、migration、服务端、
Device Link 帧、CSP 或权限确认规则的变更。

### 首轮书架验证（封面修复前）

- 共享包 40 条单测通过，单文件墙钟 2.24 秒；Mobile 资料库桥接定向测试 10 条通过，墙钟
  1.14 秒。
  覆盖现有资料库投影、别名读取、内容版本变化不沿用旧百分比、有界阅读草稿、重复导出标记
  不新增资料笔记段落，以及书架入口不获得工作台的额外权限。
- 共享包类型检查、构建、Mobile 类型检查、术语与 i18n 检查、测试卫生和文档合同检查通过。
- `ui:check` 的书架 16 场景通过：中文／英文、Light／Dark、桌面宽屏／网页窄屏，
  含空库、读取错误、PDF／EPUB 阅读、真实 PDF 选区与划线、资料笔记往返及显式草稿。
  EPUB 回归检查读取 iframe 的实际文字、body 与 html 背景色，避免深色浅字落在白色页面上。
  进一步覆盖窄屏划线导出后，有 4 条既有资料笔记长标题截断缺少 `title` 的非阻断提示。
- 测试壳允许同源 EPUB base URI，外部 base URI 仍拒绝；既有安全失败矩阵的集成测试通过。
  未改变应用 CSP、权限或服务器协议。
- Desktop 全量类型检查仍有既有供应商测试错误（`providersSectionDeepLink.test.tsx` 的
  `authStrategy`、`efforts`／`defaultEffort` 缺失），本次不覆盖用户的供应商改动。
- 全工作区 `ui:check --changed --theme all` 因测试壳变更选中大量其他页面，长时间运行仍未
  完成，已停止并保留部分检查证据。报告有 364 个已通过场景，以及正在执行的 `github-star`
  场景因本轮主动停止而中断失败，整体不计为通过。书架定向 16 场景与上述测试壳安全矩阵
  是已完成的验证，不能据此宣称全工作区 UI 通过。
- 尚未验证真实个人资料、原生 SQLite、跨设备同步、模型执行、Windows 实机及 Mobile
  原生 WebView／选区；当前没有可验证的已运行手机模拟实例。网页窄屏不是手机实机验收。

首轮结果来自生产界面与服务入口连接合成资料的隔离检查，不代表当时已发布或已在主人运行中
的应用里生效。设计静态检测未发现问题。真实资料与原生 SQLite 的后续验证见下节。

### 封面修复验证（2026-12-06）

- 共享包 41 条单测通过；本轮完整运行墙钟 3.46 秒，最后一次并发检查时为 5.05 秒。
  新增结果覆盖未离线收藏的缓存封面、缺块／损坏／取消时不联网也不写缓存，以及旧宿主拒绝
  独立本地命令后不回退下载。Desktop 原生宿主 2 条测试通过，包含真实 SQLite 和合成托管
  副本：未收藏的本机书籍可读，同大小不同哈希、内部符号链接、不同中转和失效范围均拒绝。
  Desktop 既有资料同步 6 条测试与 Mobile 资料桥接 10 条测试通过。
- 共享包类型检查与构建、Mobile 类型检查、测试卫生和文档合同检查通过。
- Desktop 封面轮全量类型检查随后完成，仍只有既有供应商测试错误（`authStrategy`、
  `efforts`／`defaultEffort` 缺失），不修改供应商代码；分类轮的独立检查结果另行记录。
- `ui:check --page umeda-bookshelf --case cached-covers,narrow --theme all --locale zh-CN,en
  --viewport 1280x900,580x820` 的 16 场景通过，墙钟 42.4 秒；已目检宽屏 Light、窄屏 Dark
  封面及总览。普通阅读缓存中的 PDF／EPUB 均显示封面，未缓存书籍保留占位且不显示离线
  收藏标记。基础场景另有明暗 2 场景通过；既有 4 条资料笔记长标题提示仍保留。
- 真实 Desktop 开发实例已确认当前源码、`ready` 状态；在真实资料库书架目检到 PDF 首页
  缩略图和已有书籍封面。开发重启包装器曾在冷构建 120 秒时超时，随后构建完成并启动；
  最终以独立 `desktop:whoami --all` 的 `DESKTOP_DEV_VERDICT=ready` 与实际页面为准。
  未拷贝个人原件或截图进仓库，也未在真实资料中新增标记或执行 Agent。
- 真实验收仅覆盖书架与封面；仍未验证真实阅读标记写入、跨设备同步、模型执行、Windows
  实机与 Mobile 原生 WebView／选区。真实 EPUB 占位不作为「原件无封面」的证据。

本轮保留既有布局与语义色，设计静态检测未发现问题；未新增装饰图片或网络补图。

### 独立设计复核

首个复核因截图工具的单轮图片数量限制失败，已使用新上下文重试。完整复核覆盖 43 张
明暗／中英文／宽窄截图，要求修复新呈现的 PDF 标记页码未本地化。修复仅在显示层将已识别
的自动页码按当前语言格式化；原始定位、保存标签、用户自有标签与 Agent 草稿保持不变。

同一复核者检查修复后的 4 张英文明暗标记／资料笔记截图、生产代码和 16 场景检查结果，
将唯一修复项判为 resolved，最终 disposition 为 `ship`。这一结论仅关闭该修复清单，
不冒充新的整面批准、零警告结论或手机实机验收。既有 DESIGN.md 保留，无新增装饰栅格资产。

### 内容分类 Tab 与 Agent（2026-12-06）

主人确认同一本书可放进多个 Tab。格式不再作为筛选项，仍作为书籍元信息；固定保留
「全部」「未分类」，自定义分类可新建、改名、移除。书籍归类先多选后保存，只提交明确
改变的关系，不移动原件、不改阅读记录，也不自动对真实资料分类。

分类存入各资料库的 `90_系统/umeda/bookshelf.json`，复用既有文本保存队列与冲突合并；
定义与关系按稳定 ID／时间戳合并，移除保留墓碑，跨资料库复制定义沿用原时间戳。未知版本
和损坏元数据不覆盖，明确显示读取缺口；旧宿主不识别命令时书籍仍可打开。

Agent 在原 `knowledge` 渐进分类首步发现书架，四个工具支持分页查书／分类、管理分类和
加入／移出多分类，复用 App 已持有的 LibraryService。查询仅包括当前宿主缓存的书名、作者、
来源路径与分类，返回范围、缺口与分页游标；不自动下载或搜索书籍全文。保存回执仅表示本机
持久保存，不代表其他设备已同步；未知回执必须先查询再决定重试。没有服务端、数据库
migration、Device Link 帧或全局 system prompt 变更。

- 共享包 44 条单测通过，最后一次单文件墙钟 4.59 秒（并发构建检查时曾为 6.71 秒）；
  新增结果经 LibraryClient／LibraryService 生产入口覆盖离线重启、多分类、原件不变、移动
  身份、并发关系合并、未知元数据保留以及跨资料库旧定义不恢复已移除分类。
- MCP 既有真实 wire 测试 51 条通过，墙钟 1.99 秒：Codex／Claude Code／Pi 可发现及调用
  新工具；不合法参数、未绑定任务、关闭能力和受限来源均拒绝。原生宿主 3 条测试通过，
  墙钟 2.03 秒，真实 SQLite 验证 Agent 和界面共用分类、分页／未分类查询与移除不删原书。
- 共享包类型检查及构建、MCP 类型构建、Mobile 类型检查通过；测试卫生、文档合同、术语
  和 i18n 检查通过，既有 i18n 回退／待裁决警告保留。生成的手机内嵌内容已更新。
  Mobile 资料桥接和影子文案目录的定向测试另有 14 条通过，墙钟 2.49 秒。
- 当前界面矩阵 `categories,cached-covers,narrow` 的 24 场景通过，墙钟 65.0 秒，包含中英文、
  Light／Dark、1280×900／580×820。已目检多选保存、分类筛选和移除确认；既有 4 条资料
  笔记长标题提示仍保留。证据：`artifacts/ui-check/umeda-bookshelf-iMFb0X`。
- 独立设计复核检查 8 个分类组合的 48 张截图总览和 10 张原尺寸图，结论为 `ship`，仅限
  当前分类扩展。既有 DESIGN.md 保留，未新增装饰栅格图。
- 分类轮 Desktop 全量类型检查完成，仍只报既有供应商测试的 `authStrategy`、
  `efforts`／`defaultEffort` 缺失，不修改用户的供应商代码。
- 真实数据开发版冷构建包装器 120 秒超时，随后正常构建完成；最终由独立
  `desktop:whoami --all` 确认当前 checkout、Global、共享 userData、被动模式和
  `DESKTOP_DEV_VERDICT=ready`。本轮界面自动化读取该原生窗口的无障碍树多次超时，
  因此未宣称当前真实分类界面已目检，也未在真实资料中新增／移除分类或归类。
- 真实分类写入、跨设备同步、模型执行、Windows 与 Mobile 原生 WebView 仍未验收；
  580×820 是带 Desktop 侧栏的窄窗口，不是手机实机证据。

### 归类交互精修（2026-12-06）

根据主人提供的归类界面截图与后续「开始优化」，移除书卡内展开表单，宽屏在按钮旁打开
小型归类浮层，窄屏打开底部面板。编辑不撑高书卡或网格；列出内容分类、多选计数，分类
较多时提供搜索与有界滚动。保存为主操作、取消为次操作，没有改动时禁用保存。

分类创建留在当前编辑里，显式创建全局书架 Tab 后只在这本书的草稿中预选；必须再保存
才加入书籍。提示明确说明取消不会删除刚创建的 Tab。Cancel／Esc 只放弃当前归类草稿并
恢复入口焦点，输入法组字期间不关闭；点击浮层外部不会误丢输入。

保存／创建／重新读取有本地忙态和同步提交锁，不确定的回执先重新读取核对，保留草稿。
新建用稳定 ID 恢复，已保存的关系按原 add/remove 差量核对，不再盲目重复创建或覆盖其他
分类关系。新浮层复用原 LibraryClient／LibraryService；分类数据、Agent 工具、同步协议、
system prompt 与权限规则没有改动。手机内嵌内容由共享包构建重新生成。

- 归类最终定向矩阵 12/12 通过（52.1 秒），涵盖 Light／Dark、中英文与 1280×900、
  580×820、900×820；证据为 `artifacts/ui-check/umeda-bookshelf-clBE2S`。检查多选后保存、
  没有改动、Cancel／Esc／IME、入口焦点、创建后取消仍保留 Tab、延迟回复单次提交、拒绝
  保存后保留草稿，以及创建／归类的已执行但丢回执恢复。分类列表与帮助／恢复按钮分别
  占用空间，帮助和重新读取按钮不会被列表挤到固定页脚下。
- 封面／阅读页另有 24 个组合通过，覆盖同样的主题、语言与尺寸；证据为
  `artifacts/ui-check/umeda-bookshelf-smjHA4` 中的 `cached-covers`／`narrow`。该次运行的旧
  归类版本因滚动区布局失败，不计为通过；上面的最后归类矩阵已取代它。中间轮还修正了
  DOM 几何跨帧读取造成的断言误报。最终分类截图没有新增警告，资料笔记的既有 4 条长
  标题提示仍保留。132 张分类与 120 张回归截图通过总览核对，关键浮层、创建、错误态
  再按原尺寸目检，不能据此宣称原生手机验收。
- 共享包类型检查、构建和 44 条测试通过（最后运行 2.63 秒），Mobile 资料桥接／影子
  目录 14 条通过（1.36 秒）及 Mobile 类型检查通过。i18n、术语、测试卫生与文档合同
  检查通过，保留既有 i18n 回退／待裁决警告。Desktop 全量类型检查未重跑，既有供应商
  测试错误记录仍见上一节。
- 精修静态检测只运行一次，结果为零发现；随后按截图修正本地列表裁切，不把检测结果
  当作最终运行期对比度证明。新的独立设计复核检查用户拒绝截图、当前代码、六张最新
  分类联系表的 132 个状态和八张全尺寸细节，结论为 `ship`，没有 material fix；范围仅为
  分类编辑器及书架 Tab 接入，不重新批准完整阅读流程或原生／真实数据能力。
- 真实共享数据开发实例仍为当前源码、Global、被动模式、`ready`；Vite 已提供新编辑器
  模块。用户当时停留在工作台，未擅自切换页面，也未对真实书籍、分类或批注执行测试写入。
  真实归类界面、真实分类写入、跨设备同步、Windows 和原生 Mobile WebView 仍未验收。

### 分类后的书卡对齐（2026-12-06）

主人截图指出：有分类的书卡多出一行，导致归类按钮下移；短书名没有保留第二行也会让
作者与后续信息错位。书卡现按两行书名、作者、格式／进度、资料库和一个可选状态行排列。
分类与离线状态共享这个固定状态行，无内容时只保留行高，不填虚构标签；长分类仍可省略
并保留原完整名称。尺寸按字体行高使用 em，不新增颜色、形状或控件。

- 回归经真实 BookshelfPage 测量同一网格行的作者、格式、资料库与按钮位置；混合短／长
  书名、无分类、多分类、长分类及离线＋分类。修复前首轮失败（作者行不齐），修复后
  `categories,cached-covers` 的 24 个组合全部通过（61.7 秒），覆盖 Light／Dark、中英文
  和 1280×900、580×820、900×820，无新增警告。证据为
  `artifacts/ui-check/umeda-bookshelf-Cl7tR5`。
- 180 张截图按六张联系表核对，关键宽／窄／中等尺寸与混合状态按原尺寸目检。共享包
  类型检查、构建、44 条测试（2.43 秒）和 Mobile 类型检查通过，手机内嵌内容已重新生成。
  布局静态扫描按该精修流程在前后各运行一次，结果均无发现，不冒充运行期对比度量测。
- 当前真实数据开发书架只读检查 11 本书、三行按钮，行内按钮纵向偏差为 0；作者／格式
  只有不超过 0.008px 的子像素差异。未写入真实分类或记录、未将个人书名／截图复制入
  仓库，也未改变当前页面。原生 Mobile／Windows 与缩放专项尚未实机验收。
- 新的独立复核检查用户截图、六张最新联系表及六张原尺寸图，结论为 `ship`，无 material
  fix，仅限书卡元信息／按钮对齐。原生端、字体缩放及最终对比度并未因此得到认证。

## Direction contract

THESIS: A dedicated bookshelf opens the owner's existing books directly into reading;
reading evidence connects to the same KOS cards instead of a second notes database.

OWN-WORLD: Extend Umeda's quiet semantic surfaces, hairline divisions, Inter text and
pill controls. Book content lives in 12px containers; no new palette, shadows or decorative assets.
Used at a desk and on a phone in varying ambient light, the shelf supports both host themes.

STORY: Find a saved book, resume reading, mark a passage, save it to its resource note
or explicitly prepare an Agent task. Return to the same search and shelf position.

FIRST VIEWPORT: A compact bookshelf title and library status sit above title/author search
and custom content-category/library filters. A responsive book grid shows genuine metadata and reading state;
the whole book tile opens the full content area, not a narrow overlay.

FORM: seed: none (pinned). The owner specified “侧边栏加一个书架的标签” and confirmed
“主要是资料库中的内容”. Code-led extension of existing reading and library controls;
the signature interaction is passage → sourced resource note / owner-sent Agent draft.
No decorative motion; keyboard focus returns to the book after closing its reader.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

The existing DESIGN.md remains authoritative; this extension does not replace it.
