/**
 * The window's half of the agent commands: the bridge routes behind them, and
 * the read-back the page shows for a write.
 *
 * Why the channels are named here
 *   The main process owns the handler and the shared transport owns the verb
 *   shape; the window is the caller. The two channel names are therefore spelled
 *   once in the renderer -- the bridge allowlist carries the same strings, and a
 *   test pins both sides to the same literal -- so no page module has to know a
 *   channel name to run a command.
 *
 * Why the questions travel as questions
 *   The agent transport asks `confirm` and `choose` before a multi-effect write.
 *   A dialog belongs to the shell, not to a page and not to the transport, so
 *   both are routed to the main process, which raises the platform's own message
 *   box and answers with the value the reader picked. Nothing here decides what
 *   may be confirmed: the route checks the claim and the agent, and answers a
 *   refusal for a question it will not put to anybody.
 *
 * What the page shows after a write
 *   The shared transport answers a write with no text of its own -- its answer
 *   is the verb's outcome, and the directory it read after the verb is the proof
 *   of what happened. A feedback line that only said "done" would leave the
 *   reader with nothing to check. The wrapper below turns the directory the
 *   transport already keeps into one short, factual line: the agent's name as it
 *   now reads, or the pinned names in pin order. It never invents a sentence
 *   about an effect nobody read back, and it leaves every other arm -- refusal,
 *   unknown, and a write whose directory was not read -- exactly as the shared
 *   module answered it.
 *
 * What this module deliberately does not do
 *   It does not build the native settings surfaces behind the personality,
 *   system-prompt and toolset paths, and it does not advertise them: those ports
 *   are absent, so the shared layer draws its own "not wired here" line instead
 *   of a completion nobody produced. It also never creates a second binding: the
 *   agent, the home and the activation all come from the window that confirmed
 *   them.
 */

import type { AgentRecord } from "@haruyuki/core";
import type { SubagentEntity } from "@haruyuki/protocol";
import type { ReloadCommandResult } from "@haruyuki/ui";

import {
  AGENT_COMMAND_PERSONALITIES,
  buildAgentCommandTransport,
  type AgentChoice,
  type AgentCommandBinding,
  type AgentCommandPorts,
  type AgentCommandWireRequest,
  type AgentConfirmation,
  type AgentDirectoryReading,
  type AgentExtensionOutcome,
  type WorkspaceAgentCommandTransport,
} from "./workspace-agent-command-transport.js";

/**
 * The renderer route over the agent verbs.
 *
 * Must equal `AGENT_COMMAND_CHANNEL` in `main/agent-command-owner.ts`; the
 * main-process test pins that literal from the other side.
 */
export const AGENT_COMMAND_CHANNEL = "bridge:control.agent.command";

/**
 * The route that raises the native question behind a multi-effect write.
 *
 * Must equal `AGENT_COMMAND_ASK_CHANNEL` in `main/runtime/agent-command-assembly.ts`.
 */
export const AGENT_COMMAND_ASK_CHANNEL = "bridge:control.agent.ask";

