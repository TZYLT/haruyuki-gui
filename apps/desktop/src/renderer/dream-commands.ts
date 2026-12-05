/**
 * The `/dream` family's desktop section: the seven wired words, their receipts,
 * and the route the dream page already sends.
 *
 * ## Why the section drives the page's own transport
 *
 * The dream page reads and writes through one route, and every answer it draws is
 * decoded by the state module beside this file. A command that reached the engine
 * by another path would be a second answer to the same question, and the first one
 * to disagree would be the one on screen. So a command here builds the page's
 * transport over the pane's bridge and reads its answers through the same
 * decoders; it adds no channel, no claim and no second reading of a status.
 *
 * ## Why the receipts state what the engine answered
 *
 * A run's `started: true` is a launch receipt, and the route refuses a declined
 * launch with the engine's own sentence. The receipts below therefore lead with
 * the fact the engine reported -- "started", "declined", the read-back values --
 * and never turn a receipt into a promise about the next idle window. A settings
 * write is answered with the read that follows it, because the write's own
 * acknowledgement is not proof that the drawn knobs moved.
 *
 * ## Why the enable word says what it does not do
 *
 * The terminal's `/dream on` also creates the dream schedule task and finishes
 * first-run setup. This route writes the three knobs the page draws and nothing
 * else, so the receipt names that limit instead of borrowing the terminal's
 * sentence: a reader who needs the carrier task is pointed at the page and the
 * schedule family.
 *
 * ## Why a refusal is not a completed run
 *
 * The submit path clears the submitted line only for `completed`, so a refused
 * line keeps the reader's words in front of them. A request whose answer may have
 * been lost is `unknown` rather than refused, because claiming it did not happen
 * is the one claim a reader would act on by retrying.
 */

import {
  createDomainActionCatalog,
  type DomainAction,
  type DomainActionCatalog,
  type DomainActionGroup,
  type DreamNoteView,
  type DreamRunReceipt,
  type DreamSettingsView,
  type DreamStatusView,
  type ReloadCommandResult,
} from "@haruyuki/ui";

import {
  domainActionSection,
  type PaneCommandSection,
} from "./conversation-command-composition.js";
import {
  DREAM_COMMAND_PATHS,
  dreamUsageOf,
  readDreamCommandArguments,
  type DreamCommandPlan,
} from "./dream-command-words.js";
import {
  dreamClearReceiptOf,
  dreamFailureKindOf,
  dreamNoteViewOf,
  dreamNotesViewOf,
  dreamRemoveReceiptOf,
  dreamRunReceiptOf,
  dreamSettingsViewOf,
  dreamStatusViewOf,
  type DreamPageTransport,
  type DreamTransportFailure,
  type DreamTransportReply,
} from "./dream-page-state.js";
import { createDreamTransport, type DreamInvoke } from "./dream-transport.js";

/** The one action id each wired path carries. */
type DreamCommandVerb = "status" | "run" | "enable" | "disable" | "note" | "note-remove" | "notes";

/** The words this section advertises, in the tree's spellings. */
const DREAM_ACTIONS: DomainActionGroup = {
  domain: "dream",
  actions: [
    { action: "status", kind: "read", path: DREAM_COMMAND_PATHS.status },
    { action: "run", kind: "write", path: DREAM_COMMAND_PATHS.run },
    { action: "enable", kind: "write", path: DREAM_COMMAND_PATHS.on },
    { action: "disable", kind: "write", path: DREAM_COMMAND_PATHS.off },
    { action: "note", kind: "write", path: DREAM_COMMAND_PATHS.note },
    { action: "note-remove", kind: "write", path: DREAM_COMMAND_PATHS.noteRemove },
    { action: "notes", kind: "read", path: DREAM_COMMAND_PATHS.notes },
  ],
};

/** The typed table this section advertises. */
export const DESKTOP_DREAM_COMMAND_CATALOG: DomainActionCatalog =
  createDomainActionCatalog(DREAM_ACTIONS);

/** The paths the table above carries, as a lookup the runner checks once. */
const WIRED_PATHS: ReadonlySet<string> = new Set(Object.values(DREAM_COMMAND_PATHS));

/** The one member of the preload bridge this section uses. */
export interface DreamCommandBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** The confirmed binding a request is filed under. */
export interface DreamCommandBinding {
  readonly agentId: string;
  readonly conversationId: string;
}

