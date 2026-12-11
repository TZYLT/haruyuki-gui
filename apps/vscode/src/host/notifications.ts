/**
 * The extension host's notifications: a native editor message with a direct
 * action, a short merge window per target, and a per-event mute switch.
 *
 * Native messages rather than an OS notification: the editor owns the user's
 * attention and its message API carries buttons, so a click comes back without a
 * second window or a permission prompt. Every plan names at least one action, and
 * that action is a command this shell registers -- except opening the release
 * page, whose id is declared here and contributed with the command that serves it.
 *
 * The merge window: a burst of the same event aimed at the same target must not
 * open a message per occurrence. The first occurrence shows; later ones inside the
 * window fold into the record and raise its counter; the next one after the window
 * shows again. Ordinary numeric movement (a context percentage, a queue count) is
 * not an event at all, so the sources never emit one.
 *
 * Muting keeps the record: `haruyuki.notifications.<event>` suppresses the popup,
 * not the fact. A muted event still lands in {@link NotificationService.snapshot},
 * so a status bar or page can report it. An unset or non-boolean value means not
 * muted, which is the manifest default.
 *
 * Everything the editor owns is injected -- the two message calls, the command
 * runner, the mute reader and the clock -- so this module runs in a plain node
 * process and its rules are testable without an editor.
 */

import {
  COMMAND_OPEN_CONVERSATION,
  COMMAND_OPEN_LOGS,
  COMMAND_OPEN_SCHEDULE,
  COMMAND_RECONNECT,
} from "../shared/channels.js";
import { COMMAND_TAKE_OVER_HOME } from "./home-takeover-command.js";

/** The five event families the service knows. Each has its own mute key. */
export const NOTIFICATION_KINDS = [
  "approvalPending",
  "scheduleRunFailed",
  "dreamCompleted",
  "engineUnavailable",
  "updateAvailable",
] as const;

/** One event family. */
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** Prefix of every mute key; the event family is appended. */
export const NOTIFICATION_MUTE_PREFIX = "haruyuki.notifications.";

/**
 * Command that opens the release page.
 *
 * Declared here because the page is a notification destination this file owns;
 * the manifest contribution and the handler belong with the other commands, and a
 * build without them reports the click as a refused command rather than claiming
 * a page was opened.
 */
export const COMMAND_OPEN_RELEASE_PAGE = "haruyuki.openReleasePage";

/** How long one target stays merged, in milliseconds. */
export const DEFAULT_MERGE_WINDOW_MS = 30_000;

/** @param kind an event family @returns its contributed mute key */
export function muteKeyFor(kind: NotificationKind): string {
  return `${NOTIFICATION_MUTE_PREFIX}${kind}`;
}

/** One notification a source produced. */
export type NotificationEvent =
  | {
      readonly kind: "approvalPending";
      readonly agentId: string;
      readonly conversationId: string;
      /** How many requests wait in that conversation now, not only new ones. */
      readonly count: number;
    }
  | {
      readonly kind: "scheduleRunFailed";
      readonly taskId: string;
      readonly taskName: string;
      readonly outcome: "failed" | "skipped";
      readonly reason: string | null;
    }
  | {
      readonly kind: "dreamCompleted";
      readonly agentId: string;
      readonly conversationId: string;
      readonly runId: string;
    }
  | {
      readonly kind: "engineUnavailable";
      readonly failure: "crash" | "disconnected";
      readonly detail?: string;
      /**
       * Whether another shell took this window's engine home.
       *
       * A taken-over window is disconnected, but its answer is the takeover, not
       * a retry: the other shell still holds the directory, so "Reconnect" would
       * start a second engine the claim refuses again.
       */
      readonly takenOver?: boolean;
    }
  | {
      readonly kind: "updateAvailable";
      readonly current: string;
      readonly latest: string;
      readonly pageUrl: string;
    };

/** One button a message shows. */
export interface NotificationAction {
  /** The label the user clicks; it is also what the message call returns. */
  readonly label: string;
  /** The command a click runs. */
  readonly command: string;
  /** Arguments passed to that command. */
  readonly args: readonly unknown[];
}

/**
 * The catalogue keys these notices are drawn from.
 *
 * The sentences live in the shared catalogue (`common.notifications.*`), the
 * same place every other surface's copy lives, so a locale that translates one
 * notice translates this one too. The module keeps an English default for each
 * key: a catalogue that has not landed a key yet must not blank a working
 * notice, and a plain `node` test has no catalogue at all.
 */
