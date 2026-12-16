import {
  createContext,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";

import { SvgIcon } from "../../icons/icon";
import type { AgentId } from "../config-control";
import { AgentIcon } from "../thread/agent-icon";
import { isNonEmpty } from "../transcript/present";
import type { ThreadIndicator } from "./client";

export interface NavigatorWorkspace {
  name: string;
  path: string;
  branch?: string;
  linked: boolean;
  changes: number;
  color?: string;
  ahead: number;
  behind: number;
  current: boolean;
  projectHue?: number;
  projectRoot?: string;
}
export interface NavigatorProjects {
  navigation: {
    workspaces: NavigatorWorkspace[];
    inventory?: NavigatorWorkspace[];
    current?: { workspace: NavigatorWorkspace; projectRoot?: string };
  };
}
export interface NavigatorThread {
  agentId?: AgentId;
  id: string;
  workspace: string;
  name: string;
  indicator: ThreadIndicator;
  needsAttention: boolean;
  updatedAt: string;
}
export interface NavigatorThreads {
  threads: NavigatorThread[];
  selected?: { id: string | null };
}
export type NavigatorAction =
  | {
      type:
        | "closeWorkspace"
        | "focusWorkspace"
        | "openWorkspace"
        | "openIssues"
        | "newWorkspace"
        | "projectSetup";
      path: string;
    }
  | { type: "newThread"; path?: string }
  | { type: "addWorkspace" | "refresh" }
  | { type: "threadHistory"; path?: string }
  | { type: "selectThread" | "removeThread"; id: string };

const NavigatorActions = createContext<(action: NavigatorAction) => void>(
  () => {
    throw new Error("Navigator action handler is missing");
  }
);

const IconButton = ({
  children,
  onClick,
  title,
}: {
  children: React.ReactNode;
  onClick: React.MouseEventHandler<HTMLButtonElement>;
  title: string;
}): React.JSX.Element => (
  <button className="icon" title={title} aria-label={title} onClick={onClick}>
    {children}
  </button>
);

export const indicatorLabel = (kind: ThreadIndicator): string => {
  if (kind === "active") {
    return "Agent active";
  }
  if (kind === "waiting") {
    return "Waiting for user input";
  }
  if (kind === "completed") {
    return "Completed — needs attention";
  }
  if (kind === "error") {
    return "Agent error — needs attention";
  }
  return "Idle";
};

export const StatusIndicator = ({
  kind,
  label = indicatorLabel(kind),
}: {
  kind: ThreadIndicator;
  label?: string;
}): React.JSX.Element => (
  <span
    className={`thread-status ${kind}`}
    title={label}
    role="img"
    aria-label={label}
  >
    {kind === "waiting" ? (
      <SvgIcon
        className="thread-status-question"
        kind="messageCircleQuestionMark"
      />
    ) : null}
  </span>
);

const compactTime = (value: string, now: number): string => {
  const elapsed = Math.max(0, now - Date.parse(value));
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 1) {
    return "now";
  }
  if (minutes < 60) {
    return `${minutes}min`;
  }
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
};

const menuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") {
    return;
  }
  event.preventDefault();
  const items = [
    ...event.currentTarget.querySelectorAll<HTMLElement>("button, summary"),
  ].filter(
    (item) =>
      !item.matches(":disabled") &&
      (item.tagName === "SUMMARY" ||
        item.closest("details:not([open])") === null)
  );
  if (items.length === 0) {
    return;
  }
  const index = items.findIndex((item) =>
    item.contains(document.activeElement)
  );
  if (index === -1) {
    items[event.key === "ArrowDown" ? 0 : items.length - 1]?.focus();
    return;
  }
  items[
    (index + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length
  ]?.focus();
};

