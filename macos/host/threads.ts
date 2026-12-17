/* oxlint-disable no-await-in-loop, promise/prefer-await-to-then, promise/prefer-await-to-callbacks -- queued prompts must run sequentially; synchronous ACP events dispatch durable async work */
import { randomUUID } from "node:crypto";
import path from "node:path";

import type { SessionUpdate } from "@agentclientprotocol/sdk";

import { isAgentId, THREAD_UUID_PATTERN } from "../../shared/threads/record.js";
import type {
  ThreadClient,
  ThreadRecord,
} from "../../shared/threads/record.js";
import type { HostAcpEvent } from "./acp-manager.js";
import { HostThreadStore } from "./thread-store.js";

export type HostThreadRecord = ThreadRecord;
type HostThreadSession = HostThreadRecord & {
  commands?: HostCommand[];
  configOptions?: unknown[] | null;
  operations?: HostOperations;
};
interface HostCommand {
  description: string;
  inputHint?: string;
  name: string;
  skill?: boolean;
  source?: string;
}

interface PromptImage {
  data: string;
  mimeType: string;
}

interface QueuedPrompt {
  client?: ThreadClient;
  id: string;
  images: PromptImage[];
  text: string;
}

type PositionedUpdate = Extract<HostAcpEvent, { type: "acpUpdate" }> & {
  threadId: string;
  transcriptPosition: number;
};

interface HostOperations {
  branchSummary: boolean;
  forkMessage: boolean;
  treeNavigation: boolean;
}

interface HostAcpSession {
  configOptions?: unknown[] | null;
  operations: HostOperations;
  sessionId: string;
}

interface HostThreadAcp {
  cancel: (agentId: string, sessionId: string) => Promise<void>;
  release?: (agentId: string, sessionId: string) => void;
  create: (agentId: string, cwd: string) => Promise<HostAcpSession>;
  forkMessage?: (
    agentId: string,
    sessionId: string,
    cwd: string,
    messageId: string
  ) => Promise<HostAcpSession>;
  history?: (
    agentId: string,
    cwd: string
  ) => Promise<{ sessionId: string; title?: string }[]>;
  load: (
    agentId: string,
    sessionId: string,
    cwd: string
  ) => Promise<HostAcpSession>;
  prompt: (
    agentId: string,
    sessionId: string,
    text: string,
    images: PromptImage[]
  ) => Promise<"cancelled" | "completed">;
  setConfig: (
    agentId: string,
    sessionId: string,
    configId: string,
    value: string | boolean
  ) => Promise<void>;
}

export type ThreadNotice = "waiting" | "error" | "completed";
type NotifyThread = (
  notice: ThreadNotice,
  thread: Pick<HostThreadRecord, "id" | "name" | "workspace">,
  preview?: string
) => void;

/** Owns durable Thread identity and maps it to the Host's ACP sessions. */
export class HostThreads {
  private readonly acp: HostThreadAcp;
  private readonly store: HostThreadStore;
  private readonly emit: (message: unknown) => void;
  private notify?: NotifyThread;
  private readonly active = new Set<string>();
  private readonly cancelled = new Set<string>();
  private readonly creating = new Map<string, Promise<void>>();
  private readonly configOptions = new Map<string, unknown[] | null>();
  private readonly commands = new Map<string, HostCommand[]>();
  private readonly loaded = new Set<string>();
  private readonly loading = new Map<string, Promise<void>>();
  private readonly operations = new Map<string, HostOperations>();
  // shortcut: queued text is lost on Host crash, persist drafts if crash recovery must preserve queues.
  private readonly queues = new Map<string, QueuedPrompt[]>();
  private readonly failedPrompts = new Map<string, QueuedPrompt>();
  private readonly records = new Map<string, HostThreadRecord>();
  // shortcut: transcript snapshots are in memory until durable transcript storage is introduced.
  private readonly transcripts = new Map<string, PositionedUpdate[]>();

