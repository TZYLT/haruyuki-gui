/**
 * The settings page's compaction verbs, hosted in the extension host.
 *
 * ## Why these two verbs run here and not in the core child
 *
 * A compaction reading belongs to one agent under one engine home and one
 * connection generation. The extension host is the process that already holds
 * that pair for every other agent-scoped write (see `./agent-command-owner.ts`):
 * its runtime answers `connection()` with the live home and generation, and
 * `invoke(home, call)` refuses a call for a home that is no longer current. The
 * core child, by contrast, is rebuilt per engine lifetime and has no home of its
 * own, so running the same protocol there would need a second home accessor and
 * a second fence. This module therefore asks the shared verbs over the host's
 * own source and adds no transport of its own: the page's route to it is the
 * settings action family the host already carries.
 *
 * ## Why the shared module does the reading and writing
 *
 * What the engine stores, what a whole-percent edit means on the wire, and what
 * makes a write a fact rather than a request are wire properties with one
 * answer. They live in the core's compaction-settings module, which performs the
 * read-patch-read and its own connection fence. A copy here would be a second
 * answer to "did the change land", and the two would disagree the first time
 * either was edited. This file supplies the host's ports and maps the result; it
 * owns no protocol.
 *
 * ## Why a late answer is discarded instead of drawn
 *
 * The page stamps a request with the agent, home and generation it captured.
 * Before anything is sent, this module refuses a target that is not the live
 * one. After the answer, it checks the same pair again: a read or write that
 * comes back after the reader switched agents or homes, or after the engine
 * child restarted, is a fact about a target that is no longer on screen. A read
 * is reported as a read failure and a write as an effect failure -- never as a
 * confirmed value -- so the page keeps the previous reading and re-reads.
 *
 * ## Why an agent id is not enough
 *
 * Engine ids are plain strings, so the same id names another record in another
 * home. A request for an agent the document is not bound to is refused before a
 * byte moves, and the shared module is handed the captured scope rather than a
 * freshly read one, so its own fence can compare the two.
 *
 * ## What this module deliberately does not do
 *
 * It does not draw, wait on a clock, write a file or keep the engine's text. It
 * adds no message family: the two action names below travel through the
 * settings action family the page already uses. It reads no secret and issues
 * only the two agent capabilities the shared module already issues.
 */

import type { AgentCommandInvoker, CommandCall, CommandReply } from "@haruyuki/core";

import {
  readCompactionSettings,
  writeCompactionSettings,
  type CompactionSettingsFailure as CoreCompactionFailure,
  type CompactionSettingsReading as CoreCompactionReading,
  type CompactionSettingsWriteOutcome as CoreCompactionOutcome,
} from "../../../../packages/core/src/conversation/compaction-settings-actions.js";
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
} from "../../../../packages/ui/src/page/settings/compaction-settings-state.js";

/** The page's two verbs, re-published so a wiring file imports one contract. */
export type CompactionSettingsVerbs = CompactionSettingsActions;

/** The two settings action names this module answers. */
export const COMPACTION_SETTINGS_ACTION_NAMES = [
  "readCompactionSettings",
  "writeCompactionSettings",
] as const;

/** One action name this module answers. */
export type CompactionSettingsActionName = (typeof COMPACTION_SETTINGS_ACTION_NAMES)[number];

/** Longest agent id this module forwards, matching the settings page's bound. */
export const COMPACTION_MAX_AGENT_ID = 256;

/** Longest home token this module forwards; homes are paths or path keys. */
export const COMPACTION_MAX_HOME = 4096;

/** Longest mode word this module will carry back to the engine. */
export const COMPACTION_MAX_MODE = 64;

/** The fixed sentence for a target that is no longer the live one. */
export const STALE_SENTENCE =
  "The connection changed; the settings were not read from the current engine.";

/** The fixed sentence for a request this host cannot read. */
export const MALFORMED_SENTENCE = "That settings request could not be read.";

