/**
 * The session wiring: the one place a shell turns session traffic into store
 * calls, and store answers into control frames.
 *
 * Both shells need the same three jobs, and neither owns any of the rules they
 * carry. What this module is:
 *
 *   renderer -> `session.subscribe` / `session.unsubscribe` / `session.select`
 *              arrive on the shell's submit path, which is a renderer-bound
 *              sender. Handing them to it would number them and send them back.
 *   engine   -> one merged change per event; the shell's command layer hands
 *              each one here, so the folds can see it.
 *   store    -> one answer per subscription, which becomes one `session.view`
 *              frame, or one `session.result` for a one-shot select.
 *
 * The split it performs is the whole reason it exists, and it is the same split
 * in both shells: what differs is only the transport, which arrives as {@link
 * SessionFrameSink}. Nothing here reads a clock, opens a socket, imports
 * `electron`, imports `vscode`, or imports an app shell: the store and the sink
 * are injected, so the whole module runs in a plain Node process and a test can
 * drive it without an engine.
 *
 * What it deliberately does not do:
 *   - it never rewrites a payload. The bytes that came off the boundary are
 *     parsed once, and only to learn the frame type; the store receives the
 *     body's fields as they are.
 *   - it recognises only the three request frame types. Anything else (a
 *     `bridge.ready`, a layout save, a frame from a future producer) is handed
 *     back to the caller, which keeps the shell's existing path intact.
 *   - it never decides how big a frame may be. That ceiling is one number, and
 *     it lives in `../frame/limit.ts` so two shells cannot drift apart on it.
 */

import type {
  ApprovalEntity,
  ControlFrame,
  Frame,
  SelectRequest,
  SelectResult,
  SessionResultBody,
  SessionSelectCode,
  SessionStore,
  SessionViewBody,
} from "@haruyuki/protocol";
import {
  SESSION_BAD_PARAMS,
  SESSION_UNAVAILABLE,
  SESSION_UNKNOWN_SELECTOR,
} from "@haruyuki/protocol";

import { fitsControlChannel } from "../frame/limit.js";
import type { MergerChange } from "../merge/types.js";

/**
 * The host's one ability this module needs: carry one assembled frame away.
 *
 * Deliberately a single function rather than a richer host handle. A shell that
 * can send can use this wiring, and nothing about the shell's IPC, its window,
 * its sockets or its process layout leaks into the shared half. Desktop passes
 * the bridge's `send`; the panel passes its frame outlet.
 */
export type SessionFrameSink = (frame: Frame) => void;

/** What the shell supplies. */
export interface SessionWiringOptions {
  /** The assembled store; the shell builds it once for the app's lifetime. */
  readonly store: SessionStore;
  /** The sink. Every frame this module emits leaves through exactly this. */
  readonly send: SessionFrameSink;
}

/** The handle the composition root keeps. */
export interface SessionWiring {
  /**
   * Consume one renderer-originated control frame.
   *
   * @param payload the raw string off the boundary, never rewritten
   * @returns `true` when this module recognised and consumed the frame; `false`
   *   hands it back to the shell's existing submit path untouched
   */
  onControlFrame(payload: string): boolean;

  /** Feed one merged change to the store. Never throws. */
  onMergerChange(change: MergerChange): void;

  /**
   * Tell the store a waiting request has been answered.
   *
   * The engine does not report this: an answered request simply stops appearing
   * in later device snapshots, and until one arrives the live set still contains
   * it. A page would keep drawing the bar, and a reader could press the same
   * button again for a request already resolved.
   *
   * The shell calls it after a send it knows succeeded, because that is the only
   * moment the answer is known to be on its way.
   *
   * @param requestId the request that was answered
   * @returns whether a waiting row was actually resolved
   */
  resolveApproval(requestId: string): boolean;

  /**
   * Answer one request and hand back the entity it held.
   *
   * @param requestId the request that was answered
   * @returns the entity as it was before resolving, or `null`
   */
  settleApproval(requestId: string): ApprovalEntity | null;

  /**
   * The waiting requests this session is holding.
   *
   * Read-only, and exists for diagnostics: when an answer names a request the
   * session does not hold, the only useful next question is what it does hold.
   *
   * @returns the waiting entities, in the order they first appeared
   */
  pendingApprovals(): readonly ApprovalEntity[];

  /** Release every live subscription; idempotent, and never throws. */
  dispose(): void;

