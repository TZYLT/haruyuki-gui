/**
 * The schedule page's "open that run" verb, as this shell can perform it.
 *
 * ## What a run record can address
 *
 * A recorded run wrote into a conversation, and that conversation is one of two
 * kinds. An ordinary conversation is readable through the history route the panel
 * already mounts, and opening it is opening a conversation page pinned to its
 * pair. A hidden record -- a reflection, a dream or a scheduled run -- is
 * readable only through the engine's hidden-transcript route, which is the
 * settings page's read-only reader; the history route refuses it by design.
 *
 * ## How the two are told apart
 *
 * By asking. The history route is tried first because it is the ordinary case and
 * its refusal is the engine's own sentence; when it refuses, the hidden reader is
 * asked whether the record exists at all. A record neither route can read is a
 * missing target, and the answer carries the engine's own text for why. The
 * distinction is never guessed from an id's spelling.
 *
 * ## Why a hidden record may refuse to open
 *
 * The hidden reader is per agent and the settings page is bound to the agent this
 * window shows. Opening another agent's record would put one agent's transcript
 * under the other's heading, so that is refused with a sentence instead of
 * opened.
 *
 * ## Why nothing here navigates directly
 *
 * The two destinations are the host's -- a conversation tab and the settings
 * page's records section -- and the panel frame owns navigation. The ports carry
 * them, so this module states what may be opened and the composition root
 * performs it.
 *
 * ## Why the verb never rejects
 *
 * A page that asked and heard nothing cannot tell "still working" from "there is
 * no engine". Every route below answers with a value: a refusal from the engine,
 * a destination that threw, and a record nobody could read are all failures the
 * page can draw, and none of them escapes as a rejected promise.
 */

import {
  createHiddenTranscripts,
  type CommandCall,
  type CommandReply,
  type HiddenTranscriptActions,
  type HiddenTranscriptPorts,
} from "@haruyuki/core";
import type {
  SchedulePageResult,
  SchedulePageRunOpenOutcome,
  SchedulePageRunOpenRequest,
} from "@haruyuki/ui";

import { createConversationFeed } from "./conversation-feed.js";
import { commandCallOf, commandResultOf } from "./quota-send.js";

/* ------------------------------------------------------------------------- */
/* What the caller supplies                                                  */
/* ------------------------------------------------------------------------- */

/** The claim target one run record addresses. */
export interface ScheduleRunOpenTarget {
  readonly agentId: string;
  readonly conversationId: string;
  readonly runId: string | null;
}

/** What the caller supplies: the command route, the window's facts and the two destinations. */
export interface ScheduleRunOpenPorts {
  /** Send one command to the child that hosts the engine. */
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
  /** The agent this window currently shows, or `null`. */
  readonly shownAgentId: () => string | null;
  /** Open a conversation page for one verified pair. */
  readonly openConversation: (target: ScheduleRunOpenTarget) => void;
  /**
   * Open the settings page at its read-only hidden-records section.
   *
   * @returns whether the page now shows that route
   */
  readonly openRecords: () => boolean;
}

/* ------------------------------------------------------------------------- */
/* The host's sentences                                                      */
/* ------------------------------------------------------------------------- */

/** A record that attributes no agent: its conversation cannot be attributed. */
const NO_AGENT =
  "this run's record names no agent, so the conversation it wrote into cannot be opened";

/** A settings page that did not reach the read-only hidden records. */
const RECORDS_NOT_SHOWN = "the settings page did not open at its read-only hidden records";

/** The sentence for a destination that threw before it opened anything. */
const CONVERSATION_NOT_SHOWN = "the conversation page did not open for that run";

/** The sentence for a record neither route could read and neither route explained. */
const MISSING_RECORD = "neither route could read the record this run names";

/** The sentence for a command route that threw instead of answering. */
const SEND_FAILED = "the hidden-record read threw instead of answering";

/**
 * The sentence for a hidden record this window cannot present.
 *
 * @param shown the agent this window shows, or `null` when it shows none
 * @returns the refusal the page draws
 */
function foreignRecord(shown: string | null): string {
  return `the hidden records are read per agent and this window shows ${
    shown ?? "no agent"
  }, so that record was not opened`;
}

/* ------------------------------------------------------------------------- */
/* The two routes                                                            */
/* ------------------------------------------------------------------------- */

/**
 * What one route said about a record: it read it, or it did not.
 *
 * `sentence` is the route's own refusal text when it wrote one. A route that
 * threw has no sentence to quote, which is why the two are separate members
 * rather than one nullable string.
 */
type RouteReading =
  { readonly read: true } | { readonly read: false; readonly sentence: string | null };

/**
 * Ask the ordinary history route whether it can read one conversation.
 *
 * The page is read under the pair the record names, because that is the pair the
 * conversation page would open: a feed given no target has nothing to read and
 * refuses every conversation, which would make this route always fail.
 *
 * @param invoke the child command route
 * @param target the pair the record addresses
 * @returns whether the page was read, and the engine's sentence when it was not
 */
