/**
 * The command service of the VSCode shell: one pool per engine, one merger per
 * agent, and a frame outlet that routes by channel.
 *
 * What this module owns
 *   Commands   `invoke` takes the call, asks the dispatcher which channel it
 *              belongs to and returns one of the dispatcher's three reply arms.
 *              Every envelope decision stays there; this module only supplies
 *              the channel lookup and the "is there a pool at all" gate.
 *   Events     Each channel's event stream is ingested by that agent's merger.
 *              Terminal output leaves through the frame outlet with its own
 *              channel, and the terminal lifecycle notices leave as control
 *              frames. Device updates leave as one control frame carrying the
 *              process view the extension host's maintenance route projects;
 *              every other change is counted and logged: its consumer is the
 *              session store, which is not this layer.
 *   Frames     `onFrame` is the outlet. A frame is routed by `frame.ch`, so
 *              the three channels are three routes, and a consumer that wants
 *              only terminal bytes never has to filter them out of control
 *              traffic.
 *
 * Lifetime
 *   `attach` builds the pool once and opens the control channel eagerly;
 *   `detach` closes it and forgets every per-agent object. Both are idempotent:
 *   a repeated `attach` cannot produce a second pool (a second pool would mean
 *   a second socket per agent), and a repeated `detach` must not throw. A
 *   re-`attach` after `detach` is a new engine lifetime and builds a fresh
 *   pool; the pool contract says `closeAll` is "close the window", not a
 *   terminal dispose, so an injected pool can be adopted again after a detach.
 *
 * Why every external ability arrives as a parameter
 *   Nothing here imports a host API. The extension host is the one that knows
 *   when the engine is ready and where frames go, so the pool (or its factory),
 *   the merger factory and the frame sink all arrive from the composition root.
 *   That is what lets this file run in plain Node and be tested without an
 *   extension host, an engine process or a socket.
 *
 * Why the channels are subscribed lazily
 *   The pool has no "channel created" hook and builds channels on demand.
 *   Wrapping `getChannel` is the one point every path passes through (the
 *   control channel at attach and every command's channel), so the subscription
 *   is installed there. A channel the pool replaces after it self-closed is
 *   unsubscribed first, so one event cannot be ingested twice.
 */

import {
  CONTROL_AGENT_ID,
  createCommandDispatcher,
  createEventMerger,
  createWiredChannelPool,
  isReloadCommand,
} from "@haruyuki/core";
import type {
  Channel,
  ChannelPool,
  CommandCall,
  CommandReply,
  ConnectionClosed,
  Endpoint,
  EventMerger,
  EventMergerOptions,
  MergerChange,
  ReloadAvailability,
} from "@haruyuki/core";
import type { Frame, FrameChannel } from "@haruyuki/protocol";

import {
  DEVICE_PROCESSES_FRAME_TYPE,
  deviceProcessesBodyOf,
} from "../shared/device-processes-frame.js";

/** The refusal arm of a command reply, as the gate produces it. */
type Refusal = Extract<CommandReply, { ok: false }>;

/** What one reload call claims to target. */
interface CommandTarget {
  readonly agentId: string;
  readonly conversationId: string;
}

/**
 * The conversation one call targets, when the call names one.
 *
 * @param call the validated call
 * @returns the target, or `null` when the call names none
 */
function targetOf(call: CommandCall): CommandTarget | null {
  const runtime = call.runtime;

  if (runtime === undefined) return null;
  if (runtime.agent_id === null || runtime.agent_id === "") return null;
  if (runtime.conversation_id === "") return null;

  return { agentId: runtime.agent_id, conversationId: runtime.conversation_id };
}

/** The engine fact this service reads. Structural, so the engine facade fits it. */
export interface CommandServiceEngine {
  /** Non-null only while the engine is ready and has a usable endpoint. */
  readonly endpoint: Endpoint | null;
}

/** Builds the pool for one engine. Production passes `createWiredChannelPool`. */
export type CommandPoolFactory = (source: { readonly endpoint: Endpoint | null }) => ChannelPool;

/** Builds one agent's merger. Production passes `createEventMerger`. */
export type CommandMergerFactory = (options: EventMergerOptions) => EventMerger;

/**
 * One frame outlet callback: the route the frame travels on, and the frame.
 *
 * The channel is passed as its own argument rather than being left to
 * `frame.ch`, so a consumer that wants one route never has to narrow the frame
 * first. Both are still readable from the frame; the argument is the routing
 * decision made for the consumer, not a second source of truth.
 */
export type CommandFrameSubscriber = (channel: FrameChannel, frame: Frame) => void;

