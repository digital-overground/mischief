import { readFileSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import { pathToFileURL } from "node:url";

import { describe, expect, test, vi } from "vitest";

import type { AgentStatus } from "./agents/service";
import { exec } from "./exec";
import { isNonEmpty } from "./present";
import { projectsFixture } from "./projects/projects-fixture";
import { projectSetupInputs, setupCommandHash } from "./projects/setup";
import { todoExtensionEnabled } from "./setup";
import { testValue } from "./test-value";
import { MischiefView } from "./view";
import {
  readWorkspaceSettings,
  updateWorkspaceSetting,
} from "./workspace-settings";

const deferred = (): { promise: Promise<void>; resolve: () => void } => {
  let resolver: (() => void) | undefined;
  // oxlint-disable-next-line promise/avoid-new
  const promise = new Promise<void>((resolve) => {
    resolver = resolve;
  });
  return { promise, resolve: () => resolver?.() };
};

const vscode = vi.hoisted(() => ({
  activeTextEditor: undefined as unknown,
  assignWorkspaceColors: true,
  createQuickPick: vi.fn<() => unknown>(),
  createTerminal: vi.fn<() => unknown>(),
  executeCommand: vi.fn<() => Promise<void>>(async () => {
    await Promise.resolve();
  }),
  findFiles: vi.fn<(...args: unknown[]) => Promise<{ fsPath: string }[]>>(),
  openExternal: vi.fn<() => Promise<boolean>>(async () => {
    await Promise.resolve();
    return true;
  }),
  range: vi.fn<
    (
      startLine: number,
      startCharacter: number,
      endLine: number,
      endCharacter: number
    ) => {
      end: { character: number; line: number };
      start: { character: number; line: number };
    }
  >((startLine, startCharacter, endLine, endCharacter) => ({
    end: { character: endCharacter, line: endLine },
    start: { character: startCharacter, line: startLine },
  })),
  relativePattern: vi.fn<() => object>(() => ({})),
  showErrorMessage: vi.fn<() => Promise<void>>(async () => {
    await Promise.resolve();
  }),
  showInformationMessage: vi.fn<(...args: unknown[]) => Promise<unknown>>(
    async () => {
      await Promise.resolve();
    }
  ),
  showInputBox: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  showQuickPick: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  showTextDocument: vi.fn<() => Promise<void>>(async () => {
    await Promise.resolve();
  }),
  showWarningMessage: vi.fn<() => Promise<void>>(async () => {
    await Promise.resolve();
  }),
  updateConfiguration: vi.fn<
    (key: string, value: unknown, target: number) => Promise<void>
  >(async () => {
    await Promise.resolve();
  }),
  withProgress: vi.fn<
    (_options: unknown, task: () => Promise<unknown>) => Promise<unknown>
  >(async (_options, task) => await task()),
}));

vi.mock(import("vscode"), () =>
  testValue<never>({
    ConfigurationTarget: { Global: 1, Workspace: 2 },
    ProgressLocation: { Notification: 1 },
    QuickPickItemKind: { Separator: -1 },
    Range: vscode.range,
    RelativePattern: vscode.relativePattern,
    ThemeIcon: class ThemeIcon {
      readonly id: string;

      constructor(id: string) {
        this.id = id;
      }
    },
    Uri: {
      file: (fsPath: string) => ({ fsPath }),
      joinPath: (base: { fsPath: string }, ...parts: string[]) => ({
        fsPath: path.join(base.fsPath, ...parts),
      }),
      parse: (value: string) => ({ value }),
    },
    commands: { executeCommand: vscode.executeCommand },
    env: { openExternal: vscode.openExternal },
    extensions: { all: [] },
    window: {
      get activeTextEditor() {
        return vscode.activeTextEditor;
      },
      createQuickPick: vscode.createQuickPick,
      createTerminal: vscode.createTerminal,
      showErrorMessage: vscode.showErrorMessage,
      showInformationMessage: vscode.showInformationMessage,
      showInputBox: vscode.showInputBox,
      showQuickPick: vscode.showQuickPick,
      showTextDocument: vscode.showTextDocument,
      showWarningMessage: vscode.showWarningMessage,
      withProgress: vscode.withProgress,
    },
    workspace: {
      findFiles: vscode.findFiles,
      getConfiguration: () => ({
        get: (key: string) =>
          key === "assignWorkspaceColors" ? vscode.assignWorkspaceColors : "",
        inspect: () => ({}),
        update: vscode.updateConfiguration,
      }),
    },
  })
);

const profileDatabase = () => ({
  onChange: vi.fn<() => void>(),
  snapshot: () => ({ workspaces: [] }),
});

describe("view provider", () => {
  test("does not create a Workspace when Project setup is dismissed", async () => {
    const root = await mkdtemp(
      path.join(os.tmpdir(), "mischief-cancel-setup-")
    );
    try {
      await exec("git", ["-C", root, "init"]);
      const { hashes } = await projectSetupInputs(root);
      const saved = {
        approvedCommandHash: setupCommandHash("pnpm install"),
        command: "pnpm install",
        inputHashes: hashes,
      };
      await updateWorkspaceSetting(root, "mischief.projectSetup", saved);
      await updateWorkspaceSetting(root, "mischief.copyIgnoredItems", []);
      const createWorkspace = vi.fn<() => Promise<string>>(() => {
        throw new Error("Workspace creation must not start");
      });
      const provider = new MischiefView(
        testValue<never>({
          createWorkspace,
          open: async () =>
            await Promise.resolve(
              projectsFixture({ projects: [], ungrouped: [] })
            ),
          refresh: async () =>
            await Promise.resolve(
              projectsFixture({ projects: [], ungrouped: [] })
            ),
        }),
        testValue<never>({
          onChange: vi.fn<() => void>(),
          snapshot: () => ({ threads: [] }),
        }),
        testValue<never>({ fsPath: process.cwd() }),
        testValue<never>({
          get: (_key: string, fallback: unknown) => fallback,
        }),
        testValue<never>(profileDatabase())
      );
      let receive: ((message: unknown) => void) | undefined;
      let shows = 0;
      vscode.showInputBox.mockReset().mockResolvedValue("cancelled");
      await provider.resolveWebviewView(
        testValue<never>({
          onDidDispose: vi.fn<() => void>(),
          webview: {
            asWebviewUri: (uri: { fsPath: string }) => ({
              toString: () => `webview:${uri.fsPath}`,
            }),
            cspSource: "webview-csp",
            html: "",
            onDidReceiveMessage: (listener: (message: unknown) => void) => {
              receive = listener;
            },
            options: {},
            postMessage: (message: { type: string }) => {
              if (message.type === "showProjectSetup") {
                shows += 1;
                receive?.({ project: root, type: "dismissProjectSetup" });
              }
            },
          },
        })
      );
      await provider.newWorkspace(root);
      expect(createWorkspace).not.toHaveBeenCalled();
      expect(shows).toBe(1);
      await expect(readWorkspaceSettings(root)).resolves.toMatchObject({
        settings: {
          "mischief.copyIgnoredItems": [],
          "mischief.projectSetup": saved,
        },
      });
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  test.each(["unchanged", "removed ignored file", "changed setup input"])(
    "revalidates Project defaults before saving (%s)",
    async (scenario) => {
      const root = await realpath(
        await mkdtemp(path.join(os.tmpdir(), "mischief-project-defaults-"))
      );
      try {
        await exec("git", ["-C", root, "init"]);
        await writeFile(path.join(root, ".gitignore"), "notes.txt\n");
        const ignored = path.join(root, "notes.txt");
        await writeFile(ignored, "Local notes");
        vscode.showErrorMessage.mockClear();
        const postMessage = vi.fn<(message: unknown) => void>();
        const current = {
          ahead: 0,
          behind: 0,
          changes: 0,
          current: true,
          linked: true,
          name: "project",
          path: root,
        };
        let receive: ((message: unknown) => void) | undefined;
        const provider = new MischiefView(
          testValue<never>({
            open: async () =>
              await Promise.resolve(
                projectsFixture({
                  projects: [{ root, workspaces: [current] }],
                  ungrouped: [],
                })
              ),
          }),
          testValue<never>({
            onChange: vi.fn<() => void>(),
            openWorkspace: vi.fn<() => Promise<void>>(async () => {
              await Promise.resolve();
            }),
            snapshot: () => ({ threads: [] }),
          }),
          testValue<never>({ fsPath: process.cwd() }),
          testValue<never>({
            get: (_key: string, fallback: unknown) => fallback,
          }),
          testValue<never>(profileDatabase())
        );
        await provider.initialize(root);
        await provider.resolveWebviewView(
          testValue<never>({
            onDidDispose: vi.fn<() => void>(),
            webview: {
              asWebviewUri: (uri: { fsPath: string }) => ({
                toString: () => `webview:${uri.fsPath}`,
              }),
              cspSource: "webview-csp",
              html: "",
              onDidReceiveMessage: (listener: (message: unknown) => void) => {
                receive = listener;
              },
              options: {},
              postMessage,
            },
          })
        );
        receive?.({ path: root, type: "projectSetup" });
        await vi.waitFor(() => {
          expect(postMessage).toHaveBeenCalledWith(
            expect.objectContaining({
              entries: ["notes.txt"],
              type: "showProjectSetup",
            })
          );
        });
        const { hashes } = await projectSetupInputs(root);
        if (scenario === "removed ignored file") {
          await rm(ignored);
        } else if (scenario === "changed setup input") {
          await writeFile(path.join(root, "package.json"), "{}");
        }
        receive?.({
          command: "pnpm install",
          project: root,
          selected: ["notes.txt"],
          type: "saveProjectSetup",
        });
        const expected =
          scenario === "unchanged"
            ? {
                errors: [],
                settings: {
                  "mischief.copyIgnoredItems": ["notes.txt"],
                  "mischief.projectSetup": {
                    approvedCommandHash: setupCommandHash("pnpm install"),
                    command: "pnpm install",
                    inputHashes: hashes,
                  },
                },
              }
            : {
                errors: [
                  [
                    "Mischief: Project inputs changed while reviewing; reopen Project Settings",
                  ],
                ],
                settings: {},
              };
        await vi.waitFor(async () => {
          const { settings } = await readWorkspaceSettings(root);
          expect({
            errors: vscode.showErrorMessage.mock.calls,
            settings,
          }).toStrictEqual(expected);
        });
      } finally {
        await rm(root, { force: true, recursive: true });
      }
    }
  );

  test("uses Project defaults without saving new Workspace overrides", async () => {
    const parent = await mkdtemp(path.join(os.tmpdir(), "mischief-picker-"));
    const root = path.join(parent, "project");
    try {
      await mkdir(root);
      await exec("git", ["-C", root, "init"]);
      await writeFile(
        path.join(root, ".gitignore"),
        ".env\n.env.production\n.envrc\n.envrc.local\n*.xcconfig\nnotes.txt\ncache/\n"
      );
      await Promise.all(
        [
          ".env",
          ".env.production",
          ".envrc",
          ".envrc.local",
          "Debug.xcconfig",
          "notes.txt",
        ].map(async (name) => {
          await writeFile(path.join(root, name), "secret");
        })
      );
      await mkdir(path.join(root, "cache"));
      await writeFile(path.join(root, "cache", "data"), "cache");
      const { hashes } = await projectSetupInputs(root);
      const defaults = {
        approvedCommandHash: setupCommandHash("pnpm install"),
        command: "pnpm install",
        inputHashes: hashes,
      };
      await updateWorkspaceSetting(root, "mischief.copyIgnoredItems", [
        "cache/",
      ]);
      await updateWorkspaceSetting(root, "mischief.projectSetup", defaults);
      const workspaces = [
        path.join(parent, "first"),
        path.join(parent, "second"),
        path.join(parent, "third"),
      ];
      const snapshot = projectsFixture({
        projects: [{ name: "project", root, workspaces: [] }],
        ungrouped: [],
      });
      vscode.assignWorkspaceColors = false;
      vscode.showInputBox.mockReset().mockResolvedValue("new");
      let receive: ((message: unknown) => void) | undefined;
      const posted: unknown[] = [];
      const starts: unknown[] = [];
      const provider = new MischiefView(
        testValue<never>({
          createWorkspace: async () => {
            const next = workspaces.shift();
            if (next === undefined) {
              throw new Error("No worktree path");
            }
            await mkdir(next);
            return next;
          },
          open: async () => await Promise.resolve(snapshot),
          refresh: async () => await Promise.resolve(snapshot),
        }),
        testValue<never>({
          onChange: vi.fn<() => void>(),
          snapshot: () => ({ threads: [] }),
        }),
        testValue<never>({ fsPath: process.cwd() }),
        testValue<never>({
          get: (_key: string, fallback: unknown) => fallback,
          update: async (key: string, value: unknown) => {
            await Promise.resolve();
            if (key === "mischief.startWorkspaces") {
              starts.push(value);
            }
          },
        }),
        testValue<never>(profileDatabase())
      );
      await provider.initialize(root);
      await provider.resolveWebviewView(
        testValue<never>({
          onDidDispose: vi.fn<() => void>(),
          webview: {
            asWebviewUri: (uri: { fsPath: string }) => ({
              toString: () => `webview:${uri.fsPath}`,
            }),
            cspSource: "webview-csp",
            html: "",
            onDidReceiveMessage: (listener: (message: unknown) => void) => {
              receive = listener;
            },
            options: {},
            postMessage: (message: { type: string }) => {
              if (message.type === "showProjectSetup") {
                posted.push(message);
                receive?.({
                  command: posted.length === 1 ? "echo local" : "pnpm install",
                  project: root,
                  selected: posted.length === 1 ? ["notes.txt"] : ["cache/"],
                  type: "saveProjectSetup",
                });
              }
            },
          },
        })
      );
      await provider.newWorkspace(root);
      await provider.newWorkspace(root);
      expect(starts[0]).toStrictEqual([
        {
          path: path.join(parent, "first"),
          setupCommand: "echo local",
          setupInputs: hashes,
        },
      ]);
      await writeFile(
        path.join(root, ".gitignore"),
        ".env\n.env.production\n.envrc\n.envrc.local\n*.xcconfig\nnotes.txt\ncache/\n# changed\n"
      );
      await provider.newWorkspace(root);
      const workspacePreview = {
        branch: "new",
        path: path.join(
          path.dirname(await realpath(root)),
          "worktrees",
          "project-new"
        ),
      };
      expect(posted).toStrictEqual([
        {
          command: "pnpm install",
          creating: true,
          entries: [
            ".env",
            ".env.production",
            ".envrc",
            ".envrc.local",
            "Debug.xcconfig",
            "notes.txt",
            "cache/",
          ],
          project: root,
          review: false,
          selected: ["cache/"],
          suggestions: [],
          type: "showProjectSetup",
          workspace: workspacePreview,
        },
        {
          command: "pnpm install",
          creating: true,
          entries: [
            ".env",
            ".env.production",
            ".envrc",
            ".envrc.local",
            "Debug.xcconfig",
            "notes.txt",
            "cache/",
          ],
          project: root,
          review: false,
          selected: ["cache/"],
          suggestions: [],
          type: "showProjectSetup",
          workspace: workspacePreview,
        },
        {
          command: "pnpm install",
          creating: true,
          entries: [
            ".env",
            ".env.production",
            ".envrc",
            ".envrc.local",
            "Debug.xcconfig",
            "notes.txt",
            "cache/",
          ],
          project: root,
          review: true,
          selected: ["cache/"],
          suggestions: [],
          type: "showProjectSetup",
          workspace: workspacePreview,
        },
      ]);
      await expect(
        readFile(path.join(parent, "first", "notes.txt"), "utf-8")
      ).resolves.toBe("secret");
      const { settings } = await readWorkspaceSettings(root);
      expect(settings["mischief.projectSetup"]).toStrictEqual(defaults);
      expect(settings["mischief.copyIgnoredItems"]).toStrictEqual(["cache/"]);
    } finally {
      await rm(parent, { force: true, recursive: true });
    }
  });

  test("stages the current selection, or creates a Thread first, without sending", async () => {
    const events: string[] = [];
    const threads = {
      newThread: vi.fn<() => Promise<void>>(async () => {
        await Promise.resolve();
        events.push("new");
      }),
      onChange: vi.fn<() => void>(),
      preferredAgentId: () => "magpi-acp",
      snapshot: () => ({ workspace: "/workspace" }),
      stageDraft: vi.fn<(text: string) => void>((text) => {
        events.push(`draft:${text}`);
      }),
    };
    const provider = new MischiefView(
      testValue<never>({}),
      testValue<never>(threads),
      testValue<never>({ fsPath: process.cwd() }),
      testValue<never>({}),
      testValue<never>(profileDatabase())
    );
    vscode.activeTextEditor = {
      document: {
        getText: () => "const answer = 42;\n",
        languageId: "typescript",
        uri: { fsPath: "/workspace/src/example.ts", scheme: "git" },
      },
      selection: {
        end: { character: 0, line: 3 },
        isEmpty: false,
        start: { line: 1 },
      },
    };
    try {
      await provider.stageEditorSelection("current");
      expect(threads.newThread).not.toHaveBeenCalled();
      expect(threads.stageDraft).toHaveBeenCalledWith(
        "Discuss this selection in @src/example.ts lines 2-3.\n\n```typescript\nconst answer = 42;\n\n```"
      );
      events.length = 0;
      await provider.stageEditorSelection("new");
      expect(events[0]).toBe("new");
      expect(events[1]).toContain("draft:");

      vscode.activeTextEditor = {
        document: {
          getText: () => "outside",
          languageId: "plaintext",
          uri: { fsPath: "/elsewhere/example.ts", scheme: "file" },
        },
        selection: {
          end: { character: 0, line: 3 },
          isEmpty: false,
          start: { line: 1 },
        },
      };
      threads.stageDraft.mockClear();
      threads.newThread.mockClear();
      await provider.stageEditorSelection("new");
      expect([
        threads.stageDraft.mock.calls,
        threads.newThread.mock.calls,
      ]).toStrictEqual([[], []]);
    } finally {
      vscode.activeTextEditor = undefined;
    }
  });

  test("focuses Mischief and starts a Thread in a newly created Workspace", async () => {
    vscode.executeCommand.mockClear();
    const folder = process.cwd();
    let active: string | undefined;
    let pending = [{ path: folder }];
    const projects = {
      open: vi.fn<() => Promise<unknown>>(async () => {
        await Promise.resolve();
        return projectsFixture({
          projects: [],
          ungrouped: [
            {
              ahead: 0,
              behind: 0,
              changes: 0,
              current: true,
              linked: false,
              name: "workspace",
              path: folder,
            },
          ],
        });
      }),
    };
    const threads = {
      newThread: vi.fn<() => Promise<void>>(async () => {
        await Promise.resolve();
      }),
      onChange: vi.fn<() => void>(),
      openWorkspace: vi.fn<(workspace: string) => Promise<void>>(
        async (workspace) => {
          await Promise.resolve();
          active = workspace;
        }
      ),
      preferredAgentId: () => "magpi-acp",
      prompt: vi.fn<() => Promise<void>>(async () => {
        await Promise.resolve();
      }),
      snapshot: () => ({
        threads: [],
        ...(isNonEmpty(active) ? { workspace: active } : {}),
      }),
    };
    const storage = {
      get: () => pending,
      update: vi.fn<(_key: string, value: unknown) => Promise<void>>(
        async (_key, value) => {
          await Promise.resolve();
          pending = testValue<typeof pending>(value);
        }
      ),
    };
    const provider = new MischiefView(
      testValue<never>(projects),
      testValue<never>(threads),
      testValue<never>({ fsPath: process.cwd() }),
      testValue<never>(storage),
      testValue<never>(profileDatabase())
    );

    await provider.initialize(folder);

    expect({
      command: vscode.executeCommand.mock.calls,
      newThreads: threads.newThread.mock.calls.length,
      pending,
      prompts: threads.prompt.mock.calls.length,
    }).toStrictEqual({
      command: [["workbench.view.extension.mischief"]],
      newThreads: 1,
      pending: [],
      prompts: 0,
    });
  });

  test("consumes a seeded Workspace start before focusing and prompting one Thread", async () => {
    const folder = process.cwd();
    const prompt =
      "start planning work on GitHub issue #123. Read it with gh issue view https://example.test/123 --comments.  return to the user once you've read the issue and give them a summary of the item";
    const events: string[] = [];
    const promptFinished = deferred();
    const promptStarted = deferred();
    let pending = [{ path: folder, prompt }];
    vscode.executeCommand.mockImplementation(async () => {
      await Promise.resolve();
      events.push("focus");
    });
    const threads = {
      newThread: vi.fn<() => Promise<void>>(async () => {
        await Promise.resolve();
        events.push("newThread");
      }),
      onChange: vi.fn<() => void>(),
      openWorkspace: vi.fn<() => Promise<void>>(async () => {
        await Promise.resolve();
      }),
      preferredAgentId: () => "magpi-acp",
      prompt: vi.fn<(text: string) => Promise<void>>(async (text) => {
        events.push(`prompt:${text}`);
        promptStarted.resolve();
        await promptFinished.promise;
      }),
      snapshot: () => ({ threads: [] }),
    };
    const provider = new MischiefView(
      testValue<never>({
        open: async () => {
          await Promise.resolve();
          return projectsFixture({
            projects: [],
            ungrouped: [
              {
                ahead: 0,
                behind: 0,
                changes: 0,
                current: true,
                linked: false,
                name: "workspace",
                path: folder,
              },
            ],
          });
        },
      }),
      testValue<never>(threads),
      testValue<never>({ fsPath: process.cwd() }),
      testValue<never>({
        get: () => pending,
        update: vi.fn<(_key: string, value: unknown) => Promise<void>>(
          async (_key, value) => {
            await Promise.resolve();
            pending = testValue<typeof pending>(value);
            events.push("remove");
          }
        ),
      }),
      testValue<never>(profileDatabase())
    );

    const initialization = provider.initialize(folder);
    await promptStarted.promise;
    const initialized = await Promise.race([
      initialization.then(() => true),
      setImmediate(false),
    ]);
    promptFinished.resolve();
    await initialization;

    expect({
      events,
      initialized,
      pending,
      prompts: threads.prompt.mock.calls,
    }).toStrictEqual({
      events: ["remove", "focus", "newThread", `prompt:${prompt}`],
      initialized: true,
      pending: [],
      prompts: [[prompt]],
    });

    await provider.initialize(folder);

    expect({ events, prompts: threads.prompt.mock.calls }).toStrictEqual({
      events: ["remove", "focus", "newThread", `prompt:${prompt}`],
      prompts: [[prompt]],
    });
    vscode.executeCommand.mockReset();
  });

  test("runs a reviewed command only when the Project inputs are unchanged", async () => {
    const parent = await realpath(
      await mkdtemp(path.join(os.tmpdir(), "mischief-terminal-"))
    );
    const root = path.join(parent, "project");
    const workspace = path.join(parent, "worktree");
    try {
      await mkdir(root);
      await mkdir(workspace);
      await exec("git", ["-C", root, "init"]);
      const command = "pnpm install";
      const { hashes } = await projectSetupInputs(root);
      await updateWorkspaceSetting(root, "mischief.projectSetup", {
        approvedCommandHash: setupCommandHash(command),
        command,
        inputHashes: hashes,
      });
      const terminal = {
        sendText: vi.fn<() => void>(),
        show: vi.fn<() => void>(),
      };
      vscode.createTerminal.mockReset().mockReturnValue(terminal);
      vscode.showWarningMessage.mockClear();
      let pending = [
        { path: workspace, setupCommand: command, setupInputs: hashes },
      ];
      const provider = new MischiefView(
        testValue<never>({
          open: async () =>
            await Promise.resolve(
              projectsFixture({
                projects: [
                  {
                    name: "project",
                    root,
                    workspaces: [
                      {
                        ahead: 0,
                        behind: 0,
                        changes: 0,
                        current: true,
                        linked: true,
                        name: "worktree",
                        path: workspace,
                      },
                    ],
                  },
                ],
                ungrouped: [],
              })
            ),
        }),
        testValue<never>({
          newThread: vi.fn<() => Promise<void>>(async () => {
            await Promise.resolve();
          }),
          onChange: vi.fn<() => void>(),
          openWorkspace: vi.fn<() => Promise<void>>(async () => {
            await Promise.resolve();
          }),
          preferredAgentId: () => "magpi-acp",
          snapshot: () => ({ threads: [] }),
        }),
        testValue<never>({ fsPath: process.cwd() }),
        testValue<never>({
          get: (key: string, fallback: unknown) =>
            key === "mischief.startWorkspaces" ? pending : fallback,
          update: async (key: string, value: unknown) => {
            await Promise.resolve();
            if (key === "mischief.startWorkspaces") {
              pending = testValue<typeof pending>(value);
            }
          },
        }),
        testValue<never>(profileDatabase())
      );
      await provider.initialize(workspace);
      expect({
        pending,
        warnings: vscode.showWarningMessage.mock.calls,
      }).toStrictEqual({ pending: [], warnings: [] });
      expect(vscode.createTerminal).toHaveBeenCalledWith({
        cwd: workspace,
        name: "Mischief Project setup",
      });
      expect(terminal.sendText).toHaveBeenCalledExactlyOnceWith(command, true);
      expect(terminal.show).toHaveBeenCalledOnce();
      await provider.initialize(workspace);
      await writeFile(path.join(root, ".gitignore"), "changed\n");
      pending = [
        { path: workspace, setupCommand: "echo altered", setupInputs: hashes },
      ];
      await provider.initialize(workspace);
      expect(terminal.sendText).toHaveBeenCalledOnce();
    } finally {
      vscode.createTerminal.mockReset();
      await rm(parent, { force: true, recursive: true });
    }
  });

  test("lists Project issues and opens one externally without closing the picker", async () => {
    const parent = await mkdtemp(path.join(os.tmpdir(), "mischief-issues-"));
    const root = path.join(parent, "project");
    try {
      await mkdir(root);
      await exec("git", ["-C", root, "init"]);
      vscode.showQuickPick
        .mockReset()
        .mockResolvedValueOnce({ label: "GitHub", provider: "github" });
      let receive: ((message: unknown) => void) | undefined;
      let accept: (() => void) | undefined;
      let hidden: (() => void) | undefined;
      let triggerButton:
        | ((event: { item: { issue: unknown } }) => Promise<void>)
        | undefined;
      const picker = {
        activeItems: [],
        dispose: vi.fn<() => void>(),
        hide: vi.fn<() => void>(() => hidden?.()),
        items: testValue<
          { buttons?: unknown[]; issue: unknown; label: string }[]
        >([]),
        onDidAccept: vi.fn<(listener: () => void) => { dispose: () => void }>(
          (listener) => {
            accept = listener;
            return { dispose: vi.fn<() => void>() };
          }
        ),
        onDidHide: vi.fn<(listener: () => void) => { dispose: () => void }>(
          (listener) => {
            hidden = listener;
            return { dispose: vi.fn<() => void>() };
          }
        ),
        onDidTriggerItemButton: vi.fn<
          (
            listener: (event: { item: { issue: unknown } }) => Promise<void>
          ) => {
            dispose: () => void;
          }
        >((listener) => {
          triggerButton = listener;
          return { dispose: vi.fn<() => void>() };
        }),
        selectedItems: testValue<{ issue: unknown }[]>([]),
        show: vi.fn<() => void>(),
        title: "",
      };
      let sourceAccept: (() => void) | undefined;
      let sourceHidden: (() => void) | undefined;
      const sourcePicker = {
        activeItems: testValue<
          { branch?: { current: boolean; name: string } }[]
        >([]),
        dispose: vi.fn<() => void>(),
        hide: vi.fn<() => void>(() => sourceHidden?.()),
        items: testValue<
          {
            branch?: { current: boolean; name: string };
            description?: string;
            kind?: number;
            label: string;
          }[]
        >([]),
        onDidAccept: vi.fn<(listener: () => void) => { dispose: () => void }>(
          (listener) => {
            sourceAccept = listener;
            return { dispose: vi.fn<() => void>() };
          }
        ),
        onDidHide: vi.fn<(listener: () => void) => { dispose: () => void }>(
          (listener) => {
            sourceHidden = listener;
            return { dispose: vi.fn<() => void>() };
          }
        ),
        selectedItems: testValue<
          { branch?: { current: boolean; name: string } }[]
        >([]),
        show: vi.fn<() => void>(),
        title: "",
      };
      vscode.assignWorkspaceColors = false;
      vscode.createQuickPick
        .mockReset()
        .mockReturnValueOnce(picker)
        .mockReturnValueOnce(sourcePicker);
      vscode.executeCommand.mockClear();
      vscode.openExternal.mockClear();
      vscode.showErrorMessage.mockClear();
      vscode.showInputBox
        .mockReset()
        .mockResolvedValueOnce("atomicobject/gilligan-golf")
        .mockResolvedValueOnce("Edited Name");
      const createWorkspace = vi.fn<() => Promise<string>>(async () => {
        await Promise.resolve();
        return "/worktree";
      });
      const sourceBranches = vi.fn<() => Promise<unknown[]>>(async () => {
        await Promise.resolve();
        return [
          {
            ahead: 2,
            behind: 1,
            current: true,
            name: "main",
            remoteOnly: false,
          },
          { current: false, name: "alpha", remoteOnly: false },
          { current: false, name: "origin/release", remoteOnly: true },
        ];
      });
      const snapshot = projectsFixture({
        projects: [
          {
            name: "project",
            root,
            workspaces: [
              {
                ahead: 0,
                behind: 0,
                changes: 0,
                current: false,
                linked: true,
                name: "worktree",
                path: "/worktree",
              },
            ],
          },
        ],
        ungrouped: [],
      });
      const listOpenIssues = vi.fn<
        (
          root: string,
          chooseRepository: (
            defaultRepository: string
          ) => Promise<string | undefined>
        ) => Promise<unknown[] | undefined>
      >(async (_root, chooseRepository) => {
        const repository = await chooseRepository(
          "Golf-With-GIlligan/gilligan-mono"
        );
        return isNonEmpty(repository)
          ? [
              {
                number: 6,
                title: "First issue",
                url: "https://example.test/6",
              },
              {
                number: 9,
                title: "Second issue",
                url: "https://example.test/9",
              },
            ]
          : undefined;
      });
      const projects = {
        createWorkspace,
        listOpenIssues,
        open: vi.fn<() => Promise<unknown>>(async () => {
          await Promise.resolve();
          return projectsFixture({
            projects: [{ name: "project", root, workspaces: [] }],
            ungrouped: [],
          });
        }),
        refresh: vi.fn<() => Promise<unknown>>(async () => {
          await Promise.resolve();
          return snapshot;
        }),
        sourceBranches,
      };
      const storage = {
        get: (_key: string, fallback: unknown) => fallback,
        update: vi.fn<() => Promise<void>>(async () => {
          await Promise.resolve();
        }),
      };
      const provider = new MischiefView(
        testValue<never>(projects),
        testValue<never>({
          onChange: vi.fn<() => void>(),
          snapshot: () => ({ threads: [] }),
        }),
        testValue<never>({ fsPath: process.cwd() }),
        testValue<never>(storage),
        testValue<never>(profileDatabase())
      );
      await provider.initialize(root);
      await provider.resolveWebviewView(
        testValue<never>({
          onDidDispose: vi.fn<() => void>(),
          webview: {
            asWebviewUri: (uri: { fsPath: string }) => ({
              toString: () => `webview:${uri.fsPath}`,
            }),
            cspSource: "webview-csp",
            html: "",
            onDidReceiveMessage: (listener: (message: unknown) => void) => {
              receive = listener;
            },
            options: {},
            postMessage: (message: { type: string }) => {
              if (message.type === "showProjectSetup") {
                receive?.({
                  command: "",
                  project: root,
                  selected: [],
                  type: "saveProjectSetup",
                });
              }
            },
          },
        })
      );

      receive?.({ path: root, type: "openIssues" });
      await vi.waitFor(() => {
        expect({
          items: picker.items.map((item) => {
            const button = testValue<
              { iconPath: { id: string }; tooltip: string } | undefined
            >(item.buttons?.[0]);
            return {
              button: button && {
                icon: button.iconPath.id,
                tooltip: button.tooltip,
              },
              label: item.label,
            };
          }),
          title: picker.title,
        }).toStrictEqual({
          items: [
            {
              button: { icon: "link-external", tooltip: "Open #6 on GitHub" },
              label: "#6 First issue",
            },
            {
              button: { icon: "link-external", tooltip: "Open #9 on GitHub" },
              label: "#9 Second issue",
            },
          ],
          title: "Open GitHub Issues · project",
        });
      });

      await triggerButton?.({ item: picker.items[1] });
      vscode.openExternal.mockRejectedValueOnce(new Error("blocked"));
      await triggerButton?.({ item: picker.items[0] });

      expect({
        errors: vscode.showErrorMessage.mock.calls,
        hidden: picker.hide.mock.calls.length,
        opened: vscode.openExternal.mock.calls,
        sourceRequests: sourceBranches.mock.calls.length,
      }).toStrictEqual({
        errors: [["Mischief: Could not open #6: blocked"]],
        hidden: 0,
        opened: [
          [{ value: "https://example.test/9" }],
          [{ value: "https://example.test/6" }],
        ],
        sourceRequests: 0,
      });

      picker.selectedItems = [picker.items[1]];
      accept?.();
      await vi.waitFor(() => {
        expect(sourcePicker.show).toHaveBeenCalledOnce();
      });
      sourcePicker.selectedItems = [
        testValue<{ branch: { current: boolean; name: string } }>(
          sourcePicker.items.find(
            (item) => item.branch?.name === "origin/release"
          )
        ),
      ];
      sourceAccept?.();
      await vi.waitFor(() => {
        expect(vscode.executeCommand).toHaveBeenCalledWith(
          "vscode.openFolder",
          { fsPath: "/worktree" },
          { forceNewWindow: true }
        );
      });
      const [repositoryOptions] = testValue<
        [{ prompt: string; title: string; value: string }]
      >(vscode.showInputBox.mock.calls[0]);
      const [nameOptions] = testValue<
        [{ prompt: string; title: string; value: string }]
      >(vscode.showInputBox.mock.calls[1]);

      expect({
        created: createWorkspace.mock.calls,
        hidden: picker.hide.mock.calls.length,
        name: {
          prompt: nameOptions.prompt,
          title: nameOptions.title,
          value: nameOptions.value,
        },
        opened: vscode.executeCommand.mock.calls,
        pending: storage.update.mock.calls,
        repository: {
          prompt: repositoryOptions.prompt,
          title: repositoryOptions.title,
          value: repositoryOptions.value,
        },
        repositoryRequests: listOpenIssues.mock.calls.map(
          ([project]) => project
        ),
        sourceActive: sourcePicker.activeItems.map((item) => item.branch?.name),
        sourceItems: sourcePicker.items.map(({ description, kind, label }) => ({
          ...(isNonEmpty(description) ? { description } : {}),
          ...(kind === undefined ? {} : { kind }),
          label,
        })),
        sourceRequests: sourceBranches.mock.calls,
        sourceTitle: sourcePicker.title,
      }).toStrictEqual({
        created: [[root, "Edited Name", "origin/release"]],
        hidden: 1,
        name: {
          prompt: "Create a linked worktree and branch from origin/release",
          title: "New Workspace for #9",
          value: "issue-9_second-issue",
        },
        opened: [
          [
            "vscode.openFolder",
            { fsPath: "/worktree" },
            { forceNewWindow: true },
          ],
        ],
        pending: [
          [
            "mischief.startWorkspaces",
            [
              {
                path: "/worktree",
                prompt:
                  "start planning work on GitHub issue #9. Read it with gh issue view https://example.test/9 --comments.  return to the user once you've read the issue and give them a summary of the item",
              },
            ],
          ],
        ],
        repository: {
          prompt: "Enter the GitHub issue repository as owner/repo",
          title: "Issue Repository for project",
          value: "Golf-With-GIlligan/gilligan-mono",
        },
        repositoryRequests: [root],
        sourceActive: ["main"],
        sourceItems: [
          { kind: -1, label: "Local" },
          { description: "↑2 ↓1", label: "main" },
          { description: "local only", label: "alpha" },
          { kind: -1, label: "Remote only" },
          { label: "origin/release" },
        ],
        sourceRequests: [[root]],
        sourceTitle: "Source Branch for #9",
      });
      vscode.assignWorkspaceColors = true;
    } finally {
      await rm(parent, { force: true, recursive: true });
    }
  });

  test("starts a Workspace from a Linear issue with a Linear reading prompt", async () => {
    const parent = await mkdtemp(path.join(os.tmpdir(), "mischief-linear-"));
    const root = path.join(parent, "project");
    await mkdir(root);
    await exec("git", ["-C", root, "init"]);
    let receive: ((message: unknown) => void) | undefined;
    let issueAccept: (() => void) | undefined;
    let issueHidden: (() => void) | undefined;
    let branchAccept: (() => void) | undefined;
    let branchHidden: (() => void) | undefined;
    let pending: { path: string; prompt?: string }[] = [];
    const issuePicker = {
      dispose: vi.fn<() => void>(),
      hide: vi.fn<() => void>(() => issueHidden?.()),
      items: testValue<{ issue: unknown; label: string }[]>([]),
      onDidAccept: vi.fn<(listener: () => void) => { dispose: () => void }>(
        (listener) => {
          issueAccept = listener;
          return { dispose: vi.fn<() => void>() };
        }
      ),
      onDidHide: vi.fn<(listener: () => void) => { dispose: () => void }>(
        (listener) => {
          issueHidden = listener;
          return { dispose: vi.fn<() => void>() };
        }
      ),
      onDidTriggerItemButton: vi.fn<
        (listener: (event: { item: { issue: unknown } }) => Promise<void>) => {
          dispose: () => void;
        }
      >(() => ({ dispose: vi.fn<() => void>() })),
      selectedItems: testValue<{ issue: unknown }[]>([]),
      show: vi.fn<() => void>(),
      title: "",
    };
    const branchPicker = {
      dispose: vi.fn<() => void>(),
      hide: vi.fn<() => void>(() => branchHidden?.()),
      items: testValue<
        {
          branch?: { current: boolean; name: string };
          description?: string;
          kind?: number;
          label: string;
        }[]
      >([]),
      onDidAccept: vi.fn<(listener: () => void) => { dispose: () => void }>(
        (listener) => {
          branchAccept = listener;
          return { dispose: vi.fn<() => void>() };
        }
      ),
      onDidHide: vi.fn<(listener: () => void) => { dispose: () => void }>(
        (listener) => {
          branchHidden = listener;
          return { dispose: vi.fn<() => void>() };
        }
      ),
      selectedItems: testValue<
        { branch?: { current: boolean; name: string } }[]
      >([]),
      show: vi.fn<() => void>(),
      title: "",
    };
    const issue = {
      identifier: "MIS-123",
      title: "Linear task",
      url: "https://linear.app/digital-overground/issue/MIS-123",
    };
    const createWorkspace = vi.fn<() => Promise<string>>(async () => {
      await Promise.resolve();
      return "/worktree";
    });
    const projects = {
      createWorkspace,
      listOpenIssues: vi.fn<() => Promise<unknown[]>>(),
      listOpenLinearIssues: vi.fn<() => Promise<unknown[]>>(async () => {
        await Promise.resolve();
        return [issue];
      }),
      open: async () => {
        await Promise.resolve();
        return projectsFixture({
          projects: [{ name: "project", root, workspaces: [] }],
          ungrouped: [],
        });
      },
      refresh: async () => {
        await Promise.resolve();
        return projectsFixture({
          projects: [
            {
              name: "project",
              root,
              workspaces: [
                {
                  ahead: 0,
                  behind: 0,
                  changes: 0,
                  current: false,
                  linked: true,
                  name: "worktree",
                  path: "/worktree",
                },
              ],
            },
          ],
          ungrouped: [],
        });
      },
      sourceBranches: vi.fn<() => Promise<unknown[]>>(async () => {
        await Promise.resolve();
        return [{ current: true, name: "main", remoteOnly: false }];
      }),
    };
    const storage = {
      get: (key: string, fallback: unknown) =>
        key === "mischief.startWorkspaces" ? pending : fallback,
      update: (key: string, value: unknown) => {
        if (key === "mischief.startWorkspaces") {
          pending = testValue<typeof pending>(value);
        }
      },
    };
    vscode.assignWorkspaceColors = false;
    vscode.showQuickPick
      .mockReset()
      .mockResolvedValueOnce({ label: "Linear", provider: "linear" });
    vscode.createQuickPick
      .mockReset()
      .mockReturnValueOnce(issuePicker)
      .mockReturnValueOnce(branchPicker);
    vscode.showInputBox.mockReset().mockResolvedValueOnce("linear-task");
    try {
      const provider = new MischiefView(
        testValue<never>(projects),
        testValue<never>({
          onChange: vi.fn<() => void>(),
          openWorkspace: vi.fn<() => Promise<void>>(async () => {
            await Promise.resolve();
          }),
          preferredAgentId: () => "magpi-acp",
          snapshot: () => ({ threads: [] }),
        }),
        testValue<never>({ fsPath: process.cwd() }),
        testValue<never>(storage),
        testValue<never>(profileDatabase())
      );
      await provider.initialize(root);
      await provider.resolveWebviewView(
        testValue<never>({
          onDidDispose: vi.fn<() => void>(),
          webview: {
            asWebviewUri: (uri: { fsPath: string }) => ({
              toString: () => `webview:${uri.fsPath}`,
            }),
            cspSource: "webview-csp",
            html: "",
            onDidReceiveMessage: (listener: (message: unknown) => void) => {
              receive = listener;
            },
            options: {},
            postMessage: (message: { type: string }) => {
              if (message.type === "showProjectSetup") {
                receive?.({
                  command: "",
                  project: root,
                  selected: [],
                  type: "saveProjectSetup",
                });
              }
            },
          },
        })
      );

      receive?.({ path: root, type: "openIssues" });
      await vi.waitFor(() => {
        expect(issuePicker.show).toHaveBeenCalledOnce();
      });
      expect({
        calledGitHub: projects.listOpenIssues.mock.calls,
        calledLinear: projects.listOpenLinearIssues.mock.calls,
        items: issuePicker.items.map((item) => item.label),
        title: issuePicker.title,
      }).toStrictEqual({
        calledGitHub: [],
        calledLinear: [[root]],
        items: ["MIS-123 Linear task"],
        title: "Open Linear Issues · project",
      });

      issuePicker.selectedItems = [issuePicker.items[0]];
      issueAccept?.();
      await vi.waitFor(() => {
        expect(branchPicker.show).toHaveBeenCalledOnce();
      });
      expect(branchPicker.title).toBe("Source Branch for MIS-123");
      branchPicker.selectedItems = [
        testValue<{ branch: { current: boolean; name: string } }>(
          branchPicker.items.find((item) => item.branch?.name === "main")
        ),
      ];
      branchAccept?.();
      await vi.waitFor(() => {
        expect(pending).toHaveLength(1);
      });
      const [nameOptions] = testValue<
        [
          {
            prompt: string;
            title: string;
            validateInput: (value: string) => string | undefined;
            value: string;
          },
        ]
      >(vscode.showInputBox.mock.calls[0]);
      expect({
        created: createWorkspace.mock.calls,
        name: {
          prompt: nameOptions.prompt,
          title: nameOptions.title,
          valid: nameOptions.validateInput("linear-task"),
          value: nameOptions.value,
        },
        pending,
      }).toStrictEqual({
        created: [[root, "linear-task", "main"]],
        name: {
          prompt: "Create a linked worktree and branch from main",
          title: "New Workspace for MIS-123",
          valid: undefined,
          value: "issue-mis-123_linear-task",
        },
        pending: [
          {
            path: "/worktree",
            prompt:
              "start planning work on Linear issue MIS-123. Read it with linear issue view MIS-123 --json. Return to the user once you've read the issue and give them a summary of the item",
          },
        ],
      });
    } finally {
      vscode.assignWorkspaceColors = true;
      await rm(parent, { force: true, recursive: true });
    }
  });

  test("shows inactive Thread history with compact times and reopens the selection", async () => {
    let receive: ((message: unknown) => void) | undefined;
    const now = new Date("2026-09-16T12:00:00.000Z");
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const entries = [
      {
        preview: "Fix the login cache",
        previewRole: "user" as const,
        sessionId: "now",
        title: "Now",
        updatedAt: now.toISOString(),
      },
      {
        sessionId: "minutes",
        title: "Minutes",
        updatedAt: "2026-09-16T11:47:00.000Z",
      },
      {
        sessionId: "hours",
        title: "Hours",
        updatedAt: "2026-09-16T10:00:00.000Z",
      },
      {
        sessionId: "days",
        title: "Days",
        updatedAt: "2026-09-12T12:00:00.000Z",
      },
      {
        sessionId: "five-days",
        title: "Five days",
        updatedAt: "2026-09-11T12:00:00.000Z",
      },
      {
        sessionId: "date",
        title: "Date",
        updatedAt: "2026-09-10T12:00:00.000Z",
      },
      { sessionId: "unknown", title: "Unknown" },
    ];
    const history = vi
      .fn<() => Promise<typeof entries>>()
      .mockResolvedValueOnce(entries)
      .mockResolvedValueOnce(entries)
      .mockResolvedValueOnce([]);
    const reopen = vi.fn<() => Promise<void>>(async () => {
      await Promise.resolve();
    });
    const loadingPicker = {
      busy: false,
      dispose: vi.fn<() => void>(),
      hide: vi.fn<() => void>(),
      onDidHide: vi.fn<(_listener: () => void) => { dispose: () => void }>(
        () => ({ dispose: vi.fn<() => void>() })
      ),
      placeholder: "",
      show: vi.fn<() => void>(),
      title: "",
    };
    vscode.createQuickPick.mockReset().mockReturnValue(loadingPicker);
    vscode.showInformationMessage.mockClear();
    vscode.showQuickPick
      .mockReset()
      .mockResolvedValueOnce(null)
      .mockImplementationOnce(async (items: unknown) => {
        await Promise.resolve();
        return testValue<unknown[]>(items)[1];
      });
    const provider = new MischiefView(
      testValue<never>({
        open: async () => {
          await Promise.resolve();
          return projectsFixture({ projects: [], ungrouped: [] });
        },
      }),
      testValue<never>({
        history,
        onChange: vi.fn<() => void>(),
        preferredAgentId: () => "magpi-acp",
        reopen,
        snapshot: () => ({ threads: [], workspace: "/workspace" }),
      }),
      testValue<never>({ fsPath: process.cwd() }),
      testValue<never>({ get: (_key: string, fallback: unknown) => fallback }),
      testValue<never>(profileDatabase())
    );
    await provider.resolveWebviewView(
      testValue<never>({
        onDidDispose: vi.fn<() => void>(),
        webview: {
          asWebviewUri: (uri: { fsPath: string }) => ({
            toString: () => `webview:${uri.fsPath}`,
          }),
          cspSource: "webview-csp",
          html: "",
          onDidReceiveMessage: (listener: (message: unknown) => void) => {
            receive = listener;
          },
          options: {},
          postMessage: vi.fn<() => void>(),
        },
      })
    );

    receive?.({ type: "threadHistory" });
    await Promise.resolve();
    expect({
      busy: loadingPicker.busy,
      placeholder: loadingPicker.placeholder,
      shows: loadingPicker.show.mock.calls.length,
      title: loadingPicker.title,
    }).toStrictEqual({
      busy: true,
      placeholder: "Loading previous Threads…",
      shows: 1,
      title: "Thread History",
    });
    await vi.runAllTimersAsync();
    expect(reopen).not.toHaveBeenCalled();
    receive?.({ type: "threadHistory" });
    await vi.runAllTimersAsync();

    const firstCall = testValue<
      [
        { label: string; description?: string }[],
        { placeHolder: string; title: string },
      ]
    >(testValue<unknown>(vscode.showQuickPick.mock.calls[0]));
    expect(firstCall).toStrictEqual([
      [
        {
          description: "now",
          detail: "You: Fix the login cache",
          entry: entries[0],
          label: "Now",
        },
        { description: "13min", entry: entries[1], label: "Minutes" },
        { description: "2h", entry: entries[2], label: "Hours" },
        { description: "4d", entry: entries[3], label: "Days" },
        { description: "5d", entry: entries[4], label: "Five days" },
        {
          description: new Date(
            entries[5].updatedAt ?? ""
          ).toLocaleDateString(),
          entry: entries[5],
          label: "Date",
        },
        { entry: entries[6], label: "Unknown" },
      ],
      { placeHolder: "Select a Thread to reopen", title: "Thread History" },
    ]);
    expect(reopen).toHaveBeenCalledExactlyOnceWith(entries[1]);

    receive?.({ type: "threadHistory" });
    await vi.runAllTimersAsync();
    expect(vscode.showInformationMessage).toHaveBeenCalledExactlyOnceWith(
      "No previous Threads in this Workspace."
    );
    vi.useRealTimers();
  });

  test("cancels the issue picker without mutation and reports no open issues", async () => {
    let receive: ((message: unknown) => void) | undefined;
    let hide: (() => void) | undefined;
    const picker = {
      dispose: vi.fn<() => void>(),
      hide: vi.fn<() => void>(),
      items: [],
      onDidAccept: vi.fn<(_listener: () => void) => { dispose: () => void }>(
        () => ({ dispose: vi.fn<() => void>() })
      ),
      onDidHide: vi.fn<(listener: () => void) => { dispose: () => void }>(
        (listener) => {
          hide = listener;
          return { dispose: vi.fn<() => void>() };
        }
      ),
      onDidTriggerItemButton: vi.fn<
        (_listener: (event: unknown) => Promise<void>) => {
          dispose: () => void;
        }
      >(() => ({ dispose: vi.fn<() => void>() })),
      selectedItems: [],
      show: vi.fn<() => void>(),
      title: "",
    };
    vscode.createQuickPick.mockReturnValue(picker);
    vscode.showQuickPick
      .mockReset()
      .mockResolvedValue({ label: "GitHub", provider: "github" });
    vscode.showInformationMessage.mockClear();
    const sourceBranches = vi.fn<() => Promise<unknown[]>>(async () => {
      await Promise.resolve();
      return [];
    });
    const createWorkspace = vi.fn<() => Promise<string>>(async () => {
      await Promise.resolve();
      return "/worktree";
    });
    const listOpenIssues = vi
      .fn<() => Promise<unknown[]>>()
      .mockResolvedValueOnce([
        { number: 6, title: "First issue", url: "https://example.test/6" },
      ])
      .mockResolvedValueOnce([]);
    const provider = new MischiefView(
      testValue<never>({
        createWorkspace,
        listOpenIssues,
        open: async () => {
          await Promise.resolve();
          return projectsFixture({
            projects: [{ name: "project", root: "/project", workspaces: [] }],
            ungrouped: [],
          });
        },
        sourceBranches,
      }),
      testValue<never>({
        onChange: vi.fn<() => void>(),
        snapshot: () => ({ threads: [] }),
      }),
      testValue<never>({ fsPath: process.cwd() }),
      testValue<never>({ get: (_key: string, fallback: unknown) => fallback }),
      testValue<never>(profileDatabase())
    );
    await provider.initialize("/project");
    await provider.resolveWebviewView(
      testValue<never>({
        onDidDispose: vi.fn<() => void>(),
        webview: {
          asWebviewUri: (uri: { fsPath: string }) => ({
            toString: () => `webview:${uri.fsPath}`,
          }),
          cspSource: "webview-csp",
          html: "",
          onDidReceiveMessage: (listener: (message: unknown) => void) => {
            receive = listener;
          },
          options: {},
          postMessage: vi.fn<() => void>(),
        },
      })
    );

    receive?.({ path: "/project", type: "openIssues" });
    await vi.waitFor(() => {
      expect(picker.show).toHaveBeenCalledOnce();
    });
    hide?.();
    await vi.waitFor(() => {
      expect(picker.dispose).toHaveBeenCalledOnce();
    });
    receive?.({ path: "/project", type: "openIssues" });
    await vi.waitFor(() => {
      expect(vscode.showInformationMessage).toHaveBeenCalledExactlyOnceWith(
        "No open GitHub issues for project."
      );
    });

    expect(sourceBranches).not.toHaveBeenCalled();
    expect(createWorkspace).not.toHaveBeenCalled();
  });

  test.each(["repository", "branches", "source", "name"])(
    "stops at the %s step before creating a Workspace",
    async (step) => {
      vscode.showQuickPick
        .mockReset()
        .mockResolvedValueOnce({ label: "GitHub", provider: "github" });
      let receive: ((message: unknown) => void) | undefined;
      let accept: (() => void) | undefined;
      let sourceAccept: (() => void) | undefined;
      let sourceHidden: (() => void) | undefined;
      const picker = {
        dispose: vi.fn<() => void>(),
        hide: vi.fn<() => void>(),
        items: testValue<{ issue: unknown }[]>([]),
        onDidAccept: vi.fn<(listener: () => void) => { dispose: () => void }>(
          (listener) => {
            accept = listener;
            return { dispose: vi.fn<() => void>() };
          }
        ),
        onDidHide: vi.fn<(_listener: () => void) => { dispose: () => void }>(
          () => ({ dispose: vi.fn<() => void>() })
        ),
        onDidTriggerItemButton: vi.fn<
          (_listener: (event: unknown) => Promise<void>) => {
            dispose: () => void;
          }
        >(() => ({ dispose: vi.fn<() => void>() })),
        selectedItems: testValue<{ issue: unknown }[]>([]),
        show: vi.fn<() => void>(),
        title: "",
      };
      const sourcePicker = {
        activeItems: [],
        dispose: vi.fn<() => void>(),
        hide: vi.fn<() => void>(() => sourceHidden?.()),
        items: testValue<{ branch?: { name: string } }[]>([]),
        onDidAccept: vi.fn<(listener: () => void) => { dispose: () => void }>(
          (listener) => {
            sourceAccept = listener;
            return { dispose: vi.fn<() => void>() };
          }
        ),
        onDidHide: vi.fn<(listener: () => void) => { dispose: () => void }>(
          (listener) => {
            sourceHidden = listener;
            return { dispose: vi.fn<() => void>() };
          }
        ),
        selectedItems: testValue<{ branch?: { name: string } }[]>([]),
        show: vi.fn<() => void>(),
        title: "",
      };
      vscode.createQuickPick
        .mockReset()
        .mockReturnValueOnce(picker)
        .mockReturnValueOnce(sourcePicker);
      vscode.showInformationMessage.mockClear();
      vscode.showInputBox.mockReset();
      const cancelled: unknown = undefined;
      vscode.showInputBox.mockResolvedValue(cancelled);
      const createWorkspace = vi.fn<() => Promise<string>>(async () => {
        await Promise.resolve();
        return "/worktree";
      });
      const sourceBranches = vi.fn<() => Promise<unknown[]>>(async () => {
        await Promise.resolve();
        return step === "branches"
          ? []
          : [{ current: true, name: "main", remoteOnly: false }];
      });
      const provider = new MischiefView(
        testValue<never>({
          createWorkspace,
          listOpenIssues: async (
            _root: string,
            chooseRepository: (
              defaultRepository: string
            ) => Promise<string | undefined>
          ): Promise<unknown[] | undefined> => {
            if (
              step === "repository" &&
              !isNonEmpty(await chooseRepository("owner/project"))
            ) {
              return undefined;
            }
            return [
              {
                number: 7,
                title: "Create Workspace",
                url: "https://example.test/7",
              },
            ];
          },
          open: async () => {
            await Promise.resolve();
            return projectsFixture({
              projects: [{ name: "project", root: "/project", workspaces: [] }],
              ungrouped: [],
            });
          },
          sourceBranches,
        }),
        testValue<never>({
          onChange: vi.fn<() => void>(),
          snapshot: () => ({ threads: [] }),
        }),
        testValue<never>({ fsPath: process.cwd() }),
        testValue<never>({
          get: (_key: string, fallback: unknown) => fallback,
        }),
        testValue<never>(profileDatabase())
      );
      await provider.initialize("/project");
      await provider.resolveWebviewView(
        testValue<never>({
          onDidDispose: vi.fn<() => void>(),
          webview: {
            asWebviewUri: (uri: { fsPath: string }) => ({
              toString: () => `webview:${uri.fsPath}`,
            }),
            cspSource: "webview-csp",
            html: "",
            onDidReceiveMessage: (listener: (message: unknown) => void) => {
              receive = listener;
            },
            options: {},
            postMessage: vi.fn<() => void>(),
          },
        })
      );

      receive?.({ path: "/project", type: "openIssues" });
      if (step !== "repository") {
        await vi.waitFor(() => {
          if (!picker.show.mock.calls.length) {
            throw new Error("Issue picker is not open");
          }
        });
        picker.selectedItems = [picker.items[0]];
        accept?.();
        if (step !== "branches") {
          await vi.waitFor(() => {
            if (!sourcePicker.show.mock.calls.length) {
              throw new Error("Source picker is not open");
            }
          });
          if (step === "source") {
            sourceHidden?.();
          } else {
            sourcePicker.selectedItems = [
              testValue<{
                branch: { name: string };
              }>(sourcePicker.items.find((item) => item.branch)),
            ];
            sourceAccept?.();
          }
        }
      }
      await vi.waitFor(() => {
        expect({
          information: vscode.showInformationMessage.mock.calls,
          issueShows: picker.show.mock.calls.length,
          namePrompts: vscode.showInputBox.mock.calls.length,
          sourceRequests: sourceBranches.mock.calls.length,
          sourceShows: sourcePicker.show.mock.calls.length,
          workspaceCreations: createWorkspace.mock.calls.length,
        }).toStrictEqual({
          information:
            step === "branches" ? [["No source branches for project."]] : [],
          issueShows: step === "repository" ? 0 : 1,
          namePrompts: step === "repository" || step === "name" ? 1 : 0,
          sourceRequests: step === "repository" ? 0 : 1,
          sourceShows: step === "repository" || step === "branches" ? 0 : 1,
          workspaceCreations: 0,
        });
      });
    }
  );

  test("routes targeted history actions without opening native target pickers", async () => {
    vscode.showQuickPick.mockReset().mockImplementation(async (items) => {
      await Promise.resolve();
      return testValue<unknown[]>(items)[0];
    });
    const threads = {
      branchSummarySupported: vi.fn<() => boolean>(() => true),
      forkMessage: vi.fn<(_threadId: string, _itemId: string) => Promise<void>>(
        async () => {
          await Promise.resolve();
        }
      ),
      navigateTreeMessage: vi.fn<
        (_threadId: string, _itemId: string, _options: unknown) => Promise<void>
      >(async () => {
        await Promise.resolve();
      }),
      onChange: vi.fn<() => void>(),
    };
    const provider = new MischiefView(
      testValue<never>({}),
      testValue<never>(threads),
      testValue<never>({ fsPath: process.cwd() }),
      testValue<never>({}),
      testValue<never>(profileDatabase())
    );
    const host = testValue<{
      handleThreadMessage: (
        message: Record<string, unknown>
      ) => Promise<boolean>;
      render: () => Promise<void>;
    }>(testValue<unknown>(provider));
    host.render = async () => {
      await Promise.resolve();
    };
    await expect(
      host.handleThreadMessage({
        messageId: "user:one",
        threadId: "source",
        type: "forkThread",
      })
    ).resolves.toBeTruthy();
    await expect(
      host.handleThreadMessage({
        messageId: "assistant:two",
        threadId: "source",
        type: "navigateThreadTree",
      })
    ).resolves.toBeTruthy();
    await expect(
      host.handleThreadMessage({ threadId: "source", type: "forkThread" })
    ).rejects.toThrow("Invalid transcript message target");
    expect({
      fork: threads.forkMessage.mock.calls,
      navigation: threads.navigateTreeMessage.mock.calls,
      summaryCount: vscode.showQuickPick.mock.calls.length,
    }).toStrictEqual({
      fork: [["source", "user:one"]],
      navigation: [["source", "assistant:two", { summarize: false }]],
      summaryCount: 1,
    });
  });

  test("cancelling the history Tree summary choice leaves the Thread alone", async () => {
    vscode.showQuickPick.mockReset().mockResolvedValue(null);
    const navigateTreeMessage = vi.fn<() => Promise<void>>(async () => {
      await Promise.resolve();
    });
    const provider = new MischiefView(
      testValue<never>({}),
      testValue<never>({
        branchSummarySupported: () => true,
        navigateTreeMessage,
        onChange: vi.fn<() => void>(),
      }),
      testValue<never>({ fsPath: process.cwd() }),
      testValue<never>({}),
      testValue<never>(profileDatabase())
    );
    await testValue<{
      handleThreadMessage: (
        message: Record<string, unknown>
      ) => Promise<boolean>;
    }>(testValue<unknown>(provider)).handleThreadMessage({
      messageId: "user:one",
      threadId: "source",
      type: "navigateThreadTree",
    });
    expect(navigateTreeMessage).not.toHaveBeenCalled();
  });

  test("creates and seeds a Thread after transcript setup completes", async () => {
    const newThread = vi.fn<() => Promise<void>>(async () => {
      await Promise.resolve();
    });
    const prompt = vi.fn<() => Promise<void>>(async () => {
      await Promise.resolve();
    });
    const setupComplete = new Map<
      string,
      { id: string; message: string }
    >().get("complete");
    const provider = new MischiefView(
      testValue<never>({}),
      testValue<never>({
        newThread,
        onChange: vi.fn<() => void>(),
        preferredAgentId: () => "magpi-acp",
        prompt,
      }),
      testValue<never>({ fsPath: process.cwd() }),
      testValue<never>({}),
      testValue<never>(profileDatabase()),
      {
        advance: async () => {
          await Promise.resolve();
          return setupComplete;
        },
        prompt: () => ({
          id: "node",
          message: "Node.js was not detected. Press Enter to continue.",
        }),
      }
    );

    await provider.newThread(true, "Read issue");
    expect(newThread).not.toHaveBeenCalled();
    expect(prompt).not.toHaveBeenCalled();

    await testValue<{
      continueSetup: (selected: string[]) => Promise<void>;
    }>(testValue<unknown>(provider)).continueSetup([]);

    expect(newThread).toHaveBeenCalledOnce();
    expect(prompt).toHaveBeenCalledExactlyOnceWith("Read issue");
  });

  test("continues setup with Codex when MagPi was never installed", async () => {
    const newThread = vi.fn<(_id: string) => Promise<void>>(async () => {
      await Promise.resolve();
    });
    let available: "codex-acp"[] = [];
    const provider = new MischiefView(
      testValue<never>({}),
      testValue<never>({
        newThread,
        onChange: vi.fn<() => void>(),
        prompt: async () => {
          await Promise.resolve();
        },
      }),
      testValue<never>({ fsPath: process.cwd() }),
      testValue<never>({}),
      testValue<never>(profileDatabase()),
      {
        advance: async () => {
          await Promise.resolve();
          available = ["codex-acp"];
          // oxlint-disable-next-line unicorn/no-useless-undefined -- no further setup step
          return undefined;
        },
        prompt: () => ({ id: "agents", message: "Choose an Agent" }),
      },
      testValue<never>({ availableAgents: () => available })
    );
    await provider.newThread(true, "Read issue");
    await testValue<{
      continueSetup: (selected: string[]) => Promise<void>;
    }>(testValue<unknown>(provider)).continueSetup([]);
    expect(newThread.mock.calls).toStrictEqual([["codex-acp"]]);
  });

  test("focuses Mischief when a selected Workspace starts in a new window", async () => {
    vscode.executeCommand.mockClear();
    const storage = {
      get: (key: string, fallback: unknown) =>
        key === "mischief.focusWorkspace" ? "/remote" : fallback,
      update: vi.fn<() => Promise<void>>(async () => {
        await Promise.resolve();
      }),
    };
    const provider = new MischiefView(
      testValue<never>({
        open: async () => {
          await Promise.resolve();
          return projectsFixture({
            projects: [],
            ungrouped: [
              {
                ahead: 0,
                behind: 0,
                changes: 0,
                current: true,
                linked: false,
                name: "remote",
                path: "/remote",
              },
            ],
          });
        },
      }),
      testValue<never>({
        onChange: vi.fn<() => void>(),
        snapshot: () => ({ threads: [], workspace: "/remote" }),
      }),
      testValue<never>({ fsPath: process.cwd() }),
      testValue<never>(storage),
      testValue<never>(profileDatabase())
    );

    await provider.initialize("/remote");

    expect(storage.update).toHaveBeenCalledWith(
      "mischief.focusWorkspace",
      undefined
    );
    expect(vscode.executeCommand).toHaveBeenCalledExactlyOnceWith(
      "workbench.view.extension.mischief"
    );
  });

  test("focuses the VS Code window selected from the Project menu", async () => {
    vscode.executeCommand.mockClear();
    const storage = {
      get: (_key: string, fallback: unknown) => fallback,
      update: vi.fn<() => Promise<void>>(async () => {
        await Promise.resolve();
      }),
    };
    const provider = new MischiefView(
      testValue<never>({
        refresh: async () => {
          await Promise.resolve();
          return projectsFixture({
            projects: [],
            ungrouped: [
              {
                ahead: 0,
                behind: 0,
                changes: 0,
                current: true,
                linked: false,
                name: "current",
                path: "/current",
              },
              {
                ahead: 0,
                behind: 0,
                changes: 0,
                current: false,
                linked: false,
                name: "remote",
                path: "/remote",
              },
            ],
          });
        },
      }),
      testValue<never>({
        onChange: vi.fn<() => void>(),
        snapshot: () => ({ threads: [], workspace: "/current" }),
      }),
      testValue<never>({ fsPath: process.cwd() }),
      testValue<never>(storage),
      testValue<never>(profileDatabase())
    );
    await provider.initialize();
    const handle = testValue<{
      handleWorkspaceMessage: (
        data: Record<string, unknown>
      ) => Promise<boolean>;
    }>(testValue<unknown>(provider)).handleWorkspaceMessage.bind(provider);

    await handle({ path: "/remote", type: "focusWorkspace" });
    await handle({ path: "/current", type: "focusWorkspace" });

    expect(storage.update).toHaveBeenCalledExactlyOnceWith(
      "mischief.focusWorkspace",
      "/remote"
    );
    expect(vscode.executeCommand.mock.calls).toStrictEqual([
      ["vscode.openFolder", { fsPath: "/remote" }, { forceNewWindow: true }],
      ["workbench.view.extension.mischief"],
    ]);
  });

  test("only selects Threads belonging to the current Workspace", async () => {
    vscode.executeCommand.mockClear();
    const select = vi.fn<(id: string) => Promise<string | undefined>>();
    const threads = {
      onChange: vi.fn<() => void>(),
      openWorkspace: vi.fn<() => Promise<void>>(async () => {
        await Promise.resolve();
      }),
      select,
      snapshot: () => ({
        threads: [
          { id: "local-thread", workspace: "/current" },
          { id: "remote-thread", workspace: "/remote" },
        ],
        workspace: "/current",
      }),
    };
    const provider = new MischiefView(
      testValue<never>({
        refresh: async () => {
          await Promise.resolve();
          return projectsFixture({
            projects: [],
            ungrouped: [
              {
                ahead: 0,
                behind: 0,
                changes: 0,
                current: true,
                linked: false,
                name: "current",
                path: "/current",
              },
              {
                ahead: 0,
                behind: 0,
                changes: 0,
                current: false,
                linked: false,
                name: "remote",
                path: "/remote",
              },
            ],
          });
        },
      }),
      testValue<never>(threads),
      testValue<never>({ fsPath: process.cwd() }),
      testValue<never>({ get: (_key: string, fallback: unknown) => fallback }),
      testValue<never>(profileDatabase())
    );
    await provider.initialize();
    const handle = testValue<{
      handleThreadMessage: (data: Record<string, unknown>) => Promise<boolean>;
    }>(testValue<unknown>(provider)).handleThreadMessage.bind(provider);

    await handle({ id: "local-thread", type: "selectThread" });
    await handle({ id: "remote-thread", type: "selectThread" });

    expect(select).toHaveBeenCalledExactlyOnceWith("local-thread");
    expect(vscode.executeCommand).not.toHaveBeenCalled();
  });

  test("focuses Mischief when the owning Instance receives a remote Thread selection", async () => {
    let emit: ((change?: { type: "remoteSelection" }) => void) | undefined;
    const provider = new MischiefView(
      testValue<never>({}),
      testValue<never>({
        onChange: (
          listener: (change?: { type: "remoteSelection" }) => void
        ) => {
          emit = listener;
        },
        snapshot: () => ({
          selected: { id: "thread", items: [] },
          threads: [],
        }),
      }),
      testValue<never>({ fsPath: process.cwd() }),
      testValue<never>({}),
      testValue<never>(profileDatabase())
    );
    const show = vi.fn<(preserveFocus: boolean) => void>();
    const postMessage = vi.fn<(message: unknown) => void>();
    Object.assign(provider, {
      view: {
        show,
        webview: {
          asWebviewUri: (uri: { fsPath: string }) => ({
            toString: () => uri.fsPath,
          }),
          postMessage,
        },
      },
    });
    vscode.executeCommand.mockClear();
    emit?.({ type: "remoteSelection" });
    await vi.waitFor(() => {
      expect({
        commands: vscode.executeCommand.mock.calls,
        show: show.mock.calls,
      }).toStrictEqual({
        commands: [["workbench.view.extension.mischief"]],
        show: [[false]],
      });
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          revealLatest: 1,
          type: "state",
        })
      );
    });
  });

  test("renames the clicked Thread instead of the selected Thread", async () => {
    vscode.showInputBox.mockReset();
    vscode.showInputBox.mockResolvedValue("Renamed Background");
    const rename = vi.fn<(id: string, name: string) => Promise<void>>(
      async () => {
        await Promise.resolve();
      }
    );
    const provider = new MischiefView(
      testValue<never>({}),
      testValue<never>({
        onChange: vi.fn<() => void>(),
        rename,
        snapshot: () => ({
          selected: { id: "selected", name: "Selected" },
          threads: [
            { id: "selected", name: "Selected" },
            { id: "background", name: "Background" },
          ],
        }),
      }),
      testValue<never>({ fsPath: process.cwd() }),
      testValue<never>({}),
      testValue<never>(profileDatabase())
    );
    const handled = await testValue<{
      handleThreadMessage: (data: Record<string, unknown>) => Promise<boolean>;
    }>(testValue<unknown>(provider)).handleThreadMessage({
      id: "background",
      type: "renameThread",
    });

    expect({
      handled,
      prompt: vscode.showInputBox.mock.calls,
      rename: rename.mock.calls,
    }).toStrictEqual({
      handled: true,
      prompt: [
        [
          expect.objectContaining({
            title: "Rename Thread",
            value: "Background",
          }),
        ],
      ],
      rename: [["background", "Renamed Background"]],
    });
  });

  test("keeps Settings as the only native view title action", () => {
    const manifest = testValue<{
      contributes: {
        commands: { command: string; icon?: string; title: string }[];
        menus: Record<
          string,
          { command: string; group: string; when?: string }[]
        >;
      };
    }>(JSON.parse(readFileSync("package.json", "utf-8")));

    expect(manifest.contributes.commands).toStrictEqual(
      expect.arrayContaining([
        {
          command: "mischief.expandAll",
          icon: "$(expand-all)",
          title: "Mischief: Expand Current Workspace",
        },
        {
          command: "mischief.collapseAll",
          icon: "$(collapse-all)",
          title: "Mischief: Collapse Current Workspace",
        },
      ])
    );
    expect(manifest.contributes.commands).toContainEqual({
      command: "mischief.settings",
      icon: "$(gear)",
      title: "Mischief: Settings",
    });
    expect(
      manifest.contributes.commands.map(({ command }) => command)
    ).toStrictEqual([
      "mischief.addWorkspace",
      "mischief.refresh",
      "mischief.expandAll",
      "mischief.collapseAll",
      "mischief.newThread",
      "mischief.addSelectionToCurrentThread",
      "mischief.addSelectionToNewThread",
      "mischief.settings",
    ]);
    expect(manifest.contributes.menus["view/title"]).toStrictEqual([
      {
        command: "mischief.settings",
        group: "navigation@1",
        when: "view == mischief.view",
      },
    ]);
    expect(manifest.contributes.menus["editor/context"]).toStrictEqual(
      expect.arrayContaining([
        {
          command: "mischief.addSelectionToCurrentThread",
          group: "1_chat@-2",
          when: "editorHasSelection && (resourceScheme == file || resourceScheme == git)",
        },
        {
          command: "mischief.addSelectionToNewThread",
          group: "1_chat@-1",
          when: "editorHasSelection && (resourceScheme == file || resourceScheme == git)",
        },
      ])
    );
  });

  test("static webview shell loads the React bundle", () => {
    const html = readFileSync("media/webview.html", "utf-8");

    expect(html).toContain('id="root"');
    expect(html).toContain('src="{{scriptUri}}"');
    expect(html).toContain('href="{{themeUri}}"');
    expect(html).toContain('href="{{styleUri}}"');
  });

  test("allows generated token styles without allowing inline stylesheets", () => {
    const html = readFileSync("media/webview.html", "utf-8");
    const policy = /Content-Security-Policy"\s+content="(?<policy>[^"]+)/u.exec(
      html
    )?.groups?.policy;

    expect(policy).toContain("style-src-attr 'unsafe-inline'");
    expect(policy).toContain("style-src-elem {{cspSource}}");
    expect(policy).toContain("font-src {{cspSource}}");
    expect(policy).not.toContain("style-src-elem 'unsafe-inline'");
  });

  test("opens a content-width Workspace menu from its clickable header", () => {
    const css = readFileSync("../shared/webview/webview.css", "utf-8");
    const flyout = /\.projects-menu \{[^}]*\}/u.exec(css)?.[0];

    expect(flyout).toContain("width: max-content;");
    expect(flyout).toContain("max-width: calc(100vw - 8px);");
    expect(flyout).not.toContain("right: 4px;");
    expect(flyout).not.toContain("top: 36px;");
    expect(/#workspace-header-trigger \{[^}]*\}/u.exec(css)?.[0]).toContain(
      "cursor: pointer;"
    );
  });

  test("uses transparent monospace headers and a clear Thread divider", () => {
    const css = readFileSync("../shared/webview/webview.css", "utf-8");
    const headers = /#thread-header,\s*#workspace-header \{[^}]*\}/u.exec(
      css
    )?.[0];
    const thread = /#thread \{[^}]*\}/u.exec(css)?.[0];

    expect(headers).toContain("background: transparent;");
    expect(headers).toContain("font-family: var(--mischief-mono-font);");
    expect(headers).toContain(
      "border-bottom: 1px solid var(--thread-frame-border);"
    );
    expect(headers).not.toContain("border-top:");
    expect(thread).toContain(
      "border-top: 2px solid var(--vscode-panel-border);"
    );
  });

  test("connects left-aligned user bubbles to boxed Agent responses", () => {
    const css = readFileSync("../shared/webview/webview.css", "utf-8");
    const rail = /\.conversation-turn::before \{[^}]*\}/u.exec(css)?.[0] ?? "";
    const user = /\.entry\.user \{[^}]*\}/u.exec(css)?.[0] ?? "";
    const userBody = /\.entry\.user \.body \{[^}]*\}/u.exec(css)?.[0] ?? "";
    const userContent =
      /\.entry\.user \.entry-content \{[^}]*\}/u.exec(css)?.[0] ?? "";
    const userIcon =
      /\.entry\.user \.user-turn-icon \{[^}]*\}/u.exec(css)?.[0] ?? "";
    const turnCards =
      /\.conversation-turn :is\(\.entry, \.collapsed-turn\.assistant-card\) \{[^}]*\}/u.exec(
        css
      )?.[0] ?? "";
    const assistant =
      /\.entry\.assistant,\s*\.collapsed-turn\.assistant-card \{[^}]*\}/u.exec(
        css
      )?.[0] ?? "";
    const card =
      /\.entry,\s*\.collapsed-turn\.assistant-card \{[^}]*\}/u.exec(css)?.[0] ??
      "";

    expect({
      assistantAccent: assistant.includes("--entry-accent: var(--hl-accent);"),
      assistantBackground: assistant.includes("background: transparent;"),
      assistantBorder: assistant.includes("border-left: 1px solid"),
      assistantBox: card.includes("border: 1px solid"),
      rail: rail.includes("top: 0;\n  bottom: 8px;\n  left: 0;"),
      squareCardJunctions: turnCards.includes(
        "border-top-left-radius: 0;\n  border-bottom-left-radius: 0;"
      ),
      userAlignment: user.includes("justify-content: flex-start;"),
      userBackground: user.includes("background: transparent;"),
      userBorder: user.includes("border: 0;"),
      userBubble: userContent.includes("var(--vscode-textLink-foreground) 9%"),
      userBubbleRadius: userContent.includes("border-radius: 0 4px 4px 0;"),
      userFont: userBody.includes("font-family: var(--mischief-mono-font);"),
      userIconBlue: userIcon.includes(
        "color: var(--vscode-textLink-foreground);"
      ),
      userIconPosition: userIcon.includes("left: 4px;"),
      userMargins: user.includes("margin: 0 0 12px;"),
      userOffset: user.includes("padding: 22px 0 0;"),
      virtualHeight: card.includes("content-visibility"),
    }).toStrictEqual({
      assistantAccent: true,
      assistantBackground: true,
      assistantBorder: true,
      assistantBox: true,
      rail: true,
      squareCardJunctions: true,
      userAlignment: true,
      userBackground: true,
      userBorder: true,
      userBubble: true,
      userBubbleRadius: true,
      userFont: true,
      userIconBlue: true,
      userIconPosition: true,
      userMargins: true,
      userOffset: true,
      virtualHeight: false,
    });
  });

  test("styles both Workspace lists like neutral menus with indented Threads", () => {
    const css = readFileSync("../shared/webview/webview.css", "utf-8");
    const list = /\.workspace-list \{[^}]*\}/u.exec(css)?.[0];
    const selected = /\.workspace-list \.row\.selected \{[^}]*\}/u.exec(
      css
    )?.[0];

    expect(list).toContain("--vscode-menu-foreground");
    expect(list).toContain("--vscode-menu-background");
    expect(selected).toContain("--vscode-menu-background");
    expect(css).toMatch(/\.thread-row \{\s*padding-left: 32px;/u);
  });

  test("keeps the attachment preview close icon compact", () => {
    const css = readFileSync("../shared/webview/webview.css", "utf-8");
    const icon = /\.image-preview-close-icon \{[^}]*\}/u.exec(css)?.[0];

    expect(icon).toContain("width: 16px;");
    expect(icon).toContain("height: 16px;");
  });

  test("caps composer height relative to a short webview", () => {
    const css = readFileSync("../shared/webview/webview.css", "utf-8");
    const composerRule = /#composer \{[\s\S]*?\n\}/u.exec(css)?.[0];

    expect(composerRule).toContain("max-height: min(400px, 45vh);");
  });

  test("greys the Workspace row and hides its actions while closing", () => {
    const css = readFileSync("../shared/webview/webview.css", "utf-8");
    expect({
      actionsHidden:
        /\.workspace-row\.closing > \.icon\s*\{\s*display: none;/u.test(css),
      rowGreyed: /\.workspace-row\.closing\s*\{[\s\S]*?opacity: 0\.65;/u.test(
        css
      ),
      spinner: css.includes(".workspace-close-spinner"),
    }).toStrictEqual({
      actionsHidden: true,
      rowGreyed: true,
      spinner: true,
    });
  });

  test("sends only the changed transcript item while streaming", async () => {
    const postMessage = vi.fn<(message: unknown) => void>();
    let emit: ((change: unknown) => void) | undefined;
    const threads = {
      onChange: (listener: (change: unknown) => void) => {
        emit = listener;
      },
      snapshot: () => ({
        selected: {
          configOptions: [],
          drafts: [],
          id: "thread-1",
          items: [{ id: "old", kind: "assistant", text: "Old history" }],
          name: "Thread",
          status: "running",
          steering: [],
          streaming: true,
        },
        threads: [],
      }),
    };
    const provider = new MischiefView(
      testValue<never>({}),
      testValue<never>(threads),
      testValue<never>({ fsPath: process.cwd() }),
      testValue<never>({}),
      testValue<never>(profileDatabase())
    );
    await provider.resolveWebviewView(
      testValue<never>({
        onDidDispose: vi.fn<() => void>(),
        webview: {
          asWebviewUri: (uri: { fsPath: string }) => ({
            toString: () => `webview:${uri.fsPath}`,
          }),
          cspSource: "webview-csp",
          html: "",
          onDidReceiveMessage: vi.fn<() => void>(),
          options: {},
          postMessage,
        },
      })
    );
    postMessage.mockClear();

    emit?.({
      item: { id: "current", kind: "assistant", text: "**New**" },
      streaming: true,
      threadId: "thread-1",
      type: "transcript",
    });

    expect(postMessage).toHaveBeenCalledExactlyOnceWith({
      item: {
        html: "<p><strong>New</strong></p>\n",
        id: "current",
        kind: "assistant",
        text: "**New**",
      },
      streaming: true,
      threadId: "thread-1",
      type: "transcript",
    });

    postMessage.mockClear();
    emit?.({
      operation: "branchSummary",
      threadId: "thread-1",
      type: "sessionOperation",
    });

    expect(postMessage).toHaveBeenCalledExactlyOnceWith({
      operation: "branchSummary",
      threadId: "thread-1",
      type: "sessionOperation",
    });
  });

  test("loads static assets and scopes Threads and the native badge to the current Workspace", async () => {
    const postMessage = vi.fn<(message: unknown) => void>();
    const webview = {
      asWebviewUri: (uri: { fsPath: string }) => ({
        toString: () => `webview:${uri.fsPath}`,
      }),
      cspSource: "webview-csp",
      html: "",
      onDidReceiveMessage: vi.fn<() => void>(),
      options: {},
      postMessage,
    };
    const view = { onDidDispose: vi.fn<() => void>(), webview };
    let needsAttention = true;
    let emit: (() => void) | undefined;
    const threads = {
      onChange: (listener: () => void) => {
        emit = listener;
      },
      snapshot: () => ({
        threads: ["/workspace", "/sibling", "/other"].map((workspace) => ({
          id: workspace,
          indicator: "waiting",
          name: workspace,
          needsAttention: workspace !== "/workspace" || needsAttention,
          updatedAt: "2026-01-01T00:00:00.000Z",
          workspace,
        })),
        workspace: "/workspace",
      }),
    };
    const provider = new MischiefView(
      testValue<never>({
        refresh: async () => {
          await Promise.resolve();
          const workspace = {
            ahead: 0,
            behind: 0,
            changes: 0,
            current: true,
            linked: false,
            name: "workspace",
            path: "/workspace",
          };
          return projectsFixture({
            projects: [
              {
                root: "/workspace",
                workspaces: [
                  workspace,
                  {
                    ...workspace,
                    current: false,
                    linked: true,
                    name: "sibling",
                    path: "/sibling",
                  },
                ],
              },
            ],
            ungrouped: [
              { ...workspace, current: false, name: "other", path: "/other" },
            ],
          });
        },
      }),
      testValue<never>(threads),
      testValue<never>({ fsPath: process.cwd() }),
      testValue<never>({ get: (_key: string, fallback: unknown) => fallback }),
      testValue<never>(profileDatabase())
    );
    await provider.initialize();
    await provider.resolveWebviewView(testValue<never>(view));

    expect(testValue<{ badge?: unknown }>(view).badge).toStrictEqual({
      tooltip: "1 Thread needs attention",
      value: 1,
    });
    needsAttention = false;
    emit?.();
    expect(testValue<{ badge?: unknown }>(view).badge).toStrictEqual({
      tooltip: "",
      value: 0,
    });
    expect(postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        agentIcons: {
          "claude-agent-acp": `webview:${process.cwd()}/media/agents/claude-acp.svg`,
          "codex-acp": `webview:${process.cwd()}/media/agents/codex-acp.svg`,
          "magpi-acp": `webview:${process.cwd()}/media/agents/magpi-acp.svg`,
        },
        threads: {
          threads: [expect.objectContaining({ workspace: "/workspace" })],
          workspace: "/workspace",
        },
      })
    );
    expect(webview.html).toContain('id="root"');
    expect({
      csp: webview.html.includes("img-src data: webview-csp"),
      placeholders: webview.html.includes("{{"),
      uris: webview.html.includes("webview:/"),
    }).toStrictEqual({ csp: true, placeholders: false, uris: true });
  });

  test("refreshes navigation without showing Threads in a window with no current Workspace", async () => {
    const postMessage = vi.fn<(message: unknown) => void>();
    let databaseChanged: (() => void) | undefined;
    let workspaces: unknown[] = [];
    const projectsSnapshot = projectsFixture({
      projects: [],
      ungrouped: [
        {
          ahead: 0,
          behind: 0,
          changes: 0,
          current: false,
          linked: false,
          name: "remote",
          path: "/remote",
        },
      ],
    });
    const provider = new MischiefView(
      testValue<never>({
        refresh: async () => {
          await Promise.resolve();
          return projectsSnapshot;
        },
      }),
      testValue<never>({
        onChange: vi.fn<() => void>(),
        snapshot: () => ({
          threads: [
            {
              id: "remote-thread",
              indicator: "waiting",
              name: "Remote",
              needsAttention: true,
              updatedAt: "2026-01-01T00:00:00.000Z",
              workspace: "/remote",
            },
          ],
        }),
      }),
      testValue<never>({ fsPath: process.cwd() }),
      testValue<never>({}),
      testValue<never>({
        onChange: (listener: () => void) => {
          databaseChanged = listener;
        },
        snapshot: () => ({ workspaces }),
      })
    );
    await provider.resolveWebviewView(
      testValue<never>({
        onDidDispose: vi.fn<() => void>(),
        webview: {
          asWebviewUri: (uri: { fsPath: string }) => ({
            toString: () => `webview:${uri.fsPath}`,
          }),
          cspSource: "webview-csp",
          html: "",
          onDidReceiveMessage: vi.fn<() => void>(),
          options: {},
          postMessage,
        },
      })
    );
    postMessage.mockClear();
    workspaces = [{ path: "/remote", status: "active" }];
    databaseChanged?.();

    await vi.waitFor(() => {
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          projects: projectsSnapshot,
          threads: { threads: [] },
          type: "state",
        })
      );
    });
  });

  test("uses Projects navigation facts without rebuilding Project groups", async () => {
    const workspace = {
      ahead: 0,
      behind: 0,
      changes: 0,
      current: true,
      linked: true,
      name: "linked",
      path: "/linked",
    };
    const snapshot = {
      navigation: {
        current: { projectRoot: "/root", workspace },
        workspaces: [workspace],
      },
    };
    const openWorkspace = vi.fn<() => Promise<void>>(async () => {
      await Promise.resolve();
    });
    vscode.assignWorkspaceColors = false;
    const provider = new MischiefView(
      testValue<never>({
        open: async () => {
          await Promise.resolve();
          return snapshot;
        },
      }),
      testValue<never>({
        onChange: vi.fn<() => void>(),
        openWorkspace,
        snapshot: () => ({ threads: [] }),
      }),
      testValue<never>({ fsPath: process.cwd() }),
      testValue<never>({ get: (_key: string, fallback: unknown) => fallback }),
      testValue<never>(profileDatabase())
    );

    await provider.initialize("/linked");

    expect(openWorkspace.mock.calls).toStrictEqual([["/linked"]]);
    expect(Object.hasOwn(workspace, "color")).toBeTruthy();
    vscode.assignWorkspaceColors = true;
  });

  test("closes the owning VS Code window when another Instance closes its Workspace", async () => {
    let databaseChanged: (() => void) | undefined;
    let workspaces: { path: string; status: "active" | "inactive" }[] = [
      { path: "/workspace", status: "active" },
    ];
    let currentWorkspace: string | undefined = "/workspace";
    const snapshot = projectsFixture({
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
    });
    const closeWorkspace = vi.fn<() => Promise<void>>(async () => {
      await Promise.resolve();
      currentWorkspace = undefined;
    });
    const provider = new MischiefView(
      testValue<never>({
        open: async () => {
          await Promise.resolve();
          return snapshot;
        },
        refresh: async () => {
          await Promise.resolve();
          return workspaces.some((workspace) => workspace.status === "active")
            ? snapshot
            : projectsFixture({ projects: [], ungrouped: [] });
        },
      }),
      testValue<never>({
        closeWorkspace,
        onChange: vi.fn<() => void>(),
        snapshot: () => ({
          ...(isNonEmpty(currentWorkspace)
            ? { workspace: currentWorkspace }
            : {}),
          threads: [],
        }),
      }),
      testValue<never>({ fsPath: process.cwd() }),
      testValue<never>({
        get: (_key: string, fallback: unknown) => fallback,
      }),
      testValue<never>({
        onChange: (listener: () => void) => {
          databaseChanged = listener;
        },
        snapshot: () => ({ workspaces }),
      })
    );
    await provider.initialize("/workspace");
    vscode.executeCommand.mockClear();
    workspaces = [{ path: "/workspace", status: "inactive" }];
    databaseChanged?.();

    await vi.waitFor(() => {
      expect({
        closes: closeWorkspace.mock.calls,
        commands: vscode.executeCommand.mock.calls,
      }).toStrictEqual({
        closes: [[]],
        commands: [["workbench.action.closeWindow"]],
      });
    });
  });

  test("posts command controls to the Navigator", async () => {
    const postMessage = vi.fn<(message: unknown) => void>();
    const provider = new MischiefView(
      testValue<never>({}),
      testValue<never>({
        onChange: vi.fn<() => void>(),
        snapshot: () => ({ threads: [] }),
      }),
      testValue<never>({ fsPath: process.cwd() }),
      testValue<never>({}),
      testValue<never>(profileDatabase())
    );
    await provider.resolveWebviewView(
      testValue<never>({
        onDidDispose: vi.fn<() => void>(),
        webview: {
          asWebviewUri: (uri: { fsPath: string }) => ({
            toString: () => `webview:${uri.fsPath}`,
          }),
          cspSource: "webview-csp",
          html: "",
          onDidReceiveMessage: vi.fn<() => void>(),
          options: {},
          postMessage,
        },
      })
    );
    postMessage.mockClear();

    provider.setAllExpanded(true);
    provider.setAllExpanded(false);
    provider.toggleProjectsMenu();
    provider.configurationChanged();
    expect(postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: "state" })
    );

    expect(
      postMessage.mock.calls.filter(
        ([message]) => testValue<{ type: string }>(message).type !== "state"
      )
    ).toStrictEqual([
      [{ expanded: true, type: "setAllExpanded" }],
      [{ expanded: false, type: "setAllExpanded" }],
      [{ type: "toggleProjectsMenu" }],
    ]);
  });

  test("routes webview action-menu choices to host actions", async () => {
    let receive: ((message: unknown) => void) | undefined;
    const provider = new MischiefView(
      testValue<never>({}),
      testValue<never>({
        onChange: vi.fn<() => void>(),
        snapshot: () => ({ threads: [] }),
      }),
      testValue<never>({ fsPath: process.cwd() }),
      testValue<never>({}),
      testValue<never>(profileDatabase())
    );
    await provider.resolveWebviewView(
      testValue<never>({
        onDidDispose: vi.fn<() => void>(),
        webview: {
          asWebviewUri: (uri: { fsPath: string }) => ({
            toString: () => `webview:${uri.fsPath}`,
          }),
          cspSource: "webview-csp",
          html: "",
          onDidReceiveMessage: (listener: (message: unknown) => void) => {
            receive = listener;
          },
          options: {},
          postMessage: vi.fn<() => void>(),
        },
      })
    );
    const addWorkspace = vi.spyOn(provider, "addWorkspace").mockResolvedValue();
    const refresh = vi.spyOn(provider, "refresh").mockResolvedValue();
    const showSettings = vi
      .spyOn(provider, "showSettings")
      .mockImplementation(() => {});

    receive?.({ type: "addWorkspace" });
    receive?.({ type: "refresh" });
    receive?.({ type: "showSettings" });

    await vi.waitFor(() => {
      expect({
        addWorkspace: addWorkspace.mock.calls,
        refresh: refresh.mock.calls,
        showSettings: showSettings.mock.calls,
      }).toStrictEqual({
        addWorkspace: [[]],
        refresh: [[]],
        showSettings: [[]],
      });
    });
  });

  test("asks before installing a chosen Agent and pins it to the new Thread", async () => {
    const install = vi.fn<() => Promise<void>>(async () => {
      await Promise.resolve();
    });
    const newThread = vi.fn<(_id: string) => Promise<void>>(async () => {
      await Promise.resolve();
    });
    const provider = new MischiefView(
      testValue<never>({}),
      testValue<never>({
        newThread,
        onChange: vi.fn<() => void>(),
        snapshot: () => ({ threads: [], workspace: "/workspace" }),
      }),
      testValue<never>({ fsPath: process.cwd() }),
      testValue<never>({}),
      testValue<never>(profileDatabase()),
      // oxlint-disable-next-line unicorn/no-useless-undefined -- omit the setup slot before Agent manager
      undefined,
      testValue<never>({
        availableAgents: () => [],
        install,
      })
    );
    vscode.showQuickPick.mockResolvedValue({ id: "codex-acp", label: "Codex" });
    vscode.showInformationMessage
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce("Install");
    await provider.newThread();
    expect({
      installs: install.mock.calls,
      threads: newThread.mock.calls,
    }).toStrictEqual({ installs: [], threads: [] });
    await provider.newThread();
    expect({
      installs: install.mock.calls,
      threads: newThread.mock.calls,
    }).toStrictEqual({ installs: [["codex-acp"]], threads: [["codex-acp"]] });
    expect(vscode.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining("updates remain manual"),
      { modal: true },
      "Install"
    );
  });

  test("starts pending Workspace prompts with the installed Agent instead of requiring MagPi", async () => {
    const newThread = vi.fn<(_id: string) => Promise<void>>(async () => {
      await Promise.resolve();
    });
    const provider = new MischiefView(
      testValue<never>({}),
      testValue<never>({
        newThread,
        onChange: vi.fn<() => void>(),
        prompt: async () => {
          await Promise.resolve();
        },
        snapshot: () => ({ threads: [], workspace: "/workspace" }),
      }),
      testValue<never>({ fsPath: process.cwd() }),
      testValue<never>({}),
      testValue<never>(profileDatabase()),
      testValue<never>({
        prompt: () => {
          /* No setup for an installed Agent. */
        },
      }),
      testValue<never>({ availableAgents: () => ["codex-acp"] })
    );
    await provider.newThread(true, "Read issue");
    expect(newThread.mock.calls).toStrictEqual([["codex-acp"]]);
  });

  test("clears Agent setup when the Host reports an installed Agent after activation", async () => {
    const postMessage = vi.fn<(message: unknown) => void>();
    let installed = false;
    const manager = {
      availableAgents: () => (installed ? ["magpi-acp"] : []),
    };
    const provider = new MischiefView(
      testValue<never>({
        refresh: async () =>
          await Promise.resolve(
            projectsFixture({ projects: [], ungrouped: [] })
          ),
      }),
      testValue<never>({
        onChange: vi.fn<() => void>(),
        snapshot: () => ({ selected: { id: null, items: [] }, threads: [] }),
      }),
      testValue<never>({ fsPath: process.cwd() }),
      testValue<never>({ get: (_key: string, fallback: unknown) => fallback }),
      testValue<never>(profileDatabase()),
      testValue<never>({
        prompt: () =>
          installed ? undefined : { id: "agents", message: "Install an Agent" },
      }),
      testValue<never>(manager)
    );
    await provider.initialize();
    await provider.resolveWebviewView(
      testValue<never>({
        onDidDispose: vi.fn<() => void>(),
        webview: {
          asWebviewUri: (uri: { fsPath: string }) => ({
            toString: () => `webview:${uri.fsPath}`,
          }),
          cspSource: "webview-csp",
          html: "",
          onDidReceiveMessage: vi.fn<() => void>(),
          options: {},
          postMessage,
        },
      })
    );
    const states = () =>
      postMessage.mock.calls.flatMap(([message]) => {
        const value = testValue<{ type: string; setup?: unknown }>(message);
        return value.type === "state" ? [value] : [];
      });
    expect(states().at(-1)?.setup).toMatchObject({ id: "agents" });
    installed = true;
    provider.forwardAgentStatuses([
      { id: "magpi-acp", name: "MagPi", state: "current" },
    ]);
    expect(states().at(-1)?.setup).toBeUndefined();
  });

  test("forwards one full Agent snapshot and reads the latest snapshot for Settings", async () => {
    const postMessage = vi.fn<(message: unknown) => void>();
    const magpi: AgentStatus = {
      id: "magpi-acp",
      name: "MagPi",
      state: "waiting",
    };
    const codex: AgentStatus = {
      id: "codex-acp",
      name: "Codex",
      state: "missing",
    };
    let statuses = [magpi, codex];
    const provider = new MischiefView(
      testValue<never>({}),
      testValue<never>({
        onChange: vi.fn<() => void>(),
        snapshot: () => ({ threads: [] }),
      }),
      testValue<never>({ fsPath: process.cwd() }),
      testValue<never>({}),
      testValue<never>(profileDatabase()),
      // oxlint-disable-next-line unicorn/no-useless-undefined -- omit the setup slot before Agent manager
      undefined,
      testValue<never>({ snapshot: () => statuses })
    );
    // Changes before the webview exists are read from the manager on open.
    statuses = [magpi, { ...codex, state: "checking" }];
    provider.forwardAgentStatuses(statuses);
    await provider.resolveWebviewView(
      testValue<never>({
        onDidDispose: vi.fn<() => void>(),
        webview: {
          asWebviewUri: (uri: { fsPath: string }) => ({
            toString: () => `webview:${uri.fsPath}`,
          }),
          cspSource: "webview-csp",
          html: "",
          onDidReceiveMessage: vi.fn<() => void>(),
          options: {},
          postMessage,
        },
      })
    );
    postMessage.mockClear();
    provider.showSettings();
    statuses = [magpi, { ...codex, state: "current" }];
    provider.forwardAgentStatuses(statuses);
    provider.showSettings();
    expect(postMessage.mock.calls).toStrictEqual([
      [
        {
          agents: [magpi, { ...codex, state: "checking" }],
          assignWorkspaceColors: vscode.assignWorkspaceColors,
          defaultAgent: "",
          todoExtensionEnabled: todoExtensionEnabled(),
          type: "showSettings",
        },
      ],
      [{ agents: statuses, type: "agents" }],
      [
        {
          agents: statuses,
          assignWorkspaceColors: vscode.assignWorkspaceColors,
          defaultAgent: "",
          todoExtensionEnabled: todoExtensionEnabled(),
          type: "showSettings",
        },
      ],
    ]);
  });

  test("persists Workspace color assignment from Settings", async () => {
    const postMessage = vi.fn<(message: unknown) => void>();
    let receive: ((message: unknown) => void) | undefined;
    vscode.assignWorkspaceColors = true;
    vscode.updateConfiguration.mockImplementation(async (_key, value) => {
      await Promise.resolve();
      vscode.assignWorkspaceColors = testValue<boolean>(value);
    });
    const provider = new MischiefView(
      testValue<never>({}),
      testValue<never>({
        onChange: vi.fn<() => void>(),
        snapshot: () => ({ threads: [] }),
      }),
      testValue<never>({ fsPath: process.cwd() }),
      testValue<never>({}),
      testValue<never>(profileDatabase())
    );
    await provider.resolveWebviewView(
      testValue<never>({
        onDidDispose: vi.fn<() => void>(),
        webview: {
          asWebviewUri: (uri: { fsPath: string }) => ({
            toString: () => `webview:${uri.fsPath}`,
          }),
          cspSource: "webview-csp",
          html: "",
          onDidReceiveMessage: (listener: (message: unknown) => void) => {
            receive = listener;
          },
          options: {},
          postMessage,
        },
      })
    );
    postMessage.mockClear();

    provider.showSettings();
    receive?.({ type: "setAssignWorkspaceColors", value: false });
    await vi.waitFor(() => {
      expect(vscode.updateConfiguration).toHaveBeenCalledWith(
        "assignWorkspaceColors",
        false,
        1
      );
    });
    provider.showSettings();

    expect(postMessage.mock.calls).toStrictEqual([
      [
        {
          agents: [],
          assignWorkspaceColors: true,
          defaultAgent: "",
          todoExtensionEnabled: todoExtensionEnabled(),
          type: "showSettings",
        },
      ],
      [
        {
          agents: [],
          assignWorkspaceColors: false,
          defaultAgent: "",
          todoExtensionEnabled: todoExtensionEnabled(),
          type: "showSettings",
        },
      ],
    ]);
    const directory = await mkdtemp(
      path.join(os.tmpdir(), "mischief-todo-view-")
    );
    const previousDir = process.env.PI_CODING_AGENT_DIR;
    try {
      await writeFile(
        path.join(directory, "settings.json"),
        JSON.stringify({ packages: ["npm:@juicesharp/rpiv-todo"] })
      );
      process.env.PI_CODING_AGENT_DIR = directory;
      receive?.({ type: "setTodoExtensionEnabled", value: false });
      await vi.waitFor(() => {
        expect(todoExtensionEnabled(directory)).toBeFalsy();
      });
      expect(postMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({
          todoExtensionEnabled: false,
          type: "showSettings",
        })
      );
    } finally {
      if (previousDir === undefined) {
        delete process.env.PI_CODING_AGENT_DIR;
      } else {
        process.env.PI_CODING_AGENT_DIR = previousDir;
      }
      await rm(directory, { force: true, recursive: true });
    }
    receive?.({ id: "codex-acp", type: "setDefaultAgent" });
    await vi.waitFor(() => {
      expect(vscode.updateConfiguration).toHaveBeenCalledWith(
        "defaultAgent",
        "codex-acp",
        1
      );
    });
    vscode.updateConfiguration.mockReset();
    vscode.assignWorkspaceColors = true;
  });

  test("opens file links from transcript Markdown in the owning Workspace", async () => {
    let receive: ((message: unknown) => void) | undefined;
    const workspace = process.cwd();
    const { showTextDocument } = vscode;
    showTextDocument.mockClear();
    const provider = new MischiefView(
      testValue<never>({}),
      testValue<never>({
        onChange: vi.fn<() => void>(),
        snapshot: () => ({ threads: [], workspace }),
      }),
      testValue<never>({ fsPath: process.cwd() }),
      testValue<never>({}),
      testValue<never>(profileDatabase())
    );
    await provider.resolveWebviewView(
      testValue<never>({
        onDidDispose: vi.fn<() => void>(),
        webview: {
          asWebviewUri: (uri: { fsPath: string }) => ({
            toString: () => `webview:${uri.fsPath}`,
          }),
          cspSource: "webview-csp",
          html: "",
          onDidReceiveMessage: (listener: (message: unknown) => void) => {
            receive = listener;
          },
          options: {},
          postMessage: vi.fn<() => void>(),
        },
      })
    );

    receive?.({
      href: pathToFileURL(path.join(workspace, "src/view.ts")).href,
      type: "openTranscriptLink",
    });

    await vi.waitFor(() => {
      expect(showTextDocument).toHaveBeenCalledExactlyOnceWith(
        { fsPath: path.join(workspace, "src/view.ts") },
        { preview: true }
      );
    });
  });

  test("opens a unique basename reference at its line", async () => {
    let receive: ((message: unknown) => void) | undefined;
    const workspace = process.cwd();
    const file = path.join(workspace, "src/view.ts");
    vscode.showTextDocument.mockClear();
    vscode.findFiles.mockReset().mockResolvedValue([{ fsPath: file }]);
    const provider = new MischiefView(
      testValue<never>({}),
      testValue<never>({
        onChange: vi.fn<() => void>(),
        snapshot: () => ({ threads: [], workspace }),
      }),
      testValue<never>({ fsPath: process.cwd() }),
      testValue<never>({}),
      testValue<never>(profileDatabase())
    );
    await provider.resolveWebviewView(
      testValue<never>({
        onDidDispose: vi.fn<() => void>(),
        webview: {
          asWebviewUri: (uri: { fsPath: string }) => ({
            toString: () => `webview:${uri.fsPath}`,
          }),
          cspSource: "webview-csp",
          html: "",
          onDidReceiveMessage: (listener: (message: unknown) => void) => {
            receive = listener;
          },
          options: {},
          postMessage: vi.fn<() => void>(),
        },
      })
    );

    receive?.({ href: "view.ts#L12", type: "openTranscriptLink" });

    await vi.waitFor(() => {
      expect(vscode.showTextDocument).toHaveBeenCalledExactlyOnceWith(
        { fsPath: file },
        {
          preview: true,
          selection: {
            end: { character: 0, line: 11 },
            start: { character: 0, line: 11 },
          },
        }
      );
    });
    vscode.findFiles.mockReset().mockResolvedValue([]);
  });

  test("renders Markdown without allowing raw HTML", async () => {
    const postMessage = vi.fn<(message: unknown) => void>();
    const webview = {
      asWebviewUri: (uri: { fsPath: string }) => ({
        toString: () => `webview:${uri.fsPath}`,
      }),
      cspSource: "webview-csp",
      html: "",
      onDidReceiveMessage: vi.fn<() => void>(),
      options: {},
      postMessage,
    };
    const view = {
      onDidDispose: vi.fn<() => void>(),
      webview,
    };
    const threads = {
      onChange: vi.fn<() => void>(),
      snapshot: () => ({
        selected: {
          items: [
            {
              id: "assistant-1",
              kind: "assistant",
              text: "**Bold** <script>alert(1)</script> [Open](file:///workspace/src/view.ts) `RoundReview.swift:27` and `Sources/View/PlayerInput.swift:307–308`. [`EditScorecard.swift:87`](Sources/Game/EditScorecard.swift#L87)\n\n```typescript\nconst answer: number = 42;\n```",
            },
          ],
        },
        threads: [],
      }),
    };
    const provider = new MischiefView(
      testValue<never>({}),
      testValue<never>(threads),
      testValue<never>({
        fsPath: process.cwd(),
      }),
      testValue<never>({}),
      testValue<never>(profileDatabase())
    );

    await provider.resolveWebviewView(testValue<never>(view));

    const state = testValue<{
      threads: { selected: { items: { html: string }[] } };
    }>(postMessage.mock.calls.at(-1)?.[0]);
    const html = state.threads.selected.items[0]?.html;
    expect(
      html?.startsWith(
        '<p><strong>Bold</strong> &lt;script&gt;alert(1)&lt;/script&gt; <a href="file:///workspace/src/view.ts">Open</a> <a href="RoundReview.swift#L27"><code>RoundReview.swift:27</code></a> and <a href="Sources/View/PlayerInput.swift#L307"><code>Sources/View/PlayerInput.swift:307–308</code></a>. <a href="Sources/Game/EditScorecard.swift#L87"><code>EditScorecard.swift:87</code></a></p>\n'
      )
    ).toBeTruthy();
    expect({
      darkTheme: html.includes("github-dark"),
      darkTokens: html.includes("--shiki-dark:"),
      highlighted: html.includes('<pre class="shiki shiki-themes'),
      lightTheme: html.includes("github-light"),
      lightTokens: html.includes("--shiki-light:"),
    }).toStrictEqual({
      darkTheme: true,
      darkTokens: true,
      highlighted: true,
      lightTheme: true,
      lightTokens: true,
    });
  });
});
