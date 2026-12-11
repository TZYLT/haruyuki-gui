/**
 * The session half of the shell: one store, one content path, one set of claims.
 *
 * None of this can be built by the composition root itself. The store needs the
 * bridge sink, the control-frame consumer has to be reachable from the submit
 * path, and the claims have to exist before the command lifecycle's
 * authorisation hook reads them. Assembling them in one place keeps that order
 * in one file instead of spread across the root.
 *
 * The three cells returned beside the handles are not convenience: the store
 * hands its advertisement and usage contacts out while it is still being built,
 * and the command client is built after everything that reads it, so each
 * reader holds the cell rather than a copy.
 */

import { isReservedConversationCommandName } from "@haruyuki/ui/commands/catalog";
import type {
  MergerChange,
  ModCatalog,
  ReloadAdvertisement,
  SessionSettingsChanges,
  UsageAggregateContact,
} from "@haruyuki/core";
import { createBurstScheduler, createSessionStore } from "@haruyuki/core";
import type { SessionStore } from "@haruyuki/protocol";

import type { BridgeWiring } from "../bridge/wire.js";
import type { DesktopSessionWiring } from "../session/wiring.js";
import { createSessionWiring } from "../session/wiring.js";
import type { ContentStream } from "../runtime/content-stream.js";
import { createContentStream } from "../runtime/content-stream.js";
import type { CurrentConversation } from "../runtime/current-conversation.js";
import { createCurrentConversation } from "../runtime/current-conversation.js";
import type {
  ConversationCommandInvoker,
  PaneBindingRegistry,
  SenderLedger,
} from "../runtime/conversation.js";
import { createPaneBindingRegistry, createSenderLedger } from "../runtime/conversation.js";
import { installConversationListStore } from "../runtime/page-channels.js";
import { queueDeparturesFrame } from "../runtime/queue-departures.js";
import { COMMAND_UNAVAILABLE } from "../command/lifecycle.js";
import type { TurnEndRefresh } from "../usage/turn-refresh.js";
import { createTurnEndRefresh } from "../usage/turn-refresh.js";
import { callOf, resultOf } from "./command-port.js";

/**
 * The late-bound command client, filled once the lifecycle that owns it exists.
 *
 * Every reader is a callback that runs long after this assembly returns: a pane
 * claim arrives over IPC, a usage read happens on a page's request, and the
 * reload verifier is asked when a claim is checked. A cell is what lets them all
 * be built before the client is.
 */
export interface CommandInvokerCell {
  current: ConversationCommandInvoker | null;
}

/**
 * The settings page's window onto merged changes.
 *
 * One hub rather than a second subscription to the command service: the command
 * lifecycle already owns the stream, so every consumer is fed from the same
 * callback and two pages cannot see two different orders of the same frames.
 */
export interface SettingsChangeHub {
  readonly changes: SessionSettingsChanges;
  /**
   * Feed one merged change to every settings listener.
   *
   * A listener that throws is one page's bug; the live session still has to
   * receive the frame and the stream must keep flowing, so the failure is
   * reported and the next listener still runs.
   *
   * @param change one merged change
   */
  notify(change: MergerChange): void;
}

/** Everything the session half of the shell owns. */
export interface ShellSessionAssembly {
  readonly store: SessionStore;
  readonly session: DesktopSessionWiring;
  readonly conversation: CurrentConversation;
  readonly content: ContentStream;
  readonly bindings: PaneBindingRegistry;
  readonly ledger: SenderLedger;
  readonly settingsChangeHub: SettingsChangeHub;
  readonly turnRefresh: TurnEndRefresh;
  readonly commandCell: CommandInvokerCell;
  readonly advertisementCell: { current: ReloadAdvertisement | null };
  readonly usageCell: { current: UsageAggregateContact | null };
  /** The catalog the engine last declared, as the command routes read it. */
  modCatalog: () => ModCatalog | null;
}

/** The host half and the sinks this assembly is built over. */
export interface ShellSessionAssemblyOptions {
  readonly host: BridgeWiring;
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
}

/**
 * Build the store, the session wiring, the live content path and the claims.
 *
 * @param options the bridge host and the diagnostic sink
 * @returns the assembled handles, all of them usable immediately
 */
