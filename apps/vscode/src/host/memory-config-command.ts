/**
 * The panel's `/memory config` words: the sleep-time reflection record the engine
 * keeps, read and written over the panel's own live command route.
 *
 * ## Why the words go through the shared client
 *
 * The record has no settings-page action of its own, so there is no mount for the
 * panel to reuse. The two capabilities belong to the command layer: the client
 * that names them, decodes both answers and classifies a refusal is the shared
 * one in `packages/core`, and this module supplies only the transport (the live
 * child's validated command port) and the receipt wording. It spells no wire name
 * and re-implements no decode.
 *
 * ## Why a bare word reads and every write names its key
 *
 * A command that changes a stored value has to be asked for, so `/memory config`
 * with no argument only reads. A write is exactly two words: the key
 * (`trigger`, `steps`, `compaction`, `delete-session`, `timeout`) and
 * one value. `steps` also selects the `step-count` trigger, because the engine
 * keeps a step count as that mode's interval and would otherwise ignore the
 * number. Anything else is refused here, before a request is sent, and the
 * reader's line stays in front of them.
 *
 * ## Why a write answers the state after it, and says so when it could not
 *
 * The engine answers a patch with the record it now holds, and the shared client
 * reads the record again. That read is what the receipt prints. When the read
 * could not be made the client reports `confirmed: false` and the receipt says
 * "written, not read back", so an accepted patch is never presented as a state
 * the engine confirmed. A value the engine did not report prints as "not
 * reported" rather than as a zero this host invented.
 *
 * ## Why an unreachable engine is a refusal here
 *
 * The words need one live connection to name a home and a validated command port.
 * Without it this module answers a sentence and sends nothing, the same way the
 * other engine-backed owners do, instead of leaving the page waiting.
 */

import {
  createReflectionSettings,
  REFLECTION_TRIGGERS,
  type ReflectionScope,
  type ReflectionSettingsActions,
  type ReflectionSettingsFailure,
  type ReflectionSettingsPatch,
  type ReflectionSettingsPort,
  type ReflectionSettingsReading,
  type ReflectionTrigger,
} from "@haruyuki/core/reflection";
import type {
  CommandCall,
  CommandReply,
  CommandResult,
  EngineClientErrorCode,
} from "@haruyuki/core";

import type { PanelCommandDispatch, PanelCommandScope } from "../shared/panel-command-messages.js";
import type { AgentCommandSource } from "./agent-command-owner.js";
import type { PanelCommandChainDispatch, PanelCommandChainOwner } from "./panel-command-chain.js";

/** The canonical path, in the spelling the command tree declares. */
export const MEMORY_CONFIG_PATH = "memory config";

/** The owner id the panel action table names for this row. */
export const MEMORY_CONFIG_COMMAND_OWNER = "memory-config" as const;

/** The keywords a write may name. */
const CONFIG_KEYS = ["trigger", "steps", "compaction", "delete-session", "timeout"] as const;

/** One keyword a write may name. */
type ConfigKey = (typeof CONFIG_KEYS)[number];

/** What one typed line asks for. */
type ConfigPlan =
  | { readonly kind: "read" }
  | { readonly kind: "write"; readonly key: ConfigKey; readonly value: string }
  | { readonly kind: "refused"; readonly reason: string };

