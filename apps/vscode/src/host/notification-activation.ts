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

/** One status item's line, as `notificationSummary` renders it. */
export type NotificationSummaryLine = NonNullable<ReturnType<typeof notificationSummary>>;

/** The scope a dream completion is reported under. */
export interface NotificationDreamScope {
  readonly agentId: string | null;
  readonly conversationId: string | null;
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
    ...(options.executeCommand === undefined ? {} : { executeCommand: options.executeCommand }),
    ...(options.log === undefined ? {} : { log: options.log }),
  });

  const releases = new Set<() => void>();
  let engine: (() => void) | null = null;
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

  return {
    wiring,

    observeSchedule(tasks: readonly ScheduleTaskView[]): void {
      if (disposed) return;

      void wiring.observeSchedule(tasks);
    },

    observeDream(
      status: DreamStatusView | null,
      scope: NotificationDreamScope,
      visible: boolean,
    ): void {
      if (disposed) return;

      // The wiring records the run either way and only suppresses the message:
      // a completion the reader is looking at is not news, but it is a fact.
      const observation: DreamObservation = { visible };

      void wiring.observeDream(status, scope, observation);
    },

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
