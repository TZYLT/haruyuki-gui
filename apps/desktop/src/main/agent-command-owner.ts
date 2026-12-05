/**
 * The desktop shell's agent owner: the three ports the shared agent verbs need,
 * one renderer route over them, and the reading a surface repaints from.
 *
 * Why the shell keeps an owner instead of calling the shared verbs itself
 *   The verbs are facts about the engine: which capability patches an agent,
 *   what the read-back states, what a pinned set means, and when a page's target
 *   is no longer the one it captured. None of that belongs to a process. But the
 *   three ports do: the command dispatcher lives in the main process, the
 *   preference file is written there, and the trusted home-and-generation pair
 *   is issued there. This module is the one place that holds all three, so a
 *   renderer route, a menu action and a future surface all reach the same
 *   answers rather than three copies of them.
 *
 * Why the pinned set is read through the live listing
 *   The preference file records agent ids only. A name in that file would go
 *   stale the moment an agent was renamed, and the file is the thing a pin
 *   writes, so a name there would be a pin describing itself. The ids are
 *   resolved against the engine's own listing for the current home at read time;
 *   an id the listing does not return is reported as dropped and left in the
 *   file, because a home that is briefly unreadable must not delete the reader's
 *   choices.
 *
 * Why a write answers with the directory
 *   A rename changes a row the caller is looking at. Answering "done" and
 *   leaving the caller to ask again is the shape that shows the old name until
 *   something else happens to refresh it. Every write therefore reads the
 *   directory once after the verb settles and carries that reading back with the
 *   result, so one answer both states what happened and repaints the list. A
 *   target refused before anything was sent is the one exception: there is no
 *   engine call to make and the list is not the caller's question.
 *
 * What refresh is, and what it is not
 *   A write must not move the connection generation: that number is the trust
 *   boundary a page stamps its requests with, and a local preference write is
 *   not a reconnect. The visible refresh is the reading in this reply, plus the
 *   optional sink the composition root may wire to a dedicated push once one
 *   exists. This module never wakes the settings-generation push, because doing
 *   so would make every rename look like a disconnect to every open page.
 *
 * What this module deliberately does not do
 *   It does not create, delete or switch an agent; it does not touch the
 *   toolset, the personality, the system prompt or the subagent listing. Those
 *   are separate surfaces with their own confirmations. It also adds no second
 *   preference file and no second spelling of the pinned key: the shared module
 *   owns the key and this one only stores what it is given.
 *
 * The route, and why it carries its own verbs
 *   The display-preference routes expose three values the renderer may change.
 *   This route is the same idea one level up: a closed list of agent verbs, each
 *   named by what the surface is doing rather than by a capability. A renderer
 *   that could name a capability could address the engine directly, so the
 *   capability names stay inside the shared module and the shell answers only
 *   the verbs below.
 */

import {
  applyAgentPersonality,
  deleteAgentProfile,
  describeAgent,
  listAgentRecords,
  loadAgentProfile,
  pinAgent,
  pinnedAgentRecords,
  readPinnedAgentIds,
  renameAgent,
  saveAgentProfile,
  unpinAgent,
  writeAgentSystemPrompt,
  writeAgentToolset,
} from "@haruyuki/core";
import type {
  AgentCommandInvoker,
  AgentCommandPort,
  AgentCommandResult,
  AgentCommandTarget,
  AgentConnection,
  AgentConversationTarget,
  AgentExtensionFailure,
  AgentExtensionPort,
  AgentExtensionResult,
  AgentExtensionTarget,
  AgentPersonalityApplied,
  AgentPinOptions,
  AgentPinSuccess,
  AgentPreferencePort,
  AgentProfileSuccess,
  AgentRecord,
  AgentSystemPromptWritten,
  AgentToolsetPort,
  AgentToolsetWriter,
  AgentToolsetWritten,
  AgentUnpinSuccess,
  AgentWriteSuccess,
  PinnedAgentReading,
} from "@haruyuki/core";

/**
 * The renderer route over the agent verbs.
 *
 * Read from this module rather than spelled by the renderer, so the handler and
 * the caller cannot drift. The composition root adds it to the bridge's channel
 * allowlist; the preload refuses a name it cannot find.
 */
