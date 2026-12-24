import Compression
import Foundation

/// Random-access ZIP archive reader for EPUB books.
/// Reads only the Central Directory on open and inflates individual entries on demand,
/// keeping memory constant even for 200 MB illustrated EPUBs.
final class EpubZipArchive {
  struct Entry {
    let path: String
    let compressionMethod: UInt16
    let compressedSize: UInt64
    let uncompressedSize: UInt64
    let localHeaderOffset: UInt64
  }

  struct SpineItem {
    let id: String
    let href: String
    let fullPath: String
  }

  struct TocItem {
    let id: String
    let label: String
    let href: String
    let depth: Int
  }

  struct SearchHit {
    let id: String
    let chapterIndex: Int
    let href: String
    let label: String
    let excerpt: String
  }

  struct Metadata {
    let title: String?
    let author: String?
    let coverPath: String?
    let opfDir: String
    let spine: [SpineItem]
    let toc: [TocItem]
  }

  private let url: URL
  private let lock = NSLock()
  private var entriesByPath: [String: Entry] = [:]
  private var lowercasedMap: [String: String] = [:]
  private(set) var metadata: Metadata?

  init(url: URL) throws {
    self.url = url
    try loadCentralDirectory()
    self.metadata = parseMetadata()
  }

  private func loadCentralDirectory() throws {
    let handle = try FileHandle(forReadingFrom: url)
    defer { try? handle.close() }

    let fileSize = try handle.seekToEnd()
    guard fileSize >= 22 else { throw NSError(domain: "EpubZip", code: 1, userInfo: [NSLocalizedDescriptionKey: "ZIP_TOO_SMALL"]) }

    let maxTail = min(fileSize, UInt64(65557))
    let tailStart = fileSize - maxTail
    try handle.seek(toOffset: tailStart)
    let tailData = try handle.readToEnd() ?? Data()

    // Locate End of Central Directory signature 0x06054b50 from the end.
    var eocdOffsetInTail: Int? = nil
    if tailData.count >= 22 {
      var idx = tailData.count - 22
      while idx >= 0 {
        if tailData[idx] == 0x50 && tailData[idx + 1] == 0x4b && tailData[idx + 2] == 0x05 && tailData[idx + 3] == 0x06 {
          eocdOffsetInTail = idx
          break
        }
        idx -= 1
      }
    }
    guard let eocdPos = eocdOffsetInTail else {
      throw NSError(domain: "EpubZip", code: 2, userInfo: [NSLocalizedDescriptionKey: "ZIP_EOCD_NOT_FOUND"])
    }

    var cdSize = UInt64(readUInt32(tailData, eocdPos + 12))
    var cdOffset = UInt64(readUInt32(tailData, eocdPos + 16))

    // Handle ZIP64 End of Central Directory Locator (0x07064b50) if present.
    if (cdOffset == 0xFFFF_FFFF || cdSize == 0xFFFF_FFFF), eocdPos >= 20 {
      let locPos = eocdPos - 20
      if tailData[locPos] == 0x50 && tailData[locPos + 1] == 0x4b && tailData[locPos + 2] == 0x06 && tailData[locPos + 3] == 0x07 {
        let zip64EocdOffset = readUInt64(tailData, locPos + 8)
        if zip64EocdOffset + 56 <= fileSize {
          try handle.seek(toOffset: zip64EocdOffset)
          if let z64 = try handle.read(upToCount: 56), z64.count == 56,
             z64[0] == 0x50 && z64[1] == 0x4b && z64[2] == 0x06 && z64[3] == 0x06 {
            cdSize = readUInt64(z64, 40)
            cdOffset = readUInt64(z64, 48)
          }
        }
      }
    }

    guard cdOffset + cdSize <= fileSize, cdSize <= 64 * 1024 * 1024 else {
      throw NSError(domain: "EpubZip", code: 3, userInfo: [NSLocalizedDescriptionKey: "ZIP_CD_INVALID"])
    }

    try handle.seek(toOffset: cdOffset)
    guard let cdData = try handle.read(upToCount: Int(cdSize)) else {
      throw NSError(domain: "EpubZip", code: 4, userInfo: [NSLocalizedDescriptionKey: "ZIP_CD_READ_FAILED"])
    }

    var pos = 0
    while pos + 46 <= cdData.count {
      guard cdData[pos] == 0x50 && cdData[pos + 1] == 0x4b && cdData[pos + 2] == 0x01 && cdData[pos + 3] == 0x02 else {
        break
      }
      let method = readUInt16(cdData, pos + 10)
      var compSize = UInt64(readUInt32(cdData, pos + 20))
      var uncompSize = UInt64(readUInt32(cdData, pos + 24))
      let nameLen = Int(readUInt16(cdData, pos + 28))
      let extraLen = Int(readUInt16(cdData, pos + 30))
      let commentLen = Int(readUInt16(cdData, pos + 32))
      var localOffset = UInt64(readUInt32(cdData, pos + 42))

      let nameStart = pos + 46
      let extraStart = nameStart + nameLen
      let nextPos = extraStart + extraLen + commentLen
      guard nextPos <= cdData.count else { break }

      // Parse ZIP64 extra field (header ID 0x0001) when 32-bit fields overflow.
      if compSize == 0xFFFF_FFFF || uncompSize == 0xFFFF_FFFF || localOffset == 0xFFFF_FFFF {
        var ep = extraStart
        let extraEnd = extraStart + extraLen
        while ep + 4 <= extraEnd {
          let headerId = readUInt16(cdData, ep)
          let fieldSize = Int(readUInt16(cdData, ep + 2))
          ep += 4
          if headerId == 0x0001, ep + fieldSize <= extraEnd {
            var fp = ep
            if uncompSize == 0xFFFF_FFFF, fp + 8 <= ep + fieldSize { uncompSize = readUInt64(cdData, fp); fp += 8 }
            if compSize == 0xFFFF_FFFF, fp + 8 <= ep + fieldSize { compSize = readUInt64(cdData, fp); fp += 8 }
            if localOffset == 0xFFFF_FFFF, fp + 8 <= ep + fieldSize { localOffset = readUInt64(cdData, fp); fp += 8 }
            break
          }
          ep += fieldSize
        }
      }

      if let rawName = String(data: cdData[nameStart..<extraStart], encoding: .utf8) {
        let normalized = normalizeZipPath(rawName)
        if !normalized.isEmpty && !normalized.hasSuffix("/") {
          let entry = Entry(
            path: normalized,
            compressionMethod: method,
            compressedSize: compSize,
            uncompressedSize: uncompSize,
            localHeaderOffset: localOffset
          )
          entriesByPath[normalized] = entry
          lowercasedMap[normalized.lowercased()] = normalized
        }
      }
      pos = nextPos
    }
  }

