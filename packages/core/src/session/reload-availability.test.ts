/**
 * The reload advertisement through the production path: one engine event, the
 * real merger, the real wiring, the real subscription table, and the internal
 * selector that exposes the answer.
 *
 * The projection's own suite already pins how a frame is read. What is checked
 * here is the route a shell actually takes, because the interesting failures are
 * all seam failures: a value that never becomes a frame, a subscription that
 * starts blank, a boundary that keeps a stale answer, or a publication that
 * exists only because this test called the projector directly.
 *
 * The model is two layers and no third:
 *
 * 1. the device fold keeps the normalized three-state answer per agent;
 * 2. the selector reads that answer, and the subscription table carries it.
 *
 * There is no separate notification channel. A device change marks the `devices`
 * kind dirty when either the row or the answer moved, and the store's one
 * `publish` is what wakes a subscription. A connection boundary is answered by
 * the table's own `rebaseEpoch`, which re-runs every live subscription with the
 * new generation.
 */

import type { ControlFrame, Frame, SessionViewBody } from "@haruyuki/protocol";
import { describe, expect, it, vi } from "vitest";

import { createEventMerger } from "../merge/event-merger.js";
import type { MergerChange } from "../merge/types.js";
import type { ReloadAdvertisement } from "./device.js";
import {
  ALL_VIEW_SELECTOR_NAMES,
  INTERNAL_VIEW_SELECTOR_NAMES,
  VIEW_SELECTOR_NAMES,
  createViewSelectors,
} from "./selectors/view.js";
import { createSessionStore } from "./store.js";
import { createSessionWiring } from "./wiring.js";

/** The agent every device frame in this suite is filed under. */
const AGENT = "agent-a";

/** The internal selector name under test. */
const SELECTOR = "view.reloadAvailability";

/** One device frame as the engine writes it, with the list replaceable. */
function deviceMessage(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: "update_device_status",
    device_status: {
      is_online: true,
      is_processing: false,
      pending_control_requests: [],
      background_processes: [],
      current_permission_mode: "standard",
      current_working_directory: "/repo",
      current_toolset_preference: "default",
      supported_commands: ["clear", "compact", "reload"],
      ...overrides,
    },
  };
}

/** One subscribe request, serialized the way a renderer sends it. */
function subscribePayload(
  instanceId: string,
  agentId = AGENT,
  selector: string = SELECTOR,
): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: "session.subscribe",
    body: { instanceId, selector, params: { agentId }, active: true },
    reqId: `sub-${instanceId}`,
  });
}

/** One unsubscribe request for the same instance. */
function unsubscribePayload(instanceId: string, agentId = AGENT): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: "session.unsubscribe",
    body: { instanceId, selector: SELECTOR, params: { agentId } },
    reqId: `unsub-${instanceId}`,
  });
}

