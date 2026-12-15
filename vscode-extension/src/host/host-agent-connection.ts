/* oxlint-disable max-classes-per-file, no-use-before-define, promise/prefer-await-to-callbacks -- coordinator and its private connection share one protocol state machine */
import type {
  CreateElicitationRequest,
  RequestPermissionRequest,
  SessionUpdate,
} from "@agentclientprotocol/sdk";

import { isAgentId } from "../../../shared/threads/record";
import type { AgentId } from "../agents/update";
import {
  configOptions,
  elicitationRequest,
  elicitationResponse,
  permissionRequest,
  permissionResponse,
  translateSessionUpdate,
} from "../threads/acp/acp";
import type { AcpExtension } from "../threads/acp/models";
import type {
  AgentConnection,
  AgentConnectionContext,
  AgentConnectionFactory,
  AgentHandlers,
  AgentHistoryEntry,
  AgentPromptResult,
  AgentSession,
  AgentUpdate,
  PromptImage,
} from "../threads/model";
import type { HostEvent } from "./host-client";

interface HostTransport {
  onEvent: (listener: (event: HostEvent) => void) => () => void;
  request: (
    action: string,
    fields?: Record<string, unknown>
  ) => Promise<unknown>;
}

interface HostThread {
  agentId: AgentId;
  configOptions?: unknown[] | null;
  error?: string;
  id: string;
  manualName?: boolean;
  name?: string;
  operations?: {
    branchSummary: boolean;
    forkMessage: boolean;
    treeNavigation: boolean;
  };
  sessionId?: string;
  workspace: string;
}

interface PendingPrompt {
  reject: (error: Error) => void;
  resolve: (result: AgentPromptResult) => void;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const hostOperations = (
  value: unknown
): HostThread["operations"] | undefined => {
  if (value === undefined) {
    return undefined;
  }
  if (
    !isRecord(value) ||
    typeof value.branchSummary !== "boolean" ||
    typeof value.forkMessage !== "boolean" ||
    typeof value.treeNavigation !== "boolean"
  ) {
    throw new Error("Mischief Host returned invalid Agent operations");
  }
  return {
    branchSummary: value.branchSummary,
    forkMessage: value.forkMessage,
    treeNavigation: value.treeNavigation,
  };
};

// oxlint-disable-next-line complexity -- validates each field of the Host Thread protocol envelope.
const hostThread = (value: unknown): HostThread => {
  if (
    !isRecord(value) ||
    typeof value.agentId !== "string" ||
    !isAgentId(value.agentId) ||
    typeof value.id !== "string" ||
    typeof value.workspace !== "string" ||
    (value.sessionId !== undefined && typeof value.sessionId !== "string") ||
    (value.configOptions !== undefined &&
      value.configOptions !== null &&
      !Array.isArray(value.configOptions)) ||
    (value.error !== undefined && typeof value.error !== "string") ||
    (value.manualName !== undefined && typeof value.manualName !== "boolean") ||
    (value.name !== undefined && typeof value.name !== "string")
  ) {
    throw new Error("Mischief Host returned an invalid Thread");
  }
  return {
    agentId: value.agentId,
    ...(value.configOptions === undefined
      ? {}
      : { configOptions: value.configOptions }),
    ...(value.error === undefined ? {} : { error: value.error }),
    id: value.id,
    ...(value.manualName === undefined ? {} : { manualName: value.manualName }),
    ...(value.name === undefined ? {} : { name: value.name }),
    ...(value.operations === undefined
      ? {}
      : { operations: hostOperations(value.operations) }),
    ...(value.sessionId === undefined ? {} : { sessionId: value.sessionId }),
    workspace: value.workspace,
  };
};

const transcriptPage = (
  value: unknown
): { cursor: number | null; events: unknown[] } => {
  if (
    !isRecord(value) ||
    !Array.isArray(value.events) ||
    (value.cursor !== null &&
      (typeof value.cursor !== "number" ||
        !Number.isSafeInteger(value.cursor) ||
        value.cursor < 0))
  ) {
    throw new Error("Mischief Host returned an invalid transcript page");
  }
  return { cursor: value.cursor, events: value.events };
};

const promptId = (value: unknown): string => {
  if (!isRecord(value) || typeof value.promptId !== "string") {
    throw new Error("Mischief Host returned an invalid prompt result");
  }
  return value.promptId;
};

const unsupported = async (operation: string): Promise<never> =>
  await Promise.reject(
    new Error(`Mischief Host does not support ${operation} yet`)
  );

const agentSession = (thread: HostThread): AgentSession => {
  if (thread.sessionId === undefined) {
    throw new Error("Mischief Host Thread has no session");
  }
  // The signed Host forwards ACP SDK-parsed options over the private versioned protocol.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the array envelope is validated above.
  const rawOptions = thread.configOptions as Parameters<
    typeof configOptions
  >[0];
  return {
    configOptions: configOptions(rawOptions),
    operations: thread.operations ?? {
      branchSummary: false,
      forkMessage: false,
      treeNavigation: false,
    },
    sessionId: thread.sessionId,
  };
};

class HostAgentCoordinator {
  private readonly connections = new Set<HostAgentConnection>();
  private readonly deferredInteractions = new Map<string, HostEvent>();
  private readonly completed = new Map<string, AgentPromptResult | Error>();
  private readonly extensions?: (agentId: AgentId) => AcpExtension | undefined;
  private readonly interactions = new Set<string>();
  private readonly pending = new Map<string, PendingPrompt>();
  private readonly surfacedErrors = new Set<string>();
  private readonly threads = new Map<string, HostThread>();
  readonly transport: HostTransport;

