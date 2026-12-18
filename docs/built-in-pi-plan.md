# Built-in Pi and first-run agent selection

**Decision:** Ship Pi and its ACP adapter with Mischief. Start with no agents enabled on a fresh profile. Keep ACP as the Host's only agent interface. Retire MagPi as a separate product, not the functionality it provides.

This is an implementation plan, not a change to the running app. It describes the Host-owned design on local `dev`. Before implementation, reconcile it with the latest Host and shared-client work.

## What users experience

On the first attempt to start a Thread with no enabled agents, show **Choose your coding agent**. Don't block browsing Projects or opening Settings. Display the same choices in macOS and VS Code.

| Choice | What Mischief does | What it doesn't do |
| --- | --- | --- |
| Pi — Included | Enable the bundled runtime and adapter. Ask for provider authentication only if needed. | No npm install, global Pi requirement or separate MagPi setup. |
| Claude | Show the exact upstream package and request approval before the Host installs and verifies it. | Don't start Pi or require Pi credentials. |
| Codex | Same approved install flow, using the Codex package. | Don't start Pi or require Pi credentials. |

Closing the chooser changes nothing. A failed install or cancelled approval must not silently select another agent. After success, continue the original new-Thread action with the chosen agent. Do not create a durable Thread until the first prompt. Let users enable more agents later in Settings.

**Bundled, enabled and authenticated mean different things.** A bundled executable is available on disk; it is not consent to use it. A fresh profile must not start Pi, probe its providers, change its configuration or download other agents. An enabled agent may still need authentication. Don't persist a new default just because only one agent is enabled. With multiple enabled agents, honor an enabled default or ask. Never switch the agent of an existing Thread.

## Architecture

```text
macOS and VS Code
        |
Mischief Host — Thread lifecycle, queue, history presentation, agent selection
        |
        ACP
        |-- Pi      — built-in adapter -> bundled Pi RPC process
        |-- Claude  — upstream ACP adapter
        `-- Codex   — upstream ACP adapter
