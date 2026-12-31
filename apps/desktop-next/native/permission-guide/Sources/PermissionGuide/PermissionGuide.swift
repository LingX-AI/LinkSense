import AppKit
import Darwin
import PermissionFlow

@main
enum PermissionGuide {
    @MainActor
    static func main() {
        guard let request = GuideRequest(Array(CommandLine.arguments.dropFirst())) else {
            exit(EX_USAGE)
        }
        guard parentConnected(on: STDIN_FILENO) else { return }
        guard PermissionFlowResources.packageBundle != nil else { exit(EX_NOINPUT) }

        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)

        // Electron holds this pipe open without sending data. EOF ends the guide
        // even if Electron was killed without a chance to send SIGTERM.
        let parent = DispatchSource.makeReadSource(fileDescriptor: STDIN_FILENO, queue: .main)
        parent.setEventHandler { NSApp.terminate(nil) }
        parent.activate()
        signal(SIGTERM, SIG_DFL)
        DispatchQueue.main.asyncAfter(deadline: .now() + 300) { NSApp.terminate(nil) }

        // PermissionFlow owns the only panel. Let its close action reactivate
        // the previous app before terminating on the next run loop turn.
        let closed = NotificationCenter.default.addObserver(
            forName: NSWindow.willCloseNotification, object: nil, queue: .main
        ) { notification in
            guard notification.object is NSPanel else { return }
            DispatchQueue.main.async { NSApp.terminate(nil) }
        }

        let controller = PermissionFlowController(configuration: request.configuration)
        DispatchQueue.main.async {
            // EOF can race the dispatch source while AppKit is starting.
            guard parentConnected(on: STDIN_FILENO) else { exit(EXIT_SUCCESS) }
            controller.authorize(pane: request.pane, suggestedAppURLs: [request.host])
            FileHandle.standardOutput.write(Data("ready\n".utf8))
        }
        withExtendedLifetime((controller, parent, closed)) { app.run() }
    }

    static func parentConnected(on descriptor: Int32) -> Bool {
        var pipe = pollfd(fd: descriptor, events: Int16(POLLIN), revents: 0)
        return poll(&pipe, 1, 0) == 0
    }
}
