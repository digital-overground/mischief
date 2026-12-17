# Mischief

A VS Code extension for managing Workspaces and graphical Agent Threads powered by MagPi, Claude Agent, or Codex over ACP.

Mischief provides a profile-wide Workspace browser plus durable Threads with streamed messages, thinking, tools, plans, inline interaction requests, Agent configuration, cancellation, and transcript restoration. Git roots and linked worktrees share internal Project settings, but navigation stays flat.

## Install

1. Install and open the Mischief macOS app once to install and start its local Host.
2. In VS Code, open **Extensions**, search for **Mischief**, and select **Install**.

The extension requires the app-installed Host. The app window can be closed: the Host keeps running after app Quit. To update the Host, install and open the new macOS app, then accept its Host restart prompt if shown. Finish active Threads before restarting.

## Requirements

- An Apple silicon Mac with the Mischief macOS app and its bundled Host.
- [VS Code desktop](https://code.visualstudio.com/) 1.90 or newer, running locally on that Mac.
- Agent credentials or a configured model provider for the Agent you choose.

The macOS app bundles Node.js and npm for the Host.

[Git](https://git-scm.com/) is required for linked worktree discovery, status, and worktree creation. Without Git, Mischief can still manage folders as Workspaces.

Remote SSH, Dev Containers, WSL, and other operating systems are not supported.

**MagPi**, **Claude Agent**, and **Codex** are available in Mischief Settings → Agents. At least one must be available; MagPi itself is optional. Choose an Agent when starting a Thread, or from the empty New Thread composer. An Agent cannot be changed after the Thread begins; previous MagPi Threads remain MagPi Threads. Thread History is scoped to the chosen Workspace and Agent.

Before installing an Agent, Mischief asks for approval and names the exact npm package. It installs only these three approved packages in VS Code profile storage, not globally. Once approved, it checks for and installs subsequent npm `latest` releases automatically. New connections use the verified update; running Threads keep their existing process. Settings shows installed and latest versions, status, and a manual update check. Failed updates keep the previous version available. MagPi includes Pi; a separate global Pi install is not required. `mischief.magpiAcpPath` still takes precedence for an explicitly configured development build, as does MagPi's `MAGPI_ACP_PI_COMMAND` override.

For a first Thread, Mischief checks whether at least one Agent is available. If none is available, press Enter to choose which Agent to install, then approve the managed install. Starting a MagPi Thread also offers three optional Pi add-ons: Todo, Ponytail, and Matt Pocock Skills. Structured Ask User support is bundled with MagPi.

## Issue Workspaces

When starting work on an issue, choose GitHub or Linear. GitHub requires the GitHub CLI (`gh`). Authenticate with `gh auth login`; private repositories require an authenticated CLI session. Use `gh auth refresh` when credentials expire.

The first time you open GitHub issues for a Project, Mischief asks for the issue repository as `owner/repo`, defaulting to the Project's `origin`. The choice is stored in that Project's local Git config as `mischief.githubIssueRepo`, so linked Workspaces use it too. This allows a Project's code and issues to live in different repositories. Remove the key with `git config --local --unset mischief.githubIssueRepo` to choose again.

Linear requires the Linear CLI (`linear`), an authenticated session (`linear auth login`), and a default team configured for the Project in its `.linear.toml`. Run `linear config --team MIS` from the Project root to configure it. Mischief lists that team's open issues and seeds the new Thread with a command to read the selected issue.

## Security and compatibility

The Mischief Host and the selected Agent run locally as your macOS user. Review Agent permission requests before approving them. Untrusted and virtual Workspaces are not supported.

## Development

Development additionally requires pnpm. From the repository root:

```text
pnpm install
pnpm check
```

Press **F5** with the repository open in VS Code to launch the extension development host. Run `pnpm build` from the root, or run `pnpm exec vsce package --no-dependencies` from `vscode-extension/` to package the extension.

Development automatically uses `../../magpi-acp/dist/index.js` when present (relative to `vscode-extension/`). `mischief.magpiAcpPath` explicitly overrides MagPi's launch; without either, Mischief uses its approved managed installation, falling back to `magpi-acp` on `PATH` for existing users.

## Tooling

Mischief is TypeScript-based and uses Ultracite's Oxlint + Oxfmt provider:

- `pnpm format` formats supported files.
- `pnpm format:check` verifies formatting.
- `pnpm lint` runs Ultracite's Oxlint + Oxfmt checks.
- `pnpm typecheck` runs TypeScript.
- `pnpm test` runs tests.
- `pnpm check` runs every validation step and builds the extension.
