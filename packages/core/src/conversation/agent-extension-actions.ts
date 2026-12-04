/**
 * The agent-configuration verbs a command surface runs: apply a personality,
 * rewrite the system prompt (and recompile the conversation it belongs to),
 * change the toolset preference, and read the subagent runs of a conversation.
 *
 * Why these verbs live in the core
 *   Both shells offer the same four tasks, and each one is a fact about the
 *   engine, not about the process asking: which capability takes a personality,
 *   what a recompile does to a system prompt that was already written, what the
 *   toolset reading states, and where a subagent run is read from. A copy in
 *   each shell would be two answers to "did it take effect", and the two shells
 *   would disagree the first time one of them was edited.
 *
 * Why the personality verb still has a "not available" branch
 *   The row is registered, so the call is typed and forwarded. It can still be
 *   refused before a byte moves: an engine older than the row does not offer the
 *   capability, and the command door then answers that the runtime does not have
 *   it. That is not a request the reader built wrong and no retry changes it, so
 *   it is reported as its own branch rather than folded into "the engine said
 *   no": a surface can name the missing piece and keep the input.
 *
 * Why a written field is always read back
 *   A positive reply means the engine answered, not that the record moved. The
 *   system prompt is done when the agent reads back stating it. The toolset is
 *   done when the settled reading names the preference that was asked for, under
 *   the pair and the generation the page captured. The personality has no
 *   independent reading at all: it is not an agent field, it is a rewrite of the
 *   memory repository, so the answer's own flags are the only evidence and this
 *   module never claims a second one.
 *
 * Why "requires a recompile" is a result and not a side effect
 *   The engine applies a written system prompt, and a personality commit, at an
 *   application point: an already running conversation keeps the prefix it
 *   compiled. Whether to pay for a recompile, and what to tell the reader about
 *   it, is a product decision the caller owns. This module therefore states the
 *   consequence as data and offers the recompile as a separate verb.
 *
 * What this module deliberately does not do
 *   It does not own the toolset catalogue, its validation or its scoped write:
 *   those stay with the session settings actions, whose contract is taken here
 *   unchanged. It does not project the effective toolset, because that fact
 *   belongs to the device status rather than to this reading. It does not read
 *   the subagent configuration list at all: that list is drawn from the engine
 *   home's definition files, no capability carries it, and it is out of scope
 *   here rather than approximated - the runtime's own run table is the only
 *   subagent fact this module reports.
 *
 * Why the fence and the delivery classification are spelled again here
 *   They belong with the agent verbs, and the module that has them keeps them
 *   private. Duplicating a fence is a real cost, so this is recorded rather than
 *   hidden: when both modules land, the fence should move next to the first one
 *   and be imported by the second. Until then a second private copy is cheaper
 *   than an exported helper that only one caller may change.
 */

import type { CapabilityInput, SubagentEntity } from "@haruyuki/protocol";

import type { CommandCall, CommandReply } from "../command/types.js";
import type { CapabilityName } from "../engine/client/capability-names.js";
import type { SessionSettingsSettled } from "../engine/client/conversation-settings.js";
import type {
  SessionSettingsReading,
  SessionToolsetWriteRequest,
} from "../engine/client/session-settings-reading.js";
import type { AgentCommandInvoker, AgentConnection } from "./agent-command-actions.js";

/** The capability that patches one agent, and the one that reads it back. */
const AGENT_UPDATE: CapabilityName = "agent.update";
const AGENT_GET: CapabilityName = "agent.get";

/**
 * The capability that rewrites one agent's personality memory.
 *
 * Registered in the contract, so it is typed rather than spelled as a loose
 * string: a row that moves or disappears is a compile error here, and the wire id
 * stays in the generated table instead of in this module.
 */
const AGENT_PERSONALITY_APPLY: CapabilityName = "agent.personalityApply";

/**
 * The presets the registered input accepts, narrowest set first to widest.
 *
 * Typed against the contract row rather than re-spelled, so a preset the contract
 * stops offering cannot linger here as a call that is always refused. The tuple
 * is still local because the runtime needs values to compare, and a build whose
 * engine handler accepts fewer presets refuses the rest with its own reason.
 */
