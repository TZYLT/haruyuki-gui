/**
 * The desktop's topic page container: one pane's list, preview and write state.
 *
 * ## Why this is a hook and not the page
 *
 * The shared topic page body is not part of the renderer package's public entry
 * yet -- that layer exports the divider, and a shell may not reach into another
 * package's source path -- so the shell can own the state behind that page before
 * it can mount it. This module is that state: it drives the one topic transport
 * the shell has and returns the props a host hands to the body once the body is
 * reachable. The view shapes and the answer mapping live in
 * `./topic-page-state.ts`, which this module re-exports, so a host still has one
 * import.
 *
 * ## Why the claim is not here
 *
 * The transport is built by the pane's bind and carries the verified claim, so a
 * page action cannot name an agent or a conversation of its own. The scope prop is
 * the host's fact -- the pair the pane bound, plus the generation that makes a
 * re-bind a different fact -- and this module only passes it through and uses it
 * to recognise an answer that belongs to a pane the reader has left.
 *
 * ## What this module refuses to guess
 *
 * - `readOnly` is the host's fact, repeated here unchanged. A hidden conversation
 *   and a policy refusal look the same to this layer, and deciding which one
 *   happened is not its job.
 * - The export control exists only when there is something behind it: a host save
 *   sink, or a preview port that can export. A button that produces no file is a
 *   promise the surface cannot keep.
 * - The export is asked for by the address of the preview on screen, never by a
 *   string this window holds: the main process rebuilds the span again for the
 *   verified claim and writes that assembly.
 * - A pane with no conversation has no write action: the page then says so rather
 *   than drawing a form that could not address anything.
 * - An answer that arrives after the pane or the shape moved is discarded, not
 *   painted. The route already refuses a moved claim as `stale`; this module also
 *   guards locally, because the host can change its scope without a reply.
 */

import { useCallback, useEffect, useRef, useState } from "react";

import type { TopicListMode } from "./topic-transport.js";
import { useDesktopTopicJump } from "./topic-page-jump.js";
import { notifyTopicBoundariesChanged } from "./topics.js";
import {
  canReadTopics,
  checkTopicPageMarkTitle,
  topicPageMarkReceiptOf,
  topicPageReadingOf,
  topicPageScopeKey,
  topicPageShowOf,
  topicPageFailureOf,
  type TopicExportTransportReceipt,
  type TopicPageContainerOptions,
  type TopicPageContainerProps,
  type TopicPageListState,
  type TopicPageMarkControls,
  type TopicPageMarkRequest,
  type TopicPageMarkState,
  type TopicPageShowControls,
  type TopicPageShowRequest,
  type TopicPageShowState,
} from "./topic-page-state.js";

export {
  canReadTopics,
  checkTopicPageMarkTitle,
  TOPIC_PAGE_DEGRADATION_REASONS,
  TOPIC_PAGE_MARK_TITLE_MAX,
  topicPageFailureOf,
  topicPageMarkReceiptOf,
  topicPageReadingOf,
  topicPageScopeKey,
  topicPageShowOf,
} from "./topic-page-state.js";
export type {
  TopicPageAllMarkerView,
  TopicPageAllReading,
  TopicPageAuthor,
  TopicPageBlockView,
  TopicPageBlocksReading,
  TopicPageContainerOptions,
  TopicPageContainerProps,
  TopicPageContextReading,
  TopicPageDegradation,
  TopicPageDegradationReason,
  TopicPageFailure,
  TopicPageListReading,
  TopicPageListState,
  TopicPageMarkControls,
  TopicPageMarkRequest,
  TopicPageMarkState,
  TopicPageMarkerView,
  TopicPageScope,
  TopicPageShowControls,
  TopicPageShowRequest,
  TopicPageShowState,
  TopicPageShowTarget,
  TopicPageShowView,
  TopicExportTransportReceipt,
  TopicExportTransportReply,
  TopicPageUnreadableConversation,
  TopicShowTransport,
  TopicShowTransportReply,
  TopicShowTransportRequest,
} from "./topic-page-state.js";

/* ------------------------------------------------------------------------- */
/* The container                                                             */
/* ------------------------------------------------------------------------- */

/** One answer this module could not carry: the port threw instead of settling. */
const TRANSPORT_THREW = "The topic channel failed to carry the request.";

/** The sentence for a list answer that cannot be drawn. */
const UNREADABLE_LIST = "The topic list answer could not be read.";

