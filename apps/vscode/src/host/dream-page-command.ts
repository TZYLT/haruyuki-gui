/**
 * The dream page host's two writes that take more than one round trip.
 *
 * A manual run and a whole-queue clear are the only dream requests whose answer
 * is not the fact. The run's `started: true` is a launch receipt and the state it
 * caused is a status read and a queue read after it; a clear's count is a receipt
 * of an atomic rewrite, and only a queue read after it can say the queue is now
 * empty. Both live here, over one injected command port, so the link that answers
 * the page has one place to ask "did the engine really do it".
 *
 * The failures are the page's own vocabulary: a command that could not be
 * delivered is `transport`, an engine that answered `success: false` is
 * `refused`, an unreadable shape is `malformed`, and a value refused before
 * sending is `invalid`. A budget outside the data surface's bounds is refused
 * here before the capability is named, so a request cannot silently lose the
 * number the reader typed.
 */

import {
  DREAM_CAPABILITIES,
  validateDreamRunBudget,
  type CommandCall,
  type CommandReply,
} from "@haruyuki/core";
import type { DreamFailureView, DreamNoteView, DreamStatusView } from "@haruyuki/ui";

import {
  NO_ANSWER_SENTENCE,
  UNREADABLE_ANSWER_SENTENCE,
  envelopeOf,
  failureViewOf,
  notesViewOf,
  readText,
  refusalOf,
  replyFailureOf,
  statusViewOf,
  type DreamPageScope,
  type Sent,
} from "./dream-page-codec.js";

/** The two things a dream request needs from the shell it runs in. */
export interface DreamCommandPort {
  /** Send one typed capability over the command route. */
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
  /** Diagnostic sink: codes and ids, never a note's text or a patch. */
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
}

/**
 * Send one dream capability and read its envelope, or the failure.
 *
 * The command layer forwards the capability and body verbatim and adds the
 * runtime scope here; acceptance where a reply was owed is malformed.
 *
 * @param port the command route and the diagnostic sink
 * @param capability the capability name, taken from core's table
 * @param body the capability's body
 * @param scope the pair the request belongs to
 * @returns the envelope, or the classified failure
 */
export async function sendDreamCommand(
  port: DreamCommandPort,
  capability: string,
  body: Record<string, unknown>,
  scope: DreamPageScope,
): Promise<Sent> {
  let reply: CommandReply;

  try {
    reply = await port.invoke({
      capability,
      body,
      runtime: { agent_id: scope.agentId, conversation_id: scope.conversationId },
    });
  } catch {
    return {
      ok: false,
      failure: failureViewOf(
        "transport",
        "The dream request could not be delivered to the engine.",
      ),
    };
  }

  if (!reply.ok) return { ok: false, failure: replyFailureOf(reply) };
  if (reply.completion !== "answered") {
    return { ok: false, failure: failureViewOf("malformed", NO_ANSWER_SENTENCE) };
  }

  const envelope = envelopeOf(reply.data);

  return envelope === null
    ? { ok: false, failure: failureViewOf("malformed", UNREADABLE_ANSWER_SENTENCE) }
    : { ok: true, envelope };
}

/** A run that started, with whatever follow-up reading the engine gave. */
export interface DreamRunStartedView {
  readonly started: true;
  /** The engine's run id, or `null` when the reply carried none. */
  readonly runId: string | null;
  /** The status read after the run started, or `null` when that read failed. */
  readonly status: DreamStatusView | null;
  /** The queue read after the run started, or `null` when that read failed. */
  readonly notes: readonly DreamNoteView[] | null;
  /** The follow-up reads that produced nothing; empty when both landed. */
  readonly readBackFailures: readonly DreamFailureView[];
}

/** One manual-run attempt: a started receipt with its readings, or the failure. */
export type DreamRunOutcome =
  | { readonly kind: "started"; readonly receipt: DreamRunStartedView }
  | { readonly kind: "failed"; readonly failure: DreamFailureView };

/** The sentence for a run whose status read did not land. */
const RUN_STATUS_READ_FAILED = "The run started, but its status could not be read back.";
/** The sentence for a run whose queue read did not land. */
const RUN_QUEUE_READ_FAILED = "The run started, but its note queue could not be read back.";
/** The sentence for a run the engine declined; its own words travel beside it. */
const RUN_DECLINED_SENTENCE = "The engine declined the dream run.";

/**
 * Start one manual run and read back what it changed.
 *
 * `started: false` is a refusal, never a value: it is a successful reply that
 * launched nothing, and drawing it as started would be the one lie this path
 * exists to prevent. The engine's own sentence travels as `engineText`.
 *
 * @param port the command route and the diagnostic sink
 * @param scope the pair the request belongs to
 * @param budgetTokens a one-run override, or `null` for the engine's own budget
 * @returns the started receipt with its readings, or the failure
 */