export function assembleShellSession(options: ShellSessionAssemblyOptions): ShellSessionAssembly {
  // The cells the store hands its contacts into, read lazily by the readers
  // around it. Declared before the store because the store's own construction
  // calls the hooks that fill them.
  const advertisementCell: { current: ReloadAdvertisement | null } = { current: null };
  const usageCell: { current: UsageAggregateContact | null } = { current: null };
  const commandCell: CommandInvokerCell = { current: null };

  let modCatalog: ModCatalog | null = null;

  // One store for the app, not one per engine: it outlives the engine that fed
  // it, and the change consumer the lifecycle owns is what keeps it fed across a
  // rebuild.
  //
  // The burst scheduler is what keeps a fast producer from costing a frame per
  // change: without it the store answers every change synchronously, so the
  // windowing rule would exist only in its own tests while the shipped shell
  // pushed at event rate. It is passed here rather than defaulted inside the
  // store so the store stays free of host timers and a test can drive the clock.
  //
  // The store is named rather than inlined because one more writer needs it: a
  // successful runtime start states the conversation's context ceiling, and the
  // store's `setContextLimit` is the one place a denominator is filed.
  const store = createSessionStore({
    ...createBurstScheduler(),
    isReservedCommandName: isReservedConversationCommandName,
    onModCatalog: (catalog) => {
      modCatalog = catalog;
    },
    // The contact is kept in a cell rather than captured here because the store
    // hands it out while it is being built, and the adapter around it does not
    // exist yet. Reading it lazily also means the adapter cannot hold a copy
    // that stops being the one the store publishes through.
    onReloadAdvertisement: (advertisement) => {
      advertisementCell.current = advertisement;
    },
    // The engine's usage aggregate: one held answer per agent, three states.
    // The port is late-bound because the store exists before any channel does.
    usagePort: {
      send: async (request) => {
        try {
          const answer =
            commandCell.current?.(callOf(request)) ?? Promise.resolve(COMMAND_UNAVAILABLE);

          return resultOf(await answer);
        } catch {
          return {
            ok: false,
            error: {
              code: "SEND_FAILED",
              detail: "the command path threw instead of answering",
            },
          };
        }
      },
    },
    onUsageAggregate: (usage) => {
      usageCell.current = usage;
    },
    // The queue's departures: the engine's own reason a parked row left. The store
    // has no snapshot slot for a transition, so it reports the reading here and the
    // shell forwards it on the frame path the renderer already listens to. A frame
    // that cannot be sent costs the reason, not the removal.
    onQueueDepartures: (reading) => {
      try {
        options.host.send(queueDeparturesFrame(reading));
      } catch {
        options.log("QUEUE_DEPARTURES_FORWARD_FAILED", {});
      }
    },
  });

  // One read per turn end, plus one follow-up after the engine has had time to
  // file the ledger row. The follow-up is not a poll: the engine writes the row
  // at about the same instant it publishes the turn-end frame, so the immediate
  // read can win that race and hold the previous aggregate -- which is exactly
  // what a live window showed -- while a manual refresh a moment later answered
  // with the new totals.
  const turnRefresh = createTurnEndRefresh({
    refresh: (agentId) => usageCell.current?.refresh(agentId) ?? Promise.resolve(),
    log: options.log,
  });

  const session = createSessionWiring({
    store,
    send: options.host.send,
    log: options.log,
    reloadAdvertisement: () => advertisementCell.current,
    // The same command client every other page-facing request goes through, so the
    // device state this asks for arrives on the connection that pane is bound to.
    // A cell for the same reason the verifier uses one: the lifecycle that owns the
    // client is built after this assembly, and a claim arrives long after both exist.
    reloadInvoke: (call) => commandCell.current?.(call) ?? Promise.resolve(COMMAND_UNAVAILABLE),
  });

  // The listing handler files the rows it fetches into this store, so the snapshot
  // holds the conversation entities a page's context view reads. The installer is
  // a call rather than a parameter on that registrar because its one call site is
  // the runtime shell, which is already at its size limit and cannot grow a
  // dependency.
  installConversationListStore(store);

  // The bridge's consume hook is installed after registration on purpose: the
  // hook reads a mutable cell there, so a consumer built once the store exists
  // still takes its frames, and no handler is ever re-registered.
  options.host.setControlFrameHook(session.onControlFrame);

  // The conversation the live page shows, and the content stream that feeds it.
  // Both are built before the command lifecycle because that lifecycle forwards
  // the stream's consumer into whatever service it builds next.
  const conversation = createCurrentConversation();
  const content = createContentStream({
    scopeLegacyDefault: true,
    send: options.host.send,
    log: options.log,
  });

  // The pane claims. Built before the command lifecycle because that lifecycle's
  // authorisation hook is what reads them: a claim verified by one engine is not
  // a claim about the next one, so the registry is told when the engine changes.
  const bindings = createPaneBindingRegistry({
    invoke: (call) => commandCell.current?.(call) ?? Promise.resolve(COMMAND_UNAVAILABLE),
    log: options.log,
  });

  // The window each claim belongs to, and the document generation it was made
  // in. Built beside the registry because the two answer one question together:
  // a token is never resolved without the sender it was issued to.
  const ledger = createSenderLedger({
    onLost: (senderKey) => {
      bindings.releaseSender(senderKey);
    },
    log: options.log,
  });

  const settingsListeners = new Set<(change: MergerChange) => void>();

  const settingsChangeHub: SettingsChangeHub = {
    changes: {
      subscribe(callback) {
        settingsListeners.add(callback);

        let subscribed = true;

        return () => {
          if (!subscribed) return;

          subscribed = false;
          settingsListeners.delete(callback);
        };
      },
    },
    notify(change: MergerChange): void {
      for (const listener of settingsListeners) {
        try {
          listener(change);
        } catch (error: unknown) {
          options.log("settings.change-consumer.failed", {
            detail: error instanceof Error ? error.message : String(error),
          });
        }
      }
    },
  };

  return {
    store,
    session,
    conversation,
    content,
    bindings,
    ledger,
    settingsChangeHub,
    turnRefresh,
    commandCell,
    advertisementCell,
    usageCell,
    modCatalog: () => modCatalog,
  };
}
