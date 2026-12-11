/**
 * The panel's keyboard translation: one `onData` payload in, the bytes that may
 * travel out (or null).
 *
 * Why this is its own module
 *   It is the whole keyboard path and it holds no state, so it can be exercised
 *   directly with the exact record xterm hands over -- which is what makes the
 *   composition rule and the modifier rule assertable in jsdom at all.
 */

import { translateKey } from "./exit.js";

/**
 * Turn one `onData` payload into the bytes that should travel, or `null`.
 *
 * Pulled out of the panel because it is the whole keyboard path and it cannot be
 * reached through a DOM test: jsdom does not run xterm's key handling far enough
 * to fire `onData`, so a test that pressed a key would assert on nothing. As a
 * function it is exercised directly, with the exact record xterm would hand over,
 * and the panel's effect holds no decision of its own -- it only calls this.
 *
 * `domEvent` is the KeyboardEvent xterm saw for the same stroke. It is nullable
 * because a payload can outlive its event: a test, or a synthetic write, produces
 * data with no DOM event behind it, and the modifiers of a missing event are all
 * false rather than unknown.
 *
 * @param input the payload and the stroke it came from
 * @returns the bytes to send, or `null` for "nothing travels"
 */
export function decisionForStroke(input: {
  readonly key: string;
  readonly domEvent: KeyboardEvent | null;
  readonly data: string;
  readonly isComposing: boolean;
}): string | null {
  const event = input.domEvent;

  return translateKey({
    key: input.key,
    data: input.data,
    ctrlKey: event?.ctrlKey === true,
    shiftKey: event?.shiftKey === true,
    altKey: event?.altKey === true,
    metaKey: event?.metaKey === true,
    isComposing: input.isComposing,
  });
}
