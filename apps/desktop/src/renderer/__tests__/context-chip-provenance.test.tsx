// @vitest-environment jsdom
/**
 * Whether the chip's pressure figure belongs to the conversation it is drawn on.
 *
 * The chip is the title band's share of the window, and it reads the same
 * `view.context` store the context page does. That answer names no agent, and
 * the engine gives every agent an implicit conversation called `default`: a
 * frame about `default` cannot prove which owner it belongs to. The desktop
 * therefore draws the chip only when the conversation is a named id (unique for
 * the home) or when the engine's own agent directory proves the home has exactly
 * one agent. Otherwise the band stays bare, which is what it already draws for a
 * conversation that reported nothing -- no chip, and no foreign figure.
 *
 * The cases drive the real page scope, the real stores and the real conversation
 * page:
 *
 * - two agents' `default` panes receive a late frame, and neither grows a chip;
 * - a directory with one agent lets the same frame draw;
 * - a named conversation is unaffected, because its id names one owner;
 * - a directory that later reports a second agent takes the chip back down.
 */

import { act, render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** The bridge the entry point would install, recorded instead of spoken to. */
const wire = vi.hoisted(() => {
  const frames: string[] = [];

  const invoke = vi.fn((_channel: string, payload?: unknown) => {
    if (typeof payload === "string") frames.push(payload);

    return Promise.resolve({ ok: true });
  });

  return { frames, invoke, on: vi.fn(() => () => undefined) };
});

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
  shellBridge: { invoke: wire.invoke, on: wire.on },
}));

import {
  createBadgeStore,
  createDockPageRegistry,
  FrameHostProvider,
  LocaleProvider,
  PageHost,
  registerSamplePages,
  type DockPlacement,
  type FrameHost,
  type PagePanelParams,
  type PageRegistry,
} from "@haruyuki/ui";

import { DesktopPageScope } from "../boundaries.js";
import { deliverConversationFrame, publishRuntimeConversation } from "../stores.js";

/** One tab's panel id; the boundary derives its instance ids from it. */
const TAB = "conversation-tab";

/** The pressure the late frame carries; no local case could produce it. */
const REPORTED_TOKENS = 98_000;

/** The frame's value, as the core publishes it. */
const VIEW = {
  tokens: REPORTED_TOKENS,
  limit: 200_000,
  source: "agent-config",
  percentage: 49,
  parts: null,
  estimated: false,
};

/** The figure the chip prints for {@link VIEW}. */
const CHIP_TEXT = "98k/200k(49%)";

/** @param body a frame body @returns the frame as the bridge delivers it */
function frame(body: Readonly<Record<string, unknown>>): string {
  return JSON.stringify({ v: 1, ch: "control", seq: 0, t: "session.view", body });
}

/** One `view.context` answer for one pane's subscription. */
function contextFrame(instanceId: string, conversationId: string, value: unknown = VIEW): string {
  return frame({
    instanceId,
    selector: "view.context",
    params: { conversationId },
    revision: 1,
    epoch: 0,
    value,
  });
}

/** One `entity.agents` answer, as the directory selector publishes it. */
function directoryFrame(instanceId: string, agentIds: readonly string[], revision = 1): string {
  return frame({
    instanceId,
    selector: "entity.agents",
    params: {},
    revision,
    epoch: 0,
    value: agentIds.map((agentId) => ({ agentId, name: null })),
  });
}

/** @returns the frames this test's bridge was handed, parsed */
function sent(): Record<string, unknown>[] {
  return wire.frames.map((payload) => JSON.parse(payload) as Record<string, unknown>);
}

/** @returns the bodies of the frames submitted for one selector */
function requestsOf(selector: string): Record<string, unknown>[] {
  return sent()
    .filter(
      (parsed) =>
        parsed["t"] === "session.subscribe" &&
        (parsed["body"] as Record<string, unknown> | undefined)?.["selector"] === selector,
    )
    .map((parsed) => parsed["body"] as Record<string, unknown>);
}

/** @returns the instance ids the panes subscribed the agent directory with */
function directoryInstances(): string[] {
  return requestsOf("entity.agents").map((body) => String(body["instanceId"]));
}

/**
 * Answer every open agent-directory subscription with one listing.
 *
 * @param agentIds the agents the engine reported
 * @param revision the selector revision; a later answer must be higher
 */
function deliverDirectory(agentIds: readonly string[], revision = 1): void {
  act(() => {
    for (const instanceId of directoryInstances()) {
      deliverConversationFrame(directoryFrame(instanceId, agentIds, revision));
    }
  });
}

/** @returns the chip element in one rendered subtree, or `null` */
function chipOf(container: HTMLElement): Element | null {
  return container.querySelector(".ui-context-chip");
}

/** The dock the desktop builds: the shared samples, placed. */
function sampleRegistry(): PageRegistry<DockPlacement> {
  const registry = createDockPageRegistry();

  registerSamplePages(registry);

  return registry;
}

