// @vitest-environment jsdom
/**
 * Whether the pressure figures a context tab draws belong to its own pair.
 *
 * `view.context` is asked for one conversation id, and its answer names no agent.
 * The engine gives every agent an implicit conversation called `default`, so two
 * agents' `default` are two conversations under one id: a frame about `default`
 * therefore cannot prove which owner it belongs to. The desktop may draw that
 * reading only when the engine's own agent directory proves the home has exactly
 * one agent; otherwise the page's existing "no figures" arm is drawn, and no
 * number that cannot be attributed reaches the screen.
 *
 * The cases drive the real host through the desktop page scope, the real store
 * and the real shared page:
 *
 * - two agents' `default` tabs receive a late frame, and neither draws it;
 * - a directory with one agent lets the same frame draw its figures;
 * - a named conversation is unaffected, because its id is unique to one owner;
 * - a directory that later reports a second agent withdraws the proof, and the
 *   reading already on screen is taken back down to the "no figures" arm.
 *
 * A mistake here is not a wrong label: it is one agent's token count printed
 * under another agent's conversation, which looks exactly like a correct one.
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
  type ContextReading,
  type DockPlacement,
  type FrameHost,
  type PagePanelParams,
  type PageRegistry,
} from "@haruyuki/ui";

import {
  CONTEXT_VIEW_FIXTURE,
  CONTEXT_VIEW_FIXTURE_LIMIT,
  CONTEXT_VIEW_FIXTURE_SHARE,
  CONTEXT_VIEW_FIXTURE_TOKENS,
} from "../../../../../packages/ui/src/page/context/test-fixtures.js";
import { DesktopPageScope } from "../boundaries.js";
import { agentIdsOfDirectory, pressureIsAttributable, pressureReadingOf } from "../context-view.js";
import { desktopContextPage } from "../context-page-host.js";
import { deliverConversationFrame } from "../stores.js";

/** One tab's panel id; the boundary derives its instance ids from it. */
const TAB = "context-tab";

/**
 * The frame's own value, as the core publishes it.
 *
 * The shared fixture every shell test drives its body from: the wire's percentage
 * contradicts its own figures, so a shell that forwarded the field would draw a
 * different page from one that lets the body divide what it printed.
 */
const VIEW = CONTEXT_VIEW_FIXTURE;

/** The typed text of one figure the ready state draws. */
const TOKENS_TEXT = CONTEXT_VIEW_FIXTURE_TOKENS;

/** @param value a frame body @returns the frame as the bridge delivers it */
function frame(body: Readonly<Record<string, unknown>>): string {
  return JSON.stringify({ v: 1, ch: "control", seq: 0, t: "session.view", body });
}

