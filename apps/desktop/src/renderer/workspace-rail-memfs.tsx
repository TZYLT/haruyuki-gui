/**
 * Side-rail card summarising the active agent's MemFS repository:
 * latest commit message + diff line delta (+/-), commits in the last 7 days,
 * and total memory corpus size in exact bytes.
 */

import { useCallback, useEffect, useState, useSyncExternalStore, type ReactElement } from "react";
import { useT } from "@haruyuki/ui";

import { shellBridge } from "./boot.js";
import { createMemoryTransport, type MemoryPaneClaim } from "./memory-transport.js";
import { claimPane, releasePane } from "./reload-command.js";
import { engineReady } from "./runtime-wiring.js";
import { workspaceAgentLayoutFence } from "./stores.js";
import {
  decodeMemfsCommit,
  formatExactBytes,
  summarizeMemfsCard,
  type MemfsCardSummary,
} from "./workspace-rail-stats.js";

type MemfsCardState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading"; readonly previous: MemfsCardSummary | null }
  | { readonly kind: "ready"; readonly summary: MemfsCardSummary }
  | { readonly kind: "error"; readonly previous: MemfsCardSummary | null };

function useRailMemoryClaim(
  agentId: string | null,
  conversationId: string | null,
): MemoryPaneClaim | null {
  const bridge = shellBridge ?? null;
  const ready = useSyncExternalStore(engineReady.subscribe, engineReady.get, engineReady.get);
  const fence = workspaceAgentLayoutFence();
  const key =
    ready && agentId !== null && conversationId !== null
      ? JSON.stringify([fence.generation, agentId, conversationId])
      : null;

  const [verified, setVerified] = useState<{
    readonly key: string;
    readonly claim: MemoryPaneClaim;
  } | null>(null);

  useEffect(() => {
    if (bridge === null || key === null || agentId === null || conversationId === null) {
      return undefined;
    }

    let live = true;
    let token: string | null = null;

    void claimPane(bridge, {
      tabId: "rail-memfs",
      agentId,
      conversationId,
    }).then((outcome) => {
      if (outcome.kind !== "claimed") return;
      if (!live) {
        releasePane(bridge, outcome.token);
        return;
      }
      token = outcome.token;
      setVerified({ key, claim: { token: outcome.token, agentId, conversationId } });
    });

    return () => {
      live = false;
      if (token !== null) releasePane(bridge, token);
    };
  }, [agentId, bridge, conversationId, key]);

  return verified !== null && verified.key === key ? verified.claim : null;
}

export function WorkspaceMemfsCard({
  agentId,
  conversationId,
  refreshSignal,
}: {
  readonly agentId: string | null;
  readonly conversationId: string | null;
  readonly refreshSignal: number;
}): ReactElement {
  const t = useT();
  const claim = useRailMemoryClaim(agentId, conversationId);
  const [manualNonce, setManualNonce] = useState(0);
  const [state, setState] = useState<MemfsCardState>({ kind: "idle" });

  const refresh = useCallback(() => {
    setManualNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    const bridge = shellBridge ?? null;
    if (bridge === null || claim === null) {
      setState({ kind: "idle" });
      return undefined;
    }

    let active = true;
    const transport = createMemoryTransport({ bridge, claim });

    setState((current) => ({
      kind: "loading",
      previous:
        current.kind === "ready"
          ? current.summary
          : current.kind === "loading" || current.kind === "error"
            ? current.previous
            : null,
    }));

    void (async () => {
      const [listReply, historyReply] = await Promise.all([
        transport.list(),
        transport.history({ limit: 200 }),
      ]);

      if (!active) return;

      if (!listReply.ok || !historyReply.ok) {
        setState((current) => ({
          kind: "error",
          previous:
            current.kind === "ready"
              ? current.summary
              : current.kind === "loading" || current.kind === "error"
                ? current.previous
                : null,
        }));
        return;
      }

      const entries = Array.isArray(listReply.reading["entries"])
        ? listReply.reading["entries"]
        : [];
      const commits = Array.isArray(historyReply.reading["commits"])
        ? historyReply.reading["commits"]
        : [];

      const head = decodeMemfsCommit(commits[0]);
      let latestDiff: string | null = null;
      if (head !== null && transport.commitDiff !== undefined) {
        const diffReply = await transport.commitDiff({ sha: head.sha });
        if (!active) return;
        if (diffReply.ok && typeof diffReply.reading["diff"] === "string") {
          latestDiff = diffReply.reading["diff"];
        }
      }

      const summary = summarizeMemfsCard({ entries, commits, latestDiff });
      setState({ kind: "ready", summary });
    })();

    return () => {
      active = false;
    };
  }, [claim, manualNonce, refreshSignal]);

  const summary =
    state.kind === "ready"
      ? state.summary
      : state.kind === "loading" || state.kind === "error"
        ? state.previous
        : null;

  const loading = state.kind === "loading";

  return (
    <div className="hz-rail-card__stack" data-testid="workspace-rail-memfs">
      <div className="hz-rail-card__row">
        <span className="hz-rail-card__section-label">{t("page.workspace.rail.memfsLatest")}</span>
        <button
          type="button"
          className="hz-rail-card__refresh"
          onClick={refresh}
          disabled={claim === null || loading}
          aria-label={t("page.workspace.rail.memfsRefresh")}
          title={t("page.workspace.rail.memfsRefresh")}
        >
          {loading ? "…" : "↻"}
        </button>
      </div>

      {summary === null ? (
        <div className="hz-rail-card__muted">
          {loading ? t("common.state.loading") : t("page.workspace.rail.memfsUnavailable")}
        </div>
      ) : (
        <>
          {summary.latestCommit === null ? (
            <div className="hz-rail-card__muted">{t("page.workspace.rail.memfsNoCommits")}</div>
          ) : (
            <div className="hz-rail-memfs__commit">
              <div
                className="hz-rail-memfs__message"
                title={summary.latestCommit.message || summary.latestCommit.sha}
              >
                {summary.latestCommit.message || summary.latestCommit.sha.slice(0, 7)}
              </div>
              {summary.latestCommit.added !== null && summary.latestCommit.deleted !== null && (
                <div className="hz-rail-memfs__diff-badges">
                  <span className="hz-rail-memfs__badge hz-rail-memfs__badge--added">
                    +{summary.latestCommit.added}
                  </span>
                  <span className="hz-rail-memfs__badge hz-rail-memfs__badge--deleted">
                    -{summary.latestCommit.deleted}
                  </span>
                </div>
              )}
            </div>
          )}

          <div className="hz-rail-card__metrics">
            <div className="hz-rail-card__metric">
              <span className="hz-rail-card__metric-label">
                {t("page.workspace.rail.memfsCommits7d")}
              </span>
              <span className="hz-rail-card__metric-value">{String(summary.commits7d)}</span>
            </div>
            <div className="hz-rail-card__metric">
              <span className="hz-rail-card__metric-label">
                {t("page.workspace.rail.memfsSize")}
              </span>
              <span className="hz-rail-card__metric-value">
                {formatExactBytes(summary.totalBytes)}
              </span>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
