/* oxlint-disable unicorn/require-post-message-target-origin, promise/prefer-await-to-callbacks, promise/prefer-await-to-then, eslint/no-nested-ternary, eslint/no-negated-condition, unicorn/no-negated-condition, eslint/prefer-destructuring -- WebKit uses a one-argument bridge; React event handlers deliberately start correlated Host requests. */
import type {
  SessionConfigOption,
  SessionUpdate,
} from "@agentclientprotocol/sdk";
import MarkdownIt from "markdown-it";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import { ThreadInteractions } from "../../shared/acp/interactions";
import {
  reduceTranscriptUpdate,
  translateTranscriptUpdate,
} from "../../shared/acp/transcript";
import { ThreadTranscript } from "../../shared/acp/transcript-restore";
import type { TranscriptEvent } from "../../shared/acp/transcript-restore";
import agentConfig from "../../shared/agents/config.json";
import type { AgentStatus as ManagedAgentStatus } from "../../shared/agents/status";
import type { AppSettings } from "../../shared/app-settings";
import { isAppSettings } from "../../shared/app-settings";
import { SvgIcon } from "../../shared/icons/icon";
import {
  isWorkspaceFact,
  workspaceNavigation,
} from "../../shared/projects/workspace-navigation";
import type { WorkspaceFact } from "../../shared/projects/workspace-navigation";
import {
  defaultAppearance,
  resolveAppearance,
} from "../../shared/theme/appearance";
import { useAppearance } from "../../shared/webview/appearance";
import { ConfigControl } from "../../shared/webview/config-control";
import { ProjectWorkflows } from "../../shared/webview/project-workflows";
import type { ProjectAction } from "../../shared/webview/project-workflows";
import { SettingsPanel } from "../../shared/webview/settings";
import type { SettingsAction } from "../../shared/webview/settings";
import {
  ThreadInbox,
  reconcileSelection,
  reopenThread,
  threadSummary,
  workspaceSelection,
  workspaceThreads,
} from "../../shared/webview/thread/client";
import { Composer as SharedComposer } from "../../shared/webview/thread/composer";
import type { ComposerCommand } from "../../shared/webview/thread/composer";
import { Conversation } from "../../shared/webview/thread/conversation";
import { ComposerFooterRow } from "../../shared/webview/thread/footer-row";
import { ThreadHeader } from "../../shared/webview/thread/header";
import { HistoryControl } from "../../shared/webview/thread/history-control";
import { ThreadHistoryDialog } from "../../shared/webview/thread/history-dialog";
import { NavigatorPane } from "../../shared/webview/thread/navigator-pane";
import type {
  NavigatorAction,
  NavigatorThread,
} from "../../shared/webview/thread/navigator-pane";
import { SkillPickerControl } from "../../shared/webview/thread/skill-picker-control";
import { SplitView } from "../../shared/webview/thread/split-view";
import { ThreadTurnControls } from "../../shared/webview/thread/turn-controls";
import type { TurnAction } from "../../shared/webview/thread/turn-controls";
import type {
  ThreadInteraction,
  ThreadInteractionResponse,
} from "../../shared/webview/thread/types";
import { UsageControl } from "../../shared/webview/thread/usage-control";
import type { TranscriptAction } from "../../shared/webview/transcript/actions";
import { installTranscriptHighlighting } from "../../shared/webview/transcript/highlight";
import type { RenderedTranscriptItem } from "../../shared/webview/transcript/types";

type AgentId = keyof typeof agentConfig;
const isAgentId = (value: string): value is AgentId =>
  Object.hasOwn(agentConfig, value);
interface Thread {
  agentId?: AgentId;
  configOptions?: SessionConfigOption[] | null;
  commands?: ComposerCommand[];
  createdAt?: string;
  error?: string;
  id: string;
  name: string;
  owner: "host" | null;
  status: string;
  unread: boolean;
  updatedAt: string;
  workspace?: string;
  sessionId?: string;
  usage?: { used: number; size: number };
  operations?: {
    forkMessage: boolean;
    treeNavigation: boolean;
    branchSummary: boolean;
  };
}
interface Workspace {
  name: string;
  path: string;
  projectRoot: string | null;
  threads: Thread[];
}
interface Library {
  attention: number;
  type: "library";
  workspaces: Workspace[];
}
interface State {
  badge: number;
  host: "connecting" | "running" | "stopped";
  hostError?: string | null;
  permission: string;
  pid: number | null;
  type: "state";
  view: "home" | "diagnostic";
}
interface HostThreadsMessage {
  threads: Thread[];
  type: "threads";
}
interface Command extends Record<string, unknown> {
  action: string;
  requestId?: string;
  type: "command";
}
interface PendingRequest {
  reject: (error: Error) => void;
  resolve: (value: unknown) => void;
}
interface DiffPreview {
  newText: string;
  oldText?: string;
  path: string;
}

declare global {
  interface Window {
    webkit: {
      messageHandlers: {
        diagnostic: { postMessage: (message: Command) => void };
      };
    };
    receiveDiagnostic: (message: unknown) => void;
    selectThread: (threadId: string) => void;
    pendingThreadId?: string;
    openMischiefSettings?: () => void;
    pendingMischiefSettings?: boolean;
    savedMischiefView?: Record<string, unknown>;
    libraryReady?: boolean;
    pendingLibrary?: Library;
  }
}

