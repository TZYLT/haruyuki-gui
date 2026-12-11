/**
 * The desktop container for the shared search page.
 *
 * ## What this module owns
 *
 * The body in `packages/ui/src/page/search` draws one `SearchPageState` and owns
 * no transport, no clock and no scope rule. This module is the desktop half: it
 * holds that state, drives the renderer's message-search transport, and maps the
 * route's reading and its classified failures onto the page's shapes.
 *
 * ## Why the transport is injected
 *
 * `createMessageSearchTransport` is built over the preload bridge once per
 * renderer, and a test drives this container with a fake. Building the transport
 * here would make every caller stand up a preload surface it does not otherwise
 * use, and would hide which failures are the transport's and which are this
 * module's.
 *
 * ## Why the pane claim comes from a provider
 *
 * The main process attributes a search only from the claim the pane's own bind
 * issued, and it re-resolves that claim through the ledger every other route
 * uses. The claim is therefore a fact of the pane, not of the page: this module
 * asks the injected provider for it on every attempt and composes no scope of its
 * own. It never derives an agent from the query, and a missing claim is answered
 * before the request is sent rather than being sent as a guess.
 *
 * ## Why the visible text is a port
 *
 * A hit arrives as a whole message with its untouched element, and what part of a
 * message a reader may see is one pure projection over `MessageSearchHit.raw`.
 * The renderer may not value-import `@haruyuki/core` -- that package reaches
 * `node:module` through its engine transport, and the renderer bundle that pulled
 * it once loaded no page at all -- and the package publishes no browser-safe
 * subpath for the projection yet. The wiring therefore passes the projection in,
 * and a test passes a stub. The port's return type is core's own snippet shape,
 * so the real function fits it unchanged, and this module never decides on its
 * own which text is visible.
 *
 * ## Why an empty snippet keeps its hit
 *
 * A hit whose text the projection withheld is still a match the engine found. It
 * stays in the reading with an empty snippet, and its reason is recorded beside
 * the reading (`withheld`) so the loss is visible to the host instead of becoming
 * a result the engine reported and the page quietly removed. The shared page hit
 * has no field for that note yet, so this module carries it and the host decides
 * how to draw it; dropping the hit is the one choice it refuses.
 *
 * ## Why widening is only ever the reader's own statement
 *
 * `allAgents` is a host fact that is true only when the reader explicitly asked to
 * search every agent. The container never infers it from a blank query, a missing
 * claim or a previous request: it hands the host's value to the body and sends
 * `all_agents: true` on a request only while that value is true. It does not
 * authorize the widening either. The one policy that grants it is checked where
 * the widening is applied, in the main process; a refusal arrives as
 * `all-agents-not-authorized` with the host's own sentence, which this module
 * draws verbatim. A second policy check here would be a second rule for the same
 * decision, and the two could disagree.
 *
 * ## Why a failed search is a value
 *
 * The transport never rejects for a foreseeable failure, and an unreadable answer
 * is a contract violation rather than something a reader can act on. Both settle
 * into the page's failed arm. A refusal the engine wrote keeps the engine's own
 * sentence and is drawn as `refused`; everything else -- a timeout, a dropped
 * link, a refused widening -- is `error` with the route's sentence, because that
 * sentence is the only thing that still says which of those happened.
 *
 * ## Why an open request's answer is shown here
 *
 * Activating a hit is a read followed by a navigation: the host has to find the
 * message in its conversation before it can show it, and a message a deletion or
 * a compaction removed has to be named rather than drawn as a pane that opened
 * nowhere. The host therefore answers the activation, and this page -- the
 * surface the reader is on when the request starts -- draws that answer. A
 * replaced activation drops the older answer instead of painting a notice over
 * the request that replaced it.
 *
 * ## Where the body comes from
 *
 * The shared body and the vocabulary its props are written in come from the
 * `@haruyuki/ui` page entry, not from a source-relative path into the renderer
 * package. A shell that mounts this page therefore depends on what the package
 * publishes rather than on where the page's directory happens to sit.
 */

import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";

import type { MessageSearchSnippet, MessageSearchSnippetReason } from "@haruyuki/core";