export const AGENT_COMMAND_CHANNEL = "bridge:control.agent.command";

/**
 * The closed verb list this route accepts.
 *
 * Named by user task, not by wire: `read` is the directory a switcher draws,
 * `pin` is the pinned set a rail marks, and the profile verbs are the three
 * actions the saved-profile family performs. An unknown verb is refused before
 * any port is touched.
 */
export const AGENT_COMMAND_VERBS = [
  "read",
  "pinned",
  "rename",
  "describe",
  "pin",
  "unpin",
  "saveProfile",
  "loadProfile",
  "deleteProfile",
] as const;

/** One accepted verb. */
export type AgentCommandVerb = (typeof AGENT_COMMAND_VERBS)[number];

/**
 * The refusal for a request this route could not decode.
 *
 * Not one of the shared failure codes: those say what the engine or a target
 * fence decided, and a malformed request never reached either. A page that sees
 * this code has a caller bug, not a state to recover from.
 */
export const AGENT_COMMAND_BAD_REQUEST = "AGENT_COMMAND_BAD_REQUEST" as const;

/** One refused request: what was unusable, never the value that was sent. */
export interface AgentCommandBadRequest {
  readonly ok: false;
  readonly code: typeof AGENT_COMMAND_BAD_REQUEST;
  readonly detail: string;
}

/** The directory one repaint needs: every agent, the pins, the ids that vanished. */
export interface AgentDirectoryReading {
  /** Every agent the live home lists, in the engine's order. */
  readonly agents: readonly AgentRecord[];
  /** The pinned ids that the listing still resolves, in pin order. */
  readonly pinnedIds: readonly string[];
  /** The stored ids this home did not list; left in the file. */
  readonly droppedIds: readonly string[];
}

/**
 * One write's answer: the shared result, plus the directory as it now reads.
 *
 * The directory is absent when the verb refused before anything left this
 * process, or when the follow-up listing could not be read. A caller that finds
 * it absent keeps what it drew and asks `read` again; a caller that finds it
 * present can repaint in one step.
 *
 * `engineText` is the engine's own refusal sentence, kept as a field of its own.
 * The shared verbs fold that sentence into `detail` beside their own
 * diagnostics, so a surface cannot tell the two apart by reading `detail`; this
 * module remembers the sentence as the refused reply passed and attaches it
 * here. It is absent when the engine gave none, and a surface then falls back
 * to `detail` rather than showing an invented sentence.
 */
export type AgentCommandEnvelope<T> = AgentCommandResult<T> & {
  readonly directory?: AgentDirectoryReading;
  readonly engineText?: string;
};

/**
 * One extension verb's answer: the shared extension result, plus the directory.
 *
 * The value is the engine's own account of the write -- `requiresRecompile` for a
 * personality or a system prompt, the settled reading for a toolset -- so a
 * surface can report what was read back instead of claiming what was asked for.
 * The directory is attached on the same rule as {@link AgentCommandEnvelope}.
 */
export type AgentExtensionEnvelope<T> = AgentExtensionResult<T> & {
  readonly directory?: AgentDirectoryReading;
};

