import ExpoModulesCore
import Foundation

public class UmedaBookReaderModule: Module {
  private let store = BookFileStore()

  public func definition() -> ModuleDefinition {
    Name("UmedaBookReader")
    Constant("available") { true }
    Events("onDownloadProgress")

    OnCreate {
      self.store.setProgressHandler { [weak self] payload in
        self?.sendEvent("onDownloadProgress", [
          "hash": payload.hash,
          "bytesWritten": payload.bytesWritten,
          "totalBytes": payload.totalBytes,
          "progress": payload.progress,
        ])
      }
    }

    AsyncFunction("inspectLocalBooks") { (scope: String) -> [String: Any] in
      self.store.inspectLocalBooks(scope: scope)
    }

    AsyncFunction("downloadBook") { (url: String, scope: String, hash: String, ext: String, expectedSize: Int64, promise: Promise) in
      self.store.downloadBook(urlString: url, scope: scope, hash: hash, ext: ext, expectedSize: expectedSize) { result in
        switch result {
        case .success(let info): promise.resolve(info)
        case .failure(let error): promise.reject("BOOK_DOWNLOAD_FAILED", error.localizedDescription)
        }
      }
    }

    AsyncFunction("cancelDownload") { (hash: String) in
      self.store.cancelDownload(hash: hash)
    }

    AsyncFunction("deleteLocalBook") { (scope: String, hash: String, ext: String) -> Bool in
      self.store.deleteLocalBook(scope: scope, hash: hash, ext: ext)
    }

    AsyncFunction("evictUnpinnedBooks") { (scope: String, keepHashes: [String], maxBytes: Int64) -> [String: Any] in
      self.store.evictUnpinnedBooks(scope: scope, keepHashes: keepHashes, maxBytes: maxBytes)
    }

    AsyncFunction("generateCover") { (localPath: String, scope: String, hash: String, format: String) -> String? in
      self.store.generateCoverSync(localPath: localPath, scope: scope, hash: hash, format: format)
    }

    AsyncFunction("importLocalFile") { (sourceUri: String, scope: String, promise: Promise) in
      self.store.importLocalFile(sourceUri: sourceUri, scope: scope) { result in
        switch result {
        case .success(let info): promise.resolve(info)
        case .failure(let error): promise.reject("BOOK_IMPORT_FAILED", error.localizedDescription)
        }
      }
    }

    AsyncFunction("readFileSliceBase64") { (localPath: String, offset: Int64, length: Int) -> [String: Any] in
      try self.store.readFileSliceBase64(localPath: localPath, offset: offset, length: length)
    }

    View(UmedaPdfReaderView.self) {
      ViewName("PdfReader")
      Events(
        "onDocumentLoaded",
        "onPageChanged",
        "onTap",
        "onScrollActivity",
        "onSelectionChanged",
        "onAnnotationTap",
        "onSearchResults",
        "onError"
      )
      Prop("filePath") { (view: UmedaPdfReaderView, value: String) in view.setFilePath(value) }
      Prop("initialPage") { (view: UmedaPdfReaderView, value: Int) in view.setInitialPage(value) }
      Prop("displayMode") { (view: UmedaPdfReaderView, value: String) in view.setDisplayMode(value) }
      Prop("theme") { (view: UmedaPdfReaderView, value: String) in view.setTheme(value) }
      Prop("annotationsJson") { (view: UmedaPdfReaderView, value: String) in view.setAnnotationsJson(value) }
      Prop("goToRequest") { (view: UmedaPdfReaderView, value: [String: Any]?) in
        if let page = value?["page"] as? Int, let requestId = value?["requestId"] as? Int {
          view.applyGoToPage(page: page, requestId: requestId)
        }
      }
      Prop("searchRequest") { (view: UmedaPdfReaderView, value: [String: Any]?) in
        if let query = value?["query"] as? String, let requestId = value?["requestId"] as? Int {
          view.applySearch(query: query, requestId: requestId)
        }
      }
      Prop("clearSelectionRequestId") { (view: UmedaPdfReaderView, value: Int) in
        view.applyClearSelection(requestId: value)
      }
    }

    View(UmedaEpubReaderView.self) {
      ViewName("EpubReader")
      Events(
        "onDocumentLoaded",
        "onLocationChanged",
        "onTap",
        "onScrollActivity",
        "onSelectionChanged",
        "onAnnotationTap",
        "onSearchResults",
        "onError"
      )
      Prop("filePath") { (view: UmedaEpubReaderView, value: String) in view.setFilePath(value) }
      Prop("initialLocation") { (view: UmedaEpubReaderView, value: String) in view.setInitialLocation(value) }
      Prop("layoutMode") { (view: UmedaEpubReaderView, value: String) in view.setLayoutMode(value) }
      Prop("theme") { (view: UmedaEpubReaderView, value: String) in view.setTheme(value) }
      Prop("fontFamily") { (view: UmedaEpubReaderView, value: String) in view.setFontFamily(value) }
      Prop("fontSize") { (view: UmedaEpubReaderView, value: Double) in view.setFontSize(value) }
      Prop("lineHeight") { (view: UmedaEpubReaderView, value: Double) in view.setLineHeight(value) }
      Prop("annotationsJson") { (view: UmedaEpubReaderView, value: String) in view.setAnnotationsJson(value) }
      Prop("goToRequest") { (view: UmedaEpubReaderView, value: [String: Any]?) in
        if let target = value?["target"] as? String, let requestId = value?["requestId"] as? Int {
          view.applyGoTo(target: target, requestId: requestId)
        }
      }
      Prop("searchRequest") { (view: UmedaEpubReaderView, value: [String: Any]?) in
        if let query = value?["query"] as? String, let requestId = value?["requestId"] as? Int {
          view.applySearch(query: query, requestId: requestId)
        }
      }
      Prop("clearSelectionRequestId") { (view: UmedaEpubReaderView, value: Int) in
        view.applyClearSelection(requestId: value)
      }
    }
  }
}
