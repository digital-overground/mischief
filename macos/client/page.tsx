/* oxlint-disable unicorn/require-post-message-target-origin, promise/prefer-await-to-callbacks, promise/prefer-await-to-then, eslint/no-nested-ternary, eslint/no-negated-condition, unicorn/no-negated-condition, eslint/prefer-destructuring -- WebKit uses a one-argument bridge; React event handlers deliberately start correlated Host requests. */
import type {
  CreateElicitationRequest,
  RequestPermissionRequest,
  SessionConfigOption,
  SessionUpdate,
} from "@agentclientprotocol/sdk";
import MarkdownIt from "markdown-it";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import {
  elicitationInteraction,
  permissionInteraction,
} from "../../shared/acp/interactions";
import { magpiSessionPreview } from "../../shared/acp/magpi-session-preview";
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
  defaultAppearance,
  resolveAppearance,
} from "../../shared/theme/appearance";
import { useAppearance } from "../../shared/webview/appearance";
import { ConfigControl } from "../../shared/webview/config-control";
import { SettingsPanel } from "../../shared/webview/settings";
import type { SettingsAction } from "../../shared/webview/settings";
import { Composer as SharedComposer } from "../../shared/webview/thread/composer";
import type { ComposerCommand } from "../../shared/webview/thread/composer";
import { Conversation } from "../../shared/webview/thread/conversation";
import { ComposerFooterRow } from "../../shared/webview/thread/footer-row";
import { ThreadHeader } from "../../shared/webview/thread/header";
import { HistoryControl } from "../../shared/webview/thread/history-control";
import { historyTime } from "../../shared/webview/thread/history-time";
import {
  Interaction,
  InteractionQuestion,
} from "../../shared/webview/thread/interaction";
import { NavigatorPane } from "../../shared/webview/thread/navigator-pane";
import type {
  NavigatorAction,
  NavigatorThread,
  NavigatorWorkspace,
} from "../../shared/webview/thread/navigator-pane";
import { SkillPickerControl } from "../../shared/webview/thread/skill-picker-control";
import { SplitView } from "../../shared/webview/thread/split-view";
import type {
  ThreadInteraction,
  ThreadInteractionResponse,
} from "../../shared/webview/thread/types";
import { UsageControl } from "../../shared/webview/thread/usage-control";
import type { TranscriptAction } from "../../shared/webview/transcript/actions";
import { installTranscriptHighlighting } from "../../shared/webview/transcript/highlight";
import type { RenderedTranscriptItem } from "../../shared/webview/transcript/types";
import { ProjectWorkflows } from "./projects";
import type { ProjectAction } from "./projects";

type AgentId = keyof typeof agentConfig;
const isAgentId = (value: string): value is AgentId =>
  Object.hasOwn(agentConfig, value);
