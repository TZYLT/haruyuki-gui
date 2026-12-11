/**
 * The read-only adapters that turn what this shell already holds into
 * notification events.
 *
 * Five sources, one per event family, and no sixth: a context percentage or a
 * queue count moving is ordinary activity, not news, so nothing here reads those
 * facts even though the snapshot it is handed also carries them. A source only
 * translates a reading it is given -- it subscribes to nothing, starts no timer,
 * issues no request and writes no store. That is what keeps a notification tied
 * to an event a surface already observed instead of a second, disagreeing poll.
 *
 * What each source is fed from:
 *
 *   approvals   The approvals fact of `workspace-status-facts.ts` (its pending
 *               rows), so the notice names the conversation the request belongs
 *               to and a burst in one conversation is one event with its count.
 *   schedule    Task views from the engine's schedule listing and single-task
 *               read: the last run's recorded outcome, emitted only when a
 *               `failed` or `skipped` run is new. A read that repeats the same
 *               run emits nothing.
 *   dream       The dream status reading the page's status direction asks for:
 *               the newest finished run whose status is an engine-reported
 *               `completed`.
 *   engine      The `core-host` phase: a transition into `failed` caused by a
 *               crash or by an engine that went away, never a refused start.
 *   update      The result of the shell's manual update check, the same shape the
 *               desktop about window consumes. Nothing here checks on its own:
 *               an automatic check would spend the release API's quota on every
 *               launch for an answer nobody asked for.
 *
 * Each source keeps only the identities it has already announced, so the same
 * pending request, run or phase is not announced twice. Those sets are capped
 * because a long session can outlive their usefulness; dropping one only means
 * a still-current event could be announced again after the cap is crossed, never
 * that an event is lost.
 */

import type { ScheduleTaskView } from "@haruyuki/core";
import type { DreamStatusView } from "@haruyuki/ui";

import type { CoreStatusSnapshot, RuntimePhase } from "../core/ipc.js";
import type { NotificationEvent } from "./notifications.js";
import type { WorkspaceFactsSnapshot } from "./workspace-status-facts.js";

/** How many announced identities one source remembers before it starts over. */
const MAX_REMEMBERED = 500;

/** One source: a reading in, the events that reading newly proved out. */
export interface ApprovalNotificationSource {
  /** Only the approvals fact is read; the other three facts are ignored. */
  observe(snapshot: WorkspaceFactsSnapshot): readonly NotificationEvent[];
}

/** One task's failing or skipped run, as the schedule view records it. */
export interface ScheduleNotificationSource {
  observe(tasks: readonly ScheduleTaskView[]): readonly NotificationEvent[];
}

/** The pair a dream completion needs to offer "open conversation". */
export interface DreamNotificationScope {
  readonly agentId: string | null;
  readonly conversationId: string | null;
}

/** The newest finished dream run, when it is an engine-reported completion. */
export interface DreamNotificationSource {
  observe(
    status: DreamStatusView | null,
    scope: DreamNotificationScope,
  ): readonly NotificationEvent[];
}

/** The hosted runtime's phase, as the core reports it. */
export interface EngineNotificationSource {
  observe(snapshot: CoreStatusSnapshot | undefined): readonly NotificationEvent[];
}

/**
 * The result of one user-requested update check.
 *
 * Structurally the desktop check's result union, restricted to what a notice
 * reads. The field set is the contract: a check that has not concluded yet is
 * `checking`, and a failure keeps its reason apart so this module never reports
 * "up to date" for a request that did not arrive.
 */
export type ManualUpdateCheckResult =
  | { readonly state: "checking" }
  | {
      readonly state: "available";
      readonly current: string;
      readonly latest: string;
      readonly pageUrl: string;
    }
  | { readonly state: "up-to-date"; readonly current: string }
  | {
      readonly state: "failed";
      readonly reason: string;
      /**
       * Transport text, when the check produced one.
       *
       * Kept apart from `reason`: the reason selects the sentence shown, while
       * this is the raw detail a diagnostic line carries. A notice never reads
       * it, which is why the field is optional here.
       */
      readonly detail?: string;
    };

/** The available release, when it is one this shell has not announced yet. */
export interface UpdateNotificationSource {
  observe(result: ManualUpdateCheckResult): readonly NotificationEvent[];
}

/**
 * The five adapters, built once per activation.
 *
 * One object rather than five imports so a composition root wires one handle and
 * cannot accidentally build two trackers for one source: the tracking is what
 * keeps a repeated reading from becoming a repeated popup.
 */
export interface NotificationSources {
  readonly approvals: ApprovalNotificationSource;
  readonly schedule: ScheduleNotificationSource;
  readonly dream: DreamNotificationSource;
  readonly engine: EngineNotificationSource;
  readonly update: UpdateNotificationSource;
}

/** Approvals in one conversation, as one event with the pending total. */
interface ApprovalGroup {
  agentId: string;
  count: number;
  fresh: number;
}

/**
 * The approvals source.
 *
 * A conversation gets one notice per observation, carrying the number of requests
 * still waiting there rather than only the new ones: the message is what the
 * reader answers, and "3 waiting" after a fourth arrives is the useful figure.
 * Rows that are no longer pending are forgotten, which is also how a decided
 * request stops counting.
 */
