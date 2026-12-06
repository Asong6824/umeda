---
version: 1
slug: "src-ui-bookshelfapp-tsx"
primary_target: "src/ui/BookshelfApp.tsx"
related_targets: []
---

# Umeda 书架

2026-12-06 主人要求侧边栏提供书架，确认以现有资料库内容为来源。
书架是资料库的阅读视图，不另建书籍存储、同步队列或 Agent 运行时。

## 范围

- 汇总已接入资料库中的 PDF／EPUB，排除回收站；标题、作者取现有索引，标题缺失时使用
  文件名，作者缺失时明确显示「作者未记录」。
- 搜索书名／作者、按内容分类及资料库筛选；分类 Tab 可新建、改名、移除，同一本书可归入多个
  Tab。固定「全部」「未分类」；分类存在资料库独立元数据中，不改原件与阅读记录。
- 点开进入完整阅读页，沿原阅读器保存位置、划线与批注；书籍原件不改写。
- 标记可显式加入同一本书的 KOS 资料笔记，重试不重复追加；资料笔记可拆卡与返回原文。
- 原文选区、单条标记或明确选中的资料笔记段落可交给 Agent。仅填普通任务草稿，主人选择
  引擎、模型与执行位置后发送；不自动读整书或启动执行。结果沿现有知识工具保存为待认可的卡片。
- 封面按可见书籍读取本机已有的阅读缓存，Desktop 还可读取当前中转对应的托管资料副本；
  不要求离线收藏、不为浏览书架下载整库。PDF 用首页，EPUB 用内置封面。
  无封面时显示书名和格式，不使用网络补图或虚构作者。书架不提供新的导入渠道。

## 边界与验证

Desktop 与 Mobile 共用 React 内容面和 LibraryService。手机原生入口只选择内嵌屏幕，
不扩展 WebView 的文件、网络、工作管理权限或 wire protocol。Light／Dark 使用现有语义色。
书架百分比仅代表当前内容哈希的阅读记录，不把未知进度当成未读或已完成。
合成资料的自动检查与真实设备、同步、模型执行验收分别报告。

## Direction contract

THESIS: A dedicated bookshelf opens the owner's existing books directly into reading;
reading evidence connects to the same KOS cards instead of a second notes database.

OWN-WORLD: Extend Umeda's quiet semantic surfaces, hairline divisions, Inter text and
pill controls. Book content lives in 12px containers; no new palette, shadows or decorative assets.
Used at a desk and on a phone in varying ambient light, the shelf supports both host themes.

STORY: Find a saved book, resume reading, mark a passage, save it to its resource note
or explicitly prepare an Agent task. Return to the same search and shelf position.

FIRST VIEWPORT: A compact bookshelf title and library status sit above title/author search,
an explicit New Category action and a horizontally scrollable content-category tab row.
A responsive book grid shows genuine metadata, category access and reading state;
the whole book tile opens the full content area, not a narrow overlay.
Book titles reserve two text lines; one stable optional-status line holds offline/category
metadata, including an empty slot when neither exists, so neighboring metadata and actions
remain aligned without hiding the owner's saved categories.

FORM: seed: none (pinned). The owner specified “侧边栏加一个书架的标签”, “主要是资料库中的内容”,
and “允许放到多个tab”. The owner approved the category UX refinement after the screenshot
critique: a compact editor anchored to the book on desktop, a bottom panel on narrow web
windows, no book-grid expansion. Memberships remain a multi-select draft until Save;
Cancel/Escape restores focus and discards only that draft. Creating a global category stays
inside the editor and preselects it in the draft, with explicit copy that Cancel keeps the Tab.
No-change Save is disabled; busy and uncertain receipts have local recovery. Code-led
extension, no palette or system change. Tabs support arrow keys and show counts;
the signature interaction is passage → sourced resource note / owner-sent Agent draft.
No decorative motion; keyboard focus returns to the book after closing its reader.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

The existing DESIGN.md remains authoritative; this extension does not replace it.

## Finish evidence

The initial independent review hit the tool's image-count limit and was retried fresh.
The complete review inspected 43 captures and requested one PDF page-label i18n fix.
After the batch and a full 16-variant recapture, the same reviewer inspected four fix
captures and scored that item resolved, disposition: ship (fix-list scope only).
Four pre-existing narrow resource-note header truncation warnings remain disclosed.
The incumbent DESIGN.md is preserved; no decorative raster assets ship.

The 2026-12-06 local-cover refinement passed 16 cached-cover/narrow checks across both
themes, Chinese/English and two viewport sizes. The rendered Light desktop and Dark
narrow covers were inspected. Cached but unpinned PDF/EPUB books display their actual
cover; an uncached book keeps its title fallback. Native SQLite plus a synthetic managed
mirror passed local-only integrity and path-boundary checks. The real Desktop bookshelf
was inspected and displayed local PDF thumbnails and an existing book cover; the dev
instance was independently confirmed ready. Native Mobile, real annotation writes,
cross-device synchronization and model execution remain unverified; see docs/umeda-bookshelf.md.

The content-category extension passed the 24-variant categories/cached-covers/narrow
matrix at `artifacts/ui-check/umeda-bookshelf-iMFb0X` across Light/Dark, Chinese/English
and both shipping web window sizes. An independent fresh reviewer checked 48 category
state captures through overviews and 10 full-size details, disposition: ship (category
extension scope only). Checkbox drafts commit explicit add/remove differences; originals,
reading records and unrelated memberships remain unchanged. The once-run static detector
reported no findings. Native SQLite and MCP wire checks passed; native Mobile, actual
classification writes, cross-device synchronization and model execution remain unverified.

The owner rejected the inline category editor with a screenshot; that evidence supersedes
the previous category UX approval. The anchored/bottom-panel refinement's final category
matrix passed 12/12 (52.1s), both themes/locales at 1280x900, 580x820 and 900x820, at
`artifacts/ui-check/umeda-bookshelf-clBE2S`. A fresh independent finish reviewer checked
the original screenshot, current code, all 132 category states through six contact sheets
and eight full-size details: disposition `ship`, category-editor/Tab integration scope only,
no material fixes. The 24 cached-cover/reader regression combinations passed separately;
the old failed category captures in that run are superseded, not counted as approval.
DESIGN.md remains unchanged. Final rendered contrast was not independently measured;
native Mobile/Windows, real classification writes, cross-device sync and model execution
remain unverified. The current shared-data Desktop dev instance is ready; its user's
workbench route and personal data were left untouched.

The owner's later screenshot exposed a separate optional-category-row misalignment.
The fixed book detail slots passed 24 category/cached-cover variants at
`artifacts/ui-check/umeda-bookshelf-Cl7tR5` (61.7s), both themes/locales and all three
web widths. A fresh alignment-only finish reviewer checked six contact sheets and six
full-size captures: disposition `ship`, no material fixes. The real current shelf's 11
books were inspected read-only; all three rows have zero action-offset difference.
Two-line em title space, one stable optional-status row and bottom actions are kept.
Native platforms, font scaling and rendered contrast ratios remain outside this approval.
