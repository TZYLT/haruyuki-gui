/**
 * The shell-side command service: one pool per engine, one merger per agent.
 *
 * Two flows meet here and nowhere else:
 *
 *   commands   renderer -> dispatcher -> channel.send, one call in and one of
 *              the three reply arms out; this module owns the pool lookup and
 *              otherwise delegates every envelope decision to the dispatcher.
 *   events     channel.onEvent -> the agent's merger -> `term.output` to the
 *              bridge sink. Of the merger's `changes`, only the terminal
 *              lifecycle passthroughs are rendered, as their own control
 *              frames; everything else still belongs to C2 and is counted and
 *              logged until that consumer lands.
 *
 * Lifetime
 *   The pool is built on the `ready` transition and closed on `closed`/`failed`.
 *   Attach and detach are idempotent: a repeated `ready` must not rebuild a pool
 *   (a second pool would mean a second socket per agent), and a repeated
 *   `closed` must not throw. Reconnection inside one engine lifetime belongs to
 *   the channel, so this module neither retries nor reopens a channel it already
 *   has.
 *
 * Why the pool and merger factories are injected
 *   Both are real compositions - the pool opens sockets, the merger is stateful -
 *   and a test that used only the real ones could not force a ready/closed
 *   sequence without a server. The defaults are the production constructors;
 *   the seams exist so the lifecycle can be tested synchronously.
 *
 * Why the channels are subscribed lazily
 *   The frozen `ChannelPool` has no "channel created" hook, and the pool builds
 *   channels on demand. Wrapping `getChannel` is the one place every path (the
 *   control channel at attach, and every command's channel) passes through, so
 *   that is where the subscription is installed. A channel the pool replaces
 *   after a self-close is unsubscribed before the new one is used.
 *
 * No `electron`: the sink is injected, so the whole service runs in Node.
 */

import {
  CONTROL_AGENT_ID,
  createCommandDispatcher,
  createEventMerger,
  createWiredChannelPool,
} from "@haruyuki/core";
import type {
  Channel,
  ChannelPool,
  CommandCall,
  CommandReply,
  CommandRequest,
  CommandResult,
  Endpoint,
  EngineEventFrame,
  EngineState,
  EventMerger,
  EventMergerOptions,
  MergerChange,
} from "@haruyuki/core";
import type { CapabilityName, Frame } from "@haruyuki/protocol";

/** The engine facts this service reads; structural so the facade satisfies it. */
export interface CommandServiceEngine {
  /** Non-null only while the engine is ready and has a usable endpoint. */
  readonly endpoint: Endpoint | null;
  /** Lifecycle transitions. Returns an idempotent unsubscribe. */
  onState(callback: (state: EngineState) => void): () => void;
}

/** Builds the pool for one engine. Production passes `createWiredChannelPool`. */
export type CommandPoolFactory = (source: { readonly endpoint: Endpoint | null }) => ChannelPool;

/** Builds one agent's merger. Production passes `createEventMerger`. */
export type CommandMergerFactory = (options: EventMergerOptions) => EventMerger;

/**
 * The few fields of an inbound frame that identify what it is.
 *
 * Read defensively: this runs before the merger, on whatever the socket handed
 * over, and a diagnostic must never be the thing that breaks a turn.
 *
 * @param frame one inbound engine frame
 * @returns the fields worth logging, omitting any that are absent
 */
function rawFrameSummary(frame: {
  readonly raw?: unknown;
  readonly envelope?: unknown;
}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const raw = frame.raw;

  if (typeof raw !== "object" || raw === null) return out;

  const record = raw as Record<string, unknown>;
  const delta =
    typeof record["delta"] === "object" && record["delta"] !== null
      ? (record["delta"] as Record<string, unknown>)
      : null;

  out["messageType"] = record["message_type"] ?? null;

  if (delta !== null) {
    out["messageType"] = delta["message_type"] ?? out["messageType"];
    out["id"] = delta["id"] ?? null;
    out["seqId"] = delta["seq_id"] ?? null;
    out["sourceMessageId"] = delta["source_message_id"] ?? null;

    // The text's length, not the text: a raw stream is thousands of frames and
    // the question here is only whether a chunk carried anything. Whether the
    // chunk carried a line break is the other thing worth knowing, because a
    // line is only drawn once its newline is in hand.
    const content = delta["content"];

    if (Array.isArray(content)) {
      out["parts"] = content
        .map((part) =>
          typeof part === "object" && part !== null
            ? String((part as Record<string, unknown>)["type"] ?? "?")
            : "?",
        )
        .join(",");

      let length = 0;
      let newlines = 0;

      for (const part of content) {
        if (typeof part !== "object" || part === null) continue;

        const text = (part as Record<string, unknown>)["text"];

        if (typeof text !== "string") continue;

        length += text.length;
        newlines += text.split("\n").length - 1;
      }

      out["textLength"] = length;
      out["newlines"] = newlines;
    }
  }

  const envelope =
    typeof frame.envelope === "object" && frame.envelope !== null
      ? (frame.envelope as Record<string, unknown>)
      : null;

  if (envelope !== null) out["eventSeq"] = envelope["event_seq"] ?? null;

  return out;
}

