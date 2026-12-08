/**
 * Side-rail card showing latest context occupancy, 3-part breakdown, reasoning
 * tokens, and active/last turn execution metrics (steps, elapsed clock, in/out).
 */

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
} from "react";
import type { TurnEntity } from "@haruyuki/protocol";
import { useT } from "@haruyuki/ui";

import { shellBridge } from "./boot.js";
import { createAgentDirectoryStore, createContextViewStore } from "./context-view.js";
import { reportDiagnostic } from "./diagnostics.js";
import { liveFeed, subscribeConversationFrames } from "./stores.js";
import { createLatestTurnStore } from "./turn-view.js";
import { formatRailCompactTokens, formatTurnClock } from "./workspace-rail-stats.js";

function readUsageNumber(usage: TurnEntity["usage"], key: string): number {
  if (usage === null || usage === undefined) return 0;
  const value = usage[key];
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

export function WorkspaceContextTurnCard({
  agentId,
  conversationId,
  onTurnFinished,
}: {
  readonly agentId: string | null;
  readonly conversationId: string | null;
  readonly onTurnFinished?: () => void;
}): ReactElement {
  const t = useT();
  const [{ agentDirectory, contextStore, turnStore }] = useState(() => {
    const bridge = shellBridge ?? null;
    const directory = createAgentDirectoryStore({
      bridge,
      instanceId: "rail-context:agents",
      log: reportDiagnostic,
    });
    return {
      agentDirectory: directory,
      contextStore: createContextViewStore({
        bridge,
        instanceId: "rail-context:view",
        log: reportDiagnostic,
        directory,
        scopeAgentId: agentId,
      }),
      turnStore: createLatestTurnStore({
        bridge,
        instanceId: "rail-context:turns",
        log: reportDiagnostic,
      }),
    };
  });

  useLayoutEffect(
    () =>
      subscribeConversationFrames((payload) => {
        contextStore.receive(payload);
        agentDirectory.receive(payload);
        turnStore.receive(payload);
      }),
    [agentDirectory, contextStore, turnStore],
  );

  useEffect(() => {
    contextStore.setScopeAgentId(agentId);
  }, [agentId, contextStore]);

  useEffect(() => {
    if (conversationId === null) {
      contextStore.unwatch();
      turnStore.clear();
      return undefined;
    }

    contextStore.watch(conversationId);
    turnStore.watch(conversationId);

    return () => {
      contextStore.unwatch();
      turnStore.clear();
    };
  }, [conversationId, contextStore, turnStore]);

  useEffect(
    () => () => {
      agentDirectory.dispose();
    },
    [agentDirectory],
  );

  const reading = useSyncExternalStore(
    (listener) => contextStore.subscribe(listener),
    () => contextStore.get(),
  );
  const turn = useSyncExternalStore(
    (listener) => turnStore.subscribe(listener),
    () => turnStore.get(),
  );
  const streaming = useSyncExternalStore(
    (listener) => liveFeed.subscribe(listener),
    () => (conversationId === null ? false : liveFeed.getSnapshot(conversationId).streaming),
  );

  const onTurnFinishedRef = useRef(onTurnFinished);
  onTurnFinishedRef.current = onTurnFinished;

  // Refresh turn stats when live streaming starts or completes, and auto-refresh MemFS on turn end.
  const prevStreamingRef = useRef<boolean>(false);
  useEffect(() => {
    const prev = prevStreamingRef.current;
    prevStreamingRef.current = streaming;
    if (conversationId === null) return;
    if (streaming && !prev) {
      turnStore.refresh();
    } else if (!streaming && prev) {
      turnStore.refresh();
      onTurnFinishedRef.current?.();
    }
  }, [conversationId, streaming, turnStore]);

  // Also refresh turn stats whenever view.context pushes (one push per step).
  const contextTokensKey = reading.status === "ready" ? reading.view.tokens : null;
  useEffect(() => {
    if (conversationId === null || contextTokensKey === null) return;
    turnStore.refresh();
  }, [contextTokensKey, conversationId, turnStore]);

  // Live 1s elapsed timer only while the current turn is open.
  const [nowMs, setNowMs] = useState(() => Date.now());
  const isTurnOpen = turn?.open === true;
  useEffect(() => {
    if (!isTurnOpen) return undefined;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isTurnOpen]);

  const view = reading.status === "ready" ? reading.view : null;
  const used = view?.tokens ?? null;
  const limit = view?.limit ?? null;
  const pct =
    view?.percentage !== null && view?.percentage !== undefined
      ? Math.round(view.percentage)
      : used !== null && limit !== null && limit > 0
        ? Math.min(100, Math.round((used / limit) * 100))
        : null;

  const parts = view?.parts ?? null;
  const denominator =
    used !== null && used > 0
      ? used
      : parts !== null
        ? (parts.system ?? 0) + (parts.tools ?? 0) + (parts.messages ?? 0)
        : 0;

  const sharePctOf = (part: number | undefined): string | null => {
    if (part === undefined || denominator <= 0) return null;
    return `${Math.round((part / denominator) * 100)}%`;
  };

  const partBarShare = (part: number | undefined): number => {
    if (part === undefined || part <= 0) return 0;
    const barDenom = limit !== null && limit > 0 ? limit : denominator;
    return barDenom > 0 ? Math.min(100, (part / barDenom) * 100) : 0;
  };

  const reasoningTokens =
    turn?.reasoningTokens ?? readUsageNumber(turn?.usage ?? null, "reasoningTokens");
  const steps = turn?.steps ?? (turn?.usage ? 1 : 0);
  const inputTokens =
    turn?.inputTokens ??
    readUsageNumber(turn?.usage ?? null, "promptTokens") +
      readUsageNumber(turn?.usage ?? null, "cachedInputTokens");
  const outputTokens =
    turn?.outputTokens ?? readUsageNumber(turn?.usage ?? null, "completionTokens");
  const elapsedMs =
    turn === null
      ? 0
      : turn.open
        ? Math.max(0, nowMs - turn.startedAt)
        : turn.finishedAt !== null
          ? Math.max(0, turn.finishedAt - turn.startedAt)
          : 0;

  const pctTone =
    pct === null ? "neutral" : pct >= 85 ? "danger" : pct >= 65 ? "warning" : "accent";

  const breakdownRows = [
    {
      key: "system",
      tone: "accent",
      label: t("page.workspace.rail.contextSystem"),
      value: parts?.system,
    },
    {
      key: "tools",
      tone: "info",
      label: t("page.workspace.rail.contextTools"),
      value: parts?.tools,
    },
    {
      key: "messages",
      tone: "warning",
      label: t("page.workspace.rail.contextChat"),
      value: parts?.messages,
    },
  ] as const;

  return (
    <div className="hz-rail-card__stack" data-testid="workspace-rail-context-turn">
      <div className="hz-rail-ctx__header">
        <span className="hz-rail-card__section-label">{t("page.workspace.rail.contextTitle")}</span>
        <span className="hz-rail-ctx__summary">
          <span className="hz-rail-ctx__pct" data-tone={pctTone}>
            {pct === null ? "—" : `${pct}%`}
          </span>
          <span className="hz-rail-ctx__ratio">
            {used === null ? "—" : formatRailCompactTokens(used)} /{" "}
            {limit === null ? "—" : formatRailCompactTokens(limit)}
          </span>
        </span>
      </div>

      <div className="hz-rail-ctx__bar" aria-hidden="true">
        {parts !== null && (
          <>
            <span
              className="hz-rail-ctx__bar-seg"
              data-tone="accent"
              style={{ width: `${partBarShare(parts.system)}%` }}
            />
            <span
              className="hz-rail-ctx__bar-seg"
              data-tone="info"
              style={{ width: `${partBarShare(parts.tools)}%` }}
            />
            <span
              className="hz-rail-ctx__bar-seg"
              data-tone="warning"
              style={{ width: `${partBarShare(parts.messages)}%` }}
            />
          </>
        )}
      </div>

      <ul className="hz-rail-ctx__rows">
        {breakdownRows.map((row) => {
          const val = row.value;
          const share = sharePctOf(val);
          return (
            <li key={row.key} className="hz-rail-ctx__row">
              <span className="hz-rail-ctx__row-label">
                <span className="hz-rail-ctx__dot" data-tone={row.tone} aria-hidden="true" />
                {row.label}
              </span>
              <span className="hz-rail-ctx__row-value">
                {val === undefined
                  ? "—"
                  : `~${formatRailCompactTokens(val)}${share === null ? "" : ` (${share})`}`}
              </span>
            </li>
          );
        })}
        <li className="hz-rail-ctx__row">
          <span className="hz-rail-ctx__row-label">
            <span className="hz-rail-ctx__dot" data-tone="neutral" aria-hidden="true" />
            {t("page.workspace.rail.contextReasoning")}
          </span>
          <span className="hz-rail-ctx__row-value">{formatRailCompactTokens(reasoningTokens)}</span>
        </li>
      </ul>

      <div className="hz-rail-card__divider" />

      <div className="hz-rail-turn__header">
        <span className="hz-rail-turn__title-group">
          <span className="hz-rail-card__section-label">{t("page.workspace.rail.turnTitle")}</span>
          {isTurnOpen && <span className="hz-rail-turn__live" aria-hidden="true" />}
        </span>
        <span className="hz-rail-turn__clock">
          {steps} {t("page.workspace.rail.turnSteps")} · {formatTurnClock(elapsedMs)}
        </span>
      </div>

      <div className="hz-rail-card__metrics">
        <div className="hz-rail-card__metric">
          <span className="hz-rail-card__metric-label">{t("page.workspace.rail.turnIn")}</span>
          <span className="hz-rail-card__metric-value">{formatRailCompactTokens(inputTokens)}</span>
        </div>
        <div className="hz-rail-card__metric">
          <span className="hz-rail-card__metric-label">{t("page.workspace.rail.turnOut")}</span>
          <span className="hz-rail-card__metric-value">
            {formatRailCompactTokens(outputTokens)}
          </span>
        </div>
      </div>
    </div>
  );
}
