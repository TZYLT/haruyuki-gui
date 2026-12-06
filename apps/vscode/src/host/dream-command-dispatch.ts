/**
 * The panel's dream commands: the seven words the dream page's route backs,
 * bound to the extension host's live connection.
 *
 * Why the verbs are not re-implemented
 *   The status, settings and queue decoders already live in the host's dream page
 *   codec, and the two multi-round-trip writes -- a manual run and a whole-queue
 *   clear -- already live in the dream page command module. This dispatcher
 *   chooses a path, reads the reader's arguments and turns one answer into the
 *   panel's reply vocabulary; it owns no reading of its own, so a command and the
 *   page cannot disagree about what the engine reported.
 *
 * Why a write ends in a read
 *   The engine answers a settings write with a receipt, never with the value it
 *   resolves afterwards. `/dream on` and `/dream off` therefore read the settings
 *   again and print that reading, and a read whose switch disagrees with the
 *   write is reported as an answer the engine gave rather than as a save that
 *   landed. The note queue is handled the same way: the append is confirmed by
 *   the queue read that follows it.
 *
 * Why a refusal keeps the reader's line
 *   The page settles a run only when the host says `completed`. A request that
 *   proves nothing was sent -- an unreadable line, an unsupported value, a full
 *   queue, an engine that declined -- is `REJECTED` with the engine's own
 *   sentence; an answer that may have been lost is a timeout, which the page keeps
 *   as unknown rather than as a denial someone would retry.
 */

import {
  DREAM_CAPABILITIES,
  DREAM_NOTE_MAX_QUEUE,
  DREAM_QUEUE_FULL_SENTENCE,
  isUsableDreamId,
  validateDreamNoteText,
  validateDreamRunBudget,
  validateDreamSettingsPatch,
  type CommandCall,
  type CommandReply,
} from "@haruyuki/core";
import type {
  DreamFailureView,
  DreamNoteView,
  DreamSettingsView,
  DreamStatusView,
} from "@haruyuki/ui";

import type { PanelCommandDispatch, PanelCommandScope } from "../shared/panel-command-messages.js";
import type { AgentCommandSource } from "./agent-command-owner.js";
import { clearDreamNotes, sendDreamCommand, startDreamRun } from "./dream-page-command.js";
import {
  UNREADABLE_ANSWER_SENTENCE,
  noteViewOf,
  notesViewOf,
  refusalOf,
  settingsViewOf,
  statusViewOf,
  type DreamPageScope,
  type Sent,
} from "./dream-page-codec.js";

/** The canonical paths, in the spellings the command tree declares. */
export const DREAM_COMMAND_PATHS = Object.freeze({
  status: "dream status",
  run: "dream run",
  on: "dream on",
  off: "dream off",
  note: "dream note",
  noteRemove: "dream note remove",
  notes: "dream notes",
} as const);

/** The panel's owner id for these rows. */
export const DREAM_COMMAND_OWNER = "dream" as const;

/** The paths the panel's whitelist must carry for these commands to arrive. */
export const DREAM_COMMAND_ACTION_PATHS: readonly string[] = Object.freeze(
  Object.values(DREAM_COMMAND_PATHS),
);

/** The usage line each path repeats when its window refuses a line. */
const USAGE: Readonly<Record<string, string>> = Object.freeze({
  [DREAM_COMMAND_PATHS.status]: "usage: /dream status",
  [DREAM_COMMAND_PATHS.run]: "usage: /dream run [--budget <tokens>]",
  [DREAM_COMMAND_PATHS.on]: "usage: /dream on",
  [DREAM_COMMAND_PATHS.off]: "usage: /dream off",
  [DREAM_COMMAND_PATHS.note]: "usage: /dream note <text>",
  [DREAM_COMMAND_PATHS.noteRemove]: "usage: /dream note remove <id>",
  [DREAM_COMMAND_PATHS.notes]: "usage: /dream notes [clear]",
});

/** @param path one canonical path @returns its usage line */
function usageOf(path: string): string {
  return USAGE[path] ?? `usage: /${path}`;
}

/** @param path a canonical path @returns whether this dispatcher carries it */
export function dreamCommandCarries(path: string): boolean {
  return (DREAM_COMMAND_ACTION_PATHS as readonly string[]).includes(path);
}

