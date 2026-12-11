/**
 * The notification half of one activation.
 *
 * ## What this composes
 *
 * `./notification-wiring.ts` states the seam: the service, the five event
 * sources, the two commands a notice can run, and the two pull-only feeds. What
 * it deliberately does not own is the editor: the window, the command registry,
 * the setting lookup, the external opener and the status item. This module binds
 * those once, in the one place the composition root calls, so `extension.ts`
 * does not grow a second half made of notification plumbing.
 *
 * ## What is subscribed, and when
 *
 * Nothing is followed until something asks: `followApprovals` and `followEngine`
 * are explicit calls, so a window that never opens a workspace has no approval
 * subscription and a child that never started has no status subscription. The
 * status item's summary is the one exception, and it is only a record-set
 * subscription: it reads what the service already stores and writes nothing.
 *
 * ## Why the summary is drawn once at attach time
 *
 * A record set is not news on attachment, but the item may already be showing a
 * summary from a previous wiring (a reloaded window, a test). Drawing once means
 * "nothing recorded" clears that line instead of leaving a stale count behind.
 *
 * ## Why the engine subscription is replaceable
 *
 * A home adoption or a reconnect starts a second child, and each child reports
 * its own status. The previous subscription is released before the new one is
 * taken so one crash is one event, with no timer and no polling anywhere.
 */

import type { ScheduleTaskView } from "@haruyuki/core";
import type { DreamStatusView } from "@haruyuki/ui";

import {
  createNotificationWiring,
  notificationSummary,
  type DreamObservation,
  type EngineStatusSource,
  type NotificationCommandHandler,
  type NotificationCommandRegistration,
  type NotificationWiring,
  type NotificationWiringOptions,
  type WorkspaceFactsSource,
} from "./notification-wiring.js";
import type { NotificationLog, NotificationWindowLike } from "./notifications.js";
import {
  createNotificationPoll,
  type NotificationPoll,
  type PollTimer,
} from "./notification-poll.js";

/** One status item's line, as `notificationSummary` renders it. */
export type NotificationSummaryLine = NonNullable<ReturnType<typeof notificationSummary>>;

/** The scope a dream completion is reported under. */
export interface NotificationDreamScope {
  readonly agentId: string | null;
  readonly conversationId: string | null;
}

/**
 * The two background readings, as the composition root can perform them.
 *
 * Read functions rather than results: the poller decides when to read, and the
 * entry decides how -- through the workspace runtime and the panel host, which
 * this module cannot reach.
 */
export interface NotificationPollReads {
  /** Read the schedule listing the window is watching, or `null` when it cannot. */
  readonly readSchedule: () => Promise<readonly ScheduleTaskView[] | null>;
  /** Read the dream status for the pair in front, or `null` when it cannot. */
  readonly readDream: () => Promise<DreamStatusView | null>;
  /** The pair the dream reading belongs to, or `null` before the window has one. */
  readonly dreamScope: () => NotificationDreamScope | null;
  /** Whether the dream page for that pair is on screen right now. */
  readonly dreamVisible: () => boolean;
  /** Timer seam, for a test that advances the interval by hand. */
  readonly timer?: PollTimer;
  /** Override of the polling interval. */
  readonly intervalMs?: number;
}

/** What the activation hands this module: the editor, bound by the entry. */
export interface NotificationActivationOptions {
  /** The editor's message surface. */
  readonly window: NotificationWindowLike;
  /** The editor's `env.openExternal`, bound to `vscode.Uri.parse` by the entry. */
  readonly openExternal: (url: string) => PromiseLike<boolean>;
  /** The installed version at the moment a check runs. */
  readonly currentVersion: () => string;
  /** The editor's `registerCommand`, bound by the entry. */
  readonly register: (
    command: string,
    handler: NotificationCommandHandler,
  ) => NotificationCommandRegistration;
  /** Reads one contributed setting; absent means nothing is muted and delivery is on. */
  readonly readSetting?: NotificationWiringOptions["readSetting"];
  /**
   * The shell's catalogue translator, when it has one.
   *
   * Absent means a notice resolves from the notification module's English
   * defaults; the entry passes the catalogue's translator so a translated
   * editor gets translated notices.
   */
  readonly translate?: NotificationWiringOptions["translate"];
  /** The editor's `commands.executeCommand`, for a notice's buttons. */
  readonly executeCommand?: NotificationWiringOptions["executeCommand"];
  /**
   * Draw the record-set summary on a status surface.
   *
   * Called once on attach and after every record change. Absent means this build
   * has no status item to write.
   */
  readonly publishSummary?: (summary: NotificationSummaryLine | null) => void;
  /** Diagnostic sink: codes and counts, never a payload. */
  readonly log?: NotificationLog;
}

