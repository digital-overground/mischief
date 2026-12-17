# Mischief

Mischief is a VS Code extension for managing code Workspaces and graphical Agent Threads powered by MagPi, Claude Agent, or Codex over ACP. It replaces the old Herdr terminal integration with a focused Workspace → Thread experience.

## Language

**Project**: The canonical Git root and its primary and linked Git Workspaces. It supplies shared Git actions and settings and groups Workspaces in the Navigator. _Avoid_: Repository, application, VS Code workspace.

**Workspace**: A concrete folder or checkout where a Thread runs. Linked Git worktrees are separate Workspaces in the same Project. _Avoid_: Project, session, checkout when the folder itself is meant.

**Thread**: A conversation owned by Mischief and executed by one Agent in one Workspace. _Avoid_: Session, chat, task.

**Agent**: An ACP-speaking executable that runs Threads. Mischief uses the only installed Agent by default. With multiple installed Agents, the user may configure a default Agent for new Threads or choose each time. _Avoid_: Model, provider, session.

**Workspace status**: Whether a Workspace is `active` and shown or `inactive` and hidden. Any Mischief Instance may change it.

**ACP session**: The protocol-level runtime/session identified by an ACP Agent. It is an implementation detail behind a Mischief Thread. _Avoid_: Thread when speaking about the user's domain.

## Relationships

- A Project is the conceptual grouping of Git Workspaces with the same canonical Git root.
- An untracked Workspace has no Project association.
- The Navigator groups Git Workspaces under their Project. The primary checkout comes first, and linked worktrees with no visible Threads fold under a count unless current. Non-Git Workspaces remain standalone.
- A Workspace contains zero or more Threads.
- A Thread runs through exactly one Agent and one Workspace.
- ACP executes and persists protocol sessions; Mischief's Host owns the Thread index, while Projects and Workspace selections stay in the VS Code profile.
- ACP never creates Projects.
- Separate Git clones are separate Projects even when they share a remote origin.

## Project behavior

- Opening or adding a folder activates that exact Workspace. Git discovery associates it with its canonical-root Project; a non-Git folder has no Project association.
- Projects are derived from their Workspaces rather than activated or removed independently. They are internal and exist while they have active Workspaces.
- Any Mischief Instance may close an active Workspace. This marks the Workspace inactive and closes its owning VS Code window; sibling Workspaces remain active.
- Active profile records determine which Projects and standalone folders are listed. Within a listed Project, Git discovery can show inactive and never-opened checkouts without activating them. Changing status does not delete Threads or ACP/Pi history.
- A Project is keyed by its exact canonical Git-root path; an untracked Workspace is keyed by its exact canonical folder path. Separate clones never join the same Project based on GitHub or another remote origin.
- Newly-created linked worktrees are associated with the same Project when discovered. Deleted or missing folders are omitted from the UI without another Instance rewriting their status.
- The current VS Code Workspace row expands or collapses its Threads and offers Workspace actions via its menu or right-click. Other Workspace rows open their VS Code window when clicked and have no Workspace menu. Workspace rows show the folder name and Git branch; Thread rows carry their own status indicators.
- Workspace records are global per VS Code profile, persist across restarts, and are shared by every open Mischief window in that profile.

## Thread behavior

