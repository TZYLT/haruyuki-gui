// @vitest-environment jsdom
/**
 * The queue-count seam the frame hands a page.
 *
 * Three behaviours are pinned here, and they are the whole of what the queued
 * line needed from the frame layer:
 *
 * - a shell that supplies the seam puts a count on the page, from a number it did
 *   not invent;
 * - a shell that supplies nothing renders the page exactly as before, with no
 *   `queuedCount` key at all;
 * - a seam that has not been answered yet hands over nothing, not a zero. Zero is
 *   the engine saying nothing is waiting, so a host that guessed it would be
 *   reporting a reading it never received.
 *
 * The store is a fake rather than either shell's own: what is under test is the
 * hook and the spread, and a fake lets the assertions be about what the page
 * received rather than about how a frame is parsed. Each shell's parse path has
 * its own cases next to it.
 */

import { render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { IDockviewPanelProps } from "dockview-react";

import { LocaleProvider } from "../i18n/index.js";
import type { PageProps, PageRegistry } from "../page/index.js";

import { createBadgeStore } from "./badge.js";
import { FrameHostProvider, type FrameHost } from "./host-context.js";
import type { PagePanelParams } from "./instance.js";
import { PageHost } from "./PageHost.js";
import {
  FrameQueueCountProvider,
  QUEUED_COUNT_UNKNOWN,
  readQueuedCount,
  type FrameQueueCount,
  type QueuedCountReading,
} from "./queue-count.js";
import { createDockPageRegistry } from "./registry.js";
import type { DockPlacement } from "./types.js";

/** A page that publishes the count it was handed, and whether it got one. */
function ProbePage(props: PageProps & { readonly queuedCount?: number }): ReactElement {
  return (
    <div>
      <output data-testid="count">{String(props.queuedCount)}</output>
      <output data-testid="given">{String(props.queuedCount !== undefined)}</output>
    </div>
  );
}

/** @param component the page to register @returns a registry that places it */
function registryWith(component: (props: PageProps) => ReactElement): PageRegistry<DockPlacement> {
  const registry = createDockPageRegistry({
    placements: new Map([["demo", { zone: "main", minWidth: 480 }]]),
  });

  registry.register({
    id: "demo",
    titleKey: "page.frame.picker.main",
    icon: "warning",
    component,
  });

  return registry;
}

/** @param registry the pages to serve @returns a host whose verbs are spies */
function hostOf(registry: PageRegistry<DockPlacement>): FrameHost {
  return {
    registry,
    badges: createBadgeStore(),
    openPage: vi.fn(() => "opened"),
    closeTab: vi.fn(),
    hideTab: vi.fn(),
  };
}

/** @returns fake panel props for one instance */
function panelProps(): IDockviewPanelProps<PagePanelParams> {
  return {
    api: {
      id: "demo-1",
      isVisible: true,
      isActive: true,
      setTitle: vi.fn(),
      close: vi.fn(),
      setActive: vi.fn(),
    },
    params: { pageId: "demo" },
  } as unknown as IDockviewPanelProps<PagePanelParams>;
}

/** A seam whose reading the test moves by hand. */
function storeOf(initial: QueuedCountReading = QUEUED_COUNT_UNKNOWN): FrameQueueCount & {
  set(next: QueuedCountReading): void;
  publishes(): number;
} {
  let held = initial;
  let published = 0;

  const listeners = new Set<() => void>();

  return {
    publishes: () => published,
    get: () => held,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    set(next) {
      held = next;
      published += 1;

      for (const listener of [...listeners]) listener();
    },
  };
}

/**
 * Mount the page host, optionally under a seam.
 *
 * @param seam the queue-count seam, or nothing for the base case
 * @returns the render result
 */
function mount(seam?: FrameQueueCount): ReturnType<typeof render> {
  const host = hostOf(registryWith(ProbePage as (props: PageProps) => ReactElement));
  const page = <PageHost {...panelProps()} />;

  return render(
    <LocaleProvider locale="en">
      <FrameHostProvider value={host}>
        {seam === undefined ? (
          page
        ) : (
          <FrameQueueCountProvider value={seam}>{page}</FrameQueueCountProvider>
        )}
      </FrameHostProvider>
    </LocaleProvider>,
  );
}

describe("the frame's queue-count seam", () => {
  it("hands the page a count a pushed answer carried", async () => {
    const seam = storeOf();

    mount(seam);
    seam.set(3);

    await waitFor(() => expect(screen.getByTestId("count").textContent).toBe("3"));
    expect(screen.getByTestId("given").textContent).toBe("true");
  });

  it("hands over nothing while the engine has not answered", () => {
    const seam = storeOf();

    mount(seam);

    // Not "0": the page must be able to tell "nothing is waiting" from "nobody
    // has told me", and an omitted prop is the only shape that carries the
    // difference through `exactOptionalPropertyTypes`.
    expect(screen.getByTestId("given").textContent).toBe("false");
    expect(screen.getByTestId("count").textContent).toBe("undefined");
  });

  it("renders the page exactly as before when no seam is supplied", () => {
    mount();

    expect(screen.getByTestId("given").textContent).toBe("false");
  });

  it("passes a real zero through, because zero is an answer", async () => {
    const seam = storeOf(2);

    mount(seam);
    seam.set(0);

    // The engine emptied the queue. The line draws nothing for a zero, but the
    // host still reports it: a host that dropped zero would make the page's own
    // rule unreachable and the two states indistinguishable again.
    await waitFor(() => expect(screen.getByTestId("count").textContent).toBe("0"));
    expect(screen.getByTestId("given").textContent).toBe("true");
  });
});

describe("reading a pushed count", () => {
  it("takes a non-negative whole number and refuses everything else", () => {
    expect(readQueuedCount(0)).toBe(0);
    expect(readQueuedCount(4)).toBe(4);

    // Each of these would put a number on screen the engine never reported.
    for (const value of [-1, 1.5, "3", null, undefined, {}, [], true, Number.NaN]) {
      expect(readQueuedCount(value), JSON.stringify(value)).toBeNull();
    }
  });
});
