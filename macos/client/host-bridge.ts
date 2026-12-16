import { createInterface } from "node:readline";

import { HostClient } from "../../shared/host/host-client";

const client = HostClient.watch({ timeoutMs: 12_000 });
const input = createInterface({ input: process.stdin });
const output = (message: unknown): void => {
  if (process.stdout.writableLength > 8 * 1024 * 1024) {
    // A stalled shell must not buffer an unbounded stream of Host events.
    process.exit(1);
  }
  process.stdout.write(`${JSON.stringify(message)}\n`);
};

client.onConnectionChange(({ features, message, state }) => {
  output(
    state === "connected"
      ? { features, type: "hello" }
      : { message, state, type: "hostConnection" }
  );
});
client.onEvent(output);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const command = async (line: string): Promise<void> => {
  const message: unknown = JSON.parse(line);
  if (!isRecord(message)) {
    return;
  }
  const { action, requestId, ...fields } = message;
  if (typeof action !== "string") {
    return;
  }
  if (typeof requestId !== "string") {
    client.send(action, fields);
    return;
  }
  try {
    const value = await client.request(action, fields);
    output({ requestId, type: "result", value });
  } catch (error) {
    output({
      authentication:
        error instanceof Error && "authentication" in error
          ? error.authentication
          : undefined,
      error: error instanceof Error ? error.message : String(error),
      requestId,
      type: "result",
    });
  }
};
input.on("line", (line) => {
  // Commands run concurrently; a long prompt must not block a cancellation.
  // oxlint-disable-next-line promise/prefer-await-to-then -- EventEmitter does not await listeners.
  void command(line).catch(() => {
    // Invalid input and failed fire-and-forget commands have no request to settle.
  });
});
input.on("close", () => {
  client.close();
});