export type NotificationKey =
  | "common.notifications.approvalPending"
  | "common.notifications.scheduleRunFailed"
  | "common.notifications.scheduleRunSkipped"
  | "common.notifications.dreamCompleted"
  | "common.notifications.engineDisconnected"
  | "common.notifications.engineCrashed"
  | "common.notifications.updateAvailable"
  | "common.notifications.actionOpenConversation"
  | "common.notifications.actionOpenSchedule"
  | "common.notifications.actionReconnect"
  | "common.notifications.actionOpenLogs"
  | "common.notifications.actionTakeOverHome"
  | "common.notifications.actionOpenRelease";

/**
 * The names this module resolves.
 *
 * Every one of them has a catalogue entry in this build, and the catalogue wins
 * whenever a translator is supplied. The table stays anyway: it is the English
 * fallback a plain `node` test needs, and it is the place a key is registered so
 * one that is added here without a catalogue entry is reported rather than
 * silently rendered as a key.
 */
export const NOTIFICATION_EN: Readonly<Record<NotificationKey, string>> = {
  "common.notifications.approvalPending": "An approval request is waiting for your answer.",
  "common.notifications.scheduleRunFailed": 'Scheduled task "{name}" failed.',
  "common.notifications.scheduleRunSkipped": 'Scheduled task "{name}" was skipped.',
  "common.notifications.dreamCompleted": "A dream run completed.",
  "common.notifications.engineDisconnected": "The Haruyuki engine disconnected.",
  "common.notifications.engineCrashed": "The Haruyuki engine stopped unexpectedly.",
  "common.notifications.updateAvailable":
    "Haruyuki {latest} is available; this build is {current}.",
  "common.notifications.actionOpenConversation": "Open Conversation",
  "common.notifications.actionOpenSchedule": "Open Schedule",
  "common.notifications.actionReconnect": "Reconnect",
  "common.notifications.actionOpenLogs": "View Logs",
  "common.notifications.actionTakeOverHome": "Take over this directory",
  "common.notifications.actionOpenRelease": "Open Release Page",
};

/** The values one sentence's placeholders accept. */
export type NotificationValues = Readonly<Record<string, string | number>>;

/** A `{name}` placeholder, the one form a catalogue sentence may carry. */
const NOTIFICATION_PLACEHOLDER = /\{([A-Za-z][A-Za-z0-9]*)\}/g;

/**
 * Fill the placeholders of one English default.
 *
 * The catalogue's own formatter owns ICU plurals and is used whenever a
 * translator is present. This filler exists for the fallback path only, so a
 * notice shown without a catalogue still names the task or the version instead
 * of printing `{name}` at the reader. A missing value is left as the literal
 * placeholder rather than blanked, which makes a wiring mistake visible instead
 * of producing a sentence with a hole in it.
 *
 * @param template the English default
 * @param values the placeholders it carries, when there are any
 * @returns the sentence with every supplied placeholder replaced
 */
function fillNotificationPlaceholders(template: string, values?: NotificationValues): string {
  if (values === undefined) return template;

  return template.replace(NOTIFICATION_PLACEHOLDER, (placeholder: string, name: string) => {
    const value = values[name];

    return value === undefined ? placeholder : String(value);
  });
}

/**
 * Resolve one key, preferring the injected catalogue translator.
 *
 * @param key the sentence to resolve
 * @param translate the shell's translator, when it has one
 * @param values the placeholders the sentence carries
 * @returns the sentence to show
 */
function notificationSentence(
  key: NotificationKey,
  translate?: NotificationTranslate,
  values?: NotificationValues,
): string {
  return translate?.(key, values) ?? fillNotificationPlaceholders(NOTIFICATION_EN[key], values);
}

/**
 * Resolve one key against the catalogue, or `undefined` when it cannot.
 *
 * Deliberately `undefined` rather than the key: the module's English default is
 * a sentence a reader can act on, while a raw key is not.
 */
export type NotificationTranslate = (
  key: NotificationKey,
  values?: NotificationValues,
) => string | undefined;

/** The message one event turns into. */
export interface NotificationPlan {
  readonly level: "info" | "warn";
  readonly message: string;
  readonly actions: readonly NotificationAction[];
}

