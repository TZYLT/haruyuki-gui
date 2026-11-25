// @vitest-environment jsdom
/**
 * The draft share seen from a mounted component.
 *
 * What the store test cannot see is identity: `useSyncExternalStore` decides
 * whether to re-render by comparing consecutive snapshots, so "a repeated write
 * notifies nobody" has to be joined by "the page did not re-render" and "a real
 * write re-rendered once". The render counter here is that outside view.
 *
 * The remaining cases are the two-panel shape this store exists for: two
 * mountings of one conversation agree, a panel of another conversation is not
 * disturbed, and switching a panel to another conversation shows that
 * conversation rather than the previous one's text.
 */

import { act, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";

import { createDraftShare, type DraftShare, type DraftValue } from "./draft-share.js";
import { useDraft } from "./use-draft.js";

/**
 * Turn the three states into three distinguishable readings.
 *
 * @param value one read of the share
 * @returns a text a test can compare without collapsing the states
 */
function label(value: DraftValue): string {
  if (value === undefined) return "not-read";
  if (value === null) return "no-draft";

  return `text:${value}`;
}

/** What one mounted probe reports. */
interface Probe {
  /** How many times the probe has rendered so far. */
  readonly renders: () => number;
  /** The reading the probe drew. */
  readonly text: () => string;
  /** Unmount the probe. */
  readonly unmount: () => void;
}

/**
 * Mount the hook through a component that counts its own renders.
 *
 * @param share the store the probe reads
 * @param conversationId the conversation the probe draws
 * @param testId the test id the probe's reading is found under
 * @returns the probe's readings
 */
function mountProbe(share: DraftShare, conversationId: string, testId = "draft"): Probe {
  let renders = 0;

  function Probe(): ReactElement {
    renders += 1;

    const draft = useDraft(share, conversationId);

    return <span data-testid={testId}>{label(draft)}</span>;
  }

  const { unmount } = render(<Probe />);

  return {
    renders: () => renders,
    text: () => screen.getByTestId(testId).textContent ?? "",
    unmount,
  };
}

describe("useDraft", () => {
  it("draws not-read and absent as different facts", () => {
    const share = createDraftShare();
    const probe = mountProbe(share, "conversation");

    expect(probe.text()).toBe("not-read");
    expect(probe.renders()).toBe(1);

    act(() => {
      share.hydrate("conversation", null);
    });

    // The same absence drawn as `""` would already be wrong; drawn as
    // "not-read" it would also be wrong, in the other direction.
    expect(probe.text()).toBe("no-draft");
    expect(probe.renders()).toBe(2);
  });

  it("re-renders once for a real write and not at all for a repeated one", () => {
    const share = createDraftShare();
    const probe = mountProbe(share, "conversation");

    act(() => {
      share.hydrate("conversation", "stored");
    });

    expect(probe.text()).toBe("text:stored");
    expect(probe.renders()).toBe(2);

    act(() => {
      // The same text arriving back from the render: a store that notified here
      // would make every controlled input a render loop.
      share.set("conversation", "stored");
    });

    expect(probe.text()).toBe("text:stored");
    expect(probe.renders()).toBe(2);

    act(() => {
      share.set("conversation", "more");
    });

    expect(probe.text()).toBe("text:more");
    expect(probe.renders()).toBe(3);
  });

  it("keeps two mountings of one conversation in agreement", () => {
    const share = createDraftShare();

    function Panel({ side }: { readonly side: string }): ReactElement {
      const draft = useDraft(share, "conversation");

      return <span data-testid={side}>{label(draft)}</span>;
    }

    render(
      <>
        <Panel side="left" />
        <Panel side="right" />
      </>,
    );

    act(() => {
      share.set("conversation", "shared");
    });

    expect(screen.getByTestId("left").textContent).toBe("text:shared");
    expect(screen.getByTestId("right").textContent).toBe("text:shared");
  });

  it("does not re-render a panel of another conversation", () => {
    const share = createDraftShare();
    const quiet = mountProbe(share, "quiet", "quiet");
    const busy = mountProbe(share, "busy", "busy");

    act(() => {
      share.set("busy", "typing");
    });

    expect(busy.text()).toBe("text:typing");
    expect(busy.renders()).toBe(2);
    expect(quiet.text()).toBe("not-read");
    expect(quiet.renders()).toBe(1);
  });

  it("shows the new conversation when a panel is switched to it", () => {
    const share = createDraftShare();

    share.hydrate("first", "one");
    share.hydrate("second", null);

    function Panel({ id }: { readonly id: string }): ReactElement {
      const draft = useDraft(share, id);

      return <span data-testid="draft">{label(draft)}</span>;
    }

    const { rerender } = render(<Panel id="first" />);

    expect(screen.getByTestId("draft").textContent).toBe("text:one");

    rerender(<Panel id="second" />);

    expect(screen.getByTestId("draft").textContent).toBe("no-draft");
  });

  it("lets go on unmount, so a later write reaches nobody", () => {
    const share = createDraftShare();
    const probe = mountProbe(share, "conversation");

    probe.unmount();

    const renders = probe.renders();

    act(() => {
      share.set("conversation", "after unmount");
    });

    // The store still holds the text; what must not happen is a render of a
    // component that is gone, which React reports as a warning and which this
    // count would show as a fourth render.
    expect(probe.renders()).toBe(renders);
    expect(share.get("conversation")).toBe("after unmount");
  });
});
