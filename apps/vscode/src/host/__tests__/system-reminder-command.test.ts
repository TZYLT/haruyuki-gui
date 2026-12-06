/**
 * The panel's `/config system-reminders` command in the editor shell.
 *
 * These cases pin the same four things the desktop half pins, over the committed
 * host preference: the word mapping, the status reading, the readback a write
 * reports (made to differ from the request so a request-built receipt fails), and
 * a refused write that keeps the stored value beside the editor's sentence.
 *
 * The last group proves the rows and the owner meet: the chain routes the path a
 * table row names to this dispatcher, and a build without the owner refuses the
 * same path through the shared refusal rather than throwing.
 */

import { describe, expect, it, vi } from "vitest";

import { createPanelCommandChain } from "../panel-command-chain.js";
import {
  createSystemReminderCommandDispatch,
  createSystemReminderCommandOwner,
  SYSTEM_REMINDER_COMMAND_PATH,
  SYSTEM_REMINDER_DISPLAY_NOTE,
  SYSTEM_REMINDER_USAGE,
  systemReminderStatusReceipt,
  systemReminderWordOf,
} from "../system-reminder-command.js";
import { SYSTEM_REMINDER_STATE_KEY, type MementoLike } from "../system-reminder-preference.js";

/** A state store a case can seed, make refuse a write, or make ignore one. */
function stateFrom(
  stored: boolean | undefined,
  options: { readonly refuseWrite?: boolean; readonly ignoreWrite?: boolean } = {},
): { readonly state: MementoLike; readonly update: ReturnType<typeof vi.fn> } {
  const values = new Map<string, unknown>();

  if (stored !== undefined) values.set(SYSTEM_REMINDER_STATE_KEY, stored);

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
    expect(systemReminderWordOf("")).toBe("status");
    expect(systemReminderWordOf("status")).toBe("status");
    expect(systemReminderWordOf(" On ")).toBe("on");
    expect(systemReminderWordOf("off")).toBe("off");
  });

  it("refuses a word the terminal refuses", () => {
    expect(systemReminderWordOf("maybe")).toBeNull();
    expect(systemReminderWordOf("on now")).toBeNull();
  });
});

describe("the status reading", () => {
  it("reports the stored value", async () => {
    const dispatch = createSystemReminderCommandDispatch({ state: stateFrom(true).state });

    const answer = (await dispatch.run(SCOPE, SYSTEM_REMINDER_COMMAND_PATH, "status")) as Answer;

    expect(outputOf(answer)).toContain("System reminders are shown");
    expect(outputOf(answer)).toContain(SYSTEM_REMINDER_DISPLAY_NOTE);
  });

  it("answers a bare invocation with the same reading", async () => {
    const dispatch = createSystemReminderCommandDispatch({ state: stateFrom(false).state });

    const answer = (await dispatch.run(SCOPE, SYSTEM_REMINDER_COMMAND_PATH, "")) as Answer;

    expect(outputOf(answer)).toBe(systemReminderStatusReceipt(false));
  });
});

describe("an accepted write", () => {
  it("stores the word and reports the readback", async () => {
    const { state, update } = stateFrom(false);
    const dispatch = createSystemReminderCommandDispatch({ state });

    const answer = (await dispatch.run(SCOPE, SYSTEM_REMINDER_COMMAND_PATH, "on")) as Answer;

    expect(update).toHaveBeenCalledWith(SYSTEM_REMINDER_STATE_KEY, true);
    expect(outputOf(answer)).toContain("System reminders are now shown");
    expect(outputOf(answer)).toContain("the host read back: on");
  });

  it("reports the readback, not the request, when the store ignored the value", async () => {
    // The requested value is `on`; the store stays `off`. A receipt built from
    // the request would say "shown" here, and this case is what fails then.
    const { state } = stateFrom(false, { ignoreWrite: true });
    const dispatch = createSystemReminderCommandDispatch({ state });

    const answer = (await dispatch.run(SCOPE, SYSTEM_REMINDER_COMMAND_PATH, "on")) as Answer;

    expect(outputOf(answer)).toContain("System reminders are now hidden");
    expect(outputOf(answer)).toContain("the host read back: off");
    expect(outputOf(answer)).not.toContain("the host read back: on");
  });
});

describe("a refused write", () => {
  it("keeps the stored value and states the editor's sentence", async () => {
    const { state } = stateFrom(true, { refuseWrite: true });
    const dispatch = createSystemReminderCommandDispatch({ state });

    const answer = (await dispatch.run(SCOPE, SYSTEM_REMINDER_COMMAND_PATH, "off")) as Answer;

    expect(outputOf(answer)).toContain("it is still on");
    expect(outputOf(answer)).toContain("the editor refused the write");
    expect(outputOf(answer)).not.toContain("the host read back");
  });
});

describe("a word this command does not take", () => {
  it("answers the usage line and writes nothing", async () => {
    const { state, update } = stateFrom(true);
    const dispatch = createSystemReminderCommandDispatch({ state });

    const answer = (await dispatch.run(SCOPE, SYSTEM_REMINDER_COMMAND_PATH, "maybe")) as Answer;

    expect(outputOf(answer)).toBe(SYSTEM_REMINDER_USAGE);
    expect(update).not.toHaveBeenCalled();
  });
});

describe("the chain and the owner", () => {
  it("names the config owner and carries exactly the canonical path", () => {
    const owner = createSystemReminderCommandOwner({ state: stateFrom(false).state });

    expect(owner.owner).toBe("config");
    expect(owner.current().handles(SYSTEM_REMINDER_COMMAND_PATH)).toBe(true);
    expect(owner.current().handles("config stream")).toBe(false);
  });

  it("routes the declared path to this dispatcher", async () => {
    const chain = createPanelCommandChain({
      owners: [createSystemReminderCommandOwner({ state: stateFrom(true).state })],
    });

    expect(chain.handles(SYSTEM_REMINDER_COMMAND_PATH)).toBe(true);

    const answer = (await chain.run(SCOPE, SYSTEM_REMINDER_COMMAND_PATH, "status")) as Answer;

    expect(outputOf(answer)).toContain("System reminders are shown");
  });

  it("refuses the path when no owner is registered", async () => {
    const chain = createPanelCommandChain({});
    const answer = (await chain.run(SCOPE, SYSTEM_REMINDER_COMMAND_PATH, "status")) as Answer;

    expect(answer.ok).toBe(false);
  });
});
