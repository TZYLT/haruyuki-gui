/**
 * The desktop mounts for the domain pages whose main-process routes are wired.
 *
 * ## What this module owns, and what it does not
 *
 * The shared page bodies draw one state each and own no transport, no claim and
 * no scope rule. The containers beside this file own the state, the answer
 * mapping and the guards; this module is the seam that gives a container the
 * three things it cannot build for itself: the preload bridge, the pane facts,
 * and the claim presenting that pane. A page definition never reaches for a
 * store or a `window` global; it is handed those facts as props, so a mount is
 * renderable in a test with no preload, engine or main process.
 *
 * ## Why the claim is injected rather than read here
 *
 * A claim is issued by one pane's bind and means nothing for another pane. Only
 * the layer that owns the window can say which pane a mounted page is presenting,
 * so this module takes a `claimOf` provider instead of claiming on its own. A
 * mount with no provider answer says so through the container's failure surface;
 * it never falls back to the window's conversation or to an empty list. The
 * provider is read at action time, not cached here, because a re-bind between two
 * requests is a different claim and the main process would refuse a stale one.
 *
 * ## Why a claim-less transport never carries a request
 *
 * The memory transport is built once per claim. When the pane holds none, the
 * mount still has to hand the container a value: the memory page is given a
 * transport whose bridge is `null`, and the topics page one that answers every
 * request with the route's own `not-claimed` refusal. Neither can reach the
 * engine, and both leave the page in a state that names the missing binding
 * instead of an empty surface. The schedule and dream transports read the same
 * claim provider on every call, so a pane that holds none is refused by the
 * transport itself before any bridge is touched.
 *
 * ## Why the visible-text projection is injected rather than computed here
 *
 * A search hit arrives as a whole message, and what part of it a reader may see
 * is one projection owned by the data plane. The renderer may not value-import
 * `@haruyuki/core` -- a runtime edge into that package drags the engine transport
 * into the bundle and the window fails to load -- so the projection runs in the
 * main process and each hit arrives with its text already projected. A mount is
 * still handed the projection as a function rather than reaching for the wire
 * shape, so this layer stays renderable with any host's answer; the only
 * production adapter, {@link projectedSnippetOf}, reads the projected record. A
 * host that has not projected anything is not silently downgraded: the mount
 * cannot be built without stating how it reads a hit.
 *
 * ## Why the topic, schedule and dream translators are optional
 *
 * The shared page bodies fall back to their own English tables when no translator
 * is injected, and the `@haruyuki/ui` entry publishes neither the topic, the
 * schedule nor the dream translator factory yet. These mounts therefore accept one
 * from a host that has it and leave the body's documented fallback in place
 * otherwise, instead of inventing a second mapping of the page's copy keys here.
 *
 * ## Why the schedule and dream mounts read the claim during render
 *
 * Their containers decide what to draw from pane facts that include the claim's
 * presence: the schedule pane's link says whether a request can be attributed at
 * all, and the dream pane carries `claimAvailable`. The mount therefore reads the
 * provider once per render to state that fact, while the transports it builds read
 * the same provider at send time -- a re-bind between two requests is a different
 * claim, and the main process would refuse a stale one. A claim-less pane never
 * reaches the engine either way: the schedule container answers the missing claim
 * before it calls the transport, and the dream container's verbs answer the same
 * failure without touching it.
 *
 * ## Why the search opener is forwarded and not built here
 *
 * Activating a result is a window action -- it reads a conversation, opens a pane
 * and reveals one message -- and this module owns no window verb. The mount
 * therefore forwards the host's opener and states nothing about it; a build
 * without one leaves the shared body drawing no per-row focus stop, which is the
 * honest answer for "this host cannot open a hit". The action's answer travels
 * back through the container, so a message that is gone is said on the page the
 * reader activated it from.
 *
 * ## Why the widening is a host fact
 *
 * `allAgents` is true only when the host states that the reader explicitly asked
 * to search every agent. This module never derives it, never defaults it and adds
 * no policy: it forwards the host's answer and the container sends
 * `all_agents: true` only while the host says so.
 */

import { useMemo, type ReactElement } from "react";

import type { MessageSearchSnippet, MessageSearchSnippetReason } from "@haruyuki/core";

