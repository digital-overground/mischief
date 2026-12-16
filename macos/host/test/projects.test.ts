import { execFile } from "node:child_process";
import {
  chmod,
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";
/* oxlint-disable vitest/max-expects -- one integration test checks the full review, write, copy, command, and rejection flow. */

import { getGitHubIssueRepository } from "../../../shared/projects/git.js";
import { readWorkspaceSettings } from "../../../vscode-extension/src/workspace-settings.js";
import { workspaceContextItems } from "../context.js";
import {
  activateWorkspace,
  deactivateWorkspace,
  snapshot,
} from "../library.js";
import {
  activateDiscoveredWorkspace,
  activeProject,
  projectCreate,
  projectIssues,
  projectPreview,
  saveProject,
  workspaceInventory,
  workspaceStatuses,
} from "../projects.js";

// oxlint-disable-next-line typescript/strict-void-return -- Node's execFile callback also returns a process handle.
const run = promisify(execFile);
describe("Host Project actions", () => {
  const temporary: string[] = [];
  afterEach(async () => {
    await Promise.all(
      temporary.splice(0).map(async (root) => {
        await rm(root, { force: true, recursive: true });
      })
    );
  });

  it("lists Workspace files without following symlinks or build folders", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mischief-context-parity-"));
    temporary.push(root);
    await mkdir(path.join(root, "src"));
    await mkdir(path.join(root, "node_modules"));
    await writeFile(path.join(root, "src", "main.ts"), "export {};\n");
    await writeFile(path.join(root, "node_modules", "hidden.ts"), "");
    await symlink(path.join(root, "node_modules"), path.join(root, "linked"));
    await expect(workspaceContextItems(root)).resolves.toStrictEqual([
      "src/",
      "src/main.ts",
    ]);
  });

  it("lists GitHub and Linear issues using the same CLIs and repository setting as VS Code", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mischief-issue-parity-"));
    temporary.push(root);
    const project = await realpath(root);
    const bin = path.join(project, "bin");
    await mkdir(bin);
    await run("git", ["init", "-b", "main", project]);
    await run("git", [
      "-C",
      project,
      "remote",
      "add",
      "origin",
      "https://github.com/example/repo.git",
    ]);
    const gh = path.join(bin, "gh");
    const linear = path.join(bin, "linear");
    await writeFile(
      gh,
      '#!/bin/sh\nprintf \'[{"number":42,"title":"Fix the menu","url":"https://github.com/example/repo/issues/42"}]\\n\'\n'
    );
    await writeFile(
      linear,
      '#!/bin/sh\nprintf \'[{"identifier":"MIS-42","title":"Fix the menu","url":"https://linear.app/example/issue/MIS-42"}]\\n\'\n'
    );
    await chmod(gh, 0o700);
    await chmod(linear, 0o700);
    const previous = process.env.PATH;
    process.env.PATH = `${bin}:${previous ?? ""}`;
    try {
      await expect(
        projectIssues(project, "github", "example/repo")
      ).resolves.toMatchObject([{ number: 42 }]);
      await expect(getGitHubIssueRepository(project)).resolves.toMatchObject({
        configured: true,
        repository: "example/repo",
      });
      await expect(projectIssues(project, "linear")).resolves.toMatchObject([
        { identifier: "MIS-42" },
      ]);
    } finally {
      process.env.PATH = previous;
    }
  });

  it("reviews settings, copies chosen ignored files and creates a linked Workspace from the selected branch", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mischief-project-parity-"));
    temporary.push(root);
    await mkdir(path.join(root, "project"));
    const project = await realpath(path.join(root, "project"));
    const profile = path.join(root, "profile");
    await run("git", ["init", "-b", "main", project]);
    await run("git", [
      "-C",
      project,
      "config",
      "user.email",
      "parity@example.test",
    ]);
    await run("git", ["-C", project, "config", "user.name", "Parity test"]);
    await writeFile(path.join(project, ".gitignore"), ".env\ncache.note\n");
    await writeFile(path.join(project, ".env"), "LOCAL_ONLY=1\n");
    await writeFile(path.join(project, "cache.note"), "Ignored local cache\n");
    await writeFile(path.join(project, "package.json"), "{}\n");
    await run("git", ["-C", project, "add", ".gitignore", "package.json"]);
    await run("git", ["-C", project, "commit", "-m", "fixture"]);
    await activateWorkspace(project, profile);
    await expect(activeProject(project, profile)).resolves.toBe(project);
    await expect(activeProject(await realpath(root), profile)).rejects.toThrow(
      "not active"
    );
    const preview = await projectPreview(project);
    expect(preview.entries).toStrictEqual([".env", "cache.note"]);
    expect(preview.selected).toStrictEqual([]);
    const choice = {
      command: "printf setup > setup-marker",
      hashes: preview.hashes,
      selected: [".env"],
    };
    await expect(
      saveProject(project, { ...choice, selected: ["../secret"] })
    ).rejects.toThrow("inputs changed");
    await rm(path.join(project, ".env"));
    await expect(saveProject(project, choice)).rejects.toThrow(
      "inputs changed"
    );
    await writeFile(path.join(project, ".env"), "LOCAL_ONLY=1\n");
    await writeFile(path.join(project, "package.json"), '{"name":"changed"}\n');
    await expect(
      projectCreate(project, "Feature One", "main", choice, profile)
    ).rejects.toThrow("inputs changed");
    await writeFile(path.join(project, "package.json"), "{}\n");
    await saveProject(project, choice);
    const { settings } = await readWorkspaceSettings(project);
    expect(settings["mischief.copyIgnoredItems"]).toStrictEqual([".env"]);
    await expect(projectPreview(project)).resolves.toMatchObject({
      command: choice.command,
      review: false,
      selected: [".env"],
    });
    const { path: workspace, warnings } = await projectCreate(
      project,
      "Feature One",
      "main",
      choice,
      profile
    );
    expect(warnings).toStrictEqual([]);
    await expect(readFile(path.join(workspace, ".env"), "utf-8")).resolves.toBe(
      "LOCAL_ONLY=1\n"
    );
    await expect(
      readFile(path.join(workspace, "setup-marker"), "utf-8")
    ).resolves.toBe("setup");
    const library = await snapshot(profile);
    const statuses = await workspaceStatuses(profile);
    expect(statuses).toMatchObject([
      { branch: "main", linked: false, path: project },
      { branch: "feature-one", linked: true, path: workspace },
    ]);
    expect(library.workspaces).toStrictEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: workspace, projectRoot: project }),
      ])
    );
    await deactivateWorkspace(project, profile);
    const afterClose = await snapshot(profile);
    expect(afterClose.workspaces).toMatchObject([{ path: workspace }]);
    await expect(workspaceInventory(profile)).resolves.toMatchObject([
      { active: false, branch: "main", path: project, projectRoot: project },
      {
        active: true,
        branch: "feature-one",
        path: workspace,
        projectRoot: project,
      },
    ]);
    await expect(activateDiscoveredWorkspace(root, profile)).rejects.toThrow(
      "not in a discovered Project"
    );
    await activateDiscoveredWorkspace(project, profile);
    const reopened = await snapshot(profile);
    expect(reopened.workspaces.map(({ path: folder }) => folder)).toContain(
      project
    );
    await expect(
      projectCreate(project, "../../escape", "main", choice, profile)
    ).rejects.toThrow("without slashes");
    await expect(
      projectCreate(project, "another", "missing", choice, profile)
    ).rejects.toThrow("no longer available");
  });
});
