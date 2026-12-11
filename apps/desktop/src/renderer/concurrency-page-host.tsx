/**
 * The middle-area concurrent-work page: the shared body over this window's readings.
 *
 * ## Why the page gets a container rather than a store of its own in the boundary
 *
 * The conversation pane's stores follow the conversation the pane shows. This page
 * is mounted by the frame, not by that pane, and it can be open beside a pane that
 * shows another conversation: a page reading the pane's store would draw one
 * conversation's queue under another's heading. The container therefore owns two
 * subscriptions scoped to the conversation this page presents -- the subagent runs
 * and the queue -- and rebuilds them when that conversation moves.
 *
 * ## Which conversation this page presents
 *
 * A tab that pins both halves presents them; a tab that pins neither follows the
 * window. That is the same rule the context page applies, and it is why a tab opened
 * from a conversation keeps that conversation when the window moves on.
 *
 * ## Why the transcript is read through the conversation-history route
 *
 * A subagent run's transcript is the message list of the conversation that run
 * owns. The history route already parses that page in the main process, so this
 * page hands the same reader the run's own conversation rather than opening a
 * second path to the same messages. A run with no conversation of its own has
 * nothing to read, and the page is told so in words instead of being handed the
 * parent's messages under the run's name.
 *
 * ## Removing a queued turn
 *
 * A removal is a write to a queue, so this page presents a verified pane claim and
 * the main process re-resolves it before the command is sent. The verb is injected
 * exactly while that claim is held; a page without one draws no remove control
 * rather than a button every press would refuse. The engine's reason a row left --
 * dequeued or cancelled -- arrives as a separate push, and the receipt uses it when
 * it has already landed, otherwise the neutral sentence.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  useState,
  type ReactElement,
} from "react";

import type { SubagentEntity } from "@haruyuki/protocol";
import {
  CONCURRENCY_COPY_KEYS,
  CONCURRENCY_PAGE_ID,
  ConcurrencyPage,
  ConcurrencyPageProvider,
  concurrencyTranslator,
  useLocale,
  type ConcurrencyFailure,
  type ConcurrencyPageInjection,
  type ConcurrencyTranslator,
  type DockPageDefinition,
  type PageProps,
  type QueueReading,
  type QueueRemovalOutcome,
  type SubagentReading,
  type SubagentRunView,
  type TranscriptReading,
  type TranscriptRun,
} from "@haruyuki/ui";

import { shellBridge } from "./boot.js";
import { catalogueCopyOf } from "./copy-from-catalogue.js";
import { reportDiagnostic } from "./diagnostics.js";
import { pinnedPairOf } from "./page-pins.js";
import { createQueueTurnsStore } from "./queue-turns.js";
import { claimPane, releasePane } from "./reload-command.js";
import { engineReady } from "./runtime-wiring.js";
import { subscribeConversationFrames } from "./stores.js";
import { createSubagentsStore } from "./subagents.js";
import { QUEUE_REMOVE_CHANNEL, readQueueRemoveReply } from "../shared/channels/queue.js";
import { useWorkspaceSelection } from "./workspace-selection.js";
import { readConversationHistory } from "./workspace-session-command-transport.js";

/** The instance id the page's two subscriptions belong to. */
const CONCURRENCY_INSTANCE_ID = "concurrency-page";

/** The sentence a bridge-less page reports when asked to read a transcript. */
const NO_ROUTE = "This window has no shell bridge, so the transcript cannot be read.";

/**
 * Read one subagent run as the section draws it.
 *
 * Depth is `0`: `entity.subagents` is the flat list the engine published, and the
 * page's own contract says a flat list stays flat unless the host nests it. A host
 * that later reads the nested view supplies its own depths.
 *
 * @param run one engine subagent record
 * @returns the row
 */
export function subagentRunViewOf(run: SubagentEntity): SubagentRunView {
  const description = run.description?.trim() ?? "";
  const type = run.type?.trim() ?? "";

  return {
    subagentId: run.subagentId,
    // The description is the engine's own reader-facing label; its type is the
    // next-best fact, and the id is the last resort rather than the default.
    label: description !== "" ? description : type !== "" ? type : run.subagentId,
    status: run.status,
    depth: 0,
    totalTokens: run.totalTokens,
    durationMs: run.durationMs,
    error: run.error,
  };
}