  constructor(
    transport: HostTransport,
    extensions?: (agentId: AgentId) => AcpExtension | undefined
  ) {
    this.transport = transport;
    this.extensions = extensions;
    transport.onEvent((event) => {
      this.event(event);
    });
  }

  connection(
    handlers: AgentHandlers,
    agentId: AgentId,
    context?: AgentConnectionContext
  ): AgentConnection {
    const connection = new HostAgentConnection(
      this,
      handlers,
      agentId,
      context?.threadId
    );
    this.connections.add(connection);
    return connection;
  }

  remove(connection: HostAgentConnection): void {
    this.connections.delete(connection);
  }

  attached(connection: HostAgentConnection): void {
    for (const [id, event] of this.deferredInteractions) {
      if (this.connectionFor(event) !== connection) {
        continue;
      }
      this.deferredInteractions.delete(id);
      if (event.type === "acpPermission") {
        void this.permission(event);
      } else if (event.type === "acpElicitation") {
        void this.elicitation(event);
      }
    }
  }

  threadFor(agentId: AgentId, sessionId: string, cwd?: string): HostThread {
    const thread = [...this.threads.values()].find(
      (candidate) =>
        candidate.agentId === agentId &&
        candidate.sessionId === sessionId &&
        (cwd === undefined || candidate.workspace === cwd)
    );
    if (!thread) {
      throw new Error("Thread is not owned by the Mischief Host");
    }
    return thread;
  }

  remember(thread: HostThread): void {
    this.threads.set(thread.id, thread);
  }

  replay(threadId: string, events: unknown[]): void {
    for (const event of events) {
      this.transcriptUpdate(threadId, event);
      if (isRecord(event)) {
        this.update({ ...event, type: "acpUpdate" });
      }
    }
  }

  olderUpdates(threadId: string, events: unknown[]): AgentUpdate[] {
    return events.flatMap((event) => {
      const update = this.transcriptUpdate(threadId, event);
      return update ? [update] : [];
    });
  }

  private transcriptUpdate(
    threadId: string,
    event: unknown
  ): AgentUpdate | undefined {
    if (
      !isRecord(event) ||
      event.type !== "acpUpdate" ||
      event.threadId !== threadId ||
      !isRecord(event.update) ||
      typeof event.update.sessionUpdate !== "string"
    ) {
      throw new TypeError(
        "Mischief Host returned an invalid Thread transcript"
      );
    }
    const thread = this.threads.get(threadId);
    // The signed Host forwards SDK-parsed session updates over the private protocol.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- validated protocol envelope above.
    const update = event.update as SessionUpdate;
    return translateSessionUpdate(
      update,
      isRecord(event.meta) ? event.meta : undefined,
      thread ? this.extension(thread.agentId) : undefined
    );
  }

  hasThread(id: string): boolean {
    return this.threads.has(id);
  }

