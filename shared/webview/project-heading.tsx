import { SvgIcon } from "../icons/icon";

export const workspaceFolderName = (path: string): string =>
  path.split(/[/\\]/u).findLast((part) => part.length > 0) ?? path;

export const ProjectHeading = ({
  as: Heading = "h3",
  hue,
  root,
}: {
  as?: "h3" | "h4";
  hue?: number;
  root: string;
}): React.JSX.Element => (
  <Heading className="workspace-project-heading" title={root}>
    <span
      className="project-color-marker"
      style={hue === undefined ? undefined : { color: `hsl(${hue} 70% 62%)` }}
    >
      <SvgIcon kind="folderGit2" />
    </span>
    {workspaceFolderName(root)}
  </Heading>
);
