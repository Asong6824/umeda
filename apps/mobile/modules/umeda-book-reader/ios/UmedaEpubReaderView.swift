import ExpoModulesCore
import UIKit
import WebKit

/// Custom WKURLSchemeHandler streaming single EPUB chapters and assets directly from EpubZipArchive.
/// Zero Base64 encoding, zero full-book ZIP extraction into RAM.
private final class EpubSchemeHandler: NSObject, WKURLSchemeHandler {
  private let lock = NSLock()
  private var archive: EpubZipArchive?
  private var readerHtmlData: Data

  init(readerHtml: String) {
    self.readerHtmlData = readerHtml.data(using: .utf8) ?? Data()
    super.init()
  }

  func setArchive(_ next: EpubZipArchive?) {
    lock.lock()
    archive = next
    lock.unlock()
  }

  func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
    guard let url = urlSchemeTask.request.url else {
      urlSchemeTask.didFailWithError(NSError(domain: "UmedaEpub", code: 400))
      return
    }
    let encodedPath = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedPath ?? url.path
    if encodedPath == "/reader.html" || encodedPath == "/" {
      let headers: [String: String] = [
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": "\(readerHtmlData.count)",
        "Cache-Control": "no-store",
      ]
      let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!
      urlSchemeTask.didReceive(response)
      urlSchemeTask.didReceive(readerHtmlData)
      urlSchemeTask.didFinish()
      return
    }
    if encodedPath.hasPrefix("/entry/") {
      let rawEntry = String(encodedPath.dropFirst("/entry/".count))
      let decoded = rawEntry.removingPercentEncoding ?? rawEntry
      lock.lock()
      let currentArchive = archive
      lock.unlock()
      if let data = currentArchive?.entryData(forPath: decoded) {
        let mime = mimeType(for: decoded)
        let contentType = (mime.hasPrefix("text/") || mime.contains("xml") || mime.contains("javascript"))
          ? "\(mime); charset=utf-8"
          : mime
        let headers: [String: String] = [
          "Content-Type": contentType,
          "Content-Length": "\(data.count)",
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "private, max-age=3600",
        ]
        let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!
        urlSchemeTask.didReceive(response)
        urlSchemeTask.didReceive(data)
        urlSchemeTask.didFinish()
        return
      }
    }
    let notFound = HTTPURLResponse(url: url, statusCode: 404, httpVersion: "HTTP/1.1", headerFields: ["Content-Length": "0"])!
    urlSchemeTask.didReceive(notFound)
    urlSchemeTask.didFinish()
  }

  func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
    // Entries are served synchronously from random-access ZIP; nothing in flight to cancel.
  }

  private func mimeType(for path: String) -> String {
    let ext = (path as NSString).pathExtension.lowercased()
    switch ext {
    case "xhtml": return "application/xhtml+xml"
    case "html", "htm": return "text/html"
    case "css": return "text/css"
    case "xml", "opf", "ncx": return "application/xml"
    case "svg": return "image/svg+xml"
    case "png": return "image/png"
    case "jpg", "jpeg": return "image/jpeg"
    case "gif": return "image/gif"
    case "webp": return "image/webp"
    case "woff": return "font/woff"
    case "woff2": return "font/woff2"
    case "ttf": return "font/ttf"
    case "otf": return "font/otf"
    default: return "application/octet-stream"
    }
  }
}

private final class WeakMessageHandler: NSObject, WKScriptMessageHandler {
  weak var delegate: WKScriptMessageHandler?
  init(_ delegate: WKScriptMessageHandler) { self.delegate = delegate }
  func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
    delegate?.userContentController(userContentController, didReceive: message)
  }
}

/// Native iOS EPUB reader using WKWebView + WKURLSchemeHandler (`umeda-epub://`) backed by
/// random-access EpubZipArchive. Supports Apple-Books-style paginated swipe & continuous scroll,
/// typography controls, highlight syncing, tap-to-HUD, and fast background Swift full-book search.
final class UmedaEpubReaderView: ExpoView, WKScriptMessageHandler, WKNavigationDelegate {
  let onDocumentLoaded = EventDispatcher()
  let onLocationChanged = EventDispatcher()
  let onTap = EventDispatcher()
  let onScrollActivity = EventDispatcher()
  let onSelectionChanged = EventDispatcher()
  let onAnnotationTap = EventDispatcher()
  let onSearchResults = EventDispatcher()
  let onError = EventDispatcher()

  private let schemeHandler: EpubSchemeHandler
  private let webView: WKWebView
  private var archive: EpubZipArchive?
  private var loadedFilePath = ""
  private var initialLocation = ""
  private var layoutMode = "scrolled"
  private var readerTheme = "paper"
  private var fontFamily = "serif"
  private var fontSize: Double = 18
  private var lineHeight: Double = 1.75
  private var annotationsJson = "[]"
  private var lastGoToRequestId = -1
  private var lastSearchRequestId = -1
  private var lastClearSelectionId = -1
  private var webReady = false
  private var activeSearchWork: DispatchWorkItem?

  required init(appContext: AppContext? = nil) {
    let handler = EpubSchemeHandler(readerHtml: Self.readerShellHtml)
    self.schemeHandler = handler
    let config = WKWebViewConfiguration()
    config.setURLSchemeHandler(handler, forURLScheme: "umeda-epub")
    config.allowsInlineMediaPlayback = true
    let controller = WKUserContentController()
    config.userContentController = controller
    self.webView = WKWebView(frame: .zero, configuration: config)
    super.init(appContext: appContext)

    controller.add(WeakMessageHandler(self), name: "umedaEpub")
    webView.navigationDelegate = self
    webView.translatesAutoresizingMaskIntoConstraints = false
    webView.isOpaque = false
    webView.backgroundColor = .clear
    webView.scrollView.backgroundColor = .clear
    webView.scrollView.bounces = false
    webView.scrollView.contentInsetAdjustmentBehavior = .never
    addSubview(webView)
    NSLayoutConstraint.activate([
      webView.topAnchor.constraint(equalTo: topAnchor),
      webView.leadingAnchor.constraint(equalTo: leadingAnchor),
      webView.trailingAnchor.constraint(equalTo: trailingAnchor),
      webView.bottomAnchor.constraint(equalTo: bottomAnchor),
    ])
    applyBackgroundColor("paper")
    webView.load(URLRequest(url: URL(string: "umeda-epub://book/reader.html")!))
  }

