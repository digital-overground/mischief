import { useEffect, useId, useRef, useState } from "react";

import type { WorkspaceDiscoveryCandidate } from "../projects/workspace-inventory";
import { ProjectHeading, workspaceFolderName } from "./project-heading";
import { WorkspaceLabel } from "./workspace-label";

type Candidate = WorkspaceDiscoveryCandidate;

const isLinkedWorktree = ({ path, projectRoot }: Candidate): boolean =>
  projectRoot !== undefined && path !== projectRoot;

const groupCandidates = (candidates: readonly Candidate[]) => {
  const projects = new Map<string, Candidate[]>();
  const otherFolders: Candidate[] = [];
  for (const candidate of candidates.toSorted(
    (a, b) => b.lastUsedAt - a.lastUsedAt || a.path.localeCompare(b.path)
  )) {
    const { projectRoot } = candidate;
    if (projectRoot === undefined) {
      otherFolders.push(candidate);
      continue;
    }
    const workspaces = projects.get(projectRoot) ?? [];
    if (candidate.path === projectRoot) {
      workspaces.unshift(candidate);
    } else {
      workspaces.push(candidate);
    }
    projects.set(projectRoot, workspaces);
  }
  return { otherFolders, projects };
};

interface ActivationFailure {
  path: string;
  message: string;
}

/** Mount with one scan's results; unmount in onClose. */
export const FindMyProjectsDialog = ({
  candidates,
  onActivate,
  onClose,
}: {
  candidates: readonly Candidate[];
  onActivate: (path: string) => Promise<void>;
  onClose: () => void;
}): React.JSX.Element => {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const description = useId();
  const [selected, setSelected] = useState(
    () => new Set(candidates.filter(isLinkedWorktree).map(({ path }) => path))
  );
  const [added, setAdded] = useState<string[]>([]);
  const [failures, setFailures] = useState<ActivationFailure[]>([]);
  const [adding, setAdding] = useState(false);
  const remaining = candidates.filter(({ path }) => !added.includes(path));
  const checked = remaining.filter(({ path }) => selected.has(path));
  const { otherFolders, projects } = groupCandidates(remaining);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  const close = (): void => {
    dialog.current?.close();
    onClose();
  };

  const addSelected = async (): Promise<void> => {
    if (adding || checked.length === 0) {
      return;
    }
    setAdding(true);
    setFailures([]);
    const results = await Promise.allSettled(
      checked.map(async ({ path }) => {
        await onActivate(path);
      })
    );
    const succeeded: string[] = [];
    const failed: ActivationFailure[] = [];
    for (const [index, result] of results.entries()) {
      const { path } = checked[index];
      if (result.status === "fulfilled") {
        succeeded.push(path);
      } else {
        const error: unknown = result.reason;
        failed.push({
          message: error instanceof Error ? error.message : String(error),
          path,
        });
      }
    }
    if (failed.length === 0) {
      close();
      return;
    }
    setAdded([...added, ...succeeded]);
    setFailures(failed);
    setAdding(false);
  };

  const renderCandidate = (candidate: Candidate): React.JSX.Element => {
    const { branch, lastUsedAt, path, projectRoot } = candidate;
    const lastUsed = new Date(lastUsedAt);
    return (
      <li className="workspace-node" key={path}>
        <label className="row workspace-row find-projects-row">
          <input
            aria-label={`Select ${path}`}
            checked={selected.has(path)}
            disabled={adding}
            type="checkbox"
            onChange={(event) => {
              const checkedNow = event.currentTarget.checked;
              setSelected((current) => {
                const next = new Set(current);
                if (checkedNow) {
                  next.add(path);
                } else {
                  next.delete(path);
                }
                return next;
              });
            }}
          />
          <span className="row-open">
            <WorkspaceLabel
              branch={branch}
              name={workspaceFolderName(path)}
              path={path}
              primary={path === projectRoot}
            />
          </span>
          <time
            className="settings-description"
            dateTime={lastUsed.toISOString()}
          >
            {lastUsed.toLocaleDateString()}
          </time>
        </label>
      </li>
    );
  };

  return (
    <dialog
      aria-describedby={description}
      aria-labelledby={title}
      className="find-projects-dialog"
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        if (!adding) {
          close();
        }
      }}
    >
      <header>
        <h2 id={title}>Find my projects</h2>
      </header>
      <div className="project-setup-content find-projects-content">
        <p id={description}>
          Choose Workspaces from your local Pi history to add to the Navigator.
        </p>
        {failures.length > 0 ? (
          <div className="find-projects-failures" role="alert">
            {added.length > 0 ? (
              <p>
                Added {added.length}{" "}
                {added.length === 1 ? "Workspace" : "Workspaces"}.
              </p>
            ) : null}
            <p>Could not add:</p>
            <ul>
              {failures.map(({ message, path }) => (
                <li key={path}>
                  {path}: {message}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {remaining.length === 0 ? <p>No new Workspaces found.</p> : null}
        {projects.size > 0 ? (
          <section>
            <h3>Git Workspaces</h3>
            {[...projects].map(([root, workspaces]) => (
              <section className="workspace-project" key={root}>
                <ProjectHeading
                  as="h4"
                  hue={workspaces[0]?.projectHue}
                  root={root}
                />
                <ul>{workspaces.map(renderCandidate)}</ul>
              </section>
            ))}
          </section>
        ) : null}
        {otherFolders.length > 0 ? (
          <section>
            <h3>Non-Git folders</h3>
            <ul>{otherFolders.map(renderCandidate)}</ul>
          </section>
        ) : null}
      </div>
      <footer className="project-setup-actions find-projects-actions">
        <span aria-live="polite">{checked.length} selected</span>
        <button
          className="action"
          disabled={adding}
          onClick={close}
          type="button"
        >
          Cancel
        </button>
        <button
          className="action primary"
          disabled={adding || checked.length === 0}
          onClick={() => {
            void addSelected();
          }}
          type="button"
        >
          {adding ? "Adding…" : "Add selected"}
        </button>
      </footer>
    </dialog>
  );
};
