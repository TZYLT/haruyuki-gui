// @vitest-environment jsdom
/**
 * The grouped context page, from the desktop's real entry, against the shared
 * target fixture.
 *
 * What this file adds to the shell's own context cases
 *   The real registration (`desktopContextPage`) is mounted through the desktop's
 *   own page scope, the engine's answers arrive as `session.view` frames on the
 *   real bridge seam, and the document is read with `readContextDrawing` from
 *   `@haruyuki/ui/testing`. The editor regression reads its document with the
 *   same function and compares against the same figures, so a shell that drifts
 *   from the grouped body fails on the shared value.
 *
 * The chain every case walks
 *   page -> `session.subscribe` request -> engine `session.view` answer -> the
 *   boundary's scope/epoch guards -> the shared page -> the visible figures.
 *
 * The fixture's two implicit targets share one conversation id on purpose: the
 * implicit id is the one shape an id cannot attribute, so a reading for one agent
 * must never be drawn under the other.
 */

import { act, render, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** The bridge the entry point would install, recorded instead of spoken to. */
const wire = vi.hoisted(() => {
  const frames: string[] = [];

  const invoke = vi.fn((channel: string, payload?: unknown) => {
    if (typeof payload === "string") frames.push(payload);

    if (channel === "bridge:control.usage.state") {
      return Promise.resolve({ ok: false, code: "usage-unavailable" });
    }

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
import {
  CONTEXT_HORIZONTAL_DRAWING,
  CONTEXT_HORIZONTAL_FIGURES,
  CONTEXT_HORIZONTAL_FIXTURE,
  CONTEXT_HORIZONTAL_OTHER_DRAWING,
  readContextDrawing,
} from "@haruyuki/ui/testing";

import { DesktopPageScope } from "../boundaries.js";
import { desktopContextPage } from "../context-page-host.js";
import { deliverConversationFrame, publishRuntimeConversation } from "../stores.js";

/** The fixture's two implicit targets: one conversation id, two owners. */
const FIRST = CONTEXT_HORIZONTAL_FIXTURE.first;
const SECOND = CONTEXT_HORIZONTAL_FIXTURE.second;
const NAMED = CONTEXT_HORIZONTAL_FIXTURE.named;

/** One tab's panel id; the boundary derives its instance ids from it. */
const TAB = "context-tab";

/** @param body a frame body @returns the envelope the bridge delivers */
function frame(body: Readonly<Record<string, unknown>>): string {
  return JSON.stringify({ v: 1, ch: "control", seq: 0, t: "session.view", body });
}

/** One `view.context` answer for one subscription. */
function contextFrame(options: {
  readonly instanceId: string;
  readonly conversationId: string;
  readonly value: unknown;
  readonly epoch: number;
  readonly revision?: number;
}): string {
  return frame({
    instanceId: options.instanceId,
    selector: "view.context",
    params: { conversationId: options.conversationId },
    revision: options.revision ?? 1,
    epoch: options.epoch,
    value: options.value,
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

/** @returns every parsed frame this test's bridge was handed */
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

/** @returns the instance ids the tabs subscribed the agent directory with */
function directoryInstances(): string[] {
  return requestsOf("entity.agents").map((body) => String(body["instanceId"]));
}

/** Answer every open agent-directory subscription with one listing. */
function deliverDirectory(agentIds: readonly string[], revision = 1): void {
  for (const instanceId of directoryInstances()) {
    act(() => {
      deliverConversationFrame(directoryFrame(instanceId, agentIds, revision));
    });
  }
}

/** The dock the desktop builds: the shared samples, placed and registered. */
function sampleRegistry(): PageRegistry<DockPlacement> {
  const registry = createDockPageRegistry();

  registerSamplePages(registry);
  registry.register(desktopContextPage);

  return registry;
}

/** The dockview panel props `PageHost` reads, as a plain object. */
type PanelProps = Parameters<typeof PageHost>[0];

/** @returns fake panel props for one tab's context page */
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
    params: { pageId: "context" } satisfies PagePanelParams,
  } as unknown as PanelProps;
}

/** The frame host the desktop builds, with the context page registered. */
function hostOf(): FrameHost {
  return {
    registry: sampleRegistry(),
    badges: createBadgeStore(),
    openPage: vi.fn(() => "opened"),
    closeTab: vi.fn(),
    hideTab: vi.fn(),
  };
}

/** Mount one context tab through the desktop's own page scope. */
function mountTab(
  instanceId: string,
  params: Readonly<Record<string, unknown>>,
): ReturnType<typeof render> {
  return render(
    <LocaleProvider locale="en">
      <FrameHostProvider value={hostOf()}>
        <DesktopPageScope pageId="context" instanceId={instanceId} params={params}>
          <PageHost {...panelProps(instanceId)} />
        </DesktopPageScope>
      </FrameHostProvider>
    </LocaleProvider>,
  );
}

/** Deliver one pressure reading to the mounted tabs. */
function deliverPressure(options: {
  readonly instanceId: string;
  readonly conversationId: string;
  readonly value: unknown;
  readonly epoch?: number;
  readonly revision?: number;
}): void {
  act(() => {
    deliverConversationFrame(
      contextFrame({
        instanceId: options.instanceId,
        conversationId: options.conversationId,
        value: options.value,
        epoch: options.epoch ?? CONTEXT_HORIZONTAL_FIXTURE.epoch,
        ...(options.revision === undefined ? {} : { revision: options.revision }),
      }),
    );
  });
}

beforeEach(() => {
  wire.frames.length = 0;
  wire.invoke.mockClear();
  // A follows-the-window tab reads the runtime pair, which is process-wide.
  act(() => {
    publishRuntimeConversation(null);
  });
});

describe("the desktop shell's grouped context entry", () => {
  it("answers one subscription with the shared grouped body", () => {
    // A named conversation names its own owner, so no directory proof is needed.
    const tab = mountTab(TAB, { agentId: NAMED.agentId, conversationId: NAMED.conversationId });

    // The request that left names the conversation the page shows; a subscription
    // for another id would be a different question.
    const subscribed = requestsOf("view.context");

    expect(subscribed).toHaveLength(1);
    expect(subscribed[0]?.["params"]).toEqual({ conversationId: NAMED.conversationId });

    deliverPressure({
      instanceId: `${TAB}:context`,
      conversationId: NAMED.conversationId,
      value: CONTEXT_HORIZONTAL_FIXTURE.reading,
    });

    // The share is `tokens / limit` (30%), never the wire's own 90%.
    expect(readContextDrawing(tab.container)).toEqual(CONTEXT_HORIZONTAL_DRAWING);
    expect(tab.container.textContent).not.toContain("90%");
  });

  it("does not draw one agent's implicit reading under another agent", () => {
    const firstTab = mountTab(TAB, {
      agentId: FIRST.agentId,
      conversationId: FIRST.conversationId,
    });
    const secondTab = mountTab("context-second", {
      agentId: SECOND.agentId,
      conversationId: SECOND.conversationId,
    });

    // Both tabs ask about `default`: the id alone cannot name an owner, which is
    // why both subscribed the engine's directory as evidence.
    expect(directoryInstances()).toHaveLength(2);

    // The engine reports exactly one agent, so only that agent's tab may draw the
    // reading; the other agent's tab has no evidence that `default` is its own.
    deliverDirectory([FIRST.agentId]);
    deliverPressure({
      instanceId: `${TAB}:context`,
      conversationId: FIRST.conversationId,
      value: CONTEXT_HORIZONTAL_FIXTURE.reading,
    });

    expect(readContextDrawing(firstTab.container)).toEqual(CONTEXT_HORIZONTAL_DRAWING);
    expect(within(secondTab.container).getByTestId("context-empty")).toBeTruthy();
    expect(secondTab.container.textContent).not.toContain(CONTEXT_HORIZONTAL_FIGURES[0]?.value);

    // A second client appears elsewhere: the proof is withdrawn and the reading
    // already on screen is taken back down rather than left under the wrong owner.
    deliverDirectory([FIRST.agentId, SECOND.agentId], 2);

    expect(within(firstTab.container).getByTestId("context-empty")).toBeTruthy();
    expect(readContextDrawing(firstTab.container).figures).toEqual([]);

    // The engine's evidence now proves the second agent instead, and the second
    // agent's own reading is divided by its own ceiling: the two implicit
    // conversations share an id, never a denominator.
    deliverDirectory([SECOND.agentId], 3);
    deliverPressure({
      instanceId: "context-second:context",
      conversationId: SECOND.conversationId,
      value: CONTEXT_HORIZONTAL_FIXTURE.otherReading,
    });

    expect(readContextDrawing(secondTab.container)).toEqual(CONTEXT_HORIZONTAL_OTHER_DRAWING);
    expect(within(firstTab.container).getByTestId("context-empty")).toBeTruthy();
  });

  it("withdraws the reading when the window switches to another agent", () => {
    // A tab with no params follows the window. The id stays `default` across an
    // agent switch, so only the owner half of the pair moves -- the case an id
    // alone cannot describe.
    const tab = mountTab(TAB, {});

    act(() => {
      publishRuntimeConversation(FIRST);
    });
    deliverDirectory([FIRST.agentId]);
    deliverPressure({
      instanceId: `${TAB}:context`,
      conversationId: FIRST.conversationId,
      value: CONTEXT_HORIZONTAL_FIXTURE.reading,
    });

    expect(readContextDrawing(tab.container)).toEqual(CONTEXT_HORIZONTAL_DRAWING);

    // The window now shows the second agent's `default`. The frame that proved
    // the first owner's reading is not evidence for the second, so the figures
    // are withdrawn rather than printed under the new owner.
    act(() => {
      publishRuntimeConversation(SECOND);
    });

    expect(within(tab.container).getByTestId("context-empty")).toBeTruthy();
    expect(readContextDrawing(tab.container).figures).toEqual([]);
  });

  it("drops a late answer from a replaced connection and an older revision", () => {
    const tab = mountTab(TAB, { agentId: NAMED.agentId, conversationId: NAMED.conversationId });

    // The newest connection's reading is drawn.
    deliverPressure({
      instanceId: `${TAB}:context`,
      conversationId: NAMED.conversationId,
      value: CONTEXT_HORIZONTAL_FIXTURE.reading,
      epoch: CONTEXT_HORIZONTAL_FIXTURE.epoch,
    });
    expect(readContextDrawing(tab.container)).toEqual(CONTEXT_HORIZONTAL_DRAWING);

    // An answer that was in flight when the connection was replaced belongs to
    // the old link: its higher revision must not put another reading on screen.
    deliverPressure({
      instanceId: `${TAB}:context`,
      conversationId: NAMED.conversationId,
      value: CONTEXT_HORIZONTAL_FIXTURE.otherReading,
      epoch: CONTEXT_HORIZONTAL_FIXTURE.staleEpoch,
      revision: 9,
    });
    expect(readContextDrawing(tab.container)).toEqual(CONTEXT_HORIZONTAL_DRAWING);

    // A reordered frame from the same connection and an answer about another
    // conversation are both stale news for this page.
    deliverPressure({
      instanceId: `${TAB}:context`,
      conversationId: NAMED.conversationId,
      value: CONTEXT_HORIZONTAL_FIXTURE.otherReading,
      epoch: CONTEXT_HORIZONTAL_FIXTURE.epoch,
      revision: 0,
    });
    deliverPressure({
      instanceId: `${TAB}:context`,
      conversationId: `${NAMED.conversationId}-other`,
      value: CONTEXT_HORIZONTAL_FIXTURE.otherReading,
      epoch: CONTEXT_HORIZONTAL_FIXTURE.epoch,
      revision: 5,
    });
    expect(readContextDrawing(tab.container)).toEqual(CONTEXT_HORIZONTAL_DRAWING);
  });
});
