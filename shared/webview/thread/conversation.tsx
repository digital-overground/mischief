import type { ReactNode, Ref, UIEventHandler } from "react";

import type { TranscriptActionHandler } from "../transcript/actions";
import { Transcript } from "../transcript/transcript";
import type {
  RenderedSetupStep,
  RenderedThreadDetail,
} from "../transcript/types";

export const Conversation = ({
  children,
  className,
  contentRef,
  hasOlder,
  onAction,
  onCopied,
  onLoadOlder,
  onScroll,
  onSetupOptionChange,
  processing,
  scrollRef,
  selected,
  selectedSetupOptions,
  setup,
  transcriptKey,
  visibleCount,
}: {
  children?: ReactNode;
  className?: string;
  contentRef?: Ref<HTMLDivElement>;
  hasOlder: boolean;
  onAction: TranscriptActionHandler;
  onCopied: () => void;
  onLoadOlder: () => void;
  onScroll: UIEventHandler<HTMLDivElement>;
  onSetupOptionChange: (id: string, checked: boolean) => void;
  processing: boolean;
  scrollRef: Ref<HTMLDivElement>;
  selected?: RenderedThreadDetail;
  selectedSetupOptions: string[];
  setup?: RenderedSetupStep;
  transcriptKey?: string;
  visibleCount: number;
}): React.JSX.Element => (
  <div className={className} id="chat" onScroll={onScroll} ref={scrollRef}>
    <div id="chat-content" ref={contentRef}>
      {hasOlder ? (
        <button onClick={onLoadOlder} type="button">
          Load older messages
        </button>
      ) : null}
      <Transcript
        key={transcriptKey}
        onAction={onAction}
        onCopied={onCopied}
        onSetupOptionChange={onSetupOptionChange}
        selected={selected}
        selectedSetupOptions={selectedSetupOptions}
        setup={setup}
        visibleCount={visibleCount}
      />
      {children}
      <div
        aria-hidden={!processing}
        aria-label={processing ? "Agent is working" : undefined}
        hidden={!processing}
        id="processing"
        role={processing ? "status" : undefined}
      />
    </div>
  </div>
);
