/**
 * The desktop window's `/config render-math` command.
 *
 * These cases pin the four things the word can get wrong:
 *
 * - the mapping from a typed line to a word: bare and `status` read, `on` and
 *   `off` write, anything else is the usage line and no write at all;
 * - what a reading reports: the value the host read, never a value this module
 *   holds of its own;
 * - what an accepted write reports: the value the host read back, which this
 *   suite makes differ from the requested one so a receipt built from the
 *   request would fail;
 * - what a refused write reports: the value the pane still holds, beside the
 *   host's own sentence.
 *
 * The preference under the command is the committed controller, driven by a
 * scripted port, so the readback and failure arms are the real state machine's
 * and not a second fake of them.
 */

import { describe, expect, it, vi } from "vitest";

import { buildPaneCommandTransports } from "../agent-command-pane-wiring.js";
import {
  buildRenderMathCommandSection,
  RENDER_MATH_COMMAND_PATH,
  RENDER_MATH_DEFAULT_NOTE,
  RENDER_MATH_USAGE,
  renderMathWordOf,
} from "../render-math-command.js";
import {
  createRenderMathPreference,
  type RenderMathPreferencePort,
} from "../render-math-preference.js";

/** A port whose two calls answer from queues the case fills. */
function portFrom(
  reads: readonly unknown[],
  writes: readonly unknown[] = [],
): RenderMathPreferencePort {
  const readQueue = [...reads];
  const writeQueue = [...writes];

  return {
    read: vi.fn((): Promise<unknown> =>
      Promise.resolve(readQueue.length === 0 ? undefined : readQueue.shift()),
    ),
    write: vi.fn((): Promise<unknown> =>
      Promise.resolve(writeQueue.length === 0 ? undefined : writeQueue.shift()),
    ),
  };
}

/** A preference handle over one scripted port. */
function preferenceFrom(
  reads: readonly unknown[],
  writes: readonly unknown[] = [],
): ReturnType<typeof createRenderMathPreference> {
  return createRenderMathPreference({ port: portFrom(reads, writes) });
}

/**
 * Run one line through the section the pane composes.
 *
 * @param preference the scripted handle
 * @param args everything after the path
 * @returns the output the input area would draw
 */
async function runLine(
  preference: ReturnType<typeof createRenderMathPreference>,
  args: string,
): Promise<string | null> {
  const section = buildRenderMathCommandSection({ preference });
  const outcome = await section.run?.(RENDER_MATH_COMMAND_PATH, args);

  if (outcome === undefined || outcome.kind !== "completed") {
    throw new Error(`the command did not complete: ${JSON.stringify(outcome)}`);
  }

  return outcome.output;
}

describe("the word mapping", () => {
  it("reads the bare line as the status form", () => {
    expect(renderMathWordOf("")).toBe("status");
    expect(renderMathWordOf("   ")).toBe("status");
    expect(renderMathWordOf("status")).toBe("status");
  });

  it("accepts on and off in either case", () => {
    expect(renderMathWordOf("on")).toBe("on");
    expect(renderMathWordOf(" OFF ")).toBe("off");
  });

  it("refuses a word the terminal refuses", () => {
    expect(renderMathWordOf("maybe")).toBeNull();
    expect(renderMathWordOf("on now")).toBeNull();
    expect(renderMathWordOf("status extra")).toBeNull();
  });
});

describe("the status reading", () => {
  it("reports the value the host read", async () => {
    const preference = preferenceFrom([{ ok: true, render: false }]);

    const output = await runLine(preference, "status");

    expect(output).toContain("Formulas are drawn as plain text");
  });

  it("reports an on value with the path that turns it off", async () => {
    const preference = preferenceFrom([{ ok: true, render: true }]);

    const output = await runLine(preference, "");

    expect(output).toContain("Formulas are typeset");
    expect(output).not.toContain(RENDER_MATH_DEFAULT_NOTE);
  });

  it("names the default when no stored value has been read", async () => {
    // No read answer: the drawn value is the build default, and the receipt has
    // to say so rather than presenting it as a choice the reader made.
    const preference = preferenceFrom([]);

    const output = await runLine(preference, "status");

    expect(output).toContain(RENDER_MATH_DEFAULT_NOTE);
  });
});

