import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { ProfileFiles } from "../../shared/profile/profile-files.js";
import {
  getGitHubIssueRepository,
  normalizeGitHubRepository,
  setGitHubIssueRepository,
} from "../../shared/projects/git.js";
import { createProjectWorkspace } from "../../shared/projects/workspace-creation.js";
import type { ProjectSetupChoice } from "../../shared/projects/workspace-creation.js";
import { discoverWorkspaceInventory } from "../../shared/projects/workspace-inventory.js";
import { listOpenGitHubIssues } from "../../vscode-extension/src/projects/github.js";
import { listOpenLinearIssues } from "../../vscode-extension/src/projects/linear.js";
import { activateWorkspace, directory, snapshot } from "./library.js";

export {
  previewProjectSetup as projectPreview,
  saveProjectSetup as saveProject,
} from "../../vscode-extension/src/projects/setup.js";

// oxlint-disable-next-line typescript/strict-void-return -- promisify supports Node callbacks returning a process handle
const run = promisify(execFile);

export const activeProject = async (
  candidate: string,
  profile?: string
): Promise<string> => {
  if (!path.isAbsolute(candidate) || candidate.length > 4096) {
    throw new Error("Invalid Project path");
  }
  const root = await realpath(candidate);
  const library = await snapshot(profile);
  if (
    root !== candidate ||
    !library.workspaces.some((workspace) => workspace.projectRoot === root)
  ) {
    throw new Error("Project is not active in Mischief");
  }
  return root;
};

export const workspaceInventory = async (profile = directory) =>
  await discoverWorkspaceInventory(
    await new ProfileFiles(profile, console.error).readWorkspaces(),
    console.error
  );

export const workspaceStatuses = async (profile?: string) => {
  const inventory = await workspaceInventory(profile);
  return inventory.filter((workspace) => workspace.projectRoot !== undefined);
};

export const activateDiscoveredWorkspace = async (
  candidate: string,
  profile?: string
): Promise<void> => {
  const inventory = await workspaceStatuses(profile);
  if (!inventory.some((workspace) => workspace.path === candidate)) {
    throw new TypeError("Workspace is not in a discovered Project");
  }
  await activateWorkspace(candidate, profile);
};

export const projectIssues = async (
  root: string,
  provider: "github" | "linear",
  repository?: string
) => {
  if (provider === "linear") {
    return await listOpenLinearIssues(root);
  }
  const configured = await getGitHubIssueRepository(root);
  const selected = configured.configured
    ? configured.repository
    : normalizeGitHubRepository(repository ?? "");
  if (selected === undefined || selected.length === 0) {
    throw new Error("Enter a GitHub repository as owner/repo");
  }
  const issues = await listOpenGitHubIssues(root, selected);
  if (!configured.configured) {
    await setGitHubIssueRepository(root, selected);
  }
  return issues;
};

export const projectCreate = async (
  root: string,
  name: string,
  sourceRef: string | undefined,
  choice: ProjectSetupChoice,
  profile?: string
): Promise<{ path: string; warnings: string[] }> => {
  const { path: workspace, warnings } = await createProjectWorkspace(
    root,
    name,
    choice,
    sourceRef
  );
  await activateWorkspace(workspace, profile);
  if (choice.command.trim().length > 0) {
    try {
      await run("/bin/zsh", ["-lc", choice.command], {
        cwd: workspace,
        maxBuffer: 1024 * 1024,
        timeout: 5 * 60_000,
      });
    } catch (error) {
      warnings.push(
        `Workspace created but setup command failed: ${String(error)}`
      );
    }
  }
  return { path: workspace, warnings };
};
