/**
 * The desktop settings page's compaction verbs, in the main process.
 *
 * ## Why these verbs live here
 *
 * The renderer draws one agent's compaction settings; the fact behind them is a
 * record in the engine, reached through the main process's command dispatcher.
 * The page names a target -- agent, home, generation -- and this module decides
 * whether that target is still the live one before sending and again after the
 * answer. The renderer gets one settled value or one failure; it never holds a
 * port, a capability name or a generation of its own.
 *
 * ## Why the shared module does the reading and writing
 *
 * The stored settings object, the whole-percent conversion and the read back
 * that proves a patch are wire properties with one answer. They live in the
 * core's compaction-settings module, which also fences the connection around
 * every request and serialises two writes to one target. This file supplies the
 * main process's command port and the window's identity facts, and maps the
 * result onto the page's settled shapes; it owns no protocol.
 *
 * ## Why a stale target never reaches the engine
 *
 * Two writes that read the same record before either patch lands would each
 * carry the other's old value in the fields they do not touch. The shared module
 * serialises them; this module adds the window fence. An agent the window no
 * longer shows, or a home and generation the main process no longer serves, is
 * refused before a byte moves. An answer that arrives after the window moved is
 * dropped: a read is reported as a read failure and a write as an effect
 * failure, never as a confirmed value, because "we cannot tell" is not "it
 * worked".
 *
 * ## Why the request is decoded here
 *
 * The page is a renderer and can send any object on the channel. Every field is
 * read one at a time -- a bounded id, a bounded home token, a safe generation, a
 * bounded mode word and a finite percent -- before a verb sees it. The percent's
 * range is not checked here: the shared module owns that rule and refuses an
 * out-of-range value with its own sentence before sending, so there is one
 * authority for what a stored rate may be.
 *
 * ## What this module deliberately does not do
 *
 * It registers no IPC channel and names no capability: the settings action route
 * and its admission table already exist, and this module is the arm that route
 * calls. It draws nothing, writes no file and keeps none of the engine's text.
 */

import type { AgentCommandInvoker, AgentConnection, CommandCall } from "@haruyuki/core";

import {
  readCompactionSettings,
  writeCompactionSettings,
  type CompactionSettingsFailure as CoreCompactionFailure,
  type CompactionSettingsReading as CoreCompactionReading,
  type CompactionSettingsWriteOutcome as CoreCompactionOutcome,
} from "../../../../../packages/core/src/conversation/compaction-settings-actions.js";
import type {
  CompactionChange,
  CompactionFailureCode,
  CompactionReadRequest,
  CompactionScope,
  CompactionSettingsActions,
  CompactionSettingsFailure,
  CompactionSettingsValue,
  CompactionSettled,
  CompactionWriteOutcome,
  CompactionWriteRequest,
} from "../../../../../packages/ui/src/page/settings/compaction-settings-state.js";

/** The page's two verbs, re-published so the IPC registrar imports one contract. */
export type CompactionSettingsVerbs = CompactionSettingsActions;

/** The two settings action names this module answers. */
export const COMPACTION_SETTINGS_ACTION_NAMES = [
  "readCompactionSettings",
  "writeCompactionSettings",
] as const;

/** One action name this module answers. */
export type CompactionSettingsActionName = (typeof COMPACTION_SETTINGS_ACTION_NAMES)[number];

/** Longest agent id this module forwards. */
export const COMPACTION_MAX_AGENT_ID = 256;

/** Longest home token this module forwards. */
export const COMPACTION_MAX_HOME = 4096;

/** Longest mode word this module will carry back to the engine. */
export const COMPACTION_MAX_MODE = 64;

/** The fixed sentence for a target that is no longer the live one. */
export const STALE_SENTENCE =
  "The connection changed; the settings were not read from the current engine.";

/** The fixed sentence for a request this process cannot read. */
export const MALFORMED_SENTENCE = "That settings request could not be read.";

