import { useState } from "react";
import type { ReactNode, Ref, RefObject } from "react";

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
  onJumpLatest,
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
  writeClipboard,
}: {
  children?: ReactNode;
  className?: string;
  contentRef?: Ref<HTMLDivElement>;
  hasOlder: boolean;
  onAction: TranscriptActionHandler;
  onCopied: () => void;
  onJumpLatest: () => void;
  onLoadOlder: () => void;
  onScroll: (container: HTMLDivElement, nearLatest: boolean) => void;
  onSetupOptionChange: (id: string, checked: boolean) => void;
  processing: boolean;
  scrollRef: RefObject<HTMLDivElement | null>;
  selected?: RenderedThreadDetail;
  selectedSetupOptions: string[];
  setup?: RenderedSetupStep;
  transcriptKey?: string;
  visibleCount: number;
  writeClipboard?: (text: string) => Promise<void>;
}): React.JSX.Element => {
  const [scrolledThread, setScrolledThread] = useState<string | null>(null);
  const threadId = setup ? undefined : selected?.id;
  return (
    <div className="transcript-viewport">
      <div
        className={className}
        id="chat"
        onScroll={({ currentTarget: container }) => {
          const nearLatest =
            container.scrollHeight -
              container.clientHeight -
              container.scrollTop <
            48;
          setScrolledThread(nearLatest ? null : (threadId ?? null));
          onScroll(container, nearLatest);
        }}
        ref={scrollRef}
        tabIndex={-1}
      >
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
            writeClipboard={writeClipboard}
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
      {scrolledThread !== null && scrolledThread === threadId ? (
        <button
          className="transcript-jump-latest"
          onClick={() => {
            const container = scrollRef.current;
            if (!container) {
              return;
            }
            onJumpLatest();
            container.scrollTop = container.scrollHeight;
            container.focus({ preventScroll: true });
            setScrolledThread(null);
          }}
          type="button"
        >
          <span aria-hidden="true">↓</span> Jump to latest message
        </button>
      ) : null}
    </div>
  );
};
