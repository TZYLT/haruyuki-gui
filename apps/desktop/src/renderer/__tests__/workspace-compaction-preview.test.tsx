// @vitest-environment jsdom
/**
 * The context page's compaction entry, driven through the window it really mounts in.
 *
 * What the defect was
 *   The context page asks the conversation page for its compaction panel by opening
 *   that page with `{ compaction: "preview" }` in the tab's params. The request is
 *   one-shot and must never be persisted, so the layout save path strips it. The
 *   same strip used to run on the way to the frame as well, which meant the live
 *   document handed to the panel had already lost the request: the page mounted,
 *   `useCompactionRequest` saw nothing, and the engine was never asked for a
 *   preview. The existing title test only pinned the persisted document, so a
 *   clean save looked correct while the production door never opened.
 *
 * What these cases pin
 *   The whole production path is mounted -- the real window, the real dock, the
 *   real conversation page and the real transport -- over a mocked IPC bridge. The
 *   bridge records the compaction request, so "did the reader get a preview" is
 *   answered at the layer that would have carried it in the shipped app. The
 *   request must travel in the *live* document, must be asked exactly once, must
 *   not be replayed by a repeated pair push, a replayed context frame, a layout
 *   restore or the remount an agent switch causes, and must never be saved.
 *
 *   The bridge is only mocked; every layer between the rail and the engine is the
 *   one the window ships, which is what makes a passing case evidence about the
 *   door and not about a unit's idea of it.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { engineReady } from "../runtime-wiring.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { en, LocaleProvider } from "@haruyuki/ui";
import type { LayoutDoc, LayoutNode, LayoutTab } from "@haruyuki/protocol";

import {
  BRIDGE_CHANNEL_NAMES,
  CONVERSATION_HISTORY_CHANNEL,
  SETTINGS_CHANNELS,
} from "../../shared/bridge.js";

/**
 * jsdom supplies neither a resize observer nor a canvas context.
 *
 * The real dock is mounted (a package-level mock does not reach the shared
 * frame's own import), and its modules touch both while they load. Both are
 * replaced before the imports run, so the frame settles without a jsdom
 * "not implemented" report.
 */
vi.hoisted(() => {
  class ResizeObserverStub {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }

  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;

  if (typeof HTMLCanvasElement !== "undefined") {
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      configurable: true,
      value: () => null,
    });
  }
});

/** The engine's answers, as the fake bridge serves them. */
const answers = vi.hoisted(() => ({
  /** The one page the conversation listing answers with. */
  page: {
    ok: true,
    rows: [{ conversationId: "conversation-1", title: "Release notes" }],
    next: null,
  } as unknown,
  /** The legacy probe's answer: one block, so the direct conversation exists. */
  legacy: {
    blocks: [
      {
        id: "block",
        messageId: "message",
        runId: null,
        role: "user",
        type: "text",
        text: "Hello",
        flavor: "markdown",
        status: "complete",
      },
    ],
    hasMore: false,
    cursor: null,
    error: null,
  } as unknown,
}));

/** The bridge the window would install, recorded instead of spoken to. */
const wire = vi.hoisted(() => {
  /** One bridge call, as the window made it. */
  interface RecordedCall {
    readonly channel: string;
    readonly payload: unknown;
  }

  const calls: RecordedCall[] = [];

  return {
    calls,
    bridge: {
      invoke(channel: string, payload?: unknown): Promise<unknown> {
        calls.push({ channel, payload });

        if (channel === SETTINGS_CHANNELS.invoke) {
          const action = (payload as { action?: unknown }).action;

          if (action === "readAgents") {
            return Promise.resolve({
              ok: true,
              value: [
                { id: "agent-alpha", name: "Alpha", description: null },
                { id: "agent-beta", name: "Beta", description: null },
              ],
            });
          }

          return Promise.resolve({
            ok: false,
            failure: { phase: "read", detail: "the test wired no other settings action" },
          });
        }

        if (channel === BRIDGE_CHANNEL_NAMES.conversationList) {
          return Promise.resolve(answers.page);
        }

        if (channel === CONVERSATION_HISTORY_CHANNEL) return Promise.resolve(answers.legacy);
        if (channel === BRIDGE_CHANNEL_NAMES.frameSubmit) return Promise.resolve(undefined);

        // The request under test. It is answered as a refusal because the test
        // pins whether the engine is *asked*, not what a successful preview draws;
        // the refusal still settles the transport's promise, so a case never waits
        // on a call the fake never answered.
        if (channel === BRIDGE_CHANNEL_NAMES.compaction) {
          return Promise.resolve({
            ok: false,
            code: "REJECTED",
            detail: "no preview in this test",
          });
        }

        return Promise.resolve({ ok: false, reason: "the test wired no answer for this channel" });
      },
      on(): () => void {
        return () => undefined;
      },
      channelAllowlist: [] as string[],
    },
  };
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
  shellBridge: wire.bridge,
}));

