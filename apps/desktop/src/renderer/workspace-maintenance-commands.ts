/**
 * The desktop window's half of the maintenance commands a page can run.
 *
 * Why this is a separate module
 *   The shared command table resolves `/doctor`, `/reflect`, `/memory init` and
 *   `/recompile` to paths; the shared run store draws the receipt. Neither of them
 *   knows which pane asked, which agent and conversation it shows, or which home
 *   and connection generation the commands belong to: those are the window's
 *   facts, settled when the runtime bound the pane. This module is the adapter
 *   between the two. It takes the confirmed binding from the window, turns a path
 *   and its argument text into one narrow request over the shell's maintenance
 *   route, and maps the answer into the three arms the page already draws.
 *
 * Why the request is built here and not by the page
 *   The route accepts a closed verb list and demands the pane claim its own bind
 *   issued. A page can name neither: it can only say which command the reader
 *   typed. The binding therefore supplies the agent, the conversation, the home
 *   and the generation, and the claim provider supplies the token; the page
 *   contributes the path and the reader's words. That is also why the request
 *   type is a union rather than one loose object — a verb cannot be sent without
 *   the target it needs.
 *
 * Why the declaration is read here as well
 *   The runtime's advertised command ids remain the main process's fact, and the
 *   route re-checks them before a byte moves. The window also subscribes to the
 *   same `view.supportedCommands` selector, so a slash command the runtime has
 *   not declared can be refused with a sentence naming that reason without a
 *   round trip. That copy is never the authority: it can be one frame stale, and
 *   a stale declaration only lets a request reach a route that refuses it anyway.
 *   Every path is still advertised for every complete binding, because
 *   hiding one here would replace the reason with a generic "not wired".
 *
 * Why a recompile is not confirmed here
 *   The native second confirmation belongs to the process that can show a
 *   dialog. A renderer that asked first would be asking a question the main
 *   process then asks again, and a modified renderer could skip it entirely. The
 *   request for a recompile therefore means "ask the reader", and the route's
 *   own `MAINTENANCE_COMMAND_UNCONFIRMED` answer is the visible result of a
 *   cancel or of a build without a dialog.
 *
 * Why an answer is checked against the binding again
 *   A command can outlive the pane that started it: the reader switches agent or
 *   conversation while the engine is answering. The answered arm is then not a
 *   fact about the pane now on screen, so it is reported as `unknown` rather than
 *   written into the new binding. The route does the same check by claim; this is
 *   the page's own half, for the switch it can observe.
 *
 * What this module deliberately does not do
 *   It names no channel and no capability: the window composes `invoke` over its
 *   preload bridge and the route's channel. It reads no transcript and adds no
 *   message to the conversation: doctor's answer is the injected turn the feed
 *   already draws, and this adapter only reports the receipt.
 */

import type { ConversationCommandTransport, ReloadCommandResult } from "@haruyuki/ui";

/** The four canonical paths this adapter carries. */
export const MAINTENANCE_COMMAND_PATHS = Object.freeze([
  "doctor",
  "reflect",
  "memory init",
  "recompile",
] as const);

/** One path this adapter carries. */
export type MaintenanceCommandPath = (typeof MAINTENANCE_COMMAND_PATHS)[number];

/**
 * The engine's own remote command id for each canonical slash path.
 *
 * `/memory init` is the one memory word the engine's command dispatcher runs
 * itself; every other memory word has no slash arm at all, so it is absent here
 * and must not be routed through this table.
 */
const SLASH_COMMAND_IDS = Object.freeze({
  doctor: "doctor",
  reflect: "reflect",
  "memory init": "init",
} as const);

/** One canonical slash path this adapter carries. */
type MaintenanceSlashPath = keyof typeof SLASH_COMMAND_IDS;

/** One engine id this adapter may put on the wire. */
type MaintenanceSlashCommandId = (typeof SLASH_COMMAND_IDS)[MaintenanceSlashPath];

