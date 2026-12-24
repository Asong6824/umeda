import ExpoModulesCore
import PDFKit
import UIKit

/// Thread-safe visual appearance registry keyed by PDFDocument identity so custom PDFPage
/// rendering stays synchronized with active Umeda reader theme without private CAFilter APIs.
private final class UmedaPdfThemeRegistry {
  struct Config {
    var theme: String
    var showContinuousDivider: Bool
  }

  private static let lock = NSLock()
  private static var configs: [ObjectIdentifier: Config] = [:]

  static func set(theme: String, showContinuousDivider: Bool, for doc: PDFDocument) {
    lock.lock()
    configs[ObjectIdentifier(doc)] = Config(theme: theme, showContinuousDivider: showContinuousDivider)
    lock.unlock()
  }

  static func config(for doc: PDFDocument) -> Config {
    lock.lock()
    let value = configs[ObjectIdentifier(doc)] ?? Config(theme: "paper", showContinuousDivider: true)
    lock.unlock()
    return value
  }

  static func remove(for doc: PDFDocument) {
    lock.lock()
    configs.removeValue(forKey: ObjectIdentifier(doc))
    lock.unlock()
  }
}

/// Custom PDFPage applying gentle warm-paper multiply tint (paper/sepia) or soft dark inversion,
/// while preserving 100% original vector colors in `white` theme and crisp native PDFKit tiling.
private final class UmedaTintedPdfPage: PDFPage {
  override func draw(with box: PDFDisplayBox, to context: CGContext) {
    super.draw(with: box, to: context)
    guard let doc = document else { return }
    let cfg = UmedaPdfThemeRegistry.config(for: doc)
    let pageRect = bounds(for: box)

    switch cfg.theme {
    case "paper":
      context.saveGState()
      context.setBlendMode(.multiply)
      context.setFillColor(UIColor(red: 0.965, green: 0.957, blue: 0.933, alpha: 1).cgColor) // #F6F4EE
      context.fill(pageRect)
      context.restoreGState()
    case "sepia":
      context.saveGState()
      context.setBlendMode(.multiply)
      context.setFillColor(UIColor(red: 0.957, green: 0.925, blue: 0.847, alpha: 1).cgColor) // #F4ECD8
      context.fill(pageRect)
      context.restoreGState()
    case "dark":
      context.saveGState()
      context.setBlendMode(.difference)
      context.setFillColor(UIColor(red: 0.922, green: 0.922, blue: 0.922, alpha: 1).cgColor) // #FFFFFF -> #141414
      context.fill(pageRect)
      context.restoreGState()
    default:
      // "white" -> untouched original PDF colors
      break
    }

    // Subtle hairline separator between consecutive pages in vertical continuous scroll.
    if cfg.showContinuousDivider {
      let pageIndex = doc.index(for: self)
      if pageIndex >= 0 && pageIndex < doc.pageCount - 1 {
        let hairlineColor: UIColor = cfg.theme == "dark"
          ? UIColor(white: 1.0, alpha: 0.12)
          : UIColor(white: 0.0, alpha: 0.08)
        let thickness: CGFloat = max(0.75, pageRect.height * 0.001)
        context.saveGState()
        context.setBlendMode(.normal)
        context.setFillColor(hairlineColor.cgColor)
        switch rotation % 360 {
        case 180:
          context.fill(CGRect(x: pageRect.minX, y: pageRect.maxY - thickness, width: pageRect.width, height: thickness))
        case 90:
          context.fill(CGRect(x: pageRect.maxX - thickness, y: pageRect.minY, width: thickness, height: pageRect.height))
        case 270:
          context.fill(CGRect(x: pageRect.minX, y: pageRect.minY, width: thickness, height: pageRect.height))
        default:
          context.fill(CGRect(x: pageRect.minX, y: pageRect.minY, width: pageRect.width, height: thickness))
        }
        context.restoreGState()
      }
    }
  }
}