import { DEFAULT_LAYOUT } from "../default-layout.js";
import {
  deliverConversationFrame,
  layoutView,
  publishLayout,
  publishRuntimeConversation,
  publishRuntimeDraftHome,
  subscribeLayout,
} from "../stores.js";
import { WorkspaceWindow } from "../workspace-window.js";

/* ------------------------------------------------------------- the helpers -- */

/** Let every microtask a settled read queued reach React and the dock. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let round = 0; round < 3; round += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  });
}

/**
 * The window as the shell mounts it.
 *
 * The live layout document is the window's `doc` prop, re-read after every layout
 * write -- the same subscription the shell makes. A harness that passed one frozen
 * document would never show the doctor the write it is being tested for.
 *
 * @param props where the saves and the live documents are recorded
 * @returns the window over the current layout
 */
function LiveWindow(props: {
  readonly saved: LayoutDoc[];
  readonly live: LayoutDoc[];
}): ReturnType<typeof WorkspaceWindow> {
  const view = useSyncExternalStore(subscribeLayout, () => layoutView);

  return (
    <WorkspaceWindow
      doc={view.doc}
      revision={view.revision}
      initialAgentId="agent-alpha"
      startRequest={null}
      save={async (next) => {
        props.saved.push(next);
        return true;
      }}
      retrySave={async () => true}
      saveFailed={false}
      loadConversations={async () => ({ ok: true, rows: [], next: null })}
    />
  );
}

interface Harness {
  readonly saved: LayoutDoc[];
  readonly live: LayoutDoc[];
}

/**
 * Mount the workspace the shell mounts, recording both the saves and every live
 * document the frame was handed.
 *
 * @returns the recorded documents
 */