/** The sentence for a preview answer that cannot be drawn. */
const UNREADABLE_SHOW = "The topic preview answer could not be read.";

/** The sentence for a write answer whose receipt cannot be drawn. */
const UNREADABLE_RECEIPT = "The marker receipt could not be read.";

/** Two strings that cannot collide, so a list key is one comparable value. */
const KEY_SEPARATOR = "\u0000";

/** The state one mounted page owns, tagged with the fact each part belongs to. */
interface ContainerState {
  /** The list key `list` was read for. */
  readonly listKey: string;
  readonly list: TopicPageListState;
  /** The scope key `show` was read for. */
  readonly showKey: string;
  readonly show: TopicPageShowState;
  /** The scope key `mark` was written under. */
  readonly markKey: string;
  readonly mark: TopicPageMarkState;
  /** The last finished export, kept so a test and a later surface can see it. */
  readonly exportReceipt: TopicExportTransportReceipt | null;
}

/** The state before any answer exists. */
const INITIAL_STATE: ContainerState = {
  listKey: "",
  list: { kind: "idle" },
  showKey: "",
  show: { kind: "idle" },
  markKey: "",
  mark: { kind: "idle" },
  exportReceipt: null,
};

/** What one port call settled to: the answer, or the port broke its contract. */
type Settled<T> = { readonly ok: true; readonly value: T } | { readonly ok: false };

/**
 * Call one injected port and turn a throw, synchronous or not, into a value.
 *
 * @param call the port call
 * @returns the answer, or `{ok:false}` when the port threw
 */
async function settled<T>(call: () => Promise<T>): Promise<Settled<T>> {
  try {
    return { ok: true, value: await call() };
  } catch {
    return { ok: false };
  }
}

/**
 * Drive the topic page's data plane for one pane.
 *
 * The hook owns the mode, the three answers and the guards that keep an answer
 * from outliving the fact it was asked for. It sends nothing on mount without a
 * readable scope, and nothing after a scope or mode change until the new read
 * is in flight.
 *
 * @param options the transport, the host's scope and facts, and the optional ports
 * @returns the props a host mounts the shared page body with
 */
