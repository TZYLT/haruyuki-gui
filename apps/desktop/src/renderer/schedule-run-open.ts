/**
 * The schedule run log's "open that run" verb, as the desktop can perform it.
 *
 * ## What a run record can address
 *
 * A run wrote into a conversation, and that conversation is one of two kinds. An
 * ordinary conversation is readable through the history route this shell already
 * mounts, and opening it is opening a conversation page pinned to its pair. A hidden
 * record -- a reflection, a dream or a scheduled run -- is readable only through the
 * engine's hidden-transcript route, which is the settings page's read-only reader;
 * the history route refuses it by design.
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
 * The hidden reader is per agent, and the settings page is bound to the workspace's
 * selection. Opening it for another agent's record would put one agent's transcript
 * under the other's heading, so that is refused with a sentence instead of opened.
 *
 * ## Why nothing here navigates directly
 *
 * The two destinations are the host's -- a conversation tab and the settings page's
 * records section -- and the frame owns navigation. The ports carry them, so this
 * module states what may be opened and the composition root performs it.
 */

import type {
  SchedulePageRunOpenOutcome,
  SchedulePageRunOpenRequest,
  SchedulePageResult,
} from "@haruyuki/ui";

import { createDesktopSettingsActions, type SettingsActionsBridge } from "./settings-actions.js";
import { readConversationHistory } from "./workspace-session-command-transport.js";

/** The one preload member this module uses, as the settings adapter names it. */
export type ScheduleRunOpenBridge = SettingsActionsBridge;

/** What the caller supplies: the bridge, the facts and the two destinations. */
export interface ScheduleRunOpenPorts {
  /** The preload bridge, or `null` when it did not load. */
  readonly bridge: ScheduleRunOpenBridge | null;
  /** The agent the workspace currently shows, or `null`. */
  readonly currentAgentId: () => string | null;
  /** The connection generation the hidden reader stamps its requests with. */
  readonly generation: () => Promise<number | null>;
  /** Open the conversation page for one verified pair. */
  readonly openConversation: (target: {
    readonly agentId: string;
    readonly conversationId: string;
    readonly runId: string | null;
  }) => void;
  /**
   * Open the settings page's read-only hidden records for one agent.
   *
   * @returns whether the page now shows that route
   */
  readonly openHiddenRecords: (agentId: string) => boolean;
}

/** One failure the page can branch on. */
function failure(
  code: "not-found" | "refused" | "unavailable",
  message: string,
  engineText: string | null = null,
): SchedulePageResult<SchedulePageRunOpenOutcome> {
  return { ok: false, error: { code, message, engineText } };
}

/** @param value unknown @returns whether it is a non-empty string */
function isText(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/**
 * Build the open verb the schedule page's history panel calls.
 *
 * @param ports the bridge, the window's facts and the two destinations
 * @returns the verb; it never rejects
 */
export function createScheduleRunOpen(
  ports: ScheduleRunOpenPorts,
): (
  request: SchedulePageRunOpenRequest,
) => Promise<SchedulePageResult<SchedulePageRunOpenOutcome>> {
  return async (request) => {
    const bridge = ports.bridge;

    if (bridge === null) {
      return failure("unavailable", "this window has no shell bridge, so no run can be opened");
    }

    const agentId = request.agentId;

    if (!isText(agentId)) {
      return failure(
        "refused",
        "the run's record names no agent, so its conversation cannot be attributed",
      );
    }

    const target = { agentId, conversationId: request.conversationId };

    // The ordinary case first: the history route's answer is the engine's own
    // sentence when it refuses, and it is the route the conversation page reads.
    let historyError: string | null;

    try {
      const page = await readConversationHistory(bridge, target, null);

      if (page.error === null) {
        ports.openConversation({ ...target, runId: request.runId });

        return { ok: true, value: { state: "opened", readOnly: false } };
      }

      historyError = page.error;
    } catch (error) {
      historyError = error instanceof Error ? error.message : String(error);
    }

    // The record may be hidden: the engine's hidden reader is the only route that
    // can say so, and the settings page is the read-only transcript surface.
    const generation = await ports.generation();

    if (generation === null) {
      return failure(
        "refused",
        historyError ?? "the hidden records could not be asked about, so nothing was opened",
        historyError,
      );
    }

    try {
      const actions = createDesktopSettingsActions(
        bridge,
        () => undefined,
        () => undefined,
      );
      const record = await actions.hidden.read(agentId, request.conversationId, generation);

      if (!record.ok) {
        // Neither route reads this record. The history route's sentence is the one
        // the engine wrote about this conversation, so it is what the reader sees;
        // the hidden reader's own code says only that it was not a hidden record.
        return failure("not-found", historyError ?? record.error.message, historyError);
      }

      const shown = ports.currentAgentId();

      if (shown !== agentId) {
        return failure(
          "refused",
          `the hidden records are read per agent and this window shows ${shown ?? "no agent"}; nothing was opened`,
        );
      }

      if (!ports.openHiddenRecords(agentId)) {
        return failure("unavailable", "the settings page did not open at its hidden records");
      }

      return { ok: true, value: { state: "opened", readOnly: true } };
    } catch (error) {
      return failure(
        "refused",
        historyError ?? (error instanceof Error ? error.message : String(error)),
        historyError,
      );
    }
  };
}
