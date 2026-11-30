// @vitest-environment jsdom
/**
 * Re-opening an open page, and what the page does with it.
 *
 * The frame hands a new request's params to the instance that request names
 * (`reopen.ts`); these cases draw the reader-facing half of that promise. A page
 * that is already showing lands on the section the new request names, and a
 * request that repeats the params it already had does not pull the reader a
 * second time.
 *
 * The dock is a fake with the one behaviour that matters here -- replacing a
 * panel's params re-renders the page with them -- because the real dock cannot
 * run in jsdom. It merges the record it is given and drops explicit `undefined`
 * keys, exactly as `dockview` documents its own `update`; the frame relies on
 * that to remove a key a later request no longer carries.
 */

import { act, render } from "@testing-library/react";
import { useEffect, useState, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { IDockviewPanelProps } from "dockview-react";

import { LocaleProvider } from "../i18n/index.js";
import type { ContextPageInjection, ContextPageParams } from "../page/context/contract.js";
import { contextUsageSectionId } from "../page/context/contract.js";
import { ContextPage, CONTEXT_PAGE_ID, contextPage } from "../page/context/page.js";
import { ContextPageProvider } from "../page/context/provider.js";
import type { PageProps } from "../page/index.js";

import { createBadgeStore } from "./badge.js";
import { FrameHostProvider, type FrameHost } from "./host-context.js";
import type { PagePanelParams } from "./instance.js";
import { PageHost } from "./PageHost.js";
import { reopenInstance, type ReopenablePanel } from "./reopen.js";
import { createDockPageRegistry } from "./registry.js";
import type { DockPlacement } from "./types.js";

/** The tab id the fake dock gives the one page these cases re-open. */
const TAB_ID = "context-1";

/** A ready reading with four sections and a usage receipt, so the anchor exists. */
const INJECTION: ContextPageInjection = {
  reading: {
    status: "ready",
    view: {
      tokens: 23163,
      limit: 1000000,
      source: "agent-config",
      percentage: 2.3163,
      parts: { system: 703, tools: 22400, messages: 60 },
      estimated: true,
    },
  },
  usage: { status: "ready", total: 39600, includesPerRun: null },
  compaction: null,
};

/**
 * Record what the page asked to bring into view.
 *
 * jsdom implements no layout and no `scrollIntoView`, so the landing is asserted
 * against a stand-in: which element was asked for is the fact the reader acts
 * on, and the scroll itself has nothing to act on here.
 *
 * @returns the elements the page scrolled to, in call order
 */
function recordScrolls(): Element[] {
  const scrolled: Element[] = [];

  Element.prototype.scrollIntoView = function scrollIntoView(this: Element): void {
    scrolled.push(this);
  };

  return scrolled;
}

/**
 * The params a dock holds after an update.
 *
 * `dockview` merges the record it is handed and drops the keys that are
 * explicitly `undefined`, which is how the frame removes a key a later request
 * no longer carries. A fake that replaced the record outright would hide that
 * half of the contract.
 *
 * @param current the params the panel holds
 * @param next the record the frame delivered
 * @returns the params after the merge
 */
function dockUpdate(
  current: Record<string, unknown>,
  next: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...current, ...next };

  for (const [key, value] of Object.entries(merged)) {
    if (value === undefined) delete merged[key];
  }

  return merged;
}

/** One mounted page instance, and the params it has been rendered with. */
interface MountedPage {
  readonly panel: ReopenablePanel;
  readonly received: ReadonlyArray<Readonly<Partial<ContextPageParams>>>;
}

/** @param params the page's own params @returns a registry that places the page */
function registryWith(
  received: Array<Readonly<Partial<ContextPageParams>>>,
): ReturnType<typeof createDockPageRegistry> {
  const registry = createDockPageRegistry({
    placements: new Map<string, DockPlacement>([
      [CONTEXT_PAGE_ID, { zone: "main", minWidth: 480 }],
    ]),
  });

  /** Record what the frame handed the page, then draw the page itself. */
  function Recorded(props: PageProps<ContextPageParams>): ReactElement {
    received.push(props.params);

    return <ContextPage {...props} />;
  }

  registry.register({ ...contextPage, component: Recorded });

  return registry;
}