  private constructor(
    store: HostThreadStore,
    acp: HostThreadAcp,
    emit: (message: unknown) => void
  ) {
    this.store = store;
    this.acp = acp;
    this.emit = emit;
  }

  static async open(
    profilePath: string,
    acp: HostThreadAcp,
    emit: (message: unknown) => void,
    notify?: NotifyThread
  ): Promise<HostThreads> {
    const store = await HostThreadStore.open(profilePath);
    try {
      const threads = new HostThreads(store, acp, emit);
      for (const record of store.all()) {
        threads.records.set(record.id, record);
      }
      for (const record of threads.records.values()) {
        if (record.status === "running" || record.status === "waiting") {
          await threads.update(
            record,
            "error",
            "Host stopped during an active turn"
          );
        }
      }
      // Restored or interrupted records are not new notifications.
      threads.notify = notify;
      return threads;
    } catch (error) {
      store.close();
      throw error;
    }
  }

  snapshot(): HostThreadSession[] {
    return [...this.records.values()].map((record) =>
      this.sessionRecord(record)
    );
  }

  queueSnapshots(): unknown[] {
    return [...this.queues]
      .filter(([, queue]) => queue.length > 0)
      .map(([threadId]) => this.queueSnapshot(threadId));
  }

  // oxlint-disable-next-line eslint/require-await -- preserve async rejection for synchronous SQLite writes.
  async adopt(
    agentId: string,
    workspace: string,
    threadId: string,
    sessionId: string
  ): Promise<HostThreadRecord> {
    if (
      !isAgentId(agentId) ||
      !path.isAbsolute(workspace) ||
      !THREAD_UUID_PATTERN.test(threadId) ||
      sessionId.length === 0 ||
      sessionId.length > 32_768
    ) {
      throw new TypeError("Invalid adopted Thread request");
    }
    const existing = this.records.get(threadId);
    if (existing) {
      if (
        existing.agentId !== agentId ||
        existing.workspace !== workspace ||
        existing.sessionId !== sessionId
      ) {
        throw new Error(`Thread already exists: ${threadId}`);
      }
      return { ...existing };
    }
    if (
      [...this.records.values()].some(
        (record) => record.agentId === agentId && record.sessionId === sessionId
      )
    ) {
      throw new Error("Agent session is already owned by a Host Thread");
    }
    const now = new Date().toISOString();
    const record: HostThreadRecord = {
      agentId,
      createdAt: now,
      id: threadId,
      name: "Imported Thread",
      owner: "host",
      sessionId,
      status: "idle",
      updatedAt: now,
      version: 1,
      workspace,
      writtenAt: Date.now(),
    };
    this.store.save(record);
    this.records.set(threadId, record);
    this.changed();
    return { ...record };
  }

  private register(
    agentId: string,
    workspace: string,
    requestedId?: string,
    status: "idle" | "running" = "running"
  ): HostThreadRecord {
    if (
      !isAgentId(agentId) ||
      !path.isAbsolute(workspace) ||
      (requestedId !== undefined && !THREAD_UUID_PATTERN.test(requestedId))
    ) {
      throw new TypeError("Invalid new Thread request");
    }
    const now = new Date().toISOString();
    const record: HostThreadRecord = {
      agentId,
      createdAt: now,
      id: requestedId ?? randomUUID(),
      name: "New Thread",
      owner: "host",
      status,
      updatedAt: now,
      version: 1,
      workspace,
      writtenAt: Date.now(),
    };
    if (this.records.has(record.id)) {
      throw new Error(`Thread already exists: ${record.id}`);
    }
    this.store.save(record);
    this.records.set(record.id, record);
    this.changed();
    return record;
  }

  async create(
    agentId: string,
    workspace: string,
    requestedId?: string,
    deferSession = false
  ): Promise<HostThreadSession> {
    const record = this.register(
      agentId,
      workspace,
      requestedId,
      deferSession ? "idle" : "running"
    );
    if (deferSession) {
      return this.sessionRecord(record);
    }
    const creating = (async () => {
      try {
        await this.createSession(record);
        await this.update(record, "idle");
      } catch (error) {
        await this.update(
          record,
          "error",
          error instanceof Error ? error.message : String(error)
        );
      }
    })();
    this.creating.set(record.id, creating);
    try {
      await creating;
    } finally {
      if (this.creating.get(record.id) === creating) {
        this.creating.delete(record.id);
      }
    }
    return this.sessionRecord(record);
  }

