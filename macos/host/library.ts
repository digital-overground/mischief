import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";

import {
  availableWorkspaces,
  isAbsoluteProfilePath,
  isProfileUuid,
  PROFILE_DATABASE_DIRECTORY,
  ProfileFiles,
} from "../../shared/profile/profile-files.js";
import { locateWorkspace } from "../../vscode-extension/src/projects/projects.js";

export const directory = path.join(
  homedir(),
  "Library/Application Support/Code/User/globalStorage/digital-overground.mischief",
  PROFILE_DATABASE_DIRECTORY
);

export const activateWorkspace = async (
  folder: string,
  root = directory,
  { exactPath = false } = {}
): Promise<void> => {
  const workspace = await locateWorkspace(folder);
  if (exactPath && workspace.path !== folder) {
    throw new Error("Workspace location changed since discovery");
  }
  await new ProfileFiles(root, console.error).writeWorkspace({
    ...workspace,
    status: "active",
  });
};

// Deactivation hides the Workspace; it does not close its VS Code window.
export const deactivateWorkspace = async (
  workspace: string,
  root = directory
): Promise<void> => {
  if (!isAbsoluteProfilePath(workspace)) {
    throw new Error("Invalid Workspace path");
  }
  const files = new ProfileFiles(root, console.error);
  const records = await files.readWorkspaces();
  const current = records.find((record) => record.path === workspace);
  if (current?.status !== "active") {
    throw new Error("Workspace is not active");
  }
  await files.writeWorkspace({ ...current, status: "inactive" });
};

const activeWorkspaces = async (files: ProfileFiles) =>
  await availableWorkspaces(await files.readWorkspaces(), console.error);

export const selectThread = async (
  workspace: string,
  threadId: string,
  root = directory
): Promise<void> => {
  const files = new ProfileFiles(root, console.error);
  const active = await activeWorkspaces(files);
  if (
    !isAbsoluteProfilePath(workspace) ||
    !isProfileUuid(threadId) ||
    !active.some((candidate) => candidate.path === workspace)
  ) {
    throw new Error("Thread is not in an active Workspace");
  }
  await files.writeSelection({
    focusRequest: randomUUID(),
    threadId,
    workspace,
  });
};

export const snapshot = async (root = directory) => {
  const active = await activeWorkspaces(new ProfileFiles(root, console.error));
  const workspaces = active
    .map((workspace) => ({
      name: path.basename(workspace.path),
      path: workspace.path,
      projectRoot: workspace.projectRoot ?? null,
      threads: [],
    }))
    .toSorted((a, b) => a.name.localeCompare(b.name));
  return {
    attention: 0,
    attentionIds: [] as string[],
    type: "library",
    workspaces,
  };
};
