/**
 * Consuming the draft that a navigating command carried.
 *
 * Why this exists
 *   A command is typed where a message is typed, so the line that named it was a
 *   draft until the reader pressed Enter. The page clears that draft when the
 *   host answers that the command succeeded -- but only while the document that
 *   typed it is still alive. `/new`, `/resume` and `/fork` answer around the
 *   moment the document they came from is replaced, so the clear can be lost and
 *   the command line stays in the mirror as the old conversation's draft.
 *   Returning to that conversation then shows `/new` in the composer, which is
 *   not a sentence the reader wrote for it.
 *
 * Why the host decides
 *   The page's clear is a write into the mirror, and a document that is gone
 *   cannot write. The mirror lives in this process, and this is the only side
 *   that still knows the draft's version and the activation it belongs to when
 *   the document goes.
 *
 * Why the capture happens before the command runs
 *   The clear must not eat a later keystroke. The reader may continue typing,
 *   a neighbour may write the same conversation, or the page may write the empty
 *   text itself when its own clear reaches the mirror first. The question is
 *   therefore "is this still exactly the draft the command consumed", not "does
 *   this conversation have a draft": the version and the exact text are captured
 *   at submit and compared again before anything is cleared.
 *
 * What the binding check is, and what it is not
 *   The binding is captured -- the home, the child generation, the agent and the
 *   conversation -- and it names both the key to clear and the epoch the answer
 *   must still belong to. Only the epoch half is compared again at disposal: a
 *   navigating command rebinds the window to the new conversation on purpose, so
 *   demanding that the live binding still be the old one would make the one case
 *   this module exists for impossible. The conversation half is the key itself,
 *   so clearing it can never touch the new conversation's slot.
 *
 * What "late" means here
 *   An answer that lands after the document it belongs to was disposed is late.
 *   The operation it reports has no document left to consume the draft for, and
 *   a late success cannot be told apart from an answer meant for whatever the
 *   reader is looking at now, so it is kept and logged rather than cleared.
 *
 * Why the focused document can keep the draft
 *   A rebuild installs the next document before the previous one is let go. If
 *   the document the host reads as focused now is bound to the same
 *   conversation, it has already claimed that draft; clearing it would delete
 *   text a live composer is showing. This read of focus is a guard, never a
 *   target: the target is always the captured binding.
 *
 * What this module does not do
 *   It does not write a message, add a wire field or open a page. It is the
 *   bookkeeping between one command run's answer and one document's disposal, and
 *   the page's own command channel keeps deciding which answer belongs to which
 *   binding.
 */

import type { CommandReply, ConversationTarget } from "@haruyuki/core";

import { classifyReloadReply } from "../shared/reload-result.js";

/**
 * The command paths whose success consumes the draft that carried them.
 *
 * Only navigation: these are the commands whose answer is followed by the
 * issuing document being replaced. A command that leaves its document in place
 * is cleared by the page itself, and clearing it here as well would be a second
 * answer to the same question.
 */
export const DRAFT_CONSUMING_COMMANDS = Object.freeze(["new", "resume", "fork"] as const);

/** One command path that consumes the draft it was typed into. */
export type DraftConsumingCommand = (typeof DRAFT_CONSUMING_COMMANDS)[number];

/** The same list as a lookup, built once because a run checks it once. */
const DRAFT_CONSUMING_PATHS: ReadonlySet<string> = new Set(DRAFT_CONSUMING_COMMANDS);

/**
 * @param value whatever named a command path
 * @returns whether that path's success consumes the draft that carried it
 */
export function isDraftConsumingCommand(value: unknown): value is DraftConsumingCommand {
  return typeof value === "string" && DRAFT_CONSUMING_PATHS.has(value);
}

/** The four facts one draft belongs to, read from the host rather than a page. */
export interface DraftConsumptionBinding {
  /** The canonical engine home the draft was filed under. */
  readonly home: string;
  /** Which child start this is, from the host's own moving count. */
  readonly generation: number;
  /** The agent that owns the conversation. */
  readonly agentId: string;
  /** The conversation, in the engine's own words. */
  readonly conversationId: string;
}