/** What the composition root supplies. */
export interface CommandServiceOptions {
  readonly engine: CommandServiceEngine;
  /** The bridge sink; a `term.output` frame leaves through exactly this call. */
  readonly send: (frame: Frame) => void;
  /** Diagnostic sink: codes and agent ids, never frame bodies. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
  /**
   * Told when this engine stops being usable, before the pool is closed.
   *
   * The one thing a caller can do with this that it cannot do afterwards is
   * speak about the engine: once `detach` has run, the process this service was
   * built for is gone and anything the shell still holds about it -- the reload
   * advertisement above all -- is a statement about a link that no longer
   * exists. The call is a notification, not a request: a listener that throws
   * must not keep the pool open, so it is guarded.
   *
   * `dispose` does not report here. A shell tearing this service down during a
   * quit has nothing left to invalidate for, and a listener would then run once
   * per shutdown for no reader.
   */
  readonly onEngineGone?: (reason: "closed" | "failed") => void;
  /**
   * Told when one agent's socket closes while the engine itself is still up.
   *
   * The narrow counterpart of {@link onEngineGone}: another agent's runtime says
   * nothing about this one, so what this connection taught the session (today the
   * reload advertisement) has to be withdrawn for this agent alone. The engine
   * client reports it at most once per connection and never for a socket a newer
   * connection has taken over, so a listener here may withdraw without deciding
   * whether the report is stale.
   *
   * `requested` says whether this shell closed the socket itself. It is passed
   * through rather than filtered: a shell-initiated close is still a close, and
   * the shell that injects this decides what that means for it.
   */
  /**
   * The engine became usable again, after this service was already built.
   *
   * The transition the shell has no other way to hear: a host handover builds a new
   * service, but a runtime that comes back inside the same host only reports it here.
   * Consumers use it to re-ask for device state they had given up on, which is why
   * it is reported after the pool is attached.
   */
  readonly onEngineReady?: () => void;
  readonly onAgentClosed?: (event: {
    readonly agentId: string;
    readonly reason: string;
    readonly requested: boolean;
  }) => void;
  /** Test seam for the pool; defaults to the real wired pool. */
  readonly createPool?: CommandPoolFactory;
  /** Test seam for the merger; defaults to the real event merger. */
  readonly createMerger?: CommandMergerFactory;
  /** Optional runtime availability gate, forwarded to the dispatcher. */
  readonly isAvailable?: (capability: CapabilityName) => boolean;
  /**
   * The consumer for every change the merger produced.
   *
   * `changes` is the whole of one frame's reading, and the one consumer that
   * wants all of them is the session store. It is told here, once per change,
   * after the terminal lifecycle passthroughs have been sent: those are this
   * module's own output and must not depend on a consumer that may be absent.
   */
  readonly onMergerChange?: (change: MergerChange) => void;
  /**
   * The consumer that turns one change into blocks for a live page.
   *
   * A second consumer rather than a replacement for the one above: the session
   * store keeps turns, badges and usage, while the content model keeps what a
   * page actually draws. Both read the same change stream, in the same order,
   * so neither can become a second notion of "what arrived".
   *
   * It runs after the store's consumer, because the model's output needs a frame
   * of its own and a page that drew blocks before the store knew the turn would
   * have to reconcile two orders.
   *
   * Absent means this shell has no live page, and the model is simply never
   * built. Its output is expected to leave through `send` on the caller's side:
   * the frame body's shape belongs to the protocol package, not here.
   */
  readonly onContentChange?: (change: MergerChange) => void;
  /**
   * Log every inbound frame before the merger interprets it.
   *
   * Off by default: a stream is thousands of frames, and the log is a file a
   * reader has to page through. It exists for the one question the downstream
   * readings cannot answer — whether a message's text was ever sent at all.
   */
  readonly logRawFrames?: boolean;
}

