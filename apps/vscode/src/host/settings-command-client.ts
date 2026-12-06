/**
 * The extension host's client for one settings action, outside a document.
 *
 * Why this exists
 *   The settings page and the conversation panes reach the settings verbs over
 *   the child's `settings.action` message family, and the extension host already
 *   has one caller that is not a document: the agent toolset writer. A command
 *   word is a second such caller, and it must use the same family rather than a
 *   new capability: the MCP list, a hooks layer, the pair and the generation all
 *   belong to the child's settings host, which is the only place that owns them.
 *
 * Why the answer is read rather than trusted
 *   The answer crosses a process boundary as JSON. A shape this host cannot read
 *   is reported as an unreadable answer instead of being drawn as an empty list
 *   or an empty layer, and the child's own failure sentence passes through
 *   unchanged.
 *
 * Why the connection is checked twice
 *   A request is tagged with the connection it was issued on, and an answer is
 *   settled only while that connection is still the live one. A reconnect between
 *   the two is not something this side can undo, so the run is reported as
 *   unconfirmed rather than folded into the new connection's result.
 */

import type { Settled, SettingsFailurePhase } from "@haruyuki/ui";

import type { SettingsActionName } from "../shared/settings-panel.js";
import {
  DEFAULT_TIMERS,
  liveConnectionOf,
  messageOf,
  recordOf,
  textOf,
  type AgentCommandConnection,
  type AgentCommandConnectionSource,
  type AgentCommandFrame,
  type AgentCommandLog,
  type AgentCommandTimers,
} from "./agent-command-wire.js";

/** How long one settings action may stay unanswered before it is unconfirmed. */
const DEFAULT_SETTINGS_TIMEOUT_MS = 30_000;

/** One settings verb, as this client issues it. */
export type SettingsCommandCaller = <T>(
  action: SettingsActionName,
  params: unknown,
  phase: SettingsFailurePhase,
) => Promise<Settled<T>>;

/** What one client needs from the host. */
export interface SettingsCommandClientDeps {
  /** The runtime's live connection. */
  readonly source: AgentCommandConnectionSource;
  /** Carry one session request to the child serving a home. */
  readonly sessionRequest: (home: string, payload: string) => boolean;
  /** Diagnostic sink; codes and ids only. */
  readonly log?: AgentCommandLog;
  /** Timer seam; defaults to the environment's own. */
  readonly timers?: AgentCommandTimers;
  /** Budget for one action; defaults to {@link DEFAULT_SETTINGS_TIMEOUT_MS}. */
  readonly timeoutMs?: number;
}

/** One answer waiting for the child's reply. */
interface PendingCall {
  readonly resolve: (settled: Settled<unknown>) => void;
  readonly home: string;
  readonly generation: number;
  /** The phase the caller asked under, kept so a failure is not reattributed. */
  readonly phase: SettingsFailurePhase;
  readonly timer: unknown;
}

/** The client a command owner composes. */
export interface SettingsCommandClient {
  /** Issue one settings verb and resolve the answer the page's shape declares. */
  readonly call: SettingsCommandCaller;
  /** Take one frame; only this client's answers settle a pending call. */
  ingest(frame: AgentCommandFrame): void;
  /** Fail every pending call and stop reading. */
  dispose(): void;
}

/** One failure in the page's settled shape. */
function failure(phase: SettingsFailurePhase, detail: string | null): Settled<never> {
  return { ok: false, failure: { phase, detail } };
}

/**
 * Read one settled answer, replacing a shape this host cannot read.
 *
 * @param value the child's value
 * @param phase the phase the call would have failed in
 * @returns the page's settled answer, or `null` when the shape is unreadable
 */
function settledOf(value: unknown, phase: SettingsFailurePhase): Settled<unknown> | null {
  const record = recordOf(value);

  if (record === null) return null;

  if (record["ok"] === true) return { ok: true, value: record["value"] };

  if (record["ok"] === false) {
    const reported = recordOf(record["failure"]);
    const detail = reported === null ? null : (textOf(reported["detail"]) ?? null);

    return { ok: false, failure: { phase, detail } };
  }

  return null;
}

/**
 * Build the client over the child's settings action wire.
 *
 * @param deps the live connection, the session request path and the timer seam
 * @returns the caller, its frame reader and its teardown
 */
