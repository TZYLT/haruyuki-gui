/**
 * The composer: the one control a user types into.
 *
 * Why the value is controlled
 *   The draft belongs to the conversation, not to this box: the visual and
 *   interaction spec makes it a shared store keyed by conversation id, because
 *   the same conversation can be open twice and both copies must show the same
 *   unsent text. A composer that kept the text in its own `useState` would have to be taught to mirror it, and
 *   the mirror is where the two copies drift.
 *
 * Why `Enter` sends and `Shift+Enter` breaks
 *   The dominant convention for a chat box, and the one a reader arrives with.
 *   The cost is that a multi-line paragraph needs a modifier key; the benefit is
 *   that the ordinary case -- type one line, send -- is one keystroke.
 *
 * Why composition is tracked
 *   An IME composes a candidate before it commits characters, and the `Enter`
 *   that picks a candidate arrives as an ordinary keydown. Sending on it would
 *   turn "pick 你好" into "sent a half-typed word", which is the loudest possible
 *   failure for the majority of this product's users. `isComposing` and the
 *   `keyCode 229` fallback both report the same state; both are checked because
 *   either can be missing depending on the browser build.
 *
 * Why the buttons are a plain `<button>` rather than the component layer's
 *   `Button`: the shared `Button` renders its own surface with its own states,
 *   and a page that embeds it inside a composer ends up styling two layers of
 *   chrome around one 32-pixel control. The composer's own two controls are
 *   drawn here so their type, spacing and disabled states come from the same
 *   rules as the box they sit beside.
 *
 * Why a locked composer says nothing about being locked
 *   Two panels can show one conversation, and only the focused one may write:
 *   they share one draft, and two writers would either merge two cursors (a
 *   guess) or overwrite each other. The unfocused box is read-only, and that is
 *   the whole explanation. A label such as "the input is in another panel" would
 *   describe a focus the reader can see, so it is not drawn.
 *
 * Why the draft arrives as three states rather than as a string
 *   A draft can be unread, known to be absent, or known text (possibly empty).
 *   The composer must not turn "we have not read it yet" into an empty box that
 *   invites typing as if the reader had cleared it: the first has not been
 *   answered, the second is a fact. It therefore takes the state as it is, marks
 *   the unread case, and never invents a value.
 *
 * Why composition does not reach the draft
 *   An IME holds a candidate (half-typed pinyin, a kana run) before it commits.
 *   Mirroring that intermediate string would put it in the shared draft and
 *   therefore in every other panel, which then flashes a word that was never
 *   written. Only committed text is handed on; the candidate stays in this box,
 *   which is where the IME is drawing it anyway.
 *
 * Why the box takes a ref
 *   A surface drawn above the composer can be dismissed, and dismissing it
 *   unmounts the control that held the focus. The document is then left with no
 *   focused element, so the reader's next keystroke goes to the body: the box
 *   looks unresponsive until they click it, which reads as an intermittent
 *   fault rather than as a lost focus. The page hands the keyboard back through
 *   {@link returnFocusToComposer} using this ref.
 */

import { useCallback, useEffect, useRef, type ReactElement, type Ref } from "react";

import { useT } from "../../i18n/index.js";
import type { DraftValue } from "../drafts/index.js";
import { ensureComposerStyles } from "./styles.js";

/** How tall the box may grow before it scrolls, in lines. */
export const COMPOSER_MAX_ROWS = 8;

/**
 * What the composer is doing right now.
 *
 * `sending` is the moment between the keystroke and the engine's acknowledgement;
 * `streaming` is a turn that is running and can be stopped. They are separate
 * states because the two buttons differ: one is disabled, the other is live.
 */
export type ComposerState = "idle" | "sending" | "streaming" | "stopped";

/** Props of {@link Composer}. */
export interface ComposerProps {
  /**
   * The draft this conversation holds: text, `null` when the read found none,
   * or `undefined` when it has not been read yet.
   *
   * Deliberately not coerced to a string before it arrives. The three states
   * decide different things below, and a default `""` applied here would erase
   * the difference before any render could show it.
   */
  readonly value: DraftValue;
  /** Called on every keystroke with the committed text, so the draft can follow. */
  readonly onChange: (next: string) => void;
  /** Send the current text. Not called for empty or whitespace-only input. */
  readonly onSend: () => void;
  /** Ask the engine to stop the running turn. */
  readonly onStop: () => void;
  /** What the composer is doing; drives the buttons and the hint row. */
  readonly state: ComposerState;
  /**
   * Whether this instance may write.
   *
   * `true` renders the box read-only and disables both actions. It adds no
   * sentence: the focused panel is the only one that accepts text, and the
   * reader can see which one that is.
   */
  readonly locked?: boolean;
  /**
   * Why the last attempt failed, in the engine's own words.
   *
   * A string rather than a boolean: "it did not work" is the one message an
   * error state must never carry, and the page has the engine's text already.
   */
  readonly error?: string | null;
  /**
   * A notice that is neither an error nor a state, such as "已排队".
   *
   * Drawn in the hint row above the box, where the reader is looking, rather
   * than as a toast that they may miss.
   */
  readonly notice?: string | null;
  /**
   * The box itself, so the page can give it the focus back.
   *
   * A page cannot reach into this component, and the one act it has to perform
   * on the box -- handing the keyboard back after a surface above it is
   * dismissed -- needs the element. A prop rather than a look-up by test id,
   * because a query would make the page depend on how the box is marked up.
   */
  readonly inputRef?: Ref<HTMLTextAreaElement | null>;
}

