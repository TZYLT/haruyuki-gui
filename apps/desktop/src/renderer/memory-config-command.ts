/**
 * The desktop pane's `/memory config` words: the sleep-time reflection record,
 * read from the engine and written back through one shared client.
 *
 * ## Why the section drives the core client rather than a settings verb
 *
 * The record is per agent and has no settings-page action of its own, so there is
 * no route for a page to mount; the two capabilities belong to the command layer
 * and the client that decodes them lives in `packages/core`. This section is
 * therefore a `send` over the pane's own command client plus that client's two
 * verbs: the names of the capabilities, the shape of both answers and the
 * classification of a refusal stay in one package, and this file never spells a
 * wire name. The import is the package's browser-safe `reflection` entry, the same
 * way the conversation host imports `compaction`: the renderer may not pull the
 * package root, which reaches the engine transport and once blanked the window.
 *
 * ## Why a bare word reads and every write names its key
 *
 * A command that changes a stored value has to be asked for, so `/memory config`
 * with no argument only reads. Each write names the key it changes
 * (`trigger`, `steps`, `compaction`, `delete-session`, `timeout`) and
 * exactly one value; `steps` also selects the `step-count` trigger, because the
 * engine keeps a step count as that mode's interval and would otherwise ignore
 * the number. A misspelt key, a missing value or a word this build does not know
 * is refused here, before anything is sent, and the reader's line stays in front
 * of them.
 *
 * ## Why a write prints the engine's own answer and not the request
 *
 * The engine answers a patch with the record it now holds, and the shared client
 * then reads the record again. That read is what this receipt prints. When the
 * read could not be made the client says so (`confirmed: false`) and the receipt
 * prints the patch answer with the sentence "written, not read back" — never
 * "applied". A value the engine did not report is printed as "not reported": the
 * decoder keeps it `null` rather than defaulting it, and this file will not
 * invent the zero it does not have.
 *
 * ## Why every other failure keeps the host's sentence
 *
 * A refusal is the engine's own reason (an invalid step count, a trigger this
 * engine no longer accepts), and a transport failure is the shell's own
 * classified sentence. Both are shown verbatim, because they are the only text
 * that can say what to change.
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
import {
  createDomainActionCatalog,
  type DomainActionCatalog,
  type DomainActionGroup,
  type ReloadCommandResult,
} from "@haruyuki/ui";

import type { CommandReply, CommandResult, EngineClientErrorCode } from "@haruyuki/core";

import { createCommandClient } from "./command.js";
import {
  domainActionSection,
  type PaneCommandSection,
} from "./conversation-command-composition.js";

/** The canonical path, in the spelling the command tree declares. */
export const MEMORY_CONFIG_PATH = "memory config";

/**
 * The one path this section advertises.
 *
 * The kind is `write` because the word can change a stored value; the bare
 * spelling only reads, and the row's gate is the stricter of the two.
 */
const MEMORY_CONFIG_ACTIONS: DomainActionGroup = {
  domain: "memory",
  actions: [{ action: "config", kind: "write", path: MEMORY_CONFIG_PATH }],
};

/** The typed table this section advertises. */
export const DESKTOP_MEMORY_CONFIG_COMMAND_CATALOG: DomainActionCatalog =
  createDomainActionCatalog(MEMORY_CONFIG_ACTIONS);

/** The keywords a write may name, in the order this file documents them. */
const CONFIG_KEYS = ["trigger", "steps", "compaction", "delete-session", "timeout"] as const;

/** One keyword a write may name. */
type ConfigKey = (typeof CONFIG_KEYS)[number];

/** What one typed line asks for. */
type ConfigPlan =
  | { readonly kind: "read" }
  | { readonly kind: "write"; readonly key: ConfigKey; readonly value: string }
  | { readonly kind: "refused"; readonly reason: string };

/** The one member of the preload bridge this section uses. */
export interface MemoryConfigCommandBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** The confirmed pair the request is filed under. */
export interface MemoryConfigCommandBinding {
  readonly agentId: string;
  readonly conversationId: string;
}

/** What the window supplies to build one pane's section. */
export interface MemoryConfigCommandSectionInput {
  /** The preload bridge, or `null` when the page has none. */
  readonly bridge: MemoryConfigCommandBridge | null;
  /** The pane's confirmed binding, or `null` before one is settled. */
  readonly binding: MemoryConfigCommandBinding | null;
}

