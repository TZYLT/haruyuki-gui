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
  type ModCatalog,
  type ReloadAdvertisement,
  type ReloadAvailability,
  type SessionFrameSink,
  type SessionWiring,
  type UsageAggregateContact,
  type UsageAggregatePorts,
  type WithheldPush,
} from "@haruyuki/core";
import type { ApprovalEntity, ContextView, Frame, FrameChannel } from "@haruyuki/protocol";

import { installCatalogWindowStore } from "./catalog-window.js";
import { queueDeparturesFrame } from "./queue-departures-frame.js";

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
   * Whether one agent's runtime currently advertises the reload command.
   *
   * The command gate reads this at execution time, so a page cannot run a command
   * the connection has not advertised, and a page that asks after a reconnect is
   * answered by the current connection rather than by a remembered one.
   *
   * @param agentId the agent whose runtime would run it
   * @returns the three-state answer; `unknown` when nothing was advertised yet
   */
  reloadAvailabilityOf(agentId: string): ReloadAvailability;
  /**
   * The agent the session files one conversation under, when it knows it.
   *
   * `null` means the session has not learned this conversation yet, which is not
   * the same as "it belongs to nobody": the command gate uses the difference to
   * refuse a mismatched pair without refusing a conversation it simply has not
   * seen.
   *
   * @param conversationId the conversation to look up
   * @returns the owner id, or `null` when the conversation is unknown
   */
  conversationAgentOf(conversationId: string): string | null;
  /**
   * Withdraw one agent's answer: its connection ended.
   *
   * The store publishes the movement immediately, through the same publication
   * path every other change takes; the frame itself leaves on the burst window,
   * like every other push on this channel.
   *
   * @param agentId the agent whose socket ended
   */
  withdrawReload(agentId: string): void;
  /**
   * Withdraw every answer and start a new generation: the engine is gone.
   *
   * Every live subscription is re-answered carrying the new epoch, so a page
   * drops what it was showing before a fresh frame confirms it.
   */
  rebase(): void;
  /**
   * The pushes withheld for exceeding the control channel's ceiling, by selector.
   *
   * Diagnostic only: nothing draws it, and no counter was added for it. It is
   * exposed so a shell that wants to log the condition can, without this module
   * growing a second reason to exist.
   */
  withheldPushes(): readonly WithheldPush[];
  /**
   * File one layer of a conversation's context ceiling.
   *
   * The caller is the composition root, between a `runtime_start` reply and the
   * store the wiring reads: the reply states the ceiling, the shared reading
   * turns it into writes, and this is the one writing entry a denominator has.
   * The store owns the three-layer fallback and the clamp recognition, so a
   * caller that resolved a ceiling itself would be a second rule.
   *
   * The bound pair is passed with every write: two agents' primary conversations
   * share the id `default`, and a ceiling filed by id alone would answer for the
   * other agent's row. A caller that omits the owner keeps the old id-only call,
   * which the store answers only for a conversation id that names one agent.
   *
   * @param conversationId the conversation the answer is about
   * @param limit the ceiling this layer states, or `null` to clear it
   * @param source which layer said it
   * @param agentId the agent the answer was read for, when the caller proved one
   */
  setContextLimit(
    conversationId: string,
    limit: number | null,
    source: ContextView["source"],
    agentId?: string,
  ): void;
  /**
   * File one page of conversation rows.
   *
   * The store's own write path is what files each row's stated ceiling, so this
   * is also how the conversation override layer learns its value: the row carries
   * `context_window_limit` when the conversation was created with one.
   *
   * @param rows one page of raw engine rows, unprojected
   * @param hasMore whether the caller knows of more rows behind this page
   */
  ingestConversations(rows: readonly Readonly<Record<string, unknown>>[], hasMore: boolean): void;
  /**
   * Whether the store already holds one conversation as an entity.
   *
   * Asked before a start answer files a row of its own: the page reads a
   * conversation's figures off the entity, so a ceiling with no entity would be
   * stored and never drawn -- but a row already listed carries an activity time
   * the answer cannot supply, and replacing it would erase that.
   *
   * @param conversationId the conversation to look up
   * @returns whether the store holds it
   */
  holdsConversation(conversationId: string): boolean;
  /**
   * The usage aggregate's contact, when this build carries its command port.
   *
   * `null` means the store was built without a port (a build or a test that
   * never wired one), which is not the same as "no reading for this agent":
   * the contact's own three states answer that question.
   *
   * @returns the contact, or `null`
   */
  usage(): UsageAggregateContact | null;
  /**
   * The mod catalog this store folded, or `null` before the store was built.
   *
   * The child's mod command route reads declarations and the connection
   * generation through this one object: a copy folded anywhere else would answer
   * "may this run" against a different generation than the page was shown.
   *
   * @returns the catalog, or `null`
   */
  modCatalog(): ModCatalog | null;
  /** Release every subscription this channel holds. Idempotent. */
  dispose(): void;
}

