import type { AgentId } from "./update";

export interface AgentStatus {
  id: AgentId;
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

export interface AgentService {
  availableAgents: () => AgentId[];
  check: (id: AgentId, force?: boolean) => Promise<void>;
  dispose: () => void;
  install: (id: AgentId) => Promise<void>;
  onChange: (listener: (statuses: AgentStatus[]) => void) => () => void;
  piCli: () => string | undefined;
  snapshot: () => AgentStatus[];
}
