// @vitest-environment jsdom
/**
 * The dream page's panel half, from a host statement to the state the body
 * draws.
 *
 * The body's own suite proves what one `DreamPageProps` draws; it can prove
 * nothing about who produced those props. The container below is the producer,
 * and the claims about it are the ones a screenshot cannot show:
 *
 * - a page with no confirmed pair draws the host's missing-binding sentence and
 *   posts no request at all;
 * - a stated pair is read immediately, and the page draws the answers under the
 *   request ids it asked with;
 * - a failed read draws the host's sentence rather than an empty reading;
 * - an answer for a pair this document has left is not painted under the new
 *   one;
 * - a save posts the written patch and the page then reads the same source back.
 */

import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { DreamNoteView, DreamSettingsView, DreamStatusView } from "@haruyuki/ui";

import {
  DreamPageContainer,
  readDreamPageMessage,
  type DreamPageInboundMessage,
  type DreamPageRequestMessage,
  type DreamPageScope,
  type DreamPagePort,
} from "../dream-page-container.js";

/** The pair the host confirms in the ordinary case. */
const PAIR: DreamPageScope = { agentId: "agent-a", conversationId: "default" };

/** The pair a re-bind moves the page to. */
const OTHER: DreamPageScope = { agentId: "agent-b", conversationId: "other" };

/** The sentence a page with no confirmed pair draws. */
const NO_BINDING = "This dream page has no confirmed conversation, so nothing was read.";

/** One channel whose sends are recorded and whose answers the case delivers. */
interface RecordingPort {
  readonly port: DreamPagePort;
  /** Every message this document posted, in order. */
  readonly posted: DreamPageRequestMessage[];
  /** Deliver one host message into the document. */
  deliver(message: unknown): void;
}

/**
 * Build one recording channel.
 *
 * @returns the channel and the halves a case uses
 */
