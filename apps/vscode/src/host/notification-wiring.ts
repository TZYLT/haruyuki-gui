/**
 * The notification seam: five event sources turned into editor messages, and the
 * two commands a notice can run.
 *
 * ## What is subscribed and what is fed
 *
 * The shell exposes two observable surfaces and two pull-only ones, and this
 * module treats each according to what exists on the other side:
 *
 *   approvals   `WorkspaceStatusFacts` reports a change and hands back a
 *               snapshot, so {@link NotificationWiring.followApprovals}
 *               subscribes and reads once at attach time. The current pending
 *               set is news on attachment: a request that is already waiting
 *               still needs an answer.
 *   engine      `CoreHost` reports every status snapshot to a subscriber, so
 *               {@link NotificationWiring.followEngine} subscribes. It reads no
 *               initial value because the host has no status getter, and a
 *               subscription that starts mid-run still sees the transition out
 *               of `ready` that a crash produces.
 *   schedule    The schedule page reads its listing on demand; there is no
 *               always-on feed to subscribe to, and this module deliberately
 *               does not become one. A surface that has just read the tasks
 *               calls {@link NotificationWiring.observeSchedule}. Polling here
 *               would spend an engine request per interval for news that is
 *               already read whenever the page opens.
 *   dream       The dream page reads its status when its direction is asked for,
 *               so the same rule applies: the reader that already has the
 *               status calls {@link NotificationWiring.observeDream}. A
 *               completion the reader is looking at is passed as `visible`, and
 *               then no popup is raised -- the page is already showing it.
 *   update      The manual check command is the only producer, and it runs only
 *               when invoked; nothing in this module creates a timer or a
 *               startup check.
 *
 * ## Why the service, not the port
 *
 * The core's `notify` contract is unchanged, and this shell's core pipe carries
 * no message for it: every notice here exists to offer a command a click can
 * run, and a command id only means something inside the extension host. The
 * service therefore lives in the host and is fed by the sources; a page reads
 * the record set, never the port.
 *
 * ## Why muting still leaves a record
 *
 * A muted family stops the popup, not the fact. The wiring honours the master
 * switch the same way: with notifications turned off, events are recorded and
 * shown nowhere. That is what lets a status item or a sidebar list what happened
 * ({@link notificationSummary}) after the message was suppressed.
 */

import type { ScheduleTaskView } from "@haruyuki/core";
import type { DreamStatusView } from "@haruyuki/ui";

import type { CoreStatusSnapshot } from "../core/ipc.js";
import {
  COMMAND_OPEN_RELEASE_PAGE,
  createMuteReader,
  createNotificationService,
  type NotificationEvent,
  type NotificationKind,
  type NotificationLog,
  type NotificationRecord,
  type NotificationService,
  type NotificationTranslate,
  type NotificationWindowLike,
} from "./notifications.js";
import {
  createNotificationSources,
  type DreamNotificationScope,
  type NotificationSources,
} from "./notification-sources.js";
import {
  COMMAND_CHECK_FOR_UPDATES,
  createOpenReleasePageHandler,
  createUpdateCheckCommand,
  type UpdateCheckResult,
  type UpdateFetch,
} from "./update-check-command.js";
import type { WorkspaceFactsSnapshot } from "./workspace-status-facts.js";

/**
 * The contributed setting that gates delivery.
 *
 * Read through the same configuration lookup as the mute keys. Absent means on:
 * a build that cannot read the setting is not a user who turned notifications
 * off, and the per-family keys remain the way to mute one event.
 */
export const NOTIFICATIONS_ENABLED_KEY = "haruyuki.notifications.enabled";

/** One status subscriber, as {@link CoreHost.onStatus} provides it. */
export interface EngineStatusSource {
  /** @returns an unsubscribe function */
  onStatus(listener: (snapshot: CoreStatusSnapshot) => void): () => void;
}

/** One facts subscriber, as `WorkspaceStatusFacts` provides it. */
export interface WorkspaceFactsSource {
  /** The four facts for the scope the surface is on. */
  facts(): WorkspaceFactsSnapshot;
  /** @returns an unsubscribe function */
  onFactsChanged(listener: () => void): () => void;
}

/** What the dream reader knows about the page it just read the status for. */
export interface DreamObservation {
  /**
   * The user is looking at the dream page for this conversation right now.
   *
   * A completion already on screen is not news, so no message is raised. The
   * reading is still handed to the source -- the run is remembered as seen, so
   * the same completion is not announced when the page is left.
   */
  readonly visible?: boolean;
}

/** One command handler, as `registerCommand` takes it. */
export type NotificationCommandHandler = (argument?: unknown) => unknown;

