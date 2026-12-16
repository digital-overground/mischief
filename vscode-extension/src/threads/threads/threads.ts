import { randomUUID } from "node:crypto";

import type { ProfileDatabase } from "../../../../shared/profile/profile-database";
import { isThreadData } from "../../../../shared/threads/record";
import type { ThreadData } from "../../../../shared/threads/record";
import type { AgentId } from "../../agents/update";
import type { HostEvent } from "../../host/host-client";
import { isDefined, isNonEmpty, isNonZero } from "../../present";
import type {
  AgentSessionOperations,
  AgentTreeNavigationOptions,
} from "../acp/models";
import type {
  AgentAuthentication,
  AgentConnection,
  AgentConnectionFactory,
  AgentError,
  AgentElicitationRequest,
  AgentElicitationResponse,
  AgentPermissionRequest,
  AgentPermissionResponse,
  AgentUpdate,
  PromptImage,
  ThreadCommand,
  ThreadConfigOption,
  ThreadUsage,
} from "../model";
import type {
  ThreadDetail,
  ThreadHistoryEntry,
  ThreadIndicator,
  ThreadInteraction,
  ThreadInteractionResponse,
  ThreadSessionOperation,
  ThreadStatus,
  ThreadsChange,
  ThreadsSnapshot,
  TranscriptItem,
} from "./models";
import { archiveCompletedPlan, reduceTranscript } from "./transcript";

const STREAMING_IDLE_MS = 300;

const indicatorFor = (
  status: ThreadStatus,
  unread: boolean
): ThreadIndicator => {
  if (status === "running") {
    return "active";
  }
  if (status === "waiting") {
    return "waiting";
  }
  if (status === "error") {
    return "error";
  }
  return unread ? "completed" : "idle";
};

const indicatorNeedsAttention = (indicator: ThreadIndicator): boolean =>
  indicator === "waiting" || indicator === "completed" || indicator === "error";

const agentAuthentication = (
  error: unknown
): AgentAuthentication | undefined =>
  error instanceof Error ? (error as AgentError).authentication : undefined;

interface StoredThread {
  agentId: AgentId;
  id: string;
  workspace: string;
  sessionId?: string;
  name: string;
  owner: "host";
  createdAt: string;
  updatedAt: string;
  status: ThreadStatus;
  error?: string;
  retryText?: string;
  retryHasImages?: boolean;
  authentication?: AgentAuthentication;
  manualName?: boolean;
  unread?: boolean;
  usage?: ThreadUsage;
}

interface Runtime {
  connection: AgentConnection;
  operations: AgentSessionOperations;
  status: ThreadStatus;
  streaming: boolean;
  usage?: ThreadUsage;
  streamingTimer?: ReturnType<typeof setTimeout>;
  items: TranscriptItem[];
  updates?: AgentUpdate[];
  loadingOlder?: boolean;
  commands: ThreadCommand[];
  configOptions: ThreadConfigOption[];
  drafts: string[];
  pending: {
    id: string;
    text: string;
    images: PromptImage[];
    echoedId?: string;
  }[];
  activePrompt?: Runtime["pending"][number];
  closing?: boolean;
  retryImages?: PromptImage[];
  restoreTranscript?: boolean;
  reloadRequest?: symbol;
  sessionOperation?: ThreadSessionOperation;
  setup?: Promise<string>;
  registration?: PromiseLike<void>;
  interaction?: ThreadInteraction;
  resolvePermission?: (response: AgentPermissionResponse) => void;
  resolveElicitation?: (response: AgentElicitationResponse) => void;
}

const threadUsage = (
  record: StoredThread,
  runtime?: Runtime
): { usage?: ThreadUsage } => {
  const usage = runtime?.usage ?? record.usage;
  return usage ? { usage } : {};
};

const hasPromptContent = (text: string, images: PromptImage[]): boolean =>
  Boolean(text.trim() || images.length);

const stopStreaming = (runtime: Runtime): void => {
  if (runtime.streamingTimer) {
    clearTimeout(runtime.streamingTimer);
    runtime.streamingTimer = undefined;
  }
  runtime.streaming = false;
};

const hasSessionId = (
  record: StoredThread | undefined
): record is StoredThread & { sessionId: string } =>
  isNonEmpty(record?.sessionId);

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const updateQueue = (runtime: Runtime): void => {
  for (const [index, pending] of runtime.pending.entries()) {
    const item = runtime.items.find((candidate) => candidate.id === pending.id);
    if (item) {
      item.queued = index || undefined;
    }
  }
};

export class Threads {
  private readonly createConnection: AgentConnectionFactory;
  private readonly database: ProfileDatabase;
  private stored: StoredThread[];
  private persistence = Promise.resolve();
  private selectionSync = Promise.resolve();
  private lastFocusRequest?: string;
  private readonly runtimes = new Map<string, Runtime>();
  private readonly hostSteering = new Map<
    string,
    { id: string; text: string }[]
  >();
  private readonly listeners = new Set<(change?: ThreadsChange) => void>();
  private readonly stopDatabaseListener: () => void;
  private readonly stopHostListener: () => void;
  private readonly pendingHostCreation = new Set<string>();
  private workspace?: string;
  private selectedId?: string;
  private viewedId?: string;
  private draft = false;
  private draftAgentId?: AgentId;
  private draftAgentExplicit = false;
  private draftMessages: string[] = [];
  private preferredAgent?: AgentId;
  constructor(
    database: ProfileDatabase,
    createConnection: AgentConnectionFactory,
    preferredAgent: AgentId | undefined,
    host: { onEvent: (listener: (event: HostEvent) => void) => () => void }
  ) {
    this.createConnection = createConnection;
    this.database = database;
    this.preferredAgent = preferredAgent;
    this.draftAgentId = preferredAgent;
    this.stored = [];
    this.stopDatabaseListener = database.onChange(() => {
      this.queueSelectionSync();
      this.emit();
    });
    this.stopHostListener = host.onEvent((event) => {
      if (event.type !== "threads") {
        this.handleHostTurnEvent(event);
        return;
      }
      if (!Array.isArray(event.threads)) {
        return;
      }
      const entries: unknown[] = event.threads;
      if (!entries.every((entry): entry is ThreadData => isThreadData(entry))) {
        return;
      }
      const previous = new Map(
        this.stored.map((record) => [record.id, record])
      );
      const incoming = entries.map((source) => {
        this.pendingHostCreation.delete(source.id);
        const existing = previous.get(source.id);
        if (existing) {
          delete existing.error;
          delete existing.retryText;
          delete existing.retryHasImages;
          delete existing.sessionId;
          delete existing.manualName;
          delete existing.usage;
          Object.assign(existing, source);
          const runtime = this.runtimes.get(source.id);
          if (runtime && runtime.pending.length === 0) {
            runtime.status = source.status;
          }
          return existing;
        }
        return Threads.copyRecord(source);
      });
      this.stored = [
        ...incoming,
        ...this.stored.filter(
          (record) =>
            this.pendingHostCreation.has(record.id) &&
            !incoming.some((entry) => entry.id === record.id)
        ),
      ];
      if (isNonEmpty(this.selectedId) && !this.findRecord(this.selectedId)) {
        this.runtimes.get(this.selectedId)?.connection.dispose();
        this.runtimes.delete(this.selectedId);
        const [next] = this.records();
        this.selectedId = next?.id;
        this.viewedId = this.selectedId;
        this.draft = !isDefined(next);
        if (isDefined(next)) {
          void this.load(next);
        }
      }
      this.queueSelectionSync(true);
      this.emit();
    });
  }