/// Native iOS PDFKit reader view for Umeda.
/// Uses OS mmap via PDFDocument(url:) for instant <50ms opening of 200 MB PDFs,
/// vector rendering at any zoom level, native text selection, and normalized [0..1]
/// top-left highlight anchors 100% compatible with Desktop pdf.js.
final class UmedaPdfReaderView: ExpoView, UIGestureRecognizerDelegate, UIScrollViewDelegate, PDFDocumentDelegate {
  let onDocumentLoaded = EventDispatcher()
  let onPageChanged = EventDispatcher()
  let onTap = EventDispatcher()
  let onScrollActivity = EventDispatcher()
  let onSelectionChanged = EventDispatcher()
  let onAnnotationTap = EventDispatcher()
  let onSearchResults = EventDispatcher()
  let onError = EventDispatcher()

  private let pdfView = PDFView()
  private var loadedFilePath = ""
  private var pendingInitialPage = 1
  private var currentDisplayMode = "continuous"
  private var currentTheme = "paper"
  private var currentAnnotationsJson = "[]"
  private var lastGoToRequestId = -1
  private var lastSearchRequestId = -1
  private var lastClearSelectionId = -1
  private var managedAnnotations: [PDFAnnotation] = []
  private var annotationIdByObject: [ObjectIdentifier: String] = [:]
  private var lastReportedPage = -1
  private var lastReportedZoomed = false
  private var activeSearchWork: DispatchWorkItem?
  private var selectionDebounce: DispatchWorkItem?
  private weak var observedScrollView: UIScrollView?
  private var scrollObservation: NSKeyValueObservation?
  private var lastScrollEmitTime: TimeInterval = 0

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clipsToBounds = true
    pdfView.translatesAutoresizingMaskIntoConstraints = false
    pdfView.autoScales = true
    pdfView.displayDirection = .vertical
    pdfView.displayMode = .singlePageContinuous
    pdfView.displaysPageBreaks = false
    pdfView.pageShadowsEnabled = false
    pdfView.pageBreakMargins = .zero
    pdfView.interpolationQuality = .high
    addSubview(pdfView)
    NSLayoutConstraint.activate([
      pdfView.topAnchor.constraint(equalTo: topAnchor),
      pdfView.leadingAnchor.constraint(equalTo: leadingAnchor),
      pdfView.trailingAnchor.constraint(equalTo: trailingAnchor),
      pdfView.bottomAnchor.constraint(equalTo: bottomAnchor),
    ])

