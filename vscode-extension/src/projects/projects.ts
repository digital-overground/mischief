import { realpath } from "node:fs/promises";

import type { ProfileDatabase } from "../../../shared/profile/profile-database";
import type { WorkspaceLocation } from "../../../shared/profile/profile-files";
import {
  createGitWorkspace,
  discoverGitProject,
  getGitHubIssueRepository,
  normalizeGitHubRepository,
  setGitHubIssueRepository,
  sourceBranches as listGitSourceBranches,
} from "../../../shared/projects/git";
import type { GitSourceBranch } from "../../../shared/projects/git";
import {
  discoverWorkspaceInventory,
  locateWorkspace,
} from "../../../shared/projects/workspace-inventory";
import { normalizeWorkspaceName } from "../../../shared/projects/workspace-kickoff";
import { workspaceNavigation } from "../../../shared/projects/workspace-navigation";
import type { ProjectsSnapshot } from "../../../shared/projects/workspace-navigation";
import { isNonEmpty, isRecord } from "../present";
import { listOpenGitHubIssues } from "./github";
import { listOpenLinearIssues } from "./linear";
import type { LinearIssue } from "./linear";

export { normalizeGitHubRepository } from "../../../shared/projects/git";
export type { GitSourceBranch } from "../../../shared/projects/git";
export { locateWorkspace } from "../../../shared/projects/workspace-inventory";
export {
  issueWorkspaceName,
  normalizeWorkspaceName,
} from "../../../shared/projects/workspace-kickoff";
export type {
  ProjectsSnapshot,
  Workspace,
} from "../../../shared/projects/workspace-navigation";
export type { LinearIssue } from "./linear";

export interface GitHubIssue {
  number: number;
  title: string;
  url: string;
}

export class Projects {
  private currentWorkspace?: string;
  private readonly database: ProfileDatabase;

  constructor(database: ProfileDatabase) {
    this.database = database;
  }

  async open(folder: string): Promise<ProjectsSnapshot> {
    const workspace = await locateWorkspace(folder);
    this.currentWorkspace = workspace.path;
    await this.activate(workspace);
    return await this.snapshot();
  }

  async add(folder: string): Promise<ProjectsSnapshot> {
    await this.activate(await locateWorkspace(folder));
    return await this.snapshot();
  }

  async refresh(): Promise<ProjectsSnapshot> {
    return await this.snapshot();
  }

  async importPreviousWorkspaces(value: unknown): Promise<void> {
    if (!isRecord(value)) {
      return;
    }
    const previous = value;
    const roots = Array.isArray(previous.roots)
      ? previous.roots.filter(
          (item): item is string => typeof item === "string"
        )
      : [];
    const ungrouped = Array.isArray(previous.ungrouped)
      ? previous.ungrouped.filter(
          (item): item is string => typeof item === "string"
        )
      : [];
    const imported = await Promise.all([
      ...roots.map(async (root) => {
        const project = await discoverGitProject(root);
        return (
          project?.workspaces.map((workspace) => ({
            path: workspace.path,
            projectRoot: project.root,
          })) ?? []
        );
      }),
      ...ungrouped.map(async (folder) => {
        try {
          return [await locateWorkspace(folder)];
        } catch {
          return [];
        }
      }),
    ]);
    const existing = new Set(
      this.database.snapshot().workspaces.map((workspace) => workspace.path)
    );
    const locations = imported.flat();
    const missing = [
      ...new Map(
        locations.map((location) => [location.path, location])
      ).values(),
    ].filter((workspace) => !existing.has(workspace.path));
    for (const workspace of missing) {
      // oxlint-disable-next-line no-await-in-loop -- serialize imports to avoid concurrent profile writes
      await this.activate(workspace);
    }
  }

  async listOpenIssues(
    projectRoot: string,
    chooseRepository: (defaultRepository: string) => Promise<string | undefined>
  ): Promise<GitHubIssue[] | undefined> {
    const root = await realpath(projectRoot);
    if (
      !this.database
        .snapshot()
        .workspaces.some(
          (workspace) =>
            workspace.projectRoot === root && workspace.status === "active"
        )
    ) {
      throw new Error("Project is not in Mischief");
    }
    const issueRepository = await getGitHubIssueRepository(root);
    const selected = issueRepository.configured
      ? issueRepository.repository
      : await chooseRepository(issueRepository.repository);
    if (selected === undefined) {
      return undefined;
    }
    const repository = normalizeGitHubRepository(selected);
    if (!isNonEmpty(repository)) {
      throw new Error("Enter a GitHub repository as owner/repo");
    }
    const issues = await listOpenGitHubIssues(root, repository);
    if (!issueRepository.configured) {
      await setGitHubIssueRepository(root, repository);
    }
    return issues;
  }

  async listOpenLinearIssues(projectRoot: string): Promise<LinearIssue[]> {
    const root = await realpath(projectRoot);
    if (
      !this.database
        .snapshot()
        .workspaces.some(
          (workspace) =>
            workspace.projectRoot === root && workspace.status === "active"
        )
    ) {
      throw new Error("Project is not in Mischief");
    }
    return await listOpenLinearIssues(root);
  }

  async sourceBranches(projectRoot: string): Promise<GitSourceBranch[]> {
    const root = await realpath(projectRoot);
    if (
      !this.database
        .snapshot()
        .workspaces.some(
          (workspace) =>
            workspace.projectRoot === root && workspace.status === "active"
        )
    ) {
      throw new Error("Project is not in Mischief");
    }
    return await listGitSourceBranches(root);
  }

  async createWorkspace(
    projectRoot: string,
    name: string,
    sourceRef?: string
  ): Promise<string> {
    const root = await realpath(projectRoot);
    const listed = this.database
      .snapshot()
      .workspaces.some(
        (workspace) =>
          workspace.projectRoot === root && workspace.status === "active"
      );
    if (!listed) {
      throw new Error("Project is not in Mischief");
    }
    const branch = normalizeWorkspaceName(name);
    if (!branch || /[/\\]/u.test(branch)) {
      throw new Error("Enter a Workspace name without slashes");
    }
    const workspace = await createGitWorkspace(root, branch, sourceRef);
    await this.activate({ path: workspace, projectRoot: root });
    return workspace;
  }

  async remove(folder: string): Promise<ProjectsSnapshot> {
    const workspace = await locateWorkspace(folder);
    await this.database.apply({
      path: workspace.path,
      type: "deactivateWorkspace",
    });
    return await this.snapshot();
  }

  private async activate(workspace: WorkspaceLocation): Promise<void> {
    await this.database.apply({ type: "activateWorkspace", workspace });
  }

  private async snapshot(): Promise<ProjectsSnapshot> {
    const inventory = await discoverWorkspaceInventory(
      this.database.snapshot().workspaces
    );
    return workspaceNavigation(inventory, this.currentWorkspace);
  }
}
