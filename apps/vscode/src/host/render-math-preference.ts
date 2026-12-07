/**
 * The formula-rendering switch this editor shell persists.
 *
 * Why the extension's own state and not a contributed setting
 *   A display choice made from inside the panel is not a setting a reader should
 *   have to find in the editor's settings tree: a contributed entry would add a
 *   second place to look for it without adding anything the panel cannot do.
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
 *   display-preference channel lives with the panel vocabulary; this file is the
 *   storage half, and the composition root binds it to `context.globalState`.
 */

/** The memento key the switch is stored under, prefixed by this extension's use. */
export const RENDER_MATH_STATE_KEY = "renderMath.enabled";

/**
 * What a reader sees before the store has answered.
 *
 * On, deliberately, and it must equal `DEFAULT_RENDER_MATH` in `@haruyuki/ui`:
 * the shared page states the same default, and a block whose text is Markdown
 * promises that its formulas are typeset. This process is Node-side and must not
 * import React, so the value is restated here rather than imported; the test
 * beside this module pins the two together.
 */
export const DEFAULT_RENDER_MATH = true;

/**
 * The sentence shown when the editor refuses a write without one of its own.
 *
 * An error with a message wins, because the editor's message can name the reason;
 * this fallback exists for the failure that carries no text and says only what is
 * certainly true.
 */
export const RENDER_MATH_SAVE_FAILED = "Your formula rendering setting could not be saved.";

// The memento slice the reminder switch already declares, so this shell has one
// structural answer to "what is a state store" rather than two that could drift.
import type { MementoLike } from "./system-reminder-preference.js";

/** What one read reports: the switch, and whether it was stored or defaulted. */
export interface RenderMathPreferenceReading {
  /** Whether formulas are currently typeset. */
  readonly render: boolean;
  /**
   * Whether {@link render} is a value the store holds.
   *
   * `false` means {@link render} is
   * {@link DEFAULT_RENDER_MATH} because nothing was ever stored, not because the
   * reader chose it. A surface that stated the default will then say so instead of
   * drawing a switch that reads as their own setting.
   */
  readonly known: boolean;
}

/** What a write reports: the stored value, or why it could not be confirmed. */
export type RenderMathWriteAnswer =
  | { readonly ok: true; readonly render: boolean }
  | { readonly ok: false; readonly message: string };

/** The storage half the display-preference channel and the command both read. */
export interface RenderMathPreferenceHost {
  /** The stored switch and whether it was stored. Synchronous, like the memento. */
  read(): RenderMathPreferenceReading;
  /**
   * Store one switch and answer what the store reads back.
   *
   * @param render the requested state
   * @returns the stored state, or the host's sentence for a refused write
   */
  write(render: boolean): Promise<RenderMathWriteAnswer>;
}

/** @param error a rejected update @returns the editor's own sentence, if it had one */
function sentenceFor(error: unknown): string {
  return error instanceof Error && error.message.trim().length > 0
    ? error.message
    : RENDER_MATH_SAVE_FAILED;
}

/**
 * Bind the switch to the editor's state store.
 *
 * @param state `context.globalState`, or a fake with the same two calls
 * @returns the port the channel reads at publish time and writes on a toggle
 */
export function createRenderMathPreferenceHost(state: MementoLike): RenderMathPreferenceHost {
  /** Read the stored value; anything that is not a boolean is "nothing stored". */
  function read(): RenderMathPreferenceReading {
    const stored = state.get<unknown>(RENDER_MATH_STATE_KEY, undefined);

    return typeof stored === "boolean"
      ? { render: stored, known: true }
      : { render: DEFAULT_RENDER_MATH, known: false };
  }

  return {
    read,

    async write(render: boolean): Promise<RenderMathWriteAnswer> {
      try {
        await state.update(RENDER_MATH_STATE_KEY, render);
      } catch (error: unknown) {
        return { ok: false, message: sentenceFor(error) };
      }

      // The value the store reads back, not the one this call asked for: an
      // editor that coerced, dropped or replaced the value is reported as it is.
      return { ok: true, render: read().render };
    },
  };
}