/**
 * The confirmed binding a command is filed under.
 *
 * Every field is the host's own fact. A `null` half is the host's explicit "this
 * window cannot name it", never a wildcard: a command without a complete binding
 * is not offered, because the route refuses a target whose scope cannot be
 * compared with the live one.
 */
export interface MaintenanceCommandBinding {
  /** The agent the window shows, or `null` before one is bound. */
  readonly agentId: string | null;
  /** The conversation the pane shows, or `null` before one is bound. */
  readonly conversationId: string | null;
  /** The engine home token, as the runtime published it. */
  readonly home: string | null;
  /** Which activation of that home the window is serving. */
  readonly generation: number | null;
}

/** The target a request names: the pair plus the connection it was read under. */
export interface MaintenanceCommandWireTarget {
  readonly agentId: string;
  readonly conversationId: string;
  readonly scope: {
    readonly home: string;
    readonly generation: number;
  };
}

/**
 * One request over the shell's maintenance route.
 *
 * The claim is part of every arm: the route attributes a request to a pane, and
 * a request without one is refused before the shared verbs run.
 */
export type MaintenanceCommandWireRequest =
  | {
      readonly verb: "runSlash";
      readonly claim: string;
      readonly target: MaintenanceCommandWireTarget;
      readonly commandId: MaintenanceSlashCommandId;
      readonly args?: string;
    }
  | {
      readonly verb: "recompile";
      readonly claim: string;
      readonly target: MaintenanceCommandWireTarget;
    };

/**
 * What the window's own reading says about one command id.
 *
 * Three answers rather than a boolean: a list that has not arrived and a list
 * that could not be read are different facts, and neither of them is the runtime
 * stating the id. Only `declared` names the runtime's own list.
 */
export type MaintenanceCommandDeclaration =
  | { readonly kind: "declared"; readonly commands: readonly string[] }
  | { readonly kind: "unstated" }
  | { readonly kind: "unreadable" };

/**
 * What the window supplies.
 *
 * `invoke` is composed over the preload bridge and the route's channel, so this
 * module never names a channel and stays testable without one. `claim` is read
 * at request time, because a re-bind replaces the token the page presents.
 */
export interface MaintenanceCommandPorts {
  /** Hand one request to the shell's maintenance route. */
  readonly invoke: (request: MaintenanceCommandWireRequest) => Promise<unknown>;
  /** The pane claim presenting this pane, read at request time. */
  readonly claim: () => string | null;
  /** The agent the window shows now, for the late-answer guard. */
  readonly currentAgentId: () => string | null;
  /** The conversation the window shows now, for the late-answer guard. */
  readonly currentConversationId?: () => string | null;
  /**
   * What the runtime advertises for one agent, read in the renderer.
   *
   * Optional because a bare test page has no such reading. A window that supplies
   * it refuses an undeclared slash command before asking the route; the route
   * still re-checks the same advertisement on the main side.
   */
  readonly readDeclaration?: (agentId: string) => MaintenanceCommandDeclaration;
  /** Diagnostic sink; codes and ids only, never the reader's text. */
  readonly log?: (code: string, detail?: Readonly<Record<string, unknown>>) => void;
}

/** One command path this window advertises for one binding. */
export type MaintenanceCommandAvailability = ReadonlySet<string>;

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns a bounded non-blank string, or `null` */
function textOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** @param value any value @returns whether it is a positive safe integer */
function generationOf(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 ? value : null;
}

/**
 * The target one binding names, or `null` when the binding is incomplete.
 *
 * A home token is not invented from another field and a missing generation is
 * not defaulted: the route compares the exact pair, and a fabricated one would
 * be a target the reader never captured.
 *
 * @param binding the confirmed binding
 * @returns the wire target, or `null`
 */
export function maintenanceTargetOf(
  binding: MaintenanceCommandBinding,
): MaintenanceCommandWireTarget | null {
  const agentId = textOf(binding.agentId);
  const conversationId = textOf(binding.conversationId);
  const home = textOf(binding.home);
  const generation = generationOf(binding.generation);

  if (agentId === null || conversationId === null || home === null || generation === null) {
    return null;
  }

  return { agentId, conversationId, scope: { home, generation } };
}

