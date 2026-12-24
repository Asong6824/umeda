import CryptoKit
import Foundation
import PDFKit
import UIKit

/// Single-file immutable book blob store + persisted cover cache + URLSession streaming downloader.
final class BookFileStore: NSObject, URLSessionDownloadDelegate {
  struct ProgressPayload {
    let hash: String
    let bytesWritten: Int64
    let totalBytes: Int64
    let progress: Double
  }

  private struct ActiveDownload {
    let hash: String
    let scope: String
    let ext: String
    let expectedSize: Int64
    let task: URLSessionDownloadTask
    var lastEmitTime: TimeInterval
    var completions: [(Result<[String: Any], Error>) -> Void]
  }

  private let lock = NSLock()
  private let workQueue = DispatchQueue(label: "umeda.book-store.work", qos: .userInitiated, attributes: .concurrent)
  private var activeByHash: [String: ActiveDownload] = [:]
  private var hashByTaskId: [Int: String] = [:]
  private var onProgress: ((ProgressPayload) -> Void)?
  private lazy var session: URLSession = {
    let config = URLSessionConfiguration.default
    config.waitsForConnectivity = true
    config.timeoutIntervalForRequest = 60
    config.timeoutIntervalForResource = 1800
    config.httpMaximumConnectionsPerHost = 4
    let queue = OperationQueue()
    queue.maxConcurrentOperationCount = 4
    queue.qualityOfService = .userInitiated
    return URLSession(configuration: config, delegate: self, delegateQueue: queue)
  }()

  func setProgressHandler(_ handler: @escaping (ProgressPayload) -> Void) {
    lock.lock()
    onProgress = handler
    lock.unlock()
  }