async function mount(): Promise<Harness> {
  const saved: LayoutDoc[] = [];
  const live: LayoutDoc[] = [];

  live.push(layoutView.doc);

  await act(async () => {
    render(
      <LocaleProvider locale="en">
        <LiveWindow saved={saved} live={live} />
      </LocaleProvider>,
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  await settle();

  return { saved, live };
}

/** Subscribe to the live document stream for one case. */
function watchLive(target: LayoutDoc[]): () => void {
  return subscribeLayout(() => target.push(layoutView.doc));
}

/** @returns every tab title the dock draws, in dock order */
function tabTitles(): string[] {
  return [...document.querySelectorAll(".hz-tab__title")].map((node) => node.textContent ?? "");
}

/**
 * Press one rail control by the sentence it draws.
 *
 * @param label the sentence the control draws
 */
async function press(label: string): Promise<void> {
  const target = screen.getByText(label);

  await act(async () => {
    fireEvent.click(target);
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  await settle();
}

/** Switch the window to another agent through the top bar's switcher. */
async function switchAgent(agentId: string): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByTestId("workspace-agent-switcher-card"));
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  await settle();
  await act(async () => {
    fireEvent.click(screen.getByTestId(`workspace-agent-switcher-agent-${agentId}`));
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  await settle();
}

/**
 * Press one control by its accessible name.
 *
 * @param name the name the control answers to
 */
async function pressControl(name: string | RegExp): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  await settle();
}

/**
 * One `session.view` answer for the conversation's context pressure.
 *
 * The chip that opens the context page is drawn from this reading, and the
 * context page's compaction entry is the request under test, so the frame is
 * written out here rather than faked at the component seam: the production store
 * narrows it exactly as a pushed frame would be.
 *
 * @param conversationId the conversation the reading belongs to
 * @returns the frame text the window bridge would deliver
 */
function contextFrame(conversationId: string): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 1,
    t: "session.view",
    body: {
      instanceId: "conversation-1:context-view",
      selector: "view.context",
      params: { conversationId },
      revision: 1,
      epoch: 1,
      value: {
        source: "agent-config",
        estimated: true,
        tokens: 1000,
        limit: 8000,
        percentage: 12.5,
        parts: null,
      },
    },
  });
}

/**
 * Open the context chip, let its reading arrive, and press the compaction entry.
 *
 * This is the reader's own route: chip, panel, entry. Nothing here reaches into
 * the frame or the page, so what it proves is what a click proves.
 */
async function askForCompactionPreview(): Promise<void> {
  await act(async () => {
    deliverConversationFrame(contextFrame("conversation-1"));
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  await settle();
  await pressControl(new RegExp(en["a11y.contextChip.open"]));

  await act(async () => {
    deliverConversationFrame(contextFrame("conversation-1"));
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  await settle();

  await pressControl(en["page.context.compaction.open"]);
}

/** @param node one layout node @returns every tab below it, in order */
function tabsOf(node: LayoutNode): LayoutTab[] {
  if (node.type === "split") return node.children.flatMap(tabsOf);

  return node.tabs;
}

/** @param doc one layout document @returns its conversation tabs, in order */
function conversationTabs(doc: LayoutDoc): LayoutTab[] {
  return tabsOf(doc.root).filter((tab) => tab.pageId === "conversation");
}

/** @param doc one layout document @returns whether any tab still carries the request */
function carriesRequest(doc: LayoutDoc): boolean {
  return conversationTabs(doc).some((tab) => tab.props?.["compaction"] !== undefined);
}

/** @returns every compaction prepare the window sent, in order */
function prepares(): unknown[] {
  return wire.calls
    .filter(
      (call) =>
        call.channel === BRIDGE_CHANNEL_NAMES.compaction &&
        (call.payload as { operation?: unknown }).operation === "prepare",
    )
    .map((call) => call.payload);
}

beforeEach(() => {
  engineReady.setBridgeAccepted();
  engineReady.setRuntimeReady(true);
  wire.calls.length = 0;
  answers.page = {
    ok: true,
    rows: [{ conversationId: "conversation-1", title: "Release notes" }],
    next: null,
  };
  answers.legacy = {
    blocks: [
      {
        id: "block",
        messageId: "message",
        runId: null,
        role: "user",
        type: "text",
        text: "Hello",
        flavor: "markdown",
        status: "complete",
      },
    ],
    hasMore: false,
    cursor: null,
    error: null,
  };
  publishRuntimeConversation(null);
  // Every case runs inside one activated engine home, the way the shell does
  // once the runtime reports one: the per-agent layout keys only exist beside a
  // canonical home token, so a case without one would compare the legacy
  // unkeyed workspace instead of the split this window ships.
  publishRuntimeDraftHome({ home: "home-a", generation: 1 });
  publishLayout(DEFAULT_LAYOUT, 1);
});

describe("a compaction preview asked for from the context page", () => {
  it("asks the engine exactly once through the live document, and never saves the request", async () => {
    const harness = await mount();
    const live = [...harness.live];
    const stop = watchLive(live);

    await press("Release notes");
    await askForCompactionPreview();

    // One request reached the engine, naming the pair the context tab resolved.
    expect(prepares()).toEqual([
      { operation: "prepare", conversationId: "conversation-1", agentId: "agent-alpha" },
    ]);

    // It travelled in the live document (that is what let the page see it) ...
    expect(live.some(carriesRequest)).toBe(true);
    // ... and the mounted page spent it, so the live document no longer carries it.
    expect(carriesRequest(live.at(-1) ?? DEFAULT_LAYOUT)).toBe(false);

    // No saved document ever carried the request: the strip belongs to the save
    // path, and the live path must not have relied on it.
    for (const doc of harness.saved) expect(carriesRequest(doc)).toBe(false);
    expect(
      conversationTabs(harness.saved.at(-1) ?? DEFAULT_LAYOUT).some(
        (tab) => tab.props?.["conversationId"] === "conversation-1",
      ),
    ).toBe(true);

    stop();
  });

  it("does not ask again for a repeated pair push, a replayed frame, a restore or a remount", async () => {
    const harness = await mount();

    await press("Release notes");
    await askForCompactionPreview();
    expect(prepares()).toHaveLength(1);

    // The runtime answers the same pair again: a ready replay, not a new request.
    await act(async () => {
      publishRuntimeConversation({ agentId: "agent-alpha", conversationId: "conversation-1" });
      publishRuntimeConversation({ agentId: "agent-alpha", conversationId: "conversation-1" });
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    await settle();
    expect(prepares()).toHaveLength(1);

    // The context page's reading arrives again; the already-open tab keeps its
    // title and its spent request.
    await act(async () => {
      deliverConversationFrame(contextFrame("conversation-1"));
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    await settle();
    expect(prepares()).toHaveLength(1);

    // The layout the save path produced comes back from disk: the restored tab is
    // the same tab, and it carries no request to replay.
    const stored = harness.saved.at(-1);
    if (stored === undefined) throw new Error("the window saved no layout");
    await act(async () => {
      publishRuntimeDraftHome({ home: "home-a", generation: 1 });
      publishLayout(stored, 9);
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    await settle();
    expect(prepares()).toHaveLength(1);

    // An agent switch remounts the frame. Alpha's workspace is restored rather
    // than rebuilt, and the restored tab must not re-ask on mount.
    await switchAgent("agent-beta");
    await switchAgent("agent-alpha");
    expect(tabTitles().filter((title) => title === "Conversation · Release notes")).toHaveLength(1);
    expect(prepares()).toHaveLength(1);
  });
});
