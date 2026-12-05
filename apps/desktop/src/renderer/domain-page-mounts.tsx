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
 * The memory and topic transports are built once per claim. When the pane holds
 * none, the mount still has to hand the container a value: the memory page is
 * given a transport whose bridge is `null`, and the topics page one that answers
 * every request with the route's own `not-claimed` refusal. Neither can reach the
 * engine, and both leave the page in a state that names the missing binding
 * instead of an empty surface.
 *
 * ## Why the visible-text projection may be absent
 *
 * A search hit arrives as a whole message; what part of it a reader may see is
 * one pure projection owned by the data plane. The renderer may not value-import
 * `@haruyuki/core`, and the package publishes no browser-safe subpath for the
 * projection yet, so a host that has not injected one gets a projection that
 * withholds every snippet' text. The hit keeps its triple time and identity and
 * the container records the loss beside the reading -- a row is never silently
 * dropped, and a host that later injects the real projection changes nothing else.
 *
 * ## Why the topic body's translator is optional
 *
 * The shared page body falls back to its own English table when no translator is
 * injected, and the `@haruyuki/ui` entry does not publish the topic translator
 * factory yet. This mount therefore accepts one from a host that has it and
 * leaves the body's documented fallback in place otherwise, instead of inventing
 * a second mapping of the page's copy keys here.
 *
 * ## Why the widening is a host fact
 *
 * `allAgents` is true only when the host states that the reader explicitly asked
 * to search every agent. This module never derives it, never defaults it and adds
 * no policy: it forwards the host's answer and the container sends
 * `all_agents: true` only while the host says so.
 */

import { useMemo, type ReactElement } from "react";

import type { MessageSearchSnippet } from "@haruyuki/core";

import { TopicPageBody, useT, type MemoryLink, type TopicTranslator } from "@haruyuki/ui";

import { MemoryPageContainer, type MemoryPaneFacts } from "./memory-page-container.js";
import { createMemoryTransport } from "./memory-transport.js";
import { createMessageSearchTransport } from "./message-search-transport.js";
import { SearchPageContainer, type SearchPageContainerCopy } from "./search-page-container.js";
import { useTopicPageContainer } from "./topic-page-container.js";
import { createTopicTransport } from "./topic-transport.js";

/* ------------------------------------------------------------------------- */
/* What a host injects                                                       */
/* ------------------------------------------------------------------------- */

/** The one member of the preload surface the three transports invoke through. */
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
 * The projection used when the host injected none.
 *
 * It withholds every snippet' text and states no policy reason, which is the
 * honest answer for "this host did not provide the projection": the container
 * keeps each hit and records that nothing was shown, so no result becomes a
 * silent empty list.
 *
 * @returns an empty snippet with no stated reason
 */
function withholdSnippetText(): MessageSearchSnippet {
  return { text: "", truncated: false, reason: null };
}

/* ------------------------------------------------------------------------- */
/* Search                                                                    */
/* ------------------------------------------------------------------------- */

/** Props of {@link SearchDomainPageMount}. */
export interface SearchDomainPageMountProps extends DomainPageMountProps {
  /**
   * The host's visible-text projection.
   *
   * Absent means this build cannot project a hit's text; see the module header.
   */
  readonly snippetOf?: (raw: unknown) => MessageSearchSnippet;
  /**
   * Whether the reader explicitly asked to search every agent.
   *
   * The host's fact only; omitted means this pane's agent.
   */
  readonly allAgents?: boolean;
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
  // would render one language in every locale.
  const copy = useMemo<SearchPageContainerCopy>(
    () => ({
      noClaim: t("page.workspace.restore.connection"),
      answerUnusable: t("common.state.error"),
    }),
    [t],
  );

  const snippetOf = props.snippetOf ?? withholdSnippetText;

  return (
    <SearchPageContainer
      t={t}
      transport={transport}
      claimOf={props.claimOf}
      snippetOf={snippetOf}
      allAgents={props.allAgents === true}
      copy={copy}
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

  return (
    <TopicPageBody
      {...controller}
      {...(props.translate === undefined ? {} : { t: props.translate })}
    />
  );
}
