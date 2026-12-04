/**
 * The host-side client of the child's session-settings toolset action.
 *
 * Why this is its own module
 *   The agent dispatcher injects a `writeToolset` port; the settings page owns
 *   the same child action over the same message family. This module is the one
 *   host-side caller that is not a document: it builds the `settings.action`
 *   request the page builds, correlates the `session.result` answer the page
 *   correlates, and settles the reading the page's own writer settles. The
 *   assembly composes it; the dispatcher never sees the wire.
 *
 * Why the reading is narrowed rather than trusted
 *   The answer crossed a process boundary as JSON. A reading this build cannot
 *   read is reported as a failure rather than passed along as a zero, and the
 *   three arms of the rule list and the toolset catalogue stay distinct: an
 *   unreadable list is not "none".
 *
 * Why the connection is checked twice
 *   The child checks the generation too. This side checks it before sending (a
 *   stale click never reaches the child) and again when the answer lands (a
 *   write tagged with the previous connection must not settle as this one's).
 */

import type {
  AgentToolsetWriter,
  SessionSettingsFailureCode,
  SessionSettingsReading,
  SessionSettingsSettled,
  SessionToolsetWriteRequest,
} from "@haruyuki/core";

import {
  DEFAULT_TIMERS,
  countOf,
  liveConnectionOf,
  messageOf,
  nullableTextOf,
  recordOf,
  textOf,
  type AgentCommandConnectionSource,
  type AgentCommandFrame,
  type AgentCommandLog,
  type AgentCommandTimers,
} from "./agent-command-wire.js";

/** The settings action that writes one conversation's toolset preference. */
const TOOLSET_ACTION = "writeToolset";

/** How long a toolset write may stay unanswered before it is reported unconfirmed. */
const DEFAULT_TOOLSET_TIMEOUT_MS = 30_000;

/** One rule row, as the settled reading declares it. */
type RuleRow = Extract<
  SessionSettingsReading["rules"],
  { readonly state: "listed" }
>["rules"][number];

/** One toolset choice, as the settled reading declares it. */
type ToolsetChoice = Extract<
  SessionSettingsReading["toolsets"],
  { readonly state: "listed" }
>["choices"][number];

/** What this client needs from the host. */
export interface AgentCommandToolsetWriterDeps {
  /** The runtime's live connection. */
  readonly source: AgentCommandConnectionSource;
  /** Carry one session request to the child serving a home. */
  readonly sessionRequest: (home: string, payload: string) => boolean;
  /** Diagnostic sink; codes and ids only. */
  readonly log?: AgentCommandLog;
  /** Timer seam; defaults to the environment's own. */
  readonly timers?: AgentCommandTimers;
  /** Budget for one write; defaults to {@link DEFAULT_TOOLSET_TIMEOUT_MS}. */
  readonly timeoutMs?: number;
}

/** The port the dispatcher injects, plus the frame reader that settles it. */
export interface AgentCommandToolsetWriter {
  /** The writer, in the session settings action's own shape. */
  readonly write: AgentToolsetWriter;
  /** Take one frame; only this client's answers settle a pending write. */
  ingest(frame: AgentCommandFrame): void;
  /** Fail every pending write and stop reading. */
  dispose(): void;
}

/** @param value a candidate rule type @returns whether the reading may carry it */
function isRuleType(value: unknown): value is RuleRow["type"] {
  return value === "allow" || value === "alwaysAsk" || value === "ask" || value === "deny";
}

/** @param value a candidate rule scope @returns whether the reading may carry it */
function isRuleScope(value: unknown): value is RuleRow["scope"] {
  return value === "project" || value === "local" || value === "user" || value === "session";
}

/** @param value a candidate lock @returns whether the reading may carry it */
function isModeLock(value: unknown): value is SessionSettingsReading["permissionModeLock"] {
  return (
    value === "unlocked" || value === "locked" || value === "unreported" || value === "unreadable"
  );
}

/**
 * Read one settled reading's rule list.
 *
 * The three arms are kept apart on purpose: an unreadable list is not "none",
 * and a caller handed the second for the first would state the engine has no
 * rules.
 *
 * @param value the wire value
 * @returns the list, or `null` when the shape is not one this build reads
 */