/**
 * Mount one page host with a fake dock panel behind it.
 *
 * @param initial the page's own params, as the tab was opened with them
 * @returns the panel a request resolves to, and the params the page received
 */
function mountPage(initial: Record<string, unknown>): MountedPage {
  const received: Array<Readonly<Partial<ContextPageParams>>> = [];
  const held: { params: Record<string, unknown> } = {
    params: { pageId: CONTEXT_PAGE_ID, ...initial },
  };
  const deliver = { current: (_: Record<string, unknown>) => {} };

  const api = {
    id: TAB_ID,
    isActive: true,
    isVisible: true,
    setTitle: vi.fn(),
    close: vi.fn(),
    setActive: vi.fn(),
    updateParameters: (next: Record<string, unknown>): void => {
      held.params = dockUpdate(held.params, next);
      deliver.current(held.params);
    },
  };

  const panel: ReopenablePanel = {
    get params() {
      return held.params;
    },
    api,
  };

  const registry = registryWith(received);
  const host: FrameHost = {
    registry,
    badges: createBadgeStore(),
    openPage: vi.fn(() => "opened"),
    closeTab: vi.fn(),
    hideTab: vi.fn(),
  };

  /** The dock's own component: it re-renders the page with the params it holds. */
  function Host(): ReactElement {
    const [params, setParams] = useState(held.params);

    useEffect(() => {
      deliver.current = setParams;
    }, []);

    return (
      <ContextPageProvider value={INJECTION}>
        <PageHost {...({ api, params } as unknown as IDockviewPanelProps<PagePanelParams>)} />
      </ContextPageProvider>
    );
  }

  render(
    <LocaleProvider locale="en">
      <FrameHostProvider value={host}>
        <Host />
      </FrameHostProvider>
    </LocaleProvider>,
  );

  return { panel, received };
}

describe("re-opening a page that is already open", () => {
  it("lands on the section the new request names", () => {
    const scrolled = recordScrolls();
    const { panel, received } = mountPage({ conversationId: "conv-1" });

    // The tab was opened at the top: nothing has moved the reader yet.
    expect(scrolled).toEqual([]);

    act(() => {
      reopenInstance(panel, CONTEXT_PAGE_ID, { conversationId: "conv-1", section: "usage" });
    });

    const section = document.getElementById(contextUsageSectionId(TAB_ID));

    expect(received.at(-1)).toEqual({ conversationId: "conv-1", section: "usage" });
    expect(section).not.toBeNull();
    expect(scrolled).toEqual([section]);
    expect(document.activeElement).toBe(section);
  });

  it("does not land a second time when the same request is repeated", () => {
    const scrolled = recordScrolls();
    const { panel } = mountPage({ conversationId: "conv-1" });

    act(() => {
      reopenInstance(panel, CONTEXT_PAGE_ID, { conversationId: "conv-1", section: "usage" });
    });
    expect(scrolled).toHaveLength(1);

    act(() => {
      reopenInstance(panel, CONTEXT_PAGE_ID, { conversationId: "conv-1", section: "usage" });
    });

    expect(scrolled).toHaveLength(1);
  });

  it("lands again when the reader asks for the section after the ordinary view", () => {
    const scrolled = recordScrolls();
    const { panel } = mountPage({ conversationId: "conv-1" });

    act(() => {
      reopenInstance(panel, CONTEXT_PAGE_ID, { conversationId: "conv-1", section: "usage" });
    });
    // The ordinary view names no section, so the next ask is a new request even
    // though it spells the same params as the first one.
    act(() => {
      reopenInstance(panel, CONTEXT_PAGE_ID, { conversationId: "conv-1" });
    });

    expect(scrolled).toHaveLength(1);

    act(() => {
      reopenInstance(panel, CONTEXT_PAGE_ID, { conversationId: "conv-1", section: "usage" });
    });

    expect(scrolled).toHaveLength(2);
  });
});