/** What {@link createSessionChannel} is built from. */
/**
 * One verified statement of interest: an agent, and the conversation its host
 * says that agent is showing.
 *
 * `conversationId` is `null` when the subscription named none. The interest is
 * still worth having -- the agent's channel should open so advertisements can
 * arrive -- but a sync cannot be scoped without a conversation, and this side
 * never invents one.
 */
export interface ReloadInterest {
  /**
   * The subscription this interest belongs to.
   *
   * The pair alone cannot be released: two documents of one conversation are two
   * subscriptions of one pair, and closing one must not stop the other. This is
   * the id the store already uses per subscription, so an unsubscribe names
   * exactly one of them.
   */
  readonly instanceId: string;
  readonly agentId: string;
  readonly conversationId: string | null;
}

export interface SessionChannelOptions {
  /**
   * Send one frame out of this process.
   *
   * Injected rather than reached for because the route already exists -- the
   * same outlet every other frame leaves through -- and this module has no
   * business building a second one.
   */
  readonly emit: SessionFrameEmit;
  /**
   * Report that a panel asked about one agent's advertisement.
   *
   * A subscription is the page saying "this is the runtime I am showing", and the
   * agent's channel has to be open for the engine to advertise anything at all on
   * it. The composition root opens it here, so the first advertisement arrives
   * because the page subscribed - never because somebody clicked reload.
   *
   * The pair, not just the agent: the sync that asks the engine for its first
   * device status is scoped to one conversation, and a scope assembled here from
   * anything but the subscription the host vouched for would be a target the page
   * could choose.
   */
  readonly onAgentInterest?: (interest: ReloadInterest) => void;

  /**
   * Tell the composition root that one subscription is gone.
   *
   * Called for the same selector and the same instance id an interest was
   * reported under. Releasing an interest stops the background work it caused --
   * opening a channel, asking for a device status, retrying -- and does nothing
   * to what a live socket already reported: the last document leaving a
   * conversation must not turn its advertisement back into `unknown`.
   */
  readonly onAgentUninterest?: (instanceId: string) => void;

  /**
   * The command port the usage aggregate reads through, when this build has one.
   *
   * Late-bound like the reload invoke: the store is built before any engine
   * exists, and the port resolves the current command service when it is
   * called. Absent leaves the store without a usage contact, so a page that asks
   * is told the reading is unavailable rather than being handed a zero.
   */
  readonly usagePort?: UsageAggregatePorts;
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
  /**
   * The advertisement contact, handed out once when the store is built.
   *
   * A cell rather than a value: the store constructs the contact and hands it to
   * this option during construction, so there is no moment at which a caller
   * could read the field before it is filled.
   */
  let advert: ReloadAdvertisement | null = null;

  /**
   * The usage aggregate contact, handed out once when the store is built.
   *
   * The same cell rule as the advertisement: the store fills it during
   * construction, and a caller reads it long after. It is `null` when this
   * build supplied no command port.
   */
  let usageContact: UsageAggregateContact | null = null;

  /**
   * The mod catalog, handed out once when the store is built.
   *
   * The store creates it with the device projector and files a weak cell of its
   * own; this is the same cell rule as the advertisement contact, so no caller
   * can read it before construction fills it.
   */
  let mods: ModCatalog | null = null;

