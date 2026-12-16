import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import type { ThreadData } from "../../shared/threads/record.js";
import { selectThread, snapshot } from "./library.js";
import type { ThreadNotice } from "./threads.js";

// oxlint-disable-next-line typescript/strict-void-return -- execFile provides a custom promisified implementation.
const run = promisify(execFile);

export type NotificationAction =
  | { kind: "none" }
  | { kind: "choice" }
  | { kind: "textReply" }
  | { kind: "openVSCode"; options?: { threadId: string } }
  | { kind: "openMischief" }
  | { kind: "openThread"; options: { threadId: string } };

export interface NotificationRequest {
  message: string;
  reason: string;
  action: Exclude<NotificationAction, { kind: "choice" | "textReply" }>;
  actions?: NotificationChoice[];
}

const noticeCopy = {
  completed: {
    fallback: "Open the Thread to see the result.",
    reason: "✅ Agent Completed",
  },
  error: {
    fallback: "Open the Thread to review the error.",
    reason: "❌ Agent Errored",
  },
  waiting: {
    fallback: "Open the Thread to respond.",
    reason: "❓ Agent Needs Input",
  },
} satisfies Record<ThreadNotice, { fallback: string; reason: string }>;

const graphemes = new Intl.Segmenter();
const shortenLine = (text: string, maximum: number): string => {
  const line = text.replaceAll(/\s+/gu, " ").trim();
  if (line.length <= maximum) {
    return line;
  }
  let end = 0;
  for (const { segment } of graphemes.segment(line)) {
    if (end + segment.length >= maximum) {
      break;
    }
    end += segment.length;
  }
  return `${line.slice(0, end).trimEnd()}…`;
};

export const threadNotification = (
  notice: ThreadNotice,
  thread: Pick<ThreadData, "id" | "name">,
  workspace: { name: string; projectRoot: string | null; branch?: string },
  preview?: string
): NotificationRequest => {
  const { branch, name, projectRoot } = workspace;
  const location =
    projectRoot === null
      ? shortenLine(name, 45)
      : `${shortenLine(path.basename(projectRoot), 28)} - ${shortenLine(branch === undefined || branch === "" ? name : branch, 45)}`;
  const { fallback, reason } = noticeCopy[notice];
  return {
    action: { kind: "openThread", options: { threadId: thread.id } },
    message: `📁 ${location}\n🧵 ${shortenLine(thread.name, 48)}\n🤖 ${shortenLine(preview ?? "", 120) || fallback}`,
    reason,
  };
};

interface NotificationChoice {
  id: string;
  title: string;
  action: Exclude<NotificationAction, { kind: "none" }>;
}

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseAction = (value: unknown): NotificationAction => {
  if (isRecord(value)) {
    switch (value.kind) {
      case "choice":
      case "none":
      case "openMischief":
      case "textReply": {
        if (value.options === undefined) {
          return { kind: value.kind };
        }
        break;
      }
      case "openThread":
      case "openVSCode": {
        if (value.kind === "openVSCode" && value.options === undefined) {
          return { kind: "openVSCode" };
        }
        if (
          isRecord(value.options) &&
          typeof value.options.threadId === "string" &&
          uuid.test(value.options.threadId)
        ) {
          return {
            kind: value.kind,
            options: { threadId: value.options.threadId.toLowerCase() },
          };
        }
        break;
      }
      default: {
        break;
      }
    }
  }
  throw new TypeError("Invalid notification action or options");
};

const isActionId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-zA-Z0-9_-]{1,64}$/u.test(value);

const isText = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.length <= max;

const parseChoice = (value: unknown): NotificationChoice => {
  if (!isRecord(value) || !isActionId(value.id) || !isText(value.title, 60)) {
    throw new TypeError("Invalid notification menu item");
  }
  const action = parseAction(value.action);
  if (action.kind === "none") {
    throw new TypeError("A notification menu item needs an action");
  }
  return { action, id: value.id, title: value.title };
};

const inboxPath = (): string =>
  path.join(homedir(), "Library/Application Support/Mischief/Notifications");

const missing = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === "ENOENT";

