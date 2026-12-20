// swift-tools-version: 5.9
import PackageDescription

let package = Package(
  name: "UmedaRemoteCredentials",
  platforms: [.macOS(.v12), .iOS(.v16)],
  products: [
    .library(name: "UmedaRemoteCredentials", targets: ["UmedaRemoteCredentials"]),
    .executable(name: "cindy-macos-remote-credentials", targets: ["CredentialHost"]),
    .executable(name: "cindy-remote-unlock-inspect", targets: ["UnlockInspect"]),
  ],
  dependencies: [.package(url: "https://github.com/airsidemobile/JOSESwift.git", exact: "3.0.0")],
  targets: [
    .target(name: "DesktopNativeCaller"),
    .executableTarget(name: "CredentialHost", dependencies: ["UmedaRemoteCredentials", "DesktopNativeCaller"]),
    .executableTarget(name: "UnlockInspect", dependencies: ["UmedaRemoteCredentials"]),
    .target(name: "UmedaRemoteCredentials", dependencies: ["JOSESwift"], resources: [.process("Resources")]),
    .testTarget(name: "UmedaRemoteCredentialsTests", dependencies: ["UmedaRemoteCredentials"]),
  ]
)