  async load(threadId: string): Promise<HostThreadSession> {
    const record = this.require(threadId);
    await this.creating.get(threadId);
    if (record.sessionId !== undefined) {
      await this.ensureLoaded(record);
      void this.refreshTitle(record);
    }
    return this.sessionRecord(record);
  }

  async forkMessage(
    threadId: string,
    forkId: string,
    messageId: string
  ): Promise<HostThreadSession> {
    if (
      !THREAD_UUID_PATTERN.test(forkId) ||
      !messageId ||
      messageId.length > 32_768
    ) {
      throw new TypeError("Invalid Thread fork request");
    }
    const source = this.require(threadId);
    if (this.records.has(forkId) || forkId === threadId) {
      throw new Error(`Thread already exists: ${forkId}`);
    }
    if (
      this.active.has(threadId) ||
      source.status !== "idle" ||
      source.sessionId === undefined ||
      source.sessionId.length === 0
    ) {
      throw new Error("Stop the Thread before forking it");
    }
    await this.ensureLoaded(source);
    if (
      this.operations.get(threadId)?.forkMessage !== true ||
      this.acp.forkMessage === undefined
    ) {
      throw new Error("This Agent does not support Fork at a message");
    }
    const session = await this.acp.forkMessage(
      source.agentId,
      source.sessionId,
      source.workspace,
      messageId
    );
    if (
      [...this.records.values()].some(
        (record) =>
          record.agentId === source.agentId &&
          record.sessionId === session.sessionId
      )
    ) {
      throw new Error("Agent returned an existing Thread session");
    }
    const now = new Date().toISOString();
    const record: HostThreadRecord = {
      agentId: source.agentId,
      createdAt: now,
      id: forkId,
      manualName: true,
      name: `${source.name} (fork)`,
      owner: "host",
      sessionId: session.sessionId,
      status: "idle",
      updatedAt: now,
      version: 1,
      workspace: source.workspace,
      writtenAt: Date.now(),
    };
    this.store.save(record);
    this.records.set(forkId, record);
    this.rememberSession(forkId, session);
    this.loaded.add(forkId);
    this.changed();
    return this.sessionRecord(record);
  }

  async rename(threadId: string, candidate: string): Promise<void> {
    const name = candidate.trim();
    if (name.length === 0 || name.length > 200 || /[\r\n]/u.test(name)) {
      throw new TypeError("Invalid Thread name");
    }
    const record = this.require(threadId);
    record.name = name;
    record.manualName = true;
    await this.update(record, record.status, record.error);
    this.emit({ name, threadId, type: "threadRenamed" });
  }

  // oxlint-disable-next-line typescript/promise-function-async -- SQLite deletion is synchronous; retain the public Promise API.
  remove(threadId: string): Promise<void> {
    const record = this.require(threadId);
    if (this.active.has(threadId) || record.status === "waiting") {
      throw new Error("Stop the Thread before removing it");
    }
    this.store.remove(threadId);
    if (record.sessionId !== undefined) {
      this.acp.release?.(record.agentId, record.sessionId);
    }
    this.records.delete(threadId);
    this.creating.delete(threadId);
    this.loaded.delete(threadId);
    this.configOptions.delete(threadId);
    this.commands.delete(threadId);
    this.operations.delete(threadId);
    this.queues.delete(threadId);
    this.failedPrompts.delete(threadId);
    this.transcripts.delete(threadId);
    this.changed();
    this.emit({ threadId, type: "threadRemoved" });
    return Promise.resolve();
  }