const WorkspaceMenu = ({
  close,
  dismiss,
  position,
  projectRoot,
  showHistory,
  workspacePath,
}: {
  close: () => void;
  dismiss: () => void;
  position: { left: number; top: number };
  projectRoot?: string;
  showHistory: boolean;
  workspacePath: string;
}): React.JSX.Element => {
  const dispatch = useContext(NavigatorActions);
  return (
    <div
      className="workspace-menu"
      role="menu"
      aria-label="Workspace actions"
      style={position}
      onKeyDown={menuKeyDown}
    >
      {isNonEmpty(projectRoot) ? (
        <>
          <button
            autoFocus
            type="button"
            role="menuitem"
            onClick={() => {
              dispatch({ path: projectRoot, type: "openIssues" });
              dismiss();
            }}
          >
            <SvgIcon kind="folderGit2" /> Start work on issue
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              dispatch({ path: projectRoot, type: "newWorkspace" });
              dismiss();
            }}
          >
            <SvgIcon kind="plus" /> Add Workspace
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              dispatch({ path: projectRoot, type: "projectSetup" });
              dismiss();
            }}
          >
            <SvgIcon kind="gear" /> Project Settings
          </button>
        </>
      ) : null}
      {showHistory ? (
        <>
          <button
            autoFocus={!isNonEmpty(projectRoot)}
            type="button"
            role="menuitem"
            onClick={() => {
              dispatch({ path: workspacePath, type: "threadHistory" });
              dismiss();
            }}
          >
            <SvgIcon kind="history" /> Thread History
          </button>
          <hr />
        </>
      ) : null}
      <button type="button" role="menuitem" onClick={close}>
        <SvgIcon kind="x" /> Close Workspace
      </button>
    </div>
  );
};

