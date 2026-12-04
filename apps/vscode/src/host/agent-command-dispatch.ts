/**
 * The agent command dispatcher: the panel's canonical agent paths, bound to the
 * extension host's agent verbs and to the child's narrow agent actions.
 *
 * Why one dispatcher instead of one entry per surface
 *   The agent panel, the editor's picker and a future palette entry all ask the
 *   same questions, and all of them need the same four facts: which home and
 *   generation is live, which agent and conversation the host trusted, and what
 *   the reader typed after the path. Assembling that once is what keeps a
 *   second surface from deciding a different target for the same line.
 *
 * Why the target is stamped here and not carried in the message
 *   A page names the pair it shows; it cannot name a home or a generation. The
 *   panel channel already checked the pair against the document's own binding
 *   before this dispatcher is reached, so the pair is trustworthy, and the two
 *   remaining facts are the host's: they are read at the moment of the run.
 *   Nothing below ever takes a home from the page, which is the one rule that
 *   keeps a command from writing in a home the reader is not looking at.
 *
 * Why the verbs are not re-implemented
 *   Listing, pinning, renaming, describing and the profile family already live
 *   in the shared agent module, bound to the preference file by the host's agent
 *   owner. Personality, the system prompt, the toolset and the subagent reading
 *   already live in the shared extension-actions module. This file chooses and
 *   parses; it owns no write rule of its own, so there is no second opinion
 *   about whether a rename was confirmed.
 *
 * Why the preference file never reaches this file
 *   Pinning and profile saves change a preference, and the owner that holds the
 *   preference store performs those writes. The dispatcher passes no store in
 *   and reads no value out: a copy of the pinned set kept here would be a second
 *   copy that can disagree with the file.
 *
 * Why failures are values
 *   A command surface has to answer even when the engine did not: a thrown
 *   module would leave the page waiting for a reply that never comes. Every
 *   verb's own failure is mapped to the closed reply vocabulary, and a thrown
 *   collaborator is caught and answered too.
 *
 * What this module deliberately does not do
 *   It does not open a picker, draw a dialog or focus a setting itself. Those
 *   are host-native acts, injected as ports; a build without the port answers
 *   that the action is unavailable instead of inventing a third surface. It
 *   reads no secret, and it issues only the capabilities the shared verbs
 *   already issue.
 */

import {
  AGENT_PERSONALITY_PRESETS,
  applyAgentPersonality,
  readSubagentRuns,
  writeAgentSystemPrompt,
  writeAgentToolset,
} from "@haruyuki/core";
import type {
  AgentCommandFailureCode,
  AgentConversationTarget,
  AgentExtensionFailureCode,
  AgentExtensionPort,
  AgentExtensionTarget,
  AgentPersonalityPreset,
  AgentToolsetPort,
  AgentToolsetWriter,
  CommandCall,
  CommandErrorCode,
  CommandReply,
} from "@haruyuki/core";
import type { SubagentEntity } from "@haruyuki/protocol";

import {
  PANEL_COMMAND_ARGS_LIMIT,
  type PanelCommandDispatch,
  type PanelCommandScope,
} from "../shared/panel-command-messages.js";
import type { AgentCommandSource, HostAgentCommandOwner } from "./agent-command-owner.js";

/** Every canonical tree path this dispatcher carries, by verb. */
export const AGENT_COMMAND_PATHS = Object.freeze({
  list: "agent list",
  pinned: "agent pinned",
  rename: "agent rename",
  describe: "agent describe",
  pin: "agent pin",
  unpin: "agent unpin",
  profile: "agent profile",
  personality: "agent personality",
  system: "agent system",
  toolset: "agent toolset",
  subagents: "agent subagents",
} as const);

/** One verb this dispatcher carries. */
export type AgentCommandName = keyof typeof AGENT_COMMAND_PATHS;

