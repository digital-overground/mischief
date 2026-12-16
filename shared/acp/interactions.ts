import {
  ElicitationPropertySchema as ElicitationPropertySchemaGuard,
  MultiSelectItems,
} from "@agentclientprotocol/sdk";
import type {
  CreateElicitationRequest,
  CreateElicitationResponse,
  ElicitationContentValue,
  RequestPermissionResponse,
  ElicitationPropertySchema,
  RequestPermissionRequest,
} from "@agentclientprotocol/sdk";

import type {
  ElicitationField,
  ThreadInteraction,
  ThreadInteractionResponse,
} from "../webview/thread/types";

const nonEmpty = (value: string | null | undefined): value is string =>
  typeof value === "string" && value.length > 0;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const permissionInteraction = (
  id: string,
  request: RequestPermissionRequest
): ThreadInteraction => ({
  id,
  kind: "permission",
  message: request.toolCall.title ?? "Permission required",
  options: request.options.map((option) => ({
    id: option.optionId,
    kind: option.kind,
    name: option.name,
  })),
});

const optionDescription = (option: {
  description?: string | null;
  _meta?: Record<string, unknown> | null;
}): string | undefined => {
  if (nonEmpty(option.description)) {
    return option.description;
  }
  const magPiAcp = option._meta?.magPiAcp;
  return isRecord(magPiAcp) && typeof magPiAcp.description === "string"
    ? magPiAcp.description
    : undefined;
};

