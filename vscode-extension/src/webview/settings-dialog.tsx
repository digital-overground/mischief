import { useEffect, useRef, useState } from "react";

import {
  defaultAppearance,
  resolveAppearance,
} from "../../../shared/theme/appearance";
import { useAppearance } from "../../../shared/webview/appearance";
import type { WorkspaceDiscoveryRequest } from "../../../shared/webview/find-my-projects-control";
import { SettingsPanel } from "../../../shared/webview/settings";
import type { AgentStatus } from "../agents/service";
import type { AgentId } from "../agents/update";
import { postMessage } from "./bridge";
import type { HostToWebviewMessage } from "./protocol";

export const SettingsDialog = ({
  hostConnection,
  icons,
  requestDiscovery,
}: {
  hostConnection: Omit<
    Extract<HostToWebviewMessage, { type: "hostConnection" }>,
    "type"
  >;
  icons?: Partial<Record<AgentId, string>>;
  requestDiscovery: WorkspaceDiscoveryRequest;
}): React.JSX.Element => {
  const [assignWorkspaceColors, setAssignWorkspaceColors] = useState(true);
  const [todoEnabled, setTodoEnabled] = useState<boolean | undefined>();
  const [defaultAgent, setDefaultAgent] = useState("");
  const [agents, setAgents] = useState<AgentStatus[]>([]);
  const dialog = useRef<HTMLDialogElement>(null);
  const [appearance, setAppearance] = useState(defaultAppearance);
  const { contrast, scheme } = useAppearance(appearance, "vscode");

  useEffect(() => {
    const receive = (event: MessageEvent<HostToWebviewMessage>): void => {
      if (event.data.type === "appearance") {
        setAppearance(resolveAppearance(event.data.value));
      } else if (event.data.type === "showSettings") {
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
      appearance={{
        contrast,
        onChange: (value) => {
          setAppearance(value);
          postMessage({ type: "setAppearance", value });
        },
        scheme,
        value: appearance,
      }}
      assignWorkspaceColors={assignWorkspaceColors}
      defaultAgent={defaultAgent}
      diagnostics={[
        { label: "Host", value: hostConnection.state },
        ...(hostConnection.message === undefined
          ? []
          : [{ label: "Details", value: hostConnection.message }]),
      ]}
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
      requestDiscovery={requestDiscovery}
      todoEnabled={todoEnabled}
    />
  );
};