import { SearchPageBody } from "@haruyuki/ui";
import type {
  SearchPageAgentChoices,
  SearchPageBodyProps,
  SearchPageFailure,
  SearchPageFailureKind,
  SearchPageHit,
  SearchPageReading,
  SearchPageRequest,
  SearchPageState,
  SearchTranslate,
} from "@haruyuki/ui";
import type {
  MessageSearchClaim,
  MessageSearchFailureCode,
  MessageSearchReading,
} from "../shared/channels/message-search.js";
import type { MessageSearchTransport } from "./message-search-transport.js";
import {
  SearchHitOpenNotice,
  type SearchHitOpenNoticeState,
  type SearchHitOpenOutcome,
} from "./open-at-message.js";

/* ------------------------------------------------------------------------- */
/* The page's state, with the losses beside it                               */
/* ------------------------------------------------------------------------- */

/**
 * One hit whose snippet carried no visible text.
 *
 * The hit itself is kept in the reading; this note is the mark that it carried
 * no text and why, so a host can say so instead of drawing a blank row that
 * reads like a message the engine did not find.
 */
export interface SearchPageWithheldSnippet {
  /** The message whose text was withheld. */
  readonly messageId: string;
  /** The projection's reason, or `null` when it named none. */
  readonly reason: MessageSearchSnippetReason | null;
}

/**
 * One reading as this container holds it.
 *
 * Structurally a {@link SearchPageReading} plus the hits whose text was withheld.
 * The extra member is why the page can be handed the same value unchanged and
 * still leave the loss reachable to a caller.
 */
export interface SearchPageContainerReading extends SearchPageReading {
  /** Hits kept with an empty snippet, in the engine's order. */
  readonly withheld: readonly SearchPageWithheldSnippet[];
}

/** What the page is doing, as this container holds it. */
export type SearchPageContainerState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading"; readonly query: string }
  | { readonly kind: "results"; readonly reading: SearchPageContainerReading }
  | { readonly kind: "failed"; readonly failure: SearchPageFailure };

/**
 * The sentences this container needs but cannot type.
 *
 * Both describe a situation the shared catalogue does not own yet, so the host
 * passes its own copy in: a container that typed English here would render one
 * language in every locale, and the wiring change that adds the keys would have
 * to hunt the sentences down in a module.
 */
export interface SearchPageContainerCopy {
  /** The detail shown when the pane holds no claim to present. */
  readonly noClaim: string;
  /** The detail shown when an answer cannot be used as a reading. */
  readonly answerUnusable: string;
  /** Shown while a result's message is being located before its pane opens. */
  readonly openPending: string;
  /** Shown when the conversation no longer holds the result's message. */
  readonly openMissing: string;
  /** Shown when locating the message failed without a text of its own. */
  readonly openUnreadable: string;
  /**
   * Shown when this window cannot offer a chosen set.
   *
   * Optional so a host that never widened keeps its existing copy object; when
   * absent, the same generic sentence the page uses for an unusable answer
   * stands in, which is what the restricted control then prints.
   */
  readonly widenUnavailable?: string;
}

/* ------------------------------------------------------------------------- */
/* Reading the route's answer                                                */
/* ------------------------------------------------------------------------- */

/** @param value any value @returns whether it is a plain record */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * One identifier, unchanged, or `null` when it names nothing.
 *
 * @param value the candidate
 * @returns the string, or `null`
 */
function idOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** One decoded hit and, when its text was withheld, the note that says so. */
export interface SearchPageHitReading {
  /** The hit, in the page's shape. */
  readonly hit: SearchPageHit;
  /** The loss note, or `null` when the hit carried visible text. */
  readonly withheld: SearchPageWithheldSnippet | null;
}

/**
 * Read one transported hit into the page's hit.
 *
 * The transported element is the data plane's decoded hit: a triple, the
 * engine's creation time and the untouched element. The triple is required
 * because a result that names no agent, conversation or message can be neither
 * scoped nor placed; the creation time is required because the page forwards it
 * verbatim and a blank one would draw a row with no time. The snippet is the
 * projection's answer, kept exactly as it was returned.
 *
 * @param value the transported hit
 * @param snippetOf the injected visible-text projection
 * @returns the page's hit and its loss note, or `null` when the element cannot
 *          be addressed
 */