/** The store, its wiring, the recorded frames, and the two production feeds. */
function harness(): {
  store: ReturnType<typeof createSessionStore>;
  wiring: ReturnType<typeof createSessionWiring>;
  feed: (
    message: Record<string, unknown>,
    agentId?: string,
    at?: number,
  ) => readonly MergerChange[];
  subscribe: (instanceId: string, agentId?: string) => void;
  unsubscribe: (instanceId: string, agentId?: string) => void;
  views: () => ControlFrame<"session.view", SessionViewBody>[];
  /** The contact the store hands out, once the store has been built. */
  advert: () => ReloadAdvertisement;
  /** The revision the store published last. */
  revision: () => number;
} {
  let advert: ReloadAdvertisement | null = null;
  const store = createSessionStore({
    onReloadAdvertisement: (contact) => {
      advert = contact;
    },
  });
  const frames: Frame[] = [];
  const wiring = createSessionWiring({
    store,
    send: (frame) => {
      frames.push(frame);
    },
  });

  // One merger per agent, exactly as the shells keep them: frames are delivered
  // to the wiring the way the command layer delivers them, not as pre-built
  // changes.
  const mergers = new Map<string, ReturnType<typeof createEventMerger>>();
  const sequences = new Map<string, number>();

  let arrival = 0;

  const feed = (
    message: Record<string, unknown>,
    agentId = AGENT,
    at?: number,
  ): readonly MergerChange[] => {
    let merger = mergers.get(agentId);

    if (merger === undefined) {
      merger = createEventMerger({ agentId });
      mergers.set(agentId, merger);
    }

    const seq = (sequences.get(agentId) ?? 0) + 1;
    sequences.set(agentId, seq);
    arrival += 1;

    const changes = merger.ingest({
      type: "update_device_status",
      raw: message,
      at: at ?? 1_700_000_000_000 + arrival,
      envelope: { event_seq: seq, runtime: { agent_id: agentId, conversation_id: "c-1" } },
    });

    for (const change of changes) {
      wiring.onMergerChange(change);
    }

    return changes;
  };

  return {
    store,
    wiring,
    feed,
    subscribe: (instanceId, agentId) => {
      wiring.onControlFrame(subscribePayload(instanceId, agentId));
    },
    unsubscribe: (instanceId, agentId) => {
      wiring.onControlFrame(unsubscribePayload(instanceId, agentId));
    },
    views: () =>
      frames.filter(
        (frame): frame is ControlFrame<"session.view", SessionViewBody> =>
          frame.t === "session.view",
      ),
    advert: () => {
      if (advert === null) {
        throw new Error("the store never handed out the advertisement contact");
      }

      return advert;
    },
    revision: () => store.getSnapshot().revision,
  };
}

/** The last value a selector pushed for one instance, or `undefined`. */
function lastValue(
  views: readonly ControlFrame<"session.view", SessionViewBody>[],
  instanceId: string,
): unknown {
  const matching = views.filter((frame) => frame.body.instanceId === instanceId);

  return matching.at(-1)?.body.value;
}

describe("the internal selector's place in the table", () => {
  it("is answered by the table without entering the renderer contract's name list", () => {
    // Red when: the internal name is added to the contract list - a wire change
    // nobody asked for - or the table stops answering it.
    expect(VIEW_SELECTOR_NAMES).toHaveLength(9);
    expect(VIEW_SELECTOR_NAMES).not.toContain(SELECTOR);
    expect(INTERNAL_VIEW_SELECTOR_NAMES).toContain(SELECTOR);
    expect(ALL_VIEW_SELECTOR_NAMES).toContain(SELECTOR);
  });

  it("answers the three-state value, and refuses a request without an agent", () => {
    // Red when: the selector invents a fourth value, answers for a missing id,
    // or takes the value from somewhere other than the injected owner.
    const store = createSessionStore();
    const selectors = createViewSelectors({
      snapshot: () => store.getSnapshot(),
      reloadAvailabilityOf: (agentId) => (agentId === AGENT ? "unsupported" : "unknown"),
    });

    expect(selectors.has(SELECTOR)).toBe(true);
    expect(selectors.run(SELECTOR, { agentId: AGENT })).toEqual({
      ok: true,
      value: "unsupported",
    });
    expect(selectors.run(SELECTOR, { agentId: "agent-b" })).toEqual({
      ok: true,
      value: "unknown",
    });
    expect(selectors.run(SELECTOR, {})).toEqual({ ok: false, code: "SESSION_BAD_PARAMS" });
    expect(selectors.run(SELECTOR, { agentId: 7 })).toEqual({
      ok: false,
      code: "SESSION_BAD_PARAMS",
    });
  });
});

