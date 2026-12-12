import AppIntents
import Foundation

/// Shortcuts supplies text (for example, from Dictate Text). The app opens to
/// review it in the existing composer. There is no remote operation in this intent.
@available(iOS 16.0, *)
struct UmedaDraftMessageIntent: AppIntent {
  static var title: LocalizedStringResource = "Draft Text in Umeda"
  static var description = IntentDescription("Open Umeda with your text ready to add to a new or existing task.")
  static var openAppWhenRun: Bool = true
  static var authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication

  @Parameter(title: "Text")
  var text: String

  static var parameterSummary: some ParameterSummary {
    Summary("Draft \(\.$text) in Umeda")
  }

  func perform() async throws -> some IntentResult {
    try UmedaShortcutInbox.write(text, version: 2)
    return .result()
  }
}

@available(iOS 16.0, *)
struct UmedaRunNewTaskIntent: AppIntent {
  static var title: LocalizedStringResource = "Run New Task in Umeda"
  static var description = IntentDescription("Use your text to start a new task on your computer when Umeda opens.")
  static var openAppWhenRun: Bool = true
  static var authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication

  @Parameter(title: "Text")
  var text: String

  static var parameterSummary: some ParameterSummary {
    Summary("Run a new task in Umeda with \(\.$text)")
  }

  func perform() async throws -> some IntentResult {
    try UmedaShortcutInbox.write(text, version: 3)
    return .result()
  }
}

private enum UmedaShortcutInbox {
  static func write(_ text: String, version: Int) throws {
    let draft = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !draft.isEmpty, draft.utf8.count <= 60 * 1024 else { throw DraftError.invalidText }
    let caches = try FileManager.default.url(for: .cachesDirectory, in: .userDomainMask,
                                            appropriateFor: nil, create: true)
    let inbox = caches.appendingPathComponent("umeda-shortcut-drafts", isDirectory: true)
    try FileManager.default.createDirectory(at: inbox, withIntermediateDirectories: true)
    let file = inbox.appendingPathComponent(UUID().uuidString.lowercased() + ".json")
    let payload = try JSONEncoder().encode(Draft(version: version, text: draft))
    try payload.write(to: file, options: [.atomic, .completeFileProtection])
  }

  private struct Draft: Encodable {
    let version: Int
    let text: String
  }

  private enum DraftError: LocalizedError {
    case invalidText

    var errorDescription: String? {
      String(localized: "Dictate a message within 60 KB.")
    }
  }
}
