import { useEffect, useRef, useState } from "react";

import { magpiSessionPreview } from "../../acp/magpi-session-preview";
import agentConfig from "../../agents/config.json";
import { historyBatchSize } from "./client";
import type { ReopenThread } from "./client";
import { historyTime } from "./history-time";

type AgentId = keyof typeof agentConfig;
const isAgentId = (value: string): value is AgentId =>
  Object.hasOwn(agentConfig, value);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

interface HistoryEntry {
  cwd: string;
  meta?: unknown;
  sessionId: string;
  title?: string;
  updatedAt?: string;
}
const isHistoryEntry = (value: unknown): value is HistoryEntry =>
  isRecord(value) &&
  typeof value.cwd === "string" &&
  typeof value.sessionId === "string" &&
  (value.title === undefined || typeof value.title === "string") &&
  (value.updatedAt === undefined || typeof value.updatedAt === "string");
const historyPage = (
  value: unknown
): {
  entries: HistoryEntry[];
  nextCursor: string | null;
} => {
  // Older Hosts return the full array and ignore the pagination flag.
  const page = Array.isArray(value)
    ? { entries: value, nextCursor: null }
    : value;
  if (
    !isRecord(page) ||
    !Array.isArray(page.entries) ||
    !page.entries.every(isHistoryEntry) ||
    (page.nextCursor !== null &&
      (typeof page.nextCursor !== "string" || page.nextCursor.length === 0))
  ) {
    throw new Error("Mischief Host returned invalid Thread History");
  }
  return { entries: page.entries, nextCursor: page.nextCursor };
};
const historyTitle = (entry: HistoryEntry): string => {
  const title = entry.title?.trim() ?? "";
  return title.length > 0 ? title : "Untitled Thread";
};

