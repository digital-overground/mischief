# Find my projects — implementation handoff

**Status:** Design only. No implementation or feature tests yet. This worktree branches from `46d624a`.

```mermaid
flowchart LR
  A[Find my projects] --> B[Host scans local Pi session metadata]
  B --> C[Review candidate Workspaces]
  C --> D[Add checked Workspaces]
  D --> E[Mac app and VS Code refresh their Navigators]
```

## Proposed v1

| Action | User sees | Persistent writes |
| --- | --- | --- |
| Find my projects | Existing folders from Pi history, ranked by recency | None |
| Add selected | Chosen folders in both Navigators | Activate selected Workspace records only; zero Threads |
| Cancel | Picker closes | None |

- Put **Find my projects** beside **Add Workspace…**. Start with Pi; use the same Host discovery action in both clients. A simple review picker is enough. Do not launch an Agent or open every selected folder in a new editor window.
- Read local Pi session metadata for `cwd` and recency. Keep discovery opt-in, bounded, and read-only. Return folder metadata only, never message text, credentials, or usage stats. Verify the current Pi session layout and custom directory behavior before implementing the scanner. Treat unreadable or malformed sessions as skips, not a reason to discard other results.
- Canonicalize paths, collapse aliases, and skip missing folders. Reuse existing Git discovery so worktrees stay distinct Workspaces under their canonical Project. Keep non-Git folders selectable and separate clones separate, even when remotes match. Show already-active Workspaces as such or omit them; do not silently reactivate anything.
- Confirm using existing Workspace activation and validation. Revalidate the folder on add; if it disappeared since the scan, report that failure without pretending it was added. Let normal profile synchronization update both clients.
- Out of scope: importing Thread records or transcripts, usage stats, credential access, Claude/Codex scanners, background scans, and remote discovery.

## Where to start

| Path | What it already does |
| --- | --- |
| `CONTEXT.md` | Defines Project, Workspace, and Thread ownership. |
| `macos/host/acp.ts` → `historyPage` | Lists ACP sessions for an already-known `cwd` and filters to that folder. Leave Thread History alone; it is not the project scanner. |
| `macos/host/host.ts` → `addWorkspace`; `macos/host/library.ts` → `activateWorkspace` | Existing Host command and profile mutation for adding a Workspace. |
| `macos/client/page.tsx`; `vscode-extension/src/view.ts` | Existing Add Workspace entry points; keep discovery UI and selection client-side. |

Reference: [T3's welcome/project import flow](https://github.com/pingdotgg/t3code/blob/main/docs/user/welcome-page.md) and [`AgentSessionScanner.ts`](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/project/AgentSessionScanner.ts). Borrow the opt-in scan and review pattern, not the conversation importer.

## First acceptance test

1. Use a temporary Pi session fixture whose `cwd` is a real folder missing from the Mischief profile. Scan: the folder appears once, the profile does not change, and no Thread is created.
2. Confirm the folder: only that Workspace activates, both clients can see it, and the Thread count is unchanged.
3. Add fixture cases for a symlink alias, a missing folder, a malformed session, and an unchecked valid folder. Verify they do not activate extra Workspaces.

Start with the Host scanner and a fixture-based test before wiring the pickers.
