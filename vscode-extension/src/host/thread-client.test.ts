import { describe, expect, test } from "vitest";

import { ThreadInteractions } from "../../../shared/acp/interactions";
import {
  ThreadInbox,
  reconcileSelection,
  reopenThread,
  workspaceSelection,
} from "../../../shared/webview/thread/client";

const threads = [
  {
    agentId: "codex-acp",
    createdAt: "2026-05-01",
    id: "one",
    sessionId: "session",
    updatedAt: "2026-05-03",
    workspace: "/project",
  },
  {
    agentId: "magpi-acp",
    createdAt: "2026-05-02",
    id: "two",
    sessionId: "session",
    updatedAt: "2026-05-02",
    workspace: "/project",
  },
  {
    agentId: "magpi-acp",
    createdAt: "2026-05-04",
    id: "other",
    sessionId: "other",
    updatedAt: "2026-05-04",
    workspace: "/other",
  },
];

describe("shared Thread client", () => {
  test("restores the preferred Thread only in its Workspace, otherwise the newest by creation", () => {
    expect(workspaceSelection(threads, "/project", "one")?.id).toBe("one");
    expect(workspaceSelection(threads, "/project", "other")?.id).toBe("two");
    expect(workspaceSelection(threads, "/empty", "one")).toBeUndefined();
    expect(reconcileSelection("one", threads[0], threads.slice(1))).toBe("two");
    expect(reconcileSelection("pending", undefined, threads)).toBe("pending");
  });

  test("selects a known session without adopting it again and rejects a mismatched Host result", async () => {
    const entry = {
      agentId: "magpi-acp" as const,
      cwd: "/project",
      sessionId: "session",
      title: "Previous",
    };
    const request = async (): Promise<unknown> =>
      await Promise.resolve({ id: entry.sessionId });
    await expect(reopenThread(entry, threads, request)).resolves.toStrictEqual({
      id: "two",
    });
    await expect(reopenThread(entry, [], request)).rejects.toThrow(
      "Host did not return the adopted Thread"
    );
  });

  test.each(["macos", "vscode"] as const)(
    "%s keeps only its own returned drafts across queue resets",
    (client) => {
      const inbox = new ThreadInbox();
      inbox.receive(
        {
          prompts: [
            { id: "running", position: 1, text: "First" },
            { id: "pending", position: 2, text: "Second" },
          ],
          threadId: "one",
          type: "threadQueue",
        },
        client
      );
      expect(inbox.queued("one")).toStrictEqual([
        { id: "pending", text: "Second" },
      ]);
      for (const target of ["macos", "vscode"]) {
        inbox.receive(
          {
            client: target,
            drafts: [target],
            threadId: "one",
            type: "threadQueueCleared",
          },
          client
        );
      }
      inbox.stage("two", "Other draft");
      inbox.receive({ type: "threadQueuesReset" }, client);
      expect(inbox.queued("one")).toBeUndefined();
      expect(inbox.staged("one")).toStrictEqual([client]);
      inbox.consume("one");
      expect(inbox.staged("two")).toStrictEqual(["Other draft"]);
      inbox.receive({ threadId: "two", type: "threadRemoved" }, client);
      expect(inbox.staged("two")).toStrictEqual([]);
    }
  );

  test("matches a replay by Agent and session, validates the answer and ignores unrelated resolutions", () => {
    const pending = new ThreadInteractions();
    const question = {
      agentId: "magpi-acp",
      interactionId: "ask",
      request: {
        message: "How many?",
        mode: "form",
        requestedSchema: {
          properties: { count: { minimum: 1, type: "integer" } },
          required: ["count"],
          type: "object",
        },
        sessionId: "session",
      },
      type: "acpElicitation",
    };
    expect(pending.receive(question, threads)).toBe("two");
    expect(pending.get("one")).toBeUndefined();
    pending.receive(
      { interactionId: "other", type: "acpInteractionResolved" },
      threads
    );
    const prompt = pending.get("two");
    expect(() =>
      prompt?.reply({ action: "accept", values: { count: 0 } })
    ).toThrow("too small");
    expect(
      prompt?.reply({ action: "accept", values: { count: "2" } })
    ).toStrictEqual({
      action: "acpRespondElicitation",
      response: { action: "accept", content: { count: 2 } },
    });
    pending.receive(
      { interactionId: "ask", type: "acpInteractionResolved" },
      threads
    );
    expect(pending.get("two")).toBeUndefined();
  });
});
