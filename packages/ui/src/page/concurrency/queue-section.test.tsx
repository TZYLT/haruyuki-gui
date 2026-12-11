// @vitest-environment jsdom
/**
 * The queued-turn section, state by state.
 *
 * The assertions are the ones a screenshot cannot settle:
 *
 * - an empty queue is a measured answer and gets the empty state, never a
 *   disclosure with zero rows under it;
 * - the list is behind a real disclosure, and a row's remove control sends the
 *   engine id the host named -- not the row's position, not its text;
 * - each removal receipt draws its own sentence, and a receipt with no
 *   disposition does not claim the entry was dequeued or cancelled;
 * - every removal is followed by a re-read, because the receipt says what one
 *   command answered and only a reading says what is still waiting;
 * - a host with no removal verb gets a sentence, not a button.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { concurrencyTranslator } from "./copy.js";
import type { QueueReading, QueueRemovalOutcome, QueuedTurnView } from "./contract.js";
import { QueueSection } from "./queue-section.js";

const copy = concurrencyTranslator();

/** One queued turn, with the fields a test asked for. */
function turn(overrides: Partial<QueuedTurnView> = {}): QueuedTurnView {
  return {
    itemId: "q-1",
    text: "run the checks again",
    paused: false,
    ...overrides,
  };
}

/** A resolved promise, so a test can await one microtask instead of one tick. */
function resolved<T>(value: T): Promise<T> {
  return Promise.resolve(value);
}

/** A promise the test settles by hand. */
function deferred<T>(): { readonly promise: Promise<T>; readonly settle: (value: T) => void } {
  let settle: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });

  return { promise, settle };
}

/**
 * Mount the section with one reading.
 *
 * @param reading the queue to draw
 * @param extra callbacks to add
 * @returns the render result
 */
function draw(
  reading: QueueReading,
  extra: {
    readonly onRefresh?: () => void;
    readonly onRemove?: (itemId: string) => Promise<QueueRemovalOutcome>;
    readonly initiallyOpen?: boolean;
  } = {},
) {
  return render(
    <QueueSection
      reading={reading}
      copy={copy}
      {...(extra.onRefresh === undefined ? {} : { onRefresh: extra.onRefresh })}
      {...(extra.onRemove === undefined ? {} : { onRemove: extra.onRemove })}
      {...(extra.initiallyOpen === undefined ? {} : { initiallyOpen: extra.initiallyOpen })}
    />,
  );
}

