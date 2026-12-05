/**
 * The desktop window's half of the agent commands a page can run.
 *
 * Why this is a separate module
 *   The shared command table resolves `/agent ...` to a canonical path, and the
 *   shared run store draws the receipt. Neither of them knows which pane asked,
 *   which agent it shows, or which home and connection the commands belong to:
 *   those are the window's facts, settled when the runtime bound the pane. This
 *   module is the adapter between the two: it takes the confirmed binding from
 *   the window, turns a path and its argument text into one narrow request over
 *   the shell's agent route, and maps the answer into the three arms the page
 *   already draws.
 *
 * Why the request is built here and not by the page
 *   The route accepts a closed verb list and demands the pane claim its own bind
 *   issued. A page can name neither: it can only say which command the reader
 *   typed. The binding therefore supplies the agent, the home and the connection
 *   generation, and the claim provider supplies the token; the page contributes
 *   the path and the reader's words. That is also why the request type is a union
 *   rather than one loose object -- a verb cannot be sent without the fields it
 *   needs.
 *
 * Why selection and confirmation are injected
 *   Two of these commands cannot be run from a line alone. A saved-profile write
 *   renames the current agent and pins it, and the reader has to say yes to both
 *   effects; a personality switch rewrites the agent's memory, so it is confirmed
 *   the same way. Loading or deleting a saved profile may also need the reader to
 *   pick one when the line named none. Both are questions with a UI, and a
 *   transport that invented its own dialog would be a second window. They travel
 *   in as `confirm` and `choose`: absent, the action refuses instead of performing
 *   a write nobody confirmed, and the reader keeps their input.
 *
 * Why the switch is a port
 *   Loading a saved profile locates an agent; it does not move the window. Only
 *   the window knows which workspace may be switched and which conversation
 *   belongs to the agent it shows, so the move travels in as `activateAgent`
 *   and the receipt reports the window's own read-back. A window that supplies
 *   none still locates the profile and claims nothing about switching.
 *
 * Why the extension verbs are ports rather than requests
 *   Personality, system prompt and toolset are not part of the shell's agent
 *   route; they belong to the existing native settings surfaces, which own their
 *   own selection, read-back and recompile notice. This module delegates to those
 *   ports when the window supplies them and advertises the path only then. It
 *   holds no capability name, no preset validation beyond the shared vocabulary,
 *   and no second copy of the settings state -- a copy here would disagree with
 *   the control the reader actually used.
 *
 * What refresh is
 *   A write answer carries the directory the owner read after it settled. This
 *   module hands that reading to the window's sink and keeps the latest one, so a
 *   rail can repaint from one answer instead of asking again. It never moves the
 *   connection generation and never re-reads the listing itself.
 */

import type { AgentRecord } from "@haruyuki/core";
import type { ConversationCommandTransport, ReloadCommandResult } from "@haruyuki/ui";

/** The directory one repaint needs, as the shell's route answers it. */
export interface AgentDirectoryReading {
  /** Every agent the live home lists, in the engine's order. */
  readonly agents: readonly AgentRecord[];
  /** The pinned ids that the listing still resolves, in pin order. */
  readonly pinnedIds: readonly string[];
  /** The stored ids this home did not list; left in the preference file. */
  readonly droppedIds: readonly string[];
}

/**
 * The confirmed binding a command is filed under.
 *
 * Every field is the host's own fact. `agentName` is present so a confirmation
 * can name the agent the reader is about to rename; `home` and `generation` are
 * the pair the shared verbs compare before they write. A `null` half is the
 * host's explicit "this build cannot name it", never a wildcard.
 */
export interface AgentCommandBinding {
  /** The agent the window shows, or `null` before one is bound. */
  readonly agentId: string | null;
  /** The name the window last read for it, when it has one. */
  readonly agentName: string | null;
  /** The engine home token, as the runtime published it. */
  readonly home: string | null;
  /** Which activation of that home the window is serving. */
  readonly generation: number | null;
}

/**
 * The connection an agent id was read under, as it travels on the wire.
 *
 * Flat rather than nested, because the route decodes the three fields on their
 * own: an id without the home and generation it was read under cannot be fenced,
 * and a nested object would make a missing half look like an absent connection
 * rather than an unusable request.
 */