function recordingPort(): RecordingPort {
  const posted: DreamPageRequestMessage[] = [];
  let listener: ((message: unknown) => void) | null = null;

  return {
    posted,
    port: {
      post(message: DreamPageRequestMessage): void {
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

/** The id of the latest read of one kind, or a failure when none was posted. */
function readId(channel: RecordingPort, reading: "status" | "settings" | "notes"): string {
  const found = [...channel.posted]
    .reverse()
    .find((message) => message.kind === "dream.page.read" && message.reading === reading);

  if (found === undefined) throw new Error(`no ${reading} read was posted`);

  return found.requestId;
}

/** One status reading the host could post. */
function statusValue(overrides: Partial<DreamStatusView> = {}): DreamStatusView {
  return { enabled: true, running: null, nextEligibleAt: null, lastRun: null, ...overrides };
}

/** One settings reading the host could post. */
function settingsValue(overrides: Partial<DreamSettingsView> = {}): DreamSettingsView {
  return { enabled: true, maxPerRun: 25_000, tiers: { tidy: true, think: false }, ...overrides };
}

/** One note row the host could post. */
function noteRow(overrides: Partial<DreamNoteView> = {}): DreamNoteView {
  return {
    id: "note-1",
    text: "remember",
    author: "user",
    createdAt: 10,
    lastOutcome: null,
    ...overrides,
  };
}

/** The sentence a request dropped by a re-bind draws. */
const STALE = "The dream page's confirmed conversation changed before the answer arrived.";

/** One reading answer for the read that names it. */
function readingAnswer(
  requestId: string,
  scope: DreamPageScope,
  result: unknown,
): Record<string, unknown> {
  return { kind: "dream.page.reading", requestId, scope, result };
}

/** One failed answer for the request that names it. */
function failedAnswer(
  requestId: string,
  scope: DreamPageScope | null,
  message: string,
): Record<string, unknown> {
  return {
    kind: "dream.page.failed",
    requestId,
    scope,
    failure: { kind: "engine", message, engineText: null },
  };
}

/** One started-run answer for the request that names it. */
function runAnswer(
  requestId: string,
  scope: DreamPageScope,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    kind: "dream.page.written",
    requestId,
    scope,
    result: {
      write: "run",
      value: {
        started: true,
        runId: "run-9",
        status: statusValue(),
        notes: [],
        readBackFailures: [],
        ...overrides,
      },
    },
  };
}

/** State one pair and wait for the three reads its mount posts. */
async function statePair(channel: RecordingPort, scope: DreamPageScope): Promise<void> {
  await act(async () => {
    channel.deliver({ kind: "dream.page.binding", scope });
  });

  await vi.waitFor(() => {
    const reads = channel.posted.filter((message) => message.kind === "dream.page.read");

    expect(reads.length).toBeGreaterThanOrEqual(3);
  });
}

/** Deliver one pair and answer its three reads with the ordinary values. */
async function settlePair(
  channel: RecordingPort,
  scope: DreamPageScope,
  values: {
    readonly status?: DreamStatusView;
    readonly settings?: DreamSettingsView;
    readonly notes?: readonly DreamNoteView[];
  } = {},
): Promise<void> {
  await statePair(channel, scope);

  await act(async () => {
    channel.deliver(
      readingAnswer(readId(channel, "status"), scope, {
        reading: "status",
        value: values.status ?? statusValue(),
      }),
    );
    channel.deliver(
      readingAnswer(readId(channel, "settings"), scope, {
        reading: "settings",
        value: values.settings ?? settingsValue(),
      }),
    );
    channel.deliver(
      readingAnswer(readId(channel, "notes"), scope, {
        reading: "notes",
        notes: values.notes ?? [],
      }),
    );
  });
}

describe("a dream page with no confirmed pair", () => {
  it("draws the host's missing-binding sentence and posts nothing", async () => {
    const channel = recordingPort();

    render(<DreamPageContainer port={channel.port} />);

    expect(await screen.findAllByText(NO_BINDING)).toHaveLength(3);
    expect(channel.posted).toHaveLength(0);
  });

  it("reads once the host states a pair", async () => {
    const channel = recordingPort();

    render(<DreamPageContainer port={channel.port} />);

    await settlePair(channel, PAIR);

    expect(channel.posted.map((message) => message.kind)).toEqual([
      "dream.page.read",
      "dream.page.read",
      "dream.page.read",
    ]);
    expect(await screen.findByText("Enabled")).toBeDefined();
    expect(await screen.findByText("No notes queued")).toBeDefined();
  });
});

describe("a dream page with a stated pair", () => {
  it("draws a failed read as the host's sentence", async () => {
    const channel = recordingPort();

    render(<DreamPageContainer port={channel.port} />);

    await statePair(channel, PAIR);

    await act(async () => {
      channel.deliver(failedAnswer(readId(channel, "status"), PAIR, "the engine answered nothing"));
    });

    expect(await screen.findByText("The engine reported an error.")).toBeDefined();
    expect(await screen.findByText("the engine answered nothing")).toBeDefined();
  });

  it("does not paint an answer for the pair it has left", async () => {
    const channel = recordingPort();

    render(<DreamPageContainer port={channel.port} />);

    await statePair(channel, PAIR);

    const stale = readId(channel, "status");

    await statePair(channel, OTHER);

    await act(async () => {
      // The answer names the pair the panel left; it is not news about this one.
      channel.deliver(
        readingAnswer(stale, PAIR, { reading: "status", value: statusValue({ enabled: false }) }),
      );
    });

    expect(screen.queryByText("Disabled")).toBeNull();

    await act(async () => {
      channel.deliver(
        readingAnswer(readId(channel, "status"), OTHER, {
          reading: "status",
          value: statusValue({ enabled: true }),
        }),
      );
    });

    expect(await screen.findByText("Enabled")).toBeDefined();
  });

  it("treats an answer stamped with another pair as not this request's", async () => {
    const channel = recordingPort();

    render(<DreamPageContainer port={channel.port} />);

    await statePair(channel, PAIR);

    await act(async () => {
      channel.deliver(
        readingAnswer(readId(channel, "status"), PAIR, {
          reading: "status",
          value: statusValue(),
        }),
      );
      channel.deliver(
        // Same id, wrong pair: dropped rather than drawn under PAIR.
        { ...readingAnswer(readId(channel, "notes"), OTHER, { reading: "notes", notes: [] }) },
      );
    });

    expect(await screen.findByText("Enabled")).toBeDefined();
    expect(await screen.findByText(STALE)).toBeDefined();
  });

  it("keeps the reader's draft when the write is refused", async () => {
    const channel = recordingPort();

    render(<DreamPageContainer port={channel.port} />);

    await settlePair(channel, PAIR);

    await screen.findByTestId("dream-budget");

    const input = within(screen.getByTestId("dream-budget")).getByRole(
      "textbox",
    ) as HTMLInputElement;
    const user = userEvent.setup();

    await user.clear(input);
    await user.type(input, "40000");
    await user.click(screen.getByTestId("dream-save"));

    const written = channel.posted.find((message) => message.kind === "dream.page.write-settings");

    if (written === undefined) throw new Error("no settings write was posted");

    await act(async () => {
      channel.deliver(failedAnswer(written.requestId, PAIR, "the engine refused the patch"));
    });

    expect(await screen.findByText("The settings could not be saved.")).toBeDefined();
    // A refusal keeps what the reader typed: the draft is not the host's to clear.
    expect(
      (within(screen.getByTestId("dream-budget")).getByRole("textbox") as HTMLInputElement).value,
    ).toBe("40000");
  });

  it("posts the written patch and reads the same source back", async () => {
    const channel = recordingPort();

    render(<DreamPageContainer port={channel.port} />);

    await settlePair(channel, PAIR);

    await screen.findByText("Enabled");

    const readsBefore = channel.posted.filter(
      (message) => message.kind === "dream.page.read",
    ).length;
    const user = userEvent.setup();

    await user.click(screen.getByTestId("dream-save"));

    const written = channel.posted.find((message) => message.kind === "dream.page.write-settings");

    expect(written).toBeDefined();
    expect(written?.kind === "dream.page.write-settings" ? written.patch : null).toEqual({
      enabled: true,
      maxPerRun: 25_000,
      tiers: { tidy: true, think: false },
    });

    if (written === undefined) return;

    await act(async () => {
      channel.deliver({
        kind: "dream.page.written",
        requestId: written.requestId,
        scope: PAIR,
        result: { write: "settings", value: settingsValue({ maxPerRun: 26_000 }) },
      });
    });

    // The page reads the same source back; only that read is drawn as the value.
    await vi.waitFor(() => {
      expect(channel.posted.filter((message) => message.kind === "dream.page.read").length).toBe(
        readsBefore + 1,
      );
    });

    await act(async () => {
      channel.deliver(
        readingAnswer(readId(channel, "settings"), PAIR, {
          reading: "settings",
          value: settingsValue({ maxPerRun: 26_000 }),
        }),
      );
    });

    expect(await screen.findByText("Saved; the values below were read back.")).toBeDefined();
  });
});

describe("the manual run in a panel", () => {
  /** The id of the latest run request, or a failure when none was posted. */
  function runIdOf(channel: RecordingPort): string {
    const found = [...channel.posted]
      .reverse()
      .find((message) => message.kind === "dream.page.run");

    if (found === undefined) throw new Error("no run request was posted");

    return found.requestId;
  }

  /** How many reads this document has posted so far. */
  function readCount(channel: RecordingPort): number {
    return channel.posted.filter((message) => message.kind === "dream.page.read").length;
  }

  it("draws the readings that followed the launch instead of asking again", async () => {
    const channel = recordingPort();

    render(<DreamPageContainer port={channel.port} />);

    await settlePair(channel, PAIR);

    const readsBefore = readCount(channel);
    const user = userEvent.setup();

    await user.click(screen.getByTestId("dream-run-now"));

    const requestId = runIdOf(channel);
    const running = statusValue({
      running: {
        runId: "run-9",
        startedAt: 1,
        spentTokens: 10,
        budgetTokens: 5_000,
        tier: null,
      },
    });

    await act(async () => {
      channel.deliver(runAnswer(requestId, PAIR, { status: running }));
    });

    expect(await screen.findByText("The run started.")).toBeDefined();
    // The budget on screen is the status reading's, not the number typed anywhere.
    expect(await screen.findByText("10 / 5000")).toBeDefined();
    // The receipt carried both readings, so the page needs no further read.
    expect(readCount(channel)).toBe(readsBefore);
  });

  it("carries the typed budget on the run request", async () => {
    const channel = recordingPort();

    render(<DreamPageContainer port={channel.port} />);

    await settlePair(channel, PAIR);
    await screen.findByLabelText("Budget for this run (tokens, optional)");

    const budget = screen.getByLabelText(
      "Budget for this run (tokens, optional)",
    ) as HTMLInputElement;
    const user = userEvent.setup();

    await user.type(budget, "40000");
    await user.click(screen.getByTestId("dream-run-now"));

    const posted = [...channel.posted]
      .reverse()
      .find((message) => message.kind === "dream.page.run");

    expect(posted?.kind === "dream.page.run" ? posted.budgetTokens : null).toBe(40_000);
  });

  it("draws a declined launch as a refusal and changes no reading", async () => {
    const channel = recordingPort();

    render(<DreamPageContainer port={channel.port} />);

    await settlePair(channel, PAIR);

    const readsBefore = readCount(channel);
    const user = userEvent.setup();

    await user.click(screen.getByTestId("dream-run-now"));

    await act(async () => {
      channel.deliver({
        kind: "dream.page.failed",
        requestId: runIdOf(channel),
        scope: PAIR,
        failure: {
          kind: "refused",
          message: "The engine declined the dream run.",
          engineText: "dream is disabled for this agent",
        },
      });
    });

    expect(await screen.findByText("The engine declined this run; no run started.")).toBeDefined();
    expect(screen.getByText("dream is disabled for this agent")).toBeDefined();
    // A decline changed nothing, so the page asks the engine nothing further.
    expect(readCount(channel)).toBe(readsBefore);
  });

  it("drops a run answer that belongs to the pair the document left", async () => {
    const channel = recordingPort();

    render(<DreamPageContainer port={channel.port} />);

    await settlePair(channel, PAIR);

    const user = userEvent.setup();

    await user.click(screen.getByTestId("dream-run-now"));

    const requestId = runIdOf(channel);

    await statePair(channel, OTHER);

    await act(async () => {
      channel.deliver(runAnswer(requestId, PAIR));
    });

    expect(screen.queryByText("The run started.")).toBeNull();
  });
});

describe("clearing the queue in a panel", () => {
  it("posts one clear and draws the empty queue only after the read", async () => {
    const channel = recordingPort();

    render(<DreamPageContainer port={channel.port} />);

    await settlePair(channel, PAIR, { notes: [noteRow()] });
    await screen.findByText("remember");

    const user = userEvent.setup();

    await user.click(screen.getByTestId("dream-notes-clear"));

    const cleared = [...channel.posted]
      .reverse()
      .find((message) => message.kind === "dream.page.clear-notes");

    expect(cleared).toBeDefined();

    if (cleared === undefined) return;

    await act(async () => {
      channel.deliver({
        kind: "dream.page.written",
        requestId: cleared.requestId,
        scope: PAIR,
        result: { write: "notes-cleared", cleared: 1 },
      });
    });

    // The answer only proves the host's read; the document reads again itself.
    await vi.waitFor(() => {
      expect(channel.posted.filter((message) => message.kind === "dream.page.read").length).toBe(4);
    });

    await act(async () => {
      channel.deliver(
        readingAnswer(readId(channel, "notes"), PAIR, { reading: "notes", notes: [] }),
      );
    });

    expect(await screen.findByText("No notes queued")).toBeDefined();
  });

  it("keeps the list the engine reports when the clear is refused", async () => {
    const channel = recordingPort();

    render(<DreamPageContainer port={channel.port} />);

    await settlePair(channel, PAIR, { notes: [noteRow()] });
    await screen.findByText("remember");

    const user = userEvent.setup();

    await user.click(screen.getByTestId("dream-notes-clear"));

    const cleared = [...channel.posted]
      .reverse()
      .find((message) => message.kind === "dream.page.clear-notes");

    if (cleared === undefined) throw new Error("no clear request was posted");

    await act(async () => {
      channel.deliver(failedAnswer(cleared.requestId, PAIR, "the queue rewrite failed"));
    });

    await vi.waitFor(() => {
      expect(channel.posted.filter((message) => message.kind === "dream.page.read").length).toBe(4);
    });

    await act(async () => {
      channel.deliver(
        readingAnswer(readId(channel, "notes"), PAIR, {
          reading: "notes",
          notes: [noteRow({ text: "still queued" })],
        }),
      );
    });

    expect(await screen.findByText("The notes could not be cleared.")).toBeDefined();
    expect(await screen.findByText("still queued")).toBeDefined();
    expect(screen.queryByText("No notes queued")).toBeNull();
  });
});

describe("what this document accepts", () => {
  it("narrows a binding statement and refuses a malformed one", () => {
    expect(readDreamPageMessage({ kind: "dream.page.binding", scope: PAIR })).toEqual({
      kind: "dream.page.binding",
      scope: PAIR,
    });
    expect(
      readDreamPageMessage({ kind: "dream.page.binding", scope: { agentId: "a" } }),
    ).toBeNull();
    expect(readDreamPageMessage({ kind: "dream.page.binding", scope: null, reason: 3 })).toBeNull();
    expect(readDreamPageMessage({ kind: "dream.page.reading", requestId: "" })).toBeNull();
  });

  it("keeps the page's own failure classes", () => {
    const message: DreamPageInboundMessage | null = readDreamPageMessage(
      failedAnswer("read-1", PAIR, "a sentence"),
    );

    expect(message).toMatchObject({ kind: "dream.page.failed", failure: { kind: "engine" } });
  });

  it("narrows a started-run answer and refuses one without its readings", () => {
    expect(readDreamPageMessage(runAnswer("run-1", PAIR))).toMatchObject({
      kind: "dream.page.written",
      requestId: "run-1",
      result: { write: "run", value: { started: true, readBackFailures: [] } },
    });

    // A started run without its follow-up readings is not the shape the host
    // answers, so the document refuses it rather than drawing it half-read.
    expect(
      readDreamPageMessage({
        kind: "dream.page.written",
        requestId: "run-1",
        scope: PAIR,
        result: { write: "run", value: { started: true } },
      }),
    ).toBeNull();

    expect(
      readDreamPageMessage({
        kind: "dream.page.written",
        requestId: "clear-1",
        scope: PAIR,
        result: { write: "notes-cleared", cleared: 2 },
      }),
    ).toMatchObject({ kind: "dream.page.written", result: { write: "notes-cleared", cleared: 2 } });
  });
});