  surfaceError(thread: HostThread): string | undefined {
    if (thread.error === undefined || this.surfacedErrors.has(thread.id)) {
      return undefined;
    }
    this.surfacedErrors.add(thread.id);
    return thread.error;
  }

  extension(agentId: AgentId): AcpExtension | undefined {
    return this.extensions?.(agentId);
  }

  async waitForPrompt(id: string): Promise<AgentPromptResult> {
    const completed = this.completed.get(id);
    if (completed) {
      this.completed.delete(id);
      if (completed instanceof Error) {
        throw completed;
      }
      return completed;
    }
    // oxlint-disable-next-line promise/avoid-new -- completion arrives asynchronously from the Host by prompt ID.
    return await new Promise<AgentPromptResult>((resolve, reject) => {
      this.pending.set(id, { reject, resolve });
    });
  }

  // oxlint-disable-next-line complexity -- one protocol boundary dispatches the complete Host event union.
  private event(event: HostEvent): void {
    switch (event.type) {
      case "threads": {
        if (Array.isArray(event.threads)) {
          for (const candidate of event.threads) {
            try {
              const thread = hostThread(candidate);
              this.remember(thread);
              if (thread.configOptions !== undefined) {
                this.connectionFor({
                  threadId: thread.id,
                  type: "threads",
                })?.handlers.update({
                  options: agentSession(thread).configOptions,
                  type: "config",
                });
              }
              if (thread.name !== undefined) {
                this.connectionFor({
                  threadId: thread.id,
                  type: "threads",
                })?.syncTitle(thread.name, thread.manualName === true);
              }
            } catch {
              // Ignore one malformed snapshot entry; command responses remain strictly validated.
            }
          }
        }
        break;
      }
      case "threadRenamed": {
        if (
          typeof event.threadId === "string" &&
          typeof event.name === "string"
        ) {
          this.connectionFor(event)?.renamed(event.name);
        }
        break;
      }
      case "threadRemoved": {
        if (typeof event.threadId === "string") {
          this.connectionFor(event)?.removed();
          this.threads.delete(event.threadId);
        }
        break;
      }
      case "threadPromptComplete": {
        if (
          typeof event.promptId === "string" &&
          (event.stopReason === "completed" || event.stopReason === "cancelled")
        ) {
          this.completePrompt(event.promptId, { stopReason: event.stopReason });
        }
        break;
      }
      case "threadPromptError": {
        if (
          typeof event.promptId === "string" &&
          typeof event.message === "string"
        ) {
          this.failPrompt(event.promptId, new Error(event.message));
        }
        break;
      }
      case "acpUpdate": {
        this.update(event);
        break;
      }
      case "acpPermission": {
        void this.permission(event);
        break;
      }
      case "acpElicitation": {
        void this.elicitation(event);
        break;
      }
      case "acpInteractionResolved": {
        if (typeof event.interactionId === "string") {
          this.deferredInteractions.delete(event.interactionId);
          this.interactions.delete(event.interactionId);
          this.connectionFor(event)?.handlers.interactionResolved?.(
            event.interactionId
          );
        }
        break;
      }
      case "acpError": {
        if (
          typeof event.agentId === "string" &&
          typeof event.message === "string"
        ) {
          for (const connection of this.connections) {
            if (connection.agentId === event.agentId) {
              connection.handlers.error(new Error(event.message));
            }
          }
        }
        break;
      }
      default: {
        break;
      }
    }
  }

  private connectionFor(event: HostEvent): HostAgentConnection | undefined {
    let { threadId } = event;
    if (
      typeof threadId !== "string" &&
      isRecord(event.request) &&
      typeof event.request.sessionId === "string"
    ) {
      const { sessionId } = event.request;
      threadId = [...this.threads.values()].find(
        (thread) => thread.sessionId === sessionId
      )?.id;
    }
    if (typeof threadId !== "string") {
      return undefined;
    }
    return [...this.connections].find(
      (connection) => connection.threadId === threadId
    );
  }

  private update(event: HostEvent): void {
    const connection = this.connectionFor(event);
    if (
      !connection ||
      !isRecord(event.update) ||
      typeof event.update.sessionUpdate !== "string"
    ) {
      return;
    }
    // The signed Host receives this value from the ACP SDK's parsed SessionUpdate callback.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- outer private-protocol fields are validated above.
    const update = event.update as SessionUpdate;
    const translated = translateSessionUpdate(
      update,
      isRecord(event.meta) ? event.meta : undefined,
      this.extension(connection.agentId)
    );
    if (translated) {
      connection.handlers.update(translated);
    }
  }

