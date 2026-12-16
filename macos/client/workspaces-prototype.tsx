// Throwaway macOS preview: compare a full tree, collapsed discovery, and focused workspaces.
import { useState } from "react";
import { createRoot } from "react-dom/client";

import { SvgIcon } from "../../shared/icons/icon";
import { StatusIndicator } from "../../shared/webview/thread/navigator-pane";
import { SplitView } from "../../shared/webview/thread/split-view";
import type { GitProject } from "../../vscode-extension/src/projects/git";

declare const previewProject: GitProject;

interface SampleThread {
  name: string;
  agent: string;
  status: "idle" | "waiting" | "active";
  ago: string;
}

const basename = (path: string): string => path.split("/").at(-1) ?? path;
const variants = [
  { id: "tree", label: "A · Full tree" },
  { id: "compact", label: "B · Fold discovery" },
  { id: "focus", label: "C · Workspace tabs" },
] as const;
const linkedSamplePath = previewProject.workspaces.find(
  (workspace) => workspace.linked
)?.path;
const workspaces = previewProject.workspaces.map((workspace) => {
  const threads: SampleThread[] = [];
  if (!workspace.linked) {
    threads.push(
      { agent: "Pi", ago: "now", name: "Workspace navigation", status: "idle" },
      {
        agent: "Codex",
        ago: "2min",
        name: "Review macOS layout",
        status: "active",
      }
    );
  } else if (workspace.path === linkedSamplePath) {
    threads.push({
      agent: "Claude",
      ago: "8min",
      name: "Review worktree changes",
      status: "waiting",
    });
  }
  return {
    ...workspace,
    name: workspace.linked
      ? basename(workspace.path)
      : (workspace.branch ?? "Detached HEAD"),
    threads,
  };
});
type Workspace = (typeof workspaces)[number];
const label = (status: SampleThread["status"]): string =>
  ({ active: "Running", idle: "Idle", waiting: "Waiting" })[status];

const Preview = (): React.JSX.Element => {
  const requested = new URLSearchParams(location.search).get("variant");
  const variant = variants.find(({ id }) => id === requested) ?? variants[0];
  const [selected, setSelected] = useState({
    path: previewProject.root,
    thread: "Workspace navigation",
  });
  const [closed, setClosed] = useState<string[]>([]);
  const current = workspaces.find(({ path }) => path === selected.path);
  const thread = current?.threads.find(({ name }) => name === selected.thread);
  const openWorkspace = (workspace: Workspace): void => {
    setSelected({
      path: workspace.path,
      thread: workspace.threads[0]?.name ?? "",
    });
  };
  const threads = (workspace: Workspace): React.JSX.Element => (
    <div className="prototype-threads">
      {workspace.threads.length === 0 ? <p>No Threads</p> : null}
      {workspace.threads.map((item) => (
        <button
          aria-current={
            workspace.path === selected.path && item.name === selected.thread
              ? "true"
              : undefined
          }
          className="prototype-thread"
          key={item.name}
          onClick={() => {
            setSelected({ path: workspace.path, thread: item.name });
          }}
          type="button"
        >
          <StatusIndicator kind={item.status} label={label(item.status)} />
          <span>
            <strong>{item.name}</strong>
            <small>
              {item.agent} · {label(item.status)}
            </small>
          </span>
          <small>{item.ago}</small>
        </button>
      ))}
    </div>
  );
  const row = (workspace: Workspace): React.JSX.Element => {
    const expanded = !closed.includes(workspace.path);
    return (
      <div
        className="prototype-workspace"
        data-current={workspace.path === selected.path}
        key={workspace.path}
      >
        <div className="prototype-workspace-heading">
          <button
            aria-expanded={expanded}
            aria-label={`${expanded ? "Collapse" : "Expand"} ${workspace.name} Threads`}
            className="prototype-toggle"
            onClick={() => {
              setClosed((paths) =>
                expanded
                  ? [...paths, workspace.path]
                  : paths.filter((path) => path !== workspace.path)
              );
            }}
            type="button"
          >
            {expanded ? "▾" : "▸"}
          </button>
          <button
            className="prototype-workspace-name"
            onClick={() => {
              openWorkspace(workspace);
            }}
            title={workspace.path}
            type="button"
          >
            <strong>{workspace.name}</strong>
            {workspace.linked ? null : (
              <span className="prototype-badge">Primary</span>
            )}
            {workspace.linked ? (
              <small>{workspace.branch ?? "Detached HEAD"}</small>
            ) : null}
          </button>
        </div>
        {expanded ? threads(workspace) : null}
      </div>
    );
  };
  const discovered = workspaces.filter(
    (workspace) => workspace.linked && workspace.threads.length === 0
  );
  return (
    <>
      <div className="prototype-shell">
        <SplitView
          initialWidth={350}
          navigator={
            <nav aria-label="Projects" className="prototype-nav">
              <header>
                Projects <span className="prototype-badge">Prototype</span>
              </header>
              <h2>
                <SvgIcon kind="folderGit2" /> {basename(previewProject.root)}
              </h2>
              {variant.id === "focus" ? (
                <>
                  <div
                    aria-label="Workspaces"
                    className="prototype-tabs"
                    role="group"
                  >
                    {workspaces.map((workspace) => (
                      <button
                        aria-pressed={workspace.path === selected.path}
                        key={workspace.path}
                        onClick={() => {
                          openWorkspace(workspace);
                        }}
                        title={workspace.path}
                        type="button"
                      >
                        {workspace.branch ?? workspace.name}
                        {workspace.linked ? "" : " · Primary"}
                      </button>
                    ))}
                  </div>
                  <h3>Threads in {current?.name}</h3>
                  {current ? threads(current) : null}
                </>
              ) : (
                <>
                  {workspaces
                    .filter(
                      (workspace) =>
                        variant.id !== "compact" ||
                        !discovered.includes(workspace)
                    )
                    .map(row)}
                  {variant.id === "compact" && discovered.length > 0 ? (
                    <details className="prototype-discovered">
                      <summary>
                        {discovered.length} discovered worktree
                        {discovered.length === 1 ? "" : "s"} with no Threads
                      </summary>
                      {discovered.map(row)}
                    </details>
                  ) : null}
                </>
              )}
            </nav>
          }
          thread={
            <section className="prototype-detail">
              <small>
                {basename(previewProject.root)} /{" "}
                {current?.branch ?? "Detached HEAD"}
              </small>
              <h1>{thread?.name ?? "No Threads"}</h1>
              <p>
                {thread
                  ? `${thread.agent} · ${label(thread.status)} · Sample Thread`
                  : "No sample Threads for this Workspace."}
              </p>
              <p className="prototype-path">{current?.path}</p>
            </section>
          }
        />
      </div>
      <nav aria-label="Prototype variants" className="prototype-switcher">
        {variants.map(({ id, label: title }) => (
          <a
            aria-current={id === variant.id ? "page" : undefined}
            href={`?variant=${id}`}
            key={id}
          >
            {title}
          </a>
        ))}
      </nav>
    </>
  );
};

const root = document.querySelector("#root");
if (root) {
  const styles = document.createElement("link");
  styles.rel = "stylesheet";
  styles.href = "workspaces-prototype.css";
  document.head.append(styles);
  createRoot(root).render(<Preview />);
}
