/**
 * The panel's reminder switch: the messages it sends and the state it draws.
 *
 * Why the page does not reach the editor's state store directly
 *   A webview is a browser context. `context.globalState` exists only in the
 *   extension host, and the panel's one route there is the message channel it
 *   already owns. This module therefore speaks the preference's own small
 *   vocabulary -- a read, a write, an answer -- and knows nothing about mementos,
 *   files or editors. The host half that persists the value is
 *   `../host/system-reminder-preference.ts`.
 *
 * Why every message names itself
 *   A read is sent when the panel opens and a write when the reader toggles, and
 *   either can outlive the moment it was asked in: the reader can toggle while
 *   the opening read is still travelling, and a second panel can be opened in
 *   another editor group. An answer is applied only while its name is the newest
 *   request of its kind, so a late read cannot flip the page back to the value
 *   another window still held, and a write's answer cannot overwrite a later
 *   choice.
 *
 * Why a toggle is not painted at once
 *   The host may refuse the write -- a closed panel, a state store that cannot be
 *   written, an editor shutting down -- and a switch painted from the request
 *   would announce a change that was never stored. The requested value travels
 *   and the drawn value waits for the answer; a refusal keeps the drawn value and
 *   carries the host's sentence beside it.
 *
 * Why a refused read is not a failure the reader sees
 *   Nobody asked for a change, so there is nothing to undo: the page stays on its
 *   default and says nothing. The sentence exists for a write the reader did ask
 *   for, where the alternative is claiming an effect that did not happen.
 */

/**
 * What a reader sees before the host has answered.
 *
 * Off for the same reason both shells start off: the reminders are engine
 * context, and drawing a page of environment detail on first open would be an
 * appearance change nobody requested.
 */
export const DEFAULT_SHOW_SYSTEM_REMINDERS = false;

/**
 * The sentence drawn when a refusal carries none of its own.
 *
 * The host's message wins when it has one -- only the host knows whether the
 * panel closed or the store failed -- and this fallback says only what is
 * certainly true.
 */
export const SYSTEM_REMINDER_SAVE_FAILED = "Your reminder setting could not be saved.";

/** Webview to host: report the switch the host has stored. */
export const SYSTEM_REMINDER_READ_KIND = "system-reminder.read";

/** Webview to host: store one switch. */
export const SYSTEM_REMINDER_WRITE_KIND = "system-reminder.write";

/** Host to webview: the stored switch, answering a read or confirming a write. */
export const SYSTEM_REMINDER_STATE_KIND = "system-reminder.state";

/** Host to webview: a write that could not be stored. */
export const SYSTEM_REMINDER_REFUSED_KIND = "system-reminder.refused";

/** One request, identified so its answer can be matched and a stale one dropped. */
export interface SystemReminderReadMessage {
  readonly kind: typeof SYSTEM_REMINDER_READ_KIND;
  readonly id: string;
}

/** One write, identified for the same reason. */
export interface SystemReminderWriteMessage {
  readonly kind: typeof SYSTEM_REMINDER_WRITE_KIND;
  readonly id: string;
  readonly show: boolean;
}

/**
 * Build one read request.
 *
 * @param id the name the answer is correlated by
 * @returns the message the host narrows as a read
 */
export function systemReminderReadMessage(id: string): SystemReminderReadMessage {
  return { kind: SYSTEM_REMINDER_READ_KIND, id };
}

/**
 * Build one write request.
 *
 * @param id the name the answer is correlated by
 * @param show the requested state
 * @returns the message the host narrows as a write
 */
export function systemReminderWriteMessage(id: string, show: boolean): SystemReminderWriteMessage {
  return { kind: SYSTEM_REMINDER_WRITE_KIND, id, show };
}

/** What the host may answer about one request. */
export type SystemReminderAnswer =
  | {
      readonly kind: typeof SYSTEM_REMINDER_STATE_KIND;
      readonly id: string;
      readonly show: boolean;
    }
  | {
      readonly kind: typeof SYSTEM_REMINDER_REFUSED_KIND;
      readonly id: string;
      readonly message: string;
    };

/**
 * Read one host message, strictly.
 *
 * A message with the right kind and a malformed body is unreadable rather than a
 * guess: painting `false` from a message that never named a value would show the
 * reader a preference the host did not report.
 *
 * @param raw one message event's data
 * @returns the answer, or `null` when this message is not one
 */
export function readSystemReminderAnswer(raw: unknown): SystemReminderAnswer | null {
  if (typeof raw !== "object" || raw === null) return null;

  const record = raw as { readonly kind?: unknown; readonly id?: unknown };

  if (typeof record.id !== "string" || record.id.length === 0) return null;

  if (record.kind === SYSTEM_REMINDER_STATE_KIND) {
    const show = (raw as { readonly show?: unknown }).show;

    return typeof show === "boolean"
      ? { kind: SYSTEM_REMINDER_STATE_KIND, id: record.id, show }
      : null;
  }

  if (record.kind === SYSTEM_REMINDER_REFUSED_KIND) {
    const message = (raw as { readonly message?: unknown }).message;

    return typeof message === "string"
      ? { kind: SYSTEM_REMINDER_REFUSED_KIND, id: record.id, message }
      : null;
  }

  return null;
}

