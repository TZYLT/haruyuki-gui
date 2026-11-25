/**
 * The terminal's half of the bridge: the command sender, the frame feed, the
 * router, and the renderer bridge subscriptions that feed them.
 *
 * Why these hops live together
 *   A terminal reaches the engine through one path, and every hop of it has to be
 *   installed before the first render. Keeping the hops in one module is what makes
 *   the path readable in one place; `main.tsx` only has to know that it is
 *   installed, and the page definition never sees a half-wired shell.
 */

import type { LayoutSnapshotBody } from "@haruyuki/protocol";
import {
  connectTerminalFeed,
  createTerminalRouter,
  type CommandSender,
  type TerminalRouter,
  type TerminalSignal,
} from "@haruyuki/ui";

import { BRIDGE_CHANNEL_NAMES } from "../shared/bridge.js";
import { boot, shellBridge } from "./boot.js";
import { createRendererBridge } from "./bridge.js";
import { createCommandClient } from "./command.js";
import { frameRegistry } from "./frame-registry.js";
import { engineReady } from "./runtime-wiring.js";
import { approvals, liveFeed, publishLayout, queueCount, subagents } from "./stores.js";
import { createTerminalCommandSender } from "./terminal-command.js";
import { createBridgeFrameSource } from "./terminal-frame-source.js";
import { terminalNotices } from "./terminal-notices.js";
import { terminalPage, wireTerminalPage } from "./terminal-page.js";

/**
 * The preload surface as an immutable alias.
 *
 * `shellBridge` is an imported binding, and a `!== undefined` check on one is not
 * carried into a nested closure; capturing it here gives the router's callback the
 * same narrowing the entry point had when the value was a module local.
 */
const bridge = shellBridge;

// Notices surface in the panel, one terminal at a time. The two callbacks used to
// be the same `console.info` twice, and only one of them was ever reached: the
// router's `onNotice` fires from `router.notice()`, which nothing calls -- the
// notice arrives on `bridge:stream.terminal.notice` and `createRendererBridge`
// reads it there. So the router keeps a callback that is delivered to the panel,
// and the bridge's callback is the one that renders.
const notices = terminalNotices;

/**
 * The sender used when the preload never loaded.
 *
 * A missing bridge is not "the feature is not implemented"; it is the channel
 * being absent, which is exactly the failure the panel has a sentence for. The
 * other two arms would be lies: `not-implemented` would tell the user to stop
 * trying, and a resolved `sent` would let the panel claim a session it does not
 * have.
 *
 * @param command the command that was attempted
 * @returns the channel-unavailable arm, with the missing name in the detail
 */
async function sendUnavailable(command: {
  readonly name: string;
}): Promise<{ ok: false; reason: "channel-unavailable"; detail: string }> {
  return {
    ok: false,
    reason: "channel-unavailable",
    detail: `the shell bridge is unavailable; ${command.name} was not sent`,
  };
}

/**
 * The command path every page shares.
 *
 * Built once from the preload surface; the panel is handed a sender rather than a
 * client so it keeps having no dependency on the command transport. The fallback
 * only exists for a renderer whose preload failed, which is the same condition
 * that leaves every other bridge subscription empty.
 */
const commandClient = bridge === undefined ? null : createCommandClient(bridge);
const send: CommandSender =
  commandClient === null ? sendUnavailable : createTerminalCommandSender(commandClient);

/**
 * Hand the panel the frames it cannot poll for.
 *
 * Until this existed the panel's subscription had one implementation: the one its
 * test wrote. A terminal therefore reached `running` only in that test, and the
 * comment above the panel's effect -- "engine frames are the only evidence a
 * session exists, so the panel subscribes" -- described a behaviour the shipped
 * code did not have. The chain is now: a deliver channel fires, the adapter reads
 * `{ t, body }`, the feed translates it with `signalFromFrame`, and the panel's own
 * `dispatch` reduces it.
 *
 * The readiness half is not a terminal frame: `bridge.accept` is the shell's own
 * s2c handshake verdict, so `createRendererBridge` observes it and moves the
 * engine-ready store. Frames and readiness reach the panel through one reducer,
 * but they enter through the two doors their sources actually have.
 *
 * @param receive the panel's dispatch, called once per translated signal
 * @returns a function that unsubscribes
 */
function subscribeToFrames(receive: (signal: TerminalSignal) => void): () => void {
  // Absent when the preload failed. The panel then has no frames and stays idle,
  // which is the truth -- the same reason the whole bridge block above is guarded.
  if (bridge === undefined) return () => {};

  const connected = connectTerminalFeed(createBridgeFrameSource(bridge), { receive });

  return () => {
    connected.dispose();
  };
}

/**
 * The router this session's output arrives on, or `null` when the preload failed.
 *
 * Module scope rather than inside the block below because the panel needs it as a
 * prop, and the panel is a component: passing it down from a block-scoped local
 * would make the sink's registration depend on render order. `null` rather than
 * `undefined` so the panel's `router` prop stays a value a host may omit.
 */
const terminalRouter: TerminalRouter | null =
  bridge === undefined
    ? null
    : createTerminalRouter({
        ack: (ack) => {
          void bridge
            .invoke(BRIDGE_CHANNEL_NAMES.terminalAck, ack)
            .catch((error: unknown) => console.error("terminal ack failed", error));
        },
        // Kept because the router calls it whenever a slice is dropped for a terminal
        // that has no sink. Forwarding it to the same notice surface means a future
        // producer of this callback needs no second wiring; today nothing calls
        // `router.notice()`, so this arm is a seam rather than a live path.
        onNotice: (notice) => notices.publish(notice),
      });

if (bridge !== undefined && terminalRouter !== null) {
  createRendererBridge({
    bridge: bridge,
    boot: boot.bridge,
    terminal: terminalRouter,
    onNotice: (notice) => notices.publish(notice),
    onReadyError: (error) => console.error("bridge ready failed", error),
    onAccepted: () => engineReady.setBridgeAccepted(),
    // The live half. Without this the frames were parsed and dropped into
    // `onContentUpdate?.(undefined)`: the page showed an answer that stopped
    // mid-sentence, which is the one failure this frame type exists to prevent.
    onContentUpdate: (body) => liveFeed.apply(body),
    // The answers to the session requests submitted below: the guard is what
    // tells one selector's frames from another's, and reading it here is what
    // keeps the page from having to know the frame vocabulary. Two selectors
    // arrive here, so each store keeps the frames it asked for.
    onSessionView: (payload) => {
      approvals.receive(payload);
      queueCount.receive(payload);
      // A `session.result` rather than a `session.view`: the subagent reading is
      // pulled (see `subagents.ts`), and this is the arm its answers arrive on.
      subagents.receive(payload);
    },
    onLayoutSnapshot: (body: LayoutSnapshotBody) => {
      const doc = body.items[0];

      if (doc !== undefined) publishLayout(doc, body.revision);
    },
  });
}

// Every terminal tab reads the same transport. Installed before the first render
// so the page definition never sees a half-wired shell.
wireTerminalPage({
  send,
  router: terminalRouter,
  subscribe: subscribeToFrames,
  isReady: engineReady.get,
  subscribeReady: engineReady.subscribe,
});

frameRegistry.register(terminalPage);
