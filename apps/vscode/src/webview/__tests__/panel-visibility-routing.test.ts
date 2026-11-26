/** @vitest-environment jsdom */
/**
 * The visibility message must not reach the frame bridge.
 *
 * The host posts a panel's two flags every time the editor moves between tabs.
 * They are the shell's own vocabulary, not a frame, so the routing seam has to
 * consume them before the bridge does -- the bridge counts any kind it does not
 * recognise as a malformed frame, and a counter that climbs on every tab switch
 * would read as a protocol defect in whatever diagnostic looked at it next.
 *
 * The reading itself is pinned in `page-host.test.tsx`; this file is about the
 * seam, so it asserts the counter rather than the flags.
 */

import { describe, expect, it } from "vitest";

import { createTransport } from "../transport.js";
import { PANEL_VISIBILITY_KIND } from "../panel-visibility.js";

/** A transport over a hand-driven message target. */
function createSession(): {
  transport: ReturnType<typeof createTransport>;
  deliver(data: unknown): void;
} {
  const target = new EventTarget();

  const transport = createTransport({
    api: { postMessage: () => undefined },
    events: target as unknown as Pick<Window, "addEventListener" | "removeEventListener">,
  });

  return {
    transport,
    deliver(data: unknown): void {
      target.dispatchEvent(new MessageEvent("message", { data }));
    },
  };
}

describe("panel visibility routing", () => {
  it("does not count a visibility message as a refused frame", () => {
    const session = createSession();

    const before = session.transport.bridge.stats().refused;

    session.deliver({ kind: PANEL_VISIBILITY_KIND, active: false, visible: true });
    session.deliver({ kind: PANEL_VISIBILITY_KIND, active: true, visible: false });

    // Two tab switches, nothing refused. Before the seam learned this kind the
    // same two messages made `refused` grow by two.
    expect(session.transport.bridge.stats().refused).toBe(before);

    session.transport.dispose();
  });

  it("still counts a message it genuinely cannot read", () => {
    const session = createSession();

    const before = session.transport.bridge.stats().refused;

    // The guard must be exact, not "anything with a kind". A half-written
    // visibility message is a defect and belongs in the counter.
    session.deliver({ kind: PANEL_VISIBILITY_KIND, active: "no", visible: true });

    expect(session.transport.bridge.stats().refused).toBe(before + 1);

    session.transport.dispose();
  });
});
