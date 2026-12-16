import { ChildProcess, execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  openNotifiedThread,
  parseNotification,
  postNotification,
  takeNotificationResponse,
  threadNotification,
} from "../notification.js";

const state = vi.hoisted(() => ({ home: "" }));
vi.mock(import("node:os"), async (original) => ({
  ...(await original()),
  homedir: () => state.home,
}));

// oxlint-disable-next-line vitest/prefer-import-in-mock -- the fake omits execFile's custom promisify hook.
vi.mock("node:child_process", async (original) => {
  const actual = await original<{ ChildProcess: typeof ChildProcess }>();
  return { ...actual, execFile: vi.fn<typeof execFile>() };
});

const mockOpen = (onOpen: () => void = () => null): void => {
  vi.mocked(execFile).mockImplementationOnce((...args) => {
    const callback = args.at(-1);
    if (typeof callback !== "function") {
      throw new TypeError("Expected an execFile callback");
    }
    onOpen();
    // oxlint-disable-next-line promise/prefer-await-to-callbacks -- emulate the execFile callback.
    callback(null, "", "");
    return new ChildProcess();
  });
};

describe("Host test notification", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    state.home = await mkdtemp(path.join(tmpdir(), "mischief-notification-"));
  });

  afterEach(async () => {
    await rm(state.home, { force: true, recursive: true });
  });

  it("passes the reason, message, and action to the installed notifier", async () => {
    mockOpen();

    const threadId = "aabbccdd-1234-4321-1111-aabbccddeeff";
    const request = {
      action: { kind: "openThread", options: { threadId } },
      actions: [
        { action: { kind: "choice" }, id: "unit", title: "Run unit tests" },
        { action: { kind: "textReply" }, id: "reply", title: "Reply…" },
        {
          action: { kind: "openMischief" },
          id: "view",
          title: "Open Mischief",
        },
      ],
      message: "Review requested.",
      reason: "Agent needs input",
    };
    const id = await postNotification(parseNotification(request));

    const inbox = path.join(
      state.home,
      "Library/Application Support/Mischief/Notifications"
    );
    const [name] = await readdir(inbox);
    expect(name).toBe(`${id}.json`);
    const file = path.join(inbox, name ?? "");
    const wire: unknown = JSON.parse(await readFile(file, "utf-8"));
    expect(wire).toStrictEqual({
      ...request,
      hostSocket:
        process.env.MISCHIEF_HOST_SOCKET ??
        path.join(state.home, "Library/Application Support/Mischief/host.sock"),
    });
    expect(execFile).toHaveBeenCalledExactlyOnceWith(
      "/usr/bin/open",
      [
        "-g",
        "-a",
        path.join(state.home, "Applications/Mischief Notifier.app"),
        file,
      ],
      { timeout: 5000 },
      expect.any(Function)
    );
  });

  it("saves the exact Thread before opening its Workspace in VS Code", async () => {
    const workspace = await realpath(state.home);
    const id = "aabbccdd-1234-4321-1111-aabbccddeeff";
    const name = `${createHash("sha256").update(workspace).digest("hex")}.json`;
    await mkdir(path.join(state.home, "workspaces"));
    await writeFile(
      path.join(state.home, "workspaces", name),
      JSON.stringify({
        path: workspace,
        status: "active",
        version: 1,
        writtenAt: 1,
      })
    );
    mockOpen(() => {
      const selected: unknown = JSON.parse(
        readFileSync(path.join(state.home, "selections", name), "utf-8")
      );
      expect(selected).toMatchObject({ threadId: id, workspace });
    });
    await expect(
      openNotifiedThread({ id, workspace }, state.home)
    ).resolves.toStrictEqual({ client: "vscode" });
    expect(execFile).toHaveBeenCalledExactlyOnceWith(
      "/usr/bin/open",
      ["-b", "com.microsoft.VSCode", workspace],
      { timeout: 5000 },
      expect.any(Function)
    );
  });

  it("links to the native Thread when the latest message came from the app", async () => {
    const workspace = await realpath(state.home);
    const threadId = "aabbccdd-1234-4321-1111-aabbccddeeff";
    const thread = {
      id: threadId,
      lastPromptClient: "macos" as const,
      workspace,
    };
    await expect(openNotifiedThread(thread, state.home)).rejects.toThrow(
      "active Workspace"
    );
    const name = `${createHash("sha256").update(workspace).digest("hex")}.json`;
    await mkdir(path.join(state.home, "workspaces"));
    await writeFile(
      path.join(state.home, "workspaces", name),
      JSON.stringify({
        path: workspace,
        status: "active",
        version: 1,
        writtenAt: 1,
      })
    );
    await expect(openNotifiedThread(thread, state.home)).resolves.toStrictEqual(
      { client: "macos", threadId }
    );
    expect(execFile).not.toHaveBeenCalled();
  });

  it("formats a Git notification with a branch and compact three-line preview", () => {
    const threadId = "aabbccdd-1234-4321-1111-aabbccddeeff";
    const notice = threadNotification(
      "completed",
      { id: threadId, name: "A".repeat(60) },
      {
        branch: "feat/invoice-numbers-in-header",
        name: "checkout",
        projectRoot: "/repo/Billing",
      },
      ` Export passed.\n\t${"✅".repeat(130)}`
    );
    expect(notice).toStrictEqual({
      action: { kind: "openThread", options: { threadId } },
      message: `📁 Billing - feat/invoice-numbers-in-header\n🧵 ${"A".repeat(47)}…\n🤖 Export passed. ${"✅".repeat(104)}…`,
      reason: "✅ Agent Completed",
    });
  });

  it("falls back to the worktree folder when detached and shows a question when waiting", () => {
    const notice = threadNotification(
      "waiting",
      { id: "thread", name: "Review export" },
      {
        name: "checkout",
        projectRoot: "/repo/Billing",
      },
      "Which export should I update?"
    );
    expect(notice.message).toBe(
      "📁 Billing - checkout\n🧵 Review export\n🤖 Which export should I update?"
    );
    expect(notice.reason).toBe("❓ Agent Needs Input");
  });

  it("returns a text response once, by notification ID", async () => {
    const id = "aabbccdd-1234-4321-1111-aabbccddeeff";
    const inbox = path.join(
      state.home,
      "Library/Application Support/Mischief/Notifications"
    );
    await mkdir(inbox, { recursive: true });
    await expect(takeNotificationResponse(id)).resolves.toBeNull();
    const response = { actionId: "reply", text: "Unit tests only" };
    await writeFile(
      path.join(inbox, `${id}.response`),
      JSON.stringify(response)
    );
    await expect(takeNotificationResponse(id)).resolves.toStrictEqual(response);
    await expect(takeNotificationResponse(id)).resolves.toBeNull();
  });

  it("rejects duplicate menu IDs before launching the notifier", () => {
    const choice = {
      action: { kind: "choice" },
      id: "unit",
      title: "Unit tests",
    };
    expect(() =>
      parseNotification({
        action: { kind: "none" },
        actions: [choice, choice],
        message: "Run what?",
        reason: "Tests",
      })
    ).toThrow("unique IDs");
    expect(execFile).not.toHaveBeenCalled();
  });

  it.each([
    { kind: "runCommand" },
    { kind: "openVSCode", options: { threadId: "/tmp/project" } },
  ])("rejects an unsupported action or options: %j", (action) => {
    expect(() =>
      parseNotification({
        action,
        message: "Review requested.",
        reason: "Agent needs input",
      })
    ).toThrow("Invalid notification");
    expect(execFile).not.toHaveBeenCalled();
  });
});
