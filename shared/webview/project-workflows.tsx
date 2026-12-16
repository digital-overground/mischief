/* oxlint-disable promise/prefer-await-to-then, promise/prefer-await-to-callbacks -- event handlers dispatch Host requests and update modal state when each completes */
import { useEffect, useRef, useState } from "react";

import {
  issueKickoffPrompt,
  issueWorkspaceName,
  normalizeWorkspaceName,
} from "../projects/workspace-kickoff";
import type {
  IssueProvider,
  WorkspaceIssue,
  WorkspaceReview,
} from "../projects/workspace-kickoff";
import { ProjectSetupDialog } from "./project-setup-dialog";
import type { ProjectSetup, ProjectSetupChoice } from "./project-setup-dialog";

interface ProjectAction {
  type: "newWorkspace" | "openIssues" | "projectSetup";
  project: string;
}
type Step =
  | "name"
  | "provider"
  | "repository"
  | "issues"
  | "branches"
  | "busy"
  | "error";
interface Branch {
  name: string;
  current: boolean;
  remoteOnly: boolean;
  ahead?: number;
  behind?: number;
}
interface Preview extends ProjectSetup {
  hashes: Record<string, string>;
}
type HostRequest = <T>(
  action: string,
  values: Record<string, unknown>
) => Promise<T>;

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export const ProjectWorkflows = ({
  action,
  request,
  onClose,
  onCreated,
  onReview,
}: {
  action: ProjectAction;
  request: HostRequest;
  onClose: () => void;
  onCreated?: (workspace: string, prompt?: string) => void;
  onReview?: (review: WorkspaceReview) => void;
}): React.JSX.Element => {
  const picker = useRef<HTMLDialogElement>(null);
  const saving = useRef(false);
  const [step, setStep] = useState<Step>(
    (
      {
        newWorkspace: "name",
        openIssues: "provider",
        projectSetup: "busy",
      } satisfies Record<ProjectAction["type"], Step>
    )[action.type]
  );
  const [problem, setProblem] = useState("");
  const [name, setName] = useState("");
  const [repository, setRepository] = useState("");
  const [provider, setProvider] = useState<IssueProvider>("github");
  const [issues, setIssues] = useState<WorkspaceIssue[]>([]);
  const [issue, setIssue] = useState<WorkspaceIssue | null>(null);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [sourceRef, setSourceRef] = useState<string | undefined>();
  const [setup, setSetup] = useState<Preview | null>(null);
  const [created, setCreated] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (action.type === "projectSetup") {
      void request<Omit<Preview, "project" | "creating">>("projectPreview", {
        project: action.project,
      })
        .then((value) => {
          if (!cancelled) {
            setSetup({ ...value, creating: false, project: action.project });
          }
        })
        .catch((error: unknown) => {
          if (!cancelled) {
            setProblem(message(error));
            setStep("error");
            picker.current?.showModal();
          }
        });
    } else {
      picker.current?.showModal();
    }
    return () => {
      cancelled = true;
    };
  }, [action, request]);

  const loadIssues = (next: IssueProvider, repo?: string): void => {
    setProvider(next);
    setStep("busy");
    setProblem("");
    void request<
      (
        | { number: number; title: string; url: string }
        | { identifier: string; title: string; url: string }
      )[]
    >("projectIssues", {
      project: action.project,
      provider: next,
      ...(repo !== undefined && repo.length > 0 ? { repository: repo } : {}),
    })
      .then((value) => {
        setIssues(
          value.map((entry) => ({
            identifier:
              "number" in entry ? String(entry.number) : entry.identifier,
            provider: next,
            title: entry.title,
            url: entry.url,
          }))
        );
        setStep("issues");
      })
      .catch((error: unknown) => {
        setProblem(message(error));
        setStep("provider");
      });
  };
  const chooseProvider = (next: IssueProvider): void => {
    if (next === "linear") {
      loadIssues(next);
      return;
    }
    setStep("busy");
    void request<{ configured: boolean; repository: string }>(
      "projectIssueRepository",
      { project: action.project }
    )
      .then((value) => {
        setRepository(value.repository);
        if (value.configured) {
          loadIssues("github");
        } else {
          setStep("repository");
        }
      })
      .catch((error: unknown) => {
        setProblem(message(error));
        setStep("provider");
      });
  };
  const chooseIssue = (selected: WorkspaceIssue): void => {
    setIssue(selected);
    setName(issueWorkspaceName(selected));
    setStep("busy");
    void request<Branch[]>("projectBranches", { project: action.project })
      .then((value) => {
        setBranches(value);
        setStep("branches");
      })
      .catch((error: unknown) => {
        setProblem(message(error));
        setStep("issues");
      });
  };
  const preview = (): void => {
    const branch = normalizeWorkspaceName(name);
    if (branch.length === 0 || /[/\\]/u.test(branch)) {
      setProblem("Enter a Workspace name without slashes");
      return;
    }
    if (onReview) {
      picker.current?.close();
      onReview({ name: branch, sourceRef, ...(issue ? { issue } : {}) });
      return;
    }
    setStep("busy");
    setProblem("");
    void request<Omit<Preview, "project" | "creating" | "workspace">>(
      "projectPreview",
      { project: action.project }
    )
      .then((value) => {
        picker.current?.close();
        setSetup({
          ...value,
          creating: true,
          project: action.project,
          workspace: {
            branch,
            path: `${action.project.slice(0, action.project.lastIndexOf("/"))}/worktrees/${action.project.split("/").at(-1)}-${branch}`,
          },
        });
      })
      .catch((error: unknown) => {
        setProblem(message(error));
        setStep("name");
      });
  };
  const save = (choice: ProjectSetupChoice): void => {
    if (!setup) {
      return;
    }
    saving.current = true;
    setStep("busy");
    setProblem("");
    const payload = {
      choice: { ...choice, hashes: setup.hashes },
      project: action.project,
    };
    if (!setup.creating) {
      void request("projectSave", payload)
        .then(() => {
          onClose();
        })
        .catch((error: unknown) => {
          setProblem(message(error));
          setStep("error");
          picker.current?.showModal();
        });
      return;
    }
    void request<{ path: string; warnings: string[] }>("projectCreate", {
      ...payload,
      name,
      ...(sourceRef === undefined ? {} : { sourceRef }),
    })
      .then((result) => {
        if (result.warnings.length > 0) {
          setCreated(result.path);
          setProblem(result.warnings.join("\n"));
          setStep("error");
          picker.current?.showModal();
        } else {
          onCreated?.(
            result.path,
            issue ? issueKickoffPrompt(issue) : undefined
          );
          onClose();
        }
      })
      .catch((error: unknown) => {
        setProblem(message(error));
        setStep("error");
        picker.current?.showModal();
      });
  };
  return (
    <>
      <dialog
        aria-label="Project action"
        className="agent-dialog project-flow"
        ref={picker}
        onCancel={(event) => {
          event.preventDefault();
          onClose();
        }}
      >
        <h2>
          {
            (
              {
                newWorkspace: "New Workspace",
                openIssues: "Start work on an issue",
                projectSetup: "Project Settings",
              } satisfies Record<ProjectAction["type"], string>
            )[action.type]
          }
        </h2>
        {problem.length > 0 ? <p role="alert">{problem}</p> : null}
        {step === "busy" ? <p role="status">Working…</p> : null}
        {step === "provider" ? (
          <div className="agent-options">
            <button
              onClick={() => {
                chooseProvider("github");
              }}
              type="button"
            >
              GitHub
            </button>
            <button
              onClick={() => {
                chooseProvider("linear");
              }}
              type="button"
            >
              Linear
            </button>
          </div>
        ) : null}
        {step === "repository" ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              loadIssues("github", repository);
            }}
          >
            <label>
              GitHub repository (owner/repo)
              <input
                autoFocus
                required
                value={repository}
                onChange={(event) => {
                  setRepository(event.currentTarget.value);
                }}
              />
            </label>
            <button className="action primary" type="submit">
              List issues
            </button>
          </form>
        ) : null}
        {step === "issues" ? (
          <div className="agent-options">
            {issues.length === 0 ? (
              <p>
                No open {provider === "github" ? "GitHub" : "Linear"} issues.
              </p>
            ) : (
              issues.map((entry) => (
                <div className="project-flow-issue" key={entry.identifier}>
                  <button
                    type="button"
                    onClick={() => {
                      chooseIssue(entry);
                    }}
                  >
                    {provider === "github"
                      ? `#${entry.identifier}`
                      : entry.identifier}{" "}
                    {entry.title}
                  </button>
                  {/^https?:\/\//iu.test(entry.url) ? (
                    <a
                      aria-label={`Open issue ${entry.identifier} externally`}
                      href={entry.url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      ↗
                    </a>
                  ) : null}
                </div>
              ))
            )}
          </div>
        ) : null}
        {step === "branches" ? (
          <div className="agent-options">
            {branches.length === 0 ? (
              <p>No source branches.</p>
            ) : (
              branches.map((branch) => (
                <button
                  key={branch.name}
                  type="button"
                  onClick={() => {
                    setSourceRef(branch.name);
                    setStep("name");
                  }}
                >
                  {branch.name}
                  {branch.current ? " (current)" : ""}
                  {branch.remoteOnly ? " (remote)" : ""}
                </button>
              ))
            )}
          </div>
        ) : null}
        {step === "name" ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              preview();
            }}
          >
            <label>
              Workspace name
              <input
                autoFocus
                required
                value={name}
                onChange={(event) => {
                  setName(event.currentTarget.value);
                }}
              />
            </label>
            {sourceRef !== undefined && sourceRef.length > 0 ? (
              <p>From {sourceRef}</p>
            ) : null}
            <button className="action primary" type="submit">
              Review Workspace
            </button>
          </form>
        ) : null}
        {created === null ? null : (
          <button
            className="action primary"
            type="button"
            onClick={() => {
              onCreated?.(
                created,
                issue ? issueKickoffPrompt(issue) : undefined
              );
              onClose();
            }}
          >
            Continue to Thread
          </button>
        )}
        <button className="action" type="button" onClick={onClose}>
          {created === null ? "Cancel" : "Close"}
        </button>
      </dialog>
      <ProjectSetupDialog
        setup={setup}
        onDismiss={() => {
          if (!saving.current) {
            onClose();
          }
        }}
        onSave={save}
      />
    </>
  );
};
export type { ProjectAction };