/**
 * The paths this window advertises for one binding.
 *
 * The route runs in the main process for every complete binding, so all of them
 * are offered together. A missing declaration is refused in `run` with a
 * sentence naming it, and a missing native confirmation is answered by the route
 * with its own sentence; hiding a path here would replace either reason with a
 * generic "not wired".
 *
 * @param binding the confirmed binding
 * @returns the paths the page may offer as runnable here
 */
export function maintenanceCommandAvailability(
  binding: MaintenanceCommandBinding,
): MaintenanceCommandAvailability {
  return maintenanceTargetOf(binding) === null ? new Set() : new Set(MAINTENANCE_COMMAND_PATHS);
}

/** @param path a command path @returns whether this adapter carries it */
function isMaintenancePath(path: string): path is MaintenanceCommandPath {
  return (MAINTENANCE_COMMAND_PATHS as readonly string[]).includes(path);
}

/** One narrowed answer from the route. */
type RouteReply =
  | { readonly ok: true; readonly outcome: unknown }
  | {
      readonly ok: false;
      readonly code: string;
      readonly detail: string;
      readonly sent: boolean;
    };

/**
 * Read one route answer.
 *
 * The two arms are told apart by the literal `ok`; anything else is not this
 * route's answer and is reported as unknown by the caller. Nothing is coerced
 * into a successful arm on the strength of a field that happened to parse.
 *
 * @param value the untrusted route answer
 * @returns the reply, or `null` when it is not a readable one
 */
function replyOf(value: unknown): RouteReply | null {
  if (!isRecord(value)) return null;

  if (value["ok"] === true) {
    return { ok: true, outcome: value["outcome"] };
  }

  if (value["ok"] !== false) return null;

  const code = textOf(value["code"]);
  const detail = textOf(value["detail"]);

  if (code === null) return null;

  return {
    ok: false,
    code,
    detail: detail ?? "the maintenance route refused the request.",
    sent: value["sent"] === true,
  };
}

/**
 * The receipt text of a completed shared outcome.
 *
 * Doctor's own result text is empty by contract — its answer is the injected
 * turn in the conversation stream — so an empty output is carried as `null`, not
 * as a sentence this module would be inventing. Reflect's text is the engine's
 * own words, shown verbatim and never parsed. A recompile's answer is the
 * engine's result value, which may be absent.
 *
 * @param path the command that was run
 * @param outcome the shared completed arm
 * @returns the page's output arm
 */
function completedOf(
  path: MaintenanceCommandPath,
  outcome: Record<string, unknown>,
): ReloadCommandResult {
  if (path === "recompile") {
    const result = outcome["result"];

    if (result === null) return { kind: "completed", output: null };
    if (typeof result !== "string") return { kind: "unknown" };

    return { kind: "completed", output: result === "" ? null : result };
  }

  const output = outcome["output"];

  if (typeof output !== "string") return { kind: "unknown" };

  return { kind: "completed", output: output === "" ? null : output };
}

/**
 * Map one shared outcome into the page's three arms.
 *
 * A completed receipt is completed for the one request that was answered — for
 * doctor, reflect and init that is turn admission or a launch answer, never "the
 * diagnosis finished"; the transcript is the only evidence of that, and this
 * module does not read it. A refusal is refused with the shared detail plus the
 * engine's own words when it stated any. An unknown outcome is unknown: the
 * request may have landed, so it must not be drawn as a refusal that invites a
 * retry.
 *
 * @param path the command that ran
 * @param outcome the shared outcome value, unvalidated
 * @returns the page's result arm
 */
function resultOf(path: MaintenanceCommandPath, outcome: unknown): ReloadCommandResult {
  if (!isRecord(outcome)) return { kind: "unknown" };

  const state = outcome["state"];

  if (state === "completed") return completedOf(path, outcome);

  if (state === "unknown") return { kind: "unknown" };

  if (state === "refused") {
    const detail = textOf(outcome["detail"]);
    const engineText = textOf(outcome["engineText"]);

    const reason =
      detail === null ? engineText : engineText === null ? detail : `${detail} ${engineText}`;

    return { kind: "refused", reason };
  }

  return { kind: "unknown" };
}

