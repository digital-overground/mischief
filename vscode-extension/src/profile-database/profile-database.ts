import { createHash, randomUUID } from "node:crypto";
import { watch } from "node:fs";
import type { FSWatcher } from "node:fs";
import { mkdir, open, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { isNonEmpty, isRecord } from "../present";

const MAX_PATH_LENGTH = 32_768;
const MAX_RECORD_BYTES = 8 * 1024 * 1024;
const POLL_INTERVAL_MS = 1000;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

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

export interface ProfileDatabaseSnapshot {
  readonly selections: readonly DatabaseSelection[];
  readonly workspaces: readonly DatabaseWorkspace[];
}

interface ActivateWorkspaceChange {
  readonly type: "activateWorkspace";
  readonly workspace: WorkspaceLocation;
}

interface DeactivateWorkspaceChange {
  readonly path: string;
  readonly type: "deactivateWorkspace";
}

interface SelectThreadChange extends DatabaseSelection {
  readonly type: "selectThread";
}

export type ProfileDatabaseChange =
  | ActivateWorkspaceChange
  | DeactivateWorkspaceChange
  | SelectThreadChange;

export interface ProfileDatabaseOptions {
  readonly currentWorkspace?: string;
  readonly instanceId: string;
  readonly log: (message: string) => void;
  readonly profileDirectory: string;
}

interface WorkspaceRecord extends DatabaseWorkspace {
  readonly version: 1;
  readonly writtenAt: number;
}

interface SelectionRecord extends DatabaseSelection {
  readonly version: 1;
  readonly writtenAt: number;
}

const EMPTY_SNAPSHOT: ProfileDatabaseSnapshot = Object.freeze({
  selections: Object.freeze([]),
  workspaces: Object.freeze([]),
});

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const isAbsolutePath = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= MAX_PATH_LENGTH &&
  !/\p{Cc}/u.test(value) &&
  path.isAbsolute(value);

const isWorkspaceLocation = (value: unknown): value is WorkspaceLocation =>
  isRecord(value) &&
  isAbsolutePath(value.path) &&
  (value.projectRoot === undefined || isAbsolutePath(value.projectRoot));

const copyWorkspace = (workspace: DatabaseWorkspace): DatabaseWorkspace => ({
  path: workspace.path,
  ...(isNonEmpty(workspace.projectRoot)
    ? { projectRoot: workspace.projectRoot }
    : {}),
  status: workspace.status,
});

const copySelection = (selection: DatabaseSelection): DatabaseSelection => ({
  ...(isNonEmpty(selection.threadId) ? { threadId: selection.threadId } : {}),
  ...(isNonEmpty(selection.focusRequest)
    ? { focusRequest: selection.focusRequest }
    : {}),
  workspace: selection.workspace,
});

const parseJson = (source: string): unknown => {
  try {
    return JSON.parse(source) as unknown;
  } catch {
    return undefined;
  }
};

const parseWorkspaceRecord = (source: string): WorkspaceRecord | undefined => {
  const value = parseJson(source);
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    !isAbsolutePath(value.path) ||
    (value.projectRoot !== undefined && !isAbsolutePath(value.projectRoot)) ||
    (value.status !== "active" && value.status !== "inactive") ||
    !Number.isSafeInteger(value.writtenAt) ||
    Number(value.writtenAt) < 0
  ) {
    return undefined;
  }
  return {
    path: value.path,
    ...(isNonEmpty(value.projectRoot)
      ? { projectRoot: value.projectRoot }
      : {}),
    status: value.status,
    version: 1,
    writtenAt: Number(value.writtenAt),
  };
};

