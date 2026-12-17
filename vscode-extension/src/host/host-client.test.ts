import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import type { Server, Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";

import { HostClient } from "../../../shared/host/host-client";

const roots: string[] = [];
const servers: Server[] = [];
const sockets: Socket[] = [];

const serve = async (
  version = 1,
  threads?: unknown[]
): Promise<{ server: Server; socketPath: string }> => {
  const root = await mkdtemp(path.join(tmpdir(), "mischief-host-client-"));
  roots.push(root);
  await mkdir(root, { mode: 0o700, recursive: true });
  const socketPath = path.join(root, "host.sock");
  const server = createServer((socket) => {
    sockets.push(socket);
    socket.setEncoding("utf-8");
    let pending = "";
    socket.on("data", (chunk: string) => {
      pending += chunk;
      let end = pending.indexOf("\n");
      while (end !== -1) {
        const message: unknown = JSON.parse(pending.slice(0, end));
        pending = pending.slice(end + 1);
        if (
          typeof message === "object" &&
          message !== null &&
          "type" in message &&
          message.type === "hello"
        ) {
          socket.write(
            `${JSON.stringify({ features: ["projects", 123], type: "hello", version })}\n${JSON.stringify({ pid: 42, type: "state" })}\n${threads ? `${JSON.stringify({ threads, type: "threads" })}\n` : ""}`
          );
        } else if (
          typeof message === "object" &&
          message !== null &&
          "action" in message &&
          message.action === "notify"
        ) {
          socket.write('{"type":"notify"}\n');
        } else if (
          typeof message === "object" &&
          message !== null &&
          "requestId" in message &&
          typeof message.requestId === "string" &&
          "action" in message
        ) {
          if (message.action === "fail") {
            socket.write(
              `${JSON.stringify({ authentication: { label: "Log in", methodId: "login" }, error: "Expected failure", requestId: message.requestId, type: "result" })}\n`
            );
          } else if (message.action !== "wait") {
            socket.write(
              `${JSON.stringify({ requestId: message.requestId, type: "result", value: { ok: true } })}\n`
            );
          }
        }
        end = pending.indexOf("\n");
      }
    });
  });
  servers.push(server);
  server.listen(socketPath);
  await vi.waitFor(() => {
    expect(server.listening).toBeTruthy();
  });
  return { server, socketPath };
};

describe("Host client", () => {
  afterEach(async () => {
    vi.unstubAllEnvs();
    for (const socket of sockets.splice(0)) {
      socket.destroy();
    }
    await Promise.all(
      servers.splice(0).map(async (server) => {
        const closed = once(server, "close");
        server.close();
        await closed;
      })
    );
    await Promise.all(
      roots.splice(0).map(async (root) => {
        await rm(root, { force: true, recursive: true });
      })
    );
  });

  test("starts, handshakes, replays initial events, and correlates results", async () => {
    const { socketPath } = await serve();
    let starts = 0;
    const client = await HostClient.connect({
      socketPath,
      start: async () => {
        starts += 1;
        await Promise.resolve();
      },
    });
    try {
      const events: unknown[] = [];
      client.onEvent((event) => {
        events.push(event);
      });
      expect({ events, starts }).toStrictEqual({
        events: [{ pid: 42, type: "state" }],
        starts: 1,
      });
      await expect(client.request("ping")).resolves.toStrictEqual({ ok: true });
      const failure = await client
        .request("fail")
        .catch((error: unknown) =>
          error instanceof Error ? error : new Error(String(error))
        );
      expect(failure).toMatchObject({
        authentication: { label: "Log in", methodId: "login" },
        message: "Expected failure",
      });
    } finally {
      client.close();
    }
  });

  test("publishes negotiated features before snapshots and sends commands without a result", async () => {
    const { socketPath } = await serve();
    const client = HostClient.watch({ socketPath });
    const updates: unknown[] = [];
    client.onConnectionChange(({ features, state }) => {
      if (state === "connected") {
        updates.push(features);
      }
    });
    client.onEvent(({ type }) => {
      updates.push(type);
    });
    try {
      await vi.waitFor(() => {
        expect(updates).toStrictEqual([["projects"], "state"]);
      });
      client.send("notify", {});
      await vi.waitFor(() => {
        expect(updates).toStrictEqual([["projects"], "state", "notify"]);
      });
    } finally {
      client.close();
    }
  });

  test("uses the Host socket from the environment", async () => {
    const { socketPath } = await serve(1, [{ id: "isolated-thread" }]);
    vi.stubEnv("MISCHIEF_HOST_SOCKET", socketPath);
    let client: HostClient | undefined;
    try {
      client = await HostClient.connect({ timeoutMs: 500 });
      let received = false;
      client.onEvent((event) => {
        if (event.type === "threads" && Array.isArray(event.threads)) {
          const threads: unknown[] = event.threads;
          received = threads.some(
            (thread) =>
              typeof thread === "object" &&
              thread !== null &&
              "id" in thread &&
              thread.id === "isolated-thread"
          );
        }
      });
      await vi.waitFor(() => {
        expect(received).toBeTruthy();
      });
    } finally {
      client?.close();
    }
  });

  test("replays the latest Thread list to a subscriber added after connection", async () => {
    const { socketPath } = await serve(1, [{ id: "thread-from-host" }]);
    const client = await HostClient.connect({
      socketPath,
      start: async () => {
        await Promise.resolve();
      },
    });
    try {
      const first: unknown[] = [];
      client.onEvent((event) => {
        first.push(event);
      });
      await vi.waitFor(() => {
        expect(
          first.some(
            (event) =>
              typeof event === "object" &&
              event !== null &&
              "type" in event &&
              event.type === "threads"
          )
        ).toBeTruthy();
      });
      const second: unknown[] = [];
      client.onEvent((event) => {
        second.push(event);
      });
      expect(second).toContainEqual({
        threads: [{ id: "thread-from-host" }],
        type: "threads",
      });
    } finally {
      client.close();
    }
  });

  test("rejects oversized messages without disconnecting", async () => {
    const { socketPath } = await serve();
    const client = await HostClient.connect({
      socketPath,
      start: async () => {
        await Promise.resolve();
      },
    });
    try {
      await expect(
        client.request("threadPrompt", {
          images: [
            { data: "a".repeat(8 * 1024 * 1024), mimeType: "image/png" },
          ],
        })
      ).rejects.toThrow("Message is too large to send");
      await expect(client.request("ping")).resolves.toStrictEqual({ ok: true });
    } finally {
      client.close();
    }
  });

  test("reconnects and publishes connection state after the Host disconnects", async () => {
    const { socketPath } = await serve();
    const client = await HostClient.connect({
      socketPath,
      start: async () => {
        await Promise.resolve();
      },
      timeoutMs: 100,
    });
    const states: string[] = [];
    client.onConnectionChange(({ state }) => {
      states.push(state);
    });

    sockets[0]?.destroy();
    await vi.waitFor(() => {
      expect({ sockets: sockets.length, state: states.at(-1) }).toStrictEqual({
        sockets: 2,
        state: "connected",
      });
    });
    await expect(client.request("ping")).resolves.toStrictEqual({ ok: true });
    expect(states).toStrictEqual([
      "connected",
      "unreachable",
      "connecting",
      "connected",
    ]);
    client.close();
  });

  test("rejects pending requests when the Host disconnects", async () => {
    const { socketPath } = await serve();
    const client = await HostClient.connect({
      socketPath,
      start: async () => {
        await Promise.resolve();
      },
    });
    const request = client.request("wait");
    sockets[0]?.destroy();
    await expect(request).rejects.toThrow(/disconnected|ECONNRESET|EPIPE/u);
    client.close();
  });

  test("reports that the macOS app must be opened when the Host is not installed", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mischief-host-client-"));
    roots.push(root);
    await expect(
      HostClient.connect({
        socketPath: path.join(root, "host.sock"),
        start: async () => {
          await Promise.resolve();
          throw new Error("Open the Mischief macOS app first.");
        },
        timeoutMs: 100,
      })
    ).rejects.toThrow("Open the Mischief macOS app first.");
  });

  test("rejects an incompatible Host protocol", async () => {
    const { socketPath } = await serve(2);
    await expect(
      HostClient.connect({
        socketPath,
        start: async () => {
          await Promise.resolve();
        },
        timeoutMs: 100,
      })
    ).rejects.toThrow("Incompatible Mischief Host protocol");
  });
});
