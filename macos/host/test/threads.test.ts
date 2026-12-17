import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, test, vi } from "vitest";

import { HostThreadStore } from "../thread-store";
import { HostThreads } from "../threads";
import type { ThreadNotice } from "../threads";

const roots: string[] = [];
const acpSession = (sessionId: string) => ({
  operations: {
    branchSummary: false,
    forkMessage: false,
    treeNavigation: false,
  },
  sessionId,
});
const deferred = <T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} => {
  let complete: ((value: T) => void) | undefined;
  // oxlint-disable-next-line promise/avoid-new -- the test controls when an Agent turn completes.
  const promise = new Promise<T>((resolve) => {
    complete = resolve;
  });
  return {
    promise,
    resolve: (value) => {
      complete?.(value);
    },
  };
};

describe("Host Threads", () => {
  afterEach(async () => {
    await Promise.all(
      roots.splice(0).map(async (root) => {
        await rm(root, { force: true, recursive: true });
      })
    );
  });

  test("ignores old JSON records and keeps removed SQLite Threads removed", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mischief-host-sqlite-"));
    roots.push(root);
    const oldDirectory = path.join(root, "profile-db-v1/threads");
    await mkdir(oldDirectory, { recursive: true });
    await writeFile(
      path.join(oldDirectory, "old.json"),
      "old record left untouched"
    );
    const acp = {
      cancel: async () => {
        await Promise.resolve();
      },
      create: async () => await Promise.resolve(acpSession("session-1")),
      load: async () => await Promise.resolve(acpSession("session-1")),
      prompt: async () => await Promise.resolve("completed" as const),
      release: vi.fn<(agentId: string, sessionId: string) => void>(),
      setConfig: async () => {
        await Promise.resolve();
      },
    };
    const threads = await HostThreads.open(root, acp, () => {});
    expect(threads.snapshot()).toStrictEqual([]);
    const databaseFile = await stat(path.join(root, "threads.sqlite"));
    const created = await threads.create("magpi-acp", "/workspace");
    await expect(
      threads.adopt(
        "magpi-acp",
        "/workspace",
        "123e4567-e89b-4d3a-a456-426614174099",
        "session-1"
      )
    ).rejects.toThrow("already owned");
    await threads.remove(created.id);
    expect({
      databaseMode: databaseFile.mode % 0o1000,
      released: acp.release.mock.calls,
    }).toStrictEqual({
      databaseMode: 0o600,
      released: [["magpi-acp", "session-1"]],
    });
    const restarted = await HostThreads.open(root, acp, () => {});
    expect(restarted.snapshot()).toStrictEqual([]);
    await expect(
      readFile(path.join(oldDirectory, "old.json"), "utf-8")
    ).resolves.toBe("old record left untouched");
  });

  test.each(["create", "retry", "failed create"] as const)(
    "keeps a removed Thread deleted when session %s finishes late",
    async (operation) => {
      const root = await mkdtemp(path.join(tmpdir(), "mischief-host-remove-"));
      roots.push(root);
      const pending = deferred<ReturnType<typeof acpSession> | Error>();
      const create = vi.fn<Parameters<typeof HostThreads.open>[1]["create"]>(
        async () => {
          const session = await pending.promise;
          if (session instanceof Error) {
            throw session;
          }
          return session;
        }
      );
      const acp = {
        cancel: async () => {
          await Promise.resolve();
        },
        create,
        load: create,
        prompt: async () => await Promise.resolve("completed" as const),
        release: vi.fn<(agentId: string, sessionId: string) => void>(),
        setConfig: async () => {
          await Promise.resolve();
        },
      };
      const threads = await HostThreads.open(root, acp, () => {});
      const id = "123e4567-e89b-4d3a-a456-426614174000";
      if (operation === "retry") {
        create.mockRejectedValueOnce(new Error("Agent unavailable"));
        await threads.create("magpi-acp", "/workspace", id);
      }
      const result =
        operation === "retry"
          ? threads.retry(id)
          : threads.create("magpi-acp", "/workspace", id);
      await threads.remove(id);
      pending.resolve(
        operation === "failed create"
          ? new Error("Agent unavailable")
          : acpSession("late-session")
      );
      await expect(result).rejects.toThrow(`Unknown Thread: ${id}`);
      expect(threads.snapshot()).toStrictEqual([]);
      const restarted = await HostThreads.open(root, acp, () => {});
      expect(restarted.snapshot()).toStrictEqual([]);
      expect(acp.release.mock.calls).toStrictEqual(
        operation === "failed create" ? [] : [["magpi-acp", "late-session"]]
      );
    }
  );

  test("does not publish a Thread when SQLite cannot save it", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mischief-host-write-"));
    roots.push(root);
    const acp = {
      cancel: async () => {
        await Promise.resolve();
      },
      create: vi.fn<() => Promise<ReturnType<typeof acpSession>>>(
        async () => await Promise.resolve(acpSession("session-1"))
      ),
      load: async () => await Promise.resolve(acpSession("session-1")),
      prompt: async () => await Promise.resolve("completed" as const),
      setConfig: async () => {
        await Promise.resolve();
      },
    };
    const threads = await HostThreads.open(root, acp, () => {});
    const save = vi
      .spyOn(HostThreadStore.prototype, "save")
      .mockImplementationOnce(() => {
        throw new Error("disk full");
      });
    try {
      await expect(threads.create("magpi-acp", "/workspace")).rejects.toThrow(
        "disk full"
      );
      expect(threads.snapshot()).toStrictEqual([]);
      expect(acp.create).not.toHaveBeenCalled();
    } finally {
      save.mockRestore();
    }
  });

  test("publishes the latest Thread configuration in live and reconnect snapshots", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mischief-host-config-"));
    roots.push(root);
    const initial = [
      {
        currentValue: "fast",
        id: "model",
        name: "Model",
        options: [
          { name: "Fast", value: "fast" },
          { name: "Deep", value: "deep" },
        ],
        type: "select" as const,
      },
    ];
    const events: unknown[] = [];
    const threads = await HostThreads.open(
      root,
      {
        cancel: async () => {
          await Promise.resolve();
        },
        create: async () =>
          await Promise.resolve({
            ...acpSession("session-1"),
            configOptions: initial,
          }),
        load: async () =>
          await Promise.resolve({
            ...acpSession("session-1"),
            configOptions: initial,
          }),
        prompt: async () => await Promise.resolve("completed" as const),
        setConfig: async () => {
          await Promise.resolve();
        },
      },
      (event) => {
        events.push(event);
      }
    );
    const thread = await threads.create("magpi-acp", "/workspace");
    expect(threads.snapshot()[0]).toMatchObject({ configOptions: initial });
    const updated = [{ ...initial[0], currentValue: "deep" }];
    threads.event({
      agentId: "magpi-acp",
      sessionId: "session-1",
      type: "acpUpdate",
      update: { configOptions: updated, sessionUpdate: "config_option_update" },
    });
    expect(threads.snapshot()[0]).toMatchObject({ configOptions: updated });
    await expect(threads.load(thread.id)).resolves.toMatchObject({
      configOptions: updated,
    });
    await expect(threads.transcript(thread.id)).resolves.toStrictEqual({
      cursor: null,
      events: [],
    });
    expect(events).toContainEqual({
      threads: threads.snapshot(),
      type: "threads",
    });
  });

  test("loads history once and sends it only in requested pages", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mischief-host-pages-"));
    roots.push(root);
    const gate = deferred<boolean>();
    const broadcast: unknown[] = [];
    let loads = 0;
    const threads = await HostThreads.open(
      root,
      {
        cancel: async () => {
          await Promise.resolve();
        },
        create: async () => await Promise.resolve(acpSession("session-1")),
        load: async () => {
          loads += 1;
          threads.event({
            agentId: "magpi-acp",
            sessionId: "session-1",
            type: "acpUpdate",
            update: {
              content: { text: "History", type: "text" },
              sessionUpdate: "agent_message_chunk",
            },
          });
          await gate.promise;
          return acpSession("session-1");
        },
        prompt: async () => await Promise.resolve("completed" as const),
        setConfig: async () => {
          await Promise.resolve();
        },
      },
      (event) => {
        broadcast.push(event);
      }
    );
    const id = "123e4567-e89b-4d3a-a456-426614174010";
    await threads.adopt("magpi-acp", "/workspace", id, "session-1");
    const first = threads.transcript(id);
    const second = threads.transcript(id);
    await vi.waitFor(() => {
      expect(loads).toBe(1);
    });
    expect(
      broadcast.some(
        (event) =>
          typeof event === "object" &&
          event !== null &&
          "type" in event &&
          event.type === "acpUpdate"
      )
    ).toBeFalsy();
    gate.resolve(true);
    const pages = await Promise.all([first, second]);
    expect(
      pages.map((page) => page.events.map((event) => event.transcriptPosition))
    ).toStrictEqual([[0], [0]]);
    threads.event({
      agentId: "magpi-acp",
      sessionId: "session-1",
      type: "acpUpdate",
      update: {
        content: { text: "Live", type: "text" },
        sessionUpdate: "agent_message_chunk",
      },
    });
    const latest = await threads.transcript(id);
    expect(
      latest.events.map((event) => event.transcriptPosition)
    ).toStrictEqual([0, 1]);
    expect(broadcast.at(-1)).toStrictEqual(latest.events[1]);
  });

  test("recovers an Agent title from history without overriding a manual name", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mischief-host-title-"));
    roots.push(root);
    let historyCalls = 0;
    const threads = await HostThreads.open(
      root,
      {
        cancel: async () => {
          await Promise.resolve();
        },
        create: async () => await Promise.resolve(acpSession("session-1")),
        history: async () => {
          historyCalls += 1;
          return await Promise.resolve([
            { sessionId: "session-1", title: "Agent title" },
          ]);
        },
        load: async () => await Promise.resolve(acpSession("session-1")),
        prompt: async () => await Promise.resolve("completed" as const),
        setConfig: async () => {
          await Promise.resolve();
        },
      },
      () => {}
    );
    const created = await threads.create("magpi-acp", "/workspace");
    await threads.prompt(created.id, "First");
    await vi.waitFor(() => {
      expect(threads.snapshot()[0]).toMatchObject({
        name: "Agent title",
        status: "idle",
      });
    });
    await threads.rename(created.id, "My name");
    await threads.prompt(created.id, "Second");
    await vi.waitFor(() => {
      expect(threads.snapshot()[0]).toMatchObject({
        manualName: true,
        name: "My name",
        status: "idle",
      });
    });
    expect(historyCalls).toBe(1);
  });

  test("forks a message into one durable Host-owned Thread", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mischief-host-fork-"));
    roots.push(root);
    const calls: string[] = [];
    const threads = await HostThreads.open(
      root,
      {
        cancel: async () => {
          await Promise.resolve();
        },
        create: async () =>
          await Promise.resolve({
            ...acpSession("source-session"),
            operations: {
              branchSummary: false,
              forkMessage: true,
              treeNavigation: false,
            },
          }),
        forkMessage: async (_agent, sessionId, cwd, messageId) => {
          calls.push(`${sessionId}:${cwd}:${messageId}`);
          return await Promise.resolve({
            ...acpSession("fork-session"),
            operations: {
              branchSummary: false,
              forkMessage: true,
              treeNavigation: false,
            },
          });
        },
        load: async () => await Promise.resolve(acpSession("source-session")),
        prompt: async () => await Promise.resolve("completed" as const),
        setConfig: async () => {
          await Promise.resolve();
        },
      },
      () => {}
    );
    const sourceId = "123e4567-e89b-4d3a-a456-426614174001";
    const forkId = "123e4567-e89b-4d3a-a456-426614174002";
    await threads.create("magpi-acp", "/workspace", sourceId);
    await expect(
      threads.forkMessage(sourceId, forkId, "user-message-1")
    ).resolves.toMatchObject({
      id: forkId,
      name: "New Thread (fork)",
      owner: "host",
      sessionId: "fork-session",
    });
    expect(calls).toStrictEqual(["source-session:/workspace:user-message-1"]);
    expect(
      JSON.parse(
        String(
          new DatabaseSync(path.join(root, "threads.sqlite"))
            .prepare("SELECT record FROM threads WHERE id = ?")
            .get(forkId)?.record
        )
      )
    ).toMatchObject({
      id: forkId,
      sessionId: "fork-session",
    });
    await expect(
      threads.forkMessage(sourceId, forkId, "other")
    ).rejects.toThrow("already exists");
    await expect(
      threads.forkMessage(sourceId, "not-a-uuid", "other")
    ).rejects.toThrow("Invalid Thread fork");
  });

  test("adopts an Agent history session under a canonical Thread ID", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mischief-host-threads-"));
    roots.push(root);
    const loads: string[] = [];
    const threads = await HostThreads.open(
      root,
      {
        cancel: async () => {
          await Promise.resolve();
        },
        create: async () => await Promise.resolve(acpSession("unused")),
        load: async (_agentId, sessionId) => {
          loads.push(sessionId);
          return await Promise.resolve(acpSession(sessionId));
        },
        prompt: async () => await Promise.resolve("completed" as const),
        setConfig: async () => {
          await Promise.resolve();
        },
      },
      () => {}
    );
    const id = "123e4567-e89b-4d3a-a456-426614174001";

    await expect(
      threads.adopt("codex-acp", "/workspace", id, "history-session")
    ).resolves.toMatchObject({ id, owner: "host" });
    await threads.load(id);
    expect(loads).toStrictEqual(["history-session"]);
    threads.event({
      agentId: "codex-acp",
      sessionId: "history-session",
      type: "acpUpdate",
      update: {
        content: { text: "Restored", type: "text" },
        sessionUpdate: "agent_message_chunk",
      },
    });
    await expect(threads.transcript(id)).resolves.toMatchObject({
      cursor: null,
      events: [
        {
          threadId: id,
          type: "acpUpdate",
          update: { sessionUpdate: "agent_message_chunk" },
        },
      ],
    });
    for (let index = 0; index < 300; index += 1) {
      threads.event({
        agentId: "codex-acp",
        sessionId: "history-session",
        type: "acpUpdate",
        update: {
          content: { text: String(index), type: "text" },
          sessionUpdate: "agent_message_chunk",
        },
      });
    }
    const latest = await threads.transcript(id);
    const older = await threads.transcript(id, latest.cursor ?? undefined);
    const smallPage = {
      latestCount: latest.events.length,
      latestCursor: latest.cursor,
      olderCount: older.events.length,
      olderCursor: older.cursor,
    };
    for (let index = 0; index < 300; index += 1) {
      threads.event({
        agentId: "codex-acp",
        sessionId: "history-session",
        type: "acpUpdate",
        update: {
          content: { text: "x".repeat(40_000), type: "text" },
          sessionUpdate: "agent_message_chunk",
        },
      });
    }
    let cursor: number | null | undefined;
    let received = 0;
    let largest = 0;
    do {
      // oxlint-disable-next-line no-await-in-loop -- each cursor depends on the previous page.
      const page = await threads.transcript(id, cursor ?? undefined);
      received += page.events.length;
      largest = Math.max(largest, Buffer.byteLength(JSON.stringify(page)));
      ({ cursor } = page);
    } while (cursor !== null);
    expect({
      received,
      smallPage,
      underLimit: largest < 8 * 1024 * 1024,
    }).toStrictEqual({
      received: 601,
      smallPage: {
        latestCount: 256,
        latestCursor: 45,
        olderCount: 45,
        olderCursor: null,
      },
      underLimit: true,
    });
    await expect(
      threads.adopt("codex-acp", "/other", id, "history-session")
    ).rejects.toThrow("already exists");
  });

  test("loading a newly published Thread waits for its Agent session", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mischief-host-creating-"));
    roots.push(root);
    const session = deferred<ReturnType<typeof acpSession>>();
    const threads = await HostThreads.open(
      root,
      {
        cancel: async () => {
          await Promise.resolve();
        },
        create: async () => await session.promise,
        load: async () =>
          await Promise.reject(new Error("Do not load an owned session twice")),
        prompt: async () => await Promise.resolve("completed" as const),
        setConfig: async () => {
          await Promise.resolve();
        },
      },
      () => {}
    );
    const creating = threads.create("magpi-acp", "/workspace");
    const [published] = threads.snapshot();
    expect(published).toMatchObject({ status: "running" });
    expect(published?.sessionId).toBeUndefined();
    const loading = threads.load(published.id);
    session.resolve(acpSession("session-new"));
    await expect(loading).resolves.toMatchObject({
      sessionId: "session-new",
      status: "idle",
    });
    await creating;
  });

  test("keeps a Thread durable when its first ACP session fails", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mischief-host-threads-"));
    roots.push(root);
    let creates = 0;
    const threads = await HostThreads.open(
      root,
      {
        cancel: async () => {
          await Promise.resolve();
        },
        create: async () => {
          creates += 1;
          if (creates === 1) {
            throw new Error("Agent unavailable");
          }
          return await Promise.resolve(acpSession("session-retry"));
        },
        load: async () => await Promise.resolve(acpSession("session-retry")),
        prompt: async () => await Promise.resolve("completed" as const),
        setConfig: async () => {
          await Promise.resolve();
        },
      },
      () => {}
    );
    const requestedId = "123e4567-e89b-4d3a-a456-426614174000";
    const created = await threads.create(
      "magpi-acp",
      "/workspace",
      requestedId
    );
    expect(created).toMatchObject({
      error: "Agent unavailable",
      id: requestedId,
      status: "error",
    });
    expect(created.sessionId).toBeUndefined();
    await expect(threads.prompt(created.id, "Retry")).resolves.toMatchObject({
      position: 1,
    });
    await vi.waitFor(() => {
      expect(threads.snapshot()[0]).toMatchObject({
        sessionId: "session-retry",
        status: "idle",
      });
    });
  });

  test("keeps an Agent-generated Thread name after Host restart", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mischief-host-title-"));
    roots.push(root);
    const acp = {
      cancel: async () => {
        await Promise.resolve();
      },
      create: async () => await Promise.resolve(acpSession("session-title")),
      load: async () => await Promise.resolve(acpSession("session-title")),
      prompt: async () => await Promise.resolve("completed" as const),
      setConfig: async () => {
        await Promise.resolve();
      },
    };
    const threads = await HostThreads.open(root, acp, () => {});
    const created = await threads.create("magpi-acp", "/workspace");
    threads.event({
      agentId: "magpi-acp",
      sessionId: "session-title",
      type: "acpUpdate",
      update: { sessionUpdate: "session_info_update", title: "Fix cwd" },
    });
    await vi.waitFor(async () => {
      const restored = await HostThreads.open(root, acp, () => {});
      expect(restored.snapshot()[0]?.name).toBe("Fix cwd");
    });
    await threads.rename(created.id, "My title");
    threads.event({
      agentId: "magpi-acp",
      sessionId: "session-title",
      type: "acpUpdate",
      update: {
        sessionUpdate: "session_info_update",
        title: "Later Agent title",
      },
    });
    const restored = await HostThreads.open(root, acp, () => {});
    expect(restored.snapshot()[0]?.name).toBe("My title");
  });

  test("retries an image prompt from another client after session creation fails", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mischief-host-threads-"));
    roots.push(root);
    const create = vi.fn<() => Promise<ReturnType<typeof acpSession>>>(
      async () => await Promise.resolve(acpSession("session-1"))
    );
    create.mockRejectedValueOnce(new Error("Agent unavailable"));
    const prompt = vi.fn<Parameters<typeof HostThreads.open>[1]["prompt"]>(
      async () => await Promise.resolve("completed")
    );
    const acp = {
      cancel: async () => {
        await Promise.resolve();
      },
      create,
      load: create,
      prompt,
      setConfig: async () => {
        await Promise.resolve();
      },
    };
    const threads = await HostThreads.open(root, acp, () => {});
    const threadId = "de63f1e6-8248-4c32-9023-da4662edd102";
    const images = [{ data: "aW1hZ2U=", mimeType: "image/png" }];
    await threads.prompt(threadId, "Try again", images, "vscode", {
      agentId: "magpi-acp",
      workspace: "/workspace",
    });
    await vi.waitFor(() => {
      expect(threads.snapshot()).toMatchObject([
        { id: threadId, retryHasImages: true, status: "error" },
      ]);
    });
    const restarted = await HostThreads.open(root, acp, () => {});
    await expect(restarted.retry(threadId, "macos")).rejects.toThrow(
      "The Host no longer has the attachments"
    );
    expect(prompt).not.toHaveBeenCalled();

    await threads.retry(threadId, "macos");

    await vi.waitFor(() => {
      expect(threads.snapshot()).toMatchObject([
        { id: threadId, lastPromptClient: "macos", status: "idle" },
      ]);
    });
    expect(prompt).toHaveBeenCalledExactlyOnceWith(
      "magpi-acp",
      "session-1",
      "Try again",
      images
    );
  });

  test("renames, retries, and removes an idle Thread", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mischief-host-threads-"));
    roots.push(root);
    let prompts = 0;
    const events: unknown[] = [];
    const threads = await HostThreads.open(
      root,
      {
        cancel: async () => {
          await Promise.resolve();
        },
        create: async () => await Promise.resolve(acpSession("session-1")),
        load: async () => await Promise.resolve(acpSession("session-1")),
        prompt: async () => {
          prompts += 1;
          if (prompts === 1) {
            throw new Error("Turn failed");
          }
          return await Promise.resolve("completed" as const);
        },
        setConfig: async () => {
          await Promise.resolve();
        },
      },
      (event) => {
        events.push(event);
      }
    );
    const created = await threads.create("magpi-acp", "/workspace");
    await threads.rename(created.id, "  Renamed Thread  ");
    expect(threads.snapshot()[0]).toMatchObject({
      manualName: true,
      name: "Renamed Thread",
    });
    await threads.prompt(created.id, "Try again");
    await vi.waitFor(() => {
      expect(threads.snapshot()[0]).toMatchObject({
        retryText: "Try again",
        status: "error",
      });
    });
    await threads.retry(created.id);
    await vi.waitFor(() => {
      expect(threads.snapshot()[0]).toMatchObject({ status: "idle" });
    });
    expect(prompts).toBe(2);
    await threads.remove(created.id);
    expect({
      events: events.filter(
        (event) =>
          typeof event === "object" &&
          event !== null &&
          "type" in event &&
          (event.type === "threadRenamed" || event.type === "threadRemoved")
      ),
      snapshot: threads.snapshot(),
    }).toStrictEqual({
      events: [
        {
          name: "Renamed Thread",
          threadId: created.id,
          type: "threadRenamed",
        },
        { threadId: created.id, type: "threadRemoved" },
      ],
      snapshot: [],
    });
  });

  test("cancels while a failed Thread is recreating its session", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mischief-host-threads-"));
    roots.push(root);
    const session = deferred<ReturnType<typeof acpSession>>();
    let creates = 0;
    let prompts = 0;
    const threads = await HostThreads.open(
      root,
      {
        cancel: async () => {
          await Promise.resolve();
        },
        create: async () => {
          creates += 1;
          if (creates === 1) {
            throw new Error("Agent unavailable");
          }
          return await session.promise;
        },
        load: async () => await Promise.resolve(acpSession("session-retry")),
        prompt: async () => {
          prompts += 1;
          return await Promise.resolve("completed" as const);
        },
        setConfig: async () => {
          await Promise.resolve();
        },
      },
      () => {}
    );
    const created = await threads.create("magpi-acp", "/workspace");
    await threads.prompt(created.id, "Retry");
    await vi.waitFor(() => {
      expect(creates).toBe(2);
    });
    await threads.cancel(created.id);
    session.resolve(acpSession("session-retry"));
    await vi.waitFor(() => {
      expect(threads.snapshot()[0]).toMatchObject({ status: "idle" });
    });
    expect(prompts).toBe(0);
  });

  test("notifies once on waiting, on failure, and when successful queued prompts finish", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mischief-host-notices-"));
    roots.push(root);
    const turns = [
      deferred<Error>(),
      deferred<"completed">(),
      deferred<"completed">(),
    ] as const;
    const notices: ThreadNotice[] = [];
    const previews: (string | undefined)[] = [];
    let started = 0;
    const threads = await HostThreads.open(
      root,
      {
        cancel: async () => {
          await Promise.resolve();
        },
        create: async () => await Promise.resolve(acpSession("session-1")),
        load: async () => await Promise.resolve(acpSession("session-1")),
        prompt: async () => {
          const turn = turns[started];
          started += 1;
          const result = await turn?.promise;
          if (result instanceof Error) {
            throw result;
          }
          return "completed";
        },
        setConfig: async () => {
          await Promise.resolve();
        },
      },
      () => {},
      (notice, _thread, preview) => {
        notices.push(notice);
        previews.push(preview);
      }
    );
    const chunk = (messageId: string, text: string): void => {
      threads.event({
        agentId: "magpi-acp",
        sessionId: "session-1",
        type: "acpUpdate",
        update: {
          content: { text, type: "text" },
          messageId,
          sessionUpdate: "agent_message_chunk",
        },
      });
    };
    const created = await threads.create("magpi-acp", "/workspace");
    expect(notices).toStrictEqual([]);
    await threads.prompt(created.id, "Needs permission");
    await vi.waitFor(() => {
      expect(started).toBe(1);
    });
    const question = {
      agentId: "magpi-acp",
      interactionId: "question-1",
      request: {
        message: "Which export?",
        mode: "form" as const,
        requestedSchema: { properties: {}, type: "object" as const },
        sessionId: "session-1",
      },
      type: "acpElicitation" as const,
    };
    threads.event(question);
    threads.event(question);
    expect(notices).toStrictEqual(["waiting"]);
    turns[0].resolve(new Error("Agent lost connection"));
    await vi.waitFor(() => {
      expect(notices).toStrictEqual(["waiting", "error"]);
    });
    await threads.prompt(created.id, "First", [], "vscode");
    await threads.prompt(created.id, "Second", [], "macos");
    expect(threads.snapshot()[0]?.lastPromptClient).toBe("macos");
    const store = await HostThreadStore.open(root);
    try {
      expect(store.all()[0]?.lastPromptClient).toBe("macos");
    } finally {
      store.close();
    }
    await vi.waitFor(() => {
      expect(started).toBe(2);
    });
    chunk("first", "Earlier turn");
    turns[1].resolve("completed");
    await vi.waitFor(() => {
      expect(started).toBe(3);
    });
    expect(notices).toStrictEqual(["waiting", "error"]);
    chunk("progress", "Intermediate update");
    chunk("last", "Export ");
    chunk("last", "passed.");
    turns[2].resolve("completed");
    await vi.waitFor(() => {
      expect(notices).toStrictEqual(["waiting", "error", "completed"]);
    });
    expect(previews).toStrictEqual(["Which export?", "", "Export passed."]);
  });

  test("runs queued prompts in order and returns queued text on cancel", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mischief-host-threads-"));
    roots.push(root);
    const turns = [
      deferred<"cancelled" | "completed">(),
      deferred<"cancelled" | "completed">(),
    ];
    const prompts: string[] = [];
    const events: unknown[] = [];
    const notify = vi.fn<(notice: ThreadNotice) => void>();
    const threads = await HostThreads.open(
      root,
      {
        cancel: async () => {
          turns[1]?.resolve("cancelled");
          await Promise.resolve();
        },
        create: async () => await Promise.resolve(acpSession("session-1")),
        load: async () => await Promise.resolve(acpSession("session-1")),
        prompt: async (_agentId, _sessionId, text) => {
          prompts.push(text);
          const turn = turns.at(prompts.length - 1);
          if (!turn) {
            throw new Error("Unexpected prompt");
          }
          return await turn.promise;
        },
        setConfig: async () => {
          await Promise.resolve();
        },
      },
      (event) => {
        events.push(event);
      },
      notify
    );
    const created = await threads.create("magpi-acp", "/workspace");
    await expect(
      threads.prompt(created.id, "First", [], "vscode")
    ).resolves.toMatchObject({ position: 1 });
    await expect(
      threads.prompt(created.id, "Second", [], "macos")
    ).resolves.toMatchObject({ position: 2 });
    await threads.prompt(created.id, "Third", [], "vscode");
    await vi.waitFor(() => {
      expect(prompts).toStrictEqual(["First"]);
    });
    turns[0]?.resolve("completed");
    await vi.waitFor(() => {
      expect(prompts).toStrictEqual(["First", "Second"]);
    });
    await threads.cancel(created.id);
    await vi.waitFor(() => {
      expect(threads.snapshot()[0]).toMatchObject({ status: "idle" });
    });
    expect(notify).not.toHaveBeenCalled();
    expect(prompts).toStrictEqual(["First", "Second"]);
    expect(events).toContainEqual({
      client: "vscode",
      drafts: ["Third"],
      threadId: created.id,
      type: "threadQueueCleared",
    });
  });

  test("persists ownership and marks a crashed turn interrupted", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mischief-host-threads-"));
    roots.push(root);
    const turn = deferred<"cancelled" | "completed">();
    const loads: string[] = [];
    const acp = {
      cancel: async () => {
        await Promise.resolve();
      },
      create: async () => await Promise.resolve(acpSession("session-1")),
      load: async (_agentId: string, sessionId: string) => {
        await Promise.resolve();
        loads.push(sessionId);
        return acpSession(sessionId);
      },
      prompt: async () => await turn.promise,
      setConfig: async () => {
        await Promise.resolve();
      },
    };
    const threads = await HostThreads.open(root, acp, () => {});
    const created = await threads.create("magpi-acp", "/workspace");
    await threads.prompt(created.id, "Keep working");
    const database = new DatabaseSync(path.join(root, "threads.sqlite"));
    await vi.waitFor(() => {
      const row = database
        .prepare("SELECT record FROM threads WHERE id = ?")
        .get(created.id);
      const record: unknown = JSON.parse(String(row?.record));
      expect(record).toMatchObject({
        agentId: "magpi-acp",
        sessionId: "session-1",
        status: "running",
        workspace: "/workspace",
      });
    });

    const notify = vi.fn<(notice: ThreadNotice) => void>();
    const restarted = await HostThreads.open(root, acp, () => {}, notify);
    expect(notify).not.toHaveBeenCalled();
    expect(restarted.snapshot()).toMatchObject([
      {
        error: "Host stopped during an active turn",
        id: created.id,
        status: "error",
      },
    ]);
    await restarted.load(created.id);
    expect(loads).toStrictEqual(["session-1"]);
    expect(restarted.snapshot()[0]).toMatchObject({ status: "error" });
    turn.resolve("completed");
    await vi.waitFor(() => {
      expect(threads.snapshot()[0]).toMatchObject({ status: "idle" });
    });
  });
});
