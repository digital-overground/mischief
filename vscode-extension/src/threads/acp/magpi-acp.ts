import type { SessionUpdate } from "@agentclientprotocol/sdk";

import { isRecord } from "../../present";
import type { AgentHistoryEntry } from "../model";
import type { AcpExtension } from "./models";

export const BRANCH_SUMMARY_CAPABILITY = "magpi-acp/branch-summary";
export const COMMAND_SOURCE_META = "magpi-acp/command-source";

const metadata = (value: unknown): Record<string, unknown> | undefined =>
  isRecord(value) ? value : undefined;

export const magpiAcpExtension: AcpExtension = {
  command: (command) => {
    const source = metadata(command._meta)?.[COMMAND_SOURCE_META];
    return {
      skill: command.name.startsWith("skill:"),
      ...(typeof source === "string" ? { source } : {}),
    };
  },
  messageKind: (update: SessionUpdate, meta) =>
    update.sessionUpdate === "agent_message_chunk" &&
    meta?.[BRANCH_SUMMARY_CAPABILITY] === true
      ? "branchSummary"
      : undefined,
  sessionPreview: (
    meta
  ): Pick<AgentHistoryEntry, "preview" | "previewRole"> => {
    const preview = metadata(meta)?.magPiAcp;
    const value = metadata(preview);
    return typeof value?.preview === "string" &&
      value.preview.length <= 160 &&
      (value.previewRole === "user" || value.previewRole === "assistant")
      ? { preview: value.preview, previewRole: value.previewRole }
      : {};
  },
  visibleMessageText: (sessionUpdate, text) =>
    sessionUpdate === "user_message_chunk"
      ? (text.split("\n[Embedded Context] ", 1)[0] ?? "")
      : text,
};
