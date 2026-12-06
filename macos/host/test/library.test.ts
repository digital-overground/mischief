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

import { describe, test } from "vitest";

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
