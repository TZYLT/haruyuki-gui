/**
 * The window's supported-command reading over a fake preload bridge.
 *
 * The reading is a projection of `view.supportedCommands`: what matters is that
 * the three answers stay apart (not stated, declared, unreadable), that a frame
 * for another subscription is ignored, and that a watch switch withdraws the
 * previous agent's list instead of carrying it over.
 */

import { describe, expect, it } from "vitest";

import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import {
  createWorkspaceSupportedCommands,
  supportedDeclarationOf,
  type SupportedCommandsBridge,
} from "../workspace-supported-commands.js";

const INSTANCE = "pane-1";
const AGENT = "agent-ada";

/** The fake bridge and the request frames it was handed. */
interface Harness {
  readonly frames: unknown[];
  readonly store: ReturnType<typeof createWorkspaceSupportedCommands>;
}

/** @returns the harness over a fake frame channel */
function harnessOf(): Harness {
  const frames: unknown[] = [];

  const bridge: SupportedCommandsBridge = {
    async invoke(channel, payload) {
      if (channel !== BRIDGE_CHANNEL_NAMES.frameSubmit) throw new Error(`unexpected ${channel}`);

      frames.push(JSON.parse(String(payload)));

      return { ok: true };
    },
  };

  return {
    frames,
    store: createWorkspaceSupportedCommands({ bridge, instanceId: INSTANCE }),
  };
}

/** @param value the selector value @param overrides frame-body overrides @returns one view frame */
function frameOf(value: unknown, overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    t: "session.view",
    body: {
      instanceId: INSTANCE,
      selector: "view.supportedCommands",
      params: { agentId: AGENT },
      revision: 1,
      value,
      ...overrides,
    },
  });
}

describe("createWorkspaceSupportedCommands", () => {
  it("subscribes to the selector for the watched agent", () => {
    const { frames, store } = harnessOf();

    store.watch(AGENT);

    expect(frames).toEqual([
      expect.objectContaining({
        t: "session.subscribe",
        body: expect.objectContaining({
          instanceId: INSTANCE,
          selector: "view.supportedCommands",
          params: { agentId: AGENT },
        }),
      }),
    ]);
    expect(store.get().phase).toBe("unstated");
  });

  it("reads a declared list and exposes it as the maintenance declaration", () => {
    const { store } = harnessOf();

    store.watch(AGENT);
    store.receive(frameOf(["doctor", "reflect"]));

    expect(store.get()).toMatchObject({
      phase: "declared",
      agentId: AGENT,
      commands: ["doctor", "reflect"],
    });
    expect(supportedDeclarationOf(store.get(), AGENT)).toEqual({
      kind: "declared",
      commands: ["doctor", "reflect"],
    });
  });

  it("keeps an unstated answer apart from a declared empty list", () => {
    const { store } = harnessOf();

    store.watch(AGENT);
    store.receive(frameOf(null));

    expect(store.get().phase).toBe("unstated");
    expect(supportedDeclarationOf(store.get(), AGENT)).toEqual({ kind: "unstated" });

    store.receive(frameOf([], { revision: 2 }));

    expect(store.get().phase).toBe("declared");
    expect(supportedDeclarationOf(store.get(), AGENT)).toEqual({ kind: "declared", commands: [] });
  });

  it("reports a mixed list as unreadable rather than picking the strings out", () => {
    const { store } = harnessOf();

    store.watch(AGENT);
    store.receive(frameOf(["doctor", 7]));

    expect(store.get().phase).toBe("unreadable");
    expect(supportedDeclarationOf(store.get(), AGENT)).toEqual({ kind: "unreadable" });
  });

  it("keeps the last good reading when a later value is unreadable", () => {
    const { store } = harnessOf();

    store.watch(AGENT);
    store.receive(frameOf(["doctor"]));
    store.receive(frameOf({ not: "a list" }, { revision: 2 }));

    expect(store.get().phase).toBe("declared");
    expect(store.get().commands).toEqual(["doctor"]);
  });

  it("ignores a frame for another instance, selector or agent", () => {
    const { store } = harnessOf();

    store.watch(AGENT);
    store.receive(frameOf(["doctor"], { instanceId: "another-pane" }));
    store.receive(frameOf(["doctor"], { selector: "view.reloadAvailability" }));
    store.receive(frameOf(["doctor"], { params: { agentId: "agent-grace" } }));

    expect(store.get().phase).toBe("unstated");
  });

  it("ignores an older revision of the same subscription", () => {
    const { store } = harnessOf();

    store.watch(AGENT);
    store.receive(frameOf(["doctor"], { revision: 4 }));
    store.receive(frameOf(["reflect"], { revision: 3 }));

    expect(store.get().commands).toEqual(["doctor"]);
  });

  it("withdraws the previous agent's list when the watch moves", () => {
    const { frames, store } = harnessOf();

    store.watch(AGENT);
    store.receive(frameOf(["doctor"]));
    store.watch("agent-grace");

    expect(store.get().phase).toBe("unstated");
    expect(store.get().agentId).toBe("agent-grace");
    expect(supportedDeclarationOf(store.get(), AGENT)).toEqual({ kind: "unstated" });
    expect(frames.map((frame) => (frame as { t: string }).t)).toEqual([
      "session.subscribe",
      "session.unsubscribe",
      "session.subscribe",
    ]);
  });

  it("releases the subscription and forgets the agent on unwatch", () => {
    const { frames, store } = harnessOf();

    store.watch(AGENT);
    store.unwatch();

    expect(store.get().phase).toBe("unstated");
    expect(store.get().agentId).toBeNull();
    expect(frames[frames.length - 1]).toMatchObject({ t: "session.unsubscribe" });
  });
});
