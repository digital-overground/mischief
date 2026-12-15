import AppKit
import CryptoKit
import Network
import UserNotifications

private struct NotificationAction: Codable {
    enum Kind: String, Codable { case none, choice, textReply, openVSCode, openMischief, openThread }
    struct Options: Codable { let threadId: UUID }
    let kind: Kind
    let options: Options?

    var valid: Bool {
        if kind == .openThread { return options != nil }
        return kind == .openVSCode || options == nil
    }
}

private struct MenuAction: Codable {
    let id: String
    let title: String
    let action: NotificationAction

    func native(category: String) -> UNNotificationAction {
        let identifier = "menu:\(category):\(id)"
        if action.kind == .textReply {
            return UNTextInputNotificationAction(identifier: identifier, title: title,
                                                 textInputButtonTitle: "Send", textInputPlaceholder: "")
        }
        return UNNotificationAction(identifier: identifier, title: title)
    }
}

private struct NotificationRequest: Decodable {
    let message: String
    let reason: String
    let action: NotificationAction
    let actions: [MenuAction]?
    let hostSocket: String
}

private struct MenuResponse: Encodable {
    let actionId: String
    let text: String?
}

final class Notifier: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
    private let inbox = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Library/Application Support/Mischief/Notifications", isDirectory: true)
    private var posting: Task<Void, Never>?

    func applicationWillFinishLaunching(_ notification: Notification) {
        UNUserNotificationCenter.current().delegate = self
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        for url in urls {
            guard url.isFileURL, url.pathExtension == "json",
                  let id = UUID(uuidString: url.deletingPathExtension().lastPathComponent),
                  url.deletingLastPathComponent().standardizedFileURL.path == inbox.path,
                  let info = try? url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey]),
                  info.isRegularFile == true, info.isSymbolicLink == false,
                  let size = info.fileSize, size <= 12_288,
                  let data = try? Data(contentsOf: url),
                  let request = try? JSONDecoder().decode(NotificationRequest.self, from: data),
                  (1...500).contains(request.message.utf16.count),
                  (1...100).contains(request.reason.utf16.count), request.action.valid,
                  request.action.kind != .choice, request.action.kind != .textReply else { continue }
            let actions = request.actions ?? []
            guard actions.count <= 4, Set(actions.map(\.id)).count == actions.count,
                  actions.allSatisfy({ $0.id.range(of: #"\A[a-zA-Z0-9_-]{1,64}\z"#, options: .regularExpression) != nil &&
                      (1...60).contains($0.title.utf16.count) && $0.action.valid && $0.action.kind != .none }) else { continue }
            do {
                try FileManager.default.removeItem(at: url)
            } catch {
                log("Could not consume notification \(id): \(error.localizedDescription)")
                continue
            }
            let previous = posting
            posting = Task { @MainActor in
                // Registering categories replaces the whole set, so serialize posts.
                await previous?.value
                await post(request, id: id)
            }
        }
    }

    @MainActor private func post(_ request: NotificationRequest, id: UUID) async {
        let center = UNUserNotificationCenter.current()
        do {
            guard try await center.requestAuthorization(options: [.alert, .sound]) else {
                log("Notification authorization denied")
                return
            }
            let content = UNMutableNotificationContent()
            content.title = request.reason
            content.body = request.message
            content.sound = .default
            let actions = request.actions ?? []
            let encoder = JSONEncoder()
            encoder.outputFormatting = .sortedKeys
            content.userInfo = ["action": try encoder.encode(request.action),
                                "menu": try encoder.encode(Dictionary(uniqueKeysWithValues: actions.map { ($0.id, $0.action) })),
                                "hostSocket": request.hostSocket]
            if !actions.isEmpty {
                let identifier = SHA256.hash(data: try encoder.encode(actions)).description
                content.categoryIdentifier = identifier
                var categories = await center.notificationCategories()
                // shortcut: reuse identical menus; prune unused categories if unique menus accumulate.
                if !categories.contains(where: { $0.identifier == identifier }) {
                    categories.insert(UNNotificationCategory(identifier: identifier, actions: actions.map { $0.native(category: identifier) }, intentIdentifiers: []))
                    center.setNotificationCategories(categories)
                }
            }
            try await center.add(UNNotificationRequest(identifier: id.uuidString, content: content, trigger: nil))
            log("Notification \(id) accepted by macOS")
        } catch {
            log("Notification \(id) rejected: \(error.localizedDescription)")
        }
    }

    private func log(_ message: String) {
        FileHandle.standardError.write(Data("\(message)\n".utf8))
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .list, .sound])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
        DispatchQueue.main.async {
            defer { completionHandler() }
            let content = response.notification.request.content
            let info = content.userInfo
            let hostSocket = info["hostSocket"] as? String
            if response.actionIdentifier == UNNotificationDefaultActionIdentifier {
                if let data = info["action"] as? Data,
                   let action = try? JSONDecoder().decode(NotificationAction.self, from: data) {
                    self.perform(action, hostSocket: hostSocket)
                } else if info["action"] as? String == "openVSCode" {
                    self.openApp("com.microsoft.VSCode")
                }
                return
            }
            let prefix = "menu:\(content.categoryIdentifier):"
            guard response.actionIdentifier.hasPrefix(prefix),
                  let id = UUID(uuidString: response.notification.request.identifier) else { return }
            let actionId = String(response.actionIdentifier.dropFirst(prefix.count))
            guard let menuData = info["menu"] as? Data,
                  let menu = try? JSONDecoder().decode([String: NotificationAction].self, from: menuData),
                  let action = menu[actionId] else { return }
            let text = (response as? UNTextInputNotificationResponse)?.userText
            if action.kind == .textReply {
                guard let text, text.utf16.count <= 2000 else { return }
            }
            do {
                let file = self.inbox.appendingPathComponent("\(id.uuidString.lowercased()).response")
                let data = try JSONEncoder().encode(MenuResponse(actionId: actionId, text: text))
                try data.write(to: file, options: .atomic)
            } catch {
                self.log("Could not save notification response: \(error.localizedDescription)")
            }
            self.perform(action, hostSocket: hostSocket)
        }
    }

    private func perform(_ action: NotificationAction, hostSocket: String?) {
        switch action.kind {
        case .openVSCode:
            if let threadId = action.options?.threadId {
                guard let hostSocket else { return }
                openThread(threadId, socket: hostSocket, followClient: false)
            } else {
                openApp("com.microsoft.VSCode")
            }
        case .openMischief:
            openApp("works.digitaloverground.mischief.diagnostic")
        case .openThread:
            guard let threadId = action.options?.threadId, let hostSocket else { return }
            openThread(threadId, socket: hostSocket, followClient: true)
        case .none, .choice, .textReply:
            break
        }
    }

    private func openApp(_ bundleId: String) {
        guard let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId) else {
            log("Could not find \(bundleId)")
            return
        }
        NSWorkspace.shared.open(app)
    }

    private func openMischiefThread(_ threadId: String) {
        guard UUID(uuidString: threadId) != nil,
              let url = URL(string: "mischief-thread://open/\(threadId)"),
              let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "works.digitaloverground.mischief.diagnostic") else {
            log("Could not find Mischief to open Thread")
            return
        }
        NSWorkspace.shared.open([url], withApplicationAt: app, configuration: NSWorkspace.OpenConfiguration()) { _, error in
            if let error { self.log("Could not open Thread in Mischief: \(error.localizedDescription)") }
        }
    }

    private func openThread(_ id: UUID, socket: String, followClient: Bool) {
        guard socket.hasPrefix("/"), socket.utf8.count < 104, !socket.utf8.contains(0) else { return }
        let connection = NWConnection(to: .unix(path: socket), using: .tcp)
        let requestId = UUID().uuidString
        let threadId = id.uuidString.lowercased()
        let command = followClient ? "openNotifiedThread" : "openThreadInVSCode"
        let message = """
        {"type":"hello","version":1}
        {"type":"command","action":"\(command)","threadId":"\(threadId)","requestId":"\(requestId)"}

        """
        let deadline = DispatchWorkItem { connection.cancel() }
        connection.stateUpdateHandler = { [weak self, weak connection] state in
            guard let self, let connection else { return }
            switch state {
            case .ready:
                connection.send(content: Data(message.utf8), completion: .contentProcessed { error in
                    if let error {
                        self.log("Could not request Thread open: \(error.localizedDescription)")
                        deadline.cancel()
                        connection.cancel()
                    } else {
                        self.readThreadOpenResult(connection, requestId: requestId, deadline: deadline)
                    }
                })
            case .failed(let error):
                self.log("Could not connect to Host: \(error.localizedDescription)")
                deadline.cancel()
                connection.cancel()
            default: break
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 7, execute: deadline)
        connection.start(queue: .main)
    }

    private func readThreadOpenResult(_ connection: NWConnection, requestId: String, deadline: DispatchWorkItem, pending: Data = Data()) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { [weak self] data, _, complete, error in
            var input = pending
            if let data { input.append(data) }
            while let newline = input.firstIndex(of: 10) {
                let line = Data(input.prefix(upTo: newline))
                input.removeSubrange(...newline)
                guard let message = (try? JSONSerialization.jsonObject(with: line)) as? [String: Any],
                      message["type"] as? String == "result", message["requestId"] as? String == requestId else { continue }
                if let failure = message["error"] as? String {
                    self?.log("Could not open Thread: \(failure)")
                } else if let value = message["value"] as? [String: String], value["client"] == "macos",
                          let threadId = value["threadId"] {
                    self?.openMischiefThread(threadId)
                }
                deadline.cancel()
                connection.cancel()
                return
            }
            if complete || error != nil || input.count > 8_388_608 {
                self?.log("Mischief Host disconnected before confirming Thread open")
                deadline.cancel()
                connection.cancel()
                return
            }
            self?.readThreadOpenResult(connection, requestId: requestId, deadline: deadline, pending: input)
        }
    }
}

let app = NSApplication.shared
let notifier = Notifier()
app.delegate = notifier
app.run()
