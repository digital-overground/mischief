import type { ReactNode } from "react";

import { SvgIcon } from "../../icons/icon";

export const ThreadHeader = ({
  agent,
  status,
  name,
  onClose,
  onRename,
}: {
  agent?: ReactNode;
  status?: string;
  name: string;
  onClose?: () => void;
  onRename?: () => void;
}): React.JSX.Element => (
  <header id="thread-header">
    <div className="thread-header-agent">{agent}</div>
    <div className="thread-title-group">
      {onRename ? (
        <button
          aria-label={`Rename Thread: ${name}`}
          id="rename-thread"
          onClick={onRename}
          title="Rename Thread"
          type="button"
        >
          <span className="heading" id="thread-title">
            {name}
          </span>
          <SvgIcon className="thread-action-icon" kind="pencil" />
        </button>
      ) : (
        <span className="heading" id="thread-title">
          {name}
        </span>
      )}
    </div>
    <div className="thread-header-actions">
      <button
        aria-label="Close Thread"
        className="icon thread-close"
        disabled={status === "running" || status === "waiting" || !onClose}
        id="close-thread"
        onClick={onClose}
        title={
          status === "running" || status === "waiting"
            ? "Stop the Thread before closing it"
            : "Close Thread"
        }
        type="button"
      >
        <SvgIcon className="thread-action-icon" kind="x" />
      </button>
    </div>
  </header>
);