export const parseNotification = (request: unknown): NotificationRequest => {
  if (
    !isRecord(request) ||
    !isText(request.message, 500) ||
    !isText(request.reason, 100)
  ) {
    throw new TypeError("Invalid notification message or reason");
  }
  const action = parseAction(request.action);
  if (action.kind === "choice" || action.kind === "textReply") {
    throw new TypeError("Choices and text replies require a menu item");
  }
  const { actions } = request;
  if (
    actions !== undefined &&
    (!Array.isArray(actions) || actions.length > 4)
  ) {
    throw new TypeError("Expected up to four notification actions");
  }
  const menu = actions?.map(parseChoice);
  if (menu && new Set(menu.map(({ id }) => id)).size !== menu.length) {
    throw new TypeError("Notification menu actions need unique IDs");
  }
  return {
    action,
    actions: menu,
    message: request.message,
    reason: request.reason,
  };
};

export const postNotification = async (
  request: NotificationRequest
): Promise<string> => {
  const notifier = path.join(homedir(), "Applications/Mischief Notifier.app");
  const inbox = inboxPath();
  await mkdir(inbox, { mode: 0o700, recursive: true });
  const directory = await lstat(inbox);
  if (
    !directory.isDirectory() ||
    directory.uid !== process.getuid?.() ||
    directory.mode % 0o100 !== 0
  ) {
    throw new Error("Mischief notification directory must be private");
  }
  const id = randomUUID();
  const file = path.join(inbox, `${id}.json`);
  const hostSocket =
    process.env.MISCHIEF_HOST_SOCKET ??
    path.join(homedir(), "Library/Application Support/Mischief/host.sock");
  await writeFile(file, JSON.stringify({ ...request, hostSocket }), {
    flag: "wx",
    mode: 0o600,
  });
  try {
    await run("/usr/bin/open", ["-g", "-a", notifier, file], { timeout: 5000 });
  } catch (error) {
    await unlink(file).catch(() => null);
    throw error;
  }
  return id;
};

export const postThreadNotification = async (
  notice: ThreadNotice,
  thread: Pick<ThreadData, "id" | "name">,
  workspace: { name: string; path: string; projectRoot: string | null },
  preview?: string
): Promise<void> => {
  let branch: string | undefined;
  if (workspace.projectRoot !== null) {
    const output = await run("git", ["branch", "--show-current"], {
      cwd: workspace.path,
      timeout: 1500,
    }).catch(() => ({ stdout: "" }));
    branch = output.stdout.trim();
  }
  await postNotification(
    threadNotification(notice, thread, { ...workspace, branch }, preview)
  );
};

export const openThreadInVSCode = async (
  thread: { id: string; workspace: string },
  profileDirectory?: string
): Promise<void> => {
  await selectThread(thread.workspace, thread.id, profileDirectory);
  await run("/usr/bin/open", ["-b", "com.microsoft.VSCode", thread.workspace], {
    timeout: 5000,
  });
};

export const openNotifiedThread = async (
  thread: Pick<ThreadData, "id" | "workspace" | "lastPromptClient">,
  profileDirectory?: string
): Promise<{ client: "macos"; threadId: string } | { client: "vscode" }> => {
  if (thread.lastPromptClient === "macos") {
    const library = await snapshot(profileDirectory);
    if (
      !library.workspaces.some(
        ({ path: workspace }) => workspace === thread.workspace
      )
    ) {
      throw new Error("Thread is not in an active Workspace");
    }
    return { client: "macos", threadId: thread.id };
  }
  await openThreadInVSCode(thread, profileDirectory);
  return { client: "vscode" };
};

export const takeNotificationResponse = async (
  id: unknown
): Promise<{ actionId: string; text?: string } | null> => {
  if (typeof id !== "string" || !uuid.test(id)) {
    throw new TypeError("Invalid notification ID");
  }
  const file = path.join(inboxPath(), `${id.toLowerCase()}.response`);
  try {
    const value: unknown = JSON.parse(await readFile(file, "utf-8"));
    if (
      typeof value !== "object" ||
      value === null ||
      !("actionId" in value) ||
      !isActionId(value.actionId) ||
      ("text" in value &&
        (typeof value.text !== "string" || value.text.length > 2000))
    ) {
      throw new TypeError("Invalid notification response");
    }
    await unlink(file);
    return "text" in value && typeof value.text === "string"
      ? { actionId: value.actionId, text: value.text }
      : { actionId: value.actionId };
  } catch (error) {
    if (missing(error)) {
      return null;
    }
    throw error;
  }
};