const parseSelectionRecord = (source: string): SelectionRecord | undefined => {
  const value = parseJson(source);
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    !isAbsolutePath(value.workspace) ||
    (value.threadId !== undefined &&
      (typeof value.threadId !== "string" ||
        !UUID_PATTERN.test(value.threadId))) ||
    (value.focusRequest !== undefined &&
      (typeof value.focusRequest !== "string" ||
        !UUID_PATTERN.test(value.focusRequest) ||
        value.threadId === undefined)) ||
    !Number.isSafeInteger(value.writtenAt) ||
    Number(value.writtenAt) < 0
  ) {
    return undefined;
  }
  return {
    ...(typeof value.threadId === "string" ? { threadId: value.threadId } : {}),
    ...(typeof value.focusRequest === "string"
      ? { focusRequest: value.focusRequest }
      : {}),
    version: 1,
    workspace: value.workspace,
    writtenAt: Number(value.writtenAt),
  };
};

const readBounded = async (
  filename: string,
  maximum = MAX_RECORD_BYTES
): Promise<string> => {
  const handle = await open(filename, "r");
  try {
    const stats = await handle.stat();
    if (stats.size > maximum) {
      throw new Error("record exceeds size limit");
    }
    return await handle.readFile({ encoding: "utf-8" });
  } finally {
    await handle.close();
  }
};

const mergeRecords = <T extends { readonly writtenAt: number }>(
  loaded: readonly T[],
  cached: ReadonlyMap<string, T>,
  key: (record: T) => string
): Map<string, T> => {
  const records = new Map<string, T>();
  for (const record of loaded) {
    const id = key(record);
    const previous = cached.get(id);
    const newest =
      previous && previous.writtenAt > record.writtenAt ? previous : record;
    const current = records.get(id);
    if (!current || current.writtenAt <= newest.writtenAt) {
      records.set(id, newest);
    }
  }
  return records;
};

const pathKey = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

export class ProfileDatabase {
  private readonly currentWorkspace?: string;
  private readonly instanceId: string;
  private readonly listeners = new Set<() => void>();
  private readonly log: (message: string) => void;
  private pollTimer?: ReturnType<typeof setInterval>;
  private readonly watchers: FSWatcher[] = [];
  private watchTimer?: ReturnType<typeof setTimeout>;
  private refreshing = false;
  private refreshPending = false;
  // File scans and writes share one queue so stale scans cannot erase newer records.
  private operationTail: Promise<void> = Promise.resolve();
  private selectionRecords = new Map<string, SelectionRecord>();
  private readonly selectionsDirectory: string;
  private workspaceRecords = new Map<string, WorkspaceRecord>();
  private readonly workspacesDirectory: string;
  private currentSnapshot = EMPTY_SNAPSHOT;

  private constructor(
    currentWorkspace: string | undefined,
    instanceId: string,
    log: (message: string) => void,
    workspacesDirectory: string,
    selectionsDirectory: string
  ) {
    this.currentWorkspace = currentWorkspace;
    this.instanceId = instanceId;
    this.log = log;
    this.workspacesDirectory = workspacesDirectory;
    this.selectionsDirectory = selectionsDirectory;
  }

  static async open(options: ProfileDatabaseOptions): Promise<ProfileDatabase> {
    if (!UUID_PATTERN.test(options.instanceId)) {
      throw new TypeError("Profile Database Instance ID must be a UUID");
    }
    if (!isAbsolutePath(options.profileDirectory)) {
      throw new TypeError(
        "Profile Database directory must be an absolute path"
      );
    }
    if (
      options.currentWorkspace !== undefined &&
      !isAbsolutePath(options.currentWorkspace)
    ) {
      throw new TypeError("Current Workspace must be an absolute path");
    }

    const databaseDirectory = path.join(
      options.profileDirectory,
      "profile-db-v1"
    );
    const workspacesDirectory = path.join(databaseDirectory, "workspaces");
    const selectionsDirectory = path.join(databaseDirectory, "selections");
    await Promise.all(
      [workspacesDirectory, selectionsDirectory].map(
        async (directory) => await mkdir(directory, { recursive: true })
      )
    );
    const database = new ProfileDatabase(
      options.currentWorkspace,
      options.instanceId,
      options.log,
      workspacesDirectory,
      selectionsDirectory
    );
    await database.refresh();
    for (const directory of [workspacesDirectory, selectionsDirectory]) {
      try {
        const watcher = watch(directory, () => {
          if (database.watchTimer !== undefined) {
            clearTimeout(database.watchTimer);
          }
          database.watchTimer = setTimeout(() => {
            database.watchTimer = undefined;
            void database.refresh();
          }, 20);
        });
        watcher.on("error", (error) => {
          options.log(
            `Profile Database watcher failed: ${errorMessage(error)}`
          );
          watcher.close();
        });
        database.watchers.push(watcher);
      } catch (error) {
        options.log(
          `Profile Database watcher unavailable: ${errorMessage(error)}`
        );
      }
    }
    // Polling remains a fallback when file notifications are missed or unavailable.
    database.pollTimer = setInterval(() => {
      void database.refresh();
    }, POLL_INTERVAL_MS);
    return database;
  }

