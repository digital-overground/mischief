import { useState } from "react";
import type { RefObject } from "react";

import type { WorkspaceDiscoveryCandidate } from "../projects/workspace-inventory";
import { FindMyProjectsDialog } from "./find-my-projects-dialog";

export type WorkspaceDiscoveryRequest = <T>(
  action: string,
  fields: Record<string, unknown>
) => Promise<T>;

export const FindMyProjectsControl = ({
  disabled = false,
  parentDialog,
  request,
}: {
  disabled?: boolean;
  parentDialog: RefObject<HTMLDialogElement | null>;
  request: WorkspaceDiscoveryRequest;
}): React.JSX.Element => {
  const [scanning, setScanning] = useState(false);
  const [problem, setProblem] = useState("");
  const [candidates, setCandidates] = useState<
    WorkspaceDiscoveryCandidate[] | null
  >(null);

  const scan = async (): Promise<void> => {
    setScanning(true);
    setProblem("");
    try {
      const results = await request<WorkspaceDiscoveryCandidate[]>(
        "findMyProjects",
        {}
      );
      if (parentDialog.current?.open === true) {
        setCandidates(results);
      }
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setScanning(false);
    }
  };

  return (
    <section
      className="settings-agents"
      aria-labelledby="workspace-discovery-title"
    >
      <h3 id="workspace-discovery-title">Workspaces</h3>
      <p className="settings-description" id="workspace-discovery-description">
        Find folders in your local Pi history. Nothing is added until you
        confirm.
      </p>
      <button
        aria-describedby="workspace-discovery-description"
        className="action"
        disabled={disabled || scanning}
        onClick={() => {
          void scan();
        }}
        type="button"
      >
        Find my projects
      </button>
      {scanning ? <p role="status">Scanning local Pi history…</p> : null}
      {problem.length > 0 ? (
        <p className="settings-error" role="alert">
          {problem}
        </p>
      ) : null}
      {candidates === null ? null : (
        <FindMyProjectsDialog
          candidates={candidates}
          onActivate={async (path) => {
            await request("workspaceActivateFromHistory", { path });
          }}
          onClose={() => {
            setCandidates(null);
          }}
        />
      )}
    </section>
  );
};
