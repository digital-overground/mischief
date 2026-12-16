import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import { THREAD_UUID_PATTERN } from "../threads/record";

export const PROFILE_DATABASE_DIRECTORY = "profile-db-v1";
const MAX_RECORD_BYTES = 8 * 1024 * 1024;

export interface WorkspaceLocation {
  readonly path: string;
  readonly projectRoot?: string;
}

export interface DatabaseWorkspace extends WorkspaceLocation {
  readonly status: "active" | "inactive";
}

export interface DatabaseSelection {
  readonly workspace: string;
  readonly threadId?: string;
  readonly focusRequest?: string;
}

interface RecordVersion {
  readonly version: 1;
  readonly writtenAt: number;
}
export type WorkspaceRecord = DatabaseWorkspace & RecordVersion;
export type SelectionRecord = DatabaseSelection & RecordVersion;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isMissing = (error: unknown): boolean =>
  isRecord(error) && error.code === "ENOENT";

export const isAbsoluteProfilePath = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= 32_768 &&
  !/\p{Cc}/u.test(value) &&
  path.isAbsolute(value);

export const isWorkspaceLocation = (
  value: unknown
): value is WorkspaceLocation =>
  isRecord(value) &&
  isAbsoluteProfilePath(value.path) &&
  (value.projectRoot === undefined || isAbsoluteProfilePath(value.projectRoot));

export const isProfileUuid = (value: unknown): value is string =>
  typeof value === "string" && THREAD_UUID_PATTERN.test(value);

const isWorkspace = (value: unknown): value is DatabaseWorkspace =>
  isRecord(value) &&
  isWorkspaceLocation(value) &&
  (value.status === "active" || value.status === "inactive");

const isSelection = (value: unknown): value is DatabaseSelection =>
  isRecord(value) &&
  isAbsoluteProfilePath(value.workspace) &&
  (value.threadId === undefined || isProfileUuid(value.threadId)) &&
  (value.focusRequest === undefined ||
    (isProfileUuid(value.focusRequest) && isProfileUuid(value.threadId)));

const isRecordVersion = (value: unknown): value is RecordVersion =>
  isRecord(value) &&
  value.version === 1 &&
  typeof value.writtenAt === "number" &&
  Number.isSafeInteger(value.writtenAt) &&
  value.writtenAt >= 0;

export const copyWorkspace = (
  workspace: DatabaseWorkspace
): DatabaseWorkspace => ({
  path: workspace.path,
  ...(workspace.projectRoot === undefined
    ? {}
    : { projectRoot: workspace.projectRoot }),
  status: workspace.status,
});

export const copySelection = (
  selection: DatabaseSelection
): DatabaseSelection => ({
  ...(selection.threadId === undefined ? {} : { threadId: selection.threadId }),
  ...(selection.focusRequest === undefined
    ? {}
    : { focusRequest: selection.focusRequest }),
  workspace: selection.workspace,
});

export const availableWorkspaces = async (
  records: readonly DatabaseWorkspace[],
  log?: (message: string) => void
): Promise<DatabaseWorkspace[]> => {
  const entries = await Promise.all(
    records
      .filter(({ status }) => status === "active")
      .map(async (workspace) => {
        try {
          const folder = workspace.path;
          const stats = await stat(folder);
          return stats.isDirectory() && (await realpath(folder)) === folder
            ? workspace
            : null;
        } catch (error) {
          if (!isMissing(error)) {
            log?.(`Workspace unavailable: ${workspace.path}: ${String(error)}`);
          }
          return null;
        }
      })
  );
  return entries.filter((workspace) => workspace !== null);
};

const filenameFor = (identity: string): string =>
  `${createHash("sha256").update(identity).digest("hex")}.json`;

const readBounded = async (filename: string): Promise<string | undefined> => {
  const handle = await open(filename, "r");
  try {
    const { size } = await handle.stat();
    return size <= MAX_RECORD_BYTES
      ? await handle.readFile({ encoding: "utf-8" })
      : undefined;
  } finally {
    await handle.close();
  }
};

/** One on-disk format shared by the Host and all editor clients. */
export class ProfileFiles {
  readonly selectionsDirectory: string;
  readonly workspacesDirectory: string;
  private readonly log: (message: string) => void;

  constructor(root: string, log: (message: string) => void) {
    this.selectionsDirectory = path.join(root, "selections");
    this.workspacesDirectory = path.join(root, "workspaces");
    this.log = log;
  }

  async readWorkspaces(): Promise<WorkspaceRecord[]> {
    return await this.read(this.workspacesDirectory, (value, name) =>
      isWorkspace(value) &&
      isRecordVersion(value) &&
      name === filenameFor(value.path)
        ? { ...copyWorkspace(value), version: 1, writtenAt: value.writtenAt }
        : undefined
    );
  }

  async readSelections(): Promise<SelectionRecord[]> {
    return await this.read(this.selectionsDirectory, (value, name) =>
      isSelection(value) &&
      isRecordVersion(value) &&
      name === filenameFor(value.workspace)
        ? { ...copySelection(value), version: 1, writtenAt: value.writtenAt }
        : undefined
    );
  }

  async writeWorkspace(workspace: DatabaseWorkspace): Promise<WorkspaceRecord> {
    if (!isWorkspace(workspace)) {
      throw new TypeError("Invalid Workspace profile record");
    }
    return await ProfileFiles.replace(
      this.workspacesDirectory,
      workspace.path,
      copyWorkspace(workspace)
    );
  }

  async writeSelection(selection: DatabaseSelection): Promise<SelectionRecord> {
    if (!isSelection(selection)) {
      throw new TypeError("Invalid Workspace selection profile record");
    }
    return await ProfileFiles.replace(
      this.selectionsDirectory,
      selection.workspace,
      copySelection(selection)
    );
  }

  private static async replace<T extends object>(
    directory: string,
    identity: string,
    value: T
  ): Promise<T & RecordVersion> {
    await mkdir(directory, { recursive: true });
    const filename = path.join(directory, filenameFor(identity));
    const temporary = `${filename}.${randomUUID()}.tmp`;
    const record = { ...value, version: 1 as const, writtenAt: Date.now() };
    try {
      await writeFile(temporary, `${JSON.stringify(record)}\n`, {
        encoding: "utf-8",
        mode: 0o600,
      });
      await rename(temporary, filename);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => null);
      throw error;
    }
    return record;
  }

  private async read<T>(
    directory: string,
    parse: (value: unknown, name: string) => T | undefined
  ): Promise<T[]> {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (isMissing(error)) {
        return [];
      }
      throw error;
    }
    const records: T[] = [];
    // Sequential reads keep file descriptor usage bounded during a poll.
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) {
        continue;
      }
      const filename = path.join(directory, entry.name);
      try {
        // oxlint-disable-next-line eslint/no-await-in-loop -- keep profile scans bounded to one open file.
        const source = await readBounded(filename);
        const value: unknown =
          source === undefined ? undefined : JSON.parse(source);
        const record = parse(value, entry.name);
        if (record !== undefined) {
          records.push(record);
          continue;
        }
      } catch (error) {
        if (isMissing(error)) {
          continue;
        }
        if (!(error instanceof SyntaxError)) {
          throw error;
        }
      }
      this.log(`Ignoring invalid profile record: ${filename}`);
    }
    return records;
  }
}