function ruleListOf(value: unknown): SessionSettingsReading["rules"] | null {
  const record = recordOf(value);

  if (record === null) return null;

  if (record["state"] === "none") return { state: "none" };

  if (record["state"] === "unreadable") {
    const reason = record["reason"];

    return typeof reason === "string" ? { state: "unreadable", reason } : null;
  }

  if (record["state"] !== "listed" || !Array.isArray(record["rules"])) return null;

  const rules: RuleRow[] = [];

  for (const entry of record["rules"]) {
    const row = recordOf(entry);

    if (row === null) return null;

    const rule = textOf(row["rule"]);

    if (rule === null || !isRuleType(row["type"]) || !isRuleScope(row["scope"])) return null;

    rules.push({ rule, type: row["type"], scope: row["scope"] });
  }

  return { state: "listed", rules };
}

/**
 * Read one settled reading's toolset catalogue.
 *
 * @param value the wire value
 * @returns the catalogue, or `null` when the shape is not one this build reads
 */
function toolsetListOf(value: unknown): SessionSettingsReading["toolsets"] | null {
  const record = recordOf(value);

  if (record === null) return null;

  if (record["state"] === "absent") return { state: "absent" };

  if (record["state"] === "unreadable") {
    const reason = record["reason"];

    return typeof reason === "string" ? { state: "unreadable", reason } : null;
  }

  if (record["state"] !== "listed" || !Array.isArray(record["choices"])) return null;

  const choices: ToolsetChoice[] = [];

  for (const entry of record["choices"]) {
    const row = recordOf(entry);

    if (row === null) return null;

    const id = textOf(row["id"]);
    const label = textOf(row["label"]);

    if (id === null || label === null) return null;

    choices.push({ id, label });
  }

  return { state: "listed", choices };
}

/**
 * @param value whatever carried an optional count
 * @returns the count, `null` when the field is absent or null, or `undefined` when mistyped
 */
function nullableCountOf(value: unknown): number | null | undefined {
  if (value === null) return null;

  return countOf(value) ?? undefined;
}

/**
 * Read one settled toolset reading from the child's answer.
 *
 * @param value the wire value
 * @returns the reading the writer type declares, or `null` when unreadable
 */
function readingOf(value: unknown): SessionSettingsReading | null {
  const record = recordOf(value);

  if (record === null) return null;

  const scope = recordOf(record["scope"]);
  const generation = countOf(record["generation"]);
  const permissionMode = nullableTextOf(record["permissionMode"]);
  const lockField = record["permissionModeLock"];
  const cwd = nullableTextOf(record["cwd"]);
  const cwdRevision = nullableCountOf(record["cwdRevision"]);
  const toolsetPreference = nullableTextOf(record["toolsetPreference"]);
  const rules = ruleListOf(record["rules"]);
  const toolsets = toolsetListOf(record["toolsets"]);

  if (scope === null || generation === null) return null;

  const agentId = textOf(scope["agentId"]);
  const conversationId = textOf(scope["conversationId"]);

  if (agentId === null || conversationId === null) return null;
  if (permissionMode === undefined || cwd === undefined || cwdRevision === undefined) return null;
  if (toolsetPreference === undefined) return null;
  if (rules === null || toolsets === null) return null;

  // An absent lock is "the host did not state it", never "unlocked": silence
  // about a permission gate is not permission.
  const permissionModeLock = lockField === undefined ? "unreported" : lockField;

  if (!isModeLock(permissionModeLock)) return null;

  return {
    scope: { agentId, conversationId },
    generation,
    permissionMode,
    permissionModeLock,
    rules,
    cwd,
    cwdRevision,
    toolsets,
    toolsetPreference,
  };
}

/** One toolset write waiting for the child's answer. */
interface PendingToolsetWrite {
  readonly resolve: (settled: SessionSettingsSettled<SessionSettingsReading>) => void;
  readonly home: string;
  readonly generation: number;
  readonly timer: unknown;
}

/**
 * @param phase the step that failed
 * @param code the closed failure code
 * @param detail the English diagnostic, or `null`
 * @returns one failed settled write
 */
function failure(
  phase: "read" | "save" | "effect",
  code: SessionSettingsFailureCode,
  detail: string | null,
): SessionSettingsSettled<SessionSettingsReading> {
  return { ok: false, failure: { phase, code, detail } };
}

