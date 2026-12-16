import type { AvailableCommand, SessionUpdate } from "@agentclientprotocol/sdk";

import type { ThreadCommand } from "../model";

export interface AgentSessionOperations {
  branchSummary: boolean;
  forkMessage: boolean;
  treeNavigation: boolean;
}

export interface AcpExtension {
  messageKind?: (
    update: SessionUpdate,
    meta?: Record<string, unknown> | null
  ) => "branchSummary" | undefined;
  visibleMessageText?: (sessionUpdate: string, text: string) => string;
  command?: (
    command: AvailableCommand
  ) => Partial<Pick<ThreadCommand, "skill" | "source">>;
}

export interface AgentTreeNavigationOptions {
  summarize: boolean;
  customInstructions?: string;
}

export interface AgentTreeNavigationResult {
  draft?: string;
}
