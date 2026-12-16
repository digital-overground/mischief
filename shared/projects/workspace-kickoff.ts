export type IssueProvider = "github" | "linear";

export interface WorkspaceIssue {
  identifier: string;
  provider: IssueProvider;
  title: string;
  url: string;
}

export interface WorkspaceReview {
  name: string;
  sourceRef?: string;
  issue?: WorkspaceIssue;
}

export const normalizeWorkspaceName = (name: string): string =>
  name.trim().toLowerCase().replaceAll(/\s+/gu, "-");

export const issueWorkspaceName = ({
  identifier,
  title,
}: Pick<WorkspaceIssue, "identifier" | "title">): string => {
  const slug = title
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, "-")
    .replaceAll(/^-|-$/gu, "");
  return `issue-${identifier.toLowerCase()}${slug ? `_${slug}` : ""}`
    .slice(0, 50)
    .replace(/-$/u, "");
};

export const issueKickoffPrompt = (issue: WorkspaceIssue): string =>
  issue.provider === "github"
    ? `start planning work on GitHub issue #${issue.identifier}. Read it with gh issue view ${issue.url} --comments.  return to the user once you've read the issue and give them a summary of the item`
    : `start planning work on Linear issue ${issue.identifier}. Read it with linear issue view ${issue.identifier} --json. Return to the user once you've read the issue and give them a summary of the item`;
