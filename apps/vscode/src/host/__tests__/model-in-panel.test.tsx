// @vitest-environment jsdom
/**
 * The model control across the real panel seam.
 *
 * One half is the webview's own transport, the other is the extension host's
 * page link; a test on either alone can pass while the seam is silent or while a
 * stale answer lands in the wrong state. These cases drive both against each
 * other -- the page posts a request, the link answers it, the page draws the
 * answer -- and they include the split case, where a second document of the same
 * conversation must see the write running and then read the new value.
 */

import { act, render } from "@testing-library/react";
import { useEffect, useState, type ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useConversationTransport } from "@haruyuki/ui";
import type { CommandReply } from "@haruyuki/core";
import type { ConversationTarget } from "@haruyuki/protocol";

import type { CoreHost } from "../core-host.js";
import type { ConversationFeed } from "../conversation-feed.js";
import { createPageLink } from "../page-link.js";
import { createPagePosters } from "../page-posters.js";
import type { PanelLink } from "../panel.js";
import type { DisplayPrefsPublished, StatusMessage } from "../panel-messages.js";
import { createPanelModelSync, type PanelModelSync } from "../model-sync.js";
import { MODEL_REQUEST_KIND } from "../../shared/model-messages.js";
import { PanelTransportHost } from "../../webview/panel-transport-host.js";

const PAIR: ConversationTarget = { agentId: "agent-a", conversationId: "conv-1" };
const MODEL = "provider/model";

/** Every message the page posted towards the host. */
const sent: unknown[] = [];

/** The messages the page posted that the host has not heard yet. */
const toHost: unknown[] = [];

/** A page handle in place of `acquireVsCodeApi()`. */
const api = {
  postMessage(message: unknown): void {
    sent.push(message);
    toHost.push(message);
  },
  getState: () => ({}),
  setState: () => undefined,
};

function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** A deferred a test resolves to make the engine answer late. */
function deferred<T>(): { readonly promise: Promise<T>; readonly resolve: (value: T) => void } {
  let resolve = (_value: T): void => undefined;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });

  return { promise, resolve };
}

/** The engine the page link talks to, reporting one model it can change. */
interface EngineState {
  model: string;
  /** When set, the next conversation read waits on it. Cleared to release it. */
  readAnswer?: Promise<CommandReply> | undefined;
  /** When set, the model write waits on it. */
  writeAnswer?: Promise<CommandReply> | undefined;
}

/**
 * Build the fake command path for one test.
 *
 * @param state the model the engine reports and the answers a test holds back
 * @returns the invoker the page link issues its calls on
 */
function engine(state: EngineState): { readonly invoke: ReturnType<typeof vi.fn> } {
  const invoke = vi.fn(async (call: { capability: string }) => {
    if (call.capability === "model.update") {
      if (state.writeAnswer !== undefined) await state.writeAnswer;
      state.model = "provider/new-model";

      return answered({ applied_to: "conversation", model_handle: state.model });
    }

    if (call.capability === "conversation.get") {
      if (state.readAnswer !== undefined) return state.readAnswer;

      return answered({
        conversation: {
          id: PAIR.conversationId,
          agent_id: PAIR.agentId,
          model: state.model,
          model_settings: { reasoning_effort: "max" },
        },
      });
    }

    if (call.capability === "agent.get")
      return answered({ agent: { id: PAIR.agentId, model: state.model } });

    return answered({});
  });

  return { invoke };
}

/** One page link over a feed, with the shared model write table. */
function linkFor(options: {
  readonly invoke: ReturnType<typeof vi.fn>;
  readonly sync: PanelModelSync;
  readonly feed: { identity: ConversationTarget | null };
  readonly post?: (message: unknown) => void;
}): PanelLink {
  const links = new Map<"conversation", Map<string, PanelLink>>();
  const core = {
    onFrame: () => () => undefined,
    onStatus: () => () => undefined,
    invoke: options.invoke,
    sessionRequest: () => undefined,
    announce: () => undefined,
  } as unknown as CoreHost;
  const feed = {
    // A getter, not a snapshot: the rebind cases change `options.feed.identity`
    // while an engine call is in flight, and the host must read the new pair.
    get identity() {
      return options.feed.identity;
    },
    settled: true,
    resolve: async () => undefined,
    adopt: () => undefined,
    subscribe: () => () => undefined,
    publish: () => undefined,
  } as unknown as ConversationFeed;
  const concrete = {
    webview: {
      postMessage(message: unknown): void {
        // A real webview hears its host as a message event; a mirror in this
        // test records the messages instead, so two links cannot answer into the
        // one document that is mounted.
        if (options.post !== undefined) {
          options.post(message);

          return;
        }

        window.dispatchEvent(new MessageEvent("message", { data: message }));
      },
    },
  } as unknown as Parameters<typeof createPageLink>[2];

  createPageLink(
    {
      core,
      conversation: feed,
      prefs: { set: () => undefined },
      log: { write: () => undefined, event: () => undefined } as never,
      statusPosters: createPagePosters<StatusMessage>(),
      prefsPosters: createPagePosters<DisplayPrefsPublished>(),
      links,
      publishDisplayPrefs: () => undefined,
      lastStatus: () => null,
      rememberStatus: () => undefined,
      handleAction: () => undefined,
      modelSync: options.sync,
      draftActivation: () => ({ home: "home-a", generation: 1 }),
    },
    {
      announcementOf: () => null,
      applyDisplayPrefsChange: () => undefined,
      actionOf: () => null,
    },
    concrete,
    "conversation",
    "one",
  );

  const link = links.get("conversation")?.get("one");

  if (link === undefined) throw new Error("the link did not register itself");

  return link;
}