/** Everything the verbs need from the process that owns the window. */
export interface CompactionSettingsActionDeps {
  /** The live command dispatcher. */
  readonly invoke: AgentCommandInvoker;
  /** The connection this window is serving, read at each fence. */
  readonly connection: () => AgentConnection;
  /** The agent this window currently shows, or `null` before one is bound. */
  readonly agentId: () => string | null;
  /** Diagnostic sink: codes and ids only, never a stored value. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** @returns whether a value names one of the two verbs */
export function isCompactionSettingsAction(value: string): value is CompactionSettingsActionName {
  return (COMPACTION_SETTINGS_ACTION_NAMES as readonly string[]).includes(value);
}

/** A plain record, or `null`. */
function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A bounded non-empty string, or `null`. */
function textOf(value: unknown, maxChars: number): string | null {
  return typeof value === "string" && value !== "" && value.length <= maxChars ? value : null;
}

/** A non-negative safe integer, or `null`. */
function generationOf(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/**
 * Read one captured connection out of an unread request.
 *
 * @param value the unread scope
 * @returns the home and generation, or `null` when either is unusable
 */
function scopeOf(value: unknown): CompactionScope | null {
  const record = recordOf(value);
  if (record === null) return null;

  const home = textOf(record["home"], COMPACTION_MAX_HOME);
  const generation = generationOf(record["generation"]);

  return home === null || generation === null ? null : { home, generation };
}

/** Read the agent id and scope every request carries. */
function targetOf(value: unknown): CompactionReadRequest | null {
  const record = recordOf(value);
  if (record === null) return null;

  const agentId = textOf(record["agentId"], COMPACTION_MAX_AGENT_ID);
  const scope = scopeOf(record["scope"]);

  return agentId === null || scope === null ? null : { agentId, scope };
}

/** Read the fields a write may change, leaving the range to the shared module. */
function changeOf(record: Record<string, unknown>): {
  readonly mode?: string;
  readonly percent?: number;
} | null {
  const change: { mode?: string; percent?: number } = {};

  if (record["mode"] !== undefined) {
    const mode = textOf(record["mode"], COMPACTION_MAX_MODE);
    if (mode === null) return null;
    change.mode = mode;
  }

  if (record["percent"] !== undefined) {
    const percent = record["percent"];
    if (typeof percent !== "number" || !Number.isFinite(percent)) return null;
    change.percent = percent;
  }

  return change;
}

/**
 * Read one read request out of an unread payload.
 *
 * @param value the unread request
 * @returns the request, or `null` when it is not exactly one
 */
export function readCompactionReadRequest(value: unknown): CompactionReadRequest | null {
  return targetOf(value);
}

/**
 * Read one write request out of an unread payload.
 *
 * @param value the unread request
 * @returns the request, or `null` when it is not exactly one
 */
export function readCompactionWriteRequest(value: unknown): CompactionWriteRequest | null {
  const target = targetOf(value);

  if (target === null) return null;

  const record = recordOf(value);
  if (record === null) return null;

  const change = changeOf(record);
  if (change === null) return null;

  return { ...target, ...change };
}

/** One page failure with a fixed or host-written sentence. */
function pageFailure<T>(
  phase: CompactionSettingsFailure["phase"],
  code: CompactionFailureCode,
  detail: string,
): CompactionSettled<T> {
  return { ok: false, failure: { phase, code, detail } };
}

/**
 * Map one transport code onto the page's own failure vocabulary.
 *
 * @param code the command layer's code, or `null` when no call travelled
 * @param unreadable the code to use when an answer arrived but could not be read
 * @returns the page's code
 */
function transportCode(
  code: string | null,
  unreadable: CompactionFailureCode,
): CompactionFailureCode {
  if (code === null) return unreadable;

  switch (code) {
    case "NOT_CONNECTED":
    case "COMMAND_CHANNEL_UNAVAILABLE":
      return "NOT_CONNECTED";
    case "MALFORMED_RESPONSE":
      return "UNREADABLE";
    case "TIMEOUT":
    case "SEND_FAILED":
      return "UNKNOWN";
    default:
      return "REFUSED";
  }
}

/**
 * Map one shared failure onto the page's settled shape.
 *
 * @param failure the shared module's failure
 * @returns the page's failure
 */
function settledFailure(failure: CoreCompactionFailure): CompactionSettingsFailure {
  const code: CompactionFailureCode =
    failure.code === "STALE_TARGET"
      ? "STALE"
      : failure.code === "INVALID_TARGET" || failure.code === "INVALID_VALUE"
        ? "INVALID"
        : failure.code === "READ_FAILED"
          ? transportCode(failure.transport, "UNREADABLE")
          : transportCode(failure.transport, "UNKNOWN");

  return { phase: failure.phase, code, detail: failure.detail };
}

/**
 * Project the shared reading onto the page's value.
 *
 * @param reading the shared module's reading
 * @returns the page's value
 */
function pageValue(reading: CoreCompactionReading): CompactionSettingsValue {
  return {
    mode: reading.mode,
    modeSupported: reading.modeSupported,
    percent: reading.percent,
    prompt: reading.prompt,
    clipChars: reading.clipChars,
  };
}

/**
 * Project one accepted change.
 *
 * @param change the fields the write asked to change
 * @returns the page's change
 */
function pageChange(change: {
  readonly mode: string | null;
  readonly percent: number | null;
}): CompactionChange {
  return { mode: change.mode, percent: change.percent };
}

/**
 * Project the shared write outcome onto the page's outcome.
 *
 * A re-read that named another agent is not a field-level disagreement the page
 * can draw, so it becomes an unconfirmed save with an empty mismatch list --
 * which the page renders as "could not re-read", never as a confirmation.
 *
 * @param outcome the shared module's outcome
 * @returns the page's outcome
 */
function pageOutcome(outcome: CoreCompactionOutcome): CompactionWriteOutcome {
  const changed = pageChange(outcome.changed);

  if (outcome.kind === "confirmed") {
    return { kind: "confirmed", value: pageValue(outcome.reading), changed };
  }

  const mismatched = outcome.mismatched.filter(
    (field): field is "mode" | "percent" => field !== "agent",
  );

  return {
    kind: "unconfirmed",
    value: outcome.reading === null ? null : pageValue(outcome.reading),
    changed,
    mismatched,
  };
}

/**
 * The live connection as a scope, or an unusable placeholder.
 *
 * @param deps the process's identity facts
 * @returns the live scope
 */
function liveScope(deps: CompactionSettingsActionDeps): CompactionScope {
  try {
    const connection = deps.connection();
    const home = textOf(connection.home, COMPACTION_MAX_HOME);
    const generation = generationOf(connection.generation);

    return home === null || generation === null
      ? { home: "", generation: -1 }
      : { home, generation };
  } catch {
    return { home: "", generation: -1 };
  }
}

/** Whether two scopes name the same connection. */
function sameScope(left: CompactionScope, right: CompactionScope): boolean {
  return left.home === right.home && left.generation === right.generation;
}

/**
 * Refuse a request that cannot be addressed right now.
 *
 * @param deps the process's identity facts
 * @param agentId the agent the request names
 * @param scope the connection the renderer captured
 * @param phase which step is asking
 * @returns the refusal, or `null` when the request may travel
 */
function fence(
  deps: CompactionSettingsActionDeps,
  agentId: string,
  scope: CompactionScope,
  phase: "read" | "save",
): CompactionSettled<never> | null {
  const current = deps.agentId();

  if (current === null || current !== agentId) {
    return pageFailure(phase, "STALE", STALE_SENTENCE);
  }

  const live = liveScope(deps);

  if (live.home === "") {
    return pageFailure(phase, "NOT_CONNECTED", STALE_SENTENCE);
  }

  if (!sameScope(live, scope)) {
    return pageFailure(phase, "STALE", STALE_SENTENCE);
  }

  return null;
}

/**
 * Report whether the target a request named is still the one on screen.
 *
 * @param deps the process's identity facts
 * @param request the request the renderer sent
 * @returns whether a late answer still belongs to that surface
 */
function targetIsCurrent(
  deps: CompactionSettingsActionDeps,
  request: CompactionReadRequest,
): boolean {
  return deps.agentId() === request.agentId && sameScope(liveScope(deps), request.scope);
}

/** Report one host-side discard; a broken sink never fails a page request. */
function reportFailure(
  deps: CompactionSettingsActionDeps,
  code: string,
  detail?: Record<string, unknown>,
): void {
  try {
    deps.log?.(code, detail);
  } catch {
    // A diagnostic sink is not allowed to fail a page request.
  }
}

/**
 * Build the two verbs over the main process's command port and identity facts.
 *
 * @param deps the command dispatcher plus the window's identity facts
 * @returns the page's two verbs
 */
export function createCompactionSettingsActions(
  deps: CompactionSettingsActionDeps,
): CompactionSettingsVerbs {
  /** The shared module's port: the same command path and the same fence. */
  const port = {
    invoke: (call: CommandCall) => deps.invoke(call),
    connection: (): AgentConnection => {
      const live = liveScope(deps);

      return { home: live.home, generation: live.generation };
    },
  };

  return {
    async readCompactionSettings(request) {
      const refusal = fence(deps, request.agentId, request.scope, "read");
      if (refusal !== null) return refusal;

      const result = await readCompactionSettings(port, {
        agentId: request.agentId,
        scope: { home: request.scope.home, generation: request.scope.generation },
      });

      if (!targetIsCurrent(deps, request)) {
        reportFailure(deps, "COMPACTION_SETTINGS_READ_DISCARDED", { agentId: request.agentId });

        return pageFailure("read", "STALE", STALE_SENTENCE);
      }

      return result.ok
        ? { ok: true, value: pageValue(result.value) }
        : { ok: false, failure: settledFailure(result.failure) };
    },

    async writeCompactionSettings(request) {
      const refusal = fence(deps, request.agentId, request.scope, "save");
      if (refusal !== null) return refusal;

      const result = await writeCompactionSettings(port, {
        agentId: request.agentId,
        scope: { home: request.scope.home, generation: request.scope.generation },
        ...(request.mode === undefined ? {} : { mode: request.mode }),
        ...(request.percent === undefined ? {} : { percent: request.percent }),
      });

      if (!targetIsCurrent(deps, request)) {
        reportFailure(deps, "COMPACTION_SETTINGS_WRITE_DISCARDED", { agentId: request.agentId });

        return pageFailure("effect", "STALE", STALE_SENTENCE);
      }

      return result.ok
        ? { ok: true, value: pageOutcome(result.value) }
        : { ok: false, failure: settledFailure(result.failure) };
    },
  };
}

/**
 * Run one compaction action for the settings route, or report that it is not one.
 *
 * @param actions the process's two verbs
 * @param action the validated action name
 * @param params the action's unread parameters
 * @returns the page's settled answer, or `undefined` when another arm owns it
 */
export async function runCompactionSettingsAction(
  actions: CompactionSettingsActions,
  action: string,
  params: unknown,
): Promise<unknown | undefined> {
  if (!isCompactionSettingsAction(action)) return undefined;

  if (action === "readCompactionSettings") {
    const request = readCompactionReadRequest(params);

    return request === null
      ? pageFailure("read", "INVALID", MALFORMED_SENTENCE)
      : actions.readCompactionSettings(request);
  }

  const request = readCompactionWriteRequest(params);

  return request === null
    ? pageFailure("save", "INVALID", MALFORMED_SENTENCE)
    : actions.writeCompactionSettings(request);
}