export interface AgentCommandWireTarget {
  readonly agentId: string;
  readonly home: string;
  /** The connection generation, counted from one. */
  readonly generation: number;
}

/**
 * One request over the shell's agent route.
 *
 * The claim is part of every arm: the route attributes a request to a pane, and
 * a request without one is refused before anything is read or written.
 */
export type AgentCommandWireRequest =
  | { readonly verb: "read"; readonly claim: string }
  | { readonly verb: "pinned"; readonly claim: string }
  | {
      readonly verb: "loadProfile" | "deleteProfile";
      readonly claim: string;
      readonly name: string;
    }
  | {
      readonly verb: "rename" | "saveProfile";
      readonly claim: string;
      readonly target: AgentCommandWireTarget;
      readonly name: string;
    }
  | {
      readonly verb: "describe";
      readonly claim: string;
      readonly target: AgentCommandWireTarget;
      readonly description: string;
    }
  | {
      readonly verb: "pin";
      readonly claim: string;
      readonly target: AgentCommandWireTarget;
      readonly label: string | null;
    }
  | { readonly verb: "unpin"; readonly claim: string; readonly target: AgentCommandWireTarget };

/**
 * One request before the claim is attached.
 *
 * `Omit` over a union collapses to its common keys, which would lose `target`,
 * `name` and `label`; distributing over the union keeps each arm's fields.
 */
type WithoutClaim<T> = T extends unknown ? Omit<T, "claim"> : never;

/** One request body, before the pane claim is attached. */
export type AgentCommandWireBody = WithoutClaim<AgentCommandWireRequest>;

/** One failed answer: the shared failure code and the sentence behind it. */
export interface AgentReplyFailure {
  readonly ok: false;
  /** The shared code, or one of the route's own pane refusals. */
  readonly code: string;
  /** English text for a log or a receipt; never translated here. */
  readonly detail: string;
  /**
   * The engine's own sentence, when the answer carried one.
   *
   * It is written for the reader and is what a receipt shows; `detail` is this
   * side's diagnostic line and only the fallback. A blank sentence is treated as
   * absent rather than shown.
   */
  readonly engineText?: string;
  /** Whether anything was handed to a port before this failure. */
  readonly sent: boolean;
}

/** One narrowed answer from the route. */
export type AgentReply =
  | {
      readonly ok: true;
      readonly value: unknown;
      /** The reading a write attached, when it read one. */
      readonly directory: AgentDirectoryReading | null;
    }
  | AgentReplyFailure;

/** One question the reader has to answer before a write runs. */
export type AgentConfirmation =
  | {
      readonly kind: "profile-save";
      /** The agent that will be renamed. */
      readonly agentId: string;
      /** The name the window last read for it, or `null`. */
      readonly agentName: string | null;
      /** The name it will take, and the pin it will gain. */
      readonly name: string;
    }
  | {
      readonly kind: "personality";
      readonly agentId: string;
      /** One preset from {@link AGENT_COMMAND_PERSONALITIES}. */
      readonly preset: string;
    };

/**
 * One choice the reader has to make before a command can name its target.
 *
 * `profile` carries the rows the reader is choosing between, because only the
 * window has read the pinned listing. `personality` carries the closed preset
 * vocabulary, so the picker cannot offer a value the engine will refuse.
 */
export type AgentChoice =
  | {
      readonly kind: "profile";
      readonly action: "load" | "delete";
      readonly agents: readonly AgentRecord[];
    }
  | {
      readonly kind: "personality";
      readonly presets: readonly AgentPersonalityPreset[];
    };

/** One preset the personality switch accepts. */
export const AGENT_COMMAND_PERSONALITIES = [
  "blank",
  "kawaii",
  "linus",
  "memo",
  "tutorial",
] as const;

/** One personality preset from {@link AGENT_COMMAND_PERSONALITIES}. */
export type AgentPersonalityPreset = (typeof AGENT_COMMAND_PERSONALITIES)[number];

/**
 * What one extension verb came to, already narrowed by the native surface.
 *
 * The native settings control owns the engine call, the read-back and the
 * recompile notice; this module only needs to know which of the page's three arms
 * to draw. A `refused` carries the engine's own sentence, not one invented here.
 */
