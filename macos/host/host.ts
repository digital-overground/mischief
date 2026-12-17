/* oxlint-disable promise/prefer-await-to-then, promise/prefer-await-to-callbacks -- async work is dispatched from synchronous stdin events */
import { once } from "node:events";
import { chmod, lstat, mkdir, realpath, rm } from "node:fs/promises";
import { createServer } from "node:net";
import type { Socket } from "node:net";
import { homedir, userInfo } from "node:os";
import path from "node:path";

import type {
  CreateElicitationResponse,
  ElicitationContentValue,
  RequestPermissionResponse,
} from "@agentclientprotocol/sdk";

import { isAbsoluteProfilePath } from "../../shared/profile/profile-files.js";
import {
  sourceBranches,
  getGitHubIssueRepository,
} from "../../shared/projects/git.js";
import { isThreadClient } from "../../shared/threads/record.js";
import { HostAcpManager } from "./acp-manager.js";
import { userShellEnvironment } from "./acp.js";
import { HostAgentInstaller } from "./agent-installer.js";
import { HostAppSettings } from "./app-settings.js";
import { workspaceContextItems } from "./context.js";
import { findMyProjects } from "./find-my-projects.js";
import {
  activateWorkspace,
  deactivateWorkspace,
  selectThread,
  snapshot,
} from "./library.js";
import {
  openNotifiedThread,
  openThreadInVSCode,
  parseNotification,
  postNotification,
  postThreadNotification,
  takeNotificationResponse,
} from "./notification.js";
import { writeClient } from "./output.js";
import { acquireHostOwnership, acquireProfileOwnership } from "./ownership.js";
import {
  activateDiscoveredWorkspace,
  activeProject,
  projectCreate,
  projectIssues,
  projectPreview,
  saveProject,
  workspaceInventory,
  workspaceStatuses,
} from "./projects.js";
import { HostThreads } from "./threads.js";
import type { ThreadNotice } from "./threads.js";

interface ProjectChoice {
  command: string;
  selected: string[];
  hashes: Record<string, string>;
}
const isProjectChoice = (value: unknown): value is ProjectChoice =>
  typeof value === "object" &&
  value !== null &&
  "command" in value &&
  typeof value.command === "string" &&
  value.command.length <= 32_768 &&
  "selected" in value &&
  Array.isArray(value.selected) &&
  value.selected.length <= 1000 &&
  value.selected.every((entry: unknown) => typeof entry === "string") &&
  "hashes" in value &&
  typeof value.hashes === "object" &&
  value.hashes !== null &&
  !Array.isArray(value.hashes) &&
  Object.values(value.hashes).every(
    (hash) => typeof hash === "string" && /^[0-9a-f]{64}$|^missing$/u.test(hash)
  );

const MAX_CLIENT_INPUT = 8 * 1024 * 1024;
const clients = new Set<Socket>();
const daemon = process.argv.includes("--daemon");
const send = (message: unknown): void => {
  const line = `${JSON.stringify(message)}\n`;
  if (daemon) {
    for (const client of clients) {
      writeClient(client, line);
    }
  } else {
    process.stdout.write(line);
  }
};
let badge = 0;
let view = "home";
let pending = "";
let previous: Awaited<ReturnType<typeof snapshot>> | undefined;
let hostThreads: HostThreads | undefined;
let refreshing = false;
const state = (): void => {
  send({ badge, pid: process.pid, type: "state", view });
};

const notifyThread = async (
  notice: ThreadNotice,
  { id, name, workspace }: { id: string; name: string; workspace: string },
  preview?: string
): Promise<void> => {
  if (process.env.MISCHIEF_DISABLE_THREAD_NOTIFICATIONS === "1") {
    return;
  }
  const library = await snapshot(process.env.MISCHIEF_PROFILE_DB);
  const location = library.workspaces.find((item) => item.path === workspace);
  if (location) {
    await postThreadNotification(notice, { id, name }, location, preview);
  }
};