describe("reload availability over the real session path", () => {
  it("answers unknown immediately, before any device frame", () => {
    // Red when: a subscription starts blank instead of answering with the
    // current value, which is the table's first promise to a page that mounts.
    const session = harness();

    session.subscribe("tab-1");

    expect(session.views()).toHaveLength(1);
    expect(session.views()[0]?.body.value).toBe("unknown");
    expect(session.views()[0]?.body.epoch).toBe(0);
  });

  it("pushes supported for an advertised reload and unsupported for an explicit empty list", () => {
    // Red when: the value is only readable by a direct selector call. The frame
    // must arrive through the same publication that moves the device row.
    const session = harness();

    session.subscribe("tab-1");
    session.feed(deviceMessage());

    expect(lastValue(session.views(), "tab-1")).toBe("supported");

    session.feed(deviceMessage({ supported_commands: [] }));

    expect(lastValue(session.views(), "tab-1")).toBe("unsupported");
  });

  it("does not let a malformed list withdraw the last answer", () => {
    // Red when: a frame whose list is a string is read as "nothing offered".
    // The last good answer stands until the engine states another one.
    const session = harness();

    session.subscribe("tab-1");
    session.feed(deviceMessage());
    session.feed(deviceMessage({ supported_commands: "reload" }));
    session.feed(deviceMessage({ supported_commands: ["compact", 7] }));

    expect(lastValue(session.views(), "tab-1")).toBe("supported");
  });

  it("answers a valid advertisement even when the device row is refused", () => {
    // Red when: the advertisement is bolted to the device row's readability.
    // The list and the status fields answer different questions, and a page may
    // need the command menu before the status panel has anything to draw.
    const session = harness();

    session.feed(deviceMessage({ is_online: undefined }));

    // No row was published for this agent ...
    expect(session.store.getSnapshot().devices.size).toBe(0);

    // ... but a page opening after the frame is told the truth on its first
    // answer.
    session.subscribe("tab-1");

    expect(lastValue(session.views(), "tab-1")).toBe("supported");
  });

  it("withdraws the answer on a connection boundary and re-confirms from the next frame", () => {
    // Red when: the old connection's list outlives the connection. `rebase` is
    // the store's generation boundary, and the table re-answers every live
    // subscription with the new generation.
    const session = harness();

    session.subscribe("tab-1");
    session.feed(deviceMessage());
    expect(lastValue(session.views(), "tab-1")).toBe("supported");

    session.store.rebase();

    expect(lastValue(session.views(), "tab-1")).toBe("unknown");
    expect(session.views().at(-1)?.body.epoch).toBe(1);

    // The re-confirmation path: only a device frame on the new connection may
    // answer again.
    session.feed(deviceMessage());

    expect(lastValue(session.views(), "tab-1")).toBe("supported");
    expect(session.views().at(-1)?.body.epoch).toBe(1);
  });

  it("does not resurrect the old answer from a replayed change", () => {
    // Red when: the suppression table is cleared across a boundary and the
    // replayed tail of the old stream re-advertises into the new generation.
    // The replay is refused as a duplicate, so the withdrawn answer stays
    // withdrawn until a genuinely new frame arrives.
    const session = harness();

    session.subscribe("tab-1");
    const changes = session.feed(deviceMessage());
    expect(changes.length).toBeGreaterThan(0);

    session.store.rebase();

    const afterBoundary = session.views().length;

    // The tail of the stream is re-sent after a reconnect: the same changes,
    // delivered again through the same production entry.
    for (const change of changes) {
      session.wiring.onMergerChange(change);
    }

    expect(session.views()).toHaveLength(afterBoundary);
    expect(lastValue(session.views(), "tab-1")).toBe("unknown");

    // A new frame with the same values is still a new frame: it advances the
    // revision and re-confirms.
    session.feed(deviceMessage());

    expect(lastValue(session.views(), "tab-1")).toBe("supported");
  });

  it("scopes the push to the agent the subscription asked about", () => {
    // Red when: the affinity ignores the request's agentId, so another runtime's
    // device traffic re-runs this subscription.
    const session = harness();

    session.subscribe("tab-1");
    const before = session.views().length;

    session.feed(deviceMessage({ supported_commands: [] }), "agent-b");

    expect(session.views()).toHaveLength(before);
    expect(lastValue(session.views(), "tab-1")).toBe("unknown");
  });

  it("publishes both agents' advertisements when the device frames arrive together", () => {
    const session = harness();
    session.subscribe("tab-a");
    session.subscribe("tab-b", "agent-b");

    const at = 1_700_000_000_001;
    session.feed(deviceMessage(), AGENT, at);
    session.feed(deviceMessage(), "agent-b", at);

    expect(lastValue(session.views(), "tab-a")).toBe("supported");
    expect(lastValue(session.views(), "tab-b")).toBe("supported");
  });

  it("stops answering after unsubscribe", () => {
    // Red when: a released instance keeps receiving frames - the page would
    // redraw a value for a tab that no longer exists.
    const session = harness();

    session.subscribe("tab-1");
    session.feed(deviceMessage());
    session.unsubscribe("tab-1");

    const before = session.views().length;
    session.feed(deviceMessage({ supported_commands: [] }));

    expect(session.views()).toHaveLength(before);
  });
});

