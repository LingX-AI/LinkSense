// swift-tools-version: 6.1
import PackageDescription

let package = Package(
    name: "LinkSensePermissionGuide",
    platforms: [.macOS(.v13)],
    products: [
        .executable(name: "linksense-permission-guide", targets: ["PermissionGuide"]),
    ],
    dependencies: [
        // PermissionFlow v2.11.4
        .package(
            url: "https://github.com/jaywcjlove/PermissionFlow.git",
            revision: "65434c9ae04dba97cf52c1dffbe3e4e62b547c82"
        ),
    ],
    targets: [
        .executableTarget(
            name: "PermissionGuide",
            dependencies: [.product(name: "PermissionFlow", package: "PermissionFlow")]
        ),
        .testTarget(name: "PermissionGuideTests", dependencies: ["PermissionGuide"]),
    ]
)
