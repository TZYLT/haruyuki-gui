// @vitest-environment jsdom
/**
 * The schedule page's panel half, from a host answer to the state the body draws.
 *
 * The shared body is handed one port and draws what it returns, so it can prove
 * nothing about where an answer came from. The container below is the producer,
 * and the claims about it are the ones a screenshot cannot show:
 *
 * - the document reads the list once it has a host, and the request carries no
 *   scope of its own -- the host owns which conversation is read;
 * - an answer is applied only under the request id it answers, so a late answer
 *   for a previous call cannot repaint the page;
 * - an empty listing is a successful empty state, not a failure;
 * - a host's failure sentence is drawn verbatim, and a frame that is not the
 *   page's contract becomes a sentence rather than half a row;
 * - a binding change settles the calls that were out as stale and makes the body
 *   read again under the conversation the host confirmed.
 */

import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "@haruyuki/ui";

import { resetWebviewApi } from "../bridge.js";
import {
  SchedulePageContainer,
  type SchedulePageChannel,
  type SchedulePageOutboundMessage,
} from "../schedule-page-container.js";

/** The pair every case runs as. */
const PAIR = { agentId: "agent-a", conversationId: "conv-1" };

/** One recording channel whose answers the case delivers. */
interface RecordingChannel {
  readonly channel: SchedulePageChannel;
  /** Every message this document posted, in order. */
  readonly posted: SchedulePageOutboundMessage[];
  /** Deliver one host message into the document. */
  deliver(message: unknown): void;
}

/**
 * Build one recording channel.
 *
 * @returns the channel and the two halves a case uses
 */
function recordingChannel(): RecordingChannel {
  const posted: SchedulePageOutboundMessage[] = [];
  let listener: ((message: unknown) => void) | null = null;

  return {
    posted,
    channel: {
      post(message: SchedulePageOutboundMessage): void {
        posted.push(message);
      },
      subscribe(next: (message: unknown) => void): () => void {
        listener = next;

        return () => {
          listener = null;
        };
      },
    },
    deliver(message: unknown): void {
      listener?.(message);
    },
  };
}

/** One task row as the host maps it. */
function taskRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "task-1",
    name: "Morning digest",
    cron: "0 9 * * *",
    timezone: "UTC",
    type: "prompt",
    target: { kind: "new", hidden: true },
    permission: "standard",
    status: "active",
    pausedReason: null,
    nextRun: { state: "derived", at: "2026-01-02T09:00:00.000Z", readVia: "list" },
    ...overrides,
  };
}

/** One successful answer for a request, stamped with the pair it ran for. */
function answered(
  requestId: string,
  value: unknown,
  binding: { readonly agentId: string; readonly conversationId: string } = PAIR,
): Record<string, unknown> {
  return {
    kind: "schedule.page.answer",
    requestId,
    binding,
    result: { ok: true, value },
  };
}

/** One failed answer for a request. */
function failed(requestId: string, message: string): Record<string, unknown> {
  return {
    kind: "schedule.page.answer",
    requestId,
    binding: PAIR,
    result: { ok: false, error: { code: "unavailable", message, engineText: null } },
  };
}

/** @param record one recording channel @returns the requests it posted, in order */
function requests(record: RecordingChannel): SchedulePageOutboundMessage[] {
  return record.posted.filter((message) => message.kind === "schedule.page.request");
}

/**
 * Render the page over one recording channel and wait for its first read.
 *
 * @returns the channel and the first list request's id
 */
async function mount(): Promise<{ readonly record: RecordingChannel; readonly listId: string }> {
  const record = recordingChannel();

  render(
    <LocaleProvider locale="en">
      <SchedulePageContainer channel={record.channel} />
    </LocaleProvider>,
  );

  await screen.findByText("Reading the scheduled tasks…");

  const [first] = requests(record);

  if (first === undefined) throw new Error("the page did not ask for a list");

  return { record, listId: first.requestId };
}