/** The handle the composition root keeps for one engine. */
export interface CommandService {
  /** One command, answered with the dispatcher's three-arm reply. */
  invoke(call: CommandCall): Promise<CommandReply>;
  /**
   * One scoped request, written on the agent's own connection.
   *
   * This is the low-level sibling of {@link invoke} and exists for the one caller
   * the dispatcher cannot serve: a runtime-declared mod command, whose answer is
   * correlated by the caller's own request id. The dispatcher mints its own wire
   * id and drops the engine frame, so a request sent through it cannot be
   * attributed to the declaration it was run for. A request sent here keeps its
   * exact id, body and runtime scope, and the channel answers with the engine's
   * result instead of a command reply.
   *
   * What it refuses rather than guesses:
   * - a request without a scope, because there is no agent connection to write on;
   * - a request without a request id, because no answer could be attributed to it;
   * - a request whose connection is replaced while it is out, because the answer
   *   would then describe a link this process no longer owns.
   *
   * @param request the exact request to write, with the caller's request id
   * @returns the engine's result, or a classified `NOT_CONNECTED`/`SEND_FAILED`
   */
  send(request: CommandRequest): Promise<CommandResult>;
  /** Whether a pool exists right now; `false` answers every invoke with a refusal. */
  readonly ready: boolean;
  /** Unsubscribe, close the pool and drop the mergers; idempotent. */
  dispose(): void;
}

/** The refusal every path gives while there is no pool to send on. */
function unavailable(): CommandReply {
  return { ok: false, code: "COMMAND_CHANNEL_UNAVAILABLE" };
}

/**
 * The refusal a channel send gives when no live connection can be proven.
 *
 * `NOT_CONNECTED` rather than a thrown error: the engine client's contract makes
 * every failure an answer, and the shared mod actions already tell this code
 * apart from an engine refusal. The detail is a one-line English sentence for a
 * log, never parsed into control flow.
 *
 * @param detail the measured fact, for a log
 * @returns the classified failure arm of a channel result
 */
function sendUnavailable(detail: string): CommandResult {
  return { ok: false, error: { code: "NOT_CONNECTED", detail } };
}

/**
 * Engine events that reach the renderer as their own control frame.
 *
 * Only these two. A terminal appearing or ending is a single observable
 * occurrence the renderer cannot derive from `term.output`, and nothing else
 * consumes these passthroughs yet. Every other passthrough still waits for C2
 * instead of leaving through a frame type this module does not own.
 */
const TERMINAL_EVENT_TYPES: ReadonlySet<string> = new Set(["terminal_spawned", "terminal_exited"]);

/**
 * The control frame for one merger change, or `null` when the change is not a
 * terminal lifecycle event.
 *
 * `body` is the engine's raw event object, untouched. The envelope is the only
 * thing this module adds, so the renderer reads exactly the fields the engine
 * emitted and no decoder here has to track their shape. `seq` is a placeholder
 * because the bridge sink renumbers every frame it sends.
 */
function terminalEventFrame(change: MergerChange): Frame | null {
  if (change.kind !== "passthrough" || !TERMINAL_EVENT_TYPES.has(change.type)) return null;

  return { v: 1, ch: "control", seq: 0, t: change.type, body: change.raw };
}

/**
 * Build the command service.
 *
 * @param options the engine, the bridge sink and the optional test seams
 * @returns the service; pool creation happens later, on the engine's `ready`
 */
