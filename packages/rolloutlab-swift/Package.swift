// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "RolloutLab",
    platforms: [.iOS(.v15), .macOS(.v12), .tvOS(.v15), .watchOS(.v8)],
    products: [
        .library(name: "RolloutLab", targets: ["RolloutLab"])
    ],
    targets: [
        .target(
            name: "RolloutLab",
            swiftSettings: [.enableExperimentalFeature("StrictConcurrency")]
        ),
        .testTarget(
            name: "RolloutLabTests",
            dependencies: ["RolloutLab"],
            resources: [.copy("Fixtures")]
        ),
    ]
)