/** How a draft looks at this moment, for the markup and for a test. */
function draftStateOf(value: DraftValue): "unread" | "absent" | "empty" | "text" {
  if (value === undefined) return "unread";
  if (value === null) return "absent";

  return value === "" ? "empty" : "text";
}

/** Whether the box may grow a line rather than scroll. */
function rowsFor(text: string): number {
  const lines = text.split("\n").length;

  return Math.min(Math.max(lines, 1), COMPOSER_MAX_ROWS);
}

/**
 * Render the composer.
 *
 * @param props the draft, the two verbs and the state
 * @returns the composer element
 */
export function Composer(props: ComposerProps): ReactElement {
  ensureComposerStyles();

  const t = useT();
  const input = useRef<HTMLTextAreaElement | null>(null);
  const inputRef = props.inputRef;

  // Two owners, one node: this component needs the element to set its row count,
  // and the page needs it to hand the keyboard back. A merging callback ref keeps
  // both current without a second copy of the element anywhere.
  const setInput = useCallback(
    (node: HTMLTextAreaElement | null): void => {
      input.current = node;

      if (typeof inputRef === "function") inputRef(node);
      else if (inputRef !== null && inputRef !== undefined) inputRef.current = node;
    },
    [inputRef],
  );

  // Composition is tracked in a ref as well as in state: the keydown handler
  // reads it in the same tick the IME commits, and a state update would not have
  // been flushed by then. The state pair only drives the caret-less redraw.
  const composing = useRef(false);

  const locked = props.locked === true;

  // Unread is not empty. The box shows no text because there is none to show
  // yet, so it does not offer the placeholder that an empty draft does; it stays
  // typeable all the same, because a host that never answers the read must not
  // leave the reader with a keyboard that goes nowhere.
  const unread = props.value === undefined;
  const text = props.value ?? "";

  const busy = props.state === "sending" || props.state === "streaming";
  const canSend = !locked && text.trim() !== "" && !busy;
  const streaming = props.state === "streaming";
  const canStop = streaming && !locked;

  const send = useCallback((): void => {
    if (!canSend) return;

    props.onSend();
  }, [canSend, props.onSend]);

  useEffect(() => {
    // The box grows by whole lines, so the height is expressed as a row count
    // rather than a measured pixel height: a measured height would be a second
    // copy of the line height, which the density switch owns.
    if (input.current === null) return;

    input.current.rows = rowsFor(text);
  }, [text]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (locked) return;

    // A candidate picker's Enter is not a send. Both spellings of "composing"
    // are checked: the property is not present on every build, and the legacy
    // keyCode reports the same state for engines that never set it.
    if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;

    if (event.key !== "Enter") return;

    if (event.shiftKey) return;

    event.preventDefault();
    send();
  };

  const onChange = (event: React.ChangeEvent<HTMLTextAreaElement>): void => {
    // The candidate string is the IME's, not the draft's: it has not been
    // committed, so it must not reach the shared store where another panel
    // would read it as text the reader wrote. The native flag is probed rather
    // than read directly because a plain change event's native event is typed
    // as the base `Event`, and the property is not on every build anyway.
    const native = event.nativeEvent;
    const nativeComposing = "isComposing" in native && native.isComposing === true;

    if (composing.current || nativeComposing) return;

    props.onChange(event.target.value);
  };

  const onCompositionEnd = (event: React.CompositionEvent<HTMLTextAreaElement>): void => {
    composing.current = false;

    // Some builds commit the final text with composition's last input event
    // rather than with one after it. Flushing here (and comparing, so the input
    // event that may follow is a no-op) keeps the committed text from being
    // lost in exactly the build where the change event is suppressed.
    const next = event.currentTarget.value;

    if (next !== text) props.onChange(next);
  };

  const hint =
    props.error !== null && props.error !== undefined
      ? { tone: "danger", text: props.error }
      : props.notice !== null && props.notice !== undefined
        ? { tone: "warning", text: props.notice }
        : props.state === "stopped"
          ? { tone: "warning", text: t("page.composer.stopped") }
          : props.state === "streaming"
            ? { tone: undefined, text: t("page.composer.streaming") }
            : null;

  return (
    <div className="hz-composer" data-state={props.state} data-locked={locked ? "true" : undefined}>
      {hint === null ? null : (
        <p
          className="hz-composer__hint"
          data-tone={hint.tone}
          data-testid="composer-hint"
          // A failure and a notice are both announced: a reader who sent a
          // message with the screen reader focused elsewhere still has to learn
          // that it did not go.
          role={hint.tone === "danger" ? "alert" : "status"}
        >
          {hint.text}
        </p>
      )}
      <div className="hz-composer__field">
        <textarea
          ref={setInput}
          className="hz-composer__input"
          value={text}
          rows={rowsFor(text)}
          placeholder={unread ? undefined : t("page.composer.placeholder")}
          aria-label={t("page.composer.placeholder")}
          aria-busy={unread ? true : undefined}
          data-testid="composer-input"
          data-draft-state={draftStateOf(props.value)}
          readOnly={locked}
          disabled={busy}
          onChange={onChange}
          onKeyDown={onKeyDown}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={onCompositionEnd}
        />
        <div className="hz-composer__actions">
          {streaming ? (
            <button
              type="button"
              className="hz-composer__stop"
              data-testid="composer-stop"
              disabled={!canStop}
              onClick={props.onStop}
            >
              {t("page.composer.stop")}
            </button>
          ) : (
            <button
              type="button"
              data-testid="composer-send"
              aria-label={t("page.composer.send")}
              disabled={!canSend}
              onClick={send}
            >
              {t("page.composer.send")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