  snapshot(): ProfileDatabaseSnapshot {
    return this.currentSnapshot;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async apply(change: ProfileDatabaseChange): Promise<void> {
    await this.serialize(async () => {
      await this.applyChange(change);
    });
  }

  // oxlint-disable-next-line complexity -- validates and routes each database change
  private async applyChange(change: ProfileDatabaseChange): Promise<void> {
    if (change.type === "activateWorkspace") {
      if (!isWorkspaceLocation(change.workspace)) {
        throw new TypeError("Workspace is invalid");
      }
      await this.putWorkspace({
        path: change.workspace.path,
        ...(isNonEmpty(change.workspace.projectRoot)
          ? { projectRoot: change.workspace.projectRoot }
          : {}),
        status: "active",
      });
      return;
    }

    if (change.type === "deactivateWorkspace") {
      if (!isAbsolutePath(change.path)) {
        throw new TypeError("Workspace path is invalid");
      }
      const current = this.workspaceRecords.get(change.path);
      if (!current || current.status === "inactive") {
        return;
      }
      await this.putWorkspace({
        ...copyWorkspace(current),
        status: "inactive",
      });
      return;
    }

    if (!isAbsolutePath(change.workspace)) {
      throw new TypeError("Selection Workspace is invalid");
    }
    if (change.threadId !== undefined && !UUID_PATTERN.test(change.threadId)) {
      throw new TypeError("Selected Thread ID is invalid");
    }
    if (
      change.focusRequest !== undefined &&
      (!UUID_PATTERN.test(change.focusRequest) || !isNonEmpty(change.threadId))
    ) {
      throw new TypeError("Focus request ID is invalid");
    }
    if (
      !isNonEmpty(change.threadId) &&
      change.workspace !== this.currentWorkspace
    ) {
      throw new Error(
        "Only the owning Workspace Instance can clear its Thread selection"
      );
    }
    await this.putSelection(change);
  }

  async dispose(): Promise<void> {
    for (const watcher of this.watchers) {
      watcher.close();
    }
    if (this.watchTimer !== undefined) {
      clearTimeout(this.watchTimer);
      this.watchTimer = undefined;
    }
    if (this.pollTimer !== undefined) {
      clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }
    this.listeners.clear();
    if (isNonEmpty(this.currentWorkspace)) {
      try {
        await this.apply({
          path: this.currentWorkspace,
          type: "deactivateWorkspace",
        });
      } catch (error) {
        this.log(`Could not make Workspace inactive: ${errorMessage(error)}`);
      }
    }
  }

  private async serialize<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.operationTail;
    let resolver: (() => void) | undefined;
    // oxlint-disable-next-line promise/avoid-new
    const next = new Promise<void>((resolve) => {
      resolver = resolve;
    });
    this.operationTail = next;
    await previous;
    try {
      return await operation();
    } finally {
      resolver?.();
    }
  }