/** The sentence a word is refused with when its value is unusable. */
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
 * A bare line reads. A write is exactly two words: the key and its value. Every
 * other arity is refused with this shell's usage sentence, so a reader who typed
 * a bare key learns what to add without a request leaving the page.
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
    return {
      kind: "refused",
      reason: `unknown key "${key}". ${usageOf()}`,
    };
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
  // The engine's own reason is the only text that names what to change; a
  // classified transport failure has no engine sentence and shows its own.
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
 * The receipt for one read.
 *
 * @param reading the record, or `null`
 * @param scope the agent it belongs to
 * @returns the text the input area draws
 */
export function memoryConfigReadReceipt(
  reading: ReflectionSettingsReading | null,
  scope: ReflectionScope,
): string {
  return recordLines(reading, scope).join("\n");
}

/**
 * The receipt for one accepted write.
 *
 * The values are the engine's answer after the write. When the read made after
 * it did not answer, the receipt says so in the same breath as the values, so a
 * patch the engine accepted is never presented as a state it confirmed.
 *
 * @param key the keyword the reader named
 * @param value the value they asked for
 * @param scope the agent the record belongs to
 * @param reading what the write (and its read) answered
 * @returns the text the input area draws
 */
export function memoryConfigWriteReceipt(
  key: ConfigKey,
  value: string,
  scope: ReflectionScope,
  reading: {
    readonly settings: ReflectionSettingsReading | null;
    readonly confirmed: boolean;
  },
): string {
  const lines = [`wrote ${key} = ${value}`];

  if (!reading.confirmed) {
    lines.push("written, not read back: the read after the write did not answer");
  }

  return [...lines, ...recordLines(reading.settings, scope)].join("\n");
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
 * Narrow one bridge reply into the command result the shared client reads.
 *
 * The bridge is older than this surface: it answers with a code set that the
 * shared client's classification does not own, so a code outside it is reported
 * as a send failure rather than forwarded as a classification this build never
 * made. A reply that only said "accepted" carries no answer to read, which is a
 * malformed response for a request/reply capability rather than an empty one.
 *
 * @param reply the renderer command client's answer
 * @returns the result the shared client consumes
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
      detail: reply.detail ?? "the command channel refused the request",
      ...(reply.engineText === undefined ? {} : { engineText: reply.engineText }),
    },
  };
}

/* The section --------------------------------------------------------------- */

/**
 * Turn one named change into the patch a write sends.
 *
 * The contract makes the trigger and the step count part of every patch, so a
 * write of any other key restates what the engine currently holds for those two
 * instead of sending a patch that would be missing a required member.
 *
 * @param key the keyword the reader named
 * @param value the value they typed
 * @param baseline the record the read before the write reported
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

/**
 * Run one typed line against the shared client.
 *
 * @param actions the two verbs
 * @param scope the bound agent and conversation
 * @param args everything the reader typed after the path
 * @returns the receipt, or the refusal that keeps the reader's line
 */
async function runWord(
  actions: ReflectionSettingsActions,
  scope: ReflectionScope,
  args: string,
): Promise<ReloadCommandResult> {
  const plan = planOf(args);

  if (plan.kind === "refused") return { kind: "refused", reason: plan.reason };

  const current = await actions.read(scope);

  if (!current.ok) return { kind: "refused", reason: failureSentence(current.error) };

  if (plan.kind === "read") {
    return { kind: "completed", output: memoryConfigReadReceipt(current.value, scope) };
  }

  const patch = patchOf(plan.key, plan.value, current.value);

  if (patch === null) {
    return {
      kind: "refused",
      reason:
        "the engine reported no trigger or step count for this agent, so a patch would be missing a required member. Read the record first, then ask again.",
    };
  }

  const written = await actions.write(scope, patch);

  if (!written.ok) return { kind: "refused", reason: failureSentence(written.error) };

  return {
    kind: "completed",
    output: memoryConfigWriteReceipt(plan.key, plan.value, scope, written.value),
  };
}

/**
 * Build the section one pane composes for `/memory config`.
 *
 * @param input the pane's bridge and confirmed binding
 * @returns the section, or `undefined` when the pane has nothing to send with
 */
export function buildMemoryConfigCommandSection(
  input: MemoryConfigCommandSectionInput,
): PaneCommandSection | undefined {
  const { bridge, binding } = input;

  if (bridge === null || binding === null) return undefined;

  const client = createCommandClient(bridge);

  const port: ReflectionSettingsPort = {
    send: async (request) =>
      resultOf(
        await client.invoke(
          request.capability,
          request.body as Record<string, unknown>,
          request.runtime,
        ),
      ),
  };

  const actions = createReflectionSettings(port);
  const scope: ReflectionScope = {
    agentId: binding.agentId,
    conversationId: binding.conversationId,
  };

  return domainActionSection({
    catalog: DESKTOP_MEMORY_CONFIG_COMMAND_CATALOG,
    run: (_action, args) => runWord(actions, scope, args),
  });
}