/** The path-to-verb lookup, built once because every run checks it once. */
const AGENT_COMMANDS_BY_PATH: ReadonlyMap<string, AgentCommandName> = new Map(
  (Object.entries(AGENT_COMMAND_PATHS) as readonly [AgentCommandName, string][]).map(
    ([name, path]) => [path, name],
  ),
);

/**
 * @param path a canonical tree path
 * @returns the verb this dispatcher carries for it, or `null` for any other path
 */
export function agentCommandOfPath(path: string): AgentCommandName | null {
  return AGENT_COMMANDS_BY_PATH.get(path) ?? null;
}

/**
 * What the host's native confirmation is asked to approve.
 *
 * Kept structural rather than a sentence: the shell owns its own copy, and a
 * dispatcher that shipped English copy here would put the same sentence in two
 * locales. The two kinds are the two writes a reader must agree to before a
 * byte moves.
 */
export type AgentCommandConfirmation =
  | {
      /** A profile save renames the agent and then pins it. */
      readonly kind: "profile-save";
      /** The agent the save would rename. */
      readonly agentId: string;
      /** The name the save would give it. */
      readonly name: string;
    }
  | {
      /** A personality rewrite touches the agent's memory repository. */
      readonly kind: "personality";
      /** The agent whose memory would be rewritten. */
      readonly agentId: string;
      /** The preset the rewrite would apply. */
      readonly preset: AgentPersonalityPreset;
    };

/** The host's native confirmation; resolves `false` when the reader cancels. */
export type AgentNativeConfirm = (request: AgentCommandConfirmation) => Promise<boolean>;

/** The host's native preset choice; `undefined` means the reader cancelled. */
export type AgentPresetPicker = (
  presets: readonly AgentPersonalityPreset[],
) => Promise<AgentPersonalityPreset | undefined>;

/** The settings section a command can hand the reader to. */
export type AgentSettingsSection = "toolset";

/** The host's native "open this settings control" action. */
export type AgentSettingsFocus = (section: AgentSettingsSection) => void;

