import type { ReactNode } from "react";

import { SvgIcon } from "../../icons/icon";

export const ComposerFooterRow = ({
  children,
  configControls,
  disabled,
  label,
  onSend,
  running,
}: {
  children?: ReactNode;
  configControls?: ReactNode;
  disabled?: boolean;
  label: string;
  onSend: () => void;
  running?: boolean;
}): React.JSX.Element => (
  <div className="footer-row">
    {children}
    <div id="configs">{configControls}</div>
    <button
      aria-label={label}
      className={`action${running === true ? " stop" : ""}`}
      disabled={disabled}
      id="send"
      onClick={onSend}
      title={label}
      type="button"
    >
      <SvgIcon className="send-icon" kind="send" />
      <SvgIcon className="stop-icon" kind="stop" />
    </button>
  </div>
);
