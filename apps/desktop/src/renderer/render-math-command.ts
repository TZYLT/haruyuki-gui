/**
 * The desktop window's half of `/config render-math`.
 *
 * ## What this command is
 *
 * A Markdown answer may contain formulas, and whether this window typesets them is
 * a display choice and nothing else: the text already reaches the page as
 * Markdown. The terminal's `/config render-math` is the same choice for its
 * transcript, and this module is the window's word for it: `status` reports the
 * stored value, `on` and `off` ask the host to store one, and a bare invocation is
 * the status reading, exactly like the terminal's handler.
 *
 * ## Why the preference module, not the channel, is imported
 *
 * The persisted value, its readback rule, the refusal sentence and the guard
 * against a late answer all live in `./render-math-preference.ts`. This module is
 * the command surface over that handle: it maps one typed line to one call and
 * turns the answer into the receipt the input area draws. It never touches
 * storage and never names the preferences channel, so the same state machine
 * serves the page's switch and this word without a second spelling of "what was
 * stored".
 *
 * ## Why the receipt states the readback, never the request
 *
 * A write may be accepted by the channel and still not be what the host holds --
 * a coerce, a race with another window, a failure after the store accepted the
 * shape. The controller answers `set` with the value it read back, and that value
 * is what the receipt names. A receipt built from the requested boolean would
 * report a change the reader could not see anywhere else.
 *
 * ## Why a bare invocation reads instead of toggling
 *
 * The terminal's handler reports the current state for `/config render-math` with
 * no argument, and a toggle would make the same typed line mean "on" in one window
 * and "off" in another depending on a value the reader may not know. Reporting is
 * the only reading that is the same act whatever the stored value is.
 */

import type { ReloadCommandResult } from "@haruyuki/ui";

import type { PaneCommandSection } from "./conversation-command-composition.js";
import {
  createPrefsRenderMathPort,
  createRenderMathPreference,
  type RenderMathBridgeLike,
  type RenderMathPreference,
} from "./render-math-preference.js";

/** The canonical path the shared command tree declares under `/config`. */
export const RENDER_MATH_COMMAND_PATH = "config render-math";

/** The usage line an argument the command does not take is answered with. */
export const RENDER_MATH_USAGE = `usage: /${RENDER_MATH_COMMAND_PATH} [on|off|status]`;

/** The three words, plus the bare line, that this command accepts. */
export type RenderMathWord = "status" | "on" | "off";

/**
 * Read the word after the path.
 *
 * A bare invocation is the status reading; one word, in either case, is the form
 * the terminal accepts; anything else is `null`, which the run answers with the
 * usage line instead of guessing at a verb.
 *
 * @param args everything the reader typed after the path
 * @returns the word, or `null` when the line is not one this command takes
 */
export function renderMathWordOf(args: string): RenderMathWord | null {
  const words = args
    .trim()
    .split(/\s+/u)
    .filter((word) => word !== "");

  if (words.length === 0) return "status";
  if (words.length > 1) return null;

  const word = words[0]?.toLowerCase();

  return word === "status" || word === "on" || word === "off" ? word : null;
}

/**
 * The sentence that states the build's default when no stored value was read.
 *
 * Only drawn while the drawn value is the default rather than an answer: naming a
 * default beside a value the host just stated would describe a choice that is not
 * in force any more.
 */
export const RENDER_MATH_DEFAULT_NOTE =
  "No stored setting has been read yet, so this is the default (on), not a choice you made.";

/**
 * The receipt for one status reading.
 *
 * @param render the value the host read back, or the default before one arrived
 * @param known whether {@link render} is a value the host stated
 * @returns the line the input area draws
 */
export function renderMathStatusReceipt(render: boolean, known = true): string {
  const state = render
    ? "Formulas are typeset in this window."
    : `Formulas are drawn as plain text in this window. Use /${RENDER_MATH_COMMAND_PATH} on to typeset them.`;

  return known ? state : `${state} ${RENDER_MATH_DEFAULT_NOTE}`;
}

/**
 * The receipt for one accepted write.
 *
 * @param render the value the host read back, not the value that was requested
 * @returns the line the input area draws
 */
export function renderMathReadbackReceipt(render: boolean): string {
  return `Formulas are now ${render ? "typeset" : "drawn as plain text"}; the host read back: ${render ? "on" : "off"}.`;
}

/**
 * The receipt for one refused write.
 *
 * The previous value is named because the failed write changed nothing, and the
 * host's own sentence follows it: only the host can say which refusal happened.
 *
 * @param render the value the window still holds
 * @param failure the host's sentence for the refusal
 * @returns the line the input area draws
 */
export function renderMathFailureReceipt(render: boolean, failure: string): string {
  return `The formula setting was not stored; it is still ${render ? "on" : "off"}. ${failure}`;
}

/** The slice of the committed controller this command uses. */
export type RenderMathCommandPreference = Pick<
  RenderMathPreference,
  "open" | "set" | "snapshot" | "known"
>;

/** What {@link buildRenderMathCommandSection} needs. */
export interface RenderMathCommandSectionInput {
  /** The window's preference handle, from the committed controller. */
  readonly preference: RenderMathCommandPreference;
}

/** What {@link createRenderMathCommand} needs from the window. */
export interface RenderMathCommandWiring {
  /** The preload bridge the preferences channel is reachable through. */
  readonly bridge: RenderMathBridgeLike;
}

/**
 * Run one typed line.
 *
 * @param preference the window's preference handle
 * @param args everything the reader typed after the path
 * @returns what the run came to
 */
async function runRenderMathWord(
  preference: RenderMathCommandPreference,
  args: string,
): Promise<ReloadCommandResult> {
  const word = renderMathWordOf(args);

  if (word === null) return { kind: "completed", output: RENDER_MATH_USAGE };

  if (word === "status") {
    await preference.open();

    return {
      kind: "completed",
      output: renderMathStatusReceipt(preference.snapshot().render, preference.known),
    };
  }

  const render = await preference.set(word === "on");
  const { failure } = preference.snapshot();

  return {
    kind: "completed",
    output:
      failure === null
        ? renderMathReadbackReceipt(render)
        : renderMathFailureReceipt(render, failure),
  };
}

/**
 * Build the section one pane contributes to its command slot.
 *
 * @param input the window's preference handle
 * @returns the section the pane's slot composes
 */
export function buildRenderMathCommandSection(
  input: RenderMathCommandSectionInput,
): PaneCommandSection {
  return {
    supports: (path: string): boolean => path === RENDER_MATH_COMMAND_PATH,
    run: (path: string, args: string): Promise<ReloadCommandResult> =>
      path === RENDER_MATH_COMMAND_PATH
        ? runRenderMathWord(input.preference, args)
        : Promise.resolve({ kind: "refused", reason: null }),
  };
}

/**
 * Build the section over the window's bridge.
 *
 * This is the one place the production port is named: the composition root hands
 * a real bridge, and a test hands the pure {@link buildRenderMathCommandSection}
 * a scripted controller instead, so nothing below this line is needed to exercise
 * the word's behaviour.
 *
 * @param wiring the preload bridge
 * @returns the section the pane's slot composes
 */
export function createRenderMathCommand(wiring: RenderMathCommandWiring): PaneCommandSection {
  const preference = createRenderMathPreference({
    port: createPrefsRenderMathPort(wiring.bridge),
  });

  return buildRenderMathCommandSection({ preference });
}