/** What the window supplies to build one pane's section. */
export interface DreamCommandSectionInput {
  /** The preload bridge, or `null` when the page has none. */
  readonly bridge: DreamCommandBridge | null;
  /** The pane's confirmed binding, or `null` before one is settled. */
  readonly binding: DreamCommandBinding | null;
  /** The pane claim, read at press time: a re-bind replaces the token. */
  readonly claim: () => string | null;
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

/** One live-run line, or the measured "nothing is running". */
function runningLine(status: DreamStatusView): string {
  const running = status.running;

  if (running === null) return "running: no run is running";

  return `running: ${running.runId === "" ? "a run" : running.runId} started ${instantText(
    running.startedAt,
  )}, ${String(running.spentTokens)} of ${String(running.budgetTokens)} tokens, tier ${
    running.tier ?? "none reported yet"
  }`;
}

/** One last-run line, or the measured "none recorded". */
function lastRunLine(status: DreamStatusView): string {
  const last = status.lastRun;

  if (last === null) return "last run: none recorded";

  return `last run: ${last.runId} ${last.status} (${last.triggerSource}) started ${instantText(
    last.startedAt,
  )}, ended ${last.endedAt === null ? "never" : instantText(last.endedAt)}`;
}

/**
 * The receipt for `/dream status`.
 *
 * @param status the decoded status reading
 * @param scope the agent and conversation the read was filed under
 * @returns the receipt the input area draws
 */
export function dreamStatusReceipt(status: DreamStatusView, scope: string): string {
  return [
    `dream status for ${scope}`,
    `enabled: ${switchText(status.enabled)}`,
    runningLine(status),
    `next automatic evaluation: ${status.nextEligibleAt ?? "none is scheduled"}`,
    lastRunLine(status),
  ].join("\n");
}

/**
 * The receipt for `/dream on` and `/dream off`.
 *
 * The first line is what the write answered; the settings line is the fresh read
 * that follows it, because a write's acknowledgement is not the value the engine
 * resolves. The last line names what this route does not change, so the receipt
 * never reads like the terminal's own enable sentence.
 *
 * @param path the canonical path the reader typed
 * @param readback the settings read after the write, or the failure sentence
 * @param scope the agent and conversation the write was filed under
 * @returns the receipt the input area draws
 */
export function dreamSwitchReceipt(
  path: string,
  readback:
    | { readonly ok: true; readonly settings: DreamSettingsView }
    | { readonly ok: false; readonly detail: string },
  scope: string,
): string {
  const lines = [`${path} for ${scope}: the settings write was answered`];

  lines.push(
    readback.ok
      ? `settings after the write: ${settingsLine(readback.settings)}`
      : `the settings could not be read back after the write: ${readback.detail}\nRun /dream status to read them again.`,
  );
  lines.push(
    "this route writes the three settings knobs the dream page draws; it does not create the dream schedule task or finish first-run setup.",
  );

  return lines.join("\n");
}

/** The sentence for a run's status read that did not land. */
function readBackLine(receipt: Extract<DreamRunReceipt, { readonly started: true }>): string {
  const failures = receipt.readBackFailures
    .map((failure) =>
      failure.engineText === null ? failure.message : `${failure.message} (${failure.engineText})`,
    )
    .slice(0, 2);

  return failures.length === 0
    ? "the status and the queue were read after the run"
    : failures.join("\n");
}

/**
 * The receipt for `/dream run`.
 *
 * The started arm prints what the engine said it launched and what the route read
 * after it; the declined arm is a refusal, so it never reaches this function.
 *
 * @param receipt the started receipt
 * @param budgetTokens the one-run budget the reader asked for, or `null`
 * @param scope the agent and conversation the run was filed under
 * @returns the receipt the input area draws
 */
export function dreamRunReceipt(
  receipt: Extract<DreamRunReceipt, { readonly started: true }>,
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

  lines.push(readBackLine(receipt));

  return lines.join("\n");
}

/**
 * The receipt for `/dream notes`.
 *
 * The text is drawn verbatim, and the id is printed in full because it is what
 * `/dream note remove` takes.
 *
 * @param notes the queue reading, oldest first
 * @param scope the agent and conversation the read was filed under
 * @returns the receipt the input area draws
 */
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
 * The receipt for `/dream notes clear`.
 *
 * @param cleared the count the atomic rewrite removed
 * @param scope the agent and conversation the clear was filed under
 * @returns the receipt the input area draws
 */
export function dreamClearReceipt(cleared: number, scope: string): string {
  return `dream notes clear for ${scope}: the engine cleared ${String(
    cleared,
  )} note(s); its queue read afterwards is empty`;
}

/**
 * The receipt for `/dream note`.
 *
 * @param note the queued note the engine returned
 * @param scope the agent and conversation the append was filed under
 * @returns the receipt the input area draws
 */
export function dreamNoteQueuedReceipt(note: DreamNoteView, scope: string): string {
  return [
    `dream note for ${scope}: queued ${note.id} (by ${note.author} at ${instantText(
      note.createdAt,
    )})`,
    note.text,
  ].join("\n");
}

/**
 * The receipt for `/dream note remove`.
 *
 * `deleted: false` is an answer, not a failure: the queue no longer held that id,
 * and the receipt says so instead of claiming a removal that did not happen.
 *
 * @param deleted whether the queue held the note
 * @param id the id the reader named
 * @param scope the agent and conversation the removal was filed under
 * @returns the receipt the input area draws
 */
export function dreamNoteRemovedReceipt(deleted: boolean, id: string, scope: string): string {
  return deleted
    ? `dream note remove for ${scope}: the engine removed ${id}`
    : `dream note remove for ${scope}: the queue no longer held ${id}, so nothing was removed`;
}

/* ------------------------------------------------------------------------- */
/* The section                                                               */
/* ------------------------------------------------------------------------- */

/** The sentence a pane without a claim is refused with. */
const NO_CLAIM = "this pane has no verified claim yet, so the dream request was not sent.";

/** The sentence every refused path repeats for a word this section does not wire. */
const NOT_WIRED = "this word is not wired in this build.";

/**
 * Turn one failed transport answer into the run's arm.
 *
 * The route classifies its own failures. The ones that decide before anything
 * leaves this window -- a request the route could not read, a missing or moved
 * claim, a value the data surface refused, an engine that answered "no" -- keep
 * the reader's line and the engine's sentence. Everything that may have happened
 * after the write left is reported as unknown, because a refusal would invite a
 * retry the engine may act on twice.
 *
 * @param failure the classified failure
 * @returns the run's arm
 */
function refusalOf(failure: DreamTransportFailure): ReloadCommandResult {
  const kind = dreamFailureKindOf(failure.code);

  if (kind === "refused" || kind === "invalid" || kind === "permission" || kind === "engine") {
    return { kind: "refused", reason: failure.engineText ?? failure.detail };
  }

  return { kind: "unknown" };
}

/** What one read of the dream data plane came to. */
type ReadReply<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly failure: DreamTransportFailure };

