/**
 * The panel's usage reading: ask the child, narrow its answer, hand the page an arm.
 *
 * Why an answered refusal is stated and an unanswered ask is not
 *   This panel always has a path -- it mounts under a page link that forwards to
 *   the child -- so "we are asking" is a fact the page can draw as its own
 *   skeleton rather than as a hidden section. What it cannot always have is an
 *   answer: a post that reaches no document, or an answer this store cannot
 *   narrow, is "not ready", and the page contract's arm for that is `hidden` --
 *   no section, no disabled control, no invented sentence.
 *
 *   The child's refusal about the capability itself is different. That read went
 *   through and came back saying this build carries no usage contact, so the
 *   section states that the engine did not answer and why, drawing the child's
 *   own sentence -- the same one the shared usage-panel module spells for both
 *   sides, and the one the desktop window states for the same refusal. It is an
 *   answer, not a missing one, and the page draws it with the retry it offers
 *   every refusal.
 *
 * Why the "no number" cases stay apart
 *   A request that has not answered yet is `loading`. The child's capability
 *   refusal is the error arm, carrying its sentence. The store's own `never-read`
 *   arm is `empty` -- the engine has not answered for that agent -- and a
 *   successful all-zero read is `ready` with a total of zero, because that is a
 *   measurement. None of the four is ever spelled as a zero figure.
 *
 * Why the narrow and the presentation are imported, not restated
 *   Both shells receive the same three-state state from the same core store.
 *   The shared page package owns the shape check and the meaning of the number,
 *   so this module only owns the transport: which agent is asked about, which
 *   answer belongs to which request, and what to draw when nothing answers.
 */

import { readUsageReply, usagePresentationOf, type UsageState } from "@haruyuki/ui";

import { USAGE_CAPABILITY_UNAVAILABLE, usageRequestMessage } from "../shared/usage-panel.js";
import { webviewApi } from "./bridge.js";
import { webviewTransport } from "./transport.js";

/** How long one ask may stay unanswered before the page is told. */
const USAGE_TIMEOUT_MS = 30_000;

/**
 * Whether one action value is the child's "this build has no usage capability".
 *
 * The child answers an unavailable capability with its settled failure shape,
 * whose detail is the shared sentence above. Nothing else counts: a binding or
 * malformed refusal is a verdict about this page, and the section keeps its
 * existing hidden treatment for it.
 *
 * @param value the untrusted `settings.action.result` value
 * @returns whether the refusal is the capability's own
 */
function isCapabilityRefusal(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;

  const record = value as { readonly ok?: unknown; readonly failure?: unknown };

  if (record.ok !== false) return false;

  const failure = record.failure;

  if (typeof failure !== "object" || failure === null) return false;

  return (failure as { readonly detail?: unknown }).detail === USAGE_CAPABILITY_UNAVAILABLE;
}

/** One routed frame, as much of it as this store reads. */
export interface UsageFrame {
  readonly type: string;
  readonly payload: string;
}

/** What the host supplies; the defaults are the live panel's own seams. */
export interface PanelUsageOptions {
  /** Post one message into the extension host. Defaults to the page's handle. */
  readonly post?: (message: unknown) => void;
  /** Observe routed frames. Defaults to the document's transport. */
  readonly frames?: (listener: (frame: UsageFrame) => void) => () => void;
  /** Diagnostic sink; codes only. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The reading the context page host injects. */
export interface PanelUsageStore {
  /** The arm the page draws. `loading` until an answer arrives. */
  get(): UsageState;
  /** Subscribe to changes of that arm. */
  subscribe(listener: () => void): () => void;
  /** Follow one agent; `null` releases it and waits for the next one. */
  watch(agentId: string | null): void;
  /** Ask the engine again, after a failure or after a turn ended. */
  refresh(): void;
  /** Release the frame listener and every pending ask. Idempotent. */
  dispose(): void;
}

/** One answer waiting for its store; `null` before the first ask. */
interface Pending {
  readonly requestId: string;
  readonly timer: ReturnType<typeof setTimeout>;
}

/** @returns the correlation id a request is matched on */
function mintRequestId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();

  return uuid === undefined ? `usage-${String(Date.now())}` : `usage-${uuid}`;
}

/**
 * Build the usage reading over the panel's message channel.
 *
 * @param options the post and frame seams, defaulted to the live document's
 * @returns the store the context page host subscribes to
 */
