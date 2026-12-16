## macOS and VS Code

Share by default: put Workspace facts, view rules, and UI in `shared/` or the Host so macOS and VS Code use one implementation. Keep live Threads in the Host and native API calls in thin adapters. Keep a behavior or layout different only when the user explicitly requests that difference; existing divergence is not approval. Verify changes through both clients.

## Agent skills

### Issue tracker

Issues and specs live in Linear workspace `digital-overground`, team `MIS`, via the `linear` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Use the default labels `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, and `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

This is a single-context repo; read root `CONTEXT.md` and relevant `docs/adr/` decisions. See `docs/agents/domain.md`.