export const AGENT_PERSONALITY_PRESETS = [
  "blank",
  "kawaii",
  "linus",
  "memo",
  "tutorial",
] as const satisfies readonly CapabilityInput<"agent.personalityApply">["personality"][];

/** One personality preset from {@link AGENT_PERSONALITY_PRESETS}. */
export type AgentPersonalityPreset = (typeof AGENT_PERSONALITY_PRESETS)[number];

/**
 * The engine's closed vocabulary for a refused personality switch.
 *
 * Mirrored rather than imported: the engine is a separate program with its own
 * build, and a shared type would mean this repository cannot compile against a
 * different engine artefact. The mirror is checked by a test that walks all five,
 * so a value added on the engine side and never seen here is caught when the
 * answer is read, not when a reader meets an unhandled string.
 */
export const AGENT_PERSONALITY_REFUSAL_REASONS = [
  "apply_failed",
  "busy",
  "dirty_worktree",
  "memfs_disabled",
  "unknown_personality",
] as const;

/** One refusal reason from {@link AGENT_PERSONALITY_REFUSAL_REASONS}. */
export type AgentPersonalityRefusalReason = (typeof AGENT_PERSONALITY_REFUSAL_REASONS)[number];

/**
 * Every way these verbs can fail.
 *
 * The code is the branch key a page maps to its own copy; `detail` is the English
 * sentence for a log or a diagnostic and is never translated. `CAPABILITY_UNAVAILABLE`
 * is kept apart from `REFUSED` because the recoveries are opposite: the first is
 * this build's own missing registration and no retry will help, the second is the
 * engine saying no and the reader may be able to change that.
 */
export const AGENT_EXTENSION_FAILURE_CODES = [
  "INVALID_TARGET",
  "STALE_TARGET",
  "EMPTY_SYSTEM_PROMPT",
  "UNKNOWN_PRESET",
  "CAPABILITY_UNAVAILABLE",
  "REFUSED",
  "UNREADABLE",
  "UNCONFIRMED",
  "READ_BACK_MISMATCH",
  "TOOLSET_REFUSED",
  "SUBAGENTS_UNREADABLE",
] as const;

/** One failure code from {@link AGENT_EXTENSION_FAILURE_CODES}. */
export type AgentExtensionFailureCode = (typeof AGENT_EXTENSION_FAILURE_CODES)[number];

/** One failed verb. */
export interface AgentExtensionFailure {
  readonly ok: false;
  /** Which kind of failure, so a surface can pick its own sentence and recovery. */
  readonly code: AgentExtensionFailureCode;
  /** English ASCII detail for a log; the engine's own words when it gave any. */
  readonly detail: string;
  /**
   * Whether a request was handed to a port before this failure.
   *
   * True does not mean the engine took it: it means a surface must not say
   * "nothing was written" without re-reading, because the request left this
   * process.
   */
  readonly sent: boolean;
  /**
   * The engine's own refusal vocabulary, when it refused a personality switch.
   *
   * Present only for a personality refusal, and only with one of
   * {@link AGENT_PERSONALITY_REFUSAL_REASONS}: a client branches on this field,
   * so the raw exception text stays in `detail` instead of being smuggled here.
   */
  readonly reason?: AgentPersonalityRefusalReason;
}

/** One verb's answer: a value, or the failure with its code. */
export type AgentExtensionResult<T> =
  { readonly ok: true; readonly value: T } | AgentExtensionFailure;

/**
 * The connection an agent or conversation belongs to.
 *
 * The same two fields the agent verbs travel with, spelled as the type they are:
 * an id is a plain string, so the same id names another record in another home,
 * and a generation moves when the engine child restarts. A verb here reads it
 * before and after, so a late answer is never reported as a fact about the
 * target the reader is looking at now.
 */
export type AgentExtensionConnection = AgentConnection;

/** One agent a page may act on, plus the connection the page captured it under. */
export interface AgentExtensionTarget {
  /** The engine's agent id. */
  readonly agentId: string;
  /** The home and generation the id was captured from. */
  readonly scope: AgentExtensionConnection;
}

/** One agent, its conversation, and the connection the page captured them under. */
export interface AgentConversationTarget extends AgentExtensionTarget {
  /** The engine's conversation id; `default` is the implicit one. */
  readonly conversationId: string;
}

