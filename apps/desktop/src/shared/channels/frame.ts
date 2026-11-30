/**
 * The frame half of the bridge contract: the three frame channels, the global
 * the bridge is exposed under, the protocol version, and the window-wide routes.
 *
 * Declared in its own file so the allowlist can be assembled from domain
 * declarations rather than restated. Nothing here imports `electron`: a
 * sandboxed preload can only `require` a handful of modules.
 */

/**
 * The three channels of the render bridge, prefixed.
 *
 * Frozen, and frozen in the frame corpus too: `packages/core`'s
 * fixture parser accepts exactly `control`, `stream` and `bulk` as a frame's
 * `ch`. Two spellings of the same three channels would be a naming split the
 * allowlist could not see.
 */
export const BRIDGE_CHANNELS = {
  control: "bridge:control",
  stream: "bridge:stream",
  bulk: "bridge:bulk",
} as const;

/** A prefixed channel name, e.g. `bridge:control`. */
export type BridgeChannel = (typeof BRIDGE_CHANNELS)[keyof typeof BRIDGE_CHANNELS];

/** A short channel id: the keys of {@link BRIDGE_CHANNELS}, without the prefix. */
export type BridgeChannelName = keyof typeof BRIDGE_CHANNELS;

/**
 * The global the bridge is exposed under, so the renderer calls
 * `window.haruyuki.invoke(...)` (requirement doc 23 section 4.2).
 *
 * Frozen with the three members. A renamed global is a breaking change for every
 * renderer module at once, and the break is a `undefined is not an object` deep
 * inside a component rather than anything that names the bridge.
 */
export const BRIDGE_GLOBAL_NAME = "haruyuki" as const;

/**
 * The bridge protocol version this shell speaks.
 *
 * The frame layer's handshake compares `bridgeVersion` with exact equality and
 * never parses it. The value is kept here, next to the channel names, so the
 * core's sender and the renderer's ready frame cannot drift apart: a mismatch is
 * the one failure the handshake reports as `BRIDGE_VERSION_MISMATCH`.
 *
 * The frame layer exports no authoritative constant yet; when it does, this is
 * the one line to change. Until then `"1"` matches `FRAME_PROTOCOL_VERSION` and
 * the frame fixture header.
 */
export const BRIDGE_VERSION = "1" as const;

/**
 * The frame routes, the layout pair, the terminal pair and the two window-wide
 * routes (ping and the command entry).
 *
 * These are the channels the shell needs before any feature does: a frame that
 * arrives, the layout document that says where it is drawn, and the command call
 * whose reply a pane is waiting on. They are named here rather than in the file
 * that carries the payloads because the allowlist has to see them all, and one
 * declaration per channel is the only way that list cannot drift.
 */
export const FRAME_CHANNEL_NAMES = Object.freeze({
  frameSubmit: "bridge:control.frame.submit",
  frameDeliver: Object.freeze({
    control: "bridge:control.frame.deliver",
    stream: "bridge:stream.frame.deliver",
    bulk: "bridge:bulk.frame.deliver",
  }),
  layoutSave: "bridge:control.layout.save",
  layoutState: "bridge:control.layout.state",
  terminalAck: "bridge:stream.terminal.ack",
  terminalNotice: "bridge:stream.terminal.notice",
  appPing: "bridge:control.app.ping",
  commandInvoke: "bridge:control.command.invoke",
} as const);

/**
 * The envelope field a pane-bound reload travels in.
 *
 * Declared here because two processes need the same string: the renderer writes it
 * and the main process reads it, and a second spelling would be a reload that
 * never arrives. It is not part of the command call -- the call keeps its public
 * shape -- so it lives beside the channel names rather than in the command layer.
 *
 * The renderer cannot build the call itself: it may value-import nothing from the
 * command package, so it states the claim it holds and the main process builds the
 * call from the binding it verified.
 */
export const RELOAD_ENVELOPE_FIELD = "desktopReload" as const;

/**
 * The channel a dropped file is reported on.
 *
 * Declared here rather than in `preload/drop.ts` because two sides need the same
 * string -- the preload sends it and the main process registers a handler for it --
 * and a second spelling would be a channel that never receives anything.
 */
export const DROPPED_FILES_CHANNEL = "bridge:control.resource.dropped" as const;

/**
 * What a drop reports.
 *
 * `path` is absent rather than empty for an entry the preload could not locate: one
 * shape to handle instead of two spellings of "no path".
 */
export interface DroppedFileReport {
  readonly entries: readonly { name: string; path?: string }[];
}
