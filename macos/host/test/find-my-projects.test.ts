import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, test, vi } from "vitest";

import { ProfileFiles } from "../../../shared/profile/profile-files.js";
import { projectHue } from "../../../shared/projects/project-color.js";
import { findMyProjects } from "../find-my-projects.js";
import { activateWorkspace, snapshot } from "../library.js";
import { HostThreadStore } from "../thread-store.js";

const fixture = async (): Promise<string> =>
  await realpath(await mkdtemp(path.join(tmpdir(), "mischief-pi-scan-")));

const writeSession = async (filename: string, cwd: string, seconds: number) => {
  const header = {
    cwd,
    id: "pi-session-id",
    timestamp: new Date(0).toISOString(),
    type: "session",
    version: 3,
  };
  await writeFile(
    filename,
    `${JSON.stringify(header)}\n{"type":"message","message":"private conversation"}\n`
  );
  await utimes(filename, seconds, seconds);
};

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { stdio: "ignore" });

describe("Pi Workspace discovery", () => {
  test("Pi discovery is read-only, returns only Workspace metadata, and activates only a confirmed folder", async () => {
    const root = await fixture();
    const threadStore = await HostThreadStore.open(path.join(root, "host"));
    vi.stubEnv("GIT_CEILING_DIRECTORIES", root);
    try {
      const profile = path.join(root, "profile");
      const agent = path.join(root, "agent");
      const sessions = path.join(agent, "sessions", "--encoded-directory--");
      const custom = path.join(root, "custom");
      const chosen = path.join(root, "chosen");
      const unchecked = path.join(root, "unchecked");
      const alias = path.join(root, "alias");
      await mkdir(sessions, { recursive: true });
      await mkdir(custom);
      await mkdir(chosen);
      await mkdir(unchecked);
      await symlink(chosen, alias);
      await writeSession(path.join(sessions, "chosen.jsonl"), chosen, 100);
      await writeSession(path.join(custom, "alias.jsonl"), alias, 300);
      await writeSession(
        path.join(sessions, "unchecked.jsonl"),
        unchecked,
        200
      );
      await writeSession(
        path.join(sessions, "missing.jsonl"),
        path.join(root, "gone"),
        400
      );
      await writeSession(path.join(sessions, "relative.jsonl"), ".", 500);
      await writeFile(path.join(sessions, "malformed.jsonl"), "{broken\n");
      await symlink(
        path.join(sessions, "chosen.jsonl"),
        path.join(custom, "symlink.jsonl")
      );
      const env = {
        PI_CODING_AGENT_DIR: agent,
        PI_CODING_AGENT_SESSION_DIR: custom,
      };

      assert.deepEqual(await findMyProjects(profile, env), [
        { lastUsedAt: 300_000, path: chosen },
        { lastUsedAt: 200_000, path: unchecked },
      ]);
      await assert.rejects(stat(profile), { code: "ENOENT" });
      assert.equal(threadStore.all().length, 0);

      await activateWorkspace(chosen, profile);
      const library = await snapshot(profile);
      assert.deepEqual(
        library.workspaces.map((row) => row.path),
        [chosen]
      );
      const records = await new ProfileFiles(
        profile,
        console.error
      ).readWorkspaces();
      assert.deepEqual(
        records.map(({ path: folder, status }) => [folder, status]),
        [[chosen, "active"]]
      );
      assert.equal(threadStore.all().length, 0);
      assert.deepEqual(await findMyProjects(profile, env), [
        { lastUsedAt: 200_000, path: unchecked },
      ]);

      await rm(unchecked, { recursive: true });
      await assert.rejects(
        activateWorkspace(unchecked, profile, { exactPath: true }),
        {
          code: "ENOENT",
        }
      );
      await symlink(chosen, unchecked);
      await assert.rejects(
        activateWorkspace(unchecked, profile, { exactPath: true }),
        /location changed/u
      );
      assert.deepEqual(
        await new ProfileFiles(profile, console.error).readWorkspaces(),
        records
      );
    } finally {
      vi.unstubAllEnvs();
      threadStore.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  test("Pi discovery groups linked Workspaces but keeps separate clones distinct", async () => {
    const root = await fixture();
    try {
      const sessions = path.join(root, "sessions");
      const primary = path.join(root, "primary");
      const nested = path.join(primary, "subdir");
      const linked = path.join(root, "linked");
      const clone = path.join(root, "clone");
      await mkdir(nested, { recursive: true });
      await mkdir(sessions);
      git(primary, "init", "-b", "main");
      git(
        primary,
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.test",
        "commit",
        "--allow-empty",
        "-m",
        "Fixture"
      );
      git(root, "clone", primary, clone);
      git(primary, "remote", "add", "origin", primary);
      git(primary, "worktree", "add", "-b", "linked", linked);
      await writeSession(path.join(sessions, "primary.jsonl"), nested, 100);
      await writeSession(path.join(sessions, "linked.jsonl"), linked, 200);
      await writeSession(path.join(sessions, "clone.jsonl"), clone, 300);

      assert.deepEqual(
        await findMyProjects(path.join(root, "profile"), {
          PI_CODING_AGENT_DIR: root,
        }),
        [
          {
            branch: "main",
            lastUsedAt: 300_000,
            path: clone,
            projectHue: projectHue(clone),
            projectRoot: clone,
          },
          {
            branch: "linked",
            lastUsedAt: 200_000,
            path: linked,
            projectHue: projectHue(primary),
            projectRoot: primary,
          },
          {
            branch: "main",
            lastUsedAt: 100_000,
            path: primary,
            projectHue: projectHue(primary),
            projectRoot: primary,
          },
        ]
      );
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
});
