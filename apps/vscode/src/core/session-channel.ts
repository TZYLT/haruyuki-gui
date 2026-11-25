/**
 * The core child's session channel: one store, fed by the merger and read by the
 * panel.
 *
 * Why the store lives here
 *   A session store is domain state -- agents, conversations, turns, blocks,
 *   badges -- folded from merged engine changes. The renderer may read it but
 *   must not hold it: a webview reload would reset every fold, and two panels
 *   would answer differently about one engine. This process is the only one that
 *   sees the changes, so it is the only one that can own the fold.
 *
 * Why this file is thin
 *   Everything the channel does -- which request starts a subscription, which
 *   selector is pushed, when an answer is too large for the control channel --
 *   is the shared wiring's, and both shells run that same code. What is left
 *   here is the two things that are this shell's: where a store's frames leave
 *   this process, and which sequencer numbers them.
 *
 * Why the frames are numbered here
 *   The wiring builds a frame with `seq: 0` because the number belongs to the one
 *   issuer, and the issuer is per shell. This shell's is `nextSeq`, the same one
 *   `bridge.ready` takes a number from, so a panel sees one increasing sequence
 *   across every control frame rather than one per producer.
 */

import {
  createBurstScheduler,
  createSessionStore,
  createSessionWiring,
  nextSeq,
  type MergerChange,
  type SessionFrameSink,
  type SessionWiring,
  type WithheldPush,
} from "@haruyuki/core";
import type { ApprovalEntity, Frame, FrameChannel } from "@haruyuki/protocol";

/** Where one assembled frame goes on its way to the extension host. */
export type SessionFrameEmit = (channel: FrameChannel, frame: Frame) => void;

/** What the core child keeps for one process lifetime. */
export interface SessionChannel {
  /**
   * Offer one panel request to the store.
   *
   * @param payload the renderer's JSON text, unparsed
   * @returns whether this channel owned the frame
   */
  onControlFrame(payload: string): boolean;
  /** Feed one merged change into the store. */
  onMergerChange(change: MergerChange): void;
  /**
   * The requests the engine is waiting for an answer on.
   *
   * The panel's live content path needs this to know which tool calls are really
   * waiting: every call is projected as an approval request whether or not anybody
   * will be asked, so the message type cannot say it. Same reason and same shape as
   * the desktop shell's accessor.
   *
   * @returns the waiting entities
   */
  pendingApprovals(): readonly ApprovalEntity[];
  /**
   * The pushes withheld for exceeding the control channel's ceiling, by selector.
   *
   * Diagnostic only: nothing draws it, and no counter was added for it. It is
   * exposed so a shell that wants to log the condition can, without this module
   * growing a second reason to exist.
   */
  withheldPushes(): readonly WithheldPush[];
  /** Release every subscription this channel holds. Idempotent. */
  dispose(): void;
}

/** What {@link createSessionChannel} is built from. */
export interface SessionChannelOptions {
  /**
   * Send one frame out of this process.
   *
   * Injected rather than reached for because the route already exists -- the
   * same outlet every other frame leaves through -- and this module has no
   * business building a second one.
   */
  readonly emit: SessionFrameEmit;
}

/**
 * Build the session channel for one core child.
 *
 * The store is created once per process: it outlives the engine that fed it, so
 * a rebuilt engine does not erase what the panel is showing. The burst scheduler
 * is what keeps a fast producer from costing one frame per change -- the
 * windowing rule lives in the scheduler, so it is passed in rather than
 * defaulted inside the store, and a test can drive the clock.
 *
 * @param options the frame route out of this process
 * @returns the channel the message loop and the merger feed
 */
export function createSessionChannel(options: SessionChannelOptions): SessionChannel {
  const store = createSessionStore({ ...createBurstScheduler() });

  /**
   * The wiring's sink: number the frame, then send it the way every frame goes.
   *
   * The spread is what keeps this a numbering step and nothing else -- the
   * envelope, the body and the correlation id are the wiring's, and only `seq`
   * is supplied here.
   */
  const send: SessionFrameSink = (frame: Frame): void => {
    options.emit(frame.ch, { ...frame, seq: nextSeq() });
  };

  const wiring: SessionWiring = createSessionWiring({ store, send });

  return {
    onControlFrame: wiring.onControlFrame,
    onMergerChange: wiring.onMergerChange,
    pendingApprovals: wiring.pendingApprovals,
    withheldPushes: wiring.withheldPushes,
    dispose: wiring.dispose,
  };
}
