/**
 * The concurrent-work page's host direction: one document's queue and run list.
 *
 * ## What this module owns
 *
 * The shared body in `packages/ui/src/page/concurrency` draws two readings and
 * three verbs. Its panel container (`../webview/concurrency-page-transport.ts`)
 * posts one request frame per call and applies the answers and updates it is
 * handed. This module is the host end: it owns the three subscriptions the
 * readings come from, the one command the page may send, the read-only
 * transcript route, and the frame vocabulary in between.
 *
 * ## Why the readings are subscriptions and the verbs are requests
 *
 * A queue moves because an engine turn ended, not because a reader asked, and a
 * run list moves for the same reason. Reading them per request would leave the
 * page drawing a measured answer from a moment that has passed, and its contract
 * says the list on screen is the engine's current list -- it starts no timer. So
 * the link subscribes once per confirmed pair on three selectors the core pushes
 * (`entity.queue`, `entity.subagents`, `view.subagentTree`), and posts the two
 * readings again whenever one of them moves. A read request is still answered:
 * it is how the page asks for what this link already holds, and it is what makes
 * the first answer arrive even when the subscription was opened before the
 * document was listening.
 *
 * ## Why the subscriptions use ids of the link's own
 *
 * The child keys one subscription per instance id, and the panel document's own
 * store already subscribes under its ids. Sharing one would make the two replace
 * each other's answers. These ids belong to one document's link and are released
 * with it, so a closed panel leaves no subscription behind.
 *
 * ## Why an answer names the pair it was produced for
 *
 * The panel can move to another conversation while a removal or a transcript
 * read is in flight. An answer produced for the conversation the reader has left
 * says nothing about the one now on screen, so it is dropped here -- the document
 * drops it too -- and the binding is restated so it can read again. The readings
 * themselves do not need that rule: they are filed under the pair in the frame,
 * and the document applies an update only when it names the pair it draws.
 *
 * ## Why the departures get their own direction
 *
 * The reason a queued row left is a transition, and the engine states it in the
 * `removed` list of the queue frame that follows a removal. The core store
 * forwards that reading through a sink, the child emits it as one control frame,
 * and this module forwards it to the document. The document attaches it to the
 * removal outcome it is about to draw, or draws the neutral sentence when the
 * frame has not arrived -- the removal receipt itself carries no reason at all.
 */

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { sessionRequestFrame } from "../shared/session-request.js";
import {
  QUEUE_DEPARTURES_SELECTOR,
  readQueueDepartureReading,
} from "../shared/queue-departures.js";
import type { FramePort } from "./command-path.js";
import {
  CONCURRENCY_PAGE_ANSWER_KIND,
  CONCURRENCY_PAGE_BINDING_KIND,
  CONCURRENCY_PAGE_DEPARTURES_KIND,
  CONCURRENCY_PAGE_UPDATE_KIND,
  readConversationParam,
  readConcurrencyPageRequest,
  readSessionViewPayload,
  type ConcurrencyPageAnswerMessage,
  type ConcurrencyPageAnswerValue,
  type ConcurrencyPageBindingMessage,
  type ConcurrencyPageBindingStamp,
  type ConcurrencyPageDeparturesMessage,
  type ConcurrencyPageRead,
  type ConcurrencyPageReadings,
  type ConcurrencyPageResult,
  type ConcurrencyPageUpdateMessage,
} from "./concurrency-page-messages.js";
import {
  createQueueRemove,
  createTranscriptRead,
  queueReadingOf,
  subagentReadingOf,
  subagentRecordsOf,
  type SubagentRecord,
} from "./concurrency-page-port.js";
import type { TrustedBinding } from "./command-path.js";
import type { CoreFrame } from "../core/ipc.js";

/* ------------------------------------------------------------------------- */
/* The host's sentences                                                      */
/* ------------------------------------------------------------------------- */

/** A read that arrived before the panel had a confirmed conversation. */
const NO_BINDING_READ = "The concurrent work has no confirmed conversation to read.";