  const store = createSessionStore({
    ...createBurstScheduler(),
    onReloadAdvertisement: (contact) => {
      advert = contact;
    },
    // The reason a queued row left is a transition, and the snapshot's queue
    // entity only ever holds what is still waiting. The store reports the reading
    // here and this process forwards it as one control frame, so the panel can
    // draw a removal outcome with the engine's own word for why rather than its
    // neutral sentence. The frame carries zeros for its revision and epoch: it is
    // not a selector answer and must not be compared as one.
    onQueueDepartures: (reading) => {
      try {
        options.emit("control", { ...queueDeparturesFrame(reading), seq: nextSeq() });
      } catch {
        // A frame route that throws costs the panel the reason a row left, not
        // the merge that already applied it.
      }
    },
    // The mod catalog is created with the device projector, which the store owns.
    // The child's mod command route reads the same instance the `view.modCommands`
    // selector answers from, so a declaration cannot be runnable here and absent
    // there: one fold, one catalog, one connection generation.
    onModCatalog: (catalog) => {
      mods = catalog;
    },
    // The engine's usage aggregate: one held answer per agent, in three states.
    // The port is late-bound because the store exists before any engine does,
    // and the contact is what the child's action host answers a page from.
    ...(options.usagePort === undefined
      ? {}
      : {
          usagePort: options.usagePort,
          onUsageAggregate: (contact: UsageAggregateContact) => {
            usageContact = contact;
          },
        }),
  });

  // The settings host files a catalogue's model window through this store and
  // has no reference to the channel, so the cell beside the catalogue reader is
  // where the store is handed over. One store for the child, one installation.
  installCatalogWindowStore(store);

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

  /**
   * Tell the composition root which agent a panel says it is showing.
   *
   * A subscription to the reload advertisement is that statement: the page has a
   * binding and wants to know what its runtime offers. No frame can advertise
   * until that agent's channel is open, so this is the moment to open it - and
   * the reason a page never has to call reload to make the advertisement appear.
   *
   * @param payload one request the wiring just answered
   */
  function noteAgentInterest(payload: string): void {
    try {
      const frame = JSON.parse(payload) as {
        t?: unknown;
        body?: {
          instanceId?: unknown;
          selector?: unknown;
          params?: { agentId?: unknown; conversationId?: unknown };
        };
      };

      if (frame.body?.selector !== "view.reloadAvailability") return;

      const instanceId = frame.body.instanceId;

      // Without the id there is nothing to release later, so the subscription is
      // not reported: an interest nobody can withdraw is the leak this selector
      // has to avoid.
      if (typeof instanceId !== "string" || instanceId === "") return;

      if (frame.t === "session.unsubscribe") {
        options.onAgentUninterest?.(instanceId);

        return;
      }

      if (frame.t !== "session.subscribe") return;
      if (options.onAgentInterest === undefined) return;

      const agentId = frame.body.params?.agentId;
      const conversationId = frame.body.params?.conversationId;

      if (typeof agentId !== "string" || agentId === "") return;
      // The host rewrites the pair from its trusted binding before this reaches
      // the child; a subscription that names no conversation is one this child
      // cannot scope a sync for, so it opens the agent and stops there.
      if (typeof conversationId !== "string" || conversationId === "") {
        options.onAgentInterest({ instanceId, agentId, conversationId: null });

        return;
      }

      options.onAgentInterest({ instanceId, agentId, conversationId });
    } catch {
      // The wiring still owns validation; a payload this side cannot read is
      // simply not an interest statement.
    }
  }

  return {
    onControlFrame(payload: string): boolean {
      const owned = wiring.onControlFrame(payload);

      if (owned) noteAgentInterest(payload);

      return owned;
    },
    onMergerChange: wiring.onMergerChange,
    pendingApprovals: wiring.pendingApprovals,
    withheldPushes: wiring.withheldPushes,
    reloadAvailabilityOf(agentId: string): ReloadAvailability {
      return advert === null ? "unknown" : advert.availabilityOf(agentId);
    },
    conversationAgentOf(conversationId: string): string | null {
      return store.getSnapshot().conversations.get(conversationId)?.agentId ?? null;
    },
    withdrawReload(agentId: string): void {
      advert?.withdraw(agentId);
    },
    setContextLimit(
      conversationId: string,
      limit: number | null,
      source: ContextView["source"],
      agentId?: string,
    ): void {
      store.setContextLimit(conversationId, limit, source, agentId);
    },
    ingestConversations(
      rows: readonly Readonly<Record<string, unknown>>[],
      hasMore: boolean,
    ): void {
      // The rows are the engine's own, before the shell's listing projection:
      // the projection drops fields the store's own write path reads, and a
      // ceiling dropped there is a denominator no page can draw.
      store.ingestConversations(rows, { hasMore });
    },
    holdsConversation(conversationId: string): boolean {
      return store.getSnapshot().conversations.get(conversationId) !== undefined;
    },
    usage(): UsageAggregateContact | null {
      return usageContact;
    },
    modCatalog(): ModCatalog | null {
      return mods;
    },
    rebase(): void {
      store.rebase();
    },
    dispose: wiring.dispose,
  };
}
