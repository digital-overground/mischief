import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { projectHue } from "../../shared/projects/project-color.js";
import {
  copyIgnoredWorkspaceFiles,
  createGitWorkspace,
  discoverGitProject,
  getGitHubIssueRepository,
  ignoredWorkspaceFiles,
  normalizeGitHubRepository,
  setGitHubIssueRepository,
  sourceBranches,
} from "../../vscode-extension/src/projects/git.js";
import { listOpenGitHubIssues } from "../../vscode-extension/src/projects/github.js";
import { listOpenLinearIssues } from "../../vscode-extension/src/projects/linear.js";
import {
  projectSetupInputs,
  setupCommandHash,
} from "../../vscode-extension/src/projects/setup.js";
import {
  readWorkspaceSettings,
  updateWorkspaceSetting,
} from "../../vscode-extension/src/workspace-settings.js";
import { activateWorkspace, snapshot } from "./library.js";

// oxlint-disable-next-line typescript/strict-void-return -- promisify supports Node callbacks returning a process handle
const run = promisify(execFile);
const COPY_KEY = "mischief.copyIgnoredItems";
const SETUP_KEY = "mischief.projectSetup";
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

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

export const workspaceStatuses = async (profile?: string) => {
  const library = await snapshot(profile);
  const roots = [
    ...new Set(
      library.workspaces
        .map((workspace) => workspace.projectRoot)
        .filter((root): root is string => root !== null)
    ),
  ];
  const projects = await Promise.all(
    roots.map(async (root) => {
      const project = await discoverGitProject(root);
      return project?.root === root ? project : undefined;
    })
  );
  return projects.flatMap(
    (project) =>
      project?.workspaces.map((workspace) => ({
        ...workspace,
        projectHue: projectHue(project.root),
        projectRoot: project.root,
      })) ?? []
  );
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

export const projectPreview = async (root: string) => {
  const [entries, { settings }, { hashes, suggestions }] = await Promise.all([
    ignoredWorkspaceFiles(root),
    readWorkspaceSettings(root),
    projectSetupInputs(root),
  ]);
  const saved = settings[COPY_KEY];
  const setup = settings[SETUP_KEY];
  const command =
    isRecord(setup) && typeof setup.command === "string" ? setup.command : "";
  const review =
    isRecord(setup) &&
    (setup.approvedCommandHash !== setupCommandHash(command) ||
      JSON.stringify(setup.inputHashes) !== JSON.stringify(hashes));
  const previous = Array.isArray(saved) ? new Set<unknown>(saved) : null;
  const selected = entries.filter((entry) =>
    previous
      ? previous.has(entry)
      : !entry.endsWith("/") &&
        !/^(?:\.env(?:\..*)?|\.envrc(?:\.local)?|.*\.xcconfig)$/u.test(
          entry.split("/").at(-1) ?? ""
        )
  );
  return { command, entries, hashes, review, selected, suggestions };
};

const verifyChoice = async (
  root: string,
  choice: {
    command: string;
    selected: string[];
    hashes: Record<string, string>;
  }
): Promise<void> => {
  if (choice.command.length > 32_768) {
    throw new Error("Setup command is too long");
  }
  const [entries, { hashes }] = await Promise.all([
    ignoredWorkspaceFiles(root),
    projectSetupInputs(root),
  ]);
  if (
    JSON.stringify(hashes) !== JSON.stringify(choice.hashes) ||
    choice.selected.some((entry) => !entries.includes(entry))
  ) {
    throw new Error(
      "Project inputs changed while reviewing; reopen Project Settings"
    );
  }
};

export const saveProject = async (
  root: string,
  choice: {
    command: string;
    selected: string[];
    hashes: Record<string, string>;
  }
): Promise<void> => {
  await verifyChoice(root, choice);
  await updateWorkspaceSetting(root, SETUP_KEY, {
    approvedCommandHash: setupCommandHash(choice.command),
    command: choice.command,
    inputHashes: choice.hashes,
  });
  await updateWorkspaceSetting(root, COPY_KEY, choice.selected);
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
  choice: {
    command: string;
    selected: string[];
    hashes: Record<string, string>;
  },
  profile?: string
): Promise<{ path: string; warnings: string[] }> => {
  const branch = name.trim().toLowerCase().replaceAll(/\s+/gu, "-");
  if (branch.length === 0 || branch.length > 128 || /[/\\]/u.test(branch)) {
    throw new Error("Enter a Workspace name without slashes");
  }
  if (sourceRef !== undefined) {
    const sources = await sourceBranches(root);
    if (!sources.some((source) => source.name === sourceRef)) {
      throw new Error("Source branch is no longer available");
    }
  }
  await verifyChoice(root, choice);
  const workspace = await createGitWorkspace(root, branch, sourceRef);
  const warnings: string[] = [];
  try {
    if (choice.selected.length > 0) {
      await copyIgnoredWorkspaceFiles(root, workspace, choice.selected);
    }
  } catch (error) {
    warnings.push(`Could not copy ignored items: ${String(error)}`);
  }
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