/** Everything the wire half of this module needs; the module owns no socket. */
export interface AgentExtensionPort {
  /** The host's command path, in the same shape the agent verbs take. */
  readonly invoke: AgentCommandInvoker;
  /** The live connection, read at each fence; a throw is treated as "not current". */
  readonly connection: () => AgentExtensionConnection;
}

/**
 * The toolset write, taken from the session settings actions unchanged.
 *
 * Structural rather than an import of the actions object: a shell hands in the
 * one function, exactly as it already does for the settings surface, and this
 * module stays buildable without the rest of that surface. The request and the
 * reading are its own types, so a change there is a compile error here.
 */
export type AgentToolsetWriter = (
  request: SessionToolsetWriteRequest,
) => Promise<SessionSettingsSettled<SessionSettingsReading>>;

/** Everything the toolset verb needs. */
export interface AgentToolsetPort {
  /** The host's session settings action, unmodified. */
  readonly writeToolset: AgentToolsetWriter;
  /** The live connection, read at each fence; a throw is treated as "not current". */
  readonly connection: () => AgentExtensionConnection;
}

/** One applied personality: the engine's own account of what changed. */
export interface AgentPersonalityApplied {
  /** The agent the rewrite was asked for. */
  readonly agentId: string;
  /** The memory repository actually changed; a no-op switch reports `false`. */
  readonly changed: boolean;
  /**
   * The preset is in effect for the next turn without a recompile.
   *
   * Deliberately not the same as `changed`: the local memory path registers a
   * commit and still applies at an application point.
   */
  readonly applied: boolean;
  /**
   * A recompile is needed before the change reaches a frozen prefix.
   *
   * The engine states this per answer; it does not follow from `changed` here,
   * because a build may one day apply without one and this side would then be
   * blocking a recompile nobody needs. The maintenance action requests one
   * when the reader confirms it.
   */
  readonly requiresRecompile: boolean;
}

/** One written system prompt, as the record reads back. */
export interface AgentSystemPromptWritten {
  /** The agent as the read-back stated it. */
  readonly agentId: string;
  /** The system prompt the record now states, verbatim. */
  readonly system: string;
  /**
   * Whether the running conversation still holds the prefix it compiled.
   *
   * `true` for every accepted write, and the claim is exactly that narrow: the
   * write edited the agent record and recompiled nothing, so whatever the
   * conversation compiled before is still what it runs. It is not a claim that
   * the prompt changed - a reader who retyped the same text gets the same answer,
   * and the engine can tell a no-op recompile from a real one when it runs. Stated
   * as data because the decision to pay for a recompile belongs to the caller.
   */
  readonly requiresRecompile: boolean;
  /** What proved the write: the engine's correlated reply, or only the reading. */
  readonly confirmation: "answered" | "readback";
}

/** One settled toolset write, as the settings reading states it. */
export interface AgentToolsetWritten {
  /** The pair the reading is about, as the reading itself states it. */
  readonly agentId: string;
  readonly conversationId: string;
  /** The preference the engine recorded, or `null` when the reading lacks one. */
  readonly preference: string | null;
  /** The offered toolsets, or why there is no catalogue to draw. */
  readonly toolsets: SessionSettingsReading["toolsets"];
}

/**
 * Where a toolset's *effective* value comes from, for a caller that needs it.
 *
 * The settled reading carries the preference and the catalogue, not the concrete
 * toolset in force; that one is carried by the device status projection. Naming
 * it here keeps a surface from inventing a reading this module does not have.
 */
export const AGENT_EFFECTIVE_TOOLSET_SOURCE = "device-status currentToolset" as const;