  private handleHostTurnEvent(event: HostEvent): void {
    if (event.type === "threadTranscriptsReset") {
      this.resetHostTranscripts();
      return;
    }
    if (event.type === "threadQueuesReset") {
      this.hostSteering.clear();
      this.emit();
      return;
    }
    if (typeof event.threadId !== "string") {
      return;
    }
    const { threadId } = event;
    if (event.type === "threadQueue" && Array.isArray(event.prompts)) {
      const prompts: unknown[] = event.prompts;
      this.hostSteering.set(
        threadId,
        prompts.flatMap((prompt) =>
          typeof prompt === "object" &&
          prompt !== null &&
          "id" in prompt &&
          typeof prompt.id === "string" &&
          "text" in prompt &&
          typeof prompt.text === "string" &&
          "position" in prompt &&
          typeof prompt.position === "number" &&
          prompt.position > 1
            ? [{ id: prompt.id, text: prompt.text }]
            : []
        )
      );
    } else if (
      event.type === "threadQueueCleared" &&
      event.client === "vscode" &&
      Array.isArray(event.drafts)
    ) {
      const record = this.findRecord(threadId);
      if (record?.workspace !== this.workspace || !record) {
        return;
      }
      const drafts: unknown[] = event.drafts;
      this.runtime(record).drafts.push(
        ...drafts.filter(
          (draft): draft is string =>
            typeof draft === "string" && draft.length > 0
        )
      );
    } else if (
      event.type === "threadPromptComplete" ||
      event.type === "threadPromptError"
    ) {
      const runtime = this.runtimes.get(threadId);
      const record = this.findRecord(threadId);
      if (!runtime?.connection.submit || !record) {
        return;
      }
      stopStreaming(runtime);
      if (
        event.type === "threadPromptComplete" &&
        event.stopReason === "completed"
      ) {
        archiveCompletedPlan(runtime.items);
        record.unread = this.viewedId !== threadId;
      }
    } else if (event.type === "threadRemoved") {
      this.hostSteering.delete(threadId);
    } else {
      return;
    }
    this.emit();
  }

  private resetHostTranscripts(): void {
    for (const runtime of this.runtimes.values()) {
      if (runtime.connection.resetTranscript) {
        runtime.connection.resetTranscript();
        runtime.reloadRequest = undefined;
        runtime.restoreTranscript = true;
      }
    }
    const selected = isNonEmpty(this.selectedId)
      ? this.findRecord(this.selectedId)
      : undefined;
    if (selected) {
      void this.load(selected);
    }
  }

  async openWorkspace(workspace: string): Promise<ThreadsSnapshot> {
    this.draftMessages = [];
    this.draftAgentId = this.preferredAgent;
    this.draftAgentExplicit = false;
    this.workspace = workspace;
    this.viewedId = undefined;
    const records = this.records();
    const selection = this.database
      .snapshot()
      .selections.find((candidate) => candidate.workspace === workspace);
    const selected = selection?.threadId;
    this.selectedId = records.some((record) => record.id === selected)
      ? selected
      : records[0]?.id;
    this.draft = !isNonEmpty(this.selectedId);
    this.queueSelectionSync(true);
    if (isNonEmpty(this.selectedId)) {
      await this.load(this.requireRecord(this.selectedId));
    }
    this.emit();
    return this.snapshot();
  }