/**
 * The one command a conversation notice offers.
 *
 * The home is left to the command's own connection check: a notice may outlive a
 * child start, so a home captured here would name a connection that is gone.
 */
function openConversation(
  agentId: string,
  conversationId: string,
  translate?: NotificationTranslate,
): NotificationAction {
  return {
    label: notificationSentence("common.notifications.actionOpenConversation", translate),
    command: COMMAND_OPEN_CONVERSATION,
    args: [{ agentId, conversationId }],
  };
}

/**
 * Turn one event into the message and its buttons.
 *
 * Pure, so wording, level and every command id can be asserted without an editor.
 * Every arm returns at least one action: a notice whose only button is "dismiss"
 * would name a problem and leave the reader to find the surface.
 *
 * The copy is resolved from the shared catalogue through `translate`, and the
 * module's English table answers a key the catalogue does not carry, so a locale
 * that lands only some of the notices still shows all of them.
 *
 * @param event the event a source reported
 * @param translate the shell's catalogue translator, when it has one
 * @returns what the editor message should say and offer
 */
export function planFor(
  event: NotificationEvent,
  translate?: NotificationTranslate,
): NotificationPlan {
  switch (event.kind) {
    case "approvalPending": {
      // The catalogue's key is an ICU plural and needs the count; the module's
      // English default is a plain sentence, so the fallback picks its own
      // plural branch rather than prefixing a number onto a singular.
      const translated = translate?.("common.notifications.approvalPending", {
        count: event.count,
      });

      return {
        level: "info",
        message:
          translated ??
          (event.count <= 1
            ? "An approval request is waiting for your answer."
            : `${String(event.count)} approval requests are waiting for your answer.`),
        actions: [openConversation(event.agentId, event.conversationId, translate)],
      };
    }

    case "scheduleRunFailed":
      return {
        level: "warn",
        message: notificationSentence(
          event.outcome === "skipped"
            ? "common.notifications.scheduleRunSkipped"
            : "common.notifications.scheduleRunFailed",
          translate,
          { name: event.taskName },
        ),
        actions: [
          {
            label: notificationSentence("common.notifications.actionOpenSchedule", translate),
            command: COMMAND_OPEN_SCHEDULE,
            args: [],
          },
        ],
      };

    case "dreamCompleted":
      return {
        level: "info",
        message: notificationSentence("common.notifications.dreamCompleted", translate),
        actions: [openConversation(event.agentId, event.conversationId, translate)],
      };

    case "engineUnavailable":
      return {
        level: "warn",
        message: notificationSentence(
          event.failure === "disconnected"
            ? "common.notifications.engineDisconnected"
            : "common.notifications.engineCrashed",
          translate,
        ),
        // The status item and the panel carry the failure detail, so the buttons
        // are the two steps a reader can take: recover the connection, or go and
        // read why it went away. A window whose home another shell took over is
        // not offered "reconnect" -- that would retry a start the other shell
        // will refuse again -- so it offers the takeover instead.
        actions:
          event.takenOver === true
            ? [
                {
                  label: notificationSentence("common.notifications.actionTakeOverHome", translate),
                  command: COMMAND_TAKE_OVER_HOME,
                  args: [],
                },
                {
                  label: notificationSentence("common.notifications.actionOpenLogs", translate),
                  command: COMMAND_OPEN_LOGS,
                  args: [],
                },
              ]
            : [
                {
                  label: notificationSentence("common.notifications.actionReconnect", translate),
                  command: COMMAND_RECONNECT,
                  args: [],
                },
                {
                  label: notificationSentence("common.notifications.actionOpenLogs", translate),
                  command: COMMAND_OPEN_LOGS,
                  args: [],
                },
              ],
      };

    case "updateAvailable":
      return {
        level: "info",
        message: notificationSentence("common.notifications.updateAvailable", translate, {
          latest: event.latest,
          current: event.current,
        }),
        actions: [
          {
            label: notificationSentence("common.notifications.actionOpenRelease", translate),
            command: COMMAND_OPEN_RELEASE_PAGE,
            args: [event.pageUrl],
          },
        ],
      };
  }
}