  private async permission(event: HostEvent): Promise<void> {
    const connection = this.connectionFor(event);
    if (!connection && typeof event.interactionId === "string") {
      this.deferredInteractions.set(event.interactionId, event);
      return;
    }
    if (
      !connection ||
      typeof event.interactionId !== "string" ||
      this.interactions.has(event.interactionId) ||
      !isRecord(event.request) ||
      !Array.isArray(event.request.options) ||
      !isRecord(event.request.toolCall)
    ) {
      return;
    }
    this.interactions.add(event.interactionId);
    try {
      // The signed Host receives this request from the ACP SDK before forwarding it.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- required request fields are checked above.
      const request = event.request as unknown as RequestPermissionRequest;
      const response = await connection.handlers.permission({
        ...permissionRequest(request),
        id: event.interactionId,
      });
      if (!this.interactions.has(event.interactionId)) {
        return;
      }
      await this.transport.request("acpRespondPermission", {
        interactionId: event.interactionId,
        response: permissionResponse(response),
      });
    } catch (error) {
      if (!this.interactions.has(event.interactionId)) {
        return;
      }
      connection.handlers.error(
        error instanceof Error ? error : new Error(String(error))
      );
      try {
        await this.transport.request("acpRespondPermission", {
          interactionId: event.interactionId,
          response: { outcome: { outcome: "cancelled" } },
        });
      } catch (responseError) {
        connection.handlers.error(
          responseError instanceof Error
            ? responseError
            : new Error(String(responseError))
        );
      }
    } finally {
      this.interactions.delete(event.interactionId);
    }
  }

  private async elicitation(event: HostEvent): Promise<void> {
    const connection = this.connectionFor(event);
    if (!connection && typeof event.interactionId === "string") {
      this.deferredInteractions.set(event.interactionId, event);
      return;
    }
    if (
      !connection ||
      typeof event.interactionId !== "string" ||
      this.interactions.has(event.interactionId) ||
      !isRecord(event.request) ||
      event.request.mode !== "form" ||
      typeof event.request.message !== "string" ||
      !isRecord(event.request.requestedSchema)
    ) {
      return;
    }
    this.interactions.add(event.interactionId);
    try {
      // The signed Host receives this request from the ACP SDK before forwarding it.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- form request envelope is checked above.
      const request = event.request as unknown as Extract<
        CreateElicitationRequest,
        { mode: "form" }
      >;
      const response = await connection.handlers.elicitation({
        ...elicitationRequest(request),
        id: event.interactionId,
      });
      if (!this.interactions.has(event.interactionId)) {
        return;
      }
      await this.transport.request("acpRespondElicitation", {
        interactionId: event.interactionId,
        response: elicitationResponse(request, response),
      });
    } catch (error) {
      if (!this.interactions.has(event.interactionId)) {
        return;
      }
      connection.handlers.error(
        error instanceof Error ? error : new Error(String(error))
      );
      try {
        await this.transport.request("acpRespondElicitation", {
          interactionId: event.interactionId,
          response: { action: "cancel" },
        });
      } catch (responseError) {
        connection.handlers.error(
          responseError instanceof Error
            ? responseError
            : new Error(String(responseError))
        );
      }
    } finally {
      this.interactions.delete(event.interactionId);
    }
  }

  private completePrompt(id: string, result: AgentPromptResult): void {
    const pending = this.pending.get(id);
    if (pending) {
      this.pending.delete(id);
      pending.resolve(result);
    } else {
      this.rememberCompletion(id, result);
    }
  }

  private failPrompt(id: string, error: Error): void {
    const pending = this.pending.get(id);
    if (pending) {
      this.pending.delete(id);
      pending.reject(error);
    } else {
      this.rememberCompletion(id, error);
    }
  }

  private rememberCompletion(
    id: string,
    result: AgentPromptResult | Error
  ): void {
    this.completed.set(id, result);
    if (this.completed.size > 1000) {
      const oldest = this.completed.keys().next().value;
      if (typeof oldest === "string") {
        this.completed.delete(oldest);
      }
    }
  }
}

class HostAgentConnection implements AgentConnection {
  private cursor: number | null = null;
  readonly agentId: AgentId;
  readonly handlers: AgentHandlers;
  private readonly coordinator: HostAgentCoordinator;
  private cwd?: string;
  private disposed = false;
  private removing = false;
  threadId?: string;