export type AgentExtensionOutcome =
  | { readonly status: "applied" }
  | { readonly status: "refused"; readonly reason: string | null }
  | { readonly status: "unknown" };

/**
 * The native settings verbs the extension paths delegate to.
 *
 * Each is optional: a window that has not wired the control does not advertise
 * the path, and the shared layer draws its own "not wired here" sentence instead
 * of a completion nobody produced. The module never calls an engine capability.
 */
export interface AgentExtensionPorts {
  /** Apply one personality preset to an existing agent and read it back. */
  readonly applyPersonality?: (
    agentId: string,
    preset: AgentPersonalityPreset,
  ) => Promise<AgentExtensionOutcome>;
  /**
   * Write one agent's system prompt and read it back.
   *
   * The text is the reader's, verbatim: it comes from the shared editor or from
   * the argument they typed after the path, and it is never a preset this side
   * picked -- a frozen preset copied into the record would be a prompt the reader
   * never chose. A shell that cannot write answers `refused`; one that wrote and
   * could not read the record back answers `unknown` rather than a success
   * nobody checked.
   */
  readonly editSystemPrompt?: (agentId: string, prompt: string) => Promise<AgentExtensionOutcome>;
  /** Open the native toolset control for one agent; it writes and re-reads. */
  readonly editToolset?: (agentId: string) => Promise<AgentExtensionOutcome>;
}

/** Everything the window supplies to these commands. */
export interface AgentCommandPorts {
  /**
   * Hand one request to the shell's agent route.
   *
   * The window composes this over the preload bridge and the route's channel, so
   * this module never names a channel and stays testable without one.
   */
  readonly invoke: (request: AgentCommandWireRequest) => Promise<unknown>;
  /** The pane claim presenting this pane, read at request time. */
  readonly claim: () => string | null;
  /** The agent the window shows now, for the late-answer guard. */
  readonly currentAgentId: () => string | null;
  /** Ask the reader to confirm one multi-effect write. */
  readonly confirm?: (request: AgentConfirmation) => Promise<boolean>;
  /** Ask the reader to pick one target the line did not name. */
  readonly choose?: (request: AgentChoice) => Promise<string | null>;
  /**
   * Move the window to one agent, answering whether it now shows it.
   *
   * `true` is the window's own read-back that the frame shows the agent,
   * `false` that the switch did not land, and `null` that this window has no
   * navigation to offer at all. The third answer lets a receipt tell "the
   * window would not move" from "there is no window to move": the first is a
   * refusal the reader can act on, the second makes no claim. A load whose
   * receipt said "loaded" while the old agent stayed on screen is the defect
   * this port exists to prevent.
   */
  readonly activateAgent?: (agentId: string) => Promise<boolean | null> | boolean | null;
  /** The native settings verbs behind the extension paths. */
  readonly extensions?: AgentExtensionPorts;
  /** Repaint sink for the directory every write carries back. */
  readonly onDirectory?: (reading: AgentDirectoryReading) => void;
  /** Diagnostic sink; codes and ids only, never the reader's text. */
  readonly log?: (code: string, detail?: Readonly<Record<string, unknown>>) => void;
}

/**
 * The commands this window advertises for one binding.
 *
 * The directory reads need nothing but a claim. The verbs that name an agent need
 * a complete binding, because the route refuses a target whose scope cannot be
 * compared. `agent profile` is always offered: its help and usage arms run with
 * no target, and a write half refuses where the save or the name is missing.
 * The extension paths appear only when the native control behind them is wired.
 *
 * @param ports the window's verbs
 * @param binding the confirmed binding
 * @returns the paths the page may offer as runnable here
 */
