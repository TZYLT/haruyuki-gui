/**
 * Reading and writing one conversation's model, in the one place both shells
 * read it.
 *
 * The engine states a model in three places: a conversation's own `model`, an
 * agent's `model` (or `llm_config.model` on the older direct runtime), and the
 * catalogue's `updateArgs` for a variant's discovered effort. Reading those
 * fields is a property of the wire, so both shells must read them the same way
 * or one conversation would show two models depending on the shell. The host
 * keeps only its binding: which pair this pane may act on, and whether it is
 * still current.
 *
 * The implicit `default` conversation is never listed: its model is the agent's,
 * so a pane showing it reads the agent and reports `agent` as the scope. A write
 * is not believed until the engine states `applied_to` and the pair is re-read.
 *
 * Every failure is a value: the engine's own sentence is the only text that can
 * say why a model was refused, and a rejection would lose it at the first
 * `catch`.
 */

import { REASONING_EFFORTS, type CapabilityInput } from "@haruyuki/protocol";

import type { CommandCall, CommandReply } from "../command/types.js";
import { CONVERSATION_ACTION_CAPABILITIES } from "../engine/client/capability-names.js";

/** The efforts the protocol allows a model selection to name. */
export type ModelEffort = (typeof REASONING_EFFORTS)[number];

/** One model choice, as the catalogue and the write both state it. */
export type ConversationModelSelection = Pick<
  CapabilityInput<"model.update">["payload"],
  "reasoning_effort"
> & {
  readonly model_id: string;
  readonly model_handle: string;
};

/** What a pane shows for the conversation it draws. */
export interface ConversationModel {
  /** The handle the engine says is in force, or `null` when it named none. */
  readonly handle: string | null;
  /** The thinking effort in force, or `null` for the model's default. */
  readonly effort: ModelEffort | null;
  /**
   * Which entity the reading came from: `agent` for the implicit `default`
   * conversation, `conversation` for one the engine lists.
   */
  readonly scope: "agent" | "conversation";
}

/** One row of the engine's model catalogue, narrowed to what a picker draws. */
export interface ConversationModelOption {
  readonly id: string;
  readonly handle: string;
  readonly label: string;
  readonly effort: ModelEffort | null;
  /**
   * The efforts this row can be written with, when the engine said the model
   * accepts an override; empty when the row is a fixed variant.
   */
  readonly effortOverrides: readonly (ModelEffort | null)[];
  readonly isDefault: boolean;
}

/** One answer of the model family: a reading, or the sentence saying why not. */
export type ConversationModelResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string };

/**
 * One command, as a shell's host issues it.
 *
 * The narrow local alias rather than the package's `CommandCall`: a host that
 * binds a runtime cell hands in a function of its own, and this is the whole
 * shape the model calls need from it.
 */
export type ConversationModelInvoker = (call: CommandCall) => Promise<CommandReply>;

/** The agent and conversation a model reading or write is scoped to. */
export interface ConversationModelScope {
  readonly agentId: string;
  readonly conversationId: string;
}

type RecordValue = Readonly<Record<string, unknown>>;

/**
 * The sentence a caller shows when its binding moved while the write ran.
 *
 * The write path states it once here because both shells hand the reader the
 * same fact, and two spellings of "the pane you are looking at is no longer the
 * pane that asked" would be two different stories about one race.
 */
const BINDING_LOST = "This conversation is no longer bound.";

/** @param value any value @returns it as a record, or an empty record */
function record(value: unknown): RecordValue {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as RecordValue)
    : {};
}

/** @param value any value @returns it when it is a non-blank string */
function nonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** @param value any value @returns it when it is one of the protocol's efforts */
function modelEffort(value: unknown): ModelEffort | null {
  return REASONING_EFFORTS.find((effort) => effort === value) ?? null;
}