/** One `view.context` answer for one tab's subscription. */
function contextFrame(
  instanceId: string,
  conversationId: string,
  revision = 1,
  value: unknown = VIEW,
): string {
  return frame({
    instanceId,
    selector: "view.context",
    params: { conversationId },
    revision,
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

/**
 * Answer every open agent-directory subscription with one listing.
 *
 * @param agentIds the agents the engine reported
 * @param revision the selector revision; a later answer must be higher
 */
function deliverDirectory(agentIds: readonly string[], revision = 1): void {
  // Answering asks no subscriber to exist: a host that never reads the
  // directory draws nothing, which the single-agent case below then fails on.
  const instances = directoryInstances();

  act(() => {
    for (const instanceId of instances) {
      deliverConversationFrame(directoryFrame(instanceId, agentIds, revision));
    }
  });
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

/**
 * Mount one context tab through the desktop's own page scope.
 *
 * @param instanceId the tab's instance name
 * @param params the tab's persisted params
 * @returns the render result, so the tab's own subtree can be queried
 */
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

/**
 * Deliver one pressure reading to one tab's `view.context` subscription.
 *
 * The frame is broadcast the way the bridge broadcasts one: every mounted tab
 * sees it, and each tab's store is the thing that decides whether it may apply.
 *
 * @param instanceId the instance whose subscription the answer belongs to
 * @param conversationId the conversation the answer states
 * @param revision the selector revision
 */
function deliverPressure(instanceId: string, conversationId: string, revision = 1): void {
  act(() => {
    deliverConversationFrame(contextFrame(instanceId, conversationId, revision));
  });
}

beforeEach(() => {
  wire.frames.length = 0;
  wire.invoke.mockClear();
});

describe("the attribution rule", () => {
  /** One ready reading; only its presence matters to these cases. */
  const READY: ContextReading = { status: "ready", view: VIEW };

  it("treats a named id as naming its own owner", () => {
    // A named id is allocated once for the home, so the directory adds nothing.
    expect(
      pressureIsAttributable({
        conversationId: "conv-7",
        scopeAgentId: "agent-b",
        agentIds: null,
      }),
    ).toBe(true);
    expect(
      pressureIsAttributable({
        conversationId: "conv-7",
        scopeAgentId: "agent-b",
        agentIds: ["agent-a", "agent-b"],
      }),
    ).toBe(true);
  });

  it("needs exactly one agent for the implicit id", () => {
    const defaultOf = (agentIds: readonly string[] | null, scopeAgentId: string | null) =>
      pressureIsAttributable({ conversationId: "default", scopeAgentId, agentIds });

    expect(defaultOf(null, "agent-a")).toBe(false);
    expect(defaultOf([], "agent-a")).toBe(false);
    expect(defaultOf(["agent-a", "agent-b"], "agent-a")).toBe(false);

    // One agent is the only case where two `default`s cannot both exist, and a
    // tab that names no owner is then reading that agent's conversation.
    expect(defaultOf(["agent-a"], "agent-a")).toBe(true);
    expect(defaultOf(["agent-a"], null)).toBe(true);

    // A tab naming a different agent is not a default of this home.
    expect(defaultOf(["agent-a"], "agent-b")).toBe(false);
  });

  it("replaces an unattributable reading with the page's own empty arm", () => {
    const provenance = {
      conversationId: "default",
      scopeAgentId: "agent-a",
      agentIds: ["agent-a", "agent-b"],
    };

    expect(pressureReadingOf(READY, provenance)).toEqual({ status: "empty" });
    expect(pressureReadingOf(READY, { ...provenance, agentIds: ["agent-a"] })).toBe(READY);

    // A reading with no figure to leak travels unchanged, so a wait stays a
    // wait and a failure keeps its retry.
    const loading: ContextReading = { status: "loading" };
    const error: ContextReading = { status: "error", detail: "SESSION_BAD_PARAMS" };

    expect(pressureReadingOf(loading, provenance)).toBe(loading);
    expect(pressureReadingOf(error, provenance)).toBe(error);
  });

  it("reads a directory only when every row names an agent", () => {
    expect(agentIdsOfDirectory([{ agentId: "agent-a" }])).toEqual(["agent-a"]);
    expect(agentIdsOfDirectory([])).toEqual([]);

    // Anything else is "no proof", never an empty directory.
    expect(agentIdsOfDirectory(null)).toBeNull();
    expect(agentIdsOfDirectory({ agents: [] })).toBeNull();
    expect(agentIdsOfDirectory([{ id: "agent-a" }])).toBeNull();
    expect(agentIdsOfDirectory([{ agentId: "" }])).toBeNull();
    expect(agentIdsOfDirectory([{ agentId: "agent-a" }, 7])).toBeNull();
  });
});

describe("an implicit conversation's pressure", () => {
  it("is not drawn for two agents' default, even when the frame says it is one", () => {
    const pairTab = mountTab(TAB, { agentId: "agent-a", conversationId: "default" });
    // The legacy shape: the conversation is pinned but its owner is not named.
    const legacyTab = mountTab("context-legacy", { conversationId: "default" });

    deliverDirectory(["agent-a", "agent-b"]);

    deliverPressure(`${TAB}:context`, "default");

    // The frame restates only `default`, so neither tab can prove it is the
    // one it is about. Both draw the page's existing "no figures" arm, and the
    // reported total reaches neither screen.
    for (const tab of [pairTab, legacyTab]) {
      const page = within(tab.container);

      expect(page.getByTestId("context-empty")).toBeTruthy();
      expect(page.queryByText(TOKENS_TEXT)).toBeNull();
      expect(page.queryByTestId("context-share")).toBeNull();
    }
  });

  it("is drawn when the engine's directory proves a single agent", () => {
    const tab = mountTab(TAB, { agentId: "agent-a", conversationId: "default" });

    // The implicit id is the one shape that needs the directory read; a proof
    // nothing asked for could not be a proof.
    expect(directoryInstances()).toHaveLength(1);

    deliverDirectory(["agent-a"]);

    deliverPressure(`${TAB}:context`, "default");

    const page = within(tab.container);

    expect(page.getByTestId("context-share")).toBeTruthy();
    expect(page.getByText(TOKENS_TEXT)).toBeTruthy();
    expect(page.queryByTestId("context-empty")).toBeNull();
  });

  it("is drawn for a legacy tab when the only agent owns default", () => {
    const tab = mountTab(TAB, { conversationId: "default" });

    expect(directoryInstances()).toHaveLength(1);

    deliverDirectory(["agent-a"]);

    deliverPressure(`${TAB}:context`, "default");

    const page = within(tab.container);

    expect(page.getByTestId("context-share")).toBeTruthy();
    expect(page.getByText(TOKENS_TEXT)).toBeTruthy();
  });

  it("is taken back down when the directory later reports a second agent", () => {
    const tab = mountTab(TAB, { agentId: "agent-a", conversationId: "default" });

    deliverDirectory(["agent-a"]);
    deliverPressure(`${TAB}:context`, "default");

    const page = within(tab.container);

    expect(page.getByText(TOKENS_TEXT)).toBeTruthy();

    // A client the shell did not know about was opened elsewhere: the id is no
    // longer unambiguous, so the proof this tab was drawing under is gone.
    deliverDirectory(["agent-a", "agent-b"], 2);

    expect(page.getByTestId("context-empty")).toBeTruthy();
    expect(page.queryByText(TOKENS_TEXT)).toBeNull();
  });
});

describe("a named conversation's pressure", () => {
  it("is drawn with two agents, because the id names one conversation", () => {
    const tab = mountTab(TAB, { agentId: "agent-b", conversationId: "conv-7" });

    // The directory is read only for the implicit id, so no proof is needed.
    expect(directoryInstances()).toEqual([]);

    deliverPressure(`${TAB}:context`, "conv-7");

    const page = within(tab.container);

    expect(page.getByTestId("context-share")).toBeTruthy();
    expect(page.getByText(TOKENS_TEXT)).toBeTruthy();
  });

  it("draws the same visible reading the editor panel draws from the shared fixture", () => {
    // Both shells mount the shared body from this one fixture. The figures are
    // deliberately inconsistent: the wire says 90%, `tokens / limit` is 30%, and
    // neither shell may echo the field. Two per-shell fixtures could each pass
    // while drawing different pages from the same reading.
    const tab = mountTab(TAB, { agentId: "agent-b", conversationId: "conv-7" });

    deliverPressure(`${TAB}:context`, "conv-7");

    const page = within(tab.container);

    expect(page.getByText(CONTEXT_VIEW_FIXTURE_TOKENS)).toBeTruthy();
    expect(page.getByText(CONTEXT_VIEW_FIXTURE_LIMIT)).toBeTruthy();
    expect(page.getByText(CONTEXT_VIEW_FIXTURE_SHARE)).toBeTruthy();
    expect(page.queryByText("90%")).toBeNull();
  });
});