  deinit {
    activeSearchWork?.cancel()
    webView.configuration.userContentController.removeScriptMessageHandler(forName: "umedaEpub")
  }

  // MARK: - Props

  func setFilePath(_ rawPath: String) {
    let clean = rawPath.hasPrefix("file://") ? (URL(string: rawPath)?.path ?? rawPath) : rawPath
    guard !clean.isEmpty, clean != loadedFilePath else { return }
    loadedFilePath = clean
    openArchive(atPath: clean)
  }

  func setInitialLocation(_ loc: String) {
    initialLocation = loc
  }

  func setLayoutMode(_ mode: String) {
    guard mode != layoutMode else { return }
    layoutMode = mode
    pushStyleConfig()
  }

  func setTheme(_ theme: String) {
    guard theme != readerTheme else { return }
    readerTheme = theme
    applyBackgroundColor(theme)
    pushStyleConfig()
  }

  func setFontFamily(_ family: String) {
    guard family != fontFamily else { return }
    fontFamily = family
    pushStyleConfig()
  }

  func setFontSize(_ size: Double) {
    let clamped = min(28, max(13, size))
    guard clamped != fontSize else { return }
    fontSize = clamped
    pushStyleConfig()
  }

  func setLineHeight(_ lh: Double) {
    let clamped = min(2.2, max(1.35, lh))
    guard clamped != lineHeight else { return }
    lineHeight = clamped
    pushStyleConfig()
  }

  func setAnnotationsJson(_ json: String) {
    guard json != annotationsJson else { return }
    annotationsJson = json
    pushAnnotations()
  }

  func applyGoTo(target: String, requestId: Int) {
    guard requestId != lastGoToRequestId, requestId > 0, !target.isEmpty else { return }
    lastGoToRequestId = requestId
    if let jsonStr = encodeJsonString(target) {
      evalJs("window.__umedaEpub?.goTo(\(jsonStr));")
    }
  }

  func applySearch(query: String, requestId: Int) {
    guard requestId != lastSearchRequestId, requestId > 0 else { return }
    lastSearchRequestId = requestId
    activeSearchWork?.cancel()
    guard let archive = self.archive else {
      onSearchResults(["requestId": requestId, "results": []])
      return
    }
    var work: DispatchWorkItem!
    work = DispatchWorkItem { [weak self] in
      let hits = archive.search(query: query, limit: 80)
      if work.isCancelled { return }
      let payload: [[String: Any]] = hits.map { hit in
        [
          "id": hit.id,
          "location": "chapter:\(hit.chapterIndex)",
          "positionLabel": hit.label,
          "excerpt": hit.excerpt,
          "chapterIndex": hit.chapterIndex,
        ]
      }
      DispatchQueue.main.async {
        self?.onSearchResults(["requestId": requestId, "results": payload])
      }
    }
    activeSearchWork = work
    DispatchQueue.global(qos: .userInitiated).async(execute: work)
  }

  func applyClearSelection(requestId: Int) {
    guard requestId != lastClearSelectionId, requestId > 0 else { return }
    lastClearSelectionId = requestId
    evalJs("window.getSelection()?.removeAllRanges();")
  }

  // MARK: - Archive Lifecycle

