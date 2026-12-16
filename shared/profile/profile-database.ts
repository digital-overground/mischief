import { watch } from "node:fs";
import type { FSWatcher } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";

import {
  copySelection,
  copyWorkspace,
  isAbsoluteProfilePath,
  isProfileUuid,
  isWorkspaceLocation,
  PROFILE_DATABASE_DIRECTORY,
  ProfileFiles,
} from "./profile-files";
import type {
  DatabaseSelection,
  DatabaseWorkspace,
  SelectionRecord,
  WorkspaceLocation,
  WorkspaceRecord,
} from "./profile-files";

const POLL_INTERVAL_MS = 1000;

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

const EMPTY_SNAPSHOT: ProfileDatabaseSnapshot = Object.freeze({
  selections: Object.freeze([]),
  workspaces: Object.freeze([]),
});

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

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

export class ProfileDatabase {
  private readonly currentWorkspace?: string;
  private readonly files: ProfileFiles;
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
  private workspaceRecords = new Map<string, WorkspaceRecord>();
  private currentSnapshot = EMPTY_SNAPSHOT;

  private constructor(
    currentWorkspace: string | undefined,
    log: (message: string) => void,
    files: ProfileFiles
  ) {
    this.currentWorkspace = currentWorkspace;
    this.log = log;
    this.files = files;
  }

  static async open(options: ProfileDatabaseOptions): Promise<ProfileDatabase> {
    if (!isProfileUuid(options.instanceId)) {
      throw new TypeError("Profile Database Instance ID must be a UUID");
    }
    if (!isAbsoluteProfilePath(options.profileDirectory)) {
      throw new TypeError(
        "Profile Database directory must be an absolute path"
      );
    }
    if (
      options.currentWorkspace !== undefined &&
      !isAbsoluteProfilePath(options.currentWorkspace)
    ) {
      throw new TypeError("Current Workspace must be an absolute path");
    }

    const files = new ProfileFiles(
      path.join(options.profileDirectory, PROFILE_DATABASE_DIRECTORY),
      options.log
    );
    const directories = [files.workspacesDirectory, files.selectionsDirectory];
    await Promise.all(
      directories.map(
        async (directory) => await mkdir(directory, { recursive: true })
      )
    );
    const database = new ProfileDatabase(
      options.currentWorkspace,
      options.log,
      files
    );
    await database.refresh();
    for (const directory of directories) {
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
      await this.putWorkspace({ ...change.workspace, status: "active" });
      return;
    }

    if (change.type === "deactivateWorkspace") {
      if (!isAbsoluteProfilePath(change.path)) {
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

    if (!isAbsoluteProfilePath(change.workspace)) {
      throw new TypeError("Selection Workspace is invalid");
    }
    if (change.threadId !== undefined && !isProfileUuid(change.threadId)) {
      throw new TypeError("Selected Thread ID is invalid");
    }
    if (
      change.focusRequest !== undefined &&
      (!isProfileUuid(change.focusRequest) || change.threadId === undefined)
    ) {
      throw new TypeError("Focus request ID is invalid");
    }
    if (
      change.threadId === undefined &&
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
    if (this.currentWorkspace !== undefined) {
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

  private async putWorkspace(workspace: DatabaseWorkspace): Promise<void> {
    const record = await this.files.writeWorkspace(workspace);
    this.workspaceRecords.set(record.path, record);
    this.updateSnapshot();
  }

  private async putSelection(selection: DatabaseSelection): Promise<void> {
    const record = await this.files.writeSelection(selection);
    this.selectionRecords.set(record.workspace, record);
    this.updateSnapshot();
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
        this.files.readWorkspaces(),
        this.files.readSelections(),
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