export function agentCommandAvailability(
  ports: AgentCommandPorts,
  binding: AgentCommandBinding,
): ReadonlySet<string> {
  const paths = new Set<string>(["agent list", "agent pinned", "agent profile"]);
  const targeted = targetOf(binding) !== null;

  if (targeted) {
    paths.add("agent pin");
    paths.add("agent unpin");
    paths.add("agent rename");
    paths.add("agent describe");
  }

  if (targeted && ports.extensions?.applyPersonality !== undefined) paths.add("agent personality");
  if (targeted && ports.extensions?.editSystemPrompt !== undefined) paths.add("agent system");
  if (targeted && ports.extensions?.editToolset !== undefined) paths.add("agent toolset");

  return paths;
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns the trimmed text it is, or `null` when blank */
function textOf(value: unknown): string | null {
  if (typeof value !== "string") return null;

  const text = value.trim();

  return text === "" ? null : text;
}

/** @param raw the argument text the reader typed @returns the first word, or `null` */
function firstWord(raw: string): string | null {
  return textOf(textOf(raw)?.split(/\s+/, 1)[0]);
}

/** @param raw the argument text after the first word @returns the rest, or `null` */
function restOf(raw: string): string | null {
  const trimmed = textOf(raw);
  const first = firstWord(raw);

  if (trimmed === null || first === null) return null;

  return textOf(trimmed.slice(first.length));
}

/** @param value one untrusted directory @returns the reading, or `null` */
function directoryOf(value: unknown): AgentDirectoryReading | null {
  if (!isRecord(value)) return null;

  const rows = value["agents"];
  const pinnedIds = value["pinnedIds"];
  const droppedIds = value["droppedIds"];

  if (!Array.isArray(rows) || !Array.isArray(pinnedIds) || !Array.isArray(droppedIds)) return null;

  const agents: AgentRecord[] = [];

  for (const row of rows) {
    if (!isRecord(row)) return null;

    const id = row["id"];
    const name = row["name"];
    const description = row["description"];

    if (typeof id !== "string" || typeof name !== "string") return null;
    if (description !== null && typeof description !== "string") return null;

    agents.push({ id, name, description });
  }

  if (!pinnedIds.every((id) => typeof id === "string")) return null;
  if (!droppedIds.every((id) => typeof id === "string")) return null;

  return {
    agents,
    pinnedIds: pinnedIds as readonly string[],
    droppedIds: droppedIds as readonly string[],
  };
}

/** @param value one untrusted pinned reading @returns its agents, or `null` */
function pinnedAgentsOf(value: unknown): readonly AgentRecord[] | null {
  if (!isRecord(value) || !Array.isArray(value["agents"])) return null;

  const agents: AgentRecord[] = [];

  for (const row of value["agents"]) {
    if (!isRecord(row)) return null;

    const id = row["id"];
    const name = row["name"];
    const description = row["description"];

    if (typeof id !== "string" || typeof name !== "string") return null;
    if (description !== null && typeof description !== "string") return null;

    agents.push({ id, name, description });
  }

  return agents;
}

/** @param value one untrusted located profile @returns the agent it named, or `null` */
function locatedAgentOf(value: unknown): AgentRecord | null {
  if (!isRecord(value)) return null;

  const located = value["agent"];

  if (!isRecord(located)) return null;

  const id = located["id"];
  const name = located["name"];
  const description = located["description"];

  if (typeof id !== "string" || typeof name !== "string") return null;
  if (description !== null && typeof description !== "string") return null;

  return { id, name, description };
}

/**
 * Narrow one answer from the route.
 *
 * The route answers in the shared result shape, so `ok` decides the arm and
 * nothing is guessed: an unreadable payload is `null`, which every caller reports
 * as "nobody answered". The engine's own sentence travels alongside the code when
 * the reply carries one, so a receipt need not hide it behind `detail`.
 *
 * @param value the untrusted reply
 * @returns the narrowed reply, or `null` when it is not one
 */
function replyOf(value: unknown): AgentReply | null {
  if (!isRecord(value)) return null;

  if (value["ok"] === true) {
    return {
      ok: true,
      value: value["value"],
      directory: directoryOf(value["directory"]),
    };
  }

  const code = value["code"];
  const detail = value["detail"];
  const sent = value["sent"];

  if (value["ok"] !== false || typeof code !== "string" || typeof detail !== "string") {
    return null;
  }

  const engineText = textOf(value["engineText"]);

  return {
    ok: false,
    code,
    detail,
    ...(engineText === null ? {} : { engineText }),
    sent: sent === true,
  };
}

/** @param binding the confirmed binding @returns the target the route takes, or `null` */
function targetOf(binding: AgentCommandBinding): AgentCommandWireTarget | null {
  if (binding.agentId === null || binding.home === null || binding.generation === null) {
    return null;
  }

  return {
    agentId: binding.agentId,
    home: binding.home,
    generation: binding.generation,
  };
}

/** @param binding the binding a command was issued under @param ports the window @returns whether it still holds */
function stillBound(binding: AgentCommandBinding, ports: AgentCommandPorts): boolean {
  return ports.currentAgentId() === binding.agentId;
}

/** The claim this pane presents, or `null` when it has none yet. */
function claimOf(ports: AgentCommandPorts): string | null {
  try {
    return ports.claim();
  } catch {
    return null;
  }
}

/** The names a receipt can carry, or `null` when there are none. */
function namesOf(agents: readonly AgentRecord[]): string | null {
  return agents.length === 0 ? null : agents.map((agent) => agent.name || agent.id).join(", ");
}

/** What one narrowed answer means for a command. */
type Asked =
  | { readonly kind: "answered"; readonly reply: AgentReply }
  | { readonly kind: "refused" }
  | { readonly kind: "unknown" };

/**
 * Send one request and narrow its answer.
 *
 * A claim that is absent means nothing can be attributed, so nothing travels; a
 * call that threw is the absence of an answer, not the engine's refusal.
 *
 * @param request the request without its claim
 * @param ports the window's verbs
 * @returns what the route answered, or why there is no usable answer
 */
async function ask(request: AgentCommandWireBody, ports: AgentCommandPorts): Promise<Asked> {
  const claim = claimOf(ports);

  if (claim === null) return { kind: "refused" };

  let value: unknown;

  try {
    value = await ports.invoke({ ...request, claim } as AgentCommandWireRequest);
  } catch {
    return { kind: "unknown" };
  }

  if (ports.onDirectory !== undefined) {
    const directory = isRecord(value) ? directoryOf(value["directory"]) : null;

    if (directory !== null) ports.onDirectory(directory);
  }

  const reply = replyOf(value);

  return reply === null ? { kind: "unknown" } : { kind: "answered", reply };
}

/**
 * Map one refusal reply to the page's arm.
 *
 * The engine's own words come first: they are written for the reader, and the
 * receipt is the only place they reach one. `detail` is this side's diagnostic
 * sentence and is shown only when the reply carried no engine sentence.
 */
function refusedFrom(reply: AgentReplyFailure): ReloadCommandResult {
  return { kind: "refused", reason: textOf(reply.engineText) ?? textOf(reply.detail) };
}

/**
 * Map one answered reply whose value the caller could not use.
 *
 * A successful arm with a value the caller cannot read is not a refusal: the
 * effect may well have landed, and claiming it did not is the one sentence this
 * module must never invent.
 */
function unreadable(): ReloadCommandResult {
  return { kind: "unknown" };
}

/** Run the directory read. */
async function runList(ports: AgentCommandPorts): Promise<ReloadCommandResult> {
  const asked = await ask({ verb: "read" }, ports);

  if (asked.kind === "refused") return { kind: "refused", reason: null };
  if (asked.kind === "unknown") return { kind: "unknown" };
  if (!asked.reply.ok) return refusedFrom(asked.reply);

  const directory = directoryOf(asked.reply.value) ?? asked.reply.directory;

  return directory === null
    ? unreadable()
    : { kind: "completed", output: namesOf(directory.agents) };
}

/** Run the pinned-set read. */
async function runPinned(ports: AgentCommandPorts): Promise<ReloadCommandResult> {
  const asked = await ask({ verb: "pinned" }, ports);

  if (asked.kind === "refused") return { kind: "refused", reason: null };
  if (asked.kind === "unknown") return { kind: "unknown" };
  if (!asked.reply.ok) return refusedFrom(asked.reply);

  const agents = pinnedAgentsOf(asked.reply.value);

  return agents === null ? unreadable() : { kind: "completed", output: namesOf(agents) };
}

/** Run pin or unpin against the binding's agent. */
async function runPin(
  raw: string,
  binding: AgentCommandBinding,
  ports: AgentCommandPorts,
): Promise<ReloadCommandResult> {
  const target = targetOf(binding);

  if (target === null) return { kind: "refused", reason: null };
  if (!stillBound(binding, ports)) return { kind: "unknown" };

  const asked = await ask({ verb: "pin", target, label: textOf(raw) }, ports);

  if (asked.kind === "refused") return { kind: "refused", reason: null };
  if (asked.kind === "unknown") return { kind: "unknown" };
  if (!stillBound(binding, ports)) return { kind: "unknown" };
  if (!asked.reply.ok) return refusedFrom(asked.reply);

  return { kind: "completed", output: null };
}

/** Run unpin against the binding's agent. */
async function runUnpin(
  binding: AgentCommandBinding,
  ports: AgentCommandPorts,
): Promise<ReloadCommandResult> {
  const target = targetOf(binding);

  if (target === null) return { kind: "refused", reason: null };
  if (!stillBound(binding, ports)) return { kind: "unknown" };

  const asked = await ask({ verb: "unpin", target }, ports);

  if (asked.kind === "refused") return { kind: "refused", reason: null };
  if (asked.kind === "unknown") return { kind: "unknown" };
  if (!stillBound(binding, ports)) return { kind: "unknown" };
  if (!asked.reply.ok) return refusedFrom(asked.reply);

  return { kind: "completed", output: null };
}

/** Run rename against the binding's agent. */
async function runRename(
  raw: string,
  binding: AgentCommandBinding,
  ports: AgentCommandPorts,
): Promise<ReloadCommandResult> {
  const target = targetOf(binding);
  const name = textOf(raw);

  if (target === null || name === null) return { kind: "refused", reason: null };
  if (!stillBound(binding, ports)) return { kind: "unknown" };

  const asked = await ask({ verb: "rename", target, name }, ports);

  if (asked.kind === "refused") return { kind: "refused", reason: null };
  if (asked.kind === "unknown") return { kind: "unknown" };
  if (!stillBound(binding, ports)) return { kind: "unknown" };
  if (!asked.reply.ok) return refusedFrom(asked.reply);

  return { kind: "completed", output: null };
}

/** Run describe against the binding's agent. */
async function runDescribe(
  raw: string,
  binding: AgentCommandBinding,
  ports: AgentCommandPorts,
): Promise<ReloadCommandResult> {
  const target = targetOf(binding);
  const description = textOf(raw);

  if (target === null || description === null) return { kind: "refused", reason: null };
  if (!stillBound(binding, ports)) return { kind: "unknown" };

  const asked = await ask({ verb: "describe", target, description }, ports);

  if (asked.kind === "refused") return { kind: "refused", reason: null };
  if (asked.kind === "unknown") return { kind: "unknown" };
  if (!stillBound(binding, ports)) return { kind: "unknown" };
  if (!asked.reply.ok) return refusedFrom(asked.reply);

  return { kind: "completed", output: null };
}

/** The actions the saved-profile family offers, and the line that names them. */
const PROFILE_USAGE = "save <name> | load <name> | delete <name> | usage";

/**
 * The sentence a load shows when the profile was located but the window stayed.
 *
 * The file read happened and the agent is named; the switch the reader asked for
 * did not. Saying so keeps the two facts apart instead of reporting the one that
 * did happen as both.
 */
const PROFILE_NOT_SWITCHED =
  "the saved profile was located, but the window is still showing another agent.";

/**
 * Ask the reader which saved profile a command without a name means.
 *
 * The rows come from the pinned reading, because a saved profile is exactly a
 * pinned agent of this home. A window without a picker refuses rather than
 * guessing the first row.
 *
 * @param action which profile verb is asking
 * @param ports the window's verbs
 * @returns the chosen name, or `null`
 */
async function chooseProfile(
  action: "load" | "delete",
  ports: AgentCommandPorts,
): Promise<string | null> {
  const choose = ports.choose;

  if (choose === undefined) return null;

  const asked = await ask({ verb: "pinned" }, ports);

  if (asked.kind !== "answered" || !asked.reply.ok) return null;

  const agents = pinnedAgentsOf(asked.reply.value);

  if (agents === null) return null;

  return choose({ kind: "profile", action, agents });
}

/** Run one saved-profile verb. */
async function runProfile(
  raw: string,
  binding: AgentCommandBinding,
  ports: AgentCommandPorts,
): Promise<ReloadCommandResult> {
  const action = firstWord(raw);

  if (action === null || action === "usage") {
    return { kind: "completed", output: PROFILE_USAGE };
  }

  if (action === "save") {
    const target = targetOf(binding);
    const name = restOf(raw);

    if (target === null || name === null) return { kind: "refused", reason: null };
    if (!stillBound(binding, ports)) return { kind: "unknown" };

    const confirm = ports.confirm;

    // A multi-effect write with no confirmation surface is not performed: the
    // reader has not agreed to rename the agent and pin it.
    if (confirm === undefined) return { kind: "refused", reason: null };

    const accepted = await confirm({
      kind: "profile-save",
      agentId: binding.agentId as string,
      agentName: binding.agentName,
      name,
    });

    if (!accepted) return { kind: "refused", reason: null };
    if (!stillBound(binding, ports)) return { kind: "unknown" };

    const asked = await ask({ verb: "saveProfile", target, name }, ports);

    if (asked.kind === "refused") return { kind: "refused", reason: null };
    if (asked.kind === "unknown") return { kind: "unknown" };
    if (!stillBound(binding, ports)) return { kind: "unknown" };
    if (!asked.reply.ok) return refusedFrom(asked.reply);

    return { kind: "completed", output: null };
  }

  if (action !== "load" && action !== "delete") {
    return { kind: "refused", reason: PROFILE_USAGE };
  }

  const named = restOf(raw);
  const name = named ?? (await chooseProfile(action, ports));

  if (name === null) return { kind: "refused", reason: null };
  if (!stillBound(binding, ports)) return { kind: "unknown" };

  const asked = await ask(
    { verb: action === "load" ? "loadProfile" : "deleteProfile", name },
    ports,
  );

  if (asked.kind === "refused") return { kind: "refused", reason: null };
  if (asked.kind === "unknown") return { kind: "unknown" };
  if (!asked.reply.ok) return refusedFrom(asked.reply);

  if (action === "delete") return { kind: "completed", output: null };

  const located = locatedAgentOf(asked.reply.value);

  if (located === null) return unreadable();

  // Locating a profile is a read; moving the window to the agent it names is the
  // window's own navigation, and a window that offers none says only what it
  // read rather than claiming a move nobody made.
  const activate = ports.activateAgent;

  if (activate === undefined) return { kind: "completed", output: located.name };

  // An answer that lands after the reader moved to another agent must not drag
  // the window somewhere it did not ask for.
  if (!stillBound(binding, ports)) return { kind: "unknown" };

  let switched: boolean | null;

  try {
    switched = await activate(located.id);
  } catch {
    return { kind: "unknown" };
  }

  if (switched === null) return { kind: "completed", output: located.name };
  if (!switched) return { kind: "refused", reason: PROFILE_NOT_SWITCHED };

  return { kind: "completed", output: located.name };
}

/** Map one extension outcome to the page's arm. */
function extensionResult(outcome: AgentExtensionOutcome): ReloadCommandResult {
  switch (outcome.status) {
    case "applied":
      return { kind: "completed", output: null };
    case "refused":
      return { kind: "refused", reason: outcome.reason };
    case "unknown":
      return { kind: "unknown" };
  }
}

/** Run the personality switch through the native settings control. */
async function runPersonality(
  binding: AgentCommandBinding,
  ports: AgentCommandPorts,
): Promise<ReloadCommandResult> {
  const apply = ports.extensions?.applyPersonality;
  const agentId = binding.agentId;

  if (apply === undefined || agentId === null) return { kind: "refused", reason: null };

  const choose = ports.choose;
  const preset =
    choose === undefined
      ? null
      : await choose({ kind: "personality", presets: AGENT_COMMAND_PERSONALITIES });

  if (preset === null) return { kind: "refused", reason: null };
  if (!(AGENT_COMMAND_PERSONALITIES as readonly string[]).includes(preset)) {
    return { kind: "refused", reason: null };
  }

  const confirm = ports.confirm;

  // A personality switch rewrites the agent's memory: without a surface that can
  // ask the reader, the safe answer is that nothing was applied.
  if (confirm === undefined) return { kind: "refused", reason: null };

  const accepted = await confirm({ kind: "personality", agentId, preset });

  if (!accepted) return { kind: "refused", reason: null };
  if (!stillBound(binding, ports)) return { kind: "unknown" };

  return extensionResult(await apply(agentId, preset as AgentPersonalityPreset));
}

/**
 * Run the system-prompt path with the text the reader wrote.
 *
 * The prompt is handed over exactly as typed -- leading and trailing spacing
 * included -- because trimming it here would silently edit prose the reader is
 * looking at. An empty argument is not refused on this side: the shared box never
 * applies one, and a shell that receives one anyway answers it with its own
 * refusal instead of a sentence invented here.
 */
async function runSystem(
  rawArgs: string,
  binding: AgentCommandBinding,
  ports: AgentCommandPorts,
): Promise<ReloadCommandResult> {
  const edit = ports.extensions?.editSystemPrompt;
  const agentId = binding.agentId;

  if (edit === undefined || agentId === null) return { kind: "refused", reason: null };
  if (!stillBound(binding, ports)) return { kind: "unknown" };

  return extensionResult(await edit(agentId, rawArgs));
}

/** Run the toolset path through the native settings control. */
async function runToolset(
  binding: AgentCommandBinding,
  ports: AgentCommandPorts,
): Promise<ReloadCommandResult> {
  const edit = ports.extensions?.editToolset;
  const agentId = binding.agentId;

  if (edit === undefined || agentId === null) return { kind: "refused", reason: null };
  if (!stillBound(binding, ports)) return { kind: "unknown" };

  return extensionResult(await edit(agentId));
}

/**
 * Run one agent command in one binding.
 *
 * Exported for the test that drives each path without a DOM: the transport built
 * below is a thin wrapper over this function, and every mapping a reader can see
 * is decided here.
 *
 * @param path the canonical path the shared table resolved
 * @param rawArgs the argument text the reader typed
 * @param binding the confirmed binding the host captured
 * @param ports the window's verbs
 * @returns what the command came to
 */
export async function runAgentCommand(
  path: string,
  rawArgs: string,
  binding: AgentCommandBinding,
  ports: AgentCommandPorts,
): Promise<ReloadCommandResult> {
  switch (path) {
    case "agent list":
      return runList(ports);
    case "agent pinned":
      return runPinned(ports);
    case "agent pin":
      return runPin(rawArgs, binding, ports);
    case "agent unpin":
      return runUnpin(binding, ports);
    case "agent rename":
      return runRename(rawArgs, binding, ports);
    case "agent describe":
      return runDescribe(rawArgs, binding, ports);
    case "agent profile":
      return runProfile(rawArgs, binding, ports);
    case "agent personality":
      return runPersonality(binding, ports);
    case "agent system":
      return runSystem(rawArgs, binding, ports);
    case "agent toolset":
      return runToolset(binding, ports);
    default:
      // The shared layer only calls a path this transport advertised, so this is
      // an unreachable branch rather than a second answer for a known command.
      return { kind: "refused", reason: null };
  }
}

/** The transport one page reads, with the reading its rail can repaint from. */
export interface WorkspaceAgentCommandTransport extends ConversationCommandTransport {
  /** The last directory a write answered with, or `null` before one did. */
  directory(): AgentDirectoryReading | null;
}

/**
 * Build the transport one page reads.
 *
 * `scopeKey` is supplied by the caller rather than composed here: the host owns
 * the binding key, and two spellings of one binding would file one command's
 * receipt under two slots.
 *
 * @param input the binding, the window's verbs, and the host's binding key
 * @returns the commands the page may run in this binding
 */
export function buildAgentCommandTransport(input: {
  readonly binding: AgentCommandBinding;
  readonly ports: AgentCommandPorts;
  readonly scopeKey: string;
}): WorkspaceAgentCommandTransport {
  const { binding, scopeKey } = input;
  let last: AgentDirectoryReading | null = null;

  const ports: AgentCommandPorts = {
    ...input.ports,
    onDirectory: (reading) => {
      last = reading;
      input.ports.onDirectory?.(reading);
    },
  };

  const advertised = agentCommandAvailability(ports, binding);

  return {
    scopeKey,
    supports: (path: string) => advertised.has(path),
    run: (path: string, args: string) => runAgentCommand(path, args, binding, ports),
    directory: () => last,
  };
}
