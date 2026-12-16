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
