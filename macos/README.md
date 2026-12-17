# Mischief for macOS

Phase 1 proved the packaged shell; Phase 2 added Workspace navigation. The local Host now owns live Threads for both the macOS app and VS Code. See the [plan](../docs/macos-app-plan.md) and [Host ownership decision](../docs/adr/0003-host-thread-ownership.md).

The Host reads Workspace records from the Default VS Code profile and stores Thread records in its private SQLite database. It opens no network port. Both clients use `shared/theme/tokens.css`, the bundled IBM Plex Sans and Lilex fonts in `shared/theme/fonts/`, and the React icons in `shared/icons/icon.tsx`. The fonts' OFL licenses are included with the font files. macOS-specific layout lives in `macos/client/app.css`; theme CSS and font files are copied into both packaged apps on build.

## Experimental local Host connection

On first launch, the app stages and installs its bundled `node`, npm, and `Host.mjs` in `~/Library/Application Support/Mischief/Host/`. It registers the on-demand per-user `works.digitaloverground.mischief.host` launch agent and asks `launchd` to start it. The Host survives app Quit and does not start automatically at login. The VS Code extension requires this app-installed Host; it does not install or run a second Host.

Host updates ship inside the macOS app. Open the new app to compare its bundled Host revision with the installed copy. The app reuses a matching Host. If a different Host is already registered, the app asks before restarting it. Finish active Threads before accepting; **Not Now** keeps the installed Host and opening the app again offers the update. The Host's profile and Thread database live outside the replaced directory.

The macOS app runs a bundled Node bridge over standard input and output. The bridge and VS Code use the same `shared/host/host-client.ts` for the Unix socket handshake, command results, and automatic reconnect. The bridge is only a client: quitting the app closes its connection without stopping the Host or running Threads. This release supports local macOS only.

The bundled `node` can run `Host.mjs --daemon` independently of the app. It publishes library snapshots and accepts Thread commands from clients that send `{"type":"hello","version":1}` followed by a newline on a Unix socket at `~/Library/Application Support/Mischief/host.sock` (override with `MISCHIEF_HOST_SOCKET` for tests). The socket directory must be private to the current user. The macOS app and VS Code extension use this background process for all live Threads. The experimental Host acquires an exclusive lock beside its socket before binding; it reclaims a crashed process's stale lock and socket only when the recorded PID is gone and the socket does not answer; a dead socket without a lock is also recovered after acquiring the lock. Live or unverifiable owners, or a crash during recovery, fail closed for manual inspection. A socket client with more than 8 MiB of pending output is disconnected and can reconnect for the latest snapshot. Before serving clients, the Host exclusively locks its private future profile at `~/Library/Application Support/Mischief/profile/`; a second Host cannot use that profile even through another socket. The Host can explicitly install, probe, and launch MagPi, Claude Agent, or Codex from the same versioned managed-install layout used by the extension, rooted in its private `profile/agents/` directory. Install requests use the bundled npm, ignore package scripts, publish atomically only after an ACP handshake, and coalesce simultaneous requests. Automatic updates remain deferred until they can be staged around active turns. It routes durable Thread create, load, prompt, cancel, update, permission, and elicitation messages over the socket. `threadTranscript` returns up to 256 ACP events or about 1 MiB per response, newest page first, with an optional numeric cursor for older pages. Agent history loaded through ACP is kept by the Host and is not broadcast to clients during session load; clients request older pages when scrolling. Host and VS Code share the canonical Thread record type and validator in `shared/threads/record.ts`. The Host owns Thread records in a local SQLite database at `profile/threads.sqlite`. `macos/host/thread-store.ts` handles data access through Drizzle ORM; `macos/host/threads.ts` owns Thread business rules and Agent sessions. Old JSON Thread files are neither imported nor modified. Failed ACP session creation remains durable for retry, and running or waiting records found after a restart are marked interrupted instead of replaying their prompts. Additional prompts run sequentially in Host memory; cancellation stops the active turn, cancels pending interactions, and broadcasts queued text back as editable drafts. Both clients read the Host's Thread list and use its ACP connections. Existing VS Code profile Thread records remain on disk but no longer appear in the clients; Agent-owned sessions can be reopened from Thread History.

## Build and check