/** One draft exactly as the mirror holds it: its version and its whole text. */
export interface DraftConsumptionSnapshot {
  /** The mirror's revision for the entry; any later write moves it. */
  readonly version: number;
  /** The whole draft, compared character for character before a clear. */
  readonly text: string;
}

/**
 * The draft mirror, as this module reads and clears it.
 *
 * The two verbs mirror the two facts a clear depends on: what the draft is now,
 * and whether it is still that draft. A store that cannot answer both cannot
 * consume safely, so this module takes them as an injected port rather than
 * reaching into the mirror's own module.
 */
export interface DraftConsumptionMirror {
  /**
   * @param target the conversation to read
   * @returns the draft the mirror holds for it, or `null` when it holds none
   */
  snapshot(target: ConversationTarget): DraftConsumptionSnapshot | null;
  /**
   * Clear one draft, but only while it is still exactly the captured one.
   *
   * @param target the conversation the capture was read from
   * @param version the version the capture carried
   * @param text the text the capture carried
   * @returns whether the draft was cleared
   */
  clearIfUnchanged(target: ConversationTarget, version: number, text: string): boolean;
}

/** One document the host can read as focused, and the conversation it shows. */
export interface DraftConsumptionFocus {
  /** The panel host's stable instance key; opaque here. */
  readonly instance: string;
  /** The conversation that document is bound to now. */
  readonly binding: DraftConsumptionBinding;
}

/** How one command run ended, in the words the panel channel already uses. */
export type DraftConsumptionOutcome = "succeeded" | "refused" | "unknown";

/**
 * Read one command reply as the outcome this module consumes on.
 *
 * The mapping is the shared reply classifier's, so the page that shows the
 * answer and the host that may consume the draft cannot disagree about whether
 * a command completed. Only an answered command is a success: a write the
 * channel merely accepted is still unknown, and a receipt a runtime command
 * sends to say its request arrived is not a completion either.
 *
 * @param reply the panel channel's answer, or `null` when none arrived
 * @returns how the run ended, in the three words this module keeps
 */
export function draftConsumptionOutcomeOf(reply: CommandReply | null): DraftConsumptionOutcome {
  const outcome = classifyReloadReply(reply);

  return outcome.kind === "completed" ? "succeeded" : outcome.kind;
}

/** Why one captured draft was kept rather than cleared. */
export type DraftConsumptionKeptReason =
  /** The answer arrived after this document was disposed. */
  | "late"
  /** The command refused; nothing was consumed. */
  | "refused"
  /** Nothing answered, so whether the command ran is unknown. */
  | "unknown"
  /** The document was disposed before the run's answer arrived. */
  | "unsettled"
  /** The host could not name the binding the run was sent under. */
  | "no-binding"
  /** The mirror held no draft for the binding when the command was sent. */
  | "no-draft"
  /** The home or child generation moved while the command ran. */
  | "binding-changed"
  /** The draft's version or text moved while the command ran. */
  | "draft-changed"
  /** A focused document is bound to the same conversation and keeps the draft. */
  | "focus-holds"
  /** The mirror refused the conditional clear. */
  | "clear-refused";

/** One run whose captured draft was kept, and why. */
export interface DraftConsumptionKept {
  readonly nonce: string;
  readonly reason: DraftConsumptionKeptReason;
}

/** What one disposal decided, for the caller's log and its tests. */
export interface DraftConsumptionReport {
  /** How many captured drafts were cleared. */
  readonly consumed: number;
  /** The runs it examined and kept, with the reason for each. */
  readonly kept: readonly DraftConsumptionKept[];
}

