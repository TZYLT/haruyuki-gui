/**
 * The two engine readings the background poller takes, as this shell performs
 * them.
 *
 * A module of its own rather than a block inside `extension.ts`: the poller's
 * contract is "two reads in, two feeds out" (`./notification-poll.ts`), and what
 * turns this shell's command route into those reads is a separate decision --
 * which capability names, which scope, and what a refusal means. Keeping it here
 * means the composition root only wires a handle, and a test can describe the two
 * reads without an engine.
 *
 * ## Which scope the readings belong to
 *
 * The pair the window has confirmed, and nothing else: the schedule listing is
 * read for the agent the window is on (a scheduled run belongs to an agent, and
 * the notification names its task), and the dream status for the conversation in
 * front. A window with no confirmed pair is not polled at all -- an unread
 * schedule is not "nothing failed", and a dream completion with no conversation
 * to open is a popup with nothing to click.
 *
 * ## Why a refusal is `null`, never an empty reading
 *
 * The notification half treats an empty listing as a reading ("nothing is
 * scheduled") and a dream status of `null` as "not known". A read this module
 * could not perform is neither: it returns `null` for the schedule and rejects
 * for the dream, and the poller skips that cycle. An empty array in place of a
 * failed read would look like a schedule that lost its tasks.
 */

import type { CommandCall, CommandReply, ScheduleActions, ScheduleTaskView } from "@haruyuki/core";
import { DREAM_CAPABILITIES } from "@haruyuki/core";
import type { DreamStatusView } from "@haruyuki/ui";

import { statusViewOf } from "./dream-page-codec.js";
import { sendDreamCommand } from "./dream-page-command.js";
import { createSchedulePlane } from "./schedule-page-port.js";
import { canonicalHomeKey } from "./settings-first-tier.js";

/** The pair the background readings are taken for. */
export interface PollReadScope {
  readonly home: string;
  readonly agentId: string;
  readonly conversationId: string;
}

/**
 * What this module needs from the assembly.
 *
 * `invoke` is the runtime's own validated call: it refuses a call for a home or a
 * generation that is no longer current, so a read that lands after a switch
 * answers unavailable rather than reaching the wrong child.
 */
export interface NotificationPollReadsDeps {
  /** Send one command to the child that hosts the engine. */
  readonly invoke: (home: string, call: CommandCall) => Promise<CommandReply>;
  /** The pair the window has confirmed, or `null` before one. */
  readonly scope: () => PollReadScope | null;
  /** Diagnostic sink: codes only, never a task body or a run's text. */
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
}

/** The two reads the poller is built over. */
export interface NotificationPollReads {
  /** Read the schedule listing for the confirmed agent, or `null` on failure. */
  readSchedule(): Promise<readonly ScheduleTaskView[] | null>;
  /** Read the dream status for the confirmed pair. */
  readDream(): Promise<DreamStatusView | null>;
}

/**
 * The schedule listing, as one read.
 *
 * The plane is the same one the page uses, so the poller and the page cannot
 * disagree about which command a listing is or how its rows decode. The scope is
 * captured per call: the window may switch conversations between two ticks, and a
 * read filed under the pair it was taken for is the only one worth announcing.
 *
 * @param deps the command route and the confirmed pair
 * @returns the listing, or `null` when it could not be read
 */
async function readScheduleOnce(
  deps: NotificationPollReadsDeps,
  scope: PollReadScope,
): Promise<readonly ScheduleTaskView[] | null> {
  const actions: ScheduleActions = createSchedulePlane((call) => deps.invoke(scope.home, call));
  const settled = await actions.list({
    agentId: scope.agentId,
    ...(scope.conversationId === "" ? {} : { conversationId: scope.conversationId }),
  });

  if (!settled.ok) {
    deps.log("NOTIFICATION_POLL_SCHEDULE_REFUSED", { code: settled.error.code });

    return null;
  }

  // A listing that names another agent is refused whole rather than filtered: it
  // is an answer to a different question, and announcing its rows would attribute
  // another agent's failed run to this window.
  if (!settled.value.every((task) => task.agentId === scope.agentId)) {
    deps.log("NOTIFICATION_POLL_SCHEDULE_FOREIGN", {});

    return null;
  }

  return settled.value;
}

/**
 * The dream status, as one read.
 *
 * The capability is the one the page's status direction sends, and the payload is
 * decoded by the page's own reader, so the poller draws the same view the page
 * does. A `null` payload is the engine saying "this scope has no dream port",
 * which is reported as `null` here and skipped by the poller.
 *
 * @param deps the command route and the confirmed pair
 * @returns the status, or `null` when it could not be read
 */
async function readDreamOnce(
  deps: NotificationPollReadsDeps,
  scope: PollReadScope,
): Promise<DreamStatusView | null> {
  const sent = await sendDreamCommand(
    { invoke: (call) => deps.invoke(scope.home, call), log: deps.log },
    DREAM_CAPABILITIES.status,
    {},
    { agentId: scope.agentId, conversationId: scope.conversationId },
  );

  if (!sent.ok) {
    deps.log("NOTIFICATION_POLL_DREAM_REFUSED", { code: sent.failure.kind });

    return null;
  }

  if (!sent.envelope.success) {
    deps.log("NOTIFICATION_POLL_DREAM_DECLINED", {});

    return null;
  }

  const payload = sent.envelope.record["status"];

  if (payload === null || payload === undefined) return null;

  const view = statusViewOf(payload);

  if (view === null) deps.log("NOTIFICATION_POLL_DREAM_UNREADABLE", {});

  return view;
}

/**
 * Build the two reads over one assembly.
 *
 * @param deps the command route, the confirmed pair and the sink
 * @returns the reads the poller is started with
 */
export function createNotificationPollReads(
  deps: NotificationPollReadsDeps,
): NotificationPollReads {
  /** @returns the confirmed pair, when it belongs to the home that is connected */
  function currentScope(): PollReadScope | null {
    const scope = deps.scope();

    if (scope === null || scope.home === "") return null;

    return { ...scope, home: canonicalHomeKey(scope.home) };
  }

  return {
    async readSchedule(): Promise<readonly ScheduleTaskView[] | null> {
      const scope = currentScope();

      if (scope === null) return null;

      return readScheduleOnce(deps, scope);
    },

    async readDream(): Promise<DreamStatusView | null> {
      const scope = currentScope();

      if (scope === null) return null;

      return readDreamOnce(deps, scope);
    },
  };
}
