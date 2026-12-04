/**
 * The desktop shell's agent-command composition: the owner over its three live
 * ports, the claim-only renderer route, and the native question a multi-effect
 * write needs before it runs.
 *
 * Why the composition lives here
 *   The owner module names the three ports and the route module attributes a
 *   request to a pane, but neither knows a process. The dispatcher, the
 *   preference file and the published home are all facts of this process, and
 *   the file that owns them is already at its size limit. This module is the
 *   callable seam: it takes the ports the composition root can give, builds the
 *   owner and the route together, and hands back the one disposer the shell's
 *   teardown calls. Nothing here reads a file, holds a window or owns a channel
 *   name of its own.
 *
 * Why the preference port is a view, not a store
 *   The pinned set lives in the one preference file this shell already reads.
 *   A second store over that file would be a second in-memory copy that could
 *   disagree with the real one, and a second file would split the reader's pins
 *   between two builds. The port below is therefore the narrow
 *   `get`/`set`/`delete` view of whatever store the composition root already
 *   built; this module never constructs one.
 *
 * Why the connection is a reader, not a value
 *   The home token and its activation move when the engine restarts or the
 *   reader switches homes. The owner fences each write against whatever is live
 *   at that moment, so the port is a function; the adapter below turns the
 *   status field the runtime already publishes into the pair the shared verbs
 *   compare, and answers `null` for anything that is not a pair -- a missing
 *   home must refuse a write rather than become a wildcard.
 *
 * What the native question is, and what it is not
 *   Two flows change more than one thing at once: saving a profile renames the
 *   agent and then pins it, and a personality switch rewrites the agent's
 *   memory. The shared transport asks `confirm`/`choose` before either, so the
 *   question has to reach a person through a surface the shell already trusts.
 *   The dialog is injected as a port: this module never imports `electron`, so
 *   the route is exercised without a host, and a build that has no dialog wired
 *   simply registers nothing and the transport refuses instead of writing
 *   something nobody confirmed.
 *
 * What the question route does not do
 *   It writes nothing, names no capability and never composes a dialog body
 *   from renderer text alone: the renderer may say which question it asks
 *   (a saved-profile save, a personality switch, a pick among names it already
 *   drew), the wording and the answer ordering are this process's. A choice
 *   answers a value back; the verb that uses it runs afterwards over the same
 *   claim, so a pick cannot become a write of its own.
 */

import type {
  AgentCommandInvoker,
  AgentConnection,
  AgentPreferencePort,
  AgentToolsetWriter,
} from "@haruyuki/core";

import {
  AGENT_COMMAND_BAD_REQUEST,
  createDesktopAgentCommandOwner,
  type AgentDirectoryReading,
  type DesktopAgentCommandOwner,
} from "../agent-command-owner.js";
import {
  AGENT_COMMAND_PANE_REFUSED,
  AGENT_COMMAND_TARGET_NOT_CLAIMED,
  registerAgentCommandIpc,
  type AgentCommandIpcMain,
} from "./agent-command-ipc.js";
import type { PaneBindingRegistry, SenderLedger } from "./conversation.js";

/**
 * The route the renderer asks a native question over.
 *
 * Its own name rather than a field on the agent-command channel: the command
 * route answers engine verbs, and a request that only raises a dialog must not
 * be able to carry one. The composition root adds it to the bridge allowlist
 * beside the agent command channel the owner module already exports.
 */
export const AGENT_COMMAND_ASK_CHANNEL = "bridge:control.agent.ask";

/** The preference store this shell already has, narrowed to the port. */
export type AgentPreferenceStore = Pick<AgentPreferencePort, "get" | "set" | "delete">;

/**
 * View one live store as the shared preference port.
 *
 * A function rather than a cast at the call site: the composition root reads
 * one line, and the port's three members stay the only ones the shared verbs
 * can reach.
 *
 * @param store the shell's own preference store
 * @returns the same object, as the narrow port
 */
export function preferencePortOf(store: AgentPreferenceStore): AgentPreferencePort {
  return {
    get: (key) => store.get(key),
    set: (key, value) => store.set(key, value),
    delete: (key) => store.delete(key),
  };
}

