// @vitest-environment jsdom
/**
 * The schedule page's open direction, from the run-history row to the host frame.
 *
 * What the cases guard
 *   The run-history panel draws its per-row "open" control only when the port
 *   carries an open verb, so the first case walks the whole document: the row is
 *   pressed, the transport posts one frame carrying the record's own pair and run
 *   id, and the shared panel draws the host's answer. The remaining cases pin the
 *   transport's half of the contract: a document with no host settles the call as
 *   stale without posting anything, and an answer that does not say which
 *   destination was reached is refused rather than drawn as an open.
 */

import { act, render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { LocaleProvider } from "@haruyuki/ui";

import { resetWebviewApi } from "../bridge.js";
import {
  SchedulePageContainer,
  type SchedulePageChannel,
  type SchedulePageOutboundMessage,
} from "../schedule-page-container.js";
import { useSchedulePageActions } from "../schedule-page-transport.js";

/** The pair the page reads under. */
const PAIR = { agentId: "agent-a", conversationId: "conv-1" };

/** The conversation the recorded run wrote into. */
const RUN_CONVERSATION = "conv-run";

/** The run id the record carries. */
const RUN = "run-1";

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

/** One task row, as the host mapped it. */
function taskRow(): Record<string, unknown> {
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
    lastRun: null,
    edit: null,
  };
}

/** One run-log entry, as the host mapped it. */
function runEntry(): Record<string, unknown> {
  return {
    ts: 1_767_000_000_000,
    status: "ok",
    outcome: null,
    runOutcome: "success",
    reason: null,
    error: null,
    summary: "ran",
    runId: RUN,
    durationMs: 1_200,
    host: "long-lived",
    conversationId: RUN_CONVERSATION,
    agentId: PAIR.agentId,
    queueItemId: null,
  };
}

/** One page of a run history, as the host mapped it. */
function runPage(): Record<string, unknown> {
  return {
    entries: [runEntry()],
    total: 1,
    offset: 0,
    limit: 20,
    hasMore: false,
    nextOffset: null,
  };
}

/**
 * One successful answer for a request, stamped with the pair it ran for.
 *
 * @param requestId the id the document minted
 * @param value the answer's value
 * @returns the answer frame
 */
function answered(requestId: string, value: unknown): Record<string, unknown> {
  return {
    kind: "schedule.page.answer",
    requestId,
    binding: PAIR,
    result: { ok: true, value },
  };
}

/**
 * @param record one recording channel
 * @returns the requests it posted, in order
 */
function requests(record: RecordingChannel): SchedulePageOutboundMessage[] {
  return record.posted.filter((message) => message.kind === "schedule.page.request");
}

/** @param record one recording channel @param action one action @returns the request for it */
function requestFor(
  record: RecordingChannel,
  action: SchedulePageOutboundMessage["action"],
): SchedulePageOutboundMessage {
  const found = requests(record).find((message) => message.action === action);

  if (found === undefined) throw new Error(`the document never asked for ${action}`);

  return found;
}

/**
 * Mount the page over one recording channel and answer its first read.
 *
 * @returns the channel after the list is drawn
 */
async function mount(): Promise<RecordingChannel> {
  const record = recordingChannel();

  render(
    <LocaleProvider locale="en">
      <SchedulePageContainer channel={record.channel} />
    </LocaleProvider>,
  );

  await screen.findByText("Reading the scheduled tasks…");

  const list = requestFor(record, "list");

  act(() => {
    record.deliver(answered(list.requestId, [taskRow()]));
  });

  await screen.findByText("Morning digest");

  return record;
}

afterEach(() => {
  resetWebviewApi();
});

describe("opening a recorded run from the run-history panel", () => {
  it("posts the record's own pair and run id when its row is pressed", async () => {
    const record = await mount();
    const user = userEvent.setup();

    // The run-records entry is drawn because the transport injected the history
    // read; pressing it opens the panel that lists the runs.
    await user.click(screen.getByRole("button", { name: "Run records: Morning digest" }));

    const runs = requestFor(record, "runs");

    act(() => {
      record.deliver(answered(runs.requestId, runPage()));
    });

    await screen.findByTestId("schedule-run-entry");

    // The per-row control exists at all only because the port carries the open
    // verb, which is what the transport must supply for this panel to be usable.
    await user.click(screen.getByTestId("schedule-run-open"));

    const open = requestFor(record, "openRun");

    expect(open).toEqual({
      kind: "schedule.page.request",
      requestId: open.requestId,
      action: "openRun",
      conversationId: RUN_CONVERSATION,
      agentId: PAIR.agentId,
      runId: RUN,
    });

    act(() => {
      record.deliver(answered(open.requestId, { state: "opened", readOnly: true }));
    });

    // The shared panel draws the host's answer, including where it opened.
    const notice = await screen.findByTestId("schedule-run-open-notice");

    expect(notice.textContent).toContain("Opened that run's record.");
    expect(notice.textContent).toContain(
      "It is a hidden record, so it is read-only: nothing there can be sent or approved.",
    );
  });
});

describe("the open direction in a document with no host", () => {
  it("settles as stale and posts nothing", async () => {
    const record = recordingChannel();
    const { result } = renderHook(() => useSchedulePageActions(record.channel, false));
    const open = result.current.actions.openRun;

    if (open === undefined) throw new Error("the transport injected no open verb");

    let outcome: Awaited<ReturnType<NonNullable<typeof open>>> | null = null;

    await act(async () => {
      outcome = await open({ conversationId: RUN_CONVERSATION, agentId: PAIR.agentId, runId: RUN });
    });

    // A plain browser has no host behind it, so the call is answered by the
    // document's own stale sentence instead of a frame nothing would answer.
    expect(outcome).toEqual({
      ok: false,
      error: {
        code: "unavailable",
        message: "the conversation this page reads changed before the answer arrived",
        engineText: null,
      },
    });
    expect(record.posted).toEqual([]);
  });

  it("refuses an outcome that does not say which destination was reached", async () => {
    const record = recordingChannel();
    const { result } = renderHook(() => useSchedulePageActions(record.channel, true));
    const open = result.current.actions.openRun;

    if (open === undefined) throw new Error("the transport injected no open verb");

    const pending = open({ conversationId: RUN_CONVERSATION, agentId: PAIR.agentId, runId: RUN });
    const [posted] = requests(record);

    if (posted === undefined) throw new Error("the document posted no open request");

    act(() => {
      // "opened" without `readOnly` cannot be drawn: the page would have to
      // guess whether the reader may write there, so it is a failure instead.
      record.deliver(answered(posted.requestId, { state: "opened" }));
    });

    expect(await pending).toEqual({
      ok: false,
      error: {
        code: "malformed-reply",
        message: "the host's schedule answer could not be read",
        engineText: null,
      },
    });
  });
});