const refresh = async (): Promise<void> => {
  if (refreshing) {
    return;
  }
  refreshing = true;
  try {
    const library = await snapshot(process.env.MISCHIEF_PROFILE_DB);
    const attention =
      hostThreads
        ?.snapshot()
        .filter(
          (thread) =>
            library.workspaces.some(
              (workspace) => workspace.path === thread.workspace
            ) &&
            (thread.status === "waiting" || thread.status === "error")
        ).length ?? 0;
    const current = { ...library, attention };
    if (JSON.stringify(current) !== JSON.stringify(previous)) {
      previous = current;
      badge = current.attention;
      state();
      send({
        attention: current.attention,
        type: "library",
        workspaces: current.workspaces,
      });
    }
  } catch (error) {
    process.stderr.write(`Profile read failed: ${String(error)}\n`);
  } finally {
    refreshing = false;
  }
};

const permissionResponse = (value: unknown): RequestPermissionResponse => {
  if (
    typeof value !== "object" ||
    value === null ||
    !("outcome" in value) ||
    typeof value.outcome !== "object" ||
    value.outcome === null ||
    !("outcome" in value.outcome)
  ) {
    throw new Error("Invalid ACP permission response");
  }
  if (value.outcome.outcome === "cancelled") {
    return { outcome: { outcome: "cancelled" } };
  }
  if (
    value.outcome.outcome === "selected" &&
    "optionId" in value.outcome &&
    typeof value.outcome.optionId === "string"
  ) {
    return {
      outcome: { optionId: value.outcome.optionId, outcome: "selected" },
    };
  }
  throw new Error("Invalid ACP permission response");
};

const elicitationValue = (value: unknown): ElicitationContentValue => {
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    (Array.isArray(value) &&
      value.every((candidate) => typeof candidate === "string"))
  ) {
    return value;
  }
  throw new Error("Invalid ACP elicitation value");
};

const elicitationResponse = (value: unknown): CreateElicitationResponse => {
  if (typeof value !== "object" || value === null || !("action" in value)) {
    throw new Error("Invalid ACP elicitation response");
  }
  if (value.action === "cancel" || value.action === "decline") {
    return { action: value.action };
  }
  if (
    value.action !== "accept" ||
    !("content" in value) ||
    typeof value.content !== "object" ||
    value.content === null
  ) {
    throw new Error("Invalid ACP elicitation response");
  }
  const content: Record<string, ElicitationContentValue> = {};
  for (const [name, candidate] of Object.entries(value.content)) {
    content[name] = elicitationValue(candidate);
  }
  return { action: "accept", content };
};

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const promptImages = (value: unknown): { data: string; mimeType: string }[] => {
  if (!Array.isArray(value) || value.length > 20) {
    throw new TypeError("Invalid Thread prompt images");
  }
  const candidates: unknown[] = value;
  const images: { data: string; mimeType: string }[] = [];
  for (const image of candidates) {
    if (
      typeof image !== "object" ||
      image === null ||
      !("data" in image) ||
      typeof image.data !== "string" ||
      image.data.length === 0 ||
      !("mimeType" in image) ||
      typeof image.mimeType !== "string" ||
      image.mimeType.length === 0 ||
      image.mimeType.length > 256
    ) {
      throw new TypeError("Invalid Thread prompt images");
    }
    images.push({ data: image.data, mimeType: image.mimeType });
  }
  if (images.reduce((size, image) => size + image.data.length, 0) > 7_000_000) {
    throw new TypeError(
      "Images exceed the 7 MB limit. Remove an image or send a smaller one."
    );
  }
  return images;
};