/** The one member of the preload bridge these routes use. */
export interface AgentCommandBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** What the window supplies to build one pane's agent transport. */
export interface WindowAgentCommandInput {
  /** The preload bridge; this module never names another channel. */
  readonly bridge: AgentCommandBridge;
  /** The pane claim presenting this pane, read at request time. */
  readonly claim: () => string | null;
  /** The agent the window shows now, for the late-answer guard. */
  readonly currentAgentId: () => string | null;
  /** The agent this pane shows, or `null` when it shows none. */
  readonly agentId: string | null;
  /** The engine home token the runtime published, or `null` before one. */
  readonly home: string | null;
  /** The activation the window is serving, or `null` before one. */
  readonly generation: number | null;
  /**
   * The conversation this pane draws, when the shell can name it.
   *
   * The toolset verb is scoped by conversation in the engine, so a pane that
   * cannot name one cannot write a toolset; the command refuses rather than
   * guessing the implicit conversation an agent may not be showing.
   */
  readonly conversationId?: string | null;
  /**
   * The runtime's published subagent runs for one conversation.
   *
   * A projection, not a request: the window already pulls `entity.subagents`
   * and the page draws the same table. `null` means the runtime has not
   * published one yet, which is not the same answer as an empty list.
   */
  readonly subagents?: (conversationId: string) => readonly SubagentEntity[] | null;
  /**
   * Open the settings page at its toolset control.
   *
   * The window owns page navigation, so the bare toolset line delegates it: the
   * shell focuses `section: "execution"`, `field: "toolset"` and this module
   * never invents a second control. Absent, the receipt names the same control
   * instead of pretending something was opened.
   */
  readonly focusToolset?: () => void;
  /**
   * Move the window to one agent, reporting whether its frame now shows it.
   *
   * Loading a saved profile locates an agent and this verb performs the switch;
   * a window without one still locates the profile and claims no move.
   */
  readonly activateAgent?: (agentId: string) => Promise<boolean | null> | boolean | null;
  /** Repaint sink for the directory every write carries back. */
  readonly onDirectory?: (reading: AgentDirectoryReading) => void;
  /** Diagnostic sink; codes and ids only, never the reader's text. */
  readonly log?: (code: string, detail?: Readonly<Record<string, unknown>>) => void;
}

/** The binding one transport is filed under, composed from the window's facts. */
function bindingOf(input: WindowAgentCommandInput): AgentCommandBinding {
  return {
    agentId: input.agentId,
    // The name is only used to word a confirmation; the window has not read one
    // here, and a name invented for a dialog would be a fact nobody verified.
    agentName: null,
    home: input.home,
    generation: input.generation,
  };
}

/** One answer the question route gives, before it is narrowed. */
type AskReply =
  | { readonly ok: true; readonly value: boolean | string | null }
  | { readonly ok: false; readonly code: string };

/** @param value an answered payload @returns the narrowed reply, or `null` */
function askReplyOf(value: unknown): AskReply | null {
  if (typeof value !== "object" || value === null) return null;

  const record = value as Record<string, unknown>;

  if (record["ok"] === true) {
    const answer = record["value"];

    return typeof answer === "boolean" || typeof answer === "string" || answer === null
      ? { ok: true, value: answer }
      : null;
  }

  if (record["ok"] === false && typeof record["code"] === "string") {
    return { ok: false, code: record["code"] };
  }

  return null;
}

/**
 * Ask one question, fail closed.
 *
 * A bridge that threw, an answer nobody can read, or a route that refused are
 * all the same answer to a write: no confirmation. The caller then refuses the
 * verb and keeps the reader's input, instead of performing something nobody
 * agreed to.
 *
 * @param input the window's bridge and claim
 * @param question the question to raise
 * @returns the answer, or `null` when there is none
 */
async function ask(
  input: WindowAgentCommandInput,
  question: Readonly<Record<string, unknown>>,
): Promise<AskReply | null> {
  const claim = input.claim();

  if (claim === null) return null;

  let value: unknown;

  try {
    value = await input.bridge.invoke(AGENT_COMMAND_ASK_CHANNEL, { claim, question });
  } catch {
    return null;
  }

  return askReplyOf(value);
}

/** One confirmation, as the shell's dialog is asked to settle it. */
function questionOfConfirmation(request: AgentConfirmation): Readonly<Record<string, unknown>> {
  return request.kind === "profile-save"
    ? {
        kind: "profile-save",
        agentId: request.agentId,
        agentName: request.agentName,
        name: request.name,
      }
    : { kind: "personality", agentId: request.agentId, preset: request.preset };
}

/**
 * The rows a profile pick offers, by the name the verb addresses them with.
 *
 * The saved-profile verbs resolve the chosen text against the pinned agents'
 * names, so the value is that name -- an id here would be answered with
 * "no pinned agent carries that name". A row whose name is blank cannot be
 * addressed at all and is left out rather than offered as a pick that fails.
 */
function profileOptions(
  agents: readonly AgentRecord[],
): readonly { value: string; label: string }[] {
  const rows: { value: string; label: string }[] = [];

  for (const agent of agents) {
    const name = agent.name.trim();

    if (name === "") continue;

    rows.push({ value: name, label: name });
  }

  return rows;
}