/** What the composition root supplies. */
export interface CommandServiceOptions {
  /** The engine seam; only `endpoint` is read, and only when a pool is built. */
  readonly engine: CommandServiceEngine;
  /**
   * An already built pool. Takes precedence over {@link createPool}: the pool
   * belongs to this service's lifetime, so passing both would leave two owners.
   */
  readonly channelPool?: ChannelPool;
  /**
   * Receive every content-bearing change, for the panel's live path.
   *
   * Absent means no panel page is showing a live conversation, and the changes
   * stay useful only to the terminal path that already reads them.
   */
  readonly onContentChange?: (change: MergerChange) => void;
  /**
   * Receive every merged change, for the session store.
   *
   * The same arrival the content path reads, offered a second time rather than
   * subscribed to a second time: one engine produces one change per event, and a
   * second subscription to the channel would apply every change twice.
   *
   * Absent means this build has no session store, and the changes reach only the
   * paths that were already reading them.
   */
  readonly onMergerChange?: (change: MergerChange) => void;
  /** Test seam for the pool; defaults to the real wired pool. */
  readonly createPool?: CommandPoolFactory;
  /** Test seam for the merger; defaults to the real event merger. */
  readonly createMerger?: CommandMergerFactory;
  /**
   * The host sink: every frame this service emits is handed to it once, after
   * routing. Optional, because a consumer may subscribe with {@link
   * CommandService.onFrame} instead.
   */
  readonly send?: (frame: Frame) => void;
  /** Diagnostic sink: codes and agent ids, never frame bodies or endpoints. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
  /** Runtime availability gate, forwarded to the dispatcher. */
  readonly isAvailable?: (capability: string) => boolean;
  /**
   * Whether one agent's runtime currently advertises the reload command.
   *
   * Read at execution time, not at click time: a page cannot run a command the
   * connection has not advertised, and a reconnect is answered by the connection
   * that is current when the call arrives. Absent means the gate answers
   * `unknown` and every reload is refused, which is the honest default for a
   * build whose store does not expose the advertisement.
   */
  readonly reloadAvailabilityOf?: (agentId: string) => ReloadAvailability;
  /**
   * The agent the session files one conversation under, when it knows it.
   *
   * Used to refuse a reload whose two ids name different runtimes. `null` means
   * the conversation is not known here, which this gate does not treat as a
   * mismatch: the engine is still the authority on conversations it has not
   * reported yet.
   */
  readonly conversationAgentOf?: (conversationId: string) => string | null;
  /**
   * Report one connection ending, so the composition root can withdraw what that
   * connection advertised.
   *
   * Forwarded to the wired pool's own close callback; the pool reports only the
   * connection that currently owns its agent, so a late close from a replaced
   * socket never reaches here.
   */
  readonly onConnectionClosed?: (event: ConnectionClosed) => void;
}

/** The handle the composition root keeps for one engine. */
export interface CommandService {
  /** One command, answered with the dispatcher's three-arm reply. */
  invoke(call: CommandCall): Promise<CommandReply>;
  /** Build the pool and open the control channel; idempotent. */
  attach(): void;
  /** Unsubscribe, close the pool and drop the mergers; idempotent. */
  detach(): Promise<void>;
  /**
   * Open one agent's channel, so its runtime can advertise at all.
   *
   * Remembered across `attach`/`detach`: a page that is showing an agent keeps
   * showing it while the engine restarts, and the channel has to be open again
   * for the fresh advertisement to arrive.
   *
   * @param agentId the agent the page is showing
   */
  ensureAgent(agentId: string): void;
  /** Subscribe to every frame from now on; returns an idempotent unsubscribe. */
  onFrame(callback: CommandFrameSubscriber): () => void;
  /** Whether a pool exists right now; `false` answers every invoke with a refusal. */
  readonly ready: boolean;
}

/** The refusal every path gives while there is no pool to send on. */
function unavailable(): CommandReply {
  return { ok: false, code: "COMMAND_CHANNEL_UNAVAILABLE" };
}

/**
 * Engine events that reach the renderer as their own control frame.
 *
 * Only these two. A terminal appearing or ending is one observable occurrence a
 * consumer cannot derive from `term.output`, and no other change type has a
 * frame shape this layer is entitled to invent.
 */
const TERMINAL_EVENT_TYPES: ReadonlySet<string> = new Set(["terminal_spawned", "terminal_exited"]);