async function readOrdinary(
  invoke: (call: CommandCall) => Promise<CommandReply>,
  target: ScheduleRunOpenTarget,
): Promise<RouteReading> {
  try {
    const feed = createConversationFeed({
      invoke,
      target: { agentId: target.agentId, conversationId: target.conversationId },
    });
    const page = await feed.history(null, target.conversationId);

    return page.error === null ? { read: true } : { read: false, sentence: page.error };
  } catch {
    // A route that threw is a route with no sentence to quote. The hidden
    // reader is asked next, and its own words are then the ones a reader sees.
    return { read: false, sentence: null };
  }
}

/**
 * Ask the hidden reader whether one record exists and belongs to the agent.
 *
 * The reader proves both before it returns a page: an id in the request is not
 * evidence that the record is hidden or that it is this agent's.
 *
 * @param hidden the engine's read-only hidden-record actions
 * @param target the pair the record addresses
 * @returns whether the record was read, and the reader's sentence when it was not
 */
async function readHidden(
  hidden: HiddenTranscriptActions,
  target: ScheduleRunOpenTarget,
): Promise<RouteReading> {
  try {
    const record = await hidden.read({
      agentId: target.agentId,
      conversationId: target.conversationId,
    });

    return record.ok ? { read: true } : { read: false, sentence: record.failure.message };
  } catch {
    return { read: false, sentence: null };
  }
}

/* ------------------------------------------------------------------------- */
/* The destinations                                                          */
/* ------------------------------------------------------------------------- */

/** One failure the page can branch on. */
function failure(
  code: "not-found" | "refused" | "unavailable",
  message: string,
  engineText: string | null = null,
): SchedulePageResult<SchedulePageRunOpenOutcome> {
  return { ok: false, error: { code, message, engineText } };
}

/** One successful open. */
function opened(readOnly: boolean): SchedulePageResult<SchedulePageRunOpenOutcome> {
  return { ok: true, value: { state: "opened", readOnly } };
}

/**
 * Open the conversation destination for one verified pair.
 *
 * The callback reports nothing, so a throw is the only way it can say it did not
 * open: that is answered as unavailable rather than as a conversation that is now
 * on screen.
 *
 * @param ports the destinations
 * @param target the pair to open
 * @returns the verb's answer
 */
function openConversation(
  ports: ScheduleRunOpenPorts,
  target: ScheduleRunOpenTarget,
): SchedulePageResult<SchedulePageRunOpenOutcome> {
  try {
    ports.openConversation(target);
  } catch {
    return failure("unavailable", CONVERSATION_NOT_SHOWN);
  }

  return opened(false);
}

/* ------------------------------------------------------------------------- */
/* The sender the hidden reader was built against                            */
/* ------------------------------------------------------------------------- */

/**
 * Present this host's command route as the engine client's sender.
 *
 * The hidden reader speaks the client's request/result pair while this host's
 * route speaks the command layer's call/reply pair; the shared adapter spells
 * that rename, and this function adds the one arm the adapter leaves to its
 * caller -- a route that threw. A reply that was only accepted carries no record,
 * which the reader then refuses as "not hidden": an answer nobody received is
 * never a record this verb opens.
 *
 * @param invoke the child command route
 * @returns the sender the hidden reader was built against
 */
function senderOf(
  invoke: (call: CommandCall) => Promise<CommandReply>,
): HiddenTranscriptPorts["send"] {
  return async (request) => {
    try {
      return commandResultOf(await invoke(commandCallOf(request)));
    } catch {
      return { ok: false, error: { code: "SEND_FAILED", detail: SEND_FAILED } };
    }
  };
}

/* ------------------------------------------------------------------------- */
/* The verb                                                                  */
/* ------------------------------------------------------------------------- */

/**
 * Build the verb the schedule page's run-history panel calls.
 *
 * @param ports the command route, the window's facts and the two destinations
 * @returns the verb; it never rejects
 */
export function createScheduleRunOpen(
  ports: ScheduleRunOpenPorts,
): (
  request: SchedulePageRunOpenRequest,
) => Promise<SchedulePageResult<SchedulePageRunOpenOutcome>> {
  const hidden = createHiddenTranscripts({ send: senderOf(ports.invoke) });

  return async (request) => {
    const stated = request.agentId;

    if (stated === null || stated.trim() === "") return failure("refused", NO_AGENT);

    const agentId = stated.trim();
    const target: ScheduleRunOpenTarget = {
      agentId,
      conversationId: request.conversationId,
      runId: request.runId,
    };

    // The ordinary case first: its refusal is the engine's own sentence about
    // this conversation, and it is the route a conversation page reads.
    const ordinary = await readOrdinary(ports.invoke, target);

    if (ordinary.read) return openConversation(ports, target);

    // The record may be hidden: the engine's hidden reader is the only route
    // that can say so, and the settings page's records section is its surface.
    const record = await readHidden(hidden, target);

    if (!record.read) {
      // Neither route reads this record. The history route's sentence is what
      // the engine wrote about this conversation, so that is the one the reader
      // sees; the hidden reader can only say it is not a hidden record.
      const sentence = ordinary.sentence ?? record.sentence;

      return failure("not-found", sentence ?? MISSING_RECORD, sentence);
    }

    try {
      const shown = ports.shownAgentId();

      if (shown !== agentId) return failure("refused", foreignRecord(shown));

      if (ports.openRecords()) return opened(true);
    } catch {
      // A destination that threw did not open, which is the same answer as one
      // that reported it could not: the page is told the route is unavailable.
    }

    return failure("unavailable", RECORDS_NOT_SHOWN);
  };
}