/** Everything the dispatcher needs from the extension host. */
export interface AgentCommandDispatchDeps {
  /**
   * The verbs bound to the live connection and the preference file.
   *
   * One owner is shared with the editor's own agent surfaces, so a rename the
   * panel confirmed and a rename the picker confirmed both end in the same
   * refresh sink instead of two independent ones.
   */
  readonly owner: HostAgentCommandOwner;
  /** The live connection and one validated command for the child's agent actions. */
  readonly source: AgentCommandSource;
  /** Native confirmation for the writes a reader must accept first. */
  readonly confirm?: AgentNativeConfirm;
  /** Native choice of a personality preset when the reader named none. */
  readonly pickPreset?: AgentPresetPicker;
  /** Native "open the settings control" for a command that changes a setting. */
  readonly focus?: AgentSettingsFocus;
  /**
   * The host's existing session-settings toolset writer.
   *
   * Injected because the settings surface already owns the child action and its
   * reading; this module only chooses when to ask it. A build without it reports
   * the toolset write as unavailable rather than opening a second path.
   */
  readonly writeToolset?: AgentToolsetWriter;
  /** The runtime's published subagent runs for one conversation, or `null`. */
  readonly subagents?: (conversationId: string) => readonly SubagentEntity[] | null;
  /**
   * Called after a write this module sent itself.
   *
   * The owner announces its own verbs, so this sink exists for the extension
   * writes: a personality, system prompt or toolset changes something the
   * settings surface is drawing. A shell with no such signal leaves it out.
   */
  readonly refresh?: () => void;
  /** Diagnostic sink; codes and ids only, never a prompt or a preference value. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The panel channel's half of the agent commands. */
export interface AgentCommandDispatch extends PanelCommandDispatch {
  /**
   * @param path a canonical tree path
   * @returns whether this dispatcher carries it
   */
  handles(path: string): boolean;
}

/**
 * The failure map for the shared agent verbs.
 *
 * The reply vocabulary is the panel's, not the verb's, so every code is folded
 * into the seven branches a page already draws. "Sent but unconfirmed" is
 * `TIMEOUT` because the caller must re-read rather than retry blindly; an
 * unreadable answer is `MALFORMED_RESPONSE` because the request did travel.
 */
const AGENT_COMMAND_REPLY_CODES: Readonly<Record<AgentCommandFailureCode, CommandErrorCode>> =
  Object.freeze({
    INVALID_TARGET: "COMMAND_BAD_PAYLOAD",
    STALE_TARGET: "REJECTED",
    NOT_IN_HOME: "REJECTED",
    EMPTY_NAME: "COMMAND_BAD_PAYLOAD",
    EMPTY_DESCRIPTION: "COMMAND_BAD_PAYLOAD",
    DUPLICATE_NAME: "REJECTED",
    NOT_PINNED: "REJECTED",
    REFUSED: "REJECTED",
    UNREADABLE: "MALFORMED_RESPONSE",
    UNCONFIRMED: "TIMEOUT",
    READ_BACK_MISMATCH: "REJECTED",
    PIN_NOT_STORED: "REJECTED",
  });

/** The failure map for the shared agent extension actions. */
const AGENT_EXTENSION_REPLY_CODES: Readonly<Record<AgentExtensionFailureCode, CommandErrorCode>> =
  Object.freeze({
    INVALID_TARGET: "COMMAND_BAD_PAYLOAD",
    STALE_TARGET: "REJECTED",
    EMPTY_SYSTEM_PROMPT: "COMMAND_BAD_PAYLOAD",
    UNKNOWN_PRESET: "COMMAND_BAD_PAYLOAD",
    CAPABILITY_UNAVAILABLE: "COMMAND_CAPABILITY_UNAVAILABLE",
    REFUSED: "REJECTED",
    UNREADABLE: "MALFORMED_RESPONSE",
    UNCONFIRMED: "TIMEOUT",
    READ_BACK_MISMATCH: "REJECTED",
    TOOLSET_REFUSED: "REJECTED",
    SUBAGENTS_UNREADABLE: "COMMAND_CAPABILITY_UNAVAILABLE",
  });

/** @param data the answered payload @returns one answered reply */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** @param code the closed reply code @param detail the English diagnostic @returns one refusal */
function refused(code: CommandErrorCode, detail: string): CommandReply {
  return { ok: false, code, detail };
}

/** @param detail the English diagnostic @returns the bad-request refusal */
function badPayload(detail: string): CommandReply {
  return refused("COMMAND_BAD_PAYLOAD", detail);
}

/** @param detail the English diagnostic @returns the unavailable refusal */
function unavailable(detail: string): CommandReply {
  return refused("COMMAND_CAPABILITY_UNAVAILABLE", detail);
}

/**
 * @param thrown whatever a collaborator threw
 * @returns one English ASCII sentence for a log or a refusal
 */
function describeError(thrown: unknown): string {
  return thrown instanceof Error && thrown.message !== ""
    ? thrown.message
    : "the agent command failed without a message";
}

/**
 * Publish one shared failure in the panel's reply vocabulary.
 *
 * A partial profile save is the one failure whose detail must not read like a
 * total failure: the rename half already landed, so the sentence says which
 * half did, without repeating the reader's name into a log line.
 *
 * @param failure the shared verb's failed arm
 * @returns the reply the panel channel can carry
 */
function agentFailureReply(failure: {
  readonly code: AgentCommandFailureCode;
  readonly detail: string;
  readonly renamedTo?: string;
}): CommandReply {
  const detail =
    failure.renamedTo === undefined
      ? failure.detail
      : `${failure.detail} The rename half already took effect; the pin did not.`;

  return refused(AGENT_COMMAND_REPLY_CODES[failure.code], detail);
}

/**
 * @param failure the extension action's failed arm
 * @returns the reply the panel channel can carry
 */
function extensionFailureReply(failure: {
  readonly code: AgentExtensionFailureCode;
  readonly detail: string;
}): CommandReply {
  return refused(AGENT_EXTENSION_REPLY_CODES[failure.code], failure.detail);
}

/** One profile verb, as the arguments spell it. */
type ProfileRequest =
  { readonly verb: "usage" } | { readonly verb: "save" | "load" | "delete"; readonly name: string };

/**
 * Read the profile arguments.
 *
 * The verb is the first word and the name is everything after it, so a name with
 * spaces survives. An unknown verb is a bad request rather than a silent usage
 * answer: a reader who typed `save` and got a help text would think it ran.
 *
 * @param args the raw arguments after the path
 * @returns the request, or `null` when the verb or the name is unusable
 */
function profileRequestOf(args: string): ProfileRequest | null {
  const text = args.trim();

  if (text === "") return { verb: "usage" };

  const split = text.search(/\s/);
  const verb = (split === -1 ? text : text.slice(0, split)).toLowerCase();
  const name = split === -1 ? "" : text.slice(split + 1).trim();

  if (verb === "usage") return { verb: "usage" };

  if (verb !== "save" && verb !== "load" && verb !== "delete") return null;

  return name === "" ? null : { verb, name };
}

/** A choice that either produced a value or already has the reply to send. */
type Choice<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reply: CommandReply };

