import Foundation
import PermissionFlow
import Testing
@testable import PermissionGuide

@Test func resolvesEachLocaleFromThePackagedPermissionFlowResources() throws {
    let host = try makeHostApp()
    defer { try? FileManager.default.removeItem(at: host) }
    // SwiftPM hosts tests in its toolchain process. Register the adjacent
    // resource bundle so PermissionFlow can locate it via Bundle.allBundles.
    final class TestBundleMarker {}
    let testBundle = Bundle(for: TestBundleMarker.self)
    let adjacent = testBundle.bundleURL.deletingLastPathComponent()
        .appending(path: "\(PermissionFlowResources.resourceBundleName).bundle")
    let resources = try #require(Bundle(url: adjacent))
    #expect(PermissionFlowResources.packageBundle == resources)
    let locales = [
        ("zh-CN", "zh-Hans", "辅助功能", "屏幕录制"),
        ("en-US", "en", "Accessibility", "Screen Recording"),
        ("ja-JP", "ja", "アクセシビリティ", "画面収録"),
        ("es-ES", "es", "Accesibilidad", "Grabación de pantalla"),
        ("pt-BR", "pt", "Acessibilidade", "Gravação de tela"),
        ("fr-FR", "fr", "Accessibilité", "Enregistrement de l’écran"),
    ]

    for (locale, language, accessibility, recording) in locales {
        let request = try #require(GuideRequest(["accessibility", locale, host.path]))
        #expect(request.pane == .accessibility)
        #expect(request.host == host)
        #expect(request.configuration.localeIdentifier == language)
        #expect(!request.configuration.promptForAccessibilityTrust)
        #expect(PermissionFlowResources.localizedString(
            for: PermissionFlowResources.accessibilityNameKey, localeIdentifier: language
        ) == accessibility)
        #expect(PermissionFlowResources.localizedString(
            for: "permission_flow.pane.screen_recording", localeIdentifier: language
        ) == recording)
    }
    let recording = try #require(GuideRequest(["screenRecording", "en-US", host.path]))
    #expect(recording.pane == .screenRecording)
}

@Test func rejectsUnknownPanesLocalesPathsAndExtraArguments() throws {
    let host = try makeHostApp()
    defer { try? FileManager.default.removeItem(at: host) }
    for arguments in [
        [], ["accessibility", "en-US"], ["accessibility", "en-US", host.path, "extra"],
        ["camera", "en-US", host.path], ["fullDiskAccess", "en-US", host.path],
        ["accessibility", "en", host.path], ["screenRecording", "de-DE", host.path],
        ["accessibility", "en-US", "Relative.app"], ["accessibility", "en-US", host.absoluteString],
        ["accessibility", "en-US", host.appending(path: "Contents").path],
        ["accessibility", "en-US", host.appending(path: "Missing.app").path],
    ] {
        #expect(GuideRequest(arguments) == nil)
    }
}

private func makeHostApp() throws -> URL {
    let host = FileManager.default.temporaryDirectory
        .appending(path: "Host \(UUID()).app", directoryHint: .isDirectory)
    let macOS = host.appending(path: "Contents/MacOS")
    try FileManager.default.createDirectory(at: macOS, withIntermediateDirectories: true)
    let info = ["CFBundleExecutable": "Host", "CFBundlePackageType": "APPL"]
    let data = try PropertyListSerialization.data(fromPropertyList: info, format: .binary, options: 0)
    try data.write(to: host.appending(path: "Contents/Info.plist"))
    let executable = macOS.appending(path: "Host")
    try Data().write(to: executable)
    try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: executable.path)
    return host
}

@Test func closedOrReadableParentPipeCancelsBeforeOpeningSettings() throws {
    let pipe = Pipe()
    let parent = pipe.fileHandleForReading.fileDescriptor
    #expect(PermissionGuide.parentConnected(on: parent))
    try pipe.fileHandleForWriting.close()
    #expect(!PermissionGuide.parentConnected(on: parent))

    let readable = Pipe()
    try readable.fileHandleForWriting.write(contentsOf: Data([1]))
    #expect(!PermissionGuide.parentConnected(on: readable.fileHandleForReading.fileDescriptor))
}
