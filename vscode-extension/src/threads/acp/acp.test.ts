import { describe, expect, test } from "vitest";

import { elicitationInteraction } from "../../../../shared/acp/interactions";
import { translateSessionUpdate } from "./acp";
import {
  BRANCH_SUMMARY_CAPABILITY,
  COMMAND_SOURCE_META,
  magpiAcpExtension,
} from "./magpi-acp";

describe("ACP adapter", () => {
  test("translates standard elicitation choice descriptions", () => {
    expect(
      elicitationInteraction("question", {
        message: "Choose a mode",
        mode: "form",
        requestedSchema: {
          properties: {
            mode: {
              oneOf: [
                {
                  const: "fast",
                  description: "Use less thinking",
                  title: "Fast",
                },
                {
                  _meta: { magPiAcp: { description: "Legacy slow help" } },
                  const: "slow",
                  title: "Slow",
                },
              ],
              type: "string",
            },
          },
          type: "object",
        },
        sessionId: "session-1",
      })
    ).toStrictEqual({
      fields: [
        {
          label: "mode",
          name: "mode",
          options: [
            {
              description: "Use less thinking",
              name: "Fast",
              value: "fast",
            },
            {
              description: "Legacy slow help",
              name: "Slow",
              value: "slow",
            },
          ],
          required: false,
          type: "select",
        },
      ],
      id: "question",
      kind: "elicitation",
      message: "Choose a mode",
    });
  });

  test("rejects unknown elicitation property types", () => {
    expect(() =>
      elicitationInteraction("question", {
        message: "Future input",
        mode: "form",
        requestedSchema: {
          properties: {
            future: { type: "future" },
          },
          type: "object",
        },
        sessionId: "session-1",
      })
    ).toThrow("Unsupported elicitation property schema");
  });

  test("keeps protocol updates generic and applies MagPi markers only through its extension", () => {
    const userUpdate = {
      content: {
        text: "@src/projects.ts testing\n[Embedded Context] file:///workspace/src/projects.ts (text/plain)\nexport const projects = true;",
        type: "text" as const,
      },
      sessionUpdate: "user_message_chunk" as const,
    };
    expect(translateSessionUpdate(userUpdate)).toMatchObject({
      kind: "user",
      text: "@src/projects.ts testing\n[Embedded Context] file:///workspace/src/projects.ts (text/plain)\nexport const projects = true;",
    });
    expect(
      translateSessionUpdate(userUpdate, undefined, magpiAcpExtension)
    ).toMatchObject({ kind: "user", text: "@src/projects.ts testing" });

    const summary = {
      content: {
        text: "Preserve the adapter decision.",
        type: "text" as const,
      },
      sessionUpdate: "agent_message_chunk" as const,
    };
    expect(
      translateSessionUpdate(summary, { [BRANCH_SUMMARY_CAPABILITY]: true })
    ).toMatchObject({ kind: "assistant" });
    expect(
      translateSessionUpdate(
        summary,
        { [BRANCH_SUMMARY_CAPABILITY]: true },
        magpiAcpExtension
      )
    ).toMatchObject({ kind: "branchSummary" });
  });

  test("translates image chunks into Thread messages", () => {
    expect(
      translateSessionUpdate({
        content: {
          data: "c2NyZWVuc2hvdA==",
          mimeType: "image/png",
          type: "image",
        },
        messageId: "message-1",
        sessionUpdate: "user_message_chunk",
      })
    ).toStrictEqual({
      images: [{ data: "c2NyZWVuc2hvdA==", mimeType: "image/png" }],
      kind: "user",
      messageId: "message-1",
      type: "message",
    });
  });

  test("translates every standard advertised command; MagPi metadata stays extension-owned", () => {
    const update = {
      availableCommands: [
        {
          _meta: {
            [COMMAND_SOURCE_META]: "git:github.com/example/review",
          },
          description: "Run a review",
          input: { _meta: { futureInputType: "text" }, hint: "[branch]" },
          name: "skill:review",
        },
        {
          description: "Clear context",
          input: null,
          name: "clear",
        },
        {
          description: "Codex skill",
          name: "$review",
        },
      ],
      sessionUpdate: "available_commands_update" as const,
    };
    expect(translateSessionUpdate(update)).toStrictEqual({
      commands: [
        {
          description: "Run a review",
          inputHint: "[branch]",
          name: "skill:review",
        },
        { description: "Clear context", name: "clear" },
        { description: "Codex skill", name: "$review" },
      ],
      type: "commands",
    });
    expect(
      translateSessionUpdate(update, undefined, magpiAcpExtension)
    ).toStrictEqual({
      commands: [
        {
          description: "Run a review",
          inputHint: "[branch]",
          name: "skill:review",
          skill: true,
          source: "git:github.com/example/review",
        },
        { description: "Clear context", name: "clear", skill: false },
        { description: "Codex skill", name: "$review", skill: false },
      ],
      type: "commands",
    });
  });

  test("translates completed plans into Thread events", () => {
    expect(
      translateSessionUpdate({
        entries: [
          {
            content: "Inspect",
            priority: "medium",
            status: "completed",
          },
          {
            content: "Test",
            priority: "medium",
            status: "completed",
          },
        ],
        sessionUpdate: "plan",
      })
    ).toStrictEqual({
      allCompleted: true,
      entries: [
        { content: "Inspect", status: "completed" },
        { content: "Test", status: "completed" },
      ],
      text: "✓ Inspect\n✓ Test",
      type: "plan",
    });
  });

  test("translates protocol updates into Thread events", () => {
    expect(
      translateSessionUpdate({
        content: [
          {
            newText: "new",
            oldText: "old",
            path: "/workspace/a.ts",
            type: "diff",
          },
        ],
        kind: "edit",
        rawInput: { path: "a.ts" },
        sessionUpdate: "tool_call",
        status: "completed",
        title: "Edit file",
        toolCallId: "tool-1",
      })
    ).toStrictEqual({
      diffs: [{ newText: "new", oldText: "old", path: "/workspace/a.ts" }],
      input: '{\n  "path": "a.ts"\n}',
      status: "completed",
      title: "Edit file",
      toolCallId: "tool-1",
      toolKind: "edit",
      type: "tool",
    });
  });
});
