/**
 * The barrier that holds the quit open until the on-disk stores have drained.
 *
 * The defect this suite pins
 *   Closing the window destroys the renderer, and a draft still inside the page's
 *   debounce is submitted over the draft channel by the page's own `pagehide`
 *   handler. The composition root used to close the layout wiring with `void`, so
 *   `app.quit()` could run while the draft store still had that write queued: the
 *   draft was on screen, was sent, and never reached the file. The preference
 *   store was awaited but had no deadline, so the opposite failure -- a store that
 *   never settles -- held the quit open forever.
 *
 * What each case is evidence for
 *   The order case pins that the layout (which owns the draft store) closes before
 *   the preferences and that nothing resolves early. The deadline case pins that
 *   an unresponsive store ends the wait instead of the window. The rejection case
 *   pins that one failed store does not skip the other, and the empty case pins
 *   that a quit with nothing to flush neither waits nor throws.
 */

import { describe, expect, it } from "vitest";

import {
  CLOSE_FLUSH_TIMEOUT_MS,
  settleCloseFlush,
  type CloseFlushHost,
  type CloseFlushRecord,
} from "../close-flush.js";

/** A sink that drops the record: the default writes to stderr, which a test need not. */
const silentLog = (): void => undefined;

/** One subsystem's close, recording the call where the assertion can see it. */
function recorder(calls: string[], name: string): { close(): Promise<void> } {
  return {
    close: async () => {
      calls.push(name);
    },
  };
}

describe("settleCloseFlush", () => {
  it("closes the layout before the preferences and resolves only after both", async () => {
    const calls: string[] = [];
    let releaseLayout: (() => void) | undefined;
    const layoutClosed = new Promise<void>((resolve) => {
      releaseLayout = resolve;
    });

    const host: CloseFlushHost = {
      layout: {
        close: async () => {
          calls.push("layout");

          await layoutClosed;

          calls.push("layout-drained");
        },
      },
      prefs: recorder(calls, "prefs"),
    };

    let finished = false;

    const waiting = settleCloseFlush(host, { timeoutMs: 1_000, log: silentLog }).then((outcome) => {
      finished = true;

      return outcome;
    });

    // The layout's close is open and the preferences have not been touched: a
    // barrier that resolved here would let the process exit mid-drain.
    await new Promise((resolve) => setTimeout(resolve, 5));

    expect(calls).toEqual(["layout"]);
    expect(finished).toBe(false);

    releaseLayout?.();

    const outcome = await waiting;

    expect(calls).toEqual(["layout", "layout-drained", "prefs"]);
    expect(outcome).toEqual({ settled: true, failed: [] });
  });

  it("gives a message that was already sent one turn before the stores close", async () => {
    const calls: string[] = [];
    const host: CloseFlushHost = {
      layout: recorder(calls, "layout"),
      prefs: recorder(calls, "prefs"),
    };

    // Stands in for the page's last draft write: it was handed to the process
    // before the quit, and it must be handled before the store it writes to is
    // closed and the process leaves.
    const delivered = new Promise<void>((resolve) => {
      setTimeout(() => {
        calls.push("draft-write");
        resolve();
      }, 0);
    });

    await Promise.all([delivered, settleCloseFlush(host, { timeoutMs: 1_000, log: silentLog })]);

    expect(calls).toEqual(["draft-write", "layout", "prefs"]);
  });

  it("stops waiting at the deadline instead of holding the quit open", async () => {
    const calls: string[] = [];
    const records: CloseFlushRecord[] = [];
    const started = Date.now();

    const outcome = await settleCloseFlush(
      {
        layout: {
          close: () => new Promise<void>(() => undefined),
        },
        prefs: recorder(calls, "prefs"),
      },
      { timeoutMs: 20, log: (record) => records.push(record) },
    );

    // The hung store is the first step, so nothing behind it may run: the point of
    // the deadline is that the process leaves rather than waits for a store that
    // does not answer.
    expect(calls).toEqual([]);
    expect(outcome.settled).toBe(false);
    expect(Date.now() - started).toBeLessThan(CLOSE_FLUSH_TIMEOUT_MS);

    // The timeout is the case nobody can see from the window, so it has to leave a
    // record: the quit ended on the deadline, not because the store drained.
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      event: "shell.close-flush",
      level: "warn",
      settled: false,
      timedOut: true,
      failed: [],
      timeoutMs: 20,
    });
  });

  it("keeps closing the other store when one of them rejects", async () => {
    const calls: string[] = [];
    const records: CloseFlushRecord[] = [];

    const outcome = await settleCloseFlush(
      {
        layout: {
          close: async () => {
            calls.push("layout");

            throw new Error("the draft file could not be written");
          },
        },
        prefs: recorder(calls, "prefs"),
      },
      { timeoutMs: 1_000, log: (record) => records.push(record) },
    );

    expect(calls).toEqual(["layout", "prefs"]);
    expect(outcome).toEqual({ settled: true, failed: ["layout"] });

    // A rejected close is reported while the quit continues, so the record names
    // the subsystem rather than only saying the shutdown was not clean.
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      event: "shell.close-flush",
      level: "warn",
      settled: true,
      timedOut: false,
      failed: ["layout"],
    });
  });

  it("records a clean settle so a silent quit is distinguishable from a lost log", async () => {
    const records: CloseFlushRecord[] = [];

    await settleCloseFlush(
      { layout: recorder([], "layout"), prefs: recorder([], "prefs") },
      { timeoutMs: 1_000, log: (record) => records.push(record) },
    );

    expect(records).toEqual([
      {
        event: "shell.close-flush",
        level: "info",
        settled: true,
        timedOut: false,
        failed: [],
        timeoutMs: 1_000,
      },
    ]);
  });

  it("resolves at once when neither subsystem was built", async () => {
    const outcome = await settleCloseFlush(
      { layout: null, prefs: null },
      { timeoutMs: 1_000, log: silentLog },
    );

    expect(outcome).toEqual({ settled: true, failed: [] });
  });

  it("closes the one subsystem that exists when the other never started", async () => {
    const calls: string[] = [];

    const outcome = await settleCloseFlush(
      { layout: null, prefs: recorder(calls, "prefs") },
      { timeoutMs: 1_000, log: silentLog },
    );

    expect(calls).toEqual(["prefs"]);
    expect(outcome).toEqual({ settled: true, failed: [] });
  });
});