/** A write that arrived before the panel had a confirmed conversation. */
const NO_BINDING_WRITE = "The concurrent work has no confirmed conversation to write to.";

/** A frame whose request id was readable but whose action named nothing usable. */
const UNREADABLE_REQUEST = "The concurrent-work request could not be read.";

/** A transcript asked for a run the host is no longer listing. */
const RUN_NOT_LISTED = "That run is no longer listed, so its transcript cannot be read.";

/* ------------------------------------------------------------------------- */
/* The selectors this link subscribes to                                     */
/* ------------------------------------------------------------------------- */

/** The conversation's queue, as one entity row. */
const QUEUE_SELECTOR = "entity.queue";

/** The flat engine run list: the labels, and the pair a transcript read needs. */
const RUNS_SELECTOR = "entity.subagents";

/** The same runs nested by parent: the order and depth the list draws. */
const TREE_SELECTOR = "view.subagentTree";

/* ------------------------------------------------------------------------- */
/* Deps and handle                                                           */
/* ------------------------------------------------------------------------- */

/** What one concurrent-work page link is built from. */
export interface ConcurrencyPageLinkDeps {
  /** Post one message to this panel's document. */
  readonly post: (message: unknown) => void;
  /** Send one command to the child that hosts the engine. */
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
  /** The conversation the host confirmed for this panel, or `null` before one. */
  readonly binding: () => TrustedBinding | null;
  /** Observe the conversation feed's settlements, when this page has one. */
  readonly onBindingChange?: (listener: () => void) => () => void;
  /**
   * Carry one session request to the child.
   *
   * @returns whether the child was there to receive it
   */
  readonly sessionRequest: (payload: string) => boolean;
  /** The link's shared frame subscription, taken before the child starts. */
  readonly frames: Pick<FramePort, "onFrame">;
  /**
   * Observe the child's phases, when the window can report them.
   *
   * A restarted child has an empty subscription table, so the three selectors
   * this page reads have to be said again to it. The transition into `ready` is
   * that moment; a repeated report of the same phase is not a new child.
   */
  readonly onStatus?: (listener: (status: { readonly phase: string }) => void) => () => void;
  /** Diagnostic sink: codes and ids, never a queue text or a run's output. */
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
}

/** The directions one concurrent-work page needs, with the panel's lifetime. */
export interface ConcurrencyPageLink {
  /** Take one raw message from the document. */
  receive(raw: unknown): void;
  /** State the pair the host has now, or that it has none. */
  publishBinding(): void;
  /** Stop listening, release the subscriptions. Idempotent. */
  dispose(): void;
}

/**
 * Build the host half of one concurrent-work page.
 *
 * @param deps the panel channel, the child's request and frame routes, the
 *   confirmed pair and its settlements
 * @returns the directions the page link drives and releases
 */