/**
 * The control frame for one merger change, or `null` when the change is not a
 * terminal lifecycle event.
 *
 * `body` is the engine's raw object, untouched: the envelope is the only thing
 * added here. `seq` is a placeholder because the host's sender renumbers every
 * frame it emits.
 */
function terminalEventFrame(change: MergerChange): Frame | null {
  if (change.kind !== "passthrough" || !TERMINAL_EVENT_TYPES.has(change.type)) return null;

  return { v: 1, ch: "control", seq: 0, t: change.type, body: change.raw };
}

/**
 * The control frame for one device update's process view, or `null`.
 *
 * The change itself is folded here, so the extension host never sees it; the one
 * host route that reads device state projects a background-process list from
 * this change, and it may not invent the rows. The body therefore carries the
 * fields that projection reads and nothing else: the runtime pair, the event
 * sequence and the process array verbatim. A payload without a process list is
 * not a process view, and no frame is sent for it.
 *
 * `seq` is a placeholder for the same reason {@link terminalEventFrame}'s is:
 * the host's sender renumbers every frame it emits.
 *
 * @param change one merged change
 * @returns the control frame, or `null` when the change is not a device update
 */
export function deviceProcessesFrame(change: MergerChange): Frame | null {
  if (change.kind !== "state.device") return null;

  const body = deviceProcessesBodyOf(change.value);

  if (body === null) return null;

  return { v: 1, ch: "control", seq: 0, t: DEVICE_PROCESSES_FRAME_TYPE, body };
}

/**
 * Build the command service.
 *
 * @param options the engine, the injected pool or its factory, and the sinks
 * @returns the service; nothing is built until `attach`
 */
