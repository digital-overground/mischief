import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  rm,
  writeFile,
  readFile,
  realpath,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, test, vi } from "vitest";

import { ProfileDatabase } from "../../../shared/profile/profile-database.js";
import { PROFILE_DATABASE_DIRECTORY } from "../../../shared/profile/profile-files.js";
import {
  snapshot,
  selectThread,
  activateWorkspace,
  deactivateWorkspace,
} from "../library.js";

describe("Default profile database", () => {
  test("Default profile snapshot lists Workspaces but ignores old Thread files", async () => {
    const root = await realpath(
      await mkdtemp(path.join(tmpdir(), "mischief-library-"))
    );
    try {
      const workspace = path.join(root, "checkout");
      await mkdir(workspace);
      await mkdir(path.join(root, "workspaces"));
      await mkdir(path.join(root, "threads"));
      const name = `${createHash("sha256").update(workspace).digest("hex")}.json`;
      await writeFile(
        path.join(root, "workspaces", name),
        JSON.stringify({
          path: workspace,
          status: "active",
          version: 1,
          writtenAt: 1,
        })
      );
      const id = "11111111-1111-4111-8111-111111111111";
      await writeFile(
        path.join(root, "threads", `${id}.json`),
        JSON.stringify({
          id,
          name: "Needs help",
          owner: "host",
          status: "waiting",
          updatedAt: new Date().toISOString(),
          version: 1,
          workspace,
          writtenAt: 1,
        })
      );
      const result = await snapshot(root);
      assert.equal(result.attention, 0);
      assert.deepEqual(result.workspaces[0].threads, []);
      await selectThread(workspace, id, root);
      const selected: unknown = JSON.parse(
        await readFile(path.join(root, "selections", name), "utf-8")
      );
      assert.ok(
        typeof selected === "object" &&
          selected !== null &&
          "threadId" in selected &&
          "focusRequest" in selected &&
          typeof selected.focusRequest === "string"
      );
      assert.equal(selected.threadId, id);
      assert.match(selected.focusRequest, /^[0-9a-f-]{36}$/u);
      await assert.rejects(selectThread(workspace, "not-a-thread-id", root));
      await writeFile(
        path.join(root, "workspaces", name),
        JSON.stringify({
          path: workspace,
          status: "inactive",
          version: 1,
          writtenAt: 2,
        })
      );
      const after = await snapshot(root);
      assert.equal(after.attention, 0);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  test("the Host and the editor share profile records and reject mismatched filenames", async () => {
    const profile = await realpath(
      await mkdtemp(path.join(tmpdir(), "mischief-shared-profile-"))
    );
    const root = path.join(profile, PROFILE_DATABASE_DIRECTORY);
    const editorWorkspace = path.join(profile, "editor");
    const hostWorkspace = path.join(profile, "host");
    const invalidWorkspace = path.join(profile, "invalid");
    const threadId = "11111111-1111-4111-8111-111111111111";
    const logs = vi.fn<(message: string) => void>();
    const database = await ProfileDatabase.open({
      instanceId: "22222222-2222-4222-8222-222222222222",
      log: logs,
      profileDirectory: profile,
    });
    try {
      await Promise.all(
        [editorWorkspace, hostWorkspace, invalidWorkspace].map(
          async (folder) => {
            await mkdir(folder);
          }
        )
      );
      await database.apply({
        type: "activateWorkspace",
        workspace: { path: editorWorkspace },
      });
      const before = await snapshot(root);
      assert.deepEqual(
        before.workspaces.map((workspace) => workspace.path),
        [editorWorkspace]
      );
      execFileSync("git", ["-C", hostWorkspace, "init", "-q"]);
      await activateWorkspace(hostWorkspace, root);
      await selectThread(hostWorkspace, threadId, root);
      await writeFile(
        path.join(root, "workspaces", "wrong.json"),
        JSON.stringify({
          path: invalidWorkspace,
          status: "active",
          version: 1,
          writtenAt: 1,
        })
      );
      await writeFile(
        path.join(root, "selections", "wrong.json"),
        JSON.stringify({
          threadId,
          version: 1,
          workspace: invalidWorkspace,
          writtenAt: 1,
        })
      );
      const expected = [editorWorkspace, hostWorkspace];
      const after = await snapshot(root);
      assert.deepEqual(
        after.workspaces.map((workspace) => workspace.path),
        expected
      );
      await vi.waitFor(() => {
        for (const folder of ["workspaces", "selections"]) {
          assert.ok(
            logs.mock.calls.some(([message]) =>
              message.endsWith(`${folder}/wrong.json`)
            )
          );
        }
        const current = database.snapshot();
        assert.deepEqual(
          current.workspaces.map((workspace) => workspace.path),
          expected
        );
        assert.deepEqual(
          current.selections.map(({ workspace, threadId: selected }) => ({
            selected,
            workspace,
          })),
          [{ selected: threadId, workspace: hostWorkspace }]
        );
      });
    } finally {
      await database.dispose();
      await rm(profile, { force: true, recursive: true });
    }
  });

  test("adding a Git folder groups it under its Project; deactivation hides it", async () => {
    const root = await realpath(
      await mkdtemp(path.join(tmpdir(), "mischief-workspace-"))
    );
    const folder = path.join(root, "project");
    try {
      await mkdir(folder);
      execFileSync("git", ["-C", folder, "init", "-q"]);
      await activateWorkspace(folder, root);
      const current = await snapshot(root);
      assert.equal(current.workspaces[0].projectRoot, folder);
      execFileSync("git", [
        "-C",
        folder,
        "-c",
        "user.email=test@example.invalid",
        "-c",
        "user.name=Test",
        "commit",
        "--allow-empty",
        "-qm",
        "init",
      ]);
      const linked = path.join(root, "linked");
      execFileSync("git", [
        "-C",
        folder,
        "worktree",
        "add",
        "-qb",
        "feature",
        linked,
      ]);
      await activateWorkspace(linked, root);
      const grouped = await snapshot(root);
      assert.equal(
        grouped.workspaces.find((w) => w.path === linked)?.projectRoot,
        folder
      );
      await deactivateWorkspace(linked, root);
      await deactivateWorkspace(folder, root);
      const after = await snapshot(root);
      assert.equal(after.workspaces.length, 0);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
});
