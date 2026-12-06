/**
 * A system reminder the engine injected, and the reader's choice to see it.
 *
 * Why this is a presentation feature and nothing more
 *   The engine puts `<system-reminder>` contexts into a user turn for the agent
 *   (environment, device, memory, a skill or mod instruction). The engine
 *   already received them when the turn was sent, and it keeps receiving them
 *   whatever this window draws. So the only question this module answers is
 *   "does the reader see the reminder's text", and the answer must never be
 *   confused with "does the engine get it". The explanation sentence inside the
 *   block says exactly that, in the reader's own words, because an interface
 *   that quietly toggled engine-visible context would be a serious lie.
 *
 * Why the text is rendered as text
 *   A reminder is engine output, not user prose, and it is not Markdown. It is
 *   a plain string that may contain angle brackets, asterisks or backticks as
 *   ordinary characters. Rendering it through the message renderers would make
 *   engine context look like something the reader wrote, and rendering it as
 *   markup would make an untrusted-looking injection able to draw whatever it
 *   names. So it goes into one element as one text child, with `white-space`
 *   preserving the line breaks the engine wrote; nothing is parsed.
 *
 * Why collapsed by default
 *   A reminder is often a page of environment detail. A reader who turned the
 *   preference on wants to know such a block is there, not to scroll past it, so
 *   the block opens to a one-line header and a disclosure control. The open
 *   state lives per block: two reminders in one message are two decisions, and
 *   opening the first must not open the second.
 *
 * Why the preference is a prop and not a store
 *   Where a preference lives -- a file, the editor's configuration, a state
 *   file -- is the host's decision, and it already owns readback and failure
 *   handling (a page that painted a requested value would report a change the
 *   host may have refused). The page therefore draws what it is handed and asks
 *   for a change; it never persists anything itself.
 */

import { useState, type CSSProperties, type ReactElement } from "react";

import { Switch } from "../../components/index.js";
import { useT } from "../../i18n/index.js";

/**
 * One reminder, as a surface receives it.
 *
 * Deliberately just the text: the marker has already been classified away by
 * the reader that collected it, and drawing the raw part would put the tag on
 * screen. Structural rather than a literal type, so the content package's own
 * reminder answer can be handed in without this layer importing a Node module.
 */
export interface ConversationReminder {
  /** The reminder's text, exactly as the classifier exposed it. */
  readonly text: string;
}

/** The block's box: a quiet card that reads as metadata, not as a turn. */
const BLOCK_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--ui-space-2)",
  padding: "var(--ui-space-2) var(--ui-space-3)",
  border: "1px solid var(--ui-color-neutral-3)",
  borderRadius: "var(--ui-radius-2)",
  background: "var(--ui-color-surface-2)",
};

/** The header: the label above its explanation. */
const HEADER_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--ui-space-1)",
};

/** The label names the block's origin in one word. */
const LABEL_STYLE: CSSProperties = {
  fontSize: "var(--ui-font-size-2)",
  fontWeight: "var(--ui-font-weight-3)",
  lineHeight: "var(--ui-font-lineHeight-2)",
  color: "var(--ui-color-neutral-1)",
};

/** The explanation is secondary: it is why the block exists, not what it says. */
const EXPLANATION_STYLE: CSSProperties = {
  margin: "var(--ui-space-0)",
  fontSize: "var(--ui-font-size-1)",
  lineHeight: "var(--ui-font-lineHeight-2)",
  color: "var(--ui-color-neutral-2)",
};

/**
 * The disclosure control.
 *
 * A native button rather than a styled link: it opens and closes content, so
 * `aria-expanded` is what tells a screen reader what it does, and the browser
 * gives it keyboard operation for free. It carries no colour of its own beyond
 * the secondary text slot, which keeps a control inside a metadata block from
 * competing with the conversation's own buttons.
 */
const DISCLOSURE_STYLE: CSSProperties = {
  alignSelf: "flex-start",
  padding: "var(--ui-space-0)",
  border: "none",
  background: "none",
  font: "inherit",
  fontSize: "var(--ui-font-size-2)",
  color: "var(--ui-color-neutral-2)",
  cursor: "pointer",
};

/** The body keeps the engine's own line breaks and every character literal. */
const BODY_STYLE: CSSProperties = {
  margin: "var(--ui-space-0)",
  fontFamily: "var(--ui-font-family-code)",
  fontSize: "var(--ui-font-size-2)",
  lineHeight: "var(--ui-font-lineHeight-2)",
  color: "var(--ui-color-neutral-2)",
  whiteSpace: "pre-wrap",
  overflowWrap: "anywhere",
};

/** The list is a stack, so two reminders read as two blocks. */
const LIST_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--ui-space-2)",
};

/** The preference row: a labelled switch with its note and its failure line. */
const PREFERENCE_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--ui-space-2)",
};

/** A failure is a host sentence; it must be visible without being alarming. */
const FAILURE_STYLE: CSSProperties = {
  margin: "var(--ui-space-0)",
  fontSize: "var(--ui-font-size-1)",
  lineHeight: "var(--ui-font-lineHeight-2)",
  color: "var(--ui-color-danger-1)",
};

