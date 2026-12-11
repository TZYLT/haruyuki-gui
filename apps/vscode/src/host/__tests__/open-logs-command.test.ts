/**
 * The command that reveals the log a failure notice is talking about.
 *
 * The channel and the handler are both plain values here: this module's whole
 * job is deciding whether a reveal happened, and an editor mock would only make
 * that decision harder to see.
 */

import { describe, expect, it } from "vitest";

import { createOpenLogsCommand } from "../open-logs-command.js";

/** A log that records how often it was revealed. */
function logDouble(): { show(): void; shown: number } {
  return {
    shown: 0,
    show(): void {
      this.shown += 1;
    },
  };
}

describe("the open-logs command", () => {
  it("reveals the channel it was built over", () => {
    const log = logDouble();
    const run = createOpenLogsCommand(log);

    expect(run()).toBe(true);
    expect(log.shown).toBe(1);
  });

  it("answers false rather than throwing when the build has no channel", () => {
    // The notice that offered the button is still on screen; an error dialog
    // about a log that does not exist would replace one problem with another.
    expect(createOpenLogsCommand(null)()).toBe(false);
  });

  it("is a repeatable reveal, not a one-shot", () => {
    const log = logDouble();
    const run = createOpenLogsCommand(log);

    run();
    run();

    expect(log.shown).toBe(2);
  });
});
