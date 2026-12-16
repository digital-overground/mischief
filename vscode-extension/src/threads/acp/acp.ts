import type {
  SessionConfigOption,
  SessionUpdate,
} from "@agentclientprotocol/sdk";

import { translateTranscriptUpdate } from "../../../../shared/acp/transcript";
import type {
  AgentUpdate,
  ThreadConfigChoice,
  ThreadConfigOption,
} from "../model";
import type { AcpExtension } from "./models";

const configChoice = (option: {
  value: string;
  name: string;
}): ThreadConfigChoice => ({ name: option.name, value: option.value });

export const configOptions = (
  options: SessionConfigOption[] | null | undefined
): ThreadConfigOption[] =>
  (options ?? []).map((option) => {
    const common = {
      ...(option.description !== undefined && option.description !== null
        ? { description: option.description }
        : {}),
      id: option.id,
      name: option.name,
    };
    if (option.type === "boolean") {
      return { ...common, currentValue: option.currentValue, type: "boolean" };
    }
    return {
      ...common,
      currentValue: option.currentValue,
      options: option.options.map((candidate) =>
        "value" in candidate
          ? configChoice(candidate)
          : {
              name: candidate.name,
              options: candidate.options.map(configChoice),
            }
      ),
      type: "select",
    };
  });

// oxlint-disable-next-line complexity -- ACP session updates are a protocol union
export const translateSessionUpdate = (
  update: SessionUpdate,
  meta?: Record<string, unknown> | null,
  extension?: AcpExtension
): AgentUpdate | undefined => {
  const transcript = translateTranscriptUpdate(update, meta, extension);
  if (transcript !== undefined) {
    return transcript;
  }
  switch (update.sessionUpdate) {
    case "agent_message_chunk":
    case "agent_thought_chunk":
    case "plan":
    case "tool_call":
    case "tool_call_update":
    case "user_message_chunk": {
      return undefined;
    }
    case "usage_update": {
      return { type: "usage", usage: { size: update.size, used: update.used } };
    }
    case "available_commands_update": {
      return {
        commands: update.availableCommands.map((command) => ({
          description: command.description,
          ...(typeof command.input?.hint === "string"
            ? { inputHint: command.input.hint }
            : {}),
          name: command.name,
          ...extension?.command?.(command),
        })),
        type: "commands",
      };
    }
    case "config_option_update": {
      return { options: configOptions(update.configOptions), type: "config" };
    }
    case "session_info_update": {
      return {
        ...(update.title !== undefined && update.title !== null
          ? { title: update.title }
          : {}),
        ...(update.updatedAt !== undefined && update.updatedAt !== null
          ? { updatedAt: update.updatedAt }
          : {}),
        type: "sessionInfo",
      };
    }
    case "compaction_summary_chunk":
    case "compaction_update":
    case "current_mode_update":
    case "plan_removed":
    case "plan_update": {
      return undefined;
    }
    default: {
      return undefined;
    }
  }
};