  private async replace(filename: string, value: unknown): Promise<void> {
    const temporary = `${filename}.${this.instanceId}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, `${JSON.stringify(value)}\n`, {
        encoding: "utf-8",
        mode: 0o600,
      });
      await rename(temporary, filename);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => null);
      throw error;
    }
  }

  private async putWorkspace(workspace: DatabaseWorkspace): Promise<void> {
    const record: WorkspaceRecord = {
      ...workspace,
      version: 1,
      writtenAt: Date.now(),
    };
    await this.replace(
      path.join(this.workspacesDirectory, `${pathKey(workspace.path)}.json`),
      record
    );
    this.workspaceRecords.set(record.path, record);
    this.updateSnapshot();
  }

  private async putSelection(selection: DatabaseSelection): Promise<void> {
    const record: SelectionRecord = {
      ...copySelection(selection),
      version: 1,
      writtenAt: Date.now(),
    };
    await this.replace(
      path.join(
        this.selectionsDirectory,
        `${pathKey(selection.workspace)}.json`
      ),
      record
    );
    this.selectionRecords.set(record.workspace, record);
    this.updateSnapshot();
  }

  private async readRecords<T>(
    directory: string,
    name: string,
    parse: (source: string) => T | undefined
  ): Promise<T[]> {
    const directoryEntries = await readdir(directory, { withFileTypes: true });
    const entries = directoryEntries.filter(
      (entry) => entry.isFile() && entry.name.endsWith(".json")
    );
    const records: T[] = [];
    // ponytail: sequential reads suit a tiny profile database; parallelize only if polling cost becomes measurable
    for (const entry of entries) {
      const filename = path.join(directory, entry.name);
      // oxlint-disable-next-line no-await-in-loop -- see polling ceiling above
      const record = parse(await readBounded(filename));
      if (record === undefined) {
        this.log(`Ignoring invalid ${name} record: ${filename}`);
      } else {
        records.push(record);
      }
    }
    return records;
  }

  private async refresh(): Promise<void> {
    if (this.refreshing) {
      this.refreshPending = true;
      return;
    }
    this.refreshing = true;
    try {
      do {
        this.refreshPending = false;
        // oxlint-disable-next-line no-await-in-loop -- coalesce notifications received during a scan
        await this.serialize(async () => {
          await this.readAndUpdate();
        });
      } while (this.refreshPending);
    } finally {
      this.refreshing = false;
      if (this.refreshPending) {
        void this.refresh();
      }
    }
  }

  private async readAndUpdate(): Promise<void> {
    try {
      const [workspaces, selections] = await Promise.all([
        this.readRecords(
          this.workspacesDirectory,
          "Workspace",
          parseWorkspaceRecord
        ),
        this.readRecords(
          this.selectionsDirectory,
          "selection",
          parseSelectionRecord
        ),
      ]);
      this.workspaceRecords = mergeRecords(
        workspaces,
        this.workspaceRecords,
        (record) => record.path
      );
      this.selectionRecords = mergeRecords(
        selections,
        this.selectionRecords,
        (record) => record.workspace
      );
      this.updateSnapshot();
    } catch (error) {
      this.log(`Profile Database poll failed: ${errorMessage(error)}`);
    }
  }

  private updateSnapshot(): void {
    const workspaces = [...this.workspaceRecords.values()]
      .map(copyWorkspace)
      .toSorted((left, right) => left.path.localeCompare(right.path));
    const selections = [...this.selectionRecords.values()]
      .map(copySelection)
      .toSorted((left, right) => left.workspace.localeCompare(right.workspace));
    const next = { selections, workspaces };
    if (JSON.stringify(next) === JSON.stringify(this.currentSnapshot)) {
      return;
    }

    this.currentSnapshot = Object.freeze({
      selections: Object.freeze(
        selections.map((selection) => Object.freeze(selection))
      ),
      workspaces: Object.freeze(
        workspaces.map((workspace) => Object.freeze(workspace))
      ),
    });
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (error) {
        this.log(`Profile Database listener failed: ${errorMessage(error)}`);
      }
    }
  }
}
