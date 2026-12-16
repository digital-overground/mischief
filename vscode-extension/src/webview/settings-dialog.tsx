import { useEffect, useRef, useState } from "react";

import { SettingsPanel } from "../../../shared/webview/settings";
import type { AgentStatus } from "../agents/service";
import type { AgentId } from "../agents/update";
import { postMessage } from "./bridge";
import type { HostToWebviewMessage } from "./protocol";

export const SettingsDialog = ({
  icons,
}: {
  icons?: Partial<Record<AgentId, string>>;
}): React.JSX.Element => {
  const [assignWorkspaceColors, setAssignWorkspaceColors] = useState(true);
  const [todoEnabled, setTodoEnabled] = useState<boolean | undefined>();
  const [defaultAgent, setDefaultAgent] = useState("");
  const [agents, setAgents] = useState<AgentStatus[]>([]);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const receive = (event: MessageEvent<HostToWebviewMessage>): void => {
      if (event.data.type === "showSettings") {
        setAssignWorkspaceColors(event.data.assignWorkspaceColors);
        setTodoEnabled(event.data.todoExtensionEnabled);
        setDefaultAgent(event.data.defaultAgent);
        setAgents(event.data.agents);
        if (
          event.data.open !== false &&
          dialog.current &&
          !dialog.current.open
        ) {
          dialog.current.showModal();
        }
      } else if (event.data.type === "agents") {
        setAgents(event.data.agents);
      }
    };
    window.addEventListener("message", receive);
    return () => {
      window.removeEventListener("message", receive);
    };
  }, []);

  return (
    <SettingsPanel
      agents={agents}
      assignWorkspaceColors={assignWorkspaceColors}
      defaultAgent={defaultAgent}
      dialogRef={dialog}
      icons={icons}
      onAction={(action) => {
        if (action.type === "setAssignWorkspaceColors") {
          setAssignWorkspaceColors(action.value);
        } else if (action.type === "setDefaultAgent") {
          setDefaultAgent(action.id);
        }
        postMessage(action);
      }}
      todoEnabled={todoEnabled}
    />
  );
};