export function createPanelUsage(options: PanelUsageOptions = {}): PanelUsageStore {
  const post =
    options.post ??
    ((message: unknown): void => {
      webviewApi()?.postMessage(message);
    });
  const frames =
    options.frames ??
    ((listener: (frame: UsageFrame) => void): (() => void) =>
      webviewTransport().onFrame((frame) => {
        listener({ type: frame.type, payload: frame.payload });
      }));
  const log = options.log ?? ((): void => undefined);

  let usage: UsageState = { status: "loading" };
  let agentId: string | null = null;
  /** Whether `watch` has been called at all, so a first `null` is not a no-op. */
  let watching = false;
  let pending: Pending | null = null;
  let disposed = false;

  const listeners = new Set<() => void>();

  /** Replace the arm and wake the page. */
  function set(next: UsageState): void {
    usage = next;

    for (const listener of listeners) {
      try {
        listener();
      } catch {
        // One listener's bug must not stop the others or the store.
      }
    }
  }

  /** Drop the waiting request, if it is still the one a later answer belongs to. */
  function settle(): void {
    if (pending === null) return;

    clearTimeout(pending.timer);
    pending = null;
  }

  /**
   * Tell the page the path did not answer.
   *
   * `hidden` rather than a sentence: a post that reached no document, a timeout
   * and a refusal that is not about the capability all mean this section has no
   * answer to draw, and the page contract draws nothing for that -- no disabled
   * control and no promise of one. The capability's own refusal is stated by
   * {@link apply}, because that answer did arrive.
   */
  function hide(): void {
    settle();
    set({ status: "hidden" });
  }

  /** Apply one narrowed reading, and settle the request it answers when it is ours. */
  function apply(payload: string): void {
    if (disposed || agentId === null) return;

    let parsed: unknown;

    try {
      parsed = JSON.parse(payload);
    } catch {
      return;
    }

    if (typeof parsed !== "object" || parsed === null) return;

    const frame = parsed as { readonly t?: unknown; readonly body?: unknown };

    if (frame.t !== "session.result") return;
    if (typeof frame.body !== "object" || frame.body === null) return;

    const body = frame.body as Record<string, unknown>;

    if (body["kind"] !== "settings.action.result") return;

    const requestId = body["requestId"];

    if (typeof requestId !== "string" || requestId === "") return;

    const snapshot = readUsageReply(body["value"], agentId);
    const mine = pending !== null && pending.requestId === requestId;

    // A push answers no request of this document's and still carries a genuine
    // state: it is applied for the agent this page draws, and ignored when it is
    // about another agent (the read already refused that one). An answer to this
    // document's own request that names no reading is a refusal. The child's
    // capability refusal is stated: the read went through and this build cannot
    // answer it, so the section says the engine did not answer. Any other
    // refusal leaves the section hidden, as before.
    if (snapshot === null) {
      if (mine) {
        if (isCapabilityRefusal(body["value"])) {
          settle();
          set({ status: "error", detail: USAGE_CAPABILITY_UNAVAILABLE });
        } else {
          hide();
        }
      }

      return;
    }

    if (mine) settle();

    set(usagePresentationOf(snapshot).usage);
  }

  /** Ask about the watched agent; the answer arrives as a routed frame. */
  function ask(refresh: boolean): void {
    if (disposed || agentId === null) return;

    settle();

    const requestId = mintRequestId();
    const message = usageRequestMessage(requestId, agentId, refresh);

    try {
      post(message);
    } catch (error: unknown) {
      log("usage.request.failed", {
        detail: error instanceof Error ? error.message : String(error),
      });
      hide();

      return;
    }

    pending = {
      requestId,
      timer: setTimeout(() => {
        if (pending?.requestId !== requestId) return;

        log("usage.request.timeout");
        hide();
      }, USAGE_TIMEOUT_MS),
    };
  }

  const offFrames = frames((frame) => {
    if (frame.type === "session.result") apply(frame.payload);
  });

  return {
    get: () => usage,

    subscribe(listener) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    watch(next) {
      if (disposed) return;
      if (watching && next === agentId) return;

      watching = true;
      settle();

      // One agent's reading under another agent's name is the mistake this store
      // exists to prevent, so the old arm goes before the new ask.
      agentId = next;

      // No agent, nothing to draw: a skeleton would promise a reading no
      // subscription is asking for.
      if (next === null) {
        set({ status: "hidden" });

        return;
      }

      set({ status: "loading" });

      ask(false);
    },

    refresh() {
      if (disposed) return;

      ask(true);
    },

    dispose() {
      if (disposed) return;

      disposed = true;
      settle();
      listeners.clear();

      try {
        offFrames();
      } catch {
        // A teardown that runs twice is normal; the store is inert either way.
      }
    },
  };
}