// oxlint-disable-next-line complexity -- validates and routes each IPC command
const command = (
  message: unknown,
  acp?: HostAcpManager,
  threads?: HostThreads,
  installer?: HostAgentInstaller,
  appSettings?: HostAppSettings,
  reply: (message: unknown) => void = send
): void => {
  if (
    typeof message !== "object" ||
    message === null ||
    !("type" in message) ||
    message.type !== "command" ||
    !("action" in message) ||
    typeof message.action !== "string"
  ) {
    return;
  }
  const candidate = "path" in message ? message.path : undefined;
  const threadId = "threadId" in message ? message.threadId : undefined;
  const client = "client" in message ? message.client : undefined;
  const requestId = "requestId" in message ? message.requestId : undefined;
  const respond = (operation: () => unknown): void => {
    if (typeof requestId !== "string" || requestId.length > 128) {
      return;
    }
    Promise.resolve()
      .then(operation)
      .then((value) => {
        reply({ requestId, type: "result", value });
      })
      .catch((error: unknown) => {
        reply({
          ...(typeof error === "object" &&
          error !== null &&
          "authentication" in error
            ? { authentication: error.authentication }
            : {}),
          error: errorMessage(error),
          requestId,
          type: "result",
        });
      });
  };
  const agentId = "agentId" in message ? message.agentId : undefined;
  const cwd = "cwd" in message ? message.cwd : undefined;
  const project = "project" in message ? message.project : undefined;
  const projectRoot = async (): Promise<string> => {
    if (typeof project !== "string") {
      throw new TypeError("Invalid Project request");
    }
    return await activeProject(project, process.env.MISCHIEF_PROFILE_DB);
  };
  const projectChoice = (): ProjectChoice => {
    const choice = "choice" in message ? message.choice : undefined;
    if (!isProjectChoice(choice)) {
      throw new TypeError("Invalid Project setup selection");
    }
    return choice;
  };
  switch (message.action) {
    case "appSettings": {
      respond(() => {
        if (!appSettings) {
          throw new Error("Mischief Settings are unavailable");
        }
        return appSettings.snapshot();
      });
      break;
    }
    case "setAppSetting": {
      respond(() => {
        if (!appSettings) {
          throw new Error("Mischief Settings are unavailable");
        }
        const settings = appSettings.set(
          "key" in message ? message.key : undefined,
          "value" in message ? message.value : undefined,
          "onlyIfUnset" in message && message.onlyIfUnset === true
        );
        send({ settings, type: "appSettings" });
        return settings;
      });
      break;
    }
    case "workspaceContext": {
      respond(async () => {
        if (typeof candidate !== "string" || candidate.length > 4096) {
          throw new TypeError("Invalid Workspace path");
        }
        const library = await snapshot(process.env.MISCHIEF_PROFILE_DB);
        if (
          !library.workspaces.some(
            (workspace) => workspace.path === candidate
          ) ||
          (await realpath(candidate)) !== candidate
        ) {
          throw new TypeError("Workspace is not active in Mischief");
        }
        return await workspaceContextItems(candidate);
      });
      break;
    }
    case "findMyProjects": {
      respond(
        async () => await findMyProjects(process.env.MISCHIEF_PROFILE_DB)
      );
      break;
    }
    case "workspaceActivateFromHistory": {
      respond(async () => {
        if (!isAbsoluteProfilePath(candidate) || candidate.length > 4096) {
          throw new TypeError("Invalid Workspace path");
        }
        await activateWorkspace(candidate, process.env.MISCHIEF_PROFILE_DB, {
          exactPath: true,
        });
        await refresh();
        return true;
      });
      break;
    }
    case "workspaceInventory": {
      respond(
        async () => await workspaceInventory(process.env.MISCHIEF_PROFILE_DB)
      );
      break;
    }
    case "workspaceStatus": {
      respond(
        async () => await workspaceStatuses(process.env.MISCHIEF_PROFILE_DB)
      );
      break;
    }
    case "workspaceActivateDiscovered": {
      respond(async () => {
        const profile = process.env.MISCHIEF_PROFILE_DB;
        if (typeof candidate !== "string" || candidate.length > 4096) {
          throw new TypeError("Invalid Workspace path");
        }
        await activateDiscoveredWorkspace(candidate, profile);
        await refresh();
        return true;
      });
      break;
    }
    case "projectPreview": {
      respond(async () => await projectPreview(await projectRoot()));
      break;
    }
    case "projectSave": {
      respond(async () => {
        const root = await projectRoot();
        await saveProject(root, projectChoice());
        return {};
      });
      break;
    }
    case "projectBranches": {
      respond(async () => await sourceBranches(await projectRoot()));
      break;
    }
    case "projectIssueRepository": {
      respond(async () => await getGitHubIssueRepository(await projectRoot()));
      break;
    }
    case "projectIssues": {
      respond(async () => {
        const provider = "provider" in message ? message.provider : undefined;
        const repository =
          "repository" in message ? message.repository : undefined;
        if (
          (provider !== "github" && provider !== "linear") ||
          (repository !== undefined &&
            (typeof repository !== "string" || repository.length > 256))
        ) {
          throw new TypeError("Invalid Project issues request");
        }
        return await projectIssues(await projectRoot(), provider, repository);
      });
      break;
    }
    case "projectCreate": {
      respond(async () => {
        const root = await projectRoot();
        const name = "name" in message ? message.name : undefined;
        const source = "sourceRef" in message ? message.sourceRef : undefined;
        if (
          typeof name !== "string" ||
          name.length > 128 ||
          (source !== undefined &&
            (typeof source !== "string" || source.length > 256))
        ) {
          throw new TypeError("Invalid Workspace creation request");
        }
        const result = await projectCreate(
          root,
          name,
          source,
          projectChoice(),
          process.env.MISCHIEF_PROFILE_DB
        );
        await refresh();
        return result;
      });
      break;
    }
    case "agentStatus": {
      respond(async () => {
        if (!installer) {
          throw new TypeError("Invalid Agent status request");
        }
        return await installer.status();
      });
      break;
    }
    case "agentInstall": {
      respond(async () => {
        if (!installer || typeof agentId !== "string") {
          throw new TypeError("Invalid Agent install request");
        }
        return await installer.install(agentId);
      });
      break;
    }
    case "agentAuthenticate": {
      const methodId = "methodId" in message ? message.methodId : undefined;
      respond(async () => {
        if (
          !acp ||
          typeof agentId !== "string" ||
          typeof methodId !== "string" ||
          methodId.length > 256 ||
          typeof cwd !== "string" ||
          !path.isAbsolute(cwd) ||
          cwd.length > 4096
        ) {
          throw new TypeError("Invalid Agent authentication request");
        }
        await acp.authenticate(agentId, cwd, methodId);
        return {};
      });
      break;
    }
    case "agentHistory": {
      const paged = "paged" in message && message.paged === true;
      const cursor = "cursor" in message ? message.cursor : undefined;
      const pageSize = "pageSize" in message ? message.pageSize : undefined;
      respond(async () => {
        if (
          !acp ||
          typeof agentId !== "string" ||
          typeof cwd !== "string" ||
          cwd.length > 4096
        ) {
          throw new TypeError("Invalid Agent history request");
        }
        if (!paged) {
          return await acp.history(agentId, cwd);
        }
        if (
          cursor !== undefined &&
          (typeof cursor !== "string" ||
            cursor.length === 0 ||
            cursor.length > 4096)
        ) {
          throw new TypeError("Invalid Thread History cursor");
        }
        if (
          pageSize !== undefined &&
          (typeof pageSize !== "number" ||
            !Number.isSafeInteger(pageSize) ||
            pageSize < 1 ||
            pageSize > 50)
        ) {
          throw new TypeError("Invalid Thread History page size");
        }
        return await acp.historyPage(agentId, cwd, cursor, pageSize);
      });
      break;
    }
    case "threadAdopt": {
      const sessionId = "sessionId" in message ? message.sessionId : undefined;
      respond(async () => {
        if (
          !threads ||
          typeof agentId !== "string" ||
          typeof cwd !== "string" ||
          typeof threadId !== "string" ||
          typeof sessionId !== "string"
        ) {
          throw new TypeError("Invalid Thread adoption request");
        }
        return await threads.adopt(agentId, cwd, threadId, sessionId);
      });
      break;
    }
    case "threadCreate": {
      const deferSession =
        "deferSession" in message ? message.deferSession : false;
      respond(async () => {
        if (
          !threads ||
          typeof agentId !== "string" ||
          agentId.length > 128 ||
          typeof cwd !== "string" ||
          cwd.length > 4096 ||
          typeof deferSession !== "boolean"
        ) {
          throw new TypeError("Invalid Thread create request");
        }
        return await threads.create(
          agentId,
          cwd,
          typeof threadId === "string" ? threadId : undefined,
          deferSession
        );
      });
      break;
    }
    case "threadLoad": {
      respond(async () => {
        if (!threads || typeof threadId !== "string") {
          throw new TypeError("Invalid Thread load request");
        }
        return await threads.load(threadId);
      });
      break;
    }
    case "threadPrompt": {
      const text = "text" in message ? message.text : undefined;
      const images = "images" in message ? message.images : [];
      respond(async () => {
        if (
          !threads ||
          typeof threadId !== "string" ||
          typeof text !== "string" ||
          text.length > 1_000_000 ||
          (client !== undefined && !isThreadClient(client))
        ) {
          throw new TypeError("Invalid Thread prompt request");
        }
        let start: { agentId: string; workspace: string } | undefined;
        if (agentId !== undefined || cwd !== undefined) {
          if (
            typeof agentId !== "string" ||
            typeof cwd !== "string" ||
            cwd.length > 4096
          ) {
            throw new TypeError("Invalid new Thread prompt request");
          }
          start = { agentId, workspace: cwd };
        }
        return await threads.prompt(
          threadId,
          text,
          promptImages(images),
          client,
          start
        );
      });
      break;
    }
    case "threadSteer": {
      const operation = "operation" in message ? message.operation : undefined;
      const promptId = "promptId" in message ? message.promptId : undefined;
      respond(async () => {
        if (
          !threads ||
          typeof threadId !== "string" ||
          (operation !== "clear" &&
            operation !== "remove" &&
            operation !== "send") ||
          (operation !== "clear" && typeof promptId !== "string")
        ) {
          throw new TypeError("Invalid Thread steering request");
        }
        await threads.steer(
          threadId,
          operation,
          typeof promptId === "string" ? promptId : undefined
        );
        return {};
      });
      break;
    }
    case "threadTranscript": {
      const cursor = "cursor" in message ? message.cursor : undefined;
      respond(async () => {
        if (
          !threads ||
          typeof threadId !== "string" ||
          (cursor !== undefined &&
            (typeof cursor !== "number" ||
              !Number.isSafeInteger(cursor) ||
              cursor < 0))
        ) {
          throw new TypeError("Invalid Thread transcript request");
        }
        return await threads.transcript(threadId, cursor);
      });
      break;
    }
    case "threadFork": {
      const forkId = "forkId" in message ? message.forkId : undefined;
      const messageId = "messageId" in message ? message.messageId : undefined;
      respond(async () => {
        if (
          !threads ||
          typeof threadId !== "string" ||
          typeof forkId !== "string" ||
          typeof messageId !== "string"
        ) {
          throw new TypeError("Invalid Thread fork request");
        }
        return await threads.forkMessage(threadId, forkId, messageId);
      });
      break;
    }
    case "threadRename": {
      const name = "name" in message ? message.name : undefined;
      respond(async () => {
        if (
          !threads ||
          typeof threadId !== "string" ||
          typeof name !== "string"
        ) {
          throw new TypeError("Invalid Thread rename request");
        }
        await threads.rename(threadId, name);
        return {};
      });
      break;
    }
    case "threadRemove": {
      respond(async () => {
        if (!threads || typeof threadId !== "string") {
          throw new TypeError("Invalid Thread remove request");
        }
        await threads.remove(threadId);
        return {};
      });
      break;
    }
    case "threadRetry": {
      respond(async () => {
        if (
          !threads ||
          typeof threadId !== "string" ||
          (client !== undefined && !isThreadClient(client))
        ) {
          throw new TypeError("Invalid Thread retry request");
        }
        await threads.retry(threadId, client);
        return {};
      });
      break;
    }
    case "threadSetConfig": {
      const configId = "configId" in message ? message.configId : undefined;
      const value = "value" in message ? message.value : undefined;
      respond(async () => {
        if (
          !threads ||
          typeof threadId !== "string" ||
          typeof configId !== "string" ||
          configId.length === 0 ||
          configId.length > 256 ||
          (typeof value !== "string" && typeof value !== "boolean") ||
          (typeof value === "string" && value.length > 10_000)
        ) {
          throw new TypeError("Invalid Thread configuration request");
        }
        await threads.setConfig(threadId, configId, value);
        return {};
      });
      break;
    }
    case "threadCancel": {
      respond(async () => {
        if (!threads || typeof threadId !== "string") {
          throw new TypeError("Invalid Thread cancel request");
        }
        await threads.cancel(threadId);
        return {};
      });
      break;
    }
    case "acpRespondPermission": {
      const interactionId =
        "interactionId" in message ? message.interactionId : undefined;
      const response = "response" in message ? message.response : undefined;
      respond(() => {
        if (!acp || typeof interactionId !== "string") {
          throw new TypeError("Invalid ACP permission request");
        }
        acp.respondPermission(interactionId, permissionResponse(response));
        return {};
      });
      break;
    }
    case "acpRespondElicitation": {
      const interactionId =
        "interactionId" in message ? message.interactionId : undefined;
      const response = "response" in message ? message.response : undefined;
      respond(() => {
        if (!acp || typeof interactionId !== "string") {
          throw new TypeError("Invalid ACP elicitation request");
        }
        acp.respondElicitation(interactionId, elicitationResponse(response));
        return {};
      });
      break;
    }
    case "notify": {
      send({ type: "notify", view: "diagnostic" });
      break;
    }
    case "postNotification": {
      respond(async () => {
        const notificationId = await postNotification(
          parseNotification(
            "notification" in message ? message.notification : undefined
          )
        );
        return { notificationId };
      });
      break;
    }
    case "takeNotificationResponse": {
      respond(
        async () =>
          await takeNotificationResponse(
            "notificationId" in message ? message.notificationId : undefined
          )
      );
      break;
    }
    case "refresh": {
      refresh().catch((error: unknown) => {
        process.stderr.write(`${String(error)}\n`);
      });
      break;
    }
    case "addWorkspace":
    case "deactivateWorkspace": {
      if (typeof candidate !== "string") {
        break;
      }
      const { action } = message;
      (async () => {
        if (action === "addWorkspace") {
          await activateWorkspace(candidate, process.env.MISCHIEF_PROFILE_DB);
        } else {
          if (previous?.workspaces.some((w) => w.path === candidate) !== true) {
            return;
          }
          await deactivateWorkspace(candidate, process.env.MISCHIEF_PROFILE_DB);
        }
        await refresh();
      })().catch((error: unknown) => {
        process.stderr.write(`Workspace update failed: ${String(error)}\n`);
      });
      break;
    }
    case "openWorkspace": {
      if (
        typeof candidate === "string" &&
        previous?.workspaces.some((w) => w.path === candidate) === true
      ) {
        send({ path: candidate, type: "openWorkspace" });
      }
      break;
    }
    case "openNotifiedThread":
    case "openThreadInVSCode": {
      const routeByClient = message.action === "openNotifiedThread";
      respond(async () => {
        const thread =
          typeof threadId === "string"
            ? threads
                ?.snapshot()
                .find(
                  (record) => record.id.toLowerCase() === threadId.toLowerCase()
                )
            : undefined;
        if (!thread) {
          throw new Error("Thread no longer exists");
        }
        if (routeByClient) {
          return await openNotifiedThread(
            thread,
            process.env.MISCHIEF_PROFILE_DB
          );
        }
        await openThreadInVSCode(thread, process.env.MISCHIEF_PROFILE_DB);
        return {};
      });
      break;
    }
    case "openThread": {
      if (
        typeof candidate !== "string" ||
        typeof threadId !== "string" ||
        previous?.workspaces.some((w) => w.path === candidate) !== true ||
        threads
          ?.snapshot()
          .some((t) => t.workspace === candidate && t.id === threadId) !== true
      ) {
        break;
      }
      (async () => {
        await selectThread(
          candidate,
          threadId,
          process.env.MISCHIEF_PROFILE_DB
        );
        send({ path: candidate, type: "openWorkspace" });
      })().catch((error: unknown) => {
        process.stderr.write(`Could not focus Thread: ${String(error)}\n`);
      });
      break;
    }
    case "navigate": {
      const next = "view" in message ? message.view : undefined;
      if (next === "home" || next === "diagnostic") {
        view = next;
        state();
      }
      break;
    }
    default: {
      break;
    }
  }
};