/** One notification record, as a status surface reads it. */
export interface NotificationRecord {
  readonly kind: NotificationKind;
  /** The merge identity: the conversation, the task, the engine or the release. */
  readonly target: string;
  readonly message: string;
  /** How many events folded into this record since it was first recorded. */
  readonly occurrences: number;
  /** The event's own count (pending approvals), when it has one. */
  readonly reportedCount: number | null;
  /** Milliseconds since the epoch of the newest event. */
  readonly lastAt: number;
  /** Milliseconds since the epoch of the last message shown, or null. */
  readonly shownAt: number | null;
  readonly muted: boolean;
}

/** What one `notify` call did. */
export type NotificationDelivery =
  | { readonly shown: true; readonly choice: string | null; readonly command: string | null }
  | {
      readonly shown: false;
      readonly reason: "muted" | "merged" | "failed";
      readonly occurrences: number;
    };

/** The window members this service calls. Satisfied by `vscode.window`. */
export interface NotificationWindowLike {
  showInformationMessage(message: string, ...items: string[]): PromiseLike<string | undefined>;
  showWarningMessage(message: string, ...items: string[]): PromiseLike<string | undefined>;
}

/** Where the mute values come from: the editor's configuration, narrowed. */
export type NotificationMuteReader = (key: string, fallback: boolean) => boolean;

/** Diagnostic sink: codes and counts, never a payload. */
export type NotificationLog = (code: string, detail?: Record<string, unknown>) => void;

/** Everything the service needs from the editor. */
export interface NotificationServiceOptions {
  readonly window: NotificationWindowLike;
  /** `commands.executeCommand`, bound to its own module by the composition root. */
  readonly executeCommand?: (
    command: string,
    args: readonly unknown[],
  ) => void | PromiseLike<unknown>;
  /** Reads one contributed setting. Absent means nothing is muted. */
  readonly isMuted?: (kind: NotificationKind) => boolean;
  /** The clock, for the merge window. Defaults to `Date.now`. */
  readonly now?: () => number;
  /** Override of {@link DEFAULT_MERGE_WINDOW_MS}. */
  readonly mergeWindowMs?: number;
  /**
   * The shell's catalogue translator, when it has one.
   *
   * Absent means every notice resolves from this module's English table, which
   * is what a plain `node` test gets and what a build with no catalogue does.
   */
  readonly translate?: NotificationTranslate;
  readonly log?: NotificationLog;
}

/** The handle the composition root keeps. */
export interface NotificationService {
  /** Raise one notification, or fold it into the open one. */
  notify(event: NotificationEvent): Promise<NotificationDelivery>;
  /** The record for one family, if it has one. */
  latest(kind: NotificationKind): NotificationRecord | null;
  /** Every record, newest first. Muted records are included. */
  snapshot(): readonly NotificationRecord[];
  /** The mute answer currently in effect for one family. */
  isMuted(kind: NotificationKind): boolean;
  /** Observe record changes; returns an idempotent unsubscribe. */
  subscribe(listener: () => void): () => void;
}

/** The identity two events must share to be merged. */
function mergeKeyOf(event: NotificationEvent): string {
  switch (event.kind) {
    case "approvalPending":
      return `${event.kind}:${event.conversationId}`;
    case "scheduleRunFailed":
      return `${event.kind}:${event.taskId}`;
    case "dreamCompleted":
      return `${event.kind}:${event.conversationId}`;
    case "engineUnavailable":
      // A takeover is its own incident: it answers with a different pair of
      // buttons, so folding it into the plain disconnect would leave the reader
      // holding "Reconnect" for a start the other shell refuses again.
      return event.takenOver === true ? `${event.kind}:taken-over` : event.kind;
    case "updateAvailable":
      return event.kind;
  }
}

/** @param event one event @returns its own count, when it reports one */
function countOf(event: NotificationEvent): number | null {
  return event.kind === "approvalPending" ? event.count : null;
}

/** The mutable form kept in the map. */
type TrackedRecord = {
  kind: NotificationKind;
  target: string;
  message: string;
  occurrences: number;
  reportedCount: number | null;
  lastAt: number;
  shownAt: number | null;
  muted: boolean;
};

/** @param tracked the live record @returns the frozen copy a caller reads */
function frozenRecord(tracked: TrackedRecord): NotificationRecord {
  return Object.freeze({ ...tracked });
}

/**
 * Bind the service to the editor's message API.
 *
 * @param options the injected editor answers
 * @returns the service the sources and the composition root share
 */
