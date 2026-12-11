// @vitest-environment jsdom
/**
 * Removing a queued turn from the concurrent-work page.
 *
 * The case runs the whole seam a press takes: the page claims the conversation it
 * presents, the removal goes out with that claim and the row id, and the list the
 * engine answers with afterwards is what the reader sees -- one row shorter. The
 * engine is a fake, and the frames are delivered through the same store the bridge
 * writes into.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { bridge } = vi.hoisted(() => ({
  bridge: {
    invoke: vi.fn(),
    on: vi.fn(() => () => undefined),
  },
}));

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
  shellBridge: bridge,
}));

import { LocaleProvider, type PageProps } from "@haruyuki/ui";

import { BRIDGE_CHANNEL_NAMES, SETTINGS_CHANNELS } from "../../shared/bridge.js";
import { QUEUE_REMOVE_CHANNEL } from "../../shared/channels/queue.js";
import { desktopConcurrencyPage } from "../concurrency-page-host.js";
import { engineReady } from "../runtime-wiring.js";
import { deliverConversationFrame } from "../stores.js";

/** One `session.view` frame for the queue entity. */
function queueFrame(items: readonly { readonly id: string; readonly content: string }[]): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 1,
    t: "session.view",
    body: {
      instanceId: "test",
      selector: "entity.queue",
      params: { conversationId: "conv-1" },
      revision: 1,
      epoch: 1,
      value: { conversationId: "conv-1", items, count: items.length },
    },
  });
}

/** The page props a frame hands one instance; the tab pins its conversation. */
function propsOf(): PageProps {
  return {
    instanceId: "concurrency-1",
    params: { agentId: "agent-a", conversationId: "conv-1" },
    openPage: () => "",
    visible: true,
  } as unknown as PageProps;
}

beforeEach(() => {
  bridge.invoke.mockReset();
  bridge.on.mockReset();
  bridge.on.mockReturnValue(() => undefined);

  bridge.invoke.mockImplementation((channel: string, payload?: unknown) => {
    if (channel === BRIDGE_CHANNEL_NAMES.conversationBind) {
      void payload;

      return Promise.resolve({ ok: true, token: "token-1" });
    }

    if (channel === QUEUE_REMOVE_CHANNEL) {
      return Promise.resolve({ ok: true, removed: true, itemId: "row-1" });
    }

    if (channel === SETTINGS_CHANNELS.invoke) {
      return Promise.resolve({ ok: true, scope: null, generation: 1 });
    }

    return Promise.resolve(undefined);
  });
});

describe("the concurrent-work page's queue removal", () => {
  it("waits for readiness and asks for the claim again instead of giving up", async () => {
    let claims = 0;

    bridge.invoke.mockImplementation((channel: string, payload?: unknown) => {
      if (channel === BRIDGE_CHANNEL_NAMES.conversationBind) {
        claims += 1;

        // The first ask arrives before the engine answered; the second one is the
        // retry the readiness edge is supposed to trigger.
        return claims === 1
          ? Promise.resolve({ ok: false, reason: "not-ready" })
          : Promise.resolve({ ok: true, token: "token-1" });
      }

      if (channel === SETTINGS_CHANNELS.invoke) {
        return Promise.resolve({ ok: true, scope: null, generation: 1 });
      }

      void payload;

      return Promise.resolve(undefined);
    });

    const Page = desktopConcurrencyPage.component;

    render(
      <LocaleProvider locale="en">
        <Page {...propsOf()} />
      </LocaleProvider>,
    );

    act(() => {
      deliverConversationFrame(queueFrame([{ id: "row-1", content: "first turn" }]));
    });

    // Waiting for the claim is not "this host cannot remove turns": the page says
    // it is still reconnecting, and it draws no remove control yet.
    await waitFor(() => expect(screen.getByText("Reconnecting")).toBeTruthy());
    expect(screen.queryByText("This host cannot remove queued turns.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove the queued turn: first turn" })).toBeNull();

    // The engine becomes reachable; the page asks again and the control appears.
    act(() => {
      engineReady.setBridgeAccepted();
      engineReady.setRuntimeReady(true);
    });

    expect(
      await screen.findByRole("button", { name: "Remove the queued turn: first turn" }),
    ).toBeTruthy();
    expect(claims).toBe(2);
  });

  it("keeps the permanent sentence when the shell refused the claim", async () => {
    bridge.invoke.mockImplementation((channel: string) => {
      if (channel === BRIDGE_CHANNEL_NAMES.conversationBind) {
        return Promise.resolve({ ok: false, reason: "claim-mismatch" });
      }

      return Promise.resolve({ ok: true, scope: null, generation: 1 });
    });

    const Page = desktopConcurrencyPage.component;

    render(
      <LocaleProvider locale="en">
        <Page {...propsOf()} />
      </LocaleProvider>,
    );

    act(() => {
      deliverConversationFrame(queueFrame([{ id: "row-1", content: "first turn" }]));
    });

    // A refusal is a verdict, not a moment: the page states the host cannot remove
    // turns, which is a different sentence from the waiting one.
    await waitFor(() =>
      expect(screen.getByText("This host cannot remove queued turns.")).toBeTruthy(),
    );
    expect(screen.queryByText("Reconnecting")).toBeNull();
  });

  it("removes the pressed turn and draws the shorter list the engine answers with", async () => {
    const Page = desktopConcurrencyPage.component;

    render(
      <LocaleProvider locale="en">
        <Page {...propsOf()} />
      </LocaleProvider>,
    );

    // The queue follows the window's conversation; the frame is delivered through
    // the same channel the main process writes into.
    act(() => {
      deliverConversationFrame(
        queueFrame([
          { id: "row-1", content: "first turn" },
          { id: "row-2", content: "second turn" },
        ]),
      );
    });

    const remove = await screen.findByRole("button", {
      name: "Remove the queued turn: first turn",
    });

    fireEvent.click(remove);

    await waitFor(() =>
      expect(bridge.invoke).toHaveBeenCalledWith(
        QUEUE_REMOVE_CHANNEL,
        expect.objectContaining({ itemId: "row-1", token: "token-1", conversationId: "conv-1" }),
      ),
    );

    // The engine's next queue frame is the list without the removed row.
    act(() => {
      deliverConversationFrame(queueFrame([{ id: "row-2", content: "second turn" }]));
    });

    await waitFor(() => expect(screen.queryByText("first turn")).toBeNull());

    expect(screen.getByText("second turn")).toBeTruthy();
  });
});