afterEach(() => {
  resetWebviewApi();
});

describe("the schedule page in a panel document", () => {
  it("reads the list once, asking for no scope of its own", async () => {
    const { record, listId } = await mount();

    expect(requests(record)).toEqual([
      { kind: "schedule.page.request", requestId: listId, action: "list" },
    ]);
  });

  it("draws the rows the host answered with", async () => {
    const { record, listId } = await mount();

    act(() => {
      record.deliver(answered(listId, [taskRow()]));
    });

    expect(await screen.findByText("Morning digest")).toBeTruthy();
    // The row states the expression it runs on, as a title on the code span.
    expect(screen.getByTitle("Schedule expression: 0 9 * * *")).toBeTruthy();
  });

  it("draws an empty listing as an empty schedule, not as a failure", async () => {
    const { record, listId } = await mount();

    act(() => {
      record.deliver(answered(listId, []));
    });

    expect(await screen.findByText("No scheduled tasks")).toBeTruthy();
    expect(screen.queryByText("The scheduled tasks could not be read")).toBeNull();
  });

  it("draws the host's failure sentence verbatim", async () => {
    const { record, listId } = await mount();

    act(() => {
      record.deliver(failed(listId, "The schedule has no confirmed conversation to read."));
    });

    expect(
      await screen.findByText("The schedule has no confirmed conversation to read."),
    ).toBeTruthy();
    expect(screen.getByText("The scheduled tasks could not be read")).toBeTruthy();
  });

  it("drops an answer that names another call", async () => {
    const { record, listId } = await mount();

    act(() => {
      record.deliver(answered(listId, [taskRow()]));
    });

    expect(await screen.findByText("Morning digest")).toBeTruthy();

    act(() => {
      // A late answer for a call this document never made, or one it has already
      // settled, is not news about what is on screen.
      record.deliver(answered("list-99", [taskRow({ id: "task-2", name: "Stale task" })]));
    });

    expect(screen.queryByText("Stale task")).toBeNull();
    expect(screen.getByText("Morning digest")).toBeTruthy();
  });

  it("turns a frame that is not the page's contract into a sentence", async () => {
    const { record, listId } = await mount();

    act(() => {
      // A row whose status is not one the page can draw: half a row would paint
      // invented facts, so the whole answer is refused.
      record.deliver(answered(listId, [taskRow({ status: "exploded" })]));
    });

    expect(await screen.findByText("the host's schedule answer could not be read")).toBeTruthy();
  });

  it("drops an answer stamped with a conversation other than the one stated", async () => {
    const { record, listId } = await mount();

    act(() => {
      record.deliver({ kind: "schedule.page.binding", binding: PAIR });
    });

    act(() => {
      // Every answer carries the pair it was produced under, and this one belongs
      // to a conversation the document is not showing.
      record.deliver({
        kind: "schedule.page.answer",
        requestId: listId,
        binding: { agentId: "agent-b", conversationId: "conv-2" },
        result: { ok: true, value: [taskRow({ name: "Another conversation's task" })] },
      });
    });

    expect(screen.queryByText("Another conversation's task")).toBeNull();
    expect(screen.getByText("Reading the scheduled tasks…")).toBeTruthy();
  });

  it("settles a call the conversation moved away from, then reads again", async () => {
    const { record, listId } = await mount();

    act(() => {
      record.deliver({ kind: "schedule.page.binding", binding: PAIR });
      record.deliver({
        kind: "schedule.page.binding",
        binding: { agentId: "agent-b", conversationId: "conv-2" },
      });
    });

    // The read that was out belonged to the previous conversation, so the body is
    // remounted and reads again under the pair the host confirmed.
    await vi.waitFor(() => {
      expect(requests(record)).toHaveLength(2);
    });

    const [first, second] = requests(record);

    expect(second?.requestId).not.toBe(listId);
    expect(second?.action).toBe("list");

    // The answer for the conversation the reader left is not news about the one on
    // screen, even though it arrives after the move.
    act(() => {
      record.deliver(answered(listId, [taskRow({ name: "Previous conversation task" })]));
    });

    expect(screen.queryByText("Previous conversation task")).toBeNull();

    act(() => {
      if (second !== undefined) {
        record.deliver(
          answered(second.requestId, [taskRow({ id: "task-2", name: "Conv two task" })], {
            agentId: "agent-b",
            conversationId: "conv-2",
          }),
        );
      }
    });

    expect(await screen.findByText("Conv two task")).toBeTruthy();
    expect(screen.queryByText("The scheduled tasks could not be read")).toBeNull();
    expect(first?.requestId).toBe(listId);
  });
});