  async retry(threadId: string, client?: ThreadClient): Promise<void> {
    const record = this.require(threadId);
    if (record.status !== "error" || this.active.has(threadId)) {
      throw new Error("Thread is not ready to retry");
    }
    const failed = this.failedPrompts.get(threadId);
    if (record.retryHasImages === true && failed === undefined) {
      throw new Error(
        "The Host no longer has the attachments. Resend the prompt with its images."
      );
    }
    if (record.retryText !== undefined) {
      await this.prompt(
        threadId,
        record.retryText,
        failed?.images ?? [],
        client
      );
      return;
    }
    await (record.sessionId === undefined
      ? this.createSession(record)
      : this.ensureLoaded(record));
    await this.update(record, "idle");
  }

  async prompt(
    threadId: string,
    text: string,
    images: PromptImage[] = [],
    client?: ThreadClient,
    start?: { agentId: string; workspace: string }
  ): Promise<{ position: number; promptId: string }> {
    if ((text.length === 0 && images.length === 0) || text.length > 1_000_000) {
      throw new TypeError("Invalid Thread prompt text");
    }
    const record = start
      ? this.register(start.agentId, start.workspace, threadId)
      : this.require(threadId);
    if (record.lastPromptClient !== client) {
      const updated = { ...record, lastPromptClient: client };
      this.store.save(updated);
      Object.assign(record, updated);
      this.changed();
    }
    const prompt = { client, id: randomUUID(), images, text };
    const queue = this.queues.get(threadId) ?? [];
    queue.push(prompt);
    this.queues.set(threadId, queue);
    this.queueChanged(threadId);
    if (!this.active.has(threadId)) {
      this.runQueue(record).catch((error: unknown) => {
        this.emit({
          message: error instanceof Error ? error.message : String(error),
          threadId,
          type: "error",
        });
      });
    }
    return await Promise.resolve({
      position: queue.length,
      promptId: prompt.id,
    });
  }

  async transcript(
    threadId: string,
    cursor?: number
  ): Promise<{ cursor: number | null; events: PositionedUpdate[] }> {
    const record = this.require(threadId);
    if (record.sessionId !== undefined) {
      await this.ensureLoaded(record);
    }
    const transcript = this.transcripts.get(threadId) ?? [];
    const end = cursor ?? transcript.length;
    if (!Number.isSafeInteger(end) || end < 0 || end > transcript.length) {
      throw new TypeError("Invalid transcript cursor");
    }
    let start = end;
    let bytes = 0;
    while (start > 0 && end - start < 256) {
      const size = Buffer.byteLength(JSON.stringify(transcript[start - 1]));
      if (start < end && bytes + size > 1024 * 1024) {
        break;
      }
      bytes += size;
      start -= 1;
    }
    return {
      cursor: start === 0 ? null : start,
      events: transcript.slice(start, end),
    };
  }

  async setConfig(
    threadId: string,
    configId: string,
    value: string | boolean
  ): Promise<void> {
    const record = this.require(threadId);
    if (record.sessionId === undefined || configId.length === 0) {
      throw new Error("Thread has no Agent session or invalid configuration");
    }
    await this.ensureLoaded(record);
    await this.acp.setConfig(record.agentId, record.sessionId, configId, value);
  }

  async cancel(threadId: string): Promise<void> {
    const record = this.require(threadId);
    const queue = this.queues.get(threadId) ?? [];
    const queued = this.active.has(threadId)
      ? queue.splice(1)
      : queue.splice(0);
    if (queued.length > 0) {
      this.returnDrafts(threadId, queued);
      this.queueChanged(threadId);
    }
    await this.cancelActive(record);
  }

  async steer(
    threadId: string,
    action: "clear" | "remove" | "send",
    promptId?: string
  ): Promise<void> {
    const record = this.require(threadId);
    const queue = this.queues.get(threadId);
    if (!queue || !this.active.has(threadId)) {
      return;
    }
    if (action === "clear") {
      queue.splice(1);
    } else {
      const index = queue.findIndex(({ id }) => id === promptId);
      if (index < 1) {
        return;
      }
      const [prompt] = queue.splice(index, 1);
      if (action === "send") {
        queue.splice(1, 0, prompt);
        this.queueChanged(threadId);
        await this.cancelActive(record);
        return;
      }
    }
    this.queueChanged(threadId);
  }

