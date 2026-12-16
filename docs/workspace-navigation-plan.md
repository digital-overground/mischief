# Project → Workspace → Thread (B selected)

```diff
- Workspaces menu → alphabetical active folders → Threads
+ Projects navigator → canonical Git root → primary checkout, linked worktrees → Threads
+ Standalone folders → Workspace → Threads
```

| Variant | What the sidebar shows | Trade-off |
| --- | --- | --- |
| A · Full tree | `mischief / main [Primary] / Workspace navigation`, then every linked checkout | No discovery clicks; tall in large repos |
| **B · Fold discovery (selected)** | Full tree, but empty linked worktrees are behind a count | Shorter; extra click for an empty checkout |
| C · Workspace tabs | Project → Workspace picker → one Workspace's Threads | Fewer rows; can't scan Threads across Workspaces |

## Selected behavior

```mermaid
flowchart LR
  A[Add any checkout] --> B[Resolve canonical Git root]
  B --> C[Discover primary and linked checkouts]
  C --> D[Join Host Threads by checkout path]
  D --> E[Render Project group]
  E --> F[Select Workspace or Thread]
  F --> G[Reuse or open that checkout and restore selection]
```

| Input | Visible result |
| --- | --- |
| Add only `/repo-worktrees/review` for `/repo` | One `repo` Project; primary `/repo` first, `review` underneath |
| Primary has `dev` checked out | `dev · Primary`; not a hard-coded `main` or the remote default branch |
| A detected, unopened worktree has indexed Threads | Show those Threads under its path; do not activate the checkout just to list them |
| Close `review` while another Workspace in `repo` is active | Close its window, keep the discovered row and Thread history |
| Git no longer lists a worktree, or the checkout is missing | Omit the row on refresh; don't delete its Thread records |

```ts
// Proposed read model, not a profile schema change.
projectKey = canonicalPrimaryCheckoutPath;
workspaceKey = canonicalCheckoutPath;
workspaceState = profileRecord?.status ?? "discovered";
threads = hostThreads.filter((thread) => thread.workspace === workspaceKey);
```

Separate clones stay separate even when they share an origin. Non-Git folders stay individually selectable. For the first cut, root membership remains derived from active profile records: closing the last active Workspace removes the Project from navigation, not from Git or Thread history.

## Implementation order

| Step | Seam | Check |
| --- | --- | --- |
| 1 · Read model | `vscode-extension/src/projects/projects.ts` and `macos/host/projects.ts` already call Git discovery but return active rows only. Expose grouped inventory without writing activation records. | Add only a linked checkout; expect primary + all valid siblings, but no new profile records. |
| 2 · Render | `shared/webview/thread/navigator-pane.tsx`: render Project headers, primary first, then worktree rows and existing Thread rows. Preserve per-Workspace actions and selected Thread. | Two same-named clones remain separate; a waiting Thread under a sibling is visible and opens the correct checkout. |
| 3 · Route and refresh | `macos/client/page.tsx`, native bridge, and `vscode-extension/src/view.ts`: allow open for a valid discovered target, activate on selection, refresh Git inventory, and keep Project actions rooted at the Project path. | Select a Thread from an unopened worktree; restore it after activation. Close and rediscover without losing history. |

`CONTEXT.md` records the selected behavior. No Git deletion, Agent history import, or profile migration in this change.