```

The Host remains the sole ACP client and owner of live Threads ([ADR 0003](adr/0003-host-thread-ownership.md)). Both clients use Host commands and subscriptions. Put shared choices, labels, capability rules and UI in `shared/`; keep platform integration thin. Neither client launches Pi, writes shared state directly or polls for changes.

Pi RPC remains private to the adapter. Keeping ACP avoids a second Host integration path and preserves process isolation. Prefer standard ACP capabilities. Where Pi needs more, negotiate an extension and expose a capability to the UI rather than checking the agent name. Don't make every agent implement Pi's session tree or pretend unsupported operations work.

The additional process costs startup time and memory. Streaming overhead has not been benchmarked. Reconsider direct RPC only for a demonstrated product limitation or measured performance problem.

## Implementation sequence

### 1. Establish the adapter baseline

- Start from the released `magpi-acp` 0.3.2 source in the sibling repository. Import its runtime, tests, fixtures and MIT notice into a Host-owned directory such as `macos/host/agents/pi/`. Preserve both copyright notices in distributions. Leave independent publishing, version-bump scripts and branding behind.
- Review the sibling checkout's uncommitted post-compaction usage update and test separately. Don't silently import unrelated work or modify that repository.
- Capture current ACP behavior before changing it: session identity, replay, message IDs, history pagination and previews, model and thinking controls, role presets, commands, usage, embedded context, tool output, permissions and structured questions. Include per-message Fork, Rollback and optional branch summaries.
- Keep the existing Pi RPC process code and both Pi extensions (`ask_user` and tree navigation). Removing the npm package must not remove those features. Include the imported code and tests in normal repository checks.

### 2. Ship a complete Host runtime

- Replace the `magpi-acp` dependency in `macos/package.json` and the lockfile with the adapter's actual dependencies. Start with the tested Pi version (`@earendil-works/pi-coding-agent` 1.2.0), not an unbounded latest install. Reuse the existing ACP SDK where compatible.
- Resolve the runtime mismatch first: `macos/prepare-resources.sh` currently packages Node 22.16.0; the inspected Pi release requires at least 22.19.0. Select a supported, patched Node version and verify the other agents with it.
- Build the adapter and both extensions as separate entry points. Stage Pi, its CLI, runtime dependencies, package metadata, required assets and notices with the signed Host. Verify module resolution and extension paths from the installed location, not the checkout. Don't rely on a global executable, developer symlinks or an npm download at first use.
- Update `macos/prepare-resources.sh` and Host installation in `macos/client/main.swift` together. Include the entire Pi payload in `Host.revision` and the installed Host copy. Verify signing, native dependencies, app size and upgrade behavior. An adapter-only change must trigger a new revision. Preserve active turns and the existing user-confirmed Host restart flow.
- Remove the external MagPi package lookup, PATH fallback, sibling-checkout assumptions, stale development setting and user-facing reinstall instructions. Ship Pi updates through Mischief releases. Do not unpublish the historical package or delete the old repository as part of this work.

### 3. Separate agent availability from user choice

- Update `shared/agents/config.json` to distinguish built-in Pi from npm-managed agents. Display **Pi**, **Claude** and **Codex**. Keep npm package names in approval prompts for external installs. Use a Pi-appropriate icon and remove MagPi branding from setup, Settings, errors and current documentation.
- Use one Host launch decision for status, verification and actual connections. Today `macos/host/agent-installer.ts` and `macos/host/acp-manager.ts` both assume versioned npm installations. Pi should resolve only to the installed Host payload; keep the existing embedded-context behavior and session isolation. Reject attempts to install Pi through npm.
- Persist Pi enablement in existing Host-owned settings. Keep the external agents' verified installation state as their availability signal. Publish changes to both clients. Distinguish an unavailable or broken bundle from a disabled agent; offer repair through Mischief, not npm.
- Update `shared/agents/status.ts`, shared Settings and the new-Thread chooser. Ensure macOS and VS Code agree on enabled agents, defaults, approval, errors and retry. A Codex-only or Claude-only user should never encounter Pi setup.

### 4. Preserve existing users and sessions

Keep `magpi-acp` as an opaque internal Agent ID for now. Changing the display name does not require rewriting Thread records, saved preferences, history keys or private ACP metadata. Preserve Pi-native session IDs and stable mappings between transcript messages and Pi entries.

On upgrade, recognize a valid previous MagPi installation or existing Pi Threads as evidence of prior use. Enable the bundled replacement for those users without an extra install. Do this once, not on every launch. A legacy default alone must not opt a fresh user in. Preserve existing Claude and Codex choices. Never launch the old MagPi binary as a fallback or delete old installs, credentials or Pi history.

If the bundled runtime cannot load a session, keep the Thread visible with an actionable error and retry. Never create a replacement session silently. Test upgrades against a copy of real session fixtures before release.

## Feature parity across agents

**Keep upstream Claude and Codex adapters initially.** First find out whether each missing feature is a Mischief gap, an adapter gap or a limitation of the underlying agent. Separate this investigation from the Pi cutover.

| Feature | Where to start | What to verify |
| --- | --- | --- |
| Titles, previews and history browsing | Shared Mischief behavior | Distinguish registered Threads from unopened agent history. Check metadata availability, cost and privacy before generating summaries. |
| Role presets | Shared UI over advertised controls | Map only supported model, mode and thinking choices. Don't assume Plan, Build and Fast mean the same thing everywhere. |
| Queueing and steering | Host queue; agent-specific steering | A queued next turn is not mid-turn steering. Test ordering, cancellation and draft recovery separately. |
| Fork, Rollback and branch summaries | Agent capabilities | Verify stable message targeting, branch semantics and whether the original conversation survives. |
| Structured questions, permissions and context | Agent capabilities plus shared rendering | Verify response types, cancellation, reconnect behavior and usage reporting. |

For each upstream agent, record the tested versions, what the underlying interface supports, what the ACP adapter exposes, what Mischief consumes and the smallest change needed. Use documented behavior and a focused runtime check. Don't assume either upstream adapter lacks a feature without testing it.

If the agent supports a high-value feature but the adapter does not, prefer an upstream contribution, then a small maintained fork. Build a first-party adapter only if the product benefit justifies owning compatibility, distribution, security updates and tests. No custom Claude or Codex adapter is authorized by this plan.

## Release checks

1. **Clean profile:** Open each client with no configured agents. Dismiss the chooser, then test each choice independently. Verify no Pi process or configuration writes for Claude/Codex users, no implicit default and no unapproved npm activity.
2. **Installed bundle:** Run outside the checkout without global Node, Pi or MagPi. Verify Pi starts and initializes without a package download. Test authentication separately from offline runtime availability. Verify both bundled extensions load.
3. **Upgrade:** Restore existing Pi Threads and unopened history. Exercise Fork and Rollback before and after reload. Verify saved preferences, existing external agents and old session files remain intact.
4. **Both clients:** Run Host and client suites, then connect macOS and VS Code to the same signed Host. Verify selection changes, concurrent turns, streaming, queue/cancel, permissions, questions, reconnect and closing a client during a turn. Smoke-test Claude and Codex as well as Pi.
5. **Distribution:** Verify signing, Host revision changes and update behavior during active turns. Record installed size, cold-start time, idle memory per active Pi connection and long-history replay against the current release. Investigate regressions before changing protocols.

**Done when:** a fresh user can choose any agent without configuring the others, an existing Pi user can resume prior work, and Mischief builds and runs without fetching or launching the separately published `magpi-acp` package.