  private async cancelActive(record: HostThreadRecord): Promise<void> {
    if (this.active.has(record.id)) {
      this.cancelled.add(record.id);
      if (record.sessionId !== undefined) {
        await this.acp.cancel(record.agentId, record.sessionId);
      }
    }
  }

  // oxlint-disable-next-line complexity -- routes ACP updates, interactions, and load-time history.
  event(event: HostAcpEvent): void {
    if (event.type === "acpError") {
      this.emit(event);
      return;
    }
    let sessionId: string | undefined;
    if (event.type === "acpUpdate" || event.type === "acpInteractionResolved") {
      ({ sessionId } = event);
    } else if ("sessionId" in event.request) {
      ({ sessionId } = event.request);
    }
    const record = [...this.records.values()].find(
      (candidate) =>
        candidate.agentId === event.agentId &&
        candidate.sessionId !== undefined &&
        candidate.sessionId === sessionId
    );
    if (
      record &&
      (((event.type === "acpPermission" || event.type === "acpElicitation") &&
        record.status === "running") ||
        (event.type === "acpInteractionResolved" &&
          record.status === "waiting"))
    ) {
      this.update(
        record,
        event.type === "acpInteractionResolved" ? "running" : "waiting",
        undefined,
        event.type === "acpElicitation" ? event.request.message : undefined
      ).catch((error: unknown) => {
        this.emit({
          message: String(error),
          threadId: record.id,
          type: "error",
        });
      });
    }
    const outgoing = record ? { ...event, threadId: record.id } : event;
    if (record && event.type === "acpUpdate") {
      if (event.update.sessionUpdate === "usage_update") {
        record.usage = { size: event.update.size, used: event.update.used };
        this.update(record, record.status, record.error).catch(
          (error: unknown) => {
            this.emit({
              message: String(error),
              threadId: record.id,
              type: "error",
            });
          }
        );
        return;
      }
      if (event.update.sessionUpdate === "available_commands_update") {
        this.commands.set(
          record.id,
          event.update.availableCommands.map((command) => ({
            description: command.description,
            ...(typeof command.input?.hint === "string"
              ? { inputHint: command.input.hint }
              : {}),
            name: command.name,
            ...(record.agentId === "magpi-acp"
              ? { skill: command.name.startsWith("skill:") }
              : {}),
            ...(record.agentId === "magpi-acp" &&
            typeof command._meta?.["magpi-acp/command-source"] === "string"
              ? { source: command._meta["magpi-acp/command-source"] }
              : {}),
          }))
        );
        if (!this.loading.has(record.id)) {
          this.changed();
        }
        return;
      }
      if (event.update.sessionUpdate === "config_option_update") {
        this.configOptions.set(record.id, event.update.configOptions);
        if (!this.loading.has(record.id)) {
          this.changed();
          this.emit(outgoing);
        }
        return;
      }
      this.applyAgentTitle(record, event.update);
      const transcript = this.transcripts.get(record.id) ?? [];
      const positioned = {
        ...event,
        threadId: record.id,
        transcriptPosition: transcript.length,
      };
      transcript.push(positioned);
      this.transcripts.set(record.id, transcript);
      if (!this.loading.has(record.id)) {
        this.emit(positioned);
      }
      return;
    }
    this.emit(outgoing);
  }

  private applyAgentTitle(
    record: HostThreadRecord,
    update: SessionUpdate
  ): void {
    if (update.sessionUpdate !== "session_info_update") {
      return;
    }
    const title = update.title?.trim();
    if (
      record.manualName === true ||
      title === undefined ||
      title.length === 0 ||
      title.length > 200 ||
      /[\r\n]/u.test(title) ||
      title === record.name
    ) {
      return;
    }
    record.name = title;
    this.update(record, record.status, record.error).catch((error: unknown) => {
      this.emit({ message: String(error), threadId: record.id, type: "error" });
    });
  }