const startDaemon = async (): Promise<void> => {
  try {
    const { shell } = userInfo();
    if (shell === null || shell.length === 0) {
      throw new Error("User login shell is unavailable");
    }
    Object.assign(process.env, userShellEnvironment(shell, process.env));
  } catch (error) {
    process.stderr.write(
      `Host is using its inherited environment: ${String(error)}\n`
    );
  }
  const socketPath =
    process.env.MISCHIEF_HOST_SOCKET ??
    path.join(homedir(), "Library/Application Support/Mischief/host.sock");
  const parent = path.dirname(socketPath);
  await mkdir(parent, { mode: 0o700, recursive: true });
  const directory = await lstat(parent);
  if (
    !directory.isDirectory() ||
    directory.uid !== process.getuid?.() ||
    directory.mode % 0o100 !== 0
  ) {
    throw new Error("Host socket directory must be private to this user");
  }
  const profilePath =
    process.env.MISCHIEF_HOST_PROFILE ?? path.join(parent, "profile");
  const releaseProfile = await acquireProfileOwnership(profilePath);
  const installer = new HostAgentInstaller(profilePath);
  const appSettings = new HostAppSettings(profilePath);
  let threads: HostThreads | undefined;
  const acp = new HostAcpManager(profilePath, (event) => {
    if (threads) {
      threads.event(event);
    } else {
      send(event);
    }
  });
  try {
    threads = await HostThreads.open(
      profilePath,
      acp,
      (event) => {
        send(event);
        void refresh();
      },
      (notice, thread, preview) => {
        notifyThread(notice, thread, preview).catch((error: unknown) => {
          process.stderr.write(
            `Could not notify for Thread ${thread.id}: ${String(error)}\n`
          );
        });
      }
    );
    hostThreads = threads;
  } catch (error) {
    await releaseProfile();
    throw error;
  }
  let releaseOwnership: (() => Promise<void>) | undefined;
  try {
    releaseOwnership = await acquireHostOwnership(socketPath);
  } catch (error) {
    await releaseProfile();
    throw error;
  }
  const server = createServer((client) => {
    let accepted = false;
    let clientPending = "";
    client.setEncoding("utf-8");
    client.on("data", (chunk: string) => {
      clientPending += chunk;
      if (clientPending.length > MAX_CLIENT_INPUT) {
        client.destroy();
        return;
      }
      let end = clientPending.indexOf("\n");
      while (end !== -1) {
        let message: unknown;
        try {
          message = JSON.parse(clientPending.slice(0, end)) as unknown;
        } catch {
          client.destroy();
          return;
        }
        clientPending = clientPending.slice(end + 1);
        if (accepted) {
          command(message, acp, threads, installer, appSettings, (response) => {
            writeClient(client, `${JSON.stringify(response)}\n`);
          });
        } else {
          if (
            typeof message !== "object" ||
            message === null ||
            !("type" in message) ||
            message.type !== "hello" ||
            !("version" in message) ||
            message.version !== 1
          ) {
            client.end(
              '{"type":"error","message":"Incompatible Host protocol"}\n'
            );
            return;
          }
          accepted = true;
          clients.add(client);
          writeClient(
            client,
            `${JSON.stringify({ features: ["hostTurnQueue", "positionedTranscript", "projects", "workspaceContext", "workspaceActivateDiscovered", "workspaceInventory", "findMyProjects"], type: "hello", version: 1 })}\n`
          );
          writeClient(
            client,
            `${JSON.stringify({ badge, pid: process.pid, type: "state", view })}\n`
          );
          writeClient(
            client,
            `${JSON.stringify({ settings: appSettings.snapshot(), type: "appSettings" })}\n`
          );
          if (previous) {
            writeClient(
              client,
              `${JSON.stringify({ attention: previous.attention, type: "library", workspaces: previous.workspaces })}\n`
            );
          }
          writeClient(
            client,
            `${JSON.stringify({ threads: threads.snapshot(), type: "threads" })}\n`
          );
          writeClient(client, '{"type":"threadTranscriptsReset"}\n');
          writeClient(client, '{"type":"threadQueuesReset"}\n');
          for (const queue of threads.queueSnapshots()) {
            writeClient(client, `${JSON.stringify(queue)}\n`);
          }
          for (const interaction of acp.pendingEvents()) {
            writeClient(client, `${JSON.stringify(interaction)}\n`);
          }
        }
        end = clientPending.indexOf("\n");
      }
    });
    client.on("close", () => {
      clients.delete(client);
    });
    client.on("error", () => {
      clients.delete(client);
    });
  });
  try {
    server.listen(socketPath);
    await once(server, "listening");
    await chmod(socketPath, 0o600);
  } catch (error) {
    if (server.listening) {
      server.close();
    }
    try {
      await releaseOwnership();
    } finally {
      await releaseProfile();
    }
    throw error;
  }
  const socket = await lstat(socketPath);
  process.on("SIGTERM", () => {
    server.close();
    void (async () => {
      acp.dispose();
      try {
        const current = await lstat(socketPath);
        if (current.dev === socket.dev && current.ino === socket.ino) {
          await rm(socketPath);
        }
      } catch (error) {
        process.stderr.write(`Socket cleanup failed: ${String(error)}\n`);
      } finally {
        try {
          try {
            await releaseOwnership();
          } finally {
            await releaseProfile();
          }
        } catch (error) {
          process.stderr.write(
            `Host ownership cleanup failed: ${String(error)}\n`
          );
        }
        process.exit(0);
      }
    })();
  });
  process.stdout.write(
    `${JSON.stringify({ socket: socketPath, type: "ready" })}\n`
  );
};

if (daemon) {
  startDaemon().catch((error: unknown) => {
    process.stderr.write(`Host startup failed: ${String(error)}\n`);
    process.exit(1);
  });
} else {
  state();
  process.stdin.setEncoding("utf-8");
  process.stdin.on("data", (chunk: string) => {
    pending += chunk;
    let end = pending.indexOf("\n");
    while (end !== -1) {
      const line = pending.slice(0, end);
      pending = pending.slice(end + 1);
      try {
        command(JSON.parse(line) as unknown);
      } catch (error) {
        process.stderr.write(`Invalid command: ${String(error)}\n`);
      }
      end = pending.indexOf("\n");
    }
  });
  process.stdin.on("end", () => {
    process.exit(0);
  });
}
refresh().catch((error: unknown) => {
  process.stderr.write(`${String(error)}\n`);
});
setInterval(() => {
  refresh().catch((error: unknown) => {
    process.stderr.write(`${String(error)}\n`);
  });
}, 1000);
if (!daemon) {
  process.on("SIGTERM", () => {
    process.exit(0);
  });
}