  onChange(listener: (change?: ThreadsChange) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async history(agentId: AgentId): Promise<ThreadHistoryEntry[]> {
    const { workspace } = this;
    if (!isNonEmpty(workspace)) {
      return [];
    }
    const connection = this.createConnection(
      {
        elicitation: async () => {
          await Promise.resolve();
          return { action: "cancel" };
        },
        error: () => {
          // History does not retain live connection errors.
        },
        permission: async () => {
          await Promise.resolve();
          return { cancelled: true };
        },
        update: () => {
          // History does not consume live session updates.
        },
      },
      agentId
    );
    try {
      const registered = new Set(
        this.stored.flatMap((record) =>
          record.workspace === workspace &&
          record.agentId === agentId &&
          isNonEmpty(record.sessionId)
            ? [record.sessionId]
            : []
        )
      );
      const history = await connection.history(workspace);
      return history
        .filter(
          (entry) => entry.cwd === workspace && !registered.has(entry.sessionId)
        )
        .map((entry) => ({
          ...(isNonEmpty(entry.preview) && entry.previewRole
            ? { preview: entry.preview, previewRole: entry.previewRole }
            : {}),
          agentId,
          sessionId: entry.sessionId,
          title:
            entry.title !== undefined && entry.title.trim().length > 0
              ? entry.title.trim()
              : "Untitled Thread",
          ...(isNonEmpty(entry.updatedAt)
            ? { updatedAt: entry.updatedAt }
            : {}),
        }))
        .toSorted((left, right) => {
          if (!isNonEmpty(left.updatedAt)) {
            return isNonEmpty(right.updatedAt) ? 1 : 0;
          }
          return isNonEmpty(right.updatedAt)
            ? right.updatedAt.localeCompare(left.updatedAt)
            : -1;
        });
    } finally {
      connection.dispose();
    }
  }

  async reopen(entry: ThreadHistoryEntry): Promise<void> {
    const { workspace } = this;
    const { agentId } = entry;
    if (!isNonEmpty(workspace)) {
      return;
    }
    const existing = this.stored.find(
      (record) =>
        record.workspace === workspace &&
        record.agentId === agentId &&
        record.sessionId === entry.sessionId
    );
    if (existing) {
      await this.select(existing.id);
      return;
    }
    const now = new Date().toISOString();
    const record: StoredThread = {
      agentId,
      createdAt: now,
      id: randomUUID(),
      name: entry.title,
      owner: "host",
      sessionId: entry.sessionId,
      status: "idle",
      updatedAt: entry.updatedAt ?? now,
      workspace,
    };
    this.stored.unshift(record);
    this.selectedId = record.id;
    this.viewedId = record.id;
    this.draft = false;
    await this.register(record);
    await this.load(record);
    this.emit();
  }

  selectDraftAgent(agentId: AgentId): void {
    if (!this.draft || isNonEmpty(this.selectedId)) {
      throw new Error("The Agent is fixed for the lifetime of a Thread");
    }
    this.draftAgentId = agentId;
    this.draftAgentExplicit = true;
    this.emit();
  }

  setPreferredAgent(agentId?: AgentId): void {
    this.preferredAgent = agentId;
    if (this.draft && !this.draftAgentExplicit) {
      this.draftAgentId = agentId;
      this.emit();
    }
  }

  preferredAgentId(): AgentId | undefined {
    return this.preferredAgent;
  }

  async newThread(agentId = this.preferredAgent): Promise<void> {
    if (!isNonEmpty(this.workspace)) {
      return;
    }
    if (agentId === undefined) {
      throw new Error("Choose an Agent before starting a Thread");
    }
    this.draftMessages = [];
    const now = new Date().toISOString();
    const record: StoredThread = {
      agentId,
      createdAt: now,
      id: randomUUID(),
      name: "New Thread",
      owner: "host",
      status: "idle",
      updatedAt: now,
      workspace: this.workspace,
    };
    this.stored.unshift(record);
    this.pendingHostCreation.add(record.id);
    this.selectedId = record.id;
    this.viewedId = record.id;
    record.unread = false;
    this.draft = false;
    const selected = this.register(record);
    const runtime = this.runtime(record);
    this.emit();
    if (runtime.connection.reserve) {
      await Promise.all([
        runtime.connection.reserve(record.workspace),
        selected,
      ]);
    } else {
      await selected;
      await this.createSession(record, runtime);
    }
  }

  async select(id: string): Promise<string | undefined> {
    await this.selectionSync;
    const record = this.findRecord(id);
    if (!record) {
      return undefined;
    }
    if (record.workspace !== this.workspace) {
      await this.selectThread(record.workspace, id, randomUUID());
      return record.workspace;
    }
    this.selectedId = id;
    this.draftMessages = [];
    this.viewedId = id;
    record.unread = false;
    this.draft = false;
    await this.selectThread(record.workspace, id);
    this.emit();
    await this.load(record);
    return record.workspace;
  }

  async remove(id: string, removedFromHost = false): Promise<void> {
    const record = this.findRecord(id);
    if (!record || record.workspace !== this.workspace) {
      return;
    }
    if (this.selectedId === id) {
      if (!removedFromHost) {
        await this.cancel();
      }
      this.viewedId = undefined;
    }
    const runtime = this.runtimes.get(id) ?? this.runtime(record);
    if (!removedFromHost) {
      await runtime?.connection.remove?.();
    }
    runtime?.connection.dispose();
    this.runtimes.delete(id);
    this.stored = this.stored.filter((thread) => thread.id !== id);
    if (this.selectedId === id) {
      const [next] = this.records();
      this.selectedId = next?.id;
      this.viewedId = next?.id;
      this.draft = !isDefined(next);
      this.draftAgentId = this.preferredAgent;
      this.draftAgentExplicit = false;
      await this.selectThread(record.workspace, next?.id);
      if (isDefined(next)) {
        await this.load(next);
      }
    }
    this.emit();
  }

  async rename(id: string, name: string): Promise<void> {
    const record = this.findRecord(id);
    const title = name.trim();
    if (!record || record.workspace !== this.workspace || !title) {
      return;
    }
    if (title.length > 200 || /[\r\n]/u.test(title)) {
      throw new Error("Invalid Thread name");
    }
    await this.runtime(record).connection.rename?.(title);
    record.name = title;
    record.manualName = true;
    this.emit();
  }

  clearPlan(): void {
    const runtime = isNonEmpty(this.selectedId)
      ? this.runtimes.get(this.selectedId)
      : undefined;
    if (runtime?.items.some((item) => item.kind === "plan") !== true) {
      return;
    }
    runtime.items = runtime.items.filter((item) => item.kind !== "plan");
    this.emit();
  }

  async clearSteering(): Promise<void> {
    const runtime = this.selectedRuntime();
    if (runtime?.connection.steer) {
      await runtime.connection.steer("clear");
      return;
    }
    if (!runtime || runtime.pending.length < 2) {
      return;
    }
    const queued = new Set(runtime.pending.splice(1).map((item) => item.id));
    runtime.items = runtime.items.filter((item) => !queued.has(item.id));
    this.emit();
  }

  async removeSteering(id: string): Promise<void> {
    const runtime = this.selectedRuntime();
    if (runtime?.connection.steer) {
      await runtime.connection.steer("remove", id);
      return;
    }
    const index = runtime?.pending.findIndex((item) => item.id === id) ?? -1;
    if (!runtime || index < 1) {
      return;
    }
    runtime.pending.splice(index, 1);
    runtime.items = runtime.items.filter((item) => item.id !== id);
    updateQueue(runtime);
    this.emit();
  }

  async sendSteering(id: string): Promise<void> {
    const record = isNonEmpty(this.selectedId)
      ? this.findRecord(this.selectedId)
      : undefined;
    const runtime = record ? this.runtimes.get(record.id) : undefined;
    if (runtime?.connection.steer) {
      await runtime.connection.steer("send", id);
      return;
    }
    const index = runtime?.pending.findIndex((item) => item.id === id) ?? -1;
    if (!isNonEmpty(record?.sessionId) || !runtime || index < 1) {
      return;
    }
    const [message] = runtime.pending.splice(index, 1);
    runtime.pending.splice(1, 0, message);
    updateQueue(runtime);
    await runtime.connection.cancel(record.sessionId);
  }

  async prompt(text: string, images: PromptImage[] = []): Promise<void> {
    const message = text;
    if (!hasPromptContent(message, images) || !isNonEmpty(this.workspace)) {
      return;
    }

    let registration: PromiseLike<void> | undefined;
    let record = isNonEmpty(this.selectedId)
      ? this.requireRecord(this.selectedId)
      : undefined;
    if (!record) {
      const agentId = this.draftAgentId;
      if (agentId === undefined) {
        throw new Error("Choose an Agent before starting a Thread");
      }
      const now = new Date().toISOString();
      record = {
        agentId,
        createdAt: now,
        id: randomUUID(),
        name: "New Thread",
        owner: "host",
        status: "idle",
        updatedAt: now,
        workspace: this.workspace,
      };
      this.stored.unshift(record);
      this.pendingHostCreation.add(record.id);
      this.selectedId = record.id;
      this.draft = false;
      registration = this.register(record);
    }

    this.viewedId = record.id;
    record.unread = false;
    const runtime = this.runtime(record);
    if (runtime.sessionOperation) {
      throw new Error("Wait for the Thread operation to finish before sending");
    }
    if (runtime.connection.submit) {
      this.emit();
      await Promise.all([
        runtime.connection.submit(
          record.workspace,
          message,
          images,
          registration !== undefined
        ),
        registration,
      ]);
      return;
    }
    if (registration) {
      runtime.registration = registration;
    }
    const messageId = randomUUID();
    const item: TranscriptItem = {
      id: messageId,
      kind: "user",
      text: message || "Pasted image",
      ...(images.length ? { images } : {}),
    };
    if (!runtime.pending.length) {
      runtime.items.push(item);
    }
    runtime.pending.push({ id: messageId, images, text: message });
    runtime.status = "running";
    record.error = undefined;
    record.authentication = undefined;
    record.updatedAt = new Date().toISOString();
    this.emit();

    if (runtime.pending.length === 1) {
      await this.runPrompt(record, runtime, item);
    }
  }

  // oxlint-disable-next-line complexity -- coordinates Agent response, retry storage, and queued turns
  private async runPrompt(
    record: StoredThread,
    runtime: Runtime,
    item: TranscriptItem
  ): Promise<void> {
    const pending = runtime.pending.find((message) => message.id === item.id);
    if (!pending) {
      return;
    }
    let completed = false;
    try {
      await runtime.registration;
      runtime.registration = undefined;
      if (!isNonEmpty(record.sessionId)) {
        await this.createSession(record, runtime);
      }
      if (!isNonEmpty(record.sessionId) || !runtime.connection.prompt) {
        throw new Error(record.error ?? "Agent unavailable");
      }
      runtime.activePrompt = pending;
      const result = await runtime.connection.prompt(
        record.sessionId,
        pending.text,
        pending.images
      );
      if (result.stopReason === "cancelled") {
        item.cancelled = true;
      } else {
        archiveCompletedPlan(runtime.items);
        completed = true;
      }
      record.retryText = undefined;
      record.retryHasImages = undefined;
      runtime.retryImages = undefined;
      record.authentication = undefined;
      record.updatedAt = new Date().toISOString();
    } catch (error) {
      runtime.registration = undefined;
      if (runtime.closing !== true) {
        runtime.status = "error";
        record.error = errorMessage(error);
        record.retryText = pending.text;
        runtime.retryImages = pending.images;
        record.retryHasImages = pending.images.length ? true : undefined;
        record.authentication =
          agentAuthentication(error) ?? record.authentication;
      }
    } finally {
      runtime.activePrompt = undefined;
      runtime.pending = runtime.pending.filter(
        (message) => message.id !== pending.id
      );
      updateQueue(runtime);
      if (runtime.status !== "error" && !runtime.interaction) {
        runtime.status = runtime.pending.length ? "running" : "idle";
      }
      if (runtime.status !== "running") {
        stopStreaming(runtime);
      }
      if (completed && runtime.status === "idle" && !runtime.interaction) {
        record.unread = this.viewedId !== record.id;
      }
    }
    const [next] = runtime.pending;
    const nextItem =
      runtime.status === "running" && isDefined(next)
        ? {
            id: next.id,
            kind: "user" as const,
            text: next.text || "Pasted image",
            ...(next.images.length ? { images: next.images } : {}),
          }
        : undefined;
    if (nextItem) {
      runtime.items.push(nextItem);
    }
    this.emit();
    if (nextItem) {
      void this.runPrompt(record, runtime, nextItem);
    }
  }

  async authenticate(): Promise<void> {
    const record = isNonEmpty(this.selectedId)
      ? this.findRecord(this.selectedId)
      : undefined;
    if (!record?.authentication || !("methodId" in record.authentication)) {
      return;
    }
    const runtime = this.runtime(record);
    if (!runtime.connection.authenticate) {
      throw new Error("This Agent does not support protocol authentication");
    }
    await runtime.connection.authenticate(record.authentication.methodId);
    record.authentication = undefined;
    if (runtime.connection.retry) {
      await runtime.connection.retry();
      return;
    }
    if (record.retryText !== undefined) {
      if (!isNonEmpty(record.sessionId)) {
        runtime.items = [];
      }
      await this.prompt(record.retryText, runtime.retryImages);
    } else if (isNonEmpty(record.sessionId)) {
      await this.reload(record, runtime);
    } else {
      await this.createSession(record, runtime);
    }
  }

  async loadOlder(): Promise<void> {
    const record = isNonEmpty(this.selectedId)
      ? this.findRecord(this.selectedId)
      : undefined;
    const runtime = record ? this.runtimes.get(record.id) : undefined;
    if (
      runtime?.connection.older === undefined ||
      runtime.connection.hasOlder?.() !== true ||
      runtime.loadingOlder === true
    ) {
      return;
    }
    runtime.loadingOlder = true;
    try {
      const { updates } = await runtime.connection.older();
      const history = runtime.updates;
      if (!history) {
        return;
      }
      history.unshift(...updates);
      const items: TranscriptItem[] = [];
      for (const update of history) {
        reduceTranscript(items, update);
      }
      const ids = new Set(items.map((item) => item.id));
      items.push(...runtime.items.filter((item) => !ids.has(item.id)));
      runtime.items = items;
      this.emit();
    } finally {
      runtime.loadingOlder = false;
    }
  }

  async retry(): Promise<void> {
    const record = isNonEmpty(this.selectedId)
      ? this.findRecord(this.selectedId)
      : undefined;
    if (!record) {
      return;
    }
    const runtime = this.runtime(record);
    if (runtime.connection.retry) {
      await runtime.connection.retry();
      return;
    }
    const images = runtime.retryImages ?? [];
    if (record.retryHasImages === true && images.length === 0) {
      throw new Error("Retry the image prompt with its attachments");
    }
    if (record.retryText !== undefined) {
      runtime.connection.dispose();
      this.runtimes.delete(record.id);
      if (hasSessionId(record)) {
        const resumed = this.runtime(record);
        resumed.retryImages = images;
        await this.reload(record, resumed);
        if (resumed.status === "error") {
          return;
        }
      }
      await this.prompt(record.retryText, images);
      return;
    }
    if (!isNonEmpty(record.sessionId)) {
      this.runtimes.get(record.id)?.connection.dispose();
      this.runtimes.delete(record.id);
      await this.createSession(record, this.runtime(record));
      return;
    }
    this.runtimes.get(record.id)?.connection.dispose();
    this.runtimes.delete(record.id);
    record.error = undefined;
    record.authentication = undefined;
    await this.load(record);
    this.emit();
  }

  async setConfig(configId: string, value: string | boolean): Promise<void> {
    const record = isNonEmpty(this.selectedId)
      ? this.findRecord(this.selectedId)
      : undefined;
    const runtime = record ? this.runtimes.get(record.id) : undefined;
    if (!isNonEmpty(record?.sessionId) || !runtime) {
      return;
    }
    const option = runtime.configOptions.find(
      (candidate) => candidate.id === configId
    );
    if (!option) {
      throw new Error(`Unknown Thread configuration: ${configId}`);
    }
    if (option.type === "boolean") {
      if (typeof value !== "boolean") {
        throw new TypeError(`Invalid value for ${configId}`);
      }
    } else {
      const values = option.options.flatMap((candidate) =>
        "value" in candidate
          ? [candidate.value]
          : candidate.options.map((item) => item.value)
      );
      if (typeof value !== "string" || !values.includes(value)) {
        throw new Error(`Invalid value for ${configId}`);
      }
    }
    await runtime.connection.setConfig(record.sessionId, configId, value);
  }

  respond(id: string, response: ThreadInteractionResponse): void {
    const active = [...this.runtimes.entries()].find(
      ([, runtime]) => runtime.interaction?.id === id
    );
    const runtime = active?.[1];
    const record = active ? this.findRecord(active[0]) : undefined;
    if (!runtime?.interaction || !record) {
      return;
    }

    if (
      runtime.interaction.kind === "permission" &&
      runtime.resolvePermission
    ) {
      const selected =
        response.action === "select" &&
        runtime.interaction.options.some(
          (option) => option.id === response.optionId
        )
          ? { optionId: response.optionId }
          : { cancelled: true as const };
      const resolve = runtime.resolvePermission;
      runtime.resolvePermission = undefined;
      runtime.interaction = undefined;
      stopStreaming(runtime);
      runtime.status = "running";
      this.emit();
      resolve(selected);
      return;
    }

    if (
      runtime.interaction.kind === "elicitation" &&
      runtime.resolveElicitation
    ) {
      const result: AgentElicitationResponse =
        response.action === "accept"
          ? { action: "accept", values: response.values }
          : { action: "cancel" };
      const resolve = runtime.resolveElicitation;
      runtime.resolveElicitation = undefined;
      runtime.interaction = undefined;
      stopStreaming(runtime);
      runtime.status = "running";
      this.emit();
      resolve(result);
    }
  }

  async cancel(): Promise<void> {
    const record = isNonEmpty(this.selectedId)
      ? this.findRecord(this.selectedId)
      : undefined;
    if (!record) {
      return;
    }
    const runtime = this.runtime(record);
    if (runtime.connection.stop) {
      await runtime.connection.stop();
      return;
    }
    await Threads.cancelRuntime(record, runtime);
    this.emit();
  }

  async forkMessage(threadId: string, itemId: string): Promise<void> {
    const { runtime } = this.requireSessionOperationContext(threadId, "fork");
    const messageId = Threads.transcriptMessageId(runtime, itemId, "user");
    await this.forkAt(
      threadId,
      messageId,
      runtime.items.find((item) => item.id === itemId)?.text ?? ""
    );
  }

  private async forkAt(
    threadId: string,
    id: string,
    text: string
  ): Promise<void> {
    const { record, runtime } = this.requireSessionOperationContext(
      threadId,
      "fork"
    );
    if (!isNonEmpty(id)) {
      throw new Error("Invalid fork target");
    }
    runtime.sessionOperation = "fork";
    this.emit();
    try {
      const forkId = randomUUID();
      const setup = await runtime.connection.forkMessage(
        record.sessionId,
        record.workspace,
        id,
        forkId
      );
      const now = new Date().toISOString();
      const fork: StoredThread = {
        agentId: record.agentId,
        createdAt: now,
        id: forkId,
        name: `${record.name} (fork)`,
        owner: "host",
        sessionId: setup.sessionId,
        status: "idle",
        updatedAt: now,
        workspace: record.workspace,
      };
      this.stored.unshift(fork);
      if (this.selectedId === record.id) {
        this.selectedId = fork.id;
        this.viewedId = fork.id;
        await this.selectThread(fork.workspace, fork.id);
      }
      await this.load(fork);
      this.runtimes.get(fork.id)?.drafts.push(text);
    } finally {
      runtime.sessionOperation = undefined;
      this.emit();
    }
  }

  branchSummarySupported(threadId: string): boolean {
    return this.requireSessionOperationContext(threadId, "navigateTree").runtime
      .operations.branchSummary;
  }

  async navigateTreeMessage(
    threadId: string,
    itemId: string,
    options?: AgentTreeNavigationOptions
  ): Promise<void> {
    const { runtime } = this.requireSessionOperationContext(
      threadId,
      "navigateTree"
    );
    const item = runtime.items.find((candidate) => candidate.id === itemId);
    if (item?.kind !== "user" && item?.kind !== "assistant") {
      throw new Error("Message identity is unavailable in this Thread");
    }
    const messageId = Threads.transcriptMessageId(runtime, itemId, item.kind);
    await this.navigateMessage(threadId, messageId, item.kind, options);
  }

  private static transcriptMessageId(
    runtime: Runtime,
    itemId: string,
    kind: "user" | "assistant"
  ): string {
    const prefix = `${kind}:`;
    const item = runtime.items.find(
      (candidate) => candidate.id === itemId && candidate.kind === kind
    );
    if (
      !item ||
      !itemId.startsWith(prefix) ||
      !isNonEmpty(itemId.slice(prefix.length)) ||
      item.queued !== undefined ||
      item.cancelled === true
    ) {
      throw new Error("Message identity is unavailable in this Thread");
    }
    return itemId.slice(prefix.length);
  }

  private async navigateMessage(
    threadId: string,
    messageId: string,
    role: "user" | "assistant",
    options?: AgentTreeNavigationOptions
  ): Promise<void> {
    const { record, runtime } = this.requireSessionOperationContext(
      threadId,
      "navigateTree"
    );
    if (!isNonEmpty(messageId)) {
      throw new Error("Invalid tree target");
    }
    const navigationOptions = options ?? { summarize: false };
    if (navigationOptions.summarize && !runtime.operations.branchSummary) {
      throw new Error("Agent does not support branch summaries");
    }
    runtime.sessionOperation = navigationOptions.summarize
      ? "branchSummary"
      : "navigateTree";
    this.emit({
      operation: runtime.sessionOperation,
      threadId,
      type: "sessionOperation",
    });
    try {
      const result = await runtime.connection.navigateTreeMessage(
        record.sessionId,
        messageId,
        navigationOptions
      );
      runtime.items = [];
      record.updatedAt = new Date().toISOString();
      record.error = undefined;
      record.authentication = undefined;
      await this.reload(record, runtime);
      if (role === "user" && isNonEmpty(result.draft)) {
        runtime.drafts.push(result.draft);
      }
    } finally {
      runtime.sessionOperation = undefined;
      this.emit();
    }
  }

  async closeWorkspace(): Promise<void> {
    if (!isNonEmpty(this.workspace)) {
      return;
    }
    const records = this.records();
    await Promise.all(
      records.map(async (record) => {
        const runtime = this.runtimes.get(record.id);
        if (!runtime) {
          return;
        }
        runtime.closing = true;
        runtime.connection.dispose();
        await Threads.cancelRuntime(record, runtime, false);
        this.runtimes.delete(record.id);
      })
    );
    this.workspace = undefined;
    this.draftMessages = [];
    this.selectedId = undefined;
    this.viewedId = undefined;
    this.draft = false;
    this.emit();
  }

  markViewed(): void {
    const record = isNonEmpty(this.selectedId)
      ? this.findRecord(this.selectedId)
      : undefined;
    if (!record) {
      return;
    }
    this.viewedId = record.id;
    if (record.unread !== true) {
      return;
    }
    record.unread = false;
    this.emit();
  }

  markHidden(): void {
    this.viewedId = undefined;
  }

  stageDraft(text: string): void {
    if (!isNonEmpty(this.workspace)) {
      return;
    }
    const runtime = isNonEmpty(this.selectedId)
      ? this.runtimes.get(this.selectedId)
      : undefined;
    (runtime?.drafts ?? this.draftMessages).push(text);
    this.emit();
  }

  consumeDrafts(): void {
    const runtime = isNonEmpty(this.selectedId)
      ? this.runtimes.get(this.selectedId)
      : undefined;
    if (runtime && isNonZero(runtime.drafts.length)) {
      runtime.drafts = [];
    } else if (isNonZero(this.draftMessages.length)) {
      this.draftMessages = [];
    } else {
      return;
    }
    this.emit();
  }

  snapshot(): ThreadsSnapshot {
    const threads = this.stored
      .toSorted(
        (left, right) =>
          left.workspace.localeCompare(right.workspace) ||
          right.createdAt.localeCompare(left.createdAt)
      )
      .map((record) => {
        const status = this.runtimes.get(record.id)?.status ?? record.status;
        const indicator = indicatorFor(status, Boolean(record.unread));
        return {
          agentId: record.agentId,
          id: record.id,
          indicator,
          name: record.name,
          needsAttention: indicatorNeedsAttention(indicator),
          updatedAt: record.updatedAt,
          workspace: record.workspace,
        };
      });
    const selected = this.selectedDetail();
    return {
      ...(isNonEmpty(this.workspace) ? { workspace: this.workspace } : {}),
      ...(selected ? { selected } : {}),
      threads,
    };
  }

  // oxlint-disable-next-line complexity -- snapshot assembles optional Thread state
  private selectedDetail(): ThreadDetail | undefined {
    if (!isNonEmpty(this.workspace)) {
      return undefined;
    }
    const record = isNonEmpty(this.selectedId)
      ? this.findRecord(this.selectedId)
      : undefined;
    if (this.draft || !record) {
      return {
        ...(this.draftAgentId ? { agentId: this.draftAgentId } : {}),
        commands: [],
        configOptions: [],
        drafts: this.draftMessages,
        id: null,
        items: [],
        name: "New Thread",
        status: "idle",
        steering: [],
        streaming: false,
      };
    }
    const runtime = this.runtimes.get(record.id);
    const items =
      runtime?.items ??
      (isNonEmpty(record.retryText) || record.retryHasImages === true
        ? [
            {
              id: `retry:${record.id}`,
              kind: "user" as const,
              text: isNonEmpty(record.retryText)
                ? record.retryText
                : "Pasted image",
            },
          ]
        : []);
    return {
      ...(record.authentication
        ? { authentication: record.authentication }
        : {}),
      ...threadUsage(record, runtime),
      commands: runtime?.commands ?? [],
      configOptions: runtime?.configOptions ?? [],
      ...(isNonEmpty(record.error) ? { error: record.error } : {}),
      drafts: runtime?.drafts ?? [],
      ...(runtime?.operations.forkMessage === true
        ? { forkSupported: true }
        : {}),
      ...(runtime?.operations.treeNavigation === true
        ? { treeNavigationSupported: true }
        : {}),
      agentId: record.agentId,
      id: record.id,
      ...(runtime?.sessionOperation
        ? { sessionOperation: runtime.sessionOperation }
        : {}),
      ...(runtime?.interaction ? { interaction: runtime.interaction } : {}),
      items,
      ...(runtime?.connection.hasOlder?.() === true ? { hasOlder: true } : {}),
      name: record.name,
      status: runtime?.status ?? record.status,
      steering:
        this.hostSteering.get(record.id) ??
        runtime?.pending.slice(1).map(({ id, text }) => ({ id, text })) ??
        [],
      streaming: Boolean(runtime?.streaming),
    };
  }

  async dispose(): Promise<void> {
    this.stopHostListener();
    this.stopDatabaseListener();
    await this.closeWorkspace();
    await this.persistence;
    await this.selectionSync;
    this.listeners.clear();
  }

  private markStreaming(runtime: Runtime, text: string): void {
    if (!text) {
      return;
    }
    runtime.streaming = true;
    if (runtime.streamingTimer) {
      clearTimeout(runtime.streamingTimer);
    }
    runtime.streamingTimer = setTimeout(() => {
      runtime.streamingTimer = undefined;
      runtime.streaming = false;
      this.emit();
    }, STREAMING_IDLE_MS);
  }

  private static async cancelRuntime(
    record: StoredThread,
    runtime: Runtime,
    sendAgentCancel = true
  ): Promise<void> {
    stopStreaming(runtime);
    if (runtime.interaction?.kind === "elicitation") {
      const asking = runtime.items.findLast(
        (item) =>
          item.kind === "tool" &&
          item.title === "ask_user" &&
          (item.status === "in_progress" || item.status === "pending")
      );
      if (asking) {
        asking.cancelled = true;
      }
    }
    runtime.resolvePermission?.({ cancelled: true });
    runtime.resolveElicitation?.({ action: "cancel" });
    runtime.resolvePermission = undefined;
    runtime.resolveElicitation = undefined;
    runtime.interaction = undefined;

    const [active, ...queued] = runtime.pending;
    runtime.drafts.push(...queued.map((prompt) => prompt.text));
    const queuedIds = new Set(queued.map((prompt) => prompt.id));
    runtime.items = runtime.items.filter((item) => !queuedIds.has(item.id));
    runtime.pending = isDefined(active) ? [active] : [];
    const activeItem = isDefined(active)
      ? runtime.items.find((item) => item.id === active.id)
      : undefined;
    if (isDefined(activeItem)) {
      activeItem.cancelled = true;
    }
    if (sendAgentCancel && isNonEmpty(record.sessionId)) {
      await runtime.connection.cancel(record.sessionId);
    }
    runtime.status = "idle";
  }

  private async createSession(
    record: StoredThread,
    runtime: Runtime
  ): Promise<void> {
    try {
      runtime.setup ??= (async () => {
        const setup = await runtime.connection.create(
          record.workspace,
          record.id
        );
        runtime.configOptions = setup.configOptions ?? [];
        runtime.operations = setup.operations;
        this.emit();
        return setup.sessionId;
      })();
      record.sessionId = await runtime.setup;
      record.error = undefined;
      record.authentication = undefined;
      if (!runtime.pending.length && !runtime.interaction) {
        runtime.status = "idle";
      }
    } catch (error) {
      stopStreaming(runtime);
      runtime.status = "error";
      record.error = errorMessage(error);
      record.authentication = agentAuthentication(error);
    } finally {
      runtime.setup = undefined;
    }
    this.emit();
  }

  private async load(record: StoredThread): Promise<void> {
    const existing = this.runtimes.get(record.id);
    if (
      !isNonEmpty(record.sessionId) ||
      (existing && existing.restoreTranscript !== true)
    ) {
      return;
    }
    const runtime = existing ?? this.runtime(record);
    runtime.restoreTranscript = false;
    await this.reload(record, runtime);
  }

  private async reload(record: StoredThread, runtime: Runtime): Promise<void> {
    if (!isNonEmpty(record.sessionId)) {
      return;
    }
    const request = Symbol("transcript reload");
    runtime.reloadRequest = request;
    if (runtime.connection.resetTranscript) {
      runtime.items = [];
      runtime.updates = [];
    }
    try {
      const setup = await runtime.connection.load(
        record.sessionId,
        record.workspace
      );
      if (runtime.reloadRequest !== request || runtime.closing === true) {
        return;
      }
      runtime.configOptions = setup.configOptions ?? [];
      runtime.operations = setup.operations;
      stopStreaming(runtime);
      runtime.status = runtime.connection.submit ? record.status : "idle";
      record.error = undefined;
      record.authentication = undefined;
    } catch (error) {
      if (runtime.reloadRequest !== request || runtime.closing === true) {
        return;
      }
      stopStreaming(runtime);
      runtime.status = "error";
      record.error = errorMessage(error);
      record.authentication = agentAuthentication(error);
    }
    this.emit();
  }

  private runtime(record: StoredThread): Runtime {
    let runtime = this.runtimes.get(record.id);
    if (runtime) {
      return runtime;
    }
    runtime = {
      commands: [],
      configOptions: [],
      connection: this.createConnection(
        {
          elicitation: async (request) =>
            await this.handleElicitation(record, request),
          error: (error) => {
            const active = this.runtimes.get(record.id);
            if (active?.closing === true) {
              return;
            }
            record.error = errorMessage(error);
            record.authentication = error.authentication;
            if (active) {
              stopStreaming(active);
              active.status = "error";
            }
            this.emit();
          },
          interactionResolved: (id) => {
            this.respond(id, { action: "cancel" });
          },
          metadata: (update) => {
            if (update.removed === true) {
              void this.remove(record.id, true);
              return;
            }
            if (
              update.name !== undefined &&
              (update.name !== record.name ||
                (update.manualName !== undefined &&
                  update.manualName !== record.manualName))
            ) {
              record.name = update.name;
              record.manualName = update.manualName ?? true;
              this.emit();
            }
          },
          permission: async (request) =>
            await this.handlePermission(record, request),
          update: (update) => {
            this.handleUpdate(record, update);
          },
        },
        record.agentId,
        { owner: "host", threadId: record.id }
      ),
      drafts: [],
      items: [],
      operations: {
        branchSummary: false,
        forkMessage: false,
        treeNavigation: false,
      },
      pending: [],
      status: record.status,
      streaming: false,
      updates: [],
    };
    this.runtimes.set(record.id, runtime);
    return runtime;
  }

  private async handlePermission(
    record: StoredThread,
    request: AgentPermissionRequest
  ): Promise<AgentPermissionResponse> {
    const runtime = this.runtimes.get(record.id);
    if (!runtime) {
      return { cancelled: true };
    }
    stopStreaming(runtime);
    runtime.status = "waiting";
    runtime.interaction = {
      id: request.id ?? randomUUID(),
      kind: "permission",
      message: request.message,
      options: request.options,
    };
    this.emit();
    // oxlint-disable-next-line promise/avoid-new
    return await new Promise((resolve) => {
      runtime.resolvePermission = resolve;
    });
  }

  private async handleElicitation(
    record: StoredThread,
    request: AgentElicitationRequest
  ): Promise<AgentElicitationResponse> {
    const runtime = this.runtimes.get(record.id);
    if (!runtime) {
      return { action: "cancel" };
    }
    stopStreaming(runtime);
    runtime.status = "waiting";
    runtime.interaction = {
      ...(isNonEmpty(request.context) ? { context: request.context } : {}),
      fields: request.fields,
      id: request.id ?? randomUUID(),
      kind: "elicitation",
      message: request.message,
    };
    this.emit();
    // oxlint-disable-next-line promise/avoid-new
    return await new Promise((resolve) => {
      runtime.resolveElicitation = resolve;
    });
  }

  // oxlint-disable-next-line complexity -- routes each Agent update
  private handleUpdate(record: StoredThread, update: AgentUpdate): void {
    const runtime = this.runtimes.get(record.id);
    if (!runtime) {
      return;
    }
    if (update.type === "message" && update.kind === "user") {
      const pending = runtime.activePrompt;
      if (pending && isNonEmpty(update.messageId)) {
        if (pending.echoedId === update.messageId) {
          return;
        }
        if (pending.echoedId === undefined) {
          const item = runtime.items.find(
            (candidate) => candidate.id === pending.id
          );
          if (item) {
            pending.echoedId = update.messageId;
            pending.id = `user:${update.messageId}`;
            item.id = pending.id;
            this.emit();
            return;
          }
        }
      }
    }
    if (update.type === "message" && update.kind !== "user") {
      this.markStreaming(runtime, update.text ?? "");
    }
    runtime.updates?.push(update);
    const item = reduceTranscript(runtime.items, update);
    const archivedPlan =
      update.type === "plan" &&
      update.allCompleted &&
      runtime.status === "idle";
    if (archivedPlan) {
      archiveCompletedPlan(runtime.items);
    }
    if (update.type === "usage") {
      runtime.usage = update.usage;
      record.usage = update.usage;
    } else if (update.type === "commands") {
      runtime.commands = update.commands;
    } else if (update.type === "config") {
      runtime.configOptions = update.options;
    } else if (update.type === "sessionInfo") {
      const title = update.title?.trim();
      if (
        record.manualName !== true &&
        isNonEmpty(title) &&
        title.length <= 200 &&
        !/[\r\n]/u.test(title)
      ) {
        record.name = title;
      }
      if (
        isNonEmpty(update.updatedAt) &&
        update.updatedAt.length <= 100 &&
        Number.isFinite(Date.parse(update.updatedAt))
      ) {
        record.updatedAt = update.updatedAt;
      }
    }
    if (
      runtime.sessionOperation === "navigateTree" ||
      runtime.sessionOperation === "branchSummary"
    ) {
      return;
    }
    this.emit(
      item && !archivedPlan
        ? {
            item: { ...item },
            streaming: runtime.streaming,
            threadId: record.id,
            type: "transcript",
          }
        : undefined
    );
  }

  private queueSelectionSync(focusOnly = false): void {
    const previous = this.selectionSync;
    const operation = (async () => {
      await previous;
      const { workspace } = this;
      if (!isNonEmpty(workspace)) {
        return;
      }
      const selection = this.database
        .snapshot()
        .selections.find((candidate) => candidate.workspace === workspace);
      if (!selection || !isNonEmpty(selection.threadId)) {
        return;
      }
      const selected = selection.threadId;
      const record = this.findRecord(selected);
      if (!record || record.workspace !== workspace) {
        return;
      }
      const focus =
        isNonEmpty(selection.focusRequest) &&
        selection.focusRequest !== this.lastFocusRequest;
      if (focusOnly && !focus) {
        return;
      }
      this.lastFocusRequest = selection.focusRequest;
      if (selected === this.selectedId) {
        if (focus) {
          this.emit({ type: "remoteSelection" });
        }
        return;
      }
      this.selectedId = selected;
      this.viewedId = selected;
      this.draft = false;
      record.unread = false;
      if (focus) {
        this.emit({ type: "remoteSelection" });
      }
      await this.load(record);
      this.emit();
    })();
    this.selectionSync = (async () => {
      try {
        await operation;
      } catch {
        // Keep later selection updates available after one failed restore.
      }
    })();
  }

  private records(): StoredThread[] {
    return this.stored
      .filter((record) => record.workspace === this.workspace)
      .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  private findRecord(id: string): StoredThread | undefined {
    return this.stored.find((record) => record.id === id);
  }

  private selectedRuntime(): Runtime | undefined {
    return isNonEmpty(this.selectedId)
      ? this.runtimes.get(this.selectedId)
      : undefined;
  }

  private requireSessionOperationContext(
    threadId: string | undefined,
    operation: "fork" | "navigateTree"
  ): {
    record: StoredThread & { sessionId: string };
    runtime: Runtime;
  } {
    const title = operation === "fork" ? "Fork Thread" : "Rollback Thread";
    const verb = operation === "fork" ? "forking" : "rolling back";
    if (!isNonEmpty(threadId) || threadId !== this.selectedId) {
      throw new Error(`The selected Thread changed; reopen ${title}`);
    }
    const record = this.findRecord(threadId);
    const runtime = this.runtimes.get(threadId);
    if (
      !hasSessionId(record) ||
      !runtime ||
      record.workspace !== this.workspace
    ) {
      throw new Error(`Select a saved Thread before ${verb}`);
    }
    if (runtime.status !== "idle") {
      throw new Error(`Wait for the current turn to finish before ${verb}`);
    }
    const supported =
      operation === "fork"
        ? runtime.operations.forkMessage
        : runtime.operations.treeNavigation;
    if (!supported) {
      throw new Error(`This Agent does not support ${title}`);
    }
    if (runtime.sessionOperation) {
      throw new Error("Wait for the current Thread operation to finish");
    }
    return { record, runtime };
  }

  private requireRecord(id: string): StoredThread {
    const record = this.findRecord(id);
    if (!record) {
      throw new Error(`Unknown Thread: ${id}`);
    }
    return record;
  }

  private static copyRecord(record: ThreadData): StoredThread {
    return {
      ...record,
      ...(record.usage ? { usage: { ...record.usage } } : {}),
    };
  }

  private async apply(
    change: Parameters<ProfileDatabase["apply"]>[0]
  ): Promise<void> {
    const previous = this.persistence;
    const operation = (async () => {
      await previous;
      await this.database.apply(change);
    })();
    this.persistence = (async () => {
      try {
        await operation;
      } catch {
        // Keep later independent writes available after one failed write.
      }
    })();
    await operation;
  }

  private async register(record: StoredThread): Promise<void> {
    await this.selectThread(record.workspace, record.id);
  }

  private async selectThread(
    workspace: string,
    threadId?: string,
    focusRequest?: string
  ): Promise<void> {
    await this.apply({
      ...(isNonEmpty(threadId) ? { threadId } : {}),
      ...(isNonEmpty(focusRequest) ? { focusRequest } : {}),
      type: "selectThread",
      workspace,
    });
  }

  private emit(change?: ThreadsChange): void {
    for (const listener of this.listeners) {
      listener(change);
    }
  }
}