  private require(threadId: string): HostThreadRecord {
    const record = this.records.get(threadId);
    if (!record) {
      throw new Error(`Unknown Thread: ${threadId}`);
    }
    return record;
  }

  private sessionRecord(record: HostThreadRecord): HostThreadSession {
    return {
      ...record,
      ...(this.commands.has(record.id)
        ? { commands: this.commands.get(record.id) }
        : {}),
      ...(this.configOptions.has(record.id)
        ? { configOptions: this.configOptions.get(record.id) }
        : {}),
      ...(this.operations.has(record.id)
        ? { operations: this.operations.get(record.id) }
        : {}),
    };
  }

  private async createSession(record: HostThreadRecord): Promise<string> {
    const session = await this.acp.create(record.agentId, record.workspace);
    if (this.records.get(record.id) !== record) {
      this.acp.release?.(record.agentId, session.sessionId);
      throw new Error(`Unknown Thread: ${record.id}`);
    }
    record.sessionId = session.sessionId;
    this.rememberSession(record.id, session);
    this.loaded.add(record.id);
    return session.sessionId;
  }

  private rememberSession(threadId: string, session: HostAcpSession): void {
    if (session.configOptions !== undefined) {
      this.configOptions.set(threadId, session.configOptions);
    }
    this.operations.set(threadId, session.operations);
  }

  private async ensureLoaded(record: HostThreadRecord): Promise<void> {
    const { sessionId } = record;
    if (sessionId === undefined) {
      throw new Error("Thread has no Agent session");
    }
    if (this.loaded.has(record.id)) {
      return;
    }
    let loading = this.loading.get(record.id);
    if (!loading) {
      loading = (async () => {
        await Promise.resolve();
        const session = await this.acp.load(
          record.agentId,
          sessionId,
          record.workspace
        );
        this.rememberSession(record.id, session);
        this.loaded.add(record.id);
        this.changed();
      })();
      this.loading.set(record.id, loading);
    }
    try {
      await loading;
    } finally {
      if (this.loading.get(record.id) === loading) {
        this.loading.delete(record.id);
      }
    }
  }

  private responsePreview(threadId: string, start: number): string {
    const transcript = this.transcripts.get(threadId) ?? [];
    let text = "";
    let messageId: string | undefined;
    for (let index = start; index < transcript.length; index += 1) {
      const event = transcript[index];
      if (
        event?.type !== "acpUpdate" ||
        event.update.sessionUpdate !== "agent_message_chunk" ||
        event.update.content.type !== "text"
      ) {
        continue;
      }
      const next = event.update.messageId;
      if (next !== undefined && messageId !== undefined && next !== messageId) {
        text = "";
      }
      messageId = next ?? messageId;
      text += event.update.content.text.slice(0, 512 - text.length);
    }
    return text;
  }