/** The pair the runtime publishes once a home is active. */
export interface PublishedHomeScope {
  /** The opaque home token the draft keys and the command targets carry. */
  readonly home: string;
  /** The activation counter, counted from one. */
  readonly generation: number;
}

/**
 * Turn the published status field into the connection the shared verbs fence on.
 *
 * The reader is called at each fence rather than captured: a home switch or an
 * engine restart must be observed, not remembered. A reading that is not a
 * usable pair -- absent, a blank token, a generation that is not a positive
 * integer -- answers `null`, which the owner treats as "no current connection"
 * and the shared verbs report as `STALE_TARGET` without calling the engine.
 *
 * @param read the runtime's current status field, or `null` before one exists
 * @returns a reader of the trusted connection, or `null` when none is current
 */
export function createPublishedConnection(
  read: () => PublishedHomeScope | null | undefined,
): () => AgentConnection | null {
  return () => {
    let published: PublishedHomeScope | null | undefined;

    try {
      published = read();
    } catch {
      return null;
    }

    if (published === null || published === undefined) return null;

    const home = typeof published.home === "string" ? published.home.trim() : "";
    const generation = published.generation;

    if (
      home === "" ||
      typeof generation !== "number" ||
      !Number.isSafeInteger(generation) ||
      generation < 1
    ) {
      return null;
    }

    return { home, generation };
  };
}

/** Everything the assembly needs from the process that owns it. */
export interface AgentCommandAssemblyDeps {
  /** Electron's `ipcMain`, or a fake with the same pair. */
  readonly ipc: AgentCommandIpcMain;
  /** The live command dispatcher the rest of the shell already sends on. */
  readonly invoke: AgentCommandInvoker;
  /** The preference store the pinned set lives in; one store per process. */
  readonly preferences: AgentPreferencePort;
  /**
   * The session-settings toolset writer this process already sends through.
   *
   * Injected rather than opened here: the settings action owns the catalogue and
   * the scoped write, so the agent extension verb travels the same chain a
   * settings control does. Absent, the toolset verb answers
   * `CAPABILITY_UNAVAILABLE` instead of opening a second write path.
   */
  readonly writeToolset?: AgentToolsetWriter;
  /** The trusted connection the window is serving, read at each fence. */
  readonly connection: () => AgentConnection | null;
  /** The claims this process has verified, keyed by sender and document. */
  readonly bindings: Pick<PaneBindingRegistry, "resolve">;
  /** The sender identity and document generation, read from the sender itself. */
  readonly ledger: Pick<SenderLedger, "keyOf" | "generationOf">;
  /** Optional sink for a list refresh a surface cannot see from the reply. */
  readonly announce?: (reading: AgentDirectoryReading) => void;
  /** Diagnostic sink; never receives a request body. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
  /** Override the route's channel name; defaults to the owner's own. */
  readonly channel?: string;
}

/** What one assembly holds: the verbs, and the way to stop answering. */
export interface AgentCommandAssembly {
  /** The verbs this process reaches, for a menu action or a second surface. */
  readonly owner: DesktopAgentCommandOwner;
  /** Remove the renderer route; idempotent. */
  dispose(): void;
}

/**
 * Build the owner and register the claim-only route over it.
 *
 * @param deps the dispatcher, the preference store, the connection, the claims
 * @returns the verbs and the route's disposer
 */
export function createAgentCommandAssembly(deps: AgentCommandAssemblyDeps): AgentCommandAssembly {
  const owner = createDesktopAgentCommandOwner({
    invoke: deps.invoke,
    preferences: deps.preferences,
    connection: deps.connection,
    ...(deps.writeToolset === undefined ? {} : { writeToolset: deps.writeToolset }),
    ...(deps.announce === undefined ? {} : { announce: deps.announce }),
    ...(deps.log === undefined ? {} : { log: deps.log }),
  });

  const remove = registerAgentCommandIpc({
    ipc: deps.ipc,
    owner,
    bindings: deps.bindings,
    ledger: deps.ledger,
    ...(deps.channel === undefined ? {} : { channel: deps.channel }),
    ...(deps.log === undefined ? {} : { log: deps.log }),
  });

  let disposed = false;

  return {
    owner,
    dispose() {
      if (disposed) return;

      disposed = true;
      remove();
    },
  };
}