// oxlint-disable-next-line complexity -- Workspace menu and Thread row actions share this rendering path
const WorkspaceNode = ({
  agentIcons,
  parentMenuOpen,
  expanded,
  flyout,
  now,
  onNavigate,
  onToggle,
  projectRoot,
  selectedId,
  selectedWorkspace,
  showHistory,
  threads,
  workspace,
}: {
  agentIcons?: Partial<Record<AgentId, string>>;
  parentMenuOpen: boolean;
  showHistory: boolean;
  expanded: boolean;
  flyout: boolean;
  now: number;
  onNavigate?: () => void;
  onToggle: () => void;
  projectRoot?: string;
  selectedId?: string | null;
  selectedWorkspace: boolean;
  threads: NavigatorThread[];
  workspace: NavigatorWorkspace;
}): React.JSX.Element => {
  const dispatch = useContext(NavigatorActions);
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    if (!workspace.current) {
      setClosing(false);
    }
  }, [workspace.current]);
  const nodeRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ left: number; top: number } | null>(null);
  useEffect(() => {
    if (parentMenuOpen) {
      setMenu(null);
    }
  }, [parentMenuOpen]);
  useEffect(() => {
    const dismissOutside = (event: MouseEvent): void => {
      if (
        menu === null ||
        (event.target instanceof Element &&
          event.target
            .closest('.workspace-menu, [aria-haspopup="menu"]')
            ?.closest(".workspace-node") === nodeRef.current)
      ) {
        return;
      }
      setMenu(null);
    };
    const escape = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        setMenu(null);
      }
    };
    document.addEventListener("click", dismissOutside, true);
    document.addEventListener("contextmenu", dismissOutside, true);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("click", dismissOutside, true);
      document.removeEventListener("contextmenu", dismissOutside, true);
      document.removeEventListener("keydown", escape);
    };
  }, [menu]);
  const showMenu = (x: number, y: number): void => {
    const bounds = nodeRef.current
      ?.closest("#navigator")
      ?.getBoundingClientRect();
    const left = bounds && bounds.width > 0 ? bounds.left : 0;
    const right = bounds && bounds.width > 0 ? bounds.right : window.innerWidth;
    setMenu({
      left: Math.max(left + 4, Math.min(x, right - 216)),
      top: Math.max(
        4,
        Math.min(y, window.innerHeight - Math.min(window.innerHeight - 8, 152))
      ),
    });
  };
  const closeWorkspace = (): void => {
    setMenu(null);
    setClosing(true);
    dispatch({ path: workspace.path, type: "closeWorkspace" });
    onNavigate?.();
  };
  const canToggle = workspace.current && !flyout && threads.length > 0;
  const emptyActiveWorkspace = workspace.current && !flyout && !canToggle;
  let workspaceAction = `Open ${workspace.name} Window`;
  if (flyout) {
    workspaceAction = `Open ${workspace.name} in Mischief`;
  } else if (canToggle) {
    workspaceAction = `${expanded ? "Collapse" : "Expand"} ${workspace.name}`;
  } else if (emptyActiveWorkspace) {
    workspaceAction = workspace.name;
  }
  return (
    <div
      ref={nodeRef}
      className={`workspace-node${workspace.current ? " current" : ""}${closing ? " closing" : ""}`}
      data-selected-workspace={selectedWorkspace || undefined}
    >
      <div
        aria-busy={closing}
        className={`row workspace-row${canToggle && !expanded ? " selected" : ""}${closing ? " closing" : ""}`}
        onContextMenu={(event) => {
          if (workspace.current && !closing) {
            event.preventDefault();
            showMenu(event.clientX, event.clientY);
          }
        }}
      >
        {canToggle ? (
          <button
            className="workspace-disclosure workspace-toggle"
            type="button"
            disabled={closing}
            title={workspaceAction}
            aria-label={workspaceAction}
            aria-expanded={expanded}
            onClick={onToggle}
          >
            {expanded ? "▾" : "▸"}
          </button>
        ) : (
          <span
            aria-hidden="true"
            className="workspace-disclosure workspace-disclosure-placeholder"
          />
        )}
        <button
          className="row-open workspace-open"
          type="button"
          disabled={closing || emptyActiveWorkspace}
          title={workspaceAction}
          aria-label={workspaceAction}
          onClick={() => {
            if (flyout) {
              dispatch({ path: workspace.path, type: "focusWorkspace" });
              onNavigate?.();
            } else if (workspace.current) {
              onToggle();
            } else {
              dispatch({ path: workspace.path, type: "openWorkspace" });
            }
          }}
        >
          <span className="workspace-label">
            <span className="name" title={workspace.name}>
              {workspace.projectRoot === workspace.path
                ? (workspace.branch ?? "Detached HEAD")
                : workspace.name}
            </span>
            {workspace.projectRoot === workspace.path ? (
              <span className="workspace-primary">Primary</span>
            ) : null}
            {workspace.projectRoot !== workspace.path &&
            isNonEmpty(workspace.branch) ? (
              <span className="workspace-branch" title={workspace.branch}>
                <SvgIcon className="workspace-branch-icon" kind="gitBranch" />
                {workspace.branch}
              </span>
            ) : null}
          </span>
        </button>
        {workspace.current && !flyout ? (
          <IconButton
            title="New Thread"
            onClick={() => {
              dispatch({ path: workspace.path, type: "newThread" });
              onNavigate?.();
            }}
          >
            <SvgIcon className="thread-action-icon" kind="chat" />
          </IconButton>
        ) : null}
        {closing ? (
          <span
            className="workspace-close-spinner"
            title="Closing Workspace"
            role="status"
            aria-label="Closing Workspace"
          >
            <span className="thread-status active" aria-hidden="true" />
          </span>
        ) : null}
        {workspace.current ? (
          <button
            className="icon workspace-menu-trigger"
            type="button"
            title="Workspace actions"
            aria-label="Workspace actions"
            aria-haspopup="menu"
            aria-expanded={menu !== null}
            onClick={(event) => {
              event.stopPropagation();
              if (menu) {
                setMenu(null);
              } else {
                const rect = event.currentTarget.getBoundingClientRect();
                showMenu(rect.right - 208, rect.bottom);
              }
            }}
          >
            <SvgIcon className="thread-action-icon" kind="moreVertical" />
          </button>
        ) : null}
      </div>
      {menu && workspace.current ? (
        <WorkspaceMenu
          close={closeWorkspace}
          dismiss={() => {
            setMenu(null);
            onNavigate?.();
          }}
          position={menu}
          projectRoot={projectRoot}
          showHistory={showHistory}
          workspacePath={workspace.path}
        />
      ) : null}
      {expanded && threads.length > 0 ? (
        <div className="workspace-threads">
          {threads.map((thread) => (
            <div
              className={`row thread-row${selectedId === thread.id ? " selected" : ""}${!flyout && thread.indicator !== "idle" ? " has-status" : ""}`}
              key={thread.id}
            >
              {!flyout && thread.indicator !== "idle" ? (
                <StatusIndicator kind={thread.indicator} />
              ) : null}
              <button
                className="row-open"
                type="button"
                title="Open Thread"
                onClick={() => {
                  dispatch({ id: thread.id, type: "selectThread" });
                  onNavigate?.();
                }}
              >
                <span className="thread-label">
                  <span className="name" title={thread.name}>
                    {thread.name}
                  </span>
                  <span className="thread-state" hidden>
                    {indicatorLabel(thread.indicator)}
                  </span>
                </span>
                <span className="meta thread-activity">
                  {compactTime(thread.updatedAt, now)}
                  <AgentIcon
                    id={thread.agentId ?? "magpi-acp"}
                    icons={agentIcons}
                  />
                </span>
              </button>
              {workspace.current ? (
                <button
                  className="icon"
                  type="button"
                  title={
                    thread.indicator === "active" ||
                    thread.indicator === "waiting"
                      ? "Stop the Thread before closing it"
                      : "Close Thread"
                  }
                  aria-label="Close Thread"
                  disabled={
                    thread.indicator === "active" ||
                    thread.indicator === "waiting"
                  }
                  onClick={(event) => {
                    event.stopPropagation();
                    dispatch({ id: thread.id, type: "removeThread" });
                  }}
                >
                  <SvgIcon className="thread-action-icon" kind="x" />
                </button>
              ) : null}
              {flyout && thread.indicator !== "idle" ? (
                <StatusIndicator kind={thread.indicator} />
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
};

const folderName = (path: string): string =>
  path.split(/[/\\]/u).at(-1) ?? path;

const WorkspaceInventory = ({
  currentPath,
  rows,
  threads,
  render,
}: {
  currentPath?: string;
  rows: NavigatorWorkspace[];
  threads: NavigatorThread[];
  render: (workspace: NavigatorWorkspace) => React.JSX.Element;
}): React.JSX.Element => {
  const projects = new Map<string, NavigatorWorkspace[]>();
  const standalone: NavigatorWorkspace[] = [];
  for (const workspace of rows) {
    if (workspace.projectRoot === undefined) {
      standalone.push(workspace);
      continue;
    }
    const group = projects.get(workspace.projectRoot) ?? [];
    group.push(workspace);
    projects.set(workspace.projectRoot, group);
  }
  const threaded = new Set(threads.map(({ workspace }) => workspace));
  return (
    <>
      {[...projects]
        .toSorted(([a], [b]) => folderName(a).localeCompare(folderName(b)))
        .map(([root, workspaces]) => {
          const visible = workspaces.filter(
            (workspace) =>
              !workspace.linked ||
              workspace.path === currentPath ||
              threaded.has(workspace.path)
          );
          const folded = workspaces.filter(
            (workspace) => !visible.includes(workspace)
          );
          const hue = workspaces[0]?.projectHue;
          return (
            <section className="workspace-project" key={root}>
              <h3 title={root}>
                <span
                  className="project-color-marker"
                  style={
                    hue === undefined
                      ? undefined
                      : { color: `hsl(${hue} 70% 62%)` }
                  }
                >
                  <SvgIcon kind="folderGit2" />
                </span>{" "}
                {folderName(root)}
              </h3>
              {visible.map(render)}
              {folded.length > 0 ? (
                <details className="discovered-workspaces">
                  <summary>
                    {folded.length} discovered worktree
                    {folded.length === 1 ? "" : "s"}
                  </summary>
                  {folded.map(render)}
                </details>
              ) : null}
            </section>
          );
        })}
      {standalone.map(render)}
    </>
  );
};

const WorkspaceList = ({
  agentIcons,
  parentMenuOpen,
  emptyMessage,
  expanded,
  flyout,
  grouped = false,
  currentPath,
  workspaces,
  now,
  onNavigate,
  onToggle,
  onToggleWorkspace,
  collapsedPaths,
  projectRoot,
  showAll,
  showHistory = true,
  threads,
}: {
  agentIcons?: Partial<Record<AgentId, string>>;
  collapsedPaths?: string[];
  showHistory?: boolean;
  onToggleWorkspace?: (path: string) => void;
  showAll?: boolean;
  parentMenuOpen: boolean;
  emptyMessage: string;
  expanded: boolean;
  flyout: boolean;
  grouped?: boolean;
  currentPath?: string;
  workspaces: NavigatorWorkspace[];
  now: number;
  onNavigate?: () => void;
  onToggle: () => void;
  projectRoot?: string;
  threads: NavigatorThreads;
}): React.JSX.Element => {
  const render = (workspace: NavigatorWorkspace): React.JSX.Element => (
    <WorkspaceNode
      agentIcons={agentIcons}
      parentMenuOpen={parentMenuOpen}
      expanded={
        showAll === true
          ? collapsedPaths?.includes(workspace.path) !== true
          : flyout || (workspace.current ? expanded : grouped)
      }
      flyout={flyout}
      key={workspace.path}
      now={now}
      onNavigate={onNavigate}
      onToggle={
        showAll === true
          ? () => {
              onToggleWorkspace?.(workspace.path);
            }
          : onToggle
      }
      projectRoot={
        workspace.current
          ? (workspace.projectRoot ?? (grouped ? undefined : projectRoot))
          : undefined
      }
      selectedId={threads.selected?.id}
      selectedWorkspace={workspace.path === currentPath}
      showHistory={showHistory}
      threads={threads.threads.filter(
        (thread) => thread.workspace === workspace.path
      )}
      workspace={workspace}
    />
  );
  return (
    <div
      className="content workspace-list"
      id={flyout ? "navigator-flyout-list" : "navigator-list"}
    >
      {grouped ? (
        <WorkspaceInventory
          currentPath={currentPath}
          rows={workspaces}
          threads={threads.threads}
          render={render}
        />
      ) : (
        workspaces.map(render)
      )}
      {workspaces.length > 0 ? null : (
        <div className="empty">{emptyMessage}</div>
      )}
    </div>
  );
};

// oxlint-disable-next-line complexity -- the Projects header and flyout share navigation state.
const NavigatorPaneView = ({
  agentIcons,
  collapseAll,
  expandAllRequest,
  headerActions,
  onDismissProjectsMenu,
  onExpand,
  onToggleProjectsMenu,
  projects,
  projectsMenuOpen = false,
  showAll = false,
  showHistory = true,
  threads,
}: {
  agentIcons?: Partial<Record<AgentId, string>>;
  showAll?: boolean;
  showHistory?: boolean;
  collapseAll: boolean;
  expandAllRequest: number;
  headerActions?: ReactNode;
  onDismissProjectsMenu?: () => void;
  onExpand?: () => void;
  onToggleProjectsMenu?: () => void;
  projects: NavigatorProjects;
  projectsMenuOpen?: boolean;
  threads: NavigatorThreads;
}): React.JSX.Element => {
  const dispatch = useContext(NavigatorActions);
  const [expanded, setExpanded] = useState(false);
  const [collapsedPaths, setCollapsedPaths] = useState<string[]>([]);
  const [menuPosition, setMenuPosition] = useState({ left: 4, top: 36 });
  const projectsMenuRef = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(Date.now());
  const previousCurrent = useRef<string | null>(null);
  const previousExpandAllRequest = useRef(expandAllRequest);
  const { current, inventory, workspaces } = projects.navigation;
  const currentPath = current?.workspace.path;
  const currentProjectRoot = current?.projectRoot;
  let visibleWorkspaces: NavigatorWorkspace[] = [];
  if (showAll) {
    visibleWorkspaces = inventory ?? workspaces;
  } else if (current) {
    visibleWorkspaces = [current.workspace];
  }
  const toggleWorkspace = (path: string): void => {
    setCollapsedPaths((paths) =>
      paths.includes(path)
        ? paths.filter((item) => item !== path)
        : [...paths, path]
    );
  };
  const needsAttention = threads.threads.some(
    (thread) => thread.needsAttention
  );
  const pendingQuestion = threads.threads.some(
    (thread) => thread.indicator === "waiting"
  );
  const attentionLabel = pendingQuestion
    ? "A Thread is waiting for your response"
    : "Threads need attention";
  useEffect(() => {
    if (currentPath !== previousCurrent.current) {
      previousCurrent.current = currentPath ?? null;
      setExpanded(isNonEmpty(currentPath) && !collapseAll);
    }
  }, [collapseAll, currentPath]);
  useEffect(() => {
    if (collapseAll) {
      setExpanded(false);
    }
  }, [collapseAll]);
  useEffect(() => {
    if (expandAllRequest === previousExpandAllRequest.current) {
      return;
    }
    previousExpandAllRequest.current = expandAllRequest;
    setExpanded(isNonEmpty(currentPath));
  }, [currentPath, expandAllRequest]);
  useEffect(() => {
    const clock = window.setInterval(() => {
      setNow(Date.now());
    }, 60_000);
    return () => {
      window.clearInterval(clock);
    };
  }, []);
  useEffect(() => {
    if (projectsMenuOpen) {
      projectsMenuRef.current?.focus();
    }
  }, [projectsMenuOpen]);
  useLayoutEffect(() => {
    if (!projectsMenuOpen || !projectsMenuRef.current) {
      return;
    }
    const menu = projectsMenuRef.current;
    const bounds = menu.closest("#navigator")?.getBoundingClientRect();
    const left = bounds && bounds.width > 0 ? bounds.left : 0;
    const right = bounds && bounds.width > 0 ? bounds.right : window.innerWidth;
    menu.style.maxWidth = `${right - left - 8}px`;
    const { width, height } = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(left + 4, Math.min(menuPosition.left, right - width - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(menuPosition.top, window.innerHeight - height - 4))}px`;
  }, [menuPosition, projectsMenuOpen]);
  useEffect(() => {
    const dismissOutside = (event: MouseEvent): void => {
      if (
        event.target instanceof Element &&
        event.target.closest("#workspace-header-trigger") !== null
      ) {
        return;
      }
      if (
        projectsMenuOpen &&
        event.target instanceof Node &&
        projectsMenuRef.current?.contains(event.target) === false
      ) {
        onDismissProjectsMenu?.();
      }
    };
    const escape = (event: KeyboardEvent): void => {
      if (projectsMenuOpen && event.key === "Escape") {
        onDismissProjectsMenu?.();
      }
    };
    document.addEventListener("click", dismissOutside, true);
    document.addEventListener("contextmenu", dismissOutside, true);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("click", dismissOutside, true);
      document.removeEventListener("contextmenu", dismissOutside, true);
      document.removeEventListener("keydown", escape);
    };
  }, [onDismissProjectsMenu, projectsMenuOpen]);
  const toggleCurrentWorkspace = (): void => {
    if (expanded) {
      setExpanded(false);
      return;
    }
    onExpand?.();
    setExpanded(true);
  };
  return (
    <section id="navigator">
      <header id="workspace-header">
        {showAll ? (
          <span id="workspace-title">
            {inventory === undefined ? "Workspaces" : "Projects"}
          </span>
        ) : (
          <button
            id="workspace-header-trigger"
            type="button"
            title="Browse Workspaces and Threads"
            aria-label="Browse Workspaces and Threads"
            aria-controls="navigator-flyout-list"
            aria-expanded={projectsMenuOpen}
            aria-haspopup="dialog"
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setMenuPosition({
                left:
                  event.detail === 0
                    ? rect.left + rect.width / 2
                    : event.clientX,
                top: event.detail === 0 ? rect.bottom : event.clientY,
              });
              onToggleProjectsMenu?.();
            }}
          >
            <span id="workspace-title">
              {inventory === undefined ? "Workspaces" : "Projects"}
            </span>
            {needsAttention ? (
              <span
                className={`thread-status ${pendingQuestion ? "waiting" : "needs-attention"} workspace-attention-indicator`}
                title={attentionLabel}
                role="img"
                aria-label={attentionLabel}
              >
                {pendingQuestion ? (
                  <SvgIcon
                    className="thread-status-question"
                    kind="messageCircleQuestionMark"
                  />
                ) : null}
              </span>
            ) : null}
            <SvgIcon
              className="thread-action-icon workspace-header-more"
              kind="moreVertical"
            />
          </button>
        )}
        {headerActions}
      </header>
      {!showAll && projectsMenuOpen ? (
        <div
          ref={projectsMenuRef}
          className="workspace-menu projects-menu"
          role="dialog"
          aria-label="Workspaces and Threads"
          tabIndex={-1}
          style={menuPosition}
          onKeyDown={(event) => {
            if (
              event.target instanceof Element &&
              event.target.closest('[role="menu"]') !== null
            ) {
              return;
            }
            menuKeyDown(event);
          }}
        >
          <div className="projects-menu-actions">
            <button
              type="button"
              onClick={() => {
                dispatch({ type: "addWorkspace" });
                onDismissProjectsMenu?.();
              }}
            >
              <SvgIcon kind="plus" /> Add Workspace…
            </button>
            <button
              type="button"
              onClick={() => {
                dispatch({ type: "refresh" });
                onDismissProjectsMenu?.();
              }}
            >
              <SvgIcon kind="history" /> Refresh
            </button>
          </div>
          <hr />
          <WorkspaceList
            agentIcons={agentIcons}
            parentMenuOpen={projectsMenuOpen}
            emptyMessage="No active Workspaces. Add one with ＋."
            expanded={expanded}
            flyout
            grouped={inventory !== undefined}
            currentPath={currentPath}
            workspaces={inventory ?? workspaces}
            now={now}
            onNavigate={onDismissProjectsMenu}
            onToggle={toggleCurrentWorkspace}
            projectRoot={currentProjectRoot}
            showHistory={showHistory}
            threads={threads}
          />
        </div>
      ) : null}
      <WorkspaceList
        agentIcons={agentIcons}
        collapsedPaths={collapsedPaths}
        onToggleWorkspace={toggleWorkspace}
        showAll={showAll}
        showHistory={showHistory}
        parentMenuOpen={projectsMenuOpen}
        emptyMessage={
          workspaces.length > 0
            ? "No current Workspace. Browse Workspaces from the header."
            : "No active Workspaces. Add one from the header."
        }
        expanded={expanded}
        flyout={false}
        grouped={showAll && inventory !== undefined}
        currentPath={currentPath}
        workspaces={visibleWorkspaces}
        now={now}
        onToggle={toggleCurrentWorkspace}
        projectRoot={currentProjectRoot}
        threads={threads}
      />
    </section>
  );
};

export const NavigatorPane = memo(
  ({
    onAction,
    ...props
  }: Parameters<typeof NavigatorPaneView>[0] & {
    onAction: (action: NavigatorAction) => void;
  }): React.JSX.Element => (
    <NavigatorActions.Provider value={onAction}>
      <NavigatorPaneView {...props} />
    </NavigatorActions.Provider>
  )
);
