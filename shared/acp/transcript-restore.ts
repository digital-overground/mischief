import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const Position = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Event = Schema.Struct({
  meta: Schema.optionalKey(Schema.Unknown),
  threadId: Schema.String,
  transcriptPosition: Position,
  type: Schema.Literal("acpUpdate"),
  update: Schema.StructWithRest(
    Schema.Struct({ sessionUpdate: Schema.String }),
    [Schema.Record(Schema.String, Schema.Unknown)]
  ),
});
const Page = Schema.Struct({
  cursor: Schema.NullOr(Position),
  events: Schema.Array(Event),
});
const decodeEvent = Schema.decodeUnknownOption(Event);
const decodePage = Schema.decodeUnknownEffect(Page);

export type TranscriptEvent = typeof Event.Type;
type TranscriptPage = typeof Page.Type;
type ReadPage = (signal: AbortSignal, cursor?: number) => Promise<unknown>;
type ApplyEvents = (events: TranscriptEvent[]) => void;

const mergeTranscriptEvents = (
  page: readonly TranscriptEvent[],
  live: readonly TranscriptEvent[]
): TranscriptEvent[] => {
  const byPosition = new Map<number, TranscriptEvent>();
  for (const event of [...live, ...page]) {
    byPosition.set(event.transcriptPosition, event);
  }
  return [...byPosition.values()].toSorted(
    (left, right) => left.transcriptPosition - right.transcriptPosition
  );
};

/** Reconciles one Thread's Host pages and live events for one restore lifetime. */
export class ThreadTranscript {
  private readonly lifetime = new AbortController();
  private readonly seen = new Set<number>();
  private readonly threadId: string;
  private buffer?: TranscriptEvent[];
  private readingOlder = false;
  private olderCursor: number | null = null;

  constructor(threadId: string) {
    this.threadId = threadId;
  }

  get hasOlder(): boolean {
    return this.olderCursor !== null;
  }

  dispose(): void {
    this.lifetime.abort();
  }

  live(value: unknown): TranscriptEvent | undefined {
    const event = Option.getOrUndefined(decodeEvent(value));
    if (this.lifetime.signal.aborted || event?.threadId !== this.threadId) {
      return undefined;
    }
    if (this.buffer) {
      this.buffer.push(event);
      return undefined;
    }
    return this.remember([event])[0];
  }

  async restore(read: ReadPage, apply: ApplyEvents): Promise<void> {
    const buffer: TranscriptEvent[] = [];
    this.buffer = buffer;
    let page: TranscriptPage | undefined;
    try {
      page = await this.readPage(read);
    } finally {
      this.buffer = undefined;
      if (!this.lifetime.signal.aborted) {
        this.olderCursor = page?.cursor ?? null;
        apply(this.remember(mergeTranscriptEvents(page?.events ?? [], buffer)));
      }
    }
  }

  async older(read: ReadPage, apply: ApplyEvents): Promise<void> {
    const cursor = this.olderCursor;
    if (cursor === null || this.readingOlder) {
      return;
    }
    this.readingOlder = true;
    try {
      const page = await this.readPage(read, cursor);
      if (page && !this.lifetime.signal.aborted) {
        this.olderCursor = page.cursor;
        apply(this.remember(page.events));
      }
    } finally {
      this.readingOlder = false;
    }
  }

  private remember(events: readonly TranscriptEvent[]): TranscriptEvent[] {
    return events.filter(({ transcriptPosition }) => {
      if (this.seen.has(transcriptPosition)) {
        return false;
      }
      this.seen.add(transcriptPosition);
      return true;
    });
  }

  private async readPage(
    read: ReadPage,
    cursor?: number
  ): Promise<TranscriptPage | undefined> {
    const { signal } = this.lifetime;
    try {
      const page = await Effect.runPromise(
        Effect.tryPromise({
          catch: (error) =>
            error instanceof Error ? error : new Error(String(error)),
          try: async (requestSignal) => await read(requestSignal, cursor),
        }).pipe(Effect.flatMap(decodePage)),
        { signal }
      );
      const start = page.cursor ?? 0;
      if (
        (page.cursor !== null && (start === 0 || page.events.length === 0)) ||
        (cursor !== undefined &&
          (start >= cursor || start + page.events.length !== cursor)) ||
        page.events.some(
          (event, index) =>
            event.threadId !== this.threadId ||
            event.transcriptPosition !== start + index
        )
      ) {
        throw new Error("Mischief Host returned an invalid transcript range");
      }
      return page;
    } catch (error) {
      if (signal.aborted) {
        return undefined;
      }
      throw error;
    }
  }
}
