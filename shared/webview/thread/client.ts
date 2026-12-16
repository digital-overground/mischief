import type { AgentId } from "../../threads/record";

export const historyBatchSize = 10;

export interface ReopenThread {
  agentId: AgentId;
  cwd: string;
  sessionId: string;
  title: string;
}

export const reopenThread = async (
  { agentId, cwd, sessionId, title }: ReopenThread,
  threads: {
    agentId?: string;
    workspace?: string;
    sessionId?: string;
    id: string;
  }[],
  request: (action: string, fields: Record<string, unknown>) => Promise<unknown>
): Promise<{ id: string; warning?: string }> => {
  const existing = threads.find(
    (thread) =>
      thread.workspace === cwd &&
      thread.agentId === agentId &&
      thread.sessionId === sessionId
  );
  if (existing) {
    return { id: existing.id };
  }
  const id = crypto.randomUUID();
  const adopted = await request("threadAdopt", {
    agentId,
    cwd,
    sessionId,
    threadId: id,
  });
  if (
    typeof adopted !== "object" ||
    adopted === null ||
    !("id" in adopted) ||
    adopted.id !== id
  ) {
    throw new Error("Host did not return the adopted Thread");
  }
  try {
    await request("threadRename", { name: title, threadId: id });
    return { id };
  } catch (error) {
    // Adoption is durable: still select the Thread if only the rename failed.
    return {
      id,
      warning: error instanceof Error ? error.message : String(error),
    };
  }
};

interface ThreadRef {
  id: string;
  workspace?: string;
  createdAt?: string;
  updatedAt: string;
}

export const workspaceThreads = <T extends ThreadRef>(
  threads: T[],
  workspace: string | undefined
): T[] =>
  threads
    .filter((thread) => thread.workspace === workspace)
    .toSorted((a, b) =>
      (b.createdAt ?? b.updatedAt).localeCompare(a.createdAt ?? a.updatedAt)
    );

export const workspaceSelection = <T extends ThreadRef>(
  threads: T[],
  workspace: string | undefined,
  preferred?: string
): T | undefined => {
  const records = workspaceThreads(threads, workspace);
  return records.find((thread) => thread.id === preferred) ?? records[0];
};

// Keep pending selections until the Host has actually reported that Thread once.
export const reconcileSelection = (
  selected: string | undefined,
  previous: ThreadRef | undefined,
  incoming: ThreadRef[]
): string | undefined => {
  if (!previous || incoming.some((thread) => thread.id === selected)) {
    return selected;
  }
  return workspaceSelection(incoming, previous.workspace)?.id;
};

export type ThreadIndicator =
  | "active"
  | "waiting"
  | "completed"
  | "idle"
  | "error";
const threadIndicator = (status: string, unread = false): ThreadIndicator => {
  if (status === "running") {
    return "active";
  }
  if (status === "waiting" || status === "error") {
    return status;
  }
  return unread ? "completed" : "idle";
};

export const threadSummary = (
  thread: ThreadRef & {
    agentId?: AgentId;
    name: string;
    status: string;
    unread?: boolean;
    sessionId?: string;
  },
  workspace: string,
  status = thread.status
) => {
  const indicator = threadIndicator(status, thread.unread);
  return {
    agentId: thread.agentId,
    id: thread.id,
    indicator,
    name: thread.name,
    needsAttention:
      indicator === "waiting" ||
      indicator === "completed" ||
      indicator === "error",
    ...(thread.sessionId === undefined ? {} : { sessionId: thread.sessionId }),
    updatedAt: thread.updatedAt,
    workspace,
  };
};

export interface SteeringMessage {
  id: string;
  text: string;
}

// Submitted turns stay in the Host. Only returned or explicitly staged drafts are editable here.
export class ThreadInbox {
  private readonly queues = new Map<string, SteeringMessage[]>();
  private readonly drafts = new Map<string, string[]>();

  queued(id: string): SteeringMessage[] | undefined {
    return this.queues.get(id);
  }

  staged(id: string): string[] {
    return this.drafts.get(id) ?? [];
  }

  stage(id: string, ...texts: string[]): void {
    this.drafts.set(id, [...this.staged(id), ...texts]);
  }

  consume(id: string): boolean {
    return this.drafts.delete(id);
  }

  receive(event: Record<string, unknown>, client: "macos" | "vscode"): boolean {
    if (event.type === "threadQueuesReset") {
      this.queues.clear();
      return true;
    }
    const { threadId, prompts, drafts } = event;
    if (typeof threadId !== "string") {
      return false;
    }
    if (event.type === "threadRemoved") {
      this.queues.delete(threadId);
      this.drafts.delete(threadId);
      return true;
    }
    if (event.type === "threadQueue" && Array.isArray(prompts)) {
      this.queues.set(
        threadId,
        prompts.flatMap((prompt: unknown) =>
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
      return true;
    }
    if (
      event.type !== "threadQueueCleared" ||
      (event.client ?? "macos") !== client ||
      !Array.isArray(drafts)
    ) {
      return false;
    }
    this.stage(
      threadId,
      ...drafts.filter(
        (text: unknown): text is string =>
          typeof text === "string" && text.length > 0
      )
    );
    return true;
  }
}