export function createCommandService(options: CommandServiceOptions): CommandService {
  const { engine, send: sendFrame, onMergerChange, onContentChange } = options;
  const log = options.log ?? ((): void => undefined);
  // The default factory is the real one *with this service's close hook*: the
  // per-agent close is reported by the channel, and the channel is built here, so
  // the only place that can route it is the factory this service passes down. An
  // injected factory keeps its own behaviour and is not second-guessed.
  const createPool =
    options.createPool ??
    ((source) =>
      createWiredChannelPool(source, {
        ...(options.onAgentClosed === undefined
          ? {}
          : { onClosed: (event) => options.onAgentClosed?.(event) }),
      }));

  const createMerger = options.createMerger ?? createEventMerger;

  /** The pool for this engine lifetime, or `null` before ready / after close. */
  let pool: ChannelPool | null = null;
  /** One merger per agent, kept while the pool lives. */
  const mergers = new Map<string, EventMerger>();
  /** The live channel subscription per agent, so a replaced channel is dropped. */
  const subscriptions = new Map<string, { readonly channel: Channel; readonly off: () => void }>();
  /** Total changes observed, for the one log line that says the merger is alive. */
  let changesSeen = 0;
  let disposed = false;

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
      // The only producer output in this version: terminal slices go straight to
      // the bridge, which renumbers them. The merger owns ordering and splitting,
      // the sender owns sequencing.
      onFrame: (frame) => sendFrame(frame),
    });

    mergers.set(agentId, merger);
    return merger;
  }

  /**
   * Subscribe to one agent's channel, exactly once per channel instance.
   *
   * Keyed by agent rather than by channel because the pool is allowed to replace
   * a self-closed channel: when it does, the old subscription is removed first
   * so one event cannot be ingested twice.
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
    // session keeps the state the end of the old connection left: a device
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

    /**
     * Whether this channel's changes may reach the conversation content model.
     *
     * The control connection is a second subscription to the same engine stream:
     * when it carries an agent's frames, its merger produces a second change for
     * every frame that agent's own merger already produced. The content model
     * appends what it is given, so the second copy lands after the first and the
     * reader sees whole fragments twice ("AA sem semaphoreaphore is is a
     * a counter").
     *
     * A healthy run shows the split plainly: the control merger logs no changes
     * at all, while the agent's merger logs every one of them. So a change that
     * reaches content through the control connection is a copy of a change the
     * agent's own channel already delivered, never the only copy.
     *
     * This gate is the stopgap. The content model also refuses a piece it has
     * already applied (keyed on `messageId` and the engine's `seq_id`), so the
     * outcome no longer depends on which copy arrives first, and a repeat that
     * reaches it by some other route is dropped and counted there.
     */
    const carriesContent = agentId !== CONTROL_AGENT_ID;

    try {
      let subscribed = true;
      const off = channel.onEvent((frame) => {
        if (!subscribed) return;
        let changes: readonly MergerChange[];

        // The raw frame, before anything interprets it. Every reading downstream
        // is a rewrite of this, so a question about what the engine actually sent
        // can only be answered here: a message whose text never streams looks
        // identical to one that never arrived once the model has run.
        if (options.logRawFrames === true) {
          log("COMMAND_RAW_FRAME", {
            agentId,
            type: frame.type,
            ...rawFrameSummary(frame),
          });
        }

        try {
          changes = merger.ingest(frame);
        } catch {
          // The merger contract says it never throws; if that regresses, one
          // frame must not take the channel's other subscribers down with it.
          log("COMMAND_MERGE_FAILED", { agentId });
          return;
        }

        if (changes.length === 0) return;

        // Terminal lifecycle is forwarded first: it is the one change the
        // renderer needs today, and nothing about it depends on C2.
        for (const change of changes) {
          const frame = terminalEventFrame(change);
          if (frame !== null) sendFrame(frame);
        }

        // Then the consumer that reads every change for its own state. It runs
        // after the passthroughs so this module's own output cannot be lost to a
        // consumer that is slow, absent or (in a test) a stand-in.
        if (onMergerChange !== undefined) {
          for (const change of changes) onMergerChange(change);
        }

        // Then the model that turns changes into drawable blocks. After the
        // store, never instead of it: a page that received blocks for a turn the
        // store had not recorded would be rendering a conversation the rest of
        // the shell does not believe in.
        //
        // Skipped for the control connection, whose copies of an agent's frames
        // would otherwise be drawn a second time; see `carriesContent`.
        if (onContentChange !== undefined && carriesContent) {
          for (const change of changes) onContentChange(change);
        }

        // The remaining changes are the ones nothing rendered before the
        // consumer above existed. The count stays as the one log line that says
        // the merger is alive, and it is still the only reading for a shell that
        // installs no consumer.
        changesSeen += changes.length;
        log("COMMAND_MERGE_CHANGES", {
          agentId,
          count: changes.length,
          total: changesSeen,
          // The gate's own readings. A frame held for ordering looks exactly like
          // a frame the engine never sent, so without these numbers a page that
          // draws blocks out of order cannot be attributed to either side.
          ...merger.stats(),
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
   * Build the pool for a ready engine.
   *
   * A ready transition with no endpoint is ignored rather than retried: the
   * facade gates the endpoint on readiness, and a second source of truth about
   * the state would be the bug this module exists to avoid.
   */
  function attach(): void {
    if (disposed || pool !== null) return;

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

    // The control connection carries every scope-less command, so it is opened
    // eagerly; per-agent connections stay lazy, on first use.
    try {
      channelFor(CONTROL_AGENT_ID);
    } catch {
      log("COMMAND_CONTROL_CHANNEL_FAILED", {});
    }

    log("COMMAND_POOL_READY", {});
  }

  /** Close the pool and forget every per-agent object that belonged to it. */
  function detach(reason: "closed" | "failed" | "dispose"): void {
    const current = pool;
    if (current === null) return;

    pool = null;

    // Before the pool's own teardown, because this is the last moment the reason
    // is still known: a consumer that has to say "the link this advertisement
    // described has ended" reads it here. It is guarded for the same reason the
    // pool teardown is: a listener bug must not leave a half-closed pool.
    if (reason !== "dispose") {
      try {
        options.onEngineGone?.(reason);
      } catch {
        log("COMMAND_GONE_LISTENER_FAILED", { reason });
      }
    }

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
      log("COMMAND_POOL_CLOSE_FAILED", { reason });
    }

    log("COMMAND_POOL_CLOSED", { reason });
  }

  const offState = engine.onState((state) => {
    if (state === "ready") {
      attach();
      // A ready transition is the engine saying it is usable again, which is the one
      // moment after a long outage when the shell can ask a question it has already
      // given up on. Reported after `attach`, so a consumer that asks on it has a
      // pool to ask through.
      options.onEngineReady?.();
      return;
    }

    if (state === "closed" || state === "failed") {
      detach(state);
    }
  });

  // The service is built when the runtime hands over an engine that is already
  // ready, so waiting for a transition would wait forever: the handover happens
  // after the handshake, and `onState` reports transitions rather than the
  // current value. `endpoint` is the facade's own "ready and usable" fact, and
  // `attach` is idempotent, so a later `ready` cannot build a second pool.
  if (engine.endpoint !== null) attach();

  async function invoke(call: CommandCall): Promise<CommandReply> {
    if (disposed || pool === null) return unavailable();

    return dispatcher.invoke(call);
  }

  /**
   * Write one scoped request on the agent's own channel, with its exact request id.
   *
   * The channel is resolved the way every command path resolves one -- through
   * `channelFor`, so the subscription is installed in the same place -- but the
   * request is handed to `Channel.send` directly. Going through the dispatcher
   * would rewrite the wire id, and an answer carrying a different id is exactly
   * what the shared mod actions must report as unattributed rather than completed.
   *
   * The capture is the connection fence: the pool that owned the channel before
   * the write is compared with the pool after it. A replacement means the engine
   * handover detached the old one while the request was out, so the answer
   * describes bytes on a link this process no longer owns and is answered as
   * `NOT_CONNECTED` instead of being reported as the new link's outcome. Nothing
   * is retried, replayed or re-issued against the replacement.
   *
   * @param request the exact request the caller built
   * @returns the engine's result, or a classified failure that proves nothing ran
   */
  async function send(request: CommandRequest): Promise<CommandResult> {
    if (disposed || pool === null) {
      return sendUnavailable("no engine connection is attached, so nothing was sent.");
    }

    const runtime = request.runtime;

    if (
      runtime === undefined ||
      typeof runtime.agent_id !== "string" ||
      runtime.agent_id === "" ||
      typeof runtime.conversation_id !== "string" ||
      runtime.conversation_id === ""
    ) {
      return sendUnavailable(
        "the request names no agent and conversation, so there is no runtime connection to send it on.",
      );
    }

    // The caller's id is the whole attribution: without it, the answer cannot be
    // matched to this request, so refusing before the write is the only honest
    // answer. The request is never rewritten to carry a fresh one.
    if (typeof request.requestId !== "string" || request.requestId === "") {
      return sendUnavailable(
        "the request carries no request id, so no answer could be attributed to it; nothing was sent.",
      );
    }

    const captured = pool;
    const agentId = runtime.agent_id;
    const channel = channelFor(agentId, runtime.conversation_id);

    if (channel === undefined) {
      return sendUnavailable("no live channel is available for the agent this request names.");
    }

    let result: CommandResult;

    try {
      result = await channel.send(request);
    } catch {
      // The engine client's contract says a send resolves; a throw is a wiring
      // fault, and the request may have left. `SEND_FAILED` keeps that ambiguity
      // visible instead of turning it into a clean refusal.
      log("COMMAND_SEND_FAILED", { agentId });

      return {
        ok: false,
        error: {
          code: "SEND_FAILED",
          detail: "the channel threw instead of answering; whether the request left is unknown.",
        },
      };
    }

    if (disposed || pool !== captured) {
      log("COMMAND_SEND_CONNECTION_MOVED", { agentId });

      return sendUnavailable(
        "the engine connection was replaced while the request was in flight, so its answer belongs to a link that no longer exists.",
      );
    }

    return result;
  }

  function dispose(): void {
    if (disposed) return;

    disposed = true;

    try {
      offState();
    } catch {
      // The engine's unsubscribe is documented idempotent; a throw here would
      // only be a facade bug, and the pool still has to be closed.
    }

    detach("dispose");
  }

  return {
    invoke,
    send,
    get ready() {
      return !disposed && pool !== null;
    },
    dispose,
  };
}