  func entryData(forPath rawPath: String) -> Data? {
    let cleaned = normalizeZipPath(rawPath)
    lock.lock()
    defer { lock.unlock() }
    guard let entry = entriesByPath[cleaned] ?? lowercasedMap[cleaned.lowercased()].flatMap({ entriesByPath[$0] }) else {
      return nil
    }
    guard entry.uncompressedSize <= 64 * 1024 * 1024 else { return nil }
    do {
      let handle = try FileHandle(forReadingFrom: url)
      defer { try? handle.close() }
      try handle.seek(toOffset: entry.localHeaderOffset)
      guard let localHeader = try handle.read(upToCount: 30), localHeader.count == 30,
            localHeader[0] == 0x50 && localHeader[1] == 0x4b && localHeader[2] == 0x03 && localHeader[3] == 0x04 else {
        return nil
      }
      let nameLen = UInt64(readUInt16(localHeader, 26))
      let extraLen = UInt64(readUInt16(localHeader, 28))
      let dataOffset = entry.localHeaderOffset + 30 + nameLen + extraLen
      if entry.compressedSize == 0 {
        return Data()
      }
      try handle.seek(toOffset: dataOffset)
      guard let compressed = try handle.read(upToCount: Int(entry.compressedSize)) else { return nil }
      if entry.compressionMethod == 0 {
        return compressed
      }
      if entry.compressionMethod == 8 {
        return inflateRawDeflate(compressed, expectedSize: Int(entry.uncompressedSize))
      }
      return nil
    } catch {
      return nil
    }
  }

