import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import type {
  RequestPermissionResponse,
  SessionUpdate,
} from "@agentclientprotocol/sdk";
import { afterEach, describe, expect, test, vi } from "vitest";

import { HostAcpConnection, userShellEnvironment } from "../acp";
import { HostAcpManager } from "../acp-manager";

const roots: string[] = [];

const deferred = <T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} => {
  let complete: ((value: T) => void) | undefined;
  // oxlint-disable-next-line promise/avoid-new -- the test controls when an ACP response arrives.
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

const fakeAgent = String.raw`
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import readline from "node:readline";
let promptId;
let promptSession;
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize") {
    const npx = spawnSync("npx", ["--version"], { encoding: "utf8" });
    if (npx.error || npx.status !== 0) {
      send({ error: { code: -32603, message: "npx unavailable" }, id: message.id });
      return;
    }
    send({ id: message.id, result: { agentCapabilities: { loadSession: true, promptCapabilities: { embeddedContext: true, image: true }, sessionCapabilities: { list: {} } }, authMethods: [{ id: "login", name: "Log in", type: "agent" }], protocolVersion: 1 } });
  } else if (message.method === "authenticate") {
    send({ id: message.id, result: {} });
  } else if (message.method === "session/list") {
    send({ id: message.id, result: { sessions: [{ cwd: message.params.cwd, sessionId: "old-session", title: "Previous" }] } });
  } else if (message.method === "session/new") {
    if (process.env.MISCHIEF_TEST_SESSION_LOG) appendFileSync(process.env.MISCHIEF_TEST_SESSION_LOG, "new\n");
    send({ id: message.id, result: { sessionId: "session-1" } });
  } else if (message.method === "session/load") {
    if (process.env.MISCHIEF_TEST_SESSION_LOG) appendFileSync(process.env.MISCHIEF_TEST_SESSION_LOG, "load\n");
    send({ id: message.id, result: {} });
  } else if (message.method === "session/set_config_option") {
    send({ id: message.id, result: {} });
  } else if (message.method === "session/prompt") {
    if (process.env.MISCHIEF_TEST_PROMPT_LOG) appendFileSync(process.env.MISCHIEF_TEST_PROMPT_LOG, JSON.stringify(message.params.prompt) + "\n");
    if (message.params.prompt[0]?.text?.startsWith("Hello image") && (message.params.prompt[1]?.type !== "image" || message.params.prompt[2]?.type !== "resource")) {
      send({ id: message.id, error: { code: -32602, message: "Missing image or context" } });
      return;
    }
    promptId = message.id;
    promptSession = message.params.sessionId;
    send({ method: "session/update", params: { sessionId: promptSession, update: { content: { text: "working", type: "text" }, sessionUpdate: "agent_message_chunk" } } });
    send({ id: 100, method: "session/request_permission", params: { options: [{ kind: "allow_once", name: "Allow", optionId: "allow" }], sessionId: promptSession, toolCall: { kind: "other", status: "pending", title: "Test tool", toolCallId: "tool-1" } } });
  } else if (message.id === 100) {
    send({ id: promptId, result: { stopReason: "end_turn" } });
  } else if (message.method === "session/cancel") {
    send({ id: promptId, result: { stopReason: "cancelled" } });
  }
});
`;

describe("Host ACP connection", () => {
  afterEach(async () => {
    await Promise.all(
      roots.splice(0).map(async (root) => {
        await rm(root, { force: true, recursive: true });
      })
    );
  });

  test("loads the user shell environment and rejects a failed shell", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mischief-shell-env-"));
    roots.push(root);
    const shell = path.join(root, "shell");
    await writeFile(
      shell,
      '#!/bin/sh\nexport PATH=/custom/bin:/usr/bin\nexec /bin/sh -c "$2"\n',
      { mode: 0o700 }
    );
    expect(
      userShellEnvironment(shell, {
        MISCHIEF_HOST_SOCKET: "/tmp/host.sock",
        PATH: "/usr/bin:/bin",
      })
    ).toMatchObject({
      MISCHIEF_HOST_SOCKET: "/tmp/host.sock",
      PATH: "/custom/bin:/usr/bin",
    });
    expect(() => userShellEnvironment(path.join(root, "missing"), {})).toThrow(
      "Could not load the user shell environment (ENOENT)"
    );
  });

  test("uses the non-interactive login environment when interactive startup fails", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mischief-shell-fallback-"));
    roots.push(root);
    const shell = path.join(root, "shell");
    await writeFile(
      shell,
      '#!/bin/sh\n[ "$1" = "-lc" ] || exit 9\nexport PATH=/login/bin:/usr/bin\nexec /bin/sh -c "$2"\n',
      { mode: 0o700 }
    );
    expect(
      userShellEnvironment(shell, { PATH: "/usr/bin:/bin" })
    ).toMatchObject({
      PATH: "/login/bin:/usr/bin",
    });
  });

  test("owns Agent sessions and keeps permission requests pending", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mischief-host-acp-"));
    roots.push(root);
    const script = path.join(root, "fake-agent.mjs");
    const workspace = path.join(root, "workspace");
    const promptLog = path.join(root, "prompt.jsonl");
    await mkdir(workspace);
    await writeFile(script, fakeAgent);
    await writeFile(path.join(workspace, "context.txt"), "context");
    await writeFile(path.join(root, "secret.txt"), "do not attach");
    const updates: { sessionId: string; update: SessionUpdate }[] = [];
    const pendingPermission = deferred<RequestPermissionResponse>();
    const connection = new HostAcpConnection(
      {
        args: [script],
        command: process.execPath,
        env: { MISCHIEF_TEST_PROMPT_LOG: promptLog, PATH: "/usr/bin:/bin" },
      },
      {
        elicitation: async () => await Promise.resolve({ action: "cancel" }),
        error: (error) => {
          throw error;
        },
        permission: async () => await pendingPermission.promise,
        update: (sessionId, update) => {
          updates.push({ sessionId, update });
        },
      }
    );
    try {
      const session = await connection.create(workspace);
      await connection.authenticate("login");
      expect({
        history: await connection.history(workspace),
        sessionId: session.sessionId,
      }).toStrictEqual({
        history: [
          { cwd: workspace, sessionId: "old-session", title: "Previous" },
        ],
        sessionId: "session-1",
      });
      await connection.load(session.sessionId, workspace);
      await connection.setConfig(session.sessionId, "model", "fast");
      let finished = false;
      const prompt = connection
        .prompt(session.sessionId, "Hello image @context.txt @../secret.txt", [
          { data: "aGVsbG8=", mimeType: "image/png" },
        ])
        .then((result) => {
          finished = true;
          return result;
        });
      await vi.waitFor(() => {
        expect(updates).toHaveLength(1);
      });
      expect(finished).toBeFalsy();
      pendingPermission.resolve({
        outcome: { optionId: "allow", outcome: "selected" },
      });
      await expect(prompt).resolves.toBe("completed");
      expect(updates[0]?.sessionId).toBe(session.sessionId);
      const sent = await readFile(promptLog, "utf-8");
      expect({
        hasContext: sent.includes('"text":"context"'),
        leaksSecret: sent.includes("do not attach"),
        resourceCount: sent.match(/"type":"resource"/gu)?.length ?? 0,
      }).toStrictEqual({
        hasContext: true,
        leaksSecret: false,
        resourceCount: 1,
      });
    } finally {
      connection.dispose();
    }
  });

  test("advertises and forwards MagPi message-target fork only when supported", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mischief-host-fork-acp-"));
    roots.push(root);
    const script = path.join(root, "agent.mjs");
    await writeFile(
      script,
      fakeAgent
        .replace(
          "sessionCapabilities: { list: {} }",
          'sessionCapabilities: { list: {}, fork: {} }, _meta: { "magpi-acp/message-target-actions": true }'
        )
        .replace(
          '  } else if (message.method === "session/load") {',
          '  } else if (message.method === "session/fork") {\n    if (message.params._meta?.["magpi-acp/fork-message-id"] !== "message-1") { send({ id: message.id, error: { code: -32602, message: "wrong fork target" } }); return; }\n    send({ id: message.id, result: { sessionId: "fork-session" } });\n  } else if (message.method === "session/load") {'
        )
    );
    const connection = new HostAcpConnection(
      { args: [script], command: process.execPath },
      {
        elicitation: async () => await Promise.resolve({ action: "decline" }),
        error: () => {},
        permission: async () =>
          await Promise.resolve({ outcome: { outcome: "cancelled" } }),
        update: () => {},
      }
    );
    try {
      const source = await connection.create(root);
      expect(source.operations.forkMessage).toBeTruthy();
      await expect(
        connection.forkMessage(source.sessionId, root, "message-1")
      ).resolves.toMatchObject({
        sessionId: "fork-session",
      });
      await expect(
        connection.forkMessage(source.sessionId, root, "wrong")
      ).rejects.toThrow("wrong fork target");
    } finally {
      connection.dispose();
    }
  });

  test("starts a Thread Agent in its Workspace, not the Host directory", async () => {
    const root = await mkdtemp(
      path.join(tmpdir(), "mischief-agent-workspace-")
    );
    roots.push(root);
    const script = path.join(root, "agent.mjs");
    await writeFile(
      script,
      fakeAgent.replace('sessionId: "session-1"', "sessionId: process.cwd()")
    );
    const connection = new HostAcpConnection(
      { args: [script], command: process.execPath, cwd: root },
      {
        elicitation: async () => await Promise.resolve({ action: "decline" }),
        error: () => {},
        permission: async () =>
          await Promise.resolve({ outcome: { outcome: "cancelled" } }),
        update: () => {},
      }
    );
    try {
      const session = await connection.create(root);
      expect(session.sessionId).toBe(await realpath(root));
    } finally {
      connection.dispose();
    }
  });

  test("routes concurrent Workspaces to Agents launched in each Workspace", async () => {
    const root = await mkdtemp(
      path.join(tmpdir(), "mischief-host-workspaces-")
    );
    roots.push(root);
    const profile = path.join(root, "profile");
    const agentScript = path.join(
      profile,
      "agents/magpi-acp/versions/1.0.0/node_modules/magpi-acp/dist/index.js"
    );
    await mkdir(path.dirname(agentScript), { recursive: true });
    await writeFile(
      agentScript,
      fakeAgent
        .replace('sessionId: "session-1"', "sessionId: process.cwd()")
        .replace(
          'send({ id: message.id, result: {} });\n  } else if (message.method === "session/prompt")',
          'if (process.cwd() !== message.params.sessionId) { send({ id: message.id, error: { code: -32603, message: "wrong cwd" } }); } else { send({ id: message.id, result: {} }); }\n  } else if (message.method === "session/prompt")'
        )
    );
    await writeFile(
      path.join(profile, "agents/magpi-acp/active.json"),
      JSON.stringify({ version: "1.0.0" })
    );
    const manager = new HostAcpManager(profile, () => {});
    try {
      const first = path.join(root, "first");
      const second = path.join(root, "second");
      await mkdir(first);
      await mkdir(second);
      const [a, b] = await Promise.all([
        manager.create("magpi-acp", first),
        manager.create("magpi-acp", second),
      ]);
      expect([a.sessionId, b.sessionId]).toStrictEqual([
        await realpath(first),
        await realpath(second),
      ]);
      await manager.setConfig("magpi-acp", a.sessionId, "model", "fast");
      await manager.setConfig("magpi-acp", b.sessionId, "model", "fast");
    } finally {
      manager.dispose();
    }
  });

  test("routes concurrent Threads in one Workspace through one initialized Agent", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mischief-shared-agent-"));
    roots.push(root);
    const profile = path.join(root, "profile");
    const agentRoot = path.join(profile, "agents/codex-acp");
    const script = path.join(
      agentRoot,
      "versions/1.0.0/node_modules/@agentclientprotocol/codex-acp/dist/index.js"
    );
    await mkdir(path.dirname(script), { recursive: true });
    await writeFile(
      script,
      String.raw`
import readline from "node:readline";
let ready = false;
const sessions = new Set();
const send = (id, response) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...response }) + "\n");
setTimeout(() => process.exit(0), 5000).unref();
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") {
    setTimeout(() => {
      ready = true;
      send(id, { result: { agentCapabilities: {}, protocolVersion: 1 } });
    }, 50);
  } else if (!ready) {
    send(id, { error: { code: -32600, message: "Agent is not initialized" } });
  } else if (method === "session/new") {
    const sessionId = process.pid + "-" + (sessions.size + 1);
    sessions.add(sessionId);
    send(id, { result: { sessionId } });
  } else if (method === "session/prompt") {
    send(id, sessions.has(params.sessionId)
      ? { result: { stopReason: "end_turn" } }
      : { error: { code: -32602, message: "Session belongs to another process" } });
  }
});
`
    );
    const manager = new HostAcpManager(profile, () => {});
    const agent = "codex-acp";
    try {
      await expect(manager.create(agent, root)).rejects.toThrow("ENOENT");
      await writeFile(
        path.join(agentRoot, "active.json"),
        JSON.stringify({ version: "1.0.0" })
      );
      const [first, second] = await Promise.all([
        manager.create(agent, root),
        manager.create(agent, root),
      ]);
      expect(first.sessionId).not.toBe(second.sessionId);
      expect(first.sessionId.split("-")[0]).toBe(
        second.sessionId.split("-")[0]
      );
      await expect(
        Promise.all([
          manager.prompt(agent, first.sessionId, "First", []),
          manager.prompt(agent, second.sessionId, "Second", []),
        ])
      ).resolves.toStrictEqual(["completed", "completed"]);
    } finally {
      manager.dispose();
    }
  });

  test("keeps an unprompted MagPi session alive when another Thread starts", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mischief-magpi-sessions-"));
    roots.push(root);
    const profile = path.join(root, "profile");
    const script = path.join(
      profile,
      "agents/magpi-acp/versions/1.0.0/node_modules/magpi-acp/dist/index.js"
    );
    await mkdir(path.dirname(script), { recursive: true });
    await writeFile(
      script,
      String.raw`
import readline from "node:readline";
let next = 0;
let active;
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize") {
    send({ id: message.id, result: { agentCapabilities: {}, protocolVersion: 1 } });
  } else if (message.method === "session/new") {
    active = String(process.pid) + "-" + ++next;
    send({ id: message.id, result: { sessionId: active } });
  } else if (message.method === "session/prompt") {
    send(message.params.sessionId === active
      ? { id: message.id, result: { stopReason: "end_turn" } }
      : { id: message.id, error: { code: -32602, message: "Invalid params" } });
  }
});
`
    );
    await writeFile(
      path.join(profile, "agents/magpi-acp/active.json"),
      JSON.stringify({ version: "1.0.0" })
    );
    const manager = new HostAcpManager(profile, () => {});
    try {
      const first = await manager.create("magpi-acp", root);
      const second = await manager.create("magpi-acp", root);
      await expect(
        manager.prompt("magpi-acp", first.sessionId, "hello", [])
      ).resolves.toBe("completed");
      manager.release("magpi-acp", second.sessionId);
      await expect(
        manager.prompt("magpi-acp", first.sessionId, "again", [])
      ).resolves.toBe("completed");
      await expect(
        manager.prompt("magpi-acp", second.sessionId, "gone", [])
      ).rejects.toThrow("not loaded");
    } finally {
      manager.dispose();
    }
  });

  test("starts the Agent after the Host's working directory is replaced", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mischief-host-cwd-"));
    const script = path.join(tmpdir(), `mischief-agent-cwd-${process.pid}.mjs`);
    await writeFile(script, `process.cwd();\n${fakeAgent}`);
    const originalCwd = process.cwd();
    const connection = new HostAcpConnection(
      { args: [script], command: process.execPath },
      {
        elicitation: async () => await Promise.resolve({ action: "decline" }),
        error: () => {},
        permission: async () =>
          await Promise.resolve({ outcome: { outcome: "cancelled" } }),
        update: () => {},
      }
    );
    try {
      process.chdir(root);
      await rm(root, { recursive: true });
      await expect(connection.inspect()).resolves.toBeUndefined();
    } finally {
      process.chdir(originalCwd);
      connection.dispose();
      await rm(script);
    }
  });

  test("serves ACP turns through the packaged Host socket", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mischief-host-acp-"));
    roots.push(root);
    const profilePath = path.join(root, "profile");
    const socketPath = path.join(root, "private", "host.sock");
    const sessionLog = path.join(root, "sessions.log");
    const agentRoot = path.join(
      profilePath,
      "agents/magpi-acp/versions/1.0.0/node_modules/magpi-acp"
    );
    const agentScript = path.join(agentRoot, "dist/index.js");
    await mkdir(path.dirname(agentScript), { mode: 0o700, recursive: true });
    await writeFile(
      agentScript,
      fakeAgent
        .replace(
          "sessionCapabilities: { list: {} }",
          'sessionCapabilities: { list: {}, fork: {} }, _meta: { "magpi-acp/message-target-actions": true }'
        )
        .replace(
          '  } else if (message.method === "session/load") {',
          '  } else if (message.method === "session/fork") {\n    if (message.params._meta?.["magpi-acp/fork-message-id"] !== "user-message-1") { send({ id: message.id, error: { code: -32602, message: "wrong fork target" } }); return; }\n    send({ id: message.id, result: { sessionId: "fork-session" } });\n  } else if (message.method === "session/load") {'
        )
    );
    await writeFile(
      path.join(profilePath, "agents/magpi-acp/active.json"),
      JSON.stringify({ version: "1.0.0" })
    );
    const resources = path.join(
      import.meta.dirname,
      "../../dist/Mischief.app/Contents/Resources"
    );
    const host = spawn(
      path.join(resources, "node"),
      [path.join(resources, "Host.mjs"), "--daemon"],
      {
        env: {
          ...process.env,
          MISCHIEF_HOST_PROFILE: profilePath,
          MISCHIEF_HOST_SOCKET: socketPath,
          MISCHIEF_PROFILE_DB: root,
          MISCHIEF_TEST_SESSION_LOG: sessionLog,
        },
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    try {
      await once(host.stdout, "data");
      const client = connect(socketPath);
      let output = "";
      client.setEncoding("utf-8");
      client.on("data", (chunk: string) => {
        output += chunk;
      });
      client.write(
        '{"type":"hello","version":1}\n' +
          '{"type":"command","action":"agentInstall","agentId":"unknown","requestId":"installUnknown"}\n' +
          '{"type":"command","action":"threadCreate","requestId":"invalid"}\n' +
          '{"type":"command","action":"threadCreate","agentId":"unknown","cwd":"/tmp","requestId":"unknown"}\n' +
          '{"type":"command","action":"threadCreate","agentId":"magpi-acp","cwd":"/tmp","requestId":"create"}\n'
      );
      await vi.waitFor(() => {
        expect(output).toContain('"requestId":"create"');
      });
      expect(output).toContain(
        '"error":"Unknown Agent: unknown","requestId":"installUnknown"'
      );
      expect(output).toContain(
        '"error":"Invalid Thread create request","requestId":"invalid"'
      );
      expect(output).toContain(
        '"error":"Invalid new Thread request","requestId":"unknown"'
      );
      expect(output).toContain('"sessionId":"session-1"');
      const created = output
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as unknown)
        .find(
          (message): message is { requestId: string; value: { id: string } } =>
            typeof message === "object" &&
            message !== null &&
            "requestId" in message &&
            message.requestId === "create" &&
            "value" in message &&
            typeof message.value === "object" &&
            message.value !== null &&
            "id" in message.value &&
            typeof message.value.id === "string"
        );
      assert.ok(created);
      client.write(
        `${JSON.stringify({
          action: "threadPrompt",
          requestId: "prompt",
          text: "Hello",
          threadId: created.value.id,
          type: "command",
        })}\n`
      );
      await vi.waitFor(() => {
        expect(output).toContain('"type":"acpPermission"');
      });
      const permission = output
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as unknown)
        .find(
          (message): message is { interactionId: string; type: string } =>
            typeof message === "object" &&
            message !== null &&
            "type" in message &&
            message.type === "acpPermission" &&
            "interactionId" in message &&
            typeof message.interactionId === "string"
        );
      assert.ok(permission);
      expect(output).toMatch(
        new RegExp(
          `"type":"acpUpdate"[^\\n]*"threadId":"${created.value.id}","transcriptPosition":0`,
          "u"
        )
      );
      await vi.waitFor(() => {
        expect(output).toContain('"status":"waiting"');
      });
      const second = connect(socketPath);
      let secondOutput = "";
      second.setEncoding("utf-8");
      second.on("data", (chunk: string) => {
        secondOutput += chunk;
      });
      second.write(
        `{"type":"hello","version":1}\n${JSON.stringify({
          action: "threadLoad",
          requestId: "secondLoad",
          threadId: created.value.id,
          type: "command",
        })}\n`
      );
      await vi.waitFor(() => {
        expect(secondOutput).toContain('"requestId":"secondLoad"');
        expect(secondOutput).toContain(permission.interactionId);
      });
      assert.equal(await readFile(sessionLog, "utf-8"), "new\n");
      second.destroy();
      client.destroy();

      const replacement = connect(socketPath);
      let replacementOutput = "";
      replacement.setEncoding("utf-8");
      replacement.on("data", (chunk: string) => {
        replacementOutput += chunk;
      });
      replacement.write(
        `{"type":"hello","version":1}\n${JSON.stringify({
          action: "threadTranscript",
          requestId: "transcript",
          threadId: created.value.id,
          type: "command",
        })}\n`
      );
      await vi.waitFor(() => {
        expect(replacementOutput).toContain(permission.interactionId);
        expect(replacementOutput).toMatch(
          /"requestId":"transcript"[^\n]*"text":"working"[^\n]*"transcriptPosition":0/u
        );
      });
      replacement.write(
        `${JSON.stringify({
          action: "acpRespondPermission",
          interactionId: permission.interactionId,
          requestId: "permission",
          response: {
            outcome: { optionId: "allow", outcome: "selected" },
          },
          type: "command",
        })}\n`
      );
      await vi.waitFor(() => {
        expect(replacementOutput).toContain('"status":"idle"');
        expect(replacementOutput).toContain('"type":"acpInteractionResolved"');
        expect(replacementOutput).toContain(
          '"requestId":"permission","type":"result"'
        );
      });
      const forkId = "123e4567-e89b-4d3a-a456-426614174003";
      replacement.write(
        `${JSON.stringify({
          action: "threadFork",
          forkId,
          messageId: "user-message-1",
          requestId: "fork",
          threadId: created.value.id,
          type: "command",
        })}\n`
      );
      await vi.waitFor(() => {
        expect(replacementOutput).toContain('"requestId":"fork"');
      });
      // oxlint-disable-next-line vitest/max-expects -- socket round trip checks the fork response and its durable record.
      expect(replacementOutput).toMatch(
        /"requestId":"fork"[^\n]*"sessionId":"fork-session"/u
      );
      // oxlint-disable-next-line vitest/max-expects -- verify the Host persisted the same fork returned over the socket.
      expect(
        JSON.parse(
          String(
            new DatabaseSync(path.join(profilePath, "threads.sqlite"))
              .prepare("SELECT record FROM threads WHERE id = ?")
              .get(forkId)?.record
          )
        )
      ).toMatchObject({
        id: forkId,
        sessionId: "fork-session",
      });
      replacement.destroy();
    } finally {
      if (host.exitCode === null && host.signalCode === null) {
        const exited = once(host, "exit");
        host.kill("SIGTERM");
        await exited;
      }
    }
  });

  test("cancels an active turn", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mischief-host-acp-"));
    roots.push(root);
    const script = path.join(root, "fake-agent.mjs");
    await writeFile(script, fakeAgent);
    const started = deferred<boolean>();
    const pendingPermission = deferred<RequestPermissionResponse>();
    const connection = new HostAcpConnection(
      { args: [script], command: process.execPath },
      {
        elicitation: async () => await Promise.resolve({ action: "cancel" }),
        error: (error) => {
          throw error;
        },
        permission: async () => await pendingPermission.promise,
        update: () => {
          started.resolve(true);
        },
      }
    );
    try {
      const session = await connection.create(root);
      const prompt = connection.prompt(session.sessionId, "Hello", []);
      await started.promise;
      await connection.cancel(session.sessionId);
      await expect(prompt).resolves.toBe("cancelled");
    } finally {
      connection.dispose();
    }
  });
});
