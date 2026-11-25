// @vitest-environment jsdom
/**
 * The draft share's provider: one store above the pages that read it.
 *
 * The cases are chosen around the two ways this seam can be wrong. A consumer
 * that silently gets no share would keep an editable box and drop the text, so
 * the missing provider is asserted to throw, on the client and during a server
 * render. A provider that handed out a different object per consumer would give
 * each panel its own draft while looking correct in one panel, so identity and
 * a shared read are both checked from two consumers.
 */

import { act, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { createDraftShare, type DraftShare } from "./draft-share.js";
import {
  DraftShareProvider,
  useDraftShare,
  useOptionalDraftShare,
} from "./DraftShareProvider.js";
import { useDraft } from "./use-draft.js";

/** A consumer that only proves it received the provider's share. */
function Capture(props: { readonly into: DraftShare[] }): null {
  props.into.push(useDraftShare());

  return null;
}

/** A consumer that draws one conversation's draft. */
function Value(props: { readonly id: string }): ReactElement {
  const draft = useDraft(useDraftShare(), "conv-1");

  return <span data-testid={props.id}>{draft === undefined ? "unread" : (draft ?? "none")}</span>;
}

/** A consumer that reports whether a provider is above it, without throwing. */
function Optional(): ReactElement {
  return <span data-testid="optional">{useOptionalDraftShare() === null ? "none" : "share"}</span>;
}

describe("DraftShareProvider", () => {
  it("hands every consumer the same share object", () => {
    const share = createDraftShare();
    const seen: DraftShare[] = [];

    render(
      <DraftShareProvider share={share}>
        <Capture into={seen} />
        <Capture into={seen} />
      </DraftShareProvider>,
    );

    expect(seen).toHaveLength(2);
    expect(seen[0]).toBe(share);
    expect(seen[1]).toBe(share);
  });

  it("shows two consumers the same value for one conversation", () => {
    const share = createDraftShare();

    render(
      <DraftShareProvider share={share}>
        <Value id="left" />
        <Value id="right" />
      </DraftShareProvider>,
    );

    act(() => {
      share.set("conv-1", "hello");
    });

    // Two independent subscriptions over one store: a provider that rebuilt the
    // value would leave the second consumer reading its own copy.
    expect(screen.getByTestId("left").textContent).toBe("hello");
    expect(screen.getByTestId("right").textContent).toBe("hello");
  });

  it("throws outside a provider, naming the missing wrapper", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);

    try {
      expect(() => render(<Value id="only" />)).toThrow(/DraftShareProvider/);
    } finally {
      quiet.mockRestore();
    }
  });

  it("throws during a server render outside a provider too", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);

    try {
      expect(() => renderToString(<Value id="only" />)).toThrow(/DraftShareProvider/);
    } finally {
      quiet.mockRestore();
    }
  });

  it("renders on the server inside a provider, drawing the unread state", () => {
    const markup = renderToString(
      <DraftShareProvider share={createDraftShare()}>
        <Value id="only" />
      </DraftShareProvider>,
    );

    // A store read during a server render is the same read: nothing has been
    // typed, so the markup says "unread" rather than claiming an empty draft.
    expect(markup).toContain("unread");
  });

  it("lets a caller detect the absence without throwing", () => {
    render(<Optional />);

    expect(screen.getByTestId("optional").textContent).toBe("none");
  });

  it("reports the share through the optional read when one is provided", () => {
    render(
      <DraftShareProvider share={createDraftShare()}>
        <Optional />
      </DraftShareProvider>,
    );

    expect(screen.getByTestId("optional").textContent).toBe("share");
  });
});
