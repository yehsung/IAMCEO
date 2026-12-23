// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "IAMCEO",
    platforms: [.macOS(.v14), .iOS(.v17)],
    products: [.executable(name: "IAMCEO", targets: ["IAMCEO"])],
    dependencies: [.package(url: "https://github.com/migueldeicaza/SwiftTerm", exact: "1.18.0")],
    targets: [
        .target(name: "AttachmentException", path: "Sources/AttachmentException", publicHeadersPath: "include"),
        .executableTarget(name: "IAMCEO", dependencies: ["AttachmentException", .product(name: "SwiftTerm", package: "SwiftTerm")], path: "Sources",
                          // 0.3.4: 위젯과 함께 쓰는 값·글(IAMCEOGlance)도 같은 모듈이다. 위젯 확장(IAMCEOWidgets)은 iPhone 에만 있다(project.yml).
                          exclude: ["AttachmentException", "IAMCEOWidgets", "IAMCEONotify"], sources: ["IAMCEO", "IAMCEOGlance"]),
        .testTarget(name: "IAMCEOTests", dependencies: ["IAMCEO", "AttachmentException"], path: "Tests/IAMCEOTests")
    ],
    swiftLanguageModes: [.v6]
)