/** The subagent runs of one conversation, as the runtime published them. */
export interface AgentSubagentRuns {
  /** The conversation the runs were asked about. */
  readonly conversationId: string;
  /**
   * The runs, in the order the engine reported them.
   *
   * Passed through unchanged: an empty array is a real answer ("none were
   * delegated"), and the reader of these rows already decides which statuses
   * count as work in progress.
   */
  readonly runs: readonly SubagentEntity[];
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns it when it is a non-blank string */
function nonEmptyText(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * One failure value.
 *
 * @param code the branch key
 * @param detail the English sentence for a log
 * @param extra whether a request was sent, and the engine's refusal reason
 * @returns the failure
 */
function failure(
  code: AgentExtensionFailureCode,
  detail: string,
  extra: { readonly sent?: boolean; readonly reason?: AgentPersonalityRefusalReason } = {},
): AgentExtensionFailure {
  const base: AgentExtensionFailure = { ok: false, code, detail, sent: extra.sent === true };

  return extra.reason === undefined ? base : { ...base, reason: extra.reason };
}

/**
 * The live connection a getter states, or `null` when it could not be read.
 *
 * A host that throws from its connection getter is treated as having no current
 * binding: nothing may be written or reported under a binding this side cannot
 * name.
 *
 * @param connection the host's live-connection getter
 * @returns the live connection, or `null`
 */
function liveConnection(
  connection: () => AgentExtensionConnection,
): AgentExtensionConnection | null {
  try {
    return connection();
  } catch {
    return null;
  }
}

/**
 * Whether the captured connection is still the live one.
 *
 * @param connection the host's live-connection getter
 * @param scope the connection the page captured
 * @returns whether a write or a late reading still belongs to that page
 */
function isCurrent(
  connection: () => AgentExtensionConnection,
  scope: AgentExtensionConnection,
): boolean {
  return isCurrentOn(liveConnection(connection), scope);
}

/**
 * Whether a captured connection can be named at all.
 *
 * @param scope the connection a page captured
 * @returns whether it names a home and a generation
 */
function connectionIsReadable(scope: AgentExtensionConnection): boolean {
  return (
    typeof scope === "object" &&
    scope !== null &&
    typeof scope.home === "string" &&
    scope.home !== "" &&
    Number.isSafeInteger(scope.generation) &&
    scope.generation >= 0
  );
}

/**
 * Whether a target names an agent and a connection.
 *
 * @param target the page's captured agent and connection
 * @returns whether the target may be acted on
 */
function targetIsReadable(target: AgentExtensionTarget): boolean {
  return (
    typeof target.agentId === "string" &&
    target.agentId !== "" &&
    typeof target.scope === "object" &&
    target.scope !== null &&
    connectionIsReadable(target.scope)
  );
}

/**
 * Whether a target names a conversation and a connection.
 *
 * @param target the page's captured conversation and connection
 * @returns whether the target may be acted on
 */
function conversationTargetIsReadable(target: AgentConversationTarget): boolean {
  return (
    targetIsReadable(target) &&
    typeof target.conversationId === "string" &&
    target.conversationId !== ""
  );
}

/** The failing arm of {@link CommandReply}: what a refusal is made of. */
type RefusedReply = Extract<CommandReply, { readonly ok: false }>;

/** What one request produced, before the verb decides what it means. */
type SentAnswer =
  | { readonly kind: "answered"; readonly data: unknown }
  | { readonly kind: "not-answered"; readonly reply: CommandReply }
  | { readonly kind: "refused"; readonly detail: string; readonly reply: RefusedReply }
  | { readonly kind: "threw"; readonly detail: string };

/**
 * Issue one request and classify only its delivery, not its meaning.
 *
 * @param port the host's port
 * @param call the capability and body
 * @returns the classified answer
 */
async function send(port: AgentExtensionPort, call: CommandCall): Promise<SentAnswer> {
  let reply: CommandReply;

  try {
    reply = await port.invoke(call);
  } catch (thrown: unknown) {
    return {
      kind: "threw",
      detail:
        thrown instanceof Error && thrown.message !== ""
          ? thrown.message
          : "the command path failed without a message",
    };
  }

  if (!reply.ok) {
    return {
      kind: "refused",
      detail: reply.engineText ?? reply.detail ?? `the engine refused the request (${reply.code})`,
      reply,
    };
  }

  return reply.completion === "answered"
    ? { kind: "answered", data: reply.data }
    : { kind: "not-answered", reply };
}

/**
 * The failure a request that never produced a usable answer is reported as.
 *
 * @param answer the classified answer
 * @param sent whether a request was written before this failure
 * @returns the failure
 */
function unanswered(answer: SentAnswer, sent: boolean): AgentExtensionFailure {
  if (answer.kind === "refused") return failure("REFUSED", answer.detail, { sent });
  if (answer.kind === "threw") return failure("UNREADABLE", answer.detail, { sent });

  return failure("UNCONFIRMED", "the engine did not answer the request.", { sent });
}

/**
 * Why a personality call was stopped before the engine ever saw it.
 *
 * The command door has two ways to say "not here": the build has no such row, or
 * the row exists and this runtime does not offer it. Neither is a request the
 * reader built wrong, and neither improves on retry, so both are reported as the
 * same branch with the sentence that names which one happened.
 *
 * @param answer the classified answer
 * @returns the reason sentence, or `null` when the door forwarded the call
 */
function capabilityRefusal(answer: SentAnswer): string | null {
  if (answer.kind !== "refused") return null;

  if (answer.reply.code === "COMMAND_UNKNOWN_CAPABILITY") {
    return "this build registers no personality capability, so the request was refused before it was sent.";
  }

  if (answer.reply.code === "COMMAND_CAPABILITY_UNAVAILABLE") {
    return "this runtime does not offer the personality capability, so the request was not sent.";
  }

  return null;
}

/**
 * The agent id a `agent.get`-style payload names, if it names one.
 *
 * @param data the answered payload
 * @returns the agent object, or `null` when the payload has none
 */
function agentBodyOf(data: unknown): Record<string, unknown> | null {
  const agent = isRecord(data) ? data["agent"] : undefined;

  return isRecord(agent) ? agent : null;
}

/**
 * @param value any value @returns whether it is one of the presets this engine offers
 */
function isPreset(value: string): value is AgentPersonalityPreset {
  for (const preset of AGENT_PERSONALITY_PRESETS) {
    if (preset === value) return true;
  }

  return false;
}

/**
 * @param value any value @returns it when it is a boolean
 */
function booleanOf(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

/**
 * Apply one personality preset to one agent's memory repository.
 *
 * The engine rewrites the repository and answers with its own account: `changed`
 * for the commit, `applied` for "in effect for the next turn", and
 * `requiresRecompile` for the frozen prefix. There is no second reading to take -
 * a personality is not an agent field - so this verb reports exactly those flags
 * and nothing it did not see.
 *
 * A refusal carries the engine's own closed reason, so a surface can point at the
 * memory switch for `memfs_disabled`, at an uncommitted repository for
 * `dirty_worktree`, and at "wait" for `busy`. None of them is retried here: a
 * retry of a busy switch is a second concurrent rewrite.
 *
 * @param port the host's port
 * @param target the agent and the connection it was captured under
 * @param preset the preset the reader chose
 * @returns the engine's account of the switch, or the failure
 */
export async function applyAgentPersonality(
  port: AgentExtensionPort,
  target: AgentExtensionTarget,
  preset: string,
): Promise<AgentExtensionResult<AgentPersonalityApplied>> {
  if (!targetIsReadable(target)) {
    return failure("INVALID_TARGET", "the target names no agent and no connection.");
  }

  if (!isPreset(preset)) {
    return failure("UNKNOWN_PRESET", "the preset is not one the engine offers.", {
      reason: "unknown_personality",
    });
  }

  if (!isCurrent(port.connection, target.scope)) {
    return failure(
      "STALE_TARGET",
      "the connection this target was captured under is no longer current.",
    );
  }

  const answer = await send(port, {
    capability: AGENT_PERSONALITY_APPLY,
    body: { agent_id: target.agentId, personality: preset },
  });

  const refusedBeforeSend = capabilityRefusal(answer);

  if (refusedBeforeSend !== null) {
    return failure("CAPABILITY_UNAVAILABLE", refusedBeforeSend);
  }

  if (answer.kind !== "answered") return unanswered(answer, true);

  if (!isRecord(answer.data)) {
    return failure("UNREADABLE", "the engine returned no personality answer.", { sent: true });
  }

  const payload = answer.data;
  const changed = booleanOf(payload["changed"]);
  const applied = booleanOf(payload["applied"]);
  const requiresRecompile = booleanOf(payload["requires_recompile"]);

  if (changed === null || applied === null || requiresRecompile === null) {
    return failure("UNREADABLE", "the personality answer did not state its outcome.", {
      sent: true,
    });
  }

  // A refusal that travelled is not the only late arrival: the binding may have
  // moved while the rewrite ran, and the answer then belongs to the page that
  // asked rather than to the one being drawn.
  if (!isCurrent(port.connection, target.scope)) {
    return failure("STALE_TARGET", "the connection changed while the personality was applied.", {
      sent: true,
    });
  }

  return {
    ok: true,
    value: { agentId: target.agentId, changed, applied, requiresRecompile },
  };
}

/**
 * Write one agent's system prompt and read it back.
 *
 * The value is written as the reader typed it, including its leading and trailing
 * spacing: a system prompt is prose, and a trim here would silently edit text the
 * reader is looking at. Only a blank value is refused, because a blank prompt is
 * a different operation the engine does not offer under this field.
 *
 * @param port the host's port
 * @param target the agent and the connection it was captured under
 * @param system the prompt the reader typed
 * @returns the record as it reads back, or the failure
 */
export async function writeAgentSystemPrompt(
  port: AgentExtensionPort,
  target: AgentExtensionTarget,
  system: string,
): Promise<AgentExtensionResult<AgentSystemPromptWritten>> {
  if (!targetIsReadable(target)) {
    return failure("INVALID_TARGET", "the target names no agent and no connection.");
  }

  if (system.trim() === "") {
    return failure("EMPTY_SYSTEM_PROMPT", "a system prompt cannot be blank.");
  }

  if (!isCurrent(port.connection, target.scope)) {
    return failure(
      "STALE_TARGET",
      "the connection this target was captured under is no longer current.",
    );
  }

  const written = await send(port, {
    capability: AGENT_UPDATE,
    body: { agent_id: target.agentId, body: { system } },
  });

  const read = await send(port, {
    capability: AGENT_GET,
    body: { agent_id: target.agentId },
  });

  // A moved binding, or a home that no longer holds the id, is the reading's
  // answer even when the write was positive: reporting it as the record the
  // reader sees would attribute somebody else's agent to this page.
  const readBody = read.kind === "answered" ? agentBodyOf(read.data) : null;
  const readId = isRecord(readBody) ? nonEmptyText(readBody["id"]) : null;

  if (!isCurrent(port.connection, target.scope) || (readId !== null && readId !== target.agentId)) {
    return failure(
      "STALE_TARGET",
      "the connection or the agent moved while the prompt was being written.",
      {
        sent: true,
      },
    );
  }

  const stated = isRecord(readBody) ? readBody["system"] : undefined;

  if (typeof stated === "string" && stated === system) {
    return {
      ok: true,
      value: {
        agentId: target.agentId,
        system: stated,
        requiresRecompile: true,
        confirmation: written.kind === "answered" ? "answered" : "readback",
      },
    };
  }

  if (written.kind === "refused") {
    return failure("REFUSED", written.detail, { sent: true });
  }

  if (written.kind === "threw") {
    return failure("UNREADABLE", written.detail, { sent: true });
  }

  if (read.kind !== "answered") return unanswered(read, true);

  return failure("READ_BACK_MISMATCH", "the system prompt did not read back as it was written.", {
    sent: true,
  });
}

/**
 * Change one conversation's toolset preference and report the settled reading.
 *
 * The catalogue, the accepted preference ids and the refusal without sending all
 * stay with the session settings action: this verb re-reads nothing it was not
 * given. What it adds is the fence - the pair and the generation the page
 * captured, checked before the write and again on the reading - and the reading's
 * own scope check, because a settled value about another pair is not a
 * confirmation.
 *
 * @param port the host's toolset action
 * @param target the pair and the connection it was captured under
 * @param preference the preference id the reader chose
 * @returns the settled reading, or the failure
 */
export async function writeAgentToolset(
  port: AgentToolsetPort,
  target: AgentConversationTarget,
  preference: string,
): Promise<AgentExtensionResult<AgentToolsetWritten>> {
  if (!conversationTargetIsReadable(target)) {
    return failure("INVALID_TARGET", "the target names no conversation and no connection.");
  }

  const captured = target.scope;
  const live = liveConnection(port.connection);

  if (live === null || live.home !== captured.home || live.generation !== captured.generation) {
    return failure(
      "STALE_TARGET",
      "the connection this target was captured under is no longer current.",
    );
  }

  const settled = await port.writeToolset({
    scope: { agentId: target.agentId, conversationId: target.conversationId },
    generation: captured.generation,
    preference,
  });

  if (!settled.ok) {
    const { phase, code, detail } = settled.failure;
    const stated = detail === null ? "" : `: ${detail}`;

    return failure(
      "TOOLSET_REFUSED",
      `the session settings action refused (${phase}/${code})${stated}`,
      {
        sent: true,
      },
    );
  }

  const reading = settled.value;

  if (reading.generation !== captured.generation) {
    return failure("STALE_TARGET", "the reading was stamped with another connection generation.", {
      sent: true,
    });
  }

  if (
    reading.scope.agentId !== target.agentId ||
    reading.scope.conversationId !== target.conversationId
  ) {
    return failure("READ_BACK_MISMATCH", "the settled reading is about another conversation.", {
      sent: true,
    });
  }

  if (reading.toolsetPreference !== preference) {
    return failure(
      "READ_BACK_MISMATCH",
      "the toolset preference did not read back as it was written.",
      {
        sent: true,
      },
    );
  }

  return {
    ok: true,
    value: {
      agentId: target.agentId,
      conversationId: target.conversationId,
      preference: reading.toolsetPreference,
      toolsets: reading.toolsets,
    },
  };
}

/** Everything the subagent reading needs; the table is the runtime's own. */
export interface AgentSubagentPort {
  /** The runtime's published runs for one conversation, or `null` when unpublished. */
  readonly subagents: (conversationId: string) => readonly SubagentEntity[] | null;
  /** The live connection, read at each fence. */
  readonly connection: () => AgentExtensionConnection;
}

/** One conversation a page may read runs from, plus the captured connection. */
export interface AgentSubagentTarget {
  /** The engine's conversation id; `default` is the implicit one. */
  readonly conversationId: string;
  /** The home and generation the id was captured from. */
  readonly scope: AgentExtensionConnection;
}

/**
 * Read the subagent runs of one conversation from the runtime's own table.
 *
 * A projection, not a request: the runtime publishes this table as state, and the
 * core already folds it for the transcript. `null` and an empty array are kept
 * apart on purpose - one means the table has not been published for this
 * conversation, the other means nothing was delegated, and a surface that showed
 * the first as the second would tell the reader a run does not exist.
 *
 * The lookup key is the conversation id alone, which is the key the runtime
 * publishes under; two agents that both name a conversation `default` are the
 * same key there, and this verb does not invent a disambiguation the source does
 * not offer.
 *
 * @param port the runtime's table and the live connection
 * @param target the conversation and the connection it was captured under
 * @returns the runs, or the failure
 */
export function readSubagentRuns(
  port: AgentSubagentPort,
  target: AgentSubagentTarget,
): AgentExtensionResult<AgentSubagentRuns> {
  if (
    typeof target.conversationId !== "string" ||
    target.conversationId === "" ||
    typeof target.scope !== "object" ||
    target.scope === null ||
    !connectionIsReadable(target.scope)
  ) {
    return failure("INVALID_TARGET", "the target names no conversation and no connection.");
  }

  const live = liveConnection(port.connection);

  if (!isCurrentOn(live, target.scope)) {
    return failure(
      "STALE_TARGET",
      "the connection this target was captured under is no longer current.",
    );
  }

  const runs = port.subagents(target.conversationId);

  if (runs === null) {
    return failure(
      "SUBAGENTS_UNREADABLE",
      "this conversation has no published subagent table yet.",
    );
  }

  // A table published by the previous connection is not this page's table, even
  // when the lookup key matches: the runs belong to the runtime that published
  // them.
  if (!isCurrentOn(liveConnection(port.connection), target.scope)) {
    return failure("STALE_TARGET", "the connection changed while the runs were read.");
  }

  return { ok: true, value: { conversationId: target.conversationId, runs } };
}

/**
 * Whether a connection read once still matches the captured one.
 *
 * @param live the connection as it was read, or `null` when unreadable
 * @param scope the connection the page captured
 * @returns whether they name the same home and generation
 */
function isCurrentOn(
  live: AgentExtensionConnection | null,
  scope: AgentExtensionConnection,
): boolean {
  return live !== null && live.home === scope.home && live.generation === scope.generation;
}