  func entryString(forPath rawPath: String) -> String? {
    guard let data = entryData(forPath: rawPath) else { return nil }
    return String(data: data, encoding: .utf8) ?? String(data: data, encoding: .isoLatin1)
  }

  func coverImageData() -> Data? {
    guard let coverPath = metadata?.coverPath else { return nil }
    return entryData(forPath: coverPath)
  }

  func search(query: String, limit: Int = 80) -> [SearchHit] {
    let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, let meta = metadata else { return [] }
    let needle = trimmed.lowercased()
    var hits: [SearchHit] = []
    let tocByPath = Dictionary(meta.toc.map { (normalizeZipPath($0.href.components(separatedBy: "#").first ?? $0.href), $0.label) }, uniquingKeysWith: { a, _ in a })

    for (idx, item) in meta.spine.enumerated() {
      if hits.count >= limit { break }
      guard let html = entryString(forPath: item.fullPath) else { continue }
      let plain = stripHtml(html)
      guard !plain.isEmpty else { continue }
      let lower = plain.lowercased()
      var searchStart = lower.startIndex
      var matchIdx = 0
      while hits.count < limit, let range = lower.range(of: needle, range: searchStart..<lower.endIndex) {
        let excerptStart = plain.index(range.lowerBound, offsetBy: -36, limitedBy: plain.startIndex) ?? plain.startIndex
        let excerptEnd = plain.index(range.upperBound, offsetBy: 64, limitedBy: plain.endIndex) ?? plain.endIndex
        let prefix = excerptStart > plain.startIndex ? "…" : ""
        let suffix = excerptEnd < plain.endIndex ? "…" : ""
        let excerpt = prefix + String(plain[excerptStart..<excerptEnd]) + suffix
        let label = tocByPath[item.fullPath] ?? tocByPath[item.href] ?? "第 \(idx + 1) 章"
        hits.append(SearchHit(
          id: "epub:\(idx):\(matchIdx)",
          chapterIndex: idx,
          href: item.href,
          label: label,
          excerpt: excerpt
        ))
        matchIdx += 1
        searchStart = range.upperBound
      }
    }
    return hits
  }

