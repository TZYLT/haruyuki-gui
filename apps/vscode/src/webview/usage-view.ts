/**
 * The panel's usage reading: ask the child, narrow its answer, hand the page an arm.
 *
 * Why the reading starts at `loading` and never at `hidden`
 *   The desktop window hides the section until a reading exists, because its
 *   preload may not carry the channel at all. This panel always has the path --
 *   it mounts under a page link that forwards to the child -- so "we are asking"
 *   is a fact the page can draw as its own skeleton. A hidden section here would
 *   say the capability is missing, which is no longer true.
 *
 * Why the three "no number" cases stay apart
 *   A request that has not answered yet is `loading`. An answer this store cannot
 *   read, or a request the child refused, is `error` with a fixed sentence: it is
 *   about the path, not about the agent. The store's own `never-read` arm is
 *   `empty` -- the engine has not answered for that agent -- and a successful
 *   all-zero read is `ready` with a total of zero, because that is a
 *   measurement. None of the four is ever spelled as a zero figure.
 *
 * Why the narrow and the presentation are imported, not restated
 *   Both shells receive the same three-state state from the same core store.
 *   The shared page package owns the shape check and the meaning of the number,
 *   so this module only owns the transport: which agent is asked about, which
 *   answer belongs to which request, and what to draw when nothing answers.
 */

import { readUsageReply, usagePresentationOf, type UsageState } from "@haruyuki/ui";

import { usageRequestMessage } from "../shared/usage-panel.js";
import { webviewApi } from "./bridge.js";
import { webviewTransport } from "./transport.js";

/** How long one ask may stay unanswered before the page is told. */
const USAGE_TIMEOUT_MS = 30_000;

/** The sentence a refused or unreadable answer draws; it names the path, not usage. */
const USAGE_UNAVAILABLE = "The usage reading could not be loaded.";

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

  /** Tell the page the path did not answer. */
  function unavailable(): void {
    settle();
    set({ status: "error", detail: USAGE_UNAVAILABLE });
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
    // about another agent (the read already refused that one).
    if (snapshot === null) {
      if (mine) unavailable();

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
      unavailable();

      return;
    }

    pending = {
      requestId,
      timer: setTimeout(() => {
        if (pending?.requestId !== requestId) return;

        log("usage.request.timeout");
        unavailable();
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
      if (disposed || next === agentId) return;

      settle();

      // One agent's reading under another agent's name is the mistake this store
      // exists to prevent, so the old arm goes before the new ask.
      agentId = next;
      set({ status: "loading" });

      if (next === null) return;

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