export function createConcurrencyPageLink(deps: ConcurrencyPageLinkDeps): ConcurrencyPageLink {
  /** `true` after disposal, so a late answer posts into a released panel. */
  let closed = false;

  /** The instance ids this link's three subscriptions are filed under. */
  const instanceIds = {
    queue: "concurrency-page:queue",
    runs: "concurrency-page:runs",
    tree: "concurrency-page:tree",
  } as const;

  /** The pair the subscriptions currently name, as a comparable key. */
  let subscribedKey: string | null = null;

  /**
   * The readings last measured, or `null` before the first frame of each.
   *
   * Kept as the finished objects rather than as raw values so a frame that does
   * not move the thing it names does not post an update: the comparison is one
   * reference, and the document redraws only what changed.
   */
  let queueReading: ConcurrencyPageReadings["queue"] | null = null;
  let runsReading: ConcurrencyPageReadings["subagents"] | null = null;

  /** The flat run list's last raw value, or `undefined` before one arrived. */
  let runsValue: unknown = undefined;

  /** The nested view's last raw value, or `undefined` before one arrived. */
  let treeValue: unknown = undefined;

  /** The records the flat list last projected to; what a transcript reads. */
  let records: readonly SubagentRecord[] | null = null;

  /** The readings last posted, so one moved frame posts one update. */
  let posted: ConcurrencyPageReadings | null = null;

  /** The one "not measured yet" reading, shared so the comparison above holds. */
  const LOADING = { kind: "loading" } as const;

  /** How many request ids this link has minted; page-local is enough. */
  let sequence = 0;

  const removeQueuedTurn = createQueueRemove((call) => deps.invoke(call));
  const readTranscript = createTranscriptRead((call) => deps.invoke(call));

  /**
   * Post one message, without letting a released panel throw into a flow.
   *
   * @param message the message to post
   */
  function post(message: unknown): void {
    if (closed) return;

    try {
      deps.post(message);
    } catch {
      // A disposed panel is a panel with no document: the answer has nowhere to
      // go, and that is not a failure of the flow that produced it.
    }
  }

  /** @param binding one confirmed pair @returns the stamp every answer carries */
  function stampOf(binding: TrustedBinding): ConcurrencyPageBindingStamp {
    return { agentId: binding.agentId, conversationId: binding.conversationId };
  }

  /**
   * Whether the panel moved away from the pair an operation was sent for.
   *
   * @param asked the pair the operation was asked under
   * @returns whether that pair is no longer the one this panel shows
   */
  function movedSince(asked: TrustedBinding): boolean {
    const current = deps.binding();

    return (
      current === null ||
      current.agentId !== asked.agentId ||
      current.conversationId !== asked.conversationId
    );
  }

  /** @param binding one pair @returns a key that changes only when the pair does */
  function keyOf(binding: TrustedBinding): string {
    return `${binding.agentId}\u0000${binding.conversationId}`;
  }

  /**
   * The two readings as this link can draw them right now.
   *
   * A reading that has not arrived is `loading`, never an empty list: the
   * sections draw an empty list as a measurement, and this link has not measured
   * anything yet.
   *
   * @returns the readings the document applies
   */
  function readings(): ConcurrencyPageReadings {
    return {
      queue: queueReading ?? LOADING,
      subagents: runsReading ?? LOADING,
    };
  }

  /**
   * Recompose the run reading after one of its two values moved.
   *
   * The flat list is what the rows are built from; the nested view only decides
   * their order and depth. A flat list that has not arrived yet is the one case
   * with no rows to draw, and it stays `loading` until it does.
   */
  function refreshRuns(): void {
    if (runsValue === undefined) {
      records = null;
      runsReading = null;

      return;
    }

    records = subagentRecordsOf(runsValue);
    runsReading = subagentReadingOf(runsValue, treeValue);
  }

  /**
   * Post the readings when they moved, so a change is one update.
   *
   * @param next the readings to post
   */
  function publishReadings(next: ConcurrencyPageReadings): void {
    const previous = posted;

    if (
      previous !== null &&
      previous.queue === next.queue &&
      previous.subagents === next.subagents
    ) {
      return;
    }

    posted = next;

    const binding = deps.binding();

    if (binding === null) return;

    const update: ConcurrencyPageUpdateMessage = {
      kind: CONCURRENCY_PAGE_UPDATE_KIND,
      binding: stampOf(binding),
      readings: next,
    };

    post(update);
  }

  /** Recompose and post the readings after one of the three values moved. */
  function republish(): void {
    publishReadings(readings());
  }

  /**
   * Send one session frame to the child.
   *
   * @param type the request type
   * @param instanceId the subscription this frame belongs to
   * @param selector the selector it names
   * @param conversationId the conversation it is scoped to
   * @returns whether the child was there to receive it
   */
  function sendSubscription(
    type: "session.subscribe" | "session.unsubscribe",
    instanceId: string,
    selector: string,
    conversationId: string,
  ): boolean {
    sequence += 1;

    const payload = sessionRequestFrame(type, {
      instanceId,
      selector,
      params: { conversationId },
      ...(type === "session.subscribe" ? { active: true } : {}),
      reqId: `concurrency-page-${String(sequence)}`,
    });

    try {
      return deps.sessionRequest(payload);
    } catch {
      // A child handle that throws is the same fact as one that refused: the
      // request did not go, and the document's own retry is the way back.
      return false;
    }
  }

  /**
   * Subscribe the three selectors of one pair, replacing a previous pair's.
   *
   * A pair change empties the readings before the new subscriptions go out: the
   * previous conversation's queue and runs are not this one's, and a list left in
   * place draws another conversation's work under this one's heading.
   *
   * @param binding the pair the panel shows, or `null` when it has none
   */
  function ensureSubscribed(binding: TrustedBinding | null): void {
    if (binding === null || binding.conversationId === "") {
      releaseSubscriptions();

      return;
    }

    const conversationId = binding.conversationId;
    const key = keyOf(binding);

    if (key === subscribedKey) {
      // The same pair again is the same question. Re-subscribing would make the
      // core replace each entry with itself and cost three frames for nothing.
      return;
    }

    subscribedKey = key;
    queueReading = null;
    runsReading = null;
    runsValue = undefined;
    treeValue = undefined;
    records = null;
    posted = null;

    if (!sendSubscription("session.subscribe", instanceIds.queue, QUEUE_SELECTOR, conversationId)) {
      deps.log("CONCURRENCY_PAGE_SUBSCRIBE_NOT_SENT", { selector: QUEUE_SELECTOR });
    }

    if (!sendSubscription("session.subscribe", instanceIds.runs, RUNS_SELECTOR, conversationId)) {
      deps.log("CONCURRENCY_PAGE_SUBSCRIBE_NOT_SENT", { selector: RUNS_SELECTOR });
    }

    if (!sendSubscription("session.subscribe", instanceIds.tree, TREE_SELECTOR, conversationId)) {
      deps.log("CONCURRENCY_PAGE_SUBSCRIBE_NOT_SENT", { selector: TREE_SELECTOR });
    }
  }

  /**
   * Release this link's subscriptions.
   *
   * The conversation id an unsubscribe carries is the one last subscribed: the
   * child matches an instance id, and the selector and params travel so a
   * diagnostic can read what was released.
   */
  function releaseSubscriptions(): void {
    const key = subscribedKey;

    subscribedKey = null;
    queueReading = null;
    runsReading = null;
    runsValue = undefined;
    treeValue = undefined;
    records = null;
    posted = null;

    if (key === null) return;

    const conversationId = key.split("\u0000")[1] ?? "";

    sendSubscription("session.unsubscribe", instanceIds.queue, QUEUE_SELECTOR, conversationId);
    sendSubscription("session.unsubscribe", instanceIds.runs, RUNS_SELECTOR, conversationId);
    sendSubscription("session.unsubscribe", instanceIds.tree, TREE_SELECTOR, conversationId);
  }

  /**
   * State the pair the host has now, or that it has none.
   *
   * Called when the link is built, when the feed settles and after an answer is
   * dropped: a reloaded document never saw the first statement, and a page whose
   * read was refused for a missing pair has to be told when one exists.
   */
  function publishBinding(): void {
    if (closed) return;

    const binding = deps.binding();

    if (binding === null || binding.conversationId === "") {
      const message: ConcurrencyPageBindingMessage = {
        kind: CONCURRENCY_PAGE_BINDING_KIND,
        binding: null,
        reason: NO_BINDING_READ,
      };

      post(message);

      return;
    }

    post({ kind: CONCURRENCY_PAGE_BINDING_KIND, binding: stampOf(binding) });
  }

  /**
   * Post one answer, under the pair it was produced for.
   *
   * An answer whose panel has moved is dropped rather than painted under the new
   * pair; the announcement posted here is what tells the document to read again.
   *
   * @param requestId the id the document minted
   * @param asked the pair the operation ran under, or `null` when none was held
   * @param result the page's result
   */
  function answer(
    requestId: string,
    asked: TrustedBinding | null,
    result: ConcurrencyPageResult,
  ): void {
    if (closed) return;

    if (asked !== null && movedSince(asked)) {
      deps.log("CONCURRENCY_PAGE_ANSWER_DROPPED", {});

      publishBinding();

      return;
    }

    const message: ConcurrencyPageAnswerMessage = {
      kind: CONCURRENCY_PAGE_ANSWER_KIND,
      requestId,
      binding: asked === null ? null : stampOf(asked),
      result,
    };

    post(message);
  }

  /**
   * Answer one operation with a value the document can apply.
   *
   * @param requestId the id the document minted
   * @param asked the pair the operation ran under
   * @param value the value to hand over
   */
  function answerValue(
    requestId: string,
    asked: TrustedBinding | null,
    value: ConcurrencyPageAnswerValue,
  ): void {
    answer(requestId, asked, { ok: true, value });
  }

  /**
   * Answer one call with the readings this link holds.
   *
   * @param requestId the id the document minted
   * @param asked the pair the panel shows
   */
  function answerReadings(requestId: string, asked: TrustedBinding): void {
    answerValue(requestId, asked, { state: "readings", readings: readings() });
  }

  /**
   * Run one removal and answer it.
   *
   * The receipt says whether a row left. The reason it left is not here: it
   * arrives as a departure frame, and the document attaches it to the outcome it
   * draws. A row the engine no longer has is `already-gone`, which the section
   * draws as its neutral sentence rather than as a failure.
   *
   * @param requestId the id the document minted
   * @param asked the pair the removal runs under
   * @param itemId the engine's queue row id
   */
  async function runRemove(
    requestId: string,
    asked: TrustedBinding,
    itemId: string,
  ): Promise<void> {
    const outcome = await removeQueuedTurn(itemId, {
      agentId: asked.agentId,
      conversationId: asked.conversationId,
    });

    if (outcome.state === "failed") {
      answer(requestId, asked, { ok: false, failure: outcome.failure });

      return;
    }

    answerValue(requestId, asked, { state: "removal", removed: outcome.state === "removed" });
  }

  /**
   * Read one run's transcript and answer it.
   *
   * A run this link is not listing has no pair to read, and the document is told
   * that rather than handed an empty transcript: the two look different on
   * screen, and only one of them is true.
   *
   * @param requestId the id the document minted
   * @param asked the pair the read runs under
   * @param subagentId the run whose transcript is read
   */
  async function runTranscript(
    requestId: string,
    asked: TrustedBinding,
    subagentId: string,
  ): Promise<void> {
    const record = (records ?? []).find((candidate) => candidate.subagentId === subagentId);

    if (record === undefined) {
      answer(requestId, asked, {
        ok: false,
        failure: { kind: "refused", message: RUN_NOT_LISTED, engineText: null },
      });

      return;
    }

    const transcript = await readTranscript(record);

    answerValue(requestId, asked, { state: "transcript", transcript });
  }

  /**
   * Answer one readable request.
   *
   * The binding is read once, before anything is sent: a panel whose conversation
   * the host no longer vouches for is told so and no request leaves.
   *
   * @param request the request the document posted
   */
  function start(request: ConcurrencyPageRead): void {
    const current = deps.binding();
    // A pair with no conversation is no pair for this page: the queue and the
    // run list are both the conversation's, and a selector scoped to an empty id
    // answers nothing.
    const binding = current === null || current.conversationId === "" ? null : current;

    if (request.kind === "unreadable") {
      if (binding === null) {
        publishBinding();

        return;
      }

      answer(request.requestId, binding, {
        ok: false,
        failure: { kind: "refused", message: UNREADABLE_REQUEST, engineText: null },
      });

      return;
    }

    if (binding === null) {
      publishBinding();

      answer(request.requestId, null, {
        ok: false,
        failure: {
          kind: "refused",
          message: request.kind === "read" ? NO_BINDING_READ : NO_BINDING_WRITE,
          engineText: null,
        },
      });

      return;
    }

    // A read is also the document's statement that it wants the readings this
    // link subscribes for, so it is where the first subscription is opened. No
    // other request opens it: a transcript asks about a run the document can only
    // have drawn from a reading, and re-subscribing here would empty the very
    // records that reading produced.
    if (request.kind === "read") {
      ensureSubscribed(binding);
      answerReadings(request.requestId, binding);

      return;
    }

    if (request.kind === "remove") {
      void runRemove(request.requestId, binding, request.itemId);

      return;
    }

    void runTranscript(request.requestId, binding, request.subagentId);
  }

  /**
   * Apply one frame the child sent.
   *
   * Only a control frame is read: a data frame can be large, and parsing one to
   * learn it is not a view answer would be work done for nothing.
   *
   * @param frame the frame, still unparsed
   */
  function receiveFrame(frame: CoreFrame): void {
    if (closed) return;
    if (frame.channel !== "control") return;

    const view = readSessionViewPayload(frame.payload);

    if (view === null) return;

    if (view.selector === QUEUE_DEPARTURES_SELECTOR) {
      receiveDepartures(view.params, view.value);

      return;
    }

    if (view.instanceId === instanceIds.queue) {
      queueReading = queueReadingOf(view.value);
      republish();

      return;
    }

    if (view.instanceId === instanceIds.runs) {
      runsValue = view.value;
      refreshRuns();
      republish();

      return;
    }

    if (view.instanceId === instanceIds.tree) {
      treeValue = view.value;
      refreshRuns();
      republish();
    }
  }

  /**
   * Forward one departure reading the child emitted.
   *
   * A departure for another conversation is another document's news: this panel
   * draws one conversation, and a disposition filed under this one would attach
   * the wrong reason to a row the reader removed here.
   *
   * @param params the frame's parameters, which name the conversation
   * @param value the frame's value, as the core store stated it
   */
  function receiveDepartures(params: Readonly<Record<string, unknown>>, value: unknown): void {
    const reading = readQueueDepartureReading(value);

    if (reading === null) return;

    const named = readConversationParam(params) ?? reading.conversationId;
    const binding = deps.binding();

    if (binding === null || named !== binding.conversationId) return;
    if (reading.departures.length === 0) return;

    const message: ConcurrencyPageDeparturesMessage = {
      kind: CONCURRENCY_PAGE_DEPARTURES_KIND,
      conversationId: reading.conversationId,
      departures: reading.departures,
    };

    post(message);
  }

  // The frame subscription is taken before the child is started and lives with
  // the document: a frame that arrives with nothing subscribed is lost.
  const unFrame = deps.frames.onFrame(receiveFrame);

  // The settlement of the pair this panel follows, when this build can observe
  // one. A moved pair is a different conversation's queue and runs, so the
  // subscriptions are replaced and the readings emptied before the page asks.
  const unlisten = deps.onBindingChange?.(() => {
    if (closed) return;

    ensureSubscribed(deps.binding());
    publishBinding();
  });

  // A child that was replaced knows nothing about the previous one's
  // subscriptions. The transition into `ready` is the moment to say the three
  // selectors again, and the readings are emptied first so the page does not
  // keep drawing a queue from a process that is gone.
  let lastPhase: string | null = null;
  const unStatus = deps.onStatus?.((status) => {
    const wasReady = lastPhase === "ready";

    lastPhase = status.phase;

    if (closed || status.phase !== "ready" || wasReady) return;

    subscribedKey = null;
    ensureSubscribed(deps.binding());
    publishBinding();
  });

  publishBinding();

  return {
    receive(raw: unknown): void {
      if (closed) return;

      const request = readConcurrencyPageRequest(raw);

      if (request === null) return;

      start(request);
    },
    publishBinding,
    dispose(): void {
      if (closed) return;

      closed = true;
      unFrame();
      unlisten?.();
      unStatus?.();

      // The unsubscribe frames still leave this process: the flag above only
      // silences what would be posted into a document that is already gone.
      releaseSubscriptions();
    },
  };
}