  private func parseMetadata() -> Metadata? {
    guard let containerXml = entryString(forPath: "META-INF/container.xml") else { return nil }
    guard let opfPath = firstRegexCapture(in: containerXml, pattern: #"full-path\s*=\s*["']([^"']+)["']"#) else { return nil }
    let normalizedOpf = normalizeZipPath(opfPath)
    guard let opfXml = entryString(forPath: normalizedOpf) else { return nil }
    let opfDir: String = {
      let comps = normalizedOpf.split(separator: "/")
      return comps.count > 1 ? comps.dropLast().joined(separator: "/") + "/" : ""
    }()

    let title = firstRegexCapture(in: opfXml, pattern: #"<dc:title[^>]*>([\s\S]*?)</dc:title>"#).map(decodeXmlEntities)?.trimmingCharacters(in: .whitespacesAndNewlines)
    let author = firstRegexCapture(in: opfXml, pattern: #"<dc:creator[^>]*>([\s\S]*?)</dc:creator>"#).map(decodeXmlEntities)?.trimmingCharacters(in: .whitespacesAndNewlines)

    struct ManifestItem { let id: String; let href: String; let mediaType: String; let properties: String }
    var manifest: [String: ManifestItem] = [:]
    var manifestList: [ManifestItem] = []
    for tag in allRegexMatches(in: opfXml, pattern: #"<item\b[^>]*>"#) {
      let id = firstRegexCapture(in: tag, pattern: #"\bid\s*=\s*["']([^"']+)["']"#) ?? ""
      let href = firstRegexCapture(in: tag, pattern: #"\bhref\s*=\s*["']([^"']+)["']"#) ?? ""
      let mediaType = firstRegexCapture(in: tag, pattern: #"\bmedia-type\s*=\s*["']([^"']+)["']"#) ?? ""
      let properties = firstRegexCapture(in: tag, pattern: #"\bproperties\s*=\s*["']([^"']+)["']"#) ?? ""
      if !id.isEmpty && !href.isEmpty {
        let item = ManifestItem(id: id, href: href.removingPercentEncoding ?? href, mediaType: mediaType, properties: properties)
        manifest[id] = item
        manifestList.append(item)
      }
    }

    // Cover image detection (EPUB 3 properties="cover-image", EPUB 2 <meta name="cover">, fallback image name).
    var coverHref: String? = manifestList.first(where: { $0.properties.lowercased().contains("cover-image") })?.href
    if coverHref == nil {
      for metaTag in allRegexMatches(in: opfXml, pattern: #"<meta\b[^>]*>"#) {
        if metaTag.range(of: #"\bname\s*=\s*["']cover["']"#, options: [.regularExpression, .caseInsensitive]) != nil,
           let coverId = firstRegexCapture(in: metaTag, pattern: #"\bcontent\s*=\s*["']([^"']+)["']"#) {
          coverHref = manifest[coverId]?.href
          break
        }
      }
    }
    if coverHref == nil {
      coverHref = manifestList.first(where: {
        ($0.id.lowercased().contains("cover") || $0.href.lowercased().contains("cover")) && $0.mediaType.lowercased().hasPrefix("image/")
      })?.href
    }
    let coverPath = coverHref.map { resolveRelativePath(baseDir: opfDir, relative: $0) }

    // Spine
    var spine: [SpineItem] = []
    for tag in allRegexMatches(in: opfXml, pattern: #"<itemref\b[^>]*>"#) {
      if let idref = firstRegexCapture(in: tag, pattern: #"\bidref\s*=\s*["']([^"']+)["']"#),
         let item = manifest[idref] {
        let full = resolveRelativePath(baseDir: opfDir, relative: item.href)
        spine.append(SpineItem(id: idref, href: item.href, fullPath: full))
      }
    }

    // TOC: prefer EPUB 3 nav document, fall back to EPUB 2 NCX.
    var toc: [TocItem] = []
    if let navItem = manifestList.first(where: { $0.properties.lowercased().split(separator: " ").contains("nav") }) {
      let navFull = resolveRelativePath(baseDir: opfDir, relative: navItem.href)
      let navDir = dirPrefix(of: navFull)
      if let navHtml = entryString(forPath: navFull) {
        toc = parseEpub3Nav(navHtml, baseDir: navDir)
      }
    }
    if toc.isEmpty, let ncxItem = manifestList.first(where: { $0.mediaType.lowercased().contains("dtbncx") || $0.href.lowercased().hasSuffix(".ncx") }) {
      let ncxFull = resolveRelativePath(baseDir: opfDir, relative: ncxItem.href)
      let ncxDir = dirPrefix(of: ncxFull)
      if let ncxXml = entryString(forPath: ncxFull) {
        toc = parseNcxToc(ncxXml, baseDir: ncxDir)
      }
    }
    if toc.isEmpty {
      toc = spine.enumerated().map { idx, item in
        TocItem(id: "spine-\(idx)", label: "第 \(idx + 1) 章", href: item.fullPath, depth: 0)
      }
    }

    return Metadata(title: title, author: author, coverPath: coverPath, opfDir: opfDir, spine: spine, toc: toc)
  }

  private func parseEpub3Nav(_ html: String, baseDir: String) -> [TocItem] {
    let scope = firstRegexCapture(in: html, pattern: #"<nav\b[^>]*epub:type\s*=\s*["'][^"']*toc[^"']*["'][^>]*>([\s\S]*?)</nav>"#)
      ?? firstRegexCapture(in: html, pattern: #"<nav\b[^>]*>([\s\S]*?)</nav>"#)
      ?? html
    var items: [TocItem] = []
    var depth = 0
    let tokens = allRegexMatches(in: scope, pattern: #"<ol\b[^>]*>|</ol>|<a\b[^>]*>[\s\S]*?</a>"#)
    for token in tokens {
      let lower = token.lowercased()
      if lower.hasPrefix("<ol") {
        depth += 1
      } else if lower.hasPrefix("</ol") {
        depth = max(0, depth - 1)
      } else if let href = firstRegexCapture(in: token, pattern: #"\bhref\s*=\s*["']([^"']+)["']"#) {
        let rawLabel = stripHtml(token).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !rawLabel.isEmpty else { continue }
        let decodedHref = href.removingPercentEncoding ?? href
        let parts = decodedHref.split(separator: "#", maxSplits: 1, omittingEmptySubsequences: false)
        let resolvedFile = resolveRelativePath(baseDir: baseDir, relative: String(parts[0]))
        let target = parts.count > 1 ? "\(resolvedFile)#\(parts[1])" : resolvedFile
        items.append(TocItem(id: "nav-\(items.count)", label: rawLabel, href: target, depth: max(0, depth - 1)))
      }
    }
    return items
  }

  private func parseNcxToc(_ xml: String, baseDir: String) -> [TocItem] {
    var items: [TocItem] = []
    var depth = 0
    let tokens = allRegexMatches(in: xml, pattern: #"<navPoint\b[^>]*>|</navPoint>|<navLabel>[\s\S]*?</navLabel>|<content\b[^>]*>"#)
    var pendingLabel: String?
    for token in tokens {
      let lower = token.lowercased()
      if lower.hasPrefix("<navpoint") {
        depth += 1
        pendingLabel = nil
      } else if lower.hasPrefix("</navpoint") {
        depth = max(0, depth - 1)
      } else if lower.hasPrefix("<navlabel") {
        pendingLabel = stripHtml(token).trimmingCharacters(in: .whitespacesAndNewlines)
      } else if lower.hasPrefix("<content"), let src = firstRegexCapture(in: token, pattern: #"\bsrc\s*=\s*["']([^"']+)["']"#) {
        let label = (pendingLabel?.isEmpty == false ? pendingLabel! : "章节 \(items.count + 1)")
        let decoded = src.removingPercentEncoding ?? src
        let parts = decoded.split(separator: "#", maxSplits: 1, omittingEmptySubsequences: false)
        let resolvedFile = resolveRelativePath(baseDir: baseDir, relative: String(parts[0]))
        let target = parts.count > 1 ? "\(resolvedFile)#\(parts[1])" : resolvedFile
        items.append(TocItem(id: "ncx-\(items.count)", label: label, href: target, depth: max(0, depth - 1)))
        pendingLabel = nil
      }
    }
    return items
  }
}

private func readUInt16(_ data: Data, _ offset: Int) -> UInt16 {
  UInt16(data[offset]) | (UInt16(data[offset + 1]) << 8)
}

private func readUInt32(_ data: Data, _ offset: Int) -> UInt32 {
  UInt32(data[offset])
    | (UInt32(data[offset + 1]) << 8)
    | (UInt32(data[offset + 2]) << 16)
    | (UInt32(data[offset + 3]) << 24)
}

private func readUInt64(_ data: Data, _ offset: Int) -> UInt64 {
  UInt64(readUInt32(data, offset)) | (UInt64(readUInt32(data, offset + 4)) << 32)
}

private func inflateRawDeflate(_ compressed: Data, expectedSize: Int) -> Data? {
  var stream = compression_stream(
    dst_ptr: UnsafeMutablePointer<UInt8>.allocate(capacity: 1),
    dst_size: 0,
    src_ptr: UnsafePointer<UInt8>(bitPattern: 1)!,
    src_size: 0,
    state: nil
  )
  let dummyPtr = stream.dst_ptr
  defer { dummyPtr.deallocate() }
  guard compression_stream_init(&stream, COMPRESSION_STREAM_DECODE, COMPRESSION_ZLIB) == COMPRESSION_STATUS_OK else {
    return nil
  }
  defer { compression_stream_destroy(&stream) }

  let chunkSize = 65_536
  let dstBuffer = UnsafeMutablePointer<UInt8>.allocate(capacity: chunkSize)
  defer { dstBuffer.deallocate() }

  var output = Data()
  if expectedSize > 0 && expectedSize <= 16 * 1024 * 1024 {
    output.reserveCapacity(expectedSize)
  }

  return compressed.withUnsafeBytes { rawBuf -> Data? in
    guard let base = rawBuf.bindMemory(to: UInt8.self).baseAddress else { return Data() }
    stream.src_ptr = base
    stream.src_size = compressed.count

    while true {
      stream.dst_ptr = dstBuffer
      stream.dst_size = chunkSize
      let status = compression_stream_process(&stream, Int32(COMPRESSION_STREAM_FINALIZE.rawValue))
      let produced = chunkSize - stream.dst_size
      if produced > 0 {
        output.append(dstBuffer, count: produced)
      }
      if status == COMPRESSION_STATUS_END {
        return output
      }
      if status != COMPRESSION_STATUS_OK {
        return nil
      }
      if produced == 0 && stream.src_size == 0 {
        return output
      }
    }
  }
}

func normalizeZipPath(_ raw: String) -> String {
  let replaced = raw.replacingOccurrences(of: "\\", with: "/")
  var stack: [String] = []
  for part in replaced.split(separator: "/") {
    if part.isEmpty || part == "." { continue }
    if part == ".." {
      if !stack.isEmpty { stack.removeLast() }
    } else {
      stack.append(String(part))
    }
  }
  return stack.joined(separator: "/")
}

func resolveRelativePath(baseDir: String, relative: String) -> String {
  if relative.hasPrefix("/") { return normalizeZipPath(relative) }
  return normalizeZipPath(baseDir + relative)
}

private func dirPrefix(of fullPath: String) -> String {
  let comps = fullPath.split(separator: "/")
  return comps.count > 1 ? comps.dropLast().joined(separator: "/") + "/" : ""
}

private func firstRegexCapture(in text: String, pattern: String) -> String? {
  guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else { return nil }
  let ns = text as NSString
  guard let match = regex.firstMatch(in: text, range: NSRange(location: 0, length: ns.length)), match.numberOfRanges > 1 else {
    return nil
  }
  let range = match.range(at: 1)
  return range.location != NSNotFound ? ns.substring(with: range) : nil
}

private func allRegexMatches(in text: String, pattern: String) -> [String] {
  guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else { return [] }
  let ns = text as NSString
  return regex.matches(in: text, range: NSRange(location: 0, length: ns.length)).map { ns.substring(with: $0.range) }
}

private func decodeXmlEntities(_ text: String) -> String {
  text
    .replacingOccurrences(of: "&amp;", with: "&")
    .replacingOccurrences(of: "&lt;", with: "<")
    .replacingOccurrences(of: "&gt;", with: ">")
    .replacingOccurrences(of: "&quot;", with: "\"")
    .replacingOccurrences(of: "&apos;", with: "'")
    .replacingOccurrences(of: "&nbsp;", with: " ")
}

private func stripHtml(_ html: String) -> String {
  var result = html
  if let scriptRe = try? NSRegularExpression(pattern: #"<(script|style)[^>]*>[\s\S]*?</\1>"#, options: [.caseInsensitive]) {
    result = scriptRe.stringByReplacingMatches(in: result, range: NSRange(location: 0, length: (result as NSString).length), withTemplate: " ")
  }
  if let tagRe = try? NSRegularExpression(pattern: #"<[^>]+>"#, options: []) {
    result = tagRe.stringByReplacingMatches(in: result, range: NSRange(location: 0, length: (result as NSString).length), withTemplate: " ")
  }
  result = decodeXmlEntities(result)
  if let wsRe = try? NSRegularExpression(pattern: #"\s+"#, options: []) {
    result = wsRe.stringByReplacingMatches(in: result, range: NSRange(location: 0, length: (result as NSString).length), withTemplate: " ")
  }
  return result.trimmingCharacters(in: .whitespacesAndNewlines)
}
