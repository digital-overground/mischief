import type { AgentStatus } from "../../../shared/agents/status";
import type { AgentId } from "./update";

export type { AgentStatus } from "../../../shared/agents/status";

export interface AgentService {
  availableAgents: () => AgentId[];
  check: (id: AgentId, force?: boolean) => Promise<void>;
  dispose: () => void;
  install: (id: AgentId) => Promise<void>;
  onChange: (listener: (statuses: AgentStatus[]) => void) => () => void;
  piCli: () => string | undefined;
  snapshot: () => AgentStatus[];
}
