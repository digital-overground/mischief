import { memo } from "react";

import { Composer as SharedComposer } from "../../../../../../shared/webview/thread/composer";
import { postMessage } from "../../../bridge";
import type {
  RenderedThreadDetail,
  RenderedTranscriptItem,
} from "../../../protocol";
import { FooterControls } from "./controls/footer-controls";

interface ComposerProps {
  contextItems: string[];
  copyNotice: number;
  historyItems: RenderedTranscriptItem[];
  onJumpMessage: (id: string) => void;
  selected?: RenderedThreadDetail;
  setup: boolean;
  setupSelected: string[];
}

export const Composer = memo((props: ComposerProps): React.JSX.Element => (
  <SharedComposer
    {...props}
    onCancel={() => {
      postMessage({ type: "cancel" });
    }}
    onDraftsConsumed={() => {
      postMessage({
        threadId: props.selected?.id ?? null,
        type: "draftsConsumed",
      });
    }}
    onPrompt={(text, images) => {
      postMessage({ images, text, type: "prompt" });
      return null;
    }}
    onRequestContextItems={() => {
      postMessage({ type: "contextItems" });
    }}
    onRespond={(id, response) => {
      postMessage({ id, response, type: "respond" });
      return null;
    }}
    onSetupContinue={(selected) => {
      postMessage({ selected, type: "setupContinue" });
    }}
    renderFooter={({ onJumpMessage, onSelectSkill, onSend }) => (
      <FooterControls
        answering={props.selected?.interaction?.kind === "elicitation"}
        historyItems={props.historyItems}
        onJumpMessage={onJumpMessage}
        onSelectSkill={onSelectSkill}
        onSend={onSend}
        selected={props.selected}
        setup={props.setup}
      />
    )}
  />
));