describe("an answer that moves without a row", () => {
  it("pushes a list that arrived on a refused device row, and advances the revision", () => {
    // Red when: the derived movement has no revision to carry it, so the frame
    // sits in the fold until some unrelated row moves. The page would keep
    // offering a command whose availability it has just been told about.
    const session = harness();

    session.subscribe("tab-1");
    const before = session.revision();

    session.feed(deviceMessage({ is_online: undefined }));

    // The row is refused ...
    expect(session.store.getSnapshot().devices.size).toBe(0);
    // ... but the answer is published anyway: one revision, one frame, and no
    // connection boundary crossed.
    expect(session.revision()).toBe(before + 1);
    expect(lastValue(session.views(), "tab-1")).toBe("supported");
    expect(session.views().at(-1)?.body.epoch).toBe(0);

    // A page that mounts after the publication reads the same truth at the same
    // revision: the live reader and the new one cannot disagree.
    session.subscribe("tab-2");

    expect(lastValue(session.views(), "tab-2")).toBe("supported");
    expect(
      session
        .views()
        .filter((frame) => frame.body.instanceId === "tab-2")
        .at(-1)?.body.revision,
    ).toBe(session.revision());
  });

  it("pushes an explicit withdrawal that arrived on a refused row", () => {
    // The empty list is the engine stating "reload is not offered"; it must
    // travel the same way a list that arrived with a readable row would.
    const session = harness();

    session.subscribe("tab-1");
    session.feed(deviceMessage({ is_online: undefined }));
    const before = session.revision();

    session.feed(deviceMessage({ is_online: undefined, supported_commands: [] }));

    expect(session.revision()).toBe(before + 1);
    expect(lastValue(session.views(), "tab-1")).toBe("unsupported");
  });

  it("stays quiet when a refused row repeats the answer it already gave", () => {
    // Red when: every refused device frame counts as a movement. The engine
    // repeats the status payload while it works; a menu that re-rendered on each
    // repeat would flicker at frame rate.
    const session = harness();

    session.subscribe("tab-1");
    session.feed(deviceMessage({ is_online: undefined }));
    const frames = session.views().length;
    const revision = session.revision();

    session.feed(deviceMessage({ is_online: undefined, is_processing: true }));

    expect(session.views()).toHaveLength(frames);
    expect(session.revision()).toBe(revision);
  });

  it("carries a withdrawal through the same publication, and a repeat is silent", () => {
    // Red when: withdrawal is only reachable by `rebase`, which would also bump
    // the generation of every page because one socket closed - or when it does
    // not publish at all, leaving a live menu offering a command whose link is
    // gone.
    const session = harness();

    session.subscribe("tab-1");
    session.feed(deviceMessage());
    const supported = session.revision();

    session.advert().withdraw(AGENT);

    expect(session.revision()).toBe(supported + 1);
    expect(lastValue(session.views(), "tab-1")).toBe("unknown");
    expect(session.views().at(-1)?.body.epoch).toBe(0);

    const frames = session.views().length;
    const afterFirst = session.revision();

    session.advert().withdraw(AGENT);

    expect(session.views()).toHaveLength(frames);
    expect(session.revision()).toBe(afterFirst);
  });

  it("withdraws one agent and leaves its neighbour reading its own answer", () => {
    // Red when: a withdrawal is implemented as a whole-store reset, which would
    // tell every other agent's page that its runtime went away.
    const session = harness();

    session.subscribe("tab-a", AGENT);
    session.subscribe("tab-b", "agent-b");
    // Different content, because a byte-identical frame is the replay the store
    // suppresses: two agents happen to send the same status and that is not a
    // second reading.
    session.feed(deviceMessage(), AGENT);
    session.feed(deviceMessage({ current_working_directory: "/repo-b" }), "agent-b");

    expect(lastValue(session.views(), "tab-b")).toBe("supported");

    session.advert().withdraw(AGENT);

    expect(lastValue(session.views(), "tab-a")).toBe("unknown");
    expect(lastValue(session.views(), "tab-b")).toBe("supported");
  });

  it("invalidates every agent in one publication when the engine ends", () => {
    // Red when: a whole-engine termination can only borrow a per-agent close
    // (there is nothing to call for "the engine simply stopped"), or it falls
    // back to `rebase`'s generation bump, which re-answers every page as if a
    // new connection had already arrived.
    const session = harness();

    session.subscribe("tab-a", AGENT);
    session.subscribe("tab-b", "agent-b");
    session.feed(deviceMessage(), AGENT);
    session.feed(deviceMessage({ current_working_directory: "/repo-b" }), "agent-b");

    // Both answers are live before the engine ends, so the case cannot pass by
    // both having been `unknown` from the start.
    expect(lastValue(session.views(), "tab-a")).toBe("supported");
    expect(lastValue(session.views(), "tab-b")).toBe("supported");

    const before = session.revision();
    const epoch = session.views().at(-1)?.body.epoch;

    session.advert().rebind();

    expect(session.revision()).toBe(before + 1);
    expect(lastValue(session.views(), "tab-a")).toBe("unknown");
    expect(lastValue(session.views(), "tab-b")).toBe("unknown");
    expect(session.views().at(-1)?.body.epoch).toBe(epoch);

    const frames = session.views().length;
    const after = session.revision();

    session.advert().rebind();

    expect(session.views()).toHaveLength(frames);
    expect(session.revision()).toBe(after);
  });

  it("does not republish the batch withdrawal when a new engine takes over", () => {
    // The handover path is `rebase`: a new generation for every page, and one
    // re-answer. The batch was already withdrawn, so this must cost the
    // re-answer and nothing else - no second withdrawal publication.
    const session = harness();

    session.subscribe("tab-1");
    session.feed(deviceMessage());

    session.advert().rebind();
    const withdrawn = session.revision();

    session.store.rebase();

    expect(session.revision()).toBe(withdrawn + 1);
    expect(lastValue(session.views(), "tab-1")).toBe("unknown");
    expect(session.views().at(-1)?.body.epoch).toBe(1);

    // The new connection re-confirms.
    session.feed(deviceMessage());

    expect(lastValue(session.views(), "tab-1")).toBe("supported");
    expect(session.views().at(-1)?.body.epoch).toBe(1);
  });
});

