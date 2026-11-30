// @vitest-environment jsdom
/**
 * The context-reading seam the frame hands a page.
 *
 * Three behaviours are pinned here, and they are the whole of what the title
 * band's chip needed from the frame layer:
 *
 * - a shell that supplies the seam puts a chip on the page, from a reading it
 *   did not invent;
 * - a shell whose reading is not one to draw -- no answer yet, nothing reported,
 *   an unreadable answer -- hands over nothing, and the page grows no chip;
 * - a shell that supplies nothing renders the page exactly as before, with no
 *   `contextView` key at all.
 *
 * The store is a fake rather than either shell's own: what is under test is the
 * hook and the spread, and a fake lets the assertions be about what the page
 * received rather than about how a frame is parsed. Each shell's parse path has
 * its own cases next to it.
 *
 * The probe page draws the real chip through `contextChip`, because the seam is
 * only delivered if the title band actually grows one -- a probe that printed
 * the object would prove the prop arrived without proving the chip does.
 */

import { act, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { IDockviewPanelProps } from "dockview-react";

import { contextChip } from "../components/index.js";
import { LocaleProvider } from "../i18n/index.js";
import type { ContextPageView } from "../page/context/contract.js";
import type { PageProps, PageRegistry } from "../page/index.js";

import { createBadgeStore } from "./badge.js";
import {
  FrameContextViewProvider,
  NO_CONTEXT_VIEW,
  type FrameContextViewChannel,
} from "./context-view-channel.js";
import { FrameHostProvider, type FrameHost } from "./host-context.js";
import type { PagePanelParams } from "./instance.js";
import { PageHost } from "./PageHost.js";
import { createDockPageRegistry } from "./registry.js";
import type { DockPlacement } from "./types.js";

/** A page that draws the toolbar chip the host's reading produces. */
function ProbePage(
  props: PageProps & { readonly contextView?: ContextPageView | null },
): ReactElement {
  return (
    <div>
      <div data-testid="toolbar">{contextChip(props.contextView)}</div>
      <output data-testid="given">{String(props.contextView !== undefined)}</output>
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

/** @returns a reading the engine could have reported */
function reading(): ContextPageView {
  return {
    tokens: 84_000,
    limit: 128_000,
    source: "agent-config",
    percentage: 65.625,
    parts: null,
    estimated: false,
  };
}

/** A seam whose reading the test moves by hand. */
function seamOf(initial: ContextPageView | null = NO_CONTEXT_VIEW): FrameContextViewChannel & {
  set(next: ContextPageView | null): void;
} {
  let held = initial;

  const listeners = new Set<() => void>();

  return {
    get: () => held,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    set(next) {
      held = next;

      for (const listener of [...listeners]) listener();
    },
  };
}

/**
 * Mount the page host, optionally under a seam.
 *
 * @param seam the context-view seam, or nothing for the base case
 * @returns the render result
 */
function mount(seam?: FrameContextViewChannel): ReturnType<typeof render> {
  const host = hostOf(registryWith(ProbePage as (props: PageProps) => ReactElement));
  const page = <PageHost {...panelProps()} />;

  return render(
    <LocaleProvider locale="en">
      <FrameHostProvider value={host}>
        {seam === undefined ? (
          page
        ) : (
          <FrameContextViewProvider value={seam}>{page}</FrameContextViewProvider>
        )}
      </FrameHostProvider>
    </LocaleProvider>,
  );
}

describe("the frame's context-view seam", () => {
  it("draws the chip for the reading a shell handed over", () => {
    const seam = seamOf(reading());

    const { container } = mount(seam);

    // The figure is the page's own: the chip divides the two numbers the
    // context page prints, so a host that handed over a reading and a page that
    // drew one produce the same text here as on that page.
    expect(container.querySelector(".ui-context-chip")?.textContent).toBe("84k/128k(65.6%)");
    expect(screen.getByTestId("given").textContent).toBe("true");
  });

  it("follows the reading when the shell publishes a new one", () => {
    const seam = seamOf(reading());

    const { container } = mount(seam);

    act(() => {
      seam.set({ ...reading(), tokens: 96_000 });
    });

    expect(container.querySelector(".ui-context-chip")?.textContent).toBe("96k/128k(75%)");
  });

  it("hands over nothing while the shell has no reading to draw", () => {
    mount(seamOf());

    // Not an empty reading: the page must be able to tell "the engine has not
    // answered" from "the engine measured nothing", and an omitted prop is the
    // only shape that carries the difference through `exactOptionalPropertyTypes`.
    expect(screen.queryAllByTestId("toolbar")).toHaveLength(1);
    expect(screen.getByTestId("toolbar").childElementCount).toBe(0);
    expect(screen.getByTestId("given").textContent).toBe("false");
  });

  it("renders the page exactly as before when no seam is supplied", () => {
    mount();

    expect(screen.getByTestId("toolbar").childElementCount).toBe(0);
    expect(screen.getByTestId("given").textContent).toBe("false");
  });
});