/** @param failure a message @returns the page's failure shape */
function failureOf(kind: ConcurrencyFailure["kind"], message: string): ConcurrencyFailure {
  return { kind, message, engineText: null };
}

/**
 * Classify one refused removal into the page's failure vocabulary.
 *
 * A claim or body refusal is a verdict about the request; an answer this build
 * cannot read is a malformed reply; everything that could not be sent is the
 * transport. The engine's own refusal keeps its own arm so the page can say the
 * engine refused rather than that the shell could not reach it.
 *
 * @param code the route's or the command layer's code
 * @returns the failure kind the shared section branches on
 */
export function removalFailureKindOf(code: string): ConcurrencyFailure["kind"] {
  switch (code) {
    case "invalid-request":
    case "not-claimed":
    case "REJECTED":
      return "refused";
    case "unreadable-answer":
      return "malformed";
    case "NOT_CONNECTED":
    case "COMMAND_CHANNEL_UNAVAILABLE":
    case "SEND_FAILED":
    case "TIMEOUT":
      return "transport";
    default:
      return "engine";
  }
}

/** The sentence a pending claim draws where the unavailable notice would be. */
const WAITING_CLAIM_COPY_KEY = "component.reconnect.reconnecting" as const;

/**
 * Whether this page holds a verified claim on the conversation it presents.
 *
 * `pending` is a real state rather than "not yet": the engine may not be reachable
 * when the page mounts, and the claim route answers `not-ready` for exactly that
 * moment. The page waits for readiness and asks again instead of concluding that
 * the host cannot remove turns.
 */
type ClaimState = "idle" | "pending" | "held" | "refused";

/**
 * The container: two subscriptions scoped to the presented conversation.
 *
 * @param props the frame's page props
 * @returns the shared page inside its injection boundary
 */
