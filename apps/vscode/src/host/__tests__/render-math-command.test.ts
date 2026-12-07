/**
 * The panel's `/config render-math` command in the editor shell.
 *
 * These cases pin the four things the desktop half pins, over the committed host
 * preference: the word mapping, the status reading (including the default note
 * before anything is stored), the readback a write reports -- made to differ from
 * the request so a request-built receipt fails -- and a refused write that keeps
 * the stored value beside the editor's sentence.
 *
 * The last group proves the row and the owner meet: the chain routes the path the
 * table names to this dispatcher.
 */

import { describe, expect, it, vi } from "vitest";

import { createPanelCommandChain } from "../panel-command-chain.js";
import {
  createRenderMathCommandDispatch,
  createRenderMathCommandOwner,
  RENDER_MATH_COMMAND_PATH,
  RENDER_MATH_DEFAULT_NOTE,
  RENDER_MATH_DISPLAY_NOTE,
  RENDER_MATH_USAGE,
  renderMathStatusReceipt,
  renderMathWordOf,
} from "../render-math-command.js";
import { RENDER_MATH_STATE_KEY } from "../render-math-preference.js";
import type { MementoLike } from "../system-reminder-preference.js";

/** A state store a case can seed, make refuse a write, or make ignore one. */
function stateFrom(
  stored: boolean | undefined,
  options: { readonly refuseWrite?: boolean; readonly ignoreWrite?: boolean } = {},
): { readonly state: MementoLike; readonly update: ReturnType<typeof vi.fn> } {
  const values = new Map<string, unknown>();

  if (stored !== undefined) values.set(RENDER_MATH_STATE_KEY, stored);

  const update = vi.fn(async (key: string, value: unknown): Promise<void> => {
    if (options.refuseWrite === true) throw new Error("the editor refused the write");
    if (options.ignoreWrite === true) return;

    values.set(key, value);
  });

  const state: MementoLike = {
    update,
    get<T>(key: string, defaultValue?: T): T | undefined {
      return (values.has(key) ? values.get(key) : defaultValue) as T | undefined;
    },
  };

  return { state, update };
}

/** One answer, as the panel's classifier reads it. */
interface Answer {
  readonly ok: boolean;
  readonly completion?: string;
  readonly data?: { readonly output?: unknown };
  readonly code?: string;
  readonly detail?: string;
}

/** @param answer a command reply @returns the output it answered with */
function outputOf(answer: Answer): string {
  expect(answer.ok).toBe(true);
  expect(answer.completion).toBe("answered");

  const output = answer.data?.output;

  expect(typeof output).toBe("string");

  return output as string;
}

/** The binding a run always has; this command never reads it. */
const SCOPE = { agentId: "agent-ada", conversationId: "conv-1" } as const;

describe("the word mapping", () => {
  it("reads the bare line as the status form", () => {
    expect(renderMathWordOf("")).toBe("status");
    expect(renderMathWordOf("status")).toBe("status");
    expect(renderMathWordOf(" On ")).toBe("on");
    expect(renderMathWordOf("off")).toBe("off");
  });

  it("refuses a word the terminal refuses", () => {
    expect(renderMathWordOf("maybe")).toBeNull();
    expect(renderMathWordOf("on now")).toBeNull();
  });
});

describe("the status reading", () => {
  it("reports the stored value", async () => {
    const dispatch = createRenderMathCommandDispatch({ state: stateFrom(false).state });

    const answer = (await dispatch.run(SCOPE, RENDER_MATH_COMMAND_PATH, "status")) as Answer;

    expect(outputOf(answer)).toContain("drawn as text");
    expect(outputOf(answer)).toContain(RENDER_MATH_DISPLAY_NOTE);
  });

  it("answers a bare invocation with the same reading", async () => {
    const dispatch = createRenderMathCommandDispatch({ state: stateFrom(true).state });

    const answer = (await dispatch.run(SCOPE, RENDER_MATH_COMMAND_PATH, "")) as Answer;

    expect(outputOf(answer)).toBe(renderMathStatusReceipt(true));
  });

  it("says the state is the build default before anything was stored", async () => {
    const dispatch = createRenderMathCommandDispatch({ state: stateFrom(undefined).state });

    const answer = (await dispatch.run(SCOPE, RENDER_MATH_COMMAND_PATH, "status")) as Answer;

    expect(outputOf(answer)).toContain("typeset");
    expect(outputOf(answer)).toContain(RENDER_MATH_DEFAULT_NOTE);
  });
});

