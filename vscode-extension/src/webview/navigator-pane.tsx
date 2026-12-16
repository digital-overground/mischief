import { NavigatorPane as SharedNavigatorPane } from "../../../shared/webview/thread/navigator-pane";
import { postMessage } from "./bridge";

export {
  indicatorLabel,
  StatusIndicator,
} from "../../../shared/webview/thread/navigator-pane";

export const NavigatorPane = (
  props: Omit<React.ComponentProps<typeof SharedNavigatorPane>, "onAction">
): React.JSX.Element => (
  <SharedNavigatorPane
    {...props}
    onAction={(action) => {
      postMessage(
        action.type === "threadHistory" ? { type: "threadHistory" } : action
      );
    }}
  />
);
