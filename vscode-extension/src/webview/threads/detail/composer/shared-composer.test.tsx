// @vitest-environment jsdom
import {
  $convertFromMarkdownString,
  $convertToMarkdownString,
  TRANSFORMERS,
} from "@lexical/markdown";
import { $getRoot, getNearestEditorFromDOMNode } from "lexical";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, test } from "vitest";

import { Composer } from "../../../../../../shared/webview/thread/composer";
import { testValue } from "../../../../test-value";

testValue<{ IS_REACT_ACT_ENVIRONMENT?: boolean }>(
  globalThis
).IS_REACT_ACT_ENVIRONMENT = true;

const edit = (text: string): void => {
  const composer = document.querySelector("#composer");
  const editor = composer && getNearestEditorFromDOMNode(composer);
  if (!editor) {
    throw new Error("Shared editor not mounted");
  }
  act(() => {
    editor.update(
      () => {
        $convertFromMarkdownString(text, TRANSFORMERS, undefined, true);
        $getRoot().selectEnd();
      },
      { discrete: true }
    );
  });
};

const text = (): string => {
  const composer = document.querySelector("#composer");
  const editor = composer && getNearestEditorFromDOMNode(composer);
  if (!editor) {
    throw new Error("Shared editor not mounted");
  }
  return editor
    .getEditorState()
    .read(() => $convertToMarkdownString(TRANSFORMERS, undefined, true));
};

describe("shared composer", () => {
  test("acknowledging an earlier Thread prompt does not erase the next Thread draft", async () => {
    let acknowledge: (() => void) | undefined;
    // oxlint-disable-next-line promise/avoid-new -- the test controls when the Host acknowledges the first prompt.
    const pending = new Promise<void>((resolve) => {
      acknowledge = resolve;
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const render = (id: string): void => {
      act(() => {
        root.render(
          <Composer
            contextItems={[]}
            copyNotice={0}
            historyItems={[]}
            onCancel={() => {
              throw new Error("Unexpected cancel");
            }}
            onDraftsConsumed={() => {
              throw new Error("Unexpected draft");
            }}
            onPrompt={async () => {
              await pending;
            }}
            onRespond={() => {
              throw new Error("Unexpected interaction");
            }}
            renderFooter={({ onSend }) => (
              <button onClick={onSend}>Send</button>
            )}
            selected={{
              agentId: "magpi-acp",
              commands: [],
              drafts: [],
              id,
              status: "idle",
            }}
            setup={false}
            setupSelected={[]}
          />
        );
      });
    };
    try {
      render("first");
      edit("First message");
      act(() => {
        document.querySelector("button")?.click();
      });
      render("second");
      edit("Second draft");
      expect(text()).toBe("Second draft");
      await act(async () => {
        acknowledge?.();
        await pending;
      });
      expect(text()).toBe("Second draft");
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });
});