function DesktopConcurrencyPage(props: PageProps): ReactElement {
  const bridge = shellBridge ?? null;
  const catalogueLocale = useLocale();
  const t = useMemo(
    () => concurrencyTranslator(catalogueCopyOf(CONCURRENCY_COPY_KEYS, catalogueLocale)),
    [catalogueLocale],
  );
  const selection = useWorkspaceSelection();
  const ready = useSyncExternalStore(engineReady.subscribe, engineReady.get, engineReady.get);

  /** Where the pane claim is: unknown, being verified, held, or refused. */
  const [claimState, setClaimState] = useState<ClaimState>("idle");
  /** Bumped when a readiness edge means the claim should be asked for again. */
  const [claimAttempt, setClaimAttempt] = useState(0);

  /**
   * The page's copy, with one state-dependent sentence.
   *
   * The shared section draws one "no remove control" sentence, and it is true for
   * a host that has no removal route. It is not true while the pane's claim is
   * still being verified: the host can remove turns, it is waiting for the claim
   * that would let it. The host therefore states its own sentence for that one
   * state through the injected translator rather than letting a transient moment
   * read as a missing feature.
   */
  const copy = useMemo<ConcurrencyTranslator>(() => {
    if (claimState !== "pending") return t;

    const waiting = catalogueCopyOf([WAITING_CLAIM_COPY_KEY], catalogueLocale)[
      WAITING_CLAIM_COPY_KEY
    ];

    if (waiting === undefined) return t;

    return (key, values) =>
      key === "page.concurrency.queue.unavailable" ? waiting : t(key, values);
  }, [catalogueLocale, claimState, t]);

  const pinned = pinnedPairOf(props.params);
  const agentId = pinned?.agentId ?? selection.agentId;
  const conversationId = pinned?.conversationId ?? selection.conversationId;

  // One store per mount. The subscription follows the conversation below; a store
  // created per render would be a second subscription every time the page redrew.
  const stores = useMemo(
    () => ({
      subagents: createSubagentsStore({
        bridge,
        instanceId: `${CONCURRENCY_INSTANCE_ID}:${props.instanceId}:subagents`,
        log: reportDiagnostic,
      }),
      queue: createQueueTurnsStore({
        bridge,
        instanceId: `${CONCURRENCY_INSTANCE_ID}:${props.instanceId}:queue`,
        log: reportDiagnostic,
      }),
    }),
    [bridge, props.instanceId],
  );

  // The frames the main process delivers carry both answers; each store ignores
  // the ones that are not its selector.
  useEffect(
    () =>
      subscribeConversationFrames((payload) => {
        stores.subagents.receive(payload);
        stores.queue.receive(payload);
      }),
    [stores],
  );

  useEffect(() => {
    if (conversationId === null) {
      stores.subagents.clear();
      stores.queue.watch(null);

      return;
    }

    stores.subagents.watch(conversationId);
    stores.queue.watch(conversationId);

    return () => {
      stores.subagents.clear();
      stores.queue.watch(null);
    };
  }, [conversationId, stores]);

  const subagents = useSyncExternalStore(stores.subagents.subscribe, stores.subagents.get);
  const queue = useSyncExternalStore(stores.queue.subscribe, stores.queue.get);

  /**
   * The verified claim this page presents when a removal is sent.
   *
   * A removal is a write to a queue, so the main process re-resolves the claim
   * before sending. The page claims the conversation it presents -- not the one
   * the window may have moved to -- so a removal cannot drop a row from somebody
   * else's queue.
   */
  const [claim, setClaim] = useState<{
    readonly token: string;
    readonly agentId: string;
    readonly conversationId: string;
  } | null>(null);

  useEffect(() => {
    setClaim(null);
    setClaimState("idle");

    if (bridge === null || agentId === null || conversationId === null) return undefined;

    let live = true;
    let token: string | null = null;

    setClaimState("pending");

    void claimPane(bridge, {
      tabId: `concurrency-${props.instanceId}`,
      agentId,
      conversationId,
    }).then((outcome) => {
      // A claim that lands after this instance moved on is released instead of
      // becoming the current binding; the same race the conversation pane closes
      // from the other side.
      if (outcome.kind === "claimed" && !live) {
        releasePane(bridge, outcome.token);

        return;
      }

      if (!live) return;

      if (outcome.kind === "claimed") {
        token = outcome.token;
        setClaim({ token: outcome.token, agentId, conversationId });
        setClaimState("held");

        return;
      }

      // `not-ready` is the engine not having answered yet, which is a moment and
      // not a verdict: the page waits for readiness and asks again.
      setClaimState(outcome.kind === "not-ready" ? "pending" : "refused");
    });

    return () => {
      live = false;

      if (token !== null) releasePane(bridge, token);
    };
  }, [agentId, bridge, claimAttempt, conversationId, props.instanceId]);

  // A held claim would have been answered on the first ask; a pending one is
  // waiting for the engine. The readiness edge is the signal that asking again
  // can succeed, and the attempt counter is what re-runs the claim effect.
  useEffect(() => {
    if (claimState !== "pending" || !ready) return;

    setClaimAttempt((attempt) => attempt + 1);
  }, [claimState, ready]);

  /**
   * Remove one queued turn, then re-read the queue.
   *
   * The removal's own receipt says whether a row left; the list that follows is
   * what proves it, so the store is asked again either way. The disposition is the
   * engine's reason for a departure and is only known when the push for it already
   * arrived; the shared page draws its neutral sentence for a `null`.
   */
  const removeQueuedTurn = useCallback(
    async (itemId: string): Promise<QueueRemovalOutcome> => {
      // One sentence from the injected copy, but not always the same one: while
      // the claim is still being verified it says the page is reconnecting, and a
      // host that really has no removal route keeps the permanent sentence. That
      // is what keeps a waiting pane from reading as a missing feature.
      const unavailable = copy("page.concurrency.queue.unavailable");

      if (bridge === null) {
        return { kind: "failed", failure: failureOf("transport", unavailable) };
      }

      if (claim === null) {
        return { kind: "failed", failure: failureOf("refused", unavailable) };
      }

      let raw: unknown;

      try {
        raw = await bridge.invoke(QUEUE_REMOVE_CHANNEL, {
          itemId,
          token: claim.token,
          agentId: claim.agentId,
          conversationId: claim.conversationId,
        });
      } catch {
        return {
          kind: "failed",
          failure: failureOf("transport", "the removal channel is not available in this window"),
        };
      }

      const reply = readQueueRemoveReply(raw);

      if (reply === null) {
        return {
          kind: "failed",
          failure: failureOf("malformed", "the shell answered a removal this build cannot read"),
        };
      }

      if (reply.ok) {
        stores.queue.refresh();

        return reply.removed
          ? { kind: "removed", disposition: stores.queue.departureOf(itemId) }
          : { kind: "already-gone" };
      }

      if (reply.kind === "no-route") {
        return {
          kind: "failed",
          failure: failureOf("transport", unavailable),
        };
      }

      return {
        kind: "failed",
        failure: {
          kind: removalFailureKindOf(reply.failure.code),
          message: reply.failure.engineText ?? reply.failure.message,
          engineText: reply.failure.engineText,
        },
      };
    },
    [bridge, claim, copy, stores],
  );

  /** The engine records, so a transcript read can find the pressed run's pair. */
  const records = useRef<readonly SubagentEntity[]>([]);
  records.current = subagents ?? [];

  const readTranscript = useCallback(
    async (subagentId: string): Promise<TranscriptReading> => {
      const run = records.current.find((candidate) => candidate.subagentId === subagentId);

      if (run === undefined) {
        return { ok: false, failure: failureOf("refused", "that run is no longer listed") };
      }

      const conversation = run.conversationId;
      const owner = run.parentAgentId;

      if (conversation === null || conversation === "" || owner === null || owner === "") {
        return {
          ok: false,
          failure: failureOf("refused", "the run recorded no conversation of its own to read"),
        };
      }

      if (bridge === null) {
        return { ok: false, failure: failureOf("transport", NO_ROUTE) };
      }

      try {
        const page = await readConversationHistory(
          bridge,
          { agentId: owner, conversationId: conversation },
          null,
        );

        if (page.error !== null) {
          return { ok: false, failure: failureOf("refused", page.error) };
        }

        const view = subagentRunViewOf(run);
        const entry: TranscriptRun = {
          subagentId: run.subagentId,
          label: view.label,
          state: page.blocks.length === 0 ? "empty" : "ready",
          blocks: page.blocks,
        };

        return { ok: true, runs: [entry], selectedId: run.subagentId };
      } catch (error) {
        return {
          ok: false,
          failure: failureOf("transport", error instanceof Error ? error.message : String(error)),
        };
      }
    },
    [bridge],
  );

  const readySubagents = useMemo<SubagentReading>(
    () =>
      subagents === null
        ? { kind: "loading" }
        : { kind: "ready", runs: subagents.map(subagentRunViewOf) },
    [subagents],
  );

  const readyQueue = useMemo<QueueReading>(
    () =>
      queue.kind === "ready"
        ? { kind: "ready", turns: queue.turns }
        : queue.kind === "error"
          ? { kind: "error", failure: failureOf("transport", queue.message) }
          : { kind: "loading" },
    [queue],
  );

  const injection = useMemo<ConcurrencyPageInjection>(
    () => ({
      queue: readyQueue,
      subagents: readySubagents,
      copy,
      readTranscript,
      // The removal verb exists exactly while this page holds a verified claim:
      // without one the main process would refuse every request, and the shared
      // section draws no control for an absent verb.
      ...(claim === null ? {} : { removeQueuedTurn }),
      // The page asks for a re-read after every removal. The queue's own read is
      // issued here as well, so a receipt whose list has not moved re-asks instead
      // of waiting for the next unrelated frame.
      refreshQueue: () => {
        stores.queue.refresh();
      },
      ...(conversationId === null ? {} : { refreshSubagents: () => stores.subagents.refresh() }),
    }),
    [
      claim,
      conversationId,
      readyQueue,
      readySubagents,
      readTranscript,
      removeQueuedTurn,
      stores,
      copy,
    ],
  );

  return (
    <ConcurrencyPageProvider value={injection}>
      <ConcurrencyPage {...props} />
    </ConcurrencyPageProvider>
  );
}

/**
 * The desktop's concurrent-work page definition.
 *
 * A main-area page: the two sections are lists with their own figures, which a side
 * column could not draw. Single-instance, because the page presents one
 * conversation's queue and a second copy would be the same queue twice.
 */
export const desktopConcurrencyPage: DockPageDefinition = {
  id: CONCURRENCY_PAGE_ID,
  titleKey: "page.workspace.sidebar.concurrency",
  icon: "clock",
  component: DesktopConcurrencyPage,
  zone: "main",
  minWidth: 480,
  allowMultiple: false,
};
