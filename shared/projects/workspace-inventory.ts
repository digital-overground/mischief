import { realpath, stat } from "node:fs/promises";
import path from "node:path";

import { availableWorkspaces } from "../profile/profile-files";
import type {
  DatabaseWorkspace,
  WorkspaceLocation,
} from "../profile/profile-files";
import { discoverGitProject } from "./git";
import { projectHue } from "./project-color";
import type { WorkspaceFact } from "./workspace-navigation";

export const locateWorkspace = async (
  folder: string
): Promise<WorkspaceLocation> => {
  const selected = await realpath(folder);
  const stats = await stat(selected);
  if (!stats.isDirectory()) {
    throw new Error("Workspace must be a folder");
  }
  const project = await discoverGitProject(selected);
  if (!project) {
    return { path: selected };
  }
  const [workspace] = project.workspaces
    .filter(
      (candidate) =>
        selected === candidate.path ||
        selected.startsWith(`${candidate.path}${path.sep}`)
    )
    .toSorted((left, right) => right.path.length - left.path.length);
  return { path: workspace?.path ?? selected, projectRoot: project.root };
};

export const discoverWorkspaceInventory = async (
  records: readonly DatabaseWorkspace[],
  log?: (message: string) => void
): Promise<WorkspaceFact[]> => {
  const available = await availableWorkspaces(records, log);
  const activePaths = new Set(available.map((workspace) => workspace.path));
  const roots = new Set(
    available.flatMap(({ projectRoot }) =>
      projectRoot === undefined ? [] : [projectRoot]
    )
  );
  const discovered = await Promise.all(
    [...roots].map(async (root) => {
      const project = await discoverGitProject(root);
      return project?.root === root
        ? project.workspaces.map((workspace) => ({
            ...workspace,
            active: activePaths.has(workspace.path),
            name: path.basename(workspace.path),
            projectHue: projectHue(root),
            projectRoot: root,
          }))
        : [];
    })
  );
  const inventory = new Map<string, WorkspaceFact>(
    discovered.flat().map((row) => [row.path, row])
  );
  for (const workspace of available) {
    if (!inventory.has(workspace.path)) {
      const { projectRoot } = workspace;
      inventory.set(workspace.path, {
        active: true,
        ahead: 0,
        behind: 0,
        changes: 0,
        linked: projectRoot !== undefined && projectRoot !== workspace.path,
        name: path.basename(workspace.path),
        path: workspace.path,
        ...(projectRoot === undefined
          ? {}
          : { projectHue: projectHue(projectRoot), projectRoot }),
      });
    }
  }
  return [...inventory.values()];
};