/** Hand every message the page posted to the host it was posted for. */
function pump(link: PanelLink): void {
  while (toHost.length > 0) {
    const message = toHost.shift();

    link.receive(message);
  }
}

/** Let the host's promises and the page's continuations settle. */
async function flush(): Promise<void> {
  for (let round = 0; round < 12; round += 1) await Promise.resolve();
}

/** The model verbs the test drives, as the page's transport exposes them. */
interface Probe {
  read(): Promise<void>;
  write(): Promise<void>;
  state(): { readonly reading: string; readonly writing: boolean };
}

/**
 * Mount the real panel transport over a probe.
 *
 * The probe draws what the transport last heard and re-renders on the transport's
 * own notifications, so `state()` is the page the reader would be looking at.
 *
 * @param link the host page link the page's messages are pumped into
 * @returns the probe as the reader would drive it
 */
function mount(link: PanelLink): Probe {
  let current: Probe | null = null;

  function ModelProbe(): ReactElement {
    const model = useConversationTransport().model;
    const [reading, setReading] = useState("");
    const [, redraw] = useState(0);

    useEffect(() => {
      if (model === undefined) return undefined;

      return model.subscribe(() => {
        redraw((count) => count + 1);
      });
    }, [model]);

    if (model === undefined) throw new Error("the panel offered no model transport");

    const draw = (reply: Awaited<ReturnType<typeof model.read>>): void => {
      setReading(
        reply.ok
          ? `${reply.value.handle}/${reply.value.effort ?? "default"}/${reply.value.scope}`
          : `error:${reply.reason}`,
      );
    };

    current = {
      state: () => ({ reading, writing: model.isWriting() }),
      async read() {
        draw(await model.read());
      },
      async write() {
        draw(await model.write({ model_id: "row-1", model_handle: MODEL }));
      },
    };

    return <output data-testid="reading">{reading}</output>;
  }

  render(
    <PanelTransportHost agentId={PAIR.agentId} conversationId={PAIR.conversationId}>
      <ModelProbe />
    </PanelTransportHost>,
  );

  if (current === null) throw new Error("the probe did not mount");

  return {
    read: () => current!.read(),
    write: () => current!.write(),
    state: () => current!.state(),
  };
}

beforeEach(() => {
  sent.length = 0;
  toHost.length = 0;
  Object.defineProperty(globalThis, "acquireVsCodeApi", {
    value: () => api,
    configurable: true,
    writable: true,
  });
});

describe("the model control at the real panel seam", () => {
  it("reads the conversation the host bound and draws the answer", async () => {
    const state: EngineState = { model: MODEL };
    const sync = createPanelModelSync(() => undefined);
    const link = linkFor({ invoke: engine(state).invoke, sync, feed: { identity: PAIR } });
    const probe = mount(link);

    await act(async () => {
      void probe.read();
      pump(link);
      await flush();
      pump(link);
      await flush();
    });

    expect(sent).toContainEqual(
      expect.objectContaining({ kind: MODEL_REQUEST_KIND, action: "read" }),
    );
    expect(probe.state().reading).toBe(`${MODEL}/max/conversation`);
  });

  it("writes through the link and draws the confirmed read-back", async () => {
    const state: EngineState = { model: MODEL };
    const { invoke } = engine(state);
    const sync = createPanelModelSync(() => undefined);
    const link = linkFor({ invoke, sync, feed: { identity: PAIR } });
    const probe = mount(link);

    await act(async () => {
      void probe.write();
      pump(link);
      await flush();
      pump(link);
      await flush();
    });

    expect(invoke.mock.calls.map(([call]) => (call as { capability: string }).capability)).toEqual([
      "model.update",
      "conversation.get",
    ]);
    expect(invoke.mock.calls[0]?.[0]).toMatchObject({
      runtime: { agent_id: PAIR.agentId, conversation_id: PAIR.conversationId },
    });
    expect(probe.state().reading).toBe("provider/new-model/max/conversation");
    expect(probe.state().writing).toBe(false);
  });

  it("refuses a reading whose binding moved while the engine was answering", async () => {
    const answer = deferred<CommandReply>();
    const state: EngineState = { model: MODEL, readAnswer: answer.promise };
    const sync = createPanelModelSync(() => undefined);
    const feed: { identity: ConversationTarget | null } = { identity: PAIR };
    const link = linkFor({ invoke: engine(state).invoke, sync, feed });
    const probe = mount(link);

    await act(async () => {
      void probe.read();
      pump(link);
      await flush();

      // The feed resolves another conversation before the engine answers.
      feed.identity = { agentId: "agent-b", conversationId: "conv-2" };
      answer.resolve(
        answered({
          conversation: { id: PAIR.conversationId, agent_id: PAIR.agentId, model: MODEL },
        }),
      );
      await flush();
      pump(link);
      await flush();
    });

    expect(probe.state().reading).toBe("error:This conversation is no longer bound.");
  });
});

