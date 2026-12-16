import { useEffect, useState } from "react";

import { ProjectSetupDialog as SharedProjectSetupDialog } from "../../../shared/webview/project-setup-dialog";
import type { ProjectSetup } from "../../../shared/webview/project-setup-dialog";
import { postMessage } from "./bridge";
import type { HostToWebviewMessage } from "./protocol";

export const ProjectSetupDialog = (): React.JSX.Element => {
  const [setup, setSetup] = useState<ProjectSetup | null>(null);
  useEffect(() => {
    const receive = (event: MessageEvent<HostToWebviewMessage>): void => {
      if (event.data.type === "showProjectSetup") {
        setSetup(event.data);
      }
    };
    window.addEventListener("message", receive);
    return () => {
      window.removeEventListener("message", receive);
    };
  }, []);
  return (
    <SharedProjectSetupDialog
      setup={setup}
      onDismiss={() => {
        if (setup) {
          postMessage({ project: setup.project, type: "dismissProjectSetup" });
          setSetup(null);
        }
      }}
      onSave={(choice) => {
        if (setup) {
          postMessage({
            ...choice,
            project: setup.project,
            type: "saveProjectSetup",
          });
        }
      }}
    />
  );
};
