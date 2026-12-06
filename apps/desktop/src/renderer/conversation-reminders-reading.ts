/**
 * The desktop's reading of the reminders the newest turn carried.
 *
 * ## Why the page host reads this and the page does not
 *
 * The shared conversation page draws blocks. A reminder is not one of them: it
 * is engine context the classifier strips out of the message, so the blocks a
 * page holds cannot produce it. What remains is one question -- "does the reader
 * see the reminders of the turn they are looking at?" -- and both halves of the
 * answer are the host's: the stored display preference, and a history read that
 * opted in to the reminders. The page receives the result as a prop or nothing.
 *
 * ## Why the preference is read before the history is
 *
 * The preference is off by default, and a read that ignored it would fetch the
 * agent's environment text into a window that is not drawing it. So the order is
 * fixed: read the stored switch first, and ask for the page only when it says
 * on. A refused or unreadable preference is not "on": the window keeps its
 * default and the text is never fetched.
 *
 * ## Why only the newest turn's reminders are kept
 *
 * The block the page draws says "the reminders of one message": it is a group,
 * and its own collapsed state belongs to that one turn. The page is read oldest
 * first, so the reminders of the most recent message that carried any are the
 * trailing group -- the context the agent received for the turn the reader just
 * watched. Older groups are deliberately not merged into it; drawing six turns
 * of environment detail under one heading would mislabel all but one.
 *
 * ## Why a late answer is dropped
 *
 * A read can outlive the pair it was made for: the pane moves to another
 * conversation, the document reloads, the engine restarts. Every load takes a
 * sequence and only the newest may publish, and the hook's effect is the second
 * guard -- a read whose effect was torn down is no longer listening. This is what
 * keeps one conversation's reminders off another conversation's footer.
 */

import { useEffect, useState } from "react";

import { reportDiagnostic } from "./diagnostics.js";
import {
  createPrefsSystemReminderPort,
  createSystemReminderPreference,
  type SystemReminderPreference,
} from "./system-reminder-preference.js";
import { BRIDGE_CHANNEL_NAMES } from "../shared/bridge.js";
import {
  CONVERSATION_HISTORY_CHANNEL,
  type ConversationReminderReading,
} from "../shared/channels/conversation.js";

/** The conversation one reminder reading is made for. */
export interface ConversationRemindersScope {
  readonly agentId: string;
  readonly conversationId: string;
}

/** The one member of the preload surface this module uses. */
export interface ConversationRemindersBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/**
 * What one load produced.
 *
 * `dropped` is an answer that belongs to a request this page replaced, so it
 * carries neither a pair nor reminders: the request that replaced it owns the
 * state. `empty` is a real reading -- the preference is on and the page carries
 * no reminder -- and the page draws nothing for it, exactly as it draws nothing
 * for a message with no reminder.
 */
export interface ConversationRemindersLoad {
  readonly kind: "reading" | "empty" | "dropped";
  /** The pair the reminders were read for, or `null` when nothing was read. */
  readonly scope: ConversationRemindersScope | null;
  /** The latest turn's reminders, in message order. */
  readonly reminders: readonly ConversationReminderReading[];
}

/** What a page that has not been answered holds. */
export const NO_CONVERSATION_REMINDERS: ConversationRemindersLoad = Object.freeze({
  kind: "dropped",
  scope: null,
  reminders: Object.freeze([]) as readonly ConversationReminderReading[],
});

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Read one reminder out of an untrusted reply.
 *
 * The reply crossed IPC, so its shape is re-validated here rather than trusted:
 * a shell whose preload is missing a field must draw nothing, not throw inside a
 * page that is trying to mount.
 *
 * @param value the raw element
 * @returns the reminder, or `null` when it is not one this build can read
 */
function reminderOf(value: unknown): ConversationReminderReading | null {
  if (!isRecord(value)) return null;

  const messageId = value["messageId"];
  const text = value["text"];

  if (typeof messageId !== "string" || messageId === "") return null;
  if (typeof text !== "string") return null;

  return { messageId, text };
}

/**
 * The reminders inside one page reply, or `null` when the reply cannot be read.
 *
 * Only the `reminders` member is looked at: the blocks belong to the page's own
 * feed, and a second reader of them here would be a second answer about what the
 * conversation says.
 *
 * @param reply the untrusted history reply
 * @returns the reminders, or `null` when the reply is not an opt-in page
 */