describe("an accepted write", () => {
  it("stores the word and reports the readback", async () => {
    const { state, update } = stateFrom(false);
    const dispatch = createRenderMathCommandDispatch({ state });

    const answer = (await dispatch.run(SCOPE, RENDER_MATH_COMMAND_PATH, "on")) as Answer;

    expect(update).toHaveBeenCalledWith(RENDER_MATH_STATE_KEY, true);
    expect(outputOf(answer)).toContain("Formulas are now typeset");
    expect(outputOf(answer)).toContain("the host read back: on");
  });

  it("reports the readback, not the request", async () => {
    // A store that keeps the opposite of what it was handed: the receipt has to
    // name what a later read returns, or it claims a change nobody can see.
    const values = new Map<string, unknown>();
    const state: MementoLike = {
      get<T>(key: string, defaultValue?: T): T | undefined {
        return (values.has(key) ? values.get(key) : defaultValue) as T | undefined;
      },
      update(key: string, value: unknown): PromiseLike<void> {
        values.set(key, !value);

        return Promise.resolve();
      },
    };
    const dispatch = createRenderMathCommandDispatch({ state });

    const answer = (await dispatch.run(SCOPE, RENDER_MATH_COMMAND_PATH, "on")) as Answer;

    expect(outputOf(answer)).toContain("the host read back: off");
  });
});

describe("a refused write", () => {
  it("answers the editor's sentence and keeps the stored value", async () => {
    const { state } = stateFrom(false, { refuseWrite: true });
    const dispatch = createRenderMathCommandDispatch({ state });

    const answer = (await dispatch.run(SCOPE, RENDER_MATH_COMMAND_PATH, "on")) as Answer;

    expect(outputOf(answer)).toContain("was not stored; it is still off");
    expect(outputOf(answer)).toContain("the editor refused the write");
  });

  it("answers a write the editor accepted but did not keep honestly", async () => {
    // `update` resolving is not evidence of what a later read returns: a store
    // that drops the value is reported as still off, which is the truth.
    const { state } = stateFrom(false, { ignoreWrite: true });
    const dispatch = createRenderMathCommandDispatch({ state });

    const answer = (await dispatch.run(SCOPE, RENDER_MATH_COMMAND_PATH, "on")) as Answer;

    expect(outputOf(answer)).toContain("the host read back: off");
  });
});

describe("the usage line", () => {
  it("answers an argument it does not take", async () => {
    const dispatch = createRenderMathCommandDispatch({ state: stateFrom(true).state });

    const answer = (await dispatch.run(SCOPE, RENDER_MATH_COMMAND_PATH, "maybe")) as Answer;

    expect(outputOf(answer)).toBe(RENDER_MATH_USAGE);
  });
});

describe("the owner and the row", () => {
  it("routes the declared path to this dispatcher", async () => {
    const chain = createPanelCommandChain({
      owners: [createRenderMathCommandOwner({ state: stateFrom(true).state })],
    });

    expect(chain.handles(RENDER_MATH_COMMAND_PATH)).toBe(true);
    expect(chain.handles("config system-reminders")).toBe(false);

    const reply = (await chain.run(SCOPE, RENDER_MATH_COMMAND_PATH, "status")) as Answer;

    expect(outputOf(reply)).toContain("typeset");
  });

  it("refuses a path it does not carry rather than answering another word", async () => {
    const dispatch = createRenderMathCommandDispatch({ state: stateFrom(true).state });

    await expect(dispatch.run(SCOPE, "config system-reminders", "status")).resolves.toMatchObject({
      ok: false,
      code: "COMMAND_UNKNOWN_CAPABILITY",
    });
  });
});