/** What one run needs before it can be consumed. */
export interface DraftConsumptionOptions {
  /** This document's own stable id, as the panel host mints it. */
  readonly instance: string;
  /** The mirror the draft was typed into. */
  readonly mirror: DraftConsumptionMirror;
  /**
   * The binding this document trusts now, or `null` when it cannot name one.
   *
   * Read once per command, at submit: that is the binding the reply will belong
   * to and the slot that may be cleared.
   */
  readonly binding: () => DraftConsumptionBinding | null;
  /**
   * The activation the host serves now: the one home and one child start.
   *
   * Compared at disposal so an answer that outlived the child it was sent to
   * cannot clear a draft filed under the next one.
   */
  readonly epoch: () => { readonly home: string; readonly generation: number } | null;
  /**
   * The document the host reads as focused now, or `null` when none is.
   *
   * Absent means this build cannot name one, and the focus guard is skipped: a
   * build that cannot read focus cannot use it to keep a draft.
   */
  readonly focused?: () => DraftConsumptionFocus | null;
  /** Diagnostic sink: codes and reasons, never draft text. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** One command run, from its `begin` to the document's disposal. */
interface Run {
  readonly nonce: string;
  readonly path: DraftConsumingCommand;
  readonly binding: DraftConsumptionBinding | null;
  readonly snapshot: DraftConsumptionSnapshot | null;
  /** The answer, once one arrived; `null` means the run is still in flight. */
  outcome: DraftConsumptionOutcome | null;
}

/** One document's draft consumption, across the commands it ran. */
export interface ConversationDraftConsumption {
  /**
   * Capture the draft a command is about to consume.
   *
   * A path that is not a navigation command is ignored: its success does not
   * replace the document, so the page's own clear is the one that applies.
   *
   * @param run the nonce that will name the answer, and the path it was typed as
   */
  begin(run: { readonly nonce: string; readonly path: string }): void;
  /**
   * Record how one command run ended.
   *
   * The first answer for a nonce wins: the panel channel answers one ask once,
   * and a second answer for the same nonce would be a different operation's.
   *
   * @param nonce the ask the answer names
   * @param outcome how it ended
   */
  settle(nonce: string, outcome: DraftConsumptionOutcome): void;
  /**
   * Let this document go and consume what its successful commands captured.
   *
   * The decision runs after one microtask so a rebuild that installs the next
   * document in the same tick is visible to the focus guard. Calling this twice
   * returns the same decision; nothing is cleared twice.
   *
   * @returns what the disposal decided
   */
  dispose(): Promise<DraftConsumptionReport>;
}

/** Whether two bindings name the same home and conversation. */
function sameConversation(a: DraftConsumptionBinding, b: DraftConsumptionBinding): boolean {
  return a.home === b.home && a.agentId === b.agentId && a.conversationId === b.conversationId;
}

/** The pair the mirror's own verbs take for one binding. */
function targetOf(binding: DraftConsumptionBinding): ConversationTarget {
  return { agentId: binding.agentId, conversationId: binding.conversationId };
}

/**
 * Build one document's draft consumption.
 *
 * @param options the mirror, the binding and the activation sources, and the sink
 * @returns the bookkeeping this document calls on submit, on answer and on disposal
 */
export function createConversationDraftConsumption(
  options: DraftConsumptionOptions,
): ConversationDraftConsumption {
  const runs = new Map<string, Run>();
  let disposed = false;
  let decision: Promise<DraftConsumptionReport> | null = null;

  /** A diagnostic sink is never allowed to fail the operation it describes. */
  function report(code: string, detail?: Record<string, unknown>): void {
    try {
      options.log?.(code, detail);
    } catch {
      // Codes only; a log that throws must not change what the caller does.
    }
  }

  /** Read a binding without letting a host that cannot answer stop the flow. */
  function readBinding(): DraftConsumptionBinding | null {
    try {
      return options.binding();
    } catch {
      return null;
    }
  }

  /** Read the activation without letting a host that cannot answer stop the flow. */
  function readEpoch(): { readonly home: string; readonly generation: number } | null {
    try {
      return options.epoch();
    } catch {
      return null;
    }
  }

  /** Read the focused document without letting a host that cannot answer stop the flow. */
  function readFocus(): DraftConsumptionFocus | null {
    try {
      return options.focused?.() ?? null;
    } catch {
      return null;
    }
  }

  /** Read the mirror without letting a store that cannot answer stop the flow. */
  function readSnapshot(target: ConversationTarget): DraftConsumptionSnapshot | null {
    try {
      return options.mirror.snapshot(target);
    } catch {
      return null;
    }
  }

  /**
   * Decide one run, and clear its draft only when every captured fact still holds.
   *
   * @param run the run being examined
   * @returns whether its draft was cleared, or the reason it was kept
   */
  function consume(run: Run): "consumed" | DraftConsumptionKeptReason {
    if (run.outcome === null) return "unsettled";

    if (run.outcome !== "succeeded") return run.outcome;

    const captured = run.binding;

    if (captured === null) return "no-binding";

    const snapshot = run.snapshot;

    if (snapshot === null) return "no-draft";

    // The epoch is the half of the binding that must still be current: a draft
    // is filed under one home, and a receipt from a child that is gone may not
    // clear the next child's entry.
    const epoch = readEpoch();

    if (
      epoch === null ||
      epoch.home !== captured.home ||
      epoch.generation !== captured.generation
    ) {
      return "binding-changed";
    }

    // The exact version and text, not merely "has a draft": the reader may have
    // typed again after pressing Enter, and that sentence is not this command's.
    const now = readSnapshot(targetOf(captured));

    if (now === null || now.version !== snapshot.version || now.text !== snapshot.text) {
      return "draft-changed";
    }

    // A successor document on the same conversation has already claimed the
    // draft; it is the live composer's now, not a leftover to delete.
    const focused = readFocus();

    if (
      focused !== null &&
      focused.instance !== options.instance &&
      sameConversation(focused.binding, captured)
    ) {
      return "focus-holds";
    }

    let cleared = false;

    try {
      cleared = options.mirror.clearIfUnchanged(
        targetOf(captured),
        snapshot.version,
        snapshot.text,
      );
    } catch {
      cleared = false;
    }

    return cleared ? "consumed" : "clear-refused";
  }

  return {
    begin(run) {
      if (disposed) return;

      if (!isDraftConsumingCommand(run.path)) return;

      if (typeof run.nonce !== "string" || run.nonce === "") return;

      const binding = readBinding();

      runs.set(run.nonce, {
        nonce: run.nonce,
        path: run.path,
        binding,
        snapshot: binding === null ? null : readSnapshot(targetOf(binding)),
        outcome: null,
      });
    },

    settle(nonce, outcome) {
      const run = runs.get(nonce);

      if (run === undefined) return;

      // The document is already gone. A success that arrives now has no document
      // to consume the draft for, and clearing on it could hit whatever the
      // reader moved to -- so it is late, and late is kept.
      if (disposed) {
        runs.delete(nonce);
        report("PANEL_DRAFT_CONSUME_KEPT", { path: run.path, reason: "late" });

        return;
      }

      if (run.outcome !== null) return;

      run.outcome = outcome;
    },

    dispose() {
      if (decision !== null) return decision;

      disposed = true;

      decision = (async (): Promise<DraftConsumptionReport> => {
        // One microtask: a rebuild installs the successor document in the same
        // tick as this disposal, and the focus guard has to be able to see it.
        await Promise.resolve();

        let consumed = 0;
        const kept: DraftConsumptionKept[] = [];

        for (const run of runs.values()) {
          const result = consume(run);

          if (result === "consumed") {
            consumed += 1;
            report("PANEL_DRAFT_CONSUMED", { path: run.path });

            continue;
          }

          kept.push({ nonce: run.nonce, reason: result });
          report("PANEL_DRAFT_CONSUME_KEPT", { path: run.path, reason: result });
        }

        runs.clear();

        return { consumed, kept };
      })();

      return decision;
    },
  };
}
