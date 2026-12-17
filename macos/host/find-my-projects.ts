/* oxlint-disable eslint/no-await-in-loop -- keep history I/O sequential and stop once the scan budget is met */
import { constants } from "node:fs";
import { lstat, open, opendir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

import {
  isAbsoluteProfilePath,
  isWorkspaceLocation,
  ProfileFiles,
} from "../../shared/profile/profile-files.js";
import { projectHue } from "../../shared/projects/project-color.js";
import { locateWorkspace } from "../../shared/projects/workspace-inventory.js";
import type { WorkspaceDiscoveryCandidate } from "../../shared/projects/workspace-inventory.js";
import { directory } from "./library.js";

const MAX_ENTRIES = 4096;
const MAX_HEADERS = 512;
const MAX_HEADER_BYTES = 8192;
const MAX_CANDIDATES = 50;

interface RecentPath {
  path: string;
  lastUsedAt: number;
}

const newestFirst = (a: RecentPath, b: RecentPath): number =>
  b.lastUsedAt - a.lastUsedAt || a.path.localeCompare(b.path);

const sessionFiles = async (
  root: string,
  grouped: boolean
): Promise<RecentPath[]> => {
  const folders = [root];
  const files: RecentPath[] = [];
  let entries = 0;
  // shortcut: inspect a capped sample of large histories, index headers if the cap becomes a problem.
  for (const folder of folders) {
    try {
      for await (const entry of await opendir(folder)) {
        entries += 1;
        const filename = path.join(folder, entry.name);
        if (grouped && folder === root && entry.isDirectory()) {
          folders.push(filename);
        } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
          const info = await lstat(filename).catch(() => null);
          if (info?.isFile() === true) {
            files.push({ lastUsedAt: info.mtimeMs, path: filename });
          }
        }
        if (entries >= MAX_ENTRIES) {
          return files;
        }
      }
    } catch {
      // Missing or unreadable folders do not invalidate other history.
    }
  }
  return files;
};

const sessionCwd = async (filename: string): Promise<string | undefined> => {
  try {
    const handle = await open(
      filename,
      // oxlint-disable-next-line eslint/no-bitwise -- combine open flags to reject symlinks and avoid waiting on FIFOs
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    );
    try {
      const info = await handle.stat();
      if (!info.isFile()) {
        return undefined;
      }
      const buffer = Buffer.alloc(MAX_HEADER_BYTES);
      const { bytesRead } = await handle.read(buffer);
      const prefix = buffer.subarray(0, bytesRead);
      const newline = prefix.indexOf(10);
      if (newline === -1) {
        return undefined;
      }
      const header: unknown = JSON.parse(prefix.toString("utf-8", 0, newline));
      if (
        typeof header === "object" &&
        header !== null &&
        "type" in header &&
        header.type === "session" &&
        "cwd" in header &&
        isAbsoluteProfilePath(header.cwd)
      ) {
        return header.cwd;
      }
      return undefined;
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
};

export const findMyProjects = async (
  profile = directory,
  env = process.env
): Promise<WorkspaceDiscoveryCandidate[]> => {
  const agentDir = isAbsoluteProfilePath(env.PI_CODING_AGENT_DIR)
    ? env.PI_CODING_AGENT_DIR
    : path.join(homedir(), ".pi", "agent");
  const roots = [sessionFiles(path.join(agentDir, "sessions"), true)];
  if (isAbsoluteProfilePath(env.PI_CODING_AGENT_SESSION_DIR)) {
    roots.push(sessionFiles(env.PI_CODING_AGENT_SESSION_DIR, false));
  }
  const scanned = await Promise.all(roots);
  const files = scanned.flat().toSorted(newestFirst);
  const records = await new ProfileFiles(
    profile,
    console.error
  ).readWorkspaces();
  const seen = new Set(
    records.filter(({ status }) => status === "active").map((row) => row.path)
  );
  const checked = new Set<string>();
  const candidates: WorkspaceDiscoveryCandidate[] = [];
  for (const { path: filename, lastUsedAt } of files.slice(0, MAX_HEADERS)) {
    const cwd = await sessionCwd(filename);
    if (cwd === undefined || checked.has(cwd)) {
      continue;
    }
    checked.add(cwd);
    const workspace = await locateWorkspace(cwd).catch(() => null);
    if (!isWorkspaceLocation(workspace) || seen.has(workspace.path)) {
      continue;
    }
    seen.add(workspace.path);
    candidates.push({
      ...workspace,
      lastUsedAt,
      ...(workspace.projectRoot === undefined
        ? {}
        : { projectHue: projectHue(workspace.projectRoot) }),
    });
    if (candidates.length >= MAX_CANDIDATES) {
      break;
    }
  }
  return candidates;
};
