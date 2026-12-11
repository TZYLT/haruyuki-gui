/**
 * The one command lifecycle every page-facing request in this process shares.
 *
 * Building it here rather than in the composition root keeps two rules in one
 * place: the authorisation it is handed needs the pane claims and the ledger,
 * and its frame consumer is the single point at which the session store, the
 * settings page's listeners and the live content path all see the same change in
 * the same order.
 *
 * The context bookkeeping is wrapped on after the lifecycle is built, so a
 * caller receives the very answer the lifecycle produced and the ceiling a start
 * stated is filed beside it.
 */

import type { IpcMain } from "electron";
import type { CommandLifecycle } from "../command/lifecycle.js";
import { createCommandLifecycle } from "../command/lifecycle.js";
import { createSettingsCapabilityGuard } from "../command/settings-capabilities.js";
import type { BridgeWiring } from "../bridge/wire.js";
import { createPaneReloadPolicy, currentShellConversation } from "../runtime/conversation.js";
import { bumpSettingsGeneration } from "../runtime/settings-actions-ipc.js";
import { isTurnEnd } from "./command-port.js";
import type { LogSink } from "./context-writes.js";
import { withContextWrites } from "./context-writes.js";
import type { ChannelDisposers } from "./disposers.js";
import type { ShellSessionAssembly } from "./session-assembly.js";

/** What the lifecycle is built over. */
export interface ShellLifecycleOptions {
  readonly ipc: IpcMain;
  readonly host: BridgeWiring;
  readonly log: LogSink;
  readonly assembly: ShellSessionAssembly;
  readonly disposers: ChannelDisposers;
}

/** The command path the shell's routes are built over. */
export interface ShellCommandPath {
  /** The lifecycle with the context bookkeeping wrapped on. */
  readonly command: CommandLifecycle;
  /**
   * The lifecycle itself.
   *
   * Two registrars were built straight over it, before the bookkeeping wrapper
   * existed, so they keep receiving it rather than the wrapper.
   */
  readonly lifecycle: CommandLifecycle;
}

/**
 * Build the command lifecycle over the assembled session half.
 *
 * The lifecycle is also the shell's only guaranteed teardown call, so the
 * session's subscriptions and every channel disposer are released from its
 * `onDispose`. The routes registered after it are read through the cells in
 * `disposers`, which is why the two are handed in together.
 *
 * @param options the IPC surface, the host, the session assembly and the disposers
 * @returns the lifecycle and the wrapped command path
 */