export function createCommandService(options: CommandServiceOptions): CommandService {
  const { engine } = options;
  const log = options.log ?? ((): void => undefined);
  const send = options.send ?? ((): void => undefined);
  const createPool =
    options.createPool ??
    ((source) =>
      createWiredChannelPool(
        source,
        options.onConnectionClosed === undefined ? {} : { onClosed: options.onConnectionClosed },
      ));
  const createMerger = options.createMerger ?? createEventMerger;

  /** The pool for this engine lifetime, or `null` before attach / after detach. */
  let pool: ChannelPool | null = null;
  /** One merger per agent, kept while the pool lives. */
  const mergers = new Map<string, EventMerger>();
  /** The live channel subscription per agent, so a replaced channel is dropped. */
  const subscriptions = new Map<string, { readonly channel: Channel; readonly off: () => void }>();
  /** Frame subscribers; they outlive a detach, because the pool is what closes. */
  const subscribers = new Set<CommandFrameSubscriber>();
  /** Total changes observed, so one log line can say the merger is alive. */
  let changesSeen = 0;

  /**
   * The agents a page says it is showing.
   *
   * Kept across pool lifetimes: the panel keeps showing the same agent while the
   * engine restarts, so the new connection has to be opened for it again or the
   * fresh advertisement would never arrive.
   */
  const interested = new Set<string>();

  /**
   * The three routes. Splitting on `ch` here is what keeps a control frame from
   * being read as terminal bytes: the channel is part of the envelope, so no
   * consumer has to decode a body first to learn where a frame belongs.
   */
  const routes: Readonly<Record<FrameChannel, (frame: Frame) => void>> = {
    control: (frame) => deliver("control", frame),
    stream: (frame) => deliver("stream", frame),
    bulk: (frame) => deliver("bulk", frame),
  };

  /** Hand one frame to the host sink and then to every subscriber. */
  function deliver(channel: FrameChannel, frame: Frame): void {
    try {
      send(frame);
    } catch {
      // The host sink failed for this frame. Retrying would duplicate the write
      // if the failure was in the acknowledgement rather than in the write.
      log("COMMAND_FRAME_SINK_FAILED", { channel });
    }

    for (const subscriber of [...subscribers]) {
      try {
        subscriber(channel, frame);
      } catch {
        // A throwing subscriber loses its own frame, never the next subscriber's.
        log("COMMAND_FRAME_SUBSCRIBER_FAILED", { channel });
      }
    }
  }

  /** Route one frame by its channel. `ch` is a closed union, so all three exist. */
  function route(frame: Frame): void {
    routes[frame.ch](frame);
  }

  const dispatcher = createCommandDispatcher({
    getChannel: (agentId) => channelFor(agentId),
    ...(options.isAvailable === undefined ? {} : { isAvailable: options.isAvailable }),
  });

  /** The agent's merger, created on first use and reused afterwards. */
  function mergerFor(agentId: string): EventMerger {
    const existing = mergers.get(agentId);
    if (existing !== undefined) return existing;

    const merger = createMerger({
      agentId,
      // Terminal slices go straight to the outlet, which renumbers them. The
      // merger owns ordering and splitting; the sender owns sequencing.
      onFrame: (frame) => {
        route(frame);
      },
    });

    mergers.set(agentId, merger);
    return merger;
  }

  /**
   * Subscribe to one agent's channel, exactly once per channel instance.
   *
   * Keyed by agent rather than by channel because the pool may replace a
   * self-closed channel: the old subscription is removed first so one event
   * cannot be ingested twice.
   */
  function ensureSubscribed(agentId: string, channel: Channel): void {
    const current = subscriptions.get(agentId);
    if (current?.channel === channel) return;

    try {
      current?.off();
    } catch {
      // An unsubscribe that throws is a channel bug; the new subscription still
      // has to be installed, or the agent would go silent for good.
    }

    const merger = mergerFor(agentId);

    // A replaced channel is a new connection, and a new connection numbers its
    // frames from the start again. The merger cannot tell that from the same
    // frame arriving twice - both present a number it has already delivered - so
    // without this the whole replay after a drop is answered as a repeat and the
    // session keeps the state the end of the old connection left: an
    // advertisement withdrawn on the close would never come back, because the
    // frame carrying it is refused before any fold sees it.
    //
    // Two conditions, both load-bearing. A subscription must have existed, so a
    // first attach resets nothing: there is no numbering to abandon. And the new
    // channel must be one the pool holds, because a stand-in for an unreachable
    // endpoint is built on demand and never stored - resetting on that would turn
    // a few hundred milliseconds of "not connected yet" into a stream restart the
    // engine never performed.
    //
    // The reset runs after the old subscription is gone, so no frame from the
    // ended connection can arrive after it and be read as the new numbering, and
    // before the new one is installed, so the replay is the first thing the armed
    // gate sees.
    if (current !== undefined && (pool === null || pool.channels().includes(channel))) {
      merger.reset("reconnect-reset");
    }

    try {
      let subscribed = true;
      const off = channel.onEvent((frame) => {
        if (!subscribed) return;
        let changes: readonly MergerChange[];

        try {
          changes = merger.ingest(frame);
        } catch {
          // The merger promises never to throw; if that regresses, one frame
          // must not take the channel's other subscribers down with it.
          log("COMMAND_MERGE_FAILED", { agentId });
          return;
        }

        if (changes.length === 0) return;

        for (const change of changes) {
          const frame = terminalEventFrame(change);
          if (frame !== null) route(frame);

          // The extension host projects the background-process list from this
          // change, and the merger that produces it lives in this process. The
          // frame carries the one view that route reads; nothing else about the
          // device crosses the pipe.
          const processes = deviceProcessesFrame(change);
          if (processes !== null) route(processes);

          // The session store's half: every merged change, in arrival order, so
          // the store's snapshot describes the engine rather than whatever a
          // subscriber happened to observe. Offered before the content path for
          // the reason the desktop offers it there -- a page's live blocks are
          // derived from a store that has already accounted for the change.
          options.onMergerChange?.(change);

          // The live half: the same changes the desktop forwards, offered to
          // whoever is assembling blocks for a panel page.
          options.onContentChange?.(change);
        }

        changesSeen += changes.length;
        log("COMMAND_MERGE_CHANGES", {
          agentId,
          count: changes.length,
          total: changesSeen,
        });
      });

      subscriptions.set(agentId, {
        channel,
        off: () => {
          subscribed = false;
          off();
        },
      });
    } catch {
      log("COMMAND_SUBSCRIBE_FAILED", { agentId });
    }
  }

  /** The pool lookup every command and the control subscription go through. */
  function channelFor(agentId: string, conversationId?: string): Channel | undefined {
    if (pool === null) return undefined;

    const channel = pool.getChannel(agentId, conversationId);
    ensureSubscribed(agentId, channel);
    return channel;
  }

  /**
   * Open the control channel eagerly: it carries every scope-less command, so
   * leaving it lazy would put the first device-wide command on the open path.
   * Per-agent channels stay lazy, on first use.
   */
  function openControlChannel(): void {
    try {
      channelFor(CONTROL_AGENT_ID);
    } catch {
      log("COMMAND_CONTROL_CHANNEL_FAILED", {});
    }
  }

  /**
   * Open one agent's channel, when there is a pool to open it on.
   *
   * A failure is logged rather than thrown: the page still has its subscription,
   * and the next attach opens the channel again.
   *
   * @param agentId the agent to open
   */
  function openAgentChannel(agentId: string): void {
    if (pool === null) return;

    try {
      channelFor(agentId);
    } catch {
      log("COMMAND_AGENT_CHANNEL_FAILED", { agentId });
    }
  }

  /**
   * Open every channel this process already has a reason to hold.
   *
   * The control channel carries the scope-less commands; each interested agent
   * gets its own so its runtime can advertise before anybody asks it to do
   * anything.
   */
  function openKnownChannels(): void {
    openControlChannel();

    for (const agentId of interested) {
      openAgentChannel(agentId);
    }
  }

  /**
   * Build the pool for a ready engine.
   *
   * A ready engine with no endpoint is ignored rather than retried: the engine
   * facade gates `endpoint` on readiness, and a second source of truth about the
   * state would be the bug this module exists to avoid.
   */
  function attach(): void {
    if (pool !== null) return;

    const injected = options.channelPool;
    if (injected !== undefined) {
      pool = injected;
      openKnownChannels();
      log("COMMAND_POOL_READY", { source: "injected" });
      return;
    }

    if (engine.endpoint === null) {
      log("COMMAND_ENDPOINT_MISSING", { phase: "attach" });
      return;
    }

    let next: ChannelPool;

    try {
      next = createPool(engine);
    } catch {
      log("COMMAND_POOL_FAILED", { phase: "attach" });
      return;
    }

    pool = next;
    openKnownChannels();
    log("COMMAND_POOL_READY", { source: "factory" });
  }

  /** Close the pool and forget every per-agent object that belonged to it. */
  async function detach(): Promise<void> {
    const current = pool;
    if (current === null) return;

    pool = null;

    for (const { off } of subscriptions.values()) {
      try {
        off();
      } catch {
        // Same rule as a replaced channel: an unsubscribe bug must not keep the
        // rest of the pool's subscriptions alive.
      }
    }

    subscriptions.clear();
    mergers.clear();

    try {
      current.closeAll();
    } catch {
      log("COMMAND_POOL_CLOSE_FAILED", {});
    }

    log("COMMAND_POOL_CLOSED", {});
  }

  /**
   * Refuse a reload the current connection cannot vouch for.
   *
   * Two facts have to hold: the call's two ids name a pair this session files
   * together (when it knows the conversation at all), and the agent's runtime
   * currently advertises the command. The second one is the requirement that the
   * action only runs on the advertisement the page is showing - a page that
   * clicked on a stale menu after a reconnect is refused here, by the connection
   * that is current now.
   *
   * @param call the validated call
   * @returns the refusal, or `null` to run it
   */
  function reloadRefusal(call: CommandCall): Refusal | null {
    if (!isReloadCommand(call)) return null;

    const target = targetOf(call);

    if (target === null) {
      return { ok: false, code: "REJECTED", detail: "the reload named no conversation" };
    }

    const owner = options.conversationAgentOf?.(target.conversationId) ?? null;

    if (owner !== null && owner !== target.agentId) {
      return {
        ok: false,
        code: "REJECTED",
        detail: "the reload named a conversation another agent owns",
      };
    }

    const availability = options.reloadAvailabilityOf?.(target.agentId) ?? "unknown";

    if (availability !== "supported") {
      return {
        ok: false,
        code: "REJECTED",
        detail:
          availability === "unsupported"
            ? "the runtime does not advertise the reload command"
            : "the runtime has not advertised its commands yet",
      };
    }

    return null;
  }

  async function invoke(call: CommandCall): Promise<CommandReply> {
    if (pool === null) return unavailable();

    const refused = reloadRefusal(call);

    if (refused !== null) {
      log("COMMAND_REFUSED", { capability: call.capability, code: refused.code });

      return refused;
    }

    const reply: CommandReply = await dispatcher.invoke(call);

    // One line per refusal, because the code alone does not say which capability
    // the pool had no channel for. A first send and a first listing take
    // different routes through the same pool, and "not connected" reads
    // identically for both until this line names the call.
    if (!reply.ok) {
      log("COMMAND_REFUSED", { capability: call.capability, code: reply.code });
    }

    return reply;
  }

  function onFrame(callback: CommandFrameSubscriber): () => void {
    subscribers.add(callback);

    let subscribed = true;

    return () => {
      if (!subscribed) return;

      subscribed = false;
      subscribers.delete(callback);
    };
  }

  return {
    invoke,
    attach,
    detach,
    onFrame,
    ensureAgent(agentId: string): void {
      if (agentId === "") return;

      interested.add(agentId);
      openAgentChannel(agentId);
    },
    get ready() {
      return pool !== null;
    },
  };
}