function remindersOf(reply: unknown): readonly ConversationReminderReading[] | null {
  if (!isRecord(reply)) return null;

  const error = reply["error"];

  if (error !== null && typeof error !== "string") return null;
  if (error !== null) return null;

  const raw = reply["reminders"];

  // A reply without the reading is not an opt-in answer: this read asked for it,
  // so an absent field means the main process this window talks to is older than
  // the request, and there is nothing to draw.
  if (!Array.isArray(raw)) return null;

  const reminders: ConversationReminderReading[] = [];

  for (const entry of raw) {
    const reminder = reminderOf(entry);

    if (reminder === null) return null;

    reminders.push(reminder);
  }

  return reminders;
}

/**
 * The trailing group of one message's reminders.
 *
 * The page arrives oldest first and its reminders keep that order, so the last
 * message that carried any is the group at the end. A group is contiguous by
 * construction: the collector walks messages, never reordering them.
 *
 * @param reminders every reminder the page carried, in page order
 * @returns the reminders of the newest message that carried one
 */
export function latestReminderGroup(
  reminders: readonly ConversationReminderReading[],
): readonly ConversationReminderReading[] {
  const last = reminders[reminders.length - 1];

  if (last === undefined) return [];

  let start = reminders.length - 1;

  while (start > 0 && reminders[start - 1]?.messageId === last.messageId) {
    start -= 1;
  }

  return reminders.slice(start);
}