export function searchPageHitOf(
  value: unknown,
  snippetOf: (raw: unknown) => MessageSearchSnippet,
): SearchPageHitReading | null {
  if (!isRecord(value)) return null;

  const triple = value["triple"];

  if (!isRecord(triple)) return null;

  const agentId = idOf(triple["agentId"]);
  const conversationId = idOf(triple["conversationId"]);
  const messageId = idOf(triple["messageId"]);
  const createdAt = value["createdAt"];

  if (agentId === null || conversationId === null || messageId === null) return null;
  if (typeof createdAt !== "string" || createdAt === "") return null;

  const snippet = snippetOf(value["raw"]);

  return {
    hit: { agentId, conversationId, messageId, createdAt, snippet: snippet.text },
    // An empty snippet is a loss with a reason, never a hit to drop: the engine
    // did match this message, and the note beside the reading is the only place
    // a host could learn that the row has no text to show.
    withheld: snippet.text === "" ? { messageId, reason: snippet.reason } : null,
  };
}

/**
 * Map one route reading onto the page's reading.
 *
 * The engine's order is kept, the two counts travel unchanged, and every hit is
 * decoded strictly: one element this build cannot address refuses the whole
 * answer instead of being trimmed off the list, because a list with a hole reads
 * as complete while being wrong for exactly the hit that was lost.
 *
 * @param reading the route's reading
 * @param snippetOf the injected visible-text projection
 * @returns the page's reading, or `null` when one hit cannot be addressed
 */
export function mapMessageSearchReading(
  reading: MessageSearchReading,
  snippetOf: (raw: unknown) => MessageSearchSnippet,
): SearchPageContainerReading | null {
  const hits: SearchPageHit[] = [];
  const withheld: SearchPageWithheldSnippet[] = [];

  for (const raw of reading.hits) {
    const read = searchPageHitOf(raw, snippetOf);

    if (read === null) return null;

    hits.push(read.hit);

    if (read.withheld !== null) withheld.push(read.withheld);
  }

  return {
    hits,
    hidden: reading.hidden,
    unattributed: reading.unattributed,
    withheld,
    // The coverage is forwarded unchanged: it is the host's account of which
    // agents answered, and the page draws it verbatim so a partial answer is
    // never presented as the whole one.
    ...(reading.coverage === undefined ? {} : { coverage: reading.coverage }),
  };
}

/**
 * Classify one route failure in the page's terms.
 *
 * Two codes are the engine speaking about the request: a refusal and the one
 * scope refusal the engine marks with its own token. Both keep the engine's
 * sentence and are drawn as `refused`. Every other code describes how the search
 * failed to happen -- a timeout, a dropped link, a widening the host did not
 * grant, a request this window could not make -- and stays an `error` with the
 * route's own sentence, which is where a reader learns which one it was.
 *
 * The engine's text wins when the route carried one, because it is the only copy
 * of what the engine actually said; the host's detail is used when the engine
 * wrote nothing.
 *
 * @param reply the route's failure
 * @returns the page's failure
 */
export function searchPageFailureOf(reply: {
  readonly code: MessageSearchFailureCode;
  readonly detail: string;
  readonly engineText: string | null;
}): SearchPageFailure {
  const kind: SearchPageFailureKind =
    reply.code === "refused" || reply.code === "invalid-scope" ? "refused" : "error";

  const engineText = reply.engineText;

  return {
    kind,
    message: engineText !== null && engineText.trim() !== "" ? engineText : reply.detail,
  };
}

/**
 * Classify one failure and make sure the page has a sentence to draw.
 *
 * The route always supplies a detail, but a blank one would leave the page's
 * error arm with a heading and no explanation. Only then does the host's own
 * sentence stand in; a non-blank detail is passed through untouched.
 *
 * @param reply the route's failure
 * @param fallback the host's sentence for a failure that carried no text
 * @returns the page's failure
 */
function failureWithText(
  reply: {
    readonly code: MessageSearchFailureCode;
    readonly detail: string;
    readonly engineText: string | null;
  },
  fallback: string,
): SearchPageFailure {
  const failure = searchPageFailureOf(reply);

  return failure.message.trim() === "" ? { kind: failure.kind, message: fallback } : failure;
}

/* ------------------------------------------------------------------------- */
/* The controller                                                            */
/* ------------------------------------------------------------------------- */

