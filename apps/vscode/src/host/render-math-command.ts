/**
 * The panel's `/config render-math` command: the editor shell's half.
 *
 * ## What the command is
 *
 * A Markdown block's formulas are typeset into the page by the shared renderer,
 * so whether they are typeset at all is a display choice and nothing more. This
 * module maps the typed line to the editor's stored switch, writes it on `on` and
 * `off`, reads it on `status` and on a bare invocation, and answers the receipt
 * the panel draws.
 *
 * ## Why the switch is the committed host preference
 *
 * `./render-math-preference.ts` already owns where the value lives, what a read
 * returns and how a refused write is answered. This module does not reach
 * `globalState` itself and does not keep a second copy of the value: it asks that
 * host for the read and the write, so the panel's switch and this word cannot
 * disagree about what is stored.
 *
 * ## Why a write reports the readback
 *
 * `update` resolving means the editor accepted the value, not that a later read
 * returns it. The preference host writes, reads again and answers that value; the
 * receipt names it, never the boolean the reader asked for. A receipt built from
 * the request would claim a change nothing else in the panel can see.
 *
 * ## Why the binding is published here
 *
 * The panel's own display-preference channel carries the same switch to the
 * document that draws it, and the page link reads that channel without knowing
 * where the value lives. The binding happens here because this module is the one
 * that owns the switch: a build whose owner is never registered carries no
 * switch, which is exactly the state every other preference started in.
 */

import type { CommandReply } from "@haruyuki/core";

import {
  type PanelCommandDispatch,
  type PanelCommandScope,
} from "../shared/panel-command-messages.js";
import { bindRenderMathPreference } from "./panel-messages.js";
import {
  createRenderMathPreferenceHost,
  type RenderMathPreferenceHost,
} from "./render-math-preference.js";
import type { MementoLike } from "./system-reminder-preference.js";

/** The canonical path the shared command tree declares under `/config`. */
export const RENDER_MATH_COMMAND_PATH = "config render-math";

/** Every canonical path this dispatcher carries. */
export const RENDER_MATH_COMMAND_PATHS = Object.freeze({
  renderMath: RENDER_MATH_COMMAND_PATH,
} as const);

/**
 * The paths the panel's action table must carry for this command to arrive.
 *
 * Exported so the table reads this module instead of spelling the path a second
 * time: the advertised list and the accepted list cannot drift.
 */
export const RENDER_MATH_COMMAND_ACTION_PATHS: readonly string[] = Object.freeze([
  RENDER_MATH_COMMAND_PATH,
]);

/**
 * The sentence that keeps the display switch from being read as an engine switch;
 * the engine never consults this preference.
 */
export const RENDER_MATH_DISPLAY_NOTE =
  "this is a display preference only: the answer's text is unchanged either way.";

/** The usage line an argument this command does not take is answered with. */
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
 * Worded identically to the desktop window's, so a reader who uses both shells
 * reads one sentence rather than two versions of the same fact.
 */
export const RENDER_MATH_DEFAULT_NOTE =
  "No stored setting has been read yet, so this is the default (on), not a choice you made.";

/**
 * The receipt for one status reading.
 *
 * @param render the value the host read, or the default before one was read
 * @param known whether {@link render} is a value the host stated
 * @returns the line the panel draws
 */
export function renderMathStatusReceipt(render: boolean, known = true): string {
  const state = render
    ? `Formulas are typeset; ${RENDER_MATH_DISPLAY_NOTE}`
    : `Formulas are drawn as text; ${RENDER_MATH_DISPLAY_NOTE} Use /${RENDER_MATH_COMMAND_PATH} on to typeset them.`;

  return known ? state : `${state} ${RENDER_MATH_DEFAULT_NOTE}`;
}

/**
 * The receipt for one accepted write.
 *
 * @param render the value the host read back, not the value that was requested
 * @returns the line the panel draws
 */
export function renderMathReadbackReceipt(render: boolean): string {
  return `Formulas are now ${render ? "typeset" : "drawn as text"}; the host read back: ${render ? "on" : "off"}. ${RENDER_MATH_DISPLAY_NOTE}`;
}

