import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, test, vi } from "vitest";

import { ProfileDatabase } from "../../../shared/profile/profile-database";

describe(ProfileDatabase, () => {
  test("Instances observe activation and any Instance may deactivate", async () => {
    vi.useFakeTimers();
    const profileDirectory = await mkdtemp(
      path.join(tmpdir(), "mischief-profile-database-")
    );
    const workspacePath = path.join(profileDirectory, "workspace");
    const log = vi.fn<(message: string) => void>();
    const first = await ProfileDatabase.open({
      currentWorkspace: workspacePath,
      instanceId: "00000000-0000-4000-8000-000000000001",
      log,
      profileDirectory,
    });
    const second = await ProfileDatabase.open({
      currentWorkspace: path.join(profileDirectory, "other-workspace"),
      instanceId: "00000000-0000-4000-8000-000000000002",
      log,
      profileDirectory,
    });

    try {
      const previous = second.snapshot();
      let changed = false;
      second.onChange(() => {
        changed = true;
      });

      await first.apply({
        type: "activateWorkspace",
        workspace: { path: workspacePath },
      });
      await vi.advanceTimersByTimeAsync(1000);
      await vi.waitFor(() => {
        expect(changed).toBeTruthy();
      });

      expect(second.snapshot().workspaces).toStrictEqual([
        { path: workspacePath, status: "active" },
      ]);
      expect(previous.workspaces).toStrictEqual([]);

      await second.apply({
        path: workspacePath,
        type: "deactivateWorkspace",
      });
      await vi.advanceTimersByTimeAsync(1000);
      await vi.waitFor(() => {
        expect(first.snapshot().workspaces).toStrictEqual([
          { path: workspacePath, status: "inactive" },
        ]);
      });
    } finally {
      await Promise.all([first.dispose(), second.dispose()]);
      await rm(profileDirectory, { force: true, recursive: true });
      vi.useRealTimers();
    }
  });

  test("an owning Instance receives a remote focus request with polling fallback", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const profileDirectory = await mkdtemp(
      path.join(tmpdir(), "mischief-profile-database-")
    );
    const workspace = path.join(profileDirectory, "workspace");
    const owner = await ProfileDatabase.open({
      currentWorkspace: workspace,
      instanceId: "00000000-0000-4000-8000-000000000001",
      log: vi.fn<(message: string) => void>(),
      profileDirectory,
    });
    let source: ProfileDatabase | undefined;
    const threadId = "10000000-0000-4000-8000-000000000001";
    const request = "20000000-0000-4000-8000-000000000001";
    try {
      source = await ProfileDatabase.open({
        currentWorkspace: path.join(profileDirectory, "other"),
        instanceId: "00000000-0000-4000-8000-000000000002",
        log: vi.fn<(message: string) => void>(),
        profileDirectory,
      });
      await source.apply({
        focusRequest: request,
        threadId,
        type: "selectThread",
        workspace,
      });
      await vi.advanceTimersByTimeAsync(1000);
      await vi.waitFor(() => {
        expect(owner.snapshot().selections).toStrictEqual([
          { focusRequest: request, threadId, workspace },
        ]);
      });
    } finally {
      await Promise.all([owner.dispose(), source?.dispose()]);
      await rm(profileDirectory, { force: true, recursive: true });
      vi.useRealTimers();
    }
  });

  test("foreign Thread selections sync without reading old Thread records", async () => {
    vi.useFakeTimers();
    const profileDirectory = await mkdtemp(
      path.join(tmpdir(), "mischief-profile-database-")
    );
    const workspacePath = path.join(profileDirectory, "workspace");
    const owner = await ProfileDatabase.open({
      currentWorkspace: workspacePath,
      instanceId: "00000000-0000-4000-8000-000000000001",
      log: vi.fn<(message: string) => void>(),
      profileDirectory,
    });
    const reader = await ProfileDatabase.open({
      currentWorkspace: path.join(profileDirectory, "other-workspace"),
      instanceId: "00000000-0000-4000-8000-000000000002",
      log: vi.fn<(message: string) => void>(),
      profileDirectory,
    });
    const threadId = "10000000-0000-4000-8000-000000000001";

    try {
      await owner.apply({
        threadId,
        type: "selectThread",
        workspace: workspacePath,
      });
      await vi.advanceTimersByTimeAsync(1000);
      await vi.waitFor(() => {
        expect(reader.snapshot()).toMatchObject({
          selections: [{ threadId, workspace: workspacePath }],
        });
      });
      await expect(
        reader.apply({ type: "selectThread", workspace: workspacePath })
      ).rejects.toThrow("owning Workspace Instance");
      await expect(
        reader.apply({
          threadId,
          type: "selectThread",
          workspace: workspacePath,
        })
      ).resolves.toBeUndefined();
      expect(reader.snapshot().selections).toStrictEqual([
        { threadId, workspace: workspacePath },
      ]);
    } finally {
      await Promise.all([owner.dispose(), reader.dispose()]);
      await rm(profileDirectory, { force: true, recursive: true });
      vi.useRealTimers();
    }
  });

  test("leaves existing Thread files untouched on startup", async () => {
    const profileDirectory = await mkdtemp(
      path.join(tmpdir(), "mischief-profile-database-")
    );
    const threadsDirectory = path.join(
      profileDirectory,
      "profile-db-v1",
      "threads"
    );
    const id = "10000000-0000-4000-8000-000000000001";
    const filename = path.join(threadsDirectory, `${id}.json`);
    const workspace = path.join(profileDirectory, "workspace");
    const record = {
      authentication: {
        args: ["--token", "secret"],
        command: "agent",
        env: { TOKEN: "secret" },
        label: "Log in",
      },
      createdAt: "2026-09-11T12:00:00.000Z",
      error: "Login required",
      id,
      name: "Saved Thread",
      retryText: "Try again",
      status: "error",
      updatedAt: "2026-09-11T12:01:00.000Z",
      version: 1,
      workspace,
      writtenAt: Date.now(),
    };
    await mkdir(threadsDirectory, { recursive: true });
    await writeFile(filename, JSON.stringify(record));
    const database = await ProfileDatabase.open({
      currentWorkspace: workspace,
      instanceId: "00000000-0000-4000-8000-000000000001",
      log: vi.fn<(message: string) => void>(),
      profileDirectory,
    });
    try {
      expect(database.snapshot()).not.toHaveProperty("threads");
      await expect(readFile(filename, "utf-8")).resolves.toBe(
        JSON.stringify(record)
      );
    } finally {
      await database.dispose();
      await rm(profileDirectory, { force: true, recursive: true });
    }
  });
});
