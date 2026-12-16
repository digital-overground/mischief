import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { isRecord } from "../present";
import {
  readWorkspaceSettings,
  updateWorkspaceSetting,
} from "../workspace-settings";
import { ignoredWorkspaceFiles } from "./git";

const COPY_KEY = "mischief.copyIgnoredItems";
const SETUP_KEY = "mischief.projectSetup";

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

export const matchesSetupHashes = (
  saved: unknown,
  current: Record<string, string>
): boolean =>
  isRecord(saved) &&
  Object.keys(saved).length === Object.keys(current).length &&
  Object.entries(current).every(
    ([name, hash]) => Object.hasOwn(saved, name) && saved[name] === hash
  );

export const previewProjectSetup = async (project: string) => {
  const [entries, { settings }, { hashes, suggestions }] = await Promise.all([
    ignoredWorkspaceFiles(project),
    readWorkspaceSettings(project),
    projectSetupInputs(project),
  ]);
  const setup = settings[SETUP_KEY];
  const command =
    isRecord(setup) && typeof setup.command === "string" ? setup.command : "";
  const review =
    isRecord(setup) &&
    (setup.approvedCommandHash !== setupCommandHash(command) ||
      !matchesSetupHashes(setup.inputHashes, hashes));
  const saved = settings[COPY_KEY];
  const previous = Array.isArray(saved) ? new Set<unknown>(saved) : null;
  const selected = entries.filter((entry) =>
    previous
      ? previous.has(entry)
      : !entry.endsWith("/") &&
        !/^(?:\.env(?:\..*)?|\.envrc(?:\.local)?|.*\.xcconfig)$/u.test(
          path.basename(entry)
        )
  );
  return { command, entries, hashes, review, selected, suggestions };
};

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

export const saveProjectSetup = async (
  project: string,
  choice: ProjectSetupChoice
): Promise<void> => {
  await verifyProjectSetup(project, choice);
  await updateWorkspaceSetting(project, SETUP_KEY, {
    approvedCommandHash: setupCommandHash(choice.command),
    command: choice.command,
    inputHashes: choice.hashes,
  });
  await updateWorkspaceSetting(project, COPY_KEY, choice.selected);
};