- A new Thread can be started from its Workspace row or from the selected Workspace’s Thread-section toolbar. An empty new Thread appears only in the transcript composer, without a Thread-list row. Mischief registers it when its first prompt is sent; an empty Thread is not durable. If that attempt fails, the Thread remains durable in a failed state and can be retried. ACP can name the Thread from a quick summary at that point; the user may rename it afterward.
- Mischief registers only Threads it creates or explicitly tracks. Agent session history remains unregistered until the user reopens one entry from the current Workspace's Thread History; removing that Thread unregisters it without deleting Agent-owned ACP/Pi history.
- Focusing a Thread opens or reuses its Workspace, then restores the Thread transcript. On activation, Mischief expands the current Workspace and restores its last-selected Thread, falling back to its newest Thread. If the Workspace has no Threads, the bottom section immediately shows an unregistered New Thread composer.
- Threads are the user-facing conversations; there is no separate Agents collection or view. The fixed Agent is metadata and runtime ownership for each Thread.
- Threads in the selected Workspace are ordered newest-first by creation time. Each Thread row shows its name, a running/idle/waiting/error indicator, and time since its last message using compact units such as `13min`, `2h`, or `4d`. Waiting means the Agent needs a permission or elicitation response. MagPi requests that interaction through ACP; Mischief renders it inline in the Thread transcript and returns the user’s response through ACP. The macOS notifier also alerts on live input requests, failures, and successful queue completion in active Workspaces; clicking opens the Thread in the client that sent its latest prompt (VS Code when unknown).
- Thread history is restored through standard ACP load using the Agent-owned protocol session. Workspace Thread History lists only unregistered sessions and is scoped to the chosen Agent. If the fixed Agent or ACP session is unavailable, Mischief keeps the Thread visible with an error and retry action. Standard ACP authentication is used generically; MagPi's legacy terminal-auth metadata is isolated in its extension.
- Per-message Fork and Rollback actions are enabled only when the connected Agent advertises them. MagPi's ACP extension supports Fork at user messages and Rollback at user or assistant messages by navigating that Thread's tree to the selected message; unsupported Agents keep those actions disabled.
- ACP streams assistant messages, thoughts, tool calls, plans, usage, permissions, and elicitation into the graphical transcript. Thinking is always visible and cannot be collapsed; tool output is compact by default and can be expanded, matching Pi’s display posture. Tool file locations and structured diffs open in VS Code’s native editor/diff view. Mischief does not summarize Agent-provided thoughts. Cancelling a turn preserves already-streamed output and activity, marked as cancelled.
- The VS Code Activity Bar Webview renders the Projects Navigator above the selected Thread transcript/composer, and the Projects header menu offers Add Workspace and Refresh. The macOS app shows that Navigator beside the Thread, with Refresh and Add Project icons. Add Project still accepts a non-Git folder as a standalone Workspace. The whole view can use a Mischief-specific font. Domain state and actions stay outside webview JavaScript so the sections can become separate native views later without changing Projects or Threads.
- Multiple Thread turns may run concurrently, including within one Workspace. A running Thread’s composer remains enabled; additional messages are shown as queued with their position and run in order. Stopping the active turn clears the Agent’s queue but restores the queued message text as editable drafts. Navigating away from a Thread does not cancel its turn; it continues in its Workspace’s VS Code window and remains visible when the Thread is reopened.
- The local Host owns live Threads in its SQLite index and runs their ACP sessions independently of either client. The VS Code profile still shares Workspace and selection records across windows, but its old JSON Thread records are ignored and not migrated. The macOS Navigator joins Host Threads to each listed checkout by canonical Workspace path. Each VS Code sidebar shows only its exact Workspace and that Workspace's Threads and attention. The Projects menu still lets users browse and open other Workspaces. Closing a client does not stop a Host turn.
- New Threads use the sole installed Agent automatically, without changing the saved preference. With multiple installed Agents, Mischief uses the configured `mischief.defaultAgent` if it is installed; otherwise it asks which Agent to use. If no Agent is installed, setup offers the available Agents for a user-approved, Mischief-owned npm install. Claude Agent and Codex are optional; subsequent managed updates are automatic. Each Thread persists its Agent ID for restoration and Workspace/Agent-scoped Thread History; legacy records without an Agent ID remain MagPi Threads. The selected Thread header renders its ACP-provided configuration controls. These settings belong to that Thread. An Agent is fixed for the lifetime of a Thread. Running Threads keep their process during Agent updates.
- Mischief does not require Herdr, a Herdr server, terminal mirroring, or TUI interaction.

## Architecture decisions

- Start a fresh project rather than continue the Herdex/Merdr fork. Only the useful behavior is carried forward.
- Organize by domain, not by a symmetric `view/model/service/repository` template.
- `ProfileDatabase` is one deep synchronization module. It hides profile files, validation, file notifications with polling fallback, and write ordering.
- `Projects` is one deep domain module. It hides path canonicalization, Git worktree discovery, Git status, internal Project association, Workspace navigation order, and current-Workspace association.
- The Host's `HostThreadStore` owns SQLite data access through Drizzle ORM. `HostThreads` owns Thread business rules, transcript snapshots, ACP lifecycle, and prompt/cancel behavior; VS Code's `Threads` adapts Host snapshots and commands to the view.
- The combined Webview is a thin VS Code adapter over `Projects` and `Threads`; it owns no domain state.
- ACP is an internal external-system adapter inside `threads/`, not a generic repository layer. `threads/acp/acp.ts` owns standard ACP transport, protocol behavior, and capability negotiation; optional composed extensions own Agent-specific metadata and private requests. MagPi is the only custom extension today. UI operations are capability-driven; unsupported operations remain unavailable.
- Git is an internal external-system adapter inside `projects/`.
- Add separate transcript logic only when its reduction behavior earns a file; do not create generic shared layers preemptively.
- Tests cross the `ProfileDatabase`, `Projects`, and `Threads` interfaces. Profile Database tests use temporary directories, Projects tests may use temporary real Git repositories, and Threads tests use a fake ACP connection.
- Add a repository or separate model only when persistence or domain rules materially outgrow the owning domain module.

## Planned shape

```text
src/
  extension.ts
  view.ts
  profile-database/
    profile-database.ts
    profile-database.test.ts
  projects/
    projects.ts
    git.ts
    projects.test.ts
  threads/
    threads.ts
    transcript.ts
    acp/
      acp.ts
      models.ts
      magpi-acp.ts
    threads.test.ts
```

The exact split is allowed to shrink if a file does not earn its own behavior. `shared/`, generic `utils/`, dependency containers, event buses, factories, and pass-through repositories are not part of the baseline.

## Tooling

- TypeScript is the implementation language, using strict compiler checks.
- Ultracite is used with its Oxlint + Oxfmt provider.
- Oxlint is the linter; Oxfmt is the formatter. ESLint, Prettier, and Biome are not part of the toolchain.
- Every supported source, configuration, and documentation file must be format-compliant.
- The project should provide `format`, `format:check`, `lint`, `typecheck`, `test`, and aggregate `check` commands before implementation begins.
- Pocock engineering skills are installed under `.pi/skills/`; initialize their repo-specific setup before using issue-tracker or domain workflow skills.

## Explicitly deferred

- Durable background ownership of in-flight turns.
- Proposed VS Code Chat APIs.
- Automatically or bulk importing all existing Pi sessions.
- Displaying ACP context usage and cost in the Thread header.
- Filters, status-bar decoration, and other convenience features not required for the first vertical slice.
- Automatic deletion of ACP/Pi history when a Workspace becomes inactive.