  private func sanitizeScope(_ scope: String) -> String {
    let cleaned = scope.replacingOccurrences(of: #"[^a-zA-Z0-9._-]"#, with: "_", options: .regularExpression)
    return cleaned.isEmpty ? "default" : String(cleaned.prefix(96))
  }

  private func validHash(_ hash: String) -> Bool {
    hash.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil
  }

  private func validExt(_ ext: String) -> String {
    let lower = ext.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "."))
    return (lower == "pdf" || lower == "epub") ? lower : "bin"
  }

  private func blobsDirectory(scope: String) throws -> URL {
    let docs = try FileManager.default.url(for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
    let dir = docs.appendingPathComponent("umeda-books", isDirectory: true)
      .appendingPathComponent(sanitizeScope(scope), isDirectory: true)
      .appendingPathComponent("blobs", isDirectory: true)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
  }

  private func coversDirectory(scope: String) throws -> URL {
    let caches = try FileManager.default.url(for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
    let dir = caches.appendingPathComponent("umeda-books", isDirectory: true)
      .appendingPathComponent(sanitizeScope(scope), isDirectory: true)
      .appendingPathComponent("covers", isDirectory: true)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
  }

  private func blobURL(scope: String, hash: String, ext: String) throws -> URL {
    try blobsDirectory(scope: scope).appendingPathComponent("\(hash).\(validExt(ext))")
  }

  private func coverURL(scope: String, hash: String) throws -> URL {
    try coversDirectory(scope: scope).appendingPathComponent("\(hash).jpg")
  }

  /// Streaming CryptoKit SHA-256 over a local file (256 KB buffer, constant RAM even for 200 MB files).
  func sha256OfFile(at url: URL) throws -> (hash: String, size: Int64) {
    let handle = try FileHandle(forReadingFrom: url)
    defer { try? handle.close() }
    var hasher = SHA256()
    var total: Int64 = 0
    while true {
      let chunk = try autoreleasepool { () -> Data? in
        try handle.read(upToCount: 256 * 1024)
      }
      guard let data = chunk, !data.isEmpty else { break }
      hasher.update(data: data)
      total += Int64(data.count)
    }
    let digest = hasher.finalize()
    let hex = digest.map { String(format: "%02x", $0) }.joined()
    return (hex, total)
  }

  func inspectLocalBooks(scope: String) -> [String: Any] {
    var books: [String: [String: Any]] = [:]
    var covers: [String: String] = [:]
    var totalBytes: Int64 = 0

    if let blobsDir = try? blobsDirectory(scope: scope),
       let urls = try? FileManager.default.contentsOfDirectory(at: blobsDir, includingPropertiesForKeys: [.fileSizeKey, .contentModificationDateKey], options: [.skipsHiddenFiles]) {
      for fileURL in urls {
        let name = fileURL.deletingPathExtension().lastPathComponent
        let ext = fileURL.pathExtension.lowercased()
        guard validHash(name), (ext == "pdf" || ext == "epub") else { continue }
        let values = try? fileURL.resourceValues(forKeys: [.fileSizeKey, .contentModificationDateKey])
        let size = Int64(values?.fileSize ?? 0)
        guard size > 0 else { continue }
        totalBytes += size
        let mtime = (values?.contentModificationDate?.timeIntervalSince1970 ?? 0) * 1000
        books[name] = [
          "hash": name,
          "ext": ext,
          "localUri": fileURL.absoluteString,
          "localPath": fileURL.path,
          "bytes": size,
          "updatedAt": mtime,
        ]
      }
    }

    if let coversDir = try? coversDirectory(scope: scope),
       let urls = try? FileManager.default.contentsOfDirectory(at: coversDir, includingPropertiesForKeys: [.fileSizeKey], options: [.skipsHiddenFiles]) {
      for fileURL in urls {
        let name = fileURL.deletingPathExtension().lastPathComponent
        guard validHash(name) else { continue }
        let values = try? fileURL.resourceValues(forKeys: [.fileSizeKey])
        if (values?.fileSize ?? 0) > 0 {
          covers[name] = fileURL.absoluteString
        }
      }
    }

    return [
      "books": books,
      "covers": covers,
      "totalBytes": totalBytes,
    ]
  }

  func deleteLocalBook(scope: String, hash: String, ext: String) -> Bool {
    guard validHash(hash) else { return false }
    guard let target = try? blobURL(scope: scope, hash: hash, ext: ext) else { return false }
    if FileManager.default.fileExists(atPath: target.path) {
      try? FileManager.default.removeItem(at: target)
      return true
    }
    return false
  }

  /// Evict oldest unpinned local books until total cached bytes <= maxBytes (0 = clear all unpinned).
  func evictUnpinnedBooks(scope: String, keepHashes: [String], maxBytes: Int64) -> [String: Any] {
    let keep = Set(keepHashes)
    guard let blobsDir = try? blobsDirectory(scope: scope),
          let urls = try? FileManager.default.contentsOfDirectory(at: blobsDir, includingPropertiesForKeys: [.fileSizeKey, .contentModificationDateKey], options: [.skipsHiddenFiles]) else {
      return ["removedCount": 0, "removedBytes": 0]
    }
    struct Item { let url: URL; let hash: String; let size: Int64; let mtime: TimeInterval }
    var all: [Item] = []
    var total: Int64 = 0
    for url in urls {
      let hash = url.deletingPathExtension().lastPathComponent
      let ext = url.pathExtension.lowercased()
      guard validHash(hash), (ext == "pdf" || ext == "epub") else { continue }
      let vals = try? url.resourceValues(forKeys: [.fileSizeKey, .contentModificationDateKey])
      let size = Int64(vals?.fileSize ?? 0)
      total += size
      all.append(Item(url: url, hash: hash, size: size, mtime: vals?.contentModificationDate?.timeIntervalSince1970 ?? 0))
    }

    let candidates = all.filter { !keep.contains($0.hash) }.sorted { $0.mtime < $1.mtime }
    var removedCount = 0
    var removedBytes: Int64 = 0
    for item in candidates {
      if maxBytes > 0 && total <= maxBytes { break }
      if (try? FileManager.default.removeItem(at: item.url)) != nil {
        total -= item.size
        removedCount += 1
        removedBytes += item.size
      }
    }
    return ["removedCount": removedCount, "removedBytes": removedBytes]
  }

  /// Generate and persist a compact JPEG cover thumbnail (~15-35 KB) for a local PDF or EPUB.
  func generateCoverSync(localPath: String, scope: String, hash: String, format: String) -> String? {
    guard validHash(hash), let dest = try? coverURL(scope: scope, hash: hash) else { return nil }
    if FileManager.default.fileExists(atPath: dest.path) {
      return dest.absoluteString
    }
    let cleanPath = localPath.hasPrefix("file://") ? (URL(string: localPath)?.path ?? localPath) : localPath
    let fileURL = URL(fileURLWithPath: cleanPath)
    guard FileManager.default.fileExists(atPath: fileURL.path) else { return nil }

    var jpegData: Data?
    if format.lowercased() == "pdf" {
      if let doc = PDFDocument(url: fileURL), let page = doc.page(at: 0) {
        let bounds = page.bounds(for: .cropBox)
        let targetWidth: CGFloat = 360
        let scale = bounds.width > 0 ? min(1.5, targetWidth / bounds.width) : 1.0
        let size = CGSize(width: max(60, bounds.width * scale), height: max(80, bounds.height * scale))
        let renderer = UIGraphicsImageRenderer(size: size)
        let image = renderer.image { ctx in
          UIColor(red: 0.99, green: 0.985, blue: 0.97, alpha: 1).setFill()
          ctx.fill(CGRect(origin: .zero, size: size))
          ctx.cgContext.translateBy(x: 0, y: size.height)
          ctx.cgContext.scaleBy(x: scale, y: -scale)
          ctx.cgContext.translateBy(x: -bounds.origin.x, y: -bounds.origin.y)
          page.draw(with: .cropBox, to: ctx.cgContext)
        }
        jpegData = image.jpegData(compressionQuality: 0.8)
      }
    } else if format.lowercased() == "epub" {
      if let archive = try? EpubZipArchive(url: fileURL),
         let raw = archive.coverImageData(),
         let image = UIImage(data: raw) {
        let maxDim: CGFloat = 420
        let ratio = min(1.0, maxDim / max(image.size.width, image.size.height))
        let size = CGSize(width: max(60, image.size.width * ratio), height: max(80, image.size.height * ratio))
        let renderer = UIGraphicsImageRenderer(size: size)
        let resized = renderer.image { _ in
          image.draw(in: CGRect(origin: .zero, size: size))
        }
        jpegData = resized.jpegData(compressionQuality: 0.82)
      }
    }

    guard let data = jpegData, !data.isEmpty else { return nil }
    let tmp = dest.deletingLastPathComponent().appendingPathComponent(".\(hash).\(UUID().uuidString).tmp")
    do {
      try data.write(to: tmp, options: .atomic)
      if FileManager.default.fileExists(atPath: dest.path) {
        try? FileManager.default.removeItem(at: dest)
      }
      try FileManager.default.moveItem(at: tmp, to: dest)
      return dest.absoluteString
    } catch {
      try? FileManager.default.removeItem(at: tmp)
      return nil
    }
  }

  func downloadBook(
    urlString: String,
    scope: String,
    hash: String,
    ext: String,
    expectedSize: Int64,
    completion: @escaping (Result<[String: Any], Error>) -> Void
  ) {
    guard validHash(hash), let url = URL(string: urlString), expectedSize > 0 else {
      completion(.failure(NSError(domain: "BookFileStore", code: 400, userInfo: [NSLocalizedDescriptionKey: "INVALID_BOOK_DOWNLOAD"])))
      return
    }
    let cleanExt = validExt(ext)
    if let existing = try? blobURL(scope: scope, hash: hash, ext: cleanExt),
       FileManager.default.fileExists(atPath: existing.path) {
      let vals = try? existing.resourceValues(forKeys: [.fileSizeKey])
      if Int64(vals?.fileSize ?? 0) == expectedSize {
        // Touch modification date for LRU recency.
        try? FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: existing.path)
        workQueue.async {
          let coverUri = self.generateCoverSync(localPath: existing.path, scope: scope, hash: hash, format: cleanExt)
          var result: [String: Any] = [
            "hash": hash,
            "ext": cleanExt,
            "localUri": existing.absoluteString,
            "localPath": existing.path,
            "bytes": expectedSize,
          ]
          if let coverUri { result["coverUri"] = coverUri }
          completion(.success(result))
        }
        return
      } else {
        try? FileManager.default.removeItem(at: existing)
      }
    }

    lock.lock()
    if var existingJob = activeByHash[hash] {
      existingJob.completions.append(completion)
      activeByHash[hash] = existingJob
      lock.unlock()
      return
    }
    let task = session.downloadTask(with: url)
    let job = ActiveDownload(
      hash: hash,
      scope: scope,
      ext: cleanExt,
      expectedSize: expectedSize,
      task: task,
      lastEmitTime: 0,
      completions: [completion]
    )
    activeByHash[hash] = job
    hashByTaskId[task.taskIdentifier] = hash
    lock.unlock()
    task.resume()
  }

  func cancelDownload(hash: String) {
    lock.lock()
    let job = activeByHash.removeValue(forKey: hash)
    if let job {
      hashByTaskId.removeValue(forKey: job.task.taskIdentifier)
    }
    lock.unlock()
    if let job {
      job.task.cancel()
      let err = NSError(domain: "BookFileStore", code: NSURLErrorCancelled, userInfo: [NSLocalizedDescriptionKey: "BOOK_DOWNLOAD_CANCELLED"])
      for cb in job.completions { cb(.failure(err)) }
    }
  }

  /// Copy an imported local file (from Files picker or Share Extension) into the single-file blob store,
  /// compute streaming CryptoKit SHA-256, and generate its cover immediately so it is offline-ready at once.
  func importLocalFile(sourceUri: String, scope: String, completion: @escaping (Result<[String: Any], Error>) -> Void) {
    workQueue.async {
      do {
        let sourceURL: URL
        if sourceUri.hasPrefix("file://"), let parsed = URL(string: sourceUri) {
          sourceURL = parsed
        } else {
          sourceURL = URL(fileURLWithPath: sourceUri)
        }
        let accessed = sourceURL.startAccessingSecurityScopedResource()
        defer { if accessed { sourceURL.stopAccessingSecurityScopedResource() } }

        let ext = self.validExt(sourceURL.pathExtension)
        guard ext == "pdf" || ext == "epub" else {
          throw NSError(domain: "BookFileStore", code: 415, userInfo: [NSLocalizedDescriptionKey: "UNSUPPORTED_BOOK_FORMAT"])
        }
        let (hash, size) = try self.sha256OfFile(at: sourceURL)
        guard size > 0 && size <= 200 * 1024 * 1024 else {
          throw NSError(domain: "BookFileStore", code: 413, userInfo: [NSLocalizedDescriptionKey: "BOOK_FILE_TOO_LARGE"])
        }
        let dest = try self.blobURL(scope: scope, hash: hash, ext: ext)
        if !FileManager.default.fileExists(atPath: dest.path) {
          let tmp = dest.deletingLastPathComponent().appendingPathComponent(".\(hash).\(UUID().uuidString).import")
          try FileManager.default.copyItem(at: sourceURL, to: tmp)
          do {
            try FileManager.default.moveItem(at: tmp, to: dest)
          } catch {
            try? FileManager.default.removeItem(at: tmp)
            if !FileManager.default.fileExists(atPath: dest.path) { throw error }
          }
        }
        let coverUri = self.generateCoverSync(localPath: dest.path, scope: scope, hash: hash, format: ext)
        var result: [String: Any] = [
          "hash": hash,
          "size": size,
          "ext": ext,
          "localUri": dest.absoluteString,
          "localPath": dest.path,
          "fileName": sourceURL.lastPathComponent,
        ]
        if let coverUri { result["coverUri"] = coverUri }
        completion(.success(result))
      } catch {
        completion(.failure(error))
      }
    }
  }

  /// Read a bounded slice from a local file (for streaming 8 MiB chunked uploads without loading 200 MB in JS).
  func readFileSliceBase64(localPath: String, offset: Int64, length: Int) throws -> [String: Any] {
    guard offset >= 0, length > 0, length <= 8 * 1024 * 1024 else {
      throw NSError(domain: "BookFileStore", code: 400, userInfo: [NSLocalizedDescriptionKey: "INVALID_SLICE_RANGE"])
    }
    let cleanPath = localPath.hasPrefix("file://") ? (URL(string: localPath)?.path ?? localPath) : localPath
    let fileURL = URL(fileURLWithPath: cleanPath)
    let handle = try FileHandle(forReadingFrom: fileURL)
    defer { try? handle.close() }
    try handle.seek(toOffset: UInt64(offset))
    let data = try handle.read(upToCount: length) ?? Data()
    let partHash = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    return [
      "base64": data.base64EncodedString(),
      "length": data.count,
      "sha256": partHash,
    ]
  }

  // MARK: - URLSessionDownloadDelegate

  func urlSession(
    _ session: URLSession,
    downloadTask: URLSessionDownloadTask,
    didWriteData bytesWritten: Int64,
    totalBytesWritten: Int64,
    totalBytesExpectedToWrite: Int64
  ) {
    let now = Date().timeIntervalSinceReferenceDate
    lock.lock()
    guard let hash = hashByTaskId[downloadTask.taskIdentifier], var job = activeByHash[hash] else {
      lock.unlock()
      return
    }
    let expected = totalBytesExpectedToWrite > 0 ? totalBytesExpectedToWrite : job.expectedSize
    let done = expected > 0 && totalBytesWritten >= expected
    if !done && (now - job.lastEmitTime) < 0.1 {
      lock.unlock()
      return
    }
    job.lastEmitTime = now
    activeByHash[hash] = job
    let handler = onProgress
    lock.unlock()

    let ratio = expected > 0 ? min(1.0, max(0.0, Double(totalBytesWritten) / Double(expected))) : 0.0
    handler?(ProgressPayload(hash: hash, bytesWritten: totalBytesWritten, totalBytes: expected, progress: ratio))
  }

  func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
    lock.lock()
    guard let hash = hashByTaskId.removeValue(forKey: downloadTask.taskIdentifier),
          let job = activeByHash.removeValue(forKey: hash) else {
      lock.unlock()
      return
    }
    lock.unlock()

    do {
      if let http = downloadTask.response as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
        throw NSError(domain: "BookFileStore", code: http.statusCode, userInfo: [NSLocalizedDescriptionKey: "BOOK_DOWNLOAD_HTTP_\(http.statusCode)"])
      }
      // Move temp file out of URLSession's ephemeral inbox immediately before returning from delegate!
      let dest = try blobURL(scope: job.scope, hash: job.hash, ext: job.ext)
      let staging = dest.deletingLastPathComponent().appendingPathComponent(".\(job.hash).\(UUID().uuidString).part")
      try FileManager.default.moveItem(at: location, to: staging)

      workQueue.async {
        do {
          let (actualHash, actualSize) = try self.sha256OfFile(at: staging)
          guard actualSize == job.expectedSize && actualHash == job.hash else {
            try? FileManager.default.removeItem(at: staging)
            throw NSError(domain: "BookFileStore", code: 422, userInfo: [NSLocalizedDescriptionKey: "VAULT_HASH_MISMATCH"])
          }
          if FileManager.default.fileExists(atPath: dest.path) {
            try? FileManager.default.removeItem(at: dest)
          }
          try FileManager.default.moveItem(at: staging, to: dest)
          let coverUri = self.generateCoverSync(localPath: dest.path, scope: job.scope, hash: job.hash, format: job.ext)
          var result: [String: Any] = [
            "hash": job.hash,
            "ext": job.ext,
            "localUri": dest.absoluteString,
            "localPath": dest.path,
            "bytes": actualSize,
          ]
          if let coverUri { result["coverUri"] = coverUri }
          for cb in job.completions { cb(.success(result)) }
        } catch {
          try? FileManager.default.removeItem(at: staging)
          for cb in job.completions { cb(.failure(error)) }
        }
      }
    } catch {
      for cb in job.completions { cb(.failure(error)) }
    }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard let error else { return }
    lock.lock()
    guard let hash = hashByTaskId.removeValue(forKey: task.taskIdentifier),
          let job = activeByHash.removeValue(forKey: hash) else {
      lock.unlock()
      return
    }
    lock.unlock()
    for cb in job.completions { cb(.failure(error)) }
  }
}
