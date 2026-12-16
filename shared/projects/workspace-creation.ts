import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

import {
  copyIgnoredWorkspaceFiles,
  createGitWorkspace,
  ignoredWorkspaceFiles,
  sourceBranches,
} from "./git";
import { normalizeWorkspaceName } from "./workspace-kickoff";

export interface ProjectSetupChoice {
  command: string;
  hashes: Record<string, string>;
  selected: string[];
}

const lockfiles = [
  ["bun.lock", "bun install"],
  ["bun.lockb", "bun install"],
  ["pnpm-lock.yaml", "pnpm install"],
  ["package-lock.json", "npm install"],
  ["npm-shrinkwrap.json", "npm install"],
  ["yarn.lock", "yarn install"],
] as const;
const inputs = [
  ".gitignore",
  "package.json",
  ...lockfiles.map(([file]) => file),
];

export const projectSetupInputs = async (
  project: string
): Promise<{ hashes: Record<string, string>; suggestions: string[] }> => {
  const files = await Promise.all(
    inputs.map(async (name) => {
      try {
        const source = await readFile(path.join(project, name));
        return [
          name,
          createHash("sha256").update(source).digest("hex"),
        ] as const;
      } catch (error) {
        if (
          !(error instanceof Error) ||
          !("code" in error) ||
          error.code !== "ENOENT"
        ) {
          throw error;
        }
        return [name, "missing"] as const;
      }
    })
  );
  const hashes = Object.fromEntries(files);
  const present = new Set(
    files.filter(([, hash]) => hash !== "missing").map(([name]) => name)
  );
  const suggestions = present.has("package.json")
    ? [
        ...new Set(
          lockfiles
            .filter(([name]) => present.has(name))
            .map(([, command]) => command)
        ),
      ]
    : [];
  if (present.has("package.json") && suggestions.length === 0) {
    suggestions.push("npm install");
  }
  return { hashes, suggestions };
};

export const setupCommandHash = (command: string): string =>
  createHash("sha256").update(command).digest("hex");

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const matchesSetupHashes = (
  saved: unknown,
  current: Record<string, string>
): boolean =>
  isRecord(saved) &&
  Object.keys(saved).length === Object.keys(current).length &&
  Object.entries(current).every(
    ([name, hash]) => Object.hasOwn(saved, name) && saved[name] === hash
  );

export const verifyProjectSetup = async (
  project: string,
  choice: ProjectSetupChoice
): Promise<void> => {
  if (choice.command.length > 32_768) {
    throw new Error("Setup command is too long");
  }
  const [entries, { hashes }] = await Promise.all([
    ignoredWorkspaceFiles(project),
    projectSetupInputs(project),
  ]);
  const available = new Set(entries);
  if (
    !matchesSetupHashes(choice.hashes, hashes) ||
    choice.selected.some((entry) => !available.has(entry))
  ) {
    throw new Error(
      "Project inputs changed while reviewing; reopen Project Settings"
    );
  }
};

export const workspaceBranchName = (name: string): string => {
  const branch = normalizeWorkspaceName(name);
  if (branch.length === 0 || branch.length > 128 || /[/\\]/u.test(branch)) {
    throw new Error("Enter a Workspace name without slashes");
  }
  return branch;
};

export const createProjectWorkspace = async (
  root: string,
  name: string,
  choice: ProjectSetupChoice,
  sourceRef?: string
): Promise<{ path: string; warnings: string[] }> => {
  const branch = workspaceBranchName(name);
  if (sourceRef !== undefined) {
    const sources = await sourceBranches(root);
    if (!sources.some((source) => source.name === sourceRef)) {
      throw new Error("Source branch is no longer available");
    }
  }
  await verifyProjectSetup(root, choice);
  const workspace = await createGitWorkspace(root, branch, sourceRef);
  const warnings: string[] = [];
  try {
    if (choice.selected.length > 0) {
      await copyIgnoredWorkspaceFiles(root, workspace, choice.selected);
    }
  } catch (error) {
    warnings.push(`Could not copy ignored items: ${String(error)}`);
  }
  return { path: workspace, warnings };
};