import {
  TopicPageBody,
  useDreamTranslator,
  useT,
  useTopicTranslator,
  type MemoryLink,
  type SchedulePageResult,
  type SchedulePageRunOpenOutcome,
  type SchedulePageRunOpenRequest,
  type SearchPageHit,
  type TopicTranslator,
} from "@haruyuki/ui";

import { DreamPageContainer, type DreamPaneFacts } from "./dream-page-container.js";
import { createDreamTransport, type DreamInvoke } from "./dream-transport.js";
import { MemoryPageContainer, type MemoryPaneFacts } from "./memory-page-container.js";
import { createMemoryTransport } from "./memory-transport.js";
import { createMessageSearchTransport } from "./message-search-transport.js";
import type { SearchHitOpenOutcome } from "./open-at-message.js";
import { SchedulePageContainer, type SchedulePaneFacts } from "./schedule-page-container.js";
import { createScheduleTransport } from "./schedule-transport.js";
import { SearchPageContainer, type SearchPageContainerCopy } from "./search-page-container.js";
import { useTopicPageContainer } from "./topic-page-container.js";
import { createTopicTransport } from "./topic-transport.js";

/* ------------------------------------------------------------------------- */
/* What a host injects                                                       */
/* ------------------------------------------------------------------------- */

/** The one member of the preload surface the domain transports invoke through. */
export interface DomainPageBridgeSurface {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/**
 * The pane facts one page instance draws for, as the host verified them.
 *
 * The scope comes from here on purpose: a page that composed an agent or a
 * conversation of its own would be asserting a binding the host never proved.
 */
export interface DomainPagePane {
  /** The home the pane is drawing, or `null` before one is known. */
  readonly homeId: string | null;
  /** The agent whose data is read, or `null` when none is selected. */
  readonly agentId: string | null;
  /** The conversation the page is scoped to, or `null` when none is open. */
  readonly conversationId: string | null;
  /** The host's activation counter; a bump makes a different pane fact. */
  readonly generation: number;
  /** Whether the link that would carry a read is up; the host decides. */
  readonly link: MemoryLink;
}

/** The claim a pane's own bind issued: the token and the pair it was issued for. */
export interface DomainPageClaim {
  /** The opaque value the pane's own bind returned. */
  readonly token: string;
  readonly agentId: string;
  readonly conversationId: string;
}

/** What every mount needs from the host around it. */
export interface DomainPageMountProps {
  /** The preload bridge, or `null` when it did not load. */
  readonly bridge: DomainPageBridgeSurface | null;
  /** The pane facts this instance was mounted for. */
  readonly pane: DomainPagePane;
  /**
   * The claim presenting this instance, read at action time.
   *
   * `null` means the pane holds none; the container then draws that fact rather
   * than sending a request it cannot attribute.
   */
  readonly claimOf: () => DomainPageClaim | null;
}

/** The sentence the topics page draws when its pane holds no claim. */
const NO_CLAIM_DETAIL = "the pane holds no verified claim yet";

/**
 * A bridge that answers every topic request with the route's `not-claimed`
 * refusal.
 *
 * The transport is a value a container needs before it can run, and a pane with
 * no claim has no real bridge to hand it. Answering locally with the route's own
 * classification keeps the page's failure arm truthful and guarantees that no
 * request leaves the window.
 */
const CLAIMLESS_TOPIC_BRIDGE: DomainPageBridgeSurface = {
  invoke: () =>
    Promise.resolve({ ok: false, code: "not-claimed", detail: NO_CLAIM_DETAIL, engineText: null }),
};

/**
 * The claim a transport is built with while the pane holds none.
 *
 * The pair is the pane's own facts, and the empty token cannot resolve in the
 * main process. The transport it accompanies is built with no bridge, so this
 * value is never sent; it exists because the factories require a claim at
 * construction time.
 *
 * @param pane the pane facts
 * @returns a claim with no token
 */
function withoutClaimFor(pane: DomainPagePane): DomainPageClaim {
  return { token: "", agentId: pane.agentId ?? "", conversationId: pane.conversationId ?? "" };
}

/**
 * The reasons the data plane's projection can state for an empty text.
 *
 * A reason is only ever drawn beside missing text, and an unknown token is not
 * turned into a claim: the renderer narrows it against this set and states none
 * otherwise.
 */
const SNIPPET_REASONS: readonly MessageSearchSnippetReason[] = [
  "not-a-record",
  "unknown-message",
  "withheld-message",
  "empty-text",
];

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Read one projection of a hit's visible text out of the reply's hit element.
 *
 * The main process projects the engine's whole message once and hands the
 * result in the slot the container reads. This adapter is the renderer's half of
 * that seam: it narrows the untrusted record and reports a shape it cannot read
 * as withheld rather than as an empty result, so the row keeps its identity and
 * the page states the loss.
 *
 * A projected text that was cut to the ceiling carries no ellipsis from the main
 * process (the ceiling is a projection rule, not a typography rule). A result row
 * is a single line with no room for a marker, so the cut is stated in the only
 * place the shared page draws: the last visible character of the text.
 *
 * @param raw one hit's `raw` member, untrusted
 * @returns the snippet the shared search page draws
 */
export function projectedSnippetOf(raw: unknown): MessageSearchSnippet {
  if (!isRecord(raw)) return { text: "", truncated: false, reason: "not-a-record" };

  const text = raw["text"];
  const truncated = raw["truncated"];
  const reason = raw["reason"];

  if (typeof text !== "string" || typeof truncated !== "boolean") {
    return { text: "", truncated: false, reason: "not-a-record" };
  }

  // A wire reason is only meaningful for an empty text; an unrecognised token is
  // not turned into a claim, the snippet simply states none.
  const stated =
    text === "" &&
    typeof reason === "string" &&
    (SNIPPET_REASONS as readonly string[]).includes(reason)
      ? (reason as MessageSearchSnippetReason)
      : null;

  return {
    text: truncated && text !== "" ? `${text}…` : text,
    truncated,
    reason: stated,
  };
}

/* ------------------------------------------------------------------------- */
/* Search                                                                    */
/* ------------------------------------------------------------------------- */

/** Props of {@link SearchDomainPageMount}. */
export interface SearchDomainPageMountProps extends DomainPageMountProps {
  /**
   * The host's visible-text projection.
   *
   * Required: the shared page cannot draw a result row without it, and a host
   * that skipped the projection would show matches with no text. The production
   * adapter is {@link projectedSnippetOf}.
   */
  readonly snippetOf: (raw: unknown) => MessageSearchSnippet;
  /**
   * Whether the reader explicitly asked to search every agent.
   *
   * The host's fact only; omitted means this pane's agent.
   */
  readonly allAgents?: boolean;
  /**
   * The host's action for one activated result.
   *
   * Absent means this build has nowhere to open a hit, and the body then draws no
   * per-row focus stop and no open hint. The action receives the hit's own triple
   * and answers what it did, so the page can state a message that is gone instead
   * of moving the reader into an empty conversation; see the module header.
   */
  readonly onOpenHit?: (
    hit: SearchPageHit,
  ) => SearchHitOpenOutcome | Promise<SearchHitOpenOutcome> | void;
}

/**
 * Mount the shared search page over the desktop's message-search route.
 *
 * @param props the bridge, the pane facts, the claim provider and the ports
 * @returns the page body
 */
export function SearchDomainPageMount(props: SearchDomainPageMountProps): ReactElement {
  const t = useT();
  const transport = useMemo(
    () => createMessageSearchTransport({ bridge: props.bridge }),
    [props.bridge],
  );

  // The catalogue owns no key for an unbound claim or an unreadable answer yet;
  // these are the closest sentences it does own. A page that typed English here
  // would render one language in every locale. The same rule covers the sentences
  // the open action settles with: the catalogue states a success and a failure,
  // and the anchor message's own eviction has a sentence of its own.
  const copy = useMemo<SearchPageContainerCopy>(
    () => ({
      noClaim: t("page.workspace.startDescription"),
      answerUnusable: t("common.state.error"),
      openPending: t("common.state.loading"),
      openMissing: t("page.topic.show.evicted"),
      openUnreadable: t("common.state.error"),
      widenUnavailable: t("page.workspace.sidebar.unavailable"),
    }),
    [t],
  );

  const snippetOf = props.snippetOf;

  return (
    <SearchPageContainer
      t={t}
      transport={transport}
      claimOf={props.claimOf}
      snippetOf={snippetOf}
      allAgents={props.allAgents === true}
      copy={copy}
      {...(props.onOpenHit === undefined ? {} : { onOpenHit: props.onOpenHit })}
    />
  );
}

/* ------------------------------------------------------------------------- */
/* Memory                                                                    */
/* ------------------------------------------------------------------------- */

/**
 * Mount the shared memory page over the desktop's memory route.
 *
 * @param props the bridge, the pane facts and the claim provider
 * @returns the page body
 */
export function MemoryDomainPageMount(props: DomainPageMountProps): ReactElement {
  const t = useT();
  const claim = props.claimOf();

  // A claim-less pane is given a transport that cannot carry a request: no
  // bridge, so the factory's own "not reachable" failure is the only answer it
  // can produce. The page is told the link is down beside it and never starts a
  // read, which is what keeps a missing claim from reading as an empty folder.
  const transport = useMemo(
    () =>
      createMemoryTransport({
        bridge: claim === null ? null : props.bridge,
        claim: claim ?? withoutClaimFor(props.pane),
      }),
    [claim, props.bridge, props.pane],
  );

  const pane = useMemo<MemoryPaneFacts>(
    () => ({
      homeId: props.pane.homeId,
      agentId: props.pane.agentId,
      generation: props.pane.generation,
      link:
        claim === null
          ? { status: "disconnected", reason: t("page.workspace.restore.connection") }
          : props.pane.link,
    }),
    [claim, props.pane, t],
  );

  return <MemoryPageContainer transport={transport} pane={pane} t={t} />;
}

/* ------------------------------------------------------------------------- */
/* Topics                                                                    */
/* ------------------------------------------------------------------------- */

/** Props of {@link TopicsDomainPageMount}. */
export interface TopicsDomainPageMountProps extends DomainPageMountProps {
  /**
   * The page's translator.
   *
   * Absent leaves the shared body's own English fallback in place; the ui entry
   * publishes no topic translator factory yet.
   */
  readonly translate?: TopicTranslator;
  /** Where a preview's complete text goes; absent means no export control. */
  readonly save?: (completeText: string) => void;
  /** The host's read-only fact; never derived here. */
  readonly readOnly?: boolean;
  /** The host's sentence for why writing is unavailable. */
  readonly readOnlyReason?: string;
  /** Lower the agent-wide fan-out bound; only the `all` shape reads it. */
  readonly maxConversations?: number;
}

/**
 * Mount the shared topics page over the desktop's topic routes.
 *
 * @param props the bridge, the pane facts, the claim provider and the ports
 * @returns the page body
 */
export function TopicsDomainPageMount(props: TopicsDomainPageMountProps): ReactElement {
  const defaultTopicT = useTopicTranslator();
  const claim = props.claimOf();

  const transport = useMemo(
    () =>
      createTopicTransport({
        bridge: claim === null ? CLAIMLESS_TOPIC_BRIDGE : props.bridge,
        claim: claim ?? withoutClaimFor(props.pane),
      }),
    [claim, props.bridge, props.pane],
  );

  const scope = useMemo(
    () => ({
      agentId: props.pane.agentId,
      conversationId: props.pane.conversationId,
      generation: props.pane.generation,
    }),
    [props.pane],
  );

  const controller = useTopicPageContainer({
    transport,
    scope,
    show: transport,
    initialMode: "blocks",
    ...(props.maxConversations === undefined ? {} : { maxConversations: props.maxConversations }),
    ...(props.save === undefined ? {} : { save: props.save }),
    ...(props.readOnly === undefined ? {} : { readOnly: props.readOnly }),
    ...(props.readOnlyReason === undefined ? {} : { readOnlyReason: props.readOnlyReason }),
  });

  return <TopicPageBody {...controller} t={props.translate ?? defaultTopicT} />;
}

/* ------------------------------------------------------------------------- */
/* Schedule                                                                  */
/* ------------------------------------------------------------------------- */

/** Props of {@link ScheduleDomainPageMount}. */
export interface ScheduleDomainPageMountProps extends DomainPageMountProps {
  /**
   * The host's run-records entry.
   *
   * Absent means this shell has no run-records page, so the container omits the
   * port and the page draws its own "not available in this build" hint instead of
   * a control that fails when pressed.
   */
  readonly onOpenRunLog?: (taskId: string) => void;
  /**
   * The host's "open that run" verb.
   *
   * Forwarded untouched: this mount owns no transcript and no route, so it states
   * nothing about where a run opens. A host without one leaves the shared panel
   * drawing no control, which is the honest answer for "this shell cannot show it".
   */
  readonly onOpenRun?: (
    request: SchedulePageRunOpenRequest,
  ) => Promise<SchedulePageResult<SchedulePageRunOpenOutcome>>;
}

/**
 * Mount the shared schedule page over the desktop's scheduled-task route.
 *
 * The container owns the page's in-place delete confirmation and the read-back it
 * waits for; this mount only hands it the transport built over the pane's claim
 * and the host's run-log entry. The missing-claim arm is stated through the pane's
 * link, so a pane that cannot attribute a request never sends one.
 *
 * @param props the bridge, the pane facts, the claim provider and the run-log port
 * @returns the page body
 */
export function ScheduleDomainPageMount(props: ScheduleDomainPageMountProps): ReactElement {
  const t = useT();
  const claim = props.claimOf();

  // The transport reads the same provider at send time, so a re-bind between two
  // operations travels under the claim live at that moment rather than this one.
  const transport = useMemo(
    () => createScheduleTransport({ bridge: props.bridge, claimOf: props.claimOf }),
    [props.bridge, props.claimOf],
  );

  const pane = useMemo<SchedulePaneFacts>(() => {
    // The schedule pane needs a sentence when the link is down; the host's own
    // link may carry none, so the catalogue's connection sentence is the
    // fallback. A pane without a claim is disconnected whatever the host says.
    const fallbackReason = t("page.workspace.restore.connection");

    return {
      homeId: props.pane.homeId,
      agentId: props.pane.agentId,
      conversationId: props.pane.conversationId,
      generation: props.pane.generation,
      link:
        claim === null
          ? { status: "disconnected", reason: fallbackReason }
          : props.pane.link.status === "connected"
            ? { status: "connected" }
            : { status: "disconnected", reason: props.pane.link.reason ?? fallbackReason },
    };
  }, [claim, props.pane, t]);

  // The schedule page loads once per mount, and a pane that opens before its
  // bind settled draws the missing-claim failure on that first load. Keying the
  // container by the claim restarts that one load under the claim that just
  // arrived, so a bind that lands a moment after the open still reads the list
  // instead of leaving the reader to press refresh.
  const bindKey = claim === null ? "unclaimed" : claim.token;

  return (
    <SchedulePageContainer
      key={bindKey}
      transport={transport}
      pane={pane}
      t={t}
      {...(props.onOpenRunLog === undefined ? {} : { onOpenRunLog: props.onOpenRunLog })}
      {...(props.onOpenRun === undefined ? {} : { onOpenRun: props.onOpenRun })}
    />
  );
}

/* ------------------------------------------------------------------------- */
/* Dream                                                                     */
/* ------------------------------------------------------------------------- */

/**
 * The invoke a dream transport is built with while the preload is absent.
 *
 * The transport only calls it when the pane holds a claim, and a host cannot
 * issue one before the bridge loads. Answering with a rejection keeps the call's
 * failure classified by the transport's own guard rather than leaving it
 * undefined.
 *
 * @returns a rejected promise
 */
const UNREACHABLE_INVOKE: DreamInvoke = () =>
  Promise.reject(new Error("the preload bridge is not available"));

/**
 * Mount the shared dream page over the desktop's dream route.
 *
 * All six verbs the container builds -- the three reads, the settings write and
 * the two queue mutations -- travel over the transport built here, under the claim
 * the host's provider answers at send time. The pane's `claimAvailable` fact is
 * the same answer read during render, so a claim-less pane draws the container's
 * local refusal and never reaches the bridge.
 *
 * @param props the bridge, the pane facts and the claim provider
 * @returns the page body
 */
export function DreamDomainPageMount(props: DomainPageMountProps): ReactElement {
  const dreamT = useDreamTranslator();
  const claim = props.claimOf();

  const transport = useMemo(() => {
    const bridge = props.bridge;

    return createDreamTransport({
      invoke:
        bridge === null
          ? UNREACHABLE_INVOKE
          : (channel, payload) => bridge.invoke(channel, payload),
      claimOf: props.claimOf,
    });
  }, [props.bridge, props.claimOf]);

  const pane = useMemo<DreamPaneFacts>(
    () => ({
      homeId: props.pane.homeId,
      agentId: props.pane.agentId,
      conversationId: props.pane.conversationId,
      generation: props.pane.generation,
      claimAvailable: claim !== null,
    }),
    [claim, props.pane],
  );

  return <DreamPageContainer transport={transport} pane={pane} t={dreamT} />;
}
