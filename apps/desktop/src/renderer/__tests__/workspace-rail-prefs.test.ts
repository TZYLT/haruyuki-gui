// @vitest-environment jsdom
/**
 * The rails' visibility preference: what is read back, what is written, and the
 * order two of those meet in.
 *
 * Why this is a hook test rather than a window test
 *   The preference has one owner (`useRailPreferences`) and one consumer (the
 *   workspace window), and the interesting cases are about a read and a write
 *   racing: a click before the stored value arrives, a save that fails, a bridge
 *   that is absent. Each of those is a sequence of resolutions the fake bridge
 *   controls, which a mounted window would have to reproduce through clicks.
 *
 * Why the first-read cases matter
 *   A write carries both sides. A toggle answered from the defaults while the
 *   stored value is still in flight therefore writes the default of the side the
 *   person did not touch -- and the main process stores both fields, so the other
 *   rail's stored visibility is overwritten with a value nobody chose. The hook
 *   must hold the choice until the read lands and then apply it to what the read
 *   reported.
 *
 * The bridge is a fake that answers only what a case wires, and every call it
 * receives is recorded: "sent nothing" is as much an assertion here as the
 * payload of the one write.
 */

import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import { DEFAULT_RAIL_VISIBILITY, type RailVisibility } from "../../shared/channels/settings.js";
import { useRailPreferences } from "../workspace-rail-prefs.js";

/** One request the hook sent. */
interface Call {
  readonly channel: string;
  readonly payload: unknown;
}

type Answer = (payload: unknown) => Promise<unknown>;

/**
 * A bridge that answers the two preference channels and records both.
 *
 * A channel with no answer refuses, the way the preload would refuse a channel
 * nobody handles, so a case that forgot to wire one fails loudly instead of
 * reading an accidental success.
 */
function fakeBridge(answers: Partial<Record<string, Answer>> = {}) {
  const calls: Call[] = [];

  return {
    calls,
    /** @param channel the preference channel to filter by @returns its payloads */
    payloads(channel: string): unknown[] {
      return calls.filter((call) => call.channel === channel).map((call) => call.payload);
    },
    bridge: {
      invoke(channel: string, payload?: unknown): Promise<unknown> {
        calls.push({ channel, payload });
        const answer = answers[channel];
        return answer === undefined
          ? Promise.resolve({ ok: false, reason: "the test wired no answer" })
          : answer(payload);
      },
    },
  };
}

/** A promise whose resolution a case decides. */
function deferred<T>(): { readonly promise: Promise<T>; readonly resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });

  return { promise, resolve };
}

/** Let every promise chain and the React update it queued land. */
async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** @param rails the visibility to answer a read with @returns its reply */
function stored(rails: RailVisibility): { ok: true; rails: RailVisibility } {
  return { ok: true, rails };
}

/** @param ok whether the write landed @returns the save reply */
function written(ok = true): { ok: boolean } {
  return { ok };
}

const READ = BRIDGE_CHANNEL_NAMES.prefsState;
const SAVE = BRIDGE_CHANNEL_NAMES.prefsSave;

