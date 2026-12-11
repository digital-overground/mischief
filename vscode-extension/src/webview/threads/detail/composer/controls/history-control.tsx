import { HistoryControl as SharedHistoryControl } from "../../../../../../../shared/webview/thread/history-control";
import { postMessage } from "../../../../bridge";

export const HistoryControl = (
  props: Omit<
    React.ComponentProps<typeof SharedHistoryControl>,
    "onTranscriptAction"
  >
): React.JSX.Element => (
  <SharedHistoryControl {...props} onTranscriptAction={postMessage} />
);