  constructor(
    coordinator: HostAgentCoordinator,
    handlers: AgentHandlers,
    agentId: AgentId,
    threadId?: string
  ) {
    this.coordinator = coordinator;
    this.handlers = handlers;
    this.agentId = agentId;
    this.threadId = threadId;
  }

  async create(cwd: string, threadId?: string): Promise<AgentSession> {
    this.requireActive();
    this.cwd = cwd;
    const requestedId = threadId ?? this.threadId;
    const thread = hostThread(
      await this.coordinator.transport.request("threadCreate", {
        agentId: this.agentId,
        cwd,
        ...(requestedId === undefined ? {} : { threadId: requestedId }),
      })
    );
    if (requestedId !== undefined && thread.id !== requestedId) {
      throw new Error("Mischief Host returned another Thread ID");
    }
    this.assign(thread);
    return agentSession(thread);
  }

  async load(sessionId: string, cwd: string): Promise<AgentSession> {
    this.requireActive();
    this.cwd = cwd;
    let known: HostThread;
    try {
      known = this.coordinator.threadFor(this.agentId, sessionId, cwd);
    } catch (error) {
      if (
        this.threadId === undefined ||
        this.coordinator.hasThread(this.threadId)
      ) {
        throw error;
      }
      known = hostThread(
        await this.coordinator.transport.request("threadAdopt", {
          agentId: this.agentId,
          cwd,
          sessionId,
          threadId: this.threadId,
        })
      );
      this.coordinator.remember(known);
    }
    const thread = hostThread(
      await this.coordinator.transport.request("threadLoad", {
        threadId: known.id,
      })
    );
    if (thread.id !== known.id) {
      throw new Error("Mischief Host loaded another Thread ID");
    }
    this.assign(thread);
    if (thread.name !== undefined) {
      this.syncTitle(thread.name, thread.manualName === true);
    }
    const hostError = this.coordinator.surfaceError(thread);
    if (hostError !== undefined) {
      throw new Error(hostError);
    }
    const page = transcriptPage(
      await this.coordinator.transport.request("threadTranscript", {
        threadId: thread.id,
      })
    );
    this.cursor = page.cursor;
    this.coordinator.replay(thread.id, page.events);
    return agentSession(thread);
  }

  hasOlder(): boolean {
    return this.cursor !== null;
  }

  async older(): Promise<{ hasOlder: boolean; updates: AgentUpdate[] }> {
    this.requireActive();
    const { cursor } = this;
    if (cursor === null || this.threadId === undefined) {
      return { hasOlder: false, updates: [] };
    }
    const page = transcriptPage(
      await this.coordinator.transport.request("threadTranscript", {
        cursor,
        threadId: this.threadId,
      })
    );
    if (page.cursor !== null && page.cursor >= cursor) {
      throw new Error(
        "Mischief Host returned a non-advancing transcript cursor"
      );
    }
    const updates = this.coordinator.olderUpdates(this.threadId, page.events);
    this.cursor = page.cursor;
    return { hasOlder: this.hasOlder(), updates };
  }

  async prompt(
    sessionId: string,
    text: string,
    images: PromptImage[]
  ): Promise<AgentPromptResult> {
    this.requireSession(sessionId);
    const id = promptId(
      await this.coordinator.transport.request("threadPrompt", {
        client: "vscode",
        images,
        text,
        threadId: this.threadId,
      })
    );
    return await this.coordinator.waitForPrompt(id);
  }

  async authenticate(methodId: string): Promise<void> {
    this.requireActive();
    if (this.cwd === undefined) {
      throw new Error("Agent Workspace is not selected");
    }
    await this.coordinator.transport.request("agentAuthenticate", {
      agentId: this.agentId,
      cwd: this.cwd,
      methodId,
    });
  }

  async cancel(sessionId: string): Promise<void> {
    this.requireSession(sessionId);
    await this.coordinator.transport.request("threadCancel", {
      threadId: this.threadId,
    });
  }