/**
 * Build the client over the child's settings action wire.
 *
 * @param deps the live connection, the session request path and the timer seam
 * @returns the writer and its frame reader
 */
export function createAgentCommandToolsetWriter(
  deps: AgentCommandToolsetWriterDeps,
): AgentCommandToolsetWriter {
  const timers = deps.timers ?? DEFAULT_TIMERS;
  const budget = deps.timeoutMs ?? DEFAULT_TOOLSET_TIMEOUT_MS;
  const pending = new Map<string, PendingToolsetWrite>();
  let sequence = 0;

  /** @param code the diagnostic code @param detail optional structured fields */
  function report(code: string, detail?: Record<string, unknown>): void {
    try {
      deps.log?.(code, detail);
    } catch {
      // A diagnostic sink must never fail a write.
    }
  }

  const write: AgentToolsetWriter = async (
    request: SessionToolsetWriteRequest,
  ): Promise<SessionSettingsSettled<SessionSettingsReading>> => {
    const connection = liveConnectionOf(deps.source);

    if (connection === null) {
      return failure(
        "save",
        "engine-unreachable",
        "no current connection was available for the toolset write",
      );
    }

    const agentId = request.scope.agentId;
    const conversationId = request.scope.conversationId;

    if (
      typeof agentId !== "string" ||
      agentId === "" ||
      typeof conversationId !== "string" ||
      conversationId === "" ||
      request.generation !== connection.generation
    ) {
      return failure(
        "save",
        "invalid-scope",
        "the toolset request did not name the current session",
      );
    }

    sequence += 1;

    const requestId = `agent-toolset-${sequence}`;
    let payload: string;

    try {
      payload = JSON.stringify({
        kind: "settings.action",
        requestId,
        action: TOOLSET_ACTION,
        params: request,
      });
    } catch {
      return failure("save", "invalid-preference", "the toolset request could not be encoded");
    }

    return await new Promise((resolve) => {
      const timer = timers.setTimeout(() => {
        if (!pending.has(requestId)) return;

        pending.delete(requestId);
        report("AGENT_COMMAND_TOOLSET_TIMEOUT", { requestId });
        resolve(failure("effect", "engine-timeout", "the toolset write was not confirmed in time"));
      }, budget);

      pending.set(requestId, {
        resolve,
        home: connection.home,
        generation: connection.generation,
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
        failure(
          "save",
          "engine-unreachable",
          "the child was not there to receive the toolset write",
        ),
      );
    });
  };

  /** Settle one pending write from one `session.result` frame. */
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

    const connection = liveConnectionOf(deps.source);

    if (
      connection === null ||
      connection.home !== entry.home ||
      connection.generation !== entry.generation
    ) {
      // The write may have landed; the connection that could prove it is gone.
      report("AGENT_COMMAND_TOOLSET_STALE", { requestId });
      entry.resolve(
        failure(
          "effect",
          "no-status",
          "the connection changed before the toolset write was confirmed",
        ),
      );
      return;
    }

    if (kind === "settings.action.failed") {
      entry.resolve(failure("save", "engine-refused", textOf(body["message"])));
      return;
    }

    const settled = recordOf(body["value"]);

    if (settled === null) {
      entry.resolve(failure("effect", "engine-unreadable", "the toolset answer was not readable"));
      return;
    }

    if (settled["ok"] !== true) {
      const reported = recordOf(settled["failure"]);
      const detail = reported === null ? null : nullableTextOf(reported["detail"]);

      entry.resolve(failure("save", "engine-refused", typeof detail === "string" ? detail : null));
      return;
    }

    const reading = readingOf(settled["value"]);

    if (reading === null) {
      entry.resolve(failure("effect", "engine-unreadable", "the toolset reading was not readable"));
      return;
    }

    entry.resolve({ ok: true, value: reading });
  }

  return {
    write,
    ingest,
    dispose() {
      for (const entry of pending.values()) {
        timers.clearTimeout(entry.timer);
        entry.resolve(
          failure(
            "effect",
            "no-status",
            "the extension is shutting down before the toolset write was confirmed",
          ),
        );
      }

      pending.clear();
    },
  };
}