  private async runQueue(record: HostThreadRecord): Promise<void> {
    if (this.active.has(record.id)) {
      return;
    }
    this.active.add(record.id);
    const queue = this.queues.get(record.id) ?? [];
    try {
      let prompt: QueuedPrompt | undefined;
      let completed = false;
      let transcriptStart = 0;
      [prompt] = queue;
      while (prompt !== undefined) {
        let prompting = false;
        try {
          await this.creating.get(record.id);
          record.retryText = prompt.text;
          record.retryHasImages = prompt.images.length > 0;
          await this.update(record, "running");
          let { sessionId } = record;
          if (sessionId === undefined) {
            sessionId = await this.createSession(record);
            await this.update(record, "running");
          } else {
            await this.ensureLoaded(record);
          }
          let stopReason: "cancelled" | "completed";
          completed = false;
          if (this.cancelled.delete(record.id)) {
            stopReason = "cancelled";
          } else {
            transcriptStart = this.transcripts.get(record.id)?.length ?? 0;
            prompting = true;
            stopReason = await this.acp.prompt(
              record.agentId,
              sessionId,
              prompt.text,
              prompt.images
            );
            if (this.cancelled.delete(record.id)) {
              stopReason = "cancelled";
            }
            completed = stopReason === "completed";
          }
          this.emit({
            promptId: prompt.id,
            stopReason,
            threadId: record.id,
            type: "threadPromptComplete",
          });
          this.failedPrompts.delete(record.id);
          delete record.retryText;
          delete record.retryHasImages;
          queue.shift();
          this.queueChanged(record.id);
        } catch (error) {
          queue.shift();
          const queued = queue.splice(0);
          this.returnDrafts(record.id, queued);
          this.queueChanged(record.id);
          const message =
            error instanceof Error ? error.message : String(error);
          this.failedPrompts.set(record.id, prompt);
          await this.update(
            record,
            "error",
            message,
            prompting
              ? this.responsePreview(record.id, transcriptStart)
              : undefined
          );
          this.emit({
            message,
            promptId: prompt.id,
            threadId: record.id,
            type: "threadPromptError",
          });
          return;
        }
        [prompt] = queue;
      }
      await this.update(record, "idle");
      if (completed && queue.length === 0) {
        this.notify?.(
          "completed",
          record,
          this.responsePreview(record.id, transcriptStart)
        );
      }
      void this.refreshTitle(record);
    } finally {
      this.cancelled.delete(record.id);
      this.active.delete(record.id);
      if (queue.length > 0) {
        void this.runQueue(record);
      }
    }
  }

  private async refreshTitle(record: HostThreadRecord): Promise<void> {
    if (
      record.name !== "New Thread" ||
      record.manualName === true ||
      record.sessionId === undefined ||
      this.acp.history === undefined
    ) {
      return;
    }
    try {
      const history = await this.acp.history(record.agentId, record.workspace);
      if (
        this.records.get(record.id) !== record ||
        record.name !== "New Thread"
      ) {
        return;
      }
      const title = history.find(
        (entry) => entry.sessionId === record.sessionId
      )?.title;
      if (title !== undefined) {
        this.applyAgentTitle(record, {
          sessionUpdate: "session_info_update",
          title,
        });
      }
    } catch {
      // Thread History is optional; naming must never turn a successful prompt into an error.
    }
  }

  // oxlint-disable-next-line eslint/require-await -- callers await persisted status, including write errors.
  private async update(
    record: HostThreadRecord,
    status: HostThreadRecord["status"],
    error?: string,
    preview?: string
  ): Promise<void> {
    // A late Agent result must not upsert a removed or replaced Thread.
    if (this.records.get(record.id) !== record) {
      throw new Error(`Unknown Thread: ${record.id}`);
    }
    const changed = record.status !== status;
    record.status = status;
    record.updatedAt = new Date().toISOString();
    record.writtenAt = Date.now();
    if (error === undefined) {
      delete record.error;
    } else {
      record.error = error;
    }
    this.store.save(record);
    this.changed();
    if (changed && (status === "waiting" || status === "error")) {
      this.notify?.(status, record, preview);
    }
  }

  private queueSnapshot(threadId: string): unknown {
    return {
      prompts: (this.queues.get(threadId) ?? []).map(
        ({ id, text, images }, index) => ({
          id,
          position: index + 1,
          text: text || (images.length > 0 ? "Pasted image" : ""),
        })
      ),
      threadId,
      type: "threadQueue",
    };
  }

  private returnDrafts(threadId: string, prompts: QueuedPrompt[]): void {
    for (const client of new Set(prompts.map((prompt) => prompt.client))) {
      this.emit({
        ...(client === undefined ? {} : { client }),
        drafts: prompts
          .filter((prompt) => prompt.client === client)
          .map(({ text }) => text),
        threadId,
        type: "threadQueueCleared",
      });
    }
  }

  private queueChanged(threadId: string): void {
    this.emit(this.queueSnapshot(threadId));
  }

  private changed(): void {
    this.emit({ threads: this.snapshot(), type: "threads" });
  }
}