/** The handle the composition root keeps. */
export interface NotificationActivation {
  /** The wiring, for a surface that wants a record or the sources directly. */
  readonly wiring: NotificationWiring;
  /** Feed one schedule listing a page just read. */
  observeSchedule(tasks: readonly ScheduleTaskView[]): void;
  /** Feed one dream status reading a page just read, and whether it is on screen. */
  observeDream(
    status: DreamStatusView | null,
    scope: NotificationDreamScope,
    visible: boolean,
  ): void;
  /** Subscribe to the workspace facts; reads once on attach. */
  followApprovals(source: WorkspaceFactsSource): void;
  /** Subscribe to one child's status reports, replacing the previous child's. */
  followEngine(source: EngineStatusSource): void;
  /**
   * Begin the background readings that make the schedule and dream notices
   * independent of their pages.
   *
   * The poller is owned here rather than by the entry so `dispose` releases its
   * interval with every other subscription; the reads and the visibility answer
   * stay the caller's, because only the composition root can reach the engine and
   * the panel.
   *
   * @param reads the two readings and the visibility answer
   */
  startPolling(reads: NotificationPollReads): void;
  /** Record that another shell took this window's engine home over. */
  observeHomeTakenOver(detail?: string): void;
  /** Release every subscription and registration. Idempotent. */
  dispose(): void;
}

/**
 * Compose the notification half over the editor surfaces the entry binds.
 *
 * Nothing here starts a check, creates a timer or subscribes to the engine: the
 * two commands are registered, the sources are built, and the caller decides
 * what to follow.
 *
 * @param options the editor surfaces and the status summary sink
 * @returns the handle the composition root keeps and releases
 */
export function createNotificationActivation(
  options: NotificationActivationOptions,
): NotificationActivation {
  const wiring = createNotificationWiring({
    window: options.window,
    openExternal: options.openExternal,
    currentVersion: options.currentVersion,
    register: options.register,
    ...(options.readSetting === undefined ? {} : { readSetting: options.readSetting }),
    ...(options.translate === undefined ? {} : { translate: options.translate }),
    ...(options.executeCommand === undefined ? {} : { executeCommand: options.executeCommand }),
    ...(options.log === undefined ? {} : { log: options.log }),
  });

  const releases = new Set<() => void>();
  let engine: (() => void) | null = null;
  /** The background poller, once a caller has asked for one. */
  let poll: NotificationPoll | null = null;
  let disposed = false;

  /** Remember one unsubscribe so {@link NotificationActivation.dispose} runs it. */
  function track(release: () => void): () => void {
    let live = true;

    const stop = (): void => {
      if (!live) return;

      live = false;
      releases.delete(stop);
      release();
    };

    if (disposed) {
      release();

      return (): void => undefined;
    }

    releases.add(stop);

    return stop;
  }

  // The record set is the status item's subject. Subscribed before the first
  // draw so a change that lands during it is not missed.
  if (options.publishSummary !== undefined) {
    const draw = (): void => {
      options.publishSummary?.(notificationSummary(wiring.snapshot()));
    };

    track(wiring.subscribe(draw));
    draw();
  }

  // The two feeds are defined once, outside the returned object, so the poller
  // and the page-facing methods reach exactly the same behaviour: an object
  // method reached through `this` would break the moment a caller destructures
  // the handle, and the poller would then feed nothing at all.
  const feedSchedule = (tasks: readonly ScheduleTaskView[]): void => {
    if (disposed) return;

    void wiring.observeSchedule(tasks);
  };

  const feedDream = (
    status: DreamStatusView | null,
    scope: NotificationDreamScope,
    visible: boolean,
  ): void => {
    if (disposed) return;

    // The wiring records the run either way and only suppresses the message:
    // a completion the reader is looking at is not news, but it is a fact.
    const observation: DreamObservation = { visible };

    void wiring.observeDream(status, scope, observation);
  };

  return {
    wiring,

    observeSchedule: feedSchedule,

    observeDream: feedDream,

    followApprovals(source: WorkspaceFactsSource): void {
      if (disposed) return;

      track(wiring.followApprovals(source));
    },

    followEngine(source: EngineStatusSource): void {
      if (disposed) return;

      // A replaced child's subscription is released first: a home adoption starts
      // a second child, and two listeners would turn one crash into two notices.
      engine?.();

      engine = track(wiring.followEngine(source));
    },

    startPolling(reads: NotificationPollReads): void {
      if (disposed || poll !== null) return;

      // The poller feeds the same two entry points a page feeds, so the source's
      // identity tracking sees one stream: a run the page just announced is not
      // announced again by the next tick.
      const started = createNotificationPoll({
        readSchedule: reads.readSchedule,
        readDream: reads.readDream,
        dreamScope: reads.dreamScope,
        dreamVisible: reads.dreamVisible,
        observeSchedule: feedSchedule,
        observeDream: feedDream,
        ...(reads.timer === undefined ? {} : { timer: reads.timer }),
        ...(reads.intervalMs === undefined ? {} : { intervalMs: reads.intervalMs }),
        ...(options.log === undefined ? {} : { log: options.log }),
      });

      poll = started;
      track(() => started.stop());

      if (!disposed) started.start();
    },

    observeHomeTakenOver(detail?: string): void {
      if (disposed) return;

      void wiring.observeHomeTakenOver(detail);
    },

    dispose(): void {
      if (disposed) return;

      disposed = true;
      engine = null;

      for (const release of [...releases]) release();

      releases.clear();
      wiring.dispose();
    },
  };
}