/**
 * The effort an entity's settings state.
 *
 * Two shapes are read because the engine keeps the same fact on
 * `model_settings.reasoning.reasoning_effort` and, on the older direct runtime,
 * directly as `reasoning_effort`. A reading that only knew one of them would
 * show "default" over a setting that is in force.
 *
 * @param settings any value the engine handed as a settings record
 * @returns the effort, or `null` when none is stated
 */
function readEffort(settings: unknown): ModelEffort | null {
  const value = record(settings);

  return modelEffort(record(value["reasoning"])["reasoning_effort"] ?? value["reasoning_effort"]);
}

/**
 * Issue one model call and read its answer.
 *
 * The completion check is part of the reading: a command written but never
 * answered has not told this side what happened, and returning its empty data
 * as a reading would draw "no model" over a question the engine never answered.
 *
 * @param invoke the host's command path
 * @param call the capability and body
 * @returns the answered data, or the refusal
 */
async function ask(
  invoke: ConversationModelInvoker,
  call: Parameters<ConversationModelInvoker>[0],
): Promise<ConversationModelResult<RecordValue>> {
  const reply = await invoke(call);

  if (!reply.ok) return { ok: false, reason: reply.engineText ?? reply.detail ?? reply.code };
  if (reply.completion !== "answered")
    return { ok: false, reason: "The engine did not confirm the request." };

  return { ok: true, value: record(reply.data) };
}

/**
 * Read the model a conversation reports it uses.
 *
 * @param invoke the host's command path
 * @param scope the pair this pane shows; `default` is read from the agent
 * @returns the reading, or the refusal
 */
export async function readConversationModel(
  invoke: ConversationModelInvoker,
  scope: ConversationModelScope,
): Promise<ConversationModelResult<ConversationModel>> {
  const ownedByAgent = scope.conversationId === "default";

  if (!ownedByAgent) {
    const reply = await ask(invoke, {
      capability: CONVERSATION_ACTION_CAPABILITIES.readConversation,
      body: { conversation_id: scope.conversationId },
    });

    if (!reply.ok) return reply;

    const conversation = record(reply.value["conversation"]);

    // The engine may answer about another row than the one asked for; a reading
    // of somebody else's conversation is not this pane's model.
    if (conversation["id"] !== scope.conversationId || conversation["agent_id"] !== scope.agentId) {
      return { ok: false, reason: "The engine did not return the conversation this pane shows." };
    }

    const handle = nonEmpty(conversation["model"]);

    if (handle !== null) {
      return {
        ok: true,
        value: {
          handle,
          effort: readEffort(conversation["model_settings"]),
          scope: "conversation",
        },
      };
    }
  }

  const reply = await ask(invoke, {
    capability: CONVERSATION_ACTION_CAPABILITIES.readAgent,
    body: { agent_id: scope.agentId },
  });

  if (!reply.ok) return reply;

  const agent = record(reply.value["agent"]);

  if (agent["id"] !== scope.agentId) {
    return { ok: false, reason: "The engine did not return the agent this pane shows." };
  }

  return {
    ok: true,
    value: {
      handle: nonEmpty(agent["model"]) ?? nonEmpty(record(agent["llm_config"])["model"]),
      effort: readEffort(agent["model_settings"]) ?? readEffort(agent["llm_config"]),
      // An ordinary conversation that named no model inherits the agent's, but
      // the pane is still showing that conversation; only `default` is the
      // agent's own.
      scope: ownedByAgent ? "agent" : "conversation",
    },
  };
}

/**
 * Read the model catalogue this engine offers.
 *
 * @param invoke the host's command path
 * @returns the rows a picker can draw, or the refusal
 */