describe("an accepted write", () => {
  it("reports the readback when the host stored what was requested", async () => {
    const preference = preferenceFrom([{ ok: true, render: false }], [{ ok: true }]);

    const output = await runLine(preference, "off");

    expect(output).toContain("drawn as plain text");
    expect(output).toContain("the host read back: off");
  });

  it("reports the readback, not the request, when the host stored another value", async () => {
    // The requested value is `on`; the host reads back `off`. A receipt built
    // from the request would say "typeset" here, and this case is what fails then.
    const preference = preferenceFrom([{ ok: true, render: false }], [{ ok: true }]);

    const output = await runLine(preference, "on");

    expect(output).toContain("the host read back: off");
    expect(output).not.toContain("the host read back: on");
  });

  it("writes the on word and reports the readback", async () => {
    const port = portFrom([{ ok: true, render: true }], [{ ok: true }]);
    const preference = createRenderMathPreference({ port });

    const output = await runLine(preference, "on");

    expect(port.write).toHaveBeenCalledWith(true);
    expect(output).toContain("the host read back: on");
  });
});

describe("a refused write", () => {
  it("keeps the previous value and states the host's sentence", async () => {
    const preference = preferenceFrom(
      [{ ok: true, render: true }],
      [{ ok: false, message: "the preferences file is read-only" }],
    );

    // The status reading is what puts the previous value in the preference; the
    // refused write must not move it.
    await runLine(preference, "status");

    const output = await runLine(preference, "off");

    expect(output).toContain("it is still on");
    expect(output).toContain("the preferences file is read-only");
    expect(output).not.toContain("the host read back");
    expect(preference.snapshot().render).toBe(true);
  });
});

describe("a word this command does not take", () => {
  it("answers the usage line and sends no write", async () => {
    const port = portFrom([]);
    const preference = createRenderMathPreference({ port });
    const section = buildRenderMathCommandSection({ preference });

    const outcome = await section.run?.(RENDER_MATH_COMMAND_PATH, "maybe");

    expect(outcome).toEqual({ kind: "completed", output: RENDER_MATH_USAGE });
    expect(port.write).not.toHaveBeenCalled();
    expect(port.read).not.toHaveBeenCalled();
  });
});

describe("the section's advertised path", () => {
  it("answers only the canonical path", async () => {
    const preference = preferenceFrom([]);
    const section = buildRenderMathCommandSection({ preference });

    expect(section.supports?.(RENDER_MATH_COMMAND_PATH)).toBe(true);
    expect(section.supports?.("config stream")).toBe(false);
    expect(await section.run?.("config stream", "")).toEqual({
      kind: "refused",
      reason: null,
    });
  });
});

describe("the pane wiring", () => {
  /** One pane's inputs, with whatever the case overrides. */
  function inputOf(overrides: Record<string, unknown> = {}) {
    return {
      session: undefined,
      bridge: { invoke: () => Promise.resolve({}) },
      agentId: null,
      conversationId: null,
      home: null,
      generation: null,
      claim: () => null,
      ...overrides,
    } as Parameters<typeof buildPaneCommandTransports>[0];
  }

  it("offers the word as soon as the window has a bridge", () => {
    const slot = buildPaneCommandTransports(inputOf());

    expect(slot?.supports(RENDER_MATH_COMMAND_PATH)).toBe(true);
  });

  it("offers nothing without a bridge", () => {
    const slot = buildPaneCommandTransports(inputOf({ bridge: null }));

    expect(slot?.supports(RENDER_MATH_COMMAND_PATH)).not.toBe(true);
  });
});
