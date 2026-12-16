import { useEffect, useRef, useState } from "react";

import { SvgIcon } from "../icons/icon";

export interface ProjectSetup {
  command: string;
  creating: boolean;
  entries: string[];
  project: string;
  review: boolean;
  selected: string[];
  suggestions: string[];
  workspace?: { branch: string; path: string };
}
export interface ProjectSetupChoice {
  command: string;
  selected: string[];
}

const sensitive = (name: string): boolean =>
  /^(?:\.env(?:\..*)?|\.envrc(?:\.local)?|.*\.xcconfig)$/u.test(
    name.replace(/\/$/u, "").split("/").at(-1) ?? ""
  );

const matchesPath = (entry: string, terms: string[]): boolean => {
  const path = entry.toLowerCase();
  let offset = 0;
  for (const term of terms) {
    const match = path.indexOf(term, offset);
    if (match === -1) {
      return false;
    }
    offset = match + term.length;
  }
  return true;
};

const Info = ({ text }: { text: string }): React.JSX.Element => (
  <button className="setup-info" type="button" aria-label={text} title={text}>
    ⓘ
  </button>
);

const IgnoredFiles = ({
  creating,
  entries,
  selected,
  onChange,
}: {
  creating: boolean;
  entries: string[];
  selected: string[];
  onChange: (selected: string[]) => void;
}): React.JSX.Element => {
  const [query, setQuery] = useState("");
  const terms = query.trim().toLowerCase().split("*").filter(Boolean);
  const renderEntry = (entry: string): React.JSX.Element => (
    <label className="settings-option" key={entry}>
      <input
        type="checkbox"
        checked={selected.includes(entry)}
        onChange={(event) => {
          onChange(
            event.currentTarget.checked
              ? [...selected, entry]
              : selected.filter((name) => name !== entry)
          );
        }}
      />
      <span className="settings-name">{entry}</span>
    </label>
  );
  const prioritized = entries.filter(sensitive);
  const ordinary = entries.filter((entry) => !sensitive(entry));
  const matches = ordinary.filter((entry) => matchesPath(entry, terms));
  return (
    <div className="project-setup-files">
      <section className="project-setup-common">
        {creating ? (
          <h4>Commonly copied files</h4>
        ) : (
          <h5>Commonly copied files</h5>
        )}
        {prioritized.length > 0 ? (
          prioritized.map(renderEntry)
        ) : (
          <p className="settings-description">
            No commonly copied files found.
          </p>
        )}
      </section>
      {ordinary.length > 0 ? (
        <details>
          <summary>
            {creating ? (
              <h4>Other ignored items ({ordinary.length})</h4>
            ) : (
              <h5>Other ignored items ({ordinary.length})</h5>
            )}
          </summary>
          <div className="ignored-items-search">
            <input
              aria-label="Search other ignored items"
              placeholder="Search ignored paths…"
              type="search"
              value={query}
              onChange={(event) => {
                setQuery(event.currentTarget.value);
              }}
            />
          </div>
          {matches.length > 0 ? (
            matches.map(renderEntry)
          ) : (
            <p className="settings-description">No matching ignored items.</p>
          )}
        </details>
      ) : null}
    </div>
  );
};

const SetupDialog = ({
  creating,
  setup,
  onDismiss,
  onSave,
}: {
  creating: boolean;
  setup: ProjectSetup | null;
  onDismiss: () => void;
  onSave: (choice: ProjectSetupChoice) => void;
}): React.JSX.Element => {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [command, setCommand] = useState("");
  const id = creating ? "new-workspace-dialog" : "project-setup-dialog";

  useEffect(() => {
    if (setup?.creating === creating) {
      setSelected(setup.selected);
      setCommand(setup.command);
      if (dialog.current && !dialog.current.open) {
        dialog.current.showModal();
      }
    }
  }, [creating, setup]);

  const dismiss = (): void => {
    dialog.current?.close();
  };

  return (
    <dialog
      id={id}
      ref={dialog}
      aria-labelledby={`${id}-title`}
      onClose={() => {
        if (setup?.creating === creating) {
          onDismiss();
        }
      }}
    >
      <div className="settings-header">
        <h2 id={`${id}-title`}>
          {creating ? "New Workspace" : "Project Settings"}
        </h2>
        <button
          className="icon"
          type="button"
          aria-label="Close setup"
          title="Close setup"
          onClick={dismiss}
        >
          ×
        </button>
      </div>
      <div className="project-setup-content">
        {creating ? (
          <section className="project-setup-section workspace-preview">
            <h3>Workspace details</h3>
            <div className="workspace-preview-row">
              <SvgIcon kind="folder" />
              <div>
                <strong>Worktree location:</strong>
                <span className="workspace-preview-path">
                  {setup?.workspace?.path}
                </span>
              </div>
            </div>
            <div className="workspace-preview-row">
              <SvgIcon kind="gitBranch" />
              <div>
                <strong>Branch:</strong> {setup?.workspace?.branch}
              </div>
            </div>
          </section>
        ) : null}
        {setup?.review === true ? (
          <p className="project-setup-warning" role="alert">
            Project settings inputs or the command have changed. Verify these
            settings before proceeding.
          </p>
        ) : null}
        {creating ? null : (
          <h3 className="project-setup-group">New Workspaces</h3>
        )}
        <section className="project-setup-section project-setup-ignored">
          {creating ? (
            <h3>Files to be copied</h3>
          ) : (
            <h4>
              Ignored Files to Copy{" "}
              <Info text="Copy these currently gitignored files to new Workspaces" />
            </h4>
          )}
          {setup?.creating === creating ? (
            <IgnoredFiles
              creating={creating}
              entries={setup.entries}
              selected={selected}
              onChange={setSelected}
            />
          ) : null}
        </section>
        <section className="project-setup-section project-setup-command">
          {creating ? (
            <h3>Commands to run</h3>
          ) : (
            <h4>
              Setup Commands{" "}
              <Info text="Run these commands in the new Workspace terminal after it opens." />
            </h4>
          )}
          {creating ? null : (
            <div className="setup-suggestions">
              <h5>Detected setup commands:</h5>
              {setup?.suggestions.map((suggestion) => (
                <button
                  className="action"
                  key={suggestion}
                  type="button"
                  onClick={() => {
                    setCommand(suggestion);
                  }}
                >
                  {suggestion}
                </button>
              ))}
            </div>
          )}
          <textarea
            aria-label={creating ? "Commands to run" : "Setup Commands"}
            value={command}
            rows={4}
            onChange={(event) => {
              setCommand(event.currentTarget.value);
            }}
          />
        </section>
      </div>
      <div className="project-setup-actions">
        <button
          className="action"
          title="Cancel setup"
          type="button"
          onClick={dismiss}
        >
          Cancel
        </button>
        <button
          className="action primary"
          title={creating ? "Add Workspace" : "Save Project Settings"}
          type="button"
          onClick={() => {
            if (setup?.creating === creating) {
              onSave({ command, selected });
              dismiss();
            }
          }}
        >
          {creating ? "Add Workspace" : "Save"}
        </button>
      </div>
    </dialog>
  );
};

export const ProjectSetupDialog = ({
  setup,
  onDismiss,
  onSave,
}: {
  setup: ProjectSetup | null;
  onDismiss: () => void;
  onSave: (choice: ProjectSetupChoice) => void;
}): React.JSX.Element => (
  <>
    <SetupDialog
      creating={false}
      setup={setup}
      onDismiss={onDismiss}
      onSave={onSave}
    />
    <SetupDialog creating setup={setup} onDismiss={onDismiss} onSave={onSave} />
  </>
);