export async function listConversationModels(
  invoke: ConversationModelInvoker,
): Promise<ConversationModelResult<readonly ConversationModelOption[]>> {
  const reply = await ask(invoke, {
    capability: CONVERSATION_ACTION_CAPABILITIES.listModels,
    body: {},
  });

  if (!reply.ok) return reply;

  const entries = reply.value["entries"];

  if (!Array.isArray(entries))
    return { ok: false, reason: "The engine did not return a model catalogue." };

  return {
    ok: true,
    value: entries.flatMap((entry: unknown) => {
      const row = record(entry);
      const handle = nonEmpty(row["handle"]);

      // A row with no handle cannot be written: it names no model the engine
      // could select. Dropping it is better than a picker row that cannot work.
      if (handle === null) return [];

      const settings = record(row["updateArgs"]);

      return [
        {
          id: nonEmpty(row["id"]) ?? handle,
          handle,
          label: nonEmpty(row["label"]) ?? handle,
          effort: readEffort(settings),
          // Only the proxied and OAuth provider families accept an explicit
          // effort; every other row is a fixed variant with no override.
          effortOverrides:
            settings["openai_compatible_proxy"] === true ||
            settings["provider_type"] === "chatgpt_oauth"
              ? [null, ...REASONING_EFFORTS]
              : [],
          isDefault: row["isDefault"] === true,
        },
      ];
    }),
  };
}

/**
 * Read one model selection a caller asked for, or `null` when it is unusable.
 *
 * The selection arrives from another process, so every field is checked rather
 * than trusted: a missing id or handle names nothing the engine could write,
 * and an effort outside the protocol's list is not one this build can ask for.
 * An absent effort and an explicit `null` are different statements -- "leave the
 * variant's own" and "the model's default" -- and both survive.
 *
 * @param raw the untrusted selection
 * @returns the selection, when every field it needs is the right kind
 */
export function modelSelectionOf(raw: unknown): ConversationModelSelection | null {
  const value = record(raw);
  const id = nonEmpty(value["model_id"]);
  const handle = nonEmpty(value["model_handle"]);
  const effort = value["reasoning_effort"];

  if (id === null || handle === null) return null;
  if (effort === undefined) return { model_id: id, model_handle: handle };
  if (effort === null) return { model_id: id, model_handle: handle, reasoning_effort: null };

  const checked = modelEffort(effort);

  return checked === null
    ? null
    : { model_id: id, model_handle: handle, reasoning_effort: checked };
}

/** What a write needs besides its invoker, its scope and the selection. */
export interface ConversationModelWriteOptions {
  /**
   * Whether the binding that asked is still the one this pane shows.
   *
   * Consulted after the engine answered and again after the read-back: a rebind
   * between those steps makes the reading about another binding, and reporting
   * it as this pane's would be a false claim. Absent for a caller with no fence.
   */
  readonly stillCurrent?: () => boolean;
}

/**
 * Write one model selection, confirm the scope the engine reports, and re-read
 * the same pair.
 *
 * @param invoke the host's command path
 * @param scope the pair this pane shows
 * @param selection the row and effort the reader chose
 * @param options the binding fence, when the host has one
 * @returns the confirmed reading, or the refusal
 */
export async function writeConversationModel(
  invoke: ConversationModelInvoker,
  scope: ConversationModelScope,
  selection: ConversationModelSelection,
  options: ConversationModelWriteOptions = {},
): Promise<ConversationModelResult<ConversationModel>> {
  const lost = (): ConversationModelResult<ConversationModel> => ({
    ok: false,
    reason: BINDING_LOST,
  });

  const reply = await ask(invoke, {
    capability: CONVERSATION_ACTION_CAPABILITIES.changeModel,
    body: { payload: selection },
    runtime: { agent_id: scope.agentId, conversation_id: scope.conversationId },
  });

  if (options.stillCurrent !== undefined && !options.stillCurrent()) return lost();
  if (!reply.ok) return reply;

  // Whether the engine wrote the agent or the conversation is not something this
  // side may assume from the id: it is stated in the answer, and the expected
  // value is the same rule the read path uses for `default`.
  const expected = scope.conversationId === "default" ? "agent" : "conversation";

  if (reply.value["applied_to"] !== expected || nonEmpty(reply.value["model_handle"]) === null) {
    return { ok: false, reason: "The engine did not confirm the model for this scope." };
  }

  const reading = await readConversationModel(invoke, scope);

  if (options.stillCurrent !== undefined && !options.stillCurrent()) return lost();

  return reading;
}