/** What the dispatcher reads. */
export interface MemoryConfigCommandDispatchDeps {
  /** The workspace runtime's live connection and validated command port. */
  readonly source: AgentCommandSource;
  /** Diagnostic sink; codes only, never the engine's text. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The sentence a page without a live connection is refused with. */
const NOT_CONNECTED_TEXT =
  "the engine is not connected, so the reflection settings were not read. Start the runtime, then run the command again.";

/** The usage sentence every malformed line is refused with. */
function usageOf(): string {
  return "usage: /memory config [trigger <off|step-count|compaction-event> | steps <count, which selects the step-count trigger> | compaction <on|off> | delete-session <on|off> | timeout <minutes>]";
}

/** @param value one value @param allowed the accepted spellings @returns whether it is one */
function isOneOf<T extends string>(value: string, allowed: readonly T[]): value is T {
  return (allowed as readonly string[]).includes(value);
}

/** @param value one word @returns its non-negative whole number, or `null` */
function countOf(value: string): number | null {
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

/** @param value one word @returns the flag it spells, or `null` */
function flagOf(value: string): boolean | null {
  if (value === "on") return true;
  if (value === "off") return false;
  return null;
}

/**
 * Read one typed line into a plan.
 *
 * @param args everything the reader typed after the path
 * @returns the plan, or the refusal
 */
function planOf(args: string): ConfigPlan {
  const words = args.trim() === "" ? [] : args.trim().split(/\s+/);

  if (words.length === 0) return { kind: "read" };

  const [key, value, ...rest] = words;

  if (key === undefined || value === undefined || rest.length > 0) {
    return { kind: "refused", reason: usageOf() };
  }

  const named = CONFIG_KEYS.find((candidate) => candidate === key);

  if (named === undefined) {
    return { kind: "refused", reason: `unknown key "${key}". ${usageOf()}` };
  }

  if (named === "trigger" && !isOneOf(value, REFLECTION_TRIGGERS)) {
    return {
      kind: "refused",
      reason: `the trigger must be one of ${REFLECTION_TRIGGERS.join(", ")}. ${usageOf()}`,
    };
  }

  if ((named === "compaction" || named === "delete-session") && flagOf(value) === null) {
    return { kind: "refused", reason: `\`${named}\` takes on or off. ${usageOf()}` };
  }

  if ((named === "steps" || named === "timeout") && countOf(value) === null) {
    return {
      kind: "refused",
      reason: `\`${named}\` takes a non-negative whole number. ${usageOf()}`,
    };
  }

  return { kind: "write", key: named, value };
}

/** @param failure one classified failure @returns the sentence to show */
function failureSentence(failure: ReflectionSettingsFailure): string {
  return failure.engineText ?? failure.message;
}

/** @param value a reported flag @returns how the receipt spells it */
function flagText(value: boolean | null): string {
  if (value === null) return "not reported";
  return value ? "yes" : "no";
}

/** @param value a reported count @returns how the receipt spells it */
function countText(value: number | null, unit = ""): string {
  if (value === null) return "not reported";
  return unit === "" ? String(value) : `${String(value)} ${unit}`;
}

/**
 * One record, as the receipt prints it.
 *
 * @param reading the record the engine reported, or `null` when it said it holds none
 * @param scope the agent the record belongs to
 * @returns the receipt's lines
 */
function recordLines(reading: ReflectionSettingsReading | null, scope: ReflectionScope): string[] {
  if (reading === null) {
    return [`the engine reported no sleep-time reflection record for agent ${scope.agentId}`];
  }

  return [
    `sleep-time reflection for agent ${reading.agentId}`,
    `  trigger: ${reading.trigger}`,
    `  steps: ${String(reading.stepCount)}`,
    `  after a compaction: ${flagText(reading.onCompaction)}`,
    `  every user messages: ${countText(reading.everyUserMessages)}`,
    `  delete the session on success: ${flagText(reading.deleteSessionOnSuccess)}`,
    `  timeout: ${countText(reading.timeoutMinutes, "minutes")}`,
  ];
}

/**
 * Turn one named change into the patch a write sends.
 *
 * The contract makes the trigger and the step count part of every patch, so a
 * write of any other key restates what the engine currently holds for those two.
 *
 * @param key the keyword the reader named
 * @param value the value they typed
 * @param baseline the record read before the write
 * @returns the patch, or `null` when the baseline cannot supply its required half
 */
function patchOf(
  key: ConfigKey,
  value: string,
  baseline: ReflectionSettingsReading | null,
): ReflectionSettingsPatch | null {
  // A step count is the `step-count` mode's interval and the engine keeps the
  // stored interval for that mode only, so this word states the mode as well as
  // the count. Everything else keeps the mode the record already has.
  if (key === "steps") {
    const steps = countOf(value);
    return steps === null ? null : { trigger: "step-count", stepCount: steps };
  }

  const trigger = key === "trigger" ? (value as ReflectionTrigger) : (baseline?.trigger ?? null);
  const stepCount = baseline?.stepCount ?? null;

  if (trigger === null || stepCount === null) return null;

  const patch = { trigger, stepCount };

  if (key === "compaction") return { ...patch, onCompaction: flagOf(value) ?? false };
  if (key === "delete-session") return { ...patch, deleteSessionOnSuccess: flagOf(value) ?? false };
  if (key === "timeout") return { ...patch, timeoutMinutes: countOf(value) ?? 0 };

  return patch;
}

/* The command port ---------------------------------------------------------- */

/** Every client code the core package classifies; anything else is a send failure. */
const ENGINE_CODES: ReadonlySet<string> = new Set<EngineClientErrorCode>([
  "TIMEOUT",
  "UNKNOWN_COMMAND",
  "REJECTED",
  "NOT_CONNECTED",
  "SEND_FAILED",
  "MALFORMED_RESPONSE",
  "AUTH_FAILED",
]);

/**
 * Write one answer as the command result the shared client consumes.
 *
 * @param reply the child's validated answer
 * @returns the result the shared client reads
 */
function resultOf(reply: CommandReply): CommandResult {
  if (reply.ok) {
    if (reply.completion !== "answered") {
      return {
        ok: false,
        error: {
          code: "MALFORMED_RESPONSE",
          detail: "the command was only accepted, so there is no answer to read",
        },
      };
    }

    return { ok: true, data: reply.data, raw: reply };
  }

  const code = reply.code;

  return {
    ok: false,
    error: {
      code: ENGINE_CODES.has(code) ? (code as EngineClientErrorCode) : "SEND_FAILED",
      detail: reply.detail ?? "the command port refused the request",
      ...(reply.engineText === undefined ? {} : { engineText: reply.engineText }),
    },
  };
}

/**
 * Build one port over the live child.
 *
 * @param source the live connection and validated command port
 * @param home the home the activation is serving
 * @returns the port the shared client sends through
 */
function portOf(source: AgentCommandSource, home: string): ReflectionSettingsPort {
  return {
    send: async (request) => {
      const call: CommandCall = {
        capability: request.capability,
        body: request.body as Record<string, unknown>,
        ...(request.runtime === undefined ? {} : { runtime: request.runtime }),
      };

      try {
        return resultOf(await source.invoke(home, call));
      } catch {
        return {
          ok: false,
          error: { code: "SEND_FAILED", detail: "the command port threw instead of answering" },
        };
      }
    },
  };
}

/* The dispatcher ------------------------------------------------------------ */

/**
 * Run one typed line against the shared client.
 *
 * @param actions the two verbs
 * @param scope the verified binding
 * @param args everything the reader typed after the path
 * @returns the panel's answer
 */
async function runWord(
  actions: ReflectionSettingsActions,
  scope: ReflectionScope,
  args: string,
): Promise<CommandReply> {
  const plan = planOf(args);

  if (plan.kind === "refused") return refused(plan.reason);

  const current = await actions.read(scope);

  if (!current.ok) return refused(failureSentence(current.error));

  if (plan.kind === "read") {
    return completed(recordLines(current.value, scope).join("\n"));
  }

  const patch = patchOf(plan.key, plan.value, current.value);

  if (patch === null) {
    return refused(
      "the engine reported no trigger or step count for this agent, so a patch would be missing a required member. Read the record first, then ask again.",
    );
  }

  const written = await actions.write(scope, patch);

  if (!written.ok) return refused(failureSentence(written.error));

  const lines = [`wrote ${plan.key} = ${plan.value}`];

  if (!written.value.confirmed) {
    lines.push("written, not read back: the read after the write did not answer");
  }

  return completed([...lines, ...recordLines(written.value.settings, scope)].join("\n"));
}

/** @param detail the English diagnostic @returns the refusal that keeps the line */
function refused(detail: string): CommandReply {
  return { ok: false, code: "REJECTED", detail };
}

/** @param output one receipt for the input area @returns the completed answer */
function completed(output: string): CommandReply {
  return { ok: true, completion: "answered", data: { output } };
}

/**
 * Build the dispatcher one panel command channel asks for this row.
 *
 * @param deps the live runtime, and the log sink when the caller supplies one
 * @returns the dispatcher
 */
export function createMemoryConfigCommandDispatch(
  deps: MemoryConfigCommandDispatchDeps,
): PanelCommandChainDispatch {
  const log = deps.log ?? ((): void => undefined);

  return {
    handles(path: string): boolean {
      return path === MEMORY_CONFIG_PATH;
    },

    async run(scope: PanelCommandScope, path: string, args: string): Promise<CommandReply> {
      if (path !== MEMORY_CONFIG_PATH) {
        return refused("this dispatcher does not carry that memory word");
      }

      const live = deps.source.connection();

      if (live.phase !== "connected" || live.home === "") {
        return refused(NOT_CONNECTED_TEXT);
      }

      const actions = createReflectionSettings(portOf(deps.source, live.home));

      try {
        return await runWord(
          actions,
          { agentId: scope.agentId, conversationId: scope.conversationId },
          args,
        );
      } catch (error) {
        // The shared client and the port resolve their failures; a throw here is
        // a wiring defect that happened before any state could change, so the
        // refusal keeps the reader's line instead of claiming an unknown write.
        log("memory-config-failed", { detail: "the reflection command threw unexpectedly" });
        return refused(error instanceof Error ? error.message : String(error));
      }
    },
  };
}

/**
 * Build the owner entry the panel command chain registers.
 *
 * @param deps the live runtime, and the log sink when the caller supplies one
 * @returns the owner entry
 */
export function createMemoryConfigCommandOwner(
  deps: MemoryConfigCommandDispatchDeps,
): PanelCommandChainOwner {
  const dispatch = createMemoryConfigCommandDispatch(deps);

  return { owner: MEMORY_CONFIG_COMMAND_OWNER, current: () => dispatch };
}

/** The panel dispatch type this module's `run` answers, named for readers. */
export type MemoryConfigCommandDispatch = PanelCommandDispatch;
