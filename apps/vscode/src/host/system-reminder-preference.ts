/**
 * The reminder switch this editor shell persists.
 *
 * Why the extension's own state and not a contributed setting
 *   `haruyuki.home` is a setting because a reader has to be able to find and
 *   edit it outside the panel. This switch is a display choice made from inside
 *   the panel, and a contributed entry would add a second place to look for it --
 *   the editor's settings tree -- without adding anything the panel cannot do.
 *   `globalState` is the extension's own durable store: no manifest change, no
 *   workspace scope, and no sync of a choice that belongs to this machine.
 *
 * Why the write answers a read-back
 *   `update` resolving means the editor accepted the value; it is not evidence of
 *   what a later read returns. The write therefore updates, reads again, and
 *   answers that value. A refusal answers the sentence the caller shows and
 *   leaves the stored value where it was, so the caller keeps the state it
 *   already painted.
 *
 * What this module deliberately does not do
 *   It does not post a message, hold a panel's state, or know about pages. The
 *   panel transport and the message vocabulary live with the webview; this file
 *   is the storage half, and the composition root binds it to
 *   `context.globalState`.
 */

/** The memento key the switch is stored under, prefixed by this extension's use. */
export const SYSTEM_REMINDER_STATE_KEY = "systemReminders.show";

/**
 * What a reader sees before the store has answered.
 *
 * Off, deliberately: reminders are engine context, often a page of environment
 * detail, and a panel that opened showing them would change the conversation's
 * appearance without being asked.
 */
export const DEFAULT_SHOW_SYSTEM_REMINDERS = false;

/**
 * The sentence shown when the editor refuses a write without one of its own.
 *
 * An error with a message wins, because the editor's message can name the reason;
 * this fallback exists for the failure that carries no text and says only what is
 * certainly true.
 */
export const SYSTEM_REMINDER_SAVE_FAILED = "Your reminder setting could not be saved.";

/**
 * The slice of `vscode.Memento` this module uses.
 *
 * Structural rather than the editor's own type, for the same reason the home
 * setting takes a `ConfigurationLike`: this module then has no runtime VS Code
 * import, and a test passes a `Map` wrapper.
 */
export interface MementoLike {
  /** The stored value for `key`, or `defaultValue` when nothing is stored. */
  get<T>(key: string, defaultValue?: T): T | undefined;
  /** Store `value` under `key`; resolves when the editor accepted it. */
  update(key: string, value: unknown): PromiseLike<void>;
}

/** What a write reports: the stored value, or why it could not be confirmed. */
export type SystemReminderWriteAnswer =
  { readonly ok: true; readonly show: boolean } | { readonly ok: false; readonly message: string };

/** The storage half the composition root hands to the panel. */
export interface SystemReminderPreferenceHost {
  /** The stored switch, read at panel open. Synchronous, like the memento. */
  read(): boolean;
  /**
   * Whether the store actually holds a switch.
   *
   * `false` means {@link read} is answering
   * {@link DEFAULT_SHOW_SYSTEM_REMINDERS} because nothing was ever stored, not
   * because the reader chose it. A surface that stated the default will then say
   * so instead of drawing an off switch that reads as their own setting.
   *
   * Optional: a host that does not distinguish the two is read as having stated
   * its answer, which is the contract {@link read} had before this field existed.
   */
  readonly known?: boolean;
  /**
   * Store one switch and answer what the store reads back.
   *
   * @param show the requested state
   * @returns the stored state, or the host's sentence for a refused write
   */
  write(show: boolean): Promise<SystemReminderWriteAnswer>;
}

/** @param error a rejected update @returns the editor's own sentence, if it had one */
function sentenceFor(error: unknown): string {
  return error instanceof Error && error.message.trim().length > 0
    ? error.message
    : SYSTEM_REMINDER_SAVE_FAILED;
}

/**
 * Bind the switch to the editor's state store.
 *
 * @param state `context.globalState`, or a fake with the same two calls
 * @returns the port the panel reads at open and writes on a toggle
 */
export function createSystemReminderPreferenceHost(
  state: MementoLike,
): SystemReminderPreferenceHost {
  /** Whether the store holds a boolean right now; recomputed on every read. */
  let known = false;

  /** Read the stored value; anything that is not a boolean is "nothing stored". */
  function read(): boolean {
    const stored = state.get<unknown>(SYSTEM_REMINDER_STATE_KEY, undefined);

    known = typeof stored === "boolean";

    return typeof stored === "boolean" ? stored : DEFAULT_SHOW_SYSTEM_REMINDERS;
  }

  return {
    get known(): boolean {
      return known;
    },

    read,

    async write(show: boolean): Promise<SystemReminderWriteAnswer> {
      try {
        await state.update(SYSTEM_REMINDER_STATE_KEY, show);
      } catch (error: unknown) {
        return { ok: false, message: sentenceFor(error) };
      }

      // The value the store reads back, not the one this call asked for: an
      // editor that coerced, dropped or replaced the value is reported as it is.
      return { ok: true, show: read() };
    },
  };
}
