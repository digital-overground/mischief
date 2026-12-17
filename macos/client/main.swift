import AppKit
import Darwin
import WebKit
import UserNotifications

private func ensurePrivateDirectory(_ directory: URL) throws {
    let files = FileManager.default
    try files.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    let attributes = try files.attributesOfItem(atPath: directory.path)
    guard attributes[.type] as? FileAttributeType == .typeDirectory,
          (attributes[.ownerAccountID] as? NSNumber)?.uint32Value == getuid() else {
        throw CocoaError(.fileWriteNoPermission)
    }
    try files.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory.path)
}

private let hostJobLabel = ProcessInfo.processInfo.environment["MISCHIEF_HOST_JOB_LABEL"] ?? "works.digitaloverground.mischief.host"
private let hostJobDomain = "gui/\(getuid())"
private let hostJobService = "\(hostJobDomain)/\(hostJobLabel)"

private func installHost() throws -> URL {
    let files = FileManager.default
    let root: URL
    if let override = ProcessInfo.processInfo.environment["MISCHIEF_HOST_INSTALL_ROOT"] {
        guard override.hasPrefix("/") else { throw CocoaError(.fileWriteInvalidFileName) }
        root = URL(fileURLWithPath: override, isDirectory: true)
    } else {
        root = try files.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appendingPathComponent("Mischief/Host", isDirectory: true)
    }
    try ensurePrivateDirectory(root.deletingLastPathComponent())
    try ensurePrivateDirectory(root)

    guard let resources = Bundle.main.resourceURL else { throw CocoaError(.fileNoSuchFile) }
    let revision = try Data(contentsOf: resources.appendingPathComponent("Host.revision"))
    let hasInstalledHost = files.fileExists(atPath: root.appendingPathComponent("Host.mjs").path)
    if hasInstalledHost, (try? Data(contentsOf: root.appendingPathComponent("Host.revision"))) == revision { return root }

    let backgroundEnabled = ProcessInfo.processInfo.environment["MISCHIEF_DISABLE_BACKGROUND_HOST"] != "1"
    let registered = hasInstalledHost && backgroundEnabled ? try runLaunchctl(["print", hostJobService]) == 0 : false
    if registered && !ProcessInfo.processInfo.arguments.contains("--smoke-launch-host") {
        let alert = NSAlert()
        alert.messageText = "Update Mischief Host?"
        alert.informativeText = "This app includes a different Host version. Restarting the Host disconnects VS Code and interrupts active Threads. Finish active work first, or choose Not Now and reopen Mischief later."
        alert.addButton(withTitle: "Not Now")
        alert.addButton(withTitle: "Update and Restart Host")
        guard alert.runModal() == .alertSecondButtonReturn else { return root }
    }
    let staging = root.deletingLastPathComponent().appendingPathComponent(".Host.\(UUID().uuidString).staged", isDirectory: true)
    defer { try? files.removeItem(at: staging) }
    try files.createDirectory(at: staging, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    for (name, permissions) in [("node", 0o700), ("Host.mjs", 0o600), ("Host.revision", 0o600)] {
        let destination = staging.appendingPathComponent(name)
        try files.copyItem(at: resources.appendingPathComponent(name), to: destination)
        try files.setAttributes([.posixPermissions: permissions], ofItemAtPath: destination.path)
    }
    for directory in ["bin", "npm"] {
        try files.copyItem(at: resources.appendingPathComponent(directory, isDirectory: true), to: staging.appendingPathComponent(directory, isDirectory: true))
    }
    if registered {
        guard try runLaunchctl(["bootout", hostJobService]) == 0 else { throw CocoaError(.executableLoad) }
    }
    do {
        _ = try files.replaceItemAt(root, withItemAt: staging)
    } catch {
        if registered { try? startBackgroundHost(root) }
        throw error
    }
    return root
}

private func runLaunchctl(_ arguments: [String]) throws -> Int32 {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/bin/launchctl")
    process.arguments = arguments
    process.standardOutput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice
    try process.run()
    process.waitUntilExit()
    return process.terminationStatus
}

private func startBackgroundHost(_ host: URL) throws {
    if ProcessInfo.processInfo.environment["MISCHIEF_DISABLE_BACKGROUND_HOST"] == "1" { return }
    let environment = ProcessInfo.processInfo.environment
    let files = FileManager.default
    let plist: URL
    if let override = environment["MISCHIEF_HOST_LAUNCH_AGENT_PATH"] {
        guard override.hasPrefix("/") else { throw CocoaError(.fileWriteInvalidFileName) }
        plist = URL(fileURLWithPath: override)
    } else {
        plist = files.homeDirectoryForCurrentUser.appendingPathComponent("Library/LaunchAgents/\(hostJobLabel).plist")
    }
    try files.createDirectory(at: plist.deletingLastPathComponent(), withIntermediateDirectories: true)
    var hostEnvironment: [String: String] = [:]
    for name in ["MISCHIEF_HOST_PROFILE", "MISCHIEF_HOST_SOCKET", "MISCHIEF_PROFILE_DB", "MISCHIEF_DISABLE_THREAD_NOTIFICATIONS", "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR"] {
        if let value = environment[name] { hostEnvironment[name] = value }
    }
    let job: [String: Any] = [
        "EnvironmentVariables": hostEnvironment,
        "KeepAlive": false,
        "Label": hostJobLabel,
        "ProcessType": "Background",
        "ProgramArguments": [host.appendingPathComponent("node").path, host.appendingPathComponent("Host.mjs").path, "--daemon"],
        "RunAtLoad": false,
        "StandardErrorPath": host.appendingPathComponent("Host.log").path,
        "StandardOutPath": "/dev/null",
        "Umask": 0o077,
        "WorkingDirectory": host.path,
    ]
    let data = try PropertyListSerialization.data(fromPropertyList: job, format: .xml, options: 0)
    try data.write(to: plist, options: .atomic)
    try files.setAttributes([.posixPermissions: 0o600], ofItemAtPath: plist.path)
    if try runLaunchctl(["print", hostJobService]) != 0 {
        let bootstrapped = try runLaunchctl(["bootstrap", hostJobDomain, plist.path]) == 0
        if !bootstrapped {
            guard try runLaunchctl(["print", hostJobService]) == 0 else { throw CocoaError(.executableLoad) }
        }
    }
    guard try runLaunchctl(["kickstart", hostJobService]) == 0 else { throw CocoaError(.executableLoad) }
}

private struct LibraryThread: Decodable {
    let id: String
    let owner: String?
    let name: String
    let status: String
    let unread: Bool
    let updatedAt: String
}

private struct LibraryWorkspace: Decodable {
    let path: String
    let projectRoot: String?
    let name: String
    let threads: [LibraryThread]
}

private struct HostMessage: Decodable {
    let type: String
    let pid: Int?
    let badge: Int?
    let view: String?
    let workspaces: [LibraryWorkspace]?
    let attention: Int?
    let path: String?
    let message: String?
    let state: String?
    let features: [String]?
}

final class App: NSObject, NSApplicationDelegate, NSWindowDelegate, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate, UNUserNotificationCenterDelegate {
    private let backgroundSmoke = ProcessInfo.processInfo.arguments.contains { $0.hasPrefix("--smoke-") }
    private let devClientAssets = ProcessInfo.processInfo.environment["MISCHIEF_CLIENT_ASSETS"].flatMap { path in
        path.hasPrefix("/") ? URL(fileURLWithPath: path, isDirectory: true).standardizedFileURL.resolvingSymlinksInPath() : nil
    }
    private var clientAssets: URL { devClientAssets ?? Bundle.main.resourceURL! }
    private var clientPage: URL { clientAssets.appendingPathComponent("index.html") }
    private var window: NSWindow?
    private var webView: WKWebView?
    private var bridge: Process?
    private var bridgeInput: FileHandle?
    private var bridgeOutput: FileHandle?
    private var bridgePending = Data()
    private var hostFeatures = Set<String>()
    private var hostConnecting = false
    private var hostError: String?
    private var installedHost: URL?
    private var pid: Int?
    private var badge = 0
    private var view = "home"
    private var permission = "checking"
    private var library: HostMessage?
    private var pendingSelection: String?
    private var pendingSettings = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        signal(SIGPIPE, SIG_IGN) // A closed bridge pipe is a recoverable write error.
        NSApp.setActivationPolicy(backgroundSmoke ? .accessory : .regular)
        precondition(!backgroundSmoke || NSApp.activationPolicy() == .accessory, "Smoke app must not activate")
        let menu = NSMenu()
        let app = NSMenuItem()
        app.submenu = NSMenu()
        if devClientAssets != nil {
            let reload = NSMenuItem(title: "Reload Client", action: #selector(reloadClient), keyEquivalent: "r")
            reload.target = self
            app.submenu?.addItem(reload)
        }
        let settings = NSMenuItem(title: "Settings…", action: #selector(showAppSettings), keyEquivalent: ",")
        settings.target = self
        app.submenu?.addItem(settings)
        app.submenu?.addItem(.separator())
        app.submenu?.addItem(withTitle: "Quit Mischief", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        menu.addItem(app)
        let edit = NSMenuItem(title: "Edit", action: nil, keyEquivalent: "")
        let editMenu = NSMenu(title: "Edit")
        editMenu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        edit.submenu = editMenu
        menu.addItem(edit)
        NSApp.mainMenu = menu
        UNUserNotificationCenter.current().delegate = self
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            DispatchQueue.main.async {
                self.permission = self.permissionName(settings.authorizationStatus)
                self.updatePage()
            }
        }
        do {
            let installed = try installHost()
            installedHost = installed
            try startBackgroundHost(installed)
        } catch {
            hostError = "Background Host failed: \(error.localizedDescription)"
        }
        openWindow()
        let arguments = ProcessInfo.processInfo.arguments
        if arguments.contains("--smoke-library") {
            verifyLibraryLoaded(deadline: .now() + 15)
        }
        if arguments.contains("--smoke-install-host") || arguments.contains("--smoke-launch-host") {
            if let hostError {
                fputs("\(hostError)\n", stderr)
                exit(1)
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) { NSApp.terminate(nil) }
        }
        if arguments.contains("--smoke-close") {
            let settings = NSApp.mainMenu?.items.first?.submenu?.item(withTitle: "Settings…")
            precondition(settings?.action == #selector(showAppSettings) && settings?.keyEquivalent == "," && settings?.keyEquivalentModifierMask == .command, "Missing Settings Command-comma")
            let paste = NSApp.mainMenu?.item(withTitle: "Edit")?.submenu?.item(withTitle: "Paste")
            precondition(paste?.action == #selector(NSText.paste(_:)) && paste?.keyEquivalent == "v" && paste?.keyEquivalentModifierMask == .command && paste?.target == nil, "Missing responder-chain Command-V")
            precondition(sourceLine("L87") == 87 && sourceLine("L564-L572") == 564 && sourceLine("L32-36") == 32)
            precondition(sourceLine("L0") == nil && sourceLine("L87x") == nil)
            guard let window, let webView else { fatalError("Diagnostic window did not open") }
            precondition(webView.convert(webView.bounds, to: nil).maxY <= window.contentLayoutRect.maxY, "Web content overlaps the native title bar")
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
                guard let window = self.window else { fatalError("Diagnostic window did not open") }
                window.performClose(nil)
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
                precondition(!NSApp.windows.contains(where: \.isVisible), "Window remained visible after close")
                _ = self.applicationShouldHandleReopen(NSApp, hasVisibleWindows: false)
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 3) {
                precondition(NSApp.windows.contains(where: \.isVisible), "Window did not reopen")
                NSApp.terminate(nil)
            }
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        openWindow()
        return true
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        guard let url = urls.last,
              url.scheme == "mischief-thread", url.host == "open",
              url.user == nil, url.password == nil, url.port == nil,
              url.query == nil, url.fragment == nil, url.path.hasPrefix("/") else { return }
        let threadId = String(url.path.dropFirst())
        guard UUID(uuidString: threadId) != nil else { return }
        revealThread(threadId)
    }

    @objc private func showAppSettings() {
        pendingSettings = true
        openWindow()
        updateSettings()
    }

    private func updateSettings() {
        guard pendingSettings, let webView, !webView.isLoading else { return }
        webView.evaluateJavaScript("if (window.openMischiefSettings) window.openMischiefSettings(); else window.pendingMischiefSettings = true", completionHandler: nil)
        pendingSettings = false
    }

    private func revealThread(_ threadId: String) {
        pendingSelection = threadId
        openWindow()
        updateSelection()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func applicationWillTerminate(_ notification: Notification) {
        stopHostBridge()
    }

    func windowWillClose(_ notification: Notification) {
        guard let closing = notification.object as? NSWindow else { return }
        DispatchQueue.main.async { [weak self] in
            guard let self, self.window === closing else { return }
            self.webView?.configuration.userContentController.removeScriptMessageHandler(forName: "diagnostic")
            self.webView = nil
            self.window = nil
        }
    }

    private func openWindow() {
        if let window {
            window.makeKeyAndOrderFront(nil)
        } else {
            let config = WKWebViewConfiguration()
            config.userContentController.add(self, name: "diagnostic")
            if !backgroundSmoke,
               let saved = UserDefaults.standard.dictionary(forKey: "MischiefClientView"),
               let data = try? JSONSerialization.data(withJSONObject: saved),
               let json = String(data: data, encoding: .utf8) {
                config.userContentController.addUserScript(WKUserScript(
                    source: "window.savedMischiefView = \(json)",
                    injectionTime: .atDocumentStart, forMainFrameOnly: true
                ))
            }
            let web = WKWebView(frame: .zero, configuration: config)
            web.navigationDelegate = self
            web.uiDelegate = self
            let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1200, height: 800), styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
            window.title = "Mischief"
            window.titlebarAppearsTransparent = true
            window.minSize = NSSize(width: 900, height: 600)
            window.isReleasedWhenClosed = false
            window.center()
            if !backgroundSmoke {
                window.setFrameAutosaveName("MischiefMain")
            }
            let content = NSView()
            content.wantsLayer = true
            window.contentView = content
            web.translatesAutoresizingMaskIntoConstraints = false
            content.addSubview(web)
            let visibleContent = window.contentLayoutGuide as! NSLayoutGuide
            NSLayoutConstraint.activate([
                web.topAnchor.constraint(equalTo: visibleContent.topAnchor),
                web.bottomAnchor.constraint(equalTo: content.bottomAnchor),
                web.leadingAnchor.constraint(equalTo: content.leadingAnchor),
                web.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            ])
            window.delegate = self
            self.window = window
            self.webView = web
            web.loadFileURL(clientPage, allowingReadAccessTo: clientAssets)
            window.makeKeyAndOrderFront(nil)
        }
        if !backgroundSmoke { NSApp.activate(ignoringOtherApps: true) }
    }

    private func updateWindowAppearance(_ body: [String: Any]) {
        guard let mode = body["mode"] as? String, ["system", "light", "dark"].contains(mode),
              let background = body["background"] as? String, background.count == 7,
              background.first == "#", let value = UInt32(background.dropFirst(), radix: 16) else { return }
        window?.appearance = mode == "system" ? nil : NSAppearance(named: mode == "dark" ? .darkAqua : .aqua)
        window?.contentView?.layer?.backgroundColor = NSColor(srgbRed: CGFloat((value >> 16) & 255) / 255, green: CGFloat((value >> 8) & 255) / 255, blue: CGFloat(value & 255) / 255, alpha: 1).cgColor
    }

    private func restartHost() {
        guard pid == nil, !hostConnecting else { return }
        do {
            let installed = try installedHost ?? installHost()
            installedHost = installed
            try startBackgroundHost(installed)
            startHost()
        } catch {
            hostError = "Background Host failed: \(error.localizedDescription)"
            updatePage()
        }
    }

    private func addWorkspace() {
        let panel = NSOpenPanel()
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.begin { response in
            if response == .OK, let path = panel.url?.path {
                self.send(["type": "command", "action": "addWorkspace", "path": path])
            }
        }
    }

    @objc private func reloadClient() {
        webView?.reloadFromOrigin()
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        guard prompt == "Rename Thread", frame.isMainFrame, let window else {
            completionHandler(nil)
            return
        }
        let alert = NSAlert()
        alert.messageText = prompt
        alert.addButton(withTitle: "Rename")
        alert.addButton(withTitle: "Cancel")
        let input = NSTextField(string: defaultText ?? "")
        input.frame = NSRect(x: 0, y: 0, width: 280, height: 24)
        alert.accessoryView = input
        alert.beginSheetModal(for: window) { response in
            completionHandler(response == .alertFirstButtonReturn ? input.stringValue : nil)
        }
        if backgroundSmoke {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
                precondition(window.attachedSheet === alert.window && alert.window.isVisible, "Rename sheet is not visible")
                input.stringValue = "Renamed UI smoke Thread"
                window.endSheet(alert.window, returnCode: .alertFirstButtonReturn)
            }
        }
    }

    private func browserLink(_ action: WKNavigationAction) -> URL? {
        guard action.navigationType == .linkActivated,
              let url = action.request.url,
              let scheme = url.scheme?.lowercased(),
              (scheme == "http" || scheme == "https"),
              url.host?.isEmpty == false else { return nil }
        return url
    }

    private func openBrowserLink(_ url: URL) {
        if backgroundSmoke {
            if let data = try? JSONSerialization.data(withJSONObject: url.absoluteString, options: .fragmentsAllowed),
               let json = String(data: data, encoding: .utf8) {
                webView?.evaluateJavaScript("window.externalLinksForSmoke?.(\(json))", completionHandler: nil)
            }
        } else {
            NSWorkspace.shared.open(url)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if action.targetFrame == nil {
            decisionHandler(.allow)
        } else if let url = browserLink(action) {
            openBrowserLink(url)
            decisionHandler(.cancel)
        } else {
            decisionHandler(action.request.url?.isFileURL == true && action.request.url?.path == clientPage.path ? .allow : .cancel)
        }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = browserLink(action) { openBrowserLink(url) }
        return nil
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        updatePage()
        updateLibrary()
        updateSelection()
        updateSettings()
        if ProcessInfo.processInfo.arguments.contains("--smoke-thread"),
           let scriptPath = ProcessInfo.processInfo.environment["MISCHIEF_THREAD_SMOKE_SCRIPT"] {
            do {
                let script = try String(contentsOfFile: scriptPath, encoding: .utf8)
                webView.callAsyncJavaScript(script, arguments: [:], in: nil, in: .page, completionHandler: { result in
                    switch result {
                    case .success: NSApp.terminate(nil)
                    case .failure(let error):
                        fputs("Thread UI smoke failed: \(error)\n", stderr)
                        exit(1)
                    }
                })
            } catch {
                fputs("Thread UI smoke script failed: \(error)\n", stderr)
                exit(1)
            }
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], body["type"] as? String == "command", let action = body["action"] as? String else { return }
        switch action {
        case "ready":
            if message.frameInfo.isMainFrame, !backgroundSmoke,
               let saved = UserDefaults.standard.dictionary(forKey: "MischiefAppearance"),
               let data = try? JSONSerialization.data(withJSONObject: ["type": "appearance", "value": saved]) {
                forwardHostMessage(data)
            }
            // Re-subscribe so snapshots and pending interactions reach the mounted page.
            if installedHost != nil { startHost() } else { updatePage() }
        case "appearanceChanged":
            guard message.frameInfo.isMainFrame, message.webView === webView else { return }
            updateWindowAppearance(body)
        case "setAppearance":
            guard message.frameInfo.isMainFrame, message.webView === webView, !backgroundSmoke,
                  let value = body["value"] as? [String: String], value.count == 3,
                  let mode = value["mode"], ["system", "light", "dark"].contains(mode),
                  let light = value["light"], light.count <= 32,
                  let dark = value["dark"], dark.count <= 32 else { return }
            UserDefaults.standard.set(value, forKey: "MischiefAppearance")
        case "copyTranscriptText":
            guard message.frameInfo.isMainFrame, message.webView === webView else { return }
            copyTranscriptText(body)
        case "rememberClientView":
            guard message.frameInfo.isMainFrame, !backgroundSmoke else { return }
            var state: [String: Any] = [:]
            if let threadId = body["threadId"] as? String, UUID(uuidString: threadId) != nil {
                state["threadId"] = threadId
            }
            if let width = body["navigatorWidth"] as? Double, (220...16_384).contains(width) {
                state["navigatorWidth"] = width
            }
            UserDefaults.standard.set(state, forKey: "MischiefClientView")
        case "restart":
            restartHost()
        case "reconnect":
            if pid == nil, !hostConnecting { startHost() }
        case "notify", "refresh":
            send(["type": "command", "action": action])
        case "addWorkspace":
            addWorkspace()
        case "deactivateWorkspace":
            guard let path = body["path"] as? String, library?.workspaces?.contains(where: { $0.path == path }) == true else { return }
            send(["type": "command", "action": action, "path": path])
        case "workspaceContext":
            guard hostFeatures.contains("workspaceContext") else { unsupportedHostAction(body); return }
            guard let path = body["path"] as? String,
                  library?.workspaces?.contains(where: { $0.path == path }) == true else { return }
            send(body)
        case "projectPreview", "projectSave", "projectBranches", "projectIssueRepository", "projectIssues", "projectCreate":
            guard hostFeatures.contains("projects") else { unsupportedHostAction(body); return }
            guard let project = body["project"] as? String,
                  library?.workspaces?.contains(where: { $0.projectRoot == project }) == true else { return }
            send(body)
        case "agentStatus", "appSettings", "setAppSetting":
            send(body)
        case "findMyProjects", "workspaceActivateFromHistory":
            guard message.frameInfo.isMainFrame, message.webView === webView else { return }
            guard hostFeatures.contains("findMyProjects") else { unsupportedHostAction(body); return }
            send(body)
        case "workspaceInventory":
            guard hostFeatures.contains(action) else { unsupportedHostAction(body); return }
            send(body)
        case "workspaceStatus":
            guard hostFeatures.contains("projects") else { unsupportedHostAction(body); return }
            send(body)
        case "workspaceActivateDiscovered":
            guard hostFeatures.contains(action) else { unsupportedHostAction(body); return }
            send(body)
        case "agentInstall":
            guard let agentId = body["agentId"] as? String,
                  ["magpi-acp", "claude-agent-acp", "codex-acp"].contains(agentId) else { return }
            send(body)
        case "threadCreate", "agentHistory", "threadAdopt":
            guard let workspace = body["cwd"] as? String,
                  library?.workspaces?.contains(where: { $0.path == workspace }) == true,
                  let agentId = body["agentId"] as? String,
                  ["magpi-acp", "claude-agent-acp", "codex-acp"].contains(agentId) else { return }
            if action == "threadCreate" && body["deferSession"] as? Bool == true && pid != nil && !hostFeatures.contains("hostTurnQueue") {
                unsupportedHostAction(body)
                return
            }
            if action == "threadAdopt" {
                guard let threadId = body["threadId"] as? String, UUID(uuidString: threadId) != nil,
                      let sessionId = body["sessionId"] as? String, !sessionId.isEmpty else { return }
            }
            send(body)
        case "threadFork":
            guard let threadId = body["threadId"] as? String, UUID(uuidString: threadId) != nil,
                  let forkId = body["forkId"] as? String, UUID(uuidString: forkId) != nil,
                  let messageId = body["messageId"] as? String, !messageId.isEmpty else { return }
            send(body)
        case "threadTranscript", "threadLoad", "threadPrompt", "threadCancel", "threadRetry", "threadSteer", "threadRename", "threadRemove", "threadSetConfig", "acpRespondPermission", "acpRespondElicitation":
            guard let threadId = body["threadId"] as? String,
                  UUID(uuidString: threadId) != nil else { return }
            if action == "threadTranscript" && pid != nil && !hostFeatures.contains("positionedTranscript") {
                unsupportedHostAction(body)
                return
            }
            if action == "threadSteer" && pid != nil && !hostFeatures.contains("hostTurnQueue") {
                unsupportedHostAction(body)
                return
            }
            if action == "threadPrompt" || action == "threadRetry" {
                guard pid == nil || hostFeatures.contains("hostTurnQueue") else { unsupportedHostAction(body); return }
                var request = body
                request["client"] = "macos"
                send(request)
            } else {
                send(body)
            }
        case "openFile":
            guard let path = body["path"] as? String,
                  let workspace = body["workspace"] as? String else { return }
            openFile(path, in: workspace, line: body["line"] as? Int)
        case "openTranscriptLink":
            guard let href = body["href"] as? String,
                  let workspace = body["workspace"] as? String else { return }
            let parts = href.split(separator: "#", maxSplits: 1, omittingEmptySubsequences: false)
            guard let path = parts.first, !path.isEmpty else { return }
            openFile(String(path), in: workspace, line: parts.count == 2 ? sourceLine(parts[1]) : nil)
        case "openWorkspace", "openThread":
            guard let path = body["path"] as? String, library?.workspaces?.contains(where: { $0.path == path }) == true else { return }
            if action == "openThread" {
                guard let threadId = body["threadId"] as? String, library?.workspaces?.contains(where: { $0.path == path && $0.threads.contains(where: { $0.id == threadId }) }) == true else { return }
                send(["type": "command", "action": action, "path": path, "threadId": threadId])
            } else {
                send(["type": "command", "action": action, "path": path])
            }
        default: break
        }
    }

    private func startHost() {
        stopHostBridge()
        clearHostState()
        hostConnecting = true
        hostError = nil
        guard let resources = Bundle.main.resourceURL else { return }
        let process = Process()
        let input = Pipe()
        let output = Pipe()
        process.executableURL = resources.appendingPathComponent("node")
        process.arguments = [resources.appendingPathComponent("HostBridge.mjs").path]
        process.standardInput = input
        process.standardOutput = output
        let readable = output.fileHandleForReading
        do {
            try process.run()
            bridge = process
            bridgeInput = input.fileHandleForWriting
            bridgeOutput = readable
            readable.readabilityHandler = { [weak self] handle in
                let chunk = handle.availableData
                if chunk.isEmpty { handle.readabilityHandler = nil }
                DispatchQueue.main.async { [weak self] in
                    guard let self, self.bridgeOutput === handle else { return }
                    if chunk.isEmpty {
                        self.hostBridgeDisconnected()
                    } else {
                        self.receiveBridge(chunk)
                    }
                }
            }
        } catch {
            hostConnecting = false
            hostError = "Could not start Host connection: \(error.localizedDescription)"
        }
        updatePage()
    }

    private func receiveBridge(_ chunk: Data) {
        bridgePending.append(chunk)
        while let newline = bridgePending.firstIndex(of: 10) {
            let line = Data(bridgePending.prefix(upTo: newline))
            bridgePending.removeSubrange(...newline)
            guard let message = try? JSONDecoder().decode(HostMessage.self, from: line) else { continue }
            handle(message)
            forwardHostMessage(line)
        }
    }

    private func stopHostBridge() {
        bridgeOutput?.readabilityHandler = nil
        try? bridgeInput?.close()
        bridgeInput = nil
        bridgeOutput = nil
        bridge = nil
        bridgePending = Data()
    }

    private func clearHostState() {
        hostFeatures = []
        pid = nil
        badge = 0
        NSApp.dockTile.badgeLabel = nil
    }

    private func hostBridgeDisconnected() {
        stopHostBridge()
        clearHostState()
        hostConnecting = false
        hostError = "Host connection process stopped."
        updatePage()
    }

    private func handle(_ message: HostMessage) {
        switch message.type {
        case "hello":
            hostFeatures = Set(message.features ?? [])
        case "hostConnection":
            clearHostState()
            hostConnecting = message.state == "connecting"
            hostError = message.message
            updatePage()
        case "state":
            guard let pid = message.pid, pid > 0, let badge = message.badge, badge >= 0,
                  let view = message.view, ["home", "diagnostic"].contains(view) else { return }
            hostConnecting = false
            hostError = nil
            self.pid = pid
            self.badge = badge
            self.view = view
            NSApp.dockTile.badgeLabel = badge == 0 ? nil : String(badge)
            updatePage()
        case "library":
            guard let attention = message.attention, attention >= 0, message.workspaces != nil else { return }
            library = message
            badge = attention
            NSApp.dockTile.badgeLabel = attention == 0 ? nil : String(attention)
            updatePage()
            updateLibrary()
        case "openWorkspace":
            guard let path = message.path, let workspace = library?.workspaces?.first(where: { $0.path == path }),
                  let code = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.microsoft.VSCode") else { return }
            NSWorkspace.shared.open([URL(fileURLWithPath: workspace.path)], withApplicationAt: code, configuration: NSWorkspace.OpenConfiguration()) { _, error in
                if let error { NSLog("Could not open VS Code: %@", error.localizedDescription) }
            }
        case "notify":
            guard message.view == "diagnostic" else { return }
            requestNotification()
        case "error":
            if pid == nil {
                hostError = message.message ?? "Background Host rejected the connection."
                updatePage()
            }
        default: break
        }
    }

    private func copyTranscriptText(_ body: [String: Any]) {
        guard let requestId = body["requestId"] as? String, requestId.count <= 128 else { return }
        var result: [String: Any] = ["type": "result", "requestId": requestId]
        if let text = body["text"] as? String, !text.isEmpty, text.utf8.count <= 1_048_576 {
            let pasteboard = NSPasteboard.general
            pasteboard.clearContents()
            if pasteboard.setString(text, forType: .string) {
                result["value"] = true
            } else {
                result["error"] = "Could not write to the system clipboard"
            }
        } else {
            result["error"] = "Invalid clipboard text"
        }
        if let data = try? JSONSerialization.data(withJSONObject: result) {
            forwardHostMessage(data)
        }
    }

    private func unsupportedHostAction(_ body: [String: Any]) {
        guard let requestId = body["requestId"] as? String,
              let data = try? JSONSerialization.data(withJSONObject: [
                "type": "result",
                "requestId": requestId,
                "error": "Installed Host lacks this action. Update the Host when no turns are active."
              ]) else { return }
        forwardHostMessage(data)
    }

    private func send(_ message: [String: Any]) {
        if let bridgeInput, let data = try? JSONSerialization.data(withJSONObject: message) {
            do {
                try bridgeInput.write(contentsOf: data + Data([10]))
                return
            } catch {
                hostBridgeDisconnected()
            }
        }
        if let requestId = message["requestId"] as? String,
           let data = try? JSONSerialization.data(withJSONObject: ["type": "result", "requestId": requestId, "error": "Mischief Host disconnected; draft kept. Reconnect before retrying."]) {
            forwardHostMessage(data)
        }
    }

    private func sourceLine(_ fragment: Substring) -> Int? {
        guard fragment.range(of: #"\AL[1-9][0-9]*(?:-L?[1-9][0-9]*)?\z"#, options: .regularExpression) != nil else { return nil }
        return Int(fragment.dropFirst().prefix(while: { $0 != "-" }))
    }

    private func openFile(_ requestedPath: String, in workspace: String, line: Int?) {
        guard library?.workspaces?.contains(where: { $0.path == workspace }) == true,
              requestedPath.count <= 32_768,
              let decoded = requestedPath.removingPercentEncoding else { return }
        let root = URL(fileURLWithPath: workspace).resolvingSymlinksInPath().standardizedFileURL
        let requested = decoded.hasPrefix("/")
            ? URL(fileURLWithPath: decoded)
            : root.appendingPathComponent(decoded)
        let candidate = requested.resolvingSymlinksInPath().standardizedFileURL
        guard candidate.path == root.path || candidate.path.hasPrefix(root.path + "/"),
              FileManager.default.fileExists(atPath: candidate.path) else { return }
        if let line, line > 0,
           let app = NSWorkspace.shared.urlForApplication(toOpen: candidate),
           Bundle(url: app)?.bundleIdentifier == "com.apple.dt.Xcode" {
            let xed = Process()
            xed.executableURL = app.appendingPathComponent("Contents/Developer/usr/bin/xed")
            xed.arguments = ["--line", String(line), candidate.path]
            xed.terminationHandler = { process in
                if process.terminationStatus != 0 {
                    DispatchQueue.main.async { NSWorkspace.shared.open(candidate) }
                }
            }
            if (try? xed.run()) != nil { return }
        }
        NSWorkspace.shared.open(candidate)
    }

    private func forwardHostMessage(_ data: Data) {
        guard let webView, let json = String(data: data, encoding: .utf8) else { return }
        webView.evaluateJavaScript("window.receiveDiagnostic?.(\(json))", completionHandler: nil)
    }

    private func updatePage() {
        guard let webView else { return }
        let status = hostConnecting ? "connecting" : (pid == nil ? "stopped" : "running")
        let state: [String: Any] = ["type": "state", "host": status, "hostError": hostError as Any? ?? NSNull(), "pid": pid as Any? ?? NSNull(), "badge": badge, "view": view, "permission": permission]
        guard let data = try? JSONSerialization.data(withJSONObject: state), let json = String(data: data, encoding: .utf8) else { return }
        webView.evaluateJavaScript("window.receiveDiagnostic?.(\(json))", completionHandler: nil)
    }

    private func updateLibrary() {
        guard let webView, let library, let workspaces = library.workspaces, let attention = library.attention else { return }
        let entries: [[String: Any]] = workspaces.map { workspace in
            ["path": workspace.path, "projectRoot": workspace.projectRoot as Any? ?? NSNull(), "name": workspace.name,
             "threads": workspace.threads.map { ["id": $0.id, "owner": $0.owner as Any? ?? NSNull(), "name": $0.name, "status": $0.status, "unread": $0.unread, "updatedAt": $0.updatedAt] }]
        }
        let data: [String: Any] = ["type": "library", "workspaces": entries, "attention": attention]
        guard let jsonData = try? JSONSerialization.data(withJSONObject: data), let json = String(data: jsonData, encoding: .utf8) else { return }
        webView.evaluateJavaScript("if (window.receiveDiagnostic) window.receiveDiagnostic(\(json)); else window.pendingLibrary = \(json)", completionHandler: nil)
    }

    private func updateSelection() {
        guard let webView, let threadId = pendingSelection, !webView.isLoading else { return }
        let id = jsonString(threadId)
        webView.evaluateJavaScript("if (window.selectThread) window.selectThread(\(id)); else window.pendingThreadId = \(id)", completionHandler: nil)
        pendingSelection = nil
    }

    private func jsonString(_ text: String) -> String {
        let data = try! JSONSerialization.data(withJSONObject: [text])
        return String(data: data, encoding: .utf8)!.dropFirst().dropLast().description
    }

    private func verifyLibraryLoaded(deadline: DispatchTime) {
        let probe = """
            window.libraryReady === true &&
            getComputedStyle(document.body).fontFamily.includes('IBM Plex Sans') &&
            getComputedStyle(document.querySelector('#workspace-title')).fontFamily.includes('Lilex') &&
            document.fonts.check('13px "IBM Plex Sans"') &&
            document.fonts.check('11px "Lilex"')
            """
        webView?.evaluateJavaScript(probe) { result, _ in
            if result as? Bool == true {
                NSApp.terminate(nil)
            } else if DispatchTime.now() < deadline {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
                    self.verifyLibraryLoaded(deadline: deadline)
                }
            } else {
                fputs("Library or bundled fonts did not load: \(self.hostError ?? "no Host error")\n", stderr)
                exit(1)
            }
        }
    }

    private func permissionName(_ status: UNAuthorizationStatus) -> String {
        switch status {
        case .authorized, .provisional, .ephemeral: "authorized"
        case .denied: "denied (enable in System Settings)"
        case .notDetermined: "not requested"
        @unknown default: "unknown"
        }
    }

    private func requestNotification() {
        let center = UNUserNotificationCenter.current()
        center.requestAuthorization(options: [.alert, .sound, .badge]) { granted, error in
            DispatchQueue.main.async {
                self.permission = error?.localizedDescription ?? (granted ? "authorized" : "denied (enable in System Settings)")
                self.updatePage()
                guard granted else { return }
                let content = UNMutableNotificationContent()
                content.title = "Mischief diagnostic"
                content.body = "Open the diagnostic view"
                content.userInfo = ["view": "diagnostic"]
                center.add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)) { error in
                    if let error { NSLog("Notification failed: %@", error.localizedDescription) }
                }
            }
        }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
        DispatchQueue.main.async {
            let info = response.notification.request.content.userInfo
            if info["view"] as? String == "diagnostic" {
                self.openWindow()
                self.send(["type": "command", "action": "navigate", "view": "diagnostic"])
            } else if let workspace = info["workspace"] as? String, let threadId = info["threadId"] as? String {
                self.revealThread(threadId)
                if self.library?.workspaces?.contains(where: { $0.path == workspace && $0.threads.contains(where: { $0.id == threadId }) }) == true {
                    self.send(["type": "command", "action": "openThread", "path": workspace, "threadId": threadId])
                }
            }
            completionHandler()
        }
    }
}

let app = NSApplication.shared
let delegate = App()
app.delegate = delegate
app.run()