  async history(cwd: string): Promise<AgentHistoryEntry[]> {
    this.requireActive();
    this.cwd = cwd;
    const value = await this.coordinator.transport.request("agentHistory", {
      agentId: this.agentId,
      cwd,
    });
    if (!Array.isArray(value)) {
      throw new TypeError("Mischief Host returned invalid Agent history");
    }
    return value.map((candidate) => {
      if (
        !isRecord(candidate) ||
        typeof candidate.sessionId !== "string" ||
        typeof candidate.cwd !== "string" ||
        (candidate.title !== undefined &&
          typeof candidate.title !== "string") ||
        (candidate.updatedAt !== undefined &&
          typeof candidate.updatedAt !== "string")
      ) {
        throw new TypeError("Mischief Host returned invalid Agent history");
      }
      return {
        cwd: candidate.cwd,
        ...(isRecord(candidate.meta)
          ? this.coordinator
              .extension(this.agentId)
              ?.sessionPreview?.(candidate.meta)
          : {}),
        owner: "host",
        sessionId: candidate.sessionId,
        ...(candidate.title === undefined ? {} : { title: candidate.title }),
        ...(candidate.updatedAt === undefined
          ? {}
          : { updatedAt: candidate.updatedAt }),
      };
    });
  }

  async forkMessage(
    sessionId: string,
    cwd: string,
    messageId: string,
    forkId?: string
  ): Promise<AgentSession> {
    this.requireSession(sessionId);
    if (cwd !== this.cwd || forkId === undefined) {
      throw new Error("Invalid Host Thread fork request");
    }
    const thread = hostThread(
      await this.coordinator.transport.request("threadFork", {
        forkId,
        messageId,
        threadId: this.threadId,
      })
    );
    if (
      thread.id !== forkId ||
      thread.agentId !== this.agentId ||
      thread.workspace !== cwd
    ) {
      throw new Error("Mischief Host returned another forked Thread");
    }
    this.coordinator.remember(thread);
    return agentSession(thread);
  }

  async navigateTreeMessage(): Promise<never> {
    this.requireActive();
    return await unsupported("message tree navigation");
  }

  renamed(name: string): void {
    this.handlers.metadata?.({ manualName: true, name });
  }

  syncTitle(name: string, manualName: boolean): void {
    this.handlers.metadata?.({ manualName, name });
  }

  removed(): void {
    if (!this.removing) {
      this.handlers.metadata?.({ removed: true });
    }
  }

  async rename(name: string): Promise<void> {
    this.requireActive();
    await this.coordinator.transport.request("threadRename", {
      name,
      threadId: this.threadId,
    });
  }

  async remove(): Promise<void> {
    this.requireActive();
    this.removing = true;
    try {
      await this.coordinator.transport.request("threadRemove", {
        threadId: this.threadId,
      });
    } catch (error) {
      this.removing = false;
      throw error;
    }
  }

  async setConfig(
    sessionId: string,
    configId: string,
    value: string | boolean
  ): Promise<void> {
    this.requireSession(sessionId);
    await this.coordinator.transport.request("threadSetConfig", {
      configId,
      threadId: this.threadId,
      value,
    });
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.coordinator.remove(this);
  }

  private assign(thread: HostThread): void {
    if (thread.agentId !== this.agentId) {
      throw new Error("Mischief Host returned a Thread for another Agent");
    }
    if (thread.sessionId === undefined) {
      throw new Error(thread.error ?? "Mischief Host did not create a session");
    }
    this.threadId = thread.id;
    this.coordinator.remember(thread);
    this.coordinator.attached(this);
  }

  private requireActive(): void {
    if (this.disposed) {
      throw new Error("Mischief Host connection is closed");
    }
  }

  private requireSession(sessionId: string): void {
    this.requireActive();
    if (this.threadId === undefined) {
      throw new Error("Mischief Host Thread is not loaded");
    }
    const thread = this.coordinator.threadFor(this.agentId, sessionId);
    if (thread.id !== this.threadId) {
      throw new Error("Mischief Host session does not match this Thread");
    }
  }
}

export const hostConnectionFactory = (
  transport: HostTransport,
  extension?: (agentId: AgentId) => AcpExtension | undefined
): AgentConnectionFactory => {
  const coordinator = new HostAgentCoordinator(transport, extension);
  return (handlers, agentId, context) =>
    coordinator.connection(handlers, agentId, context);
};