/** One choice, as the shell's dialog is asked to settle it. */
function questionOfChoice(request: AgentChoice): Readonly<Record<string, unknown>> | null {
  if (request.kind === "personality") {
    return {
      kind: "choose-personality",
      options: request.presets.map((preset) => ({ value: preset, label: preset })),
    };
  }

  const options = profileOptions(request.agents);

  if (options.length === 0) return null;

  return { kind: "choose-profile", action: request.action, options };
}

/**
 * The one line a completed write shows: what the directory now reads.
 *
 * Every value here is a fact the owner read after the verb settled, never a
 * sentence about what the verb was asked to do.
 *
 * @param reading the directory the shared transport kept for this binding
 * @param agentId the agent the pane shows
 * @param path the canonical command path that ran
 * @returns the line, or `null` when the directory cannot prove one
 */
function readBackOutput(
  reading: AgentDirectoryReading | null,
  agentId: string | null,
  path: string,
): string | null {
  if (reading === null || agentId === null) return null;

  const record = reading.agents.find((agent) => agent.id === agentId) ?? null;

  if (path === "agent rename") return record === null || record.name === "" ? null : record.name;

  if (path === "agent describe") {
    return record === null || record.description === null || record.description === ""
      ? null
      : record.description;
  }

  if (path === "agent pin" || path === "agent unpin" || path === "agent profile") {
    const names = reading.pinnedIds
      .map((id) => reading.agents.find((agent) => agent.id === id) ?? null)
      .map((agent) => (agent === null || agent.name === "" ? null : agent.name))
      .filter((name): name is string => name !== null);

    return names.length === 0 ? null : names.join(", ");
  }

  return null;
}

/* ------------------------------------------------------------------------- */
/* The extension paths                                                       */
/* ------------------------------------------------------------------------- */

/** The agent and the connection an extension request travels with. */
interface ExtensionTarget {
  readonly agentId: string;
  readonly home: string;
  /** The activation, counted from one. */
  readonly generation: number;
}

/** One extension request, before the pane claim is attached. */
type ExtensionWireBody =
  | {
      readonly verb: "personality";
      readonly target: ExtensionTarget;
      readonly preset: string;
    }
  | {
      readonly verb: "system";
      readonly target: ExtensionTarget;
      readonly prompt: string;
    }
  | {
      readonly verb: "toolset";
      readonly target: ExtensionTarget;
      readonly conversationId: string;
      readonly preference: string;
    };