describe("the model control after a same-pair reconnect", () => {
  it("releases a waiting read, ignores its late answer, and reads the model again", async () => {
    const answer = deferred<CommandReply>();
    const state: EngineState = { model: MODEL, readAnswer: answer.promise };
    const sync = createPanelModelSync(() => undefined);
    const { invoke } = engine(state);
    const link = linkFor({ invoke, sync, feed: { identity: PAIR } });
    const probe = mount(link);

    await act(async () => {
      void probe.read();
      pump(link);
      await flush();
    });

    // The child is gone: the host resets every document of the binding, and the
    // control must stop waiting instead of looking busy forever.
    await act(async () => {
      sync.failAll();
      await flush();
    });

    expect(probe.state().reading).toBe(
      "error:The engine connection changed; the model control was reset.",
    );

    // The lost request's answer arrives after the reset. It names a request the
    // page no longer waits on, so it must not overwrite anything.
    state.readAnswer = undefined;
    answer.resolve(
      answered({
        conversation: {
          id: PAIR.conversationId,
          agent_id: PAIR.agentId,
          model: "stale/model",
          model_settings: { reasoning_effort: "max" },
        },
      }),
    );

    await act(async () => {
      await flush();
      pump(link);
      await flush();
    });

    expect(probe.state().reading).toBe(
      "error:The engine connection changed; the model control was reset.",
    );

    // A retry on the same pair works, and draws the value the engine holds now.
    await act(async () => {
      void probe.read();
      pump(link);
      await flush();
      pump(link);
      await flush();
    });

    expect(probe.state().reading).toBe(`${MODEL}/max/conversation`);
  });
});

describe("a second document of one conversation", () => {
  it("sees the write running and reads the new value afterwards", async () => {
    const answer = deferred<CommandReply>();
    const state: EngineState = { model: MODEL, writeAnswer: answer.promise };
    const { invoke } = engine(state);
    const sync = createPanelModelSync(() => undefined);
    const first = linkFor({ invoke, sync, feed: { identity: PAIR } });
    const fromMirror: Record<string, unknown>[] = [];
    const mirrorLink = linkFor({
      invoke,
      sync,
      feed: { identity: PAIR },
      post: (message) => {
        fromMirror.push(message as Record<string, unknown>);
      },
    });

    first.receive({
      kind: MODEL_REQUEST_KIND,
      requestId: "write-1",
      action: "write",
      selection: { model_id: "row-1", model_handle: MODEL },
    });

    // The write is waiting on the engine, so the mirror is told it is running.
    expect(fromMirror).toContainEqual(
      expect.objectContaining({ writing: true, agentId: PAIR.agentId }),
    );

    // A second write on the same binding loses to the one already running.
    mirrorLink.receive({
      kind: MODEL_REQUEST_KIND,
      requestId: "write-2",
      action: "write",
      selection: { model_id: "row-1", model_handle: MODEL },
    });
    await flush();

    expect(fromMirror).toContainEqual({
      kind: "conversation.model.result",
      requestId: "write-2",
      result: { ok: false, reason: "This conversation is saving its model settings." },
    });

    answer.resolve(answered({}));
    await flush();

    expect(fromMirror).toContainEqual(
      expect.objectContaining({ writing: false, agentId: PAIR.agentId }),
    );

    // The mirror re-reads, and the value it draws is the one the write left.
    mirrorLink.receive({
      kind: MODEL_REQUEST_KIND,
      requestId: "read-1",
      action: "read",
    });
    await flush();

    expect(fromMirror).toContainEqual({
      kind: "conversation.model.result",
      requestId: "read-1",
      result: {
        ok: true,
        value: { handle: "provider/new-model", effort: "max", scope: "conversation" },
      },
    });
  });
});