/** What one panel needs from its document: somewhere to post a message. */
export interface SystemReminderPanelOptions {
  /** Post one message towards the extension host. */
  readonly post: (message: unknown) => void;
}

/** The two facts a panel draws, as one value. */
export interface SystemReminderPanelSnapshot {
  /** The state the host last answered with. */
  readonly show: boolean;
  /** The host's sentence for the last refused write, or `null`. */
  readonly failure: string | null;
}

/**
 * The switch as one panel draws it.
 *
 * `subscribe` plus `snapshot` is exactly the pair a React host hands to
 * `useSyncExternalStore`: the snapshot object changes only when one of the two
 * facts does. `receive` is the inbound half, and `dispose` abandons the answers
 * still travelling.
 */
export interface SystemReminderPanelPreference extends SystemReminderPanelSnapshot {
  /** Be told when `show` or `failure` changes; returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
  /** The drawn pair, stable until one of the two facts changes. */
  snapshot(): SystemReminderPanelSnapshot;
  /** Ask the host for the stored value. Called once, at panel open. */
  open(): void;
  /** Ask the host to store one value. The drawn state waits for its answer. */
  set(show: boolean): void;
  /** Take one message the host posted into this document. */
  receive(raw: unknown): void;
  /** Abandon the answers still travelling. Idempotent. */
  dispose(): void;
}

/** The last number this document gave a request; a name is never reused. */
let requestSequence = 0;

/**
 * Name one request.
 *
 * @returns a name no earlier request in this document used
 */
function mintRequestId(): string {
  requestSequence += 1;

  return `system-reminder-${String(requestSequence)}`;
}

/**
 * Create one panel's view of the preference.
 *
 * @param options the document's one outbound post
 * @returns the handle the panel host keeps for the document's lifetime
 */
export function createSystemReminderPanelPreference(
  options: SystemReminderPanelOptions,
): SystemReminderPanelPreference {
  const listeners = new Set<() => void>();

  let show = DEFAULT_SHOW_SYSTEM_REMINDERS;
  let failure: string | null = null;
  let disposed = false;

  /**
   * The request whose answer may still change the page.
   *
   * Two names rather than one: a read and a write answer mean different things,
   * and a read still travelling while the reader toggles is exactly the stale
   * answer this module exists to drop.
   */
  let readId: string | null = null;
  let writeId: string | null = null;

  /** The object a panel reads; replaced only when one of the facts changes. */
  let cached: SystemReminderPanelSnapshot = { show, failure };

  /** Republish the drawn pair and tell every listener. */
  function publish(): void {
    cached = { show, failure };

    for (const listener of listeners) {
      listener();
    }
  }

  return {
    get show(): boolean {
      return show;
    },

    get failure(): string | null {
      return failure;
    },

    snapshot(): SystemReminderPanelSnapshot {
      return cached;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    open(): void {
      if (disposed) return;

      const id = mintRequestId();

      // A pending write is older than this open and its answer is about a state
      // the reopened panel no longer shows.
      writeId = null;
      readId = id;
      options.post(systemReminderReadMessage(id));
    },

    set(next: boolean): void {
      if (disposed) return;

      const id = mintRequestId();

      // The opening read is superseded by this choice: its answer describes the
      // value before the reader acted.
      readId = null;
      writeId = id;

      // A new attempt retires the previous sentence; it reported a refusal this
      // choice has moved past.
      if (failure !== null) {
        failure = null;
        publish();
      }

      // The requested value is not painted: only the host's read-back is.
      options.post(systemReminderWriteMessage(id, next));
    },

    receive(raw: unknown): void {
      if (disposed) return;

      const answer = readSystemReminderAnswer(raw);

      if (answer === null) return;

      if (answer.id === writeId) {
        writeId = null;
      } else if (answer.id === readId) {
        readId = null;

        // A refused read leaves the default and says nothing: the reader asked
        // for no change, so there is nothing to report failing.
        if (answer.kind === SYSTEM_REMINDER_REFUSED_KIND) return;
      } else {
        // A late answer to a request this page abandoned, or another window's
        // state pushed into this document. Neither describes what is drawn here.
        return;
      }

      if (answer.kind === SYSTEM_REMINDER_REFUSED_KIND) {
        failure = answer.message.trim().length > 0 ? answer.message : SYSTEM_REMINDER_SAVE_FAILED;
        publish();

        return;
      }

      // The answer is authoritative in both halves: the stored value replaces
      // what was drawn, and a sentence from an earlier refusal no longer applies
      // to a write the host has just answered.
      const changed = failure !== null || answer.show !== show;

      failure = null;
      show = answer.show;

      if (changed) publish();
    },

    dispose(): void {
      disposed = true;
      readId = null;
      writeId = null;
      listeners.clear();
    },
  };
}