Requires an arm64 Mac, Xcode at `/Applications/Xcode.app`, pnpm, an Apple Development signing identity in the keychain, and internet access to download the pinned Node 22 arm64 archive from nodejs.org. The Node download is SHA-256 checked against Node's published SHASUMS. Build outputs and the download cache are ignored by Git.

To use Xcode, first run `pnpm install` at the repo root, then open `macos/Mischief.xcodeproj`, choose the **Mischief** scheme and **My Mac**, and press Run (⌘R). The project uses the development team available on this machine; change the target's Signing & Capabilities team if using another account. Xcode builds and signs the app and bundled Node; edits to the React page and Host are included on the next build. The command-line build below remains available; it sets `DEVELOPER_DIR` only for its own process, without changing `xcode-select`.

```sh
pnpm install
pnpm --dir macos format:check             # shared extension Ultracite/Oxfmt config
pnpm --dir macos lint                     # shared extension Ultracite/Oxlint config
pnpm --dir macos typecheck
pnpm --dir macos build                   # SIGN_IDENTITY='Apple Development: Name (TEAM)' to disambiguate
pnpm --dir macos test                    # exercises the signed Host and close/reopen lifecycle
codesign --verify --strict --deep --verbose=2 macos/dist/Mischief.app
open macos/dist/Mischief.app
# or run pnpm --dir macos check for the full macOS gate
```

Oxlint and Oxfmt cover macOS TypeScript/TSX using the same Ultracite configurations as the extension; `swift-format` is separate and Oxlint does not parse Swift. Root `pnpm check` includes the macOS format, lint, and typecheck checks; packaged-app tests require macOS and a signing identity.

### Reload the client during development

From the repo root, run `pnpm --dir macos build:client` and launch the signed app once with `open --env "MISCHIEF_CLIENT_ASSETS=$PWD/macos/dist/client-dev" macos/dist/Mischief.app`. The directory must contain trusted local client assets: the page can send requests to the Host.

After a React or CSS change, run `pnpm --dir macos build:client` again and press **⌘R** in the same app. Reload resets unsent drafts and other in-page state. It reconnects to the same Host, so active turns continue. Swift or Host changes are outside this loop.

## App Settings

Open **Mischief → Settings…**, press **⌘,**, or click the bottom-left gear. The Mac app and VS Code share the Default Agent, managed Agent controls, Pi Todo toggle, and Project colors setting. Project colors tint the Mac sidebar’s Project icons and are used when assigning colors to new VS Code Workspace windows; existing window colors are not overwritten. Diagnostics have their own Settings tab and are available during Host recovery.

The Host stores the configured Default Agent and Project colors in its private profile. When only one Agent is installed, Mischief uses it automatically without changing the saved preference. VS Code imports explicit legacy global values only when there is no shared value yet. Pi Todo still controls the shared Pi installation, including terminal Pi.

## Host notifications

Copy the signed `Mischief Notifier.app` from the built `Mischief.app/Contents/Resources` to `~/Applications` using Finder. The Host uses that stable location even when the Mischief UI is quit. Allow notifications for **Mischief Notifier** when macOS asks; no App Management access is needed.

The Host sends **❓ Agent Needs Input** on a live permission or elicitation wait, **❌ Agent Errored** when a Thread enters an error state, and **✅ Agent Completed** when its last queued prompt succeeds. Only active Workspaces notify. Starting the Host or reconnecting a client does not replay notices; cancelling a turn does not count as finishing. Clicking a banner reveals the exact Thread in the client that sent its latest prompt: the Mischief app or VS Code. The Host remembers the source when it accepts the prompt, even if queued, and looks it up again on click. Older clients that don't report a source default to VS Code. The banner body shows the Project and Git branch (or Worktree folder), the Thread title, and up to 120 characters of the latest Agent response or elicitation question. Standalone Workspaces show just their folder name. Raw prompts and runtime errors are not copied into the banner. Responses, questions, and names can still be sensitive; use macOS Notification settings to hide previews. The Host does not check which Thread a client is currently showing. Test installations can set `MISCHIEF_DISABLE_THREAD_NOTIFICATIONS=1` to suppress automatic banners.

As a smoke test, quit Mischief and send this command after the version 1 hello on the local Host socket:

```json
{
  "type": "command",
  "action": "postNotification",
  "requestId": "typed-action-4",
  "notification": {
    "reason": "Mischief typed action test #4",
    "message": "Click to open the specified Thread in VS Code.",
    "action": {
      "kind": "openVSCode",
      "options": { "threadId": "11111111-1111-4111-8111-111111111111" }
    },
    "actions": [
      {
        "id": "unit",
        "title": "Run unit tests",
        "action": { "kind": "choice" }
      },
      { "id": "reply", "title": "Reply…", "action": { "kind": "textReply" } },
      {
        "id": "app",
        "title": "Open Mischief",
        "action": { "kind": "openMischief" }
      }
    ]
  }
}
```

`reason` is the title (1–100 characters), `message` is the body (1–500 characters), and `action` controls the banner click. `actions` is optional and contains up to four menu items, each with a unique `id` (1–64 ASCII letters, digits, `_`, or `-`), a nonblank `title` (up to 60 characters), and an `action` object. Compact macOS banners may show only the first two.

- `{ "kind": "openVSCode" }` opens the editor. Add `options.threadId` to open a specific Thread. Replace the example UUID with an existing Host Thread ID in an active Workspace. The Host validates and saves the selection before opening that Workspace; it must still be reachable when you click.
- `{ "kind": "openThread", "options": { "threadId": "…" } }` follows the Thread's latest prompt source at click time.
- `{ "kind": "openMischief" }` opens the installed macOS app without targeting a Thread.
- `{ "kind": "choice" }` and `{ "kind": "textReply" }` are menu-only; `{ "kind": "none" }` is banner-only.

The `postNotification` result contains `value.notificationId`. It confirms handoff, not banner visibility. After a menu selection, retrieve it once with `{"type":"command","action":"takeNotificationResponse","notificationId":"<id>","requestId":"read-1"}`. The result is `null` until answered, `{ "actionId": "unit" }` for a choice, or `{ "actionId": "reply", "text": "Unit tests only" }` for a text reply (up to 2,000 characters). Menu items that open an app also return their action ID. The helper records selections in a private file until the caller retrieves them. A caller must check any underlying question is still pending before applying the response. Automatic Thread notifications open the Thread rather than handling Agent replies in the banner.

## Phase 2 companion check

Manual Xcode run against the Default VS Code profile confirmed: correct Project/Workspace/Thread grouping; opening the correct Workspace and Thread in VS Code; adding and deactivating a disposable Workspace in both clients; an accurate Dock count and one notification when a Thread newly needs attention; clicking that notification with the app window closed reopened the app and selected the Thread in VS Code; restarting with pre-existing attention restored the count without another notification. Automated build, signing, lint, typecheck, and tests also pass.

**Decision: go for Phase 2.** For this companion release, Deactivate hides the Workspace record but deliberately leaves any already-open VS Code window open. It is not equivalent to the extension's Close Workspace action. The macOS app still does not own live Threads; that transition belongs to Phase 3.

## Phase 1 packaged-app gate (passed)

1. The original diagnostic screen showed Host `running` and a PID and could toggle the badge. Phase 2 uses the badge for real Thread attention instead of a manual toggle.
2. Close the window (not Quit). Confirm the Host PID is still alive. Click the Dock icon; confirm one window opens with the **same** PID. Repeat to check no second Host starts.
3. Click **Notify diagnostic view**. Observe authorization or denial on the screen. If authorized, confirm a banner appears; close the window and click the notification. Confirm it opens the window on `diagnostic`. If denied, enable notifications in System Settings and retry.
4. With the window open, `kill <Host PID>` from a terminal. Confirm `stopped` appears and **Restart Host** starts a new PID. Check that badge state clears on exit.
5. Quit via ⌘Q. Confirm neither the app nor its child PID remains (e.g. `ps -p <Host PID>`). Reopen the `.app` to confirm a fresh Host starts.

**Observed on this machine:** Apple Development signature verified, both packaged executables are arm64, bundled Node starts, the Host round-trip and automated window close/reopen tests pass, `open` launched one app and one Host child, and AppleScript Quit removed both. Manual testing confirmed the diagnostic page, badge changes, notification permission and click routing to the view. macOS initially muted banners while the display was shared; the notifications appeared in Notification Center. Manual testing of the Xcode-built, development-signed app also confirmed Dock-click reopen retained the same Host PID, killing the Host exposed the stopped state and allowed restart, and ⌘Q left no Host child (`ps -p <Host PID>` showed no process). **Decision: go for Phase 2.** This validates the diagnostic app shape, not a release build; Developer ID signing, notarization, and product behavior remain later work.
