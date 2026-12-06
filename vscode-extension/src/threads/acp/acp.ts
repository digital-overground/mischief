import {
  ElicitationPropertySchema as ElicitationPropertySchemaGuard,
  MultiSelectItems,
} from "@agentclientprotocol/sdk";
import type {
  CreateElicitationRequest,
  CreateElicitationResponse,
  ElicitationContentValue,
  ElicitationPropertySchema,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionConfigOption,
  SessionUpdate,
} from "@agentclientprotocol/sdk";

import { translateTranscriptUpdate } from "../../../../shared/acp/transcript";
import { isNonEmpty, isRecord } from "../../present";
import type {
  AgentElicitationRequest,
  AgentElicitationResponse,
  AgentPermissionRequest,
  AgentPermissionResponse,
  AgentUpdate,
  ElicitationField,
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

export const permissionRequest = (
  request: RequestPermissionRequest
): AgentPermissionRequest => ({
  message: request.toolCall.title ?? "Permission required",
  options: request.options.map((option) => ({
    id: option.optionId,
    kind: option.kind,
    name: option.name,
  })),
});

export const permissionResponse = (
  response: AgentPermissionResponse
): RequestPermissionResponse =>
  "optionId" in response
    ? { outcome: { optionId: response.optionId, outcome: "selected" } }
    : { outcome: { outcome: "cancelled" } };

const elicitationOptionDescription = (
  meta: Record<string, unknown> | null | undefined
): string | undefined => {
  const magPiAcp = meta?.magPiAcp;
  if (!isRecord(magPiAcp)) {
    return undefined;
  }
  const { description } = magPiAcp;
  return typeof description === "string" ? description : undefined;
};

const optionDescription = (option: {
  description?: string | null;
  _meta?: Record<string, unknown> | null;
}): string | undefined =>
  option.description ?? elicitationOptionDescription(option._meta);

type SupportedElicitationPropertySchema =
  | Extract<ElicitationPropertySchema, { type: "string" }>
  | Extract<ElicitationPropertySchema, { type: "number" }>
  | Extract<ElicitationPropertySchema, { type: "integer" }>
  | Extract<ElicitationPropertySchema, { type: "boolean" }>
  | Extract<ElicitationPropertySchema, { type: "array" }>;

const supportedElicitationSchema = (
  schema: ElicitationPropertySchema
): SupportedElicitationPropertySchema => {
  if (
    ElicitationPropertySchemaGuard.isString(schema) ||
    ElicitationPropertySchemaGuard.isNumber(schema) ||
    ElicitationPropertySchemaGuard.isInteger(schema) ||
    ElicitationPropertySchemaGuard.isBoolean(schema) ||
    ElicitationPropertySchemaGuard.isArray(schema)
  ) {
    return schema;
  }
  throw new Error("Unsupported elicitation property schema");
};

const elicitationOptions = (
  schema: ElicitationPropertySchema
): { value: string; name: string; description?: string }[] | undefined => {
  if (ElicitationPropertySchemaGuard.isString(schema)) {
    if (schema.oneOf) {
      return schema.oneOf.map((option) => ({
        ...(isNonEmpty(optionDescription(option))
          ? { description: optionDescription(option) }
          : {}),
        name: option.title,
        value: option.const,
      }));
    }
    if (schema.enum) {
      return schema.enum.map((value) => ({ name: value, value }));
    }
    return undefined;
  }
  if (ElicitationPropertySchemaGuard.isArray(schema)) {
    if (MultiSelectItems.isTitled(schema.items)) {
      return schema.items.anyOf.map((option) => ({
        ...(isNonEmpty(optionDescription(option))
          ? { description: optionDescription(option) }
          : {}),
        name: option.title,
        value: option.const,
      }));
    }
    if (MultiSelectItems.isString(schema.items)) {
      return schema.items.enum.map((value) => ({ name: value, value }));
    }
    throw new Error("Unsupported elicitation choice schema");
  }
  if (
    ElicitationPropertySchemaGuard.isBoolean(schema) ||
    ElicitationPropertySchemaGuard.isNumber(schema) ||
    ElicitationPropertySchemaGuard.isInteger(schema)
  ) {
    return undefined;
  }
  throw new Error("Unsupported elicitation property schema");
};

export const elicitationRequest = (
  request: Extract<CreateElicitationRequest, { mode: "form" }>
): AgentElicitationRequest => {
  const required = new Set(request.requestedSchema.required);
  const fields = Object.entries(request.requestedSchema.properties ?? {}).map(
    ([name, rawSchema]) => {
      const schema = supportedElicitationSchema(rawSchema);
      const options = elicitationOptions(schema);
      let type: ElicitationField["type"];
      if (ElicitationPropertySchemaGuard.isBoolean(schema)) {
        type = "boolean";
      } else if (
        ElicitationPropertySchemaGuard.isNumber(schema) ||
        ElicitationPropertySchemaGuard.isInteger(schema)
      ) {
        type = "number";
      } else if (ElicitationPropertySchemaGuard.isArray(schema)) {
        type = "multiselect";
      } else {
        type = options ? "select" : "text";
      }
      return {
        ...(schema.default !== undefined && schema.default !== null
          ? { defaultValue: schema.default }
          : {}),
        ...(isNonEmpty(schema.description)
          ? { description: schema.description }
          : {}),
        ...(options ? { options } : {}),
        label: schema.title ?? name,
        name,
        required: required.has(name),
        type,
      };
    }
  );
  return {
    ...(isNonEmpty(request.requestedSchema.description)
      ? { context: request.requestedSchema.description }
      : {}),
    fields,
    message: request.message,
  };
};

const stringValue = (
  name: string,
  schema: Extract<ElicitationPropertySchema, { type: "string" }>,
  value: unknown
): string => {
  if (typeof value !== "string") {
    throw new TypeError(`Invalid value for ${name}`);
  }
  const allowed = schema.oneOf?.map((option) => option.const) ?? schema.enum;
  if (allowed && !allowed.includes(value)) {
    throw new Error(`Invalid option for ${name}`);
  }
  if (
    schema.minLength !== undefined &&
    schema.minLength !== null &&
    value.length < schema.minLength
  ) {
    throw new Error(`${name} is too short`);
  }
  if (
    schema.maxLength !== undefined &&
    schema.maxLength !== null &&
    value.length > schema.maxLength
  ) {
    throw new Error(`${name} is too long`);
  }
  if (
    isNonEmpty(schema.pattern) &&
    !new RegExp(schema.pattern, "u").test(value)
  ) {
    throw new Error(`${name} has an invalid format`);
  }
  return value;
};

const numberValue = (
  name: string,
  schema: Extract<ElicitationPropertySchema, { type: "number" | "integer" }>,
  value: unknown
): number => {
  const number = typeof value === "number" ? value : Number(value);
  if (
    !Number.isFinite(number) ||
    (schema.type === "integer" && !Number.isInteger(number))
  ) {
    throw new Error(`Invalid number for ${name}`);
  }
  if (
    schema.minimum !== undefined &&
    schema.minimum !== null &&
    number < schema.minimum
  ) {
    throw new Error(`${name} is too small`);
  }
  if (
    schema.maximum !== undefined &&
    schema.maximum !== null &&
    number > schema.maximum
  ) {
    throw new Error(`${name} is too large`);
  }
  return number;
};

const choicesValue = (
  name: string,
  schema: Extract<ElicitationPropertySchema, { type: "array" }>,
  value: unknown
): string[] => {
  if (
    !Array.isArray(value) ||
    !value.every((item) => typeof item === "string")
  ) {
    throw new Error(`Invalid choices for ${name}`);
  }
  const allowed =
    elicitationOptions(schema)?.map((option) => option.value) ?? [];
  if (value.some((item) => !allowed.includes(item))) {
    throw new Error(`Invalid choices for ${name}`);
  }
  if (
    schema.minItems !== undefined &&
    schema.minItems !== null &&
    value.length < schema.minItems
  ) {
    throw new Error(`Select more choices for ${name}`);
  }
  if (
    schema.maxItems !== undefined &&
    schema.maxItems !== null &&
    value.length > schema.maxItems
  ) {
    throw new Error(`Select fewer choices for ${name}`);
  }
  return value;
};

const elicitationValue = (
  name: string,
  schema: ElicitationPropertySchema,
  value: unknown
): ElicitationContentValue => {
  if (ElicitationPropertySchemaGuard.isString(schema)) {
    return stringValue(name, schema, value);
  }
  if (ElicitationPropertySchemaGuard.isBoolean(schema)) {
    if (typeof value !== "boolean") {
      throw new TypeError(`Invalid value for ${name}`);
    }
    return value;
  }
  if (
    ElicitationPropertySchemaGuard.isNumber(schema) ||
    ElicitationPropertySchemaGuard.isInteger(schema)
  ) {
    return numberValue(name, schema, value);
  }
  if (ElicitationPropertySchemaGuard.isArray(schema)) {
    return choicesValue(name, schema, value);
  }
  throw new Error(`Unsupported elicitation property schema for ${name}`);
};

const elicitationContent = (
  request: Extract<CreateElicitationRequest, { mode: "form" }>,
  values: Record<string, unknown>
): Record<string, ElicitationContentValue> => {
  const content: Record<string, ElicitationContentValue> = {};
  const required = new Set(request.requestedSchema.required);
  for (const [name, schema] of Object.entries(
    request.requestedSchema.properties ?? {}
  )) {
    if (!Object.hasOwn(values, name)) {
      if (required.has(name)) {
        throw new Error(`Missing required field: ${name}`);
      }
      continue;
    }
    content[name] = elicitationValue(name, schema, values[name]);
  }
  return content;
};

export const elicitationResponse = (
  request: Extract<CreateElicitationRequest, { mode: "form" }>,
  response: AgentElicitationResponse
): CreateElicitationResponse =>
  response.action === "accept"
    ? {
        action: "accept",
        content: elicitationContent(request, response.values),
      }
    : { action: "cancel" };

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
