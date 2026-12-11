import agentConfig from "../../agents/config.json";
import { isNonEmpty } from "../transcript/present";

type AgentId = keyof typeof agentConfig;

export const AgentIcon = ({
  id,
  icons,
}: {
  id: AgentId;
  icons?: Partial<Record<AgentId, string>>;
}): React.JSX.Element | null => {
  const src = icons?.[id];
  return isNonEmpty(src) ? (
    <span
      aria-label={agentConfig[id].name}
      className="agent-icon"
      role="img"
      style={{ maskImage: `url("${src}")` }}
      title={agentConfig[id].name}
    />
  ) : null;
};
