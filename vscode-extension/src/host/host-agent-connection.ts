/* oxlint-disable max-classes-per-file, no-use-before-define, promise/prefer-await-to-callbacks -- coordinator and its private connection share one protocol state machine */
import type {
  CreateElicitationRequest,
  RequestPermissionRequest,
  SessionUpdate,
} from "@agentclientprotocol/sdk";

import { ThreadTranscript } from "../../../shared/acp/transcript-restore";
import type { TranscriptEvent } from "../../../shared/acp/transcript-restore";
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
  AgentSession,
  AgentUpdate,
  PromptImage,
} from "../threads/model";
import type { HostEvent } from "./host-client";

interface HostTransport {
  supports?: (feature: string) => boolean | undefined;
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
  private readonly extensions?: (agentId: AgentId) => AcpExtension | undefined;
  private readonly interactions = new Map<
    string,
    { connection: HostAgentConnection; event: HostEvent }
  >();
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
    for (const [id, pending] of this.interactions) {
      if (pending.connection === connection) {
        this.interactions.delete(id);
        this.deferredInteractions.set(id, pending.event);
      }
    }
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
      case "acpUpdate": {
        if ("transcriptPosition" in event) {
          this.connectionFor(event)?.liveTranscript(event);
        } else {
          this.update(event);
        }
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
    const pending = { connection, event };
    this.interactions.set(event.interactionId, pending);
    try {
      // The signed Host receives this request from the ACP SDK before forwarding it.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- required request fields are checked above.
      const request = event.request as unknown as RequestPermissionRequest;
      const response = await connection.handlers.permission({
        ...permissionRequest(request),
        id: event.interactionId,
      });
      if (this.interactions.get(event.interactionId) !== pending) {
        return;
      }
      await this.transport.request("acpRespondPermission", {
        interactionId: event.interactionId,
        response: permissionResponse(response),
      });
    } catch (error) {
      if (this.interactions.get(event.interactionId) !== pending) {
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
      if (this.interactions.get(event.interactionId) === pending) {
        this.interactions.delete(event.interactionId);
      }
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
    const pending = { connection, event };
    this.interactions.set(event.interactionId, pending);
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
      if (this.interactions.get(event.interactionId) !== pending) {
        return;
      }
      await this.transport.request("acpRespondElicitation", {
        interactionId: event.interactionId,
        response: elicitationResponse(request, response),
      });
    } catch (error) {
      if (this.interactions.get(event.interactionId) !== pending) {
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
      if (this.interactions.get(event.interactionId) === pending) {
        this.interactions.delete(event.interactionId);
      }
    }
  }
}

class HostAgentConnection implements AgentConnection {
  private transcript?: ThreadTranscript;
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
    if (
      this.coordinator.transport.supports?.("positionedTranscript") === false
    ) {
      throw new Error(
        "Installed Host lacks transcript restore support. Update the Host when no turns are active."
      );
    }
    this.transcript?.dispose();
    this.threadId = known.id;
    const restore = new ThreadTranscript(known.id);
    this.transcript = restore;
    let loaded: HostThread | undefined;
    await restore.restore(
      async (signal) => {
        const thread = hostThread(
          await this.coordinator.transport.request("threadLoad", {
            threadId: known.id,
          })
        );
        signal.throwIfAborted();
        if (thread.id !== known.id) {
          throw new Error("Mischief Host loaded another Thread ID");
        }
        this.assign(thread);
        if (thread.name !== undefined) {
          this.syncTitle(thread.name, thread.manualName === true);
        }
        loaded = thread;
        return await this.coordinator.transport.request("threadTranscript", {
          threadId: thread.id,
        });
      },
      (events) => {
        for (const event of events) {
          this.presentTranscript(event);
        }
      }
    );
    if (this.disposed || this.transcript !== restore || loaded === undefined) {
      throw new Error("Thread transcript restore was interrupted");
    }
    const hostError = this.coordinator.surfaceError(loaded);
    if (hostError !== undefined) {
      throw new Error(hostError);
    }
    return agentSession(loaded);
  }

  resetTranscript(): void {
    this.transcript?.dispose();
    this.transcript = undefined;
  }

  hasOlder(): boolean {
    return this.transcript?.hasOlder === true;
  }

  async older(): Promise<{ hasOlder: boolean; updates: AgentUpdate[] }> {
    this.requireActive();
    const { threadId } = this;
    const updates: AgentUpdate[] = [];
    if (this.transcript && threadId !== undefined) {
      await this.transcript.older(
        async (_signal, cursor) =>
          await this.coordinator.transport.request("threadTranscript", {
            cursor,
            threadId,
          }),
        (events) => {
          for (const event of events) {
            const update = this.translateTranscript(event);
            if (update) {
              updates.push(update);
            }
          }
        }
      );
    }
    return { hasOlder: this.hasOlder(), updates };
  }

  liveTranscript(value: HostEvent): void {
    if (this.threadId !== undefined) {
      this.transcript ??= new ThreadTranscript(this.threadId);
      const event = this.transcript.live(value);
      if (event) {
        this.presentTranscript(event);
      }
    }
  }

  private presentTranscript(event: TranscriptEvent): void {
    const update = this.translateTranscript(event);
    if (update) {
      this.handlers.update(update);
    }
  }

  private translateTranscript(event: TranscriptEvent): AgentUpdate | undefined {
    // The signed Host forwards SDK-parsed updates inside the validated transcript envelope.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the Host keeps the SDK value unchanged.
    const update = event.update as SessionUpdate;
    return translateSessionUpdate(
      update,
      isRecord(event.meta) ? event.meta : undefined,
      this.coordinator.extension(this.agentId)
    );
  }

  async submit(
    cwd: string,
    text: string,
    images: PromptImage[],
    start: boolean
  ): Promise<void> {
    this.cwd = cwd;
    await this.threadCommand("threadPrompt", {
      client: "vscode",
      images,
      text,
      ...(start ? { agentId: this.agentId, cwd } : {}),
    });
  }

  async reserve(cwd: string): Promise<void> {
    this.cwd = cwd;
    await this.threadCommand("threadCreate", {
      agentId: this.agentId,
      cwd,
      deferSession: true,
    });
  }

  async retry(): Promise<void> {
    await this.threadCommand("threadRetry", { client: "vscode" });
  }

  async stop(): Promise<void> {
    await this.threadCommand("threadCancel");
  }

  async steer(
    operation: "clear" | "remove" | "send",
    queuedId?: string
  ): Promise<void> {
    await this.threadCommand("threadSteer", { operation, promptId: queuedId });
  }

  private async threadCommand(
    action: string,
    fields?: Record<string, unknown>
  ): Promise<void> {
    this.requireActive();
    if (
      action !== "threadCancel" &&
      this.coordinator.transport.supports?.("hostTurnQueue") === false
    ) {
      throw new Error(
        "Installed Host lacks Thread turn support. Update the Host when no turns are active."
      );
    }
    if (this.threadId === undefined) {
      throw new Error("Mischief Host Thread is not loaded");
    }
    await this.coordinator.transport.request(action, {
      ...fields,
      threadId: this.threadId,
    });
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
    this.transcript?.dispose();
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