export function createShellCommandLifecycle(options: ShellLifecycleOptions): ShellCommandPath {
  const { store, session, bindings, ledger, content, turnRefresh, commandCell, settingsChangeHub } =
    options.assembly;
  const { disposers } = options;

  const lifecycle = createCommandLifecycle({
    ipc: options.ipc,
    send: options.host.send,
    log: options.log,
    // The reload authorisation. Injected here rather than decided in the command
    // layer because the rule needs two things this assembly owns: the pane claims,
    // and the runtime's own pair. The command layer keeps its envelope; this
    // module is the one place that knows what a pane is.
    authorize: createSettingsCapabilityGuard(
      createPaneReloadPolicy({
        bindings,
        ledger,
        availabilityOf: (agentId) => session.availabilityOf(agentId),
        log: options.log,
      }),
    ),
    onMergerChange: (change) => {
      session.onMergerChange(change);

      // The settings page's window onto merged changes, fed from this same
      // callback rather than a second subscription.
      settingsChangeHub.notify(change);

      // The one place that knows which calls are really waiting. Every tool call is
      // projected as an approval request whether or not anybody will be asked, so
      // the message type cannot say it; the engine's pending list can, and it
      // changes on these same frames.
      const waiting: string[] = [];

      for (const entity of session.pendingApprovals()) {
        if (entity.toolCallId !== null) waiting.push(entity.toolCallId);
      }

      content.applyPendingApprovals(waiting);

      // A turn ending is the first moment the ledger roll-up can have moved, so
      // this is the one refresh per turn -- issued now and once more after a
      // short grace, because the engine files the row at about the same instant
      // it publishes this frame and the immediate read can otherwise keep the
      // previous aggregate. The scheduler replaces a pending follow-up rather
      // than stacking one. The aggregate is per agent and this process serves one
      // window, so the window's agent is the one to ask; an agent with no held
      // conversation is no request at all.
      if (isTurnEnd(change)) {
        const agentId = currentShellConversation()?.agentId ?? null;

        if (agentId !== null) turnRefresh.afterTurn(agentId);
      }
    },
    onContentChange: content.ingest,
    // A new engine is taking over: the previous round's advertisement is invalid
    // from this point, even if the previous engine died without saying so.
    onHostBegin: () => {
      // A settings reading from the previous engine is not a fact about this one.
      // Bump before the new service exists so an in-flight page request cannot
      // confirm a write against the engine that just ended.
      bumpSettingsGeneration();
      session.beginEngineRound();

      // A pane that is still open is still a pane this shell serves: the new engine
      // has published nothing yet, so the pairs those panes hold are asked for
      // again. Reading them from the registry is what keeps this to panes that are
      // actually open -- a closed pane is not interest, and its pair is not asked.
      session.reprime(bindings.pairs());
    },
    // The engine is usable again inside the same host. Nothing about a pane moved,
    // so no claim will arrive to announce its interest: the pairs those panes hold
    // are asked for again, which is how a reading that was given up on after a long
    // outage becomes available without a new window or a new engine host.
    onEngineReady: () => {
      // Coming back from an outage is a new connection boundary even though the
      // host object is the same. The page has to re-read rather than confirm a
      // write from the connection that was lost.
      bumpSettingsGeneration();
      session.reprime(bindings.pairs());
    },
    // The engine stopped being usable. Both reports land on the same idempotent
    // gate in the session adapter, so an engine that closes and is then replaced
    // costs one withdrawal rather than two.
    onEngineGone: (reason) => {
      // The connection behind every settings reading just ended. Refusing a
      // request stamped with the previous generation is the only way a write is
      // not confirmed against an engine that can no longer answer.
      bumpSettingsGeneration();
      session.withdrawReload(reason);
      // A pair verified against the engine that just ended is not a fact about
      // the next one: the claim would let a pane address a conversation the new
      // engine may not hold at all.
      bindings.revokeAll(reason);
    },
    // One agent's socket ended while the engine is still up. Only that agent's
    // advertisement is withdrawn: rebasing here would claim every other runtime's
    // answer is stale too, and a second publication would follow for a value that
    // had not moved.
    onAgentClosed: (event) => {
      // One member rather than two calls, because the order is the rule: the
      // advertisement is withdrawn before anything asks the runtime again. The panes
      // are read from the registry -- they are the ones that did not move, which is
      // exactly why no claim will arrive to ask on their behalf.
      session.agentLinkClosed(event.agentId, {
        requested: event.requested,
        pairs: bindings.pairs(),
      });
    },
    // Off unless asked for: the raw stream is thousands of lines, and the only
    // question it answers is whether a message's text was ever sent at all.
    logRawFrames: process.env["HARUYUKI_LOG_RAW_FRAMES"] === "1",
    // The command lifecycle is the shell's only guaranteed teardown call, so the
    // session's subscriptions are released from there. The alternative is another
    // call in the composition root, which is the file this assembly keeps small.
    //
    // The route registrars go first, because they write into the session; the IPC
    // channels go after it, because a channel that outlived its store would
    // answer from a snapshot nothing feeds any more.
    onDispose: () => {
      disposers.disposeRoutes();
      session.dispose();
      turnRefresh.dispose();
      ledger.dispose();
      disposers.disposeChannels();
    },
  });

  const command = withContextWrites(lifecycle, store, options.log);

  // The cell every route reads its command client through. Filled here, and only
  // here, so there is one dispatcher for the whole shell.
  commandCell.current = (call) => command.invoke(call);

  return { command, lifecycle };
}
