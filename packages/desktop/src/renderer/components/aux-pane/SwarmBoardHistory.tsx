import { useEffect, useRef, useState } from "react";
import type { SwarmBoardPage, SwarmBoardPageRequest, SwarmOverviewSnapshot } from "../../../shared/contracts.js";
import { useI18n } from "../../lib/i18n.js";
import { swarmLabels } from "../../lib/swarm-labels.js";

export type ReadSwarmBoard = (request: SwarmBoardPageRequest) => Promise<SwarmBoardPage>;

/** Keep only one page in view. Appends update the live tail without moving a reader browsing older posts. */
export function useSwarmBoardHistory(
  swarm: SwarmOverviewSnapshot,
  read: ReadSwarmBoard | undefined,
  query: SwarmBoardPageRequest,
) {
  const labels = swarmLabels(useI18n().locale);
  const reader = useRef(read);
  reader.current = read;
  const { agent, channel, filter, search } = query;
  const filtered = Boolean(agent || (channel && channel !== "all") || (filter && filter !== "all") || search);
  const enabled = Boolean(read && swarm.boardBefore !== undefined);
  const key = JSON.stringify([swarm.sessionId, swarm.cwd, enabled, agent, channel, filter, search]);
  const [location, setLocation] = useState<{ key: string; cursors: number[] }>({ key, cursors: [] });
  const cursors = location.key === key ? location.cursors : [];
  const before = cursors.at(-1);
  const [result, setResult] = useState<{ id: string; page?: SwarmBoardPage; error?: boolean }>();
  const [retry, setRetry] = useState(0);
  const remote = enabled && (filtered || before !== undefined);
  const id = JSON.stringify([key, before, retry]);
  const revision = before === undefined ? swarm.boardTotal : undefined;
  const head = before === undefined ? swarm.messages.at(-1)?.seq : undefined;

  const [settledSearch, setSettledSearch] = useState(search);
  useEffect(() => {
    if (!search) { setSettledSearch(search); return; }
    const timer = setTimeout(() => setSettledSearch(search), 160);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    if (location.key !== key) setLocation({ key, cursors: [] });
  }, [location.key, key]);

  useEffect(() => {
    if (!remote || search !== settledSearch) return;
    let stale = false;
    void reader.current?.({ agent, channel, filter, search, before }).then(
      (page) => { if (!stale) setResult({ id, page }); },
      () => { if (!stale) setResult({ id, error: true }); },
    );
    return () => { stale = true; };
  }, [remote, id, before, agent, channel, filter, search, settledSearch, revision, head]);

  const response = remote && result?.id === id ? result : undefined;
  const page = response?.page;
  const older = remote ? page?.before : swarm.boardBefore;
  const loading = remote && !response;
  const navigate = (next: number[]) => setLocation({ key, cursors: next });
  const button = "rounded px-1.5 py-1 text-zenshi-fg-secondary outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none";
  const controls = swarm.boardBefore === undefined ? null : (
    <div data-testid="swarm-board-history" className="mb-2 flex flex-wrap items-center gap-1 text-[11px] text-zenshi-muted">
      {loading ? <span role="status">{labels.loading}</span> : response?.error ? (
        <button type="button" className={button} onClick={() => setRetry((value) => value + 1)}>{labels.historyError}</button>
      ) : (
        <span className="mr-auto tabular-nums">{labels.boardWindow(
          page?.messages.length ?? swarm.messages.length, swarm.boardTotal ?? swarm.messages.length,
        )}</span>
      )}
      {enabled && older !== undefined && (
        <button type="button" className={button} onClick={() => navigate([...cursors, older])}>{labels.older}</button>
      )}
      {before !== undefined && (
        <button type="button" className={button} onClick={() => navigate(cursors.slice(0, -1))}>{labels.newer}</button>
      )}
      {before !== undefined && (
        <button type="button" className={button} onClick={() => navigate([])}>{labels.latest}</button>
      )}
    </div>
  );
  return { page, controls, loading };
}