/**
 * Read the live identity one answer has to still match.
 *
 * @param ports the window's readers
 * @param binding the captured binding
 * @returns whether the window still shows the captured pair
 */
function stillBound(ports: MaintenanceCommandPorts, binding: MaintenanceCommandBinding): boolean {
  let agentId: string | null;
  let conversationId: string | null;

  try {
    agentId = ports.currentAgentId();
    conversationId = ports.currentConversationId?.() ?? binding.conversationId;
  } catch {
    return false;
  }

  return agentId === binding.agentId && conversationId === binding.conversationId;
}

/** The receipt, or the arm that says why there is none. */
type Asked =
  | { readonly kind: "answered"; readonly reply: RouteReply }
  | { readonly kind: "refused" }
  | { readonly kind: "unknown" };

/**
 * Hand one request to the route.
 *
 * @param request the request body, without the claim
 * @param ports the window's readers
 * @returns the route's answer, or the arm that stands in for one
 */
async function ask(
  request:
    | {
        readonly verb: "runSlash";
        readonly target: MaintenanceCommandWireTarget;
        readonly commandId: MaintenanceSlashCommandId;
        readonly args: string;
      }
    | { readonly verb: "recompile"; readonly target: MaintenanceCommandWireTarget },
  ports: MaintenanceCommandPorts,
): Promise<Asked> {
  let claim: string | null;

  try {
    claim = ports.claim();
  } catch {
    return { kind: "refused" };
  }

  if (claim === null || claim === "") return { kind: "refused" };

  let value: unknown;

  try {
    value = await ports.invoke({ ...request, claim } as MaintenanceCommandWireRequest);
  } catch {
    // The route answers rather than throws; a throw means nothing proves whether
    // the request left this process.
    return { kind: "unknown" };
  }

  const reply = replyOf(value);

  return reply === null ? { kind: "unknown" } : { kind: "answered", reply };
}

/**
 * Refuse one slash command the runtime did not state for this agent.
 *
 * The reading is the window's own subscription, not the route's: this exists so
 * the reader is told "not declared" rather than waiting for a round trip that
 * would refuse the same request. A thrown reader is unreadable, which is a
 * refusal rather than a guess, and an unstated list is not an empty one.
 *
 * @param path the command path being run
 * @param ports the window's readers
 * @param agentId the agent the captured binding names
 * @returns the refusal, or `null` when the id is declared
 */
function declarationRefusal(
  path: MaintenanceSlashPath,
  ports: MaintenanceCommandPorts,
  agentId: string,
): ReloadCommandResult | null {
  const commandId = SLASH_COMMAND_IDS[path];
  if (ports.readDeclaration === undefined) return null;

  let declaration: MaintenanceCommandDeclaration;

  try {
    declaration = ports.readDeclaration(agentId);
  } catch {
    return {
      kind: "refused",
      reason: `The runtime's command list could not be read for this agent, so /${path} was not sent.`,
    };
  }

  if (declaration.kind === "unreadable") {
    return {
      kind: "refused",
      reason: `The runtime's command list could not be read for this agent, so /${path} was not sent.`,
    };
  }

  if (declaration.kind === "unstated") {
    return {
      kind: "refused",
      reason: `The runtime has not stated which commands it supports for this agent yet, so /${path} was not sent.`,
    };
  }

  if (!declaration.commands.includes(commandId)) {
    return {
      kind: "refused",
      reason: `The runtime does not advertise /${path} for this agent right now, so it was not sent.`,
    };
  }

  return null;
}

/**
 * Run one slash command for the captured binding.
 *
 * @param path the command path @param raw the reader's arguments
 * @param binding the captured binding @param ports the window's readers
 * @returns the page's result arm
 */