/** What the controller needs from the host around it. */
export interface SearchPageControllerOptions {
  /** The renderer's message-search transport. */
  readonly transport: MessageSearchTransport;
  /**
   * The claim the pane's own bind issued, or `null` when it holds none.
   *
   * Read on every attempt: a re-bind between two searches is a different claim,
   * and the main process would refuse a stale one.
   */
  readonly claimOf: () => MessageSearchClaim | null;
  /** The data plane's visible-text projection, passed in by the host. */
  readonly snippetOf: (raw: unknown) => MessageSearchSnippet;
  /**
   * Whether the reader explicitly asked to search every agent.
   *
   * Omitted means this pane's agent only. Only the host can answer this, because
   * only the host knows what the reader did.
   */
  readonly allAgents?: boolean;
  /** The sentences this module needs from the host's catalogue. */
  readonly copy: SearchPageContainerCopy;
  /**
   * Open the conversation one result belongs to, at the message the result names.
   *
   * Omitted means this pane has nowhere to open a hit: the body then draws no
   * per-row focus stop and no open hint. The hit arrives with its triple
   * untouched, so the host navigates with exactly the identifiers the engine
   * reported rather than a scope this layer rebuilt.
   *
   * The answer is a value because opening is a read and then a navigation: the
   * message has to be found in the conversation before the pane is moved, and a
   * message that is gone has to be said rather than drawn as an empty pane. A
   * host with nothing to report may answer nothing, which is the plain
   * navigation this prop performed before the answer existed.
   */
  readonly onOpenHit?: (
    hit: SearchPageHit,
  ) => SearchHitOpenOutcome | Promise<SearchHitOpenOutcome> | void;
}

/** The state and actions a host mounts the shared body with. */
export interface SearchPageController {
  /** What the page is doing. */
  readonly state: SearchPageContainerState;
  /** Run one search the body submitted. */
  readonly search: (request: SearchPageRequest) => void;
  /** Retry the last search, only while the page is failed. */
  readonly retry: (() => void) | undefined;
  /**
   * Drop the reading on screen and return to the idle state.
   *
   * Called when the applied scope changed: rows produced under the previous
   * scope no longer describe the one the page now states, and leaving them
   * painted would read as results for the new agents.
   */
  readonly reset: () => void;
}

/**
 * Hold one search page's state and drive the transport.
 *
 * An attempt is identified by a number that every newer search or retry replaces,
 * so an answer that arrives after another search started -- or after the page
 * unmounted -- is dropped rather than painted over a state it does not describe.
 * A search is one attempt and never an automatic second one: a silent retry would
 * be a second scan the reader did not ask for.
 *
 * @param options the transport, the pane facts and the host's copy
 * @returns the state, the search action and the retry
 */
export function useSearchPageController(
  options: SearchPageControllerOptions,
): SearchPageController {
  const { allAgents = false, claimOf, copy, snippetOf, transport } = options;

  const [state, setState] = useState<SearchPageContainerState>({ kind: "idle" });

  /** The attempt currently allowed to settle the state. */
  const attemptRef = useRef(0);
  /** The request a retry repeats, or `null` before the first search. */
  const lastRequestRef = useRef<SearchPageRequest | null>(null);
  /** Whether the controller is still mounted. */
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;

    return () => {
      aliveRef.current = false;
    };
  }, []);

  const search = useCallback(
    (request: SearchPageRequest): void => {
      const attempt = attemptRef.current + 1;
      attemptRef.current = attempt;
      lastRequestRef.current = request;

      const claim = claimOf();

      if (claim === null) {
        // The route would answer `not-claimed` before it could search. Saying so
        // here is the same answer without a round trip, and it stays the page's
        // error arm rather than a state this module invented.
        setState({
          kind: "failed",
          failure: { kind: "error", message: copy.noClaim },
        });

        return;
      }

      // The widening travels only while the host says the reader asked for it.
      // `request.allAgents` is the body echoing that same value back, so both
      // have to be true; a body that ever echoed something else would still not
      // widen a search the host never offered.
      const widen = request.allAgents === true && allAgents;

      // A date bound travels only while the reader stated one. The channel's
      // request distinguishes an absent bound from an empty string, and the
      // engine drops a malformed frame instead of answering it, so a blank
      // field must never be sent as `""`.
      const dates = {
        ...(request.startDate === undefined ? {} : { start_date: request.startDate }),
        ...(request.endDate === undefined ? {} : { end_date: request.endDate }),
      };

      setState({ kind: "loading", query: request.query });

      void (async (): Promise<void> => {
        try {
          const reply = await transport.search({
            query: request.query,
            ...dates,
            ...(widen ? { all_agents: true } : {}),
            claim,
          });

          if (!aliveRef.current || attemptRef.current !== attempt) return;

          if (!reply.ok) {
            setState({ kind: "failed", failure: failureWithText(reply, copy.answerUnusable) });

            return;
          }

          const reading = mapMessageSearchReading(reply.reading, snippetOf);

          if (reading === null) {
            setState({
              kind: "failed",
              failure: { kind: "error", message: copy.answerUnusable },
            });

            return;
          }

          setState({ kind: "results", reading });
        } catch {
          if (!aliveRef.current || attemptRef.current !== attempt) return;

          setState({
            kind: "failed",
            failure: { kind: "error", message: copy.answerUnusable },
          });
        }
      })();
    },
    [allAgents, claimOf, copy.answerUnusable, copy.noClaim, snippetOf, transport],
  );

  const retryAttempt = useCallback((): void => {
    const last = lastRequestRef.current;

    if (last !== null) search(last);
  }, [search]);

  const reset = useCallback((): void => {
    // A newer attempt number makes any in-flight answer drop itself when it
    // arrives, so a reading from the previous scope cannot repaint over the
    // state this call just cleared.
    attemptRef.current += 1;
    lastRequestRef.current = null;
    setState({ kind: "idle" });
  }, []);

  return {
    state,
    search,
    // The body draws the retry inside its failed arm, and there is nothing to
    // repeat before the first search, so the host is handed the action only
    // where the page can offer it.
    retry: state.kind === "failed" ? retryAttempt : undefined,
    reset,
  };
}

