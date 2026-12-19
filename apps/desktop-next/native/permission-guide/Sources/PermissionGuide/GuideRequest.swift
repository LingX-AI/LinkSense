import Foundation
import PermissionFlow

struct GuideRequest {
    let pane: PermissionFlowPane
    let configuration: PermissionFlowConfiguration
    let host: URL

    private static let languages = [
        "zh-CN": "zh-Hans", "en-US": "en", "ja-JP": "ja",
        "es-ES": "es", "pt-BR": "pt", "fr-FR": "fr",
    ]

    init?(_ arguments: [String]) {
        guard arguments.count == 3,
              let pane = PermissionFlowPane(rawValue: arguments[0]),
              pane == .accessibility || pane == .screenRecording,
              let language = Self.languages[arguments[1]],
              arguments[2].hasPrefix("/") else { return nil }

        let host = URL(fileURLWithPath: arguments[2], isDirectory: true).standardizedFileURL
        guard host.pathExtension.lowercased() == "app",
              let bundle = Bundle(url: host),
              bundle.infoDictionary?["CFBundlePackageType"] as? String == "APPL",
              let executable = bundle.executableURL,
              FileManager.default.isExecutableFile(atPath: executable.path) else { return nil }

        self.pane = pane
        self.host = host
        self.configuration = PermissionFlowConfiguration(
            promptForAccessibilityTrust: false, localeIdentifier: language
        )
    }
}