const markdown = new MarkdownIt({ breaks: true, html: false, linkify: true });
const pending = new Map<string, PendingRequest>();
let requestNumber = 0;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;
const clientView = (): Record<string, unknown> => {
  const view: unknown = window.history.state;
  if (isRecord(view)) {
    return view;
  }
  return typeof view === "string"
    ? { threadId: view }
    : (window.savedMischiefView ?? {});
};
const send = (action: string, values: Record<string, unknown> = {}): void => {
  window.webkit.messageHandlers.diagnostic.postMessage({
    action,
    type: "command",
    ...values,
  });
};
const rememberClientView = (changes: Record<string, unknown>): void => {
  const view = { ...clientView(), ...changes };
  window.history.replaceState(view, "");
  send("rememberClientView", view);
};
const request = async <T,>(
  action: string,
  values: Record<string, unknown> = {}
): Promise<T> => {
  requestNumber += 1;
  const requestId = `mac:${requestNumber}`;
  // oxlint-disable-next-line promise/avoid-new -- Host results resolve protocol-correlated requests.
  const result = new Promise<unknown>((resolve, reject) => {
    pending.set(requestId, { reject, resolve });
  });
  try {
    send(action, { ...values, requestId });
  } catch (error) {
    pending
      .get(requestId)
      ?.reject(error instanceof Error ? error : new Error(String(error)));
    pending.delete(requestId);
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- callers provide the result type for their correlated Host command.
  return (await result) as T;
};
const isThread = (value: unknown): value is Thread =>
  isRecord(value) &&
  typeof value.id === "string" &&
  typeof value.name === "string" &&
  typeof value.status === "string" &&
  (value.createdAt === undefined || typeof value.createdAt === "string") &&
  typeof value.updatedAt === "string" &&
  (value.sessionId === undefined || typeof value.sessionId === "string");
interface AgentStatus {
  agentId: AgentId;
  version?: string;
}
const isAgentStatuses = (value: unknown): value is AgentStatus[] =>
  Array.isArray(value) &&
  value.every(
    (entry: unknown) =>
      isRecord(entry) &&
      typeof entry.agentId === "string" &&
      isAgentId(entry.agentId) &&
      (entry.version === undefined || typeof entry.version === "string")
  );
const isWorkspace = (value: unknown): value is Workspace =>
  isRecord(value) &&
  typeof value.path === "string" &&
  typeof value.name === "string" &&
  (value.projectRoot === null || typeof value.projectRoot === "string") &&
  Array.isArray(value.threads) &&
  value.threads.every(isThread);
const isLibrary = (value: unknown): value is Library =>
  isRecord(value) &&
  value.type === "library" &&
  typeof value.attention === "number" &&
  Array.isArray(value.workspaces) &&
  value.workspaces.every(isWorkspace);
const isState = (value: unknown): value is State =>
  isRecord(value) &&
  value.type === "state" &&
  (value.host === "connecting" ||
    value.host === "running" ||
    value.host === "stopped") &&
  (value.hostError === undefined ||
    value.hostError === null ||
    typeof value.hostError === "string") &&
  (value.pid === null || typeof value.pid === "number") &&
  typeof value.badge === "number" &&
  (value.view === "home" || value.view === "diagnostic") &&
  typeof value.permission === "string";
const isHostThreads = (value: unknown): value is HostThreadsMessage =>
  isRecord(value) &&
  value.type === "threads" &&
  Array.isArray(value.threads) &&
  value.threads.every(
    (thread) => isThread(thread) && typeof thread.workspace === "string"
  );

const appendTranscript = (
  items: RenderedTranscriptItem[],
  event: TranscriptEvent,
  copy = true
): RenderedTranscriptItem[] => {
  // The Host forwards values already parsed by the ACP SDK.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the private protocol carries the SDK value unchanged.
  const update = translateTranscriptUpdate(event.update as SessionUpdate);
  if (update === undefined) {
    return items;
  }
  const next = copy ? items.map((item) => ({ ...item })) : items;
  const changed = reduceTranscriptUpdate(next, update);
  if (
    changed?.text !== undefined &&
    changed.kind !== "tool" &&
    changed.kind !== "plan"
  ) {
    changed.html = markdown.render(changed.text);
  }
  return next;
};
const transcriptItems = (
  events: TranscriptEvent[]
): RenderedTranscriptItem[] => {
  let items: RenderedTranscriptItem[] = [];
  for (const event of events) {
    items = appendTranscript(items, event, false);
  }
  return items;
};
const ThreadConfig = ({
  agentId,
  options,
  threadId,
  onError,
}: {
  agentId: AgentId;
  options: SessionConfigOption[];
  threadId: string;
  onError: (message: string) => void;
}): React.JSX.Element[] =>
  options.map((option) => (
    <ConfigControl
      agentId={agentId}
      config={option}
      key={`${option.id}:${option.currentValue}`}
      onChange={(value) => {
        void request("threadSetConfig", {
          configId: option.id,
          threadId,
          value,
        }).catch((error: unknown) => {
          onError(error instanceof Error ? error.message : String(error));
        });
      }}
    />
  ));

const Composer = ({
  agentId,
  configOptions,
  commands,
  contextItems,
  copyNotice,
  drafts,
  forkSupported,
  historyItems,
  interaction,
  running,
  threadId,
  onDraftsConsumed,
  onRespond,
  onError,
  onJumpMessage,
  onRequestContextItems,
  onTranscriptAction,
  usage,
}: {
  agentId?: AgentId;
  configOptions: SessionConfigOption[];
  commands: ComposerCommand[];
  contextItems: string[];
  copyNotice: number;
  drafts: string[];
  forkSupported: boolean;
  historyItems: RenderedTranscriptItem[];
  interaction?: ThreadInteraction;
  onDraftsConsumed: () => void;
  onRespond: (id: string, response: ThreadInteractionResponse) => Promise<void>;
  onError: (message: string) => void;
  onJumpMessage: (id: string) => void;
  onRequestContextItems: () => void;
  onTranscriptAction: (action: TranscriptAction) => void;
  running: boolean;
  usage?: { used: number; size: number };
  threadId: string;
}): React.JSX.Element => (
  <SharedComposer
    autoFocus={false}
    contextItems={contextItems}
    copyNotice={copyNotice}
    historyItems={historyItems}
    onCancel={() => {
      void request("threadCancel", { threadId }).catch((error: unknown) => {
        onError(error instanceof Error ? error.message : String(error));
      });
    }}
    onDraftsConsumed={onDraftsConsumed}
    onError={(error) => {
      onError(error instanceof Error ? error.message : String(error));
    }}
    onPrompt={async (text, images) =>
      await request("threadPrompt", { images, text, threadId })
    }
    onRespond={onRespond}
    onRequestContextItems={onRequestContextItems}
    renderFooter={({ onSelectSkill, onSend, sending }) => (
      <ComposerFooterRow
        configControls={
          agentId ? (
            <ThreadConfig
              agentId={agentId}
              onError={onError}
              options={configOptions}
              threadId={threadId}
            />
          ) : null
        }
        disabled={sending || !agentId}
        label={running && interaction?.kind !== "elicitation" ? "Stop" : "Send"}
        onSend={onSend}
        running={running && interaction?.kind !== "elicitation"}
      >
        <HistoryControl
          items={historyItems}
          onJumpMessage={onJumpMessage}
          onTranscriptAction={onTranscriptAction}
          selected={{
            forkSupported,
            id: threadId,
            status: running ? "running" : "idle",
          }}
        />
        <SkillPickerControl commands={commands} onSelect={onSelectSkill} />
        {usage && usage.size > 0 ? (
          <UsageControl
            usage={usage}
            onCompact={() => {
              void request("threadPrompt", {
                images: [],
                text: "/compact",
                threadId,
              }).catch((error: unknown) => {
                onError(error instanceof Error ? error.message : String(error));
              });
            }}
          />
        ) : null}
      </ComposerFooterRow>
    )}
    selected={{
      agentId,
      commands,
      drafts,
      id: threadId,
      interaction,
      status: running ? "running" : "idle",
    }}
    setup={false}
    setupSelected={[]}
  />
);

const HostRecovery = ({
  connecting,
  error,
  onSettings,
}: {
  connecting: boolean;
  error?: string | null;
  onSettings: () => void;
}): React.JSX.Element => {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => {
      dialog?.close();
    };
  }, []);
  return (
    <dialog
      aria-describedby="host-recovery-description"
      aria-labelledby="host-recovery-title"
      className="host-connection-message host-recovery"
      onCancel={(event) => {
        event.preventDefault();
      }}
      ref={ref}
    >
      <h2 id="host-recovery-title">Mischief Host unavailable</h2>
      <p aria-live="polite" id="host-recovery-description">
        {connecting
          ? "Connecting to Mischief Host…"
          : "Mischief needs the Host to open Projects and Threads."}
      </p>
      {typeof error === "string" && error.length > 0 ? (
        <code role="status">{error}</code>
      ) : null}
      <div className="host-recovery-actions">
        <button className="action" onClick={onSettings} type="button">
          Settings
        </button>
        <button
          className="action"
          disabled={connecting}
          onClick={() => {
            send("reconnect");
          }}
          type="button"
        >
          Reconnect
        </button>
        <button
          className="action primary"
          disabled={connecting}
          onClick={() => {
            send("restart");
          }}
          type="button"
        >
          Restart Host
        </button>
      </div>
    </dialog>
  );
};

