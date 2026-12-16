import agentConfig from "./agents/config.json";

export interface AppSettings {
  defaultAgent?: keyof typeof agentConfig | null;
  projectColors?: boolean;
  todoExtensionEnabled?: boolean;
}

const isDefaultAgent = (value: unknown): boolean =>
  value === undefined ||
  value === null ||
  (typeof value === "string" && Object.hasOwn(agentConfig, value));

export const isAppSettings = (value: unknown): value is AppSettings =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  (!("defaultAgent" in value) || isDefaultAgent(value.defaultAgent)) &&
  (!("projectColors" in value) || typeof value.projectColors === "boolean") &&
  (!("todoExtensionEnabled" in value) ||
    typeof value.todoExtensionEnabled === "boolean");
