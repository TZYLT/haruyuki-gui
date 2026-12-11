/**
 * The command that reveals the log a failure notice is talking about.
 *
 * The shell already owns one output channel (`./log.ts`), and every diagnostic
 * line a notice could be explained by is written there. This command is the
 * second half of "name a failure": a crash notice offers recovery and this, and
 * a reader who has to paste something into an issue needs the channel on screen
 * rather than a path they have to find.
 *
 * It is a command rather than a callback so the same step is reachable three
 * ways: the notice's button, the palette, and any future surface that can run a
 * command id. The channel is injected, so this module runs without an editor and
 * a build with no channel answers `false` instead of pretending to have opened
 * something.
 */

/** The one ability this module needs from the log it reveals. */
export interface RevealableLog {
  /** Bring the channel on screen; never throws. */
  show(): void;
}

/**
 * Build the handler the activation registers under `haruyuki.openLogs`.
 *
 * A missing log is not an error a reader can act on, so it is answered as
 * `false`: the notice that offered the button is still on screen, and an error
 * dialog about a log that does not exist would replace one problem with another.
 *
 * @param log the shell's log, or `null` when this build has none
 * @returns the command handler
 */
export function createOpenLogsCommand(log: RevealableLog | null): () => boolean {
  return (): boolean => {
    if (log === null) return false;

    log.show();

    return true;
  };
}