// oxlint-disable-next-line complexity -- this companion screen coordinates Host snapshots, transcript streaming, and controls.
const App = (): React.JSX.Element => {
  const [state, setState] = useState<State | null>(null);
  const hostReady = state?.host === "running";
  const settings = useRef<HTMLDialogElement>(null);
  const diagnostics = useRef<HTMLDetailsElement>(null);
  const [appearance, setAppearance] = useState(defaultAppearance);
  const { contrast, palette, scheme } = useAppearance(appearance, "macos");
  useLayoutEffect(() => {
    send("appearanceChanged", {
      background: getComputedStyle(document.documentElement)
        .getPropertyValue("--hl-bg-alt")
        .trim(),
      mode: appearance.mode,
    });
  }, [appearance.mode, palette]);
  const [appSettings, setAppSettings] = useState<AppSettings>({});
  const [settingsAgents, setSettingsAgents] = useState<ManagedAgentStatus[]>(
    []
  );
  const [settingsError, setSettingsError] = useState("");
  const refreshSettingsAgents = async (): Promise<void> => {
    const installed = await request<unknown>("agentStatus");
    if (!isAgentStatuses(installed)) {
      throw new TypeError("Host returned invalid Agent status");
    }
    setSettingsAgents(
      installed.map(({ agentId: id, version }) => ({
        id,
        installedVersion: version,
        managed: version !== undefined,
        name: agentConfig[id].name,
        state: version === undefined ? "missing" : "current",
      }))
    );
  };
  const handleSettingsError = (error: unknown): void => {
    setSettingsError(error instanceof Error ? error.message : String(error));
  };
  const openSettings = (): void => {
    if (settings.current?.open === true) {
      settings.current.close();
    }
    if (diagnostics.current) {
      diagnostics.current.open = false;
    }
    settings.current?.showModal();
    setSettingsError("");
    if (hostReady) {
      void refreshSettingsAgents().catch(handleSettingsError);
    }
  };
  useEffect(() => {
    window.openMischiefSettings = openSettings;
    if (window.pendingMischiefSettings === true) {
      delete window.pendingMischiefSettings;
      openSettings();
    }
    return () => {
      delete window.openMischiefSettings;
    };
  }, [hostReady]);
  const changeSettings = async (action: SettingsAction): Promise<void> => {
    setSettingsError("");
    switch (action.type) {
      case "checkAgent": {
        await refreshSettingsAgents();
        break;
      }
      case "installAgent": {
        setSettingsAgents((current) =>
          current.map((agent) =>
            agent.id === action.id ? { ...agent, state: "installing" } : agent
          )
        );
        try {
          await request("agentInstall", { agentId: action.id });
        } finally {
          await refreshSettingsAgents();
        }
        break;
      }
      case "setDefaultAgent": {
        await request("setAppSetting", {
          key: "defaultAgent",
          value: action.id === "" ? null : action.id,
        });
        break;
      }
      case "setTodoExtensionEnabled": {
        await request("setAppSetting", {
          key: "todoExtensionEnabled",
          value: action.value,
        });
        break;
      }
      case "setAssignWorkspaceColors": {
        await request("setAppSetting", {
          key: "projectColors",
          value: action.value,
        });
        break;
      }
      default: {
        break;
      }
    }
  };
  const [library, setLibrary] = useState<Library | null>(null);
  const [projectsSupported, setProjectsSupported] = useState(false);
  const [workspaceFacts, setWorkspaceFacts] = useState<WorkspaceFact[]>([]);
  const inventoryRequest = useRef(0);
  const [newThreadWorkspace, setNewThreadWorkspace] = useState<string | null>(
    null
  );
  const agentDialog = useRef<HTMLDialogElement>(null);
  const [installedAgents, setInstalledAgents] = useState<AgentId[] | null>(
    null
  );
  const [installAgentId, setInstallAgentId] = useState<AgentId | null>(null);
  const [installingAgent, setInstallingAgent] = useState(false);
  const [agentError, setAgentError] = useState("");
  const [projectAction, setProjectAction] = useState<ProjectAction | null>(
    null
  );
  const [pendingIssuePrompt, setPendingIssuePrompt] = useState<{
    workspace: string;
    prompt: string;
  } | null>(null);
  const [historyWorkspace, setHistoryWorkspace] = useState<string | null>(null);
  const [hostThreads, setHostThreads] = useState<Thread[]>([]);
  const [contextItems, setContextItems] = useState<string[]>([]);
  const [copyNotice, setCopyNotice] = useState(0);
  const [selected, setSelected] = useState<string | null>(() => {
    const { threadId } = clientView();
    return typeof threadId === "string" ? threadId : null;
  });
  const [initialNavigatorWidth] = useState(() => {
    const { navigatorWidth } = clientView();
    return typeof navigatorWidth === "number" && Number.isFinite(navigatorWidth)
      ? navigatorWidth
      : undefined;
  });
  useLayoutEffect(() => {
    rememberClientView({ threadId: selected });
  }, [selected]);
  const [transcript, setTranscript] = useState<RenderedTranscriptItem[]>([]);
  const [visibleCount, setVisibleCount] = useState(100);
  const scroll = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const prepend = useRef<{ height: number; top: number } | null>(null);
  const transcriptRestore = useRef<ThreadTranscript | null>(null);
  const loadedEvents = useRef<TranscriptEvent[]>([]);
  useLayoutEffect(() => {
    const container = scroll.current;
    if (!container) {
      return;
    }
    if (prepend.current) {
      container.scrollTop =
        prepend.current.top + container.scrollHeight - prepend.current.height;
      prepend.current = null;
    } else if (stickToBottom.current) {
      container.scrollTop = container.scrollHeight;
    }
  }, [transcript, visibleCount]);
  const [interactions] = useState(() => new ThreadInteractions());
  const threadSnapshot = useRef<Thread[]>([]);
  const [inbox] = useState(() => new ThreadInbox());
  const [, setInboxRevision] = useState(0);
  const [notice, setNotice] = useState("");
  const [diff, setDiff] = useState<DiffPreview | null>(null);
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selected;
  useEffect(() => {
    window.selectThread = (id) => {
      prepend.current = null;
      stickToBottom.current = true;
      const container = scroll.current;
      if (container) {
        container.scrollTop = container.scrollHeight;
      }
      setSelected(id);
    };
    if (window.pendingThreadId !== undefined) {
      window.selectThread(window.pendingThreadId);
      delete window.pendingThreadId;
    }
    // oxlint-disable-next-line complexity -- one protocol boundary narrows every Host event before updating UI state.
    window.receiveDiagnostic = (message: unknown) => {
      if (isRecord(message) && message.type === "appearance") {
        setAppearance(resolveAppearance(message.value));
      } else if (isRecord(message) && message.type === "hello") {
        setProjectsSupported(
          Array.isArray(message.features) &&
            message.features.includes("projects")
        );
      } else if (
        isRecord(message) &&
        message.type === "appSettings" &&
        isAppSettings(message.settings)
      ) {
        setAppSettings(message.settings);
      } else if (isLibrary(message)) {
        window.libraryReady = true;
        setLibrary(message);
      } else if (isState(message)) {
        setState(message);
        if (message.host === "stopped") {
          for (const waiting of pending.values()) {
            waiting.reject(new Error("Mischief Host disconnected"));
          }
          pending.clear();
        }
      } else if (isHostThreads(message)) {
        const previous = threadSnapshot.current;
        threadSnapshot.current = message.threads;
        setHostThreads(message.threads);
        setSelected(
          (current) =>
            reconcileSelection(
              current ?? undefined,
              previous.find((thread) => thread.id === current),
              message.threads
            ) ?? null
        );
      } else if (isRecord(message) && message.type === "result") {
        const requestId = message.requestId;
        if (typeof requestId === "string") {
          const waiting = pending.get(requestId);
          pending.delete(requestId);
          if (typeof message.error === "string") {
            waiting?.reject(new Error(message.error));
          } else {
            waiting?.resolve(message.value);
          }
        }
      } else if (
        isRecord(message) &&
        message.type === "acpUpdate" &&
        message.threadId === selectedRef.current
      ) {
        const event = transcriptRestore.current?.live(message);
        if (event) {
          loadedEvents.current.push(event);
          setTranscript((current) => appendTranscript(current, event));
        }
      } else if (isRecord(message)) {
        try {
          const refresh = (): void => {
            setInboxRevision((value) => value + 1);
          };
          const pendingThread = interactions.receive(
            message,
            threadSnapshot.current,
            refresh
          );
          if (inbox.receive(message, "macos") || pendingThread !== undefined) {
            refresh();
          } else if (
            message.type === "error" &&
            typeof message.message === "string"
          ) {
            setNotice(message.message);
          }
        } catch (error) {
          setNotice(error instanceof Error ? error.message : String(error));
        }
      }
    };
    if (window.pendingLibrary !== undefined) {
      window.receiveDiagnostic(window.pendingLibrary);
      delete window.pendingLibrary;
    }
    send("ready");
    return () => {
      for (const waiting of pending.values()) {
        waiting.reject(new Error("macOS app closed"));
      }
      pending.clear();
      delete (window as Partial<Window>).receiveDiagnostic;
      delete (window as Partial<Window>).selectThread;
    };
  }, []);

  const workspaces = useMemo(
    () =>
      workspaceFacts
        .filter((workspace) => workspace.active)
        .map((workspace) => ({
          ...workspace,
          projectRoot: workspace.projectRoot ?? null,
          threads: workspaceThreads(hostThreads, workspace.path).map(
            (thread) => ({ ...thread, owner: "host" as const })
          ),
        })),
    [hostThreads, workspaceFacts]
  );
  const refreshWorkspaceInventory = (): void => {
    if (!projectsSupported) {
      return;
    }
    inventoryRequest.current += 1;
    const revision = inventoryRequest.current;
    void request<unknown>("workspaceInventory", {})
      .then((value) => {
        if (!Array.isArray(value) || !value.every(isWorkspaceFact)) {
          throw new Error("Host returned an invalid Workspace inventory");
        }
        if (revision === inventoryRequest.current) {
          setWorkspaceFacts(value);
        }
      })
      .catch((error: unknown) => {
        if (revision === inventoryRequest.current) {
          setNotice(error instanceof Error ? error.message : String(error));
        }
      });
  };
  useEffect(() => {
    if (hostReady && library?.workspaces !== undefined && projectsSupported) {
      refreshWorkspaceInventory();
    }
    return () => {
      inventoryRequest.current += 1;
    };
  }, [hostReady, library?.workspaces, projectsSupported]);
  const selectedWorkspace = workspaces.find((workspace) =>
    workspace.threads.some((thread) => thread.id === selected)
  );
  const selectedThread = selectedWorkspace?.threads.find(
    (thread) => thread.id === selected
  );
  useEffect(() => {
    setContextItems([]);
  }, [selectedWorkspace?.path]);
  useLayoutEffect(() => {
    setTranscript([]);
    loadedEvents.current = [];
    setVisibleCount(100);
    stickToBottom.current = true;
    prepend.current = null;
    setNotice("");
    const threadId =
      hostReady && selectedThread?.owner === "host"
        ? selectedThread.id
        : undefined;
    if (threadId !== undefined) {
      const restore = new ThreadTranscript(threadId);
      transcriptRestore.current = restore;
      void restore
        .restore(
          async (signal) => {
            await request<Thread>("threadLoad", { threadId });
            signal.throwIfAborted();
            return await request<unknown>("threadTranscript", { threadId });
          },
          (events) => {
            loadedEvents.current = events;
            setTranscript(transcriptItems(events));
          }
        )
        .catch((error: unknown) => {
          if (transcriptRestore.current === restore) {
            setNotice(error instanceof Error ? error.message : String(error));
          }
        });
    }
    return () => {
      transcriptRestore.current?.dispose();
      transcriptRestore.current = null;
    };
  }, [hostReady, selectedThread?.id, selectedThread?.owner]);

  const loadOlder = async (): Promise<void> => {
    const threadId = selectedRef.current;
    const restore = transcriptRestore.current;
    if (threadId === null || !restore) {
      return;
    }
    try {
      await restore.older(
        async (_signal, cursor) =>
          await request<unknown>("threadTranscript", { cursor, threadId }),
        (events) => {
          loadedEvents.current = [...events, ...loadedEvents.current];
          setTranscript(transcriptItems(loadedEvents.current));
          setVisibleCount((count) => count + 100);
        }
      );
    } catch (error) {
      if (transcriptRestore.current === restore) {
        setNotice(error instanceof Error ? error.message : String(error));
      }
    }
  };

  const createThread = (workspace: string, agentId: AgentId): void => {
    setNotice("");
    void request<Thread>("threadCreate", {
      agentId,
      cwd: workspace,
      deferSession: true,
    })
      .then((thread) => {
        if (pendingIssuePrompt?.workspace === workspace) {
          inbox.stage(thread.id, pendingIssuePrompt.prompt);
          setPendingIssuePrompt(null);
        }
        setSelected(thread.id);
      })
      .catch((error: unknown) => {
        setPendingIssuePrompt(null);
        setNotice(error instanceof Error ? error.message : String(error));
      });
  };
  useEffect(() => {
    let cancelled = false;
    if (newThreadWorkspace !== null) {
      agentDialog.current?.showModal();
      setInstalledAgents(null);
      setInstallAgentId(null);
      setAgentError("");
      void request<unknown>("agentStatus", {})
        .then((value) => {
          if (!isAgentStatuses(value)) {
            throw new Error("Host returned invalid Agent status");
          }
          if (!cancelled) {
            const available = value
              .filter((entry) => typeof entry.version === "string")
              .map((entry) => entry.agentId);
            const preferred = appSettings.defaultAgent;
            if (preferred && available.includes(preferred)) {
              setNewThreadWorkspace(null);
              createThread(newThreadWorkspace, preferred);
            } else {
              setInstalledAgents(available);
            }
          }
        })
        .catch((error: unknown) => {
          if (!cancelled) {
            setAgentError(
              error instanceof Error ? error.message : String(error)
            );
          }
        });
    }
    return () => {
      cancelled = true;
    };
  }, [newThreadWorkspace]);
  const closeThread = (thread: Thread): void => {
    void request("threadRemove", { threadId: thread.id }).catch(
      (error: unknown) => {
        setNotice(error instanceof Error ? error.message : String(error));
      }
    );
  };
  const transcriptAction = (action: TranscriptAction): void => {
    if (!selectedWorkspace || !selectedThread) {
      return;
    }
    if (action.type === "openDiff") {
      const candidate = transcript
        .flatMap((item) => item.diffs ?? [])
        .find((item) => item.path === action.path);
      if (candidate) {
        setDiff(candidate);
      }
    } else if (action.type === "openLocation") {
      send("openFile", {
        line: action.line,
        path: action.path,
        workspace: selectedWorkspace.path,
      });
    } else if (action.type === "openTranscriptLink") {
      send("openTranscriptLink", {
        href: action.href,
        workspace: selectedWorkspace.path,
      });
    } else if (
      action.type === "forkThread" &&
      selectedThread.operations?.forkMessage === true &&
      action.threadId === selectedThread.id
    ) {
      void request<Thread>("threadFork", {
        forkId: crypto.randomUUID(),
        messageId: action.messageId,
        threadId: selectedThread.id,
      })
        .then((thread) => {
          setSelected(thread.id);
        })
        .catch((error: unknown) => {
          setNotice(error instanceof Error ? error.message : String(error));
        });
    }
  };

  const activePaths = new Set(workspaces.map(({ path }) => path));
  const gitPaths = new Set(
    workspaceFacts
      .filter(({ projectRoot }) => projectRoot !== undefined)
      .map(({ path }) => path)
  );
  const navigatorThreads: NavigatorThread[] = hostThreads.flatMap((thread) => {
    if (thread.workspace === undefined) {
      return [];
    }
    return [threadSummary(thread, thread.workspace)];
  });
  const openDiscovered = (path: string, threadId?: string): void => {
    void request("workspaceActivateDiscovered", { path })
      .then(() => {
        if (threadId === undefined) {
          send("openWorkspace", { path });
        } else {
          setSelected(threadId);
        }
      })
      .catch((error: unknown) => {
        setNotice(error instanceof Error ? error.message : String(error));
      });
  };
  const currentWorkspaceRecord = selectedWorkspace ?? workspaces[0];
  // oxlint-disable-next-line complexity -- one navigator intent dispatcher handles the shared controls.
  const navigatorAction = (action: NavigatorAction): void => {
    if (action.type === "selectThread") {
      const path = navigatorThreads.find(
        ({ id }) => id === action.id
      )?.workspace;
      if (path !== undefined && gitPaths.has(path) && !activePaths.has(path)) {
        openDiscovered(path, action.id);
      } else if (path !== undefined && activePaths.has(path)) {
        setSelected(action.id);
      }
    } else if (action.type === "removeThread") {
      const thread = workspaces
        .flatMap((workspace) => workspace.threads)
        .find((item) => item.id === action.id);
      if (thread) {
        closeThread(thread);
      }
    } else if (action.type === "closeWorkspace") {
      send("deactivateWorkspace", { path: action.path });
    } else if (action.type === "focusWorkspace") {
      setSelected(workspaceSelection(hostThreads, action.path)?.id ?? null);
    } else if (action.type === "openWorkspace") {
      const { path } = action;
      if (gitPaths.has(path) && !activePaths.has(path)) {
        openDiscovered(path);
      } else if (activePaths.has(path)) {
        send("openWorkspace", { path });
      }
    } else if (action.type === "addWorkspace" || action.type === "refresh") {
      send(action.type);
      if (action.type === "refresh") {
        refreshWorkspaceInventory();
      }
    } else if (action.type === "newThread" && action.path !== undefined) {
      setNewThreadWorkspace(action.path);
    } else if (action.type === "threadHistory") {
      setHistoryWorkspace(action.path ?? currentWorkspaceRecord?.path ?? null);
    } else if (
      (action.type === "openIssues" ||
        action.type === "newWorkspace" ||
        action.type === "projectSetup") &&
      action.path !== undefined
    ) {
      setProjectAction({ project: action.path, type: action.type });
    } else {
      setNotice("This action is available in VS Code.");
    }
  };

  const projectNavigation = workspaceNavigation(
    appSettings.projectColors === false
      ? workspaceFacts.map((workspace) => ({
          ...workspace,
          projectHue: undefined,
        }))
      : workspaceFacts,
    currentWorkspaceRecord?.path,
    true
  );
  const activePrompt =
    selected === null ? undefined : interactions.get(selected);
  const interaction = activePrompt?.interaction;
  const respond = async (
    id: string,
    answer: ThreadInteractionResponse
  ): Promise<void> => {
    if (
      !activePrompt ||
      activePrompt.interaction.id !== id ||
      selected === null ||
      interactions.get(selected) !== activePrompt ||
      !selectedThread
    ) {
      return;
    }
    const { action, response } = activePrompt.reply(answer);
    await request(action, {
      interactionId: id,
      response,
      threadId: selectedThread.id,
    });
  };
  const turnAction = async (action: TurnAction): Promise<void> => {
    if (!selectedThread) {
      return;
    }
    const threadId = selectedThread.id;
    if (action.type === "respond") {
      await respond(action.id, action.response);
    } else if (action.type === "cancel") {
      await request("threadCancel", { threadId });
    } else {
      await request("threadSteer", {
        operation:
          action.type === "clearSteering"
            ? "clear"
            : action.type === "removeSteering"
              ? "remove"
              : "send",
        promptId: "id" in action ? action.id : undefined,
        threadId,
      });
    }
  };
  const running =
    selectedThread?.status === "running" ||
    selectedThread?.status === "waiting";
  const workspaceActions = (
    <div className="workspace-actions">
      <button
        aria-label="Refresh"
        className="action"
        disabled={state?.host !== "running"}
        onClick={() => {
          send("refresh");
          refreshWorkspaceInventory();
        }}
        title="Refresh"
        type="button"
      >
        <SvgIcon kind="history" />
      </button>
      <button
        aria-label="Add Project"
        className="action primary"
        disabled={state?.host !== "running"}
        onClick={() => {
          send("addWorkspace");
        }}
        title="Add Project"
        type="button"
      >
        <SvgIcon kind="plus" />
      </button>
    </div>
  );
  return (
    <main>
      <SplitView
        initialWidth={initialNavigatorWidth}
        onResizeEnd={(navigatorWidth) => {
          rememberClientView({ navigatorWidth });
        }}
        navigator={
          <nav
            aria-label="Projects, Workspaces, and Threads"
            className="navigator"
          >
            <NavigatorPane
              collapseAll={false}
              expandAllRequest={0}
              headerActions={workspaceActions}
              onAction={navigatorAction}
              projects={projectNavigation}
              showAll
              showHistory
              threads={{
                selected: selectedThread
                  ? { id: selectedThread.id }
                  : undefined,
                threads: navigatorThreads,
              }}
            />
          </nav>
        }
        thread={
          <section aria-label="Selected Thread" className="detail">
            {selectedThread && selectedWorkspace ? (
              selectedThread.owner === "host" ? (
                <section className="mac-thread" id="thread">
                  <ThreadTurnControls
                    interaction={interaction}
                    steering={inbox.queued(selectedThread.id)}
                    onAction={(action) => {
                      void turnAction(action).catch((error: unknown) => {
                        setNotice(
                          error instanceof Error ? error.message : String(error)
                        );
                      });
                    }}
                    composer={
                      <Composer
                        agentId={selectedThread.agentId}
                        configOptions={selectedThread.configOptions ?? []}
                        commands={selectedThread.commands ?? []}
                        contextItems={contextItems}
                        copyNotice={copyNotice}
                        drafts={inbox.staged(selectedThread.id)}
                        forkSupported={
                          selectedThread.operations?.forkMessage === true
                        }
                        historyItems={transcript}
                        interaction={interaction}
                        key={selectedThread.id}
                        onDraftsConsumed={() => {
                          if (inbox.consume(selectedThread.id)) {
                            setInboxRevision((value) => value + 1);
                          }
                        }}
                        onRespond={respond}
                        onError={setNotice}
                        onJumpMessage={(id) => {
                          stickToBottom.current = false;
                          setVisibleCount(transcript.length);
                          requestAnimationFrame(() => {
                            const container = scroll.current;
                            const target = [
                              ...(container?.querySelectorAll<HTMLElement>(
                                "[data-message-id]"
                              ) ?? []),
                            ].find((entry) => entry.dataset.messageId === id);
                            if (container && target) {
                              container.scrollTop +=
                                target.getBoundingClientRect().top -
                                container.getBoundingClientRect().top;
                            }
                          });
                        }}
                        onTranscriptAction={transcriptAction}
                        onRequestContextItems={() => {
                          const workspace = selectedWorkspace.path;
                          void request<unknown>("workspaceContext", {
                            path: workspace,
                          })
                            .then((items) => {
                              if (
                                !Array.isArray(items) ||
                                !items.every((item) => typeof item === "string")
                              ) {
                                throw new Error(
                                  "Host returned invalid Workspace files"
                                );
                              }
                              if (selectedRef.current === selectedThread.id) {
                                setContextItems(items);
                              }
                            })
                            .catch((error: unknown) => {
                              setNotice(
                                error instanceof Error
                                  ? error.message
                                  : String(error)
                              );
                            });
                        }}
                        running={running}
                        threadId={selectedThread.id}
                        usage={selectedThread.usage}
                      />
                    }
                  >
                    <ThreadHeader
                      agent={
                        <span className="thread-agent">
                          {selectedThread.agentId !== undefined
                            ? agentConfig[selectedThread.agentId].name
                            : "Agent"}
                        </span>
                      }
                      status={selectedThread.status}
                      name={selectedThread.name}
                      onClose={() => {
                        closeThread(selectedThread);
                      }}
                      onRename={() => {
                        // oxlint-disable-next-line eslint/no-alert -- WebKit delegates prompt to a native Rename sheet, like VS Code's input box.
                        const name = window.prompt(
                          "Rename Thread",
                          selectedThread.name
                        );
                        if (name !== null) {
                          void request("threadRename", {
                            name,
                            threadId: selectedThread.id,
                          }).catch((error: unknown) => {
                            setNotice(
                              error instanceof Error
                                ? error.message
                                : String(error)
                            );
                          });
                        }
                      }}
                    />
                    <Conversation
                      className="mac-transcript"
                      hasOlder={transcriptRestore.current?.hasOlder === true}
                      onAction={transcriptAction}
                      onCopied={() => {
                        setCopyNotice((count) => count + 1);
                      }}
                      onJumpLatest={() => {
                        prepend.current = null;
                        stickToBottom.current = true;
                      }}
                      onLoadOlder={() => {
                        const container = scroll.current;
                        if (container) {
                          prepend.current = {
                            height: container.scrollHeight,
                            top: container.scrollTop,
                          };
                          stickToBottom.current = false;
                        }
                        void loadOlder();
                      }}
                      onScroll={(container, nearLatest) => {
                        stickToBottom.current = nearLatest;
                        if (
                          container.scrollTop < 100 &&
                          prepend.current === null &&
                          (transcriptRestore.current?.hasOlder === true ||
                            visibleCount < transcript.length)
                        ) {
                          prepend.current = {
                            height: container.scrollHeight,
                            top: container.scrollTop,
                          };
                          stickToBottom.current = false;
                          if (transcriptRestore.current?.hasOlder === true) {
                            void loadOlder();
                          } else {
                            setVisibleCount((count) => count + 100);
                          }
                        }
                      }}
                      onSetupOptionChange={() => {
                        setNotice("");
                      }}
                      processing={selectedThread.status === "running"}
                      scrollRef={scroll}
                      selected={{
                        forkSupported:
                          selectedThread.operations?.forkMessage === true,
                        id: selectedThread.id,
                        items: transcript,
                        status: selectedThread.status,
                      }}
                      selectedSetupOptions={[]}
                      visibleCount={visibleCount}
                      writeClipboard={async (text) => {
                        if (
                          (await request<unknown>("copyTranscriptText", {
                            text,
                          })) !== true
                        ) {
                          throw new Error("Clipboard write not confirmed");
                        }
                      }}
                    >
                      {notice !== "" || selectedThread.error !== undefined ? (
                        <div className="thread-notice" role="status">
                          {notice !== "" ? notice : selectedThread.error}
                        </div>
                      ) : null}
                      {selectedThread.status === "error" ? (
                        <button
                          className="action primary"
                          onClick={() => {
                            void request("threadRetry", {
                              threadId: selectedThread.id,
                            }).catch((error: unknown) => {
                              setNotice(
                                error instanceof Error
                                  ? error.message
                                  : String(error)
                              );
                            });
                          }}
                          type="button"
                        >
                          Retry
                        </button>
                      ) : null}
                    </Conversation>
                  </ThreadTurnControls>
                </section>
              ) : (
                <>
                  <h2>{selectedThread.name}</h2>
                  <p className="hint">
                    VS Code owns this legacy Thread. Open it there to read or
                    continue working.
                  </p>
                  <button
                    className="action primary"
                    onClick={() => {
                      send("openThread", {
                        path: selectedWorkspace.path,
                        threadId: selectedThread.id,
                      });
                    }}
                    type="button"
                  >
                    <SvgIcon kind="chat" /> Open in VS Code ↗
                  </button>
                </>
              )
            ) : (
              <p className="hint">
                Select a Thread or create one from a Workspace.
              </p>
            )}
          </section>
        }
      />
      {projectAction !== null ? (
        <ProjectWorkflows
          action={projectAction}
          key={`${projectAction.type}:${projectAction.project}`}
          request={request}
          onClose={() => {
            setProjectAction(null);
          }}
          onCreated={(workspace, prompt) => {
            if (prompt !== undefined) {
              setPendingIssuePrompt({ prompt, workspace });
            }
            setNewThreadWorkspace(workspace);
          }}
        />
      ) : null}
      {newThreadWorkspace !== null ? (
        <dialog
          aria-labelledby="agent-dialog-title"
          className="agent-dialog"
          onClose={() => {
            setNewThreadWorkspace(null);
            setPendingIssuePrompt(null);
          }}
          ref={agentDialog}
        >
          <h2 id="agent-dialog-title">Choose Agent</h2>
          <p>This Agent is fixed for the Thread.</p>
          {agentError.length > 0 ? <p role="alert">{agentError}</p> : null}
          {installAgentId === null ? (
            <div className="agent-options">
              {Object.entries(agentConfig).map(([id, agent]) => (
                <button
                  autoFocus={id === "magpi-acp"}
                  disabled={installedAgents === null}
                  key={id}
                  onClick={() => {
                    if (isAgentId(id)) {
                      if (installedAgents?.includes(id) === true) {
                        createThread(newThreadWorkspace, id);
                        setNewThreadWorkspace(null);
                      } else {
                        setInstallAgentId(id);
                      }
                    }
                  }}
                  type="button"
                >
                  {agent.name}
                  {isAgentId(id) && installedAgents?.includes(id) === true
                    ? ""
                    : " · Install required"}
                </button>
              ))}
            </div>
          ) : (
            <div>
              <p>
                Install {agentConfig[installAgentId].name} managed in Mischief
                storage? This downloads its npm package.
              </p>
              <button
                className="action primary"
                disabled={installingAgent}
                onClick={() => {
                  setInstallingAgent(true);
                  setAgentError("");
                  void request("agentInstall", { agentId: installAgentId })
                    .then(() => {
                      createThread(newThreadWorkspace, installAgentId);
                      setNewThreadWorkspace(null);
                    })
                    .catch((error: unknown) => {
                      setAgentError(
                        error instanceof Error ? error.message : String(error)
                      );
                    })
                    .finally(() => {
                      setInstallingAgent(false);
                    });
                }}
                type="button"
              >
                {installingAgent ? "Installing…" : "Install Agent"}
              </button>
              <button
                className="action"
                disabled={installingAgent}
                onClick={() => {
                  setInstallAgentId(null);
                }}
                type="button"
              >
                Back
              </button>
            </div>
          )}
          <button
            className="action"
            onClick={() => {
              setNewThreadWorkspace(null);
              setPendingIssuePrompt(null);
            }}
            type="button"
          >
            Cancel
          </button>
        </dialog>
      ) : null}
      <ThreadHistoryDialog
        workspace={historyWorkspace}
        threads={hostThreads}
        request={request}
        onClose={() => {
          setHistoryWorkspace(null);
        }}
        onReopen={async (entry) => {
          if (!workspaces.some((workspace) => workspace.path === entry.cwd)) {
            throw new Error("Workspace is no longer active");
          }
          const { id, warning } = await reopenThread(
            entry,
            hostThreads,
            request
          );
          setSelected(id);
          if (warning !== undefined) {
            setNotice(warning);
          }
        }}
      />
      <SettingsPanel
        agents={settingsAgents}
        appearance={{
          contrast,
          onChange: (value) => {
            setAppearance(value);
            send("setAppearance", { value });
          },
          scheme,
          value: appearance,
        }}
        assignWorkspaceColors={appSettings.projectColors ?? true}
        defaultAgent={appSettings.defaultAgent ?? ""}
        dialogRef={settings}
        disabled={!hostReady}
        onAction={(action) => {
          void changeSettings(action).catch(handleSettingsError);
        }}
        todoEnabled={appSettings.todoExtensionEnabled}
      >
        {settingsError.length > 0 ? (
          <p className="settings-error" role="alert">
            {settingsError}
          </p>
        ) : null}
        <details className="settings-diagnostics" ref={diagnostics}>
          <summary>Diagnostics</summary>
          <dl>
            <dt>Host</dt>
            <dd>{state?.host ?? "connecting"}</dd>
            <dt>PID</dt>
            <dd>{state?.pid ?? "—"}</dd>
            <dt>View</dt>
            <dd>{state?.view ?? "—"}</dd>
            <dt>Badge</dt>
            <dd>{state?.badge ?? "—"}</dd>
            <dt>Notification permission</dt>
            <dd>{state?.permission ?? "checking"}</dd>
          </dl>
        </details>
      </SettingsPanel>
      <div className="mac-status-bar">
        <button
          aria-label="Open App Settings"
          className="icon app-settings-toggle"
          onClick={openSettings}
          title="App Settings"
          type="button"
        >
          <SvgIcon kind="gear" />
        </button>
        <span className="status-attention" role="status">
          {state?.badge ?? library?.attention ?? 0} need attention
        </span>
      </div>
      {diff ? (
        <div className="diff-overlay" role="presentation">
          <section
            aria-labelledby="diff-title"
            className="diff-dialog"
            role="dialog"
          >
            <header>
              <h2 id="diff-title">{diff.path}</h2>
              <button
                aria-label="Close diff"
                className="action"
                onClick={() => {
                  setDiff(null);
                }}
                type="button"
              >
                <SvgIcon kind="x" /> Close
              </button>
            </header>
            <div className="diff-columns">
              <div>
                <h3>Before</h3>
                <pre>{diff.oldText ?? ""}</pre>
              </div>
              <div>
                <h3>After</h3>
                <pre>{diff.newText}</pre>
              </div>
            </div>
          </section>
        </div>
      ) : null}
      {hostReady ? null : (
        <HostRecovery
          connecting={state?.host !== "stopped"}
          error={state?.hostError}
          onSettings={openSettings}
        />
      )}
    </main>
  );
};

const root = document.querySelector("#root");
if (root === null) {
  throw new Error("Mischief page is missing its root element");
}
const mount = (): void => {
  createRoot(root).render(<App />);
};
void installTranscriptHighlighting(markdown).then(mount, mount);
