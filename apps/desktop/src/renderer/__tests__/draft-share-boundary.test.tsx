// @vitest-environment jsdom
/**
 * The draft store the desktop window hands its pages.
 *
 * The window, not the panel, owns one draft per conversation: two panes of the
 * same conversation must draw the same unsent sentence. `DraftShareBoundary`
 * is where that promise is kept, so the cases below drive it through the same
 * two hooks a page uses -- `useDraftShare` to find the store and `useDraft` to
 * read it -- and check the three ways the seam can fail:
 *
 * - two consumers under one boundary must be looking at the same store and the
 *   same text (a provider that minted one store per consumer would still look
 *   right in a single pane);
 * - outside the boundary the read must refuse to guess rather than quietly
 *   supply a private store (the degrade-to-private path belongs to the page,
 *   and it is not cross-pane sync);
 * - the store must survive StrictMode's cleanup-and-remount pair, which is why
 *   the boundary must not dispose it.
 */

import { act, render, screen } from "@testing-library/react";
import { StrictMode, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { useConversationLive, useDraft, useDraftShare, type DraftShare } from "@haruyuki/ui";

// `boundaries.tsx` reaches the preload surface through `boot.ts`, which reads the
// window and demands a `#root` element at import time. This case is about the
// provider above the frame, not about bootstrap, so the window is stubbed out.
vi.mock("../boot.js", () => ({
  boot: {
    theme: { mode: "light", contrast: "normal" },
    fontScale: "md",
    locale: "en",
    panel: null,
    crash: null,
    bridge: { appVersion: "0.0.0", bridgeVersion: "1", frameProtocolVersion: 1 },
    identity: null,
  },
  shellBridge: undefined,
}));

import { DraftShareBoundary } from "../boundaries.js";

/** The live half's history input, which the page cases do not exercise. */
const NO_BLOCKS: readonly [] = [];

/** A consumer that draws one conversation's draft the way a page would. */
function Reader(props: { readonly id: string }): ReactElement {
  const draft = useDraft(useDraftShare(), "conv-1");
  const text = draft === undefined ? "unread" : draft === null ? "none" : `text:${draft}`;

  return <span data-testid={props.id}>{text}</span>;
}

/**
 * A consumer that records the store it was handed.
 *
 * The hook is the public contract: a page finds its store through it, so a test
 * that captured the provider's internals instead would not prove a page can.
 */
function Capture(props: { readonly into: DraftShare[] }): null {
  props.into.push(useDraftShare());

  return null;
}

/**
 * One page's live half, driven without the dock.
 *
 * It calls the hook the conversation page calls and passes no share, so the
 * store it reads has to come from the boundary. That is the seam a page-local
 * fallback would silently bypass.
 */
function Panel(props: { readonly id: string }): ReactElement {
  const live = useConversationLive(
    {
      conversationId: "conv-1",
      send: () => Promise.resolve({ kind: "accepted" as const }),
      stop: () => undefined,
      readDraft: () => Promise.resolve<string | null>(""),
      writeDraft: () => Promise.resolve(),
    },
    NO_BLOCKS,
  );

  return (
    <span data-testid={props.id}>{live.draft === undefined ? "unread" : (live.draft ?? "none")}</span>
  );
}

describe("DraftShareBoundary", () => {
  it("gives two pages of one conversation one store and the same text", () => {
    const seen: DraftShare[] = [];

    render(
      <DraftShareBoundary>
        <Capture into={seen} />
        <Reader id="left" />
        <Reader id="right" />
        <Capture into={seen} />
      </DraftShareBoundary>,
    );

    const [first] = seen;

    if (first === undefined) throw new Error("the boundary supplied no share");
    expect(seen).toHaveLength(2);
    expect(seen[1]).toBe(first);

    act(() => {
      first.set("conv-1", "hello");
    });

    // Both panes read the same store: one write, one text, no second copy that
    // fills on its own schedule.
    expect(screen.getByTestId("left").textContent).toBe("text:hello");
    expect(screen.getByTestId("right").textContent).toBe("text:hello");
  });

  it("lets the page's own hook find the boundary's store", async () => {
    const seen: DraftShare[] = [];

    render(
      <DraftShareBoundary>
        <Capture into={seen} />
        <Panel id="left" />
        <Panel id="right" />
      </DraftShareBoundary>,
    );

    // Let the pages' draft read settle so the write below is the only update in
    // flight; the read is not what this case is about.
    await act(async () => undefined);

    const [first] = seen;

    if (first === undefined) throw new Error("the boundary supplied no share");

    act(() => {
      first.set("conv-1", "through the boundary");
    });

    // Both panes found the same store through the page's own hook. A page-local
    // fallback would have given each one a private copy, and this write would
    // show in neither.
    expect(screen.getByTestId("left").textContent).toBe("through the boundary");
    expect(screen.getByTestId("right").textContent).toBe("through the boundary");
  });

  it("refuses to guess without the boundary instead of falling back silently", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);

    try {
      expect(() => render(<Reader id="only" />)).toThrow(/DraftShareProvider/);
    } finally {
      quiet.mockRestore();
    }
  });

  it("keeps the store alive across StrictMode's double mount", () => {
    const seen: DraftShare[] = [];

    render(
      <StrictMode>
        <DraftShareBoundary>
          <Capture into={seen} />
          <Reader id="reader" />
        </DraftShareBoundary>
      </StrictMode>,
    );

    const share = seen.at(-1);

    if (share === undefined) throw new Error("the boundary supplied no share");

    act(() => {
      share.set("conv-1", "still here");
    });

    // A boundary that disposed on unmount would have handed the second mount a
    // dead store, and this read would stay "unread".
    expect(screen.getByTestId("reader").textContent).toBe("text:still here");
  });
});