describe("the queue section draws one state at a time", () => {
  it("names the wait while the queue is being read", () => {
    draw({ kind: "loading" });

    expect(screen.getByTestId("queue-loading").textContent).toBe(
      copy("page.concurrency.queue.loading"),
    );
    expect(screen.queryByTestId("queue-toggle")).toBeNull();
    expect(screen.queryByTestId("queue-empty")).toBeNull();
  });

  it("draws the failed read and offers the retry the host supplied", () => {
    const onRefresh = vi.fn();

    draw(
      {
        kind: "error",
        failure: { kind: "transport", message: "link down", engineText: "socket closed" },
      },
      { onRefresh },
    );

    expect(screen.getByTestId("queue-error").textContent).toContain(
      copy("page.concurrency.queue.errorTitle"),
    );
    // The engine's sentence is drawn unchanged, next to the page's own title.
    expect(screen.getByTestId("queue-error").textContent).toContain("socket closed");

    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("draws a measured empty queue as the empty state", () => {
    draw({ kind: "ready", turns: [] });

    expect(screen.getByTestId("queue-empty").textContent).toContain(
      copy("page.concurrency.queue.emptyTitle"),
    );
    expect(screen.queryByTestId("queue-toggle")).toBeNull();
  });

  it("keeps the rows behind a disclosure that reports its own state", () => {
    draw({ kind: "ready", turns: [turn(), turn({ itemId: "q-2", text: "write the notes" })] });

    const toggle = screen.getByTestId("queue-toggle");

    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toBe(copy("page.concurrency.queue.show", { count: 2 }));
    expect(screen.queryAllByTestId("queue-row")).toHaveLength(0);

    fireEvent.click(toggle);

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(
      screen.getAllByTestId("queue-row").map((row) => row.getAttribute("data-item-id")),
    ).toEqual(["q-1", "q-2"]);
    expect(screen.getByText("write the notes")).toBeTruthy();
  });

  it("marks an entry an interrupt parked", () => {
    draw({ kind: "ready", turns: [turn({ paused: true })] }, { initiallyOpen: true });

    expect(screen.getByText(copy("page.concurrency.queue.paused"))).toBeTruthy();
  });
});

describe("a removal sends the host's id and draws its receipt", () => {
  it("calls the removal verb with the row's item id and re-reads afterwards", async () => {
    const onRemove = vi.fn(() =>
      resolved<QueueRemovalOutcome>({ kind: "removed", disposition: "dequeued" }),
    );
    const onRefresh = vi.fn();

    draw(
      { kind: "ready", turns: [turn(), turn({ itemId: "q-2" })] },
      { onRemove, onRefresh, initiallyOpen: true },
    );

    fireEvent.click(screen.getAllByTestId("queue-remove")[1] as HTMLElement);

    await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1));
    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(onRemove).toHaveBeenCalledWith("q-2");
    expect(screen.getByTestId("queue-notice").textContent).toContain(
      copy("page.concurrency.queue.removedDequeued"),
    );
  });

  it("offers no remove control on a row the engine named no id for", () => {
    const onRemove = vi.fn(() => resolved<QueueRemovalOutcome>({ kind: "already-gone" }));

    draw(
      { kind: "ready", turns: [turn({ itemId: null, text: "no id" })] },
      { onRemove, initiallyOpen: true },
    );

    expect(screen.queryByTestId("queue-remove")).toBeNull();
    expect(screen.getByText(copy("page.concurrency.queue.noRemovableId"))).toBeTruthy();
  });

  it("names the cancelled disposition when the frame reported it", async () => {
    const onRemove = vi.fn(() =>
      resolved<QueueRemovalOutcome>({ kind: "removed", disposition: "cancelled" }),
    );

    draw({ kind: "ready", turns: [turn()] }, { onRemove, initiallyOpen: true });

    fireEvent.click(screen.getByTestId("queue-remove"));

    await waitFor(() => expect(screen.getByTestId("queue-notice")).toBeTruthy());
    expect(screen.getByTestId("queue-notice").textContent).toContain(
      copy("page.concurrency.queue.removedCancelled"),
    );
    expect(screen.getByTestId("queue-notice").textContent).not.toContain(
      copy("page.concurrency.queue.removedDequeued"),
    );
  });

  it("claims no disposition when the receipt carried none", async () => {
    const onRemove = vi.fn(() =>
      resolved<QueueRemovalOutcome>({ kind: "removed", disposition: null }),
    );

    draw({ kind: "ready", turns: [turn()] }, { onRemove, initiallyOpen: true });

    fireEvent.click(screen.getByTestId("queue-remove"));

    await waitFor(() => expect(screen.getByTestId("queue-notice")).toBeTruthy());

    const notice = screen.getByTestId("queue-notice").textContent ?? "";

    expect(notice).toContain(copy("page.concurrency.queue.removedPlain"));
    expect(notice).not.toContain(copy("page.concurrency.queue.removedDequeued"));
    expect(notice).not.toContain(copy("page.concurrency.queue.removedCancelled"));
  });

  it("draws the already-gone receipt as a warning and still re-reads", async () => {
    const onRemove = vi.fn(() => resolved<QueueRemovalOutcome>({ kind: "already-gone" }));
    const onRefresh = vi.fn();

    draw({ kind: "ready", turns: [turn()] }, { onRemove, onRefresh, initiallyOpen: true });

    fireEvent.click(screen.getByTestId("queue-remove"));

    await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("queue-notice").textContent).toContain(
      copy("page.concurrency.queue.alreadyGone"),
    );
  });

  it("draws a failure with the engine's own sentence", async () => {
    const onRemove = vi.fn(() =>
      resolved<QueueRemovalOutcome>({
        kind: "failed",
        failure: { kind: "engine", message: "no", engineText: "item is locked" },
      }),
    );

    draw({ kind: "ready", turns: [turn()] }, { onRemove, initiallyOpen: true });

    fireEvent.click(screen.getByTestId("queue-remove"));

    await waitFor(() => expect(screen.getByTestId("queue-notice")).toBeTruthy());
    expect(screen.getByTestId("queue-notice").textContent).toContain(
      copy("page.concurrency.queue.removeFailed"),
    );
    expect(screen.getByTestId("queue-notice").textContent).toContain("item is locked");
  });

  it("refuses a second removal while one is in flight", async () => {
    const pending = deferred<QueueRemovalOutcome>();
    const onRemove = vi.fn(() => pending.promise);

    draw(
      { kind: "ready", turns: [turn(), turn({ itemId: "q-2" })] },
      { onRemove, initiallyOpen: true },
    );

    fireEvent.click(screen.getAllByTestId("queue-remove")[0] as HTMLElement);

    await waitFor(() =>
      expect((screen.getAllByTestId("queue-remove")[1] as HTMLButtonElement).disabled).toBe(true),
    );

    fireEvent.click(screen.getAllByTestId("queue-remove")[1] as HTMLElement);
    expect(onRemove).toHaveBeenCalledTimes(1);

    pending.settle({ kind: "removed", disposition: "dequeued" });
    await waitFor(() => expect(screen.getByTestId("queue-notice")).toBeTruthy());
  });

  it("turns a rejected verb into a failure notice rather than an unhandled rejection", async () => {
    const onRemove = vi.fn(() => Promise.reject(new Error("bridge gone")));

    draw({ kind: "ready", turns: [turn()] }, { onRemove, initiallyOpen: true });

    fireEvent.click(screen.getByTestId("queue-remove"));

    await waitFor(() => expect(screen.getByTestId("queue-notice")).toBeTruthy());
    expect(screen.getByTestId("queue-notice").textContent).toContain("bridge gone");
  });
});

describe("a host without the verb gets no control", () => {
  it("draws no remove button and says why", () => {
    draw({ kind: "ready", turns: [turn()] }, { initiallyOpen: true });

    expect(screen.queryByTestId("queue-remove")).toBeNull();
    expect(screen.getByText(copy("page.concurrency.queue.unavailable"))).toBeTruthy();
  });
});
