/**
 * The webview's copy of the formula switch: what the host stated, and how a
 * control asks to change it.
 *
 * ## Why a store rather than component state
 *
 * The value arrives from the host between a render and its effect: the host
 * publishes the settled preference in answer to the document's request, and a
 * consumer built from `useState` would either miss that answer or overwrite it.
 * An external store read through `useSyncExternalStore` is the shape the display
 * pair next door already uses, and for the same reason.
 *
 * ## Why the initial reading is the shared default and `known: false`
 *
 * The shared page states that formulas are typeset unless a host says otherwise,
 * and a document waiting for its first answer must draw exactly that. `known`
 * travels with the value so the page can say the state is the default rather than
 * a choice the reader made; `false` here means "nothing has answered yet", which
 * is the truth at mount.
 *
 * ## Why the switch is not optimistic
 *
 * `choose` only asks. The editor may refuse the write, and the page draws what
 * the host read back -- so a refusal leaves the switch where it was and the
 * failure sentence beside it comes from the host that refused.
 */

import { DEFAULT_RENDER_MATH, type RenderMathReading } from "@haruyuki/ui";

/**
 * What one reading holds.
 *
 * No verb travels with it: this is what the host stated, and the component that
 * asks for a change owns the request. Keeping `onChange` out of the snapshot is
 * what makes the value comparable between reads, which is the contract the React
 * hook depends on.
 */
export type RenderMathSnapshot = Omit<RenderMathReading, "onChange">;

/** The reading a document draws before its host has answered. */
export const INITIAL_RENDER_MATH: RenderMathSnapshot = Object.freeze({
  render: DEFAULT_RENDER_MATH,
  known: false,
  failure: null,
});

/** The switch a page reads, and the one way it asks to change it. */
export interface RenderMathStore {
  /** The reading the page draws; stable between changes. */
  getSnapshot(): RenderMathSnapshot;

  /**
   * Observe changes.
   *
   * @param listener called synchronously after a change
   * @returns a function that removes this listener; calling it twice is safe
   */
  subscribe(listener: (reading: RenderMathSnapshot) => void): () => void;

  /**
   * Adopt a reading the host published, without asking for it back.
   *
   * @param published what the host stated
   */
  adopt(published: RenderMathSnapshot): void;

  /**
   * Adopt the state a control asked for and ask the host to remember it.
   *
   * The reading is not moved here: the host answers with what the store read
   * back, and a switch painted from the request would announce a change the store
   * never took.
   *
   * @param render the state the control asks for
   */
  choose(render: boolean): void;

  /** Ask the host to state the settled preference again. */
  request(): void;
}

/** Webview to host: state the display preference this document should draw. */
export interface RenderMathRequestMessage {
  readonly kind: "display.prefs.request";
}

/**
 * Webview to host: the formula switch a control moved.
 *
 * Only the switch is named. The host's reader accepts a message that names one
 * axis alone, and restating the theme pair here would make a formula click
 * re-write a pair nobody touched.
 */
export interface RenderMathChangeMessage {
  readonly kind: "display.prefs.set";
  readonly renderMath: boolean;
}

/**
 * Build the store over the reading this document starts from.
 *
 * @param post one request or one change, on the channel this session already uses
 * @returns the store the panel reads
 */
export function createRenderMathStore(
  post: (message: RenderMathRequestMessage | RenderMathChangeMessage) => void,
): RenderMathStore {
  let state: RenderMathSnapshot = INITIAL_RENDER_MATH;

  const listeners = new Set<(reading: RenderMathSnapshot) => void>();

  /**
   * Replace the reading and wake every reader, or leave them asleep when nothing
   * moved -- `useSyncExternalStore` needs the same object between reads.
   *
   * @param next the reading to show
   */
  function show(next: RenderMathSnapshot): void {
    if (
      next.render === state.render &&
      next.known === state.known &&
      next.failure === state.failure
    ) {
      return;
    }

    state = next;

    for (const listener of [...listeners]) {
      try {
        listener(state);
      } catch {
        // One reader's bug must not skip the others; there is no log here.
      }
    }
  }

  return {
    getSnapshot(): RenderMathSnapshot {
      return state;
    },

    subscribe(listener: (reading: RenderMathSnapshot) => void): () => void {
      listeners.add(listener);

      let subscribed = true;

      return () => {
        if (!subscribed) return;

        subscribed = false;
        listeners.delete(listener);
      };
    },

    adopt(published: RenderMathSnapshot): void {
      show(published);
    },

    choose(render: boolean): void {
      post({ kind: "display.prefs.set", renderMath: render });
    },

    request(): void {
      post({ kind: "display.prefs.request" });
    },
  };
}
