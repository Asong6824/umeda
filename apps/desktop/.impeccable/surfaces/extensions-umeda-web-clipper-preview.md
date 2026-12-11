---
version: 1
slug: "extensions-umeda-web-clipper-preview"
primary_target: "extensions/umeda-web-clipper/preview.html"
related_targets: ["extensions/umeda-web-clipper/preview.css", "extensions/umeda-web-clipper/preview.mjs"]
---

# Umeda Web Clipper confirmation

## Direction contract

THESIS: Review the actual capture before it becomes a library item. No generic confirmation dialog that hides the content.

OWN-WORLD: Quiet Umeda hierarchy with browser light/dark colors and the existing E3 icon. No new visual identity.

STORY: Identify the page, distinguish body text from an excerpt or a link, then explicitly save or dismiss. A failed save keeps the capture available while this preview is open.

FIRST VIEWPORT: The toolbar popup establishes a readable width before Chrome fits it to its contents. Title, source, capture type, plain text and inline figures share one scrollable review area; actions stay at the bottom. Figures retain their aspect ratio and use the article's alt text. The separate context-menu window fits its viewport. A link-only capture has a clear empty state instead of a blank article.

FORM: seed: none (pinned); the user called for “类似ob clipper插件二期确认” so the panel follows the existing Clipper’s preview-then-save interaction.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance.