/* ------------------------------------------------------------------------- */
/* The native question                                                       */
/* ------------------------------------------------------------------------- */

/** One row a choice offers: the value the command needs, and the label drawn. */
export interface AgentAskOption {
  /** The value handed back when this row is picked. */
  readonly value: string;
  /** The name the dialog lists for it; a fact the caller already read. */
  readonly label: string;
}

/**
 * One question the transport asks before it runs a multi-effect verb.
 *
 * The two shapes mirror the shared transport's `AgentConfirmation` and
 * `AgentChoice`: a confirmation is answered yes or no, and a choice is answered
 * with one of the values the caller already drew. Nothing here carries the
 * reader's words for a name -- a name travels in the command that asks for it,
 * so a question can never become a second way to write one.
 */
export type AgentAskQuestion =
  | {
      readonly kind: "profile-save";
      /** The agent that will be renamed and pinned. */
      readonly agentId: string;
      /** The name the window last read for it, when it has one. */
      readonly agentName: string | null;
      /** The name it will take. */
      readonly name: string;
    }
  | {
      readonly kind: "personality";
      /** The agent whose memory the preset rewrites. */
      readonly agentId: string;
      /** One preset name from the shared vocabulary. */
      readonly preset: string;
    }
  | {
      readonly kind: "choose-profile";
      /** Whether the chosen profile will be located or forgotten. */
      readonly action: "load" | "delete";
      /** The rows the caller drew, in its own order. */
      readonly options: readonly AgentAskOption[];
    }
  | {
      readonly kind: "choose-personality";
      /** The closed preset vocabulary the pick may name. */
      readonly options: readonly AgentAskOption[];
    };

/** One message box, as this route builds it. */
export interface AgentAskDialogOptions {
  /** The kind of box; a question or a warning, never an error. */
  readonly type: "question" | "warning";
  /** The box's own title. */
  readonly title: string;
  /** The one-line question. */
  readonly message: string;
  /** The sentence saying what the answer changes. */
  readonly detail?: string;
  /** The buttons, cancel first. */
  readonly buttons: readonly string[];
  /** The button the platform preselects. */
  readonly defaultId: number;
  /** The button a dismissal counts as. */
  readonly cancelId: number;
}

/** The one member of Electron's dialog this route needs. */
export interface AgentAskDialogPort {
  /** Show one modal message box and answer the index of the pressed button. */
  showMessageBox(options: AgentAskDialogOptions): Promise<{ readonly response: number }>;
}

/** A confirmation's answer; a false is a real answer, not a failure. */
export interface AgentAskConfirmReply {
  readonly ok: true;
  readonly value: boolean;
}

/** A choice's answer; `null` is the reader declining to pick. */
export interface AgentAskChoiceReply {
  readonly ok: true;
  readonly value: string | null;
}

/** What this route refuses before a dialog is raised. */
export interface AgentAskRefusal {
  readonly ok: false;
  readonly code:
    | typeof AGENT_COMMAND_BAD_REQUEST
    | typeof AGENT_COMMAND_PANE_REFUSED
    | typeof AGENT_COMMAND_TARGET_NOT_CLAIMED;
  readonly detail: string;
}

