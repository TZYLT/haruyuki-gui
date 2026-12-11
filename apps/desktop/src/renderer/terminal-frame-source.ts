/**
 * The renderer's frame source: the bridge channels, adapted to the shape the
 * terminal feed consumes.
 *
 * Why this adapter exists
 *   `packages/ui` may not import the bridge, and the bridge may not import the
 *   terminal layer, so neither can name the other's contract. This is the one file
 *   that knows both: it registers on the deliver channels and hands over the
 *   discriminator and the unvalidated body, which is exactly what
 *   `createTerminalFeed` asks for and nothing more.
 *
 * Why it parses instead of forwarding the raw string
 *   The feed's contract is `{ t, body }`, not a JSON string: parsing belongs to
 *   whoever owns the transport, and `bridge.ts` already parses for its own
 *   purposes. A payload that does not parse is dropped here, because a frame whose
 *   type cannot be read cannot be routed -- and dropping is recorded by the feed,
 *   which counts what it refused.
 *
 * Why the lifecycle is the shell's readiness store and not a bridge callback
 *   The protocol has no "this connection is down" message, and `bridge.ready` is
 *   c2s -- the renderer sends it, it does not receive it. The fact the terminal
 *   layer needs is therefore not a frame at all: it is whether this window is
 *   talking to a running engine, which the shell already computes from the
 *   runtime status and the handshake and publishes as one store. This adapter
 *   reads that store, so a disconnect becomes a `TerminalLifecycleEvent` and
 *   reaches `applyReadiness` through the same reducer as every frame. Without
 *   it the phase machine's `disconnected` arm could only be reached by a test,
 *   and the panel's "the engine disconnected and ended this shell" sentence was
 *   unreachable copy.
 *
 *   The initial state is reported on subscription, not only on change: a panel
 *   that mounts after the engine already went away would otherwise never hear
 *   about the drop that happened before it existed.
 */

import type { TerminalFrame, TerminalFrameSource, TerminalLifecycleEvent } from "@haruyuki/ui";

import { BRIDGE_CHANNEL_NAMES } from "../shared/bridge.js";

/** What a frame looks like on the wire, as much of it as this adapter reads. */
interface Parsed {
  readonly t: string;
  readonly body: unknown;
}

/**
 * Read one delivered payload as a frame.
 *
 * @param payload the raw JSON text
 * @returns the frame, or `null` when it is not one
 */
function readFrame(payload: unknown): TerminalFrame | null {
  if (typeof payload !== "string") return null;

  let parsed: unknown;

  try {
    parsed = JSON.parse(payload);
  } catch {
    return null;
  }

  if (typeof parsed !== "object" || parsed === null) return null;

  const record = parsed as Record<string, unknown>;
  const t = record["t"];

  if (typeof t !== "string" || t === "") return null;

  const frame: Parsed = { t, body: record["body"] };

  return frame;
}

/** The bridge surface this adapter needs, narrowed so a test needs no Electron. */
export interface FrameChannelSurface {
  on(channel: string, listener: (payload: unknown) => void): () => void;
}

/**
 * The readiness surface this adapter reads.
 *
 * Structurally the engine-ready store the shell already publishes, narrowed to the
 * two members the lifecycle needs. Declared here rather than imported because this
 * package may not know the renderer's stores, and because a test can then pass a
 * plain object without importing one.
 */
export interface ReadinessSurface {
  /** Whether the window is talking to a running engine right now. */
  get(): boolean;

  /**
   * Observe changes to that answer.
   *
   * @param listener called after the answer changed
   * @returns a function that unsubscribes
   */
  subscribe(listener: () => void): () => void;
}

/**
 * Build a frame source over the bridge's delivery channels.
 *
 * All three channels are read because the terminal's frames are not guaranteed to
 * arrive on one: `term.output` rides the stream channel, and a control frame such
 * as `terminal_spawned` may be routed by the main process on either. Registering
 * on all three and letting the feed refuse what it does not understand is what
 * keeps this adapter from having to know the routing table.
 *
 * @param bridge the shell bridge's subscription surface
 * @param readiness the shell's engine-ready store, when the host has one
 * @returns the source the feed consumes
 */
export function createBridgeFrameSource(
  bridge: FrameChannelSurface,
  readiness?: ReadinessSurface,
): TerminalFrameSource {
  const source: TerminalFrameSource = {
    subscribe(listener: (frame: TerminalFrame) => void): () => void {
      const channels = [
        BRIDGE_CHANNEL_NAMES.frameDeliver.control,
        BRIDGE_CHANNEL_NAMES.frameDeliver.stream,
        BRIDGE_CHANNEL_NAMES.frameDeliver.bulk,
      ];

      const unsubscribes = channels.map((channel) =>
        bridge.on(channel, (payload: unknown) => {
          const frame = readFrame(payload);

          if (frame !== null) listener(frame);
        }),
      );

      return () => {
        for (const unsubscribe of unsubscribes) unsubscribe();
      };
    },
  };

  // Absent when the host has no readiness store. The feed then has no lifecycle
  // source, which the terminal layer documents as the optional half of the
  // contract: a panel keeps working, it just cannot learn that the engine left.
  if (readiness !== undefined) {
    source.subscribeLifecycle = (
      listener: (event: TerminalLifecycleEvent) => void,
    ): (() => void) => {
      const report = (): void => {
        listener(readiness.get() ? { kind: "ready" } : { kind: "unavailable" });
      };

      report();

      return readiness.subscribe(report);
    };
  }

  return source;
}
