import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import agentConfig from "../agents/config.json";
import { installedAgentIds, resolveDefaultAgent } from "../agents/status";
import type { AgentStatus } from "../agents/status";
import { SvgIcon } from "../icons/icon";
import { AppearanceControls } from "./appearance";
import type { AppearanceSettings } from "./appearance";
import type { AgentId } from "./config-control";
import { FindMyProjectsControl } from "./find-my-projects-control";
import type { WorkspaceDiscoveryRequest } from "./find-my-projects-control";
import { AgentIcon } from "./thread/agent-icon";

const isAgentId = (id: string): id is AgentId => Object.hasOwn(agentConfig, id);

const agentStatus: Record<AgentStatus["state"], string> = {
  checking: "Checking for updates…",
  current: "Up to date",
  installing: "Installing…",
  missing: "Not installed",
  newer: "Newer than published release",
  unknown: "Could not check for updates",
  updateAvailable: "Update available",
  waiting: "Not connected yet",
};

const DefaultAgentControl = ({
  agents,
  icons,
  value,
  onChange,
}: {
  agents: AgentStatus[];
  icons?: Partial<Record<AgentId, string>>;
  value: string;
  onChange: (value: string) => void;
}): React.JSX.Element => {
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const installed = installedAgentIds(agents);
  const effective =
    resolveDefaultAgent(installed, isAgentId(value) ? value : undefined) ??
    value;
  const label =
    agents.find((agent) => agent.id === effective)?.name ?? "Choose each time";
  const options = [{ id: "", name: "Choose each time" }, ...agents];

  useLayoutEffect(() => {
    if (open) {
      menu.current
        ?.querySelector<HTMLElement>('[aria-selected="true"]')
        ?.focus();
    }
  }, [open]);

  useEffect(() => {
    const outside = (event: PointerEvent): void => {
      if (
        event.target instanceof Node &&
        menu.current?.contains(event.target) !== true &&
        trigger.current?.contains(event.target) !== true
      ) {
        setOpen(false);
      }
    };
    if (open) {
      document.addEventListener("pointerdown", outside);
    }
    return () => {
      document.removeEventListener("pointerdown", outside);
    };
  }, [open]);

  const select = (id: string): void => {
    onChange(id);
    setOpen(false);
    trigger.current?.focus();
  };

  if (installed.length === 1) {
    return (
      <div id="default-agent">
        <span className="settings-name">{label}</span>
        <span className="settings-description">Only installed Agent</span>
      </div>
    );
  }

  return (
    <div className="settings-agent-picker">
      <button
        ref={trigger}
        id="default-agent"
        type="button"
        className="config-trigger"
        title="Default Agent"
        aria-label={`Default Agent: ${label}`}
        aria-describedby="default-agent-description"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          if (open) {
            setOpen(false);
            return;
          }
          setOpen(true);
        }}
      >
        <span className="config-trigger-label">{label}</span>
      </button>
      {open ? (
        <div
          ref={menu}
          className="config-menu default-agent-menu"
          role="listbox"
          aria-label="Default Agent"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              setOpen(false);
              trigger.current?.focus();
            } else if (
              (event.key === "Enter" || event.key === " ") &&
              document.activeElement instanceof HTMLButtonElement
            ) {
              event.preventDefault();
              document.activeElement.click();
            } else if (
              ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)
            ) {
              event.preventDefault();
              const items = [
                ...event.currentTarget.querySelectorAll<HTMLElement>(
                  '[role="option"]'
                ),
              ];
              const index =
                document.activeElement instanceof HTMLElement
                  ? items.indexOf(document.activeElement)
                  : -1;
              let next = (index + 1) % items.length;
              if (event.key === "Home") {
                next = 0;
              } else if (event.key === "End") {
                next = items.length - 1;
              } else if (event.key === "ArrowUp") {
                next = (index + items.length - 1) % items.length;
              }
              items[next]?.focus();
              items[next]?.scrollIntoView?.({ block: "nearest" });
            }
          }}
          onBlur={(event) => {
            if (
              !event.currentTarget.contains(event.relatedTarget) &&
              trigger.current?.contains(event.relatedTarget) !== true
            ) {
              setOpen(false);
            }
          }}
        >
          <div className="config-menu-title">Default Agent</div>
          {options.map((agent) => (
            <button
              key={agent.id}
              type="button"
              role="option"
              aria-selected={agent.id === value}
              tabIndex={-1}
              onClick={() => {
                select(agent.id);
              }}
            >
              <span className="config-menu-check">
                {agent.id === value ? "✓" : ""}
              </span>
              {isAgentId(agent.id) ? (
                <AgentIcon id={agent.id} icons={icons} />
              ) : null}
              {agent.name}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
};

export type SettingsAction =
  | {
      type: "setAssignWorkspaceColors" | "setTodoExtensionEnabled";
      value: boolean;
    }
  | { type: "setDefaultAgent"; id: string }
  | { type: "checkAgent" | "installAgent"; id: AgentId };

const sections = ["Appearance", "Projects", "Agents", "Diagnostics"] as const;
type Section = (typeof sections)[number];

const switchTab = (key: string, index: number): number => {
  switch (key) {
    case "ArrowUp": {
      return (index + sections.length - 1) % sections.length;
    }
    case "ArrowDown": {
      return (index + 1) % sections.length;
    }
    case "Home": {
      return 0;
    }
    case "End": {
      return sections.length - 1;
    }
    default: {
      return index;
    }
  }
};

const SettingsTabs = ({
  panels,
}: {
  panels: Record<Section, ReactNode>;
}): React.JSX.Element => {
  const [selected, setSelected] = useState<Section>("Appearance");
  return (
    <div className="settings-layout">
      <div
        className="settings-tabs"
        role="tablist"
        aria-label="Settings sections"
        aria-orientation="vertical"
      >
        {sections.map((section, index) => (
          <button
            aria-controls={`settings-panel-${section}`}
            aria-selected={selected === section}
            id={`settings-tab-${section}`}
            key={section}
            role="tab"
            tabIndex={selected === section ? 0 : -1}
            type="button"
            onClick={() => {
              setSelected(section);
            }}
            onKeyDown={(event) => {
              if (
                !["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)
              ) {
                return;
              }
              event.preventDefault();
              const next = sections[switchTab(event.key, index)];
              setSelected(next);
              event.currentTarget.parentElement
                ?.querySelector<HTMLButtonElement>(`#settings-tab-${next}`)
                ?.focus();
            }}
          >
            {section}
          </button>
        ))}
      </div>
      {sections.map((section) => (
        <div
          aria-labelledby={`settings-tab-${section}`}
          className="settings-tab-panel"
          hidden={selected !== section}
          id={`settings-panel-${section}`}
          key={section}
          role="tabpanel"
          tabIndex={0}
        >
          {selected === section ? panels[section] : null}
        </div>
      ))}
    </div>
  );
};

export const SettingsPanel = ({
  agents,
  appearance,
  assignWorkspaceColors,
  defaultAgent,
  diagnostics,
  dialogRef,
  disabled,
  error,
  icons,
  onAction,
  requestDiscovery,
  todoEnabled,
}: {
  agents: AgentStatus[];
  appearance: AppearanceSettings;
  assignWorkspaceColors: boolean;
  defaultAgent: string;
  diagnostics: readonly { label: string; value: number | string }[];
  dialogRef: RefObject<HTMLDialogElement | null>;
  disabled?: boolean;
  error?: string;
  icons?: Partial<Record<AgentId, string>>;
  onAction: (action: SettingsAction) => void;
  requestDiscovery: WorkspaceDiscoveryRequest;
  todoEnabled?: boolean;
}): React.JSX.Element => (
  <dialog id="settings-dialog" ref={dialogRef} aria-labelledby="settings-title">
    <div className="settings-header">
      <h2 id="settings-title">Mischief Settings</h2>
      <button
        className="icon"
        type="button"
        title="Close Settings"
        aria-label="Close Settings"
        onClick={() => dialogRef.current?.close()}
      >
        ×
      </button>
    </div>

    {error !== undefined && error.length > 0 ? (
      <p className="settings-error" role="alert">
        {error}
      </p>
    ) : null}
    <SettingsTabs
      panels={{
        Agents: (
          <fieldset className="settings-fields" disabled={disabled}>
            <label className="settings-option">
              <input
                type="checkbox"
                checked={todoEnabled === true}
                disabled={todoEnabled === undefined}
                aria-describedby="todo-extension-description"
                onChange={(event) => {
                  onAction({
                    type: "setTodoExtensionEnabled",
                    value: event.currentTarget.checked,
                  });
                }}
              />
              <span>
                <span className="settings-name">Pi Todo extension</span>
                <span
                  className="settings-description"
                  id="todo-extension-description"
                >
                  {todoEnabled === undefined
                    ? "Not installed. Run pi install npm:@juicesharp/rpiv-todo to enable."
                    : "Controls the shared Pi installation, including terminal Pi. Takes effect in new or reloaded Agent sessions."}
                </span>
              </span>
            </label>
            <div className="settings-option default-agent-option">
              <span>
                <span className="settings-name">Default Agent</span>
                <span
                  className="settings-description"
                  id="default-agent-description"
                >
                  Used for new Threads. Existing Threads keep their Agent.
                </span>
              </span>
              <DefaultAgentControl
                agents={agents}
                icons={icons}
                value={defaultAgent}
                onChange={(id) => {
                  onAction({ id, type: "setDefaultAgent" });
                }}
              />
            </div>
            <section className="settings-agents" aria-labelledby="agents-title">
              <h3 id="agents-title">Agents</h3>
              <div aria-live="polite">
                {agents.map((agent) => (
                  <div className="settings-agent" key={agent.id}>
                    <span className="settings-name">{agent.name}</span>
                    <span className="settings-description">
                      {agent.installedVersion === undefined
                        ? ""
                        : `Installed ${agent.installedVersion} · `}
                      {agent.latestVersion === undefined
                        ? ""
                        : `Latest ${agent.latestVersion} · `}
                      {agent.error ?? agentStatus[agent.state]}
                    </span>
                    <button
                      className={`action${agent.managed === true ? "" : " primary"}`}
                      type="button"
                      aria-label={
                        agent.managed === true
                          ? `Check ${agent.name} for updates`
                          : `Install ${agent.name} managed`
                      }
                      disabled={
                        agent.state === "checking" ||
                        agent.state === "installing"
                      }
                      onClick={() => {
                        onAction({
                          id: agent.id,
                          type:
                            agent.managed === true
                              ? "checkAgent"
                              : "installAgent",
                        });
                      }}
                    >
                      {agent.managed === true ? null : (
                        <SvgIcon
                          className="interaction-action-icon"
                          kind="download"
                        />
                      )}
                      {agent.managed === true
                        ? "Check for updates"
                        : "Install managed"}
                    </button>
                  </div>
                ))}
              </div>
              <p className="settings-description">
                Managed Agents install in Mischief storage. After you approve an
                install, Mischief updates it automatically; running Threads keep
                their current process.
              </p>
            </section>
          </fieldset>
        ),
        Appearance: <AppearanceControls {...appearance} />,
        Diagnostics: (
          <dl className="settings-diagnostics">
            {diagnostics.map(({ label, value }) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        ),
        Projects: (
          <>
            <fieldset className="settings-fields" disabled={disabled}>
              <label className="settings-option">
                <input
                  type="checkbox"
                  checked={assignWorkspaceColors}
                  aria-describedby="assign-workspace-colors-description"
                  onChange={(event) => {
                    const value = event.currentTarget.checked;
                    onAction({ type: "setAssignWorkspaceColors", value });
                  }}
                />
                <span>
                  <span className="settings-name">Project colors</span>
                  <span
                    className="settings-description"
                    id="assign-workspace-colors-description"
                  >
                    Use a consistent color for each Project in the sidebar and
                    in new VS Code Workspace windows. Existing window colors are
                    preserved.
                  </span>
                </span>
              </label>
            </fieldset>
            <FindMyProjectsControl
              disabled={disabled}
              parentDialog={dialogRef}
              request={requestDiscovery}
            />
          </>
        ),
      }}
    />
  </dialog>
);