/** The dockview panel props `PageHost` reads, as a plain object. */
type PanelProps = Parameters<typeof PageHost>[0];

/** @returns fake panel props for one pane's conversation page */
function panelProps(instanceId: string): PanelProps {
  return {
    api: {
      id: instanceId,
      isVisible: true,
      isActive: true,
      setTitle: vi.fn(),
      close: vi.fn(),
      setActive: vi.fn(),
    },
    params: { pageId: "conversation" } satisfies PagePanelParams,
  } as unknown as PanelProps;
}

/** The frame host the desktop builds, with the samples placed. */
function hostOf(): FrameHost {
  return {
    registry: sampleRegistry(),
    badges: createBadgeStore(),
    openPage: vi.fn(() => "opened"),
    closeTab: vi.fn(),
    hideTab: vi.fn(),
  };
}

/**
 * Mount one conversation pane through the desktop's own page scope.
 *
 * @param instanceId the pane's instance name
 * @param params the tab's persisted params
 * @returns the render result, so the pane's own subtree can be queried
 */
function mountPane(
  instanceId: string,
  params: Readonly<Record<string, unknown>> = {},
): ReturnType<typeof render> {
  return render(
    <LocaleProvider locale="en">
      <FrameHostProvider value={hostOf()}>
        <DesktopPageScope pageId="conversation" instanceId={instanceId} params={params}>
          <PageHost {...panelProps(instanceId)} />
        </DesktopPageScope>
      </FrameHostProvider>
    </LocaleProvider>,
  );
}

/** Deliver one pressure answer to one pane's own subscription. */
function deliverPressure(instanceId: string, conversationId: string): void {
  act(() => {
    deliverConversationFrame(contextFrame(instanceId, conversationId));
  });
}

/** @param pair the pair a pinned pane names @returns that pane's params */
function pinned(pair: { readonly agentId: string; readonly conversationId: string }) {
  return { ...pair, followsWindow: false };
}

beforeEach(() => {
  wire.frames.length = 0;
  wire.invoke.mockClear();
  publishRuntimeConversation(null);
});

describe("an implicit conversation's chip", () => {
  it("is not drawn for two agents' default, even when the frame says it is one", async () => {
    const paneA = mountPane(TAB, pinned({ agentId: "agent-a", conversationId: "default" }));
    const paneB = mountPane(
      "conversation-b",
      pinned({ agentId: "agent-b", conversationId: "default" }),
    );

    await waitFor(() => expect(directoryInstances()).toHaveLength(2));

    deliverDirectory(["agent-a", "agent-b"]);
    deliverPressure(`${TAB}:context-view`, "default");

    // Both panes keep the band bare: neither can prove the frame is its own,
    // and a foreign token count would look exactly like a correct one.
    for (const pane of [paneA, paneB]) {
      expect(chipOf(pane.container)).toBeNull();
      expect(pane.container.textContent).not.toContain("98k");
    }
  });

  it("is drawn when the engine's directory proves a single agent", async () => {
    publishRuntimeConversation({ agentId: "agent-a", conversationId: "default" });

    const pane = mountPane(TAB);

    await waitFor(() => expect(directoryInstances()).toHaveLength(1));

    deliverDirectory(["agent-a"]);
    deliverPressure(`${TAB}:context-view`, "default");

    await waitFor(() => expect(chipOf(pane.container)?.textContent).toBe(CHIP_TEXT));
  });

  it("is taken back down when the directory later reports a second agent", async () => {
    publishRuntimeConversation({ agentId: "agent-a", conversationId: "default" });

    const pane = mountPane(TAB);

    await waitFor(() => expect(directoryInstances()).toHaveLength(1));

    deliverDirectory(["agent-a"]);
    deliverPressure(`${TAB}:context-view`, "default");

    await waitFor(() => expect(chipOf(pane.container)?.textContent).toBe(CHIP_TEXT));

    // A client the shell did not know about was opened elsewhere: the id is no
    // longer unambiguous, so the proof this chip was drawing under is gone.
    deliverDirectory(["agent-a", "agent-b"], 2);

    await waitFor(() => expect(chipOf(pane.container)).toBeNull());
  });
});

describe("a named conversation's chip", () => {
  it("is drawn with two agents, because the id names one conversation", async () => {
    publishRuntimeConversation({ agentId: "agent-a", conversationId: "default" });

    const pane = mountPane(TAB, {
      agentId: "agent-b",
      conversationId: "conv-7",
      followsWindow: false,
    });

    // The implicit id is the only one needing a directory proof.
    expect(directoryInstances()).toEqual([]);

    deliverPressure(`${TAB}:context-view`, "conv-7");

    await waitFor(() => expect(chipOf(pane.container)?.textContent).toBe(CHIP_TEXT));
  });
});
