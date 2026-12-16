import type {
  SteeringMessage,
  ThreadIndicator,
} from "../../../../shared/webview/thread/client";
import type { ThreadInteraction } from "../../../../shared/webview/thread/types";
import type { AgentId } from "../../agents/update";
import type {
  AgentAuthentication,
  AgentToolKind,
  PlanEntry,
  PromptImage,
  ThreadCommand,
  ThreadConfigOption,
  ThreadUsage,
} from "../model";

export type ThreadStatus = "idle" | "running" | "waiting" | "error";
export type ThreadSessionOperation = "fork" | "navigateTree" | "branchSummary";
export type { ThreadIndicator } from "../../../../shared/webview/thread/client";
export type {
  ThreadInteraction,
  ThreadInteractionResponse,
} from "../../../../shared/webview/thread/types";

export interface TranscriptItem {
  id: string;
  kind:
    | "user"
    | "assistant"
    | "thought"
    | "tool"
    | "plan"
    | "completedPlan"
    | "system"
    | "branchSummary";
  text?: string;
  allCompleted?: boolean;
  planEntries?: PlanEntry[];
  images?: PromptImage[];
  title?: string;
  status?: string;
  toolKind?: AgentToolKind;
  input?: string;
  output?: string;
  locations?: { path: string; line?: number }[];
  diffs?: { path: string; oldText?: string; newText: string }[];
  queued?: number;
  cancelled?: boolean;
}

export interface ThreadSummary {
  sessionId?: string;
  agentId?: AgentId;
  id: string;
  workspace: string;
  name: string;
  indicator: ThreadIndicator;
  needsAttention: boolean;
  updatedAt: string;
}

export interface ThreadDetail {
  agentId?: AgentId;
  id: string | null;
  name: string;
  status: ThreadStatus;
  streaming: boolean;
  usage?: ThreadUsage;
  items: TranscriptItem[];
  hasOlder?: boolean;
  commands: ThreadCommand[];
  configOptions: ThreadConfigOption[];
  interaction?: ThreadInteraction;
  authentication?: AgentAuthentication;
  error?: string;
  drafts: string[];
  forkSupported?: boolean;
  treeNavigationSupported?: boolean;
  sessionOperation?: ThreadSessionOperation;
  steering: SteeringMessage[];
}

export interface ThreadsSnapshot {
  workspace?: string;
  threads: ThreadSummary[];
  selected?: ThreadDetail;
}

export type ThreadsChange =
  | {
      type: "remoteSelection";
    }
  | {
      type: "transcript";
      threadId: string;
      item: TranscriptItem;
      streaming: boolean;
    }
  | {
      type: "sessionOperation";
      threadId: string;
      operation: ThreadSessionOperation;
    };