/** What the route needs from the process that owns it. */
export interface AgentCommandAskDeps {
  /** Electron's `ipcMain`, or a fake with the same pair. */
  readonly ipc: AgentCommandIpcMain;
  /** The dialog implementation; injected so this module stays host-free. */
  readonly dialog: AgentAskDialogPort;
  /** The claims this process has verified. */
  readonly bindings: Pick<PaneBindingRegistry, "resolve">;
  /** The sender identity and document generation. */
  readonly ledger: Pick<SenderLedger, "keyOf" | "generationOf">;
  /** Override the channel name; defaults to {@link AGENT_COMMAND_ASK_CHANNEL}. */
  readonly channel?: string;
  /** Diagnostic sink; never receives the reader's text. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** How many rows one choice may list; a longer set is a caller bug. */
const MAX_OPTIONS = 32;

/** How long one option's label may be, and one name. */
const MAX_LABEL = 200;

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value a bounded non-blank string, or `null` */
function textOf(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;

  const trimmed = value.trim();

  return trimmed === "" || trimmed.length > max ? null : trimmed;
}

/** @param value the request's options field @returns the rows, or `null` */
function optionsOf(value: unknown): readonly AgentAskOption[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_OPTIONS) return null;

  const rows: AgentAskOption[] = [];

  for (const entry of value) {
    if (!isRecord(entry)) return null;

    const option = textOf(entry["value"], MAX_LABEL);
    const label = textOf(entry["label"], MAX_LABEL);

    if (option === null || label === null) return null;

    rows.push({ value: option, label });
  }

  return rows;
}

/** @param value the request's question field @returns the decoded question, or `null` */
function questionOf(value: unknown): AgentAskQuestion | null {
  if (!isRecord(value)) return null;

  switch (value["kind"]) {
    case "profile-save": {
      const agentId = textOf(value["agentId"], MAX_LABEL);
      const name = textOf(value["name"], MAX_LABEL);

      if (agentId === null || name === null) return null;

      const agentName = value["agentName"];

      return {
        kind: "profile-save",
        agentId,
        agentName:
          typeof agentName === "string" && agentName.trim() !== "" ? agentName.trim() : null,
        name,
      };
    }
    case "personality": {
      const agentId = textOf(value["agentId"], MAX_LABEL);
      const preset = textOf(value["preset"], MAX_LABEL);

      return agentId === null || preset === null ? null : { kind: "personality", agentId, preset };
    }
    case "choose-profile": {
      const options = optionsOf(value["options"]);
      const action = value["action"];

      if (options === null || (action !== "load" && action !== "delete")) return null;

      return { kind: "choose-profile", action, options };
    }
    case "choose-personality": {
      const options = optionsOf(value["options"]);

      return options === null ? null : { kind: "choose-personality", options };
    }
    default:
      return null;
  }
}

/**
 * The dialog one question becomes.
 *
 * Every sentence is this process's: the renderer says which question it asks,
 * and the agent and name it names are facts it already read. An answer that is
 * not the confirm button is a "no" -- a cancelled dialog, a closed window and a
 * third button all mean the same thing to a write, and guessing otherwise would
 * perform one nobody agreed to.
 *
 * @param question the decoded question
 * @returns the message box to raise, and the value each non-cancel button takes
 */
function dialogOf(question: AgentAskQuestion): {
  readonly options: AgentAskDialogOptions;
  readonly values: readonly (boolean | string | null)[];
} {
  if (question.kind === "profile-save") {
    const who = question.agentName ?? question.agentId;

    return {
      options: {
        type: "question",
        title: "Save agent profile",
        message: `Rename "${who}" to "${question.name}" and pin it?`,
        detail:
          "The agent is renamed first and pinned second; its conversations and memory are untouched.",
        buttons: ["Cancel", "Rename and pin"],
        defaultId: 1,
        cancelId: 0,
      },
      values: [false, true],
    };
  }

  if (question.kind === "personality") {
    return {
      options: {
        type: "question",
        title: "Apply agent personality",
        message: `Apply the "${question.preset}" personality?`,
        detail:
          "The personality rewrites the agent's memory profile. It is applied by the engine and read back; a running conversation may need a recompile before the change shows.",
        buttons: ["Cancel", "Apply"],
        defaultId: 0,
        cancelId: 0,
      },
      values: [false, true],
    };
  }

  const verb =
    question.kind === "choose-profile"
      ? question.action === "load"
        ? "locate"
        : "forget"
      : "apply";

  return {
    options: {
      type: "question",
      title: question.kind === "choose-profile" ? "Choose a saved profile" : "Choose a personality",
      message:
        question.kind === "choose-profile"
          ? `Which saved profile should this command ${verb}?`
          : "Which personality should this agent take?",
      buttons: ["Cancel", ...question.options.map((option) => option.label)],
      defaultId: 0,
      cancelId: 0,
    },
    values: [null, ...question.options.map((option) => option.value)],
  };
}