/** The fixed sentence for a target that names no agent or no connection. */
export const INVALID_TARGET_SENTENCE =
  "The compaction settings request names no agent or no connection.";

/** Everything the verbs need from the shell that owns the connection. */
export interface CompactionSettingsFacts {
  /** One validated command on the live channel. */
  readonly invoke: AgentCommandInvoker;
  /** The connection currently served, read at each fence. A throw means "none". */
  readonly connection: () => CompactionScope;
  /** The agent this document is bound to, or `null` before one is confirmed. */
  readonly agentId: () => string | null;
  /** Diagnostic sink: codes and ids only, never a stored value. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The host's own source, narrowed to the two facts these verbs need. */
export interface CompactionSettingsSource {
  /** The live engine home, generation and phase. */
  connection(): { readonly home: string; readonly generation: number; readonly phase?: string };
  /** One command, answered by the current child. */
  invoke(home: string, call: CommandCall): Promise<CommandReply>;
}

/** What the dispatcher needs from the extension host. */
export interface CompactionSettingsDispatchDeps {
  /** The runtime's own connection and command port. */
  readonly source: CompactionSettingsSource;
  /** The agent this document is bound to, or `null` before one is confirmed. */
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
 * Read one captured connection.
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
 * Read one read request out of the page's parameters.
 *
 * @param value the unread request
 * @returns the request, or `null` when it is not exactly one
 */
export function readCompactionReadRequest(value: unknown): CompactionReadRequest | null {
  return targetOf(value);
}

/**
 * Read one write request out of the page's parameters.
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
 * The page branches on six codes; the command layer has twelve. "Not connected"
 * and "the channel is gone" are the same reader-facing fact, a request that
 * never reached the engine is not a refusal, and every other classified failure
 * is either "the engine refused" or "we cannot tell".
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
 * `INVALID_TARGET` and `INVALID_VALUE` are the page's `INVALID`: the request was
 * refused locally and nothing travelled. A stale target is `STALE`. A read or
 * write that travelled keeps the phase the shared module reported and folds the
 * transport code, so the page can tell "not connected" from "the engine said no".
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
 * Both shapes name the same stored facts; the shared module is the authority,
 * and this projection exists so the page contract stays the page's.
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
 * The shared module can report that the re-read named another agent; the page's
 * mismatch list has no such field, because an answer about another agent is not
 * a field-level disagreement. Such a report becomes an unconfirmed save with an
 * empty mismatch list, which the page draws as "the change could not be
 * re-read" -- the honest conclusion, never a confirmation.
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
 * A host that cannot state a connection answers with a placeholder that cannot
 * equal any captured scope, so the shared module's fence refuses rather than
 * sending into a channel whose identity is unknown.
 *
 * @param facts the host's facts
 * @returns the live scope
 */
function liveScope(facts: CompactionSettingsFacts): CompactionScope {
  try {
    const connection = facts.connection();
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
 * @param facts the host's facts
 * @param agentId the agent the request names
 * @param scope the connection the page captured
 * @param phase which step is asking
 * @returns the refusal, or `null` when the request may travel
 */
function fence(
  facts: CompactionSettingsFacts,
  agentId: string,
  scope: CompactionScope,
  phase: "read" | "save",
): CompactionSettled<never> | null {
  const current = facts.agentId();

  if (current === null || current !== agentId) {
    return pageFailure(phase, "STALE", STALE_SENTENCE);
  }

  const live = liveScope(facts);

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
 * @param facts the host's facts
 * @param request the request the page sent
 * @returns whether a late answer still belongs to that surface
 */
function targetIsCurrent(facts: CompactionSettingsFacts, request: CompactionReadRequest): boolean {
  return facts.agentId() === request.agentId && sameScope(liveScope(facts), request.scope);
}

/** Report one host-side discard; a broken sink never fails a page request. */
function reportFailure(
  facts: CompactionSettingsFacts,
  code: string,
  detail?: Record<string, unknown>,
): void {
  try {
    facts.log?.(code, detail);
  } catch {
    // A diagnostic sink is not allowed to fail a page request.
  }
}

/**
 * Build the two verbs over one shell's port and identity facts.
 *
 * The returned object is exactly the page's `CompactionSettingsActions`, so a
 * host that already has an `invoke` and a live connection (the extension host,
 * or a child that gained a home accessor) can inject it without this module
 * knowing which process it runs in.
 *
 * @param facts the command port plus the host's identity facts
 * @returns the page's two verbs
 */
export function createCompactionSettingsActions(
  facts: CompactionSettingsFacts,
): CompactionSettingsActions {
  /** The shared module's port: the same command path and the same fence. */
  const port = {
    invoke: (call: CommandCall) => facts.invoke(call),
    connection: () => liveScope(facts),
  };

  return {
    async readCompactionSettings(request) {
      const refusal = fence(facts, request.agentId, request.scope, "read");
      if (refusal !== null) return refusal;

      const result = await readCompactionSettings(port, {
        agentId: request.agentId,
        scope: { home: request.scope.home, generation: request.scope.generation },
      });

      if (!targetIsCurrent(facts, request)) {
        reportFailure(facts, "COMPACTION_SETTINGS_READ_DISCARDED", { agentId: request.agentId });

        return pageFailure("read", "STALE", STALE_SENTENCE);
      }

      return result.ok
        ? { ok: true, value: pageValue(result.value) }
        : { ok: false, failure: settledFailure(result.failure) };
    },

    async writeCompactionSettings(request) {
      const refusal = fence(facts, request.agentId, request.scope, "save");
      if (refusal !== null) return refusal;

      const result = await writeCompactionSettings(port, {
        agentId: request.agentId,
        scope: { home: request.scope.home, generation: request.scope.generation },
        ...(request.mode === undefined ? {} : { mode: request.mode }),
        ...(request.percent === undefined ? {} : { percent: request.percent }),
      });

      if (!targetIsCurrent(facts, request)) {
        reportFailure(facts, "COMPACTION_SETTINGS_WRITE_DISCARDED", { agentId: request.agentId });

        return pageFailure("effect", "STALE", STALE_SENTENCE);
      }

      return result.ok
        ? { ok: true, value: pageOutcome(result.value) }
        : { ok: false, failure: settledFailure(result.failure) };
    },
  };
}

/**
 * Read a runtime source's connection as a scope.
 *
 * @param source the narrowed runtime source
 * @returns the live scope, or an unusable placeholder
 */
function sourceScope(source: CompactionSettingsSource): CompactionScope {
  try {
    const connection = source.connection();
    const home = textOf(connection.home, COMPACTION_MAX_HOME);
    const generation = generationOf(connection.generation);

    return home === null || generation === null
      ? { home: "", generation: -1 }
      : { home, generation };
  } catch {
    return { home: "", generation: -1 };
  }
}

/**
 * Build the extension host's dispatcher over the workspace runtime.
 *
 * The invoke wrapper reads the live home at each call, so a command never names
 * a home captured when the page mounted; the runtime checks the same facts again
 * and refuses a call whose connection moved during the hop.
 *
 * @param deps the runtime's connection and command port, plus the bound agent
 * @returns the page's two verbs
 */
export function createCompactionSettingsDispatch(
  deps: CompactionSettingsDispatchDeps,
): CompactionSettingsVerbs {
  return createCompactionSettingsActions({
    invoke: (call) => deps.source.invoke(sourceScope(deps.source).home, call),
    connection: () => sourceScope(deps.source),
    agentId: deps.agentId,
    ...(deps.log === undefined ? {} : { log: deps.log }),
  });
}

/**
 * Run one compaction action for the settings route, or report that it is not one.
 *
 * @param actions the host's two verbs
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
