# Find my projects — implementation handoff

**Status:** The read-only Host scan and standalone shared results modal are available from **Mischief Settings → Projects → Find my projects** in both clients. First-run discovery is not wired. This worktree branches from `46d624a`.

```mermaid
flowchart LR
  S[Settings button] --> A[User chooses Find my projects]
  F[First-run prompt] --> A
  A --> B[Host scans local Pi session metadata]
  B --> C[Standalone results modal]
  C --> D[Add checked Workspaces]
  D --> E[Mac app and VS Code refresh their Navigators]
```

## Proposed v1

| Action | User sees | Persistent writes |
| --- | --- | --- |
| Find my projects | Existing folders from Pi history, ranked by recency | None |
| Add selected | Chosen folders in both Navigators | Activate selected Workspace records only; zero Threads |
| Cancel | Picker closes | None |

- Keep the **Find my projects** results modal a standalone shared control, separate from its entry points. The Settings button opens it after the user opts in; a first-run prompt can use the same modal later. Start with Pi; use the same Host discovery action in both clients. Do not launch an Agent or open every selected folder in a new editor window.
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
| `shared/webview/find-my-projects-dialog.tsx` | Mount with one scan's candidates and a per-Workspace activation callback. Unmount on close. |

Reference: [T3's welcome/project import flow](https://github.com/pingdotgg/t3code/blob/main/docs/user/welcome-page.md) and [`AgentSessionScanner.ts`](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/project/AgentSessionScanner.ts). Borrow the opt-in scan and review pattern, not the conversation importer.

## First acceptance test

1. Use a temporary Pi session fixture whose `cwd` is a real folder missing from the Mischief profile. Scan: the folder appears once, the profile does not change, and no Thread is created.
2. Confirm the folder: only that Workspace activates, both clients can see it, and the Thread count is unchanged.
3. Add fixture cases for a symlink alias, a missing folder, a malformed session, and an unchecked valid folder. Verify they do not activate extra Workspaces.

## Scanner behavior

- The Host scans `<agent-dir>/sessions` (default `~/.pi/agent/sessions`) and an absolute `PI_CODING_AGENT_SESSION_DIR` if present in the Host environment. `PI_CODING_AGENT_DIR` changes the agent directory when absolute. Per-run `--session-dir`, `sessionDir` settings, and overrides only present in another process are not discovered.
- The scan ranks by session file modification time. It inspects up to 4,096 entries per root, reads at most 512 JSONL headers (8 KiB each), and returns at most 50 inactive or new Workspace candidates. Only the first JSONL line is parsed; transcripts are not imported or returned.

The first-run launcher is separate follow-up work. Reuse the Navigator's Project heading and Workspace label, including the folder color, branch line, typography, row spacing, and Primary badge. Keep full paths available on hover and dates visible for review. Show **Git Workspaces** first, grouped under their canonical Project (`projectRoot`). Rank Projects by their newest candidate. Project headings are not selectable; each discovered Workspace gets its own checkbox. Show the primary checkout first if it was discovered, then linked worktrees newest first. Do not add a primary-checkout row just because a linked worktree was discovered. Check every discovered linked worktree by default; leave primary checkouts unchecked. Show **Non-Git folders** separately, newest first and unchecked by default, including broad folders like home and `~/Projects`. Confirm only checked Workspaces through existing activation, and surface failures if any folders disappeared.