/** One registration, narrowed to what a subscription list needs to release it. */
export interface NotificationCommandRegistration {
  dispose(): void;
}

/** Everything the wiring needs from the activation. */
export interface NotificationWiringOptions {
  /** The editor's message surface. */
  readonly window: NotificationWindowLike;
  /** The editor's `env.openExternal`, bound to `vscode.Uri.parse` by the caller. */
  readonly openExternal: (url: string) => PromiseLike<boolean>;
  /** The installed version at the moment the command runs. */
  readonly currentVersion: () => string;
  /** The editor's `registerCommand`, bound by the activation. */
  readonly register: (
    command: string,
    handler: NotificationCommandHandler,
  ) => NotificationCommandRegistration;
  /** Reads one contributed setting; absent means nothing is muted and delivery is on. */
  readonly readSetting?: (key: string, fallback: boolean) => boolean;
  /**
   * The shell's catalogue translator, when it has one.
   *
   * Absent means every notice resolves from the notification module's English
   * table, which is what a plain `node` test gets.
   */
  readonly translate?: NotificationTranslate;
  /** The editor's `commands.executeCommand`, for the buttons a notice offers. */
  readonly executeCommand?: (
    command: string,
    args: readonly unknown[],
  ) => void | PromiseLike<unknown>;
  /** The clock the merge window is measured against. Defaults to `Date.now`. */
  readonly now?: () => number;
  /** Override of the merge window; production leaves it out. */
  readonly mergeWindowMs?: number;
  /** The update transport; production leaves it out so `fetch` is used. */
  readonly fetch?: UpdateFetch;
  /** The update budget; production leaves it out. */
  readonly timeoutMs?: number;
  readonly log?: NotificationLog;
}

/** The handle the composition root keeps. */
export interface NotificationWiring {
  /** The service, for a surface that needs the record set directly. */
  readonly service: NotificationService;
  /** The five sources, for a caller that wants to observe one reading itself. */
  readonly sources: NotificationSources;
  /** Feed one approvals reading. */
  observeApprovals(snapshot: WorkspaceFactsSnapshot): Promise<void>;
  /** Subscribe to the workspace facts; reads once on attach. */
  followApprovals(source: WorkspaceFactsSource): () => void;
  /** Feed one schedule listing. */
  observeSchedule(tasks: readonly ScheduleTaskView[]): Promise<void>;
  /** Feed one dream status reading. */
  observeDream(
    status: DreamStatusView | null,
    scope: DreamNotificationScope,
    observation?: DreamObservation,
  ): Promise<void>;
  /** Feed one core status snapshot. */
  observeEngine(snapshot: CoreStatusSnapshot | undefined): Promise<void>;
  /**
   * Record that another shell took this window's home over.
   *
   * A distinct notice rather than a second detail on the disconnect one: the
   * buttons differ, and a reader whose window is disconnected because somebody
   * else holds the directory must not be offered "Reconnect", which the other
   * shell's claim would refuse again.
   *
   * @param detail the takeover's own sentence, when the caller has one
   */
  observeHomeTakenOver(detail?: string): Promise<void>;
  /** Subscribe to the core host's status reports. */
  followEngine(source: EngineStatusSource): () => void;
  /** Run the manual update check the command owns. */
  checkForUpdates(): Promise<UpdateCheckResult>;
  /** Every record, newest first, muted and suppressed ones included. */
  snapshot(): readonly NotificationRecord[];
  /** Observe record changes; returns an idempotent unsubscribe. */
  subscribe(listener: () => void): () => void;
  /** Release every registration and subscription. Idempotent. */
  dispose(): void;
}

/**
 * The line a status item or a sidebar row draws for the record set.
 *
 * One function rather than one copy per surface: the number of records, the
 * newest sentence and whether any of them was suppressed are the same facts
 * wherever they are drawn. `null` means there is nothing to report, which is
 * also what a surface draws before any event happened.
 *
 * @param records the {@link NotificationWiring.snapshot} reading
 * @returns the text and detail, or null when nothing is recorded
 */
export function notificationSummary(
  records: readonly NotificationRecord[],
): { readonly text: string; readonly detail: string } | null {
  const newest = records[0];

  if (newest === undefined) return null;

  const muted = records.filter((record) => record.muted).length;
  const text = `Haruyuki (${String(records.length)})`;
  const detail = muted === 0 ? newest.message : `${newest.message} (${String(muted)} muted)`;

  return { text, detail };
}

/**
 * Compose the service, the sources and the two commands for one activation.
 *
 * Registration happens here and nowhere else, so a build that never calls this
 * function has neither command; nothing is subscribed until a caller attaches a
 * surface, and no timer is created at any point.
 *
 * @param options the editor surfaces, the settings lookup and the transport
 * @returns the handle the composition root keeps
 */