  private func openArchive(atPath path: String) {
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      do {
        let zip = try EpubZipArchive(url: URL(fileURLWithPath: path))
        guard let meta = zip.metadata, !meta.spine.isEmpty else {
          throw NSError(domain: "UmedaEpub", code: 422, userInfo: [NSLocalizedDescriptionKey: "EPUB_SPINE_EMPTY"])
        }
        DispatchQueue.main.async {
          guard let self, self.loadedFilePath == path else { return }
          self.archive = zip
          self.schemeHandler.setArchive(zip)
          let tocPayload: [[String: Any]] = meta.toc.map { item in
            [
              "id": item.id,
              "label": item.label,
              "target": item.href,
              "depth": item.depth,
            ]
          }
          self.onDocumentLoaded([
            "chapterCount": meta.spine.count,
            "title": meta.title ?? "",
            "author": meta.author ?? "",
            "toc": tocPayload,
          ])
          self.bootReaderIfReady()
        }
      } catch {
        DispatchQueue.main.async {
          self?.onError(["code": "EPUB_OPEN_FAILED", "message": error.localizedDescription])
        }
      }
    }
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    webReady = true
    bootReaderIfReady()
  }

  private func bootReaderIfReady() {
    guard webReady, let meta = archive?.metadata else { return }
    let spinePayload: [[String: Any]] = meta.spine.enumerated().map { idx, item in
      ["index": idx, "href": item.href, "fullPath": item.fullPath]
    }
    let tocPayload: [[String: Any]] = meta.toc.map { item in
      ["label": item.label, "href": item.href]
    }
    let configObj: [String: Any] = [
      "spine": spinePayload,
      "toc": tocPayload,
      "initialLocation": initialLocation,
      "layoutMode": layoutMode,
      "theme": readerTheme,
      "fontFamily": fontFamily,
      "fontSize": fontSize,
      "lineHeight": lineHeight,
    ]
    if let data = try? JSONSerialization.data(withJSONObject: configObj),
       let json = String(data: data, encoding: .utf8) {
      evalJs("window.__umedaEpub?.boot(\(json));")
      pushAnnotations()
    }
  }

  private func pushStyleConfig() {
    guard webReady else { return }
    let configObj: [String: Any] = [
      "layoutMode": layoutMode,
      "theme": readerTheme,
      "fontFamily": fontFamily,
      "fontSize": fontSize,
      "lineHeight": lineHeight,
    ]
    if let data = try? JSONSerialization.data(withJSONObject: configObj),
       let json = String(data: data, encoding: .utf8) {
      evalJs("window.__umedaEpub?.setStyle(\(json));")
    }
  }

  private func pushAnnotations() {
    guard webReady else { return }
    if let jsonStr = encodeJsonString(annotationsJson) {
      evalJs("window.__umedaEpub?.setAnnotations(\(jsonStr));")
    }
  }

  private func evalJs(_ js: String) {
    webView.evaluateJavaScript(js, completionHandler: nil)
  }

  private func encodeJsonString(_ value: String) -> String? {
    guard let data = try? JSONSerialization.data(withJSONObject: [value]),
          let arr = String(data: data, encoding: .utf8),
          arr.count >= 2 else { return nil }
    return String(arr.dropFirst().dropLast())
  }

  private func applyBackgroundColor(_ theme: String) {
    let color: UIColor
    switch theme {
    case "dark": color = UIColor(red: 0.078, green: 0.078, blue: 0.078, alpha: 1)
    case "sepia": color = UIColor(red: 0.957, green: 0.925, blue: 0.847, alpha: 1)
    case "white": color = .white
    default: color = UIColor(red: 0.965, green: 0.957, blue: 0.933, alpha: 1)
    }
    backgroundColor = color
    webView.backgroundColor = color
    webView.scrollView.backgroundColor = color
  }

  // MARK: - WKScriptMessageHandler

  func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
    guard let body = message.body as? [String: Any], let event = body["event"] as? String else { return }
    switch event {
    case "tap":
      onTap([:])
    case "scroll":
      onScrollActivity([:])
    case "location":
      onLocationChanged(body)
    case "selection":
      onSelectionChanged(body)
    case "annotationTap":
      if let id = body["annotationId"] as? String {
        onAnnotationTap(["annotationId": id])
      }
    case "error":
      let code = (body["code"] as? String) ?? "EPUB_RENDER_FAILED"
      let msg = (body["message"] as? String) ?? "Failed to load chapter"
      onError(["code": code, "message": msg])
    default:
      break
    }
  }

  // MARK: - Built-in Streaming EPUB Reader Shell

  private static let readerShellHtml: String = #"""
  <!doctype html>
  <html>
  <head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover">
  <style>
    :root {
      --bg: #F6F4EE;
      --fg: #1F1D1A;
      --muted: #6E6A63;
      --accent: #B85C38;
      --border: rgba(31,29,26,0.12);
      --font-family: "Songti SC", "STSong", Georgia, serif;
      --font-size: 18px;
      --line-height: 1.75;
    }
    html[data-theme="white"] { --bg: #FFFFFF; --fg: #141414; --muted: #666666; --border: rgba(0,0,0,0.1); }
    html[data-theme="sepia"] { --bg: #F4ECD8; --fg: #3B2E1E; --muted: #786652; --border: rgba(59,46,30,0.14); }
    html[data-theme="dark"]  { --bg: #141414; --fg: #E6E2DA; --muted: #99938A; --border: rgba(255,255,255,0.14); }
    * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    html, body {
      margin: 0; padding: 0; width: 100%; height: 100%;
      background: var(--bg); color: var(--fg);
      font-family: var(--font-family);
      font-size: var(--font-size);
      line-height: var(--line-height);
      overflow: hidden;
      -webkit-font-smoothing: antialiased;
    }
    #viewport {
      width: 100%; height: 100%;
      position: relative;
      overflow-y: auto; overflow-x: hidden;
      -webkit-overflow-scrolling: touch;
      padding: 18px 22px 48px;
    }
    html[data-layout="paginated"] #viewport {
      overflow: hidden;
      padding: 0;
    }
    #stream {
      max-width: 720px;
      margin: 0 auto;
    }
    html[data-layout="paginated"] #stream {
      max-width: none;
      margin: 0;
      height: 100%;
    }
    .epub-chapter {
      word-break: break-word;
      overflow-wrap: break-word;
      text-align: justify;
    }
    html[data-layout="scrolled"] .epub-chapter + .epub-chapter {
      margin-top: 32px;
      padding-top: 28px;
      border-top: 1px solid var(--border);
    }
    html[data-layout="paginated"] .epub-chapter {
      height: 100%;
      padding: 12px 24px 16px;
      column-fill: auto;
      column-gap: 48px;
      transition: transform 0.24s cubic-bezier(0.22, 1, 0.36, 1);
      will-change: transform;
    }
    .epub-chapter img, .epub-chapter svg {
      max-width: 100% !important;
      height: auto !important;
      max-height: 76vh !important;
      display: block;
      margin: 12px auto;
      break-inside: avoid;
    }
    .epub-chapter p { margin: 0 0 0.85em; }
    .epub-chapter h1, .epub-chapter h2, .epub-chapter h3 {
      line-height: 1.35;
      margin: 1.2em 0 0.55em;
      break-after: avoid;
    }
    .epub-chapter a { color: var(--accent); text-decoration: none; }
    .epub-chapter pre, .epub-chapter code {
      font-family: Menlo, monospace;
      font-size: 0.88em;
      white-space: pre-wrap;
    }
    mark.umeda-hl {
      border-radius: 3px; padding: 1px 0; color: inherit; cursor: pointer;
    }
    mark.umeda-hl.is-yellow { background: rgba(255, 220, 80, 0.42); }
    mark.umeda-hl.is-red    { background: rgba(215, 25, 32, 0.28); }
    mark.umeda-hl.is-blue   { background: rgba(56, 132, 255, 0.28); }
    mark.umeda-hl.is-green  { background: rgba(42, 166, 101, 0.28); }
  </style>
  </head>
  <body>
    <div id="viewport">
      <div id="stream"></div>
    </div>
    <script>
    (function() {
      const post = (payload) => window.webkit?.messageHandlers?.umedaEpub?.postMessage(payload);
      const viewport = document.getElementById('viewport');
      const streamEl = document.getElementById('stream');

      const FONTS = {
        sans: '-apple-system, "PingFang SC", "Helvetica Neue", sans-serif',
        serif: '"Songti SC", "STSong", "Noto Serif CJK SC", Georgia, serif',
        hei: '"PingFang SC", "Hiragino Sans GB", -apple-system, sans-serif'
      };

      const MAX_MOUNTED_CHAPTERS = 9;
      let spine = [];
      let toc = [];
      let annotations = [];
      let chapterIndex = 0;
      let scrollRatioInChapter = 0;
      let pageIndex = 0;
      let pageCount = 1;
      let layoutMode = 'scrolled';
      let streamGen = 0;
      let booted = false;

      // Windowed mounted chapters: Map<number, { sectionEl: HTMLElement, styleEls: HTMLStyleElement[] }>
      const mounted = new Map();
      let minMounted = -1;
      let maxMounted = -1;
      let loadingNext = false;
      let loadingPrev = false;

      function applyStyle(cfg) {
        const prevLayout = layoutMode;
        if (cfg.layoutMode) layoutMode = cfg.layoutMode;
        document.documentElement.dataset.layout = layoutMode;
        if (cfg.theme) document.documentElement.dataset.theme = cfg.theme;
        if (cfg.fontFamily) document.documentElement.style.setProperty('--font-family', FONTS[cfg.fontFamily] || FONTS.serif);
        if (cfg.fontSize) document.documentElement.style.setProperty('--font-size', cfg.fontSize + 'px');
        if (cfg.lineHeight) document.documentElement.style.setProperty('--line-height', String(cfg.lineHeight));
        if (booted && spine.length && prevLayout !== layoutMode) {
          if (layoutMode === 'scrolled') {
            void openScrolledAt(chapterIndex, { ratio: 0 });
          } else {
            void openPaginatedAt(chapterIndex, { page: 0 });
          }
          return;
        }
        requestAnimationFrame(() => {
          if (layoutMode === 'paginated') {
            recomputePages(false);
          } else {
            void ensureWindowAroundScroll();
          }
          emitLocation();
        });
      }

      function resolveEntryPath(baseFullPath, rel) {
        if (!rel || /^([a-z][a-z0-9+.-]*:|#|\/)/i.test(rel)) return rel;
        const baseParts = baseFullPath.split('/').slice(0, -1);
        for (const seg of rel.split('/')) {
          if (!seg || seg === '.') continue;
          if (seg === '..') baseParts.pop();
          else baseParts.push(seg);
        }
        return 'umeda-epub://book/entry/' + baseParts.map(encodeURIComponent).join('/');
      }

      function chapterTitleFor(idx) {
        const item = spine[idx];
        if (!item) return '';
        const match = toc.find(t => (t.href || '').split('#')[0] === item.fullPath || (t.href || '').split('#')[0] === item.href);
        return match ? match.label : ('第 ' + (idx + 1) + ' 章');
      }

      // Scope book chapter CSS to a specific chapter section so multiple chapters mounted
      // concurrently never pollute each other or override the reader's typography/theme.
      function scopeChapterCss(rawCss, scope) {
        const cleaned = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');
        let out = '';
        let i = 0;
        const len = cleaned.length;
        function processBlock(stopAtClose) {
          while (i < len) {
            while (i < len && /\s/.test(cleaned[i])) { out += cleaned[i++]; }
            if (i >= len) break;
            if (stopAtClose && cleaned[i] === '}') { out += cleaned[i++]; return; }
            const open = cleaned.indexOf('{', i);
            const semi = cleaned.indexOf(';', i);
            const close = cleaned.indexOf('}', i);
            if (stopAtClose && close !== -1 && (open === -1 || close < open) && (semi === -1 || close < semi)) {
              out += cleaned.slice(i, close + 1);
              i = close + 1;
              return;
            }
            if (semi !== -1 && (open === -1 || semi < open)) {
              out += cleaned.slice(i, semi + 1);
              i = semi + 1;
              continue;
            }
            if (open === -1) { out += cleaned.slice(i); i = len; break; }
            const prelude = cleaned.slice(i, open).trim();
            i = open + 1;
            if (/^@(?:media|supports|layer|container)\b/i.test(prelude)) {
              out += prelude + ' {';
              processBlock(true);
              continue;
            }
            if (prelude.startsWith('@')) {
              out += prelude + ' {';
              let depth = 1;
              const start = i;
              while (i < len && depth > 0) {
                if (cleaned[i] === '{') depth++;
                else if (cleaned[i] === '}') depth--;
                i++;
              }
              out += cleaned.slice(start, i);
              continue;
            }
            const bodyClose = cleaned.indexOf('}', i);
            if (bodyClose === -1) { i = len; break; }
            const body = cleaned.slice(i, bodyClose);
            i = bodyClose + 1;
            const scoped = prelude.split(',').map((sel) => {
              const s = sel.trim();
              if (!s) return '';
              if (/^(?:html|body|:root)\b/i.test(s)) {
                return s.replace(/^(?:html|body|:root)\b/i, scope);
              }
              return scope + ' ' + s;
            }).filter(Boolean).join(', ');
            if (scoped) out += scoped + ' {' + body + '}\n';
          }
        }
        processBlock(false);
        return out + '\n' + scope + ' { background: transparent !important; color: var(--fg) !important; font-family: var(--font-family) !important; font-size: var(--font-size) !important; line-height: var(--line-height) !important; }';
      }

      async function fetchChapterData(index, gen) {
        const item = spine[index];
        if (!item) return null;
        const url = 'umeda-epub://book/entry/' + item.fullPath.split('/').map(encodeURIComponent).join('/');
        const res = await fetch(url);
        if (!res.ok) throw new Error('HTTP_' + res.status);
        const raw = await res.text();
        if (gen !== streamGen) return null;

        const parser = new DOMParser();
        let doc = parser.parseFromString(raw, 'application/xhtml+xml');
        if (doc.querySelector('parsererror') || !doc.body) {
          doc = parser.parseFromString(raw, 'text/html');
        }
        for (const el of doc.querySelectorAll('script')) el.remove();
        for (const img of doc.querySelectorAll('img[src]')) {
          img.setAttribute('src', resolveEntryPath(item.fullPath, img.getAttribute('src')));
        }
        for (const img of doc.querySelectorAll('image')) {
          const href = img.getAttribute('xlink:href') || img.getAttribute('href');
          if (href) {
            const resolved = resolveEntryPath(item.fullPath, href);
            img.setAttribute('href', resolved);
            img.setAttribute('xlink:href', resolved);
          }
        }
        for (const a of doc.querySelectorAll('a[href]')) {
          const href = a.getAttribute('href') || '';
          if (!/^https?:/i.test(href) && !href.startsWith('#')) {
            a.dataset.epubHref = href;
          }
        }

        const rawCssParts = [];
        for (const styleEl of doc.querySelectorAll('style')) {
          if (styleEl.textContent) rawCssParts.push(styleEl.textContent);
        }
        const linkHrefs = [...doc.querySelectorAll('link[rel~="stylesheet"][href]')].map(l => l.getAttribute('href')).filter(Boolean);
        for (const href of linkHrefs) {
          const cssUrl = resolveEntryPath(item.fullPath, href);
          if (!cssUrl || !cssUrl.startsWith('umeda-epub://')) continue;
          try {
            const cssRes = await fetch(cssUrl);
            if (gen !== streamGen) return null;
            if (cssRes.ok) {
              const cssText = await cssRes.text();
              const cssEntryPath = decodeURIComponent(cssUrl.slice('umeda-epub://book/entry/'.length));
              rawCssParts.push(cssText.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (full, q, rawRef) => {
                const t = rawRef.trim();
                if (!t || /^(?:data:|blob:|https?:|umeda-epub:|#)/i.test(t)) return full;
                return 'url(' + q + resolveEntryPath(cssEntryPath, t) + q + ')';
              }));
            }
          } catch {}
        }
        if (gen !== streamGen) return null;

        return {
          html: doc.body ? doc.body.innerHTML : raw,
          rawCssParts,
        };
      }

      function clearMounted() {
        for (const entry of mounted.values()) {
          for (const s of entry.styleEls) s.remove();
          entry.sectionEl.remove();
        }
        mounted.clear();
        minMounted = -1;
        maxMounted = -1;
        streamEl.innerHTML = '';
      }

      function unmountChapter(index) {
        const entry = mounted.get(index);
        if (!entry) return;
        for (const s of entry.styleEls) s.remove();
        entry.sectionEl.remove();
        mounted.delete(index);
      }

      function buildChapterNode(index, data) {
        const sec = document.createElement('section');
        sec.className = 'epub-chapter';
        sec.dataset.chapter = String(index);
        sec.innerHTML = data.html;
        const scope = 'section.epub-chapter[data-chapter="' + index + '"]';
        const styleEls = [];
        for (const css of data.rawCssParts) {
          const el = document.createElement('style');
          el.dataset.chapterStyle = String(index);
          el.textContent = scopeChapterCss(css, scope);
          document.head.appendChild(el);
          styleEls.push(el);
        }
        applyHighlightsInSection(sec, index);
        return { sectionEl: sec, styleEls };
      }

      function recomputeBounds() {
        if (!mounted.size) { minMounted = -1; maxMounted = -1; return; }
        let lo = Infinity, hi = -Infinity;
        for (const k of mounted.keys()) {
          if (k < lo) lo = k;
          if (k > hi) hi = k;
        }
        minMounted = lo;
        maxMounted = hi;
      }

      function activePaginatedSection() {
        return mounted.get(chapterIndex)?.sectionEl || null;
      }

      function recomputePages(snapEnd) {
        const sec = activePaginatedSection();
        if (!sec) return;
        if (layoutMode !== 'paginated') {
          sec.style.columnWidth = '';
          sec.style.width = '';
          sec.style.transform = '';
          pageCount = 1;
          pageIndex = 0;
          return;
        }
        const vw = Math.max(200, viewport.clientWidth);
        const colW = vw - 48;
        sec.style.columnWidth = colW + 'px';
        sec.style.width = vw + 'px';
        sec.style.transform = 'translateX(0px)';
        const stride = colW + 48;
        const totalW = Math.max(vw, sec.scrollWidth);
        pageCount = Math.max(1, Math.round((totalW + 48) / stride));
        if (snapEnd) pageIndex = pageCount - 1;
        else pageIndex = Math.max(0, Math.min(pageCount - 1, pageIndex));
        sec.style.transform = 'translateX(' + (-pageIndex * stride) + 'px)';
      }

      function setPage(nextPage) {
        if (layoutMode !== 'paginated') return;
        const sec = activePaginatedSection();
        if (!sec) return;
        const vw = Math.max(200, viewport.clientWidth);
        const stride = (vw - 48) + 48;
        if (nextPage < 0) {
          if (chapterIndex > 0) void openPaginatedAt(chapterIndex - 1, { snapEnd: true });
          return;
        }
        if (nextPage >= pageCount) {
          if (chapterIndex < spine.length - 1) void openPaginatedAt(chapterIndex + 1, { snapEnd: false });
          return;
        }
        pageIndex = nextPage;
        sec.style.transform = 'translateX(' + (-pageIndex * stride) + 'px)';
        post({ event: 'scroll' });
        emitLocation();
      }

      function detectActiveScrolledChapter() {
        const sections = streamEl.querySelectorAll('section.epub-chapter');
        if (!sections.length) return;
        const probeY = viewport.scrollTop + 44;
        let chosen = sections[0];
        for (const sec of sections) {
          if (sec.offsetTop <= probeY) chosen = sec;
          else break;
        }
        const idx = Number(chosen.dataset.chapter);
        if (Number.isFinite(idx)) chapterIndex = idx;
        const h = Math.max(1, chosen.offsetHeight);
        scrollRatioInChapter = Math.max(0, Math.min(0.999, (viewport.scrollTop - chosen.offsetTop) / h));
      }

      function emitLocation() {
        if (!spine.length) return;
        if (layoutMode === 'scrolled') detectActiveScrolledChapter();
        const subProgress = layoutMode === 'paginated'
          ? (pageCount > 1 ? pageIndex / pageCount : 0)
          : scrollRatioInChapter;
        const progress = Math.max(0, Math.min(1, (chapterIndex + subProgress) / Math.max(1, spine.length)));
        const loc = layoutMode === 'paginated'
          ? ('chapter:' + chapterIndex + ':p' + pageIndex)
          : ('chapter:' + chapterIndex + ':r' + scrollRatioInChapter.toFixed(4));
        const label = layoutMode === 'paginated'
          ? (chapterTitleFor(chapterIndex) + ' · ' + (pageIndex + 1) + '/' + pageCount)
          : chapterTitleFor(chapterIndex);
        post({
          event: 'location',
          location: loc,
          chapterIndex,
          chapterCount: spine.length,
          chapterTitle: chapterTitleFor(chapterIndex),
          pageInChapter: pageIndex + 1,
          pagesInChapter: pageCount,
          progress,
          positionLabel: label,
        });
      }

      function applyHighlightsInSection(sectionEl, targetChapterIdx) {
        for (const mark of [...sectionEl.querySelectorAll('mark.umeda-hl')]) {
          const parent = mark.parentNode;
          if (!parent) continue;
          while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
          parent.removeChild(mark);
          parent.normalize();
        }
        if (!annotations.length) return;
        for (const ann of annotations) {
          if (!ann || ann.anchor?.format !== 'epub') continue;
          const quote = (ann.anchor.quote || ann.text || '').trim();
          if (quote.length < 2) continue;
          const cfi = ann.anchor.cfiRange || '';
          const m = /^chapter:(\d+)/.exec(cfi);
          if (m && Number(m[1]) !== targetChapterIdx) continue;
          wrapFirstMatch(sectionEl, quote, ann.id, ann.color || 'yellow');
        }
      }

      function applyAllHighlights() {
        for (const [idx, entry] of mounted.entries()) {
          applyHighlightsInSection(entry.sectionEl, idx);
        }
      }

      function wrapFirstMatch(root, quote, id, color) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
          const text = node.nodeValue || '';
          const idx = text.indexOf(quote);
          if (idx >= 0) {
            const range = document.createRange();
            range.setStart(node, idx);
            range.setEnd(node, idx + quote.length);
            const mark = document.createElement('mark');
            mark.className = 'umeda-hl is-' + color;
            mark.dataset.annotationId = id;
            try { range.surroundContents(mark); } catch {}
            return true;
          }
        }
        return false;
      }

      function trimDistantChapters() {
        if (layoutMode !== 'scrolled' || mounted.size <= MAX_MOUNTED_CHAPTERS) return;
        const vh = Math.max(300, viewport.clientHeight);
        // Prefer trimming chapters farthest from current reading chapter and well outside viewport.
        while (mounted.size > MAX_MOUNTED_CHAPTERS) {
          const distTop = chapterIndex - minMounted;
          const distBottom = maxMounted - chapterIndex;
          if (distTop >= distBottom && minMounted < chapterIndex - 2) {
            const topEntry = mounted.get(minMounted);
            if (!topEntry) break;
            const bottomOfTop = topEntry.sectionEl.offsetTop + topEntry.sectionEl.offsetHeight;
            if (bottomOfTop >= viewport.scrollTop - vh) break;
            const beforeHeight = viewport.scrollHeight;
            const beforeTop = viewport.scrollTop;
            unmountChapter(minMounted);
            recomputeBounds();
            const delta = beforeHeight - viewport.scrollHeight;
            if (delta > 0) viewport.scrollTop = Math.max(0, beforeTop - delta);
          } else if (maxMounted > chapterIndex + 2) {
            const bottomEntry = mounted.get(maxMounted);
            if (!bottomEntry) break;
            if (bottomEntry.sectionEl.offsetTop <= viewport.scrollTop + vh * 2) break;
            unmountChapter(maxMounted);
            recomputeBounds();
          } else {
            break;
          }
        }
      }

      async function appendNextChapter(gen) {
        if (loadingNext || layoutMode !== 'scrolled' || maxMounted < 0 || maxMounted >= spine.length - 1) return false;
        const nextIdx = maxMounted + 1;
        if (mounted.has(nextIdx)) return false;
        loadingNext = true;
        try {
          const data = await fetchChapterData(nextIdx, gen);
          if (!data || gen !== streamGen || layoutMode !== 'scrolled' || mounted.has(nextIdx)) return false;
          const node = buildChapterNode(nextIdx, data);
          streamEl.appendChild(node.sectionEl);
          mounted.set(nextIdx, node);
          recomputeBounds();
          trimDistantChapters();
          return true;
        } catch {
          return false;
        } finally {
          loadingNext = false;
        }
      }

      async function prependPrevChapter(gen) {
        if (loadingPrev || layoutMode !== 'scrolled' || minMounted <= 0) return false;
        const prevIdx = minMounted - 1;
        if (mounted.has(prevIdx)) return false;
        loadingPrev = true;
        try {
          const data = await fetchChapterData(prevIdx, gen);
          if (!data || gen !== streamGen || layoutMode !== 'scrolled' || mounted.has(prevIdx)) return false;
          const node = buildChapterNode(prevIdx, data);
          const beforeHeight = viewport.scrollHeight;
          const beforeTop = viewport.scrollTop;
          streamEl.insertBefore(node.sectionEl, streamEl.firstChild);
          mounted.set(prevIdx, node);
          recomputeBounds();
          const addedHeight = viewport.scrollHeight - beforeHeight;
          if (addedHeight > 0) {
            viewport.scrollTop = beforeTop + addedHeight;
          }
          trimDistantChapters();
          return true;
        } catch {
          return false;
        } finally {
          loadingPrev = false;
        }
      }

      async function ensureWindowAroundScroll() {
        if (layoutMode !== 'scrolled' || !mounted.size) return;
        const gen = streamGen;
        const vh = Math.max(400, viewport.clientHeight);
        // Fill forward until comfortable 1.5-screen buffer exists below fold (up to 4 chapters per pass).
        for (let step = 0; step < 4; step++) {
          if (gen !== streamGen) return;
          const remainingBottom = viewport.scrollHeight - (viewport.scrollTop + vh);
          if (remainingBottom < vh * 1.5 && maxMounted < spine.length - 1) {
            const added = await appendNextChapter(gen);
            if (!added) break;
          } else {
            break;
          }
        }
        // Fill backward when scrolled near the top of the mounted window.
        if (gen === streamGen && viewport.scrollTop < vh * 1.1 && minMounted > 0) {
          await prependPrevChapter(gen);
        }
      }

      async function openScrolledAt(index, opts = {}) {
        const clamped = Math.max(0, Math.min(spine.length - 1, index));
        const gen = ++streamGen;
        chapterIndex = clamped;
        scrollRatioInChapter = opts.ratio || 0;
        clearMounted();
        try {
          const data = await fetchChapterData(clamped, gen);
          if (!data || gen !== streamGen) return;
          const node = buildChapterNode(clamped, data);
          streamEl.appendChild(node.sectionEl);
          mounted.set(clamped, node);
          recomputeBounds();
          if (opts.anchorId) {
            const target = node.sectionEl.querySelector('#' + CSS.escape(opts.anchorId));
            if (target) target.scrollIntoView();
            else viewport.scrollTop = 0;
          } else if (opts.ratio && opts.ratio > 0) {
            viewport.scrollTop = Math.round(node.sectionEl.offsetHeight * Math.min(0.98, opts.ratio));
          } else {
            viewport.scrollTop = 0;
          }
          await ensureWindowAroundScroll();
          requestAnimationFrame(() => {
            if (gen === streamGen) emitLocation();
          });
        } catch (err) {
          if (gen === streamGen) {
            post({ event: 'error', code: 'EPUB_CHAPTER_LOAD_FAILED', message: String(err && err.message || err) });
          }
        }
      }

      async function openPaginatedAt(index, opts = {}) {
        const clamped = Math.max(0, Math.min(spine.length - 1, index));
        const gen = ++streamGen;
        chapterIndex = clamped;
        pageIndex = opts.page || 0;
        clearMounted();
        try {
          const data = await fetchChapterData(clamped, gen);
          if (!data || gen !== streamGen) return;
          const node = buildChapterNode(clamped, data);
          streamEl.appendChild(node.sectionEl);
          mounted.set(clamped, node);
          recomputeBounds();
          viewport.scrollTop = 0;
          requestAnimationFrame(() => {
            if (gen !== streamGen) return;
            recomputePages(Boolean(opts.snapEnd));
            emitLocation();
          });
        } catch (err) {
          if (gen === streamGen) {
            post({ event: 'error', code: 'EPUB_CHAPTER_LOAD_FAILED', message: String(err && err.message || err) });
          }
        }
      }

      function resolveTarget(target) {
        if (!target) return null;
        if (target.startsWith('chapter:')) {
          const parts = target.split(':');
          const idx = Number(parts[1]);
          let page = 0;
          let ratio = 0;
          if (parts[2]?.startsWith('p')) page = Number(parts[2].slice(1)) || 0;
          else if (parts[2]?.startsWith('r')) ratio = Math.max(0, Math.min(0.99, Number(parts[2].slice(1)) || 0));
          if (Number.isFinite(idx)) return { index: idx, page, ratio };
        }
        const [rawFile, anchorId] = target.split('#');
        const idx = spine.findIndex(s => s.fullPath === rawFile || s.href === rawFile || s.fullPath.endsWith('/' + rawFile));
        if (idx >= 0) return { index: idx, page: 0, ratio: 0, anchorId };
        return null;
      }

      function navigateToResolved(resolved) {
        if (!resolved) return;
        if (layoutMode === 'paginated') {
          void openPaginatedAt(resolved.index, resolved);
        } else {
          // If target chapter is already mounted and no anchor reload is required, jump smoothly in place.
          const existing = mounted.get(resolved.index);
          if (existing) {
            if (resolved.anchorId) {
              const target = existing.sectionEl.querySelector('#' + CSS.escape(resolved.anchorId));
              if (target) { target.scrollIntoView(); emitLocation(); return; }
            }
            viewport.scrollTop = existing.sectionEl.offsetTop + Math.round(existing.sectionEl.offsetHeight * (resolved.ratio || 0));
            emitLocation();
            void ensureWindowAroundScroll();
            return;
          }
          void openScrolledAt(resolved.index, resolved);
        }
      }

      // Touch gestures: clean tap toggles HUD; paginated mode also supports left/right swipe & edge tap.
      let touchStartX = 0, touchStartY = 0, touchStartAt = 0, touchMoved = false;
      viewport.addEventListener('touchstart', (e) => {
        if (e.touches.length !== 1) return;
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
        touchStartAt = Date.now();
        touchMoved = false;
      }, { passive: true });
      viewport.addEventListener('touchmove', (e) => {
        if (e.touches.length !== 1) return;
        const dx = e.touches[0].clientX - touchStartX;
        const dy = e.touches[0].clientY - touchStartY;
        if (Math.hypot(dx, dy) > 10) touchMoved = true;
      }, { passive: true });
      viewport.addEventListener('touchend', (e) => {
        if (!e.changedTouches.length) return;
        const dx = e.changedTouches[0].clientX - touchStartX;
        const dy = e.changedTouches[0].clientY - touchStartY;
        const elapsed = Date.now() - touchStartAt;
        const sel = (window.getSelection()?.toString() || '').trim();
        if (sel) return;

        if (layoutMode === 'paginated' && Math.abs(dx) > 42 && Math.abs(dx) > Math.abs(dy) * 1.4) {
          if (dx < 0) setPage(pageIndex + 1);
          else setPage(pageIndex - 1);
          return;
        }
        if (!touchMoved && elapsed < 420) {
          const targetEl = e.target;
          const hl = targetEl?.closest?.('mark.umeda-hl');
          if (hl?.dataset?.annotationId) {
            post({ event: 'annotationTap', annotationId: hl.dataset.annotationId });
            return;
          }
          const link = targetEl?.closest?.('a');
          if (link?.dataset?.epubHref) {
            const resolved = resolveTarget(link.dataset.epubHref);
            if (resolved) { e.preventDefault(); navigateToResolved(resolved); return; }
          }
          if (targetEl?.closest?.('button')) return;
          const w = viewport.clientWidth;
          const x = e.changedTouches[0].clientX;
          if (layoutMode === 'paginated' && x < w * 0.22) { setPage(pageIndex - 1); return; }
          if (layoutMode === 'paginated' && x > w * 0.78) { setPage(pageIndex + 1); return; }
          post({ event: 'tap' });
        }
      }, { passive: true });

      let scrollTick = 0;
      let scrollEndTimer = null;
      viewport.addEventListener('scroll', () => {
        if (layoutMode !== 'scrolled') return;
        const now = Date.now();
        if (now - scrollTick > 140) {
          scrollTick = now;
          post({ event: 'scroll' });
          emitLocation();
          void ensureWindowAroundScroll();
        }
        clearTimeout(scrollEndTimer);
        scrollEndTimer = setTimeout(() => {
          emitLocation();
          void ensureWindowAroundScroll();
        }, 180);
      }, { passive: true });

      let selTimer = null;
      document.addEventListener('selectionchange', () => {
        clearTimeout(selTimer);
        selTimer = setTimeout(() => {
          const selObj = window.getSelection();
          const text = (selObj?.toString() || '').replace(/\s+/g, ' ').trim();
          if (!text) { post({ event: 'selection', text: '' }); return; }
          const anchorEl = selObj?.anchorNode?.nodeType === 1
            ? selObj.anchorNode
            : selObj?.anchorNode?.parentElement;
          const sec = anchorEl?.closest?.('section.epub-chapter');
          const selChap = sec ? Number(sec.dataset.chapter) : chapterIndex;
          const effectiveChap = Number.isFinite(selChap) ? selChap : chapterIndex;
          const loc = layoutMode === 'paginated'
            ? ('chapter:' + effectiveChap + ':p' + pageIndex)
            : ('chapter:' + effectiveChap + ':r' + scrollRatioInChapter.toFixed(4));
          post({
            event: 'selection',
            text,
            location: loc,
            cfiRange: 'chapter:' + effectiveChap + ':' + text.slice(0, 32),
            positionLabel: chapterTitleFor(effectiveChap),
          });
        }, 160);
      });

      window.addEventListener('resize', () => {
        if (layoutMode === 'paginated') recomputePages(false);
        else void ensureWindowAroundScroll();
      });

      window.__umedaEpub = {
        boot(cfg) {
          spine = cfg.spine || [];
          toc = cfg.toc || [];
          booted = true;
          if (cfg.layoutMode) layoutMode = cfg.layoutMode;
          document.documentElement.dataset.layout = layoutMode;
          if (cfg.theme) document.documentElement.dataset.theme = cfg.theme;
          if (cfg.fontFamily) document.documentElement.style.setProperty('--font-family', FONTS[cfg.fontFamily] || FONTS.serif);
          if (cfg.fontSize) document.documentElement.style.setProperty('--font-size', cfg.fontSize + 'px');
          if (cfg.lineHeight) document.documentElement.style.setProperty('--line-height', String(cfg.lineHeight));
          const resolved = resolveTarget(cfg.initialLocation) || { index: 0, page: 0, ratio: 0 };
          navigateToResolved(resolved);
        },
        setStyle(cfg) { applyStyle(cfg); },
        setAnnotations(rawJson) {
          try { annotations = JSON.parse(rawJson || '[]'); } catch { annotations = []; }
          applyAllHighlights();
        },
        goTo(target) {
          navigateToResolved(resolveTarget(target));
        },
      };
    })();
    </script>
  </body>
  </html>
  """#
}