export function useTopicPageContainer(options: TopicPageContainerOptions): TopicPageContainerProps {
  const {
    transport,
    scope,
    maxConversations,
    show: showPort,
    save,
    readOnly,
    readOnlyReason,
  } = options;

  const [mode, setMode] = useState<TopicListMode>(options.initialMode ?? "blocks");
  const [container, setContainer] = useState<ContainerState>(INITIAL_STATE);
  const [reloadToken, setReloadToken] = useState(0);

  const scopeKey = topicPageScopeKey(scope);

  // The jump control exists only while the page has an agent to open under; the
  // shell's own opener does the rest. It is built here so the page body is handed
  // one more host fact and no second navigation route.
  const jump = useDesktopTopicJump({ agentId: scope.agentId, enabled: true });
  const listKey = `${scopeKey}${KEY_SEPARATOR}${mode}`;
  const readable = canReadTopics(scope, mode);
  const scopeConversationId = scope.conversationId;

  // The live fact, read from an answer's continuation: a reply can settle after
  // the host changed scope without a state update being involved, so the guard
  // compares against what the latest render says rather than a closed-over copy.
  const liveRef = useRef({ scopeKey, listKey });
  liveRef.current = { scopeKey, listKey };

  const listSeq = useRef(0);
  const showSeq = useRef(0);
  const markSeq = useRef(0);

  // The preview on screen, as the address the export asks for. Cleared when the
  // preview is dismissed, so an export can never write a span the reader closed.
  const shownRef = useRef<{ readonly conversationId: string; readonly selector: string } | null>(
    null,
  );

  useEffect(() => {
    if (!readable) return undefined;

    const seq = ++listSeq.current;
    const requested = listKey;
    const request = {
      mode,
      ...(mode === "all" && maxConversations !== undefined ? { maxConversations } : {}),
    };

    /**
     * Paint an answer only when the fact it was asked for is still on screen.
     *
     * @param next the state the answer settled to
     */
    const apply = (next: TopicPageListState): void => {
      if (listSeq.current !== seq || liveRef.current.listKey !== requested) return;

      setContainer((previous) => ({ ...previous, listKey: requested, list: next }));
    };

    void settled(() => transport.list(request)).then((answer) => {
      if (!answer.ok) {
        apply({ kind: "failure", failure: { kind: "failed", message: TRANSPORT_THREW } });
        return;
      }

      const reply = answer.value;

      if (!reply.ok) {
        // A `stale` answer is a classification like the rest: the reading is
        // discarded, and the sentence says why rather than leaving the page
        // loading forever. The local guard above is what keeps an answer from
        // an earlier scope off this pane; this arm is the route's own report.
        apply({ kind: "failure", failure: topicPageFailureOf(reply) });
        return;
      }

      const reading = topicPageReadingOf(mode, reply.reading);

      apply(
        reading === null
          ? { kind: "failure", failure: { kind: "failed", message: UNREADABLE_LIST } }
          : { kind: "ready", reading },
      );
    });

    return () => {
      if (listSeq.current === seq) listSeq.current += 1;
    };
  }, [listKey, mode, readable, reloadToken, transport, maxConversations]);

  /** Read the current shape again, from a clean loading arm. */
  const onRetryList = useCallback((): void => {
    setContainer((previous) => ({
      ...previous,
      listKey,
      list: readable ? { kind: "loading" } : { kind: "idle" },
    }));
    setReloadToken((token) => token + 1);
  }, [listKey, readable]);

  /**
   * Check and send one marker.
   *
   * A read-only fact or a missing conversation stops the write before the
   * transport: the page draws no form in either case, and a programmatic submit
   * must not become the one path that bypasses that.
   *
   * @param request the title the page's form validated
   */
  const submitMark = useCallback(
    (request: TopicPageMarkRequest): void => {
      if (readOnly === true || scopeConversationId === null) return;

      const checked = checkTopicPageMarkTitle(request.title);

      if (!checked.ok) {
        setContainer((previous) => ({
          ...previous,
          markKey: scopeKey,
          mark: { kind: "failed", message: checked.message },
        }));

        return;
      }

      const seq = ++markSeq.current;

      setContainer((previous) => ({
        ...previous,
        markKey: scopeKey,
        mark: { kind: "saving" },
      }));

      /**
       * Paint a write outcome only while the same pane is still on screen.
       *
       * @param next the state the write settled to
       */
      const apply = (next: TopicPageMarkState): void => {
        if (markSeq.current !== seq || liveRef.current.scopeKey !== scopeKey) return;

        setContainer((previous) => ({ ...previous, markKey: scopeKey, mark: next }));
      };

      void settled(() => transport.mark({ title: checked.title })).then((answer) => {
        if (!answer.ok) {
          apply({ kind: "failed", message: TRANSPORT_THREW });
          return;
        }

        const reply = answer.value;

        if (!reply.ok) {
          // The engine's own words are the refusal a hidden conversation gives,
          // so they travel as the message rather than a summary of them.
          const message = reply.engineText ?? reply.detail;

          apply(
            reply.code === "refused" ? { kind: "refused", message } : { kind: "failed", message },
          );
          return;
        }

        const receipt = topicPageMarkReceiptOf(reply.receipt);

        if (receipt !== null) {
          notifyTopicBoundariesChanged(scopeConversationId);
        }

        apply(
          receipt === null
            ? { kind: "failed", message: UNREADABLE_RECEIPT }
            : {
                kind: "written",
                markerId: receipt.markerId,
                turnsSincePrevious: receipt.turnsSincePrevious,
              },
        );
      });
    },
    [readOnly, scopeConversationId, scopeKey, transport],
  );

  /**
   * Ask the host to rebuild one marker's text.
   *
   * The conversation comes from the row the reader pressed, because an
   * agent-wide row belongs to its own conversation and not necessarily to the
   * pane's; the port still attributes the request to the pane's claim.
   *
   * @param request the marker the page addressed
   */
  const openShow = useCallback(
    (request: TopicPageShowRequest): void => {
      if (showPort === undefined) return;

      const conversationId =
        request.conversationId === "" ? scopeConversationId : request.conversationId;

      if (conversationId === null || request.selector.trim() === "") return;

      const seq = ++showSeq.current;

      shownRef.current = null;
      setContainer((previous) => ({ ...previous, showKey: scopeKey, show: { kind: "loading" } }));

      /**
       * Paint a preview only while the same scope is still on screen.
       *
       * @param next the state the preview settled to
       */
      const apply = (next: TopicPageShowState): void => {
        if (showSeq.current !== seq || liveRef.current.scopeKey !== scopeKey) return;

        setContainer((previous) => ({ ...previous, showKey: scopeKey, show: next }));
      };

      void settled(() =>
        showPort.show({
          conversationId,
          selector: request.selector,
          ...(request.full === true ? { full: true } : {}),
        }),
      ).then((answer) => {
        if (!answer.ok) {
          apply({ kind: "failure", failure: { kind: "failed", message: TRANSPORT_THREW } });
          return;
        }

        const reply = answer.value;

        if (!reply.ok) {
          apply({ kind: "failure", failure: topicPageFailureOf(reply) });
          return;
        }

        const reading = topicPageShowOf(reply.reading);

        if (reading === null) {
          apply({ kind: "failure", failure: { kind: "failed", message: UNREADABLE_SHOW } });

          return;
        }

        shownRef.current = { conversationId, selector: request.selector };
        apply({ kind: "ready", reading });
      });
    },
    [showPort, scopeConversationId, scopeKey],
  );

  /**
   * Ask the host to write the preview on screen to a file.
   *
   * The address comes from the preview that is drawn, not from the argument the
   * page's export control passes: the control hands over the complete text it
   * was given, and a renderer string must never become a file's content. A
   * cancellation is not a failure -- it wrote nothing and the preview stays --
   * while a real write failure replaces the preview with the host's sentence.
   */
  const exportShown = useCallback((): void => {
    const exportPort = showPort?.export;
    const address = shownRef.current;

    if (exportPort === undefined || address === null) return;

    void settled(() => exportPort(address)).then((answer) => {
      if (!answer.ok) {
        setContainer((previous) => ({
          ...previous,
          showKey: scopeKey,
          show: { kind: "failure", failure: { kind: "failed", message: TRANSPORT_THREW } },
        }));

        return;
      }

      const reply = answer.value;

      if (!reply.ok) {
        // A cancelled export wrote nothing; keeping the preview is the honest
        // outcome. Any other refusal is the host's sentence about a real write.
        if (reply.code === "cancelled") return;

        setContainer((previous) => ({
          ...previous,
          showKey: scopeKey,
          show: {
            kind: "failure",
            failure: {
              kind: reply.code === "refused" ? "refused" : "failed",
              message: reply.engineText ?? reply.detail,
            },
          },
        }));

        return;
      }

      // The file is written and the host has already named it in its own dialogs;
      // the receipt is what this window would show if the page had a slot for it.
      setContainer((previous) => ({
        ...previous,
        exportReceipt: reply.receipt,
      }));
    });
  }, [showPort, scopeKey]);

  /** Dismiss the preview; a late answer for it is discarded. */
  const closeShow = useCallback((): void => {
    showSeq.current += 1;
    shownRef.current = null;
    setContainer((previous) => ({ ...previous, showKey: scopeKey, show: { kind: "idle" } }));
  }, [scopeKey]);

  const list: TopicPageListState =
    container.listKey === listKey
      ? container.list
      : readable
        ? { kind: "loading" }
        : { kind: "idle" };

  const showState: TopicPageShowState =
    container.showKey === scopeKey ? container.show : { kind: "idle" };

  const markState: TopicPageMarkState =
    container.markKey === scopeKey ? container.mark : { kind: "idle" };

  // The export control exists exactly when something can write: an explicit host
  // save sink, or the preview port's own export operation.
  const exportText: ((completeText: string) => void) | undefined =
    save ??
    (showPort?.export === undefined || showState.kind !== "ready"
      ? undefined
      : () => exportShown());

  const show: TopicPageShowControls | undefined =
    showPort === undefined
      ? undefined
      : {
          state: showState,
          open: openShow,
          close: closeShow,
          ...(exportText === undefined ? {} : { exportText }),
        };

  // A marker belongs to a conversation, so a pane with no conversation has no
  // write action at all -- the page then says so instead of drawing a form that
  // could not address anything.
  const mark: TopicPageMarkControls | undefined =
    scopeConversationId === null ? undefined : { state: markState, submit: submitMark };

  return {
    mode,
    onSelectMode: setMode,
    list,
    onRetryList,
    readOnly: readOnly === true,
    ...(readOnlyReason === undefined ? {} : { readOnlyReason }),
    ...(show === undefined ? {} : { show }),
    ...(mark === undefined ? {} : { mark }),
    ...(jump === undefined ? {} : { jump }),
  };
}
