// @vitest-environment jsdom
/**
 * The panel's transport before a page handle exists.
 *
 * Its own file because the handle is acquired exactly once per page and cached:
 * `acquireVsCodeApi()` may be called once, and the host throws on a second call.
 * A case that needs "this page never got one" therefore has to run in a module
 * instance that has not acquired yet, which is a different file, not a different
 * test in the same one.
 */

import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { useConversationTransport } from "@haruyuki/ui";
import type { SendOutcome } from "@haruyuki/ui";

import { PanelTransportHost } from "../panel-transport-host.js";

describe("the panel's transport with no page handle", () => {
  it("fails a send instead of hanging, and reads no draft", async () => {
    // No `acquireVsCodeApi` is installed in this file at all, which is what a page
    // opened outside a webview looks like.
    const ref: {
      send: (text: string) => Promise<SendOutcome>;
      read: (id: string) => Promise<string | null>;
      write: (id: string, text: string) => Promise<void>;
    } = {
      send: () => Promise.resolve({ kind: "failed", reason: "not wired" }),
      read: () => Promise.resolve("not wired"),
      write: () => Promise.resolve(),
    };

    function Capture(): React.ReactElement {
      const transport = useConversationTransport();

      ref.send = transport.send;
      ref.read = transport.readDraft;
      ref.write = transport.writeDraft;

      return <output>ready</output>;
    }

    render(
      <PanelTransportHost conversationId="conv-1">
        <Capture />
      </PanelTransportHost>,
    );

    // A send that cannot be posted is a failure the composer can show, not a
    // promise that never settles and leaves the button disabled forever.
    await expect(ref.send("hello")).resolves.toEqual({
      kind: "failed",
      reason: "this page is not a panel",
    });

    await expect(ref.read("conv-1")).resolves.toBeNull();

    // A write with nowhere to go resolves: the draft is lost, and the reader still
    // has the text on screen, so there is nothing to report.
    await expect(ref.write("conv-1", "a draft")).resolves.toBeUndefined();
  });
});
