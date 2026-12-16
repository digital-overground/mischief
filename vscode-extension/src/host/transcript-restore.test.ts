import { describe, expect, test, vi } from "vitest";

import { ThreadTranscript } from "../../../shared/acp/transcript-restore";
import type { TranscriptEvent } from "../../../shared/acp/transcript-restore";

type ApplyEvents = (events: TranscriptEvent[]) => void;

const deferredPage = () => {
  let settle: ((value: unknown) => void) | undefined;
  // oxlint-disable-next-line promise/avoid-new -- the test releases the mock page after delivering a live event.
  const promise = new Promise<unknown>((resolve) => {
    settle = resolve;
  });
  return {
    promise,
    resolve: (value: unknown) => {
      settle?.(value);
    },
  };
};

const chunk = (
  position: number,
  text: string,
  threadId = "thread-a"
): TranscriptEvent => ({
  threadId,
  transcriptPosition: position,
  type: "acpUpdate",
  update: {
    content: { text, type: "text" },
    sessionUpdate: "agent_message_chunk",
  },
});

describe("Host transcript restore", () => {
  test("merges the first page and buffered live chunks without dropping or replaying text", async () => {
    const transcript = new ThreadTranscript("thread-a");
    const page = deferredPage();
    const apply = vi.fn<ApplyEvents>();
    const first = chunk(1, "first");
    const overlap = chunk(2, "overlap");
    const tail = chunk(3, "tail");
    const restoring = transcript.restore(async () => await page.promise, apply);

    expect(transcript.live(overlap)).toBeUndefined();
    expect(transcript.live(tail)).toBeUndefined();
    page.resolve({ cursor: 1, events: [first, overlap] });
    await restoring;

    expect(apply).toHaveBeenCalledExactlyOnceWith([first, overlap, tail]);
    expect(transcript.live(tail)).toBeUndefined();
    expect(transcript.live(chunk(4, "next"))).toStrictEqual(chunk(4, "next"));
  });

  test("prepends an older page while continuing to deliver live chunks", async () => {
    const transcript = new ThreadTranscript("thread-a");
    const first = chunk(1, "first");
    const earlier = chunk(0, "earlier");
    const live = chunk(2, "live");
    let rendered: TranscriptEvent[] = [];
    await transcript.restore(
      async () => await Promise.resolve({ cursor: 1, events: [first] }),
      (events) => {
        rendered = events;
      }
    );
    const page = deferredPage();
    const more = transcript.older(
      async (_signal, cursor) => {
        expect(cursor).toBe(1);
        return await page.promise;
      },
      (events) => {
        rendered = [...events, ...rendered];
      }
    );
    const update = transcript.live(live);
    if (update) {
      rendered.push(update);
    }
    page.resolve({ cursor: null, events: [earlier] });
    await more;

    expect(rendered).toStrictEqual([earlier, first, live]);
    expect(transcript.hasOlder).toBeFalsy();
  });

  test("interrupts a stale restore on Thread switch even if the transport is still waiting", async () => {
    const previous = new ThreadTranscript("thread-a");
    const page = deferredPage();
    const read = vi.fn<(signal: AbortSignal) => Promise<unknown>>(
      async () => await page.promise
    );
    const apply = vi.fn<ApplyEvents>();
    const pending = previous.restore(read, apply);
    await vi.waitFor(() => {
      expect(read).toHaveBeenCalledOnce();
    });
    previous.dispose();

    const current = new ThreadTranscript("thread-b");
    const currentEvent = chunk(0, "current", "thread-b");
    await current.restore(
      async () =>
        await Promise.resolve({ cursor: null, events: [currentEvent] }),
      apply
    );
    await pending;
    page.resolve({ cursor: null, events: [chunk(0, "stale")] });

    expect(read.mock.calls[0]?.[0].aborted).toBeTruthy();
    expect(apply).toHaveBeenCalledExactlyOnceWith([currentEvent]);
  });

  test("rejects a page from another Thread without losing correctly routed live events", async () => {
    const transcript = new ThreadTranscript("thread-a");
    const apply = vi.fn<ApplyEvents>();
    const buffered = chunk(0, "buffered");
    const badPage = {
      cursor: null,
      events: [chunk(0, "other thread", "thread-b")],
    };
    const restoring = transcript.restore(
      async () => await Promise.resolve(badPage),
      apply
    );
    transcript.live(buffered);

    await expect(restoring).rejects.toThrow("invalid transcript range");
    expect(apply).toHaveBeenCalledExactlyOnceWith([buffered]);
  });
});