describe("the runtime command list over the session publication path", () => {
  it("publishes changes beside reload and withdraws the correct agent only", () => {
    const session = harness();
    session.wiring.onControlFrame(subscribePayload("commands-a", AGENT, "view.supportedCommands"));
    session.wiring.onControlFrame(
      subscribePayload("commands-b", "agent-b", "view.supportedCommands"),
    );

    expect(lastValue(session.views(), "commands-a")).toBeNull();
    expect(lastValue(session.views(), "commands-b")).toBeNull();
    session.feed(deviceMessage({ supported_commands: ["reload", "doctor"] }));
    session.feed(deviceMessage({ supported_commands: ["reflect"] }), "agent-b");
    expect(lastValue(session.views(), "commands-a")).toEqual(["reload", "doctor"]);
    expect(lastValue(session.views(), "commands-b")).toEqual(["reflect"]);

    const reload = vi.fn();
    session.advert().subscribe(AGENT, reload);
    session.feed(deviceMessage({ supported_commands: ["reload", "reflect"] }));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(lastValue(session.views(), "commands-a")).toEqual(["reload", "reflect"]);
    expect(session.advert().commandsOf(AGENT)).toEqual(["reload", "reflect"]);

    session.advert().withdraw(AGENT);
    expect(lastValue(session.views(), "commands-a")).toBeNull();
    expect(lastValue(session.views(), "commands-b")).toEqual(["reflect"]);
    session.advert().rebind();
    expect(lastValue(session.views(), "commands-b")).toBeNull();
  });
});
