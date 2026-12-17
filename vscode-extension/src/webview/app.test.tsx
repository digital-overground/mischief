import { readFileSync } from "node:fs";

import {
  $convertFromMarkdownString,
  $convertToMarkdownString,
  TRANSFORMERS,
} from "@lexical/markdown";
import {
  $getRoot,
  $getSelection,
  $isRangeSelection,
  $isTextNode,
  CONTROLLED_TEXT_INSERTION_COMMAND,
  getNearestEditorFromDOMNode,
} from "lexical";
import MarkdownIt from "markdown-it";
import { act } from "react";
// @vitest-environment jsdom
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { installTranscriptHighlighting } from "../../../shared/webview/transcript/highlight";
import type { AgentId } from "../agents/update";
import { isDefined } from "../present";
import { projectsFixture } from "../projects/projects-fixture";
import { testValue } from "../test-value";
import type { HostToWebviewMessage } from "./protocol";

const postMessage = vi.fn<(message: unknown) => void>();
const writeText = vi.fn<(text: string) => Promise<void>>(async () => {
  await Promise.resolve();
});
vi.stubGlobal("acquireVsCodeApi", () => ({ postMessage }));
if (!("getBoundingClientRect" in Range.prototype)) {
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    value: () => new DOMRect(),
  });
}
Object.defineProperty(navigator, "clipboard", {
  configurable: true,
  value: { writeText },
});
testValue<{ IS_REACT_ACT_ENVIRONMENT?: boolean }>(
  globalThis
).IS_REACT_ACT_ENVIRONMENT = true;

const FileReaderMock = function FileReaderMock(this: {
  addEventListener: (type: string, listener: () => void) => void;
  readAsDataURL: () => void;
  result: string | null;
}): void {
  let load: (() => void) | undefined;
  this.result = null;
  this.addEventListener = (type, listener) => {
    if (type === "load") {
      load = listener;
    }
  };
  this.readAsDataURL = () => {
    this.result = "data:image/png;base64,Y29tcG9zZXI=";
    load?.();
  };
};

const { App } = await import("./app");

const sendHostMessage = async (data: HostToWebviewMessage): Promise<void> => {
  await act(async () => {
    window.dispatchEvent(new MessageEvent("message", { data }));
    await Promise.resolve();
  });
};

const selectSettingsTab = (section: string): void => {
  act(() => {
    document
      .querySelector<HTMLButtonElement>(`#settings-tab-${section}`)
      ?.click();
  });
};

const threadState = (
  id: string,
  drafts: string[],
  agentId: AgentId | null = "magpi-acp"
): Extract<HostToWebviewMessage, { type: "state" }> => ({
  font: "Test Mono",
  projects: projectsFixture({ projects: [], ungrouped: [] }),
  threads: {
    selected: {
      ...(agentId === null ? {} : { agentId }),
      commands: [],
      configOptions: [],
      drafts,
      id,
      items: [],
      name: id,
      status: "idle",
      steering: [],
      streaming: false,
    },
    threads: [],
    workspace: "/workspace",
  },
  type: "state",
});

const setComposerText = (composer: HTMLElement, text: string): void => {
  const editor = getNearestEditorFromDOMNode(composer);
  if (!editor) {
    throw new Error("Missing Lexical composer editor");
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

const composerText = (composer: HTMLElement): string => {
  const editor = getNearestEditorFromDOMNode(composer);
  if (!editor) {
    throw new Error("Missing Lexical composer editor");
  }
  return editor
    .getEditorState()
    .read(() => $convertToMarkdownString(TRANSFORMERS, undefined, true));
};

const workspaceSummary = (name: string, current = false) => ({
  ahead: 0,
  behind: 0,
  changes: 0,
  current,
  linked: false,
  name,
  path: `/${name}`,
});

const threadSummary = (id: string, name: string, workspace: string) => ({
  id,
  indicator: "idle" as const,
  name,
  needsAttention: false,
  updatedAt: "2025-01-01T00:00:00.000Z",
  workspace,
});

const toggleProjectsMenu = (): void => {
  const button = document.querySelector<HTMLButtonElement>(
    "#workspace-header-trigger"
  );
  if (!button) {
    throw new Error("Missing Workspace header trigger");
  }
  act(() => {
    button.click();
  });
};

const renderApp = async (): Promise<() => Promise<void>> => {
  await Promise.resolve();
  const container = document.querySelector("#root");
  if (!(container instanceof HTMLElement)) {
    throw new Error("Missing test root");
  }
  const root = createRoot(container);
  act(() => {
    root.render(<App />);
  });
  return async () => {
    await Promise.resolve();
    act(() => {
      root.unmount();
    });
  };
};

const sendTranscriptItem = (threadId: string, text: string): void => {
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          item: { id: `${threadId}-message`, kind: "assistant", text },
          streaming: true,
          threadId,
          type: "transcript",
        } satisfies HostToWebviewMessage,
      })
    );
  });
};