/** Props of {@link SystemReminderBlock}. */
export interface SystemReminderBlockProps {
  /** The reminder to draw. Its text is shown verbatim, never parsed. */
  readonly reminder: ConversationReminder;
}

/**
 * One engine reminder, collapsed to a header until the reader opens it.
 *
 * @param props the reminder
 * @returns the block
 */
export function SystemReminderBlock({ reminder }: SystemReminderBlockProps): ReactElement {
  const t = useT();
  const [open, setOpen] = useState(false);

  return (
    <div style={BLOCK_STYLE} data-testid="conversation-system-reminder">
      <div style={HEADER_STYLE}>
        <span style={LABEL_STYLE} data-testid="conversation-system-reminder-label">
          {t("page.conversation.systemReminder.label")}
        </span>
        <p style={EXPLANATION_STYLE} data-testid="conversation-system-reminder-explanation">
          {t("page.conversation.systemReminder.explanation")}
        </p>
      </div>
      <button
        type="button"
        style={DISCLOSURE_STYLE}
        aria-expanded={open}
        data-testid="conversation-system-reminder-disclosure"
        onClick={() => {
          setOpen(!open);
        }}
      >
        {open
          ? t("page.conversation.systemReminder.hide")
          : t("page.conversation.systemReminder.reveal")}
      </button>
      {open ? (
        // One text child, and no renderer: the reminder is data, and a plain
        // string that happens to look like Markdown must stay a plain string.
        <div style={BODY_STYLE} data-testid="conversation-system-reminder-text">
          {reminder.text}
        </div>
      ) : null}
    </div>
  );
}

/** Props of {@link SystemReminders}. */
export interface SystemRemindersProps {
  /** The reminders one message carries, in message order. */
  readonly reminders: readonly ConversationReminder[];
  /**
   * Whether the reader asked to see engine reminders.
   *
   * The host's read-back value, never a requested one: a page that painted a
   * request would announce a preference the host may have refused to store.
   */
  readonly show: boolean;
}

/**
 * Every reminder of one message, or nothing when the preference is off.
 *
 * The preference decides whether the blocks exist at all rather than whether
 * they are hidden: a block that is merely invisible still lands in find-in-page,
 * still reaches a screen reader and still costs the reader's scroll position.
 *
 * @param props the reminders and the preference
 * @returns the blocks, or `null`
 */
export function SystemReminders({ reminders, show }: SystemRemindersProps): ReactElement | null {
  if (!show || reminders.length === 0) {
    return null;
  }

  return (
    <div style={LIST_STYLE} data-testid="conversation-system-reminders">
      {reminders.map((reminder, index) => (
        // The position is the identity: one message's reminders have no id of
        // their own, and a reminder never reorders within the message it came
        // in, so an index is a stable key for this render.
        <SystemReminderBlock key={index} reminder={reminder} />
      ))}
    </div>
  );
}

/** Props of {@link SystemReminderPreference}. */
export interface SystemReminderPreferenceProps {
  /** Whether reminders are currently shown, as the host read it back. */
  readonly show: boolean;
  /**
   * Whether the drawn value is a value the host read back.
   *
   * `false` means nothing has been read yet, so `show` is the build's default
   * rather than the reader's stored choice. The row then says so, because an off
   * switch with no note reads as a setting the reader made and cannot find.
   *
   * Optional and defaulting to `true`: every existing caller hands the host's
   * read-back value, and a caller that has one has nothing to explain.
   */
  readonly known?: boolean;
  /** Ask the host to store the requested state. */
  readonly onChange: (show: boolean) => void;
  /**
   * The host's own sentence for a write it could not store, or `null`.
   *
   * Passed in rather than composed here: only the host knows whether a failure
   * was a refused channel, a read-only file or a disconnected editor, and its
   * sentence is the one that can say so.
   */
  readonly failure: string | null;
}

/**
 * The one control that changes the preference.
 *
 * Controlled on purpose. The switch draws the value the host read back, so a
 * refused write leaves it where it was instead of flipping and flipping back,
 * and the failure sentence appears beside it.
 *
 * @param props the read-back value, the request handler and the failure
 * @returns the preference row
 */
export function SystemReminderPreference({
  show,
  known = true,
  onChange,
  failure,
}: SystemReminderPreferenceProps): ReactElement {
  const t = useT();

  return (
    <div style={PREFERENCE_STYLE} data-testid="conversation-system-reminder-preference">
      <Switch
        checked={show}
        onChange={onChange}
        label={t("page.conversation.systemReminder.show")}
        data-testid="conversation-system-reminder-switch"
      />
      {/* The default is stated before the host has answered and never after: a
          note that stayed once the stored value arrived would be describing a
          value nobody is looking at. */}
      {known ? null : (
        <p style={EXPLANATION_STYLE} data-testid="conversation-system-reminder-default">
          {t("page.conversation.systemReminder.defaultOff")}
        </p>
      )}
      <p style={EXPLANATION_STYLE}>{t("page.conversation.systemReminder.explanation")}</p>
      {failure === null ? null : (
        <p role="alert" style={FAILURE_STYLE} data-testid="conversation-system-reminder-failure">
          {failure}
        </p>
      )}
    </div>
  );
}