  /**
   * How many pushes have been withheld because the frame would not fit, and for
   * which selectors.
   *
   * A withheld push is not an error: the whole value is still one
   * `session.select` away, and the subscription stays live. But it is also
   * invisible from the renderer's side - the page simply stops hearing about
   * that selector - and an invisible stall is exactly the failure this increment
   * exists to remove. So the count is readable here rather than silent, and it
   * is deliberately a plain reading rather than a frame: inventing a new frame
   * type for it would be a contract change for a diagnostic.
   *
   * Diagnostic only. Nothing in this module reacts to it, and a renderer must not
   * be driven by it - it answers "is the channel withholding anything", which is
   * a question a log line or a test asks, not one a page asks.
   */
  withheldPushes(): readonly WithheldPush[];
}

/** One selector whose push was withheld, and how many times so far. */
export type WithheldPush = {
  readonly selector: string;
  readonly count: number;
};

/** The frame types this side consumes, as the renderer spells them. */
const REQUEST_TYPES: ReadonlySet<string> = new Set([
  "session.subscribe",
  "session.unsubscribe",
  "session.select",
]);

/**
 * Selectors a page asks for, rather than has pushed at it.
 *
 * These three answer with one turn's or one conversation's content, so what they
 * return grows with how much the engine has written rather than with how much of
 * it the reader has on screen. That is why the selector contract's carrier
 * column names a one-shot select for them: a push of one is a push whose size
 * nobody can bound in advance.
 *
 * A subscription to one of these is still recorded - a conversation's watcher and
 * the unread badge hang off the subscription table, and a re-subscribe must still
 * replace the instance it replaces - but it never becomes a push frame. Nothing
 * is withheld: the same value is available in full from `session.select`.
 */
const ON_DEMAND_SELECTORS: ReadonlySet<string> = new Set([
  "entity.turns",
  "entity.blocks",
  "entity.subagents",
]);

/** A non-empty string, or `null`. */
function readText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** A readable record, or `null`. */
function readRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === "object" && value !== null
    ? (value as Readonly<Record<string, unknown>>)
    : null;
}

/**
 * The request a subscribe/select body declares, or `null` when it names nothing.
 *
 * The instance is required of a subscription and optional of a one-shot select:
 * a subscription is a place a later frame is sent to, while a select is answered
 * on the envelope's correlation id alone. An empty instance is used for the
 * latter rather than inventing one, because the store's selector run never reads
 * it.
 *
 * @param record the frame body
 * @param instanceRequired whether the frame is a subscription
 * @returns the request, or `null` when it names no selector
 */
function readRequest(
  record: Readonly<Record<string, unknown>>,
  instanceRequired: boolean,
): SelectRequest | null {
  const instanceId = readText(record["instanceId"]);
  const selector = readText(record["selector"]);

  if (selector === null || (instanceRequired && instanceId === null)) {
    return null;
  }

  const params = readRecord(record["params"]);
  const active = record["active"];

  return {
    instanceId: instanceId ?? "",
    selector,
    params: params ?? {},
    ...(typeof active === "boolean" ? { active } : {}),
  };
}

/**
 * The refusal a failed selection carries, or `null` when it succeeded.
 *
 * The store's documented answer for a failed run is a `session.result` body with
 * `ok: false` and a code, and the code rides on the same object the signed result
 * shape describes. Reading it here instead of asserting the wider shape keeps
 * the published contract the one the types state, while the failure arm still
 * crosses the wire as the frame body the renderer decodes.
 *
 * @param selection the store's answer
 * @returns the refusal code, or `null` for a successful run
 */
function refusalCodeOf(selection: SelectResult): SessionSelectCode | null {
  const candidate = (selection as unknown as Record<string, unknown>)["code"];

  if (
    candidate === SESSION_UNKNOWN_SELECTOR ||
    candidate === SESSION_BAD_PARAMS ||
    candidate === SESSION_UNAVAILABLE
  ) {
    return candidate;
  }

  return null;
}

/**
 * Build the shared session wiring.
 *
 * @param options the store and the frame sink
 * @returns the control-frame consumer, the change sink and the disposer
 */