/** @param reply a transport answer @param decode the reading's decoder @returns the value or the failure */
function readReply<T>(
  reply: DreamTransportReply,
  decode: (raw: unknown) => T | null,
): ReadReply<T> {
  if (!reply.ok) return { ok: false, failure: reply };

  const value = decode(reply.reading);

  return value === null ? { ok: false, failure: nullDecoded() } : { ok: true, value };
}

/** The failure for an answer whose reading was not the one that was asked for. */
function nullDecoded(): DreamTransportFailure {
  return {
    ok: false,
    code: "unreadable-answer",
    detail: "the dream answer could not be read",
    engineText: null,
  };
}

/**
 * Build the dream section one pane contributes to its command slot.
 *
 * @param input the window's bridge, the pane's binding and its claim
 * @returns the section, or `undefined` when this pane cannot reach the route
 */
export function buildDreamCommandSection(
  input: DreamCommandSectionInput,
): PaneCommandSection | undefined {
  const bridge = input.bridge;
  const binding = input.binding;

  if (bridge === null || binding === null) return undefined;

  const scopeText = `${binding.agentId}/${binding.conversationId}`;

  /**
   * The invoke the page's transport sends through.
   *
   * The claim is read at call time and paired with the binding this section was
   * built for: a pane that re-bound between two commands presents the claim it
   * holds then, and a claim that moved under the binding is refused by the route
   * rather than attributed to a pane nobody showed.
   */
  const invoke: DreamInvoke = (channel, payload) => bridge.invoke(channel, payload);

  const transport: DreamPageTransport = createDreamTransport({
    invoke,
    claimOf: () => {
      const token = input.claim();

      return token === null
        ? null
        : { token, agentId: binding.agentId, conversationId: binding.conversationId };
    },
  });

  /** Whether this pane holds a claim at all; the transport answers the rest. */
  const claimHeld = (): ReloadCommandResult | null =>
    input.claim() === null ? { kind: "refused", reason: NO_CLAIM } : null;

  /** Read the status and turn it into the receipt. */
  const status = async (): Promise<ReloadCommandResult> => {
    const reply = readReply(await transport.readStatus(), dreamStatusViewOf);

    return reply.ok
      ? { kind: "completed", output: dreamStatusReceipt(reply.value, scopeText) }
      : refusalOf(reply.failure);
  };

  /** Read the settings the write's patch is built from. */
  const settingsNow = async (): Promise<ReadReply<DreamSettingsView>> =>
    readReply(await transport.readSettings(), dreamSettingsViewOf);

  /** Write the whole trio, then read it back; the read is the receipt. */
  const switchTo = async (enabled: boolean, path: string): Promise<ReloadCommandResult> => {
    const before = await settingsNow();

    if (!before.ok) return refusalOf(before.failure);

    const written = await transport.writeSettings({
      enabled,
      maxPerRun: before.value.maxPerRun,
      tiers: before.value.tiers,
    });

    if (!written.ok) return refusalOf(written);

    const after = await settingsNow();

    return {
      kind: "completed",
      output: dreamSwitchReceipt(
        path,
        after.ok
          ? { ok: true, settings: after.value }
          : { ok: false, detail: after.failure.detail },
        scopeText,
      ),
    };
  };

  /** Start one manual run and print the launch receipt with its read-back. */
  const run = async (budgetTokens: number | null): Promise<ReloadCommandResult> => {
    const reply = await transport.runNow(budgetTokens);

    if (!reply.ok) return refusalOf(reply);

    const receipt = dreamRunReceiptOf(reply.reading);

    // A declined launch is a `refused` failure at the route, so a receipt this
    // side cannot read is a lost answer, not a run: say so rather than guess.
    if (receipt === null) return { kind: "unknown" };

    return receipt.started
      ? { kind: "completed", output: dreamRunReceipt(receipt, budgetTokens, scopeText) }
      : { kind: "refused", reason: receipt.reason };
  };

  /** List the queue in the sentence the reader can act on. */
  const notes = async (): Promise<ReloadCommandResult> => {
    const reply = readReply(await transport.readNotes(), dreamNotesViewOf);

    return reply.ok
      ? { kind: "completed", output: dreamNotesReceipt(reply.value, scopeText) }
      : refusalOf(reply.failure);
  };

  /** Empty the queue and report what the atomic rewrite removed. */
  const clearNotes = async (): Promise<ReloadCommandResult> => {
    const reply = await transport.clearNotes();

    if (!reply.ok) return refusalOf(reply);

    const receipt = dreamClearReceiptOf(reply.reading);

    return receipt === null
      ? { kind: "unknown" }
      : { kind: "completed", output: dreamClearReceipt(receipt.cleared, scopeText) };
  };

  /** Queue one note and report the note the engine returned. */
  const addNote = async (text: string): Promise<ReloadCommandResult> => {
    const reply = await transport.addNote(text, null);

    if (!reply.ok) return refusalOf(reply);

    const note = dreamNoteViewOf(reply.reading);

    return note === null
      ? { kind: "unknown" }
      : { kind: "completed", output: dreamNoteQueuedReceipt(note, scopeText) };
  };

  /** Remove one note; "already gone" is an answer the receipt states. */
  const removeNote = async (id: string): Promise<ReloadCommandResult> => {
    const reply = await transport.removeNote(id);

    if (!reply.ok) return refusalOf(reply);

    const receipt = dreamRemoveReceiptOf(reply.reading);

    return receipt === null
      ? { kind: "unknown" }
      : {
          kind: "completed",
          output: dreamNoteRemovedReceipt(receipt.deleted, id, scopeText),
        };
  };

  /** Run one plan this section read off the reader's line. */
  const perform = (plan: DreamCommandPlan): Promise<ReloadCommandResult> => {
    const blocked = claimHeld();

    if (blocked !== null) return Promise.resolve(blocked);

    switch (plan.kind) {
      case "status":
        return status();
      case "run":
        return run(plan.budgetTokens);
      case "enable":
        return switchTo(true, DREAM_COMMAND_PATHS.on);
      case "disable":
        return switchTo(false, DREAM_COMMAND_PATHS.off);
      case "notes":
        return notes();
      case "notes-clear":
        return clearNotes();
      case "note-add":
        return addNote(plan.text);
      case "note-remove":
        return removeNote(plan.id);
    }
  };

  /** Run one declared action for this pane. */
  const runAction = (action: DomainAction, args: string): Promise<ReloadCommandResult> => {
    const verb = action.action as DreamCommandVerb;

    if (!WIRED_PATHS.has(action.path)) {
      return Promise.resolve({ kind: "refused", reason: NOT_WIRED });
    }

    const reading = readDreamCommandArguments(action.path, args);

    if (!reading.ok) return Promise.resolve({ kind: "refused", reason: reading.reason });

    // A path whose verb does not match the plan it produced would be a table
    // mistake, not a reader mistake: refuse rather than run another word.
    if (!verbMatches(verb, reading.plan)) {
      return Promise.resolve({ kind: "refused", reason: dreamUsageOf(action.path) });
    }

    return perform(reading.plan);
  };

  return domainActionSection({ catalog: DESKTOP_DREAM_COMMAND_CATALOG, run: runAction });
}

/** @param verb the declared action @param plan the plan the line produced @returns whether they agree */
function verbMatches(verb: DreamCommandVerb, plan: DreamCommandPlan): boolean {
  switch (verb) {
    case "status":
      return plan.kind === "status";
    case "run":
      return plan.kind === "run";
    case "enable":
      return plan.kind === "enable";
    case "disable":
      return plan.kind === "disable";
    case "note":
      return plan.kind === "note-add" || plan.kind === "note-remove";
    case "note-remove":
      return plan.kind === "note-remove";
    case "notes":
      return plan.kind === "notes" || plan.kind === "notes-clear";
  }
}