describe("the schedule page's last run and edit directions", () => {
  it("draws the last result the row carried, with the engine's own reason", async () => {
    const { record, listId } = await mount();

    act(() => {
      record.deliver(
        answered(listId, [
          taskRow({
            lastRun: {
              at: "2026-01-03T09:00:00.000Z",
              outcome: "failed",
              legacyOutcome: null,
              reason: null,
              error: "the runtime was not available",
              failedCount: 2,
            },
          }),
        ]),
      );
    });

    expect(await screen.findByText("Last run failed")).toBeTruthy();
    expect(screen.getByText("the runtime was not available")).toBeTruthy();
    expect(screen.getByText("at 2026-01-03T09:00:00.000Z")).toBeTruthy();
    // Every row says the same fact about an unattended run, so the rule is not a
    // warning about this task alone.
    expect(
      screen.getByText("Scheduled runs are unattended: a tool that needs approval is refused."),
    ).toBeTruthy();
  });

  it("sends one edit as a partial update, then reads the task and the list back", async () => {
    const user = userEvent.setup();
    const { record, listId } = await mount();

    act(() => {
      record.deliver(
        answered(listId, [
          taskRow({
            edit: {
              description: "",
              conversationId: "conv-1",
              recurring: true,
              prompt: "summarise the day",
              payload: null,
              catchUp: null,
              timeoutMinutes: null,
              waitMinutes: null,
            },
          }),
        ]),
      );
    });

    await user.click(await screen.findByRole("button", { name: "Edit: Morning digest" }));

    const timezone = screen.getByLabelText("Time zone (IANA)");
    await user.clear(timezone);
    await user.type(timezone, "Asia/Tokyo");
    await user.click(screen.getByRole("button", { name: "Save the changes" }));

    const update = await vi.waitFor(() => {
      const sent = requests(record).find((message) => message.action === "update");

      if (sent === undefined) throw new Error("the edit was not sent");

      return sent;
    });

    // Only the field the reader changed travels; the engine keeps the rest.
    expect(update).toMatchObject({
      action: "update",
      input: { taskId: "task-1", timezone: "Asia/Tokyo" },
    });

    act(() => {
      record.deliver(
        answered(update.requestId, {
          task: null,
          warning: null,
          readback: { action: "get", taskId: "task-1" },
        }),
      );
    });

    const get = await vi.waitFor(() => {
      const sent = requests(record).find((message) => message.action === "get");

      if (sent === undefined) throw new Error("the edited task was not read back");

      return sent;
    });

    act(() => {
      record.deliver(answered(get.requestId, taskRow({ timezone: "Asia/Tokyo" })));
    });

    const reread = await vi.waitFor(() => {
      const second = requests(record).filter((message) => message.action === "list")[1];

      if (second === undefined) throw new Error("the list was not read again");

      return second;
    });

    act(() => {
      record.deliver(answered(reread.requestId, [taskRow({ timezone: "Asia/Tokyo" })]));
    });

    expect(await screen.findByText("Saved Morning digest.")).toBeTruthy();
    expect(await screen.findByText("Asia/Tokyo")).toBeTruthy();
  });
});
