/**
 * The command that takes over a directory another Haruyuki window holds.
 *
 * Why it is its own module
 *   The question, the second confirmation and the evidence-gated stop are the
 *   takeover flow's. What a command adds is the entry work around them: reading
 *   the home this window would serve next, and telling the reader why a
 *   confirmed takeover did not happen. That is a small table of answers, and it
 *   is the only part of this path that needs no editor -- so it is testable in
 *   a plain `node` test while the two modals stay in the host layer.
 *
 * Why the home is read, not taken from an argument
 *   A takeover frees the directory the next start would read; the cursor refuses
 *   any other path rather than stopping a process for a home this window is not
 *   about to use. A palette call carries no argument at all, so the home comes
 *   from the persisted choice, read through the cursor so the two cannot
 *   disagree about which directory that is.
 *
 * Why some answers say nothing
 *   Cancelling and closing are answers to the question, not failures. A reader
 *   who dismissed a modal is not told that they dismissed it. Everything else
 *   carries a cause the reader can act on: the directory is free already, choose
 *   the home first, wait for the running change, or pick another directory.
 *
 * Why the refusal copy is the takeover flow's
 *   A refusal often names an event the flow already has a sentence for: a stop
 *   the evidence gate declined, a stop that failed, or a takeover whose start
 *   did not bring an engine up. Those sentences resolve through the same
 *   translator and the same English table the two dialogs read, so this module
 *   imports the flow's resolver instead of spelling a second copy -- a
 *   translation lands once and the editor's chrome and its modals agree. The
 *   answers that are this command's alone -- whether this window can serve that
 *   home, whether it is the home the next start would read, whether a change is
 *   still running -- stay beside the branches that give them.
 */

import type { HomeTakeoverResult } from "./controller-contract.js";
import type { ShellLog } from "./log.js";
import { takeoverSentence, type HomeTakeoverTranslate } from "./takeover-home.js";

/** Command that takes over the engine directory another window holds. */
export const COMMAND_TAKE_OVER_HOME = "haruyuki.takeOverHome";

/** What the command needs from the activation. */
export interface HomeTakeoverCommandDeps {
  /** The home the next start would read, after the persisted choice is loaded. */
  readonly loadedHome: () => Promise<string>;
  /** The controller's confirmed takeover; the flow asks its own two questions. */
  readonly takeOver: (home: string) => Promise<HomeTakeoverResult>;
  /** Reveal the panel the takeover just connected. */
  readonly openPanel: () => void;
  /** The home picker's page, for the reader who chose another directory. */
  readonly openSettingsPage: () => void;
  /** One refusal sentence in the editor's own chrome. */
  readonly notify: (message: string) => void;
  /** Resolved copy; absent means the module's English defaults. */
  readonly translate?: HomeTakeoverTranslate;
  /** Diagnostic sink; never user-facing. */
  readonly log?: ShellLog;
}

/**
 * What one refused takeover tells the reader, or `null` when it says nothing.
 *
 * @param result the cursor's answer
 * @param translate the injected translator, when the shell has one
 * @returns the sentence to show, if this refusal needs one
 */
function refusalSentenceOf(
  result: HomeTakeoverResult,
  translate?: HomeTakeoverTranslate,
): string | null {
  if (result.kind === "started") return null;

  switch (result.reason) {
    case "cancelled":
    case "closed":
    case "choose-directory":
      return null;
    case "no-holder":
      return "No other Haruyuki is using this engine directory.";
    case "not-configured":
      return "This build cannot take over another window's engine directory.";
    case "not-current":
      return "That directory is not the home this window would use. Choose it as the home first.";
    case "busy":
      return "Another home change is still running. Try again when it finishes.";
    case "refused":
    case "kill-failed":
      // The flow resolved this answer already: its `detail` is the catalogue's
      // sentence for the reason, and the core's own prose stayed in the log.
      // Only a refusal that arrived without one needs the module's fallback.
      return result.detail === undefined || result.detail.trim() === ""
        ? takeoverSentence(
            result.reason === "kill-failed"
              ? "error.runtimeHomeTakeOverKillFailed"
              : "error.runtimeHomeTakeOverRefused",
            translate,
          )
        : result.detail;
    case "start-failed":
      // The directory was taken over and the start that followed brought no
      // engine up. That is its own event rather than a failed takeover, so the
      // catalogue names it and the child's own reason stays in the log line
      // above instead of being shown as the answer.
      return takeoverSentence("error.runtimeHomeTakeOverStartFailed", translate);
  }
}

/**
 * Build the command handler.
 *
 * @param deps the cursor's two verbs, the two editor surfaces, the copy and the log
 * @returns the handler the activation registers
 */
export function createTakeOverHomeCommand(deps: HomeTakeoverCommandDeps): () => Promise<void> {
  const translate = deps.translate;

  return async (): Promise<void> => {
    let result: HomeTakeoverResult;

    try {
      result = await deps.takeOver(await deps.loadedHome());
    } catch (error) {
      // `takeOverHome` answers its refusals as values; a throw here is a bug
      // above it, and the reader still needs one sentence rather than a stack.
      deps.log?.failure("HOST_HOME_TAKEOVER_COMMAND_FAILED", error);
      deps.notify(takeoverSentence("error.runtimeHomeTakeOverRefused", translate));

      return;
    }

    if (result.kind === "started") {
      deps.log?.event("HOST_HOME_TAKEOVER_STARTED", {
        enginePid: result.enginePid,
        staleRecovery: result.staleRecovery,
      });
      deps.openPanel();

      return;
    }

    deps.log?.event("HOST_HOME_TAKEOVER_KEPT", {
      reason: result.reason,
      ...(result.code === undefined ? {} : { code: result.code }),
      // The child's sentence names the process that did not come up; the reader
      // reads the catalogue's sentence for the event, so the reason is kept for
      // the log rather than dropped.
      ...(result.detail === undefined ? {} : { detail: result.detail }),
    });

    // The reader asked for another directory: the settings page owns the picker,
    // the confirmation and the trial that adopts one, so this hands over instead
    // of growing a second copy of that sequence here.
    if (result.reason === "choose-directory") {
      deps.openSettingsPage();

      return;
    }

    const sentence = refusalSentenceOf(result, translate);

    if (sentence !== null) deps.notify(sentence);
  };
}