describe("useRailPreferences", () => {
  it("reads the stored visibility back and writes nothing just because it read", async () => {
    const wire = fakeBridge({
      [READ]: () => Promise.resolve(stored({ leftHidden: true, rightHidden: false })),
    });
    const hook = renderHook(() => useRailPreferences(wire.bridge));

    await flush();

    expect(hook.result.current.visibility).toEqual({ leftHidden: true, rightHidden: false });
    expect(wire.payloads(READ)).toEqual([{ rails: true }]);
    expect(wire.payloads(SAVE)).toEqual([]);
    expect(hook.result.current.status).toBe("idle");
  });

  it("writes both sides on a toggle, with only the chosen side changed", async () => {
    const wire = fakeBridge({
      [READ]: () => Promise.resolve(stored({ leftHidden: false, rightHidden: true })),
      [SAVE]: () => Promise.resolve(written()),
    });
    const hook = renderHook(() => useRailPreferences(wire.bridge));
    await flush();

    await act(async () => {
      await hook.result.current.toggle("right");
    });

    expect(wire.payloads(SAVE)).toEqual([{ rails: { leftHidden: false, rightHidden: false } }]);
    expect(hook.result.current.visibility).toEqual({ leftHidden: false, rightHidden: false });
    expect(hook.result.current.status).toBe("idle");
  });

  it("holds a toggle made before the read lands, then writes it over the stored value", async () => {
    // The stored value says the right rail is visible. A toggle flipped into the
    // defaults would write `rightHidden: true` -- the default -- over it.
    const read = deferred<unknown>();
    const wire = fakeBridge({
      [READ]: () => read.promise,
      [SAVE]: () => Promise.resolve(written()),
    });
    const hook = renderHook(() => useRailPreferences(wire.bridge));

    let result: Promise<boolean> | undefined;
    act(() => {
      result = hook.result.current.toggle("left");
    });

    // Nothing is known yet, so nothing may be written yet.
    expect(wire.payloads(SAVE)).toEqual([]);

    read.resolve(stored({ leftHidden: false, rightHidden: false }));
    await flush();

    expect(await result).toBe(true);
    expect(wire.payloads(SAVE)).toEqual([{ rails: { leftHidden: true, rightHidden: false } }]);
    expect(hook.result.current.visibility).toEqual({ leftHidden: true, rightHidden: false });
  });

  it("replays several pre-read toggles in the order they were made", async () => {
    const read = deferred<unknown>();
    const wire = fakeBridge({
      [READ]: () => read.promise,
      [SAVE]: () => Promise.resolve(written()),
    });
    const hook = renderHook(() => useRailPreferences(wire.bridge));

    act(() => {
      void hook.result.current.toggle("left");
      void hook.result.current.toggle("right");
      void hook.result.current.toggle("left");
    });
    expect(wire.payloads(SAVE)).toEqual([]);

    read.resolve(stored({ leftHidden: false, rightHidden: true }));
    await flush();

    // left twice returns to the stored `false`; right flips to `false`.
    expect(wire.payloads(SAVE)).toEqual([{ rails: { leftHidden: false, rightHidden: false } }]);
    expect(hook.result.current.visibility).toEqual({ leftHidden: false, rightHidden: false });
  });

  it("keeps a reset made before the read lands as a reset", async () => {
    const read = deferred<unknown>();
    const wire = fakeBridge({
      [READ]: () => read.promise,
      [SAVE]: () => Promise.resolve(written()),
    });
    const hook = renderHook(() => useRailPreferences(wire.bridge));

    let result: Promise<boolean> | undefined;
    act(() => {
      result = hook.result.current.reset();
    });
    expect(wire.payloads(SAVE)).toEqual([]);

    read.resolve(stored({ leftHidden: true, rightHidden: false }));
    await flush();

    expect(await result).toBe(true);
    // A reset means the defaults, not "the defaults except the stored value".
    expect(wire.payloads(SAVE)).toEqual([{ rails: DEFAULT_RAIL_VISIBILITY }]);
    expect(hook.result.current.visibility).toEqual(DEFAULT_RAIL_VISIBILITY);
  });

  it("does not let an abandoned read overwrite the one that replaced it", async () => {
    // A bridge swap abandons the first read. Its eventual reply belongs to a
    // connection the hook no longer writes to.
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    const firstWire = fakeBridge({ [READ]: () => first.promise });
    const secondWire = fakeBridge({ [READ]: () => second.promise });
    const hook = renderHook(
      (props: { bridge: { invoke(channel: string, payload?: unknown): Promise<unknown> } }) =>
        useRailPreferences(props.bridge),
      { initialProps: { bridge: firstWire.bridge } },
    );

    hook.rerender({ bridge: secondWire.bridge });
    second.resolve(stored({ leftHidden: false, rightHidden: false }));
    await flush();
    first.resolve(stored({ leftHidden: true, rightHidden: true }));
    await flush();

    expect(hook.result.current.visibility).toEqual({ leftHidden: false, rightHidden: false });
    expect(secondWire.payloads(SAVE)).toEqual([]);
  });

  it("reports a failed write and sends the current value again on retry", async () => {
    let writes = 0;
    const wire = fakeBridge({
      [READ]: () => Promise.resolve(stored({ leftHidden: false, rightHidden: true })),
      [SAVE]: () => {
        writes += 1;
        return Promise.resolve(written(writes > 1));
      },
    });
    const hook = renderHook(() => useRailPreferences(wire.bridge));
    await flush();

    await act(async () => {
      await hook.result.current.toggle("left");
    });
    expect(hook.result.current.status).toBe("failed");
    expect(hook.result.current.visibility).toEqual({ leftHidden: true, rightHidden: true });

    await act(async () => {
      await hook.result.current.retry();
    });

    expect(hook.result.current.status).toBe("idle");
    expect(wire.payloads(SAVE)).toEqual([
      { rails: { leftHidden: true, rightHidden: true } },
      { rails: { leftHidden: true, rightHidden: true } },
    ]);
  });

  it("keeps the defaults when the read is refused or shaped wrongly", async () => {
    const wire = fakeBridge({
      [READ]: () => Promise.resolve({ ok: true, rails: { leftHidden: "yes", rightHidden: false } }),
      [SAVE]: () => Promise.resolve(written()),
    });
    const hook = renderHook(() => useRailPreferences(wire.bridge));
    await flush();

    expect(hook.result.current.visibility).toEqual(DEFAULT_RAIL_VISIBILITY);

    await act(async () => {
      await hook.result.current.toggle("left");
    });

    expect(wire.payloads(SAVE)).toEqual([
      { rails: { ...DEFAULT_RAIL_VISIBILITY, leftHidden: !DEFAULT_RAIL_VISIBILITY.leftHidden } },
    ]);
    expect(hook.result.current.status).toBe("idle");
  });

  it("fails a write with no bridge instead of throwing", async () => {
    const hook = renderHook(() => useRailPreferences(undefined));

    let result: boolean | undefined;
    await act(async () => {
      result = await hook.result.current.toggle("left");
    });

    expect(result).toBe(false);
    expect(hook.result.current.status).toBe("failed");
    expect(hook.result.current.visibility).toEqual({
      ...DEFAULT_RAIL_VISIBILITY,
      leftHidden: !DEFAULT_RAIL_VISIBILITY.leftHidden,
    });
  });

  it("writes the defaults on reset and both sides with it", async () => {
    const wire = fakeBridge({
      [READ]: () => Promise.resolve(stored({ leftHidden: true, rightHidden: true })),
      [SAVE]: () => Promise.resolve(written()),
    });
    const hook = renderHook(() => useRailPreferences(wire.bridge));
    await flush();

    await act(async () => {
      expect(await hook.result.current.reset()).toBe(true);
    });

    expect(wire.payloads(SAVE)).toEqual([{ rails: DEFAULT_RAIL_VISIBILITY }]);
    expect(hook.result.current.visibility).toEqual(DEFAULT_RAIL_VISIBILITY);
  });

  it("reports a rejected write as a failure and keeps the chosen value", async () => {
    const wire = fakeBridge({
      [READ]: () => Promise.resolve(stored({ leftHidden: false, rightHidden: true })),
      [SAVE]: () => Promise.reject(new Error("the channel dropped the write")),
    });
    const hook = renderHook(() => useRailPreferences(wire.bridge));
    await flush();

    await act(async () => {
      expect(await hook.result.current.toggle("left")).toBe(false);
    });

    expect(hook.result.current.status).toBe("failed");
    expect(hook.result.current.visibility).toEqual({ leftHidden: true, rightHidden: true });
  });
});

