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
 */

import { useCallback, useEffect, useRef, type ReactElement } from "react";

import { useT } from "../../i18n/index.js";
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
  /** The text this conversation's draft holds. */
  readonly value: string;
  /** Called on every keystroke, with the new text. */
  readonly onChange: (next: string) => void;
  /** Send the current text. Not called for empty or whitespace-only input. */
  readonly onSend: () => void;
  /** Ask the engine to stop the running turn. */
  readonly onStop: () => void;
  /** What the composer is doing; drives the buttons and the hint row. */
  readonly state: ComposerState;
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
  const input = useRef<HTMLTextAreaElement>(null);

  // Composition is tracked in a ref as well as in state: the keydown handler
  // reads it in the same tick the IME commits, and a state update would not have
  // been flushed by then. The state pair only drives the caret-less redraw.
  const composing = useRef(false);

  const busy = props.state === "sending" || props.state === "streaming";
  const canSend = props.value.trim() !== "" && !busy;
  const canStop = props.state === "streaming";

  const send = useCallback((): void => {
    if (!canSend) return;

    props.onSend();
  }, [canSend, props.onSend]);

  useEffect(() => {
    // The box grows by whole lines, so the height is expressed as a row count
    // rather than a measured pixel height: a measured height would be a second
    // copy of the line height, which the density switch owns.
    if (input.current === null) return;

    input.current.rows = rowsFor(props.value);
  }, [props.value]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    // A candidate picker's Enter is not a send. Both spellings of "composing"
    // are checked: the property is not present on every build, and the legacy
    // keyCode reports the same state for engines that never set it.
    if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;

    if (event.key !== "Enter") return;

    if (event.shiftKey) return;

    event.preventDefault();
    send();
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
    <div className="hz-composer" data-state={props.state}>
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
          ref={input}
          className="hz-composer__input"
          value={props.value}
          rows={rowsFor(props.value)}
          placeholder={t("page.composer.placeholder")}
          aria-label={t("page.composer.placeholder")}
          data-testid="composer-input"
          disabled={busy}
          onChange={(event) => props.onChange(event.target.value)}
          onKeyDown={onKeyDown}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
        />
        <div className="hz-composer__actions">
          {canStop ? (
            <button
              type="button"
              className="hz-composer__stop"
              data-testid="composer-stop"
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