/** What one reader needs to ask the two questions. */
export interface ConversationRemindersReaderOptions {
  /** The preload invoke this pane holds. */
  readonly invoke: (channel: string, payload?: unknown) => Promise<unknown>;
  /** Diagnostic sink for the failures the footer cannot draw. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** One conversation's reminder reads, with one live request at a time. */
export interface ConversationRemindersReader {
  /** Read the latest turn's reminders for one pair. A superseded read answers `dropped`. */
  load(scope: ConversationRemindersScope): Promise<ConversationRemindersLoad>;
  /** Drop whatever is in flight; its answer is not delivered. */
  cancel(): void;
}

/**
 * Create one reader.
 *
 * @param options the preload invoke and the diagnostic sink
 * @returns the reader the page host keeps for one pane
 */
export function createConversationRemindersReader(
  options: ConversationRemindersReaderOptions,
): ConversationRemindersReader {
  const log = options.log ?? ((): void => undefined);

  /** Which load may still publish. */
  let sequence = 0;

  return {
    async load(scope: ConversationRemindersScope): Promise<ConversationRemindersLoad> {
      const mine = ++sequence;

      /** Whether this answer is still the one the page is waiting for. */
      const current = (): boolean => mine === sequence;

      let show: boolean;

      try {
        const port = createPrefsSystemReminderPort({ invoke: options.invoke });
        const stored = (await port.read()) as { readonly ok?: unknown; readonly show?: unknown };

        show = stored.ok === true && stored.show === true;
      } catch (error: unknown) {
        log("conversationReminders.preferenceFailed", {
          message: error instanceof Error ? error.message : null,
        });

        return NO_CONVERSATION_REMINDERS;
      }

      if (!current()) return { kind: "dropped", scope: null, reminders: [] };

      // The reader asked for no reminders: nothing is fetched, and the page is
      // told there is nothing to draw rather than that a read failed.
      if (!show) return { kind: "empty", scope, reminders: [] };

      let reply: unknown;

      try {
        reply = await options.invoke(CONVERSATION_HISTORY_CHANNEL, {
          agentId: scope.agentId,
          conversationId: scope.conversationId,
          includeReminders: true,
        });
      } catch (error: unknown) {
        log("conversationReminders.transportFailed", {
          message: error instanceof Error ? error.message : null,
        });

        return NO_CONVERSATION_REMINDERS;
      }

      if (!current()) return { kind: "dropped", scope: null, reminders: [] };

      const reminders = remindersOf(reply);

      if (reminders === null) {
        log("conversationReminders.unreadableAnswer");

        return NO_CONVERSATION_REMINDERS;
      }

      const latest = latestReminderGroup(reminders);

      return {
        kind: latest.length === 0 ? "empty" : "reading",
        scope,
        reminders: latest,
      };
    },

    cancel(): void {
      sequence += 1;
    },
  };
}

/** The preload bridge this module reads, or `null` when the preload did not load. */
export function conversationRemindersBridge(): ConversationRemindersBridge | null {
  const candidate = Reflect.get(globalThis, "haruyuki") as unknown;

  if (!isRecord(candidate)) return null;

  const invoke = candidate["invoke"];

  return typeof invoke === "function"
    ? (candidate as unknown as ConversationRemindersBridge)
    : null;
}

/**
 * The reminders of the conversation this pane draws, or `undefined` when there
 * is nothing to hand the page.
 *
 * `undefined` covers every case where the page must draw nothing: no bridge, no
 * pair, the preference off, or a page with no reminder. It is not an error
 * state -- the footer line simply does not exist without a reading.
 *
 * @param pair the pair the page is drawing, or `null` when it names none
 * @returns the latest turn's reminders, or `undefined`
 */
export function useConversationReminders(
  pair: ConversationRemindersScope | null,
): readonly ConversationReminderReading[] | undefined {
  const agentId = pair?.agentId ?? null;
  const conversationId = pair?.conversationId ?? null;
  const [reminders, setReminders] = useState<readonly ConversationReminderReading[] | undefined>(
    undefined,
  );

  useEffect(() => {
    // A pair change retires the previous reading before the next one is asked
    // for: the footer must not keep describing the conversation the pane left.
    setReminders(undefined);

    const bridge = conversationRemindersBridge();

    if (bridge === null || agentId === null || conversationId === null) return;

    const reader = createConversationRemindersReader({
      invoke: (channel, payload) => bridge.invoke(channel, payload),
      log: reportDiagnostic,
    });

    let live = true;

    void reader.load({ agentId, conversationId }).then((load) => {
      if (!live) return;

      // `dropped` is an answer that belonged to a request this page replaced, so
      // it changes nothing here: the request that replaced it owns the state.
      if (load.kind === "dropped") return;

      setReminders(load.reminders.length === 0 ? undefined : load.reminders);
    });

    return () => {
      live = false;
      reader.cancel();
    };
  }, [agentId, conversationId]);

  return reminders;
}

/** The switch a conversation page draws, as the host paints it. */
export interface ReminderPreferenceReading {
  /** The state the host last read back, or the build's default before one arrived. */
  readonly show: boolean;
  /** Whether {@link show} is a value the host stated rather than the default. */
  readonly known: boolean;
  /** The host's sentence for a refused write, or `null`. */
  readonly failure: string | null;
  /** Ask the host to store one value. The drawn value waits for its answer. */
  readonly onChange: (show: boolean) => void;
}

/**
 * The reminder switch for one pane, or `undefined` when the host has no store.
 *
 * Why the page is handed the read-back rather than the store
 *   A control that painted the value a click asked for would announce a change
 *   that was never saved. `createSystemReminderPreference` already paints only
 *   what the host read back, carries a refusal beside the drawn value and drops
 *   an answer that a later request replaced; this hook only subscribes to it.
 *
 * Why `undefined` is the whole "no control" case
 *   A page with no bridge cannot read, write or confirm anything, and a switch
 *   whose click went nowhere is worse than no switch. Absence draws nothing.
 *
 * @returns the reading the page draws, or `undefined` before a host is available
 */
export function useReminderPreference(): ReminderPreferenceReading | undefined {
  const [preference, setPreference] = useState<SystemReminderPreference | undefined>(undefined);
  const [reading, setReading] = useState<ReminderPreferenceReading | undefined>(undefined);

  useEffect(() => {
    const bridge = conversationRemindersBridge();

    if (bridge === null) {
      setPreference(undefined);
      setReading(undefined);

      return;
    }

    const created = createSystemReminderPreference({
      port: createPrefsSystemReminderPort({
        invoke: (channel, payload) => bridge.invoke(channel, payload),
      }),
      // The preference's sink carries a string detail; the diagnostic sink here
      // takes a structured record, so the message travels as one field.
      log: (code, detail) => {
        reportDiagnostic(code, detail === undefined ? undefined : { message: detail });
      },
    });

    /** Paint what the host has said, never what a click asked for. */
    const paint = (): void => {
      setReading({
        show: created.show,
        known: created.known,
        failure: created.failure,
        onChange: (next) => {
          void created.set(next);
        },
      });
    };

    const unsubscribe = created.subscribe(paint);

    setPreference(created);
    paint();
    void created.open();

    return () => {
      unsubscribe();
      created.dispose();
      setPreference(undefined);
    };
  }, []);

  // Disposing clears `preference` and deliberately leaves `reading` set: the
  // handle is gone, so the reading it last delivered is no longer news and must
  // not be drawn. Gating on `preference` here is what hides that stale reading,
  // which is why the two are not cleared together.
  return preference === undefined ? undefined : reading;
}