/* ------------------------------------------------------------------------- */
/* The page                                                                  */
/* ------------------------------------------------------------------------- */

/** Props of {@link SearchPageContainer}. */
export interface SearchPageContainerProps extends SearchPageControllerOptions {
  /** The injected translator the shared body draws its sentences with. */
  readonly t: SearchTranslate;
}

/**
 * Draw the shared search page for one desktop pane.
 *
 * The body is handed the page's own state type, so the container's extra
 * `withheld` note cannot leak into what the page draws; a caller that needs it
 * reads it from the result of {@link mapMessageSearchReading}.
 *
 * @param props the translator, the transport, the pane facts and the host's copy
 * @returns the page body
 */
export function SearchPageContainer(props: SearchPageContainerProps): ReactElement {
  const controller = useSearchPageController(props);
  const state: SearchPageState = controller.state;
  const { onOpenHit } = props;
  const [openNotice, setOpenNotice] = useState<SearchHitOpenNoticeState>(null);

  /** The activation currently allowed to settle the notice. */
  const openAttempt = useRef(0);
  /** Whether the page is still mounted. */
  const alive = useRef(true);

  /** The restricted-set control's view, as this host has served it so far. */
  const [choices, setChoices] = useState<SearchPageAgentChoices>({
    status: "idle",
    agents: [],
    selected: [],
    message: null,
  });

  /** The listing or choice currently allowed to settle the control's view. */
  const choicesAttempt = useRef(0);

  const unavailableText = props.copy.widenUnavailable ?? props.copy.answerUnusable;
  const { claimOf, copy, transport } = props;

  useEffect(() => {
    alive.current = true;

    return () => {
      alive.current = false;
    };
  }, []);

  /**
   * Ask the host which agents this window may search instead of its own.
   *
   * The rows are the host's; this page only draws them. A listing that cannot
   * be produced becomes the control's own unavailable state with the host's
   * sentence, never an empty list that reads as "this home has no agents".
   */
  const loadAgents = useCallback((): void => {
    const claim = claimOf();

    if (claim === null) {
      setChoices({ status: "unavailable", agents: [], selected: [], message: unavailableText });

      return;
    }

    const attempt = choicesAttempt.current + 1;
    choicesAttempt.current = attempt;
    setChoices((previous) => ({ ...previous, status: "loading", message: null }));

    void (async (): Promise<void> => {
      const reply = await transport.listScopeAgents(claim);

      if (!alive.current || choicesAttempt.current !== attempt) return;

      if (!reply.ok) {
        setChoices({ status: "unavailable", agents: [], selected: [], message: reply.message });

        return;
      }

      setChoices({
        status: "listed",
        agents: reply.agents,
        selected: reply.selected,
        message: null,
      });
    })();
  }, [claimOf, transport, unavailableText]);

  /**
   * Ask the host to apply the reader's whole selection.
   *
   * It is a request: the host names every covered agent in its own confirmation
   * and answers whether anything moved. Only a change drops the reading on
   * screen, because rows produced under the previous scope do not describe the
   * agents the page would now state.
   */
  const chooseAgents = useCallback(
    (agentIds: readonly string[]): void => {
      const claim = claimOf();

      if (claim === null) {
        setChoices((previous) => ({ ...previous, message: unavailableText }));

        return;
      }

      const attempt = choicesAttempt.current + 1;
      choicesAttempt.current = attempt;

      void (async (): Promise<void> => {
        const reply = await transport.chooseScopeAgents(claim, agentIds);

        if (!alive.current || choicesAttempt.current !== attempt) return;

        if (!reply.ok) {
          setChoices((previous) => ({ ...previous, message: reply.message }));

          return;
        }

        setChoices((previous) => ({
          ...previous,
          selected: reply.selected,
          message: reply.message,
        }));

        if (reply.changed) controller.reset();
      })();
    },
    [claimOf, controller, transport, unavailableText],
  );

  // One activation at a time: a newer press replaces the one in flight, and the
  // replaced answer must not paint a notice over the request the reader made
  // after it. The same number is the pane's own guard -- a late answer arriving
  // after the page unmounted has nobody left to move.
  const open = useCallback(
    (hit: SearchPageHit): void => {
      if (onOpenHit === undefined) return;

      const attempt = openAttempt.current + 1;
      openAttempt.current = attempt;
      setOpenNotice({ kind: "pending" });

      void (async (): Promise<void> => {
        const claim = claimOf();
        let refusal: string | null = null;

        if (claim === null) {
          refusal = copy.noClaim;
        } else {
          // The host re-checks the applied set, the row's triple and the engine
          // it was produced under. Opening without that answer would let a row
          // from another agent's scope move the reader somewhere they did not
          // choose.
          try {
            const verdict = await transport.verifyOpen(claim, {
              agentId: hit.agentId,
              conversationId: hit.conversationId,
              messageId: hit.messageId,
            });

            if (!verdict.ok) refusal = verdict.message;
          } catch {
            refusal = copy.openUnreadable;
          }
        }

        if (!alive.current || openAttempt.current !== attempt) return;

        if (refusal !== null) {
          setOpenNotice({ kind: "failed", detail: refusal });

          return;
        }

        let outcome: SearchHitOpenOutcome | null = null;

        try {
          outcome = (await onOpenHit(hit)) ?? null;
        } catch {
          outcome = { status: "unreadable", detail: null };
        }

        if (!alive.current || openAttempt.current !== attempt) return;

        // A plain navigation (a host that answers nothing) and an answer about a
        // pane that moved on both leave the page as it was: there is nothing the
        // reader could act on, and the conversation pane's own state is the
        // answer.
        if (outcome === null || outcome.status === "opened" || outcome.status === "stale") {
          setOpenNotice(null);

          return;
        }

        setOpenNotice(
          outcome.status === "missing"
            ? { kind: "missing" }
            : { kind: "failed", detail: outcome.detail },
        );
      })();
    },
    [claimOf, copy, onOpenHit, transport],
  );

  const dismiss = useCallback(() => setOpenNotice(null), []);

  // `exactOptionalPropertyTypes` makes an explicit `undefined` different from an
  // absent member, and the body draws the retry button only when the member is
  // absent: a handler it cannot offer must not be passed at all.
  const body: SearchPageBodyProps = {
    t: props.t,
    state,
    allAgents: props.allAgents === true,
    agentChoices: choices,
    onLoadAgents: loadAgents,
    onChooseAgents: chooseAgents,
    onSearch: controller.search,
    ...(controller.retry === undefined ? {} : { onRetry: controller.retry }),
    ...(onOpenHit === undefined ? {} : { onOpenHit: open }),
  };

  return (
    <>
      <SearchHitOpenNotice
        state={openNotice}
        copy={{
          pending: props.copy.openPending,
          missing: props.copy.openMissing,
          unreadable: props.copy.openUnreadable,
        }}
        onDismiss={dismiss}
      />
      <SearchPageBody {...body} />
    </>
  );
}