/** Everything the owner needs from the process that owns it. */
export interface DesktopAgentCommandDeps {
  /**
   * The live command dispatcher.
   *
   * The same function the settings actions are built over, so the agent verbs
   * and the settings page cannot reach the engine by two paths.
   */
  readonly invoke: AgentCommandInvoker;
  /** The preference store the pinned set lives in; one store per process. */
  readonly preferences: AgentPreferencePort;
  /**
   * The trusted connection the window is serving, or `null` before one exists.
   *
   * The composition root supplies the scope the runtime published for this
   * window: the opaque home token and the activation counter. A page's captured
   * pair is compared against this one. `null` -- and a throw -- both mean no
   * activation is current, and nothing may be written under a binding this side
   * cannot name, so the shared verbs answer `STALE_TARGET` without calling the
   * engine.
   */
  readonly connection: () => AgentConnection | null;
  /**
   * Optional sink for a list refresh a surface cannot see from the reply.
   *
   * A rail that is not the caller still has to learn that a row changed. This
   * module calls the sink after a confirmed write with the reading it just
   * produced; a shell that has no push route leaves it out, and the caller's own
   * reply is then the only refresh.
   */
  readonly announce?: (reading: AgentDirectoryReading) => void;
  /**
   * The session-settings toolset writer this process already sends through.
   *
   * Injected rather than opened here: the settings action owns the catalogue, the
   * accepted preference ids and the scoped write, and a second path would be a
   * second opinion about the same setting. A composition root that has not wired
   * the settings action leaves this out, and the toolset verb answers
   * `CAPABILITY_UNAVAILABLE` instead of pretending it can write.
   */
  readonly writeToolset?: AgentToolsetWriter;
  /** Optional diagnostic sink; never receives a preference value. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The verbs a caller in this process reaches. */
export interface DesktopAgentCommandOwner {
  /** Read the directory, with pins resolved against it, in one engine call. */
  read(): Promise<AgentCommandEnvelope<AgentDirectoryReading>>;
  /** Read the pinned agents of this home, and the ids it did not resolve. */
  pinned(): Promise<AgentCommandEnvelope<PinnedAgentReading>>;
  /** Rename one agent and read the new name back. */
  rename(
    target: AgentCommandTarget,
    name: string,
  ): Promise<AgentCommandEnvelope<AgentWriteSuccess>>;
  /** Replace one agent's description and read it back. */
  describe(
    target: AgentCommandTarget,
    description: string,
  ): Promise<AgentCommandEnvelope<AgentWriteSuccess>>;
  /** Pin one agent, optionally renaming it first. */
  pin(
    target: AgentCommandTarget,
    options?: AgentPinOptions,
  ): Promise<AgentCommandEnvelope<AgentPinSuccess>>;
  /** Forget one pinned agent. */
  unpin(target: AgentCommandTarget): Promise<AgentCommandEnvelope<AgentUnpinSuccess>>;
  /** Save the current agent as a profile: rename, then pin. */
  saveProfile(
    target: AgentCommandTarget,
    name: string,
  ): Promise<AgentCommandEnvelope<AgentPinSuccess>>;
  /** Locate the agent a saved profile name refers to. */
  loadProfile(name: string): Promise<AgentCommandEnvelope<AgentProfileSuccess>>;
  /** Forget a saved profile: drop its entry, leave the agent alone. */
  deleteProfile(name: string): Promise<AgentCommandEnvelope<AgentProfileSuccess>>;
  /**
   * Apply one personality preset and report the engine's account of it.
   *
   * Optional so a composition that only builds the pinned surface still compiles
   * against this interface; the owner built here always supplies all three.
   */
  personality?(
    target: AgentCommandTarget,
    preset: string,
  ): Promise<AgentExtensionEnvelope<AgentPersonalityApplied>>;
  /** Write one agent's system prompt and report the record as it reads back. */
  system?(
    target: AgentCommandTarget,
    prompt: string,
  ): Promise<AgentExtensionEnvelope<AgentSystemPromptWritten>>;
  /** Change one conversation's toolset through the settings action's own writer. */
  toolset?(
    target: AgentCommandTarget,
    conversationId: string,
    preference: string,
  ): Promise<AgentExtensionEnvelope<AgentToolsetWritten>>;
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Build the owner over the three ports.
 *
 * @param deps the dispatcher, the preference store, the trusted connection
 * @returns the verbs this process reaches
 */
export function createDesktopAgentCommandOwner(
  deps: DesktopAgentCommandDeps,
): DesktopAgentCommandOwner {
  const log = deps.log ?? ((): void => undefined);

  /**
   * The trusted connection the shared verbs fence on.
   *
   * A window with no active home is not a window this side may write for. The
   * shared verbs treat a throw from this getter as "no current connection", so
   * the absence is stated rather than filled with a fabricated activation.
   */
  function currentConnection(): AgentConnection {
    const live = deps.connection();

    if (live === null) throw new Error("no engine home is active for this window");

    return live;
  }

  const port: AgentCommandPort = {
    invoke: deps.invoke,
    preferences: deps.preferences,
    connection: currentConnection,
  };

  /**
   * The engine's own sentence, remembered as one verb's requests pass through.
   *
   * The shared verbs put the engine's words into `detail` and their own
   * diagnostic sentences there too, so an answer alone cannot say which of the
   * two it carries. This recorder keeps the sentence from the refused reply --
   * the one written for a reader -- while the verb runs, and the answer below
   * attaches it as `engineText`. Nothing is recorded for a reply that gave no
   * sentence, so an older engine keeps the `detail`-only shape.
   */
  interface SentenceRecorder {
    readonly port: AgentCommandPort;
    /** The engine's own words from a refusal of this verb, or `undefined`. */
    sentence(): string | undefined;
  }

  function recordEngineSentence(): SentenceRecorder {
    let sentence: string | undefined;

    return {
      port: {
        invoke: async (call) => {
          const reply = await deps.invoke(call);

          if (!reply.ok && sentence === undefined) {
            const text = reply.engineText;

            if (typeof text === "string" && text.trim() !== "") sentence = text;
          }

          return reply;
        },
        preferences: deps.preferences,
        connection: currentConnection,
      },
      sentence: () => sentence,
    };
  }

  /**
   * @param settled one verb's answer
   * @param sentence the engine's sentence recorded during the verb
   * @returns the same answer with `engineText` when the engine gave one
   */
  function withEngineSentence<T>(
    settled: AgentCommandResult<T>,
    sentence: string | undefined,
  ): AgentCommandEnvelope<T> {
    if (settled.ok || sentence === undefined) return settled;

    return { ...settled, engineText: sentence };
  }

  /**
   * Run one agent verb over a port that records the engine's sentence.
   *
   * @param run the shared verb
   * @param notify whether this verb changed a row a list draws
   * @returns the answer, with the engine's sentence and the directory where read
   */
  async function agentVerb<T>(
    run: (source: AgentCommandPort) => Promise<AgentCommandResult<T>>,
    notify: boolean,
  ): Promise<AgentCommandEnvelope<T>> {
    const engine = recordEngineSentence();

    return withDirectory(withEngineSentence(await run(engine.port), engine.sentence()), notify);
  }

  /**
   * The directory as one engine listing and the stored pins compose it.
   *
   * One read, not two: the shared `pinnedAgentRecords` would ask the engine
   * again for the same listing, and the two answers could disagree while a
   * rename is landing. The ids in the file that the listing does not return are
   * reported and left alone.
   *
   * @returns the reading, or the failure of the listing
   */
  async function readDirectory(
    source: AgentCommandPort,
  ): Promise<AgentCommandResult<AgentDirectoryReading>> {
    const listed = await listAgentRecords(source);

    if (!listed.ok) return listed;

    const pinnedIds = readPinnedAgentIds(deps.preferences);
    const known = new Set(listed.value.map((agent) => agent.id));
    const droppedIds = pinnedIds.filter((id) => !known.has(id));

    return {
      ok: true,
      value: {
        agents: listed.value,
        pinnedIds: pinnedIds.filter((id) => known.has(id)),
        droppedIds,
      },
    };
  }

  /**
   * Read the directory after one verb, and tell the sink when the verb landed.
   *
   * A target refused before anything was sent is not followed by a listing: the
   * shared verbs promise no engine call for that arm, and a listing would both
   * break that promise and answer a question the caller did not ask.
   *
   * @param settled what the shared verb decided
   * @param notify whether this verb changed a row a list draws
   * @returns the same result with the directory attached where it was read
   */
  async function withDirectory<T>(
    settled: AgentCommandResult<T>,
    notify: boolean,
  ): Promise<AgentCommandEnvelope<T>> {
    if (!settled.ok && (settled.code === "INVALID_TARGET" || settled.code === "STALE_TARGET")) {
      return settled;
    }

    const directory = await readDirectory(port);

    if (!directory.ok) {
      log("agent.command.directory.unreadable", { code: directory.code });

      return settled;
    }

    if (settled.ok && notify) {
      try {
        deps.announce?.(directory.value);
      } catch (thrown: unknown) {
        // A sink is a notice, not the work: a closed window must not turn a
        // confirmed rename into a failure the reader would retry.
        log("agent.command.announce.failed", {
          detail: thrown instanceof Error ? thrown.message : String(thrown),
        });
      }
    }

    return { ...settled, directory: directory.value };
  }

  /* ----------------------------------------------------------------------- */
  /* The extension verbs                                                     */
  /* ----------------------------------------------------------------------- */

  /**
   * The extension ports over the same command path and connection.
   *
   * One object rather than three: the shared actions all fence on the same live
   * pair, and a getter that throws is treated by them as "not current", so the
   * absence of an activation is stated once here instead of three times.
   */
  const extensionPort: AgentExtensionPort = {
    invoke: deps.invoke,
    connection: currentConnection,
  };

  /** One capability failure this side states before a port is handed over. */
  function unavailable(detail: string): AgentExtensionFailure {
    return { ok: false, code: "CAPABILITY_UNAVAILABLE", detail, sent: false };
  }

  /** The agent and the connection an extension verb was captured under. */
  function extensionTargetOf(target: AgentCommandTarget): AgentExtensionTarget {
    return { agentId: target.agentId, scope: target.scope };
  }

  /**
   * Attach the directory to one extension answer.
   *
   * A target refused before a port was called has no row to repaint, and a
   * capability this build does not have changed nothing, so neither wakes the
   * sink nor pays for a listing. A write whose effect is unsettled (the action
   * ran but the reading did not match) still gets the directory: the caller must
   * re-read, and this is the current reading to compare against.
   *
   * @param settled what the shared extension action decided
   * @param notify whether this verb changed a row a list draws
   * @returns the same result with the directory attached where it was read
   */
  async function withExtensionDirectory<T>(
    settled: AgentExtensionResult<T>,
    notify: boolean,
  ): Promise<AgentExtensionEnvelope<T>> {
    if (
      !settled.ok &&
      (settled.code === "INVALID_TARGET" ||
        settled.code === "STALE_TARGET" ||
        settled.code === "CAPABILITY_UNAVAILABLE")
    ) {
      return settled;
    }

    const directory = await readDirectory(port);

    if (!directory.ok) {
      log("agent.command.directory.unreadable", { code: directory.code });

      return settled;
    }

    if (settled.ok && notify) {
      try {
        deps.announce?.(directory.value);
      } catch (thrown: unknown) {
        log("agent.command.announce.failed", {
          detail: thrown instanceof Error ? thrown.message : String(thrown),
        });
      }
    }

    return settled.ok ? { ...settled, directory: directory.value } : settled;
  }

  return {
    async read() {
      const engine = recordEngineSentence();

      return withEngineSentence(await readDirectory(engine.port), engine.sentence());
    },

    async pinned() {
      const engine = recordEngineSentence();

      return withEngineSentence(await pinnedAgentRecords(engine.port), engine.sentence());
    },

    async rename(target, name) {
      return agentVerb((source) => renameAgent(source, target, name), true);
    },

    async describe(target, description) {
      return agentVerb((source) => describeAgent(source, target, description), true);
    },

    async pin(target, options) {
      return agentVerb((source) => pinAgent(source, target, options ?? {}), true);
    },

    async unpin(target) {
      return agentVerb((source) => unpinAgent(source, target), true);
    },

    async saveProfile(target, name) {
      return agentVerb((source) => saveAgentProfile(source, target, name), true);
    },

    async loadProfile(name) {
      // Locating a saved profile reads the pinned set and writes nothing, so no
      // list changed and the sink is not woken for it.
      return agentVerb((source) => loadAgentProfile(source, name), false);
    },

    async deleteProfile(name) {
      return agentVerb((source) => deleteAgentProfile(source, name), true);
    },

    async personality(target, preset) {
      // The engine's own account is the answer: `changed`, `applied` and
      // `requiresRecompile` are stated per reply, so nothing here claims a
      // recompile or an effect the engine did not report.
      return withExtensionDirectory(
        await applyAgentPersonality(extensionPort, extensionTargetOf(target), preset),
        true,
      );
    },

    async system(target, prompt) {
      // The prompt travels exactly as the caller typed it; the shared action
      // writes it, reads the record back and reports `requiresRecompile`.
      return withExtensionDirectory(
        await writeAgentSystemPrompt(extensionPort, extensionTargetOf(target), prompt),
        true,
      );
    },

    async toolset(target, conversationId, preference) {
      const writer = deps.writeToolset;

      if (writer === undefined) {
        return unavailable("this process has no session-settings toolset writer.");
      }

      const toolsetPort: AgentToolsetPort = {
        writeToolset: writer,
        connection: currentConnection,
      };
      const conversationTarget: AgentConversationTarget = {
        agentId: target.agentId,
        conversationId,
        scope: target.scope,
      };

      // The settled reading is the answer, not the preference that was asked
      // for: it carries the catalogue and the pair the reading is about.
      return withExtensionDirectory(
        await writeAgentToolset(toolsetPort, conversationTarget, preference),
        true,
      );
    },
  };
}

/* ------------------------------------------------------------------------- */
/* The renderer route                                                        */
/* ------------------------------------------------------------------------- */

/** Longest agent id, home token or profile name this route accepts. */
const MAX_ID = 256;

/** Longest free text (a name, a description) this route accepts. */
const MAX_TEXT = 2048;

/** The slice of `ipcMain` this route needs. */
export interface AgentCommandIpcMain {
  handle(channel: string, listener: (event: unknown, request?: unknown) => unknown): void;
  removeHandler(channel: string): void;
}

/** What the route needs from the process that owns it. */
export interface AgentCommandIpcDeps {
  /** Electron's `ipcMain`, or a fake with the same pair. */
  readonly ipc: AgentCommandIpcMain;
  /** The verbs this process reaches. */
  readonly owner: DesktopAgentCommandOwner;
  /** Override the channel name; defaults to {@link AGENT_COMMAND_CHANNEL}. */
  readonly channel?: string;
  /**
   * Whether a sender may use this route.
   *
   * Left out, the route answers any renderer in this process, which is what the
   * display-preference pair does. A composition root that keeps a window ledger
   * passes its check here, so a page this process does not track gets nothing.
   */
  readonly trust?: (event: unknown) => boolean;
  /** Optional diagnostic sink; never receives a request body. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/**
 * A decoded request: one verb, with the fields that verb cannot run without.
 *
 * A union rather than one loose shape, so the answering switch cannot reach a
 * verb without its arguments: the compiler, not a default, is what keeps a
 * missing target from becoming an empty one.
 */
type DecodedRequest =
  | { readonly verb: "read" }
  | { readonly verb: "pinned" }
  | { readonly verb: "loadProfile" | "deleteProfile"; readonly name: string }
  | {
      readonly verb: "rename" | "saveProfile";
      readonly target: AgentCommandTarget;
      readonly name: string;
    }
  | {
      readonly verb: "describe";
      readonly target: AgentCommandTarget;
      readonly description: string;
    }
  | { readonly verb: "pin"; readonly target: AgentCommandTarget; readonly label: string | null }
  | { readonly verb: "unpin"; readonly target: AgentCommandTarget };

/** @param value a bounded non-blank string, or `null` */
function idOf(value: unknown): string | null {
  if (typeof value !== "string") return null;

  const trimmed = value.trim();

  return trimmed === "" || trimmed.length > MAX_ID ? null : trimmed;
}

/** @param value a bounded non-blank text, or `null` */
function textOf(value: unknown): string | null {
  if (typeof value !== "string") return null;

  const trimmed = value.trim();

  return trimmed === "" || trimmed.length > MAX_TEXT ? null : trimmed;
}

/**
 * The target a request names, or `null` when any half is unusable.
 *
 * The generation is a positive safe integer: an activation is counted from one,
 * and a zero, a fraction or a string is a caller bug this route refuses rather
 * than rounds. The home token travels as the opaque string the runtime published
 * -- this route never parses it into a path.
 *
 * @param value the request's `target` field
 * @returns the target, or `null`
 */
function targetOf(value: unknown): AgentCommandTarget | null {
  if (!isRecord(value)) return null;

  const agentId = idOf(value["agentId"]);
  const home = idOf(value["home"]);
  const generation = value["generation"];

  if (
    agentId === null ||
    home === null ||
    typeof generation !== "number" ||
    !Number.isSafeInteger(generation) ||
    generation < 1
  ) {
    return null;
  }

  return { agentId, scope: { home, generation } };
}

/** @param value any value @returns whether it is one of the accepted verbs */
function isVerb(value: unknown): value is AgentCommandVerb {
  return typeof value === "string" && (AGENT_COMMAND_VERBS as readonly string[]).includes(value);
}

/**
 * Decode one renderer request.
 *
 * Fields a verb does not use are ignored rather than refused: the page and this
 * route are built from the same contract, and a request carrying a leftover
 * field is not a reason to refuse work the verb can do. Fields the verb does
 * need are required, so a missing one is always the refusal it looks like.
 *
 * @param value the request, unvalidated
 * @returns the decoded request, or why it could not be used
 */
function decodeRequest(value: unknown): DecodedRequest | AgentCommandBadRequest {
  if (!isRecord(value)) {
    return { ok: false, code: AGENT_COMMAND_BAD_REQUEST, detail: "the request is not an object" };
  }

  const verb = value["verb"];

  if (!isVerb(verb)) {
    return {
      ok: false,
      code: AGENT_COMMAND_BAD_REQUEST,
      detail: "the request names no known verb",
    };
  }

  if (verb === "read") return { verb };
  if (verb === "pinned") return { verb };

  if (verb === "loadProfile" || verb === "deleteProfile") {
    const name = textOf(value["name"]);

    if (name === null) {
      return { ok: false, code: AGENT_COMMAND_BAD_REQUEST, detail: `${verb} needs a profile name` };
    }

    return { verb, name };
  }

  const target = targetOf(value["target"]);

  if (target === null) {
    return {
      ok: false,
      code: AGENT_COMMAND_BAD_REQUEST,
      detail: `${verb} needs an agent id and the connection it was read under`,
    };
  }

  if (verb === "rename" || verb === "saveProfile") {
    const name = textOf(value["name"]);

    if (name === null) {
      return { ok: false, code: AGENT_COMMAND_BAD_REQUEST, detail: `${verb} needs a name` };
    }

    return { verb, target, name };
  }

  if (verb === "describe") {
    const description = textOf(value["description"]);

    if (description === null) {
      return {
        ok: false,
        code: AGENT_COMMAND_BAD_REQUEST,
        detail: "describe needs a description",
      };
    }

    return { verb, target, description };
  }

  if (verb === "pin") {
    const label = textOf(value["label"]);

    return { verb, target, label };
  }

  return { verb, target };
}

/**
 * Answer one decoded request.
 *
 * @param owner the verbs this process reaches
 * @param request the decoded request
 * @returns the owner's answer
 */
async function answer(owner: DesktopAgentCommandOwner, request: DecodedRequest): Promise<unknown> {
  switch (request.verb) {
    case "read":
      return owner.read();
    case "pinned":
      return owner.pinned();
    case "loadProfile":
    case "deleteProfile":
      return request.verb === "loadProfile"
        ? owner.loadProfile(request.name)
        : owner.deleteProfile(request.name);
    case "rename":
      return owner.rename(request.target, request.name);
    case "saveProfile":
      return owner.saveProfile(request.target, request.name);
    case "describe":
      return owner.describe(request.target, request.description);
    case "pin":
      return owner.pin(request.target, request.label === null ? {} : { label: request.label });
    case "unpin":
      return owner.unpin(request.target);
  }
}

/**
 * Register the renderer route, and return the unregister.
 *
 * @param deps the `ipcMain` pair, the owner and the sender check
 * @returns the function that removes the handler
 */
export function registerAgentCommandIpc(deps: AgentCommandIpcDeps): () => void {
  const channel = deps.channel ?? AGENT_COMMAND_CHANNEL;
  const log = deps.log ?? ((): void => undefined);

  deps.ipc.handle(channel, async (event, request): Promise<unknown> => {
    if (deps.trust !== undefined && !deps.trust(event)) {
      log("agent.command.untrusted-sender", {});

      return {
        ok: false,
        code: AGENT_COMMAND_BAD_REQUEST,
        detail: "this sender may not use the route",
      };
    }

    const decoded = decodeRequest(request);

    if ("ok" in decoded) {
      log("agent.command.bad-request", { detail: decoded.detail });

      return decoded;
    }

    const result = await answer(deps.owner, decoded);

    // The answer is the verb's own result: a failure is a value, not a rejection,
    // so a page that expects a shape always gets one.
    return result;
  });

  return () => {
    deps.ipc.removeHandler(channel);
  };
}