/** One wired path's plan. */
type DreamPlan =
  | { readonly kind: "status" }
  | { readonly kind: "run"; readonly budgetTokens: number | null }
  | { readonly kind: "enable" }
  | { readonly kind: "disable" }
  | { readonly kind: "notes" }
  | { readonly kind: "notes-clear" }
  | { readonly kind: "note-add"; readonly text: string }
  | { readonly kind: "note-remove"; readonly id: string };

/** What one plan answers, or the sentence the line is refused with. */
type PlanReading =
  { readonly ok: true; readonly plan: DreamPlan } | { readonly ok: false; readonly reason: string };

/** @param raw a line's arguments @returns its tokens */
function tokensOf(raw: string): readonly string[] {
  const trimmed = raw.trim();

  return trimmed === "" ? [] : trimmed.split(/\s+/u);
}

/** @param value a budget token @returns the positive whole number, or `null` */
function budgetOf(value: string): number | null {
  if (!/^\d+$/u.test(value)) return null;

  const parsed = Number.parseInt(value, 10);

  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Read one `/dream run` line's flags.
 *
 * @param words the tokens after the path
 * @returns the budget (or `null` for the engine's own), or a refusal
 */
function readRunBudget(
  words: readonly string[],
): { readonly ok: true; readonly budget: number | null } | { readonly ok: false } {
  let budget: number | null = null;
  let given = false;

  for (let index = 0; index < words.length; index += 1) {
    const word = words[index] ?? "";
    let raw: string | null = null;

    if (word === "--budget") {
      raw = words[index + 1] ?? null;
      index += 1;
    } else if (word.startsWith("--budget=")) {
      raw = word.slice("--budget=".length);
    } else {
      return { ok: false };
    }

    if (given || raw === null) return { ok: false };

    const parsed = budgetOf(raw);

    if (parsed === null) return { ok: false };

    given = true;
    budget = parsed;
  }

  return { ok: true, budget };
}

/**
 * Read one wired path's arguments.
 *
 * @param path one canonical path from {@link DREAM_COMMAND_PATHS}
 * @param raw everything the reader typed after it
 * @returns the plan, or the sentence the line is refused with
 */
export function readDreamCommandArguments(path: string, raw: string): PlanReading {
  const words = tokensOf(raw);
  const usage = usageOf(path);
  const closed = (plan: DreamPlan): PlanReading =>
    words.length === 0 ? { ok: true, plan } : { ok: false, reason: usage };

  switch (path) {
    case DREAM_COMMAND_PATHS.status:
      return closed({ kind: "status" });
    case DREAM_COMMAND_PATHS.on:
      return closed({ kind: "enable" });
    case DREAM_COMMAND_PATHS.off:
      return closed({ kind: "disable" });
    case DREAM_COMMAND_PATHS.notes: {
      if (words.length === 0) return { ok: true, plan: { kind: "notes" } };
      if (words.length === 1 && words[0] === "clear") {
        return { ok: true, plan: { kind: "notes-clear" } };
      }

      return { ok: false, reason: usage };
    }
    case DREAM_COMMAND_PATHS.run: {
      const read = readRunBudget(words);

      return read.ok
        ? { ok: true, plan: { kind: "run", budgetTokens: read.budget } }
        : { ok: false, reason: usage };
    }
    case DREAM_COMMAND_PATHS.note: {
      if (words[0] === "remove") {
        const id = words.slice(1).join(" ").trim();

        return id === ""
          ? { ok: false, reason: usageOf(DREAM_COMMAND_PATHS.noteRemove) }
          : { ok: true, plan: { kind: "note-remove", id } };
      }

      const text = words.join(" ").trim();

      return text === ""
        ? { ok: false, reason: usage }
        : { ok: true, plan: { kind: "note-add", text } };
    }
    case DREAM_COMMAND_PATHS.noteRemove: {
      const id = words.join(" ").trim();

      return id === ""
        ? { ok: false, reason: usage }
        : { ok: true, plan: { kind: "note-remove", id } };
    }
    default:
      return { ok: false, reason: usage };
  }
}

/* ------------------------------------------------------------------------- */
/* The receipts                                                              */
/* ------------------------------------------------------------------------- */

/** @param instant epoch milliseconds @returns an ISO instant, or a dash */
function instantText(instant: number): string {
  return Number.isFinite(instant) ? new Date(instant).toISOString() : "an unreported time";
}

/** @param enabled a switch @returns the word the receipt prints */
function switchText(enabled: boolean): string {
  return enabled ? "on" : "off";
}

/** One live-run line, or the measured "nothing is running". */
function runningLine(status: DreamStatusView): string {
  const running = status.running;

  if (running === null) return "running: no run is running";

  return `running: ${running.runId === "" ? "a run" : running.runId} started ${instantText(
    running.startedAt,
  )}, ${String(running.spentTokens)} of ${String(running.budgetTokens)} tokens`;
}

/** One last-run line, or the measured "none recorded". */
function lastRunLine(status: DreamStatusView): string {
  const last = status.lastRun;

  if (last === null) return "last run: none recorded";

  return `last run: ${last.runId} ${last.status} (${last.triggerSource}) ended ${
    last.endedAt === null ? "never" : instantText(last.endedAt)
  }`;
}

/** The three knobs a settings receipt prints, from the reading unchanged. */
function settingsLine(settings: DreamSettingsView): string {
  const tiers = Object.keys(settings.tiers)
    .sort()
    .map((tier) => `${tier}=${switchText(settings.tiers[tier] === true)}`)
    .join(", ");

  return `enabled: ${switchText(settings.enabled)}; budget ${String(
    settings.maxPerRun,
  )} tokens per run; tiers: ${tiers === "" ? "none reported" : tiers}`;
}

/** @param status a decoded status @param scope the pair it was read for @returns the receipt */
export function dreamStatusReceipt(status: DreamStatusView, scope: string): string {
  return [
    `dream status for ${scope}`,
    `enabled: ${switchText(status.enabled)}`,
    runningLine(status),
    `next automatic evaluation: ${status.nextEligibleAt ?? "none is scheduled"}`,
    lastRunLine(status),
  ].join("\n");
}

/** @param notes the queue @param scope the pair it was read for @returns the receipt */
export function dreamNotesReceipt(notes: readonly DreamNoteView[], scope: string): string {
  if (notes.length === 0) return `dream notes for ${scope}: no notes are queued`;

  return [
    `dream notes for ${scope}: ${String(notes.length)} queued`,
    ...notes.map(
      (note) =>
        `- ${note.id} (by ${note.author} at ${instantText(
          note.createdAt,
        )}, last outcome ${note.lastOutcome ?? "none"}): ${note.text}`,
    ),
  ].join("\n");
}

/**
 * The receipt for a settings switch, after the read that follows it.
 *
 * @param path the canonical path the reader typed
 * @param readback the settings read after the write, or the sentence saying the read failed
 * @param agreed whether the read reports the switch that was written
 * @param scope the pair it was written for
 * @returns the receipt the input area draws
 */
export function dreamSwitchReceipt(
  path: string,
  readback:
    | { readonly ok: true; readonly settings: DreamSettingsView }
    | { readonly ok: false; readonly detail: string },
  agreed: boolean,
  scope: string,
): string {
  const lines = [`${path} for ${scope}: the settings write was answered`];

  lines.push(
    readback.ok
      ? `settings after the write: ${settingsLine(readback.settings)}`
      : `the settings could not be read back after the write: ${readback.detail}\nRun /dream status to read them again.`,
  );

  if (readback.ok && !agreed) {
    lines.push(
      "the settings the engine now reports do not carry the switch that was written; the write was not confirmed.",
    );
  }

  lines.push(
    "this route writes the three settings knobs the dream page draws; it does not create the dream schedule task or finish first-run setup.",
  );

  return lines.join("\n");
}

/** The receipt for a manual run whose receipt carried its readings. */
export function dreamRunReceipt(
  receipt: {
    readonly runId: string | null;
    readonly status: DreamStatusView | null;
    readonly notes: readonly DreamNoteView[] | null;
    readonly readBackFailures: readonly DreamFailureView[];
  },
  budgetTokens: number | null,
  scope: string,
): string {
  const lines = [
    `dream run for ${scope}: started${
      receipt.runId === null ? " (the engine reported no run id)" : ` (run id ${receipt.runId})`
    }`,
    budgetTokens === null
      ? "budget: the engine's own per-run budget"
      : `budget: a one-run override of ${String(budgetTokens)} tokens`,
  ];

  if (receipt.status !== null) lines.push(runningLine(receipt.status), lastRunLine(receipt.status));
  if (receipt.notes !== null) {
    lines.push(
      receipt.notes.length === 0
        ? "notes after the run: the queue is empty"
        : `notes after the run: ${String(receipt.notes.length)} queued`,
    );
  }

  lines.push(
    ...receipt.readBackFailures.map((failure) =>
      failure.engineText === null ? failure.message : `${failure.message} (${failure.engineText})`,
    ),
  );

  return lines.join("\n");
}

/* ------------------------------------------------------------------------- */
/* The dispatcher                                                            */
/* ------------------------------------------------------------------------- */

/** What the dispatcher needs from the extension host. */
export interface DreamCommandDispatchDeps {
  /** The live connection and one validated command for the current child. */
  readonly source: AgentCommandSource;
  /** Diagnostic sink: codes and ids, never a note's text or a patch. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The panel channel's half of the dream commands. */
export interface DreamCommandDispatch extends PanelCommandDispatch {
  /**
   * @param path a canonical tree path
   * @returns whether this dispatcher carries it
   */
  handles(path: string): boolean;
}

/** The one owner entry the panel command chain registers. */
export interface DreamCommandOwner {
  /** The owner id the action table's rows name. */
  readonly owner: typeof DREAM_COMMAND_OWNER;
  /** The dispatcher, read when a path is routed. */
  readonly current: () => DreamCommandDispatch;
}

/** One refusal that proves nothing was sent. */
function refused(detail: string): CommandReply {
  return { ok: false, code: "REJECTED", detail };
}

/** One lost answer: the request may have left, so the page keeps it unknown. */
function unanswered(detail: string): CommandReply {
  return { ok: false, code: "TIMEOUT", detail };
}

/** One receipt for the input area. */
function completed(output: string): CommandReply {
  return { ok: true, completion: "answered", data: { output } };
}

/**
 * Turn one classified dream failure into the panel's reply.
 *
 * The kinds that prove nothing reached the engine keep the reader's line; the
 * ones that may have happened after the request left are unanswered.
 *
 * @param failure the page's failure view
 * @returns the panel's reply
 */
function replyOf(failure: DreamFailureView): CommandReply {
  const engineText = failure.engineText === null ? failure.message : failure.engineText;

  switch (failure.kind) {
    case "refused":
    case "invalid":
    case "permission":
    case "engine":
      return refused(engineText);
    default:
      return unanswered(failure.message);
  }
}

/** What one read of a dream capability came to. */
type ReadValue<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reply: CommandReply };

/** @param scope a host-verified binding @returns the pair the receipt names */
function scopeText(scope: PanelCommandScope): string {
  return `${scope.agentId}/${scope.conversationId}`;
}

/** @param scope a host-verified binding @returns the pair a request is filed under */
function pageScopeOf(scope: PanelCommandScope): DreamPageScope {
  return { agentId: scope.agentId, conversationId: scope.conversationId };
}

/**
 * The sentence for a panel stamped under an activation this host no longer
 * serves, or `null` when the live connection is the one it names.
 *
 * @param source the live connection @param scope the binding the page asked for
 * @returns the refusal sentence, or `null`
 */
function staleReason(source: AgentCommandSource, scope: PanelCommandScope): string | null {
  const origin = scope.origin;

  if (origin === undefined) return null;

  const live = source.connection();

  if (live.phase !== "connected" || live.home === "") {
    return "the engine is not connected, so the dream request was not sent.";
  }

  if (origin.homeId !== live.home || origin.connectionGeneration !== String(live.generation)) {
    return "the connection moved since this page read it, so the dream request was not sent. Run the command again once the panel is bound to the live connection.";
  }

  return null;
}

/**
 * Build the dream command dispatcher over the live child.
 *
 * @param deps the live connection and the diagnostic sink
 * @returns the panel channel's half of the dream commands
 */
export function createDreamCommandDispatch(deps: DreamCommandDispatchDeps): DreamCommandDispatch {
  const log = deps.log ?? ((): void => undefined);

  /**
   * The command port the page's own helpers send through.
   *
   * The home is read when the command runs, not when the dispatcher is built: a
   * reconnect between two commands moves the child, and a captured home would
   * send a dream request to the connection the reader has left.
   */
  const port = {
    invoke: (call: CommandCall): Promise<CommandReply> => {
      const live = deps.source.connection();

      return deps.source.invoke(live.home, call);
    },
    log,
  };

  /** Send one dream capability for the binding the panel asked for. */
  const send = (
    capability: string,
    body: Record<string, unknown>,
    scope: PanelCommandScope,
  ): Promise<Sent> => sendDreamCommand(port, capability, body, pageScopeOf(scope));

  /** Read one of the three readings and decode it. */
  const readReading = async <T>(
    capability: string,
    member: string,
    decode: (raw: unknown) => T | null,
    scope: PanelCommandScope,
  ): Promise<ReadValue<T>> => {
    const sent = await send(capability, {}, scope);

    if (!sent.ok) return { ok: false, reply: replyOf(sent.failure) };
    if (!sent.envelope.success) return { ok: false, reply: replyOf(refusalOf(sent.envelope)) };

    const payload = sent.envelope.record[member];

    // The capability states "this scope has no dream port" by answering `null` on
    // success; that is not an empty reading, so it is reported as the engine's
    // own sentence rather than drawn as an empty surface. A member the answer does
    // not carry at all is a different fact: the reply said nothing about the
    // reading, so it is an answer this side could not read (unknown), not the
    // engine stating there is no port.
    if (payload === null) {
      return { ok: false, reply: refused(`the engine reports no dream ${member} for this agent`) };
    }

    if (payload === undefined) {
      return { ok: false, reply: unanswered(UNREADABLE_ANSWER_SENTENCE) };
    }

    const value = decode(payload);

    return value === null
      ? { ok: false, reply: unanswered(UNREADABLE_ANSWER_SENTENCE) }
      : { ok: true, value };
  };

  /** Read the settings the switch is built from. */
  const settingsNow = (scope: PanelCommandScope): Promise<ReadValue<DreamSettingsView>> =>
    readReading(DREAM_CAPABILITIES.settings, "settings", settingsViewOf, scope);

  /** Write the whole trio, then read it back; the read is the receipt. */
  const switchTo = async (
    scope: PanelCommandScope,
    enabled: boolean,
    path: string,
  ): Promise<CommandReply> => {
    const before = await settingsNow(scope);

    if (!before.ok) return before.reply;

    const validated = validateDreamSettingsPatch({
      enabled,
      maxPerRun: before.value.maxPerRun,
      tiers: before.value.tiers,
    });

    if (!validated.ok) return refused(validated.error.message);

    const written = await send(
      DREAM_CAPABILITIES.setSettings,
      { settings: validated.value, scope: "agent" },
      scope,
    );

    if (!written.ok) return replyOf(written.failure);
    if (!written.envelope.success) return replyOf(refusalOf(written.envelope));

    const after = await settingsNow(scope);
    const agreed = after.ok && after.value.enabled === enabled;

    log("DREAM_COMMAND_SWITCH_ANSWERED", { enabled, agreed });

    return completed(
      dreamSwitchReceipt(
        path,
        after.ok
          ? { ok: true, settings: after.value }
          : { ok: false, detail: "the settings read failed" },
        agreed,
        scopeText(scope),
      ),
    );
  };

  /** Start one manual run and print the launch receipt with its read-back. */
  const run = async (
    scope: PanelCommandScope,
    budgetTokens: number | null,
  ): Promise<CommandReply> => {
    if (budgetTokens !== null) {
      const validated = validateDreamRunBudget(budgetTokens);

      if (!validated.ok) return refused(validated.error.message);
    }

    const outcome = await startDreamRun(port, pageScopeOf(scope), budgetTokens);

    return outcome.kind === "failed"
      ? replyOf(outcome.failure)
      : completed(dreamRunReceipt(outcome.receipt, budgetTokens, scopeText(scope)));
  };

  /** Empty the queue and report what the atomic rewrite removed. */
  const clearNotes = async (scope: PanelCommandScope): Promise<CommandReply> => {
    const outcome = await clearDreamNotes(port, pageScopeOf(scope));

    return outcome.kind === "failed"
      ? replyOf(outcome.failure)
      : completed(
          `dream notes clear for ${scopeText(scope)}: the engine cleared ${String(
            outcome.cleared,
          )} note(s); its queue read afterwards is empty`,
        );
  };

  /** Queue one note and confirm it by the queue read that follows. */
  const addNote = async (scope: PanelCommandScope, text: string): Promise<CommandReply> => {
    const validated = validateDreamNoteText(text);

    if (!validated.ok) return refused(validated.error.message);

    // The queue's own cap is checked from a read, because this command has no
    // remembered count: a full queue is refused here instead of by the engine.
    const before = await readReading(DREAM_CAPABILITIES.notes, "notes", notesViewOf, scope);

    if (!before.ok) return before.reply;
    if (before.value.length >= DREAM_NOTE_MAX_QUEUE) return refused(DREAM_QUEUE_FULL_SENTENCE);

    const sent = await send(DREAM_CAPABILITIES.appendNote, { text: validated.value }, scope);

    if (!sent.ok) return replyOf(sent.failure);
    if (!sent.envelope.success) return replyOf(refusalOf(sent.envelope));

    const appended = noteViewOf(sent.envelope.record["note"]);

    if (appended === null) return unanswered(UNREADABLE_ANSWER_SENTENCE);

    const after = await readReading(DREAM_CAPABILITIES.notes, "notes", notesViewOf, scope);

    if (!after.ok) return after.reply;

    const listed = after.value.find((note) => note.id === appended.id);

    return listed === undefined
      ? refused("the queue answered the append, but its own read does not list the note.")
      : completed(
          [
            `dream note for ${scopeText(scope)}: queued ${listed.id} (by ${
              listed.author
            } at ${instantText(listed.createdAt)})`,
            listed.text,
          ].join("\n"),
        );
  };

  /** Remove one note and confirm it by the queue read that follows. */
  const removeNote = async (scope: PanelCommandScope, id: string): Promise<CommandReply> => {
    if (!isUsableDreamId(id)) return refused("A dream note id is needed to remove a note.");

    const sent = await send(DREAM_CAPABILITIES.removeNote, { note_id: id }, scope);

    if (!sent.ok) return replyOf(sent.failure);
    if (!sent.envelope.success) return replyOf(refusalOf(sent.envelope));

    const deleted = sent.envelope.record["deleted"];

    if (typeof deleted !== "boolean") return unanswered(UNREADABLE_ANSWER_SENTENCE);

    const after = await readReading(DREAM_CAPABILITIES.notes, "notes", notesViewOf, scope);

    if (!after.ok) return after.reply;

    if (after.value.some((note) => note.id === id)) {
      return refused("the queue answered the removal, but its own read still lists the note.");
    }

    return completed(
      deleted
        ? `dream note remove for ${scopeText(scope)}: the engine removed ${id}`
        : `dream note remove for ${scopeText(scope)}: the queue no longer held ${id}, so nothing was removed`,
    );
  };

  /** Run one plan this dispatcher read off the reader's line. */
  const perform = async (scope: PanelCommandScope, plan: DreamPlan): Promise<CommandReply> => {
    switch (plan.kind) {
      case "status": {
        const read = await readReading(DREAM_CAPABILITIES.status, "status", statusViewOf, scope);

        return read.ok ? completed(dreamStatusReceipt(read.value, scopeText(scope))) : read.reply;
      }
      case "run":
        return run(scope, plan.budgetTokens);
      case "enable":
        return switchTo(scope, true, DREAM_COMMAND_PATHS.on);
      case "disable":
        return switchTo(scope, false, DREAM_COMMAND_PATHS.off);
      case "notes": {
        const read = await readReading(DREAM_CAPABILITIES.notes, "notes", notesViewOf, scope);

        return read.ok ? completed(dreamNotesReceipt(read.value, scopeText(scope))) : read.reply;
      }
      case "notes-clear":
        return clearNotes(scope);
      case "note-add":
        return addNote(scope, plan.text);
      case "note-remove":
        return removeNote(scope, plan.id);
    }
  };

  return {
    handles(path: string): boolean {
      return dreamCommandCarries(path);
    },

    async run(scope: PanelCommandScope, path: string, args: string): Promise<CommandReply> {
      if (!dreamCommandCarries(path)) {
        return refused("this dispatcher does not carry that dream word");
      }

      const reading = readDreamCommandArguments(path, args);

      if (!reading.ok) return refused(reading.reason);

      // A request sent on a connection this host does not serve would be refused
      // by the command layer after a hop; refusing it here names the real fact.
      const live = deps.source.connection();

      if (live.phase !== "connected" || live.home === "") {
        return refused("the engine is not connected, so the dream request was not sent.");
      }

      const stale = staleReason(deps.source, scope);

      if (stale !== null) return refused(stale);

      return perform(scope, reading.plan);
    },
  };
}

/**
 * Build the owner entry the panel command chain registers.
 *
 * @param deps the live connection and the diagnostic sink
 * @returns the owner entry
 */
export function createDreamCommandOwner(deps: DreamCommandDispatchDeps): DreamCommandOwner {
  const dispatch = createDreamCommandDispatch(deps);

  return { owner: DREAM_COMMAND_OWNER, current: () => dispatch };
}
