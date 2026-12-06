import config from "../../../shared/agents/config.json";

export const AGENTS = config;
export type AgentId = keyof typeof AGENTS;
export const isAgentId = (id: unknown): id is AgentId =>
  typeof id === "string" && Object.hasOwn(AGENTS, id);
export const AGENT_IDS: AgentId[] = Object.keys(AGENTS).filter(isAgentId);
