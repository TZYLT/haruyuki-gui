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
});