export function createApprovalNotificationSource(): ApprovalNotificationSource {
  /** Request ids already announced in this session. */
  let announced = new Set<string>();

  return {
    observe(snapshot: WorkspaceFactsSnapshot): readonly NotificationEvent[] {
      if (snapshot.approvals.state !== "known") return [];

      const groups = new Map<string, ApprovalGroup>();
      const pending = new Set<string>();

      for (const row of snapshot.approvals.value.requests) {
        if (row.state !== "pending") continue;

        pending.add(row.requestId);

        const group = groups.get(row.conversationId) ?? {
          agentId: row.agentId,
          count: 0,
          fresh: 0,
        };

        group.count += 1;
        if (!announced.has(row.requestId)) group.fresh += 1;

        groups.set(row.conversationId, group);
      }

      // Remember exactly what is pending now: a decided request leaves the set,
      // so the cap below measures live conversations rather than history.
      announced = pending;

      const events: NotificationEvent[] = [];

      for (const [conversationId, group] of groups) {
        if (group.fresh === 0) continue;

        events.push({
          kind: "approvalPending",
          agentId: group.agentId,
          conversationId,
          count: group.count,
        });
      }

      return events;
    },
  };
}

/**
 * The schedule source.
 *
 * The run stamp is every field the engine writes when a run ends, so two failures
 * of the same task are told apart while a second read of one failure is not. A
 * task paused after repeated failures therefore stops announcing: the recorded
 * run is the same one, and the pause itself is the schedule page's news.
 */
export function createScheduleNotificationSource(): ScheduleNotificationSource {
  const announced = new Set<string>();

  /** @param view one task @returns the outcome worth a notice, or null */
  function outcomeOf(view: ScheduleTaskView): "failed" | "skipped" | null {
    if (view.lastOutcome === "failed" || view.lastOutcome === "skipped") return view.lastOutcome;
    if (view.lastRunOutcome === "failed" || view.lastRunOutcome === "skipped") {
      return view.lastRunOutcome;
    }

    return null;
  }

  return {
    observe(tasks: readonly ScheduleTaskView[]): readonly NotificationEvent[] {
      const events: NotificationEvent[] = [];

      for (const task of tasks) {
        const outcome = outcomeOf(task);

        if (outcome === null) continue;

        const stamp = task.lastRunAt ?? task.lastFiredAt ?? task.lastMissedAt ?? "";
        const identity = `${task.id}\u0000${stamp}\u0000${outcome}`;

        if (announced.has(identity)) continue;

        if (announced.size >= MAX_REMEMBERED) announced.clear();
        announced.add(identity);

        events.push({
          kind: "scheduleRunFailed",
          taskId: task.id,
          taskName: task.name,
          outcome,
          reason: task.lastRunReasonV2 ?? task.lastRunReason ?? task.lastRunError,
        });
      }

      return events;
    },
  };
}

/**
 * The dream source.
 *
 * Only the newest finished run is read, and only its engine-reported
 * `completed` status: a failed run is the dream page's own subject, and a run
 * with no ending yet is not a completion. A completion whose scope is not known
 * is not announced -- the notice's only action is "open conversation", and a
 * completion without one would be a popup with nothing to click.
 */
export function createDreamNotificationSource(): DreamNotificationSource {
  const announced = new Set<string>();

  return {
    observe(
      status: DreamStatusView | null,
      scope: DreamNotificationScope,
    ): readonly NotificationEvent[] {
      const lastRun = status?.lastRun ?? null;

      if (lastRun === null || lastRun.status !== "completed") return [];
      if (scope.agentId === null || scope.conversationId === null) return [];
      if (announced.has(lastRun.runId)) return [];

      if (announced.size >= MAX_REMEMBERED) announced.clear();
      announced.add(lastRun.runId);

      return [
        {
          kind: "dreamCompleted",
          agentId: scope.agentId,
          conversationId: scope.conversationId,
          runId: lastRun.runId,
        },
      ];
    },
  };
}

/**
 * The engine source.
 *
 * A transition into `failed` is the event; repeating the same phase is the same
 * event, and a start that failed for a reason the panel already explains (no
 * engine found, an untested build, a refused directory) is left to that
 * explanation rather than turned into a popup nobody can act on. Returning to a
 * live phase re-arms the source, so a second crash later is announced again.
 */
export function createEngineNotificationSource(): EngineNotificationSource {
  let previous: RuntimePhase | null = null;

  return {
    observe(snapshot: CoreStatusSnapshot | undefined): readonly NotificationEvent[] {
      if (snapshot === undefined) return [];
      if (snapshot.phase === previous) return [];

      previous = snapshot.phase;

      if (snapshot.phase !== "failed") return [];

      const failure = snapshot.failure;
      const kind = failure?.kind;

      if (kind !== undefined && kind !== "crash" && kind !== "engine-lost") return [];

      return [
        {
          kind: "engineUnavailable",
          failure: kind === "engine-lost" ? "disconnected" : "crash",
          ...(failure === undefined ? {} : { detail: failure.detail }),
        },
      ];
    },
  };
}

/**
 * The update source.
 *
 * It is handed the answer of a check the user asked for, so the only thing it can
 * do is announce a release once: the same version checked twice is the same news.
 * `checking`, `up-to-date` and every failure reason produce nothing -- a
 * notification that fired for a check that did not conclude would teach the user
 * to distrust the button.
 */
export function createUpdateNotificationSource(): UpdateNotificationSource {
  /** The newest release this session has already announced. */
  let announced: string | null = null;

  return {
    observe(result: ManualUpdateCheckResult): readonly NotificationEvent[] {
      if (result.state !== "available") return [];
      if (announced === result.latest) return [];

      announced = result.latest;

      return [
        {
          kind: "updateAvailable",
          current: result.current,
          latest: result.latest,
          pageUrl: result.pageUrl,
        },
      ];
    },
  };
}

/**
 * Build the five adapters for one activation.
 *
 * @returns the sources the composition root feeds from the surfaces it already has
 */
export function createNotificationSources(): NotificationSources {
  return {
    approvals: createApprovalNotificationSource(),
    schedule: createScheduleNotificationSource(),
    dream: createDreamNotificationSource(),
    engine: createEngineNotificationSource(),
    update: createUpdateNotificationSource(),
  };
}