interface Thread {
  agentId?: AgentId;
  configOptions?: SessionConfigOption[] | null;
  commands?: ComposerCommand[];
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
interface HistoryEntry {
  cwd: string;
  meta?: unknown;
  sessionId: string;
  title?: string;
  updatedAt?: string;
}
interface Workspace {
  name: string;
  path: string;
  projectRoot: string | null;
  threads: Thread[];
}
interface GitStatus {
  path: string;
  projectHue?: number;
  projectRoot?: string;
  branch?: string;
  linked: boolean;
  changes: number;
  ahead: number;
  behind: number;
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
  typeof value.updatedAt === "string" &&
  (value.sessionId === undefined || typeof value.sessionId === "string");
interface AgentStatus {
  agentId: AgentId;
  version?: string;
}
const isProjectHue = (value: unknown): boolean =>
  value === undefined ||
  (typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value < 360);
const isGitStatus = (value: unknown): value is GitStatus =>
  isRecord(value) &&
  typeof value.path === "string" &&
  (value.projectRoot === undefined || typeof value.projectRoot === "string") &&
  isProjectHue(value.projectHue) &&
  (value.branch === undefined || typeof value.branch === "string") &&
  typeof value.linked === "boolean" &&
  typeof value.changes === "number" &&
  Number.isSafeInteger(value.changes) &&
  value.changes >= 0 &&
  typeof value.ahead === "number" &&
  Number.isSafeInteger(value.ahead) &&
  value.ahead >= 0 &&
  typeof value.behind === "number" &&
  Number.isSafeInteger(value.behind) &&
  value.behind >= 0;
const isAgentStatuses = (value: unknown): value is AgentStatus[] =>
  Array.isArray(value) &&
  value.every(
    (entry: unknown) =>
      isRecord(entry) &&
      typeof entry.agentId === "string" &&
      isAgentId(entry.agentId) &&
      (entry.version === undefined || typeof entry.version === "string")
  );
const isHistoryEntry = (value: unknown): value is HistoryEntry =>
  isRecord(value) &&
  typeof value.cwd === "string" &&
  typeof value.sessionId === "string" &&
  (value.title === undefined || typeof value.title === "string") &&
  (value.updatedAt === undefined || typeof value.updatedAt === "string");
const historyBatchSize = 10;
const historyPage = (
  value: unknown
): {
  entries: HistoryEntry[];
  nextCursor: string | null;
} => {
  // Older Hosts return the full array and ignore the pagination flag.
  const page = Array.isArray(value)
    ? { entries: value, nextCursor: null }
    : value;
  if (
    !isRecord(page) ||
    !Array.isArray(page.entries) ||
    !page.entries.every(isHistoryEntry) ||
    (page.nextCursor !== null &&
      (typeof page.nextCursor !== "string" || page.nextCursor.length === 0))
  ) {
    throw new Error("Mischief Host returned invalid Thread History");
  }
  return { entries: page.entries, nextCursor: page.nextCursor };
};
const historyTitle = (entry: HistoryEntry): string => {
  const title = entry.title?.trim() ?? "";
  return title.length > 0 ? title : "Untitled Thread";
};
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

const respondToInteraction = async (
  threadId: string,
  interactionId: string,
  kind: ThreadInteraction["kind"],
  response: ThreadInteractionResponse
): Promise<void> => {
  // oxlint-disable-next-line unicorn/prefer-ternary -- each ACP interaction uses a different Host command and response envelope.
  if (kind === "permission") {
    await request("acpRespondPermission", {
      interactionId,
      response:
        response.action === "select"
          ? {
              outcome: {
                optionId: response.optionId,
                outcome: "selected",
              },
            }
          : { outcome: { outcome: "cancelled" } },
      threadId,
    });
  } else {
    await request("acpRespondElicitation", {
      interactionId,
      response:
        response.action === "accept"
          ? { action: "accept", content: response.values }
          : { action: "cancel" },
      threadId,
    });
  }
};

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
    onRespond={async (id, response) => {
      await respondToInteraction(threadId, id, "elicitation", response);
    }}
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
  const [workspaceStatus, setWorkspaceStatus] = useState<
    Record<string, GitStatus>
  >({});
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
  const [historyAgent, setHistoryAgent] = useState<AgentId>("magpi-acp");
  const [historyEntries, setHistoryEntries] = useState<HistoryEntry[]>([]);
  const [historyLimit, setHistoryLimit] = useState(historyBatchSize);
  const cachedHistory = useRef<{
    agent: AgentId;
    workspace: string;
    entries: HistoryEntry[];
  } | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyHasMore, setHistoryHasMore] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const nextHistoryPage = useRef<(() => void) | null>(null);
  const historyDialog = useRef<HTMLDialogElement>(null);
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
  const [interactions, setInteractions] = useState<
    Record<string, ThreadInteraction>
  >({});
  const [drafts, setDrafts] = useState<Record<string, string[]>>({});
  const [queues, setQueues] = useState<
    Record<string, { id: string; text: string }[]>
  >({});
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
        setHostThreads(message.threads);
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
      } else if (
        isRecord(message) &&
        (message.type === "acpPermission" ||
          message.type === "acpElicitation") &&
        typeof message.threadId === "string" &&
        typeof message.interactionId === "string" &&
        isRecord(message.request)
      ) {
        const threadId = message.threadId;
        try {
          const interaction =
            message.type === "acpPermission"
              ? permissionInteraction(
                  message.interactionId,
                  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Host forwards the validated ACP SDK request.
                  message.request as RequestPermissionRequest
                )
              : elicitationInteraction(
                  message.interactionId,
                  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Host forwards the validated ACP SDK request.
                  message.request as Extract<
                    CreateElicitationRequest,
                    { mode: "form" }
                  >
                );
          setInteractions((current) => ({
            ...current,
            [threadId]: interaction,
          }));
        } catch (error) {
          setNotice(error instanceof Error ? error.message : String(error));
        }
      } else if (
        isRecord(message) &&
        message.type === "acpInteractionResolved" &&
        typeof message.interactionId === "string"
      ) {
        setInteractions((current) =>
          Object.fromEntries(
            Object.entries(current).filter(
              ([, interaction]) => interaction.id !== message.interactionId
            )
          )
        );
      } else if (
        isRecord(message) &&
        (message.type === "threadPromptComplete" ||
          message.type === "threadPromptError") &&
        typeof message.threadId === "string"
      ) {
        const threadId = message.threadId;
        setInteractions((current) => {
          const { [threadId]: _removed, ...next } = current;
          return next;
        });
      } else if (isRecord(message) && message.type === "threadQueuesReset") {
        setQueues({});
      } else if (
        isRecord(message) &&
        message.type === "threadQueue" &&
        typeof message.threadId === "string" &&
        Array.isArray(message.prompts)
      ) {
        const { threadId } = message;
        const prompts: unknown[] = message.prompts;
        const queued = prompts.flatMap((prompt) =>
          isRecord(prompt) &&
          typeof prompt.id === "string" &&
          typeof prompt.text === "string" &&
          typeof prompt.position === "number" &&
          prompt.position > 1
            ? [{ id: prompt.id, text: prompt.text }]
            : []
        );
        setQueues((current) => ({ ...current, [threadId]: queued }));
      } else if (
        isRecord(message) &&
        message.type === "threadQueueCleared" &&
        typeof message.threadId === "string" &&
        (message.client === undefined || message.client === "macos") &&
        Array.isArray(message.drafts) &&
        message.drafts.every((draft) => typeof draft === "string")
      ) {
        const threadId = message.threadId;
        const returned = message.drafts.filter(
          (draft): draft is string => typeof draft === "string"
        );
        setDrafts((current) => ({
          ...current,
          [threadId]: [...(current[threadId] ?? []), ...returned],
        }));
        setNotice(
          `Stopped. ${returned.length} queued prompt(s) were returned.`
        );
      } else if (
        isRecord(message) &&
        message.type === "error" &&
        typeof message.message === "string"
      ) {
        setNotice(message.message);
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
      (library?.workspaces ?? []).map((workspace) => ({
        ...workspace,
        threads: hostThreads
          .filter((thread) => thread.workspace === workspace.path)
          .map((thread) => ({ ...thread, owner: "host" as const }))
          .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
      })),
    [hostThreads, library]
  );
  const refreshWorkspaceStatus = (): void => {
    if (!projectsSupported) {
      return;
    }
    void request<unknown>("workspaceStatus", {})
      .then((value) => {
        if (!Array.isArray(value) || !value.every(isGitStatus)) {
          throw new Error("Host returned invalid Workspace status");
        }
        setWorkspaceStatus(
          Object.fromEntries(value.map((item: GitStatus) => [item.path, item]))
        );
      })
      .catch((error: unknown) => {
        setNotice(error instanceof Error ? error.message : String(error));
      });
  };
  useEffect(() => {
    if (hostReady && library?.workspaces !== undefined && projectsSupported) {
      refreshWorkspaceStatus();
    }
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
          setDrafts((current) => ({
            ...current,
            [thread.id]: [pendingIssuePrompt.prompt],
          }));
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
  useEffect(() => {
    const dialog = historyDialog.current;
    if (historyWorkspace === null || dialog === null) {
      return;
    }
    dialog.showModal();
    dialog.querySelector("h2")?.focus();
  }, [historyWorkspace]);
  useEffect(() => {
    const cached = cachedHistory.current;
    setHistoryEntries(
      cached?.workspace === historyWorkspace && cached.agent === historyAgent
        ? cached.entries
        : []
    );
    setHistoryLimit(historyBatchSize);
    setHistoryError("");
    setHistoryHasMore(false);
    setHistoryLoading(false);
    let cancelled = false;
    let loading = false;
    const load = async (cursor?: string): Promise<void> => {
      if (loading || cancelled || historyWorkspace === null) {
        return;
      }
      loading = true;
      setHistoryLoading(true);
      setHistoryError("");
      try {
        const page = historyPage(
          await request<unknown>("agentHistory", {
            agentId: historyAgent,
            cwd: historyWorkspace,
            pageSize: historyBatchSize,
            paged: true,
            ...(cursor === undefined ? {} : { cursor }),
          })
        );
        if (cancelled) {
          return;
        }
        const entries = page.entries
          .filter((entry) => entry.cwd === historyWorkspace)
          .toSorted((a, b) =>
            (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "")
          );
        if (cursor === undefined) {
          cachedHistory.current = {
            agent: historyAgent,
            entries,
            workspace: historyWorkspace,
          };
          setHistoryEntries(entries);
        } else {
          setHistoryEntries((current) => [
            ...new Map(
              [...current, ...entries].map((entry) => [entry.sessionId, entry])
            ).values(),
          ]);
        }
        const next = page.nextCursor;
        nextHistoryPage.current =
          next === null
            ? null
            : () => {
                void load(next);
              };
        setHistoryHasMore(next !== null);
      } catch (error) {
        if (!cancelled) {
          nextHistoryPage.current = () => {
            void load(cursor);
          };
          setHistoryHasMore(true);
          setHistoryError(
            error instanceof Error ? error.message : String(error)
          );
        }
      } finally {
        loading = false;
        if (!cancelled) {
          setHistoryLoading(false);
        }
      }
    };
    void load();
    return () => {
      cancelled = true;
      nextHistoryPage.current = null;
    };
  }, [historyWorkspace, historyAgent]);
  const closeThread = (thread: Thread): void => {
    void request("threadRemove", { threadId: thread.id })
      .then(() => {
        if (selectedRef.current === thread.id) {
          setSelected(null);
        }
      })
      .catch((error: unknown) => {
        setNotice(error instanceof Error ? error.message : String(error));
      });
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

  const navigationWorkspaces: NavigatorWorkspace[] = workspaces.map(
    (workspace) => ({
      ahead: workspaceStatus[workspace.path]?.ahead ?? 0,
      behind: workspaceStatus[workspace.path]?.behind ?? 0,
      branch: workspaceStatus[workspace.path]?.branch,
      changes: workspaceStatus[workspace.path]?.changes ?? 0,
      current: true,
      linked: workspaceStatus[workspace.path]?.linked ?? false,
      name: workspace.name,
      path: workspace.path,
    })
  );
  const activePaths = new Set(navigationWorkspaces.map(({ path }) => path));
  const activeRoots = new Set(workspaces.map(({ projectRoot }) => projectRoot));
  const gitInventory: NavigatorWorkspace[] = Object.values(
    workspaceStatus
  ).flatMap((item) =>
    item.projectRoot === undefined || !activeRoots.has(item.projectRoot)
      ? []
      : [
          {
            ...item,
            current: activePaths.has(item.path),
            name: item.path.split("/").at(-1) ?? item.path,
            projectHue:
              appSettings.projectColors === false ? undefined : item.projectHue,
          },
        ]
  );
  const gitPaths = new Set(gitInventory.map(({ path }) => path));
  const inventory = [
    ...gitInventory,
    ...navigationWorkspaces.filter(({ path }) => !gitPaths.has(path)),
  ];
  const navigatorThreads: NavigatorThread[] = hostThreads.flatMap((thread) =>
    thread.workspace !== undefined
      ? [
          {
            agentId: thread.agentId,
            closeDisabled:
              thread.status === "running" || thread.status === "waiting",
            id: thread.id,
            indicator:
              thread.status === "running"
                ? ("active" as const)
                : thread.status === "waiting" || thread.status === "error"
                  ? thread.status
                  : thread.unread
                    ? ("completed" as const)
                    : ("idle" as const),
            name: thread.name,
            needsAttention:
              thread.unread ||
              thread.status === "waiting" ||
              thread.status === "error",
            updatedAt: thread.updatedAt,
            workspace: thread.workspace,
          },
        ]
      : []
  );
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
      setSelected(
        workspaces.find((workspace) => workspace.path === action.path)
          ?.threads[0]?.id ?? null
      );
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
        refreshWorkspaceStatus();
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

  const currentWorkspace =
    navigationWorkspaces.find(
      (workspace) => workspace.path === currentWorkspaceRecord?.path
    ) ?? navigationWorkspaces[0];
  const interaction = selected === null ? undefined : interactions[selected];
  const running =
    selectedThread?.status === "running" ||
    selectedThread?.status === "waiting";
  const availableHistory = historyEntries.filter(
    (entry) =>
      !hostThreads.some(
        (thread) =>
          thread.workspace === historyWorkspace &&
          thread.agentId === historyAgent &&
          thread.sessionId === entry.sessionId
      )
  );
  const visibleHistory = availableHistory.slice(0, historyLimit);
  const hasBufferedHistory = visibleHistory.length < availableHistory.length;
  const showMoreHistory = (): void => {
    if (hasBufferedHistory) {
      setHistoryLimit(visibleHistory.length + historyBatchSize);
    } else if (!historyLoading && nextHistoryPage.current !== null) {
      setHistoryLimit(visibleHistory.length + historyBatchSize);
      nextHistoryPage.current();
    }
  };
  const workspaceActions = (
    <div className="workspace-actions">
      <button
        aria-label="Refresh"
        className="action"
        disabled={state?.host !== "running"}
        onClick={() => {
          send("refresh");
          refreshWorkspaceStatus();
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
              projects={{
                navigation: {
                  current:
                    currentWorkspace !== undefined
                      ? {
                          workspace: currentWorkspace,
                          ...(typeof currentWorkspaceRecord?.projectRoot ===
                          "string"
                            ? {
                                projectRoot: currentWorkspaceRecord.projectRoot,
                              }
                            : {}),
                        }
                      : undefined,
                  inventory,
                  workspaces: navigationWorkspaces,
                },
              }}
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
                  <ThreadHeader
                    agent={
                      <span className="thread-agent">
                        {selectedThread.agentId !== undefined
                          ? agentConfig[selectedThread.agentId].name
                          : "Agent"}
                      </span>
                    }
                    closeDisabled={running}
                    closeDisabledReason={
                      running ? "Stop the Thread before closing it" : undefined
                    }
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
                  {interaction?.kind === "elicitation" ? (
                    <div className="mac-elicitation">
                      <InteractionQuestion interaction={interaction} />
                      <Interaction
                        interaction={interaction}
                        onCancel={() => {
                          void request("threadCancel", {
                            threadId: selectedThread.id,
                          });
                        }}
                        onRespond={(id, response) => {
                          void respondToInteraction(
                            selectedThread.id,
                            id,
                            interaction.kind,
                            response
                          ).catch((error: unknown) => {
                            setNotice(
                              error instanceof Error
                                ? error.message
                                : String(error)
                            );
                          });
                        }}
                      />
                    </div>
                  ) : null}
                  {(queues[selectedThread.id]?.length ?? 0) > 0 ? (
                    <ol aria-label="Queued prompts">
                      {queues[selectedThread.id].map(({ id, text }) => (
                        <li key={id}>{text}</li>
                      ))}
                    </ol>
                  ) : null}
                  <Composer
                    agentId={selectedThread.agentId}
                    configOptions={selectedThread.configOptions ?? []}
                    commands={selectedThread.commands ?? []}
                    contextItems={contextItems}
                    copyNotice={copyNotice}
                    drafts={drafts[selectedThread.id] ?? []}
                    forkSupported={
                      selectedThread.operations?.forkMessage === true
                    }
                    historyItems={transcript}
                    interaction={interaction}
                    key={selectedThread.id}
                    onDraftsConsumed={() => {
                      setDrafts((current) => ({
                        ...current,
                        [selectedThread.id]: [],
                      }));
                    }}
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
                  {interaction?.kind === "permission" ? (
                    <Interaction
                      interaction={interaction}
                      onCancel={() => {
                        void respondToInteraction(
                          selectedThread.id,
                          interaction.id,
                          interaction.kind,
                          { action: "cancel" }
                        ).catch((error: unknown) => {
                          setNotice(
                            error instanceof Error
                              ? error.message
                              : String(error)
                          );
                        });
                      }}
                      onRespond={(id, response) => {
                        void respondToInteraction(
                          selectedThread.id,
                          id,
                          interaction.kind,
                          response
                        ).catch((error: unknown) => {
                          setNotice(
                            error instanceof Error
                              ? error.message
                              : String(error)
                          );
                        });
                      }}
                    />
                  ) : null}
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
      {historyWorkspace !== null ? (
        <dialog
          aria-labelledby="history-dialog-title"
          className="agent-dialog"
          id="history-dialog"
          onClose={() => {
            setHistoryWorkspace(null);
          }}
          ref={historyDialog}
        >
          <h2 id="history-dialog-title" tabIndex={-1}>
            Thread History
          </h2>
          <div className="history-agent-row">
            <label>
              Agent
              <select
                aria-label="History Agent"
                onChange={(event) => {
                  if (isAgentId(event.currentTarget.value)) {
                    setHistoryAgent(event.currentTarget.value);
                  }
                }}
                value={historyAgent}
              >
                {Object.entries(agentConfig).map(([id, agent]) => (
                  <option key={id} value={id}>
                    {agent.name}
                  </option>
                ))}
              </select>
            </label>
            {availableHistory.length > 0 ? (
              <span className="history-count" role="status">
                {hasBufferedHistory ? `${visibleHistory.length} shown · ` : ""}
                {availableHistory.length} loaded
              </span>
            ) : null}
          </div>
          <div
            className="agent-options history-results"
            onScroll={(event) => {
              const list = event.currentTarget;
              if (
                historyError === "" &&
                list.scrollHeight - list.scrollTop - list.clientHeight < 80
              ) {
                showMoreHistory();
              }
            }}
          >
            {availableHistory.length === 0 &&
            !historyLoading &&
            !historyHasMore &&
            historyError === "" ? (
              <p>No previous Threads in this Workspace.</p>
            ) : null}
            {visibleHistory.map((entry) => {
              const { preview, previewRole } = magpiSessionPreview(
                historyAgent === "magpi-acp" ? entry.meta : undefined
              );
              return (
                <button
                  key={entry.sessionId}
                  onClick={() => {
                    if (
                      !workspaces.some(
                        (workspace) => workspace.path === historyWorkspace
                      )
                    ) {
                      setHistoryError("Workspace is no longer active");
                      return;
                    }
                    let adopted = false;
                    void request<Thread>("threadAdopt", {
                      agentId: historyAgent,
                      cwd: historyWorkspace,
                      sessionId: entry.sessionId,
                      threadId: crypto.randomUUID(),
                    })
                      .then(async (thread) => {
                        adopted = true;
                        setSelected(thread.id);
                        setHistoryWorkspace(null);
                        return await request("threadRename", {
                          name: historyTitle(entry)
                            .replaceAll(/\s+/gu, " ")
                            .slice(0, 200)
                            .replace(/[\uD800-\uDBFF]$/u, "")
                            .trimEnd(),
                          threadId: thread.id,
                        });
                      })
                      .catch((error: unknown) => {
                        const message =
                          error instanceof Error
                            ? error.message
                            : String(error);
                        if (adopted) {
                          setNotice(message);
                        } else {
                          setHistoryError(message);
                        }
                      });
                  }}
                  type="button"
                >
                  <span className="history-heading">
                    <span className="history-title">{historyTitle(entry)}</span>
                    {entry.updatedAt !== undefined &&
                    Number.isFinite(Date.parse(entry.updatedAt)) ? (
                      <time className="history-time" dateTime={entry.updatedAt}>
                        {historyTime(entry.updatedAt)}
                      </time>
                    ) : null}
                  </span>
                  {preview !== undefined &&
                  preview.length > 0 &&
                  previewRole !== undefined ? (
                    <span className="history-preview">
                      {previewRole === "user" ? "You" : "Agent"}: {preview}
                    </span>
                  ) : null}
                </button>
              );
            })}
            {historyLoading ? (
              <p className="history-loading" role="status">
                <span aria-hidden="true" className="thread-operation-spinner" />
                {historyEntries.length === 0
                  ? "Loading previous Threads…"
                  : historyHasMore
                    ? "Loading more Threads…"
                    : "Refreshing Thread History…"}
              </p>
            ) : null}
            {historyError !== "" ? <p role="alert">{historyError}</p> : null}
            {hasBufferedHistory || historyHasMore ? (
              <button
                className="history-load-more"
                disabled={!hasBufferedHistory && historyLoading}
                onClick={showMoreHistory}
                type="button"
              >
                {hasBufferedHistory || historyError === ""
                  ? "Load more"
                  : "Retry loading"}
              </button>
            ) : null}
          </div>
          <button
            className="action"
            onClick={() => {
              setHistoryWorkspace(null);
            }}
            type="button"
          >
            Close
          </button>
        </dialog>
      ) : null}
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