/**
 * Register the question route, and return the unregister.
 *
 * @param deps the `ipcMain` pair, the dialog, the claim registry and the ledger
 * @returns the function that removes the handler
 */
export function registerAgentCommandAskIpc(deps: AgentCommandAskDeps): () => void {
  const channel = deps.channel ?? AGENT_COMMAND_ASK_CHANNEL;
  const log = deps.log ?? ((): void => undefined);

  deps.ipc.handle(channel, async (event, raw): Promise<unknown> => {
    const sender = isRecord(event) ? event["sender"] : null;
    const senderKey = deps.ledger.keyOf(sender);

    if (senderKey === null) {
      log("agent.ask.sender-refused");

      return {
        ok: false,
        code: AGENT_COMMAND_PANE_REFUSED,
        detail: "the question did not come from a window this process tracks",
      } satisfies AgentAskRefusal;
    }

    if (!isRecord(raw)) {
      return {
        ok: false,
        code: AGENT_COMMAND_BAD_REQUEST,
        detail: "the question is not an object",
      } satisfies AgentAskRefusal;
    }

    const claim = textOf(raw["claim"], MAX_LABEL);

    if (claim === null) {
      log("agent.ask.claim-missing");

      return {
        ok: false,
        code: AGENT_COMMAND_PANE_REFUSED,
        detail: "the question presents no pane claim",
      } satisfies AgentAskRefusal;
    }

    const pane = deps.bindings.resolve(senderKey, deps.ledger.generationOf(sender), claim);

    if (pane === null) {
      log("agent.ask.claim-refused");

      return {
        ok: false,
        code: AGENT_COMMAND_PANE_REFUSED,
        detail: "the pane claim is not current in this window",
      } satisfies AgentAskRefusal;
    }

    const question = questionOf(raw["question"]);

    if (question === null) {
      log("agent.ask.bad-request");

      return {
        ok: false,
        code: AGENT_COMMAND_BAD_REQUEST,
        detail: "the question names no known kind",
      } satisfies AgentAskRefusal;
    }

    // A question about one agent is only asked for the agent the pane shows:
    // acting on the one this window no longer shows is the mistake the command
    // route exists to prevent, and a confirmation is where it would be widest.
    if (
      (question.kind === "profile-save" || question.kind === "personality") &&
      question.agentId !== pane.agentId
    ) {
      log("agent.ask.target-not-claimed");

      return {
        ok: false,
        code: AGENT_COMMAND_TARGET_NOT_CLAIMED,
        detail: "the claim belongs to another agent",
      } satisfies AgentAskRefusal;
    }

    const { options, values } = dialogOf(question);

    let answer: { readonly response: number };

    const confirmation = question.kind === "profile-save" || question.kind === "personality";

    try {
      answer = await deps.dialog.showMessageBox(options);
    } catch {
      // A dialog that could not be raised is not a yes. The transport refuses
      // the write it was about to run, and the reader keeps their input.
      log("agent.ask.dialog-failed", { kind: question.kind });

      return confirmation
        ? ({ ok: true, value: false } satisfies AgentAskConfirmReply)
        : ({ ok: true, value: null } satisfies AgentAskChoiceReply);
    }

    const chosen = Number.isSafeInteger(answer.response) ? values[answer.response] : undefined;

    log("agent.ask.answered", { kind: question.kind });

    return confirmation
      ? ({ ok: true, value: chosen === true } satisfies AgentAskConfirmReply)
      : ({
          ok: true,
          value: typeof chosen === "string" ? chosen : null,
        } satisfies AgentAskChoiceReply);
  });

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    deps.ipc.removeHandler(channel);
  };
}