/**
 * Build the dispatcher over the shared verbs and the host's native ports.
 *
 * @param deps the owner, the live connection and the optional native ports
 * @returns the dispatcher the panel channel calls, with a path guard
 */
export function createAgentCommandDispatch(deps: AgentCommandDispatchDeps): AgentCommandDispatch {
  const log = deps.log ?? ((): void => undefined);

  /**
   * @param code the diagnostic code @param detail optional structured fields
   * @returns nothing; a broken sink never fails a command
   */
  function report(code: string, detail?: Record<string, unknown>): void {
    try {
      deps.log?.(code, detail);
    } catch {
      // A diagnostic sink is not allowed to fail a command.
    }
  }

  /** The live connection, or `null` when the runtime cannot state one. */
  function liveConnection(): { readonly home: string; readonly generation: number } | null {
    try {
      const connection = deps.source.connection();

      if (
        typeof connection.home !== "string" ||
        connection.home === "" ||
        !Number.isSafeInteger(connection.generation)
      ) {
        return null;
      }

      return { home: connection.home, generation: connection.generation };
    } catch {
      return null;
    }
  }

  /** Tell the settings surface that a write it draws has landed. */
  function announce(): void {
    if (deps.refresh === undefined) return;

    try {
      deps.refresh();
    } catch (thrown: unknown) {
      report("AGENT_COMMAND_REFRESH_FAILED", { detail: describeError(thrown) });
    }
  }

  /** The child's narrow agent port, with the connection read at each fence. */
  function extensionPort(): AgentExtensionPort {
    return {
      invoke: (call: CommandCall) => deps.source.invoke(deps.source.connection().home, call),
      connection: () => {
        const connection = deps.source.connection();

        return { home: connection.home, generation: connection.generation };
      },
    };
  }

  /**
   * Ask the host's native confirmation.
   *
   * @param request what the reader is being asked to approve
   * @returns `null` when accepted, or the reply that stops the command
   */
  async function confirm(request: AgentCommandConfirmation): Promise<CommandReply | null> {
    if (deps.confirm === undefined) {
      return unavailable("this shell has no native confirmation, so the command was not started.");
    }

    let accepted: boolean;

    try {
      accepted = await deps.confirm(request);
    } catch (thrown: unknown) {
      return refused("REJECTED", describeError(thrown));
    }

    return accepted
      ? null
      : refused("REJECTED", "the reader cancelled before anything was written.");
  }

  /**
   * Choose the preset the reader asked for, by name or from the native picker.
   *
   * @param args the raw arguments after the path
   * @returns the preset, or the reply that stops the command
   */
  async function choosePreset(args: string): Promise<Choice<AgentPersonalityPreset>> {
    const typed = args.trim();

    if (typed !== "") {
      const named = AGENT_PERSONALITY_PRESETS.find((preset) => preset === typed);

      return named === undefined
        ? {
            ok: false,
            reply: badPayload(
              `the personality preset is not one the engine offers: ${AGENT_PERSONALITY_PRESETS.join(", ")}.`,
            ),
          }
        : { ok: true, value: named };
    }

    if (deps.pickPreset === undefined) {
      return {
        ok: false,
        reply: badPayload(
          `the personality command needs a preset in this build: ${AGENT_PERSONALITY_PRESETS.join(", ")}.`,
        ),
      };
    }

    let picked: AgentPersonalityPreset | undefined;

    try {
      picked = await deps.pickPreset(AGENT_PERSONALITY_PRESETS);
    } catch (thrown: unknown) {
      return { ok: false, reply: refused("REJECTED", describeError(thrown)) };
    }

    if (picked === undefined) {
      return {
        ok: false,
        reply: refused("REJECTED", "the reader cancelled the personality choice."),
      };
    }

    const known = AGENT_PERSONALITY_PRESETS.find((preset) => preset === picked);

    return known === undefined
      ? {
          ok: false,
          reply: badPayload("the picker returned a personality preset the engine does not offer."),
        }
      : { ok: true, value: known };
  }

  /**
   * Run one verb for one checked binding.
   *
   * @param name the verb @param scope the pair the host verified
   * @param args the raw arguments after the path
   * @returns the engine's answer, or a mapped refusal
   */
  async function runVerb(
    name: AgentCommandName,
    scope: PanelCommandScope,
    args: string,
  ): Promise<CommandReply> {
    const live = liveConnection();

    if (live === null) {
      return refused(
        "NOT_CONNECTED",
        "the agent command was not run because no current connection could be named.",
      );
    }

    if (typeof scope.agentId !== "string" || scope.agentId.trim() === "") {
      return badPayload("the command named no agent.");
    }

    const target: AgentExtensionTarget = { agentId: scope.agentId, scope: live };
    const text = args.trim();

    switch (name) {
      case "list": {
        if (text !== "") return badPayload("the agent listing takes no arguments.");

        const read = await deps.owner.read();

        return read.ok ? answered({ agents: read.value }) : agentFailureReply(read);
      }

      case "pinned": {
        if (text !== "") return badPayload("the pinned listing takes no arguments.");

        const read = await deps.owner.pinned();

        return read.ok
          ? answered({ agents: read.value.agents, droppedIds: read.value.droppedIds })
          : agentFailureReply(read);
      }

      case "rename": {
        if (text === "") return badPayload("an agent rename needs a name.");

        const settled = await deps.owner.rename(target, text);

        return settled.ok ? answered(settled.value) : agentFailureReply(settled);
      }

      case "describe": {
        if (text === "") return badPayload("an agent description needs text.");

        const settled = await deps.owner.describe(target, text);

        return settled.ok ? answered(settled.value) : agentFailureReply(settled);
      }

      case "pin": {
        const settled = await deps.owner.pin(target, text === "" ? {} : { label: text });

        return settled.ok ? answered(settled.value) : agentFailureReply(settled);
      }

      case "unpin": {
        if (text !== "") return badPayload("the unpin command takes no arguments.");

        const settled = await deps.owner.unpin(target);

        return settled.ok ? answered(settled.value) : agentFailureReply(settled);
      }

      case "profile": {
        const request = profileRequestOf(args);

        if (request === null) {
          return badPayload("the profile verb is save, load, delete or usage.");
        }

        if (request.verb === "usage") {
          return answered({ verbs: ["save <name>", "load <name>", "delete <name>"] });
        }

        if (request.verb === "save") {
          const gate = await confirm({
            kind: "profile-save",
            agentId: scope.agentId,
            name: request.name,
          });

          if (gate !== null) return gate;

          const settled = await deps.owner.saveProfile(target, request.name);

          return settled.ok ? answered(settled.value) : agentFailureReply(settled);
        }

        const settled =
          request.verb === "load"
            ? await deps.owner.loadProfile(request.name)
            : await deps.owner.deleteProfile(request.name);

        return settled.ok ? answered(settled.value) : agentFailureReply(settled);
      }

      case "personality": {
        const choice = await choosePreset(args);

        if (!choice.ok) return choice.reply;

        const gate = await confirm({
          kind: "personality",
          agentId: scope.agentId,
          preset: choice.value,
        });

        if (gate !== null) return gate;

        const settled = await applyAgentPersonality(extensionPort(), target, choice.value);

        if (!settled.ok) return extensionFailureReply(settled);

        announce();

        return answered(settled.value);
      }

      case "system": {
        if (text === "") return badPayload("an agent system prompt needs text.");

        // The prompt is written exactly as the reader typed it, spacing included:
        // trimming here would silently edit prose the reader is looking at.
        const settled = await writeAgentSystemPrompt(extensionPort(), target, args);

        if (!settled.ok) return extensionFailureReply(settled);

        announce();

        return answered(settled.value);
      }

      case "toolset": {
        if (text === "") {
          if (deps.focus === undefined) {
            return badPayload("the toolset command needs a toolset preference in this build.");
          }

          try {
            deps.focus("toolset");
          } catch (thrown: unknown) {
            return refused("REJECTED", describeError(thrown));
          }

          return answered({ focused: "toolset" });
        }

        if (deps.writeToolset === undefined) {
          return unavailable("this shell has no toolset writer, so the toolset was not changed.");
        }

        if (typeof scope.conversationId !== "string" || scope.conversationId.trim() === "") {
          return badPayload("the toolset command named no conversation.");
        }

        const port: AgentToolsetPort = {
          writeToolset: deps.writeToolset,
          connection: () => {
            const connection = deps.source.connection();

            return { home: connection.home, generation: connection.generation };
          },
        };
        const conversationTarget: AgentConversationTarget = {
          agentId: scope.agentId,
          conversationId: scope.conversationId,
          scope: live,
        };
        const settled = await writeAgentToolset(port, conversationTarget, text);

        if (!settled.ok) return extensionFailureReply(settled);

        announce();

        return answered(settled.value);
      }

      case "subagents": {
        if (text !== "") return badPayload("reading subagent runs takes no arguments.");

        if (deps.subagents === undefined) {
          return unavailable("this shell has no subagent table, so the runs cannot be read.");
        }

        if (typeof scope.conversationId !== "string" || scope.conversationId.trim() === "") {
          return badPayload("the subagent reading named no conversation.");
        }

        const settled = readSubagentRuns(
          {
            subagents: deps.subagents,
            connection: () => live,
          },
          { conversationId: scope.conversationId, scope: live },
        );

        return settled.ok ? answered(settled.value) : extensionFailureReply(settled);
      }

      default:
        return refused(
          "COMMAND_UNKNOWN_CAPABILITY",
          "this path is not carried by the agent command dispatcher.",
        );
    }
  }

  return {
    handles(path) {
      return agentCommandOfPath(path) !== null;
    },

    async run(scope, path, args) {
      const name = agentCommandOfPath(path);

      if (name === null) {
        return refused(
          "COMMAND_UNKNOWN_CAPABILITY",
          "this path is not carried by the agent command dispatcher.",
        );
      }

      if (typeof args !== "string" || args.length > PANEL_COMMAND_ARGS_LIMIT) {
        return badPayload("the command carried unreadable arguments.");
      }

      try {
        return await runVerb(name, scope, args);
      } catch (thrown: unknown) {
        report("AGENT_COMMAND_DISPATCH_FAILED", { detail: describeError(thrown) });

        return refused("REJECTED", describeError(thrown));
      }
    },
  };
}