export function createNotificationWiring(options: NotificationWiringOptions): NotificationWiring {
  const log = options.log ?? ((): void => undefined);
  const readSetting = options.readSetting;

  /** The per-family mute answer, or "nothing is muted" when no lookup was given. */
  const mutedBySetting = readSetting === undefined ? () => false : createMuteReader(readSetting);

  /** The master switch. Absent means delivery is on; see the setting constant. */
  const enabled =
    readSetting === undefined ? () => true : () => readSetting(NOTIFICATIONS_ENABLED_KEY, true);

  const service = createNotificationService({
    window: options.window,
    // The master switch suppresses exactly the way a mute key does: recorded,
    // not shown. Two spellings of one rule would let a page see a record marked
    // neither muted nor delivered.
    isMuted: (kind: NotificationKind) => !enabled() || mutedBySetting(kind),
    ...(options.executeCommand === undefined ? {} : { executeCommand: options.executeCommand }),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.mergeWindowMs === undefined ? {} : { mergeWindowMs: options.mergeWindowMs }),
    ...(options.translate === undefined ? {} : { translate: options.translate }),
    log,
  });

  const sources = createNotificationSources();
  const releases = new Set<() => void>();
  let disposed = false;

  /** Remember one unsubscribe so {@link NotificationWiring.dispose} can run it. */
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

  /** Raise the events one reading produced, in the order the source reported them. */
  async function raise(events: readonly NotificationEvent[]): Promise<void> {
    // A disposed wiring has no window to show anything in; a reading that
    // arrives from a late answer is dropped instead of thrown at a dead API.
    if (disposed) return;

    for (const event of events) await service.notify(event);
  }

  const updateCommand = createUpdateCheckCommand({
    source: sources.update,
    notify: (event) => service.notify(event),
    window: options.window,
    current: options.currentVersion,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    log,
  });

  const openReleasePage = createOpenReleasePageHandler({
    openExternal: options.openExternal,
    window: options.window,
    log,
  });

  const registrations: NotificationCommandRegistration[] = [
    options.register(COMMAND_CHECK_FOR_UPDATES, () => updateCommand.run()),
    options.register(COMMAND_OPEN_RELEASE_PAGE, (argument) => openReleasePage(argument)),
  ];

  /** Feed one approvals reading. */
  async function observeApprovals(snapshot: WorkspaceFactsSnapshot): Promise<void> {
    await raise(sources.approvals.observe(snapshot));
  }

  /** Feed one core status snapshot. */
  async function observeEngine(snapshot: CoreStatusSnapshot | undefined): Promise<void> {
    await raise(sources.engine.observe(snapshot));
  }

  return {
    service,
    sources,
    observeApprovals,

    followApprovals(source: WorkspaceFactsSource): () => void {
      const feed = (): void => {
        void observeApprovals(source.facts());
      };

      const stop = track(source.onFactsChanged(feed));

      // Read once: a request that is already waiting when the wiring attaches
      // still needs an answer, and the source remembers what it announced.
      feed();

      return stop;
    },

    async observeSchedule(tasks: readonly ScheduleTaskView[]): Promise<void> {
      await raise(sources.schedule.observe(tasks));
    },

    async observeDream(
      status: DreamStatusView | null,
      scope: DreamNotificationScope,
      observation: DreamObservation = {},
    ): Promise<void> {
      const events = sources.dream.observe(status, scope);

      // A completion the reader is already looking at is not announced; the
      // source has still recorded the run as seen, so leaving the page later
      // does not raise a message for a run that was on screen.
      if (observation.visible === true) return;

      await raise(events);
    },

    observeEngine,

    async observeHomeTakenOver(detail?: string): Promise<void> {
      await raise([
        {
          kind: "engineUnavailable",
          failure: "disconnected",
          takenOver: true,
          ...(detail === undefined ? {} : { detail }),
        },
      ]);
    },

    followEngine(source: EngineStatusSource): () => void {
      return track(
        source.onStatus((snapshot) => {
          void observeEngine(snapshot);
        }),
      );
    },

    checkForUpdates(): Promise<UpdateCheckResult> {
      return updateCommand.run();
    },

    snapshot(): readonly NotificationRecord[] {
      return service.snapshot();
    },

    subscribe(listener: () => void): () => void {
      return service.subscribe(listener);
    },

    dispose(): void {
      if (disposed) return;

      disposed = true;

      for (const registration of registrations) registration.dispose();

      for (const release of [...releases]) release();

      releases.clear();
    },
  };
}