    let tap = UITapGestureRecognizer(target: self, action: #selector(handleTap(_:)))
    tap.numberOfTapsRequired = 1
    tap.cancelsTouchesInView = false
    tap.delegate = self
    pdfView.addGestureRecognizer(tap)

    NotificationCenter.default.addObserver(
      self,
      selector: #selector(handlePageChanged),
      name: Notification.Name.PDFViewPageChanged,
      object: pdfView
    )
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(handleScaleChanged),
      name: Notification.Name.PDFViewScaleChanged,
      object: pdfView
    )
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(handleSelectionChanged),
      name: Notification.Name.PDFViewSelectionChanged,
      object: pdfView
    )
    applyTheme("paper")
  }

  deinit {
    NotificationCenter.default.removeObserver(self)
    activeSearchWork?.cancel()
    selectionDebounce?.cancel()
    scrollObservation?.invalidate()
    if let doc = pdfView.document {
      UmedaPdfThemeRegistry.remove(for: doc)
    }
  }

  func classForPage() -> AnyClass {
    UmedaTintedPdfPage.self
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    attachScrollObserverIfNeeded()
    if pdfView.document != nil, !lastReportedZoomed {
      let fit = pdfView.scaleFactorForSizeToFit
      if fit > 0 && abs(pdfView.scaleFactor - fit) > 0.01 {
        pdfView.minScaleFactor = fit * 0.85
        pdfView.maxScaleFactor = max(fit * 5.0, 4.0)
        pdfView.scaleFactor = fit
      }
    }
  }

  // MARK: - Props

  func setFilePath(_ rawPath: String) {
    let clean = rawPath.hasPrefix("file://") ? (URL(string: rawPath)?.path ?? rawPath) : rawPath
    guard !clean.isEmpty, clean != loadedFilePath else { return }
    loadedFilePath = clean
    loadDocument(atPath: clean)
  }

  func setInitialPage(_ page: Int) {
    pendingInitialPage = max(1, page)
  }

  func setDisplayMode(_ mode: String) {
    guard mode != currentDisplayMode else { return }
    currentDisplayMode = mode
    applyDisplayMode(mode)
  }

  func setTheme(_ theme: String) {
    let changed = theme != currentTheme
    currentTheme = theme
    applyTheme(theme, reloadTiles: changed)
  }

  func setAnnotationsJson(_ json: String) {
    guard json != currentAnnotationsJson else { return }
    currentAnnotationsJson = json
    applyAnnotations()
  }

  func applyGoToPage(page: Int, requestId: Int) {
    guard requestId != lastGoToRequestId, requestId > 0 else { return }
    lastGoToRequestId = requestId
    goToPage(page)
  }

  func applySearch(query: String, requestId: Int) {
    guard requestId != lastSearchRequestId, requestId > 0 else { return }
    lastSearchRequestId = requestId
    runSearch(query: query, requestId: requestId)
  }

  func applyClearSelection(requestId: Int) {
    guard requestId != lastClearSelectionId, requestId > 0 else { return }
    lastClearSelectionId = requestId
    pdfView.clearSelection()
  }

  // MARK: - Document Loading

  private func loadDocument(atPath path: String) {
    let url = URL(fileURLWithPath: path)
    let initialTheme = currentTheme
    let initialContinuous = currentDisplayMode != "singlePage" && currentDisplayMode != "twoUp"
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      guard let self, let doc = PDFDocument(url: url), doc.pageCount > 0 else {
        DispatchQueue.main.async {
          self?.onError(["code": "PDF_OPEN_FAILED", "message": "Unable to open PDF document"])
        }
        return
      }
      doc.delegate = self
      UmedaPdfThemeRegistry.set(theme: initialTheme, showContinuousDivider: initialContinuous, for: doc)
      let pageCount = doc.pageCount
      var toc: [[String: Any]] = []
      if let root = doc.outlineRoot {
        self.collectOutline(node: root, in: doc, depth: 0, into: &toc)
      }
      DispatchQueue.main.async {
        guard self.loadedFilePath == path else {
          UmedaPdfThemeRegistry.remove(for: doc)
          return
        }
        if let prevDoc = self.pdfView.document {
          UmedaPdfThemeRegistry.remove(for: prevDoc)
        }
        UmedaPdfThemeRegistry.set(
          theme: self.currentTheme,
          showContinuousDivider: self.currentDisplayMode != "singlePage" && self.currentDisplayMode != "twoUp",
          for: doc
        )
        self.pdfView.document = doc
        self.applyDisplayMode(self.currentDisplayMode)
        self.applyTheme(self.currentTheme, reloadTiles: false)
        self.attachScrollObserverIfNeeded()

        let fit = self.pdfView.scaleFactorForSizeToFit
        if fit > 0 {
          self.pdfView.minScaleFactor = fit * 0.85
          self.pdfView.maxScaleFactor = max(fit * 5.0, 4.0)
          self.pdfView.scaleFactor = fit
        }

        let targetIdx = min(max(0, self.pendingInitialPage - 1), pageCount - 1)
        if let targetPage = doc.page(at: targetIdx) {
          self.pdfView.go(to: targetPage)
        }
        self.applyAnnotations()
        self.onDocumentLoaded([
          "pageCount": pageCount,
          "toc": toc,
        ])
        self.emitPageState(force: true)
      }
    }
  }

  private func collectOutline(node: PDFOutline, in doc: PDFDocument, depth: Int, into out: inout [[String: Any]]) {
    for i in 0..<node.numberOfChildren {
      guard let child = node.child(at: i) else { continue }
      let label = child.label?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      var pageNum: Int? = nil
      if let destPage = child.destination?.page {
        pageNum = doc.index(for: destPage) + 1
      } else if let action = child.action as? PDFActionGoTo, let destPage = action.destination.page {
        pageNum = doc.index(for: destPage) + 1
      }
      if !label.isEmpty, let page = pageNum, page >= 1 {
        out.append([
          "id": "pdf-toc-\(out.count)",
          "label": label,
          "target": "page:\(page)",
          "page": page,
          "depth": depth,
        ])
      }
      if child.numberOfChildren > 0 && depth < 5 && out.count < 800 {
        collectOutline(node: child, in: doc, depth: depth + 1, into: &out)
      }
    }
  }

  private func applyDisplayMode(_ mode: String) {
    let current = pdfView.currentPage
    let isContinuous = mode != "singlePage" && mode != "twoUp"
    if let doc = pdfView.document {
      UmedaPdfThemeRegistry.set(theme: currentTheme, showContinuousDivider: isContinuous, for: doc)
    }
    switch mode {
    case "singlePage":
      pdfView.displayMode = .singlePage
      pdfView.displayDirection = .horizontal
      pdfView.displaysPageBreaks = true
      pdfView.pageBreakMargins = .zero
      pdfView.usePageViewController(true, withViewOptions: [
        UIPageViewController.OptionsKey.interPageSpacing: 16,
      ])
    case "twoUp":
      pdfView.usePageViewController(false)
      pdfView.displayMode = .twoUp
      pdfView.displayDirection = .horizontal
      pdfView.displaysAsBook = true
      pdfView.displaysPageBreaks = true
      pdfView.pageBreakMargins = UIEdgeInsets(top: 8, left: 8, bottom: 8, right: 8)
    default:
      pdfView.usePageViewController(false)
      pdfView.displayMode = .singlePageContinuous
      pdfView.displayDirection = .vertical
      pdfView.displaysPageBreaks = false
      pdfView.pageBreakMargins = .zero
    }
    pdfView.pageShadowsEnabled = false
    pdfView.autoScales = true
    if let current {
      pdfView.go(to: current)
    }
    attachScrollObserverIfNeeded()
  }

  private func applyTheme(_ theme: String, reloadTiles: Bool = false) {
    switch theme {
    case "dark":
      overrideUserInterfaceStyle = .dark
      let bg = UIColor(red: 0.078, green: 0.078, blue: 0.078, alpha: 1) // #141414
      backgroundColor = bg
      pdfView.backgroundColor = bg
    case "sepia":
      overrideUserInterfaceStyle = .light
      let bg = UIColor(red: 0.957, green: 0.925, blue: 0.847, alpha: 1) // #F4ECD8
      backgroundColor = bg
      pdfView.backgroundColor = bg
    case "white":
      overrideUserInterfaceStyle = .light
      backgroundColor = .white
      pdfView.backgroundColor = .white
    default: // warm paper
      overrideUserInterfaceStyle = .light
      let bg = UIColor(red: 0.965, green: 0.957, blue: 0.933, alpha: 1) // #F6F4EE
      backgroundColor = bg
      pdfView.backgroundColor = bg
    }
    if let doc = pdfView.document {
      let isContinuous = currentDisplayMode != "singlePage" && currentDisplayMode != "twoUp"
      UmedaPdfThemeRegistry.set(theme: theme, showContinuousDivider: isContinuous, for: doc)
      if reloadTiles {
        let savedDest = pdfView.currentDestination
        let savedScale = pdfView.scaleFactor
        pdfView.document = nil
        pdfView.document = doc
        applyDisplayMode(currentDisplayMode)
        if savedScale > 0 {
          pdfView.scaleFactor = savedScale
        }
        if let savedDest {
          pdfView.go(to: savedDest)
        }
        applyAnnotations()
      }
    }
  }

  private func goToPage(_ pageNumber: Int) {
    guard let doc = pdfView.document, doc.pageCount > 0 else { return }
    let idx = min(max(0, pageNumber - 1), doc.pageCount - 1)
    guard let page = doc.page(at: idx) else { return }
    pdfView.go(to: page)
    emitPageState(force: true)
  }

  // MARK: - Annotations (Normalized [0..1] Top-Left <-> PDF Page Coordinates)

  private func clearManagedAnnotations() {
    for ann in managedAnnotations {
      ann.page?.removeAnnotation(ann)
    }
    managedAnnotations.removeAll()
    annotationIdByObject.removeAll()
  }

  private func applyAnnotations() {
    clearManagedAnnotations()
    guard let doc = pdfView.document,
          let data = currentAnnotationsJson.data(using: .utf8),
          let rawList = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else {
      return
    }
    for item in rawList {
      guard let id = item["id"] as? String,
            let colorName = item["color"] as? String,
            let anchor = item["anchor"] as? [String: Any],
            (anchor["format"] as? String) == "pdf",
            let pageNum = anchor["page"] as? Int,
            pageNum >= 1 && pageNum <= doc.pageCount,
            let page = doc.page(at: pageNum - 1),
            let rects = anchor["rects"] as? [[String: Any]] else { continue }

      let uiColor = highlightColor(for: colorName)
      let crop = page.bounds(for: .cropBox)
      for r in rects {
        guard let x = (r["x"] as? NSNumber)?.doubleValue,
              let y = (r["y"] as? NSNumber)?.doubleValue,
              let w = (r["width"] as? NSNumber)?.doubleValue,
              let h = (r["height"] as? NSNumber)?.doubleValue,
              w > 0 && h > 0 else { continue }
        let pdfRect = normalizedTopLeftToPdfRect(
          x: CGFloat(x), y: CGFloat(y), width: CGFloat(w), height: CGFloat(h),
          cropBox: crop, rotation: page.rotation
        )
        let ann = PDFAnnotation(bounds: pdfRect, forType: .highlight, withProperties: nil)
        ann.color = uiColor
        ann.contents = id
        page.addAnnotation(ann)
        managedAnnotations.append(ann)
        annotationIdByObject[ObjectIdentifier(ann)] = id
      }
    }
  }

  private func highlightColor(for name: String) -> UIColor {
    switch name {
    case "red": return UIColor(red: 0.843, green: 0.098, blue: 0.125, alpha: 0.30)
    case "blue": return UIColor(red: 0.220, green: 0.518, blue: 1.0, alpha: 0.30)
    case "green": return UIColor(red: 0.165, green: 0.651, blue: 0.396, alpha: 0.30)
    default: return UIColor(red: 1.0, green: 0.863, blue: 0.314, alpha: 0.42)
    }
  }

  /// Convert normalized [0..1] top-left visual rect into PDF page coordinate rect.
  private func normalizedTopLeftToPdfRect(
    x: CGFloat, y: CGFloat, width: CGFloat, height: CGFloat,
    cropBox: CGRect, rotation: Int
  ) -> CGRect {
    let normRot = ((rotation % 360) + 360) % 360
    switch normRot {
    case 90:
      let pdfX = cropBox.minX + y * cropBox.width
      let pdfY = cropBox.minY + x * cropBox.height
      return CGRect(x: pdfX, y: pdfY, width: height * cropBox.width, height: width * cropBox.height)
    case 180:
      let pdfX = cropBox.maxX - (x + width) * cropBox.width
      let pdfY = cropBox.minY + y * cropBox.height
      return CGRect(x: pdfX, y: pdfY, width: width * cropBox.width, height: height * cropBox.height)
    case 270:
      let pdfX = cropBox.maxX - (y + height) * cropBox.width
      let pdfY = cropBox.maxY - (x + width) * cropBox.height
      return CGRect(x: pdfX, y: pdfY, width: height * cropBox.width, height: width * cropBox.height)
    default:
      let pdfX = cropBox.minX + x * cropBox.width
      let pdfY = cropBox.maxY - (y + height) * cropBox.height
      return CGRect(x: pdfX, y: pdfY, width: width * cropBox.width, height: height * cropBox.height)
    }
  }

  /// Convert PDF page coordinate rect into normalized [0..1] top-left visual rect (matching pdf.js).
  private func pdfRectToNormalizedTopLeft(_ pdfRect: CGRect, cropBox: CGRect, rotation: Int) -> [String: Double] {
    guard cropBox.width > 0 && cropBox.height > 0 else {
      return ["x": 0, "y": 0, "width": 0, "height": 0]
    }
    let normRot = ((rotation % 360) + 360) % 360
    let nx: CGFloat
    let ny: CGFloat
    let nw: CGFloat
    let nh: CGFloat
    switch normRot {
    case 90:
      nx = (pdfRect.minY - cropBox.minY) / cropBox.height
      ny = (pdfRect.minX - cropBox.minX) / cropBox.width
      nw = pdfRect.height / cropBox.height
      nh = pdfRect.width / cropBox.width
    case 180:
      nx = (cropBox.maxX - pdfRect.maxX) / cropBox.width
      ny = (pdfRect.minY - cropBox.minY) / cropBox.height
      nw = pdfRect.width / cropBox.width
      nh = pdfRect.height / cropBox.height
    case 270:
      nx = (cropBox.maxY - pdfRect.maxY) / cropBox.height
      ny = (cropBox.maxX - pdfRect.maxX) / cropBox.width
      nw = pdfRect.height / cropBox.height
      nh = pdfRect.width / cropBox.width
    default:
      nx = (pdfRect.minX - cropBox.minX) / cropBox.width
      ny = (cropBox.maxY - pdfRect.maxY) / cropBox.height
      nw = pdfRect.width / cropBox.width
      nh = pdfRect.height / cropBox.height
    }
    return [
      "x": Double(max(0, min(1, nx))),
      "y": Double(max(0, min(1, ny))),
      "width": Double(max(0, min(1, nw))),
      "height": Double(max(0, min(1, nh))),
    ]
  }

  // MARK: - Search

  private func runSearch(query: String, requestId: Int) {
    activeSearchWork?.cancel()
    let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, let doc = pdfView.document else {
      onSearchResults(["requestId": requestId, "results": []])
      return
    }
    var work: DispatchWorkItem!
    work = DispatchWorkItem { [weak self] in
      let matches = doc.findString(trimmed, withOptions: [.caseInsensitive])
      var results: [[String: Any]] = []
      for (index, sel) in matches.prefix(100).enumerated() {
        if work.isCancelled { return }
        guard let page = sel.pages.first else { continue }
        let pageNum = doc.index(for: page) + 1
        let excerpt = self?.excerptForSelection(sel, on: page) ?? (sel.string ?? trimmed)
        results.append([
          "id": "pdf-search-\(pageNum)-\(index)",
          "page": pageNum,
          "location": "page:\(pageNum)",
          "positionLabel": "第 \(pageNum) 页",
          "excerpt": excerpt,
        ])
      }
      if work.isCancelled { return }
      DispatchQueue.main.async {
        self?.onSearchResults(["requestId": requestId, "results": results])
      }
    }
    activeSearchWork = work
    DispatchQueue.global(qos: .userInitiated).async(execute: work)
  }

  private func excerptForSelection(_ selection: PDFSelection, on page: PDFPage) -> String {
    guard let pageStr = page.string, let selStr = selection.string, !selStr.isEmpty else {
      return selection.string ?? ""
    }
    let cleanPage = pageStr.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
    let cleanSel = selStr.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
    if let range = cleanPage.range(of: cleanSel, options: .caseInsensitive) {
      let start = cleanPage.index(range.lowerBound, offsetBy: -36, limitedBy: cleanPage.startIndex) ?? cleanPage.startIndex
      let end = cleanPage.index(range.upperBound, offsetBy: 64, limitedBy: cleanPage.endIndex) ?? cleanPage.endIndex
      let prefix = start > cleanPage.startIndex ? "…" : ""
      let suffix = end < cleanPage.endIndex ? "…" : ""
      return prefix + String(cleanPage[start..<end]) + suffix
    }
    return cleanSel
  }

  // MARK: - Gestures & Events

  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
    true
  }

  @objc private func handleTap(_ recognizer: UITapGestureRecognizer) {
    guard recognizer.state == .ended else { return }
    let pointInPdf = recognizer.location(in: pdfView)
    if let page = pdfView.page(for: pointInPdf, nearest: false) {
      let pointOnPage = pdfView.convert(pointInPdf, to: page)
      if let ann = page.annotation(at: pointOnPage) {
        if let id = annotationIdByObject[ObjectIdentifier(ann)] {
          onAnnotationTap(["annotationId": id])
          return
        }
        // Let PDFKit handle internal/external PDF links natively without toggling HUD.
        if ann.type == "Link" {
          return
        }
      }
    }
    if pdfView.currentSelection != nil {
      pdfView.clearSelection()
      onSelectionChanged(["text": ""])
      return
    }
    onTap([:])
  }

  @objc private func handlePageChanged() {
    emitPageState(force: false)
  }

  @objc private func handleScaleChanged() {
    emitPageState(force: false)
  }

  @objc private func handleSelectionChanged() {
    selectionDebounce?.cancel()
    let work = DispatchWorkItem { [weak self] in
      guard let self else { return }
      guard let selection = self.pdfView.currentSelection,
            let rawText = selection.string?.trimmingCharacters(in: .whitespacesAndNewlines),
            !rawText.isEmpty,
            let doc = self.pdfView.document,
            let firstPage = selection.pages.first else {
        self.onSelectionChanged(["text": ""])
        return
      }
      let pageNum = doc.index(for: firstPage) + 1
      let crop = firstPage.bounds(for: .cropBox)
      let lineSelections = selection.selectionsByLine()
      var rects: [[String: Double]] = []
      for line in lineSelections {
        if line.pages.contains(firstPage) {
          let bounds = line.bounds(for: firstPage)
          if bounds.width > 0 && bounds.height > 0 {
            rects.append(self.pdfRectToNormalizedTopLeft(bounds, cropBox: crop, rotation: firstPage.rotation))
          }
        }
      }
      if rects.isEmpty {
        let bounds = selection.bounds(for: firstPage)
        if bounds.width > 0 && bounds.height > 0 {
          rects.append(self.pdfRectToNormalizedTopLeft(bounds, cropBox: crop, rotation: firstPage.rotation))
        }
      }
      self.onSelectionChanged([
        "text": rawText,
        "page": pageNum,
        "location": "page:\(pageNum)",
        "positionLabel": "第 \(pageNum) 页",
        "rects": rects,
      ])
    }
    selectionDebounce = work
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.14, execute: work)
  }

  private func emitPageState(force: Bool) {
    guard let doc = pdfView.document, doc.pageCount > 0, let current = pdfView.currentPage else { return }
    let page = doc.index(for: current) + 1
    let count = doc.pageCount
    let fit = pdfView.scaleFactorForSizeToFit
    let isZoomed = fit > 0 && pdfView.scaleFactor > fit * 1.06
    guard force || page != lastReportedPage || isZoomed != lastReportedZoomed else { return }
    lastReportedPage = page
    lastReportedZoomed = isZoomed
    let progress = Double(page) / Double(count)
    onPageChanged([
      "page": page,
      "pageCount": count,
      "location": "page:\(page)",
      "positionLabel": "\(page) / \(count)",
      "progress": progress,
      "isZoomed": isZoomed,
    ])
  }

  private func attachScrollObserverIfNeeded() {
    guard let scrollView = findScrollView(in: pdfView), scrollView !== observedScrollView else { return }
    observedScrollView = scrollView
    scrollObservation?.invalidate()
    scrollObservation = scrollView.observe(\.contentOffset, options: [.old, .new]) { [weak self] sv, change in
      guard let self, sv.isDragging || sv.isDecelerating else { return }
      guard let oldVal = change.oldValue, let newVal = change.newValue else { return }
      if abs(oldVal.y - newVal.y) < 1 && abs(oldVal.x - newVal.x) < 1 { return }
      let now = Date().timeIntervalSinceReferenceDate
      if now - self.lastScrollEmitTime < 0.2 { return }
      self.lastScrollEmitTime = now
      self.onScrollActivity([:])
    }
  }

  private func findScrollView(in view: UIView) -> UIScrollView? {
    if let sv = view as? UIScrollView { return sv }
    for sub in view.subviews {
      if let found = findScrollView(in: sub) { return found }
    }
    return nil
  }
}