export const ThreadHistoryDialog = ({
  workspace: historyWorkspace,
  threads: hostThreads,
  request,
  onReopen,
  onClose,
}: {
  workspace: string | null;
  threads: { agentId?: string; workspace?: string; sessionId?: string }[];
  request: (
    action: string,
    fields: Record<string, unknown>
  ) => Promise<unknown>;
  onReopen: (entry: ReopenThread) => Promise<void>;
  onClose: () => void;
}): React.JSX.Element | null => {
  const [historyAgent, setHistoryAgent] = useState<AgentId>("magpi-acp");
  const [historyEntries, setHistoryEntries] = useState<HistoryEntry[]>([]);
  const [historyLimit, setHistoryLimit] = useState(historyBatchSize);
  const cachedHistory = useRef<{
    agent: AgentId;
    workspace: string;
    entries: HistoryEntry[];
  } | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyHasMore, setHistoryHasMore] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const nextHistoryPage = useRef<(() => void) | null>(null);
  const historyDialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = historyDialog.current;
    if (historyWorkspace === null || dialog === null) {
      return;
    }
    dialog.showModal();
    dialog.querySelector("h2")?.focus();
  }, [historyWorkspace]);
  useEffect(() => {
    const cached = cachedHistory.current;
    setHistoryEntries(
      cached?.workspace === historyWorkspace && cached.agent === historyAgent
        ? cached.entries
        : []
    );
    setHistoryLimit(historyBatchSize);
    setHistoryError("");
    setHistoryHasMore(false);
    setHistoryLoading(false);
    let cancelled = false;
    let loading = false;
    const load = async (cursor?: string): Promise<void> => {
      if (loading || cancelled || historyWorkspace === null) {
        return;
      }
      loading = true;
      setHistoryLoading(true);
      setHistoryError("");
      try {
        const page = historyPage(
          await request("agentHistory", {
            agentId: historyAgent,
            cwd: historyWorkspace,
            pageSize: historyBatchSize,
            paged: true,
            ...(cursor === undefined ? {} : { cursor }),
          })
        );
        if (cancelled) {
          return;
        }
        const entries = page.entries
          .filter((entry) => entry.cwd === historyWorkspace)
          .toSorted((a, b) =>
            (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "")
          );
        if (cursor === undefined) {
          cachedHistory.current = {
            agent: historyAgent,
            entries,
            workspace: historyWorkspace,
          };
          setHistoryEntries(entries);
        } else {
          setHistoryEntries((current) => [
            ...new Map(
              [...current, ...entries].map((entry) => [entry.sessionId, entry])
            ).values(),
          ]);
        }
        const next = page.nextCursor;
        nextHistoryPage.current =
          next === null
            ? null
            : () => {
                void load(next);
              };
        setHistoryHasMore(next !== null);
      } catch (error) {
        if (!cancelled) {
          nextHistoryPage.current = () => {
            void load(cursor);
          };
          setHistoryHasMore(true);
          setHistoryError(
            error instanceof Error ? error.message : String(error)
          );
        }
      } finally {
        loading = false;
        if (!cancelled) {
          setHistoryLoading(false);
        }
      }
    };
    void load();
    return () => {
      cancelled = true;
      nextHistoryPage.current = null;
    };
  }, [historyWorkspace, historyAgent, request]);
  const availableHistory = historyEntries.filter(
    (entry) =>
      !hostThreads.some(
        (thread) =>
          thread.workspace === historyWorkspace &&
          thread.agentId === historyAgent &&
          thread.sessionId === entry.sessionId
      )
  );
  const visibleHistory = availableHistory.slice(0, historyLimit);
  const hasBufferedHistory = visibleHistory.length < availableHistory.length;
  const showMoreHistory = (): void => {
    if (hasBufferedHistory) {
      setHistoryLimit(visibleHistory.length + historyBatchSize);
    } else if (!historyLoading && nextHistoryPage.current !== null) {
      setHistoryLimit(visibleHistory.length + historyBatchSize);
      nextHistoryPage.current();
    }
  };

  const reopen = async (entry: HistoryEntry): Promise<void> => {
    try {
      await onReopen({
        agentId: historyAgent,
        cwd: entry.cwd,
        sessionId: entry.sessionId,
        title: historyTitle(entry)
          .replaceAll(/\s+/gu, " ")
          .slice(0, 200)
          .replace(/[\uD800-\uDBFF]$/u, "")
          .trimEnd(),
      });
      onClose();
    } catch (error) {
      setHistoryError(error instanceof Error ? error.message : String(error));
    }
  };
  if (historyWorkspace === null) {
    return null;
  }
  const progress = historyHasMore
    ? "Loading more Threads…"
    : "Refreshing Thread History…";
  return (
    <dialog
      aria-labelledby="history-dialog-title"
      className="agent-dialog"
      id="history-dialog"
      onClose={() => {
        onClose();
      }}
      ref={historyDialog}
    >
      <h2 id="history-dialog-title" tabIndex={-1}>
        Thread History
      </h2>
      <div className="history-agent-row">
        <label>
          Agent
          <select
            aria-label="History Agent"
            onChange={(event) => {
              if (isAgentId(event.currentTarget.value)) {
                setHistoryAgent(event.currentTarget.value);
              }
            }}
            value={historyAgent}
          >
            {Object.entries(agentConfig).map(([id, agent]) => (
              <option key={id} value={id}>
                {agent.name}
              </option>
            ))}
          </select>
        </label>
        {availableHistory.length > 0 ? (
          <span className="history-count" role="status">
            {hasBufferedHistory ? `${visibleHistory.length} shown · ` : ""}
            {availableHistory.length} loaded
          </span>
        ) : null}
      </div>
      <div
        className="agent-options history-results"
        onScroll={(event) => {
          const list = event.currentTarget;
          if (
            historyError === "" &&
            list.scrollHeight - list.scrollTop - list.clientHeight < 80
          ) {
            showMoreHistory();
          }
        }}
      >
        {availableHistory.length === 0 &&
        !historyLoading &&
        !historyHasMore &&
        historyError === "" ? (
          <p>No previous Threads in this Workspace.</p>
        ) : null}
        {visibleHistory.map((entry) => {
          const { preview, previewRole } = magpiSessionPreview(
            historyAgent === "magpi-acp" ? entry.meta : undefined
          );
          return (
            <button
              key={entry.sessionId}
              onClick={() => {
                void reopen(entry);
              }}
              type="button"
            >
              <span className="history-heading">
                <span className="history-title">{historyTitle(entry)}</span>
                {entry.updatedAt !== undefined &&
                Number.isFinite(Date.parse(entry.updatedAt)) ? (
                  <time className="history-time" dateTime={entry.updatedAt}>
                    {historyTime(entry.updatedAt)}
                  </time>
                ) : null}
              </span>
              {preview !== undefined &&
              preview.length > 0 &&
              previewRole !== undefined ? (
                <span className="history-preview">
                  {previewRole === "user" ? "You" : "Agent"}: {preview}
                </span>
              ) : null}
            </button>
          );
        })}
        {historyLoading ? (
          <p className="history-loading" role="status">
            <span aria-hidden="true" className="thread-operation-spinner" />
            {historyEntries.length === 0
              ? "Loading previous Threads…"
              : progress}
          </p>
        ) : null}
        {historyError === "" ? null : <p role="alert">{historyError}</p>}
        {hasBufferedHistory || historyHasMore ? (
          <button
            className="history-load-more"
            disabled={!hasBufferedHistory && historyLoading}
            onClick={showMoreHistory}
            type="button"
          >
            {hasBufferedHistory || historyError === ""
              ? "Load more"
              : "Retry loading"}
          </button>
        ) : null}
      </div>
      <button
        className="action"
        onClick={() => {
          onClose();
        }}
        type="button"
      >
        Close
      </button>
    </dialog>
  );
};
