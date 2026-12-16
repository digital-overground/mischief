export interface WorkspaceFact {
  active: boolean;
  ahead: number;
  behind: number;
  branch?: string;
  changes: number;
  linked: boolean;
  name: string;
  path: string;
  projectHue?: number;
  projectRoot?: string;
}

export interface Workspace extends Omit<WorkspaceFact, "active"> {
  current: boolean;
  color?: string;
}

export interface ProjectsSnapshot {
  navigation: {
    workspaces: Workspace[];
    inventory?: Workspace[];
    current?: { workspace: Workspace; projectRoot?: string };
  };
}

export const workspaceNavigation = (
  facts: readonly WorkspaceFact[],
  currentPath?: string,
  allActiveRows = false
): ProjectsSnapshot => {
  const workspaces: Workspace[] = [];
  const inventory = facts.map(({ active, ...fact }) => {
    const row = {
      ...fact,
      current: active && (allActiveRows || fact.path === currentPath),
    };
    if (active) {
      workspaces.push(row);
    }
    return row;
  });
  const workspace = workspaces.find((row) => row.path === currentPath);
  return {
    navigation: {
      inventory,
      workspaces: workspaces.toSorted((a, b) => a.name.localeCompare(b.name)),
      ...(workspace
        ? {
            current: {
              ...(workspace.projectRoot === undefined
                ? {}
                : { projectRoot: workspace.projectRoot }),
              workspace,
            },
          }
        : {}),
    },
  };
};

const count = (value: unknown): boolean =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

export const isWorkspaceFact = (value: unknown): value is WorkspaceFact => {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- validate each wire field below.
  const row = value as Record<string, unknown>;
  return (
    typeof row.path === "string" &&
    typeof row.name === "string" &&
    typeof row.active === "boolean" &&
    typeof row.linked === "boolean" &&
    (row.projectRoot === undefined || typeof row.projectRoot === "string") &&
    (row.projectHue === undefined ||
      (typeof row.projectHue === "number" &&
        count(row.projectHue) &&
        row.projectHue < 360)) &&
    (row.branch === undefined || typeof row.branch === "string") &&
    count(row.ahead) &&
    count(row.behind) &&
    count(row.changes)
  );
};