describe("React webview", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    postMessage.mockClear();
    writeText.mockClear();
    document.body.innerHTML = '<div id="root"></div>';
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("renders Mermaid transcript fences as images and keeps unsupported diagrams as code", async () => {
    const unmount = await renderApp();
    const state = threadState("diagram", []);
    if (!state.threads.selected) {
      throw new Error("Missing selected Thread");
    }
    const markdown = new MarkdownIt({ html: false });
    await installTranscriptHighlighting(markdown);
    const text =
      "```mermaid\nflowchart TD\nA[Start] --> B[Done]\n```\n\n```mermaid\nnot a diagram\n```";
    state.threads.selected.items = [
      {
        html: markdown.render(text),
        id: "diagram-message",
        kind: "assistant",
        text,
      },
    ];
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: state }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
      await vi.dynamicImportSettled();
    });
    const diagram = document.querySelector<HTMLImageElement>(
      'img[alt="Mermaid diagram"]'
    );
    expect(diagram?.src).toMatch(/^data:image\/svg\+xml,/u);
    expect(document.querySelector("code.language-mermaid")?.textContent).toBe(
      "not a diagram\n"
    );
    await unmount();
  });

  test("requests older Host pages when the Thread is scrolled to the top", async () => {
    const unmount = await renderApp();
    const state = threadState("paged", []);
    if (!state.threads.selected) {
      throw new Error("Missing selected Thread");
    }
    state.threads.selected.hasOlder = true;
    state.threads.selected.items = [
      { id: "latest", kind: "assistant", text: "Latest" },
    ];
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: state }));
    });
    const chat = document.querySelector("#chat");
    if (!(chat instanceof HTMLElement)) {
      throw new Error("Missing transcript scroller");
    }
    act(() => {
      chat.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    expect(postMessage).toHaveBeenCalledWith({ type: "loadOlder" });
    state.threads.selected.hasOlder = false;
    state.threads.selected.items = [
      { id: "older", kind: "assistant", text: "Older" },
      ...state.threads.selected.items,
    ];
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: state }));
    });
    expect(document.querySelector("#chat")?.textContent).toContain("Older");
    await unmount();
  });

  test("blocks the view while the Host is unreachable and clears after reconnect", async () => {
    const unmount = await renderApp();
    act(() => {
      window.dispatchEvent(
        new MessageEvent<HostToWebviewMessage>("message", {
          data: {
            message: "Host socket unavailable",
            state: "unreachable",
            type: "hostConnection",
          },
        })
      );
    });
    expect(
      document.querySelector(".host-connection-overlay")?.textContent
    ).toContain("Mischief Host is unavailable");

    act(() => {
      window.dispatchEvent(
        new MessageEvent<HostToWebviewMessage>("message", {
          data: { state: "connected", type: "hostConnection" },
        })
      );
    });
    expect(document.querySelector(".host-connection-overlay")).toBeNull();
    await unmount();
  });

  test("continues text-based setup when Enter is pressed", async () => {
    const unmount = await renderApp();
    act(() => {
      window.dispatchEvent(
        new MessageEvent<HostToWebviewMessage>("message", {
          data: {
            font: "Test Mono",
            projects: projectsFixture({ projects: [], ungrouped: [] }),
            setup: {
              id: "addons",
              item: {
                id: "setup:addons",
                kind: "system",
                text: "Select recommended add-ons.",
              },
              options: [
                {
                  description: "Highly recommended",
                  id: "todo",
                  label: "Todo",
                },
                {
                  description: "Engineering workflows",
                  id: "matt",
                  label: "Matt Pocock Skills",
                },
              ],
            },
            threads: {
              threads: [],
              workspace: "/workspace",
            },
            type: "state",
          },
        })
      );
    });
    const composer = document.querySelector<HTMLDivElement>("#composer");
    const options = [
      ...document.querySelectorAll<HTMLInputElement>(
        ".setup-option input[type='checkbox']"
      ),
    ];
    if (!composer || !isDefined(options[0])) {
      throw new Error("Missing setup controls");
    }
    expect(options.map(({ checked }) => checked)).toStrictEqual([true, true]);
    act(() => {
      options[0]?.click();
    });

    act(() => {
      composer.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "Enter",
        })
      );
    });

    expect(document.querySelector("#transcript")?.textContent).toContain(
      "Matt Pocock Skills"
    );
    expect(composer.getAttribute("aria-placeholder")).toBe(
      "Press Enter to continue"
    );
    expect(postMessage).toHaveBeenCalledWith({
      selected: ["matt"],
      type: "setupContinue",
    });
    await unmount();
  });

  test.each([
    [null, "Choose an Agent to start a Thread"],
    ["magpi-acp", "MagPi"],
    ["claude-agent-acp", "Claude Agent"],
    ["codex-acp", "Codex"],
  ] as const)("names %s in the composer hint", async (agentId, name) => {
    const unmount = await renderApp();
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: threadState("selected", [], agentId),
        })
      );
    });
    expect(
      document
        .querySelector<HTMLDivElement>("#composer")
        ?.getAttribute("aria-placeholder")
    ).toBe(
      name === "Choose an Agent to start a Thread"
        ? name
        : `Message ${name} — @ to include context, / for commands`
    );
    await unmount();
  });

  test("auto-grows and shrinks the composer as its text changes", async () => {
    const unmount = await renderApp();
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", { data: threadState("selected", []) })
      );
    });
    const composer = document.querySelector<HTMLDivElement>("#composer");
    if (!composer) {
      throw new Error("Missing composer");
    }
    Object.defineProperty(composer, "scrollHeight", {
      configurable: true,
      get: () => (composer.textContent ? 160 : 86),
    });
    setComposerText(composer, "A longer draft");
    expect(composer.style.height).toBe("160px");

    setComposerText(composer, "");
    expect(composer.style.height).toBe("86px");
    await unmount();
  });

  test("renders and sends Markdown from the rich-text composer", async () => {
    const unmount = await renderApp();
    const markdown = "> quoted\n\n**bold** and `code`";
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: threadState("selected", [markdown]),
        })
      );
    });
    const composer = document.querySelector<HTMLDivElement>("#composer");
    if (!composer) {
      throw new Error("Missing composer");
    }

    expect(composer.querySelector("blockquote")).not.toBeNull();
    expect(composer.querySelector("strong")?.textContent).toBe("bold");
    expect(composer.querySelector("code")?.textContent).toBe("code");

    postMessage.mockClear();
    act(() => {
      composer.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "Enter",
        })
      );
    });
    expect(postMessage).toHaveBeenCalledWith({
      images: [],
      text: markdown,
      type: "prompt",
    });
    expect(composerText(composer)).toBe("");
    await unmount();
  });

  test("starts a blockquote after inline code on a new line", async () => {
    const unmount = await renderApp();
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", { data: threadState("selected", []) })
      );
    });
    const composer = document.querySelector<HTMLDivElement>("#composer");
    const editor = composer && getNearestEditorFromDOMNode(composer);
    if (!composer || !editor) {
      throw new Error("Missing composer editor");
    }
    setComposerText(composer, "`asd`");
    expect(composer.querySelector("code")?.textContent).toBe("asd");
    const type = (text: string): void => {
      for (const character of text) {
        act(() => {
          editor.dispatchCommand(CONTROLLED_TEXT_INSERTION_COMMAND, character);
        });
      }
    };
    act(() => {
      composer.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "Enter",
          shiftKey: true,
        })
      );
    });
    type("> ");
    await Promise.resolve();
    expect(composer.querySelector("blockquote")?.textContent).toBe("");
    await unmount();
  });

  test("starts a new list item on Shift+Enter", async () => {
    const unmount = await renderApp();
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", { data: threadState("selected", []) })
      );
    });
    const composer = document.querySelector<HTMLDivElement>("#composer");
    if (!composer) {
      throw new Error("Missing composer");
    }
    setComposerText(composer, "- first");
    const editor = getNearestEditorFromDOMNode(composer);
    if (!editor) {
      throw new Error("Missing Lexical composer editor");
    }
    act(() => {
      editor.update(
        () => {
          const last = $getRoot().getLastDescendant();
          if ($isTextNode(last)) {
            last.select(last.getTextContentSize(), last.getTextContentSize());
          }
        },
        { discrete: true }
      );
      composer.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "Enter",
          shiftKey: true,
        })
      );
    });
    expect(
      [...composer.querySelectorAll("li")].map((item) => item.textContent)
    ).toStrictEqual(["first", ""]);
    await unmount();
  });

  test("exits a blockquote on Shift+Enter", async () => {
    const unmount = await renderApp();
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", { data: threadState("selected", []) })
      );
    });
    const composer = document.querySelector<HTMLDivElement>("#composer");
    if (!composer) {
      throw new Error("Missing composer");
    }
    setComposerText(composer, "> quoted");
    const editor = getNearestEditorFromDOMNode(composer);
    if (!editor) {
      throw new Error("Missing Lexical composer editor");
    }
    act(() => {
      editor.update(
        () => {
          const last = $getRoot().getLastDescendant();
          if ($isTextNode(last)) {
            last.select(last.getTextContentSize(), last.getTextContentSize());
          }
        },
        { discrete: true }
      );
      composer.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "Enter",
          shiftKey: true,
        })
      );
    });
    act(() => {
      editor.update(
        () => {
          const selection = $getSelection();
          if ($isRangeSelection(selection)) {
            selection.insertText("normal");
          }
        },
        { discrete: true }
      );
    });
    const quote = composer.querySelector("blockquote");
    expect(quote?.textContent).toBe("quoted");
    expect(quote?.nextElementSibling?.textContent).toBe("normal");
    expect(composerText(composer)).toBe("> quoted\nnormal");
    await unmount();
  });

  test("Workspace expansion still works without a Thread title-bar toggle", async () => {
    const unmount = await renderApp();
    act(() => {
      window.dispatchEvent(
        new MessageEvent<HostToWebviewMessage>("message", {
          data: {
            font: "Test Mono",
            projects: projectsFixture({
              projects: [
                {
                  name: "project",
                  root: "/project",
                  workspaces: [
                    {
                      ahead: 0,
                      behind: 0,
                      changes: 0,
                      current: true,
                      linked: false,
                      name: "workspace",
                      path: "/workspace",
                    },
                    {
                      ahead: 0,
                      behind: 0,
                      changes: 0,
                      current: false,
                      linked: true,
                      name: "remote",
                      path: "/remote",
                    },
                  ],
                },
              ],
              ungrouped: [],
            }),
            threads: {
              threads: [threadSummary("thread", "Thread", "/workspace")],
              workspace: "/workspace",
            },
            type: "state",
          },
        })
      );
    });
    const toggle = document.querySelector<HTMLButtonElement>(
      ".workspace-node.current .workspace-toggle"
    );
    if (!toggle) {
      throw new Error("Missing Workspace toggle");
    }
    expect(document.querySelector("#maximize-thread")).toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { expanded: false, type: "setAllExpanded" },
        })
      );
    });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    act(() => {
      toggle.click();
    });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await unmount();
  });

  test("does not tint the Thread header with the Workspace window color", async () => {
    const unmount = await renderApp();
    act(() => {
      window.dispatchEvent(
        new MessageEvent<HostToWebviewMessage>("message", {
          data: {
            font: "Test Mono",
            projects: projectsFixture({
              projects: [],
              ungrouped: [
                { ...workspaceSummary("workspace", true), color: "#123abc" },
              ],
            }),
            threads: { threads: [], workspace: "/workspace" },
            type: "state",
          },
        })
      );
    });
    expect(
      document.querySelector<HTMLElement>("#thread-header")?.style
        .backgroundColor
    ).toBe("");
    await unmount();
  });

  test("puts the Agent on the left and makes the full title Rename", async () => {
    const unmount = await renderApp();
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", { data: threadState("selected", []) })
      );
    });
    const header = document.querySelector("#thread-header");
    const rename = document.querySelector<HTMLButtonElement>("#rename-thread");
    const title = document.querySelector<HTMLElement>("#thread-title");
    const close = document.querySelector<HTMLButtonElement>("#close-thread");
    if (!header || !rename || !title || !close) {
      throw new Error("Missing Thread title actions");
    }
    expect({
      actions: [
        ...(header.querySelector(".thread-header-actions")?.children ?? []),
      ].map((child) => child.id),
      agent: [
        ...(header.querySelector(".thread-header-agent")?.children ?? []),
      ].map((child) => child.className),
      header: [...header.children].map((child) => child.className),
      titleClickable: rename.contains(title),
      titleContents: [...rename.children].map(
        (child) => child.id || child.getAttribute("class")
      ),
    }).toStrictEqual({
      actions: ["close-thread"],
      agent: ["thread-agent"],
      header: [
        "thread-header-agent",
        "thread-title-group",
        "thread-header-actions",
      ],
      titleClickable: true,
      titleContents: ["thread-title", "lucide thread-action-icon"],
    });
    postMessage.mockClear();
    act(() => {
      title.click();
      close.click();
    });
    expect(postMessage.mock.calls).toStrictEqual([
      [{ id: "selected", type: "renameThread" }],
      [{ id: "selected", type: "removeThread" }],
    ]);
    await unmount();
  });

  test("shows the configured Agent icons in the title and beside each Thread time", async () => {
    const unmount = await renderApp();
    const base = threadState("selected", [], "codex-acp");
    const icons = {
      "claude-agent-acp": "webview:/media/agents/claude-acp.svg",
      "codex-acp": "webview:/media/agents/codex-acp.svg",
      "magpi-acp": "webview:/media/agents/magpi-acp.svg",
    };
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            ...base,
            agentIcons: icons,
            projects: projectsFixture({
              projects: [],
              ungrouped: [workspaceSummary("workspace", true)],
            }),
            threads: {
              ...base.threads,
              threads: [
                {
                  ...threadSummary("first", "First", "/workspace"),
                  agentId: "magpi-acp",
                },
                {
                  ...threadSummary("second", "Second", "/workspace"),
                  agentId: "claude-agent-acp",
                },
                {
                  ...threadSummary("third", "Third", "/workspace"),
                  agentId: "codex-acp",
                },
              ],
            },
          },
        })
      );
    });
    expect(document.querySelector(".thread-header-agent")?.textContent).toBe(
      ""
    );
    expect(
      document
        .querySelector(".thread-header-agent .agent-icon")
        ?.getAttribute("aria-label")
    ).toBe("Codex");
    expect(
      [...document.querySelectorAll("#navigator-list .thread-activity")].map(
        (activity) => ({
          agent: activity
            .querySelector(".agent-icon")
            ?.getAttribute("aria-label"),
          icon: activity.querySelector<HTMLElement>(".agent-icon")?.style
            .maskImage,
          time: activity.firstChild?.textContent,
        })
      )
    ).toStrictEqual([
      {
        agent: "MagPi",
        icon: `url("${icons["magpi-acp"]}")`,
        time: testValue<unknown>(expect.any(String)),
      },
      {
        agent: "Claude Agent",
        icon: `url("${icons["claude-agent-acp"]}")`,
        time: testValue<unknown>(expect.any(String)),
      },
      {
        agent: "Codex",
        icon: `url("${icons["codex-acp"]}")`,
        time: testValue<unknown>(expect.any(String)),
      },
    ]);
    await unmount();
  });

  test("shows a button tooltip after a short hover delay", async () => {
    vi.useFakeTimers();
    const unmount = await renderApp();
    try {
      act(() => {
        window.dispatchEvent(
          new MessageEvent("message", { data: threadState("selected", []) })
        );
      });
      const close = document.querySelector<HTMLButtonElement>("#close-thread");
      if (!close) {
        throw new Error("Missing Close Thread button");
      }

      void act(() =>
        close.dispatchEvent(
          new MouseEvent("mouseover", {
            bubbles: true,
            clientX: 20,
            clientY: 20,
          })
        )
      );

      expect(document.querySelector('[role="tooltip"]')).toBeNull();
      void act(() => vi.advanceTimersByTime(350));
      expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(
        "Close Thread"
      );
      void act(() =>
        close.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }))
      );
      expect(document.querySelector('[role="tooltip"]')).toBeNull();
      act(() => {
        close.focus();
      });
      expect(document.querySelector('[role="tooltip"]')).toBeNull();
      void act(() => vi.advanceTimersByTime(350));
      expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(
        "Close Thread"
      );
    } finally {
      await unmount();
      vi.useRealTimers();
    }
  });

  test("keeps independent themes and follows VS Code mode and high contrast", async () => {
    const unmount = await renderApp();
    const { dataset } = document.documentElement;
    const buttons = [
      ...document.querySelectorAll<HTMLButtonElement>(
        ".appearance-settings button"
      ),
    ];
    const transitions: string[] = [];
    const record = () => {
      transitions.push(`${dataset.colorScheme}/${dataset.palette}`);
    };
    const click = (label: string) => {
      const button = buttons.find((item) =>
        (
          item.querySelector(".appearance-caption") ?? item
        ).textContent?.startsWith(label)
      );
      if (!button) {
        throw new Error(`Missing appearance button: ${label}`);
      }
      act(() => {
        button.click();
      });
    };
    try {
      record();
      click("For Visibility");
      record();
      expect(postMessage).toHaveBeenLastCalledWith({
        type: "setAppearance",
        value: {
          dark: "tokyo-night-storm",
          light: "sandstone",
          mode: "system",
        },
      });
      const setHostTheme = async (className: string) => {
        await act(async () => {
          document.body.className = className;
          await Promise.resolve();
        });
        record();
      };
      await setHostTheme("vscode-light");
      click("dark");
      click("You’re Absolutely Right");
      record();
      click("light");
      record();
      await setHostTheme("vscode-high-contrast-light");
      await setHostTheme("vscode-dark");
      act(() => {
        window.dispatchEvent(
          new MessageEvent("message", {
            data: {
              type: "appearance",
              value: { dark: "sandstone", light: "daylight", mode: "dark" },
            },
          })
        );
      });
      record();
      expect(transitions).toStrictEqual([
        "dark/tokyo-night-storm",
        "dark/tokyo-night-storm",
        "light/sandstone",
        "dark/dusk",
        "light/sandstone",
        "light/vscode-contrast",
        "light/sandstone",
        "dark/tokyo-night-storm",
      ]);
    } finally {
      await unmount();
      document.body.className = "";
    }
  });

  test("switches between the four Settings tabs with the keyboard", async () => {
    const unmount = await renderApp();
    try {
      const dialog =
        document.querySelector<HTMLDialogElement>("#settings-dialog");
      if (!dialog) {
        throw new Error("Missing Settings dialog");
      }
      Object.defineProperty(dialog, "showModal", {
        value: () => {
          dialog.open = true;
        },
      });
      await sendHostMessage({
        agents: [],
        assignWorkspaceColors: true,
        defaultAgent: "",
        type: "showSettings",
      });
      const tabs = [
        ...dialog.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
      ];
      expect(tabs.map((tab) => tab.textContent)).toStrictEqual([
        "Appearance",
        "Projects",
        "Agents",
        "Diagnostics",
      ]);
      const active = () => ({
        panel: dialog
          .querySelector('[role="tabpanel"]:not([hidden])')
          ?.getAttribute("aria-labelledby"),
        tab: dialog.querySelector('[role="tab"][aria-selected="true"]')
          ?.textContent,
      });
      expect(active()).toStrictEqual({
        panel: "settings-tab-Appearance",
        tab: "Appearance",
      });
      const press = (key: string): void => {
        act(() => {
          dialog
            .querySelector(":focus")
            ?.dispatchEvent(
              new KeyboardEvent("keydown", { bubbles: true, key })
            );
        });
      };
      tabs[0].focus();
      press("ArrowDown");
      expect({ ...active(), focus: document.activeElement }).toStrictEqual({
        focus: tabs[1],
        panel: "settings-tab-Projects",
        tab: "Projects",
      });
      press("End");
      expect(
        dialog.querySelector('[role="tabpanel"]:not([hidden])')?.textContent
      ).toContain("Hostconnected");
      press("ArrowDown");
      expect(document.activeElement).toBe(tabs[0]);
    } finally {
      await unmount();
    }
  });

  test("Settings imports only checked Pi discovery results", async () => {
    const { prototype } = HTMLDialogElement;
    Object.defineProperties(prototype, {
      close: {
        configurable: true,
        value(this: HTMLDialogElement) {
          this.open = false;
        },
      },
      showModal: {
        configurable: true,
        value(this: HTMLDialogElement) {
          this.open = true;
        },
      },
    });
    const unmount = await renderApp();
    try {
      await sendHostMessage({
        agents: [],
        assignWorkspaceColors: true,
        defaultAgent: "",
        type: "showSettings",
      });
      selectSettingsTab("Projects");
      const reply = async (value: unknown): Promise<void> => {
        const { requestId } = testValue<{ requestId: number }>(
          postMessage.mock.lastCall?.[0]
        );
        await sendHostMessage({ requestId, type: "workflowResult", value });
      };
      act(() => {
        document
          .querySelector<HTMLButtonElement>(
            'button[aria-describedby="workspace-discovery-description"]'
          )
          ?.click();
      });
      expect(postMessage.mock.lastCall?.[0]).toMatchObject({
        action: "findMyProjects",
        fields: {},
      });
      await reply([
        {
          lastUsedAt: 100,
          path: "/worktrees/feature",
          projectRoot: "/project",
        },
        { lastUsedAt: 200, path: "/standalone" },
      ]);
      const picker = document.querySelector<HTMLDialogElement>(
        ".find-projects-dialog"
      );
      expect(picker?.open).toBeTruthy();
      act(() => {
        [...(picker?.querySelectorAll("button") ?? [])]
          .find((button) => button.textContent === "Add selected")
          ?.click();
      });
      expect(postMessage.mock.lastCall?.[0]).toMatchObject({
        action: "workspaceActivateFromHistory",
        fields: { path: "/worktrees/feature" },
      });
      await reply(true);
      expect(document.querySelector(".find-projects-dialog")).toBeNull();
    } finally {
      await unmount();
      Reflect.deleteProperty(prototype, "close");
      Reflect.deleteProperty(prototype, "showModal");
    }
  });

  test("shows the sole installed Agent as the automatic default without saving it", async () => {
    const unmount = await renderApp();
    try {
      const magpi = {
        id: "magpi-acp",
        installedVersion: "1.0.0",
        name: "MagPi",
        state: "current",
      } as const;
      const codex = {
        id: "codex-acp",
        name: "Codex",
        state: "missing",
      } as const;
      await sendHostMessage({
        agents: [magpi, codex],
        assignWorkspaceColors: true,
        defaultAgent: "codex-acp",
        open: false,
        type: "showSettings",
      });
      postMessage.mockClear();
      selectSettingsTab("Agents");
      expect(document.querySelector("#default-agent")?.textContent).toBe(
        "MagPiOnly installed Agent"
      );
      expect(document.querySelector("button#default-agent")).toBeNull();

      await sendHostMessage({
        agents: [
          magpi,
          { ...codex, installedVersion: "1.0.0", state: "current" },
        ],
        type: "agents",
      });
      expect(document.querySelector("button#default-agent")?.textContent).toBe(
        "Codex"
      );
      expect(postMessage).not.toHaveBeenCalled();
    } finally {
      await unmount();
    }
  });

  test("opens Settings and sends controls from the Projects and Agents sections", async () => {
    const unmount = await renderApp();
    const dialog =
      document.querySelector<HTMLDialogElement>("#settings-dialog");
    if (!dialog) {
      throw new Error("Missing Settings dialog");
    }
    Object.defineProperty(dialog, "showModal", {
      value: () => {
        dialog.open = true;
      },
    });
    await sendHostMessage({
      agents: [
        {
          id: "magpi-acp",
          installedVersion: "0.3.0",
          latestVersion: "0.3.0",
          name: "MagPi",
          state: "current",
        },
        {
          id: "codex-acp",
          installedVersion: "1.0.0",
          name: "Codex",
          state: "current",
        },
      ],
      assignWorkspaceColors: false,
      defaultAgent: "",
      todoExtensionEnabled: true,
      type: "showSettings",
    });
    selectSettingsTab("Projects");
    const colors = dialog.querySelector<HTMLInputElement>(
      'input[aria-describedby="assign-workspace-colors-description"]'
    );
    expect({ checked: colors?.checked, open: dialog.open }).toStrictEqual({
      checked: false,
      open: true,
    });
    postMessage.mockClear();
    act(() => {
      colors?.click();
    });
    expect(postMessage).toHaveBeenCalledExactlyOnceWith({
      type: "setAssignWorkspaceColors",
      value: true,
    });

    selectSettingsTab("Agents");
    const defaultAgent =
      dialog.querySelector<HTMLButtonElement>("#default-agent");
    const todo = dialog.querySelector<HTMLInputElement>(
      'input[aria-describedby="todo-extension-description"]'
    );
    expect({
      agent: dialog.querySelector(".settings-agent")?.textContent,
      defaultAgent: defaultAgent?.textContent?.trim(),
      todoChecked: todo?.checked,
    }).toStrictEqual({
      agent: "MagPiInstalled 0.3.0 · Latest 0.3.0 · Up to dateInstall managed",
      defaultAgent: "Choose each time",
      todoChecked: true,
    });
    postMessage.mockClear();
    act(() => {
      defaultAgent?.click();
    });
    const magpi = [
      ...dialog.querySelectorAll<HTMLButtonElement>('[role="option"]'),
    ].find((option) => option.textContent?.includes("MagPi"));
    act(() => {
      magpi?.click();
    });
    expect(postMessage).toHaveBeenCalledExactlyOnceWith({
      id: "magpi-acp",
      type: "setDefaultAgent",
    });
    postMessage.mockClear();
    act(() => {
      todo?.click();
    });
    expect(postMessage).toHaveBeenCalledExactlyOnceWith({
      type: "setTodoExtensionEnabled",
      value: false,
    });
    await unmount();
  });

  test("shows Agent icons beside Default Agent choices", async () => {
    const unmount = await renderApp();
    const icons = {
      "claude-agent-acp": "webview:/media/agents/claude-acp.svg",
      "codex-acp": "webview:/media/agents/codex-acp.svg",
      "magpi-acp": "webview:/media/agents/magpi-acp.svg",
    };
    const dialog =
      document.querySelector<HTMLDialogElement>("#settings-dialog");
    if (!dialog) {
      throw new Error("Missing Settings dialog");
    }
    Object.defineProperty(dialog, "showModal", {
      value: () => {
        dialog.setAttribute("open", "");
      },
    });
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { ...threadState("selected", []), agentIcons: icons },
        })
      );
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            agents: [
              { id: "magpi-acp", name: "MagPi", state: "current" },
              {
                id: "claude-agent-acp",
                name: "Claude Agent",
                state: "current",
              },
              { id: "codex-acp", name: "Codex", state: "current" },
            ],
            assignWorkspaceColors: true,
            defaultAgent: "",
            type: "showSettings",
          } satisfies HostToWebviewMessage,
        })
      );
    });
    selectSettingsTab("Agents");
    act(() => {
      document.querySelector<HTMLButtonElement>("#default-agent")?.click();
    });
    expect(
      [...document.querySelectorAll(".default-agent-menu [role='option']")].map(
        (option) => ({
          icon: option.querySelector<HTMLElement>(".agent-icon")?.style
            .maskImage,
          name: option.textContent?.trim(),
        })
      )
    ).toStrictEqual([
      { icon: undefined, name: "✓Choose each time" },
      { icon: `url("${icons["magpi-acp"]}")`, name: "MagPi" },
      { icon: `url("${icons["claude-agent-acp"]}")`, name: "Claude Agent" },
      { icon: `url("${icons["codex-acp"]}")`, name: "Codex" },
    ]);
    await unmount();
  });

  test("positions the Default Agent menu under its trigger", async () => {
    const unmount = await renderApp();
    const style = document.createElement("style");
    style.textContent = readFileSync("../shared/webview/webview.css", "utf-8");
    document.head.append(style);
    selectSettingsTab("Agents");
    const picker = document.querySelector(".settings-agent-picker");
    const trigger = document.querySelector<HTMLButtonElement>("#default-agent");
    if (!picker || !trigger) {
      throw new Error("Missing Default Agent control");
    }
    act(() => {
      trigger.click();
    });
    const menu = picker.querySelector(".default-agent-menu");
    expect(menu && getComputedStyle(menu).position).toBe("absolute");
    style.remove();
    await unmount();
  });

  test("supports keyboard navigation in the Default Agent menu", async () => {
    const unmount = await renderApp();
    const dialog =
      document.querySelector<HTMLDialogElement>("#settings-dialog");
    selectSettingsTab("Agents");
    const trigger = dialog?.querySelector<HTMLButtonElement>("#default-agent");
    if (!dialog || !trigger) {
      throw new Error("Missing Default Agent control");
    }
    Object.defineProperty(dialog, "showModal", {
      value: () => {
        dialog.setAttribute("open", "");
      },
    });
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            agents: [{ id: "magpi-acp", name: "MagPi", state: "current" }],
            assignWorkspaceColors: true,
            defaultAgent: "magpi-acp",
            type: "showSettings",
          } satisfies HostToWebviewMessage,
        })
      );
    });
    act(() => {
      trigger.click();
    });
    act(() => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "ArrowDown" })
      );
    });
    expect(document.activeElement?.textContent).toContain("Choose each time");
    act(() => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "Escape" })
      );
    });
    expect({
      expanded: trigger.getAttribute("aria-expanded"),
      focusReturned: document.activeElement === trigger,
    }).toStrictEqual({ expanded: "false", focusReturned: true });
    act(() => {
      trigger.click();
    });
    act(() => {
      trigger.click();
    });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await unmount();
  });

  test("routes approved Agent install and update controls to the host", async () => {
    const unmount = await renderApp();
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            agents: [
              {
                id: "claude-agent-acp",
                name: "Claude Agent",
                state: "missing",
              },
              {
                id: "codex-acp",
                installedVersion: "2.1.1",
                latestVersion: "2.2.1",
                managed: true,
                name: "Codex",
                state: "updateAvailable",
              },
            ],
            type: "agents",
          } satisfies HostToWebviewMessage,
        })
      );
    });
    selectSettingsTab("Agents");
    const buttons = document.querySelectorAll<HTMLButtonElement>(
      ".settings-agent button"
    );
    expect(
      [...buttons].map((button) => ({
        icon: button.querySelector("svg path")?.getAttribute("d"),
        label: button.getAttribute("aria-label"),
        style: button.className,
      }))
    ).toStrictEqual([
      {
        icon: "M12 3v12",
        label: "Install Claude Agent managed",
        style: "action primary",
      },
      { icon: undefined, label: "Check Codex for updates", style: "action" },
    ]);
    postMessage.mockClear();
    act(() => {
      buttons[0]?.click();
      buttons[1]?.click();
    });
    expect(postMessage.mock.calls).toStrictEqual([
      [{ id: "claude-agent-acp", type: "installAgent" }],
      [{ id: "codex-acp", type: "checkAgent" }],
    ]);
    await unmount();
  });

  test("always shows commonly copied files and dismisses on Cancel or X", async () => {
    const unmount = await renderApp();
    const dialog = document.querySelector<HTMLDialogElement>(
      "#project-setup-dialog"
    );
    if (!dialog) {
      throw new Error("Missing Project setup dialog");
    }
    Object.defineProperties(dialog, {
      close: {
        value: () => {
          dialog.removeAttribute("open");
          dialog.dispatchEvent(new Event("close", { bubbles: true }));
        },
      },
      showModal: {
        value: () => {
          dialog.setAttribute("open", "");
        },
      },
    });
    const emptySetup: HostToWebviewMessage = {
      command: "",
      creating: false,
      entries: [],
      project: "/project",
      review: false,
      selected: [],
      suggestions: [],
      type: "showProjectSetup",
    };
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: emptySetup }));
    });
    expect({
      common: dialog.querySelector(".project-setup-common h5")?.textContent,
      detected: dialog.querySelector(".setup-suggestions h5")?.textContent,
      empty: dialog.textContent?.includes("No commonly copied files found."),
      ignoredInfo:
        dialog.querySelector(
          'button[title="Copy these currently gitignored files to new Workspaces"]'
        ) !== null,
      section: dialog.querySelector("h3")?.textContent,
      setupInfo:
        dialog.querySelector(
          'button[title="Run these commands in the new Workspace terminal after it opens."]'
        ) !== null,
      title: dialog.querySelector("h2")?.textContent,
    }).toStrictEqual({
      common: "Commonly copied files",
      detected: "Detected setup commands:",
      empty: true,
      ignoredInfo: true,
      section: "New Workspaces",
      setupInfo: true,
      title: "Project Settings",
    });
    for (const title of ["Cancel setup", "Close setup"]) {
      postMessage.mockClear();
      act(() => {
        dialog
          .querySelector<HTMLButtonElement>(`button[title="${title}"]`)
          ?.click();
      });
      expect(dialog.open).toBeFalsy();
      expect(postMessage).toHaveBeenCalledWith({
        project: "/project",
        type: "dismissProjectSetup",
      });
      act(() => {
        window.dispatchEvent(new MessageEvent("message", { data: emptySetup }));
      });
    }
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { ...emptySetup, suggestions: ["pnpm install"] },
        })
      );
    });
    act(() => {
      [
        ...dialog.querySelectorAll<HTMLButtonElement>(
          ".setup-suggestions button"
        ),
      ]
        .find((button) => button.textContent === "pnpm install")
        ?.click();
    });
    expect(dialog.querySelector("textarea")?.value).toBe("pnpm install");
    await unmount();
  });

  test("pages shared Thread History, filters registered sessions and reopens a choice", async () => {
    const { prototype } = HTMLDialogElement;
    Object.defineProperty(prototype, "showModal", {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.setAttribute("open", "");
      },
    });
    const unmount = await renderApp();
    try {
      const state = threadState("selected", []);
      state.threads.threads.push({
        agentId: "magpi-acp",
        id: "selected",
        indicator: "idle",
        name: "Already open",
        needsAttention: false,
        sessionId: "current",
        updatedAt: "2026-09-16",
        workspace: "/workspace",
      });
      await sendHostMessage(state);
      await sendHostMessage({
        type: "showThreadHistory",
        workspace: "/workspace",
      });
      const reply = async (value: unknown): Promise<void> => {
        const { requestId } = testValue<{ requestId: number }>(
          postMessage.mock.lastCall?.[0]
        );
        await sendHostMessage({
          requestId,
          type: "workflowResult",
          value,
        });
      };
      const cwd = "/workspace";
      await reply({
        entries: [
          { cwd, sessionId: "current", title: "Already open" },
          { cwd: "/other", sessionId: "other", title: "Another Workspace" },
          { cwd, sessionId: "untitled" },
          {
            cwd,
            meta: {
              magPiAcp: { preview: "Fix the login cache", previewRole: "user" },
            },
            sessionId: "newest",
            title: "Previous\n  Thread",
            updatedAt: new Date().toISOString(),
          },
        ],
        nextCursor: "more",
      });
      const buttons = document.querySelectorAll<HTMLButtonElement>(
        "#history-dialog .history-results button"
      );
      expect([...buttons].map((button) => button.textContent)).toStrictEqual([
        "Previous\n  ThreadnowYou: Fix the login cache",
        "Untitled Thread",
        "Load more",
      ]);
      act(() => {
        buttons[2].click();
      });
      expect(postMessage.mock.lastCall?.[0]).toMatchObject({
        action: "agentHistory",
        fields: { cursor: "more", cwd },
      });
      await reply({
        entries: [
          { cwd, sessionId: "untitled" },
          { cwd, sessionId: "older" },
        ],
        nextCursor: null,
      });
      expect(document.querySelector(".history-count")?.textContent).toBe(
        "3 loaded"
      );
      act(() => {
        buttons[0].click();
      });
      expect(postMessage.mock.lastCall?.[0]).toMatchObject({
        action: "reopenThread",
        fields: {
          agentId: "magpi-acp",
          cwd,
          sessionId: "newest",
          title: "Previous Thread",
        },
      });
      await reply(null);
      expect(document.querySelector("#history-dialog")).toBeNull();
    } finally {
      await unmount();
      Reflect.deleteProperty(prototype, "showModal");
    }
  });

  test("selects an issue and branch in the shared Workspace picker", async () => {
    const { prototype } = HTMLDialogElement;
    Object.defineProperties(prototype, {
      close: {
        configurable: true,
        value(this: HTMLDialogElement) {
          this.removeAttribute("open");
        },
      },
      showModal: {
        configurable: true,
        value(this: HTMLDialogElement) {
          this.setAttribute("open", "");
        },
      },
    });
    const unmount = await renderApp();
    try {
      await sendHostMessage({
        action: { project: "/project", type: "openIssues" },
        type: "showWorkspaceWorkflow",
      });
      const picker = document.querySelector(".project-flow");
      const choose = (text: string): void => {
        const button = [
          ...(picker?.querySelectorAll<HTMLButtonElement>("button") ?? []),
        ].find((item) => item.textContent?.includes(text));
        if (!button) {
          throw new Error(`Missing picker choice: ${text}`);
        }
        act(() => {
          button.click();
        });
      };
      const result = async (value: unknown): Promise<void> => {
        const lookup = testValue<{ requestId: number }>(
          postMessage.mock.lastCall?.[0]
        );
        await sendHostMessage({
          requestId: lookup.requestId,
          type: "workflowResult",
          value,
        });
      };
      choose("Linear");
      await result([
        {
          identifier: "MIS-42",
          title: "Fix workspace",
          url: "https://linear.app/issue/MIS-42",
        },
      ]);
      expect(
        document.querySelector(".project-flow-issue a")?.getAttribute("href")
      ).toBe("https://linear.app/issue/MIS-42");
      choose("MIS-42");
      await result([{ current: true, name: "main", remoteOnly: false }]);
      choose("main");
      expect(
        document.querySelector<HTMLInputElement>(".project-flow input")?.value
      ).toBe("issue-mis-42_fix-workspace");
      choose("Review Workspace");
      expect(postMessage).toHaveBeenLastCalledWith({
        issue: {
          identifier: "MIS-42",
          provider: "linear",
          title: "Fix workspace",
          url: "https://linear.app/issue/MIS-42",
        },
        name: "issue-mis-42_fix-workspace",
        path: "/project",
        sourceRef: "main",
        type: "reviewWorkspace",
      });
      expect(document.querySelector(".project-flow")).toBeNull();
    } finally {
      await unmount();
      Reflect.deleteProperty(prototype, "showModal");
      Reflect.deleteProperty(prototype, "close");
    }
  });

  test("reviews per-Workspace files and editable commands separately from Project settings", async () => {
    const unmount = await renderApp();
    const dialog = document.querySelector<HTMLDialogElement>(
      "#new-workspace-dialog"
    );
    if (!dialog) {
      throw new Error("Missing Project setup dialog");
    }
    Object.defineProperties(dialog, {
      close: {
        value: () => {
          dialog.removeAttribute("open");
          dialog.dispatchEvent(new Event("close"));
        },
      },
      showModal: {
        value: () => {
          dialog.setAttribute("open", "");
        },
      },
    });
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            command: "pnpm install",
            creating: true,
            entries: [".env", "notes.txt", "cache/"],
            project: "/project",
            review: false,
            selected: ["notes.txt"],
            suggestions: [],
            type: "showProjectSetup",
            workspace: {
              branch: "new-thing",
              path: "/worktrees/project-new-thing",
            },
          } satisfies HostToWebviewMessage,
        })
      );
    });
    expect(
      [
        ...dialog.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
      ].map((item) => [item.parentElement?.textContent, item.checked])
    ).toStrictEqual([
      [".env", false],
      ["notes.txt", true],
      ["cache/", false],
    ]);
    const [location, branch] = dialog.querySelectorAll(
      ".workspace-preview-row"
    );
    expect({
      branch: branch?.textContent?.includes("new-thing"),
      branchIcon: branch
        ?.querySelector("svg path")
        ?.getAttribute("d")
        ?.startsWith("M6 3v12"),
      command: dialog.querySelector("textarea")?.value,
      folderIcon: location
        ?.querySelector("svg path")
        ?.getAttribute("d")
        ?.startsWith("M20 20H4"),
      path: location?.querySelector(".workspace-preview-path")?.textContent,
      title: dialog.querySelector("h2")?.textContent,
    }).toStrictEqual({
      branch: true,
      branchIcon: true,
      command: "pnpm install",
      folderIcon: true,
      path: "/worktrees/project-new-thing",
      title: "New Workspace",
    });
    const search = dialog.querySelector<HTMLInputElement>(
      'input[aria-label="Search other ignored items"]'
    );
    if (!search) {
      throw new Error("Missing ignored file search");
    }
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )?.set?.call(search, "A*H");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(
      [...dialog.querySelectorAll("details .settings-name")].map(
        (item) => item.textContent
      )
    ).toStrictEqual(["cache/"]);

    postMessage.mockClear();
    const secret = dialog.querySelector<HTMLInputElement>(
      'input[type="checkbox"]'
    );
    const save = dialog.querySelector<HTMLButtonElement>(
      'button[title="Add Workspace"]'
    );
    act(() => {
      secret?.click();
    });
    act(() => {
      save?.click();
    });
    expect(postMessage).toHaveBeenCalledWith({
      command: "pnpm install",
      project: "/project",
      selected: ["notes.txt", ".env"],
      type: "saveProjectSetup",
    });
    await unmount();
  });

  test("routes internal Project actions from a current linked Workspace", async () => {
    const unmount = await renderApp();
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            font: "Test Mono",
            projects: projectsFixture({
              projects: [
                {
                  name: "project",
                  root: "/project",
                  workspaces: [
                    {
                      ahead: 0,
                      behind: 0,
                      changes: 0,
                      current: true,
                      linked: true,
                      name: "workspace",
                      path: "/workspace",
                    },
                  ],
                },
              ],
              ungrouped: [],
            }),
            threads: { threads: [] },
            type: "state",
          } satisfies HostToWebviewMessage,
        })
      );
    });
    const trigger = document.querySelector<HTMLButtonElement>(
      '.workspace-node.current [aria-label="Workspace actions"]'
    );
    if (!trigger) {
      throw new Error("Missing Workspace actions control");
    }
    act(() => {
      trigger.click();
    });
    const openIssues = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ].find((button) => button.textContent?.includes("Start work on issue"));
    const icon = openIssues?.querySelector("svg");
    if (!openIssues || !icon) {
      throw new Error("Missing Start work on issue control");
    }
    postMessage.mockClear();
    act(() => {
      openIssues.click();
    });

    expect({
      circles: icon.querySelectorAll("circle").length,
      className: icon.getAttribute("class"),
      message: postMessage.mock.calls,
      paths: icon.querySelectorAll("path").length,
    }).toStrictEqual({
      circles: 2,
      className: "lucide",
      message: [[{ path: "/project", type: "openIssues" }]],
      paths: 2,
    });
    act(() => {
      trigger.click();
    });
    const newWorkspace = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ].find((button) => button.textContent?.includes("Add Workspace"));
    if (!newWorkspace) {
      throw new Error("Missing New Workspace control");
    }
    postMessage.mockClear();
    act(() => {
      newWorkspace.click();
    });
    expect(postMessage.mock.calls).toStrictEqual([
      [{ path: "/project", type: "newWorkspace" }],
    ]);
    const row = document.querySelector<HTMLElement>(
      ".workspace-node.current .workspace-row"
    );
    if (!row) {
      throw new Error("Missing current Workspace row");
    }
    act(() => {
      row.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          clientX: 60,
          clientY: 80,
        })
      );
    });
    const menuItems = [
      ...document.querySelectorAll<HTMLButtonElement>(
        '.workspace-menu [role="menuitem"]'
      ),
    ];
    expect({
      gear: menuItems
        .find((button) => button.textContent?.includes("Project Settings"))
        ?.querySelector("svg path")
        ?.getAttribute("d")
        ?.startsWith("M12 2.5"),
      labels: menuItems.map((button) => button.textContent?.trim()),
    }).toStrictEqual({
      gear: true,
      labels: [
        "Start work on issue",
        "Add Workspace",
        "Project Settings",
        "Thread History",
        "Close Workspace",
      ],
    });
    act(() => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "ArrowDown" })
      );
    });
    expect(document.activeElement?.textContent?.trim()).toBe("Add Workspace");
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "Escape" })
      );
    });
    act(() => {
      trigger.click();
    });
    const close = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ].find((button) => button.textContent?.includes("Close Workspace"));
    postMessage.mockClear();
    act(() => {
      close?.click();
    });
    expect({
      message: postMessage.mock.calls,
      spinner: row
        .querySelector(".workspace-close-spinner")
        ?.getAttribute("aria-label"),
    }).toStrictEqual({
      message: [[{ path: "/workspace", type: "closeWorkspace" }]],
      spinner: "Closing Workspace",
    });
    await unmount();
  });

  test("shows only the exact current Workspace outside the folder flyout", async () => {
    const unmount = await renderApp();
    act(() => {
      window.dispatchEvent(
        new MessageEvent<HostToWebviewMessage>("message", {
          data: {
            font: "Test Mono",
            projects: projectsFixture({
              projects: [
                {
                  name: "current-project",
                  root: "/current-project",
                  workspaces: [
                    workspaceSummary("current", true),
                    workspaceSummary("current-linked"),
                  ],
                },
                {
                  name: "other-project",
                  root: "/other-project",
                  workspaces: [workspaceSummary("other")],
                },
              ],
              ungrouped: [workspaceSummary("loose")],
            }),
            threads: { threads: [] },
            type: "state",
          },
        })
      );
    });
    expect(document.querySelector("#workspace-title")?.textContent).toBe(
      "Workspaces"
    );
    expect(
      [...document.querySelectorAll(".workspace-open .name")].map(
        (name) => name.textContent
      )
    ).toStrictEqual(["current"]);
    toggleProjectsMenu();
    expect(
      [
        ...document.querySelectorAll(
          "#navigator-flyout-list .workspace-open .name"
        ),
      ].map((name) => name.textContent)
    ).toStrictEqual(["current", "current-linked", "loose", "other"]);
    await unmount();
  });

  test("keeps other Projects and worktrees in the Workspace browser, not the sidebar", async () => {
    const unmount = await renderApp();
    const projectRoot = "/repo";
    const primary = {
      ...workspaceSummary("repo", true),
      branch: "dev",
      projectRoot,
    };
    const linked = { ...workspaceSummary("review"), linked: true, projectRoot };
    const empty = { ...workspaceSummary("empty"), linked: true, projectRoot };
    const other = { ...workspaceSummary("other"), projectRoot: "/other" };
    act(() => {
      window.dispatchEvent(
        new MessageEvent<HostToWebviewMessage>("message", {
          data: {
            font: "Test Mono",
            projects: {
              navigation: {
                current: { projectRoot, workspace: primary },
                inventory: [primary, linked, empty, other],
                workspaces: [primary, other],
              },
            },
            threads: {
              threads: [
                threadSummary("repo-thread", "Repo Thread", primary.path),
              ],
            },
            type: "state",
          },
        })
      );
    });
    expect({
      threads: [
        ...document.querySelectorAll("#navigator-list .thread-row .name"),
      ].map((name) => name.textContent),
      workspaces: [
        ...document.querySelectorAll("#navigator-list .workspace-open .name"),
      ].map((name) => name.textContent),
    }).toStrictEqual({ threads: ["Repo Thread"], workspaces: ["dev"] });
    toggleProjectsMenu();
    expect(
      [
        ...document.querySelectorAll(
          "#navigator-flyout-list .workspace-project h3"
        ),
      ].map((heading) => heading.textContent?.trim())
    ).toStrictEqual(["other", "repo"]);
    const project = document.querySelector(
      '#navigator-flyout-list .workspace-project:has(h3[title="/repo"])'
    );
    expect(
      [
        ...(project?.querySelectorAll(
          '[data-selected-workspace="true"] .workspace-open'
        ) ?? []),
      ].map((item) => item.textContent)
    ).toStrictEqual(["devPrimary"]);
    const folded = project?.querySelector("details");
    expect({
      names: [...(folded?.querySelectorAll(".workspace-open .name") ?? [])].map(
        (name) => name.textContent
      ),
      open: folded?.open,
      summary: folded?.querySelector("summary")?.textContent,
    }).toStrictEqual({
      names: ["review", "empty"],
      open: false,
      summary: "2 discovered worktrees",
    });
    const thread = project?.querySelector<HTMLButtonElement>(
      ".thread-row .row-open"
    );
    if (thread?.textContent?.includes("Repo Thread") !== true) {
      throw new Error("Missing Repo Thread");
    }
    act(() => {
      thread.click();
    });
    expect(postMessage).toHaveBeenLastCalledWith({
      id: "repo-thread",
      type: "selectThread",
    });
    await unmount();
  });

  test("shows one alphabetical Workspace list without Project grouping", async () => {
    const unmount = await renderApp();
    act(() => {
      window.dispatchEvent(
        new MessageEvent<HostToWebviewMessage>("message", {
          data: {
            font: "Test Mono",
            projects: projectsFixture({
              projects: [
                {
                  name: "z-project",
                  root: "/z-project",
                  workspaces: [
                    workspaceSummary("Zulu", true),
                    workspaceSummary("Alpha"),
                  ],
                },
                {
                  name: "a-project",
                  root: "/a-project",
                  workspaces: [workspaceSummary("Bravo")],
                },
              ],
              ungrouped: [workspaceSummary("Charlie")],
            }),
            threads: { threads: [] },
            type: "state",
          },
        })
      );
    });
    toggleProjectsMenu();
    expect({
      children: document.querySelector("#navigator-flyout-list")?.children
        .length,
      expandableRows: document.querySelectorAll(".workspace-toggle").length,
      main: document.querySelector("#navigator-list .workspace-open .name")
        ?.textContent,
      rows: [
        ...document.querySelectorAll(
          "#navigator-flyout-list .workspace-open .name"
        ),
      ].map((row) => row.textContent),
    }).toStrictEqual({
      children: 4,
      expandableRows: 0,
      main: "Zulu",
      rows: ["Alpha", "Bravo", "Charlie", "Zulu"],
    });
    await unmount();
  });

  test("does not show other Workspaces or offer their actions in the main list", async () => {
    const unmount = await renderApp();
    act(() => {
      window.dispatchEvent(
        new MessageEvent<HostToWebviewMessage>("message", {
          data: {
            font: "Test Mono",
            projects: projectsFixture({
              projects: [],
              ungrouped: [workspaceSummary("Alpha"), workspaceSummary("Bravo")],
            }),
            threads: { threads: [] },
            type: "state",
          },
        })
      );
    });
    expect(
      document.querySelectorAll("#navigator-list .workspace-node")
    ).toHaveLength(0);
    expect(document.querySelector("#navigator-list .empty")?.textContent).toBe(
      "No current Workspace. Browse Workspaces from the header."
    );
    toggleProjectsMenu();
    const alpha = document.querySelector<HTMLElement>(
      "#navigator-flyout-list .workspace-row"
    );
    if (!alpha) {
      throw new Error("Missing Workspace row");
    }
    const rightClick = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      alpha.dispatchEvent(rightClick);
    });
    expect({
      menus: document.querySelectorAll(
        "#navigator-flyout-list .workspace-node .workspace-menu"
      ).length,
      prevented: rightClick.defaultPrevented,
      triggers: document.querySelectorAll(
        '.workspace-node [aria-label="Workspace actions"]'
      ).length,
    }).toStrictEqual({ menus: 0, prevented: false, triggers: 0 });
    await unmount();
  });

  test("combines Workspace actions and the list under the header", async () => {
    const unmount = await renderApp();
    act(() => {
      window.dispatchEvent(
        new MessageEvent<HostToWebviewMessage>("message", {
          data: {
            font: "Test Mono",
            projects: projectsFixture({
              projects: [],
              ungrouped: [workspaceSummary("Alpha", true)],
            }),
            threads: { threads: [] },
            type: "state",
          },
        })
      );
    });
    const workspaceTrigger = document.querySelector<HTMLButtonElement>(
      '.workspace-row [aria-label="Workspace actions"]'
    );
    if (!workspaceTrigger) {
      throw new Error("Missing Workspace action trigger");
    }
    postMessage.mockClear();
    act(() => {
      workspaceTrigger.click();
    });
    expect(
      [...document.querySelectorAll('[role="menuitem"]')].map((item) =>
        item.textContent?.trim()
      )
    ).toStrictEqual(["Thread History", "Close Workspace"]);
    toggleProjectsMenu();
    expect({
      header: document.querySelector("#workspace-title")?.textContent,
      menu:
        document.querySelector(
          '.projects-menu[aria-label="Workspaces and Threads"]'
        ) !== null,
      menus: document.querySelectorAll(".workspace-menu").length,
    }).toStrictEqual({
      header: "Workspaces",
      menu: true,
      menus: 1,
    });
    toggleProjectsMenu();
    expect(document.querySelector(".projects-menu")).toBeNull();
    const actions = [
      ["Add Workspace…", "addWorkspace"],
      ["Refresh", "refresh"],
    ] as const;
    for (const [label, type] of actions) {
      toggleProjectsMenu();
      const action = [
        ...document.querySelectorAll<HTMLButtonElement>(
          ".projects-menu-actions button"
        ),
      ].find((item) => item.textContent?.trim() === label);
      if (!action) {
        throw new Error(`Missing ${label} action`);
      }
      act(() => {
        action.click();
      });
      expect(document.querySelector(".projects-menu")).toBeNull();
      expect(postMessage).toHaveBeenLastCalledWith({ type });
    }
    toggleProjectsMenu();
    act(() => {
      document.body.click();
    });
    expect(document.querySelector(".projects-menu")).toBeNull();
    await unmount();
  });

  test("browses Workspaces and focuses a selected Workspace or Thread", async () => {
    const unmount = await renderApp();
    act(() => {
      window.dispatchEvent(
        new MessageEvent<HostToWebviewMessage>("message", {
          data: {
            font: "Test Mono",
            projects: projectsFixture({
              projects: [
                {
                  name: "Alpha Project",
                  root: "/alpha",
                  workspaces: [
                    workspaceSummary("alpha", true),
                    workspaceSummary("linked"),
                  ],
                },
                {
                  name: "Beta Project",
                  root: "/beta",
                  workspaces: [workspaceSummary("beta")],
                },
              ],
              ungrouped: [workspaceSummary("loose")],
            }),
            threads: {
              threads: [
                {
                  ...threadSummary("alpha-thread", "Alpha Thread", "/alpha"),
                  indicator: "active" as const,
                },
              ],
            },
            type: "state",
          },
        })
      );
    });
    toggleProjectsMenu();
    expect({
      flyout: [
        ...document.querySelectorAll(
          "#navigator-flyout-list .workspace-open .name"
        ),
      ].map((name) => name.textContent),
      flyoutIndicatorAtEnd: (() => {
        const indicator = document.querySelector(
          "#navigator-flyout-list .thread-row .thread-status"
        );
        return indicator?.parentElement?.lastElementChild === indicator;
      })(),
      main: [
        ...document.querySelectorAll("#navigator-list .workspace-open .name"),
      ].map((name) => name.textContent),
      menu: document
        .querySelector(".projects-menu")
        ?.getAttribute("aria-label"),
      menuSections: [
        ...(document.querySelector(".projects-menu")?.children ?? []),
      ].map((child) => child.className || child.tagName),
      newThreadButtons: document.querySelectorAll(
        '#navigator-flyout-list [aria-label="New Thread"]'
      ).length,
      remoteMenus: document.querySelectorAll(
        '#navigator-flyout-list .workspace-node:not(.current) [aria-label="Workspace actions"]'
      ).length,
      sameListControl:
        document.querySelector("#navigator-list")?.className ===
        document.querySelector("#navigator-flyout-list")?.className,
      statusIcons: document.querySelectorAll(
        "#navigator-flyout-list .thread-row .thread-status"
      ).length,
      threadRows: [
        ...document.querySelectorAll(
          "#navigator-flyout-list .thread-row .name"
        ),
      ].map((name) => name.textContent),
      toggles: document.querySelectorAll(
        "#navigator-flyout-list .workspace-toggle"
      ).length,
    }).toStrictEqual({
      flyout: ["alpha", "beta", "linked", "loose"],
      flyoutIndicatorAtEnd: true,
      main: ["alpha"],
      menu: "Workspaces and Threads",
      menuSections: ["projects-menu-actions", "HR", "content workspace-list"],
      newThreadButtons: 0,
      remoteMenus: 0,
      sameListControl: true,
      statusIcons: 1,
      threadRows: ["Alpha Thread"],
      toggles: 0,
    });
    postMessage.mockClear();
    const thread = document.querySelector<HTMLButtonElement>(
      '#navigator-flyout-list .thread-row .row-open[title="Open Thread"]'
    );
    if (!thread) {
      throw new Error("Missing Project Thread item");
    }
    act(() => {
      thread.click();
    });
    expect(postMessage).toHaveBeenLastCalledWith({
      id: "alpha-thread",
      type: "selectThread",
    });
    toggleProjectsMenu();
    const workspace = document.querySelector<HTMLButtonElement>(
      '#navigator-flyout-list .workspace-node:not(.current) .workspace-open[aria-label="Open beta in Mischief"]'
    );
    if (!workspace) {
      throw new Error("Missing Workspace item");
    }
    act(() => {
      workspace.click();
    });
    expect(postMessage).toHaveBeenLastCalledWith({
      path: "/beta",
      type: "focusWorkspace",
    });
    toggleProjectsMenu();
    const actions = document.querySelector<HTMLButtonElement>(
      '#navigator-flyout-list .workspace-node.current [aria-label="Workspace actions"]'
    );
    if (!actions) {
      throw new Error("Missing Workspace actions in the flyout");
    }
    act(() => {
      actions.click();
    });
    const menu = document.querySelector<HTMLElement>(
      '.projects-menu .workspace-menu[aria-label="Workspace actions"]'
    );
    if (!menu) {
      throw new Error("Missing Workspace actions menu");
    }
    act(() => {
      menu.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "ArrowDown" })
      );
    });
    expect(document.activeElement?.textContent).toContain("Add Workspace");
    await unmount();
  });

  test("opens the combined menu at the header click and dismisses it", async () => {
    const unmount = await renderApp();
    const trigger = document.querySelector<HTMLButtonElement>(
      "#workspace-header-trigger"
    );
    if (!trigger) {
      throw new Error("Missing Workspace header trigger");
    }
    expect(document.querySelectorAll("#workspace-header button")).toHaveLength(
      1
    );
    act(() => {
      trigger.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          clientX: 120,
          clientY: 20,
          detail: 1,
        })
      );
    });
    const menu = document.querySelector<HTMLElement>(".projects-menu");
    expect({
      expanded: trigger.getAttribute("aria-expanded"),
      left: menu?.style.left,
      top: menu?.style.top,
    }).toStrictEqual({ expanded: "true", left: "120px", top: "20px" });
    act(() => {
      trigger.click();
    });
    expect(document.querySelector(".projects-menu")).toBeNull();
    const dots = document.querySelector<SVGSVGElement>(
      "#workspace-header-trigger .workspace-header-more"
    );
    if (!dots) {
      throw new Error("Missing Workspace header dots");
    }
    act(() => {
      dots.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          clientX: 180,
          clientY: 20,
          detail: 1,
        })
      );
    });
    expect({
      focused:
        document.activeElement === document.querySelector(".projects-menu"),
      left: document.querySelector<HTMLElement>(".projects-menu")?.style.left,
    }).toStrictEqual({ focused: true, left: "180px" });
    act(() => {
      document.body.click();
    });
    expect(document.querySelector(".projects-menu")).toBeNull();
    await unmount();
  });

  test("shows the current Workspace's Thread attention in the header", async () => {
    const unmount = await renderApp();
    const sendState = (
      needsAttention: boolean,
      indicator: "completed" | "waiting" = "completed"
    ): void => {
      act(() => {
        window.dispatchEvent(
          new MessageEvent<HostToWebviewMessage>("message", {
            data: {
              font: "Test Mono",
              projects: projectsFixture({ projects: [], ungrouped: [] }),
              threads: {
                threads: [
                  threadSummary("idle", "Idle", "/current"),
                  {
                    ...threadSummary(
                      "attention",
                      "Needs attention",
                      "/current"
                    ),
                    indicator,
                    needsAttention,
                  },
                ],
              },
              type: "state",
            },
          })
        );
      });
    };

    sendState(true);
    const indicator = document.querySelector<HTMLElement>(
      ".workspace-attention-indicator"
    );
    expect({
      beforeDots: indicator?.nextElementSibling?.classList.contains(
        "workspace-header-more"
      ),
      label: indicator?.getAttribute("aria-label"),
    }).toStrictEqual({
      beforeDots: true,
      label: "Threads need attention",
    });

    sendState(true, "waiting");
    const pendingQuestion = document.querySelector<HTMLElement>(
      ".workspace-attention-indicator"
    );
    expect({
      icon: Boolean(pendingQuestion?.querySelector(".thread-status-question")),
      label: pendingQuestion?.getAttribute("aria-label"),
      waiting: pendingQuestion?.classList.contains("waiting"),
    }).toStrictEqual({
      icon: true,
      label: "A Thread is waiting for your response",
      waiting: true,
    });

    sendState(false);
    expect(document.querySelector(".workspace-attention-indicator")).toBeNull();
    await unmount();
  });

  test("opens Workspace actions without preselecting a menu item", async () => {
    const unmount = await renderApp();
    toggleProjectsMenu();
    const menu = document.querySelector<HTMLElement>(".projects-menu");
    if (!menu) {
      throw new Error("Missing Workspace menu");
    }
    expect(document.activeElement).toBe(menu);
    act(() => {
      menu.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "ArrowDown" })
      );
    });
    expect(document.activeElement?.textContent).toContain("Add Workspace");
    act(() => {
      menu.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "ArrowUp" })
      );
    });
    expect(document.activeElement?.textContent).toContain("Refresh");
    await unmount();
  });

  test("shows current Workspace Threads without decorations on Workspace rows", async () => {
    const unmount = await renderApp();
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            font: "Test Mono",
            projects: projectsFixture({
              projects: [
                {
                  name: "project",
                  root: "/project",
                  workspaces: [
                    {
                      ahead: 1,
                      behind: 3,
                      branch: "feature/ui",
                      changes: 2,
                      color: "#0e1c14",
                      current: true,
                      linked: true,
                      name: "current",
                      path: "/current",
                    },
                    {
                      ahead: 0,
                      behind: 0,
                      branch: "main",
                      changes: 0,
                      current: false,
                      linked: true,
                      name: "remote",
                      path: "/remote",
                    },
                  ],
                },
              ],
              ungrouped: [],
            }),
            threads: {
              selected: {
                commands: [],
                configOptions: [],
                drafts: [],
                id: "current-thread",
                items: [],
                name: "Current",
                status: "idle",
                steering: [],
                streaming: false,
              },
              threads: [
                {
                  id: "current-thread",
                  indicator: "waiting",
                  name: "Current",
                  needsAttention: true,
                  updatedAt: "2026-01-02T00:00:00Z",
                  workspace: "/current",
                },
                {
                  id: "error-thread",
                  indicator: "error",
                  name: "Error",
                  needsAttention: true,
                  updatedAt: "2026-01-01T00:00:00Z",
                  workspace: "/current",
                },
                {
                  id: "remote-thread",
                  indicator: "completed",
                  name: "Remote",
                  needsAttention: true,
                  updatedAt: "2026-01-03T00:00:00Z",
                  workspace: "/remote",
                },
              ],
              workspace: "/current",
            },
            type: "state",
          } satisfies HostToWebviewMessage,
        })
      );
    });

    expect(
      [...document.querySelectorAll(".workspace-node")].map((node) => ({
        branch: node.querySelector(".workspace-branch")?.textContent,
        current: node.classList.contains("current"),
        decorations: node.querySelectorAll(
          ".workspace-color, .workspace-statuses, .workspace-thread-count"
        ).length,
        expandable: Boolean(node.querySelector(".workspace-toggle")),
        expanded: node
          .querySelector(".workspace-toggle")
          ?.getAttribute("aria-expanded"),
        selected: node
          .querySelector(".workspace-row")
          ?.classList.contains("selected"),
        threads: [...node.querySelectorAll(".thread-row")].map((thread) => ({
          activity: thread.querySelector(".thread-activity")?.textContent,
          closeButtonAtEnd:
            thread.lastElementChild?.getAttribute("aria-label") ===
            "Close Thread",
          indicatorBeforeTitle:
            thread.firstElementChild?.classList.contains("thread-status") ??
            false,
          name: thread.querySelector(".name")?.textContent,
          questionIcon:
            thread.querySelector(".thread-status-question") !== null,
          selected: thread.classList.contains("selected"),
          status: thread
            .querySelector(".thread-status")
            ?.getAttribute("aria-label"),
        })),
      }))
    ).toStrictEqual([
      {
        branch: "feature/ui",
        current: true,
        decorations: 0,
        expandable: true,
        expanded: "true",
        selected: false,
        threads: [
          {
            activity: testValue<unknown>(
              expect.stringMatching(/^(?:now|\d+(?:min|h|d))$/u)
            ),
            closeButtonAtEnd: true,
            indicatorBeforeTitle: true,
            name: "Current",
            questionIcon: true,
            selected: true,
            status: "Waiting for user input",
          },
          {
            activity: testValue<unknown>(
              expect.stringMatching(/^(?:now|\d+(?:min|h|d))$/u)
            ),
            closeButtonAtEnd: true,
            indicatorBeforeTitle: true,
            name: "Error",
            questionIcon: false,
            selected: false,
            status: "Agent error — needs attention",
          },
        ],
      },
    ]);
    expect({
      expandableRows: document.querySelectorAll(".workspace-toggle").length,
      menuTriggers: document.querySelectorAll(
        '.workspace-node.current [aria-label="Workspace actions"]'
      ).length,
      newThread: document.querySelectorAll(
        '.workspace-node.current [aria-label="New Thread"]'
      ).length,
      openWorkspaceRow: document.querySelectorAll(
        '.workspace-node:not(.current) .workspace-open[aria-label="Open remote Window"]'
      ).length,
      projectRows: document.querySelectorAll(".group-row").length,
      remoteMenuTriggers: document.querySelectorAll(
        '.workspace-node:not(.current) [aria-label="Workspace actions"]'
      ).length,
      remoteThreads: document.querySelectorAll(
        ".workspace-node:not(.current) .thread-row"
      ).length,
      threadCloseButtons: document.querySelectorAll(
        '.workspace-node.current .thread-row [aria-label="Close Thread"]'
      ).length,
      untitledButtons: document.querySelectorAll("main button:not([title])")
        .length,
    }).toStrictEqual({
      expandableRows: 1,
      menuTriggers: 1,
      newThread: 1,
      openWorkspaceRow: 0,
      projectRows: 0,
      remoteMenuTriggers: 0,
      remoteThreads: 0,
      threadCloseButtons: 2,
      untitledButtons: 0,
    });

    const trigger = document.querySelector<HTMLButtonElement>(
      '.workspace-node.current [aria-label="Workspace actions"]'
    );
    const [firstThread, errorThread] = document.querySelectorAll<HTMLElement>(
      ".workspace-node.current .thread-row"
    );
    const currentToggle = document.querySelector<HTMLButtonElement>(
      ".workspace-node.current .workspace-toggle"
    );
    const currentWorkspaceRow = document.querySelector<HTMLButtonElement>(
      ".workspace-node.current .workspace-open"
    );
    if (
      !trigger ||
      !isDefined(firstThread) ||
      !isDefined(errorThread) ||
      !currentToggle ||
      !currentWorkspaceRow
    ) {
      throw new Error("Missing Workspace controls");
    }
    postMessage.mockClear();
    act(() => {
      trigger.click();
    });
    const history = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ].find((button) => button.textContent?.includes("Thread History"));
    if (!history) {
      throw new Error("Missing Thread History menu item");
    }
    act(() => {
      history.click();
    });
    const historyMessages = postMessage.mock.calls;

    const contextMenu = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: 80,
      clientY: 100,
    });
    act(() => {
      errorThread.dispatchEvent(contextMenu);
    });
    const threadActionMenu = document.querySelector(
      '.workspace-menu[aria-label="Thread actions"]'
    );
    expect(
      firstThread.querySelector<HTMLButtonElement>(
        '[aria-label="Close Thread"]'
      )?.disabled
    ).toBeTruthy();
    const closeThread = errorThread.querySelector<HTMLButtonElement>(
      '[aria-label="Close Thread"]'
    );
    if (!closeThread) {
      throw new Error("Missing Close Thread button");
    }
    postMessage.mockClear();
    act(() => {
      closeThread.click();
    });
    const closeMessages = [...postMessage.mock.calls];
    expect({
      closeButtons: document.querySelectorAll(
        '.workspace-node.current .thread-row [aria-label="Close Thread"]'
      ).length,
      closeMessages,
      contextPrevented: contextMenu.defaultPrevented,
      historyMessages,
      threadActionMenu,
    }).toStrictEqual({
      closeButtons: 2,
      closeMessages: [[{ id: "error-thread", type: "removeThread" }]],
      contextPrevented: false,
      historyMessages: [[{ type: "threadHistory" }]],
      threadActionMenu: null,
    });

    postMessage.mockClear();
    act(() => {
      currentWorkspaceRow.click();
    });
    const collapsed = {
      expanded: currentToggle.getAttribute("aria-expanded"),
      messages: postMessage.mock.calls,
      selected: document
        .querySelector(".workspace-node.current .workspace-row")
        ?.classList.contains("selected"),
      selectedThread: document.querySelector(
        ".workspace-node.current .thread-row.selected"
      ),
    };
    postMessage.mockClear();
    act(() => {
      currentToggle.click();
    });
    const reexpanded = {
      expanded: currentToggle.getAttribute("aria-expanded"),
      messages: postMessage.mock.calls,
      selectedThread: document.querySelector(
        ".workspace-node.current .thread-row.selected .name"
      )?.textContent,
    };
    expect({ collapsed, reexpanded }).toStrictEqual({
      collapsed: {
        expanded: "false",
        messages: [],
        selected: true,
        selectedThread: null,
      },
      reexpanded: {
        expanded: "true",
        messages: [],
        selectedThread: "Current",
      },
    });

    await unmount();
  });

  test("renders an answered ask_user as a question and user reply", async () => {
    const unmount = await renderApp();
    const state = threadState("selected", []);
    if (state.type !== "state" || !state.threads.selected) {
      throw new Error("Missing selected Thread");
    }
    const question = "Which transcript style should we use?";
    const answer = "Plain conversation text";
    state.threads.selected.items = [
      {
        id: "ask-user",
        input: JSON.stringify({ question }),
        kind: "tool",
        output: `User answered: ${answer}`,
        status: "completed",
        title: "ask_user",
        toolKind: "other",
      },
    ];

    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: state }));
    });

    const result = document.querySelector(".ask-user-result");
    expect({
      answer: result?.querySelector(".ask-user-answer")?.textContent,
      content: result?.querySelector(".ask-user-content")?.textContent,
      entries: [...document.querySelectorAll("#transcript > .entry")].map(
        ({ className }) => className
      ),
      icon: result?.querySelector(".entry-icon")?.getAttribute("aria-label"),
      question: result?.querySelector(".ask-user-question")?.textContent,
      title: result?.querySelector(".ask-user-title")?.textContent,
      toolBody: result?.querySelector(".tool-body"),
    }).toStrictEqual({
      answer,
      content: `${question}${answer}`,
      entries: ["entry ask-user-result"],
      icon: "Question",
      question,
      title: "Question",
      toolBody: null,
    });

    state.threads.selected.items = [
      {
        ...state.threads.selected.items[0],
        output: "User cancelled the question",
      },
    ];
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: state }));
    });
    expect(document.querySelector(".ask-user-result")?.textContent).toBe(
      `Question cancelled${question}Cancelled`
    );

    state.threads.selected.items = [
      {
        cancelled: true,
        id: "ask-user",
        kind: "tool",
        status: "completed",
        title: "ask_user",
      },
    ];
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: state }));
    });
    expect(document.querySelector(".entry.tool summary")?.textContent).toBe(
      "ask_user · cancelled"
    );
    await unmount();
  });

  test("renders compact command results as summary blocks", async () => {
    const unmount = await renderApp();
    const state = threadState("selected", []);
    if (state.type !== "state" || !state.threads.selected) {
      throw new Error("Missing selected Thread");
    }
    state.threads.selected.items = [
      { id: "compact", kind: "user", text: "/compact" },
    ];

    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: state }));
    });
    expect(document.querySelector("details.compaction")?.textContent).toBe(
      "Compaction"
    );

    state.threads.selected.items.push({
      id: "summary",
      kind: "assistant",
      text: "Compaction completed.\nTokens before: 123\n\nKeep this context.",
    });
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: state }));
    });

    const block = document.querySelector("details.compaction");
    expect({
      body: block?.querySelector(".tool-body pre")?.textContent,
      heading: block?.querySelector("summary")?.textContent,
      icon: block?.querySelector(".entry-icon")?.getAttribute("aria-label"),
      open: block?.hasAttribute("open"),
      paths: Array.from(block?.querySelectorAll("svg path") ?? [], (path) =>
        path.getAttribute("d")
      ),
      regularAssistant: document.querySelector(".entry.assistant"),
      regularUser: document.querySelector(".entry.user"),
      visibleCommand: document.body.textContent?.includes("/compact"),
    }).toStrictEqual({
      body: "Compaction completed.\nTokens before: 123\n\nKeep this context.",
      heading: "Compaction",
      icon: "Compaction",
      open: false,
      paths: [
        "m15 15 6 6m-6-6v4.8m0-4.8h4.8",
        "M9 19.8V15m0 0H4.2M9 15l-6 6",
        "M15 4.2V9m0 0h4.8M15 9l6-6",
        "M9 4.2V9m0 0H4.2M9 9 3 3",
      ],
      regularAssistant: null,
      regularUser: null,
      visibleCommand: false,
    });
    await unmount();
  });

  test("collapses long user messages to a preview without losing the full message", async () => {
    const unmount = await renderApp();
    const state = threadState("selected", []);
    if (state.type !== "state" || !state.threads.selected) {
      throw new Error("Missing selected Thread");
    }
    const longText = `First line\n${"x".repeat(500)}`;
    state.threads.selected.items = [
      { id: "short", kind: "user", text: "Short prompt" },
      { id: "long", kind: "user", text: longText },
    ];
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: state }));
    });
    expect(
      document.querySelector(
        '.entry.user[data-message-id="short"] .long-user-message'
      )
    ).toBeNull();
    const details = document.querySelector<HTMLDetailsElement>(
      '.entry.user[data-message-id="long"] .long-user-message'
    );
    expect(details?.open).toBeFalsy();
    expect(details?.querySelector("summary")?.textContent).toContain(
      longText.slice(0, 240)
    );
    expect(details?.querySelector(".body")?.textContent).toBe(longText);
    act(() => {
      details?.querySelector("summary")?.click();
    });
    expect(details?.open).toBeTruthy();
    await unmount();
  });

  test("collapses completed turn activity after the next user message", async () => {
    const unmount = await renderApp();
    const state = threadState("selected", []);
    if (state.type !== "state" || !state.threads.selected) {
      throw new Error("Missing selected Thread");
    }
    state.threads.selected.items = [
      { id: "user-1", kind: "user", text: "Make the change" },
      { id: "thought-1", kind: "thought", text: "Inspecting" },
      {
        id: "read",
        kind: "tool",
        locations: [{ path: "src/a.ts" }],
        title: "read",
        toolKind: "read",
      },
      {
        diffs: [{ newText: "new", oldText: "old", path: "src/b.ts" }],
        id: "edit",
        kind: "tool",
        locations: [{ path: "src/e.ts" }],
        title: "edit",
        toolKind: "edit",
      },
      {
        diffs: [{ newText: "created", path: "src/c.ts" }],
        id: "create",
        kind: "tool",
        title: "write",
        toolKind: "edit",
      },
      {
        diffs: [{ newText: "", oldText: "deleted", path: "src/d.ts" }],
        id: "delete",
        kind: "tool",
        title: "edit",
        toolKind: "edit",
      },
      { id: "progress", kind: "assistant", text: "Still working" },
      {
        id: "check",
        kind: "tool",
        title: "pnpm check",
        toolKind: "execute",
      },
      { id: "response", kind: "assistant", text: "Finished" },
      { id: "user-2", kind: "user", text: "One more thing" },
      { id: "thought-2", kind: "thought", text: "Current thinking" },
    ];

    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: state }));
    });

    const summary = document.querySelector<HTMLButtonElement>(".turn-summary");
    if (!summary) {
      throw new Error("Missing collapsed turn summary");
    }
    expect({
      expanded: summary.getAttribute("aria-expanded"),
      summary: Array.from(
        summary.querySelectorAll(".turn-summary-item"),
        (item) => ({
          icon: item.querySelector("[role=img]")?.getAttribute("title"),
          label: item.textContent,
        })
      ),
      summaryAtTop: summary.parentElement?.classList.contains("assistant-card"),
      summaryIcon: summary.querySelector(".entry-icon")?.getAttribute("title"),
      summaryIconPaths: Array.from(
        summary.querySelectorAll(".entry-icon svg path"),
        (path) => path.getAttribute("d")
      ),
      text: document.querySelector("#transcript")?.textContent,
      turnRail: document
        .querySelector("#transcript .user")
        ?.parentElement?.classList.contains("conversation-turn"),
      userIcon: document
        .querySelector("#transcript .user .user-turn-icon")
        ?.getAttribute("aria-label"),
    }).toStrictEqual({
      expanded: "false",
      summary: [
        { icon: "5 tool calls", label: "5 tool calls" },
        { icon: "1 file read", label: "1 file read" },
        { icon: "1 file created", label: "1 file created" },
        { icon: "1 file deleted", label: "1 file deleted" },
        { icon: "2 files edited", label: "2 files edited" },
      ],
      summaryAtTop: true,
      summaryIcon: "Turn summary",
      summaryIconPaths: [
        "M15 4H7",
        "m18 16 3 3-3 3",
        "M3 4v13a2 2 0 0 0 2 2h16",
        "M7 14h7",
        "M7 9h12",
      ],
      text: "Make the change5 tool calls1 file read1 file created1 file deleted2 files editedFinishedOne more thingThinkingCurrent thinking",
      turnRail: true,
      userIcon: "You",
    });

    act(() => {
      summary.click();
    });
    expect({
      expanded: summary.getAttribute("aria-expanded"),
      finished: [...document.querySelectorAll("#transcript .assistant")].filter(
        (entry) => entry.textContent === "Finished"
      ).length,
      groups: [...document.querySelectorAll(".collapsed-turn .tool-group")].map(
        (group) => group.querySelector(".tool-group-heading")?.textContent
      ),
      text: document.querySelector("#transcript")?.textContent,
    }).toStrictEqual({
      expanded: "true",
      finished: 1,
      groups: ["File operations", "Terminal"],
      text: "Make the change5 tool calls1 file read1 file created1 file deleted2 files editedThinkingInspectingFile operationsRead · a.tssrc/a.tsEdit · e.tssrc/e.tsOpen diff · src/b.tsWrite · c.tsOpen diff · src/c.tsEdit · d.tsOpen diff · src/d.tsStill workingTerminalpnpm checkFinishedOne more thingThinkingCurrent thinking",
    });

    act(() => {
      summary.click();
    });
    expect({
      expanded: summary.getAttribute("aria-expanded"),
      groups: document.querySelectorAll(".collapsed-turn .tool-group").length,
    }).toStrictEqual({ expanded: "false", groups: 0 });
    await unmount();
  });

  test("collapses completed tool-only turns after the next user message", async () => {
    const unmount = await renderApp();
    const state = threadState("selected", []);
    if (state.type !== "state" || !state.threads.selected) {
      throw new Error("Missing selected Thread");
    }
    state.threads.selected.items = [
      { id: "user-1", kind: "user", text: "Inspect this" },
      {
        id: "read",
        kind: "tool",
        locations: [{ path: "src/a.ts" }],
        title: "read",
        toolKind: "read",
      },
      { id: "user-2", kind: "user", text: "Continue" },
    ];

    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: state }));
    });

    const summary = document.querySelector<HTMLButtonElement>(".turn-summary");
    expect({
      expanded: summary?.getAttribute("aria-expanded"),
      text: document.querySelector("#transcript")?.textContent,
      tools: document.querySelectorAll(".collapsed-turn .tool-group").length,
    }).toStrictEqual({
      expanded: "false",
      text: "Inspect this1 tool call1 file readContinue",
      tools: 0,
    });
    await unmount();
  });

  test("groups terminal and file operations into compact expandable rows", async () => {
    const unmount = await renderApp();
    const state = threadState("selected", []);
    if (state.type !== "state" || !state.threads.selected) {
      throw new Error("Missing selected Thread");
    }
    state.threads.selected.items = [
      {
        id: "command-1",
        kind: "tool",
        output: "Checks passed",
        status: "completed",
        title: "pnpm check --filter package-with-an-excessively-long-name",
        toolKind: "execute",
      },
      {
        id: "command-2",
        kind: "tool",
        status: "in_progress",
        title: "git status --short",
        toolKind: "execute",
      },
      { id: "assistant", kind: "assistant", text: "Next" },
      {
        id: "command-3",
        kind: "tool",
        output: "One test failed",
        status: "failed",
        title: "gh pr checks",
        toolKind: "execute",
      },
      {
        id: "command-4",
        kind: "tool",
        status: "completed",
        title: "rg -n TODO src",
        toolKind: "execute",
      },
      {
        id: "read",
        kind: "tool",
        locations: [
          {
            line: 12,
            path: "src/components/a-file-with-an-excessively-long-name.ts",
          },
        ],
        status: "pending",
        title: "read",
        toolKind: "read",
      },
      {
        diffs: [{ newText: "new", oldText: "old", path: "src/b.ts" }],
        id: "edit",
        kind: "tool",
        locations: [{ line: 20, path: "src/b.ts" }],
        status: "completed",
        title: "edit",
        toolKind: "edit",
      },
      {
        diffs: [{ newText: "created", path: "src/c.ts" }],
        id: "write",
        kind: "tool",
        locations: [{ path: "src/c.ts" }],
        status: "completed",
        title: "write",
        toolKind: "edit",
      },
      {
        id: "search-1",
        input:
          '{"query":"current VS Code extension APIs for grouping transcript tool calls"}',
        kind: "tool",
        status: "in_progress",
        title: "web_search",
        toolKind: "other",
      },
      {
        id: "fetch",
        input:
          '{"urls":"https://example.com/documentation/a-page-with-a-very-long-name"}',
        kind: "tool",
        status: "completed",
        title: "web_fetch",
        toolKind: "other",
      },
      {
        id: "search-2",
        input: '{"query":"previous tool grouping decisions"}',
        kind: "tool",
        status: "in_progress",
        title: "session_search",
        toolKind: "other",
      },
      {
        id: "other",
        kind: "tool",
        status: "completed",
        title: "todo",
        toolKind: "other",
      },
    ];

    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: state }));
    });

    const terminalGroups = [
      ...document.querySelectorAll<HTMLElement>(".terminal-group"),
    ];
    const fileGroup = document.querySelector<HTMLElement>(
      ".file-operations-group"
    );
    if (
      !isDefined(terminalGroups[0]) ||
      !isDefined(terminalGroups[1]) ||
      !fileGroup
    ) {
      throw new Error("Missing operation groups");
    }
    expect({
      fileIcons: [
        ...fileGroup.querySelectorAll<HTMLElement>(
          ".tool-operation > summary > .entry-icon"
        ),
      ].map((icon) => icon.getAttribute("aria-label")),
      fileRows: [...fileGroup.querySelectorAll(".tool-operation summary")].map(
        (summary) => summary.textContent
      ),
      fileTargets: [
        ...fileGroup.querySelectorAll<HTMLElement>(".tool-operation-target"),
      ].map((target) => ({ text: target.textContent, title: target.title })),
      groupHeadings: [...document.querySelectorAll(".tool-group-heading")].map(
        (heading) => heading.textContent
      ),
      groupIcons: [
        ...document.querySelectorAll<HTMLElement>(
          ".tool-group-heading [role='img']"
        ),
      ].map((icon) => icon.getAttribute("aria-label")),
      operationStatuses: [
        ...document.querySelectorAll<HTMLElement>(".tool-operation-status"),
      ].map((status) => ({
        className: status.className,
        label: status.getAttribute("aria-label"),
      })),
      terminalIcons: terminalGroups.flatMap((group) =>
        [
          ...group.querySelectorAll<HTMLElement>(
            ".tool-operation > summary > .entry-icon"
          ),
        ].map((icon) => ({
          className: icon.className,
          label: icon.getAttribute("aria-label"),
        }))
      ),
      terminalRows: terminalGroups.map((group) =>
        [...group.querySelectorAll(".tool-operation summary")].map(
          (summary) => summary.textContent
        )
      ),
      terminalTargets: [
        ...document.querySelectorAll<HTMLElement>(
          ".terminal-group .tool-operation-target"
        ),
      ].map((target) => ({
        className: target.className,
        text: target.textContent,
        title: target.title,
      })),
      toolsIcons: [
        ...document.querySelectorAll<HTMLElement>(
          ".tools-group .tool-operation > summary > .entry-icon"
        ),
      ].map((icon) => icon.getAttribute("aria-label")),
      toolsRows: [
        ...document.querySelectorAll(".tools-group .tool-operation summary"),
      ].map((summary) => summary.textContent),
      ungroupedTools: document.querySelectorAll(".entry.tool:not(.tool-group)")
        .length,
      webIcons: [
        ...document.querySelectorAll<HTMLElement>(
          ".web-group .tool-operation > summary > .entry-icon"
        ),
      ].map((icon) => icon.getAttribute("aria-label")),
      webRows: [
        ...document.querySelectorAll(".web-group .tool-operation summary"),
      ].map((summary) => summary.textContent),
    }).toStrictEqual({
      fileIcons: ["Read", "Edit", "Write"],
      fileRows: [
        "Read · a-file-with-an-excessively-long-name.ts:12",
        "Edit · b.ts:20",
        "Write · c.ts",
      ],
      fileTargets: [
        {
          text: "a-file-with-an-excessively-long-name.ts:12",
          title: "src/components/a-file-with-an-excessively-long-name.ts:12",
        },
        { text: "b.ts:20", title: "src/b.ts:20" },
        { text: "c.ts", title: "src/c.ts" },
      ],
      groupHeadings: [
        "Terminal",
        "Terminal",
        "File operations",
        "Web",
        "Tools",
      ],
      groupIcons: ["Terminal", "Terminal", "File operations", "Web", "Tools"],
      operationStatuses: [
        {
          className: "tool-operation-status completed",
          label: "Completed",
        },
        {
          className: "tool-operation-status in_progress",
          label: "In progress",
        },
        { className: "tool-operation-status failed", label: "Failed" },
        {
          className: "tool-operation-status completed",
          label: "Completed",
        },
        { className: "tool-operation-status pending", label: "Pending" },
        {
          className: "tool-operation-status completed",
          label: "Completed",
        },
        {
          className: "tool-operation-status completed",
          label: "Completed",
        },
        {
          className: "tool-operation-status in_progress",
          label: "In progress",
        },
        {
          className: "tool-operation-status completed",
          label: "Completed",
        },
        {
          className: "tool-operation-status in_progress",
          label: "In progress",
        },
        {
          className: "tool-operation-status completed",
          label: "Completed",
        },
      ],
      terminalIcons: [
        {
          className: "entry-icon",
          label: "Package manager",
        },
        {
          className: "entry-icon",
          label: "Git command",
        },
        {
          className: "entry-icon",
          label: "GitHub CLI",
        },
        {
          className: "entry-icon",
          label: "Command",
        },
      ],
      terminalRows: [
        [
          "pnpm check --filter package-with-an-excessively-long-name",
          "git status --short",
        ],
        ["gh pr checks", "rg -n TODO src"],
      ],
      terminalTargets: [
        {
          className: "tool-operation-target terminal-command",
          text: "pnpm check --filter package-with-an-excessively-long-name",
          title: "pnpm check --filter package-with-an-excessively-long-name",
        },
        {
          className: "tool-operation-target terminal-command",
          text: "git status --short",
          title: "git status --short",
        },
        {
          className: "tool-operation-target terminal-command",
          text: "gh pr checks",
          title: "gh pr checks",
        },
        {
          className: "tool-operation-target terminal-command",
          text: "rg -n TODO src",
          title: "rg -n TODO src",
        },
      ],
      toolsIcons: ["Search", "Tool"],
      toolsRows: ["previous tool grouping decisions", "todo"],
      ungroupedTools: 0,
      webIcons: ["Search", "Fetch"],
      webRows: [
        "current VS Code extension APIs for grouping transcript tool calls",
        "https://example.com/documentation/a-page-with-a-very-long-name",
      ],
    });

    const [firstCommand, secondCommand] =
      terminalGroups[0].querySelectorAll<HTMLDetailsElement>(".tool-operation");
    if (!(isDefined(firstCommand) && isDefined(secondCommand))) {
      throw new Error("Missing Terminal operations");
    }
    act(() => firstCommand.querySelector("summary")?.click());
    expect({
      firstOpen: firstCommand.open,
      output: firstCommand.querySelector(".tool-body")?.textContent,
      secondOpen: secondCommand.open,
    }).toStrictEqual({
      firstOpen: true,
      output: "OutputChecks passed",
      secondOpen: false,
    });

    const openLocation = fileGroup.querySelector<HTMLButtonElement>(
      '[title="Open file"]'
    );
    const openDiff = fileGroup.querySelector<HTMLButtonElement>(
      '[title="Open diff"]'
    );
    if (!(openLocation && openDiff)) {
      throw new Error("Missing file actions");
    }
    postMessage.mockClear();
    act(() => {
      openLocation.click();
    });
    act(() => {
      openDiff.click();
    });
    expect(postMessage.mock.calls).toStrictEqual([
      [
        {
          line: 12,
          path: "src/components/a-file-with-an-excessively-long-name.ts",
          type: "openLocation",
        },
      ],
      [{ path: "src/b.ts", type: "openDiff" }],
    ]);
    await unmount();
  });

  test("shows an expanded running command before it emits output", async () => {
    const unmount = await renderApp();
    const state = threadState("selected", []);
    if (state.type !== "state" || !state.threads.selected) {
      throw new Error("Missing selected Thread");
    }
    const tool = {
      id: "command-waiting",
      kind: "tool" as const,
      status: "in_progress",
      title: "xcodebuild",
      toolKind: "execute" as const,
    };
    state.threads.selected.items = [tool];
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: state }));
    });
    const details =
      document.querySelector<HTMLDetailsElement>(".tool-operation");
    if (!details) {
      throw new Error("Missing running command");
    }
    act(() => {
      details.open = true;
      details.dispatchEvent(new Event("toggle"));
    });
    expect(details.open).toBeTruthy();
    expect(details.querySelector(".tool-body")?.textContent).toContain(
      "Waiting for output"
    );
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            item: { ...tool, output: "Build started" },
            streaming: true,
            threadId: "selected",
            type: "transcript",
          } satisfies HostToWebviewMessage,
        })
      );
    });
    expect(details.querySelector(".tool-body")?.textContent).toContain(
      "Build started"
    );
    expect(details.querySelector(".tool-body")?.textContent).not.toContain(
      "Waiting for output"
    );
    await unmount();
  });

  test("keeps expanded running tool output scrolled to its tail", async () => {
    const unmount = await renderApp();
    const state = threadState("selected", []);
    if (state.type !== "state" || !state.threads.selected) {
      throw new Error("Missing selected Thread");
    }
    const tool = {
      id: "command-live",
      kind: "tool" as const,
      output: "line 1",
      status: "in_progress",
      title: "pnpm test",
      toolKind: "execute" as const,
    };
    state.threads.selected.items = [tool];
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: state }));
    });
    const details =
      document.querySelector<HTMLDetailsElement>(".tool-operation");
    const output = details?.querySelector<HTMLPreElement>(".live-tool-output");
    if (!details || !output) {
      throw new Error("Missing live tool output");
    }
    Object.defineProperty(output, "scrollHeight", {
      configurable: true,
      value: 480,
    });
    act(() => {
      details.open = true;
      details.dispatchEvent(new Event("toggle"));
    });
    expect(output.scrollTop).toBe(480);
    Object.defineProperties(output, {
      clientHeight: { configurable: true, value: 180 },
      scrollHeight: { configurable: true, value: 600, writable: true },
    });
    act(() => {
      output.scrollTop = 100;
      output.dispatchEvent(new Event("scroll", { bubbles: true }));
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            item: { ...tool, output: "line 1\nline 2" },
            streaming: true,
            threadId: "selected",
            type: "transcript",
          } satisfies HostToWebviewMessage,
        })
      );
    });
    expect(output.scrollTop).toBe(100);
    act(() => {
      output.scrollTop = 420;
      output.dispatchEvent(new Event("scroll", { bubbles: true }));
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            item: { ...tool, output: "line 1\nline 2\nline 3" },
            streaming: true,
            threadId: "selected",
            type: "transcript",
          } satisfies HostToWebviewMessage,
        })
      );
    });
    expect(output.scrollTop).toBe(600);
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            item: {
              ...tool,
              output: "line 1\nline 2\nline 3",
              status: "completed",
            },
            streaming: true,
            threadId: "selected",
            type: "transcript",
          } satisfies HostToWebviewMessage,
        })
      );
      output.scrollTop = 100;
      output.dispatchEvent(new Event("scroll", { bubbles: true }));
      details.open = false;
      details.dispatchEvent(new Event("toggle"));
    });
    act(() => {
      details.open = true;
      details.dispatchEvent(new Event("toggle"));
    });
    expect(output.scrollTop).toBe(600);
    await unmount();
  });

  test("opens linked transcript files in the host", async () => {
    const unmount = await renderApp();
    const state = threadState("selected", []);
    if (state.type !== "state" || !state.threads.selected) {
      throw new Error("Missing selected Thread");
    }
    state.threads.selected.items = [
      {
        html: '<p>Changed <code>src/view.ts:3</code> and <a href="Sources/Game/EditScorecard.swift#L87"><code>EditScorecard.swift:87</code></a></p>',
        id: "assistant",
        kind: "assistant",
      },
    ];
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: state }));
    });
    postMessage.mockClear();

    const refs = [...document.querySelectorAll("#transcript code")];
    for (const ref of refs) {
      const click = new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        ref.dispatchEvent(click);
      });
      expect(click.defaultPrevented).toBeTruthy();
    }

    expect(postMessage).toHaveBeenCalledTimes(2);
    expect(postMessage).toHaveBeenNthCalledWith(1, {
      href: "src/view.ts#L3",
      type: "openTranscriptLink",
    });
    expect(postMessage).toHaveBeenNthCalledWith(2, {
      href: "Sources/Game/EditScorecard.swift#L87",
      type: "openTranscriptLink",
    });
    await unmount();
  });

  test("opens transcript image previews at full size", async () => {
    const unmount = await renderApp();
    const state = threadState("selected", []);
    if (!state.threads.selected) {
      throw new Error("Missing selected Thread");
    }
    state.threads.selected.items = [
      {
        id: "assistant",
        images: [{ data: "aW1hZ2U=", mimeType: "image/png" }],
        kind: "assistant",
      },
    ];
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: state }));
    });
    const dialog = document.querySelector<HTMLDialogElement>(
      ".image-preview-dialog"
    );
    const trigger = document.querySelector<HTMLButtonElement>(
      ".image-preview-trigger"
    );
    if (!dialog || !trigger) {
      throw new Error("Missing transcript image preview");
    }
    Object.defineProperties(dialog, {
      close: {
        value: () => {
          dialog.removeAttribute("open");
        },
      },
      showModal: {
        value: () => {
          dialog.setAttribute("open", "");
        },
      },
    });

    act(() => {
      trigger.click();
    });
    expect({
      fullImage: dialog.querySelector("img")?.getAttribute("src"),
      label: dialog.getAttribute("aria-label"),
      open: dialog.hasAttribute("open"),
      preview: trigger.querySelector("img")?.getAttribute("src"),
    }).toStrictEqual({
      fullImage: "data:image/png;base64,aW1hZ2U=",
      label: "Attached image",
      open: true,
      preview: "data:image/png;base64,aW1hZ2U=",
    });
    act(() => {
      dialog.querySelector<HTMLButtonElement>(".image-preview-close")?.click();
    });
    expect(dialog.hasAttribute("open")).toBeFalsy();
    await unmount();
  });

  test("shows a long paste compactly but sends its full text", async () => {
    const unmount = await renderApp();
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", { data: threadState("selected", []) })
      );
    });
    const composer = document.querySelector<HTMLDivElement>("#composer");
    if (!composer) {
      throw new Error("Missing composer");
    }
    setComposerText(composer, "Before ");
    act(() => {
      composer.focus();
    });
    const text = Array.from({ length: 80 }, (_, index) => `line ${index}`).join(
      "\n"
    );
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", {
      value: { getData: () => text, items: [] },
    });
    act(() => {
      composer.dispatchEvent(paste);
    });
    expect(paste.defaultPrevented).toBeTruthy();
    await Promise.resolve();
    expect(composerText(composer)).toBe("Before [Pasted 80 lines]");
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", { data: threadState("other", []) })
      );
    });
    expect(composerText(composer)).toBe("");
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", { data: threadState("selected", []) })
      );
    });
    expect(composerText(composer)).toBe("Before [Pasted 80 lines]");
    postMessage.mockClear();
    act(() => {
      composer.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "Enter",
        })
      );
    });
    expect(postMessage).toHaveBeenCalledWith({
      images: [],
      text: `Before ${text}`,
      type: "prompt",
    });
    await unmount();
  });

  test("opens pasted composer images at full size", async () => {
    const NativeFileReader = globalThis.FileReader;
    vi.stubGlobal("FileReader", FileReaderMock);
    const unmount = await renderApp();
    try {
      act(() => {
        window.dispatchEvent(
          new MessageEvent("message", { data: threadState("selected", []) })
        );
      });
      const composer = document.querySelector<HTMLDivElement>("#composer");
      if (!composer) {
        throw new Error("Missing composer");
      }
      const paste = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(paste, "clipboardData", {
        value: {
          getData: () => "clipboard text that should not be inserted",
          items: [
            {
              getAsFile: () =>
                new File(["image"], "pasted.png", { type: "image/png" }),
              type: "image/png",
            },
          ],
        },
      });
      act(() => {
        composer.dispatchEvent(paste);
      });
      expect(composerText(composer)).toBe("");
      const attachment = document.querySelector<HTMLElement>(".attachment");
      const dialog = attachment?.querySelector<HTMLDialogElement>(
        ".image-preview-dialog"
      );
      const trigger = attachment?.querySelector<HTMLButtonElement>(
        ".image-preview-trigger"
      );
      if (!attachment || !dialog || !trigger) {
        throw new Error("Missing pasted image preview");
      }
      Object.defineProperties(dialog, {
        close: {
          value: () => {
            dialog.removeAttribute("open");
          },
        },
        showModal: {
          value: () => {
            dialog.setAttribute("open", "");
          },
        },
      });

      act(() => {
        trigger.click();
      });
      expect({
        image: dialog.querySelector("img")?.getAttribute("src"),
        open: dialog.hasAttribute("open"),
        removeButton: attachment.querySelector(".icon")?.getAttribute("title"),
      }).toStrictEqual({
        image: "data:image/png;base64,Y29tcG9zZXI=",
        open: true,
        removeButton: "Remove pasted image",
      });
    } finally {
      vi.stubGlobal("FileReader", NativeFileReader);
      await unmount();
    }
  });

  test("renders recent history first and loads older entries on scroll", async () => {
    const unmount = await renderApp();
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            font: "Test Mono",
            projects: projectsFixture({ projects: [], ungrouped: [] }),
            threads: {
              selected: {
                commands: [],
                configOptions: [],
                drafts: [],
                id: "long",
                items: Array.from({ length: 210 }, (_, index) => ({
                  id: `item-${index}`,
                  kind: "assistant" as const,
                  text: `Message ${index}`,
                })),
                name: "Long",
                status: "idle",
                steering: [],
                streaming: false,
              },
              threads: [],
              workspace: "/workspace",
            },
            type: "state",
          } satisfies HostToWebviewMessage,
        })
      );
    });
    expect(document.querySelectorAll("#transcript .entry")).toHaveLength(100);
    expect(document.querySelector("#transcript")?.textContent).not.toContain(
      "Message 0"
    );
    const lastEntry = document.querySelector('[data-message-id="item-209"]');
    if (!lastEntry) {
      throw new Error("Missing last Thread entry");
    }
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            item: { id: "item-0", kind: "assistant", text: "Updated first" },
            streaming: true,
            threadId: "long",
            type: "transcript",
          } satisfies HostToWebviewMessage,
        })
      );
    });
    expect({
      count: document.querySelectorAll("#transcript .entry").length,
      preserved:
        document.querySelector('[data-message-id="item-209"]') === lastEntry,
    }).toStrictEqual({ count: 100, preserved: true });
    const chat = document.querySelector<HTMLDivElement>("#chat");
    if (!chat) {
      throw new Error("Missing chat");
    }
    act(() => {
      chat.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    expect(document.querySelectorAll("#transcript .entry")).toHaveLength(200);
    act(() => {
      chat.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    expect({
      count: document.querySelectorAll("#transcript .entry").length,
      first: [...document.querySelectorAll('[data-message-id="item-0"]')].map(
        (entry) => entry.textContent
      ),
    }).toStrictEqual({ count: 210, first: ["Updated first"] });
    await unmount();
  });

  test("shows a floating jump control when scrolled up and resumes following new messages", async () => {
    const unmount = await renderApp();
    const state = threadState("selected", []);
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: state }));
    });
    const chat = document.querySelector<HTMLDivElement>("#chat");
    if (!chat) {
      throw new Error("Missing transcript");
    }
    let height = 1200;
    Object.defineProperties(chat, {
      clientHeight: { value: 300 },
      scrollHeight: { get: () => height },
    });
    const jump = () =>
      chat.parentElement?.querySelector<HTMLButtonElement>(
        ":scope > button.transcript-jump-latest"
      ) ?? null;
    expect(jump()).toBeNull();
    act(() => {
      chat.scrollTop = 300;
      chat.dispatchEvent(new Event("scroll"));
    });
    const control = jump();
    expect(control?.textContent).toContain("Jump to latest message");
    act(() => {
      control?.click();
    });
    expect(chat.scrollTop).toBe(1200);
    expect(jump()).toBeNull();
    height = 1400;
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            item: { id: "tail", kind: "assistant", text: "New message" },
            streaming: true,
            threadId: "selected",
            type: "transcript",
          } satisfies HostToWebviewMessage,
        })
      );
    });
    expect(chat.scrollTop).toBe(1400);
    await unmount();
  });

  test("revealing the same Thread scrolls to the latest message once", async () => {
    const unmount = await renderApp();
    const state = threadState("selected", []);
    const send = (revealLatest?: number): void => {
      act(() => {
        window.dispatchEvent(
          new MessageEvent("message", { data: { ...state, revealLatest } })
        );
      });
    };
    send();
    const chat = document.querySelector<HTMLDivElement>("#chat");
    if (!chat || !state.threads.selected) {
      throw new Error("Missing selected Thread");
    }
    Object.defineProperties(chat, {
      clientHeight: { value: 300 },
      scrollHeight: { value: 1200 },
    });
    const scrollUp = (): void => {
      act(() => {
        chat.scrollTop = 300;
        chat.dispatchEvent(new Event("scroll"));
      });
    };
    scrollUp();
    state.threads.selected.items = [
      { id: "latest", kind: "assistant", text: "Finished" },
    ];
    send();
    expect(chat.scrollTop).toBe(300);
    send(1);
    expect(chat.scrollTop).toBe(1200);
    scrollUp();
    send(1);
    expect(chat.scrollTop).toBe(300);
    await unmount();
  });

  test("loads older history from the start of a conversation turn", async () => {
    const unmount = await renderApp();
    const state = threadState("selected", []);
    if (state.type !== "state" || !state.threads.selected) {
      throw new Error("Missing selected Thread");
    }
    state.threads.selected.items = [
      ...Array.from({ length: 40 }, (_, index) => ({
        id: `old-${index}`,
        kind: "assistant" as const,
        text: `Old ${index}`,
      })),
      { id: "user-1", kind: "user", text: "Inspect" },
      ...Array.from({ length: 10 }, (_, index) => ({
        id: `tool-${index}`,
        kind: "tool" as const,
        title: `command ${index}`,
        toolKind: "execute" as const,
      })),
      { id: "response", kind: "assistant", text: "Done" },
      { id: "user-2", kind: "user", text: "Continue" },
      ...Array.from({ length: 197 }, (_, index) => ({
        id: `recent-${index}`,
        kind: "assistant" as const,
        text: `Recent ${index}`,
      })),
    ];
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: state }));
    });
    expect(document.querySelector(".turn-summary")).toBeNull();

    const chat = document.querySelector<HTMLDivElement>("#chat");
    if (!chat) {
      throw new Error("Missing chat");
    }
    act(() => {
      chat.dispatchEvent(new Event("scroll", { bubbles: true }));
    });

    expect({
      expandedTools: document.querySelectorAll(".tool-group").length,
      summary: document.querySelector(".turn-summary")?.textContent,
    }).toStrictEqual({ expandedTools: 0, summary: "10 tool calls" });
    await unmount();
  });

  test("requests context only when the current Workspace changes", async () => {
    const unmount = await renderApp();
    const state = (
      workspace?: string
    ): Extract<HostToWebviewMessage, { type: "state" }> => ({
      font: "Test Mono",
      projects: projectsFixture({
        projects: [],
        ungrouped:
          workspace === undefined ? [] : [workspaceSummary(workspace, true)],
      }),
      threads: { threads: [] },
      type: "state",
    });
    const contextRequests = (): unknown[][] =>
      postMessage.mock.calls.filter(
        ([message]) =>
          testValue<{ type?: string }>(message).type === "contextItems"
      );

    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", { data: state("alpha") })
      );
    });
    expect(contextRequests()).toHaveLength(1);
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", { data: state("alpha") })
      );
    });
    expect(contextRequests()).toHaveLength(1);
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", { data: state("beta") })
      );
    });
    expect(contextRequests()).toHaveLength(2);
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: state() }));
    });
    expect(contextRequests()).toHaveLength(3);
    await unmount();
  });

  test("applies streaming transcript items without replacing history or composer text", async () => {
    const unmount = await renderApp();
    const state: HostToWebviewMessage = {
      font: "Test Mono",
      projects: projectsFixture({
        projects: [],
        ungrouped: [
          {
            ahead: 0,
            behind: 0,
            changes: 0,
            current: true,
            linked: false,
            name: "workspace",
            path: "/workspace",
          },
        ],
      }),
      threads: {
        selected: {
          commands: [],
          configOptions: [],
          drafts: [],
          id: "selected",
          items: [
            { id: "assistant", kind: "assistant", text: "First" },
            {
              id: "streamed",
              kind: "assistant",
              text: "Second partial",
            },
          ],
          name: "Selected Thread",
          status: "idle",
          steering: [],
          streaming: false,
        },
        threads: [],
        workspace: "/workspace",
      },
      type: "state",
    };
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: state }));
    });
    expect(
      postMessage.mock.calls.filter(
        ([message]) =>
          testValue<{ type?: string }>(message).type === "contextItems"
      )
    ).toHaveLength(1);
    const composer = document.querySelector<HTMLDivElement>("#composer");
    if (!composer) {
      throw new Error("Missing composer");
    }
    setComposerText(composer, "unfinished draft");
    const chat = document.querySelector<HTMLDivElement>("#chat");
    if (!chat) {
      throw new Error("Missing chat");
    }
    const scrollHeight = vi.fn<() => number>(() => 1000);
    const scrollTop = vi.fn<() => number>(() => 0);
    const clientHeight = vi.fn<() => number>(() => 100);
    Object.defineProperties(chat, {
      clientHeight: { configurable: true, get: clientHeight },
      scrollHeight: { configurable: true, get: scrollHeight },
      scrollTop: {
        configurable: true,
        get: scrollTop,
        set: vi.fn<(value: number) => void>(),
      },
    });
    chat.dispatchEvent(new Event("scroll", { bubbles: true }));
    scrollHeight.mockClear();
    scrollTop.mockClear();
    clientHeight.mockClear();

    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            item: {
              id: "streamed",
              kind: "assistant",
              text: "Second streamed update",
            },
            streaming: true,
            threadId: "selected",
            type: "transcript",
          } satisfies HostToWebviewMessage,
        })
      );
    });

    expect(
      [...document.querySelectorAll("#transcript .entry")].map(
        (entry) => entry.textContent
      )
    ).toStrictEqual(["First", "Second streamed update"]);
    expect(composerText(composer)).toBe("unfinished draft");
    expect({
      clientHeight: clientHeight.mock.calls.length,
      scrollHeight: scrollHeight.mock.calls.length,
      scrollTop: scrollTop.mock.calls.length,
    }).toStrictEqual({ clientHeight: 0, scrollHeight: 0, scrollTop: 0 });
    await unmount();
  });

  test("keeps replayed messages visible across a same-Thread state refresh", async () => {
    const unmount = await renderApp();
    const state = threadState("selected", []);
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: state }));
    });
    sendTranscriptItem("selected", "Restored answer");
    expect(document.querySelector("#transcript")?.textContent).toBe(
      "Restored answer"
    );

    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: state }));
    });
    expect(document.querySelector("#transcript")?.textContent).toBe(
      "Restored answer"
    );
    await unmount();
  });

  test("keeps the selected Thread's stream when another Thread updates", async () => {
    const unmount = await renderApp();
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", { data: threadState("first", []) })
      );
    });
    sendTranscriptItem("first", "Live first");
    const refreshed = threadState("first", []);
    if (!refreshed.threads.selected) {
      throw new Error("Missing selected Thread");
    }
    refreshed.threads.selected.items = [
      { id: "first-message", kind: "assistant", text: "Committed first" },
    ];
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: refreshed }));
    });
    expect(document.querySelector("#transcript")?.textContent).toBe(
      "Committed first"
    );

    const second = threadState("second", []);
    if (!second.threads.selected) {
      throw new Error("Missing selected Thread");
    }
    second.threads.selected.status = "running";
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: second }));
    });
    const composer = document.querySelector<HTMLDivElement>("#composer");
    if (!composer) {
      throw new Error("Missing composer");
    }
    setComposerText(composer, "Unsent draft");
    sendTranscriptItem("second", "Live second");
    sendTranscriptItem("first", "Background update");

    expect({
      draft: composerText(composer),
      processingHidden:
        document.querySelector<HTMLElement>("#processing")?.hidden,
      transcript: [...document.querySelectorAll("#transcript .entry")].map(
        (entry) => entry.textContent
      ),
    }).toStrictEqual({
      draft: "Unsent draft",
      processingHidden: true,
      transcript: ["Live second"],
    });
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: refreshed }));
    });
    expect(document.querySelector("#transcript")?.textContent).toBe(
      "Committed first"
    );
    await unmount();
  });

  test("renders the latest non-tail transcript item once in its original position", async () => {
    const unmount = await renderApp();
    const state = threadState("selected", []);
    if (!state.threads.selected) {
      throw new Error("Missing selected Thread");
    }
    state.threads.selected.items = [
      { id: "earlier", kind: "assistant", text: "Partial" },
      { id: "later", kind: "user", text: "Later" },
    ];
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: state }));
      for (const item of [
        { id: "earlier", kind: "assistant" as const, text: "Updated" },
        { id: "earlier", kind: "assistant" as const, text: "Final" },
        { id: "new", kind: "assistant" as const, text: "New" },
      ]) {
        window.dispatchEvent(
          new MessageEvent("message", {
            data: {
              item,
              streaming: true,
              threadId: "selected",
              type: "transcript",
            } satisfies HostToWebviewMessage,
          })
        );
      }
    });

    expect(
      [...document.querySelectorAll("#transcript .entry")].map(
        (entry) => entry.textContent
      )
    ).toStrictEqual(["Final", "Later", "New"]);
    await unmount();
  });

  test("keeps streamed Thinking visible without collapse controls", async () => {
    const unmount = await renderApp();
    const state = threadState("selected", []);
    if (!state.threads.selected) {
      throw new Error("Missing selected Thread");
    }
    state.threads.selected.items = [
      { id: "thought-1", kind: "thought", text: "First thought" },
    ];
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: state }));
    });
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            item: { id: "thought-2", kind: "thought", text: "Second thought" },
            streaming: true,
            threadId: "selected",
            type: "transcript",
          } satisfies HostToWebviewMessage,
        })
      );
    });
    const group = document.querySelector<HTMLElement>(".thinking-group");
    if (!group) {
      throw new Error("Missing Thinking group");
    }
    expect({
      details: group.matches("details"),
      heading: group.querySelector(".thinking-heading")?.tagName,
      itemCount: group.querySelectorAll(".thinking-item").length,
      summary: group.querySelector("summary") !== null,
      text: group.textContent,
    }).toStrictEqual({
      details: false,
      heading: "DIV",
      itemCount: 2,
      summary: false,
      text: "ThinkingFirst thoughtSecond thought",
    });
    await unmount();
  });

  test("sticks through streamed thinking and tool-call layout growth", async () => {
    const descriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "ResizeObserver"
    );
    let resizeCallback: ResizeObserverCallback | undefined;
    let observed: Element | undefined;
    const observer: ResizeObserver = {
      disconnect: () => {},
      observe: () => {},
      unobserve: () => {},
    };
    Object.defineProperty(globalThis, "ResizeObserver", {
      configurable: true,
      value: class implements ResizeObserver {
        private target: Element | undefined;
        // oxlint-disable-next-line promise/prefer-await-to-callbacks -- ResizeObserver is callback-based
        constructor(callback: ResizeObserverCallback) {
          resizeCallback = callback;
        }
        observe(target: Element): void {
          this.target = target;
          observed = this.target;
        }
        unobserve(target: Element): void {
          this.target = target;
        }
        disconnect(): void {
          this.target = undefined;
        }
      },
    });
    let unmount: (() => Promise<void>) | undefined;
    try {
      unmount = await renderApp();
      const threadId = "selected";
      const initial = threadState(threadId, []);
      if (initial.type !== "state" || !initial.threads.selected) {
        throw new Error("Missing selected Thread");
      }
      initial.threads.selected.status = "running";
      act(() => {
        window.dispatchEvent(new MessageEvent("message", { data: initial }));
      });
      const chat = document.querySelector<HTMLDivElement>("#chat");
      if (!chat || !resizeCallback) {
        throw new Error("Missing scroll observer");
      }
      let scrollHeight = 1000;
      let scrollTop = 900;
      const setScrollTop = vi.fn<(value: number) => void>((value) => {
        scrollTop = value;
      });
      Object.defineProperties(chat, {
        clientHeight: { configurable: true, value: 100 },
        scrollHeight: { configurable: true, get: () => scrollHeight },
        scrollTop: {
          configurable: true,
          get: () => scrollTop,
          set: setScrollTop,
        },
      });
      chat.dispatchEvent(new Event("scroll"));
      if (observed?.id !== "chat-content") {
        throw new Error("Resize observer is not watching transcript content");
      }
      const send = (
        item: Extract<HostToWebviewMessage, { type: "transcript" }>["item"]
      ): void => {
        act(() => {
          window.dispatchEvent(
            new MessageEvent("message", {
              data: {
                item,
                streaming: true,
                threadId,
                type: "transcript",
              } satisfies HostToWebviewMessage,
            })
          );
        });
      };
      send({
        id: "thought",
        kind: "thought",
        text: "Thinking through the change",
      });
      expect(document.querySelector(".thinking-group")?.textContent).toContain(
        "Thinking through the change"
      );
      scrollHeight += 250;
      act(() => resizeCallback?.([], observer));
      expect(setScrollTop).toHaveBeenLastCalledWith(scrollHeight);

      send({ id: "tool", kind: "tool", title: "Read source" });
      expect(document.querySelector("#transcript")?.textContent).toContain(
        "Read source"
      );
      scrollHeight += 120;
      act(() => resizeCallback?.([], observer));
      expect(setScrollTop).toHaveBeenLastCalledWith(scrollHeight);

      scrollTop = 300;
      chat.dispatchEvent(new Event("scroll"));
      setScrollTop.mockClear();
      scrollHeight += 80;
      act(() => resizeCallback?.([], observer));
      expect(setScrollTop).not.toHaveBeenCalled();
    } finally {
      await unmount?.();
      if (descriptor) {
        Object.defineProperty(globalThis, "ResizeObserver", descriptor);
      } else {
        Reflect.deleteProperty(globalThis, "ResizeObserver");
      }
    }
  });

  test("keeps the working-indicator slot while its spinner toggles", async () => {
    const unmount = await renderApp();
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", { data: threadState("selected", []) })
      );
    });
    const spinner = document.querySelector<HTMLDivElement>("#processing");
    if (!spinner) {
      throw new Error("Missing reserved working-indicator slot");
    }
    expect(spinner.hidden).toBeTruthy();

    const running = threadState("selected", []);
    if (running.type !== "state" || !running.threads.selected) {
      throw new Error("Missing selected Thread");
    }
    running.threads.selected.status = "running";
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: running }));
    });
    expect(document.querySelector("#processing")).toBe(spinner);
    expect(spinner.hidden).toBeFalsy();

    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", { data: threadState("selected", []) })
      );
    });
    expect(document.querySelector("#processing")).toBe(spinner);
    expect(spinner.hidden).toBeTruthy();
    await unmount();
  });

  test("history follows streamed messages and a jump stays put during later updates", async () => {
    const unmount = await renderApp();
    const state = threadState("selected", []);
    if (state.type !== "state" || !state.threads.selected) {
      throw new Error("Missing selected Thread");
    }
    state.threads.selected.items = [
      { id: "prompt", kind: "user", text: "Prompt" },
      { id: "response", kind: "assistant", text: "Partial" },
      { id: "tool", kind: "tool", title: "Read" },
    ];
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: state }));
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            item: { id: "response", kind: "assistant", text: "Updated" },
            streaming: true,
            threadId: "selected",
            type: "transcript",
          } satisfies HostToWebviewMessage,
        })
      );
    });
    const chat = document.querySelector<HTMLElement>("#chat");
    const target = document.querySelector<HTMLElement>(
      '[data-message-id="prompt"]'
    );
    if (!chat || !target) {
      throw new Error("Missing transcript scroll target");
    }
    const scrollIntoView = vi.fn<(options: ScrollIntoViewOptions) => void>(
      () => {
        chat.scrollLeft = 48;
      }
    );
    target.scrollIntoView = scrollIntoView;
    chat.scrollLeft = 12;
    chat.getBoundingClientRect = () => testValue<DOMRect>({ top: 20 });
    target.getBoundingClientRect = () => testValue<DOMRect>({ top: 220 });
    let scrollTop = 40;
    const scroll = vi.fn<(value: number) => void>();
    Object.defineProperty(chat, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
        scroll(value);
      },
    });
    act(() => {
      document
        .querySelector<HTMLButtonElement>('[aria-label="Message history"]')
        ?.click();
    });
    expect(
      [...document.querySelectorAll("#history-list .history-entry")].map(
        (row) => row.textContent
      )
    ).toStrictEqual(["Prompt", "Updated"]);
    act(() => {
      document
        .querySelector<HTMLButtonElement>("#history-list .history-jump")
        ?.click();
    });
    expect({
      scrollIntoView: scrollIntoView.mock.calls,
      scrollLeft: chat.scrollLeft,
      scrollTop,
    }).toStrictEqual({ scrollIntoView: [], scrollLeft: 12, scrollTop: 240 });
    scroll.mockClear();
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            item: { id: "later", kind: "assistant", text: "Later" },
            streaming: true,
            threadId: "selected",
            type: "transcript",
          } satisfies HostToWebviewMessage,
        })
      );
    });
    expect(scroll).not.toHaveBeenCalled();
    await unmount();
  });

  test.each([true, false])(
    "only clears highlighted text and reports copied when the clipboard write succeeds (%s)",
    async (accepted) => {
      const unmount = await renderApp();
      const state = threadState("selected", []);
      if (state.type !== "state" || !state.threads.selected) {
        throw new Error("Missing selected Thread");
      }
      state.threads.selected.items = [
        { id: "assistant", kind: "assistant", text: "Copy this" },
      ];
      act(() => {
        window.dispatchEvent(new MessageEvent("message", { data: state }));
      });
      const body = document.querySelector<HTMLElement>("#transcript .body");
      const selection = window.getSelection();
      if (!body || !selection) {
        throw new Error("Missing transcript selection");
      }
      const range = document.createRange();
      range.selectNodeContents(body);
      selection.removeAllRanges();
      selection.addRange(range);
      const clear = vi.spyOn(selection, "removeAllRanges");
      const selectionText = vi
        .spyOn(selection, "toString")
        .mockReturnValue("Copy this");
      if (!accepted) {
        writeText.mockRejectedValueOnce(new Error("Clipboard unavailable"));
      }

      await act(async () => {
        body.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        await Promise.resolve();
      });

      expect(writeText).toHaveBeenCalledExactlyOnceWith("Copy this");
      expect(document.querySelector(".toast")?.textContent).toBe(
        accepted ? "copied to clipboard" : undefined
      );
      void act(() => vi.advanceTimersByTime(1));
      expect(clear).toHaveBeenCalledTimes(accepted ? 1 : 0);
      clear.mockRestore();
      selectionText.mockRestore();
      await unmount();
    }
  );

  test("defers worst-case context matching outside the input event", async () => {
    const unmount = await renderApp();
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            font: "Test Mono",
            projects: projectsFixture({ projects: [], ungrouped: [] }),
            threads: {
              selected: {
                commands: [],
                configOptions: [],
                drafts: [],
                id: "selected",
                items: [],
                name: "Selected Thread",
                status: "idle",
                steering: [],
                streaming: false,
              },
              threads: [],
              workspace: "/workspace",
            },
            type: "state",
          } satisfies HostToWebviewMessage,
        })
      );
    });
    let reads = 0;
    const candidates = new Proxy(
      Array.from({ length: 5000 }, (_, index) => `file-${index}.ts`),
      {
        get(target, property, receiver) {
          if (typeof property === "string" && /^\d+$/u.test(property)) {
            reads += 1;
          }
          return testValue<unknown>(Reflect.get(target, property, receiver));
        },
      }
    );
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { items: candidates, type: "contextItems" },
        })
      );
    });
    const composer = document.querySelector<HTMLDivElement>("#composer");
    const editor = composer && getNearestEditorFromDOMNode(composer);
    if (!composer || !editor) {
      throw new Error("Missing composer editor");
    }
    postMessage.mockClear();
    let synchronousReads = -1;
    act(() => {
      editor.update(
        () => {
          $convertFromMarkdownString("@missing", TRANSFORMERS, undefined, true);
          $getRoot().selectEnd();
        },
        { discrete: true }
      );
      synchronousReads = reads;
    });

    expect(synchronousReads).toBe(0);
    expect(postMessage).toHaveBeenCalledWith({ type: "contextItems" });
    expect({
      reads,
      suggestions: document.querySelectorAll("#context-suggestions button")
        .length,
    }).toStrictEqual({ reads: 5000, suggestions: 0 });
    await unmount();
  });

  test("loads the last sent user message with ArrowUp without replacing a draft", async () => {
    const unmount = await renderApp();
    const state = threadState("selected", []);
    const { selected } = state.threads;
    if (!selected) {
      throw new Error("Missing selected Thread");
    }
    selected.items = [
      { id: "user:first", kind: "user", text: "First prompt" },
      { id: "assistant:reply", kind: "assistant", text: "Done" },
      { id: "user:last", kind: "user", text: "Last prompt" },
    ];
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: state }));
    });
    const composer = document.querySelector<HTMLDivElement>("#composer");
    if (!composer) {
      throw new Error("Missing composer");
    }
    act(() => {
      composer.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "ArrowUp",
        })
      );
    });
    expect(composerText(composer)).toBe("Last prompt");

    setComposerText(composer, "Unsent draft");
    act(() => {
      composer.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "ArrowUp",
        })
      );
    });
    expect(composerText(composer)).toBe("Unsent draft");
    await unmount();
  });

  test("keeps composer drafts with their Threads while switching", async () => {
    const unmount = await renderApp();

    void act(() =>
      window.dispatchEvent(
        new MessageEvent("message", { data: threadState("original", []) })
      )
    );
    const composer = document.querySelector<HTMLDivElement>("#composer");
    if (!composer) {
      throw new Error("Missing composer");
    }
    setComposerText(composer, "Original draft");

    void act(() =>
      window.dispatchEvent(
        new MessageEvent("message", {
          data: threadState("fork", ["Fork from here"]),
        })
      )
    );
    expect(composerText(composer)).toBe("Fork from here");

    void act(() =>
      window.dispatchEvent(
        new MessageEvent("message", { data: threadState("original", []) })
      )
    );
    expect(composerText(composer)).toBe("Original draft");

    void act(() =>
      window.dispatchEvent(
        new MessageEvent("message", { data: threadState("fork", []) })
      )
    );
    expect(composerText(composer)).toBe("Fork from here");
    await unmount();
  });

  test("appends a tree-navigation draft without losing typed text", async () => {
    const unmount = await renderApp();
    void act(() =>
      window.dispatchEvent(
        new MessageEvent("message", { data: threadState("selected", []) })
      )
    );
    const composer = document.querySelector<HTMLDivElement>("#composer");
    if (!composer) {
      throw new Error("Missing composer");
    }
    setComposerText(composer, "Unsent local draft");
    postMessage.mockClear();

    void act(() =>
      window.dispatchEvent(
        new MessageEvent("message", {
          data: threadState("selected", ["Try this again"]),
        })
      )
    );

    expect(composerText(composer)).toBe("Unsent local draft\n\nTry this again");
    expect(document.activeElement).toBe(composer);
    expect(postMessage).toHaveBeenCalledWith({
      threadId: "selected",
      type: "draftsConsumed",
    });
    await unmount();
  });

  test("prepends a selected skill to the existing draft", async () => {
    const unmount = await renderApp();
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            font: "Test Mono",
            projects: projectsFixture({ projects: [], ungrouped: [] }),
            threads: {
              selected: {
                commands: [
                  {
                    description: "Review changes",
                    name: "skill:ponytail-review",
                  },
                ],
                configOptions: [],
                drafts: [],
                id: "selected",
                items: [],
                name: "Selected Thread",
                status: "idle",
                steering: [],
                streaming: false,
              },
              threads: [],
              workspace: "/workspace",
            },
            type: "state",
          } satisfies HostToWebviewMessage,
        })
      );
    });
    const composer = document.querySelector<HTMLDivElement>("#composer");
    if (!composer) {
      throw new Error("Missing composer");
    }
    setComposerText(composer, "Review my current branch");
    act(() => {
      document
        .querySelector<HTMLButtonElement>("#skill-picker-button")
        ?.click();
    });
    act(() => {
      document.querySelector<HTMLButtonElement>(".skill-picker-entry")?.click();
    });
    expect(composerText(composer)).toBe(
      "/skill:ponytail-review Review my current branch"
    );
    await unmount();
  });

  test("autocompletes advertised slash commands and sends unknown slash text", async () => {
    const unmount = await renderApp();
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            font: "Test Mono",
            projects: projectsFixture({ projects: [], ungrouped: [] }),
            threads: {
              selected: {
                commands: [
                  {
                    description: "Review changes",
                    inputHint: "[branch]",
                    name: "review",
                  },
                  { description: "Resume work", name: "resume" },
                ],
                configOptions: [],
                drafts: [],
                id: "selected",
                items: [],
                name: "Selected Thread",
                status: "idle",
                steering: [],
                streaming: false,
              },
              threads: [],
              workspace: "/workspace",
            },
            type: "state",
          } satisfies HostToWebviewMessage,
        })
      );
    });
    const composer = document.querySelector<HTMLDivElement>("#composer");
    if (!composer) {
      throw new Error("Missing composer");
    }
    const input = async (value: string): Promise<void> => {
      await Promise.resolve();
      setComposerText(composer, value);
    };

    await input("/");
    expect(
      [
        ...document.querySelectorAll<HTMLButtonElement>(
          "#context-suggestions button"
        ),
      ].map((button) => ({ text: button.textContent, title: button.title }))
    ).toStrictEqual([
      { text: "/review [branch]Review changes", title: "Use command" },
      { text: "/resumeResume work", title: "Use command" },
    ]);

    const [, resume] = document.querySelectorAll<HTMLButtonElement>(
      "#context-suggestions button"
    );
    const scrollIntoView = vi.fn<(options?: ScrollIntoViewOptions) => void>();
    if (!isDefined(resume)) {
      throw new Error("Missing second command suggestion");
    }
    resume.scrollIntoView = scrollIntoView;
    act(() => {
      composer.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "ArrowDown" })
      );
    });
    act(() => {
      composer.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "Enter" })
      );
    });
    expect({
      scroll: scrollIntoView.mock.calls,
      value: composerText(composer),
    }).toStrictEqual({
      scroll: [[{ block: "nearest" }]],
      value: "/resume",
    });

    await input("/rev");
    const review = document.querySelector<HTMLButtonElement>(
      "#context-suggestions button"
    );
    if (!review) {
      throw new Error("Missing command suggestion");
    }
    act(() => {
      review.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    expect(composerText(composer)).toBe("/review ");

    postMessage.mockClear();
    await input("/new");
    act(() => {
      composer.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "Enter" })
      );
    });
    expect(postMessage).toHaveBeenCalledWith({
      images: [],
      text: "/new",
      type: "prompt",
    });
    expect(postMessage).not.toHaveBeenCalledWith({ type: "newThread" });
    await unmount();
  });

  test("keeps an in-progress model choice open across streaming snapshots", async () => {
    const unmount = await renderApp();
    const model = {
      currentValue: "provider/one",
      id: "model",
      name: "Model",
      options: [
        { name: "provider/one", value: "provider/one" },
        { name: "provider/two", value: "provider/two" },
      ],
      type: "select" as const,
    };
    const state: HostToWebviewMessage = {
      font: "Test Mono",
      projects: projectsFixture({ projects: [], ungrouped: [] }),
      threads: {
        selected: {
          agentId: "magpi-acp",
          commands: [],
          configOptions: [model],
          drafts: [],
          id: "selected",
          items: [{ id: "assistant", kind: "assistant", text: "First" }],
          name: "Selected Thread",
          status: "running",
          steering: [],
          streaming: true,
        },
        threads: [],
        workspace: "/workspace",
      },
      type: "state",
    };
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: state }));
    });
    const button = document.querySelector<HTMLButtonElement>(
      '.config-trigger[aria-label="Model"]'
    );
    if (!button) {
      throw new Error("Missing model dropdown");
    }
    act(() => {
      button.click();
    });
    const option = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((item) => item.textContent?.includes("one"));

    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            ...state,
            threads: {
              ...state.threads,
              selected: state.threads.selected
                ? {
                    ...state.threads.selected,
                    configOptions: [{ ...model, options: [...model.options] }],
                    drafts: [],
                    items: [
                      {
                        id: "assistant",
                        kind: "assistant",
                        text: "First streamed update",
                      },
                    ],
                    usage: { size: 100, used: 10 },
                  }
                : undefined,
            },
          } satisfies HostToWebviewMessage,
        })
      );
    });

    expect({
      active: document.activeElement,
      expanded: button.getAttribute("aria-expanded"),
      selected: option?.getAttribute("aria-selected"),
    }).toStrictEqual({
      active: option,
      expanded: "true",
      selected: "true",
    });
    await unmount();
  });

  test("shows Fork and Rollback actions on transcript messages", async () => {
    const unmount = await renderApp();
    const state = threadState("selected", []);
    const { selected } = state.threads;
    if (!selected) {
      throw new Error("Missing selected Thread");
    }
    selected.forkSupported = true;
    selected.treeNavigationSupported = true;
    selected.items = [
      { id: "user:prompt", kind: "user", text: "Try this" },
      { id: "assistant:reply", kind: "assistant", text: "Result" },
    ];
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: state }));
    });
    const fork = document.querySelector<HTMLButtonElement>(
      '#transcript [aria-label="Fork at Try this"]'
    );
    const rollback = document.querySelector<HTMLButtonElement>(
      '#transcript [aria-label="Rollback to Result"]'
    );
    expect({
      fork: fork?.title,
      rollback: rollback?.title,
      rollbackIcon: rollback?.querySelector("svg path")?.getAttribute("d"),
    }).toStrictEqual({
      fork: "Fork here",
      rollback: "Rollback to here",
      rollbackIcon: "M9 14 4 9l5-5",
    });
    postMessage.mockClear();
    act(() => {
      fork?.click();
      rollback?.click();
    });
    expect(postMessage.mock.calls).toStrictEqual([
      [
        {
          messageId: "user:prompt",
          threadId: "selected",
          type: "forkThread",
        },
      ],
      [
        {
          messageId: "assistant:reply",
          threadId: "selected",
          type: "navigateThreadTree",
        },
      ],
    ]);
    await unmount();
  });

  test("uses streamed Thread items for the plan, transcript and message history", async () => {
    const unmount = await renderApp();
    const state = threadState("selected", []);
    if (!state.threads.selected) {
      throw new Error("Missing selected Thread");
    }
    state.threads.selected.items = [
      { id: "plan", kind: "plan", text: "Old plan" },
      { id: "reply", kind: "assistant", text: "Old reply" },
      { id: "follow-up", kind: "user", text: "Follow-up" },
    ];
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: state }));
      for (const item of [
        { id: "plan", kind: "plan" as const, text: "" },
        { id: "reply", kind: "assistant" as const, text: "Latest reply" },
      ]) {
        window.dispatchEvent(
          new MessageEvent("message", {
            data: {
              item,
              streaming: true,
              threadId: "selected",
              type: "transcript",
            } satisfies HostToWebviewMessage,
          })
        );
      }
    });
    act(() => {
      document
        .querySelector<HTMLButtonElement>('[aria-label="Message history"]')
        ?.click();
    });

    expect({
      history: [
        ...document.querySelectorAll("#history-list .history-entry"),
      ].map((entry) => entry.textContent),
      plan: document.querySelector("#plan"),
      transcript: [...document.querySelectorAll("#transcript .entry")].map(
        (entry) => entry.textContent
      ),
    }).toStrictEqual({
      history: ["Latest reply", "Follow-up"],
      plan: null,
      transcript: ["Latest reply", "Follow-up"],
    });
    await unmount();
  });

  test("renders snapshots and routes steering and plan actions", async () => {
    const unmount = await renderApp();

    const state: HostToWebviewMessage = {
      font: "Test Mono",
      projects: projectsFixture({ projects: [], ungrouped: [] }),
      threads: {
        selected: {
          commands: [],
          configOptions: [],
          drafts: [],
          id: "thread-1",
          items: [
            {
              id: "summary-1",
              kind: "branchSummary",
              text: "Preserve the adapter decision.",
            },
            {
              id: "completed-plan-1",
              kind: "completedPlan",
              text: "✓ Older task",
            },
            {
              id: "plan-1",
              kind: "plan",
              planEntries: [
                { content: "Inspect the view", status: "completed" },
                { content: "Refactor the view", status: "in_progress" },
                { content: "Test the view", status: "pending" },
              ],
              text: "1. Refactor the view",
              title: "Plan",
            },
          ],
          name: "React refactor",
          status: "running",
          steering: [{ id: "steer-1", text: "Keep the controls small" }],
          streaming: true,
        },
        threads: [],
        workspace: "/workspace",
      },
      type: "state",
    };
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: state }));
    });
    act(() => {
      window.dispatchEvent(
        new MessageEvent<HostToWebviewMessage>("message", {
          data: {
            operation: "branchSummary",
            threadId: "thread-1",
            type: "sessionOperation",
          },
        })
      );
    });

    expect({
      branchBody: document.querySelector(".branch-summary-content")
        ?.textContent,
      branchHeading: document.querySelector(".branch-summary-heading")
        ?.textContent,
      branchIcon: document
        .querySelector(".branch-summary-heading [role='img']")
        ?.getAttribute("aria-label"),
      branchOpen:
        document.querySelector<HTMLDetailsElement>(".branch-summary")?.open,
      completedIcon: document.querySelector<HTMLElement>(
        ".plan-task.completed .plan-task-icon"
      )?.title,
      completedOpen:
        document.querySelector<HTMLDetailsElement>(".plan-completed")?.open,
      font: document.documentElement.style.getPropertyValue(
        "--mischief-mono-font"
      ),
      historicalPlanOpen:
        document.querySelector<HTMLDetailsElement>(".completed-plan")?.open,
      plan: document.querySelector("#plan-body")?.textContent,
      planProcessing: document.querySelector(
        '.plan-task-indicator[aria-label="In progress"]'
      ),
      steering: document
        .querySelector("#steering")
        ?.textContent?.includes("Keep the controls small"),
      summaryOverlay: document.querySelector(".thread-operation-overlay")
        ?.textContent,
      threadContentInert: document
        .querySelector("#thread-content")
        ?.hasAttribute("inert"),
      title: document.querySelector("#thread-title")?.textContent,
    }).toStrictEqual({
      branchBody: "Preserve the adapter decision.",
      branchHeading: "Branch summary",
      branchIcon: "Branch summary",
      branchOpen: false,
      completedIcon: "Completed",
      completedOpen: false,
      font: "Test Mono",
      historicalPlanOpen: false,
      plan: "1 completedInspect the viewRefactor the viewTest the view",
      planProcessing: testValue<unknown>(expect.any(HTMLElement)),
      steering: true,
      summaryOverlay: "Generating branch summary…",
      threadContentInert: true,
      title: "React refactor",
    });

    const sendSteering = document.querySelector<HTMLButtonElement>(
      '[aria-label="Send steering message immediately"]'
    );
    const clearPlan = document.querySelector<HTMLButtonElement>("#clear-plan");
    if (!sendSteering || !clearPlan) {
      throw new Error("Missing Thread controls");
    }
    act(() => {
      sendSteering.click();
    });
    act(() => {
      clearPlan.click();
    });

    expect(postMessage).toHaveBeenCalledWith({
      id: "steer-1",
      type: "sendSteering",
    });
    expect(postMessage).toHaveBeenCalledWith({ type: "clearPlan" });

    await unmount();
  });

  test("renders themed elicitation choices and submits a multi-select with custom context", async () => {
    const unmount = await renderApp();
    const state: HostToWebviewMessage = {
      font: "Test Mono",
      projects: projectsFixture({ projects: [], ungrouped: [] }),
      threads: {
        selected: {
          agentId: "magpi-acp",
          commands: [],
          configOptions: [],
          drafts: [],
          id: "thread-1",
          interaction: {
            context: "Test prompt context.",
            fields: [
              {
                label: "Suggested answers",
                name: "choice",
                options: [
                  {
                    description:
                      "Games can trust the roster for the whole round.",
                    name: "Immutable once round starts",
                    value: "immutable",
                  },
                  {
                    description:
                      "Changes remain possible until scoring begins.",
                    name: "Editable until first score",
                    value: "editable",
                  },
                ],
                required: false,
                type: "select",
              },
              {
                label: "Allowed tools",
                name: "tools",
                options: [
                  { name: "Read", value: "read" },
                  { name: "Search", value: "search" },
                ],
                required: false,
                type: "multiselect",
              },
              {
                description: "Add context for the selected suggestion.",
                label: "Custom response",
                name: "other",
                required: false,
                type: "text",
              },
            ],
            id: "ask-1",
            kind: "elicitation",
            message: "Can Team membership change after a round starts?",
          },
          items: [],
          name: "Elicitation",
          status: "waiting",
          steering: [],
          streaming: false,
        },
        threads: [],
        workspace: "/workspace",
      },
      type: "state",
    };
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: state }));
    });

    const choices = [
      ...document.querySelectorAll<HTMLInputElement>(
        '#interaction input[type="radio"]'
      ),
    ];
    const custom = document.querySelector<HTMLDivElement>("#composer");
    const submit = document.querySelector<HTMLButtonElement>("#send");
    const multipleChoices = [
      ...document.querySelectorAll<HTMLInputElement>(
        '#interaction input[type="checkbox"][name="tools"]'
      ),
    ];
    if (
      !custom ||
      !submit ||
      choices.length !== 2 ||
      multipleChoices.length !== 2
    ) {
      throw new Error("Missing elicitation controls");
    }

    expect({
      actionIcons: document.querySelectorAll(
        ".interaction-actions .interaction-action-icon"
      ).length,
      blocked: document.querySelector("#thread-content")?.hasAttribute("inert"),
      bottomAligned:
        document.querySelector("#thread-content.answering") !== null,
      cancelIsDanger:
        document.querySelector(".interaction-actions .action.danger") !== null,
      context: document.querySelector(".interaction-context")?.textContent,
      descriptions: [...document.querySelectorAll(".interaction-choice")].map(
        (choice) => choice.textContent
      ),
      extraTextarea: document.querySelector("#interaction textarea") !== null,
      icon: document.querySelector(".interaction-heading .lucide"),
      inline:
        document.querySelector(
          ".thread-elicitation .inline-interaction-question"
        ) !== null,
      question: document.querySelector(".interaction-question")?.textContent,
      tooltips: [
        ...document.querySelectorAll<HTMLButtonElement>("#interaction button"),
      ].map((button) => button.title),
    }).toStrictEqual({
      actionIcons: 1,
      blocked: false,
      bottomAligned: true,
      cancelIsDanger: true,
      context: "ContextTest prompt context.",
      descriptions: [
        "Immutable once round startsGames can trust the roster for the whole round.",
        "Editable until first scoreChanges remain possible until scoring begins.",
        "Read",
        "Search",
      ],
      extraTextarea: false,
      icon: testValue<unknown>(expect.any(SVGElement)),
      inline: true,
      question: "Can Team membership change after a round starts?",
      tooltips: ["Cancel"],
    });

    postMessage.mockClear();
    act(() => {
      choices[0]?.click();
      multipleChoices[0]?.click();
      multipleChoices[1]?.click();
    });
    setComposerText(custom, "Allow admins to correct mistakes.");
    act(() => {
      submit.click();
    });

    expect(postMessage).toHaveBeenCalledWith({
      id: "ask-1",
      response: {
        action: "accept",
        values: {
          choice: "immutable",
          other: "Allow admins to correct mistakes.",
          tools: ["read", "search"],
        },
      },
      type: "respond",
    });
    postMessage.mockClear();
    act(() => {
      document
        .querySelector<HTMLButtonElement>('#interaction button[title="Cancel"]')
        ?.click();
    });
    expect(postMessage).toHaveBeenCalledExactlyOnceWith({ type: "cancel" });
    await unmount();
  });

  test("turns numbered ask-user options into selectable choices", async () => {
    const unmount = await renderApp();
    const state: HostToWebviewMessage = {
      font: "Test Mono",
      projects: projectsFixture({ projects: [], ungrouped: [] }),
      threads: {
        selected: {
          agentId: "magpi-acp",
          commands: [],
          configOptions: [],
          drafts: [],
          id: "thread-1",
          interaction: {
            fields: [
              {
                description: "Type your selection(s)...",
                label: "Answer",
                name: "answer",
                required: true,
                type: "text",
              },
            ],
            id: "ask-2",
            kind: "elicitation",
            message: [
              "Which detail should I polish next? Select any that apply.",
              "",
              "Options (select one or more):",
              "1. Typography — Theme the text.",
              "2. Spacing — Fit more choices.",
              "3. Buttons — Move actions right.",
            ].join("\n"),
          },
          items: [],
          name: "Elicitation",
          status: "waiting",
          steering: [],
          streaming: false,
        },
        threads: [],
        workspace: "/workspace",
      },
      type: "state",
    };
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: state }));
    });

    const choices = [
      ...document.querySelectorAll<HTMLInputElement>(
        '#interaction input[type="checkbox"][name="__mischief_options"]'
      ),
    ];
    const custom = document.querySelector<HTMLDivElement>("#composer");
    const submit = document.querySelector<HTMLButtonElement>("#send");
    if (choices.length !== 3 || !custom || !submit) {
      throw new Error("Missing selectable ask-user options");
    }
    expect({
      choices: [...document.querySelectorAll(".interaction-choice-title")].map(
        (choice) => choice.textContent
      ),
      extraTextarea: document.querySelector("#interaction textarea") !== null,
      question: document.querySelector(
        ".thread-elicitation .interaction-question"
      )?.textContent,
    }).toStrictEqual({
      choices: ["Typography", "Spacing", "Buttons"],
      extraTextarea: false,
      question: "Which detail should I polish next? Select any that apply.",
    });

    postMessage.mockClear();
    act(() => {
      submit.click();
    });
    expect(postMessage).not.toHaveBeenCalled();
    expect(
      document.querySelector('.interaction-validation[role="alert"]')
    ).not.toBeNull();
    act(() => {
      choices[0]?.click();
      choices[2]?.click();
    });
    setComposerText(custom, "More contrast");
    act(() => {
      custom.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "Enter" })
      );
    });
    expect(postMessage).toHaveBeenCalledWith({
      id: "ask-2",
      response: {
        action: "accept",
        values: { answer: "Typography, Buttons, More contrast" },
      },
      type: "respond",
    });
    await unmount();
  });
});