/**
 * The receipt for one refused write.
 *
 * The previous value is named because a refused write changed nothing, and the
 * editor's own sentence follows it: only the editor can say why it refused.
 *
 * @param render the value the panel still holds
 * @param failure the editor's sentence for the refusal
 * @returns the line the panel draws
 */
export function renderMathFailureReceipt(render: boolean, failure: string): string {
  return `The formula setting was not stored; it is still ${render ? "on" : "off"}. ${failure}`;
}

/** The panel channel's half of the formula command. */
export interface RenderMathCommandDispatch extends PanelCommandDispatch {
  /**
   * @param path a canonical tree path
   * @returns whether this dispatcher carries it
   */
  handles(path: string): boolean;
}

/** What the dispatcher needs from the extension host. */
export interface RenderMathCommandDispatchDeps {
  /** `context.globalState`, or a fake with the same two calls. */
  readonly state: MementoLike;
  /** Diagnostic sink; codes only, never a stored value. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The one owner entry the chain registers. */
export interface RenderMathCommandOwner {
  /** The owner id the action table's row names. */
  readonly owner: "config";
  /** The dispatcher, read when a path is routed. */
  readonly current: () => RenderMathCommandDispatch;
}

/**
 * @param output the receipt text
 * @returns the answered reply the panel's reload classifier reads
 */
function answered(output: string): CommandReply {
  return { ok: true, completion: "answered", data: { output } };
}

/**
 * Build the panel's formula command over the editor's stored switch.
 *
 * @param deps the state store and an optional log handle
 * @returns the dispatcher the panel command chain routes the path to
 */
export function createRenderMathCommandDispatch(
  deps: RenderMathCommandDispatchDeps,
): RenderMathCommandDispatch {
  const host: RenderMathPreferenceHost = createRenderMathPreferenceHost(deps.state);

  // The panel's display-preference channel reads the same stored switch through
  // this binding: the conversation page draws its control from the value the host
  // publishes, and it never reads the state store itself.
  bindRenderMathPreference(host);

  /** @param code the diagnostic code @param detail optional structured fields */
  function report(code: string, detail?: Record<string, unknown>): void {
    try {
      deps.log?.(code, detail);
    } catch {
      // A diagnostic sink is not allowed to fail a command.
    }
  }

  /**
   * Run one typed line.
   *
   * @param args everything the reader typed after the path
   * @returns the receipt, never a throw
   */
  async function runWord(args: string): Promise<CommandReply> {
    const word = renderMathWordOf(args);

    if (word === null) return answered(RENDER_MATH_USAGE);

    if (word === "status") {
      const reading = host.read();

      return answered(renderMathStatusReceipt(reading.render, reading.known));
    }

    const written = await host.write(word === "on");

    if (!written.ok) {
      // The refusal changed nothing: the stored value is whatever the panel read
      // last, and it is what the receipt names beside the editor's sentence.
      report("RENDER_MATH_COMMAND_REFUSED");

      return answered(renderMathFailureReceipt(host.read().render, written.message));
    }

    return answered(renderMathReadbackReceipt(written.render));
  }

  return {
    handles(path: string): boolean {
      return path === RENDER_MATH_COMMAND_PATH;
    },

    run(_scope: PanelCommandScope, path: string, args: string): Promise<CommandReply> {
      // The chain asks only the owner its row names and checks `handles` first;
      // a path that still arrives here is refused like any path nobody claimed.
      if (path !== RENDER_MATH_COMMAND_PATH) {
        return Promise.resolve({
          ok: false,
          code: "COMMAND_UNKNOWN_CAPABILITY",
          detail: "this action is not carried by the render-math command",
        });
      }

      return runWord(args);
    },
  };
}

/**
 * Build the owner entry the panel command chain registers.
 *
 * @param deps the state store and an optional log handle
 * @returns the entry the activation adds to the chain's owners
 */
export function createRenderMathCommandOwner(
  deps: RenderMathCommandDispatchDeps,
): RenderMathCommandOwner {
  const dispatch = createRenderMathCommandDispatch(deps);

  return { owner: "config", current: () => dispatch };
}