const options = (
  schema: ElicitationPropertySchema
): NonNullable<ElicitationField["options"]> | undefined => {
  if (ElicitationPropertySchemaGuard.isString(schema)) {
    if (schema.oneOf) {
      return schema.oneOf.map((option) => ({
        ...(nonEmpty(optionDescription(option))
          ? { description: optionDescription(option) }
          : {}),
        name: option.title,
        value: option.const,
      }));
    }
    return schema.enum?.map((value) => ({ name: value, value }));
  }
  if (!ElicitationPropertySchemaGuard.isArray(schema)) {
    return undefined;
  }
  if (MultiSelectItems.isTitled(schema.items)) {
    return schema.items.anyOf.map((option) => ({
      ...(nonEmpty(optionDescription(option))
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
};

const field = (
  name: string,
  schema: ElicitationPropertySchema,
  required: boolean
): ElicitationField => {
  const choices = options(schema);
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
  } else if (ElicitationPropertySchemaGuard.isString(schema)) {
    type = choices ? "select" : "text";
  } else {
    throw new TypeError("Unsupported elicitation property schema");
  }
  return {
    ...(schema.default === undefined || schema.default === null
      ? {}
      : { defaultValue: schema.default }),
    ...(nonEmpty(schema.description)
      ? { description: schema.description }
      : {}),
    ...(choices ? { options: choices } : {}),
    label: schema.title ?? name,
    name,
    required,
    type,
  };
};

export const elicitationInteraction = (
  id: string,
  request: Extract<CreateElicitationRequest, { mode: "form" }>
): ThreadInteraction => {
  const required = new Set(request.requestedSchema.required);
  return {
    ...(nonEmpty(request.requestedSchema.description)
      ? { context: request.requestedSchema.description }
      : {}),
    fields: Object.entries(request.requestedSchema.properties ?? {}).map(
      ([name, schema]) => field(name, schema, required.has(name))
    ),
    id,
    kind: "elicitation",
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
    nonEmpty(schema.pattern) &&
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
  const allowed = options(schema)?.map((option) => option.value) ?? [];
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
  response: ThreadInteractionResponse
): CreateElicitationResponse =>
  response.action === "accept"
    ? {
        action: "accept",
        content: elicitationContent(request, response.values),
      }
    : { action: "cancel" };

export interface HostInteraction {
  interaction: ThreadInteraction;
  reply: (response: ThreadInteractionResponse) => {
    action: "acpRespondPermission" | "acpRespondElicitation";
    response: RequestPermissionResponse | CreateElicitationResponse;
  };
}

const hostInteraction = (
  event: Record<string, unknown>
): HostInteraction | undefined => {
  const { interactionId, request } = event;
  if (typeof interactionId !== "string" || !isRecord(request)) {
    return undefined;
  }
  if (
    event.type === "acpPermission" &&
    Array.isArray(request.options) &&
    isRecord(request.toolCall)
  ) {
    const interaction = permissionInteraction(
      interactionId,
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the Host forwards SDK requests; the envelope is checked above.
      request as unknown as RequestPermissionRequest
    );
    return {
      interaction,
      reply: (answer) => ({
        action: "acpRespondPermission",
        response: {
          outcome:
            answer.action === "select" &&
            interaction.kind === "permission" &&
            interaction.options.some((option) => option.id === answer.optionId)
              ? { optionId: answer.optionId, outcome: "selected" }
              : { outcome: "cancelled" },
        },
      }),
    };
  }
  if (
    event.type !== "acpElicitation" ||
    request.mode !== "form" ||
    typeof request.message !== "string" ||
    !isRecord(request.requestedSchema)
  ) {
    return undefined;
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the Host forwards SDK requests; the form envelope is checked above.
  const form = request as unknown as Extract<
    CreateElicitationRequest,
    { mode: "form" }
  >;
  return {
    interaction: elicitationInteraction(interactionId, form),
    reply: (answer) => ({
      action: "acpRespondElicitation",
      response: elicitationResponse(form, answer),
    }),
  };
};

interface SessionThread {
  agentId?: string;
  id: string;
  sessionId?: string;
}

const interactionThreadId = (
  event: Record<string, unknown>,
  threads: Iterable<SessionThread>
): string | undefined => {
  if (typeof event.threadId === "string") {
    return event.threadId;
  }
  // Reconnect replays the Agent's original request, without a Host Thread ID.
  if (!isRecord(event.request) || typeof event.request.sessionId !== "string") {
    return undefined;
  }
  const { sessionId } = event.request;
  return [...threads].find(
    (thread) =>
      thread.agentId === event.agentId && thread.sessionId === sessionId
  )?.id;
};

export class ThreadInteractions {
  private readonly pending = new Map<
    string,
    { threadId: string; prompt: HostInteraction }
  >();

  get(threadId: string): HostInteraction | undefined {
    for (const entry of this.pending.values()) {
      if (entry.threadId === threadId) {
        return entry.prompt;
      }
    }
    return undefined;
  }

  receive(
    event: Record<string, unknown>,
    threads: Iterable<SessionThread>,
    resolved?: (threadId: string, id: string) => void
  ): string | undefined {
    if (
      event.type === "acpInteractionResolved" &&
      typeof event.interactionId === "string"
    ) {
      const entry = this.pending.get(event.interactionId);
      if (entry) {
        this.pending.delete(event.interactionId);
        resolved?.(entry.threadId, event.interactionId);
        return entry.threadId;
      }
    }
    if (
      event.type === "threadRemoved" ||
      event.type === "threadPromptComplete" ||
      event.type === "threadPromptError" ||
      event.type === "threadTranscriptsReset"
    ) {
      for (const [id, entry] of this.pending) {
        if (
          event.type === "threadTranscriptsReset" ||
          event.threadId === entry.threadId
        ) {
          this.pending.delete(id);
          resolved?.(entry.threadId, id);
        }
      }
      return undefined;
    }
    if (event.type !== "acpPermission" && event.type !== "acpElicitation") {
      return undefined;
    }
    const threadId = interactionThreadId(event, threads);
    if (typeof threadId !== "string") {
      return undefined;
    }
    const prompt = hostInteraction(event);
    if (prompt) {
      this.pending.set(prompt.interaction.id, { prompt, threadId });
      return threadId;
    }
    return undefined;
  }
}