export async function startDreamRun(
  port: DreamCommandPort,
  scope: DreamPageScope,
  budgetTokens: number | null,
): Promise<DreamRunOutcome> {
  const body: Record<string, unknown> = {};

  if (budgetTokens !== null) {
    const validated = validateDreamRunBudget(budgetTokens);

    if (!validated.ok) {
      return {
        kind: "failed",
        failure: failureViewOf("invalid", validated.error.message, validated.error.engineText),
      };
    }

    body["budget_tokens"] = validated.value;
  }

  const sent = await sendDreamCommand(port, DREAM_CAPABILITIES.run, body, scope);

  if (!sent.ok) {
    port.log("DREAM_PAGE_RUN_FAILED", { code: sent.failure.kind });

    return { kind: "failed", failure: sent.failure };
  }

  if (!sent.envelope.success) return { kind: "failed", failure: refusalOf(sent.envelope) };

  const started = sent.envelope.record["started"];

  if (typeof started !== "boolean") {
    return { kind: "failed", failure: failureViewOf("malformed", UNREADABLE_ANSWER_SENTENCE) };
  }

  if (!started) {
    const reason = readText(sent.envelope.record["reason"]);

    port.log("DREAM_PAGE_RUN_DECLINED", {});

    return {
      kind: "failed",
      failure: failureViewOf("refused", RUN_DECLINED_SENTENCE, reason ?? sent.envelope.error),
    };
  }

  const runId = readText(sent.envelope.record["runId"]);
  const readBackFailures: DreamFailureView[] = [];

  const [statusRead, queueRead] = await Promise.all([
    sendDreamCommand(port, DREAM_CAPABILITIES.status, {}, scope),
    sendDreamCommand(port, DREAM_CAPABILITIES.notes, {}, scope),
  ]);

  let status: DreamStatusView | null = null;

  if (!statusRead.ok) {
    readBackFailures.push({ ...statusRead.failure, message: RUN_STATUS_READ_FAILED });
  } else if (!statusRead.envelope.success) {
    readBackFailures.push(
      failureViewOf("refused", RUN_STATUS_READ_FAILED, statusRead.envelope.error),
    );
  } else {
    const payload = statusRead.envelope.record["status"];

    status = payload === null || payload === undefined ? null : statusViewOf(payload);

    if (status === null) {
      readBackFailures.push(failureViewOf("malformed", RUN_STATUS_READ_FAILED));
    }
  }

  let notes: readonly DreamNoteView[] | null = null;

  if (!queueRead.ok) {
    readBackFailures.push({ ...queueRead.failure, message: RUN_QUEUE_READ_FAILED });
  } else if (!queueRead.envelope.success) {
    readBackFailures.push(
      failureViewOf("refused", RUN_QUEUE_READ_FAILED, queueRead.envelope.error),
    );
  } else {
    const payload = queueRead.envelope.record["notes"];

    notes = payload === null || payload === undefined ? null : notesViewOf(payload);

    if (notes === null) {
      readBackFailures.push(failureViewOf("malformed", RUN_QUEUE_READ_FAILED));
    }
  }

  return {
    kind: "started",
    receipt: { started: true, runId, status, notes, readBackFailures },
  };
}

/** One whole-queue clear attempt: what the atomic rewrite removed, or the failure. */
export type DreamClearOutcome =
  | { readonly kind: "cleared"; readonly cleared: number }
  | { readonly kind: "failed"; readonly failure: DreamFailureView };

/** The sentence for a clear whose confirming queue read did not land. */
const CLEAR_READ_BACK_FAILED =
  "The notes may have been cleared, but the queue could not be read back.";
/** The sentence for a clear whose confirming read still lists notes. */
const CLEAR_NOT_EMPTY = "The queue answered the clear, but its own read still lists notes.";

/**
 * Empty the whole note queue in one operation, then read the queue back.
 *
 * The receipt's count is not proof. A clear is only answered as cleared when the
 * read that follows reports an empty queue; a read that fails, or one that still
 * lists notes, is a failure the page reports rather than an empty list it would
 * have invented.
 *
 * @param port the command route and the diagnostic sink
 * @param scope the pair the request belongs to
 * @returns what the clear removed, or the failure
 */
export async function clearDreamNotes(
  port: DreamCommandPort,
  scope: DreamPageScope,
): Promise<DreamClearOutcome> {
  const sent = await sendDreamCommand(port, DREAM_CAPABILITIES.clearNotes, {}, scope);

  if (!sent.ok) {
    port.log("DREAM_PAGE_CLEAR_NOTES_FAILED", { code: sent.failure.kind });

    return { kind: "failed", failure: sent.failure };
  }

  if (!sent.envelope.success) return { kind: "failed", failure: refusalOf(sent.envelope) };

  const cleared = sent.envelope.record["cleared"];

  if (typeof cleared !== "number" || !Number.isInteger(cleared) || cleared < 0) {
    return { kind: "failed", failure: failureViewOf("malformed", UNREADABLE_ANSWER_SENTENCE) };
  }

  const read = await sendDreamCommand(port, DREAM_CAPABILITIES.notes, {}, scope);

  if (!read.ok) {
    return {
      kind: "failed",
      failure: { ...read.failure, message: CLEAR_READ_BACK_FAILED },
    };
  }

  if (!read.envelope.success) {
    return {
      kind: "failed",
      failure: failureViewOf("refused", CLEAR_READ_BACK_FAILED, read.envelope.error),
    };
  }

  const payload = read.envelope.record["notes"];
  const rows = payload === null || payload === undefined ? null : notesViewOf(payload);

  if (rows === null) {
    return { kind: "failed", failure: failureViewOf("malformed", CLEAR_READ_BACK_FAILED) };
  }

  if (rows.length > 0) {
    port.log("DREAM_PAGE_CLEAR_NOT_EMPTY", {});

    return { kind: "failed", failure: failureViewOf("engine", CLEAR_NOT_EMPTY) };
  }

  return { kind: "cleared", cleared };
}