describe("useRailPreferences across two homes", () => {
  /** One scope the hook is rendered with; the bridge answers by the pair it names. */
  interface Scoped {
    readonly agentId: string | null;
    readonly home: string | null;
  }

  /**
   * @param pair the home and agent a request named, as the payload spells them
   * @returns the key a case uses to answer that pair
   */
  function pairKey(pair: unknown): string {
    const scope = pair as { readonly home?: string; readonly agentId?: string };

    return `${scope.home ?? ""}\u0000${scope.agentId ?? ""}`;
  }

  it("keeps the same agent id in two homes on two arrangements, and restores the first on a switch back", async () => {
    const storedByPair = new Map<string, RailVisibility>([
      ["home-a\u0000shared", { leftHidden: false, rightHidden: true }],
      ["home-b\u0000shared", { leftHidden: true, rightHidden: false }],
    ]);
    const writes: unknown[] = [];
    const wire = {
      calls: writes,
      bridge: {
        invoke(channel: string, payload?: unknown): Promise<unknown> {
          writes.push({ channel, payload });

          if (channel === READ) {
            return Promise.resolve(
              stored(storedByPair.get(pairKey(payload)) ?? DEFAULT_RAIL_VISIBILITY),
            );
          }

          if (channel === SAVE) {
            const body = payload as { readonly rails: RailVisibility };
            storedByPair.set(pairKey(payload), body.rails);

            return Promise.resolve(written());
          }

          return Promise.resolve({ ok: false, reason: "not wired" });
        },
      },
    };
    const hook = renderHook(
      (props: Scoped) => useRailPreferences(wire.bridge, props.agentId, props.home),
      { initialProps: { agentId: "shared", home: "home-a" } },
    );
    await flush();

    expect(
      writes
        .filter((call) => (call as { channel: string }).channel === READ)
        .map((call) => pairKey((call as { payload: unknown }).payload)),
    ).toEqual(["home-a\u0000shared"]);

    // Home A's arrangement: the left rail is hidden, the right one shown.
    await act(async () => {
      await hook.result.current.toggle("left");
    });

    expect(hook.result.current.visibility).toEqual({ leftHidden: true, rightHidden: true });
    expect(writes.filter((call) => (call as { channel: string }).channel === SAVE)).toEqual([
      {
        channel: SAVE,
        payload: {
          rails: { leftHidden: true, rightHidden: true },
          home: "home-a",
          agentId: "shared",
        },
      },
    ]);

    // Home B names the same agent, so only the home half tells the two apart.
    hook.rerender({ agentId: "shared", home: "home-b" });
    await flush();

    expect(hook.result.current.visibility).toEqual({ leftHidden: true, rightHidden: false });
    expect(
      writes
        .filter((call) => (call as { channel: string }).channel === READ)
        .map((call) => pairKey((call as { payload: unknown }).payload)),
    ).toEqual(["home-a\u0000shared", "home-b\u0000shared"]);

    // Back to home A: the arrangement it had is what is shown again, and the
    // switch itself writes nothing over either home's stored value.
    hook.rerender({ agentId: "shared", home: "home-a" });
    await flush();

    expect(hook.result.current.visibility).toEqual({ leftHidden: true, rightHidden: true });
    expect(storedByPair.get("home-b\u0000shared")).toEqual({
      leftHidden: true,
      rightHidden: false,
    });
    expect(hook.result.current.status).toBe("idle");
  });

  it("drops a read reply that lands after the window moved to the other home", async () => {
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    const answers: Record<string, () => Promise<unknown>> = {
      "home-a\u0000shared": () => first.promise,
      "home-b\u0000shared": () => second.promise,
    };
    const wire = fakeBridge({
      [READ]: (payload) => (answers[pairKey(payload)] ?? (() => Promise.resolve({ ok: true })))(),
    });
    const hook = renderHook(
      (props: Scoped) => useRailPreferences(wire.bridge, props.agentId, props.home),
      { initialProps: { agentId: "shared", home: "home-a" } },
    );

    hook.rerender({ agentId: "shared", home: "home-b" });
    second.resolve(stored({ leftHidden: false, rightHidden: false }));
    await flush();

    // The first home's answer arrives after the switch. It belongs to a scope the
    // window no longer shows, so it must not paint the second home's rails.
    first.resolve(stored({ leftHidden: true, rightHidden: true }));
    await flush();

    expect(hook.result.current.visibility).toEqual({ leftHidden: false, rightHidden: false });
    expect(wire.payloads(SAVE)).toEqual([]);
  });

  it("does not report the old home's late save on the new home's rails", async () => {
    const save = deferred<unknown>();
    const wire = fakeBridge({
      [READ]: () => Promise.resolve(stored({ leftHidden: false, rightHidden: true })),
      [SAVE]: () => save.promise,
    });
    const hook = renderHook(
      (props: Scoped) => useRailPreferences(wire.bridge, props.agentId, props.home),
      { initialProps: { agentId: "shared", home: "home-a" } },
    );
    await flush();

    let pending: Promise<boolean> | undefined;
    act(() => {
      pending = hook.result.current.toggle("left");
    });
    expect(hook.result.current.status).toBe("saving");

    hook.rerender({ agentId: "shared", home: "home-b" });
    await flush();

    save.resolve(written(false));
    expect(await pending).toBe(false);

    // The write belonged to home A. Its refusal must not turn home B's fresh read
    // into a failure banner.
    expect(hook.result.current.status).toBe("idle");
  });
});