/** One answered extension request, as the route states it. */
interface ExtensionReply {
  readonly ok: boolean;
  /** The shared extension value, when the verb succeeded. */
  readonly value: Readonly<Record<string, unknown>> | null;
  /** The shared failure code, when it did not. */
  readonly code: string | null;
  /** The English detail the route or the engine stated. */
  readonly detail: string | null;
  /** Whether a request left this process before the failure. */
  readonly sent: boolean;
  /** The directory the owner read after the verb, when it read one. */
  readonly directory: AgentDirectoryReading | null;
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value one untrusted directory @returns the reading, or `null` */
function directoryOf(value: unknown): AgentDirectoryReading | null {
  if (!isRecord(value) || !Array.isArray(value["agents"])) return null;

  const agents: AgentRecord[] = [];

  for (const entry of value["agents"]) {
    if (!isRecord(entry) || typeof entry["id"] !== "string") return null;

    agents.push({
      id: entry["id"],
      name: typeof entry["name"] === "string" ? entry["name"] : "",
      description: typeof entry["description"] === "string" ? entry["description"] : null,
    });
  }

  return { agents, pinnedIds: [], droppedIds: [] };
}

/** @param value one untrusted answer @returns the narrowed reply, or `null` */
function extensionReplyOf(value: unknown): ExtensionReply | null {
  if (!isRecord(value)) return null;

  const directory = directoryOf(value["directory"]);

  if (value["ok"] === true) {
    return {
      ok: true,
      value: isRecord(value["value"]) ? value["value"] : null,
      code: null,
      detail: null,
      sent: false,
      directory,
    };
  }

  if (value["ok"] === false && typeof value["code"] === "string") {
    return {
      ok: false,
      value: null,
      code: value["code"],
      detail: typeof value["detail"] === "string" ? value["detail"] : null,
      sent: value["sent"] === true,
      directory,
    };
  }

  return null;
}

/** The target one confirmed binding names, or `null` when a half is absent. */
function extensionTargetOf(binding: AgentCommandBinding): ExtensionTarget | null {
  if (binding.agentId === null || binding.home === null || binding.generation === null) return null;

  return { agentId: binding.agentId, home: binding.home, generation: binding.generation };
}

/** One sent extension request: what the route answered, and whether it left. */
interface ExtensionCall {
  /** Whether the request was handed to the bridge. */
  readonly sent: boolean;
  /** The answer, or `null` when the bridge threw or answered nothing readable. */
  readonly reply: ExtensionReply | null;
}

/**
 * Send one extension request with the pane's claim.
 *
 * The claim is read at call time: the route attributes the request to the pane
 * its own bind issued, and a pane without one sends nothing rather than a
 * request the route would refuse anyway.
 *
 * @param input the window's bridge and claim
 * @param body the verb and the fields it needs
 * @returns whether the request left, and what came back
 */
async function callExtension(
  input: WindowAgentCommandInput,
  body: ExtensionWireBody,
): Promise<ExtensionCall> {
  const claim = input.claim();

  if (claim === null) return { sent: false, reply: null };

  try {
    const answered = await input.bridge.invoke(AGENT_COMMAND_CHANNEL, { ...body, claim });

    return { sent: true, reply: extensionReplyOf(answered) };
  } catch {
    // A bridge that threw did so after the request may have left; the answer is
    // "unknown", never a retry, because a second write is a second effect.
    return { sent: true, reply: null };
  }
}

/** The engine's failure codes after which nothing was written, or it refused. */
const EXTENSION_REFUSALS: ReadonlySet<string> = new Set([
  "AGENT_COMMAND_BAD_REQUEST",
  "AGENT_COMMAND_PANE_REFUSED",
  "AGENT_COMMAND_TARGET_NOT_CLAIMED",
  "CAPABILITY_UNAVAILABLE",
  "EMPTY_SYSTEM_PROMPT",
  "INVALID_TARGET",
  "REFUSED",
  "TOOLSET_REFUSED",
  "UNKNOWN_PRESET",
]);

/**
 * Narrow one call to the arm the page draws.
 *
 * "Applied" is only answered for a succeeded verb; a failure that left the
 * process is "unknown", because the effect may have landed and asking again
 * would be a second write. A refusal that travelled is still a refusal.
 *
 * @param call what the route answered
 * @returns the page's three arms
 */
function extensionOutcomeOf(call: ExtensionCall): AgentExtensionOutcome {
  if (!call.sent) return { status: "refused", reason: null };

  const reply = call.reply;

  if (reply === null) return { status: "unknown" };
  if (reply.ok) return { status: "applied" };

  const code = reply.code ?? "";

  if (EXTENSION_REFUSALS.has(code)) return { status: "refused", reason: reply.detail };

  // A stale target that never left is a refusal; one that left is unsettled.
  if (code === "STALE_TARGET" && !reply.sent) return { status: "refused", reason: reply.detail };

  return { status: "unknown" };
}

/** The name a directory states for one agent, or its id when it states none. */
function nameOfAgent(directory: AgentDirectoryReading | null, agentId: string): string {
  const record = directory?.agents.find((agent) => agent.id === agentId) ?? null;

  return record === null || record.name.trim() === "" ? agentId : record.name;
}

/** The statuses a subagent run may carry, in the order a line lists them. */
const SUBAGENT_STATUS_ORDER = ["running", "pending", "completed", "error"] as const;

/** @param runs the published rows @returns the one-line reading */
function subagentLineOf(runs: readonly SubagentEntity[]): string {
  if (runs.length === 0) return "No subagent runs for this conversation.";

  const counts: string[] = [];

  for (const status of SUBAGENT_STATUS_ORDER) {
    const count = runs.filter((run) => run.status === status).length;

    if (count > 0) counts.push(`${count} ${status}`);
  }

  return `${runs.length} subagent run${runs.length === 1 ? "" : "s"} (${counts.join(", ")}).`;
}

/**
 * Map one extension call to the page's three arms, with the read-back line.
 *
 * The line is built from the route's own answer, so a completed verb shows what
 * the engine stated rather than what the command asked for. A failure that left
 * the process is "unknown": the page asks the reader to re-read instead of
 * repeating a write whose effect nobody proved.
 *
 * @param call what the route answered
 * @param lineOf how the verb's own answer becomes a receipt line
 * @returns the page's result arm
 */
function extensionResultOf(
  call: ExtensionCall,
  lineOf: (reply: ExtensionReply) => string,
): ReloadCommandResult {
  const outcome = extensionOutcomeOf(call);

  if (outcome.status === "applied") {
    return { kind: "completed", output: call.reply === null ? null : lineOf(call.reply) };
  }

  if (outcome.status === "refused") return { kind: "refused", reason: outcome.reason };

  return { kind: "unknown" };
}

/**
 * The read-back one personality answer proves.
 *
 * The three flags are the engine's own, and the line repeats them without
 * drawing a conclusion the engine did not state: "applied" is not printed when
 * the engine said it was not, and the recompile notice is the answer's own.
 *
 * @param preset the preset asked for @param name the agent's name
 * @param value the engine's account
 * @returns the receipt line
 */
function personalityLine(
  preset: string,
  name: string,
  value: Readonly<Record<string, unknown>> | null,
): string {
  const changed = value?.["changed"] === true ? "changed" : "unchanged";
  const applied = value?.["applied"] === true ? "applied" : "not applied";
  const recompile =
    value?.["requiresRecompile"] === true ? "a recompile is required" : "no recompile is required";

  return `Personality "${preset}" for "${name}": ${changed}, ${applied}, ${recompile}.`;
}

/**
 * The read-back one system-prompt answer proves.
 *
 * The text is the record as the post-write reading stated it, quoted so leading
 * and trailing spacing stays visible; the effect sentence is the shell's own,
 * decided by the engine's `requiresRecompile` flag rather than assumed.
 *
 * @param name the agent's name @param value the record as it reads back
 * @returns the receipt line
 */
function systemLine(name: string, value: Readonly<Record<string, unknown>> | null): string {
  const text = typeof value?.["system"] === "string" ? value["system"] : null;
  const shown =
    text === null ? "read back without stating its text" : `read back: ${JSON.stringify(text)}`;
  const effect =
    value?.["requiresRecompile"] === true
      ? "it takes effect after a recompile"
      : "it takes effect without a recompile";

  return `System prompt for "${name}" ${shown}; ${effect}.`;
}

/**
 * The read-back one toolset answer proves.
 *
 * @param conversationId the conversation the reading is about
 * @param value the settled reading
 * @returns the receipt line
 */
function toolsetLine(
  conversationId: string,
  value: Readonly<Record<string, unknown>> | null,
): string {
  const preference = typeof value?.["preference"] === "string" ? value["preference"] : null;

  return preference === null
    ? `Toolset for "${conversationId}" read back without a recorded preference.`
    : `Toolset for "${conversationId}" is "${preference}".`;
}

/** One extension path this wiring owns, beyond the shared transport's set. */
const EXTENSION_PATHS: ReadonlySet<string> = new Set([
  "agent personality",
  "agent system",
  "agent toolset",
  "agent subagents",
]);

/**
 * Build the agent half of one pane's command slot, when this pane has one.
 *
 * The composition helper that assembles the page's command sections calls this
 * rather than repeating the "no agent means no section" rule: a pane with no
 * agent has no extension verbs either, and the shared layer then draws its own
 * "not wired" sentence.
 *
 * @param input the bridge, the claim, the bound facts and the sinks
 * @returns the agent transport, or `undefined` when the pane shows no agent
 */
export function buildAgentCommandSection(
  input: WindowAgentCommandInput,
): WorkspaceAgentCommandTransport | undefined {
  if (input.agentId === null) return undefined;

  return buildWindowAgentCommandTransport(input);
}

/**
 * Build the agent transport one pane reads, with the bridge behind it.
 *
 * @param input the bridge, the claim, the confirmed binding and the sinks
 * @returns the transport this binding may run agent commands through
 */
export function buildWindowAgentCommandTransport(
  input: WindowAgentCommandInput,
): WorkspaceAgentCommandTransport {
  const ports: AgentCommandPorts = {
    invoke: (request: AgentCommandWireRequest) =>
      input.bridge.invoke(AGENT_COMMAND_CHANNEL, request),
    claim: input.claim,
    currentAgentId: input.currentAgentId,
    ...(input.activateAgent === undefined ? {} : { activateAgent: input.activateAgent }),
    confirm: async (request) => {
      const reply = await ask(input, questionOfConfirmation(request));

      return reply !== null && reply.ok === true && reply.value === true;
    },
    choose: async (request) => {
      const question = questionOfChoice(request);

      if (question === null) return null;

      const reply = await ask(input, question);

      return reply !== null && reply.ok === true && typeof reply.value === "string"
        ? reply.value
        : null;
    },
    // The bare system-prompt path goes through the shared transport's own editor
    // port. The prompt is optional here so this wiring compiles against both the
    // port that opens an editor and the one that writes the text it was handed;
    // a prompt the editor supplies is written through the same trusted-target
    // verb as the typed command, with the same read-back.
    extensions: {
      editSystemPrompt: async (
        agentId: string,
        prompt?: string,
      ): Promise<AgentExtensionOutcome> => {
        const boundTarget = extensionTargetOf(bindingOf(input));

        if (boundTarget === null || typeof prompt !== "string" || prompt.trim() === "") {
          return { status: "refused", reason: "a system prompt needs text." };
        }

        const call = await callExtension(input, {
          verb: "system",
          target: { ...boundTarget, agentId },
          prompt,
        });

        return extensionOutcomeOf(call);
      },
    },
    ...(input.onDirectory === undefined ? {} : { onDirectory: input.onDirectory }),
    ...(input.log === undefined ? {} : { log: input.log }),
  };

  const binding = bindingOf(input);
  const conversationId = input.conversationId ?? null;
  const target = extensionTargetOf(binding);

  /** The conversation a toolset or subagent command must name, or `null`. */
  function namedConversation(): string | null {
    return conversationId === null || conversationId.trim() === "" ? null : conversationId;
  }

  /**
   * Ask the reader to pick a preset, confirm the rewrite, then apply it.
   *
   * Both questions are the shell's own dialogs over the question route: a
   * personality switch rewrites the agent's memory, so a window that cannot ask
   * must not write.
   */
  async function runPersonalityCommand(): Promise<ReloadCommandResult> {
    if (target === null) return { kind: "refused", reason: null };

    const picked = await ask(input, {
      kind: "choose-personality",
      options: AGENT_COMMAND_PERSONALITIES.map((preset) => ({ value: preset, label: preset })),
    });
    const preset =
      picked !== null && picked.ok === true && typeof picked.value === "string"
        ? picked.value
        : null;

    if (preset === null || !(AGENT_COMMAND_PERSONALITIES as readonly string[]).includes(preset)) {
      return { kind: "refused", reason: null };
    }

    const confirmed = await ask(input, { kind: "personality", agentId: target.agentId, preset });

    if (confirmed === null || confirmed.ok !== true || confirmed.value !== true) {
      return { kind: "refused", reason: null };
    }

    const call = await callExtension(input, { verb: "personality", target, preset });

    return extensionResultOf(call, (reply) =>
      personalityLine(preset, nameOfAgent(reply.directory, target.agentId), reply.value),
    );
  }

  /**
   * Write one typed system prompt and report the record as it reads back.
   *
   * The prompt is sent exactly as typed, spacing included: a trim here would
   * edit prose the reader is looking at. Only a blank line is refused, and that
   * refusal happens before the bridge is touched.
   */
  async function runSystemCommand(prompt: string): Promise<ReloadCommandResult> {
    if (target === null) return { kind: "refused", reason: null };
    if (prompt.trim() === "") return { kind: "refused", reason: "a system prompt needs text." };

    const call = await callExtension(input, { verb: "system", target, prompt });

    return extensionResultOf(call, (reply) =>
      systemLine(nameOfAgent(reply.directory, target.agentId), reply.value),
    );
  }

  /**
   * Select or write the toolset.
   *
   * A bare line is the selection entry: the toolset is the settings page's own
   * control, so the receipt names that control instead of opening a second one
   * here. A named preference goes through the same session-settings writer the
   * settings page uses, and its settled reading is the receipt.
   */
  async function runToolsetCommand(rawArgs: string): Promise<ReloadCommandResult> {
    const preference = rawArgs.trim();

    if (preference === "") {
      const focus = input.focusToolset;

      if (focus !== undefined) {
        try {
          focus();

          return { kind: "completed", output: null };
        } catch {
          return { kind: "refused", reason: "the toolset control could not be opened." };
        }
      }

      return { kind: "completed", output: "The toolset is changed in Settings > Execution." };
    }

    if (target === null) return { kind: "refused", reason: null };

    const conversation = namedConversation();

    if (conversation === null) {
      return {
        kind: "refused",
        reason: "this pane names no conversation, so no toolset can be written.",
      };
    }

    const call = await callExtension(input, {
      verb: "toolset",
      target,
      conversationId: conversation,
      preference,
    });

    return extensionResultOf(call, (reply) => toolsetLine(conversation, reply.value));
  }

  /**
   * Read the runtime's published subagent runs.
   *
   * A projection, never a fabricated list: an unpublished table is a refusal
   * ("not known yet"), and an empty published table is the real answer that
   * nothing was delegated.
   */
  async function runSubagentsCommand(): Promise<ReloadCommandResult> {
    const conversation = namedConversation();

    if (conversation === null) {
      return {
        kind: "refused",
        reason: "this pane names no conversation, so no runs can be read.",
      };
    }

    const read = input.subagents;

    if (read === undefined) {
      return { kind: "refused", reason: "this window has no subagent reading." };
    }

    let runs: readonly SubagentEntity[] | null;

    try {
      runs = read(conversation);
    } catch {
      runs = null;
    }

    if (runs === null) {
      return {
        kind: "refused",
        reason: "the runtime has not published subagent runs for this conversation.",
      };
    }

    return { kind: "completed", output: subagentLineOf(runs) };
  }

  const transport = buildAgentCommandTransport({
    binding,
    ports,
    // The key names the binding this transport is filed under. It is the
    // window's own three facts rather than a second spelling of the session
    // key: the two transports answer different paths, and the merged slot
    // keeps the session key for the receipt the page already draws.
    scopeKey: [binding.home ?? "", String(binding.generation ?? 0), binding.agentId ?? ""].join(
      "\u0000",
    ),
  });

  return {
    ...transport,

    supports(path: string): boolean {
      if (!EXTENSION_PATHS.has(path)) return transport.supports(path);

      // Every extension verb is fenced on the confirmed binding. A pane that
      // cannot name its agent, home and activation offers none of them: the
      // route would refuse the target, and offering it would be a promise this
      // window cannot keep.
      if (target === null) return false;

      if (path === "agent subagents") {
        return namedConversation() !== null && input.subagents !== undefined;
      }

      return true;
    },

    run: async (path: string, args: string): Promise<ReloadCommandResult> => {
      if (path === "agent personality") return runPersonalityCommand();
      if (path === "agent system") {
        // A bare line is the shared transport's editor entry; only a prompt the
        // reader typed is written from here.
        if (args.trim() === "") return transport.run(path, args);

        return runSystemCommand(args);
      }
      if (path === "agent toolset") return runToolsetCommand(args);
      if (path === "agent subagents") return runSubagentsCommand();

      const decided = await transport.run(path, args);

      if (decided.kind !== "completed" || decided.output !== null) return decided;

      const line = readBackOutput(transport.directory(), binding.agentId, path);

      return line === null ? decided : { kind: "completed", output: line };
    },
  };
}