export function createNotificationService(
  options: NotificationServiceOptions,
): NotificationService {
  const now = options.now ?? Date.now;
  const mergeWindowMs = options.mergeWindowMs ?? DEFAULT_MERGE_WINDOW_MS;
  const log = options.log ?? ((): void => undefined);
  const records = new Map<string, TrackedRecord>();
  const listeners = new Set<() => void>();

  /** The mute answer in effect now; absent means the manifest's "not muted". */
  function muted(kind: NotificationKind): boolean {
    return options.isMuted?.(kind) ?? false;
  }

  /** Tell every status surface the record set moved; one throwing listener is logged. */
  function changed(): void {
    for (const listener of listeners) {
      try {
        listener();
      } catch (error) {
        log("NOTIFICATION_LISTENER_FAILED", {
          name: error instanceof Error ? error.name : "unknown",
        });
      }
    }
  }

  /** Ask the editor to show one plan and hand back the chosen label. */
  function show(plan: NotificationPlan): PromiseLike<string | undefined> {
    const labels = plan.actions.map((action) => action.label);

    return plan.level === "warn"
      ? options.window.showWarningMessage(plan.message, ...labels)
      : options.window.showInformationMessage(plan.message, ...labels);
  }

  return {
    async notify(event: NotificationEvent): Promise<NotificationDelivery> {
      const plan = planFor(event, options.translate);
      const key = mergeKeyOf(event);
      const at = now();
      const suppressed = muted(event.kind);
      const previous = records.get(key);
      const occurrences = (previous?.occurrences ?? 0) + 1;

      const tracked: TrackedRecord = {
        kind: event.kind,
        target: key.slice(key.indexOf(":") + 1),
        message: plan.message,
        occurrences,
        reportedCount: countOf(event),
        lastAt: at,
        shownAt: previous?.shownAt ?? null,
        muted: suppressed,
      };

      records.set(key, tracked);
      changed();

      if (suppressed) {
        log("NOTIFICATION_MUTED", { kind: event.kind });

        return { shown: false, reason: "muted", occurrences };
      }

      // Merged only against a message that was actually shown: comparing against
      // the last arrival would let a steady stream extend the window forever.
      if (tracked.shownAt !== null && at - tracked.shownAt < mergeWindowMs) {
        return { shown: false, reason: "merged", occurrences };
      }

      let choice: string | undefined;

      // Claim the window before awaiting: a second event arriving while this
      // message is on screen must fold into it, not open a twin.
      tracked.shownAt = at;

      try {
        choice = await show(plan);
      } catch (error) {
        tracked.shownAt = null;
        log("NOTIFICATION_SHOW_FAILED", {
          name: error instanceof Error ? error.name : "unknown",
        });

        return { shown: false, reason: "failed", occurrences };
      }

      const action = plan.actions.find((candidate) => candidate.label === choice);

      if (action === undefined) return { shown: true, choice: choice ?? null, command: null };

      if (options.executeCommand === undefined) {
        log("NOTIFICATION_ACTION_UNWIRED", { command: action.command });
      } else {
        try {
          await options.executeCommand(action.command, action.args);
        } catch (error) {
          log("NOTIFICATION_ACTION_FAILED", {
            command: action.command,
            name: error instanceof Error ? error.name : "unknown",
          });
        }
      }

      return { shown: true, choice: choice ?? null, command: action.command };
    },

    latest(kind: NotificationKind): NotificationRecord | null {
      for (const tracked of records.values()) {
        if (tracked.kind === kind) return frozenRecord(tracked);
      }

      return null;
    },

    snapshot(): readonly NotificationRecord[] {
      return Object.freeze(
        [...records.values()]
          .sort((a, b) => b.lastAt - a.lastAt)
          .map((tracked) => frozenRecord(tracked)),
      );
    },

    isMuted: muted,

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * Build a mute reader over one configuration lookup.
 *
 * The composition root supplies `workspace.getConfiguration().get`; the fallback is
 * the manifest default, so an absent key or a non-boolean value is "not muted",
 * never "muted by accident".
 *
 * @param read one setting, by key and fallback
 * @returns the per-family read the service takes
 */
export function createMuteReader(
  read: NotificationMuteReader,
): (kind: NotificationKind) => boolean {
  return (kind) => read(muteKeyFor(kind), false);
}