async function runSlash(
  path: MaintenanceSlashPath,
  raw: string,
  binding: MaintenanceCommandBinding,
  ports: MaintenanceCommandPorts,
): Promise<ReloadCommandResult> {
  const target = maintenanceTargetOf(binding);

  if (target === null) return { kind: "refused", reason: null };
  if (!stillBound(ports, binding)) return { kind: "unknown" };

  const undeclared = declarationRefusal(path, ports, target.agentId);

  if (undeclared !== null) return undeclared;

  const commandId = SLASH_COMMAND_IDS[path];

  const asked = await ask({ verb: "runSlash", target, commandId, args: raw }, ports);

  if (asked.kind === "refused") return { kind: "refused", reason: null };
  if (asked.kind === "unknown") return { kind: "unknown" };
  if (!stillBound(ports, binding)) return { kind: "unknown" };

  if (!asked.reply.ok) {
    // A route refusal that says something was sent may have taken effect; the
    // page must re-read rather than be told nothing happened.
    return asked.reply.sent ? { kind: "unknown" } : { kind: "refused", reason: asked.reply.detail };
  }

  return resultOf(path, asked.reply.outcome);
}

/**
 * Run one recompile for the captured binding.
 *
 * The request means "ask the reader": the native confirmation lives in the main
 * process, and this side never claims one happened.
 *
 * @param raw the reader's arguments, which must be empty
 * @param binding the captured binding @param ports the window's readers
 * @returns the page's result arm
 */
async function runRecompile(
  raw: string,
  binding: MaintenanceCommandBinding,
  ports: MaintenanceCommandPorts,
): Promise<ReloadCommandResult> {
  if (raw.trim() !== "") return { kind: "refused", reason: null };

  const target = maintenanceTargetOf(binding);

  if (target === null) return { kind: "refused", reason: null };
  if (!stillBound(ports, binding)) return { kind: "unknown" };

  const asked = await ask({ verb: "recompile", target }, ports);

  if (asked.kind === "refused") return { kind: "refused", reason: null };
  if (asked.kind === "unknown") return { kind: "unknown" };
  if (!stillBound(ports, binding)) return { kind: "unknown" };

  if (!asked.reply.ok) {
    return asked.reply.sent ? { kind: "unknown" } : { kind: "refused", reason: asked.reply.detail };
  }

  return resultOf("recompile", asked.reply.outcome);
}

/** The transport one page reads. */
export interface WorkspaceMaintenanceCommandTransport extends ConversationCommandTransport {
  /** The four paths this adapter carries. */
  readonly paths: readonly string[];
}

/**
 * Build the transport one page reads.
 *
 * `scopeKey` is supplied by the caller rather than composed here: the host owns
 * the binding key, and two spellings of one binding would file one command's
 * receipt under two slots.
 *
 * @param input the binding, the window's readers and the host's binding key
 * @returns the commands the page may run in this binding
 */
export function buildMaintenanceCommandTransport(input: {
  readonly binding: MaintenanceCommandBinding;
  readonly ports: MaintenanceCommandPorts;
  readonly scopeKey: string;
}): WorkspaceMaintenanceCommandTransport {
  const { binding, ports, scopeKey } = input;
  const advertised = maintenanceCommandAvailability(binding);

  const report = (code: string, detail?: Readonly<Record<string, unknown>>): void => {
    try {
      ports.log?.(code, detail);
    } catch {
      // A diagnostic sink is not allowed to fail a command.
    }
  };

  return {
    scopeKey,
    paths: MAINTENANCE_COMMAND_PATHS,
    supports: (path: string) => advertised.has(path),
    async run(path: string, args: string): Promise<ReloadCommandResult> {
      if (!isMaintenancePath(path) || !advertised.has(path)) {
        report("maintenance.command.path-refused", { path });

        return { kind: "refused", reason: null };
      }

      const result =
        path === "recompile"
          ? await runRecompile(args, binding, ports)
          : await runSlash(path, args, binding, ports);

      if (result.kind !== "completed") {
        report("maintenance.command.declined", { commandId: path, kind: result.kind });
      }

      return result;
    },
  };
}
