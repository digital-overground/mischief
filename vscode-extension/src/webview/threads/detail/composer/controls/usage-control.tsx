import { UsageControl as SharedUsageControl } from "../../../../../../../shared/webview/thread/usage-control";
import { postMessage } from "../../../../bridge";

export const UsageControl = (
  props: Omit<React.ComponentProps<typeof SharedUsageControl>, "onCompact">
): React.JSX.Element => (
  <SharedUsageControl
    {...props}
    onCompact={() => {
      postMessage({ images: [], text: "/compact", type: "prompt" });
    }}
  />
);