export function createSettingsCommandClient(
  deps: SettingsCommandClientDeps,
): SettingsCommandClient {
  const timers = deps.timers ?? DEFAULT_TIMERS;
  const budget = deps.timeoutMs ?? DEFAULT_SETTINGS_TIMEOUT_MS;
  const pending = new Map<string, PendingCall>();
  let sequence = 0;
  let closed = false;

  /** @param code the diagnostic code @param detail optional structured fields */
  function report(code: string, detail?: Record<string, unknown>): void {
    try {
      deps.log?.(code, detail);
    } catch {
      // A diagnostic sink must never fail a call.
    }
  }

  /** One unconfirmed answer: the request may have left, so nothing is claimed. */
  function unanswered(phase: SettingsFailurePhase, detail: string): Settled<never> {
    return failure(phase, detail);
  }

  const call: SettingsCommandCaller = async <T>(
    action: SettingsActionName,
    params: unknown,
    phase: SettingsFailurePhase,
  ): Promise<Settled<T>> => {
    if (closed)
      return unanswered(phase, "this host has stopped serving settings requests.") as Settled<T>;

    const connection = liveConnectionOf(deps.source);

    if (connection === null) {
      return unanswered(
        phase,
        "the engine is not connected, so the settings request was not sent.",
      ) as Settled<T>;
    }

    sequence += 1;

    const requestId = `settings-command-${String(sequence)}`;
    let payload: string;

    try {
      payload = JSON.stringify({ kind: "settings.action", requestId, action, params });
    } catch {
      return unanswered(phase, "the settings request could not be encoded.") as Settled<T>;
    }

    return await new Promise<Settled<T>>((resolve) => {
      const timer = timers.setTimeout(() => {
        if (!pending.has(requestId)) return;

        pending.delete(requestId);
        report("SETTINGS_COMMAND_TIMEOUT", { requestId });
        resolve(
          unanswered(
            phase,
            "the settings request was not answered in time; read the value again.",
          ) as Settled<T>,
        );
      }, budget);

      pending.set(requestId, {
        resolve: (settled) => resolve(settled as Settled<T>),
        home: connection.home,
        generation: connection.generation,
        phase,
        timer,
      });

      let sent = false;

      try {
        sent = deps.sessionRequest(connection.home, payload);
      } catch {
        sent = false;
      }

      if (sent) return;

      timers.clearTimeout(timer);
      pending.delete(requestId);
      resolve(
        unanswered(phase, "the child was not there to receive the settings request.") as Settled<T>,
      );
    });
  };

  /** Settle one pending call from one `session.result` frame. */
  function ingest(frame: AgentCommandFrame): void {
    const message = messageOf(frame);

    if (message === null || message["t"] !== "session.result") return;

    const body = recordOf(message["body"]);

    if (body === null) return;

    const kind = body["kind"];

    if (kind !== "settings.action.result" && kind !== "settings.action.failed") return;

    const requestId = textOf(body["requestId"]);

    if (requestId === null) return;

    const entry = pending.get(requestId);

    if (entry === undefined) return;

    timers.clearTimeout(entry.timer);
    pending.delete(requestId);

    const live: AgentCommandConnection | null = liveConnectionOf(deps.source);

    if (live === null || live.home !== entry.home || live.generation !== entry.generation) {
      // The answer may describe a connection this host no longer serves, so the
      // one fact it may not claim is which engine it came from.
      report("SETTINGS_COMMAND_STALE", { requestId });
      entry.resolve(
        unanswered("effect", "the connection changed before the settings answer arrived."),
      );
      return;
    }

    if (kind === "settings.action.failed") {
      const sentence = textOf(body["message"]) ?? "the settings action failed.";

      entry.resolve({ ok: false, failure: { phase: entry.phase, detail: sentence } });
      return;
    }

    const settled = settledOf(body["value"], entry.phase);

    if (settled === null) {
      entry.resolve(unanswered("effect", "the settings answer was not readable."));
      return;
    }

    // The child's failure is reported in the phase the caller asked under: a read
    // stays a read and a write stays a write, so a caller is not told a save
    // failed when the list it asked for could not be read.
    entry.resolve(settled);
  }

  /** Fail every pending call and stop accepting new ones. */
  function dispose(): void {
    closed = true;

    for (const entry of pending.values()) {
      timers.clearTimeout(entry.timer);
      entry.resolve(
        unanswered("effect", "the settings client was closed before an answer arrived."),
      );
    }

    pending.clear();
  }

  return { call, ingest, dispose };
}
