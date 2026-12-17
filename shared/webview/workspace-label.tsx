import { SvgIcon } from "../icons/icon";
import { isNonEmpty } from "./transcript/present";

export const WorkspaceLabel = ({
  branch,
  name,
  path,
  primary,
}: {
  branch?: string;
  name: string;
  path: string;
  primary: boolean;
}): React.JSX.Element => (
  <span className="workspace-label" title={path}>
    <span className="name">{primary ? (branch ?? "Detached HEAD") : name}</span>
    {primary ? <span className="workspace-primary">Primary</span> : null}
    {!primary && isNonEmpty(branch) ? (
      <span className="workspace-branch" title={branch}>
        <SvgIcon className="workspace-branch-icon" kind="gitBranch" />
        {branch}
      </span>
    ) : null}
  </span>
);
