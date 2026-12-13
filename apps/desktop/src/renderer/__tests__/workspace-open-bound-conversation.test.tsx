// @vitest-environment jsdom
/**
 * Which conversation a start request sends the window to.
 *
 * The question has two answers and they are not the same:
 *
 * - An explicit bind returned a pair, so the reader has a conversation already
 *   and the request is "show me that one". The shell keeps the pair, and the
 *   workspace focuses or opens exactly it without asking the engine to create
 *   another.
 * - The first launch names no conversation at all. There the creator resolves
 *   the real conversation the first send will use, and the pair it returns is
 *   the one the opened tab carries.
 *
 * The first case is also where the v0.7.0 bind's agent-only answer matters: the
 * engine's `default` id is the per-agent direct conversation it may have just
 * created, so it may not stand in for the real new conversation a first launch
 * needs. The shell's own cases state that rule; the two workspace cases state
 * what each request does to the frame.
 *
 * The bridge is a fake, recorded rather than spoken to: the absence of a
 * `conversation.create` call is half of the first case's evidence, and the
 * created id landing on the tab's params is the second case's.
 */

import { act, render } from "@testing-library/react";
import { engineReady } from "../runtime-wiring.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "@haruyuki/ui";
import type { LayoutDoc, LayoutTab } from "@haruyuki/protocol";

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

/**
 * The preload surface, recorded.
 *
 * Every answer is a promise because the production bridge's verbs are; the
 * workspace code chains `.catch` on one of them, and a synchronous return would
 * be a different object than the real one.
 */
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
              value: [{ id: "agent-alpha", name: "Alpha", description: null }],
            });
          }

          return Promise.resolve({
            ok: false,
            failure: { phase: "read", detail: "the test wired no other settings action" },
          });
        }

        if (channel === BRIDGE_CHANNEL_NAMES.conversationList) {
          return Promise.resolve({ ok: true, rows: [], next: null });
        }

        if (channel === CONVERSATION_HISTORY_CHANNEL) {
          return Promise.resolve({ blocks: [], hasMore: false, cursor: null, error: null });
        }

        if (channel === BRIDGE_CHANNEL_NAMES.conversationCreate) {
          return Promise.resolve({ ok: true, conversationId: "created-conversation" });
        }

        if (channel === BRIDGE_CHANNEL_NAMES.frameSubmit) return Promise.resolve(undefined);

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
import { startRequestFor } from "../shell.js";
import {
  layoutView,
  publishLayout,
  publishRuntimeConversation,
  runtimeConversationIdentity,
} from "../stores.js";
import { WorkspaceWindow, type WorkspaceStartRequest } from "../workspace-window.js";

/** The one conversation tab the start request should have produced. */
function conversationTab(doc: LayoutDoc): LayoutTab | undefined {
  const root = doc.root;

  if (root.type !== "panel") return undefined;

  return root.tabs.find((tab) => tab.pageId === "conversation");
}

/**
 * Mount the workspace the shell mounts.
 *
 * @param request the start request the shell would hand it
 * @returns the render result
 */
function mount(request: WorkspaceStartRequest | null) {
  return render(
    <LocaleProvider locale="en">
      <WorkspaceWindow
        doc={DEFAULT_LAYOUT}
        revision={1}
        initialAgentId="agent-alpha"
        startRequest={request}
        save={async () => true}
        retrySave={async () => true}
        saveFailed={false}
        loadConversations={async () => ({ ok: true, rows: [], next: null })}
      />
    </LocaleProvider>,
  );
}

beforeEach(() => {
  engineReady.setBridgeAccepted();
  engineReady.setRuntimeReady(true);
  wire.calls.length = 0;
  publishRuntimeConversation(null);
  publishLayout(DEFAULT_LAYOUT, 1);
});

describe("the shell's start request", () => {
  it("keeps the bound pair and never lets the first-bind alias stand in for it", () => {
    const bound = { agentId: "agent-alpha", conversationId: "conversation-bound" };
    const direct = { agentId: "agent-alpha", conversationId: "default" };
    const shown = { agentId: "agent-alpha", conversationId: "default" };

    // A real conversation is opened as the pair the bind returned.
    expect(startRequestFor(bound, shown)).toEqual(bound);

    // The agent-direct id is the existing window's own runtime, so it opens too.
    expect(startRequestFor(direct, shown)).toEqual(direct);

    // On a first launch there is no existing pair: the empty alias must not be
    // adopted, so the request names no conversation and the creator resolves one.
    expect(startRequestFor(direct, null)).toEqual({ agentId: "agent-alpha" });

    // A different agent's `default` is that agent's first bind, not this window's
    // conversation, for the same reason.
    expect(startRequestFor({ agentId: "agent-new", conversationId: "default" }, shown)).toEqual({
      agentId: "agent-new",
    });
  });
});

describe("a start request that names a bound conversation", () => {
  it("opens that pair and never creates another conversation", async () => {
    const pair = { agentId: "agent-alpha", conversationId: "conversation-bound" };

    await act(async () => {
      mount(pair);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // The whole defect: a bound conversation must not be replaced by a fresh one.
    expect(
      wire.calls.filter((call) => call.channel === BRIDGE_CHANNEL_NAMES.conversationCreate),
    ).toEqual([]);

    // The opened tab is what the page resolves its send target from, and the
    // runtime store names the same pair for every scoped host.
    expect(conversationTab(layoutView.doc)?.props).toMatchObject(pair);
    expect(runtimeConversationIdentity).toEqual(pair);
  });
});

describe("a start request with no conversation", () => {
  it("creates the first conversation and opens the pair the creator returned", async () => {
    await act(async () => {
      mount({ agentId: "agent-alpha" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const create = wire.calls.find(
      (call) => call.channel === BRIDGE_CHANNEL_NAMES.conversationCreate,
    );
    expect(create?.payload).toEqual({ agentId: "agent-alpha", retry: false });

    // The send target is the conversation the creator returned, not the
    // agent-only request that asked for one.
    expect(conversationTab(layoutView.doc)?.props).toMatchObject({
      agentId: "agent-alpha",
      conversationId: "created-conversation",
      followsWindow: false,
    });
    expect(runtimeConversationIdentity).toEqual({
      agentId: "agent-alpha",
      conversationId: "created-conversation",
    });
  });
});
