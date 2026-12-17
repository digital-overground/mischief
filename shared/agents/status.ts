import type agentConfig from "./config.json";

export interface AgentStatus {
  id: keyof typeof agentConfig;
  name: string;
  installedVersion?: string;
  latestVersion?: string;
  managed?: boolean;
  error?: string;
  state:
    | "waiting"
    | "checking"
    | "installing"
    | "updateAvailable"
    | "current"
    | "newer"
    | "unknown"
    | "missing";
}

export const installedAgentIds = (
  statuses: readonly AgentStatus[]
): AgentStatus["id"][] =>
  statuses
    .filter(({ installedVersion }) => installedVersion !== undefined)
    .map(({ id }) => id);

export const resolveDefaultAgent = (
  installed: readonly AgentStatus["id"][],
  configured?: AgentStatus["id"] | null
): AgentStatus["id"] | undefined => {
  if (installed.length === 1) {
    return installed[0];
  }
  return configured !== undefined &&
    configured !== null &&
    installed.includes(configured)
    ? configured
    : undefined;
};