export function createSessionWiring(options: SessionWiringOptions): SessionWiring {
  const { store, send } = options;

  /** The live unsubscribe handle per renderer instance, so one instance is one subscription. */
  const handles = new Map<string, () => void>();

  let disposed = false;

  /**
   * Pushes withheld for size, by selector.
   *
   * A map rather than a single total so the reading names which subscription
   * stalled; a bare number would say "something is stuck" and stop there.
   */
  const withheld = new Map<string, number>();

  /** Record one withheld push. Diagnostic only; see {@link SessionWiring.withheldPushes}. */
  function noteWithheld(selector: string): void {
    // 0 is the count before the first withheld push for this selector; nothing
    // is unknown here, so the zero is an initial value rather than a default.
    withheld.set(selector, (withheld.get(selector) ?? 0) + 1);
  }

  /**
   * Emit one store answer as its own control frame, when it belongs on the push
   * path at all and fits the control channel.
   *
   * The body is the store's result plus the instance it belongs to; the
   * correlation id rides on the envelope, because that is where the renderer
   * matches an answer to the request that asked for it.
   *
   * Two answers never become a frame here, and neither one loses anything:
   *
   * - **A selector carried on demand.** Its value grows with the conversation,
   *   not with what is on screen, so the contract hands it to a one-shot select.
   *   The subscription itself is still made: the watcher and the unread badge
   *   live on the subscription table, and a page that asks for the value gets it
   *   in full from `session.select`.
   * - **A result whose serialized frame does not fit the control channel.** The
   *   ceiling and the measurement both come from `../frame/limit.ts`, so this
   *   shell and the other one cannot disagree about "how big". The size is taken
   *   on the bytes that would actually be sent, envelope included, because that
   *   is what the channel carries. Over the ceiling the frame is withheld rather
   *   than cut - a truncated list draws a page that is wrong without saying so,
   *   while the whole value is still one `session.select` away.
   *
   * @param request the subscription that produced this answer
   * @param reqId the correlation id of the request that opened it
   * @param result the store's answer
   */
  function emitView(request: SelectRequest, reqId: string, result: SelectResult): void {
    if (ON_DEMAND_SELECTORS.has(request.selector)) {
      return;
    }

    const body: SessionViewBody = { ...result, instanceId: request.instanceId };
    const frame: ControlFrame<"session.view", SessionViewBody> = {
      v: 1,
      ch: "control",
      seq: 0,
      t: "session.view",
      body,
      reqId,
    };

    if (!fitsControlChannel(frame)) {
      noteWithheld(request.selector);
      return;
    }

    send(frame);
  }

  /** Start (or replace) one subscription; the store answers with the current value first. */
  function subscribe(record: Readonly<Record<string, unknown>>, reqId: string): void {
    const request = readRequest(record, true);

    if (request === null) {
      return;
    }

    // The store replaces a re-subscribed instance on its own, so the previous
    // handle is not called here: releasing it first would report a departure
    // and an arrival for what is one instance re-reporting itself.
    //
    // A re-subscribe that only flips `active` to `false` does not release the
    // conversation's watcher either, and that is the intended reading: losing
    // focus is the page leaving the reader's sight, while the tab is still open
    // and will report itself active again. The store's edge detection counts
    // "does this conversation have an active instance", and a watcher is released
    // when an instance is actually unsubscribed or disposed -- not when it
    // reports that the reader looked away.
    const off = store.subscribe(request, (result) => {
      emitView(request, reqId, result);
    });

    handles.set(request.instanceId, off);
  }

  /** End one subscription by instance; an unknown instance is a no-op. */
  function unsubscribe(record: Readonly<Record<string, unknown>>): void {
    const instanceId = readText(record["instanceId"]);

    if (instanceId === null) {
      return;
    }

    const off = handles.get(instanceId);

    if (off === undefined) {
      return;
    }

    handles.delete(instanceId);

    try {
      off();
    } catch {
      // A handle that throws is a store bug; the map no longer holds it, and a
      // later re-subscribe of the same instance must still work.
    }
  }

  /** Answer one on-demand selector request. */
  function select(record: Readonly<Record<string, unknown>>, reqId: string): void {
    const request = readRequest(record, false);

    if (request === null) {
      const refused: ControlFrame<"session.result", SessionResultBody> = {
        v: 1,
        ch: "control",
        seq: 0,
        t: "session.result",
        body: { ok: false, selector: "", code: "SESSION_BAD_PARAMS" },
        reqId,
      };

      send(refused);

      return;
    }

    const selection = store.select(request);
    const code = refusalCodeOf(selection);

    const body: SessionResultBody =
      code === null
        ? {
            ok: true,
            selector: selection.selector,
            params: selection.params,
            revision: selection.revision,
            epoch: selection.epoch,
            value: selection.value,
          }
        : { ok: false, selector: selection.selector, code };

    const frame: ControlFrame<"session.result", SessionResultBody> = {
      v: 1,
      ch: "control",
      seq: 0,
      t: "session.result",
      body,
      reqId,
    };

    // A one-shot answer has no ceiling: it travels on the request's own
    // correlation id, which is exactly why the push path can afford to withhold
    // an oversized view. See `emitView`.
    send(frame);
  }

  /**
   * Consume one control frame, if it is one of the session requests.
   *
   * @param payload the raw string off the boundary
   * @returns whether this module consumed it
   */
  function onControlFrame(payload: string): boolean {
    if (disposed || typeof payload !== "string") {
      return false;
    }

    let parsed: unknown;

    try {
      parsed = JSON.parse(payload);
    } catch {
      // Not JSON at all: nothing here owns it, so the existing path keeps it.
      return false;
    }

    const frame = readRecord(parsed);

    if (frame === null) {
      return false;
    }

    const type = readText(frame["t"]);

    if (type === null || !REQUEST_TYPES.has(type)) {
      // `bridge.ready`, a layout frame, a bulk page: not this module's.
      return false;
    }

    const reqId = readText(frame["reqId"]) ?? "";
    const body = readRecord(frame["body"]);

    if (body === null) {
      // A recognised frame with an unusable body is still ours: consuming it
      // keeps a malformed request from being echoed back to the renderer as a
      // frame no consumer expects.
      //
      // A one-shot select is the exception that must still answer. Its caller is
      // waiting on the correlation id, so consuming the request without a frame
      // would leave that wait open for the life of the page - the one outcome
      // worse than a refusal. The refusal arm already exists for a request whose
      // shape cannot be read, so a body that is not even a record travels on it.
      if (type === "session.select") {
        select({}, reqId);
      }

      // A subscription and its cancellation are not answered on the correlation
      // id: they are state held by the table, and a request that could not be
      // read asked for no state. Nothing is left waiting on them.
      return true;
    }

    if (type === "session.subscribe") {
      subscribe(body, reqId);
    } else if (type === "session.unsubscribe") {
      unsubscribe(body);
    } else {
      select(body, reqId);
    }

    return true;
  }

  /**
   * Feed one merged change to the store.
   *
   * @param change one merged change from the shell's command layer
   */
  function onMergerChange(change: MergerChange): void {
    if (disposed) {
      return;
    }

    try {
      store.ingest(change);
    } catch {
      // The store documents that it never throws; one unexpected payload must
      // not take the channel's other subscribers down with it.
    }
  }

  /**
   * The withheld-push reading, as a frozen snapshot.
   *
   * A copy rather than the live map: a caller that reads this must not be able
   * to mutate the wiring's accounting, and a snapshot cannot change under a
   * reader halfway through a log line.
   */
  function withheldPushes(): readonly WithheldPush[] {
    return [...withheld.entries()]
      .map(([selector, count]) => ({ selector, count }))
      .sort((a, b) => (a.selector < b.selector ? -1 : a.selector > b.selector ? 1 : 0));
  }

  /** Release every live subscription. */
  function dispose(): void {
    if (disposed) {
      return;
    }

    disposed = true;

    for (const off of handles.values()) {
      try {
        off();
      } catch {
        // Same standing as unsubscribe: the map is dropped next either way.
      }
    }

    handles.clear();
  }

  /**
   * Forward a resolution to the store, without letting a failure escape.
   *
   * A store that throws here would turn one answered approval into a broken
   * channel, and the answer has already been sent by this point.
   *
   * @param requestId the request that was answered
   * @returns whether a waiting row was resolved
   */
  function resolveApproval(requestId: string): boolean {
    try {
      return store.resolveApproval(requestId);
    } catch {
      return false;
    }
  }

  /**
   * Answer one request and hand back what it was.
   *
   * @param requestId the request that was answered
   * @returns the entity as it was before resolving, or `null`
   */
  function settleApproval(requestId: string): ApprovalEntity | null {
    try {
      return store.settleApproval(requestId);
    } catch {
      return null;
    }
  }

  /**
   * The waiting requests this session holds.
   *
   * @returns the waiting entities, in the order they first appeared
   */
  function pendingApprovals(): readonly ApprovalEntity[] {
    try {
      return store.pendingApprovals();
    } catch {
      return [];
    }
  }
  return {
    onControlFrame,
    onMergerChange,
    dispose,
    withheldPushes,
    resolveApproval,
    settleApproval,
    pendingApprovals,
  };
}
